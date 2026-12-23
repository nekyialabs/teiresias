/**
 * The identity diff: each spine row set beside what the mind has lived. The reading behind spine_diff.
 *
 * The idea is mnemos's "identity diff" (Apache-2.0): compare the stated self with the lived record, read-only, and
 * let the mind judge. This is a fresh implementation for this project's own tables; no code is taken from mnemos.
 *
 * Read-only, all of it: nothing here writes a row, proposes one, scores a row as right or wrong, or ranks the
 * rows against each other. It reports where the words of a line and the words of the mind's own memories meet
 * and where they part, and what the mind says it is and how long it has gone unlived.
 *
 * What counts as lived. Only the mind's own writes: written_by is exactly 'self' (so not the daemon's passes,
 * not 'self:tend' answers to its proposals, not imports and not the HTTP doors), and not derived (a
 * consolidation, a reflection, anything marked known_as 'derived'). Observations and journals only: dreams are
 * the daemon's and are not searched at all. A memory that bears on a line but is not the mind's own write is
 * left out of every judgement below and only counted, so the mind can see that something was set aside.
 *
 * How a memory "bears on" a line.
 *   Words, always: the line's distinctive words (its longest, up to KEYWORDS) are looked up with the same
 *   full-text search mind_search uses (vectorLexical), several forms of each, and a memory bears on the line when
 *   it holds at least two of those words (one, when the line has only one or two) after a crude stem.
 *   Meaning, only when external_embedding is on for this mind: the same hybrid search mind_search runs
 *   (searchHybrid), and a memory whose own cosine reaches the mind's redolence bar also bears on the line. With the
 *   switch off nothing is embedded and nothing is sent: searchHybrid is not called at all.
 *
 * Support and tension. Of the memories that bear on a line, one that turns away near one of the line's words
 * (not, never, no longer, stopped, instead...; a turning word the line itself uses does not count) pulls against
 * it; the rest support it. This is a rough sign by words and is said to be one. Meaning alone never makes a
 * tension: a cosine says "about the same thing", not "against".
 *
 * Stale. A line is "stated, not lately lived" when it is at least quietDays old and none of the mind's own
 * supporting memories is newer than quietDays. When the mind has written nothing of its own in quietDays no line
 * is called stale: the record is quiet, not the lines.
 *
 * An unnamed theme. A word the mind keeps living: in at least THEME_MIN_MEMORIES of its own recent memories on at
 * least THEME_MIN_DAYS different days, in no more than THEME_MAX_SHARE of them, and in no spine row, no compass
 * line and no entity name. At most THEMES_SHOWN. By words only, whatever the switches.
 *
 * Bounded: at most MAX_ROWS spine rows, CANDIDATES search results a row, a time budget across the rows.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { withLongScan } from "../shared/long-scan";
import { withTimeout } from "../shared/with-timeout";
import { vectorLexical } from "../vectors";
import { searchHybrid } from "../shared/mind-helpers";
import { readExternal } from "../shared/leaves";
import { thresholdsForResult } from "../shared/thresholds";
import { oneLine } from "../shared/text";
import { houseDay } from "../shared/time";

/** Spine rows read in one call, heaviest first. */
export const MAX_ROWS = 25;
/** Search results looked at for each row, per search. */
export const CANDIDATES = 40;
/**
 * Search results fetched for a row before the mind's own are picked from them, so the daemon's readings and
 * consolidations, which repeat a line's words, cannot push the mind's own memories out of the first CANDIDATES.
 * The search helpers cannot filter by who wrote a row, so it is fetched wide and filtered here.
 */
export const FETCH = 200;
/** Milliseconds one statement of the reading may run (the session's statement_timeout). */
export const STATEMENT_TIMEOUT_MS = 4000;
/** Milliseconds the meaning search (the embedder and the vector query) may take for one row. */
export const MEANING_TIMEOUT_MS = 4000;
/** The longest-word keywords a line is searched by. */
export const KEYWORDS = 8;
/** Milliseconds one reading may spend across all its rows. */
export const TIME_BUDGET_MS = 8000;
export const DEFAULT_QUIET_DAYS = 90;
export const MIN_QUIET_DAYS = 14;
export const MAX_QUIET_DAYS = 730;

