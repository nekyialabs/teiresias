import { SELF_ANCHOR_REFUSAL } from "./common";

/**
 * Voice: graph_*. Looking at the network of memories.
 */

// --- graph_survey ---

// worded: Simon, 23 Dec 2026
export const SURVEY_TOTAL = (shown: number, total: number): string =>
  shown < total ? `Total: ${shown} of ${total} things` : `Total: ${shown} things`;

// --- graph_look ---

export const GRAPH_LOOK_DESCRIPTION = "Read the entity graph. mode look (default): Read one entity — observations and relations. Surfaces a 'felt charge' line (entities.affect_valence/arousal, Gate F) when the entity has ≥1 emotion-tagged observation. PERSON RULE (Gate N #2): if the entity's type is person/peer_ai/self, this returns a graph skeleton ONLY (name, type, relation edges, observation count) plus a pointer to search {view: \"person\"} — never observation content, relational warmth, or the affect line. Bonds owns the felt read of people. mode walk: Traverse the entity graph's shape. view=sparse (entities with content but no relations — default), disconnected (0 relations), hubs (most-connected), empty (0 active obs), connections (relation neighborhood for one named entity). Returns ranked list with names, types, obs/rel counts, sample content. mode survey: List all entities, optionally filtered by type or context.";

/** graph_look: what each parameter says. */
export const GRAPH_LOOK_PARAMS = {
  mode: "Default look.",
  name: "look: the entity to read (required). walk with view connections: the entity to inspect.",
  context: "look: context to search in. survey: filter by context.",
  view: "Which lens. Default: sparse.",
  entity_type: "Filter by type (person, concept, project, etc.)",
  limit: "walk: max results (default 25, max 200). survey: max results (default 50).",
};

// --- graph_shape ---

export const GRAPH_SHAPE_DESCRIPTION = "Entity surgery — set salience, edit properties, merge duplicates, keep or drop another name (alias_add, alias_remove), date an existing relation (relation_date), bulk-archive by age (absorbs mind_entity). Note (C-2, collision-audit.md): `archive_old` sets entities.salience = 'archive' — a salience TIER on the entity, a DIFFERENT mechanism from observations.archived_at (the observation-level timestamp Surgery's search {view: \"deep\"} owns). Same word, unrelated columns/tables — don't expect archived_at-style recoverability semantics here.";

/** graph_shape: what each parameter says. */
export const GRAPH_SHAPE_PARAMS = {
  action: "Action to perform",
  entity_id: "Entity ID to modify",
  entity_name: "Entity name (alternative to ID)",
  context: "Context for entity lookup",
  // worded: DRAFT (Fable; part reworded by Simon 23 Dec 2026), awaiting Simon
  salience: "New salience level (for salience): foundational, active, background or archive. To archive many things by age, use action 'archive_old'.",
  new_name: "New name (for rename)",
  new_type: "New type of thing (for rename)",
  new_context: "New context (for rename)",
  merge_into_id: "The thing to merge into, by id (for merge)",
  merge_from_id: "The thing to merge from, by id (it is removed) (for merge)",
  // worded: DRAFT (Fable; part reworded by Simon 23 Dec 2026), awaiting Simon
  older_than_days: "Archive things nothing has happened on for X days (no memory written, touched, sat with or linked on it, no relation, nothing said to be about it), a whole number of at least 1; 30 if left out (for archive_old). The anchored self is never archived.",
  entity_type_filter: "Only archive things of this type (for archive_old)",
  alias: "The other name (for alias_add, alias_remove)",
  relation_id: "The relation's id, r#N in search {view: \"thing\"} (for relation_date)",
  happened_at: "For relation_date: when it began or held, ISO (2026, 2026-03, 2026-03-14). null clears the date",
  happened_until: "For relation_date: when it ended. null clears it",
  happened_precision: "For relation_date: minute, hour, day, month, year or era. null: as written",
};

// --- entity ---

