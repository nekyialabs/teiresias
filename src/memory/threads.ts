/**
 * Threads through the write layer: the HTTP thread doors
 * (/api/active/threads), moved out of http/handlers/threads.ts in phase 3
 * step 4. active_carry and active_resolve (tools/active/thread.ts) keep
 * their own statements for now.
 *
 * Entity links and the carried vector are written after the row, as before.
 */

import type { Env } from "../types";
import { bestEffort, syncThreadVector } from "../shared/carried-vectors";
import { generateId } from "../shared/text";
import { houseDay, mindTimeZone } from "../shared/time";
import { populateThreadEntities, resolveEntityNames, setThreadTags, type ThreadDb } from "../shared/thread-entities";
import { THREAD_TITLE_MAX, THREAD_APPEND_LINE_MAX, THREAD_CONTENT_MAX, THREAD_PRIORITIES } from "../shared/constants";
import { readMindFlag } from "../shared/mind-settings";
import { dedupeCheck, reusingEmbedding, ThreadLooksLike } from "./thread-dedupe";
import { areaOrRefusal, parseDay } from "./thread-areas";
import { snapshotThreadVersion } from "./thread-history";
import { provenanceColumns, type WriteContext } from "./context";
import { dropLinksOf } from "./links";
import { deleteRecorded } from "./removals";
import { withTx, type Tx } from "./tx";
import { receiptedWrite, releaseReceipt, takeReceipt } from "./receipts";
import type { EmbedFn } from "../shared/observation-vector";
import {
  THREAD_NONE, THREAD_AMEND_NEEDS, THREAD_AMEND_RESOLVED, THREAD_MERGE_NEEDS, THREAD_MERGE_SELF,
  THREAD_MERGE_FROM_RESOLVED, THREAD_MERGE_INTO_RESOLVED, THREAD_MERGE_FULL, THREAD_RESOLVED_NOTE,
  THREAD_NOTHING_CHANGED, THREAD_TITLE_TOO_LONG, THREAD_NEEDS_WORDS, THREAD_TOO_LONG, THREAD_BAD_PRIORITY,
  THREAD_BAD_DAY, THREAD_PEOPLE_LIST, THREAD_UNKNOWN_PEOPLE, THREAD_MERGE_FROM, THREAD_MERGE_NOTES, THREAD_MERGE_NOTE,
  THREAD_MERGE_VERSION, THREAD_MERGED_INTO,
} from "../voice/threads";
import { dbOf, marks, param } from "../db";
import { purgeLandingsCiting } from "./landing-log";

export interface OpenThreadInput {
  content: string;
  threadType?: unknown;
  priority?: unknown;
  context?: string | null;
  /**
   * Open it even if it looks like a thread already open (thread dedupe, search
   * plan step 6). Default false: every door through here
   * (HTTP, a tend accept) is checked, and a thread that reads the same throws
   * ThreadLooksLike instead of opening. A caller opening a thread the mind has
   * already chosen (a commitment accepted in tend) must pass force: true.
   */
  force?: boolean;
}

async function insertThreadRow(tx: Tx, ctx: WriteContext, id: string, input: OpenThreadInput, context: string | null): Promise<void> {
  const prov = provenanceColumns(ctx);
  const columns = ["id", "content", "thread_type", "priority", "status", "context", ...prov.columns];
  await tx.exec(
    `INSERT INTO threads (${columns.join(", ")}) VALUES (${marks(columns.length)})`,
    [id, input.content, input.threadType || "intention", input.priority || "medium", "active", context, ...prov.values],
  );
}

/**
 * What follows an open thread's row once it has committed: the entities it names, linked, and its carried
 * vector. Neither can undo the open: a failure to link entities must not make it look failed, or a caller
 * that retries (ritual_tend putting an accepted commitment back) opens the thread twice.
 */
export async function finishOpenedThread(env: Env, id: string, content: string, context: string | null, embed?: EmbedFn): Promise<void> {
  try {
    await populateThreadEntities(env, id, content, context);
  } catch (e) {
    console.error(`Thread entities for ${id} not linked (the thread is open): ${e instanceof Error ? e.message : e}`);
  }
  await bestEffort(`Thread vector for ${id}`, () => syncThreadVector(env, id, embed));
}

/**
 * Open an active thread. threads.id has no default: it is generated the way active_open does. Throws ThreadLooksLike when it reads like an open one, unless forced.
 *
 * With `tx`, the caller's transaction: only the row is written, inside it, so a caller that must open a
 * thread and change something else together (ritual_tend accepting a commitment) gets both or neither.
 * Nothing is embedded or compared in a transaction, so the thread must be forced (the caller has already
 * chosen it), and the caller runs finishOpenedThread once its transaction has committed.
 */
