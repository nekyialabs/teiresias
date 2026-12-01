/**
 * The cue: a line or two of a mind's own memory, put under the person's message when one truly fits.
 *
 * Recall is pull-only: a mind finds a memory only if it thinks to search. A Claude Code UserPromptSubmit hook
 * (skills/teiresias/hooks/cue.mjs) sends the person's message here, and what comes back is added under it, so the mind
 * is reminded without asking. The idea is mnemos's (Apache-2.0, cue.py); this is a new implementation (docs/cue.md).
 *
 * The path, and what makes it quiet:
 *   1. The `cue` switch (off for every mind). Off: empty, and nothing else is done, not even a read of the memory.
 *   1b. A mind whose `cue_mode` is "hint" (default "memory") gets the name hint instead of everything below: pointers to the things the
 *      message names, no memory text, no search, no embedder (cue-hint.ts, docs/cue.md "The name hint").
 *   2. A message with fewer than four content words is never cued.
 *   3. The same search a mind makes (searchHybrid), over observations and journals only: the meaning lane and the word
 *      lane fused. With external_embedding off, or the embedder down, it is the word lane alone and the message is not
 *      sent anywhere: the same consent as a search question, and no new one.
 *   4. A candidate under the floor is dropped; a memory whose row is superseded, archived, expired or the daemon's own
 *      (a consolidation, a reflection, anything it wrote) is dropped; one already shown in this session is dropped.
 *      What is left is put in order once more (newer-first.ts): an older line the mind's own record says a newer one
 *      overtook goes below it, so a stale journal is not the top line over the current fact. Nothing is dropped by it.
 *      OFF by the house default (CUE_PASSAGES_ON = false: a replay found they change nothing); then every row is scored by its own
 *      cosine and no query vector is taken for them. When on, each remaining candidate that has a cosine is scored by the better of its own cosine and its best passage's
 *      (passage-hits.ts, the night pass daemon/cue-passages.ts; docs/cue.md, "Passages"): a long journal in which one
 *      sentence answers the message is read by that sentence. One more statement, on the message's vector the search already
 *      made (takeQueryEmbedding: no second embedder call); a row with no passages is scored as it always was.
 *   5. The gate (cue-gate.ts) with the house's strict bars (cue-defaults.ts) lets through at most two.
 *   6. All of it within CUE_BUDGET_MS. On the deadline, or on any error, the answer is empty. A cue never blocks or
 *      breaks the person's message.
 *
 * What a cue writes: one daily count (cue-days.ts, migration 0007). With the switch on, one is added to the mind's row for
 * its local day, under "gave lines" or one of four silent reasons. It is a separate statement on the mind's own pool, started
 * after the answer is decided and not waited for, so it cannot delay or change the answer; a failure of it is logged by class
 * alone. Off writes nothing. Beyond that count a cue writes nothing. It does not write as the mind, does not count as a sit, a surfacing or an access, writes no
 * receipt, and keeps no message: the message is held in memory for the length of the call only. The shared
 * query-embedding cache (mind-helpers.ts) would otherwise hold it as a key, so the cue takes its entry out again when the
 * search is done (forgetQueryEmbedding), whether the cue answered or ran out of time. The only other thing remembered is, per
 * session, the ids of the memories already shown (cue-seen.ts, in the server process's memory, with expiry). Nothing is
 * logged: not the message, not the ids, not the scores.
 *
 * A dry run may also ask for the structure lane (`lanes: "structure"`, cue-structure.ts, docs/cue.md): a second way of finding candidates by the
 * things the message names. It is read-only like the rest of the dry run and never runs live.
 *
 * The deadline is real for the database: all of the cue's statements run on one checked-out connection whose
 * statement_timeout is set, before each statement, to what is left of the budget, and a statement started with nothing
 * left is not sent. When the budget runs out Postgres cancels what is running; the work does not carry on in the
 * background. The embedder call takes its deadline from the same budget (embed-budget.ts).
 */

import { dbOf, type Conn, type Db } from "../db";
import type { Env } from "../types";
import { CUE_LINE, CUE_HEADER, CUE_CUT, CUE_HINT_ITEM, CUE_HINT_TOPIC_ITEM } from "../voice/cue";
import { mindSlugOf } from "../minds/names";
import {
  cueBarsForModel, CUE_BUDGET_MS, CUE_DRY_BUDGET_MS, CUE_DRY_TEXT_CHARS, CUE_FLOOR, CUE_GATE_HOUSE, CUE_HUB_LAMBDA, CUE_LINE_CHARS, CUE_MAX_RARE_LOOKUPS,
  STRUCTURE_RESERVE_MS, CUE_MESSAGE_CHARS, CUE_RARE_NEEDS_UNCOMMON, CUE_TOP_K, CUE_TOTAL_CACHE_MS, CUE_WEIGHED_LOWERS_ONLY, CUE_UNEMBEDDED_SCAN_CAP, CUE_JOURNALS_DEFAULT, cuePassagesOn, type CueJournalsMode,
} from "./cue-defaults";
import { capJournals, readCueJournals, readHubsOrNone, rerankByHub } from "./cue-cast";
import { tallyCue } from "./cue-days";
import { barScore, contentWords, judgeCue, type CueCandidate, type CueCorpus, type CueReason } from "./cue-gate";
import { markSeen, seenIn } from "./cue-seen";
import { hintFor, hintKey, logHintsShown, readCueMode, type HintResult } from "./cue-hint";
import { ranksWithin, readYieldsOrNone } from "./newer-first";
import { withEmbedBudget } from "./embed-budget";
import { forgetQueryEmbedding, takeQueryEmbedding, searchHybrid } from "./mind-helpers";
import { readPassageHitsOrNone, type PassageHit } from "./passage-hits";
import { CUE_JOURNAL_LIVE, CUE_OBSERVATION_LIVE } from "./cue-live";
import { emptyStructure, readStructure, StructureTimeout, type StructureBlock } from "./cue-structure";
import { errClass } from "./err-class";
import { resultModel, vectorModel } from "./embedding-models";
import { readMindFlag } from "./mind-settings";
import { readAboutOfMany, type AboutRef } from "../memory/memory-entities";
import { localDay, mindTimeZone } from "./time";
import { withTimeout } from "./with-timeout";