// worded: Simon, 23 Dec 2026
export const ENTITY_NOT_FOUND_MERGED = (merged: string): string =>
  `There is no such thing${merged || ". Nothing changed."}`;

// worded: Simon, 23 Dec 2026
export const ENTITY_NOT_FOUND = "There is no such thing. Nothing changed.";

// worded: Simon, 23 Dec 2026
export const ENTITY_BAD_SALIENCE = "salience must be foundational, active, background or archive. Nothing changed.";

// worded: Simon, 23 Dec 2026
export const ENTITY_SALIENCE_SET = (name: string, salience: string, was: string): string =>
  `${name}'s salience is now '${salience}' (was '${was}')`;

// worded: Simon, 23 Dec 2026
export const ENTITY_NO_CHANGES = "Nothing to change was given. Nothing changed.";

// worded: Simon, 23 Dec 2026
export const ENTITY_RENAME_TAKEN = (name: string, otherId: number): string =>
  `'${name}' is already the name of another thing (#${otherId}). Nothing changed. To bring the two together, merge them.`;

// worded: Simon, 23 Dec 2026
export const ENTITY_UPDATED = (id: string, changes: string): string =>
  `Updated thing #${id}:\n${changes}`;

// worded: Simon, 23 Dec 2026
export const ENTITY_MERGE_NEEDS_IDS = "shape {action: \"merge\"} needs merge_from_id and merge_into_id. Nothing changed.";

// worded: Simon, 23 Dec 2026
export const ENTITY_MERGE_SAME = "merge_from_id and merge_into_id are the same thing, so there is nothing to merge.";

// worded: Simon, 23 Dec 2026
export const ENTITY_MERGE_SOURCE_MISSING = (mergeFromId: number): string =>
  `There is no thing #${mergeFromId} to merge from. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ENTITY_MERGE_TARGET_MISSING = (mergeIntoId: number): string =>
  `There is no thing #${mergeIntoId} to merge into. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ENTITY_SELF_ANCHOR = (fromName: string, mergeFromId: number): string =>
  `'${fromName}' (#${mergeFromId}) ${SELF_ANCHOR_REFUSAL}`;

// worded: Simon, 23 Dec 2026
export const ENTITY_MERGED = (fromName: string, mergeFromId: number, intoName: string, mergeIntoId: number, observationsMoved: number, dropped: string): string =>
  `Merged '${fromName}' (#${mergeFromId}) into '${intoName}' (#${mergeIntoId})\nMoved ${observationsMoved} observations`
  + dropped;

// worded: Simon, 23 Dec 2026
export const ENTITY_OF_TYPE = (typeFilter: string): string =>
  ` of type '${typeFilter}'`;

// worded: Simon, 23 Dec 2026
export const ENTITY_SELF_NO_ARCHIVE = (name: string): string =>
  `${name} is the anchored self, so it is not archived. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ENTITY_ARCHIVE_BAD_DAYS = "older_than_days must be a whole number of at least 1. Nothing was archived.";

// worded: Simon, 23 Dec 2026
export const ENTITY_ARCHIVED_OLD = (n: number, typeDesc: string, olderThanDays: number): string =>
  `Archived ${n} thing${n === 1 ? "" : "s"}${typeDesc} that nothing has happened on for ${olderThanDays} days`;

// worded: Simon, 23 Dec 2026
export const ENTITY_UNKNOWN_ACTION = (action: string): string =>
  `shape has no action '${action}'. Use merge, alias_add, alias_remove, salience, archive_old, relation_date, close, reopen, names, name_allow, name_unallow, always_here, not_always_here, words, word_add or word_remove. Nothing changed.`;

// --- aliases (alias_add, alias_remove) ---

// worded: Simon, 23 Dec 2026
export const ALIAS_ADD_NEEDS = "alias_add needs the thing (entity_id or entity_name) and the alias.";

// worded: Simon, 23 Dec 2026
export const ALIAS_REMOVE_NEEDS = "alias_remove needs the alias.";

// worded: Simon, 23 Dec 2026
export const ALIAS_ADDED = (alias: string, entity: string): string =>
  `'${alias}' is now another name for '${entity}'.`;

// worded: Simon, 23 Dec 2026
export const ALIAS_ALREADY = (alias: string, entity: string): string =>
  `'${alias}' is already another name for '${entity}'. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ALIAS_IS_A_NAME = (alias: string, owner: string): string =>
  owner === alias
    ? `'${alias}' is already the name of a thing. Nothing changed.`
    : `'${alias}' is the name of '${owner}' (apart from case and spaces). Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ALIAS_TAKEN = (alias: string, owner: string): string =>
  `'${alias}' is already another name for '${owner}'. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const ALIAS_REMOVED = (alias: string, entity: string): string =>
  `'${alias}' is no longer another name for '${entity}'.`;

