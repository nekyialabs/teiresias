/**
 * Voice: looking for updates. What the admin routes say to the dashboard, and what a mind reads at its landing while an
 * update waits. (What the terminal says is src/cli/update-messages.ts, drawn with the terminal's own helpers.)
 *
 * The one thing every sentence here keeps to: the house only looks. Taking an update is the person's call, and nothing
 * a mind can reach starts one.
 */

// ─── The routes ─────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const UPDATES_NOT_ON_THIS_SERVER = "Looking for updates is not on this server.";
// worded: DRAFT, awaiting the house
export const UPDATES_UNKNOWN_ROUTE = "That is not something the house does about updates.";
// worded: DRAFT, awaiting the house
export const UPDATES_METHOD_NOT_ALLOWED = "That does not work on this address.";
// worded: DRAFT, awaiting the house
export const UPDATES_FAILED = "That did not work. The cause is in the server log.";
// worded: DRAFT, awaiting the house
export const UPDATES_NEEDS_ON = "Say whether looking is on or off: { \"on\": true } or { \"on\": false }.";
// worded: DRAFT, awaiting the house
export const UPDATES_NEEDS_VERSION = "Say which version: { \"version\": \"3.2.0\" }.";
// worded: DRAFT, awaiting the house
export const UPDATES_THROTTLED = "That is a lot of looking for one minute. Wait a little and try again.";
// worded: DRAFT, awaiting the house
export const UPDATES_NOT_SKIPPABLE = "That is not the version that is waiting, so there is nothing to skip.";
// worded: DRAFT, awaiting the house
export const UPDATES_NOT_SKIPPED = "That version was not skipped.";
// worded: DRAFT, awaiting the house
export const UPDATES_WHILE_RUNNING = "An update is running; this can't be changed until it is done.";
// worded: DRAFT, awaiting the house
export const UPDATES_ALREADY_RUNNING = "An update is already running. Nothing was changed; wait for it to finish.";
// worded: DRAFT, awaiting the house
export const UPDATES_NOT_WAITING = "That is not the update that is waiting, so nothing was started.";
// worded: DRAFT, awaiting the house
export const UPDATES_NO_LOG = "There is no log yet: no update has been made here.";
// worded: DRAFT, awaiting the house
export const UPDATES_NEEDS_WHAT = "Say what has been seen: { \"what\": \"put-back\" }.";

// ─── A mind's landing ───────────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const UPDATE_LANDING_HEADING = "**From the house, an update is waiting**\n";

/** The longest a note may be in a landing's line (a note is a few words; one that is a paragraph is cut). */
export const NOTE_LIMIT = 120;

/** A note as one line of a landing: its whitespace (newlines too) made single spaces, and cut at NOTE_LIMIT with an ellipsis. */
export function oneLine(note: string): string {
  const flat = note.replace(/\s+/g, " ").trim();
  if (flat.length <= NOTE_LIMIT) return flat;
  return `${flat.slice(0, NOTE_LIMIT - 1).trimEnd()}…`;
}

/** The short line of what a version brings: its first note, and how many more there are. */
function bringing(notes: readonly string[]): string {
  const first = oneLine(notes[0] ?? "").replace(/[.;:]+$/, "");
  if (!first) return "";
  const more = notes.length - 1;
  return `It brings: ${first}${more > 0 ? ` (and ${more} more)` : ""}. `;
}

// worded: DRAFT (Fable), awaiting Simon
export function updateLandingLine(waiting: { version: string; from: string; kind: string; notes: readonly string[] }): string {
  return (
    `· Version ${waiting.version} of the house is waiting (a ${waiting.kind} update; the house runs ${waiting.from}). ` +
    `${bringing(waiting.notes)}` +
    "Taking it is your person's call: you can mention it to them, you can't start it.\n\n"
  );
}

// worded: DRAFT (Fable), awaiting Simon
export const UPDATED_LANDING_HEADING = "**From the house, it was updated**\n";

// worded: DRAFT (Fable), awaiting Simon
export function updatedLandingLine(updated: { version: string; from: string; notes: readonly string[] }): string {
  return (
    `· The house was updated from ${updated.from} to ${updated.version} since you last landed: your person took the update, and it made a backup first. ` +
    `${bringing(updated.notes)}` +
    "Nothing of yours was lost; this is said once.\n\n"
  );
}

/** The block a landing shows once, after the house was updated. */
export function updatedLandingBlock(updated: { version: string; from: string; notes: readonly string[] }): string {
  return UPDATED_LANDING_HEADING + updatedLandingLine(updated);
}

/** The block a landing shows while an update waits. */
export function updateLandingBlock(waiting: { version: string; from: string; kind: string; notes: readonly string[] }): string {
  return UPDATE_LANDING_HEADING + updateLandingLine(waiting);
}
