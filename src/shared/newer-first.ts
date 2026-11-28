/**
 * The current fact before the one it replaced, in a list of results.
 *
 * Found by the recall harness (docs/recall-harness.md, the temporal questions): asked "where is X now" about a fact the
 * mind has since changed, search put a line that states the OLD fact first. The old observation itself is not the
 * culprit: it is superseded, so search leaves it out. A journal line from before the change is. Journals have no
 * supersession (they are true records of their day), and "Left the kiln at the harbour, as before" is nearer the question's
 * words than "The kiln was moved to the shed last week".
 *
 * The rule, and what it stands on. Where two lines are both in the results and one is NEWER and the mind's own record says
 * the fact has changed, the older line goes below it. Never a reading of the question's tense:
 *
 *   1. Supersession. A live observation N replaced a fact P (P.superseded_by = N, or N.supersedes = P, followed back along
 *      the chain, CHAIN_DEPTH links). A JOURNAL that restates P goes below N when it was recorded or happened before N
 *      (happened_at first), its vector is at least as near to P as the house's "same thing, said again" bar
 *      (contradictionSimilarity, thresholds.ts: the bar that flags a supersede at write time), and it is nearer to P than
 *      to N (it sides with the old claim, not the new). Only journals are judged by the bar: they have no supersession of
 *      their own, so nothing else says their claim was overtaken. A journal has no entity either, so none is compared: a
 *      journal that sounds as near to a replaced fact as the bar says is treated as restating it, whichever entity the
 *      replacement belongs to (by design, and tested). An older OBSERVATION that merely sounds like P is left alone; the
 *      harness measured that a vector bar alone moves unrelated lines of the same person.
 *      The replaced fact P itself, when it is in the list, goes below N too, but only if the caller asks (`replaced`): a
 *      search leaves a superseded row out before it ranks (unless include_expired, which asks for history and is not
 *      reordered), and so does the cue, so there the branch can never fire. It is for the recall harness, whose fused list
 *      is the raw one.
 *   2. The mind's own words, by the house's ageing reading (memory/ageing.ts). Only the mind's own links count (confirmed,
 *      not shadow, its own or confirmed by it in its words). An OVERTURNED link from a newer line to an older one puts the
 *      older below, unless the overturn no longer stands (standingOverturns: an own kept_despite link later than the latest
 *      overturn says the mind keeps it). A CHANGED_MIND link does the same with no exemption: it is the mind saying it
 *      changed its mind, so the newer line is the mind's present word, even though ageing does not quiet a memory on it.
 *
 * What it can and cannot do:
 *   - It only moves a line DOWN, to just below the newer line it yields to, among lines already in the list. It adds no line
 *     and removes none: nothing is hidden, deleted or rewritten, and the older line keeps its date. Callers apply it to
 *     the lines that will be shown (the final top of each block), and in the cue only inside the gate's window, so which
 *     lines are shown never changes, only their order.
 *   - It does nothing where no newer line has a superseded ancestor or one of the two links. A fact the mind changed
 *     without superseding or linking is not detected; the write path's own check (observations.ts, detectContradictions)
 *     is where that is caught, when the embedder is up.
 *   - It never reads the question: no "now", no words of any language. A question about the past asked without
 *     include_expired meets the same order; the older line is still there, below.
 *
 * Cost, read-only, sequential on the caller's connection: one statement for the dates and states of the lines, one for the
 * mind's own links; the chain of replacements only when a live observation has a predecessor and a journal is in the list;
 * the vector comparison only when there is a pair to compare. At most MAX_TRIPLES pairs are compared, the best-ranked
 * first; when the cap trims, one line is logged (counts, no content). Nothing at all for fewer than two memories.
 */

import { dbOf } from "../db";
import { ageingKey, readOwnLinks, standingOverturns } from "../memory/ageing";
import type { Env } from "../types";
import { errClass } from "./err-class";
import { thresholdsForModel } from "./thresholds";

