/**
 * The words of the first-run guide and Add a mind that depend on who is being talked about: the mind's pronouns (the
 * sentences say "she may reflect", "his days follow", "let them in"), the counter at the top, what is said under each
 * app and beside each switch. Pure (tests/dashboard-setup.test.ts); the markup only places them.
 */

import { STEPS, type StepId } from "./state";

/** The forms a sentence needs. `plural`: the verb takes "they"'s form (they land, she lands). */
export interface PronounWords {
  they: string;
  their: string;
  them: string;
  They: string;
  Their: string;
  Them: string;
  plural: boolean;
}

const cap = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const make = (they: string, their: string, them: string, plural: boolean): PronounWords => ({
  they, their, them, They: cap(they), Their: cap(their), Them: cap(them), plural,
});

const KNOWN: Record<string, PronounWords> = {
  she: make("she", "her", "her", false),
  he: make("he", "his", "him", false),
  it: make("it", "its", "it", false),
  they: make("they", "their", "them", true),
};

/**
 * The words for pronouns as they are written ("she/her", "he/him", "they/them", or whatever the person typed). Those the
 * guide knows get their own forms; anything else is spoken of as "they", which is never wrong and never someone else's.
 */
export function pronounWords(pronouns: string | null | undefined): PronounWords {
  const first = (pronouns ?? "").trim().toLowerCase().split(/[\s/,]+/)[0] ?? "";
  return KNOWN[first] ?? KNOWN.they;
}

/** A name or a phrase at the start of a sentence ("your first mind" becomes "Your first mind"). */
export const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "land" or "lands", to go with the pronoun. */
export const verb = (p: PronounWords, plural: string, single: string): string => (p.plural ? plural : single);

/** The counter at the top right: how long it takes on the first page, then "2 of 7". */
export const counterLine = (step: StepId): string => (step === "welcome" ? "about five minutes" : `${STEPS.indexOf(step) + 1} of ${STEPS.length}`);

/** The fill line at the top of the guide and of Add a mind: where the person is, as a width and as words ("3 of 7", "Who, 1 of 4"). `at` counts from 0. */
export function stepFill(at: number, total: number, label?: string): { now: number; total: number; percent: number; words: string } {
  const last = Math.max(1, total);
  const now = Math.min(last, Math.max(1, Math.floor(at) + 1));
  return { now, total: last, percent: Math.round((now / last) * 100), words: label ? `${label}, ${now} of ${last}` : `${now} of ${last}` };
}

/** What a mind's four outward switches say, as the start of a sentence about the mind ("She may search by meaning."). */
export const SEND_SAYS: Record<string, string> = {
  external_embedding: "may search by meaning.",
  external_reflection: "may reflect at night.",
  external_consolidation: "may gather small memories.",
  external_dreams: "may dream.",
};

/** The sentence under a switch for one of those, when the server's switch list does not name it. */
export const sendSays = (key: string, name: string): string => SEND_SAYS[key] ?? `${name} may use this.`;

/** What is said under the tabs about the app picked, before anything is made. */
export const APP_NOTES: Record<string, string> = {
  "claude-desktop": "Claude Desktop runs on this computer, so the local address works.",
  "claude-code": "Run it in a terminal on this computer. Add --scope user to have it in every project.",
  "claude-ai": "Claude.ai runs in the cloud and cannot reach localhost. It needs an address it can reach: see \"Headless with Tailscale\" in docs/headless.md.",
  chatgpt: "Like Claude.ai, ChatGPT needs an address it can reach from outside this computer.",
  other: "Any app that speaks MCP over HTTP. The house writes the real snippet, with the real secret in it, when you make the connector.",
};

/** Said when the consent step is reached with no Cloudflare account saved (it was skipped, or never set). */
export const skippedSendNote = (name: string): string =>
  `You skipped Cloudflare, so there is nothing for these to send to yet. Add an account later (CF_ACCOUNT_ID and CF_API_TOKEN in the settings file) and turn them on here, mind by mind. ${name} still remembers and finds things by their words.`;

/** Said under the switches when Cloudflare is saved. */
export const chosenSendNote = (name: string, their: string): string =>
  `Everything you leave off stays on this computer. You can change these any time, and ${name} is told what you chose at ${their} next landing.`;

/** The quiet line while a switch is being changed, and while a step is saving. */
export const savingDetailsLine = (name: string): string => `Saving ${name}'s details…`;
export const savingSwitchLine = (label: string): string => `Changing “${label}”…`;
export const savingReviewLine = (name: string): string => `Telling ${name} what you chose…`;