/** The window the unnamed themes are counted over, and how much of it is read. */
export const THEME_WINDOW_DAYS = 120;
export const THEME_POOL = 300;
export const THEME_MIN_MEMORIES = 8;
export const THEME_MIN_DAYS = 4;
export const THEME_MAX_SHARE = 0.35;
export const THEMES_SHOWN = 3;
/** Two words whose memories overlap this much (Jaccard) are one theme. */
export const THEME_SAME_JACCARD = 0.7;

const DAY_MS = 86_400_000;

export interface Bearing {
  kind: "observation" | "journal";
  id: number;
  text: string;
  at: Date;
  /** Words shared with the line, over the line's keywords; plus the cosine when meaning found it. */
  strength: number;
  how: "words" | "meaning" | "both";
}

export interface RowReading {
  id: number;
  section: string;
  content: string;
  /** Days since the row was written. */
  ageDays: number;
  support: Bearing | null;
  supportCount: number;
  tension: Bearing | null;
  tensionCount: number;
  /** Days since the newest memory of the mind's own that bears on the line, for it or against it; null when none. */
  lastBearingDays: number | null;
  stale: boolean;
  tooNew: boolean;
  /** The search came back full, so a recent memory could have been crowded out. */
  searchFull: boolean;
  /** The line has no distinctive word to look for, so it was not read. */
  noWords: boolean;
  /** The search for this row failed or timed out, so it was not read. */
  unread: boolean;
}

export interface Theme {
  word: string;
  /** Words that live in the same memories, up to two. */
  with: string[];
  memories: number;
  days: number;
  lastDays: number;
  example: string;
}

export type MeaningMode = "words" | "words+meaning" | "meaning-down";

export interface IdentityDiff {
  mode: MeaningMode;
  quietDays: number;
  /** Spine rows there are (under the section, if one was given). */
  totalRows: number;
  rows: RowReading[];
  /** Rows not read because the cap was reached. */
  capped: boolean;
  /** Rows not read because the time ran out. */
  stoppedAfter: number | null;
  /** The mind wrote nothing of its own in quietDays. */
  quietMind: boolean;
  /** Memories that bear on a line and were left out because the mind did not write them itself. */
  setAside: number;
  themes: Theme[];
}

export interface DiffOptions {
  section?: string;
  quietDays?: number;
  now?: Date;
  budgetMs?: number;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const STOP = new Set((
  "a about above after again against all also am an and any are aren't as at be because been before being below between both but by " +
  "can can't cannot could couldn't did didn't do does doesn't doing don't down during each even ever every few for from further get " +
  "got had hadn't has hasn't have haven't having he her here hers herself him himself his how i i'd i'll i'm i've if in into is isn't " +
  "it it's its itself just let like made make many may me might more most much must my myself no nor not now of off often on once " +
  "one only or other our ours ourselves out over own same shall she should shouldn't so some such than that that's the their theirs " +
  "them themselves then there these they this those through to too under until up upon us very was wasn't we were weren't what when " +
  "where which while who whom whose why will with won't would wouldn't you your yours yourself yourselves " +
  "always really thing things something anything everything nothing still back also well way ways keep keeps kept going gone " +
  "come came comes know knew known think thought feel felt said says say told tell today yesterday tomorrow " +
  "want wanted wants need needed needs take took taken give gave given look looked looks seem seemed seems"
).split(/\s+/));

/** A crude stem, the same on both sides of a comparison: 'promises' and 'promised' meet. */
export function stemOf(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("ly")) w = w.slice(0, -2);
  // 'promis(ed)' and 'promise(s)' both end up as 'promis'.
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

/** Lower-case words of letters, digits and inner apostrophes. */
export function tokens(text: string): string[] {
  return (text.toLowerCase().replace(/[’]/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g)) ?? [];
}

/** The distinctive words of a line: not stop words, 4 letters or more, the longest first, at most KEYWORDS. */
export function keywordsOf(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of tokens(text)) {
    if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
    const s = stemOf(w);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(w);
  }
  return out.map((w, i) => ({ w, i })).sort((a, b) => b.w.length - a.w.length || a.i - b.i).slice(0, KEYWORDS).map((x) => x.w);
}

