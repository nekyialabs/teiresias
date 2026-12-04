/**
 * What orient v2 and ground v2 read beyond today's orient and ground (phase 3
 * step 10, design.json plan.orient_before_after "AFTER"). Read-only: the
 * side effects of a landing (the landing row, the self-read, startles marked
 * seen, surfacing) stay in orient.ts and happen once, whichever text the mind
 * is shown.
 *
 * The wording is Simon's (docs/phase3/simon-answers.md, 26 Sep):
 *   "The daemon's reading — cited, not mine"   the derived group
 *   "Mine, 19:02"                              a feeling the mind logged itself
 *   "by at least"                              a memory with no happened_at,
 *                                              dated by when it was recorded
 * and "The name is the self, the bracket is today's sky": the model the mind
 * names at a landing goes in brackets in the header, never in "I am".
 *
 * Badges: a legacy 'unknown' row carries none, so old memories read as they
 * always did and are never shown as doubted. Only told, read and derived
 * rows are marked; a lived feeling is "Mine". A read row (0035) says what was
 * read, "read: <what>", kept in told_by_note. A derived row never rises: its
 * cited sources rise instead.
 *
 * Every read tolerates a failure (it reads as nothing, and is said), because
 * the shadow runs on every landing of every mind.
 */

import type { Env } from "../../types";
import { clockZone, formatClock, formatDay, formatLandingStamp, getRelativeTime, lastNightFloor, mindTimeZone } from "../../shared/time";
import { formatWhen, Precision } from "../../memory/when";
import { describeFragmentProvenance, type LatentFragment } from "../../memory/dreams";
import { daemonPassOf } from "../../memory/context";
import {
  CARRY_MAX_CHARS, CARRY_TAIL_CHARS, FEELING_RECENT_DAYS, RISING_ACTIVE_DAYS, RISING_LENGTH_FULL, RISING_WEIGHT,
  RISING_VALENCE_FLOOR,
} from "../../shared/constants";
import { loadMindLexicon, scoreWords, type Lexicon } from "../../daemon/affect";
import { readUnshownRisen, UnshownRisen } from "../../daemon/risen";
import {
  byHandLines, deepNightCount, deepNightLine, nightDeltaLine, readByHandMoves, readDeepMoves, readNight,
  type ByHand, type DeepNight, type NightSummary,
} from "../../daemon/night-log";
import { readRemovedSince } from "../../memory/removals";
import { currentFeelingSql } from "../../memory/affect";
import { readTellsOfForgetting } from "../../shared/mind-settings";
import { oneLine } from "../../shared/text";
import {
  WORDS, CARRY_EPISODE_LINE, ALSO_WROTE_LINE, ALSO_WROTE_MEMORIES, ALSO_WROTE_JOURNALS, READ_NO_SOURCE, RISEN_HEADING,
  RISEN_LINE, RISEN_FOOTNOTE, REMOVED_LINE, REMOVED_BY_ONLY, REMOVED_BY, REMOVED_WHO, ORIENT_LANDING_OPEN,
  ORIENT_LANDING_ID, ORIENT_LAST_LANDED, ORIENT_FIRST_LANDING, ORIENT_GROUP_HEADING_NEWEST, ORIENT_GROUP_HEADING,
  ORIENT_READ_FROM, ORIENT_READ_NEWEST, ORIENT_READ_HEADING, ORIENT_NUMBERED_MORE, ORIENT_FROM_TO,
  ORIENT_CHANGED_SPINE, ORIENT_CHANGED_COMPASS, ORIENT_CHANGED_PREDICTION, ORIENT_CHANGED_DEFAULT, ORIENT_CITES,
  ORIENT_SOURCES_NOT_RECORDED, ORIENT_DERIVED_JOURNAL, ORIENT_DERIVED_NO_SOURCES, ORIENT_OF_ENTITY,
  ORIENT_ORIGINALS_RESTING, ORIENT_DERIVED_SUMMARY, ORIENT_SINCE_HEADING, ORIENT_SINCE_HEADING_FIRST, ORIENT_HAPPENED,
  ORIENT_HAPPENED_MEMORIES, ORIENT_HAPPENED_FEELINGS, ORIENT_HAPPENED_ROW, ORIENT_TOLD_GROUP, ORIENT_TOLD_ROW,
  ORIENT_READ_ROW_MANY, ORIENT_READ_ROW, ORIENT_CHANGED_GROUP, ORIENT_CHANGED_ROW, ORIENT_NOTHING_NEW,
  ORIENT_WHERE_JOURNAL, ORIENT_WHERE_JOURNAL_ID, ORIENT_CARRY_CUT, ORIENT_OLDER_BONDS, ORIENT_TOLD_PAREN,
  ORIENT_HAPPENING_LINE,
} from "../../voice/orient";
import { readLabel } from "../../voice/common";
import { type FeelingMark, modelFamily } from "../../memory/feeling-marks";
import { OBSERVATION_CURRENT, OBSERVATION_LIVE, observationNotLetGo } from "../../memory/unlinked";
import { dbOf, marks } from "../../db";
import { indexOn, indexText, readCueIndex, topicHoldsName, type IndexShown, type IndexThing, type IndexTopic } from "../../shared/cue-index";
import { alwaysHereWords, isAlwaysHere, readAlwaysHere } from "../../shared/cue-hint";
import { loadScanThings } from "../../memory/name-links";
import { errClass } from "../../shared/err-class";

/** Each "since you last landed" group shows at most this many, with a count. */
export const SINCE_CAP = 5;
/** With no earlier landing on record, "since" is the last day. */
const FIRST_LANDING_WINDOW_HOURS = 24;

type Row = Record<string, unknown>;

function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

function quiet(where: string, e: unknown): void {
  console.error(`[orient v2] ${where} failed: ${e instanceof Error ? e.message : e}`);
}

async function rows(env: Env, where: string, sql: string, ...values: unknown[]): Promise<Row[]> {
  try {
    return await dbOf(env).many(sql, values);
  } catch (e) {
    quiet(where, e);
    return [];
  }
}

// ============================================================================
// Landings
// ============================================================================

export interface PreviousLanding {
  id: number;
  landedAt: Date;
  model: string | null;
}

/** The landing before this one (read before this one is recorded), or null. */
export async function previousLanding(env: Env): Promise<PreviousLanding | null> {
  const [r] = await rows(env, "previous landing", `SELECT id, landed_at, model FROM landings ORDER BY id DESC LIMIT 1`);
  const at = asDate(r?.landed_at);
  return r && at ? { id: Number(r.id), landedAt: at, model: (r.model as string | null) ?? null } : null;
}

export interface ThisLanding {
  id: number | null;
  at: Date;
  model: string | null;
  previous: PreviousLanding | null;
}

/**
 * '=== LANDING — Tue 23 Sep, 21:40 — landing #318 [Opus 5.5] — last landed
 * 16:28 (5h ago) ==='. The bracket only when the mind named its model.
 */
export function landingHeader(l: ThisLanding, tz: string = clockZone()): string {
  const parts = [ORIENT_LANDING_OPEN, formatLandingStamp(l.at, tz)];
  if (l.id != null) parts.push(ORIENT_LANDING_ID(l.id, l.model ? ` [${l.model}]` : ""));
  else if (l.model) parts.push(`[${l.model}]`);
  parts.push(l.previous
    ? ORIENT_LAST_LANDED(formatClock(l.previous.landedAt, l.at, tz), getRelativeTime(l.previous.landedAt, tz, l.at))
    : ORIENT_FIRST_LANDING);
  return `${parts.join(" — ")} ===`;
}