// worded: Simon, 23 Dec 2026
export const ALIAS_NOT_KEPT = (alias: string, entity: string | null): string =>
  entity ? `'${alias}' is not another name for '${entity}'. Nothing changed.` : `'${alias}' is not a name you keep. Nothing changed.`;

// --- relation_date ---

// worded: Simon, 23 Dec 2026
export const RELATION_DATE_NEEDS = "relation_date needs relation_id (the r#N on a relation in search {view: \"thing\"}).";

// worded: Simon, 23 Dec 2026
export const RELATION_NOT_FOUND = (id: number): string => `There is no relation #${id}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const RELATION_NOT_OF = (id: number, entity: string): string =>
  `Relation #${id} is not one of '${entity}' relations. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const RELATION_DATED = (id: number, edge: string, when: string): string =>
  when ? `Relation #${id} (${edge}) is now dated ${when}.` : `Relation #${id} (${edge}) has no date now.`;

// worded: Simon, 23 Dec 2026
export const ALIASES_LINE = (names: string[]): string =>
  `**Also known as:** ${names.join(", ")}`;

// --- graph_look ---

// worded: Simon, 23 Dec 2026
export const GRAPH_NO_ENTITY_MATCHED = (name: string, merged: string): string =>
  `No thing matched '${name}'.${merged}`;

// worded: Simon, 23 Dec 2026
export const GRAPH_VIEW_SPARSE = "Things with 4 or more live observations and at most 1 relation: the ones most worth relating.";

// worded: Simon, 23 Dec 2026
export const GRAPH_VIEW_DISCONNECTED = "Things with no relation at all, fullest first: a lot is kept on them and nothing ties them in.";

// worded: Simon, 23 Dec 2026
export const GRAPH_VIEW_HUBS = "The things with the most relations: where yours gather.";

// worded: Simon, 23 Dec 2026
export const GRAPH_VIEW_EMPTY = "Things with no live observation: named and never spoken of, or all of it gone to the deep.";

// worded: Simon, 23 Dec 2026
export const GRAPH_CONNECTIONS_NEEDS_NAME = "search: survey connections needs name, the thing whose relations to walk.";

// worded: Simon, 23 Dec 2026
export const GRAPH_UNKNOWN_VIEW = (view: string): string =>
  `search: unknown survey '${view}'. Must be one of: sparse, disconnected, hubs, empty, connections.`;

// worded: Simon, 23 Dec 2026
export const GRAPH_NOTHING_MATCHED = (title: string, description: string): string =>
  `=== THINGS: ${title} ===\n\n${description}\n\nNothing matched.`;

// worded: Simon, 23 Dec 2026
export const GRAPH_FELT_CHARGE = (lean: string, vStr: string, aStr: string, n: number): string =>
  `felt charge: leans ${lean} (valence ${vStr}, arousal ${aStr}, from ${n})`;

// worded: Simon, 23 Dec 2026
export const GRAPH_SKELETON_HEADING = (name: string, type: string): string =>
  `=== THING: ${name} (${type}) ===\n\n`;

