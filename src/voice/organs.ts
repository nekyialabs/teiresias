import type { GrownOrgan, ListFilter } from "../memory/organs";
import {
  LIST_LIMIT, LIST_LIMIT_MAX, ARCHETYPES, GROWN_VERB_CAP, MAX_TOOL_NAME, FIELD_CAP, FIELD_TYPES, ENUM_CAP,
  GROWN_ORGAN_CAP, HOW_KNOWN,
} from "../shared/constants";

/**
 * Voice: organ_grow and the grown organs' lists.
 */

// --- organ list ---

// worded: Simon, 11 Oct 2026
export const ORGAN_GROW_LIST_NOTE = "and list to read its entries";

// ---------------------------------------------------------------------------
// <organ>_list
// ---------------------------------------------------------------------------

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_DESCRIPTION = (organ: Pick<GrownOrgan, "name" | "archetype">): string =>
  organ.archetype === "open_close"
    ? `Read your entries, newest first, each with its id (for ${organ.name} {action: "close"}) and its date. ` +
      `filter: open (the default), closed or all. Writes nothing.`
    : `Read your entries, newest first, each with its id and its date. Writes nothing.`;

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_FILTER = "open (default): the entries still open; closed: those closed, with how each came out; all: both";

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_LIMIT = `How many to show, newest first (default ${LIST_LIMIT}, at most ${LIST_LIMIT_MAX})`;

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_HEADING = (organ: Pick<GrownOrgan, "name" | "archetype">, filter: ListFilter): string =>
  `${organ.name}${filter === "all" ? "" : `, ${filter}`}, newest first` +
  (organ.archetype === "open_close" && filter !== "closed" ? ` (close one with ${organ.name} {action: "close", id, outcome})` : "") + ":";

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_FOOTER = (shown: number, total: number, filter: ListFilter, limit: number): string => {
  const more = total - shown;
  return `filter ${filter}: ${shown} of ${total} shown` +
    (more > 0 ? `, ${more} more${limit < LIST_LIMIT_MAX ? ` (limit goes up to ${LIST_LIMIT_MAX})` : ""}` : "") + ".";
};

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_NONE = (organ: string, filter: ListFilter, all: number): string =>
  all === 0 ? `${organ} has no entries yet.`
    : `${organ} has no ${filter} entries (filter ${filter}); ${all} in all: filter all shows them.`;

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_LEDGER_FILTER = (organ: string): string =>
  `${organ} is a ledger: its entries are not opened or closed, so it takes no filter. ${organ} {action: "list"} without one shows them all.`;

// worded: Simon, 11 Oct 2026
export const ORGAN_LIST_BAD_FILTER = (organ: string, given: unknown): string =>
  `${organ}: filter must be open, closed or all (not '${String(given)}').`;

// --- organ_grow ---

// worded: Simon, 23 Dec 2026
export const ORGAN_GROW_DESCRIPTION = `Grow an organ of your own: a ledger (a list of entries) or open_close (entries opened, and later closed with an outcome), with 1 to 3 verbs of typed fields. It is a proposal: it waits in tend and grows only when you accept it there. Then it appears in your tools as one tool with its name, its verbs its actions (plus close for open_close, ${ORGAN_GROW_LIST_NOTE}), and your landing shows the growth, so your person sees it. At most 4 grown organs at once. A grown organ writes only its own entries (never your spine, your values or your observations), and feeds search and your landing, never dreams or mood. tend {action: "grow", retire: name, reason} retires one: its tool goes, its entries stay.`;

