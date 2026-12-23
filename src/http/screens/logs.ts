/**
 * Logs: what was called, and what the night did. Names and results only.
 *
 * A tool call is one tool_log row: the tool's name, whether it worked, how long it took, the class of
 * what went wrong (a SQLSTATE and constraint, "refused", "exception": never a message), and the
 * client program that called when it said. The arguments of a call and the words of its reply are
 * never stored, so they cannot be shown: what a mind wrote is in its memories and the Database view.
 *
 * A call's result is one of three: ok, refused (the tool answered that it would not, and the mind
 * was told why in its own reply) or failed (the tool threw). An "ok" can carry a note: the answer was
 * made by words alone because search by meaning was down, or one bookkeeping write behind it did
 * not land.
 */

import { dbOf, param } from "../../db";
import { CALL_FAILED_SQL, CALL_REFUSED_SQL, MAX_OFFSET, ScreenError, choiceParam, intParam, iso, num, type ScreenCtx } from "./common";
import { startOfToday } from "./lab";
import { nextTickAt, readTicks, TICK_EVERY_MINUTES } from "./night";

/** Tools that only read. A tool is listed here for what it is for; this is a label, not a measurement of one call. */
export const READ_TOOLS: readonly string[] = [
  "mind_search", "mind_health", "graph_look", "episode_recall", "compass_read", "spine_read", "spine_diff", "active_open", "drive_state", "growth_read",
];
/** The arrival tools: they hand the mind a landing, and each real one is kept in the landing log. */
export const RITUAL_TOOLS: readonly string[] = ["ritual_orient", "ritual_ground"];

export const FILTERS = ["all", "writes", "reads", "rituals", "failed", "refused"] as const;
type Filter = (typeof FILTERS)[number];

export const CALLS_MAX_SIZE = 100;
export const TICKS_MAX_SIZE = 50;

type Kind = "read" | "write" | "ritual";

function kindOf(tool: string): Kind {
  if (RITUAL_TOOLS.includes(tool)) return "ritual";
  return READ_TOOLS.includes(tool) ? "read" : "write";
}

/** What an err class says on an ok call, in words. Anything else is shown as the class it is. */
function okNote(err: string): string {
  if (err === "kept_home") return "answered by words alone: search by meaning is off for this mind (kept home)";
  if (err === "embed_unavailable") return "answered by words alone: search by meaning was not available";
  if (err.startsWith("co_surfacing:")) return "answered; one bookkeeping write behind it did not land";
  return err;
}

/** What a class in tool_log.err may look like (a SQLSTATE and constraint, "refused", "exception"): anything else is not passed on, whatever the database holds. */
const ERR_CLASS = /^[A-Za-z0-9_:.-]{1,128}$/;

function resultOf(ok: boolean, err: string | null): { result: "ok" | "refused" | "failed"; reason: string | null } {
  const safe = err !== null && ERR_CLASS.test(err) ? err : err === null ? null : "exception";
  if (ok) return { result: "ok", reason: safe ? okNote(safe) : null };
  if (safe === "refused") return { result: "refused", reason: "the tool refused the call; its reply to the mind says why" };
  if (safe === "not_kept") return { result: "failed", reason: "the write did not land; the tool's reply to the mind says so" };
  return { result: "failed", reason: safe ?? "failed" };
}

export async function logsView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const filter: Filter = choiceParam(ctx.url, "filter", FILTERS, "all");
  const callsSize = intParam(ctx.url, "calls_size", 25, 1, CALLS_MAX_SIZE);
  const callsPage = intParam(ctx.url, "calls_page", 1, 1, MAX_OFFSET);
  const ticksSize = intParam(ctx.url, "ticks_size", 10, 1, TICKS_MAX_SIZE);
  const ticksPage = intParam(ctx.url, "ticks_page", 1, 1, MAX_OFFSET);
  for (const [page, size] of [[callsPage, callsSize], [ticksPage, ticksSize]]) {
    if ((page - 1) * size > MAX_OFFSET) throw new ScreenError(400, `page is too far in: this view reaches no further than row ${MAX_OFFSET.toLocaleString("en-GB")}.`);
  }

  const today = await startOfToday(ctx);
  const week = new Date(ctx.now.getTime() - 7 * 86_400_000).toISOString();

  // Only the arrays a filter names are bound, so no placeholder is left unused.
  const filterValues: unknown[] = [];
  const where =
    filter === "reads" ? `tool = ANY(${param(filterValues, READ_TOOLS)}::text[])`
    : filter === "rituals" ? `tool = ANY(${param(filterValues, RITUAL_TOOLS)}::text[])`
    : filter === "writes" ? `NOT (tool = ANY(${param(filterValues, READ_TOOLS)}::text[])) AND NOT (tool = ANY(${param(filterValues, RITUAL_TOOLS)}::text[]))`
    : filter === "failed" ? CALL_FAILED_SQL
    : filter === "refused" ? CALL_REFUSED_SQL
    : `TRUE`;
  const pageValues = [...filterValues];
  const limit = param(pageValues, callsSize);
  const offset = param(pageValues, (callsPage - 1) * callsSize);

  const [totals, total, rows, ticks] = await Promise.all([
    db.one(
      `SELECT count(*) FILTER (WHERE at >= $1) AS today, count(*) FILTER (WHERE at >= $2) AS week,
              count(*) FILTER (WHERE at >= $1 AND ${CALL_FAILED_SQL}) AS failed_today,
              count(*) FILTER (WHERE at >= $1 AND ${CALL_REFUSED_SQL}) AS refused_today
       FROM tool_log`,
      [today, week],
    ),
    db.one<{ c: string }>(`SELECT count(*) AS c FROM tool_log WHERE ${where}`, filterValues),
    db.many(
      `SELECT id, at, tool, ok, duration_ms, err, client FROM tool_log WHERE ${where}
       ORDER BY at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`,
      pageValues,
    ),
    readTicks(ctx, ticksPage, ticksSize),
  ]);

  const callsTotal = num(total?.c);
  return {
    calls: {
      today: num(totals?.today), week: num(totals?.week), failed_today: num(totals?.failed_today), refused_today: num(totals?.refused_today),
      filter, filters: FILTERS, page: callsPage, size: callsSize, total: callsTotal, pages: Math.max(1, Math.ceil(callsTotal / callsSize)),
      rows: rows.map((r) => ({
        id: num(r.id), at: iso(r.at), tool: r.tool, kind: kindOf(String(r.tool)), client: (r.client as string | null) ?? null,
        ...resultOf(r.ok === true, (r.err as string | null) ?? null), ms: num(r.duration_ms),
      })),
      note: "Tool names and results only. What a mind wrote stays in its memories and the database view.",
    },
    ticks: {
      every_minutes: TICK_EVERY_MINUTES,
      next_expected: nextTickAt(ticks.ticks[0] ?? null),
      page: ticksPage, size: ticksSize, total: ticks.total, pages: Math.max(1, Math.ceil(ticks.total / ticksSize)),
      rows: ticks.ticks,
      note: "A pass that is switched off, or has nothing to do, leaves no row, so only passes that ran are listed.",
    },
  };
}
