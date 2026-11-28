/**
 * Lesson triggers: a lesson that fires on a tool call, matched by code (docs/cue.md, "Lesson triggers"; migration 0020).
 *
 * A trigger belongs to one kept lesson. It says which call should bring the lesson back: a pattern on the tool's name, a pattern on the JSON text of
 * the tool's input, optionally "unless a call matching this was made earlier in the same turn" and "unless the text this capture group caught is one
 * of the known ones". The match is made by Claude Code's PreToolUse hook (skills/teiresias/hooks/lesson-triggers.mjs) with plain regular
 * expressions: no model, no meaning. This file is the house's side: it checks and keeps a trigger, hands the hook the ones that are active, and logs
 * that one held a call.
 *
 *   parseTrigger         what the mind wrote, checked and cleaned; throws TriggerInputError, and nothing is written
 *   storeTrigger         one per lesson: a second replaces the first
 *   removeTrigger
 *   readActiveTriggers   the hook's list: the triggers of KEPT lessons, and only with both switches on (readLessonTriggersOn)
 *   logTriggerFired      one row of lesson_trigger_fired, the session as a hash, never the tool or its input; the lesson counts as shown
 *   pruneLessonTriggerFired
 *
 * A pattern that cannot compile is never stored (the same engine the hook runs on, JavaScript's). Retiring a lesson stops its triggers without
 * touching them: they are read through the lesson's status, so nothing in the retire path changed.
 */

import { createHash } from "node:crypto";

import { dbOf, type Q } from "../db";
import type { Env } from "../types";
import { errClass } from "../shared/err-class";
import { readLessonTriggersOn } from "../shared/mind-settings";
import {
  LESSON_TRIGGERS_MAX, LESSON_TRIGGER_FIRED_CAP, LESSON_TRIGGER_FIRED_KEEP_DAYS, LESSON_TRIGGER_KNOWN_MAX, LESSON_TRIGGER_KNOWN_VALUE_MAX,
  LESSON_TRIGGER_PATTERN_MAX, LESSON_TRIGGER_REASON_MAX,
} from "../shared/lesson-trigger-limits";
import {
  LESSON_TRIGGER_ACTION_BAD, LESSON_TRIGGER_FULL, LESSON_TRIGGER_KNOWN_GROUP, LESSON_TRIGGER_KNOWN_LONG, LESSON_TRIGGER_KNOWN_SHAPE,
  LESSON_TRIGGER_NOT_OBJECT, LESSON_TRIGGER_PATTERN_BAD, LESSON_TRIGGER_PATTERN_EMPTY, LESSON_TRIGGER_PATTERN_LONG,
  LESSON_TRIGGER_PATTERN_MISSING, LESSON_TRIGGER_PATTERN_SLOW, LESSON_TRIGGER_UNKNOWN_KEY, LESSON_TRIGGER_UNLESS_SHAPE,
} from "../voice/lesson-triggers";
import { LESSON_MISSING, LESSON_RETIRED } from "../voice/lessons";
import { LessonInputError, noteLessonsShown } from "./lessons";

export type TriggerAction = "remind" | "stop";

/** A trigger as the mind writes it and the table keeps it. */
export interface LessonTrigger {
  /** A regular expression on the tool's name. */
  tool: string;
  /** A regular expression on the JSON text of the tool's input. */
  input: string;
  /** Do not fire if a call matching both was made earlier in the same turn. */
  unlessEarlier: { tool: string; input: string } | null;
  /** Fire only when a text that `input` caught in `group` is not in `values`. */
  unlessKnown: { group: number; values: string[] } | null;
  action: TriggerAction;
}

export interface TriggerRow extends LessonTrigger {
  id: number;
  lessonId: number;
  createdAt: string;
  updatedAt: string;
}

/** A trigger the mind wrote that cannot be kept. The message says what is wrong; nothing was written. */
export class TriggerInputError extends Error {}

// ---------------------------------------------------------------------------
// Checking what the mind wrote
// ---------------------------------------------------------------------------

const TRIGGER_KEYS = new Set(["tool", "input", "action", "unless_earlier", "unless_known"]);

/**
 * A pattern that repeats a group whose last part repeats, the classic shape of a match that takes forever: `(a+)+`, `(\w+\s*)*`, `(.*x*)+`.
 * Only the innermost groups are looked at and a repeated alternation is not, so this is a guard against the common mistake and not a proof:
 * the hook still has a size cap on what it matches and Claude Code's own timeout on the hook.
 */
