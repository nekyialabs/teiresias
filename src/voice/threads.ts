import type { AreaRow } from "../memory/thread-areas";
import { dMon } from "../shared/text";
import {
  THREAD_APPEND_LINE_MAX, THREAD_CONTENT_MAX, THREAD_TITLE_MAX, THREAD_PRIORITIES, AREA_NAME_MAX,
} from "../shared/constants";

/**
 * Voice: active_* and the thread areas. What the mind is carrying.
 */

// --- thread areas ---

// worded: Simon, 20 Oct 2026
export const AREA_MISSING = (ref: string): string => `There is no area "${ref}". Nothing was changed. (carry {action: "area_list"} lists your areas.)`;

// worded: Simon, 20 Oct 2026
export const AREA_AMBIGUOUS = (ref: string, matches: AreaRow[]): string =>
  `More than one area is called "${ref}" (ids ${matches.map((m) => m.id).join(", ")}). Say the id. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const AREA_EXISTS = (name: string): string => `There is already an area "${name}" there. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const AREA_CYCLE = (name: string, parent: string): string => `"${parent}" is inside "${name}", so "${name}" cannot go under it. Nothing was changed.`;

// worded: Simon, 20 Oct 2026, second batch
export const THREAD_FIELD_AREA = (path: string): string => `Area: ${path}`;

// worded: Simon, 20 Oct 2026, second batch
export const THREAD_FIELD_WAITING = (who: string, until: string | null): string => `waiting on ${who}${until ? `, until ${dMon(until)}` : ""}`;

// worded: Simon, 23 Dec 2026
export const THREAD_FIELD_PEOPLE = (names: string[]): string => `About: ${names.join(", ")}`;

// worded: Simon, 20 Oct 2026
export const THREAD_PRIORITY_DECAY_NOTE = (stored: string, days: number): string => `(${stored}, untouched ${days} days: shown as medium)`;

// --- thread dedupe ---

// worded: Simon, 11 Oct 2026
export const THREAD_DEDUPE_LOOKS_LIKE = (id: string, preview: string, pct: number): string =>
  `This looks like thread ${id} (${preview}, ${pct}%). Add to it with carry {action: "add"}, or open anyway with force: true.`;

// worded: Simon, 20 Oct 2026
export const THREAD_DEDUPE_SAME_SOURCE = (id: string, preview: string, pct: number, hours: number): string =>
  `This looks like thread ${id} (${preview}, ${pct}%), opened by the same source ${hours} hour${hours === 1 ? "" : "s"} ago. Add to it with carry {action: "add"}, or open anyway with force: true.`;

// worded: Simon, 11 Oct 2026
export const THREAD_FORCE_DESCRIPTION = "Open the thread even if it looks like one you already carry";

// worded: Simon, 11 Oct 2026
export const THREAD_DEDUPE_UNCHECKED = "(Couldn't check for a similar thread just now, so it was opened as it is.)";

// worded: Simon, 23 Dec 2026
export const THREAD_DEDUPE_KEPT_HOME =
  "(Comparing with the threads you carry is off for this mind (nothing is sent out to be embedded), so this thread was opened without being compared.)";

// --- active_* ---

// worded: Simon, 11 Oct 2026
export const THREAD_APPEND_NEEDS = "carry {action: \"add\"} needs `thread_id` and `text` (the line to add).";

// worded: Simon, 11 Oct 2026
export const THREAD_APPEND_MISSING = (id: string): string =>
  `There is no thread ${id}. Nothing was added. (search {view: "threads"} lists your open threads.)`;

// worded: Simon, 11 Oct 2026
export const THREAD_APPEND_RESOLVED = (id: string): string =>
  `Thread ${id} is resolved, so nothing was added to it. If this is something new, open it with carry {action: "open"}.`;

// worded: Simon, 11 Oct 2026
export const THREAD_APPEND_LINE_TOO_LONG = (n: number): string =>
  `That line is ${n} characters; one append takes at most ${THREAD_APPEND_LINE_MAX}. Nothing was added.`;

