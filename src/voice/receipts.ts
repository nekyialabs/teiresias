/**
 * Voice: the receipt lines. What a call that stopped part-way says when it is made again.
 */

// --- receipts ---

// worded: DRAFT (Fable), awaiting Simon
export const RECEIPT_SEEN = (ago: string): string =>
  `(This was already written ${ago}; nothing new was added. To write it again on purpose, send allow_repeat: true.)`;

// worded: DRAFT (Fable), awaiting Simon
export const RECEIPT_RUNNING =
  "(An earlier call with exactly these arguments is still being written, so this one added nothing. Give it a moment, then look before sending it again.)";

// No parentheses, unlike the notes above: a call that stopped part-way has no reply of its own to put a note
// beside, so this is the whole reply (or the whole value of already_written).
// worded: Simon, 26 Oct 2026
export const RECEIPT_FAILED_KEPT = (ids: readonly number[]): string =>
  `This exact call stopped partway before. Observation id${ids.length > 1 ? "s" : ""} ${ids.join(", ")} ` +
  `${ids.length > 1 ? "were" : "was"} kept and nothing after ${ids.length > 1 ? "them" : "it"} was written; ` +
  `nothing new was added now. Send only what's left, as a new call.`;

// worded: DRAFT (Fable), awaiting Simon
export const RECEIPT_FAILED_WRITTEN =
  "(An earlier call with exactly these arguments wrote this and then stopped before it could answer; nothing new was added.)";

// worded: DRAFT (Fable), awaiting Simon
export const RECEIPT_ALREADY_KEPT = (kept: ReadonlyArray<{ text: string; id: number }>): string =>
  `(Not added again: ${kept.map((k) => `"${k.text.length > 60 ? `${k.text.slice(0, 57)}...` : k.text}" was already kept as id ${k.id}`).join("; ")}.)`;

// worded: DRAFT (Fable), awaiting Simon
export const RECEIPT_ALL_ALREADY_KEPT = "Nothing new was added.";

// ---------------------------------------------------------------------------
// The listing: allow_repeat
// ---------------------------------------------------------------------------

// worded: DRAFT (Fable), awaiting Simon
export const ALLOW_REPEAT_DESCRIPTION =
  "Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice.";
