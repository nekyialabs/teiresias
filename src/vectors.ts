/**
 * Vectors: the `embeddings` table (pgvector), written and searched with plain SQL over a
 * mind's Db (db.ts). Each function takes the Db it runs on: dbOf(env), or a test's double.
 *
 *   vectorUpsert / vectorInsertIfAbsent / vectorRestamp / vectorDelete   write
 *   vectorSearch                                                         nearest neighbours (cosine)
 *   vectorLexical                                                        Postgres full-text, the lexical half of hybrid search
 *
 * Vectors live in the `embeddings` table alongside all relational data.
 */

import type { Conn, Db, Q } from "./db";
import { missingBranch, selectKinds, type LexicalShape } from "./shared/unembedded-lexical";
import { anyQueryText, DF_CAP, readWordQuery, weighUnits, type WeightedUnit } from "./shared/word-query";
import { modelSpaceSql } from "./shared/embedding-models";

export interface VectorMatch {
  id: string;
  score: number;
  metadata: Record<string, unknown>;
  /**
   * Set by fuseRankings on a hit found by its words alone that has no cosine
   * of its own to show (its vector is of another model, or the query could
   * not be embedded). `score` is then only a stand-in for ordering, and a
   * reader must not print it as a similarity.
   */
  wordMatch?: true;
  /**
   * Set by fuseRankings on a hit the full-text half found (whether or not
   * the vectors did). See pickShown in hybrid-search.ts.
   */
  foundByWords?: true;
}

interface VectorQueryResult {
  matches: VectorMatch[];
}

export interface VectorUpsertItem {
  id: string;
  values: number[];
  metadata?: Record<string, unknown>;
  /**
   * The model that made `values`, stamped into embeddings.embedding_model
   * (0055). Required: the caller takes it from the vector itself
   * (modelOfVector, shared/embedding-models.ts), which the provider that
   * embedded it tagged, so the stamp is never a guess from a setting.
   */
  model: string;
}

export interface VectorRestampItem {
  id: string;
  values: number[];
  /** The model of `values`. */
  model: string;
  /** The row as it was read: written only if it still is. */
  was: { content: string | null; model: string | null };
}

/**
 * Parse source_type and source_id from vector ID patterns:
 * entity-{id}, obs-{entity_id}-{obs_id}, journal-{id}, img-{id}, dream-{id},
 * thread-{threads.id}, identity-{id}, event-{id}, lesson-{id}
 *
 * Threads have TEXT ids ("thread-20260923101500-ab12") and source_id is an
 * INTEGER column, so a thread vector's source_id is 0: the thread id lives in
 * the vector id and metadata.thread_id (see shared/carried-vectors.ts).
 */
function parseVectorId(id: string): {
  sourceType: string;
  sourceId: number;
} {
  if (id.startsWith("entity-")) {
    return { sourceType: "entity", sourceId: parseInt(id.split("-")[1]) };
  } else if (id.startsWith("obs-")) {
    const parts = id.split("-");
    return { sourceType: "observation", sourceId: parseInt(parts[2]) };
  } else if (id.startsWith("journal-")) {
    return { sourceType: "journal", sourceId: parseInt(id.split("-")[1]) };
  } else if (id.startsWith("img-")) {
    return { sourceType: "image", sourceId: parseInt(id.split("-")[1]) };
  } else if (/^dream-\d+$/.test(id)) {
    // Dreams fell through to 'unknown'/0 until 0023 (hygiene audit #5).
    return { sourceType: "dream", sourceId: parseInt(id.slice("dream-".length)) };
  } else if (id.startsWith("thread-")) {
    return { sourceType: "thread", sourceId: 0 };
  } else if (/^identity-\d+$/.test(id)) {
    return { sourceType: "identity", sourceId: parseInt(id.slice("identity-".length)) };
  } else if (/^event-\d+$/.test(id)) {
    return { sourceType: "event", sourceId: parseInt(id.slice("event-".length)) };
  } else if (/^lesson-\d+$/.test(id)) {
    return { sourceType: "lesson", sourceId: parseInt(id.slice("lesson-".length)) };
  }
  return { sourceType: "unknown", sourceId: 0 };
}

