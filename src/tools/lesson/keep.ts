/**
 * Lessons region: lesson_keep and lesson_outcome (sleep wave, 0056;
 * docs/sleep/build-plan.md D15 and section 7).
 *
 * Both tools are listed only with their switch (lessons) on,
 * as active_append is (mcp/surface.ts), are answered only where
 * listed (resolveTool), and are not in TOOLS. With the switch off nothing
 * here runs and no lessons row is read or written.
 *
 * lesson_keep with text writes a lesson as the mind (source self, known_as
 * inferred, written_by self); with no text it lists, kept lessons in
 * strength order (status: retired lists those), the way predict with no
 * claim lists. lesson_outcome says how one went (helped, wrong, retire),
 * appending to lesson_outcomes. The memory work is src/memory/lessons.ts.
 *
 * With lesson_triggers on too (src/memory/lesson-triggers.ts, docs/cue.md "Lesson triggers"), two more parameters are listed: `trigger`
 * with text keeps a trigger with the new lesson, and `trigger` with `id` and no text adds, replaces or ("remove") takes away the trigger
 * of a lesson already kept. With the switch off neither is listed and the tool is what it was.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { LESSON_LIST_LIMIT, LESSON_EVIDENCE_TABLES } from "../../shared/constants";
import { mcpContext } from "../../memory/context";
import {
  LessonInputError, cleanField, embedKeptLesson, keepLesson, listLessons, missingEvidence, LessonEvidence, LessonRow, LessonStatus,
} from "../../memory/lessons";
import {
  TriggerInputError, parseTrigger, removeTrigger, storeTrigger, triggerActionsFor, type LessonTrigger, type TriggerAction,
} from "../../memory/lesson-triggers";
import { withAllowRepeat, takeReceipt } from "../../memory/receipts";
import { withTx } from "../../memory/tx";
import { dbOf } from "../../db";
import { readLessonTriggersOn } from "../../shared/mind-settings";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import {
  LESSON_EVIDENCE_UNREAD, LESSON_EVIDENCE_MISSING, LESSON_LIST_HEADING, LESSON_LIST_NONE, LESSON_KEPT,
  LESSON_KEEP_DESCRIPTION, LESSON_KEEP_PARAMS, LESSON_LIST_WHEN, LESSON_LIST_HELPED, LESSON_LIST_WRONG,
  LESSON_EVIDENCE_NOT_LIST, LESSON_EVIDENCE_ITEM, LESSON_EVIDENCE_BAD_TABLE, LESSON_EVIDENCE_BAD_ID,
} from "../../voice/lessons";
import {
  LESSON_LIST_TRIGGER, LESSON_TRIGGER_ID_BAD, LESSON_TRIGGER_ID_WITH_TEXT, LESSON_TRIGGER_KEPT_WITH, LESSON_TRIGGER_NEEDS_TEXT_OR_ID,
  LESSON_TRIGGER_NONE_TO_REMOVE, LESSON_TRIGGER_OFF, LESSON_TRIGGER_REMOVED, LESSON_TRIGGER_SET, LESSON_TRIGGER_UNREAD,
} from "../../voice/lesson-triggers";
import { refused } from "../../shared/call-trace";

// lesson_keep's definition: with no text it lists, the way predict with no claim does.
export const LESSON_KEEP_TOOL: MCPToolDefinition = withAllowRepeat({
  name: "lesson_keep",
  description: LESSON_KEEP_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: LESSON_KEEP_PARAMS.text },
      goal: { type: "string", description: LESSON_KEEP_PARAMS.goal },
      task_kind: { type: "string", description: LESSON_KEEP_PARAMS.task_kind },
      failure_mode: { type: "string", description: LESSON_KEEP_PARAMS.failure_mode },
      broke: { type: "string", description: LESSON_KEEP_PARAMS.broke },
      evidence: {
        type: "array",
        description: LESSON_KEEP_PARAMS.evidence,
        items: {
          type: "object",
          properties: {
            t: { type: "string", enum: ["observations", "journals", "events", "predictions"] },
            id: { type: "number", description: LESSON_KEEP_PARAMS.evidence_item_id },
          },
          required: ["t", "id"],
        },
      },
      status: { type: "string", enum: ["kept", "retired"], description: LESSON_KEEP_PARAMS.status },
    },
  },
});

/** A mind-facing line for one lesson in the list. */
function listLine(l: LessonRow, trigger?: TriggerAction): string {
  const cue = [l.goal, l.broke].filter((x): x is string => !!x).join("; ");
  const bits = [cue ? LESSON_LIST_WHEN(cue) : null, l.uses > 0 ? LESSON_LIST_HELPED(l.uses) : null, l.wrong_count > 0 ? LESSON_LIST_WRONG(l.wrong_count) : null,
    trigger ? LESSON_LIST_TRIGGER(trigger) : null]
    .filter((x): x is string => !!x);
  return `#${l.id} "${l.text}"${bits.length ? ` (${bits.join("; ")})` : ""}`;
}

/**
 * evidence as given: an array of {t, id} or that array as a JSON string. Absent is []; anything else
 * is what is wrong with it, as a string.
 */
