/**
 * Voice: lesson triggers (docs/cue.md, "Lesson triggers"). What a mind reads when it keeps, replaces or removes the trigger of a lesson, and
 * what the answer of the triggers route says. The words the hook prints when it holds a call are in skills/teiresias/hooks/lesson-triggers.mjs
 * (one file, no dependencies), marked the same way.
 *
 * Every refusal says what was wrong and that nothing was changed.
 */

import {
  LESSON_TRIGGERS_MAX, LESSON_TRIGGER_KNOWN_MAX, LESSON_TRIGGER_KNOWN_VALUE_MAX, LESSON_TRIGGER_PATTERN_MAX,
} from "../shared/constants";

/** lesson_keep's `trigger` and `id`, as the tool lists them (only for a mind with lesson triggers on). */
// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PARAMS = {
  trigger:
    `A trigger that brings this lesson back by code when a tool call fits, with no model and no meaning: {tool, input, action?, unless_earlier?, unless_known?}. ` +
    `tool is a regular expression on the tool's name, input one on the JSON text of the call's input (each at most ${LESSON_TRIGGER_PATTERN_MAX} characters, and neither may match an empty text). ` +
    `action is "remind" (the default: the call is held once with the lesson, and the same call run again goes through) or "stop" (held every time; for the rare case where the call itself does the harm). ` +
    `unless_earlier is {tool, input}: if a call matching both was made earlier in the same turn, it does not fire. ` +
    `unless_known is {group, values}: group is a capture group of input, values the known texts; it fires only when a captured text is not in the list. ` +
    `With text, it is kept with the new lesson. With id and no text, it replaces the lesson's trigger; "remove" takes it away.`,
  id: "With trigger and no text: the lesson whose trigger to add, replace or remove (a lesson you keep, not a retired one).",
};

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_NOT_OBJECT = "trigger is an object {tool, input, action?, unless_earlier?, unless_known?}, or the word \"remove\"";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_UNKNOWN_KEY = (key: string): string =>
  `trigger has no \`${key}\`; it has tool, input, action, unless_earlier and unless_known`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PATTERN_MISSING = (where: string): string => `${where} is a regular expression and must have some text`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PATTERN_LONG = (where: string): string => `${where} is at most ${LESSON_TRIGGER_PATTERN_MAX} characters`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PATTERN_BAD = (where: string, why: string): string => `${where} is not a regular expression that compiles (${why})`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PATTERN_EMPTY = (where: string): string => `${where} matches an empty text, so it would fit every call; make it say what it is looking for`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_PATTERN_SLOW = (where: string): string =>
  `${where} repeats a group that itself repeats, which can take a very long time to match; write it without the nesting`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_ACTION_BAD = "action is \"remind\" or \"stop\"";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_UNLESS_SHAPE = (what: string): string => `${what} is {tool, input}: two regular expressions, both needed`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_KNOWN_SHAPE = "unless_known is {group, values}: group a capture group of input (1 to 9), values a list of texts";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_KNOWN_GROUP = (group: number, groups: number): string =>
  `unless_known group ${group} is not in input, which has ${groups} capture group${groups === 1 ? "" : "s"}`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_KNOWN_LONG = `unless_known holds at most ${LESSON_TRIGGER_KNOWN_MAX} values, each at most ${LESSON_TRIGGER_KNOWN_VALUE_MAX} characters`;

/** A trigger the mind wrote that cannot be kept, as lesson_keep says it. */
// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_UNREAD = (why: string, kept: boolean): string =>
  `${kept ? "Trigger not kept" : "Not kept"}: ${why}. Nothing changed.`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_OFF = "The trigger was not kept: lesson triggers are off for you.";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_FULL = `Not kept: you keep ${LESSON_TRIGGERS_MAX} triggers already, which is the most. Take one away (remember {as: "lesson"} with id and trigger "remove") first. Nothing changed.`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_NEEDS_TEXT_OR_ID = "Not kept: a trigger goes with a new lesson (give text) or with a lesson you keep (give id and no text). Nothing changed.";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_ID_WITH_TEXT = "Not kept: give text to keep a new lesson, or id to change the trigger of one you keep, not both. Nothing changed.";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_ID_BAD = "Not kept: id is the lesson's number (from remember {as: \"lesson\"}). Nothing changed.";

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_SET = (id: number, action: string, replaced: boolean): string =>
  `Lesson #${id}: trigger ${replaced ? "replaced" : "kept"}, and it will ${action === "stop" ? "stop" : "remind"} when a call fits.`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_KEPT_WITH = (action: string): string =>
  ` Its trigger is kept, and it will ${action === "stop" ? "stop" : "remind"} when a call fits.`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_REMOVED = (id: number): string => `Lesson #${id}: trigger removed. The lesson is kept.`;

// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGER_NONE_TO_REMOVE = (id: number): string => `Lesson #${id} has no trigger. Nothing was changed.`;

/** The list line's mark for a lesson that has a trigger. */
// worded: DRAFT (Fable), awaiting Simon
export const LESSON_LIST_TRIGGER = (action: string): string => (action === "stop" ? "stops a call" : "reminds on a call");

/** The triggers route: a body that is not what it takes. */
// worded: DRAFT (Fable), awaiting Simon
export const LESSON_TRIGGERS_FIRED_BAD = "Send a JSON body of the form { \"lesson_id\": 1, \"trigger_id\": 1, \"action\": \"remind\", \"session\": \"…\" }.";