/** Format a number array as pgvector literal: [0.1,0.2,...] */
export function toSql(vec: readonly number[]): string {
  return `[${vec.join(",")}]`;
}

/**
 * Server-side filters for query(). They run inside the nearest-neighbour
 * search, so a narrow search (only images, only archived memories) gets its
 * topK of the right kind instead of whatever survives a global top-K
 * filtered afterwards in JS.
 */
export interface VectorQueryFilter {
  /** Keep only these embeddings.source_type values (e.g. ["image"]). */
  sourceTypes?: string[];
  /** Drop these embeddings.source_type values (e.g. ["dream"]). */
  excludeSourceTypes?: string[];
  /** Keep only observation vectors whose observation row is archived. */
  archivedObservationsOnly?: boolean;
  /**
   * As of a moment (an ISO timestamp): leave out observations added after it (observations.added_at) and journals created
   * after it (journals.created_at). Other kinds of vector are not touched. For a replay of the past (the cue's dry run).
   */
  createdBefore?: string;
  /**
   * Leave out observations that are superseded or past their valid_until, as mind_search does unless include_expired.
   * Applied here, before the top-K cut, so a retired row never takes a current one's place in the list. Other kinds are
   * not touched (only observations have these states).
   */
  currentObservationsOnly?: boolean;
  /**
   * mind_search's observation filters, applied before the top-K cut: an observation is kept only when it is filed under
   * an entity of this name (apart from case), has this source, and this weight. Other kinds are not touched, as the
   * search's own filter never touched them.
   */
  observationEntity?: string;
  observationSource?: string;
  observationWeight?: string;
  /**
   * mind_search's keyword, applied before the top-K cut and to every kind (round 2, fix 18; reads M1 and M2): a row is
   * kept only when its text holds the words, apart from case. An observation's and a journal's own text is read (as
   * it now reads); any other kind, its vector's copy (content or title). Applied after the cut, a matching memory
   * outside the nearest hundred was never seen, and journals and dreams were never tested at all.
   */
  keyword?: string;
  /**
   * The daemon's own reading (cross-system conflict 2): a dream, and an observation or journal known as derived (a
   * consolidation, a reflection). "exclude" leaves it out before the top-K cut, so it never takes a memory's place;
   * "only" keeps nothing else. mind_search runs one search of each (round 2, reads H3).
   */
  derived?: "exclude" | "only";
}

/** Whether the vector row `e` is the daemon's own reading, as mind_search's derived section reads one (knownAs). */
const DERIVED_ROW_SQL = `(e.source_type = 'dream'
  OR (e.source_type = 'observation' AND COALESCE((SELECT dvo.known_as = 'derived' OR dvo.source IS NOT DISTINCT FROM 'consolidated'
       FROM observations dvo WHERE dvo.id = e.source_id), false))
  OR (e.source_type = 'journal' AND COALESCE((SELECT dvj.known_as = 'derived' OR dvj.journal_type IS NOT DISTINCT FROM 'reflection'
       FROM journals dvj WHERE dvj.id = e.source_id), false)))`;

export interface VectorQueryOptions {
  topK: number;
  returnMetadata?: string;
  filter?: VectorQueryFilter;
  /**
   * Compare only against rows stamped with this model (0055), so a mind
   * never measures its query against a vector of another space. Left out,
   * every row is compared; shared/mind-helpers.ts (queryVectors) passes it
   * for every mind.
   */
  embeddingModel?: string;
}

// HNSW's candidate list (hnsw.ef_search, default 40) caps what one index scan
// can return: ask for 100 and you silently get ~40 once the planner uses the
// index (it does at production size). Twice topK keeps recall honest; 1000 is
// pgvector's ceiling for the setting.
const EF_SEARCH_DEFAULT = 40;
const EF_SEARCH_MAX = 1000;

/**
 * ef_search for a query. Without iterative scans (pgvector < 0.8) a filtered
 * query only sees the ef_search nearest rows before the WHERE applies, so it
 * gets the ceiling — at ~5k embeddings per mind that is still cheap. With
 * iterative scans the index keeps walking until the filter is satisfied, so
 * the plain topK sizing is enough.
 */