function readEvidenceList(raw: unknown): LessonEvidence[] | string {
  if (raw === undefined || raw === null || raw === "") return [];
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return LESSON_EVIDENCE_NOT_LIST; }
  }
  if (!Array.isArray(v)) return LESSON_EVIDENCE_NOT_LIST;
  const out: LessonEvidence[] = [];
  for (const item of v) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return LESSON_EVIDENCE_ITEM;
    const o = item as Record<string, unknown>;
    const t = o.t ?? o.table;
    if (typeof t !== "string" || !(LESSON_EVIDENCE_TABLES as readonly string[]).includes(t)) return LESSON_EVIDENCE_BAD_TABLE;
    const id = typeof o.id === "string" && /^\d+$/.test(o.id.trim()) ? Number(o.id) : o.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return LESSON_EVIDENCE_BAD_ID;
    out.push({ t: t as LessonEvidence["t"], id });
  }
  return out;
}

/** A trigger the mind gave: anything but left out, null or blank. */
const triggerGiven = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "");

/** The lesson number as given (a number, or its digits as text), or null. */
function lessonNumber(v: unknown): number | null {
  const n = typeof v === "string" && /^#?\d+$/.test(v.trim()) ? Number(v.trim().replace("#", "")) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * lesson_keep with a `trigger` and no text: add, replace or remove the trigger of a lesson already kept, by `id`
 * (docs/cue.md, "Lesson triggers"). Listed only with lesson_triggers on; called some other way with it off, it says so and changes nothing.
 */
async function handleTriggerOnly(env: Env, params: Record<string, unknown>): Promise<string> {
  if (params.id === undefined || params.id === null || params.id === "") return refused(LESSON_TRIGGER_NEEDS_TEXT_OR_ID);
  const id = lessonNumber(params.id);
  if (id === null) return refused(LESSON_TRIGGER_ID_BAD);
  if (!(await readLessonTriggersOn(env))) return refused(LESSON_TRIGGER_OFF);
  try {
    if (typeof params.trigger === "string" && params.trigger.trim().toLowerCase() === "remove") {
      return (await removeTrigger(dbOf(env), id)) ? LESSON_TRIGGER_REMOVED(id) : refused(LESSON_TRIGGER_NONE_TO_REMOVE(id));
    }
    const trigger = parseTrigger(params.trigger);
    const { replaced } = await withTx(env, (tx) => storeTrigger(tx, id, trigger));
    return LESSON_TRIGGER_SET(id, trigger.action, replaced);
  } catch (e) {
    if (e instanceof TriggerInputError) return refused(LESSON_TRIGGER_UNREAD(e.message, true));
    if (e instanceof LessonInputError) return refused(e.message);
    throw e;
  }
}

export async function handleLessonKeep(env: Env, params: Record<string, unknown>): Promise<string> {
  const text = cleanField(params.text);
  if (!text) {
    if (triggerGiven(params.trigger)) return handleTriggerOnly(env, params);
    const status: LessonStatus = params.status === "retired" ? "retired" : "kept";
    const lessons = await listLessons(env, { status, limit: LESSON_LIST_LIMIT });
    if (!lessons.length) return LESSON_LIST_NONE(status);
    // A lesson that has a trigger says so, for a mind with triggers on; with them off the list is what it was.
    const actions = (await readLessonTriggersOn(env)) ? await triggerActionsFor(env, lessons.map((l) => l.id)) : new Map<number, TriggerAction>();
    return [LESSON_LIST_HEADING(status, lessons.length), ...lessons.map((l) => listLine(l, actions.get(l.id)))].join("\n");
  }

  const evidence = readEvidenceList(params.evidence);
  if (typeof evidence === "string") return refused(LESSON_EVIDENCE_UNREAD(evidence));
  if (evidence.length) {
    const missing = await missingEvidence(env, evidence);
    if (missing.length) return refused(LESSON_EVIDENCE_MISSING(missing));
  }
  // A trigger that goes with the new lesson, checked before anything is written. With the switch off it is not read, and the reply says so.
  let trigger: LessonTrigger | null = null;
  let triggerOff = false;
  if (triggerGiven(params.trigger)) {
    if (params.id !== undefined && params.id !== null && params.id !== "") return refused(LESSON_TRIGGER_ID_WITH_TEXT);
    if (!(await readLessonTriggersOn(env))) triggerOff = true;
    else {
      try {
        trigger = parseTrigger(params.trigger);
      } catch (e) {
        if (e instanceof TriggerInputError) return refused(LESSON_TRIGGER_UNREAD(e.message, false));
        throw e;
      }
    }
  }
  // about (memory_entities, 0011): what the lesson is about, checked before anything is written.
  const about = await aboutOf(env, params, "lesson_keep");
  if (typeof about === "string") return refused(about);
  try {
    const ctx = mcpContext({ knownAs: "inferred" });
    const input = {
      text, goal: cleanField(params.goal), taskKind: cleanField(params.task_kind), failureMode: cleanField(params.failure_mode), broke: cleanField(params.broke),
      evidence, source: "self" as const,
    };
    let id: number;
    if (trigger) {
      // The lesson and its trigger land together or not at all; the vector, after the commit.
      const kept = await withTx(env, async (tx) => {
        await takeReceipt(tx);
        const k = await keepLesson(env, ctx, input, undefined, tx);
        await storeTrigger(tx, k.id, trigger!);
        return k;
      });
      if (kept.row) await embedKeptLesson(env, kept.row);
      id = kept.id;
    } else {
      id = (await keepLesson(env, ctx, input)).id;
    }
    return LESSON_KEPT(id) + (trigger ? LESSON_TRIGGER_KEPT_WITH(trigger.action) : triggerOff ? ` ${LESSON_TRIGGER_OFF}` : "")
      + await linkAbout(env, ctx, [{ table: "lessons", id: String(id) }], about);
  } catch (e) {
    if (e instanceof LessonInputError) return refused(e.message);
    throw e;
  }
}
