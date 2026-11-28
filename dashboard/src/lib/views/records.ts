/**
 * The Lab's "Database" tab (GET /api/admin/pride/mind/<slug>/records): a read-only browser over a mind's
 * tables. The server decides everything that may be seen: which tables, which columns, which can be sorted,
 * which states a table has. This file only reads what the server offered and builds a query from it, so the
 * page can never ask for a column or a state it was not shown. Nothing here edits a memory.
 *
 * Pure (tests/dashboard-records.test.ts).
 */

import { groupDigits } from "../format";
import { count, flag, list, record, text, textOrNull, type Obj } from "../normalize";
import { bytesLabel, whenLabel } from "./units";

/** The groups the server sorts tables into, in the order a person finds them. */
export const GROUP_ORDER = ["memory", "self", "feeling", "night", "records"] as const;

export const GROUP_WORDS: Record<string, string> = {
  memory: "memory",
  self: "self",
  feeling: "feeling",
  night: "night",
  records: "records",
};

export interface TableInfo {
  table: string;
  label: string;
  group: string;
  rows: number;
  states: string[];
  columns: string[];
}

export interface RecordsIndex {
  database: { name: string | null; bytes: number };
  limits: { max_size: number; default_size: number; max_offset: number };
  tables: TableInfo[];
}

export type ColumnType = "number" | "time" | "boolean" | "text";

export interface ColumnInfo {
  key: string;
  type: ColumnType;
  sortable: boolean;
  /** The server cuts this column's text for the list (a memory, an entry, a thread): it is the table's own words, not a small field. Absent for the rest. */
  long?: boolean;
}

export type Cell = string | number | boolean | null;

export interface RecordsPage {
  table: string;
  label: string;
  group: string;
  columns: ColumnInfo[];
  states: string[];
  state: string;
  sort: string;
  dir: "asc" | "desc";
  q: string | null;
  page: number;
  size: number;
  total: number;
  pages: number;
  long_text_cut_at: number;
  rows: Array<Record<string, Cell>>;
}

const stringsOf = (v: unknown): string[] => list(v).filter((s): s is string => typeof s === "string" && s !== "");

function tableOf(v: unknown): TableInfo | null {
  const t = record(v);
  const table = text(t.table);
  if (!table) return null;
  const states = stringsOf(t.states);
  return { table, label: text(t.label, table), group: text(t.group, "records"), rows: count(t.rows), states: states.length ? states : ["all"], columns: stringsOf(t.columns) };
}

/** GET .../records with no `table`: the list of tables and the size of the database. */
export function normalizeRecordsIndex(v: unknown): RecordsIndex {
  const r = record(v);
  const db = record(r.database);
  const lim = record(r.limits);
  return {
    database: { name: textOrNull(db.name), bytes: count(db.bytes) },
    limits: { max_size: count(lim.max_size, 100), default_size: count(lim.default_size, 25), max_offset: count(lim.max_offset, 1_000_000) },
    tables: list(r.tables).map(tableOf).filter((t): t is TableInfo => t !== null),
  };
}

const COLUMN_TYPES: readonly ColumnType[] = ["number", "time", "boolean", "text"];

function cellOf(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  // An object or a list is not a cell the server sends; showing it as text keeps the page standing.
  try {
    return JSON.stringify(v);
  } catch {
    return null;
  }
}

/** GET .../records?table=...: one page of one table. */
export function normalizeRecordsPage(v: unknown): RecordsPage {
  const r = record(v);
  const columns = list(r.columns)
    .map(record)
    .filter((c) => typeof c.key === "string" && c.key !== "")
    .map((c): ColumnInfo => ({
      key: c.key as string,
      type: (COLUMN_TYPES as readonly string[]).includes(c.type as string) ? (c.type as ColumnType) : "text",
      sortable: flag(c.sortable),
      ...(flag(c.long) ? { long: true } : null),
    }));
  const states = stringsOf(r.states);
  const size = Math.max(1, count(r.size, 25));
  const rows = list(r.rows).map((row) => {
    const o: Obj = record(row);
    const out: Record<string, Cell> = {};
    for (const c of columns) out[c.key] = cellOf(o[c.key]);
    return out;
  });
  return {
    table: text(r.table),
    label: text(r.label, text(r.table)),
    group: text(r.group, "records"),
    columns,
    states: states.length ? states : ["all"],
    state: text(r.state, "all"),
    sort: text(r.sort),
    dir: r.dir === "asc" ? "asc" : "desc",
    q: textOrNull(r.q),
    page: Math.max(1, count(r.page, 1)),
    size,
    total: count(r.total),
    pages: Math.max(1, count(r.pages, 1)),
    long_text_cut_at: count(r.long_text_cut_at, 1000),
    rows,
  };
}

