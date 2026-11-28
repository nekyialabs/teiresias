/**
 * Add a mind: the three steps (who, what they may send, connect their AI), and the creation job between the first and
 * the second. The job is the one the Careful section follows for a delete (lib/views/settings.ts: `normalizeJob`,
 * `pollDelay`, `keepPolling`); this adds the words for a create, and when to offer to clean up what was left.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import type { Leftover } from "../views/system";
import type { JobView } from "../views/settings";

/** The three steps, by name. */
export const ADD_STEPS = [
  { id: "who", label: "Who" },
  { id: "send", label: "What they may send" },
  { id: "connect", label: "Connect their AI" },
] as const;

export type AddStep = (typeof ADD_STEPS)[number]["id"];

/** Where the person is: filling in the form, the job running (or failed), the mind made, then the two steps after. */
export type AddPhase = "who" | "creating" | "send" | "connect";

/** Which of the three is current, and which are done. */
export function addProgress(phase: AddPhase): Array<{ id: AddStep; label: string; state: "done" | "now" | "later" }> {
  const at = phase === "who" || phase === "creating" ? 0 : phase === "send" ? 1 : 2;
  return ADD_STEPS.map((s, index) => ({ ...s, state: index < at ? "done" : index === at ? "now" : "later" }));
}

export const creatingTitle = (name: string): string => `Making a place for ${name}`;

/** The state of the job in a word for the page. */
export type CreateOutcome = "running" | "made" | "failed";

export function outcomeOf(job: JobView | null): CreateOutcome {
  if (!job || job.status === "running") return "running";
  return job.status === "done" ? "made" : "failed";
}

/** What a failed job says in plain words: the server's sentence, and what happened to what it had made. */
export function failureWords(job: JobView, name: string): string {
  const failedStep = job.steps.find((s) => s.status === "failed");
  const why = job.error ?? failedStep?.detail ?? "No reason was given.";
  return `${name} was not made. ${why}`;
}

/** Whether to offer "clean up what was left": the server lists a leftover for this short name. */
export const hasLeftover = (leftovers: readonly Leftover[], slug: string): boolean => leftovers.some((l) => l.slug.toUpperCase() === slug.toUpperCase());

export const CLEAN_OFFER =
  "Something this attempt made is still in the database (its login or its database). Cleaning up removes exactly those two things and nothing else, and then you can try again.";

export const NOT_BUILT_YET = "Starting from a resonant-mind export or a Teiresias backup is not built yet; a new mind starts with an empty memory.";

export const madeLine = (pronouns: string, who: string | null, timezone: string): string => `${pronouns}${who ? ` · with ${who}` : ""} · ${timezone}`;