/** Older vector id to the vector ids of the newer lines it goes below. */
export type Yields = ReadonlyMap<string, readonly string[]>;

const OBS = /^obs-(\d+)-(\d+)$/;
const JOURNAL = /^journal-(\d+)$/;

/** How many replacements back a chain is followed. */
export const CHAIN_DEPTH = 6;
/** At most this many (older, newer, replaced) triples are compared by vector in one call. */
export const MAX_TRIPLES = 240;

type Table = "observations" | "journals";

interface Line {
  vectorId: string;
  table: Table;
  id: number;
  /** Place in the list given: 0 is the top. */
  rank: number;
}

function parse(vectorId: string, rank: number): Line | null {
  const obs = OBS.exec(vectorId);
  if (obs) return { vectorId, table: "observations", id: Number(obs[2]), rank };
  const journal = JOURNAL.exec(vectorId);
  if (journal) return { vectorId, table: "journals", id: Number(journal[1]), rank };
  return null;
}

const asTime = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const t = new Date(v as string | number | Date).getTime();
  return Number.isFinite(t) ? t : null;
};

export interface YieldOptions {
  /** Also put a replaced fact that is itself in the list below its replacement (the harness's raw fused list; a search or the cue never has one). */
  replaced?: boolean;
}

/**
 * For these vector ids, best first (observations and journals; any other kind is ignored), which lines go below which.
 * Empty when nothing is recorded that says a line has been overtaken by another in the list.
 */