export interface CueRequest {
  message: string;
  /** The Claude Code session id. Without one nothing is remembered between messages, so a memory can be cued again. */
  session?: string;
}

/** One line of a cue: a memory, with what it is, where, and when. */
export interface CueLine {
  /** The vector id, e.g. obs-3-45 or journal-12. For a hint, `thing-<id>`: the key the seen set holds. */
  vectorId: string;
  /**
   * "hint" is a name hint's pointer to a thing (cue-hint.ts), not a memory: it carries no memory text. "topic" is a pointer to a topic of
   * the index (cue_index; cue-index.ts), only with the index on: its label and how much it holds, no memory text either.
   */
  kind: "observation" | "journal" | "hint" | "topic";
  /** The row's id in its table: what mind_search and episode_recall open it by. For a hint, the thing's id (entities.id). */
  id: number;
  /** The day it is from (the mind's local day), or null. For a hint, the day the thing was last touched. */
  day: string | null;
  /** Its words, cut cleanly to about CUE_LINE_CHARS. For a hint, the pointer: name, kind, how much is kept, when last touched. */
  text: string;
  /** Its own cosine to the message, or null for a word match. Always null for a hint: it has no score. */
  cosine: number | null;
  /** A hint only: the thing's name, its kind and how much is kept on it. */
  thing?: { name: string; type: string; kept: number };
  /** A topic only: its label, how many memories it holds, and its words that the message holds. For a topic, `id` is its place in the index tonight. */
  topic?: { label: string; kept: number; words: string[] };
}

export type CueOutcome = CueReason | "off" | "timeout" | "error";

export interface CueAnswer {
  lines: CueLine[];
  /** Why there are none, or "cued". Names no memory and no word of the message. */
  reason: CueOutcome;
  /** The text to put under the message: the header and the lines, or "" when there are none. */
  text: string;
  /** Only for a dry run: the cast before the gate, and what the gate said of each candidate. */
  dry?: CueDryReport;
  /** Only for a dry run asked for `mode: "hint"`: what hint mode would print, and what it left out and why. Replaces `dry` (there is no cast). */
  hint?: HintResult;
}

/** What a dry run is asked: as of a moment, and the two things it may switch for a comparison. Nothing else changes. */
export interface CueDryOptions {
  /** An ISO timestamp: rows (observations by added_at, journals by created_at) after it are not in the cast or the word counts. */
  asOf?: string;
}

/** Weighing choices that are normally the house's or the mind's own; a dry run (and the harness) may set them for one call. */
export interface CueCastOverrides {
  /** false: no commonness weighing. Left out: on (the live behaviour). */
  hub?: boolean;
  /** Instead of the mind's cue_journals. */
  journals?: CueJournalsMode;
  /** Instead of CUE_HUB_LAMBDA: for the recall harness's sweep, never set by the route. */
  lambda?: number;
  /** false: a shared word is rare by the mind's memories alone, as before the common-English rule. Left out: CUE_RARE_NEEDS_UNCOMMON. */
  rareUncommon?: boolean;
  /** false: the gate reads the raw cosine against its bars, as before it read the weighed one. For the recall harness's comparison, never set by the route. */
  gateReadsWeighed?: boolean;
  /** false: the weighed cosine may lift a candidate over the bars as well as lower it. Left out: CUE_WEIGHED_LOWERS_ONLY (on). A dry run's `lowers_only`. */
  gateLowersOnly?: boolean;
  /** true: a row is scored by the better of its own cosine and its best passage's. false: by its own cosine alone, as before passages. Left out: the house default (CUE_PASSAGES_ON, off). A dry run's `passages`. */
  passages?: boolean;
}

/** One candidate of the cast, as a dry run shows it. */
export interface CueDryCandidate {
  id: string;
  kind: "observation" | "journal";
  row: number;
  day: string | null;
  /** The place after the cast was weighed (commonness, newer-first), or null for a journal the cap left out. */
  rank: number | null;
  /** The place the search gave it. */
  searchRank: number;
  /** Its own (whole-row) cosine to the message, or null for a word match. */
  cosine: number | null;
  /** The cosine of its best passage to the message, or null when it has no passages that count (none made yet, edited since, another model, `passages: false`, or a word match). */
  passageCosine: number | null;
  /** Which passage that was: its ordinal in the row's passages and where it lies in the row's text (UTF-16 offsets, end exclusive); null with no passageCosine. */
  passage: { ordinal: number; start: number; end: number; compared: number } | null;
  /** The number the hub weighing and the gate's bars started from: the better of `cosine` and `passageCosine`; null for a word match. */
  score: number | null;
  /** Which of the two decided `score`: "row" (its own cosine, also when it has no passages) or "passage"; null for a word match. */
  decidedBy: "row" | "passage" | null;
  /** Whether the word lane found it. */
  wordLane: boolean;
  /** The rare words the message and the memory share, as the gate counted them. */
  sharedRare: string[];
  /** Its hub (how common it is: mean cosine to its nearest neighbours), the median when it has none; null when the mind has no hubs yet. */
  commonness: number | null;
  /** cosine - lambda * (commonness - median), the number the cast was ranked by; null for a word match or without hubs. */
  adjusted: number | null;
  /** Its words cut cleanly to about CUE_DRY_TEXT_CHARS. */
  text: string;
  /** The line as the cue would print it (kind, id, day, words cut to about CUE_LINE_CHARS), without its closing newline. */
  line: string;
  /** The cut words `line` shows, with no kind or id (with `day`, what a blind sheet prints). */
  words: string;
  /** The things it is linked to (memory_entities, 0011), strongest first, with role and weight; declined links left out. Display only: nothing in the ranking reads it. */
  about: Array<{ entity: string; role: "about" | "mentions"; weight: number }>;
  /** "line": the gate would show it. "silent": the gate saw it and did not. "dropped": it never reached the gate. */
  verdict: "line" | "silent" | "dropped";
  /** The gate's reason, or "journal-cap" / "journals-none" for a dropped journal. */
  reason: string;
}