// worded: Simon, 23 Dec 2026
export const GRAPH_PERSON_NOTE = (name: string): string =>
  `\nThis thing is a person: search {view: "thing"} shows its structure only. For the felt read (warmth, relational state), use search {view: "person", name: "${name}"}.\n`;

// worded: Simon, 23 Dec 2026
export const GRAPH_LOOK_NEEDS_NAME = "search {view: \"thing\"} needs a name.";

// worded: Simon, 23 Dec 2026
export const GRAPH_ENTITY_NOT_FOUND = (name: string, merged: string): string =>
  `There is no thing named '${name}'.${merged}`;

// worded: Simon, 23 Dec 2026
export const GRAPH_READ_NOT_FOUND = (name: string): string =>
  `There is no thing named '${name}'.`;

// --- graph_survey ---

// worded: Simon, 23 Dec 2026
export const GRAPH_SURVEY_NONE = (context: string): string =>
  `No things have observations in the context '${context}'.`;

// worded: Simon, 23 Dec 2026
export const GRAPH_SURVEY_HEADING = (context: string): string =>
  `## Things (with observations in '${context}')\n\n`;

// worded: Simon, 23 Dec 2026
export const GRAPH_SURVEY_NONE_AT_ALL = 'No entities found.';

// --- merge ---

// worded: Simon, 21 Oct
export const MERGE_RELATIONS_DROPPED = (into: string, between: number, duplicate: number): string =>
  (between > 0 ? `\nDropped ${between} relation${between === 1 ? "" : "s"} between the two: ${between === 1 ? "it" : "they"} would have joined '${into}' to itself.` : "") +
  (duplicate > 0 ? `\nDropped ${duplicate} relation${duplicate === 1 ? "" : "s"} '${into}' now had twice (kept the oldest of each).` : "");

// --- graph_shape ---

// worded: Simon, 23 Dec 2026
export const GRAPH_CLOSE_DESCRIPTION = "close marks a thing whose story is over: its memories stay where they are, none goes to the deep on the night's clock, " +
      "and search still finds them, opens them by id and shows them in the person view, " +
      "but none rises, waits in the not-surfaced list, or is put to you in tend. reopen undoes it.";

// worded: Simon, 5 Oct 2026
export const GRAPH_CLOSE_REASON_PARAM = "For close (required): why it is closed, one line, at most 200 characters";

// --- graph_look walk unlinked, walk proposed (links round 1; a mind with the links switch) ---

/** What graph_look says each parameter is for, beyond GRAPH_LOOK_PARAMS, for a mind with links on. */
// worded: DRAFT, awaiting Simon (question open with Ariadne)
export const GRAPH_UNLINKED_PARAMS = {
  view: "Default: sparse. orphans: live memories filed under no thing (the ones to fix soon), counted by kind, then a page with the call that would put each on one; unlinked is the older name for it. " +
    "unwoven: live memories woven to no other memory (slow work, not an alarm), counted by kind, then a page with the call that would link each. " +
    "proposed: what a pass offered that you have not answered yet. " +
    "names: a dry run of the night's name pass (link_names): what it would link by the names and aliases of your things, what it skips and why. Writes nothing.",
  kind: "walk orphans, unwoven: one of journals, lessons, events, observations, things, wants, predictions (default: all).",
  order: "walk orphans, unwoven: newest (default) or oldest.",
  limit: "walk: max results (default 25, max 200). walk orphans, unwoven, proposed: rows on a page (default 10, max 50). walk names: lines in each list (default 15, max 200). survey: max results (default 50).",
  offset: "walk orphans, unwoven, proposed: rows to skip, to read the next page.",
};

/** The exact call that would link a row, by what it is. */
// worded: Simon, 23 Dec 2026
export const UNLINKED_FIX = {
  // worded: Simon, 23 Dec 2026
  about: (table: string, id: string): string => `edit {action: "about_add", t: "${table}", id: ${id}, names: ["<thing>"]}`,
  // worded: Simon, 23 Dec 2026
  link: (table: string, id: string): string => `edit {action: "link", from: {t: "${table}", id: ${id}}, to: {t: "<kind of memory>", id: <its id>}}`,
  // worded: Simon, 23 Dec 2026
  relation: (name: string): string => `edit {action: "relate", from_entity: ${JSON.stringify(name)}, to_entity: "<other thing>", relation_type: "<how>"}`,
};

