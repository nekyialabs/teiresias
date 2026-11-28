/**
 * The Meaning projection: a nightly picture of what a mind's memories mean.
 *
 * Each live (not archived, not superseded) memory that has a vector is placed
 * on a plane so that memories that mean alike sit near each other, and the
 * memories are gathered into a few themes, each with a short name made from
 * its own words. The dashboard's Sky draws it in its Meaning mode. It is
 * computed here, at night, from the vectors already in `embeddings`: no model
 * is called, nothing is embedded, nothing leaves the box. A memory with no
 * vector is not in it (it cannot be placed by what it means) and is counted
 * as unembedded.
 *
 *   1. Read the live, embedded memories' vectors in the model most of them
 *      are in (a vector of another model is in another space and is not
 *      compared), a page at a time on one long-scan session (shared/long-scan.ts).
 *   2. Skip the night if nothing it is made from has changed (the
 *      fingerprint), or if it ran under MEANING_MIN_GAP_HOURS ago.
 *   3. Unit-length the vectors, then principal components (daemon/meaning-math.ts):
 *      the first two are the plane; the first ten are what the themes are
 *      found in, because a plane keeps only a sliver of what separates
 *      memories and a theme drawn from the plane alone would be a theme of
 *      the picture, not of the memories.
 *   4. Turn the plane to match last night's, on the memories in both
 *      (orthogonal Procrustes, a reflection allowed), so the cloud does not
 *      flip or spin from one night to the next. Fit it into the unit disc.
 *   5. k-means in the ten components, k from 3 to 8 by silhouette, seeded:
 *      the same memories give the same themes. A theme keeps last night's id
 *      when at least a third of it is last night's theme.
 *   6. Name each theme (daemon/meaning-labels.ts) from its own words.
 *   7. Replace the points, the themes and the run record in one transaction.
 *
 * Bounded: at most MEANING_CAP memories are placed. Above that the newest
 * MEANING_CAP (by id) are, and the run says how many were left out (over_cap).
 * Memory is the cap times the vector width in 32-bit floats (about 61 MB at
 * 20,000 by 768), and the loops hand the event loop back as they go.
 *
 * Behind mind_settings.meaning_projection, off until a mind turns it on (the
 * stage, ./stages/meaning). Night only. The endpoint reads what this wrote and
 * never computes (http/handlers/meaning.ts).
 */

import { createHash } from "node:crypto";

import type { Env } from "../types";
import { dbOf, tuples } from "../db";
import { withTx } from "../memory/tx";
import { withLongScan } from "../shared/long-scan";
import { EMBEDDING_DIMENSIONS } from "../shared/embedding-models";
import {
  applyOrthogonal2, breatheNow, chooseThemes, fitToUnitDisc, normaliseRows, pca, planeOf, procrustes2,
  type Breathe,
} from "./meaning-math";
import { labelThemes, termsOf } from "./meaning-labels";
import { PASS } from "./night-log";

/** The most memories one projection places. */
export const MEANING_CAP = 20_000;
/** A projection is not made again within this many hours of the last (a busy night would otherwise redo it every tick). */
export const MEANING_MIN_GAP_HOURS = 6;
/**
 * Bumped when anything that decides what the picture looks like or says changes: the method, and the labels as much as the
 * layout (the stop-words, the scoring, the length of a label, the terms a memory gives). The fingerprint holds it, so the first
 * night after an upgrade makes the picture again; a change that forgets to bump it leaves every mind's old picture standing.
 */
export const MEANING_VERSION = 2;
/** After a failed attempt the pass waits this many hours before trying the full cost again (one more try the next night). */
export const MEANING_RETRY_AFTER_FAILURE_HOURS = 18;
/** How many principal components the themes are found in. */
export const THEME_COMPONENTS = 10;
/** Memories read from the database in one page. */
const PAGE = 1000;
/** The seeds: the starting directions of the iteration, and the themes' k-means. */
const PCA_SEED = 11;
const THEME_SEED = 7;

