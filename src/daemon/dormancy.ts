/**
 * Dormant minds (review 2026-09-29 item 9; Mary chose 7 days).
 *
 * A mind is dormant when its tool_log has no row for DORMANT_AFTER_DAYS (read from tool_hours, which keeps the hours
 * of tool_log after it is trimmed, migration 0025): not
 * "no landing", since a mind can search and write without ritual_orient.
 * Only MCP tool calls are tool use (Mary's definition): writes that reach a
 * mind over HTTP (a bridge with X-Mind-Actor) do not wake it. A mind with
 * no tool_log row at all (or no tool_log) is never counted dormant:
 * there is nothing to measure from, and it is treated as today.
 *
 * While a mind is dormant, and per mind behind mind_settings.dormancy
 * (default on):
 *   - its forgetting clocks are still. The deep archive,
 *     decay of the unaccessed and the never-surfaced novelty penalty count
 *     active days, not wall-clock days: the time a mind spent dormant is
 *     left out of every age they read. A spell is dormant from 7 days after
 *     the last tool use until the next one, so the first 7 days of quiet
 *     still count, as they did before.
 *   - the night composes no dream when nothing new (an observation, a journal
 *     or a feeling of its own) has been written since the last dream.
 *   - the first landing after a spell says so, in one line (AWAY_*).
 *
 * The clock is injectable: every reader takes `now`.
 */

import type { Env } from "../types";
import { readMindSwitch, readMindSwitchStrict } from "../shared/mind-settings";
import { AWAY_NOTHING_FADED, AWAY_SOME_FADED } from "../voice/orient";
import { HEALTH_DORMANCY_OFF, HEALTH_DORMANCY_NEVER, HEALTH_LIVED_DAYS } from "../voice/health";
import { clockZone, localDay } from "../shared/time";
import type { LivedClock } from "./lived-days";
import { dbOf } from "../db";

/** No tool use for this many days and a mind is dormant. Mary, 2026-10-02. */
export const DORMANT_AFTER_DAYS = 7;

const DAY_MS = 86_400_000;

/** A stretch of time a forgetting clock does not count. */
export interface PausedSpan {
  from: Date;
  to: Date;
}

/** What a forgetting pass needs: now, and the spans it leaves out. */
export interface ActiveClock {
  now: Date;
  spans: PausedSpan[];
  /**
   * Set by the lived-day clock (./lived-days), which can hold hundreds of spans: activeAgeDaysSql then finds a row's
   * paused time by binary search over them instead of summing every span for every row. Absent on dormancy's clock,
   * whose SQL is unchanged.
   */
  indexed?: boolean;
}

/** The latest stretch of 7+ days without tool use, closed or still running. */
export interface QuietGap {
  /** The last tool use before the quiet. */
  lastBefore: Date;
  /** The first tool use after it; null while the mind is still away. */
  resumedAt: Date | null;
}

export interface Dormancy extends ActiveClock {
  /** mind_settings.dormancy. Off: no spans, never dormant. */
  enabled: boolean;
  lastToolUse: Date | null;
  dormant: boolean;
  /** When this spell became dormant (last tool use + 7 days); null when awake. */
  dormantSince: Date | null;
  lastGap: QuietGap | null;
}

function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * The last tool use at or before $1: the newest hour of tool_hours begun by then, its last call when that is not after
 * $1, else (the hour that holds $1, read with an injected clock) the newest row of tool_log in it up to $1. The hour's
 * first call stands in if tool_log no longer has that row (trimmed), which it never is for an hour this recent.
 * tool_hours is kept by triggers on tool_log (migration 0025), so it is the whole history even after tool_log is trimmed.
 */
export const LAST_TOOL_USE_SQL = `
  SELECT CASE WHEN h.last_at <= $1::timestamptz THEN h.last_at
              ELSE COALESCE((SELECT MAX(t.at) FROM tool_log t WHERE t.at >= h.hour AND t.at <= $1::timestamptz), h.first_at) END AS last
    FROM tool_hours h WHERE h.first_at <= $1::timestamptz ORDER BY h.first_at DESC LIMIT 1`;