export async function openThread(env: Env, ctx: WriteContext, input: OpenThreadInput, tx?: Tx): Promise<string> {
  const context = input.context || null;
  const id = generateId("thread");
  if (tx) {
    if (input.force !== true) throw new Error("openThread inside a transaction must be forced: the dedupe check embeds, and nothing is embedded in a transaction");
    await insertThreadRow(tx, ctx, id, input, context);
    return id;
  }
  const check = await dedupeCheck(env, input.content, context, input.force === true, { writtenBy: ctx.actor });
  if (check.kind === "similar") throw new ThreadLooksLike(check.like);
  // The call's write receipt, first in the transaction (receipts.ts): a retried open is not opened twice.
  await withTx(env, async (inner) => { await takeReceipt(inner); return insertThreadRow(inner, ctx, id, input, context); });
  // The check embedded exactly the text the vector embeds: once, not twice.
  await finishOpenedThread(env, id, input.content, context, reusingEmbedding(check.kind === "clear" ? check.embedded : undefined));
  return id;
}

/** Which door resolves: the mind's tools keep the words in `resolution`; the HTTP door keeps them as a note on the thread. */
export type ResolveDoor = "mind" | "http";

/**
 * Resolve a thread: the one function every door that resolves goes through (the mind's thread and active_resolve tools,
 * and /api/threads and /api/active/threads over HTTP). A second resolve does not replace the first:
 *   "resolved"  the thread is resolved now, or it was already and these are the same words (or none) - a retry
 *               after a lost reply is a quiet success, and nothing changes;
 *   "different" it was resolved already, with other words: the first resolution and its time stand, these are not kept;
 *   "missing"   there is no such thread.
 * Only a thread not yet resolved is resolved (the mind's door: any status but resolved; the HTTP door: active, as it was).
 * The thread's vector is withdrawn only by a real resolve. Merging (mergeThreads) resolves a thread too, and refuses
 * one that is not active, so it cannot overwrite a resolution.
 */
export async function resolveThread(
  env: Env, threadId: string, resolution: string | null, door: ResolveDoor,
): Promise<"resolved" | "different" | "missing"> {
  const words = resolution || null;
  const note = THREAD_RESOLVED_NOTE(words ?? "");
  const done = door === "mind"
    ? await dbOf(env).exec("UPDATE threads SET status = 'resolved', resolved_at = NOW(), resolution = $1 WHERE id = $2 AND status IS DISTINCT FROM 'resolved'", [words, threadId])
    : await dbOf(env).exec("UPDATE threads SET status = 'resolved', notes = COALESCE(notes, '') || $1, resolved_at = NOW() WHERE id = $2 AND status = 'active'", [note, threadId]);
  if (!done) {
    const there = await dbOf(env).one(`SELECT status, notes, resolution FROM threads WHERE id = $1`, [threadId]);
    if (!there) return "missing";
    // The same words: none given, or the words the thread was resolved with, or the note an HTTP resolve with them added
    // (it is the last thing a resolve adds to the notes).
    const same = words === null || there.resolution === words || String(there.notes ?? "").endsWith(note);
    return there.status === "resolved" && !same ? "different" : "resolved";
  }
  // Carrying is about open threads: a resolved one leaves search.
  await bestEffort(`Thread vector withdrawal for ${threadId}`, () => syncThreadVector(env, threadId));
  return "resolved";
}

export interface ThreadChanges {
  content?: unknown;
  priority?: unknown;
  status?: unknown;
  notes?: unknown;
  /** The fields below are read only while thread_areas is on; with it off they are ignored. */
  title?: unknown;
  area_id?: unknown;
  waiting_on?: unknown;
  waiting_until?: unknown;
  resurface_at?: unknown;
  /** Who is changing it, for the version kept (thread_areas on). */
  actor?: string;
}

/** A partial update changes only what it names. Provenance is left as it is. */
export async function updateThread(env: Env, threadId: string, changes: ThreadChanges): Promise<void> {
  if (await readMindFlag(env, "thread_areas")) {
    await updateThreadWithAreas(env, threadId, changes);
  } else {
    await dbOf(env).exec(
// Binding absent fields as NULL broke content's NOT NULL, and a NULL
      // status silently dropped the thread out of every status = active read.
      "UPDATE threads SET content = COALESCE($1, content), priority = COALESCE($2, priority), status = COALESCE($3, status), notes = COALESCE($4, notes) WHERE id = $5", [changes.content ?? null, changes.priority ?? null, changes.status ?? null, changes.notes ?? null, threadId]);
  }
  // Content or status may have changed: re-embed an open thread, withdraw a closed one.
  await bestEffort(`Thread vector for ${threadId}`, () => syncThreadVector(env, threadId));
}