// ── The query, from the lists the server gave ───────────────────────────

/** What a person asked for (the address holds it); nothing in it is trusted until `buildRecordsQuery` has checked it against the lists. */
export interface RecordsAsk {
  table: string | null;
  page: number;
  size: number | null;
  sort: string | null;
  dir: "asc" | "desc" | null;
  state: string | null;
  q: string;
}

export const MAX_Q = 100;

type Params = { get(name: string): string | null };

const wholeNumber = (v: string | null, min: number): number | null => {
  if (v === null || !/^\d{1,9}$/.test(v)) return null;
  const n = Number(v);
  return n >= min ? n : null;
};

/** An address's parameters as a request. Anything that is not a whole number or a known word is left out. */
export function askOf(params: Params): RecordsAsk {
  const dir = params.get("dir");
  return {
    table: params.get("table") || null,
    page: wholeNumber(params.get("page"), 1) ?? 1,
    size: wholeNumber(params.get("size"), 1),
    sort: params.get("sort") || null,
    dir: dir === "asc" || dir === "desc" ? dir : null,
    state: params.get("state") || null,
    q: (params.get("q") ?? "").trim().slice(0, MAX_Q),
  };
}

/** What the server has offered for the table being asked about; every field is optional until the table's own answer is in. */
export interface Offered {
  /** The table names the index listed. */
  tables: readonly string[];
  /** The state words for this table (from the index or the page). */
  states?: readonly string[];
  /** The table's columns as the index listed them: until the table's own page says which can be sorted, a sort may name any of these (the server refuses one it will not do). */
  columns?: readonly string[];
  /** The columns that may be sorted, once the table's page has said. */
  sortable?: readonly string[];
  limits?: { max_size: number; max_offset: number };
}

/**
 * The query to send, kept to what was offered: a table the index did not list is dropped (and so is everything
 * after it), a state or a sort that is not on the lists is dropped, a size is held to the server's limit, and
 * a page is a whole number from 1 that stays within the deepest row the server will reach.
 */
export function buildRecordsQuery(ask: RecordsAsk, offered: Offered): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!ask.table || !offered.tables.includes(ask.table)) return out;
  out.table = ask.table;
  const maxSize = offered.limits?.max_size ?? 100;
  const size = ask.size === null ? null : Math.min(maxSize, Math.max(1, Math.floor(ask.size)));
  const pageSize = size ?? 25;
  const maxOffset = offered.limits?.max_offset ?? 1_000_000;
  const page = Math.min(Math.max(1, Math.floor(ask.page) || 1), Math.floor(maxOffset / pageSize) + 1);
  if (page > 1) out.page = page;
  if (size !== null) out.size = size;
  if (ask.sort && (offered.sortable ?? offered.columns)?.includes(ask.sort)) {
    out.sort = ask.sort;
    if (ask.dir) out.dir = ask.dir;
  }
  if (ask.state && ask.state !== "all" && offered.states?.includes(ask.state)) out.state = ask.state;
  const q = ask.q.trim().slice(0, MAX_Q);
  if (q) out.q = q;
  return out;
}

/** The address parameters that hold a request (the same words the server uses), with the defaults left out. */
export function recordsParams(ask: RecordsAsk): Record<string, string> {
  const out: Record<string, string> = {};
  if (ask.table) out.table = ask.table;
  if (ask.page > 1) out.page = String(ask.page);
  if (ask.size !== null) out.size = String(ask.size);
  if (ask.sort) {
    out.sort = ask.sort;
    if (ask.dir) out.dir = ask.dir;
  }
  if (ask.state && ask.state !== "all") out.state = ask.state;
  if (ask.q.trim()) out.q = ask.q.trim();
  return out;
}

/**
 * A request that carries a sort the server refused (a bookmarked address naming a column that cannot be sorted) is
 * asked again without the sort, so the table opens in its own order and not on an error. Null when there is no sort to drop.
 */
export function withoutSort(ask: RecordsAsk): RecordsAsk | null {
  return ask.sort ? { ...ask, sort: null, dir: null } : null;
}

/** The table shown when none was asked for: observations (the memories) if offered, else the first table. */
export function defaultTable(tables: readonly TableInfo[]): string | null {
  if (tables.some((t) => t.table === "observations")) return "observations";
  return tables[0]?.table ?? null;
}

/** The tables of each group, in the order the server gave them, groups in the order a person finds them (a group the server invented comes last). */
export function groupTables(tables: readonly TableInfo[]): Array<{ group: string; tables: TableInfo[] }> {
  const groups = new Map<string, TableInfo[]>();
  for (const t of tables) groups.set(t.group, [...(groups.get(t.group) ?? []), t]);
  const known = GROUP_ORDER.filter((g) => groups.has(g));
  const rest = [...groups.keys()].filter((g) => !(GROUP_ORDER as readonly string[]).includes(g));
  return [...known, ...rest].map((group) => ({ group, tables: groups.get(group)! }));
}

