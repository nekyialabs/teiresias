/**
 * The reading card's rules (Lab, Database: a row opened to be read), with no DOM in them. A row is opened from a
 * page the server sent, so everything here is chosen from what that page says and nothing is added to it:
 *
 *   - which column is the row's own text (the first column the server flagged `long`: a memory, an entry, a thread);
 *     a table with no such column has no main text and is read as labelled details only;
 *   - the other columns as labelled details, in the server's order, each formatted as the table formats it;
 *   - which row comes before and after, within the page that is open (the card never asks the server for another page);
 *   - the words in the card's header.
 *
 * Nothing here edits a row, and nothing in it is ever put on the page as markup.
 *
 * Pure (tests/dashboard-reading.test.ts).
 */

import { groupDigits } from "../format";
import { cellView, columnLabel, type Cell, type CellView, type ColumnInfo, type RecordsPage } from "./records";

/** The column whose text is the row's main text: the first text column the server flagged as long. Null when it flagged none. */
export function mainTextColumn(columns: readonly ColumnInfo[]): ColumnInfo | null {
  return columns.find((c) => c.long === true && c.type === "text") ?? null;
}

/** The row's main text, if it has any: a non-empty string in the main column. Null for a table with no main column or a row whose text is empty. */
export function mainText(columns: readonly ColumnInfo[], row: Record<string, Cell>): { column: ColumnInfo; text: string } | null {
  const column = mainTextColumn(columns);
  if (!column) return null;
  const value = row[column.key];
  if (typeof value !== "string" || value.trim() === "") return null;
  return { column, text: value };
}

export interface Detail {
  key: string;
  /** The column's name as a person reads it. */
  label: string;
  column: ColumnInfo;
  /** The value, formatted as the table formats it. */
  view: CellView;
}

/**
 * Every column the server sent except the main text's, in the server's order, as a label and a formatted value. An empty
 * value stays in the list as a dash: what is empty is part of what the row is. A text the server cut says so.
 */
export function buildDetails(columns: readonly ColumnInfo[], row: Record<string, Cell>, nowMs: number, timeZone: string | undefined, cutAt: number): Detail[] {
  const main = mainTextColumn(columns);
  return columns
    .filter((c) => c !== main)
    .map((column) => ({ key: column.key, label: columnLabel(column.key), column, view: cellView(row[column.key] ?? null, column, nowMs, timeZone, cutAt) }));
}

/** Whether the main text was cut by the server (its length reached the cut-off), so the card can say the database holds more. */
export function mainTextCut(text: string, cutAt: number): boolean {
  return cutAt > 0 && Array.from(text).length >= cutAt;
}

/** The row's state word for the header chip: its `state` column, else its `status` column (a thread is active or resolved), else none. */
export function rowState(columns: readonly ColumnInfo[], row: Record<string, Cell>): string | null {
  for (const key of ["state", "status"]) {
    if (!columns.some((c) => c.key === key && c.type === "text")) continue;
    const v = row[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return null;
}

/** The row's number as the header says it: the `id` column as it is (never with a thousands comma), else its place on the page. */
export function rowName(columns: readonly ColumnInfo[], row: Record<string, Cell>, index: number): string {
  if (columns.some((c) => c.key === "id")) {
    const id = row.id;
    if ((typeof id === "number" && Number.isFinite(id)) || (typeof id === "string" && id !== "")) return `#${id}`;
  }
  return `row ${index + 1} on this page`;
}

// ── Moving between the rows of the page ─────────────────────────────────

/** The row after a step of `delta` from `index`, or null at the edge of the page (the card does not leave the page it was opened on). */
export function stepIndex(index: number, count: number, delta: -1 | 1): number | null {
  if (!Number.isInteger(index) || count <= 0 || index < 0 || index >= count) return null;
  const next = index + delta;
  return next < 0 || next >= count ? null : next;
}

/** The index to show: the one asked for if it is a row of this page, else null (the card closes rather than show nothing). */
export function clampIndex(index: number | null, count: number): number | null {
  if (index === null || !Number.isInteger(index) || index < 0 || index >= count) return null;
  return index;
}

/** "3 of 25 on this page", counting from the first row on the page. */
export function positionLabel(index: number, count: number): string {
  return `${groupDigits(index + 1)} of ${groupDigits(count)} on this page`;
}

/** Whether a key press moves between rows, and which way: the left and right arrows with no modifier. */
export function stepOfKey(key: string, modifiers: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean }): -1 | 1 | null {
  if (modifiers.ctrl || modifiers.meta || modifiers.alt || modifiers.shift) return null;
  if (key === "ArrowLeft") return -1;
  if (key === "ArrowRight") return 1;
  return null;
}

/** Whether a row is opened by this key (Enter or the space bar), as a button is. */
export const opensRow = (key: string): boolean => key === "Enter" || key === " " || key === "Spacebar";

/** The page header's words, e.g. "observations · #1284", for the dialog's name. */
export const cardTitle = (tableLabel: string, name: string): string => `${tableLabel} · ${name}`;

/** Whether the opened row still belongs to the page being shown: the card closes when the table, page or order beneath it changes. */
export function samePage(a: Pick<RecordsPage, "table" | "page" | "size" | "sort" | "dir" | "state" | "q">, b: Pick<RecordsPage, "table" | "page" | "size" | "sort" | "dir" | "state" | "q">): boolean {
  return a.table === b.table && a.page === b.page && a.size === b.size && a.sort === b.sort && a.dir === b.dir && a.state === b.state && a.q === b.q;
}
