/**
 * handleGrowthRead: growth_read (phase 7 n5; docs/phase7/plan.md section 4
 * N5, the read side). How the mind has changed, as counts and nothing else:
 * no prose, no model, no words of any row.
 *
 *   changes_kept          self_changes by kind, not retracted ("no_kind"
 *                         for a change kept with none)
 *   predictions_resolved  claims held, failed and withdrawn, and how many of
 *                         them kept a lesson (0046)
 *   links_made            links the mind made itself, by kind ("rests_on"
 *                         for one with none): the links the v2 readers show
 *                         as "Linked by you" (lineage.ts OWN_LINK). Not a
 *                         tend pair, a gist or a link the daemon proposed,
 *                         which the readers say apart (answers 35 and 36);
 *                         whether they count here is not asked yet. Never a
 *                         shadow row. kept_despite (0053) is listed only for
 *                         a mind that has made one, ever (standing or
 *                         retracted; 0 when since or a retraction leaves
 *                         none to count), so a mind that never has reads the
 *                         counts it read before
 *   landing_answers       answers to landing questions, by choice (0047)
 *
 * since (YYYY-MM-DD, the mind's own day) counts from that day: a change by
 * when it was recorded, a claim by when it was resolved, a link by when it
 * was made, an answer by when it was given. Every kind and choice is
 * listed, 0 included, so the shape is the same every time.
 *
 * Listed and answered only for a mind with landing_question
 * on (mcp/surface.ts, landingTools); this module answers whoever calls
 * it, so the surface decides. Read-only.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { mindTimeZone } from "../../shared/time";
import { OWN_LINK } from "../../memory/lineage";
import { LINK_KINDS, LANDING_CHOICES, KEPT_DESPITE, SELF_CHANGE_KINDS } from "../../shared/constants";
import { GROWTH_READ_DESCRIPTION, GROWTH_BAD_SINCE, GROWTH_READ_PARAMS } from "../../voice/growth";
import { dbOf } from "../../db";
import { CALENDAR_PRECISIONS } from "../../memory/when";

// growth_read's part names and the names of the
// counts with no kind of their own. Every value under them is a number.
export const GROWTH_KEYS = {
  changes: "changes_kept",
  noKind: "no_kind",
  predictions: "predictions_resolved",
  withLesson: "with_a_lesson",
  links: "links_made",
  restsOn: "rests_on",
  answers: "landing_answers",
} as const;

/** growth_read's definition, listed only for a mind with landing_question on (mcp/surface.ts, landingTools). */
export const GROWTH_READ_TOOL: MCPToolDefinition = {
  name: "growth_read",
  description: GROWTH_READ_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      since: { type: "string", description: GROWTH_READ_PARAMS.since },
    },
    required: [],
  },
};

export interface Growth {
  since: string | null;
  [part: string]: Record<string, number> | string | null;
}

type Row = Record<string, unknown>;

/** A YYYY-MM-DD that is a day on the calendar, and one Postgres can read (year 1 on). */
function isDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < "0001-01-01") return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

async function counted(env: Env, sql: string, binds: unknown[]): Promise<Row[]> {
  return dbOf(env).many(sql, binds);
}

/** Every key at 0, then the counts found ('' is `none`). */
function tally(keys: readonly string[], none: string | null, rows: Row[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = 0;
  if (none) out[none] = 0;
  for (const r of rows) {
    const k = r.k === "" || r.k == null ? none : String(r.k);
    if (k !== null && k in out) out[k] += Number(r.n) || 0;
  }
  return out;
}

/** The counts, from `since` (the mind's own day) or over all time. */
export async function readGrowth(env: Env, since: string | null): Promise<Growth> {
  const tz = mindTimeZone(env);
  // The window, on a column: its day in the mind's zone, from since on.
  const win = (col: string) => (since ? `AND (${col} AT TIME ZONE $1)::date >= $2::date` : "");
  const binds = since ? [tz, since] : [];
  const out: Growth = { since };

  // A beginning or a move is counted by when it happened, not when it was marked: a mind filling in the models it lived
  // on long ago has not grown this week by that (writes audit #8). Every other change by when it was kept, as before.
  // A day, a month or a year they gave is a calendar date kept at midnight UTC (memory/when.ts calendarDateOf): its day
  // is read in UTC, never moved by their zone.
  const changeDay = `CASE
      WHEN kind IN ('began', 'moved') AND changed_at IS NOT NULL AND changed_precision IN (${CALENDAR_PRECISIONS.map((p) => `'${p}'`).join(", ")})
        THEN (changed_at AT TIME ZONE 'UTC')::date
      WHEN kind IN ('began', 'moved') AND changed_at IS NOT NULL THEN (changed_at AT TIME ZONE $1)::date
      ELSE (recorded_at AT TIME ZONE $1)::date END`;
  const changes = await counted(env, `
    SELECT COALESCE(kind, '') AS k, COUNT(*) AS n FROM self_changes
    WHERE retracted_at IS NULL ${since ? `AND ${changeDay} >= $2::date` : ""}
    GROUP BY 1
  `, binds);
  out[GROWTH_KEYS.changes] = tally(SELF_CHANGE_KINDS, GROWTH_KEYS.noKind, changes);

  const resolved = await counted(env, `
    SELECT status AS k, COUNT(*) AS n FROM predictions
    WHERE status IN ('held', 'failed', 'withdrawn') ${win("resolved_at")}
    GROUP BY 1
  `, binds);
  const part = tally(["held", "failed", "withdrawn"], null, resolved);
  const lessons = await counted(env, `
    SELECT COUNT(*) AS n FROM predictions
    WHERE status IN ('held', 'failed', 'withdrawn') AND lesson IS NOT NULL ${win("resolved_at")}
  `, binds);
  part[GROWTH_KEYS.withLesson] = Number(lessons[0]?.n ?? 0);
  out[GROWTH_KEYS.predictions] = part;

  const links = await counted(env, `
    SELECT COALESCE(l.kind, '') AS k, COUNT(*) AS n FROM memory_links l
    WHERE ${OWN_LINK("l")} ${win("l.created_at")}
    GROUP BY 1
  `, binds);
  // kept_despite only for a mind that has made one, ever (standing or retracted, in the window or not),
  // so the shape is the same from then on, and a mind that never has reads the shape it read.
  const kept = await counted(env, `
    SELECT 1 AS k FROM memory_links l
    WHERE l.kind = $1 AND NOT l.shadow AND l.written_by = 'self' AND l.known_as = 'lived'
    LIMIT 1
  `, [KEPT_DESPITE]);
  const kinds = kept.length ? LINK_KINDS : LINK_KINDS.filter((k) => k !== KEPT_DESPITE);
  out[GROWTH_KEYS.links] = tally(kinds, GROWTH_KEYS.restsOn, links);

  const answers = await counted(env, `
    SELECT choice AS k, COUNT(*) AS n FROM landing_questions
    WHERE choice IS NOT NULL ${win("answered_at")}
    GROUP BY 1
  `, binds);
  out[GROWTH_KEYS.answers] = tally(LANDING_CHOICES, null, answers);

  return out;
}

export async function handleGrowthRead(env: Env, params: Record<string, unknown>): Promise<string> {
  const raw = params.since;
  let since: string | null = null;
  if (raw !== undefined && raw !== null && raw !== "") {
    since = typeof raw === "string" ? raw.trim() : String(raw);
    if (!isDay(since)) return GROWTH_BAD_SINCE(since);
  }
  return JSON.stringify(await readGrowth(env, since), null, 2);
}