// worded: Simon, 23 Dec 2026
export const UNLINKED_HEADING = (view: "orphans" | "unwoven", total: number): string =>
  view === "orphans" ? `=== THINGS: FILED UNDER NO THING — ${total} in all ===` : `=== THINGS: WOVEN TO NO OTHER MEMORY — ${total} in all ===`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_INTRO = (view: "orphans" | "unwoven"): string => view === "orphans"
  ? "Live memories filed under no thing: a journal, want, prediction or lesson about nothing, an event with no one, no place and nothing it is about, a thing with no relation and no memory about it. These are the ones to fix soon. " +
    "Every observation sits on a thing, so none is listed here. An about offer you have not answered counts as a link, so it is waiting (search {view: \"thing\", survey: \"proposed\"}), not listed. A link you declined is not a link."
  : "Live memories woven to no other memory: no confirmed link to or from another memory. This is slow work, not an alarm: links between memories are new, and most memories have none yet. " +
    "A link a pass offered and you have not confirmed does not count: a memory with only that is still listed. Things are not memories, so they are not counted here. A lesson that stands on evidence is counted as woven.";
// worded: Simon, 23 Dec 2026
export const UNLINKED_COUNT_LINE = (kind: string, unlinked: number, total: number): string => `· ${kind}: ${unlinked} of ${total}`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_PAGE_HEADING = (what: string, order: string, from: number, to: number, of: number): string =>
  `${what}, ${order} first, ${from} to ${to} of ${of}:`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_ROW = (label: string, id: string, day: string, words: string, thing?: { name: string; type: string } | null): string =>
  `${label} #${id}${thing ? ` on ${thing.name}${thing.type ? ` (${thing.type})` : ""}` : ""} · ${day || "undated"} · ${words}`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_MORE = (view: "orphans" | "unwoven", n: number, kind: string | null, order: string, offset: number): string =>
  `${n} more: search {view: "thing", survey: "${view}"${kind ? `, kind: "${kind}"` : ""}${order === "oldest" ? `, order: "oldest"` : ""}, offset: ${offset}}`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_NONE = (view: "orphans" | "unwoven"): string =>
  view === "orphans" ? "Nothing is filed under no thing: every live memory reaches a thing." : "Nothing is woven to no other memory: every live memory has a confirmed link to or from another memory.";
// worded: Simon, 23 Dec 2026
export const UNLINKED_NONE_OF = (view: "orphans" | "unwoven", kind: string): string =>
  view === "orphans" ? `No ${kind} are filed under no thing.` : `No ${kind} are woven to no other memory.`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_KIND_NOT_COUNTED = (view: "orphans" | "unwoven", kind: string): string =>
  view === "orphans"
    ? `${kind} are never filed under no thing: every observation sits on a thing, so there is nothing of them to list here. search {view: "thing", survey: "unwoven", kind: "${kind}"} lists the ones woven to no other memory.`
    : `${kind} are not memories, so none is woven to no other memory. search {view: "thing", survey: "orphans", kind: "${kind}"} lists the ones filed under no thing.`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_PAST_END = (total: number): string => `Nothing past ${total}: that is the end of the list.`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_BAD_KIND = (given: string, kinds: readonly string[]): string =>
  `search {view: "thing", survey: "orphans" or "unwoven"}: kind must be one of ${kinds.join(", ")} (or left out for all), not '${given}'.`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_BAD_ORDER = (given: string): string => `search {view: "thing", survey: "orphans" or "unwoven"}: order must be newest or oldest, not '${given}'.`;