export function looksSlow(source: string): boolean {
  const flat = source.replace(/\[(?:\\.|[^\]\\])*\]/g, "x").replace(/\\./g, "x");
  for (const m of flat.matchAll(/\(([^()]*)\)(?:\+|\*|\{\d+,\d*\})/g)) {
    if (/(?:\+|\*|\{\d+,\d*\})\??$/.test(m[1]!)) return true;
  }
  return false;
}

/** How many capture groups a pattern has. */
function groupsOf(source: string): number {
  return (new RegExp(`${source}|`).exec("") ?? []).length - 1;
}

/** One pattern, checked: some text, short, compiles, does not match an empty text, is not the slow shape. Returns it trimmed. */
function pattern(raw: unknown, where: string): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) throw new TriggerInputError(LESSON_TRIGGER_PATTERN_MISSING(where));
  if (text.length > LESSON_TRIGGER_PATTERN_MAX) throw new TriggerInputError(LESSON_TRIGGER_PATTERN_LONG(where));
  let re: RegExp;
  try {
    re = new RegExp(text);
  } catch (e) {
    throw new TriggerInputError(LESSON_TRIGGER_PATTERN_BAD(where, e instanceof Error ? e.message.replace(/^Invalid regular expression: .*\/[a-z]*: /, "") : "it did not compile"));
  }
  if (re.test("")) throw new TriggerInputError(LESSON_TRIGGER_PATTERN_EMPTY(where));
  if (looksSlow(text)) throw new TriggerInputError(LESSON_TRIGGER_PATTERN_SLOW(where));
  return text;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * What the mind wrote as a trigger, as an object or as its JSON text, checked and cleaned. Throws TriggerInputError with a sentence for the mind.
 * Unknown keys are refused (a misspelt `unless_earlyer` must not quietly mean no condition).
 */
export function parseTrigger(raw: unknown): LessonTrigger {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { throw new TriggerInputError(LESSON_TRIGGER_NOT_OBJECT); }
  }
  if (!isObject(v)) throw new TriggerInputError(LESSON_TRIGGER_NOT_OBJECT);
  for (const key of Object.keys(v)) if (!TRIGGER_KEYS.has(key)) throw new TriggerInputError(LESSON_TRIGGER_UNKNOWN_KEY(key));

  const tool = pattern(v.tool, "tool");
  const input = pattern(v.input, "input");

  const action = v.action === undefined || v.action === null ? "remind" : v.action;
  if (action !== "remind" && action !== "stop") throw new TriggerInputError(LESSON_TRIGGER_ACTION_BAD);

  let unlessEarlier: LessonTrigger["unlessEarlier"] = null;
  if (v.unless_earlier !== undefined && v.unless_earlier !== null) {
    const u = v.unless_earlier;
    if (!isObject(u) || Object.keys(u).some((k) => k !== "tool" && k !== "input") || u.tool === undefined || u.input === undefined) {
      throw new TriggerInputError(LESSON_TRIGGER_UNLESS_SHAPE("unless_earlier"));
    }
    unlessEarlier = { tool: pattern(u.tool, "unless_earlier tool"), input: pattern(u.input, "unless_earlier input") };
  }

  let unlessKnown: LessonTrigger["unlessKnown"] = null;
  if (v.unless_known !== undefined && v.unless_known !== null) {
    const k = v.unless_known;
    if (!isObject(k) || Object.keys(k).some((key) => key !== "group" && key !== "values") || !Array.isArray(k.values)) {
      throw new TriggerInputError(LESSON_TRIGGER_KNOWN_SHAPE);
    }
    const group = typeof k.group === "string" && /^\d+$/.test(k.group.trim()) ? Number(k.group) : k.group;
    if (typeof group !== "number" || !Number.isInteger(group) || group < 1 || group > 9) throw new TriggerInputError(LESSON_TRIGGER_KNOWN_SHAPE);
    const groups = groupsOf(input);
    if (group > groups) throw new TriggerInputError(LESSON_TRIGGER_KNOWN_GROUP(group, groups));
    const values: string[] = [];
    for (const item of k.values) {
      // A number is its own text (an id written as 123), never a different value.
      const text = typeof item === "number" && Number.isFinite(item) ? String(item) : item;
      if (typeof text !== "string" || !text || text.length > LESSON_TRIGGER_KNOWN_VALUE_MAX) throw new TriggerInputError(LESSON_TRIGGER_KNOWN_LONG);
      if (!values.includes(text)) values.push(text);
    }
    if (values.length > LESSON_TRIGGER_KNOWN_MAX) throw new TriggerInputError(LESSON_TRIGGER_KNOWN_LONG);
    unlessKnown = { group, values };
  }

  return { tool, input, unlessEarlier, unlessKnown, action };
}