// worded: Simon, 11 Oct 2026
export const THREAD_APPEND_FULL = (id: string): string =>
  `Thread ${id} is already as long as a thread may grow (${THREAD_CONTENT_MAX} characters), and this line would not fit. Nothing was added. Resolve it and carry what is left as a new thread.`;

// worded: Simon, 11 Oct 2026
export const THREAD_APPENDED = (id: string, line: string): string => `Added to thread ${id}: ${line}`;

// worded: Simon, 20 Oct 2026
export const THREAD_AMENDED = (id: string): string => `Thread ${id} amended.`;

// worded: Simon, 20 Oct 2026
export const THREAD_MERGED = (from: string, into: string): string => `Thread ${from} folded into thread ${into}, and resolved as merged.`;

// worded: Simon, 20 Oct 2026
export const THREAD_FILED = (id: string, area: string): string => `Thread ${id} filed under "${area}".`;

// worded: Simon, 20 Oct 2026
export const THREAD_NONE = (id: string): string => `There is no thread ${id}. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const THREAD_AMEND_NEEDS = "carry {action: \"amend\"} needs `thread_id` and at least one thing to change. Nothing was changed.";

// worded: Simon, 20 Oct 2026
export const THREAD_AMEND_RESOLVED = (id: string): string =>
  `Thread ${id} is resolved, so nothing was changed. If this is something new, open it with carry {action: "open"}.`;

// worded: Simon, 20 Oct 2026
export const THREAD_MERGE_NEEDS = "carry {action: \"merge\"} needs `from_id` and `into_id`. Nothing was changed.";

// worded: Simon, 20 Oct 2026
export const THREAD_MERGE_SELF = (id: string): string => `Thread ${id} cannot be folded into itself. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const THREAD_MERGE_FROM_RESOLVED = (id: string): string => `Thread ${id} is resolved, so it was not folded in. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const THREAD_MERGE_INTO_RESOLVED = (id: string): string =>
  `Thread ${id} is resolved, so nothing was folded into it. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const THREAD_MERGE_FULL = (into: string, from: string): string =>
  `Thread ${into} is too long to take thread ${from}'s words (${THREAD_CONTENT_MAX} characters is the most a thread may grow to). Nothing was changed. Shorten one with carry {action: "amend"} first, or carry them as two.`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_TENSE_ACTIONS = "goes with add, sit or resolve: the tension written or acted on is what it links from";

// worded: Simon, 20 Oct 2026
export const AREA_CREATED = (name: string): string => `Area "${name}" created.`;

// worded: Simon, 20 Oct 2026
export const AREA_RENAMED = (from: string, to: string): string => `Area "${from}" renamed to "${to}".`;

// worded: Simon, 20 Oct 2026
export const AREA_NESTED = (name: string, parent: string | null): string =>
  parent ? `Area "${name}" is now under "${parent}".` : `Area "${name}" is now top level.`;

// worded: Simon, 20 Oct 2026
export const AREA_NEEDS = (action: string, what: string): string => `carry {action: "area_${action}"} needs ${what}. Nothing was changed.`;

// worded: Simon, 20 Oct 2026
export const AREA_NONE_YET = "You have no areas yet. carry {action: \"area_create\"} makes one.";

// worded: Simon, 20 Oct 2026
export const AREA_LIST_HEADING = "Your areas for threads:";

// worded: Simon, 20 Oct 2026
export const AREA_UNKNOWN_ACTION = (action: string): string => `carry does not know "${action}"; for areas it takes area_list, area_create, area_rename, area_nest or area_file.`;

// --- active_open ---

export const ACTIVE_OPEN_DESCRIPTION = "List open threads, tiered by staleness: fresh (<14d) in full, stale (14-30d) compact, graveyard (30d+) titles only. Default status=active. verbose=true renders everything in full. Surfaces stale-thread signal from the D3 daemon if anything's cooling, stale, or in the graveyard.";

/** active_open: what each parameter says. */
export const ACTIVE_OPEN_PARAMS = {
  verbose: "Render all active threads in full regardless of staleness",
};

// --- active_carry ---

export const ACTIVE_CARRY_DESCRIPTION = "Add a thread — something to hold across sessions.";

