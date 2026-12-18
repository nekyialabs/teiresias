/**
 * The cue's index, made at night (docs/cue.md, "The index"; migration 0031): a small map of what a mind keeps, so the mind can know what
 * is in its memory without having to think to search for it.
 *
 * A mind of thousands of memories cannot hold them in view, and the cue's name hint (shared/cue-hint.ts) only speaks when a message names
 * one of its things: a message about a topic, which is most of what journals hold, names none. The index gives both a fixed-size layer
 * over the whole memory, made from what is already stored:
 *
 *   topics   the mind's own live observations and journals (live as the cue means it, shared/cue-live.ts), gathered by meaning in the
 *            stored vectors: unit length, principal components (CUE_INDEX_COMPONENTS), then k-means with about one topic for every
 *            CUE_INDEX_MEMORIES_PER_TOPIC memories (CUE_INDEX_TOPICS_MIN to CUE_INDEX_TOPICS_MAX), the same arithmetic as the Meaning
 *            picture's themes (meaning-math.ts), seeded, so the same memories give the same topics. Each is labelled from its own
 *            words (meaning-labels.ts, as the themes are), and keeps its trip words (tripWords): the words a message must hold
 *            CUE_INDEX_TRIP_MIN of to point at it. Neither is ever a thing's name (nameWordsOf: a thing is the name hint's to point
 *            at, and a name on the always-here list must never be pointed at), so a topic is labelled by what its memories say, not
 *            whom they are about. A topic smaller than CUE_INDEX_MIN_TOPIC, or with no distinctive word, is left out, and two topics
 *            with the same label are one (mergeSameLabel): the reader could not tell them apart.
 *   things   the busiest things the mind keeps, by how many of its live memories are on them or about them, counted exactly as the name
 *            hint counts them (cue-hint.ts readFacts), the first CUE_INDEX_THINGS_KEPT. The mind's own self is not among them.
 *
 * Once a local night (keyed as a dream is: from 22:00 it is the next date), for a mind whose `cue_index` switch is on (the stage asks;
 * with the switch off it empties the index, and after a failure it waits for the next night: cueIndexFailedTonight). Everything is made
 * again and replaces what was there, in one transaction, with a new version for the hint's copy of the topics. No model is called,
 * nothing is embedded and nothing leaves the machine: it reads stored vectors, words and counts. A memory with no vector, or one of
 * another model than most, is not in a topic (it is counted in `live`), and a mind with fewer than CUE_INDEX_MIN_MEMORIES embedded
 * memories gets things and no topics.
 *
 * Bounded: at most CUE_INDEX_CAP memories (the newest) are read for the topics, about 61 MB of vectors at the cap; the loops hand the
 * event loop back as they go (breathe). At 4,000 memories the arithmetic takes a few seconds. Every whole-table read runs on a long scan's
 * own session (withLongScan), the things' counts too, so the pool's statement limit cannot stop it after the arithmetic is done.
 */

import type { Env } from "../types";
import { dbOf, tuples } from "../db";
import { withTx } from "../memory/tx";
import { loadScanThings } from "../memory/name-links";
import { withLongScan } from "../shared/long-scan";
import { EMBEDDING_DIMENSIONS } from "../shared/embedding-models";
import { CUE_JOURNAL_LIVE, CUE_OBSERVATION_LIVE } from "../shared/cue-live";
import { readFacts } from "../shared/cue-hint";
import { isNameWord, nameWordsOf, newIndexVersion } from "../shared/cue-index";
import { commonEnglish } from "../shared/common-english";
import { NO_LABEL, sameStem } from "../shared/word-forms";
import { PASS } from "./night-log";
import {
  CUE_INDEX_CAP, CUE_INDEX_COMPONENTS, CUE_INDEX_MEMORIES_PER_TOPIC, CUE_INDEX_MIN_MEMORIES, CUE_INDEX_MIN_TOPIC, CUE_INDEX_THINGS_KEPT,
  CUE_INDEX_TOPICS_MAX, CUE_INDEX_TOPICS_MIN, CUE_INDEX_TRIP_CHARS, CUE_INDEX_TRIP_PURITY, CUE_INDEX_TRIP_RATE, CUE_INDEX_TRIP_WORDS,
} from "../shared/cue-defaults";
import { localDay, mindTimeZone, nightDateFor } from "../shared/time";
import { breatheNow, kmeans, normaliseRows, pca, type Breathe, type Kmeans } from "./meaning-math";
import { labelThemes, termsOf } from "./meaning-labels";
import { readVector } from "./meaning";

