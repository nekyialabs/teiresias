/**
 * Ageing in the tick (phase 7 n6, 0052; src/memory/ageing.ts has the rules).
 *
 *   armAgeing      once a mind whose choice is auto (no row) or on, and
 *                  whose links flag is on, has made or confirmed
 *                  AGEING_ARM_AT links, the one ageing_armed row is written.
 *                  Sticky: a retraction below the count does not disarm.
 *                  With links off the mind cannot make the links ageing
 *                  weighs (mind_link and because are not its tools), so an
 *                  arming would act on nothing and AGEING_ARMED would name
 *                  tools it does not have: it waits, however many tend pairs
 *                  it accepted, and mind_health says so
 *                  (AGEING_HEALTH_WAITING_LINKS). Called in the tick before the night log and not as
 *                  a pass, so a mind that does not arm has no night_log row
 *                  for it and its tick is what it was (tests/tick.test.ts).
 *   ageingWeekDue  for an armed mind, once a week: the week before this one
 *                  (Monday to Monday in the mind zone), when the mind armed
 *                  before this week began and that week has no row yet.
 *   runAgeingWeek  the week counted into ageing_weeks (a pass, "Ageing", n
 *                  the memories offered unprompted): how many lessons are
 *                  heavier and beliefs quieter now (standing totals), the
 *                  top two of each, and of what the shaped pools offered
 *                  unprompted that week (each memory once a day) how much
 *                  had been offered on an earlier day in the
 *                  AGEING_REPEAT_LOOKBACK_DAYS before (the repetition rate;
 *                  above AGEING_REPEAT_ALARM it is called out) and how much
 *                  took its place by weight. Offers older than
 *                  AGEING_OFFERS_KEEP_DAYS are pruned, except those a link
 *                  followed within AGEING_ECHO_HOURS (the echo rule's).
 *
 * An off mind reads its choice and nothing more; an auto or on mind not
 * armed reads its choice, the armed row, its links flag and how many links
 * it has made or confirmed; nothing is written for either.
 */

import type { Env } from "../types";
import { AGEING_ARM_AT, AGEING_ECHO_HOURS, AGEING_OFFERS_KEEP_DAYS, AGEING_REPEAT_ALARM, AGEING_REPEAT_LOOKBACK_DAYS } from "../shared/constants";
import { readAgeingChoice, readMindFlag } from "../shared/mind-settings";
import { addDays, localDay, mindTimeZone } from "../shared/time";
import { AGEING_RATE_POOLS, countConfirmedLinks, readAgeingArmed, readAgeingLens, weekTop, type AgeingLens } from "../memory/ageing";
import { dbOf } from "../db";

/**
 * Arm this mind when it is time: its choice auto or on, not armed yet, its
 * links flag on, and at least AGEING_ARM_AT confirmed links (not shadow).
 * Returns the count it armed at, or null when it did not arm now. Never
 * throws: a failure is said in the server log (a failed read of the links
 * flag reads as off: no arming).
 */