/** active_carry: what each parameter says. */
export const ACTIVE_CARRY_PARAMS = {
  thread_type: "Gate K: synced to the threads_thread_type CHECK — values outside this list hit a raw DB constraint violation",
};

// --- active_tense ---

// worded: Simon, 23 Dec 2026
export const ACTIVE_TENSE_DESCRIPTION = "Tensions: two pulls you hold that are both true. action: list / add / sit / resolve / delete. tension_id is the full id that list shows; sit and resolve also take the start of one if it starts only that tension, and delete needs the full id or at least its first 20 characters.";

// --- active_resolve ---

export const ACTIVE_RESOLVE_DESCRIPTION = "Resolve a thread (by thread_id + resolution_note) or an observation (by observation_id + resolution_note).";

// --- active_context ---

export const ACTIVE_CONTEXT_DESCRIPTION = "The third duration of carry (Gate C, Mind Reshape 2) — short-lived, situational scratch layer. Context = this session/these constraints; threads (carry {action: \"open\"}) = long-lived carry; tensions (carry {action: \"tension_list\"}) = contradictions carried. action: read (optional scope filter) / set (scope + content, optional links) / update (id + content) / clear (by id, or by scope; one of the two is needed). Absorbs mind_context, now retired from the MCP surface.";

/** active_context: what each parameter says. */
export const ACTIVE_CONTEXT_PARAMS = {
  action: "Default 'read'",
};

// --- active_append ---

// worded: Simon, 11 Oct 2026
export const ACTIVE_APPEND_DESCRIPTION = "Add a line to a thread you are already carrying, instead of opening a second one. The line is dated, kept at the end of the thread, and the thread counts as touched today. Only an open thread takes one.";

/** active_append: what each parameter says. */
export const ACTIVE_APPEND_PARAMS = {
  thread_id: "The thread to add to (from search {view: \"threads\"})",
  text: "The line to add, one or two sentences",
};

// --- active_amend ---

// worded: Simon, 20 Oct 2026; last sentence taken out (system check, 18 Dec 2026, S1): "The earlier version is kept." The earlier
// version is stored (thread_versions), but no tool shows it, so the mind was promised something it could never see.
// worded: Simon, 23 Dec 2026
export const ACTIVE_AMEND_DESCRIPTION = "Change a thread you carry: its title, words, priority, area, who you are waiting on and until when, when it should come back, who it is about.";

/** active_amend: what each parameter says. */
export const ACTIVE_AMEND_PARAMS = {
  thread_id: "The thread to change (from search {view: \"threads\"})",
  title: "A short name, up to 80 characters",
  content: "The thread's words, as they should now read",
  area: "The area to file it under (name or id; see carry {action: \"area_list\"})",
  waiting_on: "Who or what you are waiting on",
  waiting_until: "Until when (YYYY-MM-DD)",
  resurface_at: "The day it should come back (YYYY-MM-DD)",
  people: "Who it is about (entity names)",
  // worded: Simon, 23 Dec 2026
  note: "Optional: why you changed it",
};

// --- active_merge ---

// worded: Simon, 20 Oct 2026
export const ACTIVE_MERGE_DESCRIPTION = "Fold one thread into another: its words are added to the other as dated lines, and it is resolved as merged.";

/** active_merge: what each parameter says. */
export const ACTIVE_MERGE_PARAMS = {
  from_id: "The thread to fold in; it is resolved as merged",
  into_id: "The thread that keeps the words",
  note: "Optional: why they are one",
};

// --- active_area ---

// worded: Simon, 20 Oct 2026
export const ACTIVE_AREA_DESCRIPTION = "Your areas for threads: list, create, rename, nest one under another, or file a thread in one.";

/** active_area: what each parameter says. */
export const ACTIVE_AREA_PARAMS = {
  name: "The area (create, rename, nest, file)",
  new_name: "With rename: the new name",
  parent: "With create or nest: the area it goes under (name or id); leave out to make it top level",
  thread_id: "With file: the thread to file under name",
};

// --- active_open ---

// worded: Simon, 23 Dec 2026
export const THREADS_NONE_WITH_STATUS = (status: string): string =>
  `You have no ${status} threads.`;