/** The seeds: the starting directions of the components, and the topics' k-means. */
const PCA_SEED = 23;
const TOPIC_SEED = 29;
/** Memories read in one statement. */
const PAGE = 500;

export interface CueIndexResult {
  /** True when the index was made and stored; false when it was already made this night. */
  ran: boolean;
  skipped?: "tonight";
  /** Memories the topics were made from. */
  memories: number;
  /** Live observations and journals in all, embedded or not. */
  live: number;
  overCap: number;
  topics: number;
  things: number;
  model: string | null;
  ms: number;
}

/** One live memory with a vector, as the pass first lists it (no vector, no words yet). */
interface Listed {
  kind: "observation" | "journal";
  id: number;
  vid: string;
  model: string | null;
  /** Null when the row has no date: such a memory gives its topic no day, and is the first left out over the cap. */
  first: Date | null;
  last: Date | null;
}

/** How many topics for n memories: about one for every CUE_INDEX_MEMORIES_PER_TOPIC, within the bounds, and never more than a fifth of them. */
export function topicCount(n: number): number {
  if (n < CUE_INDEX_MIN_MEMORIES) return 0;
  const k = Math.round(n / CUE_INDEX_MEMORIES_PER_TOPIC);
  return Math.max(1, Math.min(Math.max(CUE_INDEX_TOPICS_MIN, Math.min(k, CUE_INDEX_TOPICS_MAX)), Math.floor(n / 5)));
}

/** "w:" terms are words (termsOf). The index reads no "e:" term (a thing's name): it never asks termsOf for one. */
const WORD_TERM = "w:";

/**
 * A memory's terms as the index reads them: its words (termsOf, with no thing's name), less every word that stands for a live thing's
 * name or alias (nameWordsOf). So no label and no trip word is ever a name.
 */
export function indexTermsOf(content: string, nameWords: ReadonlySet<string>): string[] {
  return termsOf(null, content).filter((t) => !t.startsWith(WORD_TERM) || !isNameWord(t.slice(WORD_TERM.length), nameWords));
}

/** A topic before it is stored. */
export interface MadeTopic {
  label: string;
  words: string[];
  memories: number;
  journals: number;
  first: Date | null;
  last: Date | null;
}

/**
 * Topics with the same label made one: their memories and journals added, their days spanned, their trip words the larger topic's first,
 * then the other's not already said (sameStem), at most CUE_INDEX_TRIP_WORDS. A label is then a topic's own, and so is its key in the
 * hint's seen set (topicKey). Order as given, each merged topic where the first of its label was. Pure.
 */
export function mergeSameLabel(topics: readonly MadeTopic[]): MadeTopic[] {
  const byLabel = new Map<string, MadeTopic[]>();
  for (const t of topics) byLabel.set(t.label, [...(byLabel.get(t.label) ?? []), t]);
  const out: MadeTopic[] = [];
  for (const group of byLabel.values()) {
    const ordered = [...group].sort((a, b) => b.memories - a.memories);
    const words: string[] = [];
    for (const t of ordered) for (const w of t.words) if (words.length < CUE_INDEX_TRIP_WORDS && !words.some((x) => sameStem(x, w))) words.push(w);
    const days = (pick: (t: MadeTopic) => Date | null, later: boolean): Date | null =>
      ordered.map(pick).filter((d): d is Date => d !== null).reduce<Date | null>((a, d) => (!a || (later ? d > a : d < a) ? d : a), null);
    out.push({
      label: ordered[0].label, words, memories: ordered.reduce((n, t) => n + t.memories, 0), journals: ordered.reduce((n, t) => n + t.journals, 0),
      first: days((t) => t.first, false), last: days((t) => t.last, true),
    });
  }
  return out;
}

/** How long after a failed pass the stage looks for it: longer than any night, so tonight's failure is always found. */
const FAILED_LOOK_BACK_HOURS = 36;

/**
 * Whether the index's pass failed this local night, read from the night log, which records every failed pass: "no"; "just-failed", when
 * the failure was in the last tick before this one; or "still-held", for every tick after that. The stage then waits for the next night,
 * as the Meaning projection waits after a failure (meaningFailedRecently): a failure that would repeat costs one attempt a night, not the
 * whole read and arithmetic every 30 minutes. It says it is waiting once, at "just-failed", not at every tick of the night. A tick's
 * rows are written at its end (night-log.ts), all at its own time, so the last tick before this one is the newest time before `now`.
 */
export type CueIndexHeld = "no" | "just-failed" | "still-held";