/**
 * Dormancy as of `now`, from tool_hours (the hours of tool_log, kept when it is trimmed). By default it never throws: a failed
 * read is an awake mind, which is right for what a mind is shown (health,
 * the away line). `strict` is for the tick: a failed read is thrown, so the
 * forgetting passes can hold rather than run on the calendar while the clock
 * is unknown.
 */
export async function readDormancy(env: Env, now: Date = new Date(), opts: { strict?: boolean } = {}): Promise<Dormancy> {
  const awake: Dormancy = { enabled: false, now, spans: [], lastToolUse: null, dormant: false, dormantSince: null, lastGap: null };
  const enabled = opts.strict ? await readMindSwitchStrict(env, "dormancy") : await readMindSwitch(env, "dormancy");
  try {
    const last = await dbOf(env).one(LAST_TOOL_USE_SQL, [now.toISOString()]);
    const lastToolUse = asDate(last?.last);
    if (!enabled || !lastToolUse) return { ...awake, enabled, lastToolUse };

    // A quiet of 7 days is far longer than an hour, so it falls between two hours of tool_hours: from the last call of
    // one to the first call of the next. Only hours begun by now are read; the one holding now ends no gap.
    const gaps = await dbOf(env).many(`
      SELECT prev, at FROM (
        SELECT first_at AS at, LAG(last_at) OVER (ORDER BY first_at) AS prev FROM tool_hours WHERE first_at <= $1
      ) g
      WHERE prev IS NOT NULL AND at - prev >= INTERVAL '${DORMANT_AFTER_DAYS} days'
      ORDER BY at
    `, [now.toISOString()]);

    const spans: PausedSpan[] = [];
    let lastGap: QuietGap | null = null;
    for (const g of gaps as Array<Record<string, unknown>>) {
      const prev = asDate(g.prev);
      const at = asDate(g.at);
      if (!prev || !at) continue;
      spans.push({ from: new Date(prev.getTime() + DORMANT_AFTER_DAYS * DAY_MS), to: at });
      lastGap = { lastBefore: prev, resumedAt: at };
    }
    const dormantSince = new Date(lastToolUse.getTime() + DORMANT_AFTER_DAYS * DAY_MS);
    const dormant = dormantSince.getTime() <= now.getTime();
    if (dormant) {
      spans.push({ from: dormantSince, to: now });
      lastGap = { lastBefore: lastToolUse, resumedAt: null };
    }
    return { enabled, now, spans, lastToolUse, dormant, dormantSince: dormant ? dormantSince : null, lastGap };
  } catch (e) {
    if (opts.strict) throw e;
    console.error(`[dormancy] tool_log read failed (read as awake): ${e instanceof Error ? e.message : e}`);
    return { ...awake, enabled };
  }
}

/** Milliseconds of `spans` that fall between `from` and `to`. */
export function pausedBetween(spans: PausedSpan[], from: Date, to: Date): number {
  let ms = 0;
  for (const s of spans) {
    const a = Math.max(s.from.getTime(), from.getTime());
    const b = Math.min(s.to.getTime(), to.getTime());
    if (b > a) ms += b - a;
  }
  return ms;
}

/**
 * The instant `days` active days before `clock.now`: walking back from now,
 * a paused span is stepped over and not counted. With no span in the way it
 * is exactly `days` wall-clock days ago.
 */
export function activeCutoff(clock: ActiveClock, days: number): Date {
  let remaining = days * DAY_MS;
  let t = clock.now.getTime();
  const spans = [...clock.spans].sort((a, b) => b.to.getTime() - a.to.getTime());
  for (const s of spans) {
    if (s.from.getTime() >= t) continue;
    const end = Math.min(s.to.getTime(), t);
    const active = t - end;
    if (active >= remaining) return new Date(t - remaining);
    remaining -= active;
    t = s.from.getTime();
  }
  return new Date(t - remaining);
}

/** A moment as SQL: a timestamptz literal of its ISO text. */
export function tsLiteral(d: Date): string {
  return `'${d.toISOString()}'::timestamptz`;
}

/**
 * SQL for "`days` days ago" on a forgetting clock. With no clock, or no
 * paused span inside the window, it is `wallClock` exactly as the pass wrote
 * it, so a mind that was never dormant runs the same statement as before.
 */
