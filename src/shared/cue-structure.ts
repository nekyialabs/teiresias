/**
 * The structure lane of the cue, for the dry run only (docs/cue.md, "The structure lane (dry run only)").
 *
 * The hub cue finds candidates by what a message MEANS (an embedding, fused with a word search). This lane finds them by what the
 * message NAMES: it scans the message for the mind's things by name and alias (the night's name scanner, memory/name-scan.ts), and
 * walks the graph from each: the memories linked to the thing, the observations filed on it, and the memories linked to a thing one
 * relation away. Nothing here is live: a live cue never calls it, no switch turns it on, and a dry call that asks for it
 * ("lanes": "structure") is read-only like the rest of the dry run (it writes nothing, marks nothing seen, counts nothing).
 *
 *   readStructure  the reading: anchors, relations, links, rows, the rows' own vectors against the message's vector. Read-only.
 *   rankStructure  the ranking, pure: the score of each way a row was reached, the wide-anchor rule, the final score, the top three.
 *
 * Pinned (first guesses for the 6a dry run, not tuned; the numbers are in cue-defaults.ts, STRUCTURE_*):
 *   s      = role weight x hop factor x recency x salience, for each way (why) a row was reached; a row keeps its highest s and lists every why.
 *   final  = s x cosine (the row's own vector against the message's query vector; a negative cosine counts 0; no vector, or no query
 *            vector at all, counts 0.5 in its place).
 *   A wide anchor (a person or an AI mind, `peer_ai`, or one reaching more than STRUCTURE_WIDE_ANCHOR_ROWS rows) does not rank a row on its own: a row all of
 *   whose whys come from wide anchors is kept only when a second, different anchor reaches it, or its cosine is at least the cue's strong bar.
 *
 * Links and relations are read as they are NOW. Only the memories are put back to `as_of` (each kind by its own creation column).
 */

import { dbOf } from "../db";
import type { Env } from "../types";
import { aboutKindLabel, aboutKindSpec, type AboutTable } from "../memory/memory-entities";
import { loadScanThings } from "../memory/name-links";
import { buildNameScanner } from "../memory/name-scan";
import { toSql } from "../vectors";
import { vectorModel } from "./embedding-models";
import {
  CUE_GATE_HOUSE, cueBarsForModel, STRUCTURE_HOP_DATED_BOOST, STRUCTURE_HOP_DATED_DAYS, STRUCTURE_HOP_STRENGTH_DEFAULT, STRUCTURE_POOL_PER_ENTITY,
  STRUCTURE_RECENCY_HALF_LIFE_DAYS, STRUCTURE_RELATIONS_CAP, STRUCTURE_ROLE_WEIGHT, STRUCTURE_TOP, STRUCTURE_WIDE_ANCHOR_ROWS,
} from "./cue-defaults";
import { CUE_JOURNAL_LIVE, CUE_OBSERVATION_LIVE } from "./cue-live";

export type StructureRole = "about" | "on" | "mentions" | "hop";

/** One way a row was reached: from which anchor, how, and for a hop through which relation. */
export interface StructureWhy {
  anchor_id: number;
  anchor: string;
  role: StructureRole;
  /** A hop: the relation's type, the thing it leads through (`via`), its strength (null: the relations table keeps none today) and its date, when it has one. */
  relation?: string;
  via?: string;
  strength?: number | null;
  dated?: string;
}

export interface StructureAnchor {
  id: number;
  name: string;
  type: string;
  wide: boolean;
  /** How many rows of the pool this anchor reaches, by any way. */
  rows: number;
}