export async function cueIndexFailedTonight(env: Env, now: Date): Promise<CueIndexHeld> {
  const zone = mindTimeZone(env);
  const since = new Date(now.getTime() - FAILED_LOOK_BACK_HOURS * 3_600_000).toISOString();
  const db = dbOf(env);
  const rows = await db.many<{ tick_at: Date | string }>(
    `SELECT tick_at FROM night_log WHERE pass = $1 AND NOT ok AND tick_at > $2 AND tick_at < $3`, [PASS.cueIndex, since, now.toISOString()]);
  const night = nightDateFor(now, zone);
  const tonight = rows.map((r) => dateOrNull(r.tick_at)).filter((at): at is Date => at !== null && nightDateFor(at, zone) === night);
  if (!tonight.length) return "no";
  const failed = Math.max(...tonight.map((at) => at.getTime()));
  const last = await db.one<{ at: Date | string | null }>(`SELECT max(tick_at) AS at FROM night_log WHERE tick_at < $1`, [now.toISOString()]);
  const lastTick = dateOrNull(last?.at);
  return !lastTick || lastTick.getTime() <= failed ? "just-failed" : "still-held";
}

/**
 * Each topic's trip words, from the same terms its label is made from. A word qualifies when it is at least CUE_INDEX_TRIP_CHARS long and
 * not a number, at least two of the topic's memories hold it and at least CUE_INDEX_TRIP_RATE of them, and at least CUE_INDEX_TRIP_PURITY
 * of its use (its rate summed over the topics) is in this topic. Best first (rate times purity, as a label term is scored), a plural of a
 * word already taken left out, at most CUE_INDEX_TRIP_WORDS. Pure: the same terms give the same words.
 */