// worded: Simon, 23 Dec 2026
export const THREADS_ACTIVE_HEADING = (total: number, fresh: number, stale: number, graveyard: number): string =>
  `## Threads you carry (${total}: ${fresh} fresh, ${stale} stale for 14 to 30 days, ${graveyard} long quiet, 30 days or more)\n\n`;

// worded: Simon, 23 Dec 2026
export const THREAD_CONTEXT_LINE = (context: unknown): string =>
  `Context: ${context}\n`;

// worded: Simon, 23 Dec 2026
export const THREADS_STALE_HEADING = `### Stale (14 to 30 days since touched), shortened\n`;

// worded: Simon, 23 Dec 2026
export const THREADS_GRAVEYARD_HEADING = `### Long quiet (30 days or more since touched), titles only\n`;

// worded: Simon, 23 Dec 2026
export const THREADS_GRAVEYARD_NOTE = `\nLong-quiet threads want resolving or picking up again (full text: search {view: "threads", verbose: true}).\n`;

// worded: Simon, 23 Dec 2026
export const THREADS_STATUS_HEADING = (status: string): string =>
  `## ${status} threads\n\n`;

// worded: Simon, 23 Dec 2026
export const THREAD_ADD_NEEDS_CONTENT = "carry {action: \"open\"} needs content: what the thread is. Nothing was opened.";

// worded: Simon, 23 Dec 2026
export const THREAD_CREATED = (id: string, content: string): string =>
  `Thread opened: ${id}\n${content}`;

// worded: Simon, 23 Dec 2026
export const THREAD_RESOLVE_NEEDS_ID = "carry {action: \"resolve\"} needs thread_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const THREAD_NOT_FOUND_ID = (id: string): string =>
  `There is no thread ${id}. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const THREAD_RESOLVED_REPLY = (id: string): string =>
  `Thread resolved: ${id}`;

// worded: Simon, 26 Oct 2026
export const THREAD_FIRST_RESOLUTION_STANDS = (id: string): string =>
  `Thread ${id} was already resolved; the first resolution stands, and these words were not kept.`;

// worded: Simon, 23 Dec 2026
/** The error of an HTTP resolve of a thread id that is not there. */
export const THREAD_HTTP_NOT_FOUND = (id: string): string => `There is no thread ${id}.`;

// worded: Simon, 26 Oct 2026
/** The note in the JSON reply of an HTTP resolve of a thread that was resolved already, with other words. */
export const THREAD_FIRST_RESOLUTION_STANDS_NOTE = "already resolved; the first resolution stands and these words were not kept";

// worded: Simon, 23 Dec 2026
export const THREAD_UNKNOWN_ACTION = (action: string): string =>
  `carry has no action '${action}'. Nothing was written.`;

// --- active_resolve ---

// worded: Simon, 23 Dec 2026
export const RESOLVE_NEEDS_TARGET = "carry {action: \"resolve\"} needs thread_id, or observation_id or text_match to resolve an observation. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const RESOLVE_NOT_FOUND = `There is no such observation. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const RESOLVE_DONE = (id: unknown, entity: unknown, weight: unknown, preview: string, note: unknown): string =>
  `Resolved observation #${id} on **${entity}** [${weight}] → settled\n"${preview}..."\n\nResolution: ${note}`;

// worded: Simon, 23 Dec 2026
export const RESOLVE_LINKED = (id: unknown, entity: unknown, words: string): string =>
  `\n\nLinked to observation #${id} on **${entity}**: "${words}..."`;

// --- active_context ---

// worded: Simon, 23 Dec 2026
export const CONTEXT_NONE = "No session notes.";

// worded: Simon, 23 Dec 2026
export const CONTEXT_HEADING = "## Session notes\n\n";

/** One note, with the id that note_update and note_clear take. */
// worded: Simon, 23 Dec 2026
export const CONTEXT_ROW = (scope: unknown, content: unknown, id: unknown): string =>
  `**[${scope}]** ${content} (${id})\n`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_LINKS = (links: unknown): string =>
  `Links: ${links}\n`;