export interface StructureCandidate {
  /** The vector id the dry run uses for a candidate (obs-3-412, journal-12), extended: event-N, lesson-N, thread-ID, identity-N, img-N; a kind with no vector: prediction-N, want-N, tension-ID, compass-N, feeling-N. */
  id: string;
  kind: string;
  rank: number;
  /** The final score: s x cosine. */
  score: number;
  /** The structure score, the best of the row's whys. */
  s: number;
  /** The row's own cosine to the message, or null (no vector, or no query vector at all: the final score used 0.5). */
  cosine: number | null;
  /** The row's words formatted as the cue would print them. */
  line: string;
  /** The day `line` shows (or null) and the cut words it shows, with no kind or id: what a blind sheet prints. */
  day: string | null;
  words: string;
  why: StructureWhy[];
}

export type StructureSilent = "no-anchor" | "nothing-passed" | "too-short" | "timeout" | "error" | null;

export interface StructureBlock {
  anchors: StructureAnchor[];
  skipped_names: Array<{ name: string; reason: string; count: number }>;
  /** Links and relations are read as they are now; only the memories are put back to as_of. */
  graph_as_of: "now";
  /** "query": rows were scored by their own cosine to the message's vector. "none": there was no query vector (embedding off, or the embedder down), every row used 0.5. */
  cosine: "query" | "none";
  /** Rows dropped by the wide-anchor rule. */
  dropped_wide: number;
  silent: StructureSilent;
  candidates: StructureCandidate[];
  /**
   * Only when the dry run asked for it (`pool: true`): every row the lane reached for this message, by id, with no words. The rows it
   * kept, best first, each with its place in that order (`place` 1, 2, 3 are the candidates), then the rows the wide-anchor rule dropped
   * (`dropped_wide: true`, no score and no place). For checking reachability: whether a given memory is in the pool at all, and how it got there.
   */
  pool?: StructurePoolRow[];
}

/** One row of the pool, as `pool: true` lists it: ids and numbers only, never the row's words. */
export interface StructurePoolRow {
  id: string;
  kind: string;
  /** Its place among the kept rows (1 is the top candidate), or null when the wide-anchor rule dropped it. */
  place: number | null;
  /** The final score (s x cosine), or null when dropped. */
  score: number | null;
  s: number;
  cosine: number | null;
  dropped_wide: boolean;
  why: StructureWhy[];
}

/** A row of the pool, before scoring: what it is, when it was made, its own salience (0..1, 1 when the kind has none), its printed line, and every way it was reached. */
export interface PoolRow {
  id: string;
  kind: string;
  createdAt: Date;
  salience: number;
  line: string;
  day: string | null;
  words: string;
  whys: StructureWhy[];
}

const DAY_MS = 86_400_000;

/** The hop factor of a way of reaching a row: 1 for a way that is not a hop; for a hop the relation's strength (0.5 when it has none), more when the relation is dated near `as_of`. */
export function hopFactor(why: StructureWhy, asOf: Date): number {
  if (why.role !== "hop") return 1;
  const strength = typeof why.strength === "number" && Number.isFinite(why.strength) ? Math.min(1, Math.max(0, why.strength)) : STRUCTURE_HOP_STRENGTH_DEFAULT;
  if (why.dated) {
    const dated = new Date(why.dated);
    if (!Number.isNaN(dated.getTime()) && Math.abs(dated.getTime() - asOf.getTime()) <= STRUCTURE_HOP_DATED_DAYS * DAY_MS) return strength * STRUCTURE_HOP_DATED_BOOST;
  }
  return strength;
}

/** 0.5 ^ (age in days at as_of / the half-life). A row made after as_of (it cannot be in the pool) counts as new. */
export function recencyFactor(createdAt: Date, asOf: Date): number {
  const days = Math.max(0, (asOf.getTime() - createdAt.getTime()) / DAY_MS);
  return Math.pow(0.5, days / STRUCTURE_RECENCY_HALF_LIFE_DAYS);
}

/** The structure score of one way of reaching a row. */
export function structureScore(why: StructureWhy, row: Pick<PoolRow, "createdAt" | "salience">, asOf: Date): number {
  return STRUCTURE_ROLE_WEIGHT[why.role] * hopFactor(why, asOf) * recencyFactor(row.createdAt, asOf) * row.salience;
}

