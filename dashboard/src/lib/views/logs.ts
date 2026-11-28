/**
 * The Lab's "Logs" tab (GET /api/admin/pride/mind/<slug>/logs): the tool calls a mind made (names and results
 * only: what was said is never kept) and the nightly ticks with their passes. The filters are the ones the
 * server offers; a page asks only for those.
 *
 * Pure (tests/dashboard-logs.test.ts).
 */

import { count, list, record, text, textOrNull } from "../normalize";
import { normalizeTicks, type Tick } from "./ticks";

/** The filters the server knows (src/http/screens/logs.ts), used only when an older server did not list them. */
export const KNOWN_FILTERS = ["all", "writes", "reads", "rituals", "failed", "refused"] as const;

export type CallResult = "ok" | "refused" | "failed";
export type CallKind = "read" | "write" | "ritual";

export interface CallRow {
  id: number;
  at: string | null;
  tool: string;
  kind: CallKind;
  client: string | null;
  result: CallResult;
  reason: string | null;
  ms: number;
}

export interface CallsPage {
  today: number;
  week: number;
  failed_today: number;
  /** Calls the tool refused today: counted apart, never as failures. 0 from a server that does not send it. */
  refused_today: number;
  filter: string;
  filters: string[];
  page: number;
  size: number;
  total: number;
  pages: number;
  rows: CallRow[];
  note: string;
}

export interface TicksPage {
  every_minutes: number;
  next_expected: string | null;
  page: number;
  size: number;
  total: number;
  pages: number;
  rows: Tick[];
  note: string;
}

export interface LogsView {
  calls: CallsPage;
  ticks: TicksPage;
}

const RESULTS: readonly CallResult[] = ["ok", "refused", "failed"];
const KINDS: readonly CallKind[] = ["read", "write", "ritual"];

function callOf(v: unknown): CallRow | null {
  const r = record(v);
  const tool = text(r.tool);
  if (!tool) return null;
  return {
    id: count(r.id),
    at: textOrNull(r.at),
    tool,
    kind: (KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as CallKind) : "write",
    client: textOrNull(r.client),
    result: (RESULTS as readonly string[]).includes(r.result as string) ? (r.result as CallResult) : "ok",
    reason: textOrNull(r.reason),
    ms: count(r.ms),
  };
}

function paging(r: Record<string, unknown>, fallbackSize: number): { page: number; size: number; total: number; pages: number } {
  return {
    page: Math.max(1, count(r.page, 1)),
    size: Math.max(1, count(r.size, fallbackSize)),
    total: count(r.total),
    pages: Math.max(1, count(r.pages, 1)),
  };
}

export function normalizeLogs(v: unknown): LogsView {
  const l = record(v);
  const c = record(l.calls);
  const t = record(l.ticks);
  const filters = list(c.filters).filter((f): f is string => typeof f === "string" && f !== "");
  return {
    calls: {
      today: count(c.today),
      week: count(c.week),
      failed_today: count(c.failed_today),
      refused_today: count(c.refused_today),
      filter: text(c.filter, "all"),
      filters: filters.length ? filters : [...KNOWN_FILTERS],
      ...paging(c, 25),
      rows: list(c.rows).map(callOf).filter((r): r is CallRow => r !== null),
      note: text(c.note, "Tool names and results only. What a mind wrote stays in its memories and the database view."),
    },
    ticks: {
      every_minutes: count(t.every_minutes, 30),
      next_expected: textOrNull(t.next_expected),
      ...paging(t, 10),
      rows: normalizeTicks(t.rows),
      note: text(t.note),
    },
  };
}

// ── The query ───────────────────────────────────────────────────────────

export interface LogsAsk {
  filter: string;
  callsPage: number;
  ticksPage: number;
}

type Params = { get(name: string): string | null };

const wholePage = (v: string | null): number => (v !== null && /^\d{1,7}$/.test(v) && Number(v) >= 1 ? Number(v) : 1);

export function logsAskOf(params: Params): LogsAsk {
  return { filter: params.get("filter") || "all", callsPage: wholePage(params.get("calls_page")), ticksPage: wholePage(params.get("ticks_page")) };
}

/** The filter to use: the one asked for if the server offers it, else "all". */
export function chosenFilter(filter: string, offered: readonly string[]): string {
  return offered.includes(filter) ? filter : "all";
}

/** The query to send. Page 1 and the filter "all" are left out; a filter the server did not offer is dropped. */
export function buildLogsQuery(ask: LogsAsk, offered: readonly string[] = KNOWN_FILTERS): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const filter = chosenFilter(ask.filter, offered);
  if (filter !== "all") out.filter = filter;
  if (ask.callsPage > 1) out.calls_page = ask.callsPage;
  if (ask.ticksPage > 1) out.ticks_page = ask.ticksPage;
  return out;
}

/** The address parameters for a request; choosing a filter goes back to the first page of calls. */
export function logsParams(ask: LogsAsk): Record<string, string> {
  const out: Record<string, string> = {};
  if (ask.filter && ask.filter !== "all") out.filter = ask.filter;
  if (ask.callsPage > 1) out.calls_page = String(ask.callsPage);
  if (ask.ticksPage > 1) out.ticks_page = String(ask.ticksPage);
  return out;
}

export const withFilter = (ask: LogsAsk, filter: string): LogsAsk => ({ ...ask, filter, callsPage: 1 });

/** A filter's name on its chip. */
export const filterWords = (f: string): string => f;

// ── Words ───────────────────────────────────────────────────────────────

/** "ok", "ok · answered by words alone...", "refused · the tool refused the call...", "failed · 23505". */
export function resultWords(row: Pick<CallRow, "result" | "reason">): string {
  return row.reason ? `${row.result} · ${row.reason}` : row.result;
}

/** What colour class a result takes: ok quiet green, a refusal grey (the tool said no and told the mind why), a failure red. */
export const resultTone = (result: CallResult): "green" | "muted" | "red" => (result === "ok" ? "green" : result === "refused" ? "muted" : "red");

/** The chip beside the heading: "24 today · 312 in 7 days", the day's failures if there were any, and its refusals apart. */
export function callsSummary(c: Pick<CallsPage, "today" | "week" | "failed_today"> & Partial<Pick<CallsPage, "refused_today">>): string {
  const parts = [`${c.today} today`, `${c.week} in 7 days`];
  if (c.failed_today > 0) parts.push(`${c.failed_today} failed today`);
  if ((c.refused_today ?? 0) > 0) parts.push(`${c.refused_today} refused`);
  return parts.join(" · ");
}

/** "every 30 minutes", with the next one when it is known. */
export function scheduleWords(every: number, nextClock: string | null): string {
  const base = every === 1 ? "every minute" : `every ${every} minutes`;
  return nextClock ? `${base} · next at about ${nextClock}` : base;
}

// ── Which ticks are open ────────────────────────────────────────────────

/**
 * Which ticks show their passes. Until anyone chooses, the newest one is open; once a tick has been opened or
 * closed, only the ticks chosen are. `null` is "nobody has chosen yet".
 */
export type OpenTicks = ReadonlySet<string> | null;

export const isOpenTick = (open: OpenTicks, at: string, newestAt: string | null): boolean => (open === null ? at === newestAt : open.has(at));

export function toggleTick(open: OpenTicks, at: string, newestAt: string | null): ReadonlySet<string> {
  const next = new Set(open ?? (newestAt ? [newestAt] : []));
  if (next.has(at)) next.delete(at);
  else next.add(at);
  return next;
}