export interface CueDryReport {
  asOf: string | null;
  journals: CueJournalsMode;
  /** Whether a shared word had to be uncommon in English as well as rare in the memories (the `rare_uncommon` switch). */
  rareUncommon: boolean;
  /** Whether the weighed cosine could only lower what the gate's bars read (the `lowers_only` switch). */
  lowersOnly: boolean;
  hub: { on: boolean; median: number | null; lambda: number; computedAt: string | null };
  /** Whether passages were read for this call (the `passages` switch, and the message's vector being there), and how many candidates had some that counted. */
  passages: { on: boolean; withPassages: number };
  floor: number;
  /** Candidates under the floor, and found rows that are not live memory (superseded, archived, expired, the daemon's own). */
  belowFloor: number;
  notLive: number;
  candidates: CueDryCandidate[];
  /** Only when the dry run asked for the structure lane (`lanes: "structure"`): its block, for the same message at the same `as_of`. Absent otherwise. */
  structure?: StructureBlock;
}

const empty = (reason: CueOutcome): CueAnswer => ({ lines: [], reason, text: "" });

/** The text of a cue's lines, with the small header above. Empty for no lines. */
export function cueText(lines: readonly CueLine[]): string {
  if (!lines.length) return "";
  return CUE_HEADER + lines.map((l) => CUE_LINE(l.kind, l.id, l.day, l.text)).join("");
}