export async function readYields(env: Env, vectorIds: readonly string[], opts: YieldOptions = {}): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const seen = new Set<string>();
  const lines: Line[] = [];
  for (const id of vectorIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const line = parse(id, lines.length);
    if (line) lines.push(line);
  }
  if (lines.length < 2) return out;
  const db = dbOf(env);
  const add = (older: string, newer: string): void => {
    if (older === newer) return;
    const kept = out.get(older) ?? [];
    if (!kept.includes(newer)) kept.push(newer);
    out.set(older, kept);
  };

  const obsIds = lines.filter((l) => l.table === "observations").map((l) => l.id);
  const journalIds = lines.filter((l) => l.table === "journals").map((l) => l.id);
  // Dates, states, and whether a live observation has a predecessor at all: one statement for every line.
  const facts = await db.many<{ k: string; id: number; entity_id: number | null; at: Date | string | null; live: boolean | null; has_pred: boolean | null }>(
    `SELECT 'o' AS k, o.id, o.entity_id, COALESCE(o.happened_at, o.added_at) AS at,
            (o.archived_at IS NULL AND o.superseded_by IS NULL AND (o.valid_until IS NULL OR o.valid_until >= NOW())) AS live,
            (o.supersedes IS NOT NULL OR EXISTS (SELECT 1 FROM observations p WHERE p.superseded_by = o.id)) AS has_pred
       FROM observations o WHERE o.id = ANY($1::int[])
     UNION ALL
     SELECT 'j', j.id, NULL::int, COALESCE(j.happened_at, j.created_at), NULL::boolean, NULL::boolean
       FROM journals j WHERE j.id = ANY($2::int[])`,
    [obsIds, journalIds]);
  const obs = new Map<number, { entity: number; at: number | null; live: boolean; hasPred: boolean }>();
  const journals = new Map<number, { at: number | null }>();
  for (const r of facts) {
    if (r.k === "o") obs.set(Number(r.id), { entity: Number(r.entity_id), at: asTime(r.at), live: !!r.live, hasPred: !!r.has_pred });
    else journals.set(Number(r.id), { at: asTime(r.at) });
  }
  const atOf = (l: Line): number | null => (l.table === "observations" ? obs.get(l.id)?.at : journals.get(l.id)?.at) ?? null;
  const isLive = (l: Line): boolean => l.table === "observations" && !!obs.get(l.id)?.live;
  const withPast = lines.filter((l) => isLive(l) && obs.get(l.id)?.hasPred);

  // 1. Supersession. Only worth the chain when a journal could restate a replaced fact (or the caller wants the replaced
  // fact itself placed), and a live observation in the list has one.
  if (withPast.length && (journalIds.length || opts.replaced)) {
    const chain = await db.many<{ newer: number; anc: number }>(
      `WITH RECURSIVE chain(newer, anc, depth) AS (
         SELECT newer, anc, 1 FROM (
           SELECT p.superseded_by AS newer, p.id AS anc FROM observations p WHERE p.superseded_by = ANY($1::int[])
           UNION
           SELECT n.id AS newer, n.supersedes AS anc FROM observations n WHERE n.id = ANY($1::int[]) AND n.supersedes IS NOT NULL
         ) base
         UNION
         SELECT c.newer, p.id, c.depth + 1 FROM chain c JOIN observations p ON p.superseded_by = c.anc WHERE c.depth < ${CHAIN_DEPTH}
       )
       SELECT DISTINCT newer, anc FROM chain`,
      [withPast.map((l) => l.id)]);
    const ancestors = new Map<number, Set<number>>();
    for (const r of chain) {
      const set = ancestors.get(Number(r.newer)) ?? new Set<number>();
      set.add(Number(r.anc));
      ancestors.set(Number(r.newer), set);
    }
    const triples: Array<{ older: Line; newer: Line; replaced: number; seenAt: number }> = [];
    for (const n of withPast) {
      const replaced = ancestors.get(n.id);
      if (!replaced?.size) continue;
      const nAt = obs.get(n.id)?.at ?? null;
      for (const l of lines) {
        if (l.vectorId === n.vectorId) continue;
        if (l.table === "observations") {
          if (opts.replaced && replaced.has(l.id)) add(l.vectorId, n.vectorId);
          continue;
        }
        const lAt = atOf(l);
        if (nAt === null || lAt === null || !(lAt < nAt)) continue;
        for (const p of replaced) triples.push({ older: l, newer: n, replaced: p, seenAt: Math.max(l.rank, n.rank) });
      }
    }
    if (triples.length) {
      // The best-ranked pairs first, so a cap trims the ones least seen.
      triples.sort((a, b) => a.seenAt - b.seenAt);
      const shown = triples.slice(0, MAX_TRIPLES);
      if (triples.length > shown.length) {
        console.error(`[search] newer-first: ${triples.length} pairs to compare, the ${MAX_TRIPLES} best-ranked were (the rest keep their order)`);
      }
      const rows = await db.many<{ l: string; n: string; model: string; lp: string | number; ln: string | number }>(
        `SELECT t.l, t.n, el.embedding_model AS model,
                1 - (el.embedding <=> ep.embedding) AS lp, 1 - (el.embedding <=> en.embedding) AS ln
           FROM unnest($1::text[], $2::text[], $3::int[]) AS t(l, n, p)
           JOIN embeddings el ON el.id = t.l
           JOIN embeddings en ON en.id = t.n
           JOIN embeddings ep ON ep.source_type = 'observation' AND ep.source_id = t.p
          WHERE el.embedding IS NOT NULL AND en.embedding IS NOT NULL AND ep.embedding IS NOT NULL
            AND el.embedding_model IS NOT NULL AND el.embedding_model = en.embedding_model AND el.embedding_model = ep.embedding_model`,
        [shown.map((t) => t.older.vectorId), shown.map((t) => t.newer.vectorId), shown.map((t) => t.replaced)]);
      for (const r of rows) {
        const bar = thresholdsForModel(r.model).contradictionSimilarity;
        const lp = Number(r.lp);
        const ln = Number(r.ln);
        if (Number.isFinite(lp) && Number.isFinite(ln) && lp >= bar && lp > ln) add(r.l, r.n);
      }
    }
  }

  // 2. The mind's own words, read as ageing reads them.
  const own = await readOwnLinks(env, ["overturned", "changed_mind", "kept_despite"], {
    observations: obsIds.map(String), journals: journalIds.map(String),
  });
  if (own.length) {
    const standing = standingOverturns(own);
    const byKey = new Map(lines.map((l) => [ageingKey(l.table, l.id), l]));
    for (const k of own) {
      if (k.kind !== "overturned" && k.kind !== "changed_mind") continue;
      const older = byKey.get(ageingKey(k.to.table, k.to.id));
      const newer = byKey.get(ageingKey(k.from.table, k.from.id));
      if (!older || !newer) continue;
      // An overturn that no longer stands (the mind kept it despite) moves nothing; changed_mind has no such exemption.
      if (k.kind === "overturned" && !standing.has(ageingKey(older.table, older.id))) continue;
      // The newer end is a live memory, not a retired one, and really is the later of the two.
      if (newer.table === "observations" && !isLive(newer)) continue;
      const nAt = atOf(newer);
      const oAt = atOf(older);
      if (nAt === null || oAt === null || !(oAt < nAt)) continue;
      add(older.vectorId, newer.vectorId);
    }
  }
  return out;
}