// ---------------------------------------------------------------------------
// Keeping
// ---------------------------------------------------------------------------

function triggerRow(r: Record<string, unknown>): TriggerRow {
  const known = typeof r.unless_known === "string" ? JSON.parse(r.unless_known) : r.unless_known;
  const at = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
  return {
    id: Number(r.id),
    lessonId: Number(r.lesson_id),
    tool: String(r.tool_pattern),
    input: String(r.input_pattern),
    unlessEarlier: r.unless_tool_pattern != null && r.unless_input_pattern != null
      ? { tool: String(r.unless_tool_pattern), input: String(r.unless_input_pattern) } : null,
    unlessKnown: r.unless_group != null && Array.isArray(known) ? { group: Number(r.unless_group), values: known.map(String) } : null,
    action: r.action === "stop" ? "stop" : "remind",
    createdAt: at(r.created_at),
    updatedAt: at(r.updated_at),
  };
}

/**
 * Keep a trigger for a lesson, on a handle (dbOf(env) or a Tx), replacing the lesson's earlier one. The lesson must be there and kept
 * (LessonInputError otherwise), and a mind holds at most LESSON_TRIGGERS_MAX triggers (LessonInputError). Says whether it replaced one.
 */
export async function storeTrigger(db: Q, lessonId: number, t: LessonTrigger): Promise<{ id: number; replaced: boolean }> {
  const lesson = await db.one<{ status: string }>(`SELECT status FROM lessons WHERE id = $1 FOR UPDATE`, [lessonId]);
  if (!lesson) throw new LessonInputError(LESSON_MISSING(lessonId));
  if (lesson.status !== "kept") throw new LessonInputError(LESSON_RETIRED(lessonId));
  const had = await db.one<{ id: number }>(`SELECT id FROM lesson_triggers WHERE lesson_id = $1`, [lessonId]);
  if (!had) {
    const n = await db.one<{ n: string | number }>(`SELECT count(*) AS n FROM lesson_triggers`);
    // A whole sentence of its own, so the tool says it as it says a missing lesson.
    if (Number(n?.n ?? 0) >= LESSON_TRIGGERS_MAX) throw new LessonInputError(LESSON_TRIGGER_FULL);
  }
  const row = await db.one<{ id: number }>(`
    INSERT INTO lesson_triggers (lesson_id, tool_pattern, input_pattern, unless_tool_pattern, unless_input_pattern, unless_group, unless_known, action)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
    ON CONFLICT (lesson_id) DO UPDATE SET
      tool_pattern = EXCLUDED.tool_pattern, input_pattern = EXCLUDED.input_pattern, unless_tool_pattern = EXCLUDED.unless_tool_pattern,
      unless_input_pattern = EXCLUDED.unless_input_pattern, unless_group = EXCLUDED.unless_group, unless_known = EXCLUDED.unless_known,
      action = EXCLUDED.action, updated_at = NOW()
    RETURNING id
  `, [lessonId, t.tool, t.input, t.unlessEarlier?.tool ?? null, t.unlessEarlier?.input ?? null, t.unlessKnown?.group ?? null,
    t.unlessKnown ? JSON.stringify(t.unlessKnown.values) : null, t.action]);
  return { id: Number(row?.id ?? 0), replaced: had !== null };
}

/** Take a lesson's trigger away. False when it had none. The lesson is not touched. */
export async function removeTrigger(db: Q, lessonId: number): Promise<boolean> {
  const lesson = await db.one(`SELECT 1 AS present FROM lessons WHERE id = $1`, [lessonId]);
  if (!lesson) throw new LessonInputError(LESSON_MISSING(lessonId));
  return (await db.exec(`DELETE FROM lesson_triggers WHERE lesson_id = $1`, [lessonId])) > 0;
}

/** The action of each lesson's trigger among these lessons (for the list's mark). Lessons with no trigger are not in the map. */
export async function triggerActionsFor(env: Env, lessonIds: number[]): Promise<Map<number, TriggerAction>> {
  const out = new Map<number, TriggerAction>();
  if (!lessonIds.length) return out;
  const rows = await dbOf(env).many<{ lesson_id: string | number; action: string }>(
    `SELECT lesson_id, action FROM lesson_triggers WHERE lesson_id = ANY($1::bigint[])`, [lessonIds]);
  for (const r of rows) out.set(Number(r.lesson_id), r.action === "stop" ? "stop" : "remind");
  return out;
}

// ---------------------------------------------------------------------------
// What the hook reads
// ---------------------------------------------------------------------------