/** The forms of a word the full-text index (which does not stem) should be asked for. */
function formsOf(word: string): string[] {
  const s = stemOf(word);
  const forms = new Set<string>([word, s, `${s}s`, `${s}ed`, `${s}ing`, `${s}es`, `${s}e`, `${s}d`]);
  return [...forms].filter((f) => f.length >= 3 && /^[a-z0-9]+$/.test(f));
}

/** websearch_to_tsquery text meaning any of the forms of any keyword. Letters and digits only, so nothing in it is an operator. */
export function orQuery(keywords: string[]): string {
  return [...new Set(keywords.flatMap(formsOf))].join(" or ");
}

/**
 * Words that turn away from the word they stand before. Narrow on purpose: words that only sometimes negate
 * (broke, lost, rather, despite, without, instead...) are left out, since "never once broke a promise" is a
 * promise kept and a rough sign should err toward silence.
 */
const TURN_WORDS = new Set([
  "not", "never", "nor", "neither", "cannot", "stopped", "stop", "avoided", "avoid", "avoiding", "abandoned",
  "failed", "fail", "failing", "refused", "refuse", "forgot",
]);
const TURN_PAIRS: ReadonlyArray<readonly [string, string]> = [["no", "longer"], ["gave", "up"], ["gave", "in"], ["backed", "off"], ["walked", "away"]];
/** A turning word counts only if it stands within this many words before the line's own word, with no other content word between. */
const TURN_REACH = 3;

const isTurn = (w: string): boolean => TURN_WORDS.has(w) || w.endsWith("n't");
const isContent = (w: string): boolean => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w);

/**
 * How many turning words apply to the word at `at`: those within TURN_REACH words before it, stopping at the first
 * content word that is not itself a turning word. A turning word the line uses itself is not counted. An even
 * count is a double negative ("never failed to...") and turns nothing.
 */
function turnsOn(words: string[], at: number, own: ReadonlySet<string>): number {
  let count = 0;
  for (let j = at - 1; j >= Math.max(0, at - TURN_REACH); j--) {
    const w = words[j];
    const pair = TURN_PAIRS.find(([a, b]) => w === b && words[j - 1] === a);
    if (pair) { if (!own.has(pair[0])) count++; j--; continue; }
    if (isTurn(w)) { if (!own.has(w)) count++; continue; }
    if (isContent(w)) break;
  }
  return count;
}

export interface Reading {
  /** Distinct keywords of the line the memory holds. */
  hits: number;
  /** A turning word stands just before one of those words, and is not undone by a second one. */
  turns: boolean;
}

/** How one memory's words meet one line's keywords. */
export function readMemory(keywords: string[], lineWords: string[], memory: string): Reading {
  const stems = new Map(keywords.map((k) => [stemOf(k), k] as const));
  const words = tokens(memory);
  const hitAt: number[] = [];
  const hit = new Set<string>();
  words.forEach((w, i) => {
    const s = stemOf(w);
    if (stems.has(s)) { hit.add(s); hitAt.push(i); }
  });
  if (!hit.size) return { hits: 0, turns: false };
  const own = new Set(lineWords);
  const turns = hitAt.some((h) => turnsOn(words, h, own) % 2 === 1);
  return { hits: hit.size, turns };
}

function needed(keywords: string[]): number {
  return keywords.length <= 2 ? 1 : 2;
}