/**
 * The HTTP update while thread_areas is on: the same partial update, plus the
 * new fields (an empty string clears one); a new priority renews it
 * (priority_set_at); and the thread as it was is kept as a version when its
 * title, words, priority or area change. updated_at stays where it was, as
 * this door has always left it.
 */
async function updateThreadWithAreas(env: Env, threadId: string, c: ThreadChanges): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const named = (v: unknown) => v !== undefined && v !== null;
  const add = (col: string, v: unknown, cast = "") => { sets.push(`${col} = ${param(values, v)}${cast}`); };
  if (named(c.content)) add("content", c.content);
  if (named(c.priority)) { add("priority", c.priority); sets.push("priority_set_at = NOW()"); }
  if (named(c.status)) add("status", c.status);
  if (named(c.notes)) add("notes", c.notes);
  if (named(c.title)) add("title", String(c.title).trim() || null);
  if (named(c.area_id)) add("area_id", c.area_id === "" ? null : Number(c.area_id));
  if (named(c.waiting_on)) add("waiting_on", String(c.waiting_on).trim() || null);
  if (named(c.waiting_until)) add("waiting_until", String(c.waiting_until).trim() || null, "::date");
  if (named(c.resurface_at)) add("resurface_at", String(c.resurface_at).trim() || null, "::date");
  if (!sets.length) return;
  const keepsVersion = named(c.content) || named(c.priority) || named(c.title) || named(c.area_id);
  await withTx(env, async (tx) => {
    if (keepsVersion) await snapshotThreadVersion(tx, threadId, c.actor || "http:unknown");
    await tx.exec(`UPDATE threads SET ${sets.join(", ")} WHERE id = $${values.length + 1}`, [...values, threadId]);
  });
}

/**
 * Delete one thread, recorded in the removals ledger (0038) by `actor`, and
 * its links with it, in one transaction (links.ts dropLinksOf; answer 11).
 */
export async function deleteThread(env: Env, threadId: string, actor: string): Promise<void> {
  await withTx(env, async (tx) => {
    await dropLinksOf(tx, "threads", [threadId], actor);
    await purgeLandingsCiting(tx, [{ table: "threads", id: threadId }]);
    await deleteRecorded(tx, "DELETE FROM threads WHERE id = $1", [threadId], { table: "threads", rowId: threadId, actor });
  });
  await bestEffort(`Thread vector withdrawal for ${threadId}`, () => syncThreadVector(env, threadId));
}

export type ThreadAppend =
  | { ok: true; line: string }
  | { ok: false; reason: "empty" | "missing" | "resolved" | "line_too_long" | "full"; length?: number };

/** One tidy line: whitespace, newlines included, collapsed to single spaces. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Add a dated line to an open thread's content, so it is read in
 * active_open, embedded (content is what the thread's vector is made of)
 * and weighed by dedupe. The line is stamped with the house day, and with the
 * writer when it is not the mind itself (an HTTP actor), because a thread row
 * carries provenance of its opener only (written_by, as updateThread leaves
 * it); there is no per-edit ledger for threads.
 *
 * threads.updated_at is moved to now: that is what "touched" means to
 * active_open's tiers and the stale-thread counts, and appending is a touch.
 * The append is one statement, so two appends at once both land, and a
 * thread resolved a moment before is not written to.
 */