export function efSearchFor(topK: number, filtered: boolean, iterative: boolean): number {
  if (filtered && !iterative) return EF_SEARCH_MAX;
  return Math.min(EF_SEARCH_MAX, Math.max(EF_SEARCH_DEFAULT, Math.ceil(topK) * 2));
}

// hnsw.iterative_scan arrived in pgvector 0.8.0; setting it on 0.7 is an
// error (the hnsw.* prefix is reserved), so ask the database once per
// database (Db.key) rather than assume. PGlite ships 0.8.1.
const iterativeScanSupport = new Map<string, Promise<boolean>>();

async function supportsIterativeScan(conn: Q, key: string): Promise<boolean> {
  let known = iterativeScanSupport.get(key);
  if (!known) {
    known = conn
      .one<{ extversion?: string }>(`SELECT extversion FROM pg_extension WHERE extname = 'vector'`)
      .then((r) => {
        const [major, minor] = String(r?.extversion ?? "0.0").split(".").map(Number);
        return major > 0 || minor >= 8;
      });
    // A failed probe must not be cached as an answer.
    known.catch(() => iterativeScanSupport.delete(key));
    iterativeScanSupport.set(key, known);
  }
  return known;
}

/**
 * The JOIN and WHERE clauses for a filter, shared by the vector and the
 * lexical query so both halves of a hybrid search see the same rows.
 * Appends its values to `params` (numbered after whatever is already there).
 */