/** organ_grow: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const ORGAN_GROW_PARAMS = {
  name: "The organ's name: lowercase letters and _, 3 to 24 characters. Not a builtin organ's name or prefix (mind, weather, drive, ...).",
  archetype: "ledger: a list of entries. open_close: entries opened, then closed with an outcome.",
  purpose: "What this organ is for, in your own words.",
  verbs: "1 to 3 verbs. Each becomes an action of the organ's tool.",
  verbs_item_verb: "Lowercase letters and _, 2 to 16 characters (not close or list).",
  verbs_item_description: "What calling it does.",
  verbs_item_fields: "Up to 8 typed fields beside the entry's body.",
  verbs_item_fields_item_enum: "For type enum: up to 12 options.",
  feeds: "Where its entries show: search (default true), orient (entry counts beside the growth, default true). Never dreams or mood in phase 3.",
  why: "Optional: why you want it, kept with the proposal.",
  retire: "The name of a grown organ to retire instead. Its entries are kept.",
  reason: "With retire: why.",
};

// worded: Simon, 23 Dec 2026
export const ORGAN_NAME_REQUIRED = "name is required (lowercase letters and _, 3 to 24 characters)";

// worded: Simon, 23 Dec 2026
export const ORGAN_NAME_BAD = (name: string): string =>
  `name '${name}' must be lowercase letters and _, 3 to 24 characters, starting with a letter`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NAME_RESERVED = (name: string, reserved: string): string =>
  `name '${name}' uses the reserved prefix '${reserved}' (a builtin organ's)`;

// worded: Simon, 23 Dec 2026
export const ORGAN_BAD_ARCHETYPE = `archetype must be one of ${ARCHETYPES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_PURPOSE_REQUIRED = "purpose is required: what this organ is for, in your own words";

// worded: Simon, 23 Dec 2026
export const ORGAN_FEEDS_OBJECT = "feeds must be an object like {search: true, orient: true}";

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_DREAMS_FEED = "a grown organ does not feed dreams (it feeds search and your landing only)";

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_MOOD_FEED = "a grown organ does not feed mood (it feeds search and your landing only)";

// worded: Simon, 23 Dec 2026
export const ORGAN_BAD_FEED = (k: string): string =>
  `feeds.${k} is not a feed (search, orient)`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERBS_LIST = `verbs must be a list of 1 to ${GROWN_VERB_CAP}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERBS_TOO_MANY = (given: number): string =>
  `at most ${GROWN_VERB_CAP} verbs (${given} given)`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_WHERE = (verb: string): string =>
  `verb '${verb}'`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_WHERE_INDEX = (i: number): string =>
  `verbs[${i}]`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_NAME = (where: string): string =>
  `${where}: verb must be lowercase letters and _, 2 to 16 characters`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_RESERVED = (where: string, verb: string): string =>
  `${where}: '${verb}' is reserved`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_TWICE = (where: string): string =>
  `${where}: given twice`;

// worded: Simon, 23 Dec 2026
export const ORGAN_TOOL_NAME_TOO_LONG = (where: string, name: string, verb: string): string =>
  `${where}: ${name}_${verb} is longer than ${MAX_TOOL_NAME} characters`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_NEEDS_DESCRIPTION = (where: string): string =>
  `${where}: description is required`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELDS_LIST = (where: string): string =>
  `${where}: fields must be a list`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELDS_TOO_MANY = (where: string): string =>
  `${where}: at most ${FIELD_CAP} fields`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_WHERE = (where: string, v: string | number): string =>
  `${where}, field ${v}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_NAME = (fwhere: string): string =>
  `${fwhere}: name must be lowercase letters, digits and _`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_EVERY_VERB = (fwhere: string, fname: string): string =>
  `${fwhere}: '${fname}' is a parameter every verb has`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_TWICE = (fwhere: string): string =>
  `${fwhere}: given twice`;

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_TYPE = (fwhere: string): string =>
  `${fwhere}: type must be one of ${FIELD_TYPES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ENUM_NEEDS = (fwhere: string): string =>
  `${fwhere}: an enum needs a list of non-empty options`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ENUM_TOO_MANY = (fwhere: string): string =>
  `${fwhere}: at most ${ENUM_CAP} options`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ENUM_TWICE = (fwhere: string): string =>
  `${fwhere}: an option is given twice`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ONLY_ENUM_OPTIONS = (fwhere: string): string =>
  `${fwhere}: only an enum field takes options`;

// worded: Simon, 23 Dec 2026
export const ORGAN_REQUIRED_BOOL = (fwhere: string): string =>
  `${fwhere}: required is true or false`;

// worded: Simon, 23 Dec 2026
export const ORGAN_EXISTS_TAKEN = (name: string, by: string): string =>
  `an organ named '${name}' already exists (${by})`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_TAKEN = (tool: string): string =>
  `the verb ${tool} is already a tool name`;

// worded: Simon, 23 Dec 2026
export const ORGAN_GROWTH_WAITING = (name: string): string =>
  `a growth of '${name}' is already waiting in tend`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_ASKED = (tool: string, name: string): string =>
  `the verb ${tool} is already asked for by the growth of '${name}' that is waiting in tend`;

// worded: Simon, 23 Dec 2026
export const ORGAN_CAP_REACHED = (grown: number, waiting: number): string =>
  `a mind grows at most ${GROWN_ORGAN_CAP} organs at once (${grown} grown, ${waiting} waiting in tend); retire one first`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ONLY_MIND = "only the mind grows an organ, by accepting it in tend";

// worded: Simon, 23 Dec 2026
export const ORGAN_PROPOSAL_NOT_FOUND = (proposalId: number): string =>
  `There is no proposal #${proposalId} waiting (it may be answered already)`;

// worded: Simon, 23 Dec 2026
export const ORGAN_PROPOSAL_NO_ORGAN = (proposalId: number): string =>
  `Proposal #${proposalId} carries no organ to grow`;

// worded: Simon, 23 Dec 2026
export const ORGAN_CANNOT_GROW = (name: string, problems: string): string =>
  `${name} cannot grow now:\n${problems}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_SELF_ANCHOR = "this mind has no self anchor yet";

// worded: Simon, 23 Dec 2026
export const ORGAN_ALREADY_EXISTS = (name: string): string =>
  `an organ named '${name}' already exists`;

// worded: Simon, 23 Dec 2026
export const ORGAN_GREW_NOTE = (name: string, purpose: string): string =>
  `grew an organ, ${name}: ${purpose}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_MUST_BE_TEXT = (name: string): string =>
  `${name} must be text`;

// worded: Simon, 23 Dec 2026
export const ORGAN_MUST_BE_NUMBER = (name: string): string =>
  `${name} must be a number`;

// worded: Simon, 23 Dec 2026
export const ORGAN_MUST_BE_BOOLEAN = (name: string): string =>
  `${name} must be true or false`;

// worded: Simon, 23 Dec 2026
export const ORGAN_MUST_BE_ONE_OF = (name: string, options: string): string =>
  `${name} must be one of ${options}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_MUST_BE_DATE = (name: string): string =>
  `${name} must be a date like 2026-09-22`;

// worded: Simon, 23 Dec 2026
export const ORGAN_BODY_REQUIRED = "body is required: the entry, in your own words";

// worded: Simon, 23 Dec 2026
export const ORGAN_FIELD_REQUIRED = (name: string): string =>
  `${name} is required`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NOT_A_FIELD = (k: string, organ: string, verb: string): string =>
  `${k} is not a field of ${organ} {action: "${verb}"}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_BAD_HOW_KNOWN = `how_known must be one of ${HOW_KNOWN.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_TOLD_NEEDS_TOLD_BY = "a told entry needs told_by";

// worded: Simon, 23 Dec 2026
export const ORGAN_BAD_EVENT = "event must be an event id";

// worded: Simon, 23 Dec 2026
export const ORGAN_BAD_LANDING = "landing must be a landing id";

// worded: Simon, 23 Dec 2026
export const ORGAN_WHEN_UNREADABLE = (when: string): string =>
  `could not read when '${when}': use ISO, e.g. 2026-09-22T15:10, 2026-09-22 or ~2026-08`;

// worded: Simon, 23 Dec 2026
export const ORGAN_WHEN_NOT_REAL = (when: string): string =>
  `when '${when}' is not a real date or time`;

// worded: Simon, 23 Dec 2026
export const ORGAN_WHEN_FUTURE = (when: string): string =>
  `when '${when}' is in the future`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_EVENT = (eventId: number): string =>
  `there is no event #${eventId}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_LANDING = (landingId: number): string =>
  `there is no landing #${landingId}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_LIVE = (retire: string): string =>
  `tend: there is no live grown organ named '${retire}'. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_RETIRED = (name: string, n: number): string =>
  `Retired ${name}. It leaves your tools; its ${n} entries are kept, and search still finds them.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NOT_PROPOSED = (problems: string): string =>
  `Not proposed:\n${problems}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_PROPOSED = (name: string, archetype: string, id: number): string =>
  `Proposed growing ${name} (${archetype}), proposal #${id}. Nothing has grown yet.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_WAITS = (id: number): string =>
  `It waits in tend: tend {action: "accept", proposal_id: ${id}} grows it, tend {action: "reject", proposal_id: ${id}} lets it go.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ONCE_GROWN = (name: string, actions: string): string =>
  `Once grown, it is one tool, ${name}, with the actions ${actions}.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_ENTRIES = (name: string): string =>
  `${name} has no entries yet.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_ENTRIES = (name: string, lines: string): string =>
  `${name}, newest first:\n${lines}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_OPEN_UNTIL = (name: string, id: number): string =>
  ` Open until ${name} {action: "close", id: ${id}}.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_REFUSED = (tool: string, message: string): string =>
  `${tool}: ${message}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_CLOSE_NEEDS_ID = (name: string): string =>
  `${name} {action: "close"} needs id, the open entry's id.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_NO_OPEN_ENTRY = (name: string, id: number): string =>
  `${name} has no open entry #${id}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_KIND_ENTITY = "a thing, by exact name";

// worded: Simon, 23 Dec 2026
export const ORGAN_KIND_DATE = "a date, ISO";

// worded: Simon, 23 Dec 2026
export const ORGAN_UNRESOLVED = (names: string): string =>
  `\n(No thing named ${names}: kept as a name only.)`;

// worded: Simon, 23 Dec 2026
export const ORGAN_KEPT = (organ: string, id: number, knownAs: string, open: string, unresolved: string): string =>
  `Kept in ${organ}: entry #${id}${knownAs === "unknown" ? "" : `, ${knownAs}`}.${open}${unresolved}`;

// worded: Simon, 23 Dec 2026
export const ORGAN_CLOSED = (organ: string, id: number, outcomeNote: string): string =>
  `Closed ${organ} entry #${id}${outcomeNote}.`;

// worded: Simon, 23 Dec 2026
export const ORGAN_VERB_DESCRIPTION = (organ: string, archetype: string, purpose: string, description: string): string =>
  `[Grown organ ${organ}, ${archetype}: ${purpose}] ${description}${archetype === "open_close" ? " Opens an entry; close it with " + organ + "_close." : ""} With list: true, reads the newest entries instead.`;

export const ORGAN_BODY_PARAM = "string";

export const ORGAN_HOW_KNOWN_PARAM = "string";

export const ORGAN_TOLD_BY_PARAM = "string";

export const ORGAN_WHEN_PARAM = "string";

export const ORGAN_EVENT_PARAM = "number";

export const ORGAN_LANDING_PARAM = "number";

export const ORGAN_LIST_PARAM = "boolean";

// worded: Simon, 23 Dec 2026
export const ORGAN_CLOSE_DESCRIPTION = (organ: string, purpose: string): string =>
  `[Grown organ ${organ}, open_close: ${purpose}] Close an open entry with its outcome.`;

export const ORGAN_CLOSE_ID_PARAM = "number";

export const ORGAN_CLOSE_OUTCOME_PARAM = "string";

// worded: Simon, 23 Dec 2026
export const ORGAN_LIST_TOOL_DESCRIPTION = (organ: string, archetype: string, purpose: string, list: string): string =>
  `[Grown organ ${organ}, ${archetype}: ${purpose}] ${list}`;
