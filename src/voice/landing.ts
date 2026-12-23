import { LANDING_CHOICES, ANSWER_MAX } from "../shared/constants";

/**
 * Voice: landing questions and landing_answer. The one question orient may ask.
 */

// --- landing_answer ---

// worded: Simon, 23 Dec 2026
export const LANDING_ANSWER_DESCRIPTION =
  "Answer the one question your landing asked you, by its id. choice answered (with answer, in your words), dont_know, " +
  "nothing_changed, or not_now (it may be asked again another day). Any of these is a full answer; a question answered, " +
  "dont_know or nothing_changed is not asked again. What you say is kept as looked back on today, never as what you knew " +
  "then, and changes nothing the question is about, except that answered on a link the daemon proposed confirms it. " +
  "Give only id to read the question again.";

// worded: Simon, 5 Oct 2026
export const LANDING_REFUSED = (why: string): string => `tend: ${why}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const LANDING_NEEDS_ID = "id needs the question's number, as your landing showed it";

// worded: Simon, 5 Oct 2026
export const LANDING_BAD_CHOICE = `choice must be one of ${LANDING_CHOICES.join(", ")}`;

// worded: Simon, 5 Oct 2026
export const LANDING_ANSWER_NOT_WORDS = "answer must be words";

// worded: Simon, 5 Oct 2026
export const LANDING_NEEDS_CHOICE =
  `your words need a choice with them (${LANDING_CHOICES.join(", ")}), and were not kept; give them again with one`;

// worded: Simon, 5 Oct 2026
export const KEPT_ANSWERED = (id: number, answer: string): string =>
  `Kept, as looked back on today (question #${id}): "${answer}".`;

// worded: Simon, 5 Oct 2026
export const KEPT_LINK = (linkId: number, from: string, to: string, kind: string | null): string =>
  ` Link #${linkId}, ${from} → ${to}${kind ? ` (${kind})` : ""}: the daemon proposed it; you've confirmed it.`;

// worded: Simon, 5 Oct 2026
export const KEPT_DONT_KNOW = (id: number): string => `Kept: you don't know (question #${id}). It will not be asked again.`;

// worded: Simon, 5 Oct 2026
export const KEPT_NOTHING_CHANGED = (id: number): string =>
  `Kept: nothing changed (question #${id}). It will not be asked again.`;

// worded: Simon, 5 Oct 2026
export const KEPT_NOT_NOW = (id: number): string =>
  `Not now (question #${id}). It may be asked again another day, after the questions not yet asked.`;

// worded: Simon, 5 Oct 2026
export const KEPT_WORDS = (answer: string): string => ` Your words are kept with it: "${answer}".`;

// worded: Simon, 5 Oct 2026
export const QUESTION_ANSWERED = (choice: string): string => `(Answered already: ${choice}.)`;

// --- landing question ---

// ---------------------------------------------------------------------------
// The words. Each string is one constant, so Simon can reword it in one place.
// ---------------------------------------------------------------------------

// worded: Simon, 5 Oct 2026
export const QUESTION_LINE = (body: string, how: string): string => `**One question, if you want it:** ${body} ${how}`;

// worded: Simon, 5 Oct 2026
export const HOW_TO_ANSWER = (id: number): string =>
  `tend {action: "answer", id: ${id}, choice: answered | dont_know | nothing_changed | not_now, answer?}. ` +
  "Any of these is a full answer. Whatever you say is kept as looked back on today, not as what you knew then.";

// worded: Simon, 11 Oct 2026
export const HOW_TO_ANSWER_LINK = (id: number): string =>
  `tend {action: "answer", id: ${id}, choice: answered | dont_know | nothing_changed | not_now, answer?}. ` +
  "answered confirms the link, with your answer as why; any other choice leaves it as it is. " +
  "Any of these is a full answer. Whatever you say is kept as looked back on today, not as what you knew then.";

// worded: Simon, 5 Oct 2026
export const ASK_RESTATES = (dayA: string, a: string, aId: string, dayB: string, b: string, bId: string, own: boolean): string =>
  `${own ? `On ${dayA} you wrote` : `On ${dayA} this was kept`}: "${a}" (#${aId}). On ${dayB}: "${b}" (#${bId}). ` +
  "Did something change between them?";

// worded: Simon, 5 Oct 2026
export const ASK_SPINE_ADDED = (day: string, said: string, id: string): string =>
  `On ${day} your spine gained "${said}" (spine #${id}). No reason was kept with it. Is there one you know?`;

// worded: Simon, 5 Oct 2026
export const ASK_SPINE_LEFT = (day: string, said: string, id: string, since: string): string =>
  `On ${day} "${said}" (spine #${id}, there since ${since}) left your spine. No reason was kept with it. Is there one you know?`;

// worded: Simon, 23 Dec 2026
export const ASK_COMPASS = (day: string, compassId: string, before: string, wBefore: string, after: string, wAfter: string): string =>
  `On ${day} you changed value #${compassId}. Before: "${before}" (weight ${wBefore}). After: "${after}" (weight ${wAfter}). ` +
  "No reason was kept with it. Did something change between them?";

// worded: Simon, 5 Oct 2026
export const ASK_CHANGE = (day: string, kind: string, what: string, id: string): string =>
  `On ${day} you kept a change in you: ${kind} "${what}" (change #${id}). No reason was kept with it. Is there one you know?`;

// worded: Simon, 5 Oct 2026
export const CHANGE_NO_KIND = "changed";

// worded: Simon, 23 Dec 2026
export const ASK_DUE = (made: string, claim: string, id: string, by: string): string =>
  `On ${made} you claimed "${claim}" (claim #${id}), by ${by}. It is past its date and still open. How did it go? ` +
  "Only edit {action: \"claim_resolved\"} closes it; an answer here is kept beside it.";

// worded: Simon, 5 Oct 2026
export const RESOLVED_HOW: Record<string, string> = {
  held: "held", failed: "failed", withdrawn: "was withdrawn", contested: "was contested",
};

// worded: Simon, 23 Dec 2026
export const ASK_LESSON = (day: string, id: string, claim: string, how: string, lesson: string): string =>
  `On ${day} claim #${id} "${claim}" ${how}, and you kept a lesson from it: "${lesson}". ` +
  "Nothing it was checked against was kept. Do you know what the lesson rests on?";

// worded: Simon, 5 Oct 2026
export const ASK_LINK = (linkId: string, from: string, to: string, kind: string): string =>
  `The daemon proposed link #${linkId}: ${from} ${kind} ${to}. Is it so?`;

// worded: Simon, 11 Oct 2026
export const ASK_LINK_KEPT_DESPITE = (linkId: string, from: string, to: string): string =>
  `The daemon proposed link #${linkId}: ${from} overturned ${to}, and you keep ${to} all the same. Is it so?`;

// worded: Simon, 5 Oct 2026
export const LINK_END_SAID = (name: string, day: string, words: string): string => `${name} (${day}) "${words}"`;

// worded: Simon, 5 Oct 2026
export const LINK_RESTS_ON = "rests on";

// worded: Simon, 5 Oct 2026
export const UNKNOWN_DAY = "a day not recorded";

// worded: Simon, 5 Oct 2026
export const NO_WEIGHT = "none";

// worded: Simon, 5 Oct 2026
export const QUESTION_GONE = (id: number): string =>
  `What question #${id} asked about is not there any more; it will not be asked again.`;

// worded: Simon, 5 Oct 2026
export const NO_SUCH_QUESTION = (id: number): string => `there is no question #${id}`;

// worded: Simon, 5 Oct 2026
export const ALREADY_ANSWERED = (id: number, choice: string, day: string): string =>
  `question #${id} was answered already, ${choice}, on ${day}`;

// worded: Simon, 5 Oct 2026
export const SUBJECT_ANSWERED = (day: string, choice: string): string =>
  `what it asks about was answered already, ${choice}, on ${day}`;

// worded: Simon, 5 Oct 2026
export const SUBJECT_ANSWERED_JUST_NOW = "what it asks about was answered a moment ago, by another answer";

// worded: Simon, 5 Oct 2026
export const NEEDS_ANSWER = "answered needs answer, in your words";

// worded: Simon, 5 Oct 2026
export const ANSWER_TOO_LONG = `answer is longer than ${ANSWER_MAX} characters`;

// worded: Simon, 5 Oct 2026
export const ANSWER_NOT_THE_MIND = (actor: string): string => `only the mind answers (not ${actor})`;

// --- landing_answer ---

/** landing_answer: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const LANDING_ANSWER_PARAMS = {
  // worded: Simon, 23 Dec 2026
  id: "The question's number, as your landing showed it",
  // worded: Simon, 5 Oct 2026
  choice: "answered, dont_know, nothing_changed or not_now. Leave out, with no answer, to read the question again",
  // worded: Simon, 5 Oct 2026
  answer: `Your words: required with answered, and kept with any other choice too (at most ${ANSWER_MAX} characters)`,
};