/**
 * The ranks of `lines` (each with the place it holds in a ranking, 1 being the top) after the older line of each pair goes
 * below the newer, among the lines whose rank is within `window` only. They swap ranks among themselves; a line outside the
 * window keeps its rank and stays outside, and no line enters it: whoever can see only the window sees the same lines.
 * Returns each line's id to its new rank (all of them, unchanged ones included).
 */
export function ranksWithin<T extends { rank: number }>(lines: readonly T[], idOf: (line: T) => string, yields: Yields, window: number): Map<string, number> {
  // In rank order whatever order they came in: the places are handed back by position, so an unsorted list would put a line in another's place.
  const inside = lines.filter((l) => l.rank <= window).sort((a, b) => a.rank - b.rank);
  const settled = settleBelow(inside, idOf, yields);
  const out = new Map(lines.map((l) => [idOf(l), l.rank]));
  settled.forEach((l, i) => out.set(idOf(l), inside[i].rank));
  return out;
}

/**
 * readYields, as an addition that is never a way for a search or a cue to fail: a read that fails is logged by its error
 * class only (never its message, which can carry what the mind wrote) and the lines stay in the order they were ranked.
 * It runs on the caller's env, so in the cue it runs on the cue's one bounded connection, under its statement timeout.
 */
export async function readYieldsOrNone(env: Env, vectorIds: readonly string[], opts: YieldOptions = {}): Promise<Map<string, string[]>> {
  try {
    return await readYields(env, vectorIds, opts);
  } catch (e) {
    console.error(`[search] newer-first: the order of newer and older lines was not read (${errClass(e)}); left as ranked`);
    return new Map();
  }
}

/**
 * `items` with every line that yields placed just below the last of the newer lines it yields to that is in the list. A
 * line waits until every newer line it yields to (that is in the list) has been placed, and goes in right after the last of
 * them; everything else keeps its relative order, and the same lines always come back: a line is moved, never dropped.
 * Lines that wait on each other (data that cycles, which a record in time order cannot) keep their original order, at the end.
 */
export function settleBelow<T>(items: readonly T[], idOf: (item: T) => string, yields: Yields): T[] {
  if (!yields.size || items.length < 2) return [...items];
  const present = new Set(items.map(idOf));
  const waitsOn = (item: T): string[] => (yields.get(idOf(item)) ?? []).filter((id) => present.has(id) && id !== idOf(item));
  const placed = new Set<string>();
  const out: T[] = [];
  let waiting: T[] = [];
  const release = (): void => {
    for (let again = true; again;) {
      again = false;
      const still: T[] = [];
      for (const item of waiting) {
        if (waitsOn(item).every((id) => placed.has(id))) {
          out.push(item);
          placed.add(idOf(item));
          again = true;
        } else still.push(item);
      }
      waiting = still;
    }
  };
  for (const item of items) {
    if (waitsOn(item).every((id) => placed.has(id))) {
      out.push(item);
      placed.add(idOf(item));
      release();
    } else waiting.push(item);
  }
  return [...out, ...waiting];
}