/** set with no scope or no content: the row needs both, and the call used to fail with a database error (tool shape drill, 18 Dec 2026). */
// worded: Simon, 23 Dec 2026
export const CONTEXT_SET_NEEDS = "carry: note_set needs a scope (which note: work, personal ...) and its content. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const CONTEXT_UPDATE_NEEDS = "carry: note_update needs the note's id and its new content. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const CONTEXT_NO_SUCH = (id: string): string =>
  `carry: there is no session note ${id}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_NO_SUCH_SCOPE = (scope: string): string =>
  `carry: there is no session note in the scope "${scope}". Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_CREATED = (id: string): string =>
  `Session note kept: ${id}`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_UPDATED = (id: string): string =>
  `Session note changed: ${id}`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_DELETED = (id: string): string =>
  `Session note cleared: ${id}`;

// worded: Simon, 23 Dec 2026
export const CONTEXT_SCOPE_DELETED = (scope: string): string =>
  `Every session note in the scope '${scope}' cleared`;

//
// worded: Simon, 23 Dec 2026
export const CONTEXT_CLEAR_NEEDS = "carry: note_clear needs to know which notes: an id for one (note_read shows them), or a scope for all of that scope. Nothing was cleared.";

// worded: Simon, 23 Dec 2026
export const CONTEXT_UNKNOWN_ACTION = (action: string): string =>
  `carry has no action '${action}'. Nothing was written.`;

// --- active_tense ---

// worded: Simon, 23 Dec 2026
export const TENSION_HEADING = "TENSIONS";

// worded: Simon, 23 Dec 2026
export const TENSION_WHY = (why: string): string =>
  `   Why: ${why}`;

// worded: Simon, 23 Dec 2026
export const TENSION_SAT = (n: unknown): string =>
  `   Sat with ${n} time${n === 1 ? "" : "s"}`;

// worded: Simon, 23 Dec 2026
export const TENSION_NONE = "No live tensions.";

// worded: Simon, 23 Dec 2026
export const TENSION_RESOLVED_COUNT = (n: number): string =>
  `Resolved: ${n}`;

// worded: Simon, 23 Dec 2026
export const TENSION_ADD_NEEDS_POLES = "carry {action: \"tension_add\"} needs pole_a and pole_b. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const TENSION_ADDED = "Tension kept. Let it simmer.";