// worded: Simon, 23 Dec 2026
export const UNLINKED_UNREAD = "search {view: \"thing\", survey}: this could not be read just now, and a guess would not help. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const PROPOSED_HEADING = (total: number): string => `=== THINGS: ABOUT OFFERS — ${total} proposed ===`;
// worded: Simon, 23 Dec 2026
export const PROPOSED_INTRO =
  "Links a pass read from the words and offered. They stand as offers until you answer. In tend, about_accept makes one yours; about_decline keeps it from being offered again.";
// worded: Simon, 23 Dec 2026
export const PROPOSED_ROW = (id: string | number, memory: string, entity: string, role: string, weight: number, by: string, words: string): string =>
  `about #${id}: ${memory} → ${entity} (${role === "mentions" ? "mentions " : ""}${Number(weight.toFixed(2))}) · by ${by}\n  ${words}`;
// worded: Simon, 23 Dec 2026
export const PROPOSED_MORE = (n: number, offset: number): string => `${n} more: search {view: "thing", survey: "proposed", offset: ${offset}}`;
// worded: Simon, 23 Dec 2026
export const PROPOSED_NONE = "No about offers are waiting.";

// --- graph_look walk names: the dry run of the night's name pass (links round 2; a mind with the links switch) ---

// worded: Simon, 23 Dec 2026
export const NAMES_HEADING = "=== THINGS: NAMES — what the night would link by name ===";
// worded: Simon, 23 Dec 2026
export const NAMES_INTRO = (on: boolean): string =>
  "A dry run: this writes nothing and sends nothing. With link_names on, the night reads your own memories for the names and aliases of your things " +
  "and links them as low-weight mentions that count at once, read from the words, and that you can decline. " +
  `link_names is ${on ? "ON" : "OFF"} for you now${on ? ": the night does this" : ": nothing is linked until the house switches it on"}.`;
// worded: Simon, 23 Dec 2026
export const NAMES_THINGS = (things: number, usable: number, skipped: number): string =>
  `${things} things; ${usable} of their names and aliases can be matched, ${skipped} are skipped.`;
// worded: Simon, 23 Dec 2026
export const NAMES_NO_SELF = "No self is anchored (spine {action: \"anchor\"}), so the night pass will not run until one is: without it your own name would be linked in nearly every row. This dry run counts as if your own name were not skipped.";
// worded: Simon, 23 Dec 2026
export const NAMES_RESCAN = (pending: boolean): string =>
  `A rescan lap is in progress: your names changed, so the night is reading older rows again with the names as they are now, after it has read the new rows${pending ? "; they changed again since, so one more lap will follow" : ""}. Links already made stay.`;
// worded: Simon, 23 Dec 2026
export const NAMES_READ_ALL = "Read every live row, so these are counts.";
// worded: Simon, 23 Dec 2026
export const NAMES_READ_SOME = (cutShort: boolean): string =>
  `Some kinds have more rows than a dry run reads, so for those it read the newest and says "about" (the count scaled up to all of that kind).${cutShort ? " It also stopped early to stay quick: those kinds are about too." : ""}`;
// worded: Simon, 23 Dec 2026
export const NAMES_KIND_HEADING = "What it would link, by kind:";
// worded: Simon, 23 Dec 2026
export const NAMES_KIND_LINE = (kind: string, rows: string, links: string, read: number, live: number, already: string, declined: string, any: boolean): string =>
  `· ${kind}: ${rows} of ${live} would gain a link (${links} links)${read < live ? ` [read ${read}]` : ""}` +
  `${any ? `; left alone: ${already} named things already linked${declined !== "0" ? `, ${declined} declined` : ""}` : ""}`;