export async function armAgeing(env: Env): Promise<{ links: number } | null> {
  try {
    const choice = await readAgeingChoice(env);
    if (choice !== "auto" && choice !== "on") return null;
    if (await readAgeingArmed(env)) return null;
    if (!(await readMindFlag(env, "links"))) return null;
    const links = await countConfirmedLinks(env);
    if (links < AGEING_ARM_AT) return null;
    const row = await dbOf(env).one(`
      INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, NOW(), $1)
      ON CONFLICT (id) DO NOTHING
      RETURNING links
    `, [links]);
    return row ? { links } : null;
  } catch (e) {
    console.error(`[ageing] not armed this tick: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** The Monday of the week a day ('YYYY-MM-DD') falls in. */
export function weekStartOf(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

/** A week to count, and the lens it is counted with. */
export interface AgeingWeekJob {
  /** 'YYYY-MM-DD', the Monday it began. */
  week: string;
  lens: AgeingLens;
}

/**
 * The week to count now, or null: not armed (or off), armed during this
 * week, or last week counted already. The cheap reads first; the lens only
 * when a week is due. Never throws.
 */
export async function ageingWeekDue(env: Env, now: Date): Promise<AgeingWeekJob | null> {
  try {
    const choice = await readAgeingChoice(env);
    if (choice !== "auto" && choice !== "on") return null;
    const armed = await readAgeingArmed(env);
    if (!armed) return null;
    const tz = mindTimeZone(env);
    const thisWeek = weekStartOf(localDay(now, tz));
    if (localDay(armed.armedAt, tz) >= thisWeek) return null;
    const week = addDays(thisWeek, -7);
    const there = await dbOf(env).one(`SELECT 1 AS present FROM ageing_weeks WHERE week = $1::date`, [week]);
    if (there) return null;
    const lens = await readAgeingLens(env);
    return lens ? { week, lens } : null;
  } catch (e) {
    console.error(`[ageing] the week not looked at: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** What runAgeingWeek counted. */
export interface AgeingWeekCount {
  week: string;
  /** False when another tick wrote the week first. */
  written: boolean;
  heavier: number;
  quieter: number;
  offered: number;
  repeated: number;
  boosted: number;
  /** repeated / offered, or null when nothing was offered. */
  rate: number | null;
  pruned: number;
}

/**
 * Count one week into ageing_weeks, and prune old offers. Throws on failure
 * (it runs as a pass).
 *
 * The rate counts the pools ageing shapes (AGEING_RATE_POOLS), each memory
 * once a day (its day in the mind zone): offered is how many memory-days
 * fell in the week, repeated how many of those had the same memory offered
 * on an earlier day in the AGEING_REPEAT_LOOKBACK_DAYS before, boosted how
 * many took a place by weight that day. So dream_surface asked five times
 * in one sitting, or the queue shown twice before it turns, is one offer,
 * and only coming back on another day is repetition.
 *
 * The prune keeps every offer a link to the same memory followed within
 * AGEING_ECHO_HOURS (made, or confirmed, then): that offer is what makes
 * the link an echo, and the weights are read afresh each time, so pruning
 * it would turn the echo into evidence weeks later. Any link counts here,
 * whatever its status or writer: keeping a few offers more is harmless.
 */
export async function runAgeingWeek(env: Env, job: AgeingWeekJob): Promise<AgeingWeekCount> {
  const tz = mindTimeZone(env);
  const end = addDays(job.week, 7);
  const counted = await dbOf(env).one(`
    WITH days AS (
      SELECT mem_table, mem_id, (offered_at AT TIME ZONE $1)::date AS day, bool_or(boosted) AS boosted
      FROM ageing_offers
      WHERE pool = ANY($2::text[])
      GROUP BY 1, 2, 3
    )
    SELECT COUNT(*)::int AS offered,
           (COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM days p
              WHERE p.mem_table = d.mem_table AND p.mem_id = d.mem_id
                AND p.day < d.day
                AND p.day >= d.day - $3::int
           )))::int AS repeated,
           (COUNT(*) FILTER (WHERE d.boosted))::int AS boosted
    FROM days d
    WHERE d.day >= $4::date AND d.day < $5::date
  `, [tz, [...AGEING_RATE_POOLS], AGEING_REPEAT_LOOKBACK_DAYS, job.week, end]);
  const offered = Number(counted?.offered ?? 0);
  const repeated = Number(counted?.repeated ?? 0);
  const boosted = Number(counted?.boosted ?? 0);
  const heavier = job.lens.weights.size;
  const quieter = job.lens.quiet.size;
  const written = await dbOf(env).one(`
    INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top)
    VALUES ($1::date, $2, $3, $4, $5, $6, $7::jsonb)
    ON CONFLICT (week) DO NOTHING
    RETURNING week::text AS week
  `, [job.week, heavier, quieter, offered, repeated, boosted, JSON.stringify(weekTop(job.lens))]);
  const pruned = await dbOf(env).exec(`
    DELETE FROM ageing_offers o
    WHERE o.offered_at < NOW() - ($1::int * INTERVAL '1 day')
      AND NOT EXISTS (
        SELECT 1 FROM memory_links l
        WHERE l.to_table = o.mem_table AND l.to_id = o.mem_id
          AND (l.created_at BETWEEN o.offered_at AND o.offered_at + ($2::int * INTERVAL '1 hour')
               OR l.resolved_at BETWEEN o.offered_at AND o.offered_at + ($3::int * INTERVAL '1 hour'))
      )
  `, [AGEING_OFFERS_KEEP_DAYS, AGEING_ECHO_HOURS, AGEING_ECHO_HOURS]);
  return {
    week: job.week, written: written !== null, heavier, quieter, offered, repeated, boosted,
    rate: offered > 0 ? repeated / offered : null, pruned: pruned,
  };
}

/** The daemon log line for a week counted: numbers and names only. */
export function ageingWeekNews(r: AgeingWeekCount): string {
  const rate = r.rate === null ? "none offered" : `repetition ${r.rate.toFixed(2)}${r.rate > AGEING_REPEAT_ALARM ? ` (repetition above ${AGEING_REPEAT_ALARM})` : ""}`;
  return `Ageing: the week from ${r.week}${r.written ? "" : " (counted already)"}: ${r.heavier} heavier, ${r.quieter} quieter, ` +
    `${r.offered} offered unprompted, ${r.repeated} again, ${r.boosted} by weight, ${rate}; ${r.pruned} old offers pruned`;
}