export async function appendToThread(env: Env, ctx: WriteContext, threadId: string, text: string): Promise<ThreadAppend> {
  const body = oneLine(text);
  if (!body) return { ok: false, reason: "empty" };
  if (body.length > THREAD_APPEND_LINE_MAX) return { ok: false, reason: "line_too_long", length: body.length };
  const who = ctx.actor === "self" ? "" : ` ${ctx.actor}`;
  // The line's day is the mind's (round 2, fix 17; writes #11), not the house's.
  const line = `[${houseDay(new Date(), mindTimeZone(env))}${who}] ${body}`;
  const added = `\n${line}`;
  // With a write receipt in play (receipts.ts) the line goes on a transaction that takes it first, and hands it back if no thread took it.
  const done = await receiptedWrite(env, async (db) => {
    const r = await db.exec(`UPDATE threads SET content = content || $1, updated_at = NOW()
       WHERE id = $2 AND status = 'active' AND length(content) + length($3) <= $4`, [added, threadId, added, THREAD_CONTENT_MAX]);
    if (!r) await releaseReceipt(db);
    return r;
  });
  if (!done) {
    const row = await dbOf(env).one(`SELECT status FROM threads WHERE id = $1`, [threadId]);
    if (!row) return { ok: false, reason: "missing" };
    return { ok: false, reason: row.status === "active" ? "full" : "resolved" };
  }
  const row = await dbOf(env).one(`SELECT content, context FROM threads WHERE id = $1`, [threadId]);
  await populateThreadEntities(env, threadId, String(row?.content ?? ""), (row?.context as string | null) ?? null);
  await bestEffort(`Thread vector for ${threadId}`, () => syncThreadVector(env, threadId));
  return { ok: true, line };
}

/** The fields as the mind named them. An empty string clears title, waiting_on, the dates and area; people: [] clears the tags. */
export interface ThreadFieldInput {
  title?: unknown;
  content?: unknown;
  priority?: unknown;
  area?: unknown;
  waiting_on?: unknown;
  waiting_until?: unknown;
  resurface_at?: unknown;
  people?: unknown;
}

/** The fields checked and resolved, ready to write. A key absent is a field not named. */
export interface ResolvedThreadFields {
  title?: string | null;
  content?: string;
  priority?: string;
  areaId?: number | null;
  waitingOn?: string | null;
  waitingOnEntityId?: number | null;
  waitingUntil?: string | null;
  resurfaceAt?: string | null;
  peopleIds?: number[];
}

const given = (v: unknown): boolean => v !== undefined && v !== null;

function peopleNames(v: unknown): string[] | null {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string") return v.split(",");
  return null;
}

/**
 * Check what was named and look up what it points at (an area, the people, the
 * entity waited on). `nothing` ends each refusal ("Nothing was changed." or
 * "Nothing was opened."). Reads only; writes nothing.
 */
export async function resolveThreadFields(
  db: ThreadDb,
  input: ThreadFieldInput,
  nothing = THREAD_NOTHING_CHANGED
): Promise<{ ok: true; fields: ResolvedThreadFields } | { ok: false; message: string }> {
  const fail = (msg: string) => ({ ok: false as const, message: `${msg} ${nothing}` });
  const f: ResolvedThreadFields = {};
  if (given(input.title)) {
    const title = String(input.title).replace(/\s+/g, " ").trim();
    if (title.length > THREAD_TITLE_MAX) return fail(THREAD_TITLE_TOO_LONG(title.length));
    f.title = title || null;
  }
  if (given(input.content)) {
    const content = String(input.content);
    if (!content.trim()) return fail(THREAD_NEEDS_WORDS);
    if (content.length > THREAD_CONTENT_MAX) return fail(THREAD_TOO_LONG(content.length));
    f.content = content;
  }
  if (given(input.priority)) {
    const p = String(input.priority);
    if (!THREAD_PRIORITIES.includes(p)) return fail(THREAD_BAD_PRIORITY(p));
    f.priority = p;
  }
  if (given(input.area)) {
    const ref = String(input.area).trim();
    if (!ref) f.areaId = null;
    else {
      const area = await areaOrRefusal(db, ref);
      if (!area.ok) return { ok: false, message: area.message.replace(THREAD_NOTHING_CHANGED, nothing) };
      f.areaId = area.area.id;
    }
  }
  if (given(input.waiting_on)) {
    const who = String(input.waiting_on).replace(/\s+/g, " ").trim();
    f.waitingOn = who || null;
    f.waitingOnEntityId = null;
    if (who) {
      const entity = await resolveEntityNames(db, [who]);
      if (entity.ids.length) f.waitingOnEntityId = entity.ids[0];
    }
  }
  for (const [key, out] of [["waiting_until", "waitingUntil"], ["resurface_at", "resurfaceAt"]] as const) {
    const raw = input[key];
    if (!given(raw)) continue;
    const text = String(raw).trim();
    if (!text) { f[out] = null; continue; }
    const day = parseDay(text);
    if (!day) return fail(THREAD_BAD_DAY(text));
    f[out] = day;
  }
  if (given(input.people)) {
    const names = peopleNames(input.people);
    if (!names) return fail(THREAD_PEOPLE_LIST);
    const who = await resolveEntityNames(db, names);
    if (who.unknown.length) return fail(THREAD_UNKNOWN_PEOPLE(who.unknown.map((n) => `"${n}"`).join(", ")));
    f.peopleIds = who.ids;
  }
  return { ok: true, fields: f };
}