// worded: Simon, 23 Dec 2026
export const NAMES_KIND_UNREAD = (kind: string, live: number): string => `· ${kind}: not read (out of time), ${live} live rows`;
// worded: Simon, 23 Dec 2026
export const NAMES_TOTAL = (rows: string, links: string): string => `In all: ${rows} rows, ${links} links.`;
// worded: Simon, 23 Dec 2026
export const NAMES_NOTHING = "Nothing would be linked: no live row names a thing by a name the pass can match.";
// worded: Simon, 23 Dec 2026
export const NAMES_TOP_HEADING = "Things that would gain the most:";
// worded: Simon, 23 Dec 2026
export const NAMES_TOP_LINE = (name: string, rows: number): string => `· ${name}: ${rows} rows`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOWED_HEADING = "Names you allowed, kept although they are common English words:";
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOWED_LINE = (name: string, rule: string, rows: number): string =>
  `· ${name} (${rule === "capital" ? "only with a capital" : "any case"}): in ${rows} rows`;
// worded: Simon, 23 Dec 2026
export const NAMES_SKIP_HEADING ="Skipped names your memories have, and why (they are not linked):";
// worded: Simon, 23 Dec 2026
export const NAMES_SKIP_WHY: Record<string, string> = {
  short: "under 3 letters",
  common: "a common English word",
  shared: "two or more things have this name",
  self: "your own self",
};
// worded: Simon, 23 Dec 2026
export const NAMES_SKIP_LINE = (name: string, reason: string, rows: number): string => `· ${name} (${NAMES_SKIP_WHY[reason] ?? reason}): in ${rows} rows`;
// worded: Simon, 23 Dec 2026
export const NAMES_SKIP_UNSEEN = (n: number): string => `${n} more skipped ${n === 1 ? "name appears" : "names appear"} in none of the rows read.`;
// worded: Simon, 23 Dec 2026
export const NAMES_MORE = (n: number): string => `· ...(${n} more: search {view: "thing", survey: "names", limit: <more>})`;
// worded: Simon, 23 Dec 2026
export const NAMES_NEXT =
  "Read the skips. If they are right, ask the house to switch link_names on. Any link it makes is yours to decline: " +
  `edit {action: "about_decline", t: "<kind>", id: <its id>, names: ["<thing>"]}; it stays declined and is not made again.`;

// --- graph_names: your two name lists ---

// worded: DRAFT, awaiting Simon (question open with Ariadne)
export const GRAPH_NAMES_DESCRIPTION =
  "Your two name lists, kept by you alone. The allow list (allow, unallow) holds names of your things that are also ordinary English words, " +
  "such as \"Hope\" or \"Bridge\", which the name scanner would otherwise skip; the night's name pass, the names dry run, thread tagging and the cue read it. " +
  "The always-here list (always_here, not_always_here) holds names or thing ids the cue's name hint never points at, such as the person you live with. " +
  "list shows both. Both start empty, and nothing changes until you use this.";

/** graph_names: what each parameter says. */
// worded: DRAFT, awaiting Simon (question open with Ariadne)
export const GRAPH_NAMES_PARAMS = {
  action: "list shows both lists. allow and unallow add or remove a name on the allow list. always_here and not_always_here add or remove a name or a thing on the always-here list.",
  name: "The name. Required for allow and unallow; for always_here and not_always_here, give name or thing_id.",
  thing_id: "always_here, not_always_here: a thing's id, instead of a name.",
  case: `allow: "capital" (default) matches the name only where it starts with a capital letter, "any" matches it in any case.`,
};

