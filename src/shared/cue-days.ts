/**
 * The cue's daily tally (docs/cue.md, "What is stored"; migration 0007).
 *
 * With the cue switch on, each cue call adds one to a count for the mind's local day: it gave lines, or it was silent for
 * one of four reasons. That is all that is kept. A row is a date and five integers: no memory id, no score, no time of
 * day, no session id, and never the message, its length or its words (the table has no column that could hold one).
 *
 * Counting is a separate small statement on the mind's own pool, started after the answer is decided and not waited for:
 * it cannot delay the reply, and it cannot fail the cue (any error is logged by its class alone, and the cue has already
 * answered). It does not run on the cue's one checked-out connection, which is released by then.
 *
 * Old rows are trimmed by the night's retention stage (pruneCueDays below, called from daemon/stages/forget.ts), whether or not the switch is still on.
 */

import { dbOf } from "../db";
import type { Env } from "../types";
import { errClass } from "./err-class";
import { localDay, mindTimeZone } from "./time";
import { CUE_HEALTH_LINE } from "../voice/health";
import type { CueOutcome } from "./cue";

/** Days of tally kept. Older rows are deleted at night. */
export const CUE_DAYS_KEEP = 400;

type Column = "cued" | "silent_short" | "silent_nothing" | "silent_timeout" | "silent_error";

/** The column a cue's outcome adds one to. "off" adds to none: an off cue is not counted. */
const COLUMN: Record<CueOutcome, Column | null> = {
  cued: "cued",
  "too-short": "silent_short",
  "nothing-passed": "silent_nothing",
  timeout: "silent_timeout",
  error: "silent_error",
  off: null,
};

/** Tallies started and not yet finished (tests wait on them; nothing else does). */
const pending = new Set<Promise<void>>();

/** Resolves when every tally started so far has finished, written or failed. For tests and orderly shutdown. */
export async function cueTalliesSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

/**
 * Add one to today's count for this outcome, in the mind's time zone. Returns at once: the statement runs on its own and is
 * never awaited by the cue. A failure is logged as its class (a SQLSTATE or "Error"), never with a message or a word.
 */
export function tallyCue(env: Env, outcome: CueOutcome, at: number = Date.now()): void {
  const column = COLUMN[outcome];
  if (!column) return;
  let work: Promise<void>;
  try {
    const day = localDay(new Date(at), mindTimeZone(env));
    // The column name comes from the fixed table above, never from the request.
    work = Promise.resolve(
      dbOf(env).exec(
        `INSERT INTO cue_days (day, ${column}) VALUES ($1::date, 1)
         ON CONFLICT (day) DO UPDATE SET ${column} = cue_days.${column} + 1`,
        [day],
      ),
    ).then(() => undefined, (e: unknown) => {
      console.error(`[cue] tally not kept (${errClass(e)})`);
    });
  } catch (e) {
    console.error(`[cue] tally not kept (${errClass(e)})`);
    return;
  }
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

export interface CueDay {
  /** The mind's local day, YYYY-MM-DD. */
  day: string;
  asked: number;
  cued: number;
  silent: { tooShort: number; nothingPassed: number; timeout: number; error: number };
}

/** The tally of the last `days` local days (today included), oldest first. Days with no cue have no row. */
export async function readCueDays(env: Env, days: number, at: number = Date.now()): Promise<CueDay[]> {
  const today = localDay(new Date(at), mindTimeZone(env));
  const rows = await dbOf(env).many<{ day: string; cued: number; silent_short: number; silent_nothing: number; silent_timeout: number; silent_error: number }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, cued, silent_short, silent_nothing, silent_timeout, silent_error
       FROM cue_days WHERE day > $1::date - $2::int AND day <= $1::date ORDER BY day`,
    [today, days],
  );
  return rows.map((r) => {
    const silent = { tooShort: Number(r.silent_short), nothingPassed: Number(r.silent_nothing), timeout: Number(r.silent_timeout), error: Number(r.silent_error) };
    return { day: r.day, asked: Number(r.cued) + silent.tooShort + silent.nothingPassed + silent.timeout + silent.error, cued: Number(r.cued), silent };
  });
}

/** Delete the rows older than CUE_DAYS_KEEP days. One small statement; returns how many went. */
export async function pruneCueDays(env: Env, at: number = Date.now()): Promise<number> {
  const today = localDay(new Date(at), mindTimeZone(env));
  const gone = await dbOf(env).many<{ day: string }>(
    `DELETE FROM cue_days WHERE day <= $1::date - $2::int RETURNING day`,
    [today, CUE_DAYS_KEEP],
  );
  return gone.length;
}

/** The cue's line for mind_health: the last seven local days, summed. The caller shows it only while the switch is on. */
export async function cueHealthLine(env: Env, at: number = Date.now()): Promise<string> {
  const days = await readCueDays(env, 7, at);
  const sum = { asked: 0, cued: 0, tooShort: 0, nothingPassed: 0, timeout: 0, error: 0 };
  for (const d of days) {
    sum.asked += d.asked;
    sum.cued += d.cued;
    sum.tooShort += d.silent.tooShort;
    sum.nothingPassed += d.silent.nothingPassed;
    sum.timeout += d.silent.timeout;
    sum.error += d.silent.error;
  }
  return CUE_HEALTH_LINE(sum);
}
