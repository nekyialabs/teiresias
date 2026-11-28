/**
 * Thread areas (sleep wave, 0058).
 *
 * A mind that carries many threads can sort them into areas of its own
 * naming (thread_areas, nested through parent_id, ordered by position), and
 * a thread can carry a title, who it waits on and until when, and the day it
 * should come back. People are tags (thread_entities, role 'tagged'), not
 * areas. All of it sits behind the thread_areas switch, off for every mind
 * until it chooses; nothing in this file runs for a mind with it off.
 *
 * This file holds the areas themselves, the filing of a thread into one (a
 * versioned change, so it can be undone), and the small readers/formatters
 * ground and active_open share. Amend and merge are in threads.ts.
 */

import type { Env } from "../types";
import { readMindFlag } from "../shared/mind-settings";
import { THREAD_PRIORITY_DECAY_DAYS, THREAD_TITLE_MAX, AREA_NAME_MAX, THREAD_PRIORITIES } from "../shared/constants";
import type { ThreadDb } from "../shared/thread-entities";
import { snapshotThreadVersion } from "./thread-history";
import { withTx } from "./tx";
import { DAY, dMon } from "../shared/text";
import {
  AREA_MISSING, AREA_AMBIGUOUS, AREA_EXISTS, AREA_CYCLE, THREAD_FIELD_WAITING, AREA_NEEDS_NAME, AREA_NAME_TOO_LONG,
  THREAD_RESURFACE_DUE, THREAD_RESURFACE_BACK,
} from "../voice/threads";
import { dbOf } from "../db";

export interface AreaRow {
  id: number;
  name: string;
  parent_id: number | null;
  position: number;
}

/** Whether this mind has thread_areas on. A failed read is off. */
export async function threadAreasOn(env: Env): Promise<boolean> {
  return readMindFlag(env, "thread_areas");
}

/** A calendar day as YYYY-MM-DD, or null if it is not one. */
export function parseDay(raw: string): string | null {
  const m = DAY.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * A DATE column as YYYY-MM-DD. The driver hands a DATE back as a Date at local midnight, so it is read with local
 * parts; text keeps its first ten characters; null is "".
 */
export function dayText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) {
    return Number.isFinite(v.getTime()) ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : "";
  }
  return String(v).slice(0, 10);
}

// ---------------------------------------------------------------------------
// Areas
// ---------------------------------------------------------------------------

export async function listAreas(db: ThreadDb): Promise<AreaRow[]> {
  const rows = await db.many(`SELECT id, name, parent_id, position FROM thread_areas ORDER BY position, lower(name), id`);
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    parent_id: r.parent_id == null ? null : Number(r.parent_id),
    position: Number(r.position ?? 0),
  }));
}

export type AreaLookup =
  | { ok: true; area: AreaRow }
  | { ok: false; reason: "missing" }
  | { ok: false; reason: "ambiguous"; matches: AreaRow[] };

/** An area by id (digits) or by name (apart from case and surrounding space). The same name under two parents is ambiguous: say the id. */
export async function findArea(db: ThreadDb, ref: string): Promise<AreaLookup> {
  const text = ref.trim();
  if (!text) return { ok: false, reason: "missing" };
  const all = await listAreas(db);
  if (/^\d+$/.test(text)) {
    const byId = all.find((a) => a.id === Number(text));
    if (byId) return { ok: true, area: byId };
  }
  const named = all.filter((a) => a.name.trim().toLowerCase() === text.toLowerCase());
  if (named.length === 1) return { ok: true, area: named[0] };
  if (named.length > 1) return { ok: false, reason: "ambiguous", matches: named };
  return { ok: false, reason: "missing" };
}

/** "Parent / Child" for an area, root first. */
export function areaPath(area: AreaRow, all: AreaRow[]): string {
  const names: string[] = [];
  const seen = new Set<number>();
  let at: AreaRow | undefined = area;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    names.unshift(at.name);
    const up: number | null = at.parent_id;
    at = up == null ? undefined : all.find((a) => a.id === up);
  }
  return names.join(" / ");
}

/** Is `maybe` the area `root` or somewhere under it? */
export function isWithin(maybe: number, root: number, all: AreaRow[]): boolean {
  const seen = new Set<number>();
  let at: number | null = maybe;
  while (at != null && !seen.has(at)) {
    if (at === root) return true;
    seen.add(at);
    const here: number = at;
    at = all.find((a) => a.id === here)?.parent_id ?? null;
  }
  return false;
}

export type AreaWrite = { ok: true; area: AreaRow } | { ok: false; message: string };

const tidyName = (s: string): string => s.replace(/\s+/g, " ").trim();

function nameProblem(name: string): string | null {
  if (!name) return AREA_NEEDS_NAME;
  if (name.length > AREA_NAME_MAX) return AREA_NAME_TOO_LONG(name.length);
  return null;
}

/** The area `ref` names, or the refusal. */
export async function areaOrRefusal(db: ThreadDb, ref: string): Promise<AreaWrite> {
  const found = await findArea(db, ref);
  if (found.ok) return { ok: true, area: found.area };
  return { ok: false, message: found.reason === "ambiguous" ? AREA_AMBIGUOUS(ref, found.matches) : AREA_MISSING(ref) };
}