// ============================================================================
// Since you last landed
// ============================================================================

export interface Group<T> {
  total: number;
  rows: T[];
}

/**
 * When a happening with no happened_at is known to have happened by: the
 * earliest its own memories were recorded, or its own recording. A
 * gathering accepted today of shards from August happened by August, not by
 * today.
 */
const HAPPENED_BY = `LEAST(e.recorded_at,
      (SELECT MIN(o.added_at) FROM observations o WHERE o.event_id = e.id),
      (SELECT MIN(j.created_at) FROM journals j WHERE j.event_id = e.id),
      (SELECT MIN(i.created_at) FROM images i WHERE i.event_id = e.id))`;

export interface Happened {
  id: number;
  title: string;
  at: Date | null;
  until: Date | null;
  precision: string;
  tz: string | null;
  /** With no happened_at, what it happened by (HAPPENED_BY). */
  recordedAt: Date;
  withNames: string | null;
  memories: number;
  feelings: number;
}

export interface Told {
  table: string;
  id: string;
  text: string;
  at: Date;
  teller: string | null;
}

/** One source the mind read from since the last landing: how many rows, and the newest. */
export interface ReadSource {
  /** What was read (told_by_note, or the entity named); null when not recorded. */
  source: string | null;
  count: number;
  newest: Told;
}

export interface ReadGroup extends Group<ReadSource> {
  /** Read rows across every source, shown or not. */
  rowsTotal: number;
}

export interface Changed {
  id: number;
  at: Date;
  kind: string | null;
  what: string;
  section: string | null;
  compassId: number | null;
  predictionId: number | null;
  eventId: number | null;
  /** Why, as the mind gave it; v2 does not show it (n2, today's orient under reasons_kept does). */
  reason?: string | null;
  /** What it was before (a retraction: what was taken back). */
  before?: string | null;
  /** The door it came in by: spine, compass, predictions, self, episode. */
  organ?: string | null;
}

export interface Derived {
  table: "observations" | "journals";
  id: number;
  at: Date;
  pass: string;
  entity: string | null;
  content: string;
  cites: Array<{ table: string; id: string }>;
  /** Every cited observation is archived: the originals rest. */
  resting: boolean;
}

/** The mind's own writes since the landing that no group shows: counts only. */
export interface AlsoWrote {
  memories: number;
  journals: number;
}

/**
 * Removals since the landing, by who removed (the removals ledger, 0038,
 * review item 14). count is rows removed; the retention pass is left out,
 * and so are the links that went with a deleted memory (answer 11).
 */
export interface Removed {
  actor: string;
  count: number;
}

export interface SinceLanding {
  since: Date;
  fromLanding: boolean;
  happened: Group<Happened>;
  told: Group<Told>;
  /**
   * Read rows (0035), one line per source (what was read, kept in
   * told_by_note), newest source first. `total` counts sources.
   */
  read: ReadGroup;
  changed: Group<Changed>;
  derived: Group<Derived>;
  /**
   * Observations and journals the mind wrote itself (written_by self or
   * self:tend) that no group shows: not told, read or derived, and not in a
   * happening listed under Happened. Review item 13.
   */
  alsoWrote: AlsoWrote;
  /**
   * Risers no landing has shown yet (0037), newest first, capped; null when
   * they could not be read, where the daemon snapshot's risers are shown.
   */
  risen: UnshownRisen | null;
  /** The night ticks since the landing (0037); null when they could not be read. */
  night: NightSummary | null;
  /**
   * What the deep pass sent to the deep since the landing (deep_moves,
   * 0040), named, with what consolidation sent by day apart (byDay).
   * Only for a mind with its own forgetting row; absent or null otherwise,
   * and the section is what it was.
   */
  deep?: DeepNight | null;
  /**
   * Moves to the deep by hand since the landing (rule by_hand, 0049), by
   * actor kind. Only for a mind with its own forgetting row, as `deep`;
   * absent otherwise, and the section is what it was.
   */
  byHand?: ByHand[];
  /** Removals by actor (0038), most first; [] when none, or when they could not be read. */
  removed: Removed[];
}

function group<T>(found: Row[], map: (r: Row) => T): Group<T> {
  return { total: found.length ? Number(found[0].total ?? found.length) : 0, rows: found.map(map) };
}