// ---------------------------------------------------------------------------
// The layout: pure, from vectors in to points and themes out
// ---------------------------------------------------------------------------

export interface PlacedPoint { id: number; x: number; y: number; cluster: number }
export interface Theme { id: number; label: string; x: number; y: number; size: number }

/** Where a memory was placed last time. */
export interface PriorPoint { x: number; y: number; cluster: number }

export interface Layout {
  /** True when the plane's two leading axes had settled to the tolerance; false when the iteration stopped at its cap. */
  converged: boolean;
  points: PlacedPoint[];
  themes: Theme[];
  /** The share of all the variance in the vectors that the plane keeps. */
  planeExplained: number;
  /** The silhouette of the themes chosen. */
  silhouette: number;
}

/** Give each new theme the id of the earlier theme most of it came from, and a fresh id otherwise. */
export function carryThemeIds(
  ids: number[], assign: ArrayLike<number>, k: number, prior: Map<number, PriorPoint>,
): number[] {
  const sizes = new Array<number>(k).fill(0);
  const overlap = new Map<string, number>();
  let highest = -1;
  for (const p of prior.values()) if (p.cluster > highest) highest = p.cluster;
  for (let i = 0; i < ids.length; i++) {
    sizes[assign[i]]++;
    const was = prior.get(ids[i]);
    if (was) overlap.set(`${assign[i]}:${was.cluster}`, (overlap.get(`${assign[i]}:${was.cluster}`) ?? 0) + 1);
  }
  const pairs = [...overlap].map(([key, n]) => {
    const [next, old] = key.split(":").map(Number);
    return { next, old, n };
  }).sort((a, b) => b.n - a.n || a.next - b.next || a.old - b.old);
  const out = new Array<number>(k).fill(-1);
  const used = new Set<number>();
  for (const { next, old, n } of pairs) {
    if (out[next] !== -1 || used.has(old)) continue;
    // At least a third of the new theme must be the old one, or it is a new theme that happens to share a few memories.
    if (n * 3 < sizes[next]) continue;
    out[next] = old;
    used.add(old);
  }
  // With nothing earlier, the themes are numbered from 0; otherwise a new one takes the next number never used.
  let fresh = highest + 1;
  for (let c = 0; c < k; c++) if (out[c] === -1) out[c] = fresh++;
  return out;
}

/**
 * The picture of `n` memories whose vectors are the rows of `vectors` (n by d; changed in place: it is
 * unit-lengthed, then centred), in order of id. `terms[i]` are memory i's label terms (termsOf), `prior`
 * what last night placed. The same inputs give the same layout, bit for bit.
 */
export async function computeLayout(
  ids: number[], vectors: Float32Array, d: number, terms: string[][], prior: Map<number, PriorPoint>,
  breathe: Breathe = breatheNow,
): Promise<Layout> {
  const n = ids.length;
  if (n === 0) return { converged: true, points: [], themes: [], planeExplained: 0, silhouette: 0 };
  normaliseRows(vectors, n, d);
  const fit = await pca(vectors, n, d, THEME_COMPONENTS, { seed: PCA_SEED, breathe });
  const xy = planeOf(fit.scores, n, fit.components);
  fitToUnitDisc(xy, n);

  // Turn it to match last night's, on the memories in both.
  const both: number[] = [];
  for (let i = 0; i < n; i++) if (prior.has(ids[i])) both.push(i);
  if (both.length >= 3) {
    const fixed = new Float64Array(both.length * 2);
    const moving = new Float64Array(both.length * 2);
    both.forEach((i, j) => {
      const was = prior.get(ids[i])!;
      fixed[j * 2] = was.x; fixed[j * 2 + 1] = was.y;
      moving[j * 2] = xy[i * 2]; moving[j * 2 + 1] = xy[i * 2 + 1];
    });
    applyOrthogonal2(xy, n, procrustes2(fixed, moving, both.length));
  }

  const chosen = await chooseThemes(fit.scores, n, fit.components, { seed: THEME_SEED, breathe });
  const themeIds = carryThemeIds(ids, chosen.assign, chosen.k, prior);
  const labels = labelThemes(terms, chosen.assign, chosen.k);

  const sums = new Float64Array(chosen.k * 2);
  const sizes = new Array<number>(chosen.k).fill(0);
  const points: PlacedPoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = chosen.assign[i];
    sizes[c]++;
    sums[c * 2] += xy[i * 2];
    sums[c * 2 + 1] += xy[i * 2 + 1];
    points[i] = { id: ids[i], x: xy[i * 2], y: xy[i * 2 + 1], cluster: themeIds[c] };
  }
  const themes: Theme[] = [];
  for (let c = 0; c < chosen.k; c++) {
    if (sizes[c] === 0) continue;
    themes.push({ id: themeIds[c], label: labels[c], x: sums[c * 2] / sizes[c], y: sums[c * 2 + 1] / sizes[c], size: sizes[c] });
  }
  themes.sort((a, b) => b.size - a.size || a.id - b.id);
  const kept = fit.explained.slice(0, 2).reduce((s, v) => s + v, 0);
  return { converged: fit.converged, points, themes, planeExplained: kept, silhouette: chosen.silhouette };
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/** What a live memory is: not archived, not superseded. */
const LIVE = `o.archived_at IS NULL AND o.superseded_by IS NULL`;