// worded: Simon, 23 Dec 2026
export const TENSION_SIT_NEEDS_ID = "carry {action: \"tension_sit\"} needs tension_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const TENSION_NOT_FOUND = (tensionId: string): string =>
  `There is no tension '${tensionId}'. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const TENSION_ID_TOO_SHORT = (tensionId: string): string =>
  `'${tensionId}' is too short to name one tension. Use its full id from carry {action: "tension_list"}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const TENSION_ID_AMBIGUOUS = (tensionId: string, n: number): string =>
  `'${tensionId}' starts ${n} tensions. Use the full id from carry {action: "tension_list"}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const TENSION_SIT_PROMPT = "Sit with this. What does holding both poles feel like?";

// worded: Simon, 23 Dec 2026
export const TENSION_RESOLVE_NEEDS_ID = "carry {action: \"tension_resolve\"} needs tension_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const TENSION_RESOLVED = "Tension resolved. The poles collapsed into something new.";

// worded: Simon, 23 Dec 2026
export const TENSION_DELETE_NEEDS_ID = "carry {action: \"tension_delete\"} needs tension_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const TENSION_DELETED = (a: unknown, b: unknown): string =>
  `Deleted tension: ${a} <-> ${b}`;

// worded: Simon, 23 Dec 2026
export const TENSION_BAD_ACTION = (action: string): string =>
  `carry has no tension action '${action}'. Use tension_list, tension_add, tension_sit, tension_resolve or tension_delete.`;

// --- active_carry ---

// worded: Simon, 23 Dec 2026
export const THREAD_RESOLVED_NOTE = (resolution: string): string =>
  "\n[Resolved] " + resolution;

// worded: Simon, 23 Dec 2026
export const THREAD_NOTHING_CHANGED = "Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const THREAD_TITLE_TOO_LONG = (len: number): string =>
  `A title is at most ${THREAD_TITLE_MAX} characters; that one is ${len}.`;

// worded: Simon, 23 Dec 2026
export const THREAD_NEEDS_WORDS = "A thread needs words; that one is empty.";

// worded: Simon, 23 Dec 2026
export const THREAD_TOO_LONG = (len: number): string =>
  `That is ${len} characters; a thread holds at most ${THREAD_CONTENT_MAX}.`;

// worded: Simon, 23 Dec 2026
export const THREAD_BAD_PRIORITY = (p: string): string =>
  `"${p}" is not a priority; use ${THREAD_PRIORITIES.join(", ")}.`;

// worded: Simon, 23 Dec 2026
export const THREAD_BAD_DAY = (text: string): string =>
  `"${text}" is not a day; use YYYY-MM-DD.`;

// worded: Simon, 23 Dec 2026
export const THREAD_PEOPLE_LIST = "people is a list of names.";

// worded: Simon, 23 Dec 2026
export const THREAD_UNKNOWN_PEOPLE = (names: string): string =>
  `No one called ${names} is among your things.`;

// worded: Simon, 23 Dec 2026
export const THREAD_MERGE_FROM = (fromId: string, first: string): string =>
  `(from thread ${fromId}) ${first}`;

// worded: Simon, 23 Dec 2026
export const THREAD_MERGE_NOTES = (fromId: string, l: string): string =>
  `(notes of thread ${fromId}) ${l}`;

// worded: Simon, 23 Dec 2026
export const THREAD_MERGE_NOTE = (why: string): string =>
  `(merge note) ${why}`;

// worded: Simon, 23 Dec 2026
export const THREAD_MERGE_VERSION = (fromId: string, whyNote: string): string =>
  `merge of ${fromId}${whyNote}`;

// worded: Simon, 23 Dec 2026
export const THREAD_MERGED_INTO = (intoId: string): string =>
  `Merged into ${intoId}`;

// --- thread areas ---

// worded: Simon, 23 Dec 2026
export const AREA_NEEDS_NAME = "An area needs a name. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const AREA_NAME_TOO_LONG = (len: number): string =>
  `An area's name is at most ${AREA_NAME_MAX} characters; that one is ${len}. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const THREAD_RESURFACE_DUE = (v: string): string =>
  `↺ due (${v})`;

// worded: Simon, 23 Dec 2026
export const THREAD_RESURFACE_BACK = (v: string): string =>
  `back ${v}`;

// --- active_* ---

// worded: Simon, 23 Dec 2026
export const ACTIVE_STALE_SIGNAL = (list: string, cooling: number, stale: number, graveyard: number): string =>
  `${list}\n---\nGoing quiet: ${cooling} cooling (7 to 14 days), ${stale} stale (14 to 30 days), ${graveyard} long quiet (30 days or more).`;

// worded: Simon, 23 Dec 2026
export const ACTIVE_CARRY_NEEDS_CONTENT = "carry {action: \"open\"} needs content: what the thread is. Nothing was opened.";

// worded: Simon, 23 Dec 2026
export const THREAD_NOTHING_OPENED = "Nothing was opened.";

// worded: Simon, 23 Dec 2026
export const ACTIVE_AREA_ROW = (v: string, id: number, name: string, open: number): string =>
  `${v}- [${id}] ${name} (${open} open)`;

// worded: Simon, 23 Dec 2026
export const ACTIVE_AREA_UNFILED = (open: number): string =>
  `Unfiled (${open} open)`;

// worded: Simon, 23 Dec 2026
export const AREA_WHAT_NAME = "`name`";

// worded: Simon, 23 Dec 2026
export const AREA_WHAT_NAME_AND_NEW = "`name` and `new_name`";

// worded: Simon, 23 Dec 2026
export const AREA_WHAT_NAME_AND_THREAD = "`name` and `thread_id`";

// --- thread dedupe ---

// worded: Simon, 23 Dec 2026
export const THREAD_DEDUPE_LIKE = (id: string): string =>
  `This looks like thread ${id}`;