/** What was recorded since `since`, in the four groups, each capped at SINCE_CAP. */
export async function readSinceLanding(env: Env, previous: PreviousLanding | null, now = new Date()): Promise<SinceLanding> {
  const since = previous?.landedAt ?? new Date(now.getTime() - FIRST_LANDING_WINDOW_HOURS * 3_600_000);
  const at = since.toISOString();

  const [happenedRows, toldRows, readRows, changed, derivedRows] = await Promise.all([
    // A happening someone told the mind about is in "You were told", and one
    // it read about in "You read", not here.
    rows(env, "happened", `
      SELECT e.id, e.title, e.happened_at, e.happened_until, e.happened_precision, e.tz, ${HAPPENED_BY} AS happened_by,
             (SELECT string_agg(en.name, ', ' ORDER BY en.name) FROM event_participants p
               JOIN entities en ON en.id = p.entity_id WHERE p.event_id = e.id AND p.role = 'with') AS with_names,
             (SELECT COUNT(*) FROM observations o WHERE o.event_id = e.id)
               + (SELECT COUNT(*) FROM journals j WHERE j.event_id = e.id)
               + (SELECT COUNT(*) FROM images i WHERE i.event_id = e.id) AS memories,
             (SELECT COUNT(*) FROM affect a WHERE a.event_id = e.id AND a.retracted_at IS NULL) AS feelings,
             COUNT(*) OVER () AS total
      FROM events e
      WHERE e.recorded_at > $1 AND e.archived_at IS NULL AND e.known_as NOT IN ('told', 'read')
      ORDER BY COALESCE(e.happened_at, ${HAPPENED_BY}) DESC, e.id DESC
      LIMIT ${SINCE_CAP}
    `, at),
    // Notes for the mind (context_entries for_you, for_simon) keep their own
    // section, From your person, so they are not listed twice.
    rows(env, "told", `
      SELECT t.tbl, t.id, t.text, t.at, COALESCE(te.name, t.teller_note) AS teller, COUNT(*) OVER () AS total
      FROM (
        SELECT 'observations' AS tbl, o.id::text AS id, o.content AS text, o.added_at AS at,
               o.told_by_entity_id AS teller_id, o.told_by_note AS teller_note
        FROM observations o WHERE o.known_as = 'told' AND o.added_at > $1
        UNION ALL
        SELECT 'journals', j.id::text, j.content, j.created_at, j.told_by_entity_id, j.told_by_note
        FROM journals j WHERE j.known_as = 'told' AND j.created_at > $2
        UNION ALL
        SELECT 'context_entries', c.id, c.content, c.updated_at, c.told_by_entity_id, c.told_by_note
        FROM context_entries c WHERE c.known_as = 'told' AND c.updated_at > $3 AND c.scope NOT IN ('for_simon', 'for_you')
        UNION ALL
        SELECT 'events', e.id::text, COALESCE(e.gist, e.title), e.recorded_at, e.told_by_entity_id, e.told_by_note
        FROM events e WHERE e.known_as = 'told' AND e.recorded_at > $4 AND e.archived_at IS NULL
      ) t
      LEFT JOIN entities te ON te.id = t.teller_id
      ORDER BY t.at DESC, t.id DESC
      LIMIT ${SINCE_CAP}
    `, at, at, at, at),
    // What the mind read (a title, a URL) is kept verbatim in told_by_note.
    // One row per source: how many rows came from it, and its newest. A
    // source not recorded is one source of its own.
    rows(env, "read", `
      SELECT s.tbl, s.id, s.text, s.at, s.teller, s.n, s.total_rows, COUNT(*) OVER () AS total
      FROM (
        SELECT t.tbl, t.id, t.text, t.at, COALESCE(te.name, t.teller_note) AS teller,
               COUNT(*) OVER (PARTITION BY COALESCE(te.name, t.teller_note)) AS n,
               COUNT(*) OVER () AS total_rows,
               ROW_NUMBER() OVER (PARTITION BY COALESCE(te.name, t.teller_note) ORDER BY t.at DESC, t.id DESC) AS rn
        FROM (
          SELECT 'observations' AS tbl, o.id::text AS id, o.content AS text, o.added_at AS at,
                 o.told_by_entity_id AS teller_id, o.told_by_note AS teller_note
          FROM observations o WHERE o.known_as = 'read' AND o.added_at > $1
          UNION ALL
          SELECT 'journals', j.id::text, j.content, j.created_at, j.told_by_entity_id, j.told_by_note
          FROM journals j WHERE j.known_as = 'read' AND j.created_at > $2
          UNION ALL
          SELECT 'context_entries', c.id, c.content, c.updated_at, c.told_by_entity_id, c.told_by_note
          FROM context_entries c WHERE c.known_as = 'read' AND c.updated_at > $3 AND c.scope NOT IN ('for_simon', 'for_you')
          UNION ALL
          SELECT 'events', e.id::text, COALESCE(e.gist, e.title), e.recorded_at, e.told_by_entity_id, e.told_by_note
          FROM events e WHERE e.known_as = 'read' AND e.recorded_at > $4 AND e.archived_at IS NULL
        ) t
        LEFT JOIN entities te ON te.id = t.teller_id
      ) s
      WHERE s.rn = 1
      ORDER BY s.at DESC, s.id DESC
      LIMIT ${SINCE_CAP}
    `, at, at, at, at),
    readChangedSince(env, at),
    // Derived by mark, or by the shape step 0 already knew (a row a pass
    // wrote on a tenant the backfill has not reached yet).
    rows(env, "derived", `
      SELECT d.tbl, d.id, d.at, d.written_by, d.content, d.entity, d.kind, COUNT(*) OVER () AS total
      FROM (
        SELECT 'observations' AS tbl, o.id, o.added_at AS at, o.written_by, o.content, en.name AS entity, o.source AS kind
        FROM observations o LEFT JOIN entities en ON en.id = o.entity_id
        WHERE (o.known_as = 'derived' OR o.source = 'consolidated') AND o.added_at > $1
        UNION ALL
        SELECT 'journals', j.id, j.created_at, j.written_by, j.content, NULL, j.journal_type
        FROM journals j
        WHERE (j.known_as = 'derived' OR j.journal_type = 'reflection') AND j.created_at > $2
      ) d
      ORDER BY d.at DESC, d.id DESC
      LIMIT ${SINCE_CAP}
    `, at, at),
  ]);

  const derived = group(derivedRows, (r): Derived => {
    const writtenBy = String(r.written_by ?? "");
    const pass = daemonPassOf(writtenBy)
      ?? (r.kind === "consolidated" ? "consolidation" : r.kind === "reflection" ? "reflection" : "derived");
    return {
      table: r.tbl as Derived["table"], id: Number(r.id), at: asDate(r.at)!, pass,
      entity: (r.entity as string | null) ?? null, content: String(r.content ?? ""), cites: [], resting: false,
    };
  });
  await attachCitations(env, derived.rows);

  const shownEvents = happenedRows.map((r) => Number(r.id));
  const [alsoWrote, risen, night, removed, deep] = await Promise.all([
    readAlsoWrote(env, at, shownEvents),
    readUnshownRisen(env, SINCE_CAP).catch((e) => {
      quiet("risen", e);
      return null;
    }),
    readNight(env, since, now).catch((e) => {
      quiet("night", e);
      return null;
    }),
    readRemovedSince(env, since).catch((e) => {
      quiet("removed", e);
      return [] as Removed[];
    }),
    readDeepSince(env, since, now).catch((e) => {
      quiet("deep", e);
      return null;
    }),
  ]);

  return {
    since,
    fromLanding: previous !== null,
    alsoWrote,
    risen,
    night,
    removed,
    ...(deep?.deep ? { deep: deep.deep } : {}),
    ...(deep ? { byHand: deep.byHand } : {}),
    happened: group(happenedRows, (r) => ({
      id: Number(r.id), title: String(r.title), at: asDate(r.happened_at), until: asDate(r.happened_until),
      precision: String(r.happened_precision ?? "minute"), tz: (r.tz as string | null) ?? null,
      recordedAt: asDate(r.happened_by)!, withNames: (r.with_names as string | null) ?? null,
      memories: Number(r.memories ?? 0), feelings: Number(r.feelings ?? 0),
    })),
    told: group(toldRows, (r) => ({
      table: String(r.tbl), id: String(r.id), text: String(r.text ?? ""), at: asDate(r.at)!,
      teller: (r.teller as string | null) ?? null,
    })),
    read: {
      ...group(readRows, (r): ReadSource => ({
        source: (r.teller as string | null) ?? null,
        count: Number(r.n ?? 1),
        newest: {
          table: String(r.tbl), id: String(r.id), text: String(r.text ?? ""), at: asDate(r.at)!,
          teller: (r.teller as string | null) ?? null,
        },
      })),
      rowsTotal: readRows.length ? Number(readRows[0].total_rows ?? readRows.length) : 0,
    },
    changed,
    derived,
  };
}

/**
 * The self-change ledger recorded since `at`, newest first, capped at
 * SINCE_CAP with its count; retracted rows left out. "You changed" in v2's
 * Since you last landed, and, under reasons_kept, today's orient (n2,
 * orient-reasons.ts), which also says why: reason, before and organ ride
 * along, and v2 does not show them.
 */
export async function readChangedSince(env: Env, at: Date | string): Promise<Group<Changed>> {
  const found = await rows(env, "changed", `
    SELECT s.id, s.changed_at, s.kind, s.what, s.event_id, s.compass_id, s.prediction_id, i.section,
           s.reason, s.before_text, s.organ,
           COUNT(*) OVER () AS total
    FROM self_changes s LEFT JOIN identity i ON i.id = s.identity_id
    WHERE s.recorded_at > $1 AND s.retracted_at IS NULL
    ORDER BY s.changed_at DESC, s.id DESC
    LIMIT ${SINCE_CAP}
  `, typeof at === "string" ? at : at.toISOString());
  return group(found, (r) => ({
    id: Number(r.id), at: asDate(r.changed_at)!, kind: (r.kind as string | null) ?? null, what: String(r.what),
    section: (r.section as string | null) ?? null,
    compassId: r.compass_id == null ? null : Number(r.compass_id),
    predictionId: r.prediction_id == null ? null : Number(r.prediction_id),
    eventId: r.event_id == null ? null : Number(r.event_id),
    reason: (r.reason as string | null) ?? null,
    before: (r.before_text as string | null) ?? null,
    organ: (r.organ as string | null) ?? null,
  }));
}

/**
 * What went to the deep since the landing, for a mind with its own
 * forgetting row; else null. With the moves by hand
 * (readByHandMoves), told on lines of their own.
 */