/** Make an area (top level, or under `parent`). It goes last among its siblings. */
export async function createArea(env: Env, input: { name: string; parent?: string | null; writtenBy: string }): Promise<AreaWrite> {
  const name = tidyName(input.name);
  const bad = nameProblem(name);
  if (bad) return { ok: false, message: bad };
  let parentId: number | null = null;
  if (input.parent && input.parent.trim()) {
    const parent = await areaOrRefusal(dbOf(env), input.parent);
    if (!parent.ok) return parent;
    parentId = parent.area.id;
  }
  const clash = await dbOf(env).one(`SELECT id FROM thread_areas WHERE COALESCE(parent_id, 0) = $1 AND lower(name) = lower($2)`, [parentId ?? 0, name]);
  if (clash) return { ok: false, message: AREA_EXISTS(name) };
  const last = await dbOf(env).one(`SELECT COALESCE(MAX(position), -1) AS p FROM thread_areas WHERE COALESCE(parent_id, 0) = $1`, [parentId ?? 0]);
  const position = Number(last?.p ?? -1) + 1;
  const done = await dbOf(env).one<{ id: number }>(`INSERT INTO thread_areas (name, parent_id, position, written_by) VALUES ($1, $2, $3, $4) RETURNING id`, [name, parentId, position, input.writtenBy]);
  return { ok: true, area: { id: Number(done?.id ?? 0), name, parent_id: parentId, position } };
}

export async function renameArea(env: Env, ref: string, newName: string): Promise<AreaWrite & { previous?: string }> {
  const found = await areaOrRefusal(dbOf(env), ref);
  if (!found.ok) return found;
  const name = tidyName(newName);
  const bad = nameProblem(name);
  if (bad) return { ok: false, message: bad };
  const clash = await dbOf(env).one(`SELECT id FROM thread_areas WHERE COALESCE(parent_id, 0) = $1 AND lower(name) = lower($2) AND id <> $3`, [found.area.parent_id ?? 0, name, found.area.id]);
  if (clash) return { ok: false, message: AREA_EXISTS(name) };
  await dbOf(env).exec(`UPDATE thread_areas SET name = $1 WHERE id = $2`, [name, found.area.id]);
  return { ok: true, area: { ...found.area, name }, previous: found.area.name };
}

/** Move an area under another, or to the top level when `parent` is empty. */
export async function nestArea(env: Env, ref: string, parent: string | null): Promise<AreaWrite & { parent?: AreaRow }> {
  const found = await areaOrRefusal(dbOf(env), ref);
  if (!found.ok) return found;
  let parentArea: AreaRow | null = null;
  if (parent && parent.trim()) {
    const p = await areaOrRefusal(dbOf(env), parent);
    if (!p.ok) return p;
    parentArea = p.area;
    const all = await listAreas(dbOf(env));
    if (isWithin(parentArea.id, found.area.id, all)) return { ok: false, message: AREA_CYCLE(found.area.name, parentArea.name) };
  }
  const newParent = parentArea?.id ?? null;
  const clash = await dbOf(env).one(`SELECT id FROM thread_areas WHERE COALESCE(parent_id, 0) = $1 AND lower(name) = lower($2) AND id <> $3`, [newParent ?? 0, found.area.name, found.area.id]);
  if (clash) return { ok: false, message: AREA_EXISTS(found.area.name) };
  const last = await dbOf(env).one(`SELECT COALESCE(MAX(position), -1) AS p FROM thread_areas WHERE COALESCE(parent_id, 0) = $1`, [newParent ?? 0]);
  await dbOf(env).exec(`UPDATE thread_areas SET parent_id = $1, position = $2 WHERE id = $3`, [newParent, Number(last?.p ?? -1) + 1, found.area.id]);
  return { ok: true, area: { ...found.area, parent_id: newParent }, parent: parentArea ?? undefined };
}

// ---------------------------------------------------------------------------
// Filing a thread into an area
// ---------------------------------------------------------------------------

export type FileResult =
  | { ok: true; filed: boolean }
  | { ok: false; reason: "missing" | "resolved" };

/**
 * File a thread under an area (null: take it out of any). The earlier version
 * is written first, in the same transaction. Filing is administrative: it
 * does not move updated_at or priority_set_at unless `touch` (so filing an old
 * thread does not make it look freshly handled). `onlyIfUnfiled` files a
 * thread that has no area and leaves one that has; it answers filed: false.
 */
export async function fileThread(
  env: Env,
  input: { threadId: string; areaId: number | null; editedBy: string; note?: string | null; touch?: boolean; onlyIfUnfiled?: boolean }
): Promise<FileResult> {
  return withTx(env, async (tx): Promise<FileResult> => {
    const row = await tx.one(`SELECT status, area_id FROM threads WHERE id = $1 FOR UPDATE`, [input.threadId]);
    if (!row) return { ok: false, reason: "missing" };
    if (row.status !== "active") return { ok: false, reason: "resolved" };
    if (input.onlyIfUnfiled && row.area_id != null) return { ok: true, filed: false };
    await snapshotThreadVersion(tx, input.threadId, input.editedBy, input.note);
    await tx.exec(`UPDATE threads SET area_id = $1${input.touch ? ", updated_at = NOW(), priority_set_at = NOW()" : ""} WHERE id = $2`, [input.areaId, input.threadId]);
    return { ok: true, filed: true };
  });
}

