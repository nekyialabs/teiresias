import { LESSON_MAX, EVIDENCE_TABLES } from "../shared/constants";

/**
 * Voice: predict, predict_resolve, predict_contest.
 */

// --- predict ---

// worded: Simon, 11 Oct 2026
export const EXPECT_BY = (day: string): string => ` · expect by ${day}`;

// ------------------------------------------------------------
// predict_resolve {lesson, evidence} (phase 7 n2, 0046)
// ------------------------------------------------------------

// worded: Simon, 20 Oct 2026
export const PREDICT_LESSON_KEPT = (lessonId: number): string => `Also kept as lesson #${lessonId}.`;

// worded: Simon, 20 Oct 2026
export const PREDICT_LESSON_NOT_KEPT = "(The lesson is on the claim; it could not be kept as a lesson just now.)";

// worded: Simon, 5 Oct 2026
export const PREDICT_LESSON_WITH_IT = (lesson: string): string => `Lesson kept with it: "${lesson}"`;

// worded: Simon, 5 Oct 2026
export const EVIDENCE_KEPT = (table: string, id: number): string => `Checked against: ${table} #${id}`;

// worded: Simon, 5 Oct 2026
export const PREDICT_TOO_LONG = `Not resolved: a lesson is at most ${LESSON_MAX} characters. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const EVIDENCE_WHY = {
  shape: "it is not {t, id}",
  table: `t must be one of ${EVIDENCE_TABLES.join(", ")}`,
  id: "id must be a memory's id",
} as const;

// worded: Simon, 5 Oct 2026
export const EVIDENCE_UNREAD = (why: string): string =>
  `Not resolved: evidence is {t: ${EVIDENCE_TABLES.join(" | ")}, id}, and ${why}. Nothing changed.`;

// worded: Simon, 5 Oct 2026
export const EVIDENCE_MISSING = (table: string, id: number): string =>
  `Not resolved: there is no ${table} #${id} to check it against. Nothing changed.`;

// worded: Simon, 11 Oct 2026
export const LESSON_LEARNED = (lesson: string): string => `, learned: ${lesson}`;

// --- predict ---

export const PREDICT_DESCRIPTION = "Make a dated, checkable claim about the future — the ledger of claims. Writes an open row and echoes it back. Stays open until edit {action: \"claim_resolved\"} closes it or a later remember {as: \"claim\", id} disagrees with it. Called with no claim, lists the open predictions instead, oldest first, overdue ones flagged.";

/** predict: what each parameter says. */
export const PREDICT_PARAMS = {
  claim: "The claim itself, in your own words — specific enough to be checkable",
  expect_by: "Optional date (YYYY-MM-DD) by which it should resolve — undated claims never show as overdue",
  limit: "With no claim: max results (default 50, max 100)",
};

// --- predict_resolve ---

export const PREDICT_RESOLVE_DESCRIPTION = "Close an OPEN prediction: held (came true), failed (didn't), or withdrawn (retracted before it could be checked either way). Refuses non-open claims — a claim already contested or resolved isn't reopened here. Give a lesson and what you learned is kept with the claim, and in your self-change ledger as learned; give evidence and what you checked it against is kept with it. Give a change_reason and the resolution is also kept as a change in you (self-change ledger); beside a lesson, both are kept: the change_reason as the reason, the lesson in what the change says.";