/** Clicking a column's head: the same column flips its direction; another starts text a to z and the rest newest or largest first. */
export function nextSort(current: { sort: string; dir: "asc" | "desc" }, column: ColumnInfo): { sort: string; dir: "asc" | "desc" } {
  if (!column.sortable) return current;
  if (current.sort === column.key) return { sort: column.key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { sort: column.key, dir: column.type === "text" ? "asc" : "desc" };
}

/** The `aria-sort` of a column's head. */
export function ariaSort(page: Pick<RecordsPage, "sort" | "dir">, column: ColumnInfo): "ascending" | "descending" | "none" {
  if (page.sort !== column.key) return "none";
  return page.dir === "asc" ? "ascending" : "descending";
}

// ── Words ───────────────────────────────────────────────────────────────

/** "1–7 of 1,284"; "none" for an empty table. */
export function rangeLabel(page: Pick<RecordsPage, "page" | "size" | "total" | "rows">): string {
  if (page.total === 0 || page.rows.length === 0) return page.total === 0 ? "no rows" : `no rows on page ${page.page}`;
  const from = (page.page - 1) * page.size + 1;
  return `${groupDigits(from)}–${groupDigits(from + page.rows.length - 1)} of ${groupDigits(page.total)}`;
}

/** "sorted by added, newest first" for a time column, "sorted by name, a to z" for text, "smallest first" for numbers. */
export function sortWords(page: Pick<RecordsPage, "sort" | "dir" | "columns">): string {
  const column = page.columns.find((c) => c.key === page.sort);
  const key = page.sort.replace(/_/g, " ");
  if (!column) return key ? `sorted by ${key}` : "";
  const asc = page.dir === "asc";
  const order = column.type === "time" ? (asc ? "oldest first" : "newest first")
    : column.type === "number" ? (asc ? "smallest first" : "largest first")
    : column.type === "boolean" ? (asc ? "no before yes" : "yes before no")
    : asc ? "a to z" : "z to a";
  return `sorted by ${key}, ${order}`;
}

/** The label of a table in the tree: "observations 1,284". */
export const rowsLabel = (n: number): string => groupDigits(n);

export const databaseLabel = (index: RecordsIndex): string => `${index.database.name ?? "database"} · ${bytesLabel(index.database.bytes)}`;

/** How a state is worded as a chip: the tone follows the word, so "live" is quiet blue and "superseded" or "archived" step back. */
export function stateTone(state: string): "blue" | "amber" | "plain" | "red" {
  switch (state) {
    case "live": case "active": case "kept": case "confirmed": case "open": case "enabled": case "ok": return "blue";
    case "superseded": case "pending": case "proposed": case "contested": return "amber";
    case "failed": case "declined": return "red";
    default: return "plain";
  }
}

/** A column's name as a heading or a label: its key with the underscores turned into spaces ("known_as" is "known as"). */
export const columnLabel = (key: string): string => key.replace(/_/g, " ");

/** Whether a column holds a number that is an identifier (shown as it is, never with a thousands comma). */
const isIdentifier = (key: string): boolean => /(^|_)id$/.test(key);

export interface CellView {
  /** What to show. */
  text: string;
  /** How to show it. */
  kind: "empty" | "plain" | "mono" | "state" | "long";
  /** A long text was cut by the server at this many characters. */
  cut: boolean;
}

/**
 * A cell as text. Null is a dash, a time is today, yesterday or a date in the mind's zone, a boolean is yes or no,
 * a number is grouped (an id is not), and a text the server cut at its limit says so. A cell is text: it is never
 * put on the page as markup.
 */
export function cellView(value: Cell, column: ColumnInfo, nowMs: number, timeZone: string | undefined, cutAt: number): CellView {
  if (value === null) return { text: "—", kind: "empty", cut: false };
  if (column.type === "boolean" || typeof value === "boolean") return { text: value ? "yes" : "no", kind: "mono", cut: false };
  if (column.type === "time" && typeof value === "string") return { text: whenLabel(value, nowMs, timeZone), kind: "mono", cut: false };
  if (typeof value === "number") {
    const shown = isIdentifier(column.key) || !Number.isInteger(value) ? String(Math.round(value * 1000) / 1000) : groupDigits(value);
    return { text: shown, kind: "mono", cut: false };
  }
  if (column.key === "state") return { text: value, kind: "state", cut: false };
  const cut = cutAt > 0 && [...value].length >= cutAt;
  return { text: value, kind: value.length > 80 ? "long" : "plain", cut };
}