// ---------------------------------------------------------------------------
// Reading the memories
// ---------------------------------------------------------------------------

interface Own {
  kind: "observation" | "journal";
  id: number;
  text: string;
  at: Date;
}

type Raw = Record<string, unknown>;

function toDate(v: unknown): Date | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : null;
}

/** The id a vector id stands for: obs-{entity}-{obs} or journal-{id}. */
function memoryOf(id: string): { kind: "observation" | "journal"; id: number } | null {
  const parts = id.split("-");
  if (parts[0] === "obs") {
    const n = parseInt(parts[2], 10);
    return Number.isFinite(n) ? { kind: "observation", id: n } : null;
  }
  if (parts[0] === "journal") {
    const n = parseInt(parts[1], 10);
    return Number.isFinite(n) ? { kind: "journal", id: n } : null;
  }
  return null;
}

/** The mind's own, live, non-derived memories among these ids; the others that are live come back in `foreign`, with their words, to be counted and left out. */
async function hydrate(env: Env, ids: Array<{ kind: "observation" | "journal"; id: number }>): Promise<{ own: Map<string, Own>; foreign: Map<string, string> }> {
  const own = new Map<string, Own>();
  const foreign = new Map<string, string>();
  const obsIds = ids.filter((m) => m.kind === "observation").map((m) => m.id);
  const journalIds = ids.filter((m) => m.kind === "journal").map((m) => m.id);
  const db = dbOf(env);
  if (obsIds.length) {
    const rows = await db.many<Raw>(
      `SELECT id, content, COALESCE(happened_at, added_at) AS at, written_by, known_as, source
         FROM observations
        WHERE id = ANY($1::int[]) AND archived_at IS NULL AND superseded_by IS NULL
          AND (valid_until IS NULL OR valid_until > NOW())`, [obsIds]);
    for (const r of rows) {
      const key = `observation:${Number(r.id)}`;
      const at = toDate(r.at);
      const mine = r.written_by === "self" && r.known_as !== "derived" && r.source !== "consolidated";
      if (mine && at) own.set(key, { kind: "observation", id: Number(r.id), text: String(r.content), at });
      else foreign.set(key, String(r.content));
    }
  }
  if (journalIds.length) {
    const rows = await db.many<Raw>(
      `SELECT id, content, COALESCE(happened_at, created_at) AS at, written_by, known_as, journal_type
         FROM journals WHERE id = ANY($1::int[])`, [journalIds]);
    for (const r of rows) {
      const key = `journal:${Number(r.id)}`;
      const at = toDate(r.at);
      const mine = r.written_by === "self" && r.known_as !== "derived" && r.journal_type !== "reflection";
      if (mine && at) own.set(key, { kind: "journal", id: Number(r.id), text: String(r.content), at });
      else foreign.set(key, String(r.content));
    }
  }
  return { own, foreign };
}

interface Candidate {
  kind: "observation" | "journal";
  id: number;
  /** The memory's own cosine to the line, when meaning found it with one. */
  cosine: number | null;
}

/**
 * The ids the searches turn up for one line, FETCH deep: by words always, by meaning only when `meaning` is given
 * (meaning-found ones first, then the words' order). `fetchFull` says a search came back with all FETCH it could.
 */