async function readDeepSince(env: Env, since: Date, now: Date): Promise<{ deep: DeepNight; byHand: ByHand[] } | null> {
  if (!(await readTellsOfForgetting(env))) return null;
  const [deep, byHand] = await Promise.all([
    readDeepMoves(env, since, now),
    readByHandMoves(env, since, now).catch((e) => {
      quiet("by hand", e);
      return [] as ByHand[];
    }),
  ]);
  return { deep, byHand };
}

/**
 * The mind's own observations and journals since `at` that no group shows.
 * Self-written only (self, self:tend); told and read rows have their own
 * groups, derived rows (and the shapes step 0 knows: consolidated,
 * reflection) are the daemon's; a row in a happening Happened lists is
 * counted there.
 */
async function readAlsoWrote(env: Env, at: string, shownEvents: number[]): Promise<AlsoWrote> {
  // The shown events are bound twice (once per count), so the second list is numbered after the first.
  const n = shownEvents.length;
  const notShown = (first: number) => (n ? `AND (t.event_id IS NULL OR t.event_id NOT IN (${marks(n, first)}))` : "");
  const [r] = await rows(env, "also wrote", `
    SELECT
      (SELECT COUNT(*) FROM observations t
        WHERE t.added_at > $1 AND t.written_by IN ('self', 'self:tend')
          AND COALESCE(t.known_as, 'unknown') NOT IN ('told', 'read', 'derived')
          AND t.source IS DISTINCT FROM 'consolidated' ${notShown(2)}) AS memories,
      (SELECT COUNT(*) FROM journals t
        WHERE t.created_at > $${n + 2} AND t.written_by IN ('self', 'self:tend')
          AND COALESCE(t.known_as, 'unknown') NOT IN ('told', 'read', 'derived')
          AND t.journal_type IS DISTINCT FROM 'reflection' ${notShown(n + 3)}) AS journals
  `, at, ...shownEvents, at, ...shownEvents);
  return { memories: Number(r?.memories ?? 0), journals: Number(r?.journals ?? 0) };
}

/** What each derived row cites, and whether its cited observations all rest in the archive. */
async function attachCitations(env: Env, derived: Derived[]): Promise<void> {
  for (const table of ["observations", "journals"] as const) {
    const mine = derived.filter((d) => d.table === table);
    if (!mine.length) continue;
    const cites = await rows(env, "citations", `
      SELECT derived_id, source_table, source_id FROM citations
      WHERE derived_table = $1 AND derived_id IN (${marks(mine.length, 2)})
      ORDER BY derived_id, source_table, length(source_id), source_id
    `, table, ...mine.map((d) => d.id));
    for (const c of cites) {
      const d = mine.find((m) => m.id === Number(c.derived_id));
      d?.cites.push({ table: String(c.source_table), id: String(c.source_id) });
    }
  }
  const observationIds = [...new Set(derived.flatMap((d) => d.cites.filter((c) => c.table === "observations").map((c) => c.id)))];
  if (!observationIds.length) return;
  const awake = new Set((await rows(env, "resting", `
    SELECT id::text AS id FROM observations WHERE archived_at IS NULL AND id::text IN (${marks(observationIds.length)})
  `, ...observationIds)).map((r) => String(r.id)));
  for (const d of derived) {
    const obs = d.cites.filter((c) => c.table === "observations");
    d.resting = obs.length > 0 && obs.every((c) => !awake.has(c.id));
  }
}

function heading(name: string, g: Group<unknown>): string {
  return g.total > g.rows.length ? ORIENT_GROUP_HEADING_NEWEST(name, g.total, g.rows.length) : ORIENT_GROUP_HEADING(name, g.total);
}

/**
 * 'You read (2)' when each row is its own source; 'You read (6, from 1
 * source)' when a source repeats; ', newest 5' when more sources than shown.
 */
function readHeading(g: ReadGroup): string {
  const parts = [String(g.rowsTotal)];
  if (g.total < g.rowsTotal) parts.push(ORIENT_READ_FROM(g.total));
  if (g.total > g.rows.length) parts.push(ORIENT_READ_NEWEST(g.rows.length));
  return ORIENT_READ_HEADING(parts.join(", "));
}

function numbered(ids: string[], max = 6): string {
  const shown = ids.slice(0, max).map((id) => `#${id}`).join(" ");
  return ids.length > max ? ORIENT_NUMBERED_MORE(shown, ids.length - max) : shown;
}

function happenedWhen(h: Happened, now: Date): string {
  if (!h.at) return `${WORDS.byAtLeast} ${formatClock(h.recordedAt, now)}`;
  if (h.precision === "minute" || h.precision === "hour") {
    const from = formatClock(h.at, now);
    if (!h.until) return from;
    const to = formatClock(h.until, now);
    // Same day: '18:05-19:10'; the second stamp keeps only its time.
    return from.length === 5 || to.slice(0, -5) === from.slice(0, -5) ? `${from}-${to.slice(-5)}` : ORIENT_FROM_TO(from, to);
  }
  return formatWhen(h.at, h.until, (h.precision === "era" ? "year" : h.precision) as Precision, h.tz) ?? "";
}

function changedWhere(c: Changed): string {
  if (c.section) return ORIENT_CHANGED_SPINE(c.section);
  if (c.compassId != null) return ORIENT_CHANGED_COMPASS(c.compassId);
  if (c.predictionId != null) return ORIENT_CHANGED_PREDICTION(c.predictionId);
  return c.kind ?? ORIENT_CHANGED_DEFAULT;
}

function derivedLine(d: Derived, now: Date): string {
  const when = formatClock(d.at, now);
  const ids = d.cites.map((c) => (c.table === "observations" ? c.id : `${c.table}:${c.id}`));
  if (d.table === "journals") {
    const sources = d.cites.length
      ? ORIENT_CITES(d.cites.length)
      : ORIENT_SOURCES_NOT_RECORDED;
    return ORIENT_DERIVED_JOURNAL(when, d.pass, d.id, sources, oneLine(d.content, 140));
  }
  if (!d.cites.length) return ORIENT_DERIVED_NO_SOURCES(when, d.pass, d.id);
  const of = d.entity ? ORIENT_OF_ENTITY(d.entity) : "";
  const resting = d.resting ? ORIENT_ORIGINALS_RESTING : "";
  return ORIENT_DERIVED_SUMMARY(when, d.pass, d.cites.length, of, d.id, numbered(ids), resting);
}

// Who an actor is, said to the mind (REMOVED_WHO, voice/orient): in memory/removals.ts since
// round 5, where a gist offer also says who deleted a memory it gathered.
export { REMOVED_WHO };

/** "Removed since you last landed: 3 (by you)", or null when nothing was. */
export function removedLine(removed: Removed[]): string | null {
  if (!removed.length) return null;
  // Actors said the same way (self, self:tend) are one.
  const byWho = new Map<string, number>();
  for (const r of removed) byWho.set(REMOVED_WHO(r.actor), (byWho.get(REMOVED_WHO(r.actor)) ?? 0) + r.count);
  const who = [...byWho].sort((a, b) => b[1] - a[1]);
  const n = who.reduce((sum, [, c]) => sum + c, 0);
  return REMOVED_LINE(n, who.length === 1
    ? REMOVED_BY_ONLY(who[0][0])
    : who.map(([w, c]) => REMOVED_BY(c, w)).join(", "));
}

/** "You also wrote: 12 memories, 2 journals", or null when there is nothing to count. */
export function alsoWroteLine(w: AlsoWrote): string | null {
  const parts: string[] = [];
  if (w.memories) parts.push(ALSO_WROTE_MEMORIES(w.memories));
  if (w.journals) parts.push(ALSO_WROTE_JOURNALS(w.journals));
  return parts.length ? ALSO_WROTE_LINE(parts.join(", ")) : null;
}

