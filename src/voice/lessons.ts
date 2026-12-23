import { LESSON_TEXT_MAX, LESSON_EVIDENCE_TABLES } from "../shared/constants";
import type { LessonStatus } from "../memory/lessons";

/**
 * Voice: lesson_keep, lesson_outcome. What the mind learned and whether it held.
 */

// --- lessons ---

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_BLANK = "Not kept: a lesson needs words. Nothing changed.";

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_TOO_LONG = `Not kept: a lesson is at most ${LESSON_TEXT_MAX} characters. Nothing changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_MISSING = (id: number): string => `There is no lesson #${id}. Nothing was changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_RETIRED = (id: number): string => `Lesson #${id} is retired. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const LESSON_KEPT = (id: number): string => `Lesson #${id} kept.`;

// --- lesson_* ---

// ---------------------------------------------------------------------------
// The words. Each is marked with whose it is; the refusals and the
// list's own lines were not in the original plan.
// ---------------------------------------------------------------------------

// worded: Simon, 20 Oct 2026
export const LESSON_HELPED = (id: number, uses: number): string => `Lesson #${id}: helped (${uses === 1 ? "once" : `${uses} times`}).`;

// worded: Simon, 20 Oct 2026
export const LESSON_WRONG = (id: number, wrong: number): string => `Lesson #${id}: marked wrong (${wrong === 1 ? "once" : `${wrong} times`}). It will come up less.`;

// worded: Simon, 20 Oct 2026
export const LESSON_RETIRED_REPLY = (id: number): string => `Lesson #${id} retired. It is kept, and no longer comes up.`;

// worded: Simon, 20 Oct 2026
export const LESSON_CHILD_KEPT = (id: number): string => `New lesson #${id} kept beside it.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_EVIDENCE_UNREAD = (why: string): string =>
  `Not kept: evidence is a list of {t: ${LESSON_EVIDENCE_TABLES.join(" | ")}, id}, and ${why}. Nothing changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_EVIDENCE_MISSING = (missing: string[]): string =>
  `Not kept: there is no ${missing.join(", no ")} to rest it on. Nothing changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_OUTCOME_NEEDS_ID = "edit {action: \"lesson_outcome\"} needs `id`: the lesson's number (from remember {as: \"lesson\"}). Nothing changed.";

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_OUTCOME_NEEDS_OUTCOME = (got: string): string =>
  `edit {action: "lesson_outcome"} \`outcome\` must be one of helped, wrong, retire (got '${got}'). Nothing changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_LIST_HEADING = (status: LessonStatus, n: number): string =>
  status === "kept" ? `Lessons you keep (${n}):` : `Lessons you retired (${n}):`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_LIST_NONE = (status: LessonStatus): string =>
  status === "kept" ? "You keep no lessons yet." : "You have retired no lessons.";

// --- lesson_keep ---

// worded: Simon, 20 Oct 2026
export const LESSON_KEEP_DESCRIPTION = "Keep a lesson: what you learned, when it will matter (goal, task_kind), what broke (failure_mode, broke), and what it rests on (evidence). With no text it lists the lessons you keep. A kept lesson comes up in search when a search sounds like its cue.";

/** lesson_keep: what each parameter says. */
export const LESSON_KEEP_PARAMS = {
  text: `The lesson, in your words (at most ${LESSON_TEXT_MAX} characters). Leave it out to list the lessons you keep.`,
  goal: "What you were trying to do, when it will matter",
  task_kind: "The kind of task it applies to",
  failure_mode: "How it goes wrong",
  broke: "The expectation that broke",
  evidence: "What the lesson rests on, each {t, id}",
  evidence_item_id: "The row id",
  status: "With no text: which lessons to list (default kept)",
};

// --- lesson_outcome ---

// worded: Simon, 20 Oct 2026
export const LESSON_OUTCOME_DESCRIPTION = "Say how a lesson went: helped, wrong (with broke, to keep what broke as a new lesson beside it), or retire.";

/** lesson_outcome: what each parameter says. */
export const LESSON_OUTCOME_PARAMS = {
  id: "The lesson (from remember {as: \"lesson\"})",
  note: "Optional: what happened",
  broke: "With wrong: what broke, kept as a new lesson beside this one",
};

// --- lesson_* ---

// worded: Simon, 23 Dec 2026
export const LESSON_LIST_WHEN = (cue: string): string =>
  `when: ${cue}`;

// worded: Simon, 23 Dec 2026
export const LESSON_LIST_HELPED = (uses: number): string =>
  `helped ${uses === 1 ? "once" : `${uses} times`}`;

// worded: Simon, 23 Dec 2026
export const LESSON_LIST_WRONG = (wrong: number): string =>
  `wrong ${wrong === 1 ? "once" : `${wrong} times`}`;

// worded: Simon, 23 Dec 2026
export const LESSON_EVIDENCE_NOT_LIST = "it is not a list of {t, id}";

// worded: Simon, 23 Dec 2026
export const LESSON_EVIDENCE_ITEM = "an item is not {t, id}";

// worded: Simon, 23 Dec 2026
export const LESSON_EVIDENCE_BAD_TABLE = `t must be one of ${LESSON_EVIDENCE_TABLES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const LESSON_EVIDENCE_BAD_ID = "id must be a memory's id";