/** The column, value and cast of each field named in `f`. */
function fieldColumns(f: ResolvedThreadFields): Array<[string, unknown, string]> {
  const cols: Array<[string, unknown, string]> = [];
  if (f.title !== undefined) cols.push(["title", f.title, ""]);
  if (f.content !== undefined) cols.push(["content", f.content, ""]);
  if (f.priority !== undefined) cols.push(["priority", f.priority, ""]);
  if (f.areaId !== undefined) cols.push(["area_id", f.areaId, ""]);
  if (f.waitingOn !== undefined) {
    cols.push(["waiting_on", f.waitingOn, ""]);
    cols.push(["waiting_on_entity_id", f.waitingOnEntityId ?? null, ""]);
  }
  if (f.waitingUntil !== undefined) cols.push(["waiting_until", f.waitingUntil, "::date"]);
  if (f.resurfaceAt !== undefined) cols.push(["resurface_at", f.resurfaceAt, "::date"]);
  return cols;
}

/** The extra columns an active_carry INSERT takes when thread_areas is on (the fields named, and priority_set_at): column list and placeholders numbered from `first` (marks(first)), each with a leading comma. */
export function carryColumns(f: ResolvedThreadFields): { columns: string; marks: (first: number) => string; values: unknown[] } {
  const cols = fieldColumns({ ...f, content: undefined, priority: undefined });
  return {
    columns: cols.map(([c]) => `, ${c}`).join("") + ", priority_set_at",
    marks: (first) => cols.map(([, , cast], i) => `, $${first + i}${cast}`).join("") + ", NOW()",
    values: cols.map(([, v]) => v),
  };
}

export interface AmendInput extends ThreadFieldInput {
  note?: unknown;
}

export type AmendResult = { ok: true } | { ok: false; message: string };

/**
 * active_amend: change what is named on an open thread. The earlier title,
 * words, priority and area are kept as a version first, in the same
 * transaction. updated_at and priority_set_at move (an amend renews a
 * priority, D12) unless opts.touch is false; the vector is made again from
 * the new words. Resolved threads are refused.
 */
export async function amendThread(
  env: Env,
  ctx: WriteContext,
  threadId: string,
  input: AmendInput,
  opts: { touch?: boolean } = {}
): Promise<AmendResult> {
  const named = ["title", "content", "priority", "area", "waiting_on", "waiting_until", "resurface_at", "people"].some((k) => given((input as Record<string, unknown>)[k]));
  if (!threadId || !named) return { ok: false, message: THREAD_AMEND_NEEDS };
  const checked = await resolveThreadFields(dbOf(env), input);
  if (!checked.ok) return checked;
  const f = checked.fields;
  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;

  const outcome = await withTx(env, async (tx): Promise<AmendResult> => {
    const row = await tx.one(`SELECT status, content FROM threads WHERE id = $1 FOR UPDATE`, [threadId]);
    if (!row) return { ok: false, message: THREAD_NONE(threadId) };
    if (row.status !== "active") return { ok: false, message: THREAD_AMEND_RESOLVED(threadId) };
    await snapshotThreadVersion(tx, threadId, ctx.actor, note);
    const cols = fieldColumns(f);
    const sets = cols.map(([c, , cast], i) => `${c} = $${i + 1}${cast}`);
    if (opts.touch !== false) sets.push("updated_at = NOW()", "priority_set_at = NOW()");
    if (sets.length) {
      await tx.exec(`UPDATE threads SET ${sets.join(", ")} WHERE id = $${cols.length + 1}`, [...cols.map(([, v]) => v), threadId]);
    }
    if (f.peopleIds) await setThreadTags(tx, threadId, f.peopleIds);
    return { ok: true };
  });
  if (!outcome.ok) return outcome;

  if (f.content !== undefined) {
    const row = await dbOf(env).one(`SELECT content, context FROM threads WHERE id = $1`, [threadId]);
    try {
      await populateThreadEntities(env, threadId, String(row?.content ?? ""), (row?.context as string | null) ?? null);
    } catch (e) {
      console.error(`Thread entities for ${threadId} not linked (the thread is amended): ${e instanceof Error ? e.message : e}`);
    }
  }
  await bestEffort(`Thread vector for ${threadId}`, () => syncThreadVector(env, threadId));
  return outcome;
}