async function candidatesFor(
  env: Env, line: string, keywords: string[], meaning: boolean,
): Promise<{ found: Candidate[]; fetchFull: boolean; meaningDown: boolean }> {
  const filter = { sourceTypes: ["observation", "journal"] };
  const byKey = new Map<string, Candidate>();
  let fetchFull = false;
  const words = await vectorLexical(dbOf(env), orQuery(keywords), { topK: FETCH, filter });
  if (words.matches.length >= FETCH) fetchFull = true;
  for (const m of words.matches) {
    const id = memoryOf(m.id);
    if (id) byKey.set(`${id.kind}:${id.id}`, { ...id, cosine: null });
  }
  let meaningDown = false;
  const byMeaning: Candidate[] = [];
  if (meaning) {
    try {
      const hybrid = await withTimeout(searchHybrid(env, line, FETCH, filter), MEANING_TIMEOUT_MS, "meaning search");
      if (hybrid.wordsOnly) {
        meaningDown = true;
      } else {
        if (hybrid.matches.length >= FETCH) fetchFull = true;
        const bar = thresholdsForResult(hybrid).redolence;
        for (const m of hybrid.matches) {
          const id = memoryOf(m.id);
          if (!id || m.wordMatch) continue;
          // Its own cosine, kept only if it reaches the bar of the space it is in.
          if (m.score >= bar) { byKey.delete(`${id.kind}:${id.id}`); byMeaning.push({ ...id, cosine: m.score }); }
        }
      }
    } catch (e) {
      // The embedder or the vector query did not answer in time (or at all): this row is read by words alone.
      console.error(`[spine_diff] meaning search not used for one row: ${e instanceof Error ? e.message : e}`);
      meaningDown = true;
    }
  }
  return { found: [...byMeaning, ...byKey.values()], fetchFull, meaningDown };
}

// ---------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------

function daysBetween(now: number, at: Date): number {
  return Math.max(0, Math.floor((now - at.getTime()) / DAY_MS));
}

/** The reading, on one session whose statements are cut off after STATEMENT_TIMEOUT_MS. */
export function readIdentityDiff(env: Env, options: DiffOptions = {}): Promise<IdentityDiff> {
  return withLongScan(env, (bounded) => readWith(bounded, options), STATEMENT_TIMEOUT_MS);
}

