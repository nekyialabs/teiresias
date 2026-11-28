/**
 * Step 5 and Add a mind: who a mind is as it starts. The same form for the first mind (`teiresias init` already made
 * it, so its details are filled in) and for a new one. The checks are the server's (src/minds/names.ts `checkDetails`);
 * the server has the last word.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import { HUE_DOT, isHueName } from "../hues";
import { HUE_NAMES, type HueName } from "../types";

export const NAME_MAX = 60;
export const PRONOUNS_MAX = 40;
export const WITH_MAX = 200;

/** The pronouns offered as buttons; "something else…" opens a field. */
export const PRONOUN_CHOICES = ["she/her", "he/him", "they/them"] as const;

export interface MindForm {
  name: string;
  with: string;
  /** The pronouns as they will be sent. */
  pronouns: string;
  /** "something else…" is chosen: the pronouns are typed. */
  customPronouns: boolean;
  timezone: string;
  hue: HueName | null;
}

/** This browser's time zone, the default for a mind that lives where its person does. */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isTimezone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The colour to start on: the first that no other mind has, else the first. */
export function firstFreeHue(taken: readonly string[]): HueName {
  return HUE_NAMES.find((h) => !taken.includes(h)) ?? HUE_NAMES[0];
}

/** An empty form for a new mind. */
export function newMindForm(taken: readonly string[], zone: string = browserTimezone()): MindForm {
  return { name: "", with: "", pronouns: "", customPronouns: false, timezone: zone, hue: firstFreeHue(taken) };
}

/**
 * What `init` puts in the settings when it is not told otherwise (src/voice/cli.ts `DEFAULT_MIND_NAME`,
 * `DEFAULT_PRONOUNS`; tests/dashboard-setup.test.ts holds them equal). A name or pronouns that are these were not
 * chosen by anyone, so they are not offered back as if they had been.
 */
export const INIT_DEFAULT_NAME = "Mind";
export const INIT_DEFAULT_PRONOUNS: readonly string[] = ["they", "they/them"];

/**
 * The form for the first mind. `init` already made it, and what it was told (`init --name Wren`, `--timezone`) is the
 * mind's current details as the setup state reports them: those are the starting point, whether or not the guide has
 * written the details yet. Only what init filled in by default is left for the person: the placeholder name "Mind",
 * the default pronouns. The zone is this browser's only when the mind has none.
 */
export function firstMindForm(
  mind: { name: string | null; pronouns: string | null; timezone: string | null; hue: string | null; with: string | null; detailed: boolean },
  zone: string = browserTimezone(),
): MindForm {
  const name = mind.name?.trim() ?? "";
  const chosen = mind.pronouns?.trim() ?? "";
  // Details the guide has written are the person's whatever they say; init's own defaults are not.
  const nameKept = name !== "" && (mind.detailed || name !== INIT_DEFAULT_NAME);
  const pronounsKept = chosen !== "" && (mind.detailed || !INIT_DEFAULT_PRONOUNS.includes(chosen.toLowerCase()));
  const pronouns = pronounsKept ? chosen : "";
  return {
    name: nameKept ? name : "",
    with: mind.with ?? "",
    pronouns,
    customPronouns: pronouns !== "" && !(PRONOUN_CHOICES as readonly string[]).includes(pronouns),
    timezone: mind.timezone?.trim() || zone,
    hue: isHueName(mind.hue) ? mind.hue : "amber",
  };
}

const count = (s: string): number => [...s.trim()].length;
const LINE_BREAKS = new RegExp(`[\u0000-\u001f\u007f-\u009f${String.fromCharCode(0x2028, 0x2029)}]`);

export interface MindCheck {
  nameProblem: string | null;
  pronounsProblem: string | null;
  timezoneProblem: string | null;
  withProblem: string | null;
  ready: boolean;
}

/** What is wrong with the form. An empty name is "not ready", not an error to shout about. */
export function checkMindForm(form: MindForm): MindCheck {
  const nameProblem = LINE_BREAKS.test(form.name) ? "A name is one line." : count(form.name) > NAME_MAX ? `At most ${NAME_MAX} characters.` : null;
  const pronounsProblem = LINE_BREAKS.test(form.pronouns) ? "Pronouns are one line." : count(form.pronouns) > PRONOUNS_MAX ? `At most ${PRONOUNS_MAX} characters.` : null;
  const timezoneProblem = isTimezone(form.timezone.trim()) ? null : "That is not a time zone name. It looks like Europe/London.";
  const withProblem = LINE_BREAKS.test(form.with) ? "One line." : count(form.with) > WITH_MAX ? `At most ${WITH_MAX} characters.` : null;
  return {
    nameProblem,
    pronounsProblem,
    timezoneProblem,
    withProblem,
    ready:
      form.name.trim() !== "" && nameProblem === null && form.pronouns.trim() !== "" && pronounsProblem === null &&
      timezoneProblem === null && withProblem === null && form.hue !== null,
  };
}

/** The body of PUT /api/admin/minds/<slug>/details and of POST /api/admin/minds (a blank "with" is left out). */
export function detailsBody(form: MindForm): Record<string, string> {
  const body: Record<string, string> = {
    name: form.name.trim(),
    pronouns: form.pronouns.trim(),
    timezone: form.timezone.trim(),
    hue: form.hue ?? HUE_NAMES[0],
  };
  if (form.with.trim()) body.with = form.with.trim();
  return body;
}

/** A hue's colour and its name as a person says it, for the picker; `taken` is a colour another mind already has. */
export const hueChoices = (taken: readonly string[]): Array<{ hue: HueName; colour: string; label: string; taken: boolean }> =>
  HUE_NAMES.map((hue) => ({ hue, colour: HUE_DOT[hue], label: hue.charAt(0).toUpperCase() + hue.slice(1), taken: taken.includes(hue) }));

/** Said when the first mind has already landed: its identity is its own. */
export const landedWords = (name: string): string =>
  `${name} has already landed, so who ${name} is now belongs to ${name}. It can change its own name and pronouns; the house does not do it from outside.`;