/** A memory's words on one line, cut at the end of a sentence if one falls late enough, else at a word, never in the middle of one. */
export function cutCleanly(text: string, max: number = CUE_LINE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const room = flat.slice(0, max);
  const sentence = Math.max(room.lastIndexOf(". "), room.lastIndexOf("! "), room.lastIndexOf("? "));
  if (sentence >= max * 0.6) return room.slice(0, sentence + 1);
  const space = room.lastIndexOf(" ");
  const cut = space >= max * 0.5 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:.\-–—]+$/, "")}${CUE_CUT}`;
}

interface Row {
  kind: "observation" | "journal";
  id: number;
  text: string;
  at: Date | string | null;
  entryDate: string | null;
}

/** The table and row id behind a vector id: obs-{entity}-{obs}, journal-{id}. Null for any other kind of vector. */
function rowOf(vectorId: string): { kind: "observation" | "journal"; id: number } | null {
  const obs = /^obs-\d+-(\d+)$/.exec(vectorId);
  if (obs) return { kind: "observation", id: Number(obs[1]) };
  const journal = /^journal-(\d+)$/.exec(vectorId);
  if (journal) return { kind: "journal", id: Number(journal[1]) };
  return null;
}

/**
 * The rows among these that are the mind's own live memory: not superseded, archived or expired, and not written by the
 * daemon (a consolidation, a reflection, anything marked derived or written by a daemon pass). Read-only.
 */
async function liveRows(env: Env, obsIds: number[], journalIds: number[]): Promise<Map<string, Row>> {
  const db = dbOf(env);
  const out = new Map<string, Row>();
  if (obsIds.length) {
    const rows = await db.many<{ id: number; content: string; added_at: Date | string | null }>(
      `SELECT id, content, added_at FROM observations
        WHERE id = ANY($1::int[])
          AND ${CUE_OBSERVATION_LIVE}`,
      [obsIds],
    );
    for (const r of rows) out.set(`observation:${r.id}`, { kind: "observation", id: r.id, text: r.content, at: r.added_at, entryDate: null });
  }
  if (journalIds.length) {
    const rows = await db.many<{ id: number; content: string; created_at: Date | string | null; entry_date: string | null }>(
      `SELECT id, content, created_at, entry_date FROM journals
        WHERE id = ANY($1::int[])
          AND ${CUE_JOURNAL_LIVE}`,
      [journalIds],
    );
    for (const r of rows) out.set(`journal:${r.id}`, { kind: "journal", id: r.id, text: r.content, at: r.created_at, entryDate: r.entry_date });
  }
  return out;
}

function dayOf(env: Env, row: Pick<Row, "at" | "entryDate">): string | null {
  if (row.entryDate && /^\d{4}-\d{2}-\d{2}/.test(row.entryDate)) return row.entryDate.slice(0, 10);
  if (!row.at) return null;
  const when = new Date(row.at);
  return Number.isNaN(when.getTime()) ? null : localDay(when, mindTimeZone(env));
}

/**
 * A memory's line exactly as a cue prints it, without its closing newline: the kind, the id, the mind's local day and the words cut
 * cleanly (CUE_LINE, cutCleanly). The dry run's `line` for every candidate, and the structure lane's, so the two lanes' lines look alike.
 */
export function cueLine(env: Env, row: { kind: string; id: number | string; at: Date | string | null; entryDate: string | null; text: string }): string {
  return cueParts(env, row).line;
}

/** A line and its two parts that say nothing of kind or id: the `day` the line shows (or null) and the cut `words` it shows. */
export function cueParts(env: Env, row: { kind: string; id: number | string; at: Date | string | null; entryDate: string | null; text: string }): { line: string; day: string | null; words: string } {
  const day = dayOf(env, row);
  const words = cutCleanly(row.text);
  return { line: CUE_LINE(row.kind, row.id, day, words).replace(/\n$/, ""), day, words };
}

/**
 * How many of the mind's observations and journals hold each of these words, and roughly how many there are, for the rare-word
 * test. It is not the word lane's `prepareWords` (src/vectors.ts): that counts embedded rows only, by design, and a word held
 * only by rows waiting for a vector weighs as rare there; the cue must not read such a word as rare, so this also counts the
 * unembedded rows and stops at its own rare threshold (docs/cue.md). At most
 * CUE_MAX_RARE_LOOKUPS words, the longest first, each counted on the existing word index (embeddings.content_tsv, GIN) and
 * stopping a little past the rare threshold; memories with no vector are counted by one capped pass over just those. The
 * counts are indexed and capped, not exact: they include archived and superseded rows that have a vector. The
 * text search config is the one search uses ('simple'), so a word that tokenises differently from contentWords is
 * counted by the database's reckoning.
 */
export async function wordFrequencies(env: Env, words: readonly string[], asOf?: string): Promise<CueCorpus> {
  const db = dbOf(env);
  // The longest words first: they are the rare ones, and a message has more words than are worth a lookup.
  const wanted = [...new Set(words)].sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, CUE_MAX_RARE_LOOKUPS);
  const total = await memoryTotal(env, asOf);
  // As of a moment (a dry run replaying the past): only rows written by then are counted, in the index and out of it.
  const at = asOf ? `$3::timestamptz` : null;
  const indexedAsOf = at
    ? `AND (CASE e.source_type
              WHEN 'observation' THEN EXISTS (SELECT 1 FROM observations ao WHERE ao.id = e.source_id AND ao.added_at <= ${at})
              ELSE EXISTS (SELECT 1 FROM journals aj WHERE aj.id = e.source_id AND aj.created_at <= ${at}) END)`
    : "";
  // A count that reaches the rare threshold says "not rare" and need not go on: stop counting a little past it.
  const cap = Math.max(3, Math.ceil(CUE_GATE_HOUSE.rareShare * total) + 2);
  const docFreq = new Map<string, number>();
  if (wanted.length) {
    // Memories with a vector: the word index (GIN), a capped count for each word.
    const indexed = await db.many<{ word: string; df: string | number }>(
      `SELECT w.word, (SELECT count(*) FROM (SELECT 1 FROM embeddings e
                         WHERE e.source_type IN ('observation', 'journal') AND e.content_tsv @@ plainto_tsquery('simple', w.word)
                         ${indexedAsOf}
                         LIMIT $2) hits) AS df
         FROM unnest($1::text[]) AS w(word)`,
      asOf ? [wanted, cap, asOf] : [wanted, cap],
    );
    for (const r of indexed) docFreq.set(r.word, Number(r.df));
    // Memories with none (a mind that keeps its words home): no index to ask, so one capped pass over just those.
    const bare = await db.many<{ word: string; df: string | number }>(
      `WITH bare AS MATERIALIZED (
         (SELECT to_tsvector('simple', o.content) AS v FROM observations o
           WHERE o.archived_at IS NULL AND o.superseded_by IS NULL
             AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id)
             ${at ? `AND o.added_at <= ${at}` : ""}
           LIMIT $2)
         UNION ALL
         (SELECT to_tsvector('simple', j.content) FROM journals j
           WHERE NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id = 'journal-' || j.id)
             ${at ? `AND j.created_at <= ${at}` : ""}
           LIMIT $2)
       )
       SELECT w.word, count(*) AS df FROM bare, unnest($1::text[]) AS w(word) WHERE bare.v @@ plainto_tsquery('simple', w.word) GROUP BY w.word`,
      asOf ? [wanted, CUE_UNEMBEDDED_SCAN_CAP, asOf] : [wanted, CUE_UNEMBEDDED_SCAN_CAP],
    );
    for (const r of bare) docFreq.set(r.word, (docFreq.get(r.word) ?? 0) + Number(r.df));
  }
  return { docFreq, total };
}

const totals = new Map<string, { at: number; total: number }>();

/** Forget the kept memory counts (tests). */
export function forgetCueCounts(): void {
  totals.clear();
}

/**
 * How many observations and journals the mind has, roughly: the planner's estimate when the tables have been analysed (free),
 * else a count capped at 200,000 of each. Kept for CUE_TOTAL_CACHE_MS per mind: the rare-word test only needs the order of magnitude.
 */
async function memoryTotal(env: Env, asOf?: string): Promise<number> {
  const db = dbOf(env);
  if (asOf) {
    // A replay of the past counts what was there then, exactly (capped), and keeps nothing.
    const then = await db.one<{ n: string | number }>(
      `SELECT (SELECT count(*) FROM (SELECT 1 FROM observations WHERE added_at <= $1::timestamptz LIMIT 200000) a)
            + (SELECT count(*) FROM (SELECT 1 FROM journals WHERE created_at <= $1::timestamptz LIMIT 200000) b) AS n`,
      [asOf],
    );
    return Number(then?.n ?? 0);
  }
  const kept = totals.get(db.key);
  if (kept && Date.now() - kept.at < CUE_TOTAL_CACHE_MS) return kept.total;
  const estimate = await db.one<{ n: string | number | null }>(
    `SELECT (SELECT reltuples FROM pg_class WHERE oid = 'observations'::regclass) + (SELECT reltuples FROM pg_class WHERE oid = 'journals'::regclass) AS n`,
  );
  let total = Number(estimate?.n ?? 0);
  if (!(total > 0)) {
    const exact = await db.one<{ n: string | number }>(
      `SELECT (SELECT count(*) FROM (SELECT 1 FROM observations LIMIT 200000) a) + (SELECT count(*) FROM (SELECT 1 FROM journals LIMIT 200000) b) AS n`,
    );
    total = Number(exact?.n ?? 0);
  }
  totals.set(db.key, { at: Date.now(), total });
  return total;
}

export interface CueOptions {
  /** Milliseconds for the whole call (tests make it small). */
  budgetMs?: number;
  /** The clock for the seen set (tests). */
  now?: number;
  /**
   * A dry run (docs/cue.md, "Testing your own cue"): the cast before the gate and the gate's verdict on each candidate.
   * It needs the mind's own token (the route checks) but not the `cue` switch; it marks nothing seen, counts nothing in
   * cue_days, and ignores the session. `asOf` leaves out what was written after that moment.
   */
  dry?: CueDryOptions;
  /** Weighing set for this call only: a dry run's comparison, or the harness. The route passes these for a dry run alone. */
  cast?: CueCastOverrides;
  /**
   * A dry run only: "structure" adds the structure lane's block to the report (shared/cue-structure.ts), for the same message at the same
   * `as_of`. Ignored without `dry`. Left out: the report is what it was.
   */
  lanes?: "structure";
  /** A dry run with `lanes: "structure"` only: list the lane's whole pool (ids, no words) in its block. */
  structurePool?: boolean;
  /** Tests: milliseconds the structure lane may take, in place of what is left of the dry run's budget less STRUCTURE_RESERVE_MS. */
  structureBudgetMs?: number;
  /**
   * A dry run only: "hint" shows what the name hint (cue-hint.ts) would print for the message, whatever the mind's stored `cue_mode` is, and
   * nothing else (no cast, no lanes). It marks nothing seen and writes nothing to the shown log. Ignored without `dry`: a live cue follows
   * the stored mode.
   */
  mode?: "hint";
}

/**
 * The cue for one message. Never throws; answers empty on the deadline and on any error. Read-only on the mind's memory.
 */
export async function cueFor(env: Env, request: CueRequest, options: CueOptions = {}): Promise<CueAnswer> {
  const budget = options.budgetMs ?? (options.dry ? CUE_DRY_BUDGET_MS : CUE_BUDGET_MS);
  const deadline = Date.now() + budget;
  // Work that outlives the deadline must not mark anything as shown: the person never saw it.
  // `counted` becomes true once the switch has been read as on; only then is the cue tallied (cue-days.ts). A dry run never
  // sets it: it is not a cue anyone saw.
  const run: CueRun = { abandoned: false, counted: false };
  let answer: CueAnswer;
  try {
    answer = await withTimeout(
      withEmbedBudget(budget, () => withinDeadline(env, deadline, budget, async (bounded) => {
        // A dry run asked for the name hint shows that and nothing else.
        if (options.dry && options.mode === "hint") return hintWithin(bounded, request, run, options);
        const hub = await cueWithin(bounded, request, run, options);
        return options.dry && options.lanes === "structure" ? withStructure(bounded, request, run, options, hub, deadline) : hub;
      })),
      budget,
      "cue",
    );
  } catch (e) {
    run.abandoned = true;
    answer = empty(e instanceof Error && /timed out|statement timeout/.test(e.message) ? "timeout" : "error");
  }
  // The answer is decided. The daily count is one more small statement on its own, not waited for, and never able to change
  // the answer: with the switch off (or not known to be on) nothing is written, and the "off" answer is not counted.
  if (run.counted) tallyCue(env, answer.reason, options.now);
  // A hint that was delivered is logged as shown (cue-hint.ts, migration 0018): the same way, a separate statement not waited for. Never a dry run.
  if (run.hinted && !options.dry && answer.reason === "cued") logHintsShown(env, run.hinted.thingIds, run.hinted.session, options.now);
  return answer;
}

/**
 * Run `work` with an env whose database is one checked-out connection under the cue's deadline: before each statement the
 * connection's statement_timeout is set to what is left of the budget, and a statement with nothing left is not sent. So when the
 * deadline passes, Postgres cancels the statement in flight and the work stops at its next step; it does not run on unseen.
 * The connection is destroyed afterwards, never pooled with these settings.
 */
export async function withinDeadline<T>(env: Env, deadline: number, budgetMs: number, work: (bounded: Env) => Promise<T>): Promise<T> {
  const base = dbOf(env);
  return base.connection(async (conn) => {
    const bounded = async <R>(statement: () => Promise<R>): Promise<R> => {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("cue timed out: no time left for the next statement");
      await conn.exec(`SELECT set_config('statement_timeout', $1, false)`, [String(Math.max(1, Math.ceil(left)))]);
      return statement();
    };
    const guarded: Conn = {
      one: (sql, params) => bounded(() => conn.one(sql, params)),
      many: (sql, params) => bounded(() => conn.many(sql, params)),
      exec: (sql, params) => bounded(() => conn.exec(sql, params)),
      discard: (error) => conn.discard(error),
    };
    const db: Db = { ...guarded, key: base.key, connection: (inner) => inner(guarded) };
    return work({ ...env, DB_OVERRIDE: db });
  }, { statementTimeoutMs: budgetMs, idleInTransactionMs: budgetMs * 2 });
}

/** What the cue's pieces tell each other during one call. */
interface CueRun {
  abandoned: boolean;
  counted: boolean;
  /** The message's vector as the search made it, kept for the structure lane when the dry run asked for it. Undefined when the search used none. */
  queryVector?: number[];
  /** A live name hint that was made: the things it named and the session, for the shown log once the answer is final. */
  hinted?: { thingIds: number[]; session: string };
}

/**
 * The name hint (cue-hint.ts, docs/cue.md "The name hint"): the pointers for the things the message names, in place of any memory line. Live,
 * it leaves out a thing already hinted in this session and remembers the ones it names; a dry run reads no session, remembers nothing and
 * answers with the report of what it would print. No search, no embedder, no memory text.
 */
async function hintWithin(env: Env, request: CueRequest, run: CueRun, options: CueOptions): Promise<CueAnswer> {
  const now = options.now ?? Date.now();
  const dry = options.dry;
  const message = (typeof request.message === "string" ? request.message : "").trim().slice(0, CUE_MESSAGE_CHARS);
  if (!message) return empty("too-short");
  const session = !dry && typeof request.session === "string" ? request.session.trim() : "";
  const mind = mindSlugOf(env);
  const result = await hintFor(env, { message, ...(session ? { seen: seenIn(mind, session, now) } : {}) });
  const lines: CueLine[] = result.things.map((t): CueLine => ({
    vectorId: hintKey(t.id), kind: "hint", id: t.id, day: t.lastTouched, cosine: null, thing: { name: t.name, type: t.type, kept: t.kept },
    text: CUE_HINT_ITEM(t.name, t.type, t.kept, t.lastTouched),
  }));
  // The index's topics (cue_index on), after the things: pointers too, remembered in the session by their labels' keys.
  for (const t of result.topics ?? []) {
    lines.push({
      vectorId: t.key, kind: "topic", id: t.id, day: t.lastTouched, cosine: null, topic: { label: t.label, kept: t.kept, words: t.shared },
      text: CUE_HINT_TOPIC_ITEM(t.label, t.kept, t.lastTouched),
    });
  }
  const reason: CueOutcome = lines.length ? "cued" : "nothing-passed";
  if (dry) return { lines, reason, text: result.text, hint: result };
  if (!lines.length) return empty("nothing-passed");
  if (run.abandoned) return empty("timeout");
  if (session) markSeen(mind, session, lines.map((l) => l.vectorId), now);
  // The shown log holds things only (its rows name an entities row); a topic is remembered in the session and logged nowhere.
  run.hinted = { thingIds: lines.filter((l) => l.kind === "hint").map((l) => l.id), session };
  return { lines, reason, text: result.text };
}

/**
 * The structure lane, after the hub cue's report is made (whatever it answered: the lane is a second way of finding candidates for
 * the same message, so a message the hub found nothing for still gets its structure block). It shares the dry run's budget: it stops
 * STRUCTURE_RESERVE_MS before the end so the rest of the report stands, and when it runs out its block says `silent: "timeout"`.
 * A message the cue would never answer (under four content words) is quiet here too, as it would be live.
 */
async function withStructure(env: Env, request: CueRequest, run: CueRun, options: CueOptions, hub: CueAnswer, deadline: number): Promise<CueAnswer> {
  const report = hub.dry;
  if (!report) return hub;
  const hasQuery = Boolean(run.queryVector);
  const message = (typeof request.message === "string" ? request.message : "").trim().slice(0, CUE_MESSAGE_CHARS);
  if (hub.reason === "too-short") return { ...hub, dry: { ...report, structure: emptyStructure("too-short", hasQuery) } };
  const until = options.structureBudgetMs !== undefined ? Date.now() + options.structureBudgetMs : deadline - STRUCTURE_RESERVE_MS;
  let structure: StructureBlock;
  try {
    structure = await readStructure(env, {
      message, ...(options.dry?.asOf ? { asOf: options.dry.asOf } : {}), now: options.now ?? Date.now(), queryVector: run.queryVector, until,
      lineOf: (row) => cueParts(env, row), pool: options.structurePool === true,
    });
  } catch (e) {
    const timedOut = e instanceof StructureTimeout || (e instanceof Error && /timed out|statement timeout/.test(e.message));
    if (!timedOut) console.error(`[cue] structure lane failed (${errClass(e)}); the rest of the dry report stands`);
    structure = emptyStructure(timedOut ? "timeout" : "error", hasQuery);
  }
  return { ...hub, dry: { ...report, structure } };
}

async function cueWithin(env: Env, request: CueRequest, run: CueRun, options: CueOptions): Promise<CueAnswer> {
  const now = options.now ?? Date.now();
  const dry = options.dry;
  // Off: nothing else is done. A dry run is the mind looking at its own memory, as mind_search does: it needs no switch, and it
  // is not counted (run.counted stays false).
  if (!dry) {
    if (!(await readMindFlag(env, "cue"))) return empty("off");
    run.counted = true;
    // The mind's mode: "hint" puts the name hint under the message in place of any memory line (the default, "memory", is what follows).
    if ((await readCueMode(env)) === "hint") return hintWithin(env, request, run, options);
  }
  const asOf = dry?.asOf;
  const report: CueDryReport | undefined = dry
    ? { asOf: asOf ?? null, journals: CUE_JOURNALS_DEFAULT, rareUncommon: options.cast?.rareUncommon ?? CUE_RARE_NEEDS_UNCOMMON, lowersOnly: options.cast?.gateLowersOnly ?? CUE_WEIGHED_LOWERS_ONLY, hub: { on: false, median: null, lambda: CUE_HUB_LAMBDA, computedAt: null }, passages: { on: false, withPassages: 0 }, floor: CUE_FLOOR, belowFloor: 0, notLive: 0, candidates: [] }
    : undefined;
  const withReport = (answer: CueAnswer): CueAnswer => (report ? { ...answer, dry: report } : answer);

  const message = (typeof request.message === "string" ? request.message : "").trim().slice(0, CUE_MESSAGE_CHARS);
  const messageWords = contentWords(message);
  if (messageWords.length < CUE_GATE_HOUSE.minContentWords) return withReport(empty("too-short"));

  // The same search a mind makes, over its observations and journals alone. With external_embedding off this is the word
  // lane and sends nothing; with it on, the message goes to the embedder the way a search question does.
  let fused: Awaited<ReturnType<typeof searchHybrid>>;
  // The message's vector, as the search made it, for the passages: TAKEN from the search's own cache entry in one step (read and
  // delete), so the message is not a cache key while the database is read, and there is no second embedder call. Only when the search
  // used a vector (a words-only search left none). If two cues share a message at once, the second may find the entry already taken:
  // it then reads its candidates by their own vectors, as before passages (it does not embed again; that would cost the budget and the
  // embedder for a refinement). It is held for this call only, as the message is.
  let messageVector: number[] | undefined;
  try {
    fused = await searchHybrid(env, message, CUE_TOP_K, { sourceTypes: ["observation", "journal"], ...(asOf ? { createdBefore: asOf } : {}) });
    // Off by the house default (CUE_PASSAGES_ON): then no vector is taken for them and the cue is as it was before passages. A dry run's
    // `passages: true` turns them on for that call, `passages: false` off.
    // The structure lane (a dry run's `lanes: "structure"`) needs the same vector for its cosines, and takes it here, once: no second embedder call.
    const forPassages = (options.cast?.passages ?? cuePassagesOn()) && !fused.wordsOnly;
    const forStructure = Boolean(dry && options.lanes === "structure") && !fused.wordsOnly;
    if (forPassages || forStructure) {
      const taken = await takeQueryEmbedding(env, message);
      if (forPassages) messageVector = taken;
      if (forStructure) run.queryVector = taken;
    }
  } finally {
    // The person's message is not to sit in the shared query cache after this call.
    await forgetQueryEmbedding(env, message);
  }
  const found = fused.matches.map((m, i) => ({
    vectorId: m.id,
    rank: i + 1,
    cosine: !m.wordMatch && Number.isFinite(m.score) ? m.score : null,
    wordLane: m.wordMatch === true || m.foundByWords === true,
    row: rowOf(m.id),
  }))
    .filter((c) => c.row !== null);
  // The floor: a candidate whose own cosine is under it is dropped. Its rank stays the place it had in the fused list.
  // The bars are in the space of the search's vectors (a words-only result has no cosine, so none is held to them).
  const bars = cueBarsForModel(resultModel(fused));
  if (report) report.floor = bars.floor;
  const placed = found.filter((c) => c.cosine === null || c.cosine >= bars.floor);
  if (report) report.belowFloor = found.length - placed.length;
  if (!placed.length) return withReport(empty("nothing-passed"));

  const rows = await liveRows(
    env,
    placed.filter((c) => c.row!.kind === "observation").map((c) => c.row!.id),
    placed.filter((c) => c.row!.kind === "journal").map((c) => c.row!.id),
  );

  // A dry run ignores the session: it reads the seen set of no one and marks none.
  const session = !dry && typeof request.session === "string" ? request.session.trim() : "";
  const mind = mindSlugOf(env);
  const seen = session ? seenIn(mind, session, now) : new Set<string>();
  const alive = placed.filter((c) => rows.has(`${c.row!.kind}:${c.row!.id}`) && !seen.has(c.vectorId));
  if (report) report.notLive = placed.length - alive.length;
  if (!alive.length) return withReport(empty("nothing-passed"));

  // Passages (passage-hits.ts): a candidate with a cosine of its own is scored by the better of that and its best passage's, and the
  // rest of the cue (the hub weighing, the order, the gate's bars) reads that number as it read the cosine before. A candidate with no
  // passages that count keeps its own cosine exactly; a word match (no cosine) is not given one. The floor above read the row's own cosine.
  // (This read and the hubs' read below stay one after the other: the cue's statements all go through its one deadline-bound client,
  // which sends one at a time, so running them in parallel would only queue them on that client.)
  const model = messageVector ? vectorModel(messageVector) : undefined;
  const hits = messageVector && model
    ? await readPassageHitsOrNone(env, messageVector, model,
        alive.filter((c) => c.cosine !== null).map((c) => ({ vectorId: c.vectorId, text: rows.get(`${c.row!.kind}:${c.row!.id}`)!.text })))
    : new Map<string, PassageHit>();
  if (report) report.passages = { on: Boolean(messageVector && model), withPassages: hits.size };
  const live = alive.map((c) => {
    const hit = c.cosine !== null ? hits.get(c.vectorId) : undefined;
    return { ...c, rowCosine: c.cosine, hit, cosine: hit && c.cosine !== null ? Math.max(c.cosine, hit.cosine) : c.cosine };
  });

  // Commonness (cue-cast.ts): a candidate that sits close to very many other memories is generic, and is ranked below a specific
  // one of the same cosine. Only the places of the cosine-bearing candidates are shuffled among themselves, so which places the
  // gate can see never changes. No hub yet for the mind, or a call that asked for none: the order the search gave.
  const hubOn = options.cast?.hub !== false;
  const reading = hubOn ? await readHubsOrNone(env, live.map((c) => c.vectorId)) : { median: null, hubs: new Map<string, number>() };
  const weighed = rerankByHub(live, reading, options.cast?.lambda ?? CUE_HUB_LAMBDA);
  const weighedBy = new Map(weighed.map((w) => [w.item.vectorId, w]));
  // In rank order: the weighing hands out new ranks but leaves the array in the search's order, and newer-first reads it by place.
  const settled = weighed.map((w) => ({ ...w.item, rank: w.rank })).sort((a, b) => a.rank - b.rank);
  if (report) report.hub = { on: hubOn && reading.median !== null, median: reading.median, lambda: options.cast?.lambda ?? CUE_HUB_LAMBDA, computedAt: reading.computedAt ?? null };

  // The current fact before the one it replaced (newer-first.ts): among these lines, an older one the mind's own record says
  // a newer one overtook goes below it, so the top line is the newer. Only among the lines already inside the gate's window
  // (its top ten): they swap ranks among themselves, and a line outside the window stays outside, so which lines the gate
  // can see never changes, only their order. A read that fails is logged and the cue goes on in fused order.
  const window = settled.filter((c) => c.rank <= CUE_GATE_HOUSE.topRank);
  const yields = await readYieldsOrNone(env, window.map((c) => c.vectorId));
  const ranks = ranksWithin(settled, (c) => c.vectorId, yields, CUE_GATE_HOUSE.topRank);
  const ordered = settled.map((c) => ({
    ...c,
    searchRank: live.find((l) => l.vectorId === c.vectorId)!.rank,
    kind: c.row!.kind,
    rank: ranks.get(c.vectorId) ?? c.rank,
    text: rows.get(`${c.row!.kind}:${c.row!.id}`)!.text,
  }));

  // Journals, as the mind chose (cue_journals): after the search and newer-first, before the gate. The gate's window is the
  // ranks as they are; a journal left out leaves its place empty.
  const journalsMode = options.cast?.journals ?? (await readCueJournals(env));
  if (report) report.journals = journalsMode;
  // The gate reads the weighed cosine (adjusted) against its bars when a candidate has one; the floor above already read the raw one.
  const readsWeighed = options.cast?.gateReadsWeighed !== false;
  const every: CueCandidate[] = ordered.map((c) => ({
    id: c.vectorId, rank: c.rank, cosine: c.cosine, text: c.text, adjusted: readsWeighed ? weighedBy.get(c.vectorId)!.adjusted : null,
  }));
  const gate = {
    ...bars.gate,
    rareNeedsUncommon: options.cast?.rareUncommon ?? CUE_RARE_NEEDS_UNCOMMON,
    weighedLowersOnly: options.cast?.gateLowersOnly ?? CUE_WEIGHED_LOWERS_ONLY,
  };
  /** The number the gate compares with its bars (null for a word match). */
  const scoreOf = (c: CueCandidate): number | null => barScore(c, gate)?.score ?? null;

  // The rare-word test needs counts only when a candidate could pass by it: one between the bars, or any in words-only.
  const weak = gate.cosineWeak;
  const strong = gate.cosineStrong;
  const needsCounts = every.some((c) => { const s = scoreOf(c); return s === null || (s >= weak && s < strong); });
  // Only a word the message and some candidate share can matter to the test.
  const inCandidates = new Set(every.flatMap((c) => contentWords(c.text)));
  const corpus: CueCorpus = needsCounts
    ? await wordFrequencies(env, messageWords.filter((w) => inCandidates.has(w)), asOf)
    : { docFreq: new Map(), total: 0 };

  // Which candidates could be shown at all: those the gate's bars let through (before its limit of lines). Only a journal that could
  // be a line counts toward the cap, so a weak journal that never would be does not crowd out a strong one; and the best of them,
  // whatever it is, is never the one the cap drops.
  const fitting = new Set(judgeCue(message, every, corpus, gate)
    .filter((v) => v.verdict === "line" || v.reason === "beyond-max-lines").map((v) => v.candidate.id));
  const scoreById = new Map(every.map((c) => [c.id, scoreOf(c)]));
  const strongest = ordered
    .filter((c) => fitting.has(c.vectorId))
    .sort((a, b) => (scoreById.get(b.vectorId) ?? -1) - (scoreById.get(a.vectorId) ?? -1) || a.rank - b.rank)[0] ?? null;
  const capped = capJournals(ordered, (c) => c.kind, journalsMode, { fits: (c) => fitting.has(c.vectorId), strongest });
  const keptIds = new Set(capped.kept.map((c) => c.vectorId));
  const candidates = every.filter((c) => keptIds.has(c.id));

  const verdicts = judgeCue(message, candidates, corpus, gate);
  const passed = verdicts.filter((v) => v.verdict === "line").map((v) => v.candidate);
  if (report) {
    // What each candidate is linked to (memory_entities, 0011), read once for the whole cast; a failed read is no links.
    const abouts = await readAboutOfMany(env, ordered.map((c) => rows.get(`${c.row!.kind}:${c.row!.id}`)!)
      .map((row) => ({ table: row.kind === "journal" ? "journals" as const : "observations" as const, id: String(row.id) })))
      .catch((e: unknown) => {
        console.error(`[cue] about not read for the dry run: ${e instanceof Error ? e.message : e}`);
        return new Map<string, AboutRef[]>();
      });
    const verdictOf = new Map(verdicts.map((v) => [v.candidate.id, v]));
    const shown = (c: (typeof ordered)[number], extra: Pick<CueDryCandidate, "verdict" | "reason" | "sharedRare" | "rank">): CueDryCandidate => {
      const row = rows.get(`${c.row!.kind}:${c.row!.id}`)!;
      const w = weighedBy.get(c.vectorId)!;
      return {
        id: c.vectorId, kind: row.kind, row: row.id, day: dayOf(env, row), searchRank: c.searchRank, cosine: c.rowCosine,
        passageCosine: c.hit?.cosine ?? null,
        passage: c.hit ? { ordinal: c.hit.ordinal, start: c.hit.start, end: c.hit.end, compared: c.hit.compared } : null,
        score: c.cosine,
        decidedBy: c.cosine === null ? null : c.hit && c.hit.cosine > (c.rowCosine ?? -Infinity) ? "passage" : "row",
        wordLane: c.wordLane, commonness: w.commonness, adjusted: w.adjusted, text: cutCleanly(row.text, CUE_DRY_TEXT_CHARS), line: cueParts(env, row).line, words: cutCleanly(row.text),
        about: (abouts.get(`${row.kind === "journal" ? "journals" : "observations"}:${row.id}`) ?? []).map((a) => ({ entity: a.entity, role: a.role, weight: a.weight })),
        ...extra,
      };
    };
    for (const c of ordered) {
      const v = verdictOf.get(c.vectorId);
      report.candidates.push(v
        ? shown(c, { verdict: v.verdict, reason: v.reason, sharedRare: v.sharedRare, rank: c.rank })
        : shown(c, { verdict: "dropped", reason: journalsMode === "none" ? "journals-none" : "journal-cap", sharedRare: [], rank: null }));
    }
    report.candidates.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.searchRank - b.searchRank);
  }
  if (!passed.length) return withReport(empty("nothing-passed"));

  const lines: CueLine[] = passed.map((c) => {
    const row = rows.get(`${rowOf(c.id)!.kind}:${rowOf(c.id)!.id}`)!;
    return {
      vectorId: c.id,
      kind: row.kind,
      id: row.id,
      day: dayOf(env, row),
      text: cutCleanly(row.text),
      cosine: c.cosine,
    };
  });

  if (run.abandoned) return empty("timeout");
  if (dry) return withReport({ lines, reason: "cued", text: "" });
  if (session) markSeen(mind, session, lines.map((l) => l.vectorId), now);
  return { lines, reason: "cued", text: cueText(lines) };
}