async function readWith(env: Env, options: DiffOptions): Promise<IdentityDiff> {
  const started = Date.now();
  const now = (options.now ?? new Date()).getTime();
  const budget = options.budgetMs ?? TIME_BUDGET_MS;
  const quietDays = Math.min(MAX_QUIET_DAYS, Math.max(MIN_QUIET_DAYS, Math.floor(options.quietDays ?? DEFAULT_QUIET_DAYS)));
  const db = dbOf(env);

  const meaningOn = await readExternal(env, "external_embedding");

  // starts_with is an exact prefix: a % or _ in the section means itself.
  const spine = await db.many<Raw>(
    `SELECT id, section, content, "timestamp" AS at FROM identity
      WHERE section NOT LIKE 'core.values.%' AND archived_at IS NULL ${options.section ? "AND starts_with(section, $1)" : ""}
      ORDER BY weight DESC, section ASC, id ASC`,
    options.section ? [options.section] : []);
  const read = spine.slice(0, MAX_ROWS);

  // "Wrote nothing in quietDays" is about when it was written (added_at, which has an index), not when it happened.
  const quietSince = new Date(now - quietDays * DAY_MS).toISOString();
  const lively = await db.one<{ n: number }>(
    `SELECT ((SELECT count(*) FROM observations WHERE written_by = 'self' AND archived_at IS NULL AND added_at > $1::timestamptz)
           + (SELECT count(*) FROM journals WHERE written_by = 'self' AND created_at > $1::timestamptz))::int AS n`,
    [quietSince]);
  const quietMind = Number(lively?.n ?? 0) === 0;

  const rows: RowReading[] = [];
  let setAside = 0;
  let meaningDown = false;
  let stoppedAfter: number | null = null;

  for (let i = 0; i < read.length; i++) {
    if (Date.now() - started > budget) { stoppedAfter = i; break; }
    const line = String(read[i].content);
    const keywords = keywordsOf(line);
    const lineWords = tokens(line);
    const at = toDate(read[i].at) ?? new Date(now);
    const reading: RowReading = {
      id: Number(read[i].id), section: String(read[i].section), content: line, ageDays: daysBetween(now, at),
      support: null, supportCount: 0, tension: null, tensionCount: 0, lastBearingDays: null,
      stale: false, tooNew: false, searchFull: false, noWords: keywords.length === 0, unread: false,
    };
    rows.push(reading);
    if (!keywords.length) continue;

    let found: Candidate[];
    let own: Map<string, Own>;
    let foreign: Map<string, string>;
    let fetchFull: boolean;
    try {
      const searched = await candidatesFor(env, line, keywords, meaningOn);
      if (searched.meaningDown) meaningDown = true;
      found = searched.found;
      fetchFull = searched.fetchFull;
      ({ own, foreign } = await hydrate(env, found));
    } catch (e) {
      // Said, not hidden: this row was not read, and is neither supported nor stale for it.
      console.error(`[spine_diff] row ${reading.id} not read: ${e instanceof Error ? e.message : e}`);
      reading.unread = true;
      continue;
    }

    // Not the mind's own write: left out of everything, but counted when it truly bears on the line.
    for (const c of found) {
      const text = foreign.get(`${c.kind}:${c.id}`);
      if (text !== undefined && (c.cosine !== null || readMemory(keywords, lineWords, text).hits >= needed(keywords))) setAside++;
    }

    // The mind's own, in the order found, the first CANDIDATES of them. More than that, or a search that came back
    // full, means a verdict about this row could be missing a memory, and the reply says so.
    let ownSeen = 0;
    let newestBearing = -Infinity;
    for (const c of found) {
      const memory = own.get(`${c.kind}:${c.id}`);
      if (!memory) continue;
      if (++ownSeen > CANDIDATES) { reading.searchFull = true; break; }
      const meets = readMemory(keywords, lineWords, memory.text);
      const byWords = meets.hits >= needed(keywords);
      const byMeaning = c.cosine !== null;
      if (!byWords && !byMeaning) continue;
      const bearing: Bearing = {
        kind: memory.kind, id: memory.id, text: memory.text, at: memory.at,
        strength: meets.hits / keywords.length + (c.cosine ?? 0),
        how: byWords && byMeaning ? "both" : byWords ? "words" : "meaning",
      };
      // Any memory that bears on the line, for or against it, is the line being lived.
      newestBearing = Math.max(newestBearing, memory.at.getTime());
      const better = (a: Bearing | null) => !a || bearing.strength > a.strength || (bearing.strength === a.strength && bearing.at > a.at);
      if (byWords && meets.turns) {
        reading.tensionCount++;
        if (better(reading.tension)) reading.tension = bearing;
      } else {
        reading.supportCount++;
        if (better(reading.support)) reading.support = bearing;
      }
    }
    if (fetchFull) reading.searchFull = true;
    reading.lastBearingDays = Number.isFinite(newestBearing) ? daysBetween(now, new Date(newestBearing)) : null;
  }

  // Stale: no memory at all, for or against, bears on the line within quietDays.
  for (const r of rows) {
    r.tooNew = r.ageDays < quietDays;
    r.stale = !r.noWords && !r.unread && !quietMind && !r.tooNew && (r.lastBearingDays === null || r.lastBearingDays > quietDays);
  }

  const themes = await unnamedThemes(env, now);

  return {
    mode: !meaningOn ? "words" : meaningDown ? "meaning-down" : "words+meaning",
    quietDays, totalRows: spine.length, rows, capped: spine.length > MAX_ROWS, stoppedAfter, quietMind, setAside, themes,
  };
}

// ---------------------------------------------------------------------------
// Lived, not stated
// ---------------------------------------------------------------------------