/** Words for an ILIKE pattern: a backslash, a percent sign and an underscore are themselves, not wildcards. */
function likeEscaped(words: string): string {
  return words.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function buildFilterSql(
  filter: VectorQueryFilter | undefined,
  params: unknown[]
): { join: string; where: string[] } {
  const where: string[] = [];
  const f = filter ?? {};
  if (f.sourceTypes) {
    params.push(f.sourceTypes);
    where.push(`e.source_type = ANY($${params.length})`);
  }
  if (f.excludeSourceTypes?.length) {
    params.push(f.excludeSourceTypes);
    where.push(`e.source_type <> ALL($${params.length})`);
  }
  if (f.createdBefore) {
    params.push(f.createdBefore);
    const at = `$${params.length}::timestamptz`;
    where.push(
      `(e.source_type NOT IN ('observation', 'journal')
        OR (e.source_type = 'observation' AND EXISTS (SELECT 1 FROM observations asof_o WHERE asof_o.id = e.source_id AND asof_o.added_at <= ${at}))
        OR (e.source_type = 'journal' AND EXISTS (SELECT 1 FROM journals asof_j WHERE asof_j.id = e.source_id AND asof_j.created_at <= ${at})))`,
    );
  }
  if (f.keyword) {
    params.push(`%${likeEscaped(f.keyword)}%`);
    const k = `$${params.length}`;
    where.push(`(CASE e.source_type
        WHEN 'observation' THEN COALESCE((SELECT ko.content ILIKE ${k} FROM observations ko WHERE ko.id = e.source_id), false)
        WHEN 'journal' THEN COALESCE((SELECT kj.content ILIKE ${k} FROM journals kj WHERE kj.id = e.source_id), false)
        ELSE COALESCE(e.metadata->>'content', '') ILIKE ${k} OR COALESCE(e.metadata->>'title', '') ILIKE ${k} END)`);
  }
  if (f.derived === "exclude") where.push(`NOT ${DERIVED_ROW_SQL}`);
  if (f.derived === "only") where.push(DERIVED_ROW_SQL);
  // The observation-only conditions, in one lookup of the row's own observation: any other kind passes. Written against e.source_type and
  // e.source_id, which the unembedded branch exposes too, so both halves of a hybrid search see the same rows.
  const obs: string[] = [];
  if (f.currentObservationsOnly) obs.push(`fo.superseded_by IS NULL AND (fo.valid_until IS NULL OR fo.valid_until >= NOW())`);
  if (f.observationEntity !== undefined) {
    params.push(f.observationEntity);
    obs.push(`EXISTS (SELECT 1 FROM entities fe WHERE fe.id = fo.entity_id AND lower(fe.name) = lower($${params.length}))`);
  }
  if (f.observationSource !== undefined) {
    params.push(f.observationSource);
    obs.push(`fo.source = $${params.length}`);
  }
  if (f.observationWeight !== undefined) {
    params.push(f.observationWeight);
    obs.push(`fo.weight = $${params.length}`);
  }
  if (obs.length) {
    // A scalar subquery (the row's own observation, by its key), not EXISTS: the same answer (a missing row, or one
    // whose conditions are not all true, is left out), but Postgres can no longer turn it into a hash of every
    // observation built before the vector index is walked. It looks up only the rows the walk reaches. At 100k
    // memories the vector lane went from 44 ms (1.7 s cold) to under 2 ms, with the same top results (27 Nov 2026,
    // the optimisation plan's A2).
    where.push(`(e.source_type <> 'observation' OR COALESCE((SELECT ${obs.join(" AND ")} FROM observations fo WHERE fo.id = e.source_id), false))`);
  }
  // Observation vectors carry the observation id as source_id (see
  // parseVectorId), so archived state is one join away.
  const join = f.archivedObservationsOnly
    ? `JOIN observations o
         ON e.source_type = 'observation' AND o.id = e.source_id AND o.archived_at IS NOT NULL`
    : "";
  return { join, where };
}

/** Only the rows stamped with the model: an unstamped row is of no space (modelSpaceSql). */
function modelFilter(parameter: string): string {
  return modelSpaceSql("e.embedding_model", parameter);
}

export function buildQuerySql(
  embedding: number[],
  options: VectorQueryOptions
): { sql: string; params: unknown[]; filtered: boolean } {
  const params: unknown[] = [toSql(embedding), options.topK];
  const { join, where } = buildFilterSql(options.filter, params);
  if (options.embeddingModel !== undefined) {
    params.push(options.embeddingModel);
    where.push(modelFilter(`$${params.length}`));
  }
  const sql = `SELECT e.id, e.metadata,
                  1 - (e.embedding <=> $1) as score
           FROM embeddings e
           ${join}
           ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY e.embedding <=> $1
           LIMIT $2`;
  return { sql, params, filtered: where.length > 0 || Boolean(join) };
}

export interface LexicalQueryOptions {
  topK: number;
  filter?: VectorQueryFilter;
  /**
   * The query's embedding, when the caller has it: each match then also
   * carries `similarity` (its cosine to the query), so a hybrid ranking can
   * put lexical-only hits on the same scale as vector hits.
   */
  embedding?: number[];
  /**
   * With `embedding`: the model of that embedding. A row stamped with any
   * other model (or none) is still a word match, but carries no `similarity`,
   * since its vector is of another space. Left out, every row's is computed.
   */
  embeddingModel?: string;
  /**
   * How the words are matched.
   *   "strict" (the default): websearch_to_tsquery on the text as given, every word required (quoted phrases,
   *     OR and -word work). For a caller that asks "is this exact thing there": nothing about it changes.
   *   "any": for a question. Function words are dropped, a row matches if it holds any of the remaining words,
   *     and the rows are ranked by how many of them, how rare, and how close together (shared/word-query.ts).
   *     Quoted phrases stay phrases.
   */
  mode?: "strict" | "any";
  /**
   * With mode "any": the units and weights vectorLexical made from the mind's own word counts (prepareWords).
   * Left out, every unit weighs the same, which is what a plain SQL build (buildLexicalSql) uses.
   */
  words?: WeightedUnit[];
}

export interface LexicalMatch extends VectorMatch {
  similarity?: number;
}

/** The indexed query, and what the unembedded branch shares with it. */
interface LexicalPlan {
  sql: string;
  params: unknown[];
  shape: LexicalShape;
}

export function buildLexicalSql(
  text: string,
  options: LexicalQueryOptions
): { sql: string; params: unknown[] } {
  const { sql, params } = planLexical(text, options);
  return { sql, params };
}

/**
 * The statement lexicalQuery runs with every unembedded source (null when the
 * filter leaves none).
 */
export function buildLexicalUnionSql(
  text: string,
  options: LexicalQueryOptions
): { sql: string; params: unknown[] } | null {
  const plan = planLexical(text, options);
  const sql = withUnembedded(plan, selectKinds(options));
  return sql ? { sql, params: plan.params } : null;
}

function planLexical(text: string, options: LexicalQueryOptions): LexicalPlan {
  const any = options.mode === "any";
  const units = any ? options.words ?? weighUnits(readWordQuery(text), new Map()) : [];
  const params: unknown[] = [any ? anyQueryText(units) : text, options.topK];
  let similarity = "";
  if (options.embedding) {
    params.push(toSql(options.embedding));
    const vec = `$${params.length}`;
    if (options.embeddingModel !== undefined) {
      params.push(options.embeddingModel);
      similarity = `, CASE WHEN ${modelFilter(`$${params.length}`)} THEN 1 - (e.embedding <=> ${vec}) END as similarity`;
    } else {
      similarity = `, 1 - (e.embedding <=> ${vec}) as similarity`;
    }
  }
  const { join, where } = buildFilterSql(options.filter, params);
  // Strict: websearch_to_tsquery never throws on user text (unbalanced quotes, stray
  // operators): quoted phrases, OR and -word work, everything else is ANDed.
  // Any: the same function over `a or b or "c d"`, so a row matches on any unit. The score is the sum of the
  // weights of the units the row holds (rarer is heavier; a quoted phrase counts for its words and a half
  // again), plus ts_rank_cd squeezed into (0, 1), so that between two rows with the same units the one whose
  // words sit closer together comes first. One more unit, the whole question as a phrase, is scored but does
  // not make a match.
  // Score ties break by recency, then by the id as text: the memory's own source id, numerically, newest first (`tie`,
  // which the unembedded branch exposes too, so the merge orders the same way), and e.id last so the order is deterministic.
  // The text id alone would put obs-1-10 before obs-1-9.
  const query = "websearch_to_tsquery('simple', $1)";
  let score = "ts_rank_cd(e.content_tsv, q)";
  let extra = "";
  if (any) {
    // One row of parsed tsqueries (u.q0, u.q1 ...), one per unit, joined once; the score is a CASE per unit, so a
    // row costs a handful of tsvector tests and no subquery.
    const parsed: string[] = [];
    const terms: string[] = [];
    units.forEach((unit, i) => {
      params.push(unit.text);
      parsed.push(`websearch_to_tsquery('simple', $${params.length}) AS q${i}`);
      params.push(unit.weight);
      terms.push(`CASE WHEN e.content_tsv @@ u.q${i} THEN $${params.length}::float8 ELSE 0 END`);
    });
    if (units.length) {
      extra = `CROSS JOIN (SELECT ${parsed.join(", ")}) u`;
      score = `(${terms.join(" + ")}) + ts_rank_cd(e.content_tsv, q, 32)`;
    }
  }
  const sql = `SELECT e.id, e.metadata, e.source_id AS tie,
                  ${score} as score${similarity}
           FROM embeddings e
           ${join}
           CROSS JOIN ${query} q
           ${extra}
           WHERE e.content_tsv @@ q
           ${where.length ? `AND ${where.join(" AND ")}` : ""}
           ORDER BY score DESC, e.source_id DESC, e.id
           LIMIT $2`;
  return {
    sql, params,
    shape: { query, similarity: !!options.embedding, join, where, score, extra },
  };
}

/**
 * The units of a question and their weights, from how many of this mind's embedded rows hold each word: one
 * statement of counts. For mode "any".
 *
 * What bounds the cost is the input: readWordQuery keeps at most MAX_QUERY_TOKENS distinct words and phrases, and
 * at most 64 distinct words are counted. The LIMIT on each count (DF_CAP + 1) only stops the heap fetches early: the
 * bitmap index scan under it reads the word's whole posting list from the GIN index first, so a word held by half
 * of a very large mind still costs that read, once per word of the question.
 *
 * Only embedded rows are counted. Rows still waiting for a vector (the unembedded branch) are matched and ranked
 * with these weights but not counted in them: counting them would mean building a tsvector over each waiting row on
 * every search, to adjust a weight that only has to be right to an order of magnitude. A word held only by waiting
 * rows therefore weighs as a word nobody holds (the weight of a rare word, the first to fall out of a full query).
 */
export async function prepareWords(db: Db, text: string): Promise<WeightedUnit[]> {
  const query = readWordQuery(text);
  const words = [...new Set(query.units.flatMap((u) => u.words))].slice(0, 64);
  const frequencies = new Map<string, number>();
  if (words.length) {
    const rows = await db.many<{ w: string; df: number | string }>(
      `SELECT t.w, (SELECT count(*) FROM (SELECT 1 FROM embeddings e
                                           WHERE e.content_tsv @@ plainto_tsquery('simple', t.w) LIMIT ${DF_CAP + 1}) c) AS df
       FROM unnest($1::text[]) AS t(w)`,
      [words]
    );
    for (const row of rows) frequencies.set(row.w, Number(row.df));
  }
  return weighUnits(query, frequencies);
}

/**
 * The indexed query unioned with the unembedded branch: the indexed rows are
 * queried exactly as before (their GIN path), each side keeps its own top
 * $2, and the merge keeps $2 overall in the same order. Null when the filter
 * leaves no unembedded kind to look at.
 */
function withUnembedded(plan: LexicalPlan, kinds: string[]): string | null {
  const missing = missingBranch(plan.shape, kinds);
  if (!missing) return null;
  return `SELECT id, metadata, score${plan.shape.similarity ? ", similarity" : ""} FROM (
    (${plan.sql})
    UNION ALL
    (${missing})
  ) u ORDER BY score DESC, tie DESC, id LIMIT $2`;
}

function parseMetadata(metadata: string | Record<string, unknown> | null): Record<string, unknown> {
  return typeof metadata === "string" ? JSON.parse(metadata) : metadata || {};
}

/** The same payload/SQL for ordinary upserts and a caller's guarded transaction. */
export function buildVectorUpsert(item: VectorUpsertItem, options: { absentOnly?: boolean } = {}): { sql: string; params: unknown[] } {
  const { sourceType, sourceId } = parseVectorId(item.id);
  const params: unknown[] = [item.id, sourceType, sourceId, toSql(item.values),
    (item.metadata?.content as string) || (item.metadata?.description as string) || "", JSON.stringify(item.metadata || {}), item.model];
  const conflict = options.absentOnly ? "DO NOTHING" : `DO UPDATE SET
    source_type = EXCLUDED.source_type, source_id = EXCLUDED.source_id,
    embedding = EXCLUDED.embedding, content = EXCLUDED.content, metadata = EXCLUDED.metadata, embedding_model = EXCLUDED.embedding_model`;
  return {
    sql: `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) ${conflict}`,
    params,
  };
}

/**
 * Write items on one connection (one checkout per call, not per item). `absentOnly` leaves a row
 * that is already there alone, and counts only the rows it wrote, instead of replacing it.
 */
async function writeItems(db: Db, items: VectorUpsertItem[], absentOnly: boolean): Promise<number> {
  return db.connection(async (conn) => {
    let written = 0;
    try {
      for (const item of items) {
        const statement = buildVectorUpsert(item, { absentOnly });
        written += await conn.exec(statement.sql, statement.params);
      }
    } catch (error) {
      // A failed statement may mean a broken connection: destroy that client rather than hand it
      // back to the pool for the next caller.
      conn.discard(error);
      throw error;
    }
    return written;
  });
}

export async function vectorUpsert(db: Db, items: VectorUpsertItem[]): Promise<void> {
  await writeItems(db, items, false);
}

/**
 * Write items only where no vector of that id is there yet; a row that
 * has one is left as it is. For a writer that embedded a row which had
 * none (the daemon's backfill): if the row's own writer put a vector in
 * meanwhile, that one is the newer and stays. Returns how many were written.
 */
export async function vectorInsertIfAbsent(db: Db, items: VectorUpsertItem[]): Promise<number> {
  return writeItems(db, items, true);
}

/**
 * Replace the vector of rows already there with one of another model,
 * leaving content and metadata alone (the re-embed of a mind that moved:
 * daemon/embedding-backfill.ts, scripts/maintenance/reembed-mind.ts). A row is
 * written only if it is still as the caller read it (`was`: its content
 * and model), so a row the mind edited meanwhile is not overwritten with
 * a vector of its old text. Returns how many rows were written.
 */
export async function vectorRestamp(db: Db, items: VectorRestampItem[]): Promise<number> {
  let written = 0;
  for (const item of items) {
    written += await db.exec(
      `UPDATE embeddings SET embedding = $2, embedding_model = $3
       WHERE id = $1 AND content IS NOT DISTINCT FROM $4 AND embedding_model IS NOT DISTINCT FROM $5`,
      [item.id, toSql(item.values), item.model, item.was.content, item.was.model]
    );
  }
  return written;
}

/**
 * A memory edited without its new words embedded (the embedder down, or kept home): its vector still holds the old ones.
 * Flagged, so the daemon's backfill embeds it again. Never throws: the edit is kept whatever becomes of the flag.
 */
export async function vectorFlagReembed(db: Db, sourceType: "observation" | "journal", sourceId: number): Promise<void> {
  try {
    await db.exec(
      `UPDATE embeddings SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"reembed": true}'::jsonb WHERE source_type = $1 AND source_id = $2`,
      [sourceType, sourceId]
    );
  } catch (e) {
    console.error(`The vector of ${sourceType} #${sourceId} could not be marked for re-embedding: ${e instanceof Error ? e.message : e}`);
  }
}

// Hale Wave 4 gate (LOW-2): this was MISSING while three call sites (dream-processing
// regen and the image deletes, since removed) called it inside swallowed
// try/catch — image and dream embedding cleanup silently no-op'd since the pgvector migration.
export async function vectorDelete(db: Db, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.exec(`DELETE FROM embeddings WHERE id = ANY($1)`, [ids]);
}

/** The nearest neighbours of an embedding, nearest first. */
export async function vectorSearch(
  db: Db,
  embedding: number[],
  options: VectorQueryOptions
): Promise<VectorQueryResult> {
  const { sql, params, filtered } = buildQuerySql(embedding, options);
  // SET LOCAL only lives inside a transaction, and only on the connection
  // that ran it, so the settings and the SELECT share one checked-out
  // pool client inside BEGIN/COMMIT; nothing leaks back into the pool.
  return db.connection(async (conn: Conn) => {
    try {
      const iterative = await supportsIterativeScan(conn, db.key);
      await conn.exec("BEGIN");
      try {
        await conn.exec(`SET LOCAL hnsw.ef_search = ${efSearchFor(options.topK, filtered, iterative)}`);
        if (iterative) {
          // strict_order: results stay exactly nearest-first, which is what
          // every caller assumes (relaxed_order would need a re-sort).
          await conn.exec("SET LOCAL hnsw.iterative_scan = strict_order");
        }
        const rows = await conn.many<{ id: string; score: string; metadata: string | Record<string, unknown> }>(sql, params);
        await conn.exec("COMMIT");
        return {
          matches: rows.map((row) => ({
            id: row.id,
            score: parseFloat(row.score),
            metadata: parseMetadata(row.metadata),
          })),
        };
      } catch (e) {
        await conn.exec("ROLLBACK").catch(() => {});
        throw e;
      }
    } catch (error) {
      // A failed query may mean a broken session or an open transaction:
      // destroy the client rather than return it to the pool.
      conn.discard(error);
      throw error;
    }
  });
}

/**
 * Full-text search over indexed content and unembedded source rows, with
 * the same filters as vectorSearch. Scores are ts_rank_cd: comparable within
 * one result list, not with cosine — callers fuse by rank, not score.
 * One plain statement, no settings, so no checked-out client is needed.
 */
export async function vectorLexical(
  db: Db,
  text: string,
  options: LexicalQueryOptions
): Promise<{ matches: LexicalMatch[] }> {
  if (!text.trim() || options.topK <= 0) return { matches: [] };
  if (options.mode === "any" && !options.words) {
    const words = await prepareWords(db, text);
    // Only function words, or no words at all: nothing to look for.
    if (!words.some((u) => u.matches)) return { matches: [] };
    options = { ...options, words };
  }
  const plan = planLexical(text, options);
  const { sql, params } = plan;
  const rows = await db.many<{
    id: string;
    score: string;
    similarity?: string | null;
    metadata: string | Record<string, unknown>;
  }>(withUnembedded(plan, selectKinds(options)) ?? sql, params);
  return {
    matches: rows.map((row) => ({
      id: row.id,
      score: parseFloat(row.score),
      metadata: parseMetadata(row.metadata),
      ...(row.similarity != null ? { similarity: parseFloat(row.similarity) } : {}),
    })),
  };
}