export interface RankInput {
  anchors: ReadonlyArray<{ id: number; name: string; type: string }>;
  skipped: ReadonlyArray<{ name: string; reason: string; count: number }>;
  rows: readonly PoolRow[];
  /** Each row's own cosine to the message by its id; a row not in it (or null) has no vector. */
  cosines: ReadonlyMap<string, number | null>;
  /** Whether there is a query vector at all. Without one every row uses 0.5 and the strong-bar rescue cannot fire. */
  hasQuery: boolean;
  asOf: Date;
  /** List the whole pool in the block (`pool`), not just the top candidates. */
  withPool?: boolean;
  /** The strong cosine bar of the space the cosines are in (cueBarsForModel); the 300m model's, CUE_GATE_HOUSE's, when not given. */
  strongBar?: number;
}

/** A person, or an AI mind (the schema files those as `peer_ai`), is wide whatever it reaches: a mind's memories are about its people and its minds everywhere. */
const WIDE_TYPES: ReadonlySet<string> = new Set(["person", "peer_ai"]);

const ROLE_ORDER: Record<StructureRole, number> = { about: 0, on: 1, mentions: 2, hop: 3 };

/** The ranking, pure. See the header for the rules. */
export function rankStructure(input: RankInput): StructureBlock {
  const reach = new Map<number, number>();
  for (const row of input.rows) for (const id of new Set(row.whys.map((w) => w.anchor_id))) reach.set(id, (reach.get(id) ?? 0) + 1);
  const anchors: StructureAnchor[] = input.anchors.map((a) => {
    const rows = reach.get(a.id) ?? 0;
    return { id: a.id, name: a.name, type: a.type, wide: WIDE_TYPES.has(a.type) || rows > STRUCTURE_WIDE_ANCHOR_ROWS, rows };
  });
  const wide = new Set(anchors.filter((a) => a.wide).map((a) => a.id));
  const block: StructureBlock = {
    anchors, skipped_names: input.skipped.map((s) => ({ ...s })), graph_as_of: "now", cosine: input.hasQuery ? "query" : "none",
    dropped_wide: 0, silent: null, candidates: [],
  };
  if (!anchors.length) return { ...block, silent: "no-anchor", ...(input.withPool ? { pool: [] } : {}) };

  const scored: Array<{ row: PoolRow; s: number; score: number; cosine: number | null; why: StructureWhy[] }> = [];
  const dropped: StructurePoolRow[] = [];
  for (const row of input.rows) {
    const bySs = row.whys.map((why) => ({ why, s: structureScore(why, row, input.asOf) }));
    const s = Math.max(...bySs.map((x) => x.s));
    const cosine = input.hasQuery ? (input.cosines.get(row.id) ?? null) : null;
    const why = bySs.sort((a, b) => b.s - a.s || ROLE_ORDER[a.why.role] - ROLE_ORDER[b.why.role] || a.why.anchor_id - b.why.anchor_id).map((x) => x.why);
    if (row.whys.every((w) => wide.has(w.anchor_id))) {
      const second = new Set(row.whys.map((w) => w.anchor_id)).size >= 2;
      const strong = cosine !== null && cosine >= (input.strongBar ?? CUE_GATE_HOUSE.cosineStrong);
      if (!second && !strong) {
        block.dropped_wide++;
        if (input.withPool) dropped.push({ id: row.id, kind: row.kind, place: null, score: null, s, cosine, dropped_wide: true, why });
        continue;
      }
    }
    const used = cosine === null ? 0.5 : Math.max(0, cosine);
    scored.push({ row, s, score: s * used, cosine, why });
  }
  scored.sort((a, b) => b.score - a.score || b.s - a.s || b.row.createdAt.getTime() - a.row.createdAt.getTime() || (a.row.id < b.row.id ? -1 : 1));
  block.candidates = scored.slice(0, STRUCTURE_TOP).map((x, i) => ({
    id: x.row.id, kind: x.row.kind, rank: i + 1, score: x.score, s: x.s, cosine: x.cosine, line: x.row.line, day: x.row.day, words: x.row.words, why: x.why,
  }));
  block.silent = scored.length ? null : "nothing-passed";
  if (input.withPool) {
    dropped.sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1));
    block.pool = [
      ...scored.map((x, i) => ({ id: x.row.id, kind: x.row.kind, place: i + 1, score: x.score, s: x.s, cosine: x.cosine, dropped_wide: false, why: x.why })),
      ...dropped,
    ];
  }
  return block;
}