export function tripWords(termsByMemory: readonly string[][], assign: ArrayLike<number>, k: number): string[][] {
  const sizes = new Array<number>(k).fill(0);
  const counts: Array<Map<string, number>> = Array.from({ length: k }, () => new Map());
  for (let i = 0; i < termsByMemory.length; i++) {
    const c = assign[i];
    sizes[c]++;
    for (const t of termsByMemory[i]) if (t.startsWith(WORD_TERM)) counts[c].set(t, (counts[c].get(t) ?? 0) + 1);
  }
  const totalRate = new Map<string, number>();
  for (let c = 0; c < k; c++) for (const [t, n] of counts[c]) totalRate.set(t, (totalRate.get(t) ?? 0) + n / sizes[c]);
  const out: string[][] = [];
  for (let c = 0; c < k; c++) {
    const scored: Array<{ word: string; score: number }> = [];
    for (const [term, n] of counts[c]) {
      const word = term.slice(WORD_TERM.length);
      if (n < 2 || word.length < CUE_INDEX_TRIP_CHARS || /^\p{N}+$/u.test(word)) continue;
      const rate = n / sizes[c];
      const purity = rate / (totalRate.get(term) ?? rate);
      if (rate < CUE_INDEX_TRIP_RATE || purity < CUE_INDEX_TRIP_PURITY) continue;
      scored.push({ word, score: rate * purity });
    }
    scored.sort((a, b) => b.score - a.score || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
    const words: string[] = [];
    for (const { word } of scored) {
      if (words.some((w) => sameStem(w, word))) continue;
      words.push(word);
      if (words.length >= CUE_INDEX_TRIP_WORDS) break;
    }
    out.push(words);
  }
  return out;
}

/** A date from the database, or null for none (never 1970). */
function dateOrNull(v: Date | string | null | undefined): Date | null {
  if (v === null || v === undefined) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The newest vector of a memory, by the join meaning.ts uses: `kind` is the embeddings' source_type, `m` the memory's alias. */
const newestVector = (kind: "observation" | "journal", m: string): string => `
  JOIN LATERAL (
    SELECT em.embedding_model AS model, em.id AS vid
    FROM embeddings em
    WHERE em.source_type = '${kind}' AND em.source_id = ${m}.id
    ORDER BY em.created_at DESC NULLS LAST, em.id LIMIT 1
  ) e ON true`;

/**
 * Make tonight's index, unless it was made this night already. Writes only the three index tables. `force` makes it again whatever
 * night it was made (for a test, or a person who wants it now).
 */
export async function runCueIndex(
  env: Env,
  now: Date = new Date(),
  options: { cap?: number; force?: boolean; breathe?: Breathe } = {},
): Promise<CueIndexResult> {
  const { cap = CUE_INDEX_CAP, force = false, breathe = breatheNow } = options;
  const started = Date.now();
  const db = dbOf(env);
  const zone = mindTimeZone(env);
  const night = nightDateFor(now, zone);

  const last = await db.one<{ night: string | null; memories: number; live: number; over_cap: number; topics: number; things: number; model: string | null }>(
    `SELECT to_char(night, 'YYYY-MM-DD') AS night, memories, live, over_cap, topics, things, model FROM cue_index_run WHERE id = 1`);
  if (last && last.night === night && !force) {
    return {
      ran: false, skipped: "tonight", memories: Number(last.memories), live: Number(last.live), overCap: Number(last.over_cap),
      topics: Number(last.topics), things: Number(last.things), model: last.model ?? null, ms: 0,
    };
  }

  // Every live memory that has a vector, with the model it is in and its days; and how many live memories there are in all.
  const { listed, live } = await withLongScan(env, async (scan) => {
    const q = dbOf(scan);
    const rows = await q.many<{ kind: "observation" | "journal"; id: number; vid: string; model: string | null; first: Date | string; last: Date | string }>(`
      SELECT 'observation' AS kind, o.id, e.vid, e.model, o.added_at AS first, GREATEST(o.added_at, o.touched_at) AS last
        FROM observations o ${newestVector("observation", "o")}
       WHERE ${CUE_OBSERVATION_LIVE}
      UNION ALL
      SELECT 'journal' AS kind, j.id, e.vid, e.model, j.created_at AS first, j.created_at AS last
        FROM journals j ${newestVector("journal", "j")}
       WHERE ${CUE_JOURNAL_LIVE}`);
    const count = await q.one<{ n: number }>(`
      SELECT (SELECT count(*) FROM observations WHERE ${CUE_OBSERVATION_LIVE})::int + (SELECT count(*) FROM journals WHERE ${CUE_JOURNAL_LIVE})::int AS n`);
    return {
      listed: rows.map((r): Listed => ({
        kind: r.kind, id: Number(r.id), vid: String(r.vid), model: r.model ?? null, first: dateOrNull(r.first), last: dateOrNull(r.last ?? r.first),
      })),
      live: Number(count?.n ?? 0),
    };
  });

  // The model most of them are in (a vector of another model is in another space); a tie goes to the name that sorts first.
  const byModel = new Map<string, number>();
  for (const m of listed) if (m.model) byModel.set(m.model, (byModel.get(m.model) ?? 0) + 1);
  const model = [...byModel].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  // Newest first, a memory with no date after every dated one.
  const inModel = listed.filter((m) => m.model === model)
    .sort((a, b) => (b.last?.getTime() ?? -Infinity) - (a.last?.getTime() ?? -Infinity) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || b.id - a.id);
  const chosen = inModel.slice(0, cap);
  const overCap = inModel.length - chosen.length;

  // The live things, the self too: their names and aliases are never a topic's word, and all but the self are counted below.
  const { things: scanThings } = await withLongScan(env, (scan) => loadScanThings(dbOf(scan)));
  const nameWords = nameWordsOf(scanThings.flatMap((t) => [t.name, ...(t.aliases ?? [])]), commonEnglish(), false);

  // Their vectors and words, a page at a time. A memory archived or deleted since it was listed is simply not here.
  const d = EMBEDDING_DIMENSIONS;
  const vectors = new Float32Array(chosen.length * d);
  const kept: Listed[] = [];
  const terms: string[][] = [];
  if (topicCount(chosen.length) > 0) {
    await withLongScan(env, async (scan) => {
      const q = dbOf(scan);
      for (let from = 0; from < chosen.length; from += PAGE) {
        const page = chosen.slice(from, from + PAGE);
        const [vecs, obs, jours] = await Promise.all([
          q.many<{ id: string; v: string }>(`SELECT id, embedding::text AS v FROM embeddings WHERE id = ANY($1::text[])`, [page.map((m) => m.vid)]),
          q.many<{ id: number; content: string }>(`SELECT id, content FROM observations WHERE id = ANY($1::int[])`,
            [page.filter((m) => m.kind === "observation").map((m) => m.id)]),
          q.many<{ id: number; content: string }>(`SELECT id, content FROM journals WHERE id = ANY($1::int[])`,
            [page.filter((m) => m.kind === "journal").map((m) => m.id)]),
        ]);
        const vecOf = new Map(vecs.map((r) => [String(r.id), String(r.v)]));
        const obsOf = new Map(obs.map((r) => [Number(r.id), r]));
        const jourOf = new Map(jours.map((r) => [Number(r.id), r]));
        for (const m of page) {
          const text = vecOf.get(m.vid);
          const row = m.kind === "observation" ? obsOf.get(m.id) : jourOf.get(m.id);
          if (!text || !row || !readVector(text, d, vectors, kept.length)) continue;
          kept.push(m);
          terms.push(indexTermsOf(String(row.content ?? ""), nameWords));
        }
        await breathe();
      }
    });
  }

  // The topics: components, then k-means from two seeds, keeping the tighter.
  const n = kept.length;
  const k = topicCount(n);
  let topics: MadeTopic[] = [];
  if (k > 0) {
    const rows = vectors.subarray(0, n * d);
    normaliseRows(rows, n, d);
    const fit = await pca(rows, n, d, Math.min(CUE_INDEX_COMPONENTS, n - 1), { seed: PCA_SEED, breathe });
    let best: Kmeans | null = null;
    for (let restart = 0; restart < 2; restart++) {
      const run = await kmeans(fit.scores, n, fit.components, k, { seed: TOPIC_SEED + restart * 13, breathe });
      if (!best || run.inertia < best.inertia) best = run;
    }
    const assign = best!.assign;
    const labels = labelThemes(terms, assign, best!.k);
    const words = tripWords(terms, assign, best!.k);
    const gathered: MadeTopic[] = Array.from({ length: best!.k }, (_, c) => ({ label: labels[c], words: words[c], memories: 0, journals: 0, first: null, last: null }));
    for (let i = 0; i < n; i++) {
      const t = gathered[assign[i]];
      const m = kept[i];
      t.memories++;
      if (m.kind === "journal") t.journals++;
      if (m.first && (!t.first || m.first < t.first)) t.first = m.first;
      if (m.last && (!t.last || m.last > t.last)) t.last = m.last;
    }
    topics = mergeSameLabel(gathered.filter((t) => t.memories >= CUE_INDEX_MIN_TOPIC && t.label !== NO_LABEL));
    topics.sort((a, b) => b.memories - a.memories || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  }

  // The busiest things, counted as the name hint counts them, on the long scan's session (a whole-mind count). The self is never among them.
  const candidates = scanThings.filter((t) => !t.self).map((t) => t.id);
  const facts = await withLongScan(env, (scan) => readFacts(scan, candidates));
  const busiest = [...facts.values()].filter((f) => f.kept > 0)
    .sort((a, b) => b.kept - a.kept || (b.lastTouched ?? "").localeCompare(a.lastTouched ?? "") || a.id - b.id)
    .slice(0, CUE_INDEX_THINGS_KEPT);

  const at = now.toISOString();
  const day = (x: Date | null): string | null => (x && !Number.isNaN(x.getTime()) ? localDay(x, zone) : null);
  const ms = Date.now() - started;
  await withTx(env, async (tx) => {
    await tx.exec(`DELETE FROM cue_index_topics`);
    await tx.exec(`DELETE FROM cue_index_things`);
    if (topics.length) {
      await tx.exec(
        `INSERT INTO cue_index_topics (id, label, words, memories, journals, first_day, last_day, computed_at)
         SELECT id::int, label, string_to_array(words, E'\\x1f'), memories::int, journals::int, first_day::date, last_day::date, computed_at::timestamptz
           FROM (VALUES ${tuples(topics.length, 8)}) AS v (id, label, words, memories, journals, first_day, last_day, computed_at)`,
        topics.flatMap((t, i) => [i + 1, t.label, t.words.join("\x1f"), t.memories, t.journals, day(t.first), day(t.last), at]),
      );
    }
    if (busiest.length) {
      await tx.exec(
        `INSERT INTO cue_index_things (entity_id, place, kept, last_day, computed_at)
         SELECT entity_id::int, place::int, kept::int, last_day::date, computed_at::timestamptz
           FROM (VALUES ${tuples(busiest.length, 5)}) AS v (entity_id, place, kept, last_day, computed_at)
          WHERE EXISTS (SELECT 1 FROM entities e WHERE e.id = v.entity_id::int)`,
        busiest.flatMap((f, i) => [f.id, i + 1, f.kept, f.lastTouched, at]),
      );
    }
    await tx.exec(
      `INSERT INTO cue_index_run (id, night, model, memories, live, over_cap, topics, things, duration_ms, version, computed_at)
       VALUES (1, $1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET night = EXCLUDED.night, model = EXCLUDED.model, memories = EXCLUDED.memories, live = EXCLUDED.live,
         over_cap = EXCLUDED.over_cap, topics = EXCLUDED.topics, things = EXCLUDED.things, duration_ms = EXCLUDED.duration_ms,
         version = EXCLUDED.version, computed_at = EXCLUDED.computed_at`,
      [night, model, n, live, overCap, topics.length, busiest.length, ms, newIndexVersion(), at],
    );
  });
  return { ran: true, memories: n, live, overCap, topics: topics.length, things: busiest.length, model, ms };
}