// ---------------------------------------------------------------------------
// What a thread carries, said back (active_open, ground)
// ---------------------------------------------------------------------------

export { THREAD_TITLE_MAX };
export const THREAD_FIELD_RESURFACE = (day: string, due: boolean): string => (due ? THREAD_RESURFACE_DUE(dMon(day)) : THREAD_RESURFACE_BACK(dMon(day)));

/** "waiting on {who}{, until D MON}" for a thread row, or null when it waits on no one. */
export function waitingLine(t: Record<string, unknown>): string | null {
  const who = typeof t.waiting_on === "string" ? t.waiting_on.trim() : "";
  if (!who) return null;
  return THREAD_FIELD_WAITING(who, dayText(t.waiting_until) || null);
}

/** Has the thread's resurface day come (today or earlier)? `today` is YYYY-MM-DD, `resurface_at` the same text. */
export function isDue(t: Record<string, unknown>, today: string): boolean {
  const day = dayText(t.resurface_at);
  return day !== "" && day <= today;
}

// ---------------------------------------------------------------------------
// The order of priorities, one for every reader (fix plan PR 10)
// ---------------------------------------------------------------------------

/**
 * Where a priority sorts, most pressing first: critical 1, urgent 2, high 3, medium 4, low 5. A missing priority is medium
 * (as effectivePriority reads it); anything else unknown sorts last. Ground once sorted urgent and critical with low, and gave
 * them low's marker (audits 4#3, 7#8): every order and marker now comes from here.
 */
export function priorityRank(priority: string | null | undefined): number {
  const p = priority ?? "medium";
  const at = THREAD_PRIORITIES.indexOf(p);
  return at < 0 ? THREAD_PRIORITIES.length + 1 : THREAD_PRIORITIES.length - at;
}

/** The same order in SQL, over the column `col` (a thread's stored priority). */
export function priorityOrderSql(col = "priority"): string {
  const whens = [...THREAD_PRIORITIES].reverse().map((p, i) => `WHEN '${p}' THEN ${i + 1}`).join(" ");
  return `CASE COALESCE(${col}, 'medium') ${whens} ELSE ${THREAD_PRIORITIES.length + 1} END`;
}

/**
 * The order of the priority SHOWN under thread_areas, in SQL: a high thread untouched for THREAD_PRIORITY_DECAY_DAYS sorts as
 * medium, as effectivePriority shows it. `t` is the threads alias ("" for none).
 */
export function effectivePriorityOrderSql(t = ""): string {
  const c = (name: string) => (t ? `${t}.${name}` : name);
  return `CASE WHEN ${c("priority")} = 'high' AND GREATEST(${c("updated_at")}, ${c("priority_set_at")}) < now() - interval '${THREAD_PRIORITY_DECAY_DAYS} days'
    THEN ${priorityRank("medium")} ELSE ${priorityOrderSql(c("priority"))} END`;
}

/** A priority that gets ground's "→" marker: high and above. */
export function isPressing(priority: string | null | undefined): boolean {
  return priorityRank(priority) <= priorityRank("high");
}

// ---------------------------------------------------------------------------
// Priority decay, display only (D12)
// ---------------------------------------------------------------------------

/** What effectiveThreadPriority reads of a thread row. */
export interface ThreadPriorityRow {
  priority: string | null;
  updated_at?: Date | string | null;
  priority_set_at?: Date | string | null;
}

const toMs = (v: Date | string | null | undefined): number => (v == null ? NaN : new Date(v).getTime());

/**
 * The priority a thread is SHOWN with: a high thread whose
 * GREATEST(updated_at, priority_set_at) is more than THREAD_PRIORITY_DECAY_DAYS
 * old reads as medium, with decayedFromDays set to the whole days untouched;
 * urgent and critical never decay, and neither do medium or low (nothing lower
 * to fall to). With no date to go by, nothing decays. The stored value is never
 * rewritten; saying the priority again, appending or amending renews it.
 */
export function effectivePriority(row: ThreadPriorityRow, now: Date): { priority: string; decayedFromDays: number | null } {
  const stored = row.priority ?? "medium";
  if (stored !== "high") return { priority: stored, decayedFromDays: null };
  const touched = [toMs(row.updated_at), toMs(row.priority_set_at)].filter(Number.isFinite);
  if (!touched.length) return { priority: stored, decayedFromDays: null };
  const days = (now.getTime() - Math.max(...touched)) / 86_400_000;
  if (days > THREAD_PRIORITY_DECAY_DAYS) return { priority: "medium", decayedFromDays: Math.floor(days) };
  return { priority: stored, decayedFromDays: null };
}