/** A line of the folded thread, dated; one that already begins with its own date stamp keeps it. */
function datedLine(line: string, stamp: string): string {
  return /^\[\d{4}-\d{2}-\d{2}[\s\]]/.test(line) ? line : `[${stamp}] ${line}`;
}

/**
 * active_merge: fold thread `fromId` into `intoId`. B's words (and its notes)
 * are added to A as dated lines, A's version before is kept, B's tags are
 * copied to A, and B is resolved as merged (resolution "Merged into <A>",
 * merged_into = A). One transaction: either all of it or none. B's vector is
 * withdrawn and A's made again after it commits. Refused: the same thread,
 * either one missing, either one resolved, or A growing past THREAD_CONTENT_MAX.
 * Merging B into A again once it is done answers ok and changes nothing. Nothing is deleted.
 */
export async function mergeThreads(env: Env, ctx: WriteContext, fromId: string, intoId: string, note?: string | null): Promise<AmendResult> {
  if (!fromId || !intoId) return { ok: false, message: THREAD_MERGE_NEEDS };
  if (fromId === intoId) return { ok: false, message: THREAD_MERGE_SELF(fromId) };
  const who = ctx.actor === "self" ? "" : ` ${ctx.actor}`;
  const stamp = `${houseDay(new Date(), mindTimeZone(env))}${who}`;
  const why = typeof note === "string" && note.trim() ? note.trim() : null;

  const outcome = await withTx(env, async (tx): Promise<AmendResult> => {
    const rows = await tx.many(`SELECT id, status, content, notes, merged_into FROM threads WHERE id IN ($1, $2) ORDER BY id FOR UPDATE`, [fromId, intoId]);
    const from = rows.find((r) => r.id === fromId);
    const into = rows.find((r) => r.id === intoId);
    if (!from) return { ok: false, message: THREAD_NONE(fromId) };
    if (!into) return { ok: false, message: THREAD_NONE(intoId) };
    // A repeat of a merge that is done (a retry): it is done, and nothing is written a second time.
    if (from.status !== "active" && from.merged_into === intoId) return { ok: true };
    if (from.status !== "active") return { ok: false, message: THREAD_MERGE_FROM_RESOLVED(fromId) };
    if (into.status !== "active") return { ok: false, message: THREAD_MERGE_INTO_RESOLVED(intoId) };

    const lines = String(from.content).split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length) lines[0] = THREAD_MERGE_FROM(fromId, lines[0]);
    const notes = String(from.notes ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    const body = [...lines, ...notes.map((l, i) => (i === 0 ? THREAD_MERGE_NOTES(fromId, l) : l))];
    if (why) body.push(THREAD_MERGE_NOTE(why));
    const added = body.map((l) => `\n${datedLine(l, stamp)}`).join("");
    if (String(into.content).length + added.length > THREAD_CONTENT_MAX) return { ok: false, message: THREAD_MERGE_FULL(intoId, fromId) };

    await snapshotThreadVersion(tx, intoId, ctx.actor, THREAD_MERGE_VERSION(fromId, why ? `: ${why}` : ""));
    await tx.exec(`UPDATE threads SET content = content || $1, updated_at = NOW(), priority_set_at = NOW() WHERE id = $2`, [added, intoId]);
    await tx.exec(`INSERT INTO thread_entities (thread_id, entity_id, role)
       SELECT $1, entity_id, role FROM thread_entities WHERE thread_id = $2
       ON CONFLICT (thread_id, entity_id, role) DO NOTHING`, [intoId, fromId]);
    await tx.exec(`UPDATE threads SET status = 'resolved', resolved_at = NOW(), resolution = $1, merged_into = $2 WHERE id = $3`, [THREAD_MERGED_INTO(intoId), intoId, fromId]);
    return { ok: true };
  });
  if (!outcome.ok) return outcome;

  const row = await dbOf(env).one(`SELECT content, context FROM threads WHERE id = $1`, [intoId]);
  try {
    await populateThreadEntities(env, intoId, String(row?.content ?? ""), (row?.context as string | null) ?? null);
  } catch (e) {
    console.error(`Thread entities for ${intoId} not linked (the merge is done): ${e instanceof Error ? e.message : e}`);
  }
  await bestEffort(`Thread vector for ${intoId}`, () => syncThreadVector(env, intoId));
  await bestEffort(`Thread vector withdrawal for ${fromId}`, () => syncThreadVector(env, fromId));
  return outcome;
}