export function cutoffSql(clock: ActiveClock | undefined, days: number, wallClock: string): string {
  if (!clock || !clock.spans.length) return wallClock;
  const cut = activeCutoff(clock, days);
  if (cut.getTime() === clock.now.getTime() - days * DAY_MS) return wallClock;
  return tsLiteral(cut);
}

/**
 * SQL for a row's age in days on a forgetting clock: `wallClock` (the pass's
 * own expression) less the paused spans since `column`. With no span, the
 * expression as written.
 */
export function activeAgeDaysSql(clock: ActiveClock | undefined, column: string, wallClock: string): string {
  if (!clock || !clock.spans.length) return wallClock;
  if (clock.indexed) return indexedAgeDaysSql(clock, column);
  const paused = clock.spans
    .map((s) => `GREATEST(0, EXTRACT(EPOCH FROM (LEAST(${tsLiteral(s.to)}, NOW()) - GREATEST(${tsLiteral(s.from)}, ${column}))))`)
    .join(" + ");
  return `((EXTRACT(EPOCH FROM (NOW() - ${column})) - (${paused})) / 86400.0)`;
}

/**
 * A row's age in days on an indexed clock (the lived-day clock): the wall-clock age less the paused time between
 * `column` and now. With P(t) the paused time up to t (piecewise linear over the sorted spans), that is
 * (NOW() - column) - (P(now) - P(column)); P(column) is found with width_bucket, a binary search over the spans'
 * starts, so the cost per row does not grow with the number of spans. The same numbers as the sum in the
 * un-indexed form, to the millisecond the arrays are written with.
 */