/** A block with nothing in it: the lane did not run to the end, or the message gave it nothing to work from. */
export function emptyStructure(silent: Exclude<StructureSilent, null>, hasQuery: boolean): StructureBlock {
  return { anchors: [], skipped_names: [], graph_as_of: "now", cosine: hasQuery ? "query" : "none", dropped_wide: 0, silent, candidates: [] };
}

/** The lane ran out of its time between two statements. */
export class StructureTimeout extends Error {
  constructor() { super("structure lane timed out: no time left for the next statement"); }
}

// ---------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------

/**
 * Per kind: the column a row's creation is read from (the `as_of` cut and the recency), the SQL for its own weight/importance as 0..1
 * (NULL: the kind has none, and 1 is used), and the id form of its vector (null: no vector is kept for the kind).
 *   observations, events, images   weight light/medium/heavy -> 1/3, 2/3, 1
 *   identity, compass              weight 0..1
 *   threads                        priority low..critical -> 0.2 .. 1
 *   relational_state               intensity whisper..overwhelming -> 0.25 .. 1
 *   journals, lessons, predictions, inner_entries, tensions   none (lessons' `strength` starts at 0 and would silence a new lesson)
 */
const THREE = (column: string): string => `CASE ${column} WHEN 'light' THEN 1.0/3 WHEN 'medium' THEN 2.0/3 WHEN 'heavy' THEN 1.0 END`;
const CLAMP = (column: string): string => `LEAST(1, GREATEST(0, ${column}))`;
const KINDS: Record<AboutTable, { created: string; salience: string | null; vector: ((id: string, entity: number | null) => string) | null; named: string }> = {
  observations: { created: "added_at", salience: THREE("weight"), vector: (id, entity) => `obs-${entity}-${id}`, named: "obs" },
  journals: { created: "created_at", salience: null, vector: (id) => `journal-${id}`, named: "journal" },
  events: { created: "recorded_at", salience: THREE("weight"), vector: (id) => `event-${id}`, named: "event" },
  lessons: { created: "created_at", salience: null, vector: (id) => `lesson-${id}`, named: "lesson" },
  predictions: { created: "made_at", salience: null, vector: null, named: "prediction" },
  inner_entries: { created: "created_at", salience: null, vector: null, named: "want" },
  threads: { created: "created_at", salience: `CASE priority WHEN 'low' THEN 0.2 WHEN 'medium' THEN 0.4 WHEN 'high' THEN 0.6 WHEN 'urgent' THEN 0.8 WHEN 'critical' THEN 1.0 END`, vector: (id) => `thread-${id}`, named: "thread" },
  tensions: { created: "created_at", salience: null, vector: null, named: "tension" },
  identity: { created: `"timestamp"`, salience: CLAMP("weight"), vector: (id) => `identity-${id}`, named: "identity" },
  compass: { created: "created_at", salience: CLAMP("weight"), vector: null, named: "compass" },
  images: { created: "created_at", salience: THREE("weight"), vector: (id) => `img-${id}`, named: "img" },
  relational_state: { created: `"timestamp"`, salience: `CASE intensity WHEN 'whisper' THEN 0.25 WHEN 'present' THEN 0.5 WHEN 'strong' THEN 0.75 WHEN 'overwhelming' THEN 1.0 END`, vector: null, named: "feeling" },
};