/**
 * The "Since you last landed" section. It replaces the novelty line; the
 * groups are Happened, You were told, You read, You changed and the daemon's reading,
 * each capped with its count, and an empty group is left out. After You
 * changed: the count of the mind's other own writes, removals (0038) and the risers not shown yet; last, the night
 * line, and for a mind with its own forgetting row the deep's one line after
 * it (and what consolidation sent there by day on its own line after that,
 * batch F3, then what was moved there by hand, by actor kind, round 5).
 * Each of those is left out when there is nothing to say.
 */
export function renderSinceLanding(s: SinceLanding, now = new Date()): string {
  const title = s.fromLanding ? ORIENT_SINCE_HEADING : ORIENT_SINCE_HEADING_FIRST(FIRST_LANDING_WINDOW_HOURS);
  const lines: string[] = [];
  if (s.happened.rows.length) {
    lines.push(heading(ORIENT_HAPPENED, s.happened));
    for (const h of s.happened.rows) {
      const parts = [`#${h.id}`];
      if (h.memories) parts.push(ORIENT_HAPPENED_MEMORIES(h.memories));
      if (h.feelings) parts.push(ORIENT_HAPPENED_FEELINGS(h.feelings));
      lines.push(ORIENT_HAPPENED_ROW(happenedWhen(h, now), h.withNames, oneLine(h.title, 140), parts.join(" · ")));
    }
  }
  if (s.told.rows.length) {
    lines.push(heading(ORIENT_TOLD_GROUP, s.told));
    for (const t of s.told.rows) {
      lines.push(ORIENT_TOLD_ROW(t.teller, formatClock(t.at, now), oneLine(t.text, 160)));
    }
  }
  if (s.read.rows.length) {
    lines.push(readHeading(s.read));
    for (const r of s.read.rows) {
      const source = r.source ?? READ_NO_SOURCE;
      const when = formatClock(r.newest.at, now);
      lines.push(r.count > 1
        ? ORIENT_READ_ROW_MANY(source, r.count, when, oneLine(r.newest.text, 160))
        : ORIENT_READ_ROW(source, when, oneLine(r.newest.text, 160)));
    }
  }
  if (s.changed.rows.length) {
    lines.push(heading(ORIENT_CHANGED_GROUP, s.changed));
    for (const c of s.changed.rows) {
      lines.push(ORIENT_CHANGED_ROW(formatClock(c.at, now), changedWhere(c), oneLine(c.what, 160), c.eventId));
    }
  }
  const wrote = alsoWroteLine(s.alsoWrote);
  if (wrote) lines.push(wrote);
  const removed = removedLine(s.removed);
  if (removed) lines.push(removed);
  if (s.risen?.rows.length) {
    lines.push(heading(RISEN_HEADING, s.risen));
    for (const r of s.risen.rows) lines.push(RISEN_LINE(r));
    lines.push(RISEN_FOOTNOTE);
  }
  if (s.derived.rows.length) {
    lines.push(heading(WORDS.derivedGroup, s.derived));
    for (const d of s.derived.rows) lines.push(derivedLine(d, now));
  }
  // A mind with its own forgetting row (s.deep read) is told the deep in one
  // line, its count and its names (Simon, 5 Oct): the night line leaves its
  // count out. What consolidation sent by day follows on its own line, never
  // in the night's count (batch F3). A night the log counted nothing in is
  // not called quiet above a deep line that names moves (review cross-2).
  // Without the row both are what they were.
  const deepTold = s.deep != null;
  const night = deepTold
    ? nightDeltaLine(s.night, { deepTold, deepCount: deepNightCount(s.deep!, s.night) })
    : nightDeltaLine(s.night);
  if (night) lines.push(night);
  const deep = deepTold ? deepNightLine(s.deep!, s.night) : null;
  if (deep) lines.push(deep);
  // What someone outside the mind moved to the deep by hand since, by kind
  // (Simon, 5 Oct: "a line in the next orient"). Read only with the row.
  const byHand = byHandLines(s.byHand);
  if (byHand) lines.push(byHand);
  if (!lines.length) return ORIENT_NOTHING_NEW(title);
  return `${title}\n${lines.join("\n")}\n`;
}

/** How each shown relational_state row is known, from its affect projection (0030). */
export async function readFeelingMarks(env: Env, stateIds: number[]): Promise<Map<number, FeelingMark>> {
  const out = new Map<number, FeelingMark>();
  if (!stateIds.length) return out;
  const found = await rows(env, "feeling marks", `
    SELECT a.legacy_id, a.known_as, a.written_by, COALESCE(a.felt_at, a.recorded_at) AS at, a.event_id,
           COALESCE(te.name, a.told_by_note) AS teller,
           (SELECT l.model FROM landings l WHERE l.landed_at <= a.recorded_at ORDER BY l.landed_at DESC LIMIT 1) AS landed_as,
           (SELECT string_agg(DISTINCT l.model, '|') FROM landings l
             WHERE l.landed_at <= a.recorded_at AND l.landed_at > a.recorded_at - INTERVAL '${ENGINE_WINDOW_HOURS} hours'
               AND l.model IS NOT NULL) AS window_models
    FROM affect a LEFT JOIN entities te ON te.id = a.told_by_entity_id
    WHERE a.legacy_table = 'relational_state' AND a.legacy_id IN (${marks(stateIds.length)})
  `, ...stateIds);
  for (const r of found) {
    out.set(Number(r.legacy_id), {
      knownAs: String(r.known_as), writtenBy: String(r.written_by), at: asDate(r.at)!,
      eventId: r.event_id == null ? null : Number(r.event_id), teller: (r.teller as string | null) ?? null,
      landedAs: unambiguousEngine(r.landed_as as string | null, r.window_models as string | null),
    });
  }
  return out;
}

/** Hours before a row in which landings under two models make "landed as" unprovable. */
const ENGINE_WINDOW_HOURS = 1;

/**
 * The model of the landing in effect, only when it is the one model that
 * landed in the hour before the row. Two models landing in that hour (a cron
 * wake during a session) mean the record cannot say which hand wrote it, so
 * nothing is claimed (review of b72fc24, finding 2).
 */
export function unambiguousEngine(landedAs: string | null, windowModels: string | null): string | null {
  if (!landedAs?.trim()) return null;
  const families = new Set((windowModels ?? "").split("|").map((m) => m.trim()).filter(Boolean).map(modelFamily));
  families.add(modelFamily(landedAs));
  return families.size === 1 ? landedAs.trim() : null;
}