/** predict_resolve: what each parameter says. */
export const PREDICT_RESOLVE_PARAMS = {
  id: "The prediction's row id (from remember {as: \"claim\"})",
  status: "How it resolved",
  resolution: "Optional: what actually happened, in your own words",
  lesson: `Optional: what you learned from how it resolved, in your words (at most ${LESSON_MAX} characters)`,
  evidence: "Optional: what you checked it against, {t, id}",
  evidence_id: "The row id",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- predict_contest ---

export const PREDICT_CONTEST_DESCRIPTION = "Disagree with a past claim WITHOUT erasing it. Writes a brand-new prediction row (this one's own contested_by names the OLD row it disagrees with); the old row's status flips to 'contested' but its claim text is never rewritten and it is never deleted — both versions of what you thought stand, side by side. Past-me is a party to the argument, not an authority the record edits away. Give a change_reason and the change of mind is also kept as a change in you (self-change ledger, kind 'shifted', the old claim as the before).";

/** predict_contest: what each parameter says. */
export const PREDICT_CONTEST_PARAMS = {
  id: "The id of the existing prediction being contested",
  claim: "The new, disagreeing claim",
  expect_by: "Optional date (YYYY-MM-DD) for the new claim",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- predict ---

// worded: Simon, 23 Dec 2026
export const PREDICT_EXPECT_BY_STRING = "expect_by must be a date (YYYY-MM-DD)";

// worded: Simon, 23 Dec 2026
export const PREDICT_EXPECT_BY_BAD = (raw: string): string =>
  `expect_by '${raw}' doesn't look like a date (YYYY-MM-DD)`;

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTESTS = (id: number): string =>
  ` · contests #${id}`;

// worded: Simon, 23 Dec 2026
export const PREDICT_RESOLUTION_NOTE = (resolution: unknown): string =>
  ` · resolution: ${resolution}`;

// worded: Simon, 23 Dec 2026
export const PREDICT_NEEDS_CLAIM = "remember {as: \"claim\"} needs its words (text): what you expect, said so it can be checked. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const PREDICT_NOT_WRITTEN = (dateError: string): string =>
  `Not written: ${dateError}.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_FAILED = "remember {as: \"claim\"} could NOT be kept. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const PREDICT_CLAIMED = (row: string): string =>
  `Claimed: ${row}\nIt stays open until edit {action: "claim_resolved"} closes it, or a later remember {as: "claim", id} disagrees with it.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_RESOLVE_NEEDS_ID = "edit {action: \"claim_resolved\"} needs id: the claim's number. Nothing changed.";

// worded: Simon, 23 Dec 2026
export const PREDICT_NONE = (id: number): string =>
  `There is no claim #${id}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_ALREADY_CLOSED = (id: number, status: unknown): string =>
  `Claim #${id} is already '${status}', not open, and edit {action: "claim_resolved"} only closes open claims. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_RACED = (id: number): string =>
  `Claim #${id} was resolved by something else in the meantime, so nothing changed here.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTEST_NEEDS_ID = "remember {as: \"claim\", id} needs id: which claim this new one disagrees with.";

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTEST_NEEDS_CLAIM = "remember {as: \"claim\", id} needs its words (text): the new, disagreeing claim.";

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTEST_NONE = (oldId: number): string =>
  `There is no claim #${oldId} to contest. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTEST_FAILED = "remember {as: \"claim\", id} could NOT be kept. The old claim is untouched.";

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTESTED_BY = (id: number): string =>
  `contested by #${id}`;

// worded: Simon, 23 Dec 2026
export const PREDICT_MOVED = (oldId: number, id: number): string =>
  `#${oldId} stopped being open while this was written. The new claim is kept as #${id}; the old one's status was left alone.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_WAS_NOT_OPEN = (oldId: number, status: unknown): string =>
  `#${oldId} was already '${status}', not open, so its status was left as it was; only the new claim was written.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_NONE_OPEN = "No open claims: nothing is standing to be checked.";

// worded: Simon, 23 Dec 2026
export const PREDICT_RESOLVE_BAD_STATUS = (statuses: string, got: string): string =>
  `edit {action: "claim_resolved"} status must be one of ${statuses}, not '${got}'. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const PREDICT_CONTESTED = (id: number, claim: string, expectNote: string): string =>
  `Contested. New claim #${id}: "${claim}"${expectNote}\n`;

// worded: Simon, 23 Dec 2026
export const PREDICT_DISAGREES = (oldId: number, oldClaim: string, status: unknown, warning: string | null | undefined): string =>
  `Disagrees with #${oldId}: "${oldClaim}"${status === "open" && !warning ? " (now marked contested; its own words are untouched)" : ""}`;

// worded: Simon, 23 Dec 2026
export const PREDICT_OPEN_HEADING = (length: number, overdueCount: number): string =>
  `=== OPEN CLAIMS, oldest first (${length}${overdueCount ? `, ${overdueCount} overdue` : ""}) ===\n`;
