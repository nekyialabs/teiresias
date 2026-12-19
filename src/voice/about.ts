/**
 * Voice: about. How the mind is told what a memory is about (memory_entities, 0011): the `about` parameter, the lines a write adds to
 * its reply, the edits that add, remove and decline, and "About this:" under a thing.
 */

import { ABOUT_MAX } from "../shared/constants";
import { toolSaid } from "./shape";

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_PARAM =
  "Optional: what this is about, by name: a list of names, or {name, weight 0 to 1, new: entity_type}. The first is the main one; " +
  "aliases work. A name that is not a thing yet is not made unless you give new.";

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_PARAM_FREE_TEXT =
  " A plain string stays the free-text about it always was (it also links, if it is exactly the name of a thing).";

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_EDIT_PARAMS = {
  add: "Add what this memory is about, by name: a list of names or {name, weight 0 to 1, new: entity_type}. The first is the main one unless it gives a weight.",
  remove: "Take names off what this memory is about: a list of names. A link read from the words is declined instead, so it is not offered again.",
  decline: "Decline links read from the words: a list of names. They stay as declined and are not offered again. A link you wrote yourself is removed, not declined.",
};

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_SHAPE_PARAMS = {
  t: "about_add, about_remove, about_decline: the kind of memory (lessons, predictions, inner_entries, events, threads, tensions, identity, compass, images, relational_state, observations, journals).",
  id: "about_add, about_remove, about_decline: the memory's id.",
  names: "about_add, about_remove, about_decline: the things, by name: a list of names, or {name, weight 0 to 1, new: entity_type}.",
  role: "about_add: about (default) or mentions.",
};

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_SHAPE ="about is a list of names, each a name or {name, weight, new}.";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_EMPTY = "about is empty: give the names it is about.";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_TOO_MANY = (n: number): string => `about has ${n} names; ${ABOUT_MAX} is the most.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_BAD_WEIGHT = (name: string): string => `about: the weight of '${name}' must be a number from 0 to 1.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_BAD_NEW = (name: string, types: readonly string[]): string =>
  `about: new for '${name}' must be one of ${types.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_REFUSED = (tool: string, why: string): string => `${toolSaid(tool)}: about not kept. ${why} Nothing was written.`;

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_KEPT = (names: string[]): string => `About: ${names.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NAMED = (name: string, weight: number, via: string | null, made: boolean): string =>
  `${name} (${Number(weight.toFixed(2))})${via ? `, as '${via}'` : ""}${made ? ", made now" : ""}`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_OFFER = (name: string): string =>
  `'${name}' isn't a thing yet — create new: about [{name: ${JSON.stringify(name)}, new: "<type>"}], type one of person, place, project, concept, object, ...`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NEW_IGNORED = (name: string, entity: string): string =>
  `'${name}' is already a thing (${entity}), so new was ignored.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_FAILED = "About could not be kept this time; what you wrote is kept.";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NOTHING = "About not kept: nothing was written for it to be about.";

// --- editing ---

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_EDIT_NEEDS_NAMES = (field: string): string => `${field} takes the names to change: a list of names.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_EDIT_ALONE = "about_add, about_remove and about_decline stand alone: change the words in another call. Nothing was written.";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NO_MEMORY = (label: string): string => `No ${label} found, so nothing was changed.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_BAD_TABLE = (allowed: readonly string[]): string => `t must be one of ${allowed.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_BAD_ID = (t: string): string => `id must be the number of a ${t} row (or its text id).`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_BAD_ROLE = "role must be about or mentions.";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_DONE_ADDED = (label: string, names: string[]): string => `${label}: now about ${names.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_DONE_MENTIONS = (label: string, names: string[]): string => `${label}: now mentions ${names.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_DONE_REMOVED = (label: string, names: string[]): string => `${label}: no longer about ${names.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_DONE_DECLINED = (label: string, names: string[]): string => `${label}: declined ${names.join(", ")}; not offered again.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NOT_LINKED = (label: string, names: string[]): string => `${label} was not linked to ${names.join(", ")}.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_DECLINE_IS_YOURS = (names: string[]): string =>
  `${names.join(", ")}: you wrote that link yourself, so remove it instead of declining it.`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_NOTHING_CHANGED = "Nothing changed.";

// --- About this: ---

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_THIS_HEADING = "About this:";
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_THIS_LINE = (kind: string, id: string, role: string, weight: number, derived: boolean, words: string): string =>
  `· ${kind} #${id} (${role === "mentions" ? "mentions " : ""}${Number(weight.toFixed(2))}${derived ? ", read from the words" : ""}): ${words}`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_THIS_MORE = (n: number): string => `· ...(${n} more)`;

// --- threads and tensions (links round 1) ---

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_ONLY_ON_ADD = (tool: string): string =>
  `${toolSaid(tool)}: about goes with add, the call that makes one. To link one that is there, use edit {action: "about_add"} with t and id.`;

// --- mind_link list: what the memory is about (links round 1) ---

// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_LIST_HEADING = (label: string): string => `${label} is about:`;
// worded: DRAFT (Fable), awaiting Simon
export const ABOUT_LIST_LINE = (entity: string, role: string, weight: number, status: string, derived: boolean): string =>
  `· ${entity} (${role === "mentions" ? "mentions " : ""}${Number(weight.toFixed(2))}, ${status}${derived ? ", read from the words" : ""})`;

// --- mind_link list: a link read from the words can be declined (links round 2) ---

// DRAFT: awaiting Simon's voice pass
// worded: DRAFT (Fable), awaiting Simon
/** Under the about rows of a memory that has one read from the words (the name pass's stands at once): how to say no to it. */
export const ABOUT_LIST_DECLINE = (table: string, id: string): string =>
  `A link read from the words counts until you decline it: edit {action: "about_decline", t: "${table}", id: ${id}, names: ["<thing>"]}. It stays as declined and is not made again.`;

// --- ritual_tend: About offers (links round 1) ---

// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_HEADING = (shown: number, total: number): string =>
  `### About offers (${shown}${total > shown ? ` of ${total}` : ""})\n`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_INTRO =
  "_A pass read these from the words and offered them. They are not yours until you say so: accept makes the link yours, decline keeps it from being offered again._\n\n";
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_ROW = (id: string | number, memory: string, entity: string, role: string, weight: number, by: string, words: string): string =>
  `**about #${id}** ${memory} → ${entity} (${role === "mentions" ? "mentions " : ""}${Number(weight.toFixed(2))}), offered by ${by}\n  "${words}"\n\n`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_MORE = (n: number): string => `· ...(${n} more: search {view: "thing", survey: "proposed"})\n\n`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_ACTION =
  `  {action:'about_accept', about_id} → the offered link becomes yours; {action:'about_decline', about_id} → declined, and not offered again\n`;
// worded: DRAFT (Fable), awaiting Simon
export const RITUAL_TEND_ABOUT_ID = "Required for about_accept and about_decline: the offer's number, from \"about #N\" in the list (also search {view: \"thing\", survey: \"proposed\"}).";
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_NEEDS_ID =(action: string): string => `tend {action: "${action}"} needs about_id (the number after "about #" in the list).`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_MINDS_ONLY = (action: string): string => `tend {action: "${action}"}: only the mind answers an about offer.`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_GONE = (id: string | number): string =>
  `No about offer #${id} is waiting for an answer (it may be answered already, or the memory or the thing it named may have been deleted: an offer goes with either). Nothing changed.`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_ACCEPTED = (id: string | number, memory: string, entity: string, role: string): string =>
  `About offer #${id} accepted: ${memory} ${role === "mentions" ? "mentions" : "is now about"} ${entity}.`;
// worded: DRAFT (Fable), awaiting Simon
export const TEND_ABOUT_DECLINED = (id: string | number, memory: string, entity: string): string =>
  `About offer #${id} declined: ${memory} is not linked to ${entity}, and it will not be offered again.`;

// --- moving an observation to another thing: mind_edit move_to (links round 1) ---

/** mind_edit's move_to, for a mind with the links switch. */
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_TO_PARAM =
  "Move this observation to another thing: its name (aliases work), its id, or {name, new: entity_type} to make the thing. It keeps its words, links and what it is about; the old thing is kept in its history. Stands alone.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_ALONE = "move_to stands alone: change the words or the weight in another call. Nothing was written.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_NEEDS_OBSERVATION = "move_to moves an observation: give observation_id (or text_match). A journal has no thing to move off.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_BAD_TARGET = "move_to is a name, an id (number or #12), or {name, new: entity_type}.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_NO_OBSERVATION = (id: number | string): string => `No observation #${id} found, so nothing was moved.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_SUPERSEDED = (id: number, by: number | string): string =>
  `Observation #${id} was superseded by #${by}, so it is history and stays where it was written. Move #${by} if it is the one on the wrong thing.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_ARCHIVED = (id: number): string =>
  `Observation #${id} rests in the deep archive. Rescue it (edit {action: "bring_back"}) first if it should be somewhere else. Nothing was moved.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_IS_GIST = (id: number, entity: string): string =>
  `Observation #${id} is a gist kept beside the memories of ${entity}, and a gist stays with the memories it gathers. Nothing was moved.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_CLOSED = (name: string, reason: string | null): string =>
  `${name} is closed${reason ? ` (${reason})` : ""}: its story is over, so nothing is moved onto it. Reopen it (shape {action: "reopen"}) first, or choose another thing.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_NO_ENTITY = (given: string): string => `No thing has the id ${given}, so nothing was moved.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_OFFER = (name: string): string =>
  `'${name}' isn't a thing yet — create new: move_to {name: ${JSON.stringify(name)}, new: "<type>"}, type one of person, place, project, concept, object, ... Nothing was moved.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_CHANGED = (id: number): string =>
  `Observation #${id} changed while it was being moved (edited, superseded, archived or moved already). Nothing was moved; look at it and try again.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_SAME =(id: number, name: string): string => `Observation #${id} is already on ${name}. Nothing changed.`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_DONE = (id: number, from: string, to: string, via: string | null, made: boolean, tail: string): string =>
  `Observation #${id} moved from ${from} to ${to}${via ? ` (as '${via}')` : ""}${made ? ", made now" : ""}. Its links, and what it is about, stay with it.${tail}`;
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_REEMBED = " Its vector is marked to be made again under the new name; the nightly backfill does it.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_REEMBED_NONE = " It has no vector yet, so it will be embedded under the new name when it gets one.";
// worded: DRAFT (Fable), awaiting Simon
export const MOVE_SOURCE_EMPTY = (from: string): string => ` ${from} has no live observations now.`;