/** One active trigger as the hook gets it: the trigger, and the words of its lesson to say when it holds a call. */
export interface ActiveTrigger {
  id: number;
  lessonId: number;
  tool: string;
  input: string;
  unlessEarlier: { tool: string; input: string } | null;
  unlessKnown: { group: number; values: string[] } | null;
  action: TriggerAction;
  /** The lesson's cue text, cut to LESSON_TRIGGER_REASON_MAX. */
  cueText: string;
}

/**
 * The triggers the hook should match, oldest first: those of lessons that are KEPT, and only while `lessons` and `lesson_triggers` are both on.
 * With either off, or on a failed read of the switches, the list is empty (and the hook lets every call through). A database that fails here
 * throws: the route answers an error, the hook lets the call through.
 */
export async function readActiveTriggers(env: Env): Promise<ActiveTrigger[]> {
  if (!(await readLessonTriggersOn(env))) return [];
  const rows = await dbOf(env).many(`
    SELECT t.*, l.cue_text
    FROM lesson_triggers t JOIN lessons l ON l.id = t.lesson_id
    WHERE l.status = 'kept'
    ORDER BY t.id
    LIMIT ${LESSON_TRIGGERS_MAX}
  `);
  return rows.map((r) => {
    const t = triggerRow(r as Record<string, unknown>);
    return {
      id: t.id, lessonId: t.lessonId, tool: t.tool, input: t.input, unlessEarlier: t.unlessEarlier, unlessKnown: t.unlessKnown, action: t.action,
      cueText: String((r as Record<string, unknown>).cue_text).slice(0, LESSON_TRIGGER_REASON_MAX),
    };
  });
}

// ---------------------------------------------------------------------------
// The fired log
// ---------------------------------------------------------------------------

/** A session id as the log keeps it: the first 32 hex characters of its SHA-256, so the id is not kept and cannot be read back. Null for none. */
export function triggerSessionKey(session: string): string | null {
  return session ? createHash("sha256").update(session).digest("hex").slice(0, 32) : null;
}

export type FiredResult = "logged" | "off" | "unknown";

/**
 * The hook says a trigger held a call. One row: the lesson, the trigger, what it did, when, and the session as a hash. Nothing of the call: the
 * body of the route is four small fields and has no place for a tool's name or input. The lesson counts as shown once (noteLessonsShown: the
 * lesson was put in front of the mind, a weak use, as when a search shows it; `uses` and `last_used_at` do not move). "off" with either switch
 * off, "unknown" when the trigger is not an active trigger of that lesson. Past LESSON_TRIGGER_FIRED_CAP rows the row is not written and the
 * answer is still "logged": the log is a bounded record, not a count that must be right.
 */
export async function logTriggerFired(env: Env, f: { lessonId: number; triggerId: number; action: TriggerAction; session: string }, at: Date = new Date()): Promise<FiredResult> {
  if (!(await readLessonTriggersOn(env))) return "off";
  const db = dbOf(env);
  const known = await db.one(`
    SELECT 1 AS present FROM lesson_triggers t JOIN lessons l ON l.id = t.lesson_id
    WHERE t.id = $1 AND t.lesson_id = $2 AND l.status = 'kept'
  `, [f.triggerId, f.lessonId]);
  if (!known) return "unknown";
  const held = await db.one<{ n: string | number }>(`SELECT count(*) AS n FROM (SELECT 1 FROM lesson_trigger_fired LIMIT ${LESSON_TRIGGER_FIRED_CAP}) s`);
  if (Number(held?.n ?? 0) < LESSON_TRIGGER_FIRED_CAP) {
    await db.exec(
      `INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action, fired_at, session) VALUES ($1, $2, $3, $4::timestamptz, $5)`,
      [f.lessonId, f.triggerId, f.action, at.toISOString(), triggerSessionKey(f.session)],
    );
  }
  try {
    await noteLessonsShown(env, [f.lessonId], at);
  } catch (e) {
    // The firing is logged; a count that did not move is not worth failing the hook's report for.
    console.error(`[lesson-triggers] lesson not counted as shown (${errClass(e)})`);
  }
  return "logged";
}

/** Delete fired-log rows older than LESSON_TRIGGER_FIRED_KEEP_DAYS. Returns how many. The night's retention stage calls it, whatever the switches are by then. */
export async function pruneLessonTriggerFired(env: Env, at: number = Date.now()): Promise<number> {
  const gone = await dbOf(env).many<{ id: string | number }>(
    `DELETE FROM lesson_trigger_fired WHERE fired_at < $1::timestamptz - make_interval(days => $2::int) RETURNING id`,
    [new Date(at).toISOString(), LESSON_TRIGGER_FIRED_KEEP_DAYS],
  );
  return gone.length;
}