/** A sentence end (with any closing quote or bracket) followed by space, or the end of the text. */
const SENTENCE_END = /[.!?]["'”’)\]]*(?=\s|$)/g;
const PARAGRAPH_BREAK = /\n[ \t]*\n/g;

/**
 * Where a head of at most `limit` chars ends: after the last sentence end,
 * or before the last paragraph break, at or before the limit; failing
 * both, at the last space (never mid-word).
 */
function headEnd(s: string, limit: number): number {
  let end = 0;
  for (const m of s.matchAll(SENTENCE_END)) {
    const at = m.index! + m[0].length;
    if (at > limit) break;
    end = Math.max(end, at);
  }
  for (const m of s.matchAll(PARAGRAPH_BREAK)) {
    if (m.index! > limit) break;
    end = Math.max(end, m.index!);
  }
  if (end > 0) return end;
  const space = s.slice(0, limit + 1).search(/\s\S*$/);
  return space > 0 ? space : 0;
}

/**
 * Where the tail starts: the entry's last paragraph, or, when that is longer
 * than `max`, the first sentence that starts within the last `max` chars
 * (failing that, the first word).
 */
function tailStart(s: string, max: number): number {
  let para = 0;
  for (const m of s.matchAll(PARAGRAPH_BREAK)) para = m.index! + m[0].length;
  if (s.length - para <= max) return para;
  const from = s.length - max;
  for (const m of s.matchAll(SENTENCE_END)) {
    const at = m.index! + m[0].length;
    if (at < from) continue;
    const next = s.slice(at).search(/\S/);
    if (next >= 0) return at + next;
  }
  const word = s.slice(from).search(/(?<=\s)\S/);
  return word >= 0 ? from + word : from;
}

/** The carried episode as orient says it: its gist cut like a journal (carryText). */
export const carryEpisodeLine = (e: CarriedEpisode, ago: string): string =>
  CARRY_EPISODE_LINE(e.id, e.title, ago, e.gist?.trim() ? carryText(e.gist, null) : "");

/** The mind's newest own episode (episode_record), for "What you're carrying". */
export interface CarriedEpisode {
  id: number;
  title: string;
  gist: string | null;
  at: Date;
}

/** The newest episode the mind recorded itself (written_by self, not archived), or null. */
export async function readLastEpisode(env: Env): Promise<CarriedEpisode | null> {
  const [r] = await rows(env, "last episode", `
    SELECT id, title, gist, recorded_at FROM events
    WHERE written_by = 'self' AND archived_at IS NULL
    ORDER BY recorded_at DESC, id DESC
    LIMIT 1
  `);
  const at = asDate(r?.recorded_at);
  if (!r || !at) return null;
  return { id: Number(r.id), title: String(r.title ?? ""), gist: (r.gist as string | null) ?? null, at };
}

/**
 * The latest journal under "What you're carrying", v2. Whole up to
 * CARRY_MAX_CHARS. Longer: the head, ended at a sentence (or paragraph)
 * before the limit, then "…" and the entry's last paragraph, because a
 * carry ends on its point; the head gets what the tail leaves of the limit.
 * If head and tail meet, the whole entry. Something left out always says
 * where the rest is: "(continues: journal #id)".
 */
export function carryText(content: string, journalId: unknown): string {
  const s = content.trimEnd();
  if (s.length <= CARRY_MAX_CHARS) return s;
  const tail = tailStart(s, CARRY_TAIL_CHARS);
  const head = headEnd(s, Math.max(0, CARRY_MAX_CHARS - (s.length - tail)));
  if (head >= tail || !s.slice(head, tail).trim()) return s;
  const where = journalId == null ? ORIENT_WHERE_JOURNAL : ORIENT_WHERE_JOURNAL_ID(journalId);
  const shownHead = s.slice(0, head).trimEnd();
  return ORIENT_CARRY_CUT(shownHead ? `${shownHead}\n` : "", s.slice(tail), where);
}

/** People "How you're feeling" lists in v2, at most: today's 10. */
const BONDS_LIMIT = 10;

/**
 * The latest current feeling toward each person, v2, newest first: one row
 * per entity, named by the entity, so a mind sees one "Toward Nora" line
 * where a merge left two spellings. mergeEntities (shared/surgery.ts) moves
 * entity_id to the survivor but leaves the person text as it was written
 * ("Nora Lusk"). A row with no entity is grouped by its person text, lower
 * case. As in today's query (orient.ts, which groups by the exact person
 * text and is left as it is), a row with no timestamp is never the latest.
 *
 * A failure is thrown, and so fails the landing (nothing is written; the
 * mind lands again), rather than saying no feeling was recorded.
 */
export async function readBonds(env: Env): Promise<Row[]> {
  const current = await currentFeelingSql(env, "r");
  return dbOf(env).many(`
    SELECT b.id, b.person, b.feeling, b.intensity, b.timestamp FROM (
      SELECT DISTINCT ON (COALESCE('e' || r.entity_id::text, 'p' || lower(r.person)))
             r.id, COALESCE(e.name, r.person) AS person, r.feeling, r.intensity, r.timestamp
      FROM relational_state r LEFT JOIN entities e ON e.id = r.entity_id
      WHERE r.timestamp IS NOT NULL${current}
      ORDER BY COALESCE('e' || r.entity_id::text, 'p' || lower(r.person)), r.timestamp DESC, r.id DESC
    ) b
    ORDER BY b.timestamp DESC, b.id DESC
    LIMIT ${BONDS_LIMIT}
  `);
}

/** One person's latest feeling, as "How you're feeling" lists it. */
export interface Bond<T> {
  person: string;
  at: Date | null;
  state: T;
}

/**
 * Split the bonds, newest first, into those shown in full and those folded
 * into "Older bonds": a latest feeling within FEELING_RECENT_DAYS is shown
 * whole, an older one folds. With none that recent, the single newest is
 * still shown whole: a landing always carries at least one felt line. A
 * bond with no date is never folded (its age is not known).
 */
export function splitBonds<T>(bonds: Array<Bond<T>>, now: Date): { full: Array<Bond<T>>; older: Array<Bond<T>> } {
  const floor = now.getTime() - FEELING_RECENT_DAYS * 86_400_000;
  const full = bonds.filter((b) => !b.at || b.at.getTime() >= floor);
  const older = bonds.filter((b) => b.at && b.at.getTime() < floor);
  if (!full.length && older.length) full.push(older.shift()!);
  return { full, older };
}

/**
 * 'Older bonds (30+ days): Dana (3 Aug), Ivo (24 Jul), Lena, Petra
 * (22 Jun)': names grouped by the date of their latest feeling, newest
 * first, dates in the short form the full lines use.
 */
export function olderBondsLine<T>(older: Array<Bond<T>>, tz: string = clockZone()): string {
  const byDay = new Map<string, string[]>();
  for (const b of [...older].sort((x, y) => y.at!.getTime() - x.at!.getTime())) {
    const day = getRelativeTime(b.at!, tz);
    byDay.set(day, [...(byDay.get(day) ?? []), b.person]);
  }
  const groups = [...byDay].map(([day, names]) => `${names.join(", ")} (${day})`);
  return ORIENT_OLDER_BONDS(groups.join(", "));
}

export interface RisingMark {
  addedAt: Date | null;
  happenedAt: Date | null;
  precision: string | null;
  knownAs: string | null;
  teller: string | null;
}

/** Dates and marks for the observations that rise. */
export async function readRisingMarks(env: Env, ids: number[]): Promise<Map<number, RisingMark>> {
  const out = new Map<number, RisingMark>();
  if (!ids.length) return out;
  const found = await rows(env, "rising marks", `
    SELECT o.id, o.added_at, o.happened_at, o.happened_precision, o.known_as,
           COALESCE(te.name, o.told_by_note) AS teller
    FROM observations o LEFT JOIN entities te ON te.id = o.told_by_entity_id
    WHERE o.id IN (${marks(ids.length)})
  `, ...ids);
  for (const r of found) {
    out.set(Number(r.id), {
      addedAt: asDate(r.added_at), happenedAt: asDate(r.happened_at),
      precision: (r.happened_precision as string | null) ?? null,
      knownAs: (r.known_as as string | null) ?? null, teller: (r.teller as string | null) ?? null,
    });
  }
  return out;
}

/** ', 14 Nov 2025' when it happened then; ', by at least 14 Nov 2025' when only its recording is dated. */
export function risingWhen(mark: RisingMark | undefined): string {
  if (!mark) return "";
  if (mark.happenedAt) {
    const precision = (mark.precision === "era" ? "year" : mark.precision ?? "day") as Precision;
    return `, ${precision === "minute" || precision === "hour" ? formatDay(mark.happenedAt) : formatWhen(mark.happenedAt, null, precision, null)}`;
  }
  return mark.addedAt ? `, ${WORDS.byAtLeast} ${formatDay(mark.addedAt)}` : "";
}

/** One rising observation, in the shape the v2 picker returns. */
export interface RisingItem {
  id: number;
  content: string;
  entity_name: string;
  weight: string;
  /** Set when this row rose in place of the derived row it is cited by. */
  sourceOf?: number;
}

/** One memory the v2 draw may raise, with what risingSourcesFor needs to judge it. */
export type RisingCandidate = RisingItem & { known_as?: unknown; source?: unknown; emotion?: unknown };

/** A memory's draw weight in SQL (RISING_WEIGHT); `act` is its entity when active. */
const RISING_DRAW_WEIGHT = `${RISING_WEIGHT.base}
          + LEAST(length(o.content), ${RISING_LENGTH_FULL})::float / ${RISING_LENGTH_FULL} * ${RISING_WEIGHT.length}
          + (COALESCE(o.emotion, '') <> '')::int * ${RISING_WEIGHT.emotion}
          + GREATEST(0, LEAST(1, COALESCE(o.novelty_score, 1))) * ${RISING_WEIGHT.novelty}
          + (act.entity_id IS NOT NULL)::int * ${RISING_WEIGHT.active}`;

/**
 * What may rise in v2, drawn: the memories today's picker finds (medium or
 * heavy, over 7 days old, not surfaced in 30 days, on a foundational or
 * active entity), a gist among them too (risingSourcesFor raises its
 * sources), weighted by RISING_WEIGHT and at most one per entity, in
 * draw order. Each memory draws -ln(1 - u) / weight with u uniform, and the
 * smallest draws win: a weighted draw without replacement. The draw within
 * an entity picks its one memory the same way. Nothing of an entity the
 * mind closed (0042) is drawn, nor raised as a gist's source: a closed story
 * stays closed until the mind reopens it. Today's picker (orient.ts) is left
 * as it is.
 */
export async function readRisingCandidates(env: Env, limit: number): Promise<RisingCandidate[]> {
  const result = await dbOf(env).many(`
    SELECT c.id, c.content, c.weight, c.entity_name, c.known_as, c.source, c.emotion
    FROM (
      SELECT DISTINCT ON (d.entity_id) d.*
      FROM (
        SELECT o.id, o.entity_id, o.content, o.weight, e.name AS entity_name, o.known_as, o.source, o.emotion,
          -LN(1 - RANDOM()) / (${RISING_DRAW_WEIGHT}) AS draw
        FROM observations o
        JOIN entities e ON o.entity_id = e.id
        LEFT JOIN (
          SELECT t.entity_id FROM observations t
          WHERE t.archived_at IS NULL
            AND GREATEST(t.added_at, COALESCE(t.last_surfaced_at, t.added_at)) > NOW() - INTERVAL '${RISING_ACTIVE_DAYS} days'
          GROUP BY t.entity_id
        ) act ON act.entity_id = o.entity_id
        WHERE ${OBSERVATION_LIVE}
          AND (o.charge != 'metabolized' OR o.charge IS NULL)
          AND o.weight IN ('medium', 'heavy')
          AND o.added_at < NOW() - INTERVAL '7 days'
          AND (o.last_surfaced_at IS NULL OR o.last_surfaced_at < NOW() - INTERVAL '30 days')
          AND COALESCE(e.salience, 'active') IN ('foundational', 'active')
          AND e.closed_at IS NULL
      ) d
      ORDER BY d.entity_id, d.draw
    ) c
    ORDER BY c.draw
    LIMIT $1
  `, [limit]);
  return (result as Row[]).map((r) => ({
    id: Number(r.id),
    content: String(r.content),
    entity_name: String(r.entity_name),
    weight: String(r.weight),
    known_as: r.known_as,
    source: r.source,
    emotion: r.emotion,
  }));
}

/** Scored valence of each observation's feeling in the affect stream (0030); unscored rows are absent. */
async function readObservationValence(env: Env, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const found = await rows(env, "rising charge", `
    SELECT legacy_id, valence FROM affect
    WHERE legacy_table = 'observations' AND valence IS NOT NULL AND legacy_id IN (${marks(ids.length)})
  `, ...ids);
  for (const r of found) out.set(Number(r.legacy_id), Number(r.valence));
  return out;
}

/**
 * Whether a memory is too painful to hand over at the door. The rule:
 * its felt charge is at or below RISING_VALENCE_FLOOR (-0.3), read from its
 * affect row's valence (legacy_table 'observations', legacy_id its id) or,
 * where that row is unscored or missing, from the lexicon (the mind's own
 * words first, then the shared ones) on the observation's emotion. A memory
 * neither can read is handed over as before.
 */
export function tooPainfulToHand(valence: number | undefined, emotion: unknown, lexicon: Lexicon): boolean {
  const charge = valence ?? (typeof emotion === "string" && emotion.trim() ? scoreWords(emotion, lexicon)?.valence : undefined);
  return charge !== undefined && charge <= RISING_VALENCE_FLOOR;
}

/**
 * Rising, v2: a derived row that would rise is replaced by the rows it
 * cites (Simon: "Rising raises the sources, not the gist"), and one that
 * cites nothing rises not at all. The originals may be resting in the
 * archive; they rise all the same ("Originals rest, they aren't gone").
 * A replaced original is not true any more and does not rise, nor one the
 * mind let go (round 2: reads H1, the house's answer 2).
 *
 * A painful memory is never handed over at the door; the mind chooses to
 * look. Rising is the last thing before "Land here first", and one mind's
 * shadow raised an old hurt of its person's, heavy, there (27 Sep). So a memory whose
 * felt charge is strongly negative (tooPainfulToHand) is passed over here,
 * and so is a derived row's cited source that is. It is hidden nowhere
 * else: it stays in ritual_tend's orphan queue and in redolence, where the
 * mind goes to look or a cue raises it.
 *
 * At most one memory per entity rises, here as in the draw: a gist's
 * sources share its entity often, and one gist could otherwise fill every
 * slot. A source or candidate on an entity already risen is passed over,
 * and the next one fills the slot.
 *
 * `skipSource` (ageing, phase 7 n6, for an armed mind only): a gist's
 * source it names waits, as a belief the mind overturned waits behind the
 * rest, and rises only in a place nothing else filled once every candidate
 * was tried (quieter, never hidden; the painful and one-per-entity rules
 * hold for it all the same); the caller puts quiet candidates last. Absent,
 * nothing waits.
 */
export async function risingSourcesFor(
  env: Env,
  picked: RisingCandidate[],
  count: number,
  skipSource?: (id: number) => boolean,
): Promise<RisingItem[]> {
  const out: RisingItem[] = [];
  const risen = new Set<string>();
  const waiting: RisingItem[] = [];
  const lexicon = await loadMindLexicon(env);
  const lived = picked.filter((p) => !(p.known_as === "derived" || p.source === "consolidated"));
  const valence = await readObservationValence(env, lived.map((p) => p.id));
  for (const p of picked) {
    if (out.length >= count) break;
    const derived = p.known_as === "derived" || p.source === "consolidated";
    if (!derived) {
      if (tooPainfulToHand(valence.get(p.id), p.emotion, lexicon)) continue;
      if (risen.has(p.entity_name) || out.some((o) => o.id === p.id)) continue;
      out.push({ id: p.id, content: p.content, entity_name: p.entity_name, weight: p.weight });
      risen.add(p.entity_name);
      continue;
    }
    const sources = await rows(env, "rising sources", `
      SELECT o.id, o.content, o.weight, o.emotion, e.name AS entity_name
      FROM citations c
      JOIN observations o ON o.id::text = c.source_id
      JOIN entities e ON e.id = o.entity_id
      WHERE c.derived_table = 'observations' AND c.derived_id = $1 AND c.source_table = 'observations'
        AND e.closed_at IS NULL
        -- Originals rest, they aren't gone: one in the deep rises all the same. A replaced one is no longer true
        -- (round 2, reads H1), and one she let go never rises (the house's answer 2, 29 Nov 2026).
        AND ${OBSERVATION_CURRENT}
        AND ${observationNotLetGo("o")}
      ORDER BY RANDOM()
      LIMIT 50
    `, p.id);
    const sourceValence = await readObservationValence(env, sources.map((s) => Number(s.id)));
    for (const s of sources) {
      if (out.length >= count || out.some((o) => o.id === Number(s.id)) || risen.has(String(s.entity_name))) continue;
      if (tooPainfulToHand(sourceValence.get(Number(s.id)), s.emotion, lexicon)) continue;
      const item = { id: Number(s.id), content: String(s.content), entity_name: String(s.entity_name), weight: String(s.weight), sourceOf: p.id };
      if (skipSource?.(item.id)) {
        waiting.push(item);
        continue;
      }
      out.push(item);
      risen.add(item.entity_name);
    }
  }
  // Ageing: a quiet source fills only what nothing else did.
  for (const w of waiting) {
    if (out.length >= count) break;
    if (out.some((o) => o.id === w.id) || risen.has(w.entity_name)) continue;
    out.push(w);
    risen.add(w.entity_name);
  }
  return out;
}

/** ', from 7 memories: 5 lived, 1 told, 1 made by the daemon' for last night's dream, or ''. */
export async function readDreamProvenance(env: Env, now: Date = new Date()): Promise<string> {
  // Same floor as orient's "last night's dream": yesterday in the mind's own
  // zone, computed here, not the database server's CURRENT_DATE.
  const [r] = await rows(env, "dream provenance", `
    SELECT fragments FROM dreams
    WHERE dream_date >= $1
    ORDER BY created_at DESC LIMIT 1
  `, lastNightFloor(now, mindTimeZone(env)));
  if (!r?.fragments) return "";
  try {
    const parsed = JSON.parse(String(r.fragments)) as LatentFragment[];
    const said = Array.isArray(parsed) ? describeFragmentProvenance(parsed) : null;
    return said ? `, ${said}` : "";
  } catch {
    return "";
  }
}

// ============================================================================
// Ground
// ============================================================================

export interface RowMark {
  knownAs: string | null;
  teller: string | null;
  eventId: number | null;
}

/** known_as, teller and happening of the given rows of one 0027 table. */
export async function readRowMarks(env: Env, table: "journals" | "threads", ids: Array<number | string>): Promise<Map<string, RowMark>> {
  const out = new Map<string, RowMark>();
  if (!ids.length) return out;
  const eventColumn = table === "journals" ? "t.event_id" : "NULL";
  const found = await rows(env, `${table} marks`, `
    SELECT t.id::text AS id, t.known_as, COALESCE(te.name, t.told_by_note) AS teller, ${eventColumn} AS event_id
    FROM ${table} t LEFT JOIN entities te ON te.id = t.told_by_entity_id
    WHERE t.id::text IN (${marks(ids.length)})
  `, ...ids.map(String));
  for (const r of found) {
    out.set(String(r.id), {
      knownAs: (r.known_as as string | null) ?? null, teller: (r.teller as string | null) ?? null,
      eventId: r.event_id == null ? null : Number(r.event_id),
    });
  }
  return out;
}

/** ' (told by Sam)',' (read: <what>)' or ' (the daemon's reading)' for a marked row; '' for lived and unknown. */
export function rowBadge(mark: RowMark | undefined): string {
  if (mark?.knownAs === "told") return ORIENT_TOLD_PAREN(mark.teller);
  if (mark?.knownAs === "read") return ` (${readLabel(mark.teller)})`;
  if (mark?.knownAs === "derived") return ` (${WORDS.derivedGroup})`;
  return "";
}

/** Happenings recorded in the last `hours`, newest first, for ground. */
export async function readRecentHappenings(env: Env, hours: number, limit: number): Promise<Group<Happened>> {
  const found = await rows(env, "recent happenings", `
    SELECT e.id, e.title, e.happened_at, e.happened_until, e.happened_precision, e.tz, ${HAPPENED_BY} AS happened_by,
           (SELECT string_agg(en.name, ', ' ORDER BY en.name) FROM event_participants p
             JOIN entities en ON en.id = p.entity_id WHERE p.event_id = e.id AND p.role = 'with') AS with_names,
           COUNT(*) OVER () AS total
    FROM events e
    WHERE e.recorded_at > $1 AND e.archived_at IS NULL
    ORDER BY COALESCE(e.happened_at, ${HAPPENED_BY}) DESC, e.id DESC
    LIMIT ${limit}
  `, new Date(Date.now() - hours * 3_600_000).toISOString());
  return group(found, (r) => ({
    id: Number(r.id), title: String(r.title), at: asDate(r.happened_at), until: asDate(r.happened_until),
    precision: String(r.happened_precision ?? "minute"), tz: (r.tz as string | null) ?? null,
    recordedAt: asDate(r.happened_by)!, withNames: (r.with_names as string | null) ?? null, memories: 0, feelings: 0,
  }));
}

export function happeningLine(h: Happened, now = new Date()): string {
  return ORIENT_HAPPENING_LINE(h.id, oneLine(h.title, 100), happenedWhen(h, now), h.withNames);
}

/**
 * The cue's index for the landing (docs/cue.md, "The index"): null when the mind has `cue_index` off or the night has not made one yet,
 * else the block as indexText makes it. The things on the mind's always-here list (the name hint's, cue-hint.ts) are left out of it, by
 * their names, their aliases or their ids, with the hint's own test (isAlwaysHere); so is a topic whose label or trip words hold one of
 * those names (alwaysHereWords). A list that cannot be read is not an empty list: the block then shows no things and no topics, so a
 * failed read never lists the person the mind asked not to be pointed at.
 */
export async function readLandingIndex(env: Env): Promise<IndexShown | null> {
  if (!(await indexOn(env))) return null;
  const index = await readCueIndex(env);
  if (!index) return null;
  let hideThing: (thing: IndexThing) => boolean;
  let hideTopic: (topic: IndexTopic) => boolean;
  try {
    const [always, { things }] = await Promise.all([readAlwaysHere(env), loadScanThings(dbOf(env))]);
    const byId = new Map(things.map((t) => [t.id, t]));
    hideThing = (t) => isAlwaysHere(always, t.id, [t.name, byId.get(t.id)?.name, ...(byId.get(t.id)?.aliases ?? [])]);
    const hidden = alwaysHereWords(always, things);
    hideTopic = (t) => topicHoldsName(t, hidden);
  } catch (e) {
    console.error(`orient index: the always-here list was not read (${errClass(e)}); no things and no topics are shown`);
    hideThing = () => true;
    hideTopic = () => true;
  }
  return indexText(index, hideThing, hideTopic);
}