async function unnamedThemes(env: Env, now: number): Promise<Theme[]> {
  const db = dbOf(env);
  const since = new Date(now - THEME_WINDOW_DAYS * DAY_MS).toISOString();
  // One after the other: the reading runs on one checked-out connection (withLongScan), and a pg client takes one
  // statement at a time (a second while one runs is deprecated and warns). Each still runs under the session's
  // statement_timeout.
  const obs = await db.many<Raw>(
      `SELECT content, COALESCE(happened_at, added_at) AS at FROM observations
        WHERE written_by = 'self' AND archived_at IS NULL AND superseded_by IS NULL AND known_as IS DISTINCT FROM 'derived'
          AND source IS DISTINCT FROM 'consolidated' AND added_at > $1::timestamptz
        ORDER BY added_at DESC LIMIT ${THEME_POOL}`, [since]);
  const journals = await db.many<Raw>(
      `SELECT content, COALESCE(happened_at, created_at) AS at FROM journals
        WHERE written_by = 'self' AND known_as IS DISTINCT FROM 'derived' AND COALESCE(journal_type, 'entry') <> 'reflection'
          AND created_at > $1::timestamptz
        ORDER BY created_at DESC LIMIT ${THEME_POOL}`, [since]);
  const stated = await db.many<Raw>(`SELECT content FROM identity WHERE archived_at IS NULL`);
  const compass = await db.many<Raw>(`SELECT content FROM compass`).catch(() => [] as Raw[]);
  const entities = await db.many<Raw>(`SELECT name FROM entities LIMIT 5000`);

  const named = new Set<string>();
  for (const r of [...stated, ...compass]) for (const w of tokens(String(r.content))) named.add(stemOf(w));
  for (const r of entities) for (const w of tokens(String(r.name))) named.add(stemOf(w));

  const pool = [...obs, ...journals].map((r) => ({ text: String(r.content), at: toDate(r.at) })).filter((m): m is { text: string; at: Date } => m.at !== null);
  if (pool.length < THEME_MIN_MEMORIES) return [];

  interface Seen { memories: Set<number>; days: Set<string>; last: Date; example: string; exampleAt: number; forms: Map<string, number> }
  const seen = new Map<string, Seen>();
  pool.forEach((m, index) => {
    for (const w of tokens(m.text)) {
      if (w.length < 5 || STOP.has(w) || /^\d+$/.test(w)) continue;
      const s = stemOf(w);
      if (named.has(s)) continue;
      let entry = seen.get(s);
      if (!entry) { entry = { memories: new Set(), days: new Set(), last: m.at, example: "", exampleAt: 0, forms: new Map() }; seen.set(s, entry); }
      entry.forms.set(w, (entry.forms.get(w) ?? 0) + 1);
      if (entry.memories.has(index)) continue;
      entry.memories.add(index);
      entry.days.add(houseDay(m.at));
      if (m.at > entry.last) entry.last = m.at;
      if (m.at.getTime() >= entry.exampleAt) { entry.exampleAt = m.at.getTime(); entry.example = m.text; }
    }
  });

  const word = (e: Seen): string => [...e.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  const candidates = [...seen.values()]
    .filter((e) => e.memories.size >= THEME_MIN_MEMORIES && e.days.size >= THEME_MIN_DAYS && e.memories.size / pool.length <= THEME_MAX_SHARE)
    .sort((a, b) => b.memories.size - a.memories.size || b.days.size - a.days.size || word(a).localeCompare(word(b)));

  // Words that live in the same memories are one theme, not several: the most frequent leads and the rest ride with it.
  const themes: Array<{ lead: Seen; with: string[] }> = [];
  for (const e of candidates) {
    const same = themes.find((t) => {
      const shared = [...e.memories].filter((x) => t.lead.memories.has(x)).length;
      return shared / (e.memories.size + t.lead.memories.size - shared) >= THEME_SAME_JACCARD;
    });
    if (same) { if (same.with.length < 2) same.with.push(word(e)); continue; }
    if (themes.length < THEMES_SHOWN) themes.push({ lead: e, with: [] });
  }
  return themes.map(({ lead, with: also }) => ({
    word: word(lead), with: also, memories: lead.memories.size, days: lead.days.size,
    lastDays: daysBetween(now, lead.last), example: oneLine(lead.example, 120),
  }));
}