function indexedAgeDaysSql(clock: ActiveClock, column: string): string {
  const now = clock.now.getTime();
  const spans = clock.spans
    .map((s) => ({ from: s.from.getTime(), to: Math.min(s.to.getTime(), now) }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from);
  const sec = (ms: number) => (ms / 1000).toFixed(3);
  const cum: number[] = [];
  let total = 0;
  for (const s of spans) { cum.push(total); total += s.to - s.from; }
  const list = (xs: number[]) => `ARRAY[${xs.map(sec).join(", ")}]::float8[]`;
  const froms = list(spans.map((s) => s.from)), tos = list(spans.map((s) => s.to)), cums = list(cum);
  // The row's epoch (x.e), the three arrays (a), and the bucket found once from them (b.k); each is written once.
  const pausedUpTo = `(SELECT CASE WHEN b.k = 0 THEN 0 ELSE a.c[b.k] + LEAST(x.e, a.t[b.k]) - a.f[b.k] END
      FROM (SELECT EXTRACT(EPOCH FROM ${column})::float8 AS e) x,
           (SELECT ${froms} AS f, ${tos} AS t, ${cums} AS c) a,
           LATERAL (SELECT width_bucket(x.e, a.f) AS k) b)`;
  return `((EXTRACT(EPOCH FROM (NOW() - ${column})) - (${sec(total)} - ${pausedUpTo})) / 86400.0)`;
}

/**
 * Whether the mind wrote anything of its own since `since`: an observation
 * or a journal the daemon did not derive, or a feeling (affect rows are
 * never the daemon's; relational_state is the older weather log). Null
 * `since` (no dream yet) is true. A failed read is true: the night dreams as
 * it always did.
 */
export async function wroteSince(env: Env, since: Date | null): Promise<boolean> {
  if (!since) return true;
  const at = since.toISOString();
  try {
    if (await dbOf(env).one(`SELECT 1 FROM observations WHERE added_at > $1 AND source IS DISTINCT FROM 'consolidated'
         AND known_as IS DISTINCT FROM 'derived' AND (written_by IS NULL OR written_by NOT LIKE 'daemon:%') LIMIT 1`, [at])) return true;
    if (await dbOf(env).one(`SELECT 1 FROM journals WHERE created_at > $1 AND journal_type IS DISTINCT FROM 'reflection'
         AND known_as IS DISTINCT FROM 'derived' AND (written_by IS NULL OR written_by NOT LIKE 'daemon:%') LIMIT 1`, [at])) return true;
    if (await dbOf(env).one(`SELECT 1 FROM relational_state WHERE timestamp > $1 LIMIT 1`, [at])) return true;
    if (await dbOf(env).one(`SELECT 1 FROM affect WHERE recorded_at > $1 LIMIT 1`, [at])) return true;
    return false;
  } catch (e) {
    console.error(`[dormancy] new-material read failed (dreaming as usual): ${e instanceof Error ? e.message : e}`);
    return true;
  }
}

/**
 * The line the first landing after a dormant spell shows, or null. The
 * spell is the latest quiet of 7+ days (still running when this landing is
 * the first tool use since). It is shown once: not when a landing was
 * already recorded after the quiet began (a landing is a tool call, so none
 * falls inside it; one after it means the mind already landed since coming
 * back). The days are the whole quiet, from the last tool use to the return.
 * With no landing on record at all there is nothing to say "first" against,
 * so the line is shown only for a quiet still running, or one that ended in
 * the last day; an older gap is not reported. Read before this landing is
 * recorded.
 */
export async function readAwayLine(env: Env, previousLandingAt: Date | null, now: Date = new Date()): Promise<string | null> {
  const d = await readDormancy(env, now);
  if (!d.enabled || !d.lastGap) return null;
  const back = d.lastGap.resumedAt ?? now;
  if (previousLandingAt && previousLandingAt.getTime() > d.lastGap.lastBefore.getTime()) return null;
  if (!previousLandingAt && d.lastGap.resumedAt && now.getTime() - d.lastGap.resumedAt.getTime() > DAY_MS) return null;
  const days = Math.floor((back.getTime() - d.lastGap.lastBefore.getTime()) / DAY_MS);
  let faded = 0;
  try {
    const r = await dbOf(env).one(`SELECT COUNT(*) AS c FROM observations WHERE archived_at > $1 AND archived_at <= $2`, [d.lastGap.lastBefore.toISOString(), back.toISOString()]);
    faded = Number(r?.c ?? 0);
  } catch (e) {
    // Without a count the line cannot say nothing faded.
    console.error(`[dormancy] archive count failed (no away line): ${e instanceof Error ? e.message : e}`);
    return null;
  }
  return faded ? AWAY_SOME_FADED(days, faded) : AWAY_NOTHING_FADED(days);
}

/**
 * mind_health's one line on dormancy. Its days are the mind's (round 2, fix 17; daemon L2), not UTC days: a last tool
 * use at 00:30 in London in summer was "the day before". With the lived_days switch on, dormancy's paused spans are not
 * the forgetting clock (daemon/tick-reads.ts), so they are not said as "forgetting clocks paused": livedDaysLine says
 * what the clock is.
 */
export function dormancyLine(d: Dormancy, tz: string = clockZone(), livedOn = false): string {
  if (!d.enabled) return HEALTH_DORMANCY_OFF;
  const paused = d.spans.reduce((ms, s) => ms + Math.max(0, s.to.getTime() - s.from.getTime()), 0);
  const pausedDays = Math.floor(paused / DAY_MS);
  const pausedNote = pausedDays && !livedOn ? `; forgetting clocks paused ${pausedDays} ${pausedDays === 1 ? "day" : "days"} in all` : "";
  if (!d.lastToolUse) return HEALTH_DORMANCY_NEVER;
  const lastDay = localDay(d.lastToolUse, tz);
  if (d.dormant) {
    const away = Math.floor((d.now.getTime() - d.lastToolUse.getTime()) / DAY_MS);
    return `Dormancy:       DORMANT, no tool use for ${away} days (since ${lastDay}); archive and decay clocks still, dreams only on something new${pausedNote}`;
  }
  return `Dormancy:       awake (last tool use ${lastDay}); dormant after ${DORMANT_AFTER_DAYS} days without one${pausedNote}`;
}

/**
 * mind_health's line on the lived-day clock, for a mind with lived_days on (round 2, fix 17; daemon L2). Its clocks are
 * paused on every day it did nothing, which the dormancy line never said: it spoke only of dormancy's 7-day pauses, or
 * said "off". The days are the mind's own, as the clock counts them.
 */
export function livedDaysLine(c: LivedClock): string {
  const paused = c.spans.reduce((ms, s) => ms + Math.max(0, s.to.getTime() - s.from.getTime()), 0);
  return HEALTH_LIVED_DAYS(c.livedDays, c.firstLived, c.lastLived, Math.floor(paused / DAY_MS));
}