/** A row's id as a candidate carries it: its vector id when the kind keeps vectors, else kind-id. */
const candidateId = (table: AboutTable, id: string, entity: number | null): string => (KINDS[table].vector ?? ((i: string) => `${KINDS[table].named}-${i}`))(id, entity);

/** What the lane is given to print a line with: the cue's own formatter (shared/cue.ts), so a line is made as a cue's line is. */
export interface LineRow { kind: string; id: number | string; at: Date | string | null; entryDate: string | null; text: string }

export interface ReadStructureArgs {
  /** The message as the cue reads it (trimmed, cut to CUE_MESSAGE_CHARS). */
  message: string;
  asOf?: string;
  /** The clock (a dry call's `now`): `as_of` when none is given. */
  now: number;
  /** The message's vector as the search made it, or undefined when there is none. */
  queryVector?: readonly number[];
  /** The lane stops before the next statement once this time (ms since the epoch) has passed. */
  until: number;
  lineOf: (row: LineRow) => { line: string; day: string | null; words: string };
  /** List the whole pool in the block (`pool: true` on the dry run). */
  pool?: boolean;
}

const idsFor = (numeric: boolean, ids: string[]): string[] => (numeric ? ids.filter((i) => /^\d{1,15}$/.test(i)) : ids);

/** The structure lane's reading and ranking for one message. Read-only. Throws StructureTimeout when it runs out of its time. */
export async function readStructure(env: Env, args: ReadStructureArgs): Promise<StructureBlock> {
  const db = dbOf(env);
  const hasQuery = Boolean(args.queryVector && args.queryVector.length);
  const asOfDate = args.asOf ? new Date(args.asOf) : new Date(args.now);
  const step = async <T>(work: () => Promise<T>): Promise<T> => {
    if (Date.now() >= args.until) throw new StructureTimeout();
    return work();
  };

  // 1. Anchors: the things the message names, by name and alias, with the night's scanner (the self and the ambiguous names are skipped).
  const { things, allow } = await step(() => loadScanThings(db));
  const scan = buildNameScanner(things, { allow }).scan(args.message);
  const skipped = scan.skipped.map((s) => ({ name: s.name, reason: s.reason, count: s.count }));
  const anchorIds = scan.things.map((t) => t.id);
  if (!anchorIds.length) return { ...rankStructure({ anchors: [], skipped, rows: [], cosines: new Map(), hasQuery, asOf: asOfDate, withPool: args.pool === true }) };

  // 2. Relations one step from an anchor (either direction), as they are now; the things at their other end must be live.
  const relations = await step(() => db.many<{ a: number; b: number; relation_type: string; happened_at: Date | string | null }>(
    `SELECT from_entity_id AS a, to_entity_id AS b, relation_type, happened_at FROM relations
      WHERE from_entity_id IS NOT NULL AND to_entity_id IS NOT NULL AND (from_entity_id = ANY($1::int[]) OR to_entity_id = ANY($1::int[]))
      ORDER BY id DESC LIMIT $2`, [anchorIds, STRUCTURE_RELATIONS_CAP]));
  const anchorSet = new Set(anchorIds);
  const wanted = new Set<number>(anchorIds);
  for (const r of relations) { wanted.add(Number(r.a)); wanted.add(Number(r.b)); }
  const entities = await step(() => db.many<{ id: number; name: string; entity_type: string; salience: string }>(
    `SELECT id, name, entity_type, COALESCE(salience, 'active') AS salience FROM entities WHERE id = ANY($1::int[])`, [[...wanted]]));
  const entityOf = new Map(entities.map((e) => [Number(e.id), e]));
  interface Hop { anchor: number; via: number; relation: string; dated?: string }
  const hops: Hop[] = [];
  const seenHop = new Set<string>();
  for (const r of relations) {
    const a = Number(r.a);
    const b = Number(r.b);
    const dated = r.happened_at ? new Date(r.happened_at) : null;
    const date = dated && !Number.isNaN(dated.getTime()) ? dated.toISOString().slice(0, 10) : undefined;
    for (const [from, to] of [[a, b], [b, a]] as const) {
      if (!anchorSet.has(from) || from === to) continue;
      const far = entityOf.get(to);
      if (!far || far.salience === "archive") continue;
      const key = `${from}|${to}|${r.relation_type}|${date ?? ""}`;
      if (seenHop.has(key)) continue;
      seenHop.add(key);
      hops.push({ anchor: from, via: to, relation: String(r.relation_type), ...(date ? { dated: date } : {}) });
    }
  }
  const reachedIds = [...new Set([...anchorIds, ...hops.map((h) => h.via)])];

  // 3. The pool: what is linked to those things (confirmed and standing rows only, as the "About this" reader's live ones; `links` off reads none), and what is filed on them.
  const linksOn = await step(async () => (await db.one<{ is_on: boolean }>(`SELECT value = 'true'::jsonb AS is_on FROM mind_settings WHERE key = 'links'`))?.is_on === true);
  const links = linksOn
    ? await step(() => db.many<{ mem_table: string; mem_id: string; entity_id: number; role: string }>(
        `SELECT mem_table, mem_id, entity_id, role FROM (
           SELECT mem_table, mem_id, entity_id, role, row_number() OVER (PARTITION BY entity_id ORDER BY created_at DESC, id DESC) AS rn
             FROM memory_entities
            WHERE entity_id = ANY($1::int[]) AND status = 'confirmed' AND (role = 'about' OR entity_id = ANY($2::int[]))) x
          WHERE rn <= $3`, [reachedIds, anchorIds, STRUCTURE_POOL_PER_ENTITY]))
    : [];
  const asOfParam = args.asOf ? [args.asOf] : [];
  const filedOn = await step(() => db.many<{ id: number; entity_id: number }>(
    `SELECT id, entity_id FROM (
       SELECT id, entity_id, row_number() OVER (PARTITION BY entity_id ORDER BY added_at DESC, id DESC) AS rn
         FROM observations WHERE entity_id = ANY($1::int[]) AND ${CUE_OBSERVATION_LIVE}${args.asOf ? " AND added_at <= $3::timestamptz" : ""}) x
      WHERE rn <= $2`, [reachedIds, STRUCTURE_POOL_PER_ENTITY, ...asOfParam]));

  // Every way a row was reached.
  const nameOf = (id: number): string => entityOf.get(id)?.name ?? scan.things.find((t) => t.id === id)?.names[0] ?? `#${id}`;
  const reached = new Map<string, { table: AboutTable; id: string; whys: StructureWhy[] }>();
  const reach = (table: AboutTable, id: string, entity: number, role: "about" | "mentions" | "on"): void => {
    const key = `${table}:${id}`;
    const row = reached.get(key) ?? { table, id, whys: [] };
    reached.set(key, row);
    if (anchorSet.has(entity)) row.whys.push({ anchor_id: entity, anchor: nameOf(entity), role });
    if (role === "mentions") return;
    for (const h of hops) {
      if (h.via !== entity) continue;
      row.whys.push({ anchor_id: h.anchor, anchor: nameOf(h.anchor), role: "hop", relation: h.relation, via: nameOf(h.via), strength: null, ...(h.dated ? { dated: h.dated } : {}) });
    }
  };
  for (const l of links) {
    if (KINDS[l.mem_table as AboutTable]) reach(l.mem_table as AboutTable, String(l.mem_id), Number(l.entity_id), l.role === "mentions" ? "mentions" : "about");
  }
  for (const o of filedOn) reach("observations", String(o.id), Number(o.entity_id), "on");

  // 4. The rows themselves, per kind: live, and made by as_of. The kind's own columns say when, what and how weighty.
  const pool: PoolRow[] = [];
  const vectorIds: string[] = [];
  for (const table of new Set([...reached.values()].map((r) => r.table))) {
    const meta = KINDS[table];
    const spec = aboutKindSpec(table);
    const live = table === "observations" ? CUE_OBSERVATION_LIVE : table === "journals" ? CUE_JOURNAL_LIVE : spec.live;
    const ids = idsFor(spec.numeric, [...reached.values()].filter((r) => r.table === table).map((r) => r.id));
    if (!ids.length) continue;
    const extra = table === "observations" ? ", entity_id" : table === "journals" ? ", entry_date" : "";
    const found = await step(() => db.many<{ rid: string; words: string | null; created: Date | string | null; sal: number | string | null; entity_id?: number; entry_date?: string | null }>(
      `SELECT id::text AS rid, (${spec.words}) AS words, ${meta.created} AS created, ${meta.salience ?? "NULL"} AS sal${extra}
         FROM ${table} WHERE ${spec.numeric ? "id = ANY($1::bigint[])" : "id = ANY($1::text[])"} AND (${live})
          ${args.asOf ? `AND ${meta.created} <= $2::timestamptz` : ""}`, [ids, ...asOfParam]));
    for (const f of found) {
      const key = `${table}:${f.rid}`;
      const r = reached.get(key);
      if (!r || !r.whys.length) continue;
      const created = f.created ? new Date(f.created) : asOfDate;
      const salience = f.sal === null || f.sal === undefined || !Number.isFinite(Number(f.sal)) ? 1 : Math.min(1, Math.max(0, Number(f.sal)));
      const id = candidateId(table, f.rid, f.entity_id ?? null);
      if (meta.vector) vectorIds.push(id);
      const printed = args.lineOf({ kind: aboutKindLabel(table), id: f.rid, at: f.created, entryDate: f.entry_date ?? null, text: String(f.words ?? "") });
      pool.push({
        id, kind: aboutKindLabel(table), createdAt: Number.isNaN(created.getTime()) ? asOfDate : created, salience,
        line: printed.line, day: printed.day, words: printed.words,
        whys: dedupe(r.whys),
      });
    }
  }

  // 5. Each row's own vector against the message's vector (one statement; no embedding is made here).
  const cosines = new Map<string, number | null>();
  if (hasQuery && vectorIds.length) {
    const model = vectorModel(args.queryVector!);
    const rows = await step(() => db.many<{ id: string; cosine: number | string | null }>(
      `SELECT id, 1 - (embedding <=> $1::vector) AS cosine FROM embeddings WHERE id = ANY($2::text[])${model ? " AND embedding_model = $3" : ""}`,
      model ? [toSql(args.queryVector!), vectorIds, model] : [toSql(args.queryVector!), vectorIds]));
    for (const r of rows) {
      const c = Number(r.cosine);
      cosines.set(String(r.id), Number.isFinite(c) ? c : null);
    }
  }

  return rankStructure({
    anchors: scan.things.map((t) => { const e = entityOf.get(t.id); return { id: t.id, name: e?.name ?? t.names[0], type: e?.entity_type ?? "unknown" }; }),
    skipped, rows: pool, cosines, hasQuery, asOf: asOfDate, withPool: args.pool === true,
    strongBar: cueBarsForModel(hasQuery ? vectorModel(args.queryVector!) : undefined).gate.cosineStrong,
  });
}

/** The same way of reaching a row, found twice, is one. */
function dedupe(whys: StructureWhy[]): StructureWhy[] {
  const seen = new Set<string>();
  return whys.filter((w) => {
    const key = `${w.anchor_id}|${w.role}|${w.relation ?? ""}|${w.via ?? ""}|${w.dated ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