/** The newest vector of a memory, by the join every query here shares. */
const NEWEST_VECTOR = `
  JOIN LATERAL (
    SELECT em.embedding_model AS model, em.embedding AS vector,
           em.id || '@' || em.xmin::text AS version  -- xmin moves on any update of the row, a restamp or a re-embed included
    FROM embeddings em
    WHERE em.source_type = 'observation' AND em.source_id = o.id
    ORDER BY em.created_at DESC NULLS LAST, em.id LIMIT 1
  ) e ON true`;

interface ModelRow { model: string | null; n: number; digest: string }

export interface MeaningResult {
  /** True when a picture was made and stored; false when the night was skipped. */
  ran: boolean;
  /** Why not: nothing it is made from changed, or it ran too recently. */
  skipped?: "unchanged" | "recent";
  placed: number;
  total: number;
  unembedded: number;
  otherModel: number;
  overCap: number;
  themes: number;
  model: string | null;
  /** Whether the plane's axes settled; true for a skipped night and for an empty picture. */
  converged: boolean;
  ms: number;
}

/** A stored run, for the endpoint and for a skipped night's result. */
export interface MeaningRunRow {
  fingerprint: string;
  model: string | null;
  dimensions: number | null;
  total: number;
  placed: number;
  unembedded: number;
  other_model: number;
  over_cap: number;
  clusters: number;
  duration_ms: number;
  converged: boolean;
  computed_at: Date | string;
}

const resultOf = (r: MeaningRunRow, ran: boolean, skipped?: "unchanged" | "recent"): MeaningResult => ({
  ran, ...(skipped ? { skipped } : {}), placed: r.placed, total: r.total, unembedded: r.unembedded, otherModel: r.other_model,
  overCap: r.over_cap, themes: r.clusters, model: r.model, converged: r.converged, ms: ran ? r.duration_ms : 0,
});

/** The vector text pgvector gives ("[0.1,0.2,...]") into row `at` of `out`. False when it is not `d` finite numbers. */
export function readVector(text: string, d: number, out: Float32Array, at: number): boolean {
  const parts = text.slice(1, -1).split(",");
  if (parts.length !== d) return false;
  const o = at * d;
  for (let k = 0; k < d; k++) {
    const v = Number(parts[k]);
    if (!Number.isFinite(v)) return false;
    out[o + k] = v;
  }
  return true;
}

/**
 * Make tonight's picture, unless there is nothing new to make it from. Writes only the three meaning
 * tables. `force` skips the minimum gap (not the fingerprint: an unchanged mind is not redone).
 */