// worded: Simon, 23 Dec 2026
export const NAMES_LIST_HEADING = "Your name lists.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_HEADING = (n: number): string => `Allow list: ${n} ${n === 1 ? "name" : "names"} you keep although they are ordinary words.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_EMPTY = "Allow list: empty. Ordinary words that name your things are skipped by the scanner. shape {action: \"name_allow\"} adds one.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_ENTRY = (name: string, rule: string): string => `· ${name} (${rule === "capital" ? "only with a capital" : "any case"})`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_HEADING = (n: number): string => `Always-here list: ${n} ${n === 1 ? "entry" : "entries"} the cue's name hint never points at.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_EMPTY = "Always-here list: empty. The name hint may point at any thing your message names. shape {action: \"always_here\"} adds one.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_NAME = (name: string, live: boolean): string =>
  `· ${name} (${live ? "matches a thing or alias of yours now" : "no live thing or alias has this name now"})`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_ID = (id: number, thing: string | null): string =>
  thing === null ? `· thing #${id} (no live thing has this id now)` : `· thing #${id} (${thing})`;
// worded: Simon, 23 Dec 2026
export const NAMES_UNREADABLE = (list: string): string =>
  `Your ${list} is stored in a form this cannot read, so it is not shown here, and nothing here will change it: someone set it by hand. Ask whoever keeps your house to look at it, or to clear it.`;
// worded: Simon, 23 Dec 2026
export const NAMES_CUE_MODE = (mode: string): string =>
  mode === "hint"
    ? `Cue mode: hint. The name hint is in use, so the always-here list matters now. This tool does not change the mode.`
    : `Cue mode: ${mode}. The always-here list only matters in mode "hint"; until then the cue does not point at names. This tool does not change the mode.`;

// worded: Simon, 23 Dec 2026
export const NAMES_UNKNOWN_ACTION = (action: string): string =>
  `Unknown action '${action}'. Use list, allow, unallow, always_here or not_always_here. Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_NEEDS_NAME = "Give a name. Nothing changed.";
// worded: Simon, 23 Dec 2026
export const NAMES_NEEDS_ONE = "Give a name or a thing_id, not both and not neither. Nothing changed.";
// worded: Simon, 23 Dec 2026
export const NAMES_BAD_ID = "thing_id must be a whole number above 0. Nothing changed.";
// worded: Simon, 23 Dec 2026
export const NAMES_BAD_CASE = `case must be "capital" or "any". Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_FULL = (list: string, max: number): string =>
  `Your ${list} already holds ${max} entries, the most it reads. Remove one first. Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_CANNOT_WRITE = (list: string): string =>
  `Your ${list} is stored in a form this cannot read, so nothing was written: it was set by hand, and replacing it without your say would lose it. Ask whoever keeps your house to look at it. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_ADDED = (name: string, rule: string): string =>
  `Added '${name}' to your allow list, ${rule === "capital" ? "matched only where it starts with a capital" : "matched in any case"}.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_CHANGED = (name: string, was: string, rule: string): string =>
  `'${name}' was already on your allow list (${was === "capital" ? "only with a capital" : "any case"}); it is now ${rule === "capital" ? "only with a capital" : "any case"}.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_SAME = (name: string, rule: string): string =>
  `'${name}' was already on your allow list (${rule === "capital" ? "only with a capital" : "any case"}). Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_HOW_TO_WIDEN = `To match it in any case, shape {action: "name_allow"} again with case "any".`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_STILL_SKIPPED =
  "A name under 3 letters, a name two things share, and your own self are still skipped, even when allowed.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_IS_SELF = (name: string): string =>
  `'${name}' is the name of your own self, which the scanner always skips. It is on the list, and it changes nothing.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_WHEN =
  "It takes effect at once for the names dry run, thread tagging, the cue and the name hint. The night's name pass reads it at its next run, and then reads your older memories again for the names that changed.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_REMOVED = (name: string): string => `Removed '${name}' from your allow list.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALLOW_ABSENT = (name: string): string => `'${name}' is not on your allow list. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_ADDED = (what: string): string => `Added ${what} to your always-here list.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_SAME = (what: string): string => `${what} was already on your always-here list. Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_REMOVED = (what: string): string => `Removed ${what} from your always-here list.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_ABSENT = (what: string): string => `${what} is not on your always-here list. Nothing changed.`;
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_NO_MATCH = "No live thing or alias has that name now, so it points at nothing yet.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_NO_THING = "No live thing has that id now, so it points at nothing yet.";
// worded: Simon, 23 Dec 2026
export const NAMES_ALWAYS_WHEN =
  "It takes effect from the next message's hint. The hint is only used while your cue mode is \"hint\"; this tool does not change the mode.";