export async function runMeaningProjection(
  env: Env,
  now: Date = new Date(),
  options: { cap?: number; force?: boolean; breathe?: Breathe } = {},
): Promise<MeaningResult> {
  const { cap = MEANING_CAP, force = false, breathe = breatheNow } = options;
  const started = Date.now();
  const db = dbOf(env);

  // What the picture would be made from: per model, how many live memories have a newest vector in it, and a digest of
  // exactly what the picture reads of them (which memories, their words, which entity and its name, and which version of
  // the vector row). Nothing in the write path stamps a memory's update time (observations.updated_at is not written), so
  // an edit, an entity rename or a re-stamped vector is seen only by this digest.
  const inventory = await withLongScan(env, async (scan) => {
    const rows = await dbOf(scan).many<ModelRow>(`
      SELECT e.model, count(*)::int AS n,
             md5(string_agg(o.id::text || ':' || md5(o.content) || ':' || o.entity_id::text || ':' || COALESCE(en.name, '') || ':' || e.version, ',' ORDER BY o.id)) AS digest
      FROM observations o
      LEFT JOIN entities en ON en.id = o.entity_id
      ${NEWEST_VECTOR}
      WHERE ${LIVE}
      GROUP BY e.model
      ORDER BY e.model NULLS FIRST`);
    const live = await dbOf(scan).one<{ n: number }>(`SELECT count(*)::int AS n FROM observations o WHERE ${LIVE}`);
    return { rows, total: live?.n ?? 0 };
  });

  const named = inventory.rows.filter((r) => r.model);
  // The model most memories are in; a tie goes to the name that sorts first.
  const chosen = [...named].sort((a, b) => b.n - a.n || (a.model! < b.model! ? -1 : 1))[0] ?? null;
  const embedded = inventory.rows.reduce((s, r) => s + r.n, 0);
  const inChosen = chosen?.n ?? 0;
  const placing = Math.min(inChosen, cap);
  const counts = {
    total: inventory.total,
    unembedded: Math.max(0, inventory.total - embedded),
    otherModel: embedded - inChosen,
    overCap: inChosen - placing,
  };

  const fingerprint = createHash("sha256").update(JSON.stringify({
    version: MEANING_VERSION, cap, dimensions: EMBEDDING_DIMENSIONS, total: inventory.total,
    models: inventory.rows.map((r) => [r.model, r.n, r.digest]),
  })).digest("hex");

  const last = await db.one<MeaningRunRow>(`SELECT * FROM meaning_run WHERE id = 1`);
  if (last) {
    const stored = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM meaning_points`);
    if (last.fingerprint === fingerprint && stored?.n === last.placed) return resultOf(last, false, "unchanged");
    const ageMs = now.getTime() - new Date(last.computed_at).getTime();
    if (!force && ageMs >= 0 && ageMs < MEANING_MIN_GAP_HOURS * 3_600_000) return resultOf(last, false, "recent");
  }

  // Nothing to place: the picture is empty, and says so (a memory archived since is no longer in it).
  if (!chosen || placing === 0) {
    await withTx(env, async (tx) => {
      await tx.exec(`DELETE FROM meaning_points`);
      await tx.exec(`DELETE FROM meaning_clusters`);
      await writeRun(tx, { fingerprint, model: chosen?.model ?? null, d: null, ...counts, placed: 0, themes: 0, converged: true, ms: Date.now() - started, now });
    });
    return { ran: true, placed: 0, ...counts, themes: 0, model: chosen?.model ?? null, converged: true, ms: Date.now() - started };
  }

  // Read the newest `placing` of them, a page at a time, keeping only the vector and the label terms.
  const d = EMBEDDING_DIMENSIONS;
  const vectors = new Float32Array(placing * d);
  const ids: number[] = [];
  const terms: string[][] = [];
  let skippedBad = 0;
  await withLongScan(env, async (scan) => {
    let below = 2_147_483_647;
    while (ids.length < placing) {
      const page = await dbOf(scan).many<{ id: number; entity: string | null; content: string; v: string }>(`
        SELECT o.id, en.name AS entity, o.content, e.vector::text AS v
        FROM observations o
        LEFT JOIN entities en ON en.id = o.entity_id
        ${NEWEST_VECTOR}
        WHERE ${LIVE} AND o.id < $1 AND e.model = $2
        ORDER BY o.id DESC LIMIT $3`, [below, chosen.model, Math.min(PAGE, placing - ids.length)]);
      if (page.length === 0) break;
      for (const row of page) {
        below = row.id;
        if (!readVector(String(row.v), d, vectors, ids.length)) { skippedBad++; continue; }
        ids.push(row.id);
        terms.push(termsOf(row.entity, String(row.content ?? "")));
      }
      await breathe();
    }
  });
  const n = ids.length;
  // A vector that could not be read is counted with the other-space ones. A memory archived while the pages were being read
  // is simply not here: the fingerprint was taken before, so the next night sees the change and makes the picture again.
  counts.otherModel += skippedBad;
  // They came off the database newest first; the layout wants them in id order, so it is the same whichever page they came from.
  ids.reverse();
  terms.reverse();
  const swap = new Float32Array(d);
  for (let lo = 0, hi = n - 1; lo < hi; lo++, hi--) {
    swap.set(vectors.subarray(lo * d, (lo + 1) * d));
    vectors.copyWithin(lo * d, hi * d, (hi + 1) * d);
    vectors.set(swap, hi * d);
  }

  const prior = new Map<number, PriorPoint>();
  for (const p of await db.many<{ memory_id: number; x: number; y: number; cluster: number }>(`SELECT memory_id, x, y, cluster FROM meaning_points`)) {
    prior.set(Number(p.memory_id), { x: Number(p.x), y: Number(p.y), cluster: Number(p.cluster) });
  }

  const layout = await computeLayout(ids, vectors.subarray(0, n * d), d, terms, prior, breathe);

  await withTx(env, async (tx) => {
    await tx.exec(`DELETE FROM meaning_points`);
    await tx.exec(`DELETE FROM meaning_clusters`);
    const at = now.toISOString();
    if (layout.themes.length) {
      await tx.exec(
        `INSERT INTO meaning_clusters (id, label, x, y, size, computed_at) VALUES ${tuples(layout.themes.length, 6)}`,
        layout.themes.flatMap((t) => [t.id, t.label, t.x, t.y, t.size, at]),
      );
    }
    for (let from = 0; from < layout.points.length; from += 2000) {
      const batch = layout.points.slice(from, from + 2000);
      await tx.exec(
        `INSERT INTO meaning_points (memory_id, x, y, cluster, computed_at) VALUES ${tuples(batch.length, 5)}`,
        batch.flatMap((p) => [p.id, p.x, p.y, p.cluster, at]),
      );
    }
    await writeRun(tx, { fingerprint, model: chosen.model, d, ...counts, placed: n, themes: layout.themes.length, converged: layout.converged, ms: Date.now() - started, now });
  });
  return { ran: true, placed: n, ...counts, themes: layout.themes.length, model: chosen.model, converged: layout.converged, ms: Date.now() - started };
}

async function writeRun(
  tx: { exec(sql: string, params?: readonly unknown[]): Promise<number> },
  r: {
    fingerprint: string; model: string | null; d: number | null; total: number; placed: number; unembedded: number;
    otherModel: number; overCap: number; themes: number; converged: boolean; ms: number; now: Date;
  },
): Promise<void> {
  await tx.exec(
    `INSERT INTO meaning_run (id, fingerprint, model, dimensions, total, placed, unembedded, other_model, over_cap, clusters, converged, duration_ms, computed_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (id) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, model = EXCLUDED.model, dimensions = EXCLUDED.dimensions,
       total = EXCLUDED.total, placed = EXCLUDED.placed, unembedded = EXCLUDED.unembedded, other_model = EXCLUDED.other_model,
       over_cap = EXCLUDED.over_cap, clusters = EXCLUDED.clusters, converged = EXCLUDED.converged, duration_ms = EXCLUDED.duration_ms, computed_at = EXCLUDED.computed_at`,
    [r.fingerprint, r.model, r.d, r.total, r.placed, r.unembedded, r.otherModel, r.overCap, r.themes, r.converged, r.ms, r.now.toISOString()],
  );
}

/**
 * Did the Meaning projection fail in the last MEANING_RETRY_AFTER_FAILURE_HOURS? Read from the night log, which records every
 * failed pass of every earlier tick. The stage does not try again until then, so a failure that would repeat (a bad vector, a
 * table that cannot be written) costs one attempt a night, not one every 30 minutes.
 */
export async function meaningFailedRecently(env: Env, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - MEANING_RETRY_AFTER_FAILURE_HOURS * 3_600_000).toISOString();
  const row = await dbOf(env).one<{ n: number }>(
    `SELECT count(*)::int AS n FROM night_log WHERE pass = $1 AND NOT ok AND tick_at > $2`, [PASS.meaning, since],
  );
  return (row?.n ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Reading it back (the endpoint; never computes)
// ---------------------------------------------------------------------------

export interface MeaningRead {
  computedAt: string | null;
  model: string | null;
  placed: number;
  total: number;
  unembedded: number;
  /** Memories whose vector is of another model than the one the picture is in. */
  otherModel: number;
  /** Memories left out because there are more than the cap. */
  overCap: number;
  points: Array<{ id: number; x: number; y: number; cluster: number }>;
  clusters: Array<{ id: number; label: string; x: number; y: number; size: number }>;
  /** Present when there is no picture to show, or something about it a reader should know. */
  note?: string;
}

const round = (v: unknown): number => Math.round(Number(v) * 1e4) / 1e4;

/** The stored picture, as the endpoint gives it. Reads three tables and writes nothing. */
export async function readMeaning(env: Env): Promise<MeaningRead> {
  // One snapshot for all three tables, so a night's replacement that lands between them cannot give a run row of one night
  // and points of another. Read-only, so it can take no lock and write nothing.
  const seen = await dbOf(env).connection(async (conn) => {
    await conn.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const run = await conn.one<MeaningRunRow>(`SELECT * FROM meaning_run WHERE id = 1`);
      if (!run) {
        await conn.exec("COMMIT");
        return null;
      }
      const points = await conn.many<{ memory_id: number; x: number; y: number; cluster: number }>(`SELECT memory_id, x, y, cluster FROM meaning_points ORDER BY memory_id`);
      const clusters = await conn.many<{ id: number; label: string; x: number; y: number; size: number }>(`SELECT id, label, x, y, size FROM meaning_clusters ORDER BY size DESC, id`);
      await conn.exec("COMMIT");
      return { run, points, clusters };
    } catch (e) {
      await conn.exec("ROLLBACK").catch(() => conn.discard(e));
      throw e;
    }
  });
  if (!seen) {
    return {
      computedAt: null, model: null, placed: 0, total: 0, unembedded: 0, otherModel: 0, overCap: 0, points: [], clusters: [],
      note: "The Meaning picture has not been made for this mind yet. It is made at night, from the vectors already stored, once the mind has turned meaning_projection on.",
    };
  }
  const { run, points, clusters } = seen;
  const read: MeaningRead = {
    computedAt: new Date(run.computed_at).toISOString(),
    model: run.model,
    // As the run recorded it, with the points as they stand in the same snapshot (a memory deleted since has taken its point).
    placed: run.placed,
    total: run.total,
    unembedded: run.unembedded,
    otherModel: run.other_model,
    overCap: run.over_cap,
    points: points.map((p) => ({ id: Number(p.memory_id), x: round(p.x), y: round(p.y), cluster: Number(p.cluster) })),
    clusters: clusters.map((c) => ({ id: Number(c.id), label: c.label, x: round(c.x), y: round(c.y), size: Number(c.size) })),
  };
  if (run.placed === 0) read.note = "No live memory of this mind had a vector when the picture was last made, so there is nothing to place.";
  else if (run.over_cap > 0) read.note = `The picture holds the newest ${run.placed} memories; ${run.over_cap} older ones with vectors were left out to keep the work bounded.`;
  return read;
}
