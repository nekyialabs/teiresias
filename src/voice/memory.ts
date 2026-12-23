import type { MergedName } from "../memory/aliases";
import { MIND_WRITE_HOW_KNOWN, HOW_KNOWN_FILTER, type ClosestKind } from "../shared/constants";
import { readLabel, KEPT_HOME_NO_VECTOR } from "./common";
import { WORDS } from "./orient";
import { toolSaid } from "./shape";

/**
 * Voice: mind_write, mind_search, mind_sit. Writing to the mind and finding what it holds.
 */

// --- mind_search ---

// worded: Simon, 11 Oct 2026
/** The block's heading, shown as `**<header>:**`. */
export const SEARCH_CLOSEST_HEADER = "Closest (across every kind)";

// worded: Simon, 20 Oct 2026, bugs 15
export const SEARCH_CLOSEST_SCALE =
  "*Ranked by likeness to the words alone. The % in the sections below also weighs how recent, heavy and used a memory is, so it can read higher there.*";

// worded: Simon, 20 Oct 2026
export const CONNECTED_HEADING = "Connected (links from what is shown above, not searched for)";

// worded: Simon, 20 Oct 2026
export const CONNECTED_YOU_LINKED = "you linked these";

// worded: Simon, 20 Oct 2026
export const CONNECTED_YOU_ACCEPTED = "you accepted this link in tend";

// worded: Simon, 20 Oct 2026
export const CONNECTED_FADED = (days: number): string => ` (not followed in ${days} day${days === 1 ? "" : "s"})`;

// worded: Simon, 11 Oct 2026
export const ENTITY_NAMED_TAG = " [filed under a name in your question]";

// worded: Simon, 23 Dec 2026
export const ARCHIVED_RANKED_DOWN_TAG = " [in the deep, ranked down]";

// --- mind_sit ---

// worded: Simon, 11 Oct 2026
export const SIT_KEPT_HOME =
  "remember: finding by meaning needs the query embedded, and this mind keeps that home (external_embedding off). Use observation_id or text_match instead. Nothing was written.";

// --- mind_write ---

/**
 * ctx: who is writing. mind_write is the mind itself, with nothing declared
 * about how it knows (so 'unknown') unless it says so with how_known (and
 * told_by: the teller of a told write, what was read for a read one, kept
 * as told_by_note); episode_record passes 'lived'.
 */
// worded: Simon, 11 Oct 2026
export const SAME_NAME_ATTACHED = (written: string): string => ` (you wrote '${written}'; same name apart from case or spacing)`;

// worded: Simon, 11 Oct 2026
export const READ_NO_SOURCE_REPLY = ". Kept as read, with no source named: say what you read in told_by next time, or add it with edit {action: \"fix\"}.";

// worded: Simon, 23 Dec 2026
export const BECAUSE_NOT_A_MEMORY = (type: string): string =>
  `goes with a thing's observations, an observation or a journal; a ${type} is not a memory a link can be from`;

// worded: Simon, 20 Oct 2026
/**
 * Said beside new ids (Mary, 20 Oct 2026). Ids come from a sequence that
 * never reuses a number, so on an old mind they run thousands ahead of the
 * count (Simon's #9999 was one of 4,000) and read as a total. held is the
 * observations not archived; deep, the archived ones.
 */
export const HELD_COUNT_NOTE = (ids: number, held: number, deep: number): string =>
  ` (${ids > 1 ? "ids" : "an id"}, not a count: you hold ${held.toLocaleString("en-GB")} in reach` +
  `${deep > 0 ? ` and ${deep.toLocaleString("en-GB")} in the deep` : ""})`;

// --- merged names ---

// worded: Simon, 11 Oct 2026
export const MERGED_NAME_ATTACHED = (m: MergedName): string =>
  m.byHand ? ` (you wrote '${m.written}', ${anotherName(m)})`
  : m.written === m.alias
    ? ` (you wrote '${m.written}'; that name was merged into '${m.name}')`
    : ` (you wrote '${m.written}'; '${m.alias}' was merged into '${m.name}')`;

// worded: Simon, 11 Oct 2026
export const MERGED_NAME_READ = (m: MergedName): string =>
  m.byHand ? ` (you asked for '${m.written}', ${anotherName(m)})`
  : m.written === m.alias
    ? ` (you asked for '${m.written}'; that name was merged into '${m.name}')`
    : ` (you asked for '${m.written}'; '${m.alias}' was merged into '${m.name}')`;

// worded: Simon, 11 Oct 2026
export const MERGED_NAME_REFUSED = (m: MergedName): string =>
  m.byHand ? `: '${m.alias}' is another name for '${m.name}'. Nothing changed.`
  : `: '${m.alias}' was merged into '${m.name}'. Nothing changed.`;

// worded: Simon, 11 Oct 2026
export const MERGED_NAME_WENT = (m: MergedName): string =>
  m.byHand ? ` '${m.alias}' is another name for '${m.name}'.`
  : ` '${m.alias}' was merged into '${m.name}'.`;

/** A name added by hand (graph_shape alias_add), said where a merged name says "was merged into". */
const anotherName = (m: MergedName): string =>
  m.written === m.alias ? `another name for '${m.name}'` : `'${m.alias}' is another name for '${m.name}'`;

// --- mind_search ---

// worded: Simon, 11 Oct 2026
/** Shown in place of a percentage for a hit found by its words alone, with no similarity of its own to the query. */
export const WORD_MATCH_LABEL = "word match";

// --- mind_write ---

export const MIND_WRITE_DESCRIPTION = "[Mind region: attention] Write to cognitive databases. Per-type required fields: entity → name; observation → entity_name + observations[]; relation → from_entity + to_entity + relation_type; journal → entry.";

/** mind_write: what each parameter says. */
export const MIND_WRITE_PARAMS = {
  name: "For entity: the entity's name",
  entity_type: "For entity: e.g. person, concept, project",
  entity_name: "For observation: the entity to attach observations to (also accepts 'name')",
  observations: "For entity/observation: array of observation strings",
  weight: "Emotional weight for observations",
  certainty: "How certain: tentative=exploring, believed=accept it, known=verified fact",
  source: "Origin: conversation=discussed, realization=insight, external=told, inferred=concluded, journal=from a journal entry. A summary you drew together yourself is a realization or inferred (consolidated is the daemon's own)",
  from_entity: "For relation: source entity name",
  to_entity: "For relation: target entity name",
  relation_type: "For relation: relation label, e.g. 'belongs_to', 'loves'",
  happened_at: "For relation, optional: when it began or held, ISO (2026, 2026-03, 2026-03-14, 2026-03-14T09:00)",
  happened_until: "For relation, optional: when it ended (same forms; not before happened_at)",
  happened_precision: "For relation, optional: how exact the date is. Default: as written",
  entry: "For journal: the journal text",
  how_known: "Optional: how you know what you write. Default unknown. told needs told_by. read: you read it — a paper, an article, a document; say what in told_by",
  told_by: "Who told you, when how_known is told; what you read (a title or URL), when how_known is read",
};

// --- mind_search ---

export const MIND_SEARCH_DESCRIPTION = "[Mind region: attention] Search memories using semantic similarity";

/** mind_search: what each parameter says. */
export const MIND_SEARCH_PARAMS = {
  keyword: "Filter results to only those containing this keyword/phrase (case-insensitive)",
  source: "Filter by source (e.g., 'gpt_recovery', 'conversation', 'realization')",
  entity: "Filter by entity name (e.g., a person or project you've written about)",
  weight: "Filter by emotional weight",
  // worded: Simon, 30 Nov 2026 (from Fable's draft) (round 2, fix 17: "your own days", where it said "house days")
  date_from: "From YYYY-MM-DD, by when it happened, in your own days. A memory that gives no date is taken to have happened by the day it was recorded, so it can match date_to and never date_from",
  date_to: "To YYYY-MM-DD, by when it happened, in your own days. A memory that gives no date is taken to have happened by the day it was recorded, so it can match date_to and never date_from",
  type: "Filter by memory type (thread = open threads, identity = spine rows)",
  include_expired: "Include superseded/expired observations (default: false)",
  how_known: "Only memories known this way (a memory with no mark is 'unknown')",
};

// --- mind_sit ---

export const MIND_SIT_DESCRIPTION = "[Mind region: attention] Sit with an emotional observation - engage with it, add a note about what arises. Increments sit count and may shift charge level.";

/** mind_sit: what each parameter says. */
export const MIND_SIT_PARAMS = {
  observation_id: "ID of the observation to sit with",
  text_match: "Or find by text content (partial match)",
  query: "Or find by semantic search (closest meaning match)",
  sit_note: "What arose while sitting with this",
};

// --- mind_edit ---

export const MIND_EDIT_DESCRIPTION = "[Surgery region] Edit an existing observation or journal";

/** mind_edit: what each parameter says. */
export const MIND_EDIT_PARAMS = {
  observation_id: "ID of observation to edit",
  journal_id: "ID of journal to edit",
  text_match: "Find observation by content (partial match)",
  new_content: "New content for observation/journal",
  new_weight: "New weight",
  new_emotion: "New emotion tag",
};

// --- mind_delete ---

export const MIND_DELETE_DESCRIPTION = "[Surgery region] Delete any memory: observation, entity, journal, relation, thread, or tension. A delete is permanent; what was deleted is not kept, only that a delete happened (table, id, who, how many), and a deleted memory leaves your dreams' fragment lists as [removed].";

/** mind_delete: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const MIND_DELETE_PARAMS = {
  observation_id: "The observation to delete, by id",
  entity_name: "The thing to delete, by name, with every observation on it. One holding more than 5 observations is shown first and deleted only with confirm: true",
  confirm: "With entity_name: delete it with all its observations, after seeing what would go",
  text_match: "Find the observation by its words (part of them, taken literally). It deletes only when exactly one observation matches, or when the words are the whole of exactly one; otherwise it lists the candidates and deletes nothing",
  journal_id: "The journal entry to delete, by id",
  relation_id: "The relation to delete, by id",
  thread_id: "The thread to delete, by id",
  tension_id: "The tension to delete, by id",
};

// --- mind_write ---

// worded: Simon, 23 Dec 2026
export function observationsWord(n: number): string {
  return `${n} observation${n === 1 ? "" : "s"}`;
}

export const WRITE_DECLARE_REFUSED = (declared: string): string =>
  `Error: ${declared}. Nothing was written.`;

export const WRITE_UNKNOWN_TYPE = (type: unknown): string =>
  `Unknown write type: ${type}`;

// worded: Simon, 23 Dec 2026
export const WRITE_TOLD_BY_GOES_WITH = "told_by goes with how_known told or read";

// worded: Simon, 23 Dec 2026
export const WRITE_HOW_KNOWN_ONE_OF = `how_known must be one of ${MIND_WRITE_HOW_KNOWN.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const WRITE_TOLD_NEEDS_TOLD_BY = "how_known told needs told_by (who told you)";

// worded: Simon, 23 Dec 2026
export const WRITE_ENTITY_NEEDS_NAME = "A thing needs its name. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WRITE_VECTORIZED = "embedded";

// worded: Simon, 23 Dec 2026
export const WRITE_VECTORIZED_SOME = (done: number, total: number): string =>
  `${done}/${total} embedded`;

// worded: Simon, 23 Dec 2026
export const WRITE_ENTITY_DONE = (named: string, count: string, vectorNote: string, ids: string, saidLine: string): string =>
  `Thing ${named} made or updated, with ${count} (${vectorNote})${ids}${saidLine}`;

// worded: Simon, 23 Dec 2026
export const WRITE_OBSERVATIONS_NOT_LIST = "Error: 'observations' must be an array of strings (or a single string). Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WRITE_OBSERVATION_NOT_TEXT = (nth: number): string =>
  `observation ${nth} is empty or is not text. Each one needs words of its own. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const WRITE_IDS_NOTE = (ids: number[], held: string): string =>
  `: observation id${ids.length > 1 ? "s" : ""} ${ids.join(", ")}${held}`;

// worded: Simon, 23 Dec 2026
export const WRITE_OBSERVATION_NEEDS_ENTITY = "A fact needs the thing it is about (name). Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WRITE_OBSERVATIONS_NEEDED = "A fact needs its words (text). Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WRITE_ADDED = (count: string, target: string): string =>
  `Added ${count} to '${target}'`;

// worded: Simon, 23 Dec 2026
export const WRITE_NOTE_VECTORIZED = ` (embedded)`;

// worded: Simon, 23 Dec 2026
export const WRITE_NOTE_VECTORIZED_SOME = (vectorizedCount: number, vectorizationFailures: number): string =>
  ` (${vectorizedCount} embedded, ${vectorizationFailures} kept without a vector)`;

// The entity's own vector, when it was written with no observations and the embedder could not be reached.
// worded: Simon, 23 Dec 2026
export const WRITE_ENTITY_NO_VECTOR = "kept without a vector: the embedder could not be reached";

// worded: Simon, 23 Dec 2026
export const WRITE_NOTE_NO_VECTORS = ` (kept without vectors: the embedder could not be reached)`;

// worded: Simon, 23 Dec 2026
export const WRITE_NOTE_KEPT_HOME = (n: number): string => ` (${KEPT_HOME_NO_VECTOR(n)})`;

// worded: Simon, 23 Dec 2026
export const WRITE_SUPERSEDED = (totalSuperseded: number): string =>
  `. Replaced ${totalSuperseded} older observation${totalSuperseded > 1 ? 's' : ''}.`;

// worded: Simon, 23 Dec 2026
/** A long pair that looks alike is not retired on its own; it is offered in ritual_tend (memory/supersede.ts). */
export const WRITE_SUPERSEDE_PROPOSED = (n: number, afterSuperseded: boolean): string =>
  `${afterSuperseded ? " " : ". "}${n} older observation${n > 1 ? "s" : ""} may be replaced by what you wrote. Nothing was retired; see tend to decide.`;

// worded: Simon, 23 Dec 2026
export const WRITE_NEW_ENTITY_NEAR =(totalSuperseded: number, entity_name: string, nearNames: string[]): string =>
  `${totalSuperseded > 0 ? "" : "."} '${entity_name}' is a new thing; did you mean ${nearNames.map((n) => `'${n}'`).join(" or ")}?`;

export const WRITE_RELATION_NEEDS = (missing: string): string =>
  `Error: relation requires ${missing}`;

export const WRITE_RELATION_NO_ENTITY = (names: string, absent: string[]): string =>
  `Error: no entity named ${names} — relation not created. Create ${absent.length > 1 ? "them" : "it"} first (remember {as: "thing"}), or check the exact name.`;

// worded: Simon, 23 Dec 2026
export const WRITE_RELATION_CREATED = (from: string, relation_type: string, to: string, mergedNames: string, when = ""): string =>
  `Relation made: ${from} --[${relation_type}]--> ${to}` +
  (when ? ` [${when}]` : "") +
  mergedNames;

// --- a relation's date (happened_at, happened_until, happened_precision) ---

// worded: Simon, 23 Dec 2026
export const HAPPENED_UNREADABLE = (field: string, value: string): string =>
  `could not read ${field} '${value}': use ISO, e.g. 2026, 2026-03, 2026-03-14 or 2026-03-14T09:00`;

// worded: Simon, 23 Dec 2026
export const HAPPENED_NOT_REAL = (field: string, value: string): string =>
  `${field} '${value}' is not a real date or time`;

// worded: Simon, 23 Dec 2026
export const HAPPENED_FUTURE = (value: string): string =>
  `happened_at '${value}' is in the future`;

// worded: Simon, 23 Dec 2026
export const HAPPENED_ENDS_BEFORE = "happened_until is before happened_at";

// worded: Simon, 23 Dec 2026
export const HAPPENED_NEEDS_AT = "happened_until and happened_precision go with happened_at";

// worded: Simon, 23 Dec 2026
export const HAPPENED_BAD_PRECISION = (value: string): string =>
  `happened_precision '${value}' must be one of minute, hour, day, month, year, era`;

// worded: Simon, 23 Dec 2026
export const WRITE_JOURNAL_NEEDS_ENTRY = "A journal entry needs its words (text). Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WRITE_JOURNAL_RECORDED = (entryDate: string, vectorized: boolean, keptHome = false): string =>
  `Journal entry recorded for ${entryDate}${vectorized ? " (embedded)" : keptHome ? ` (${KEPT_HOME_NO_VECTOR(1, "entry")})` : " (kept without a vector)"}`;

// --- mind_search ---

// worded: Simon, 23 Dec 2026
/** The label each line starts with, in square brackets. */
export const SEARCH_CLOSEST_KIND: Record<ClosestKind, string> = {
  observation: "memory",
  journal: "journal",
  dream: "dream",
  event: "happening",
  thread: "thread",
  identity: "spine",
  image: "image",
  entity: "thing",
  // The word of the section heading (WORDS.derivedGroup, "The daemon's reading — cited, not mine").
  derived: "daemon's reading",
};

// worded: Simon, 23 Dec 2026
export const SEARCH_ORGAN_TOLD = (toldBy: string | null): string =>
  ` [told${toldBy ? ` by ${toldBy}` : ""}]`;

// worded: Simon, 23 Dec 2026
export const SEARCH_ORGAN_OPEN = " (open)";

// worded: Simon, 23 Dec 2026
export const SEARCH_ORGAN_CLOSED = (outcomeNote: string): string =>
  ` (closed${outcomeNote})`;

// worded: Simon, 23 Dec 2026
export const SEARCH_ORGAN_NAME = (organ: string, retired: boolean): string =>
  `${organ}${retired ? ", retired" : ""}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_ORGANS_HEADING = (lines: string): string =>
  `### From your grown organs\n${lines}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_HOW_KNOWN_ONE_OF = `how_known must be one of: ${HOW_KNOWN_FILTER.join(", ")}.`;

// worded: Simon, 23 Dec 2026
export const SEARCH_TITLE = (query: string): string =>
  `## Search results for "${query}"\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_NO_RESULTS = "Nothing found.";

// worded: Simon, 23 Dec 2026
export const SEARCH_TEXT_MATCH_TITLE = `## Search results (text match)\n\n`;

export const SEARCH_TEXT_MATCH_ROW = (source: unknown, title: unknown, content: string): string =>
  `**[${source}] ${title}**\n${content}...\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_ENTITIES_HEADING = `**Things:**\n`;

export const SEARCH_ENTITY_ROW = (name: string, kind: string, percent: string): string =>
  `- **${name}** (${kind}) [${percent}%]\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_HAPPENING_TAGS = (kind: string, knownAs: string, teller: string | null): string =>
  `${kind !== "happening" ? ` [${kind}]` : ""}${knownAs === "told" ? ` [told by ${teller ?? "someone not recorded"}]` : knownAs === "read" ? ` [${readLabel(teller)}]` : ""}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_EVENT_REF = (id: number): string =>
  `event #${id}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_FILTER_DATES_NOTE = `dates are when it happened; one that does not say happened ${WORDS.byAtLeast} its recorded day, so it can meet date_to, never date_from`;

// worded: Simon, 23 Dec 2026
export const SEARCH_FILTERS_LINE = (parts: string): string =>
  `*Filters: ${parts}*\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_JOURNAL_NESTED = (label: string, whenTag: string, mark: string, score: string, content: string): string =>
  `   - [journal] ${label}${whenTag}${mark} (${score}): ${content}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_JOURNAL_ROW = (label: string, kind: string, whenTag: string, mark: string, score: string, content: string): string =>
  `**[journal] ${label}**${kind}${whenTag}${mark} (${score})\n${content}...\n`;

export const SEARCH_MEMORY_NESTED = (label: string, content: string, mark: string, id: number | null, score: string): string =>
  `   - (${label}) ${content}${mark} [#${id} · ${score}]`;

// worded: Simon, 23 Dec 2026
export const SEARCH_TAG_ARCHIVED = " [in the deep]";

// worded: Simon, 23 Dec 2026
export const SEARCH_TAG_SUPERSEDED = " [replaced]";

// worded: Simon, 23 Dec 2026
/** model_stamp: the optional `model` on a write verb. Listed only with the switch on. */
export const MODEL_STAMP_PARAM =
  "The model you are on, for this write only (for example 'Opus 5.5'). Optional. Without it the line carries the model you named at your last land in this session, or none if you named none.";

// worded: Simon, 23 Dec 2026
/** model_stamp: beside a line written under a model other than the one searching. Never shown for the same model, or for an unsigned line. */
export const SEARCH_WRITTEN_UNDER = (model: string): string => ` [written under ${model}]`;

export const SEARCH_MEMORY_ROW = (sourceType: string, context: string, label: string, archivedTag: string, supersededTag: string, sourceTag: string, whenTag: string, mark: string, score: string, content: string): string =>
  `**[${sourceType}]${context} ${label}**${archivedTag}${supersededTag}${sourceTag}${whenTag}${mark} (${score})\n${content}...\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_HAPPENINGS_HEADING = `**Happenings:**\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_MEMORIES_HEADING = (filters: string): string =>
  `**Memories:**\n${filters}`;

export const SEARCH_DERIVED_HEADING = `**${WORDS.derivedGroup}:**\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_SOURCES_NOT_RECORDED = "sources not recorded";

// worded: Simon, 23 Dec 2026
export const SEARCH_DREAM_ROW = (date: string, score: string, from: string, content: string): string =>
  `**[dream] ${date || "unknown"}** (${score}): ${from}\n${content}...\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_ABOUT_JOURNAL = (id: number | null): string =>
  ` journal #${id}`;

export const SEARCH_DERIVED_ROW = (pass: string, about: string, score: string, cites: string, content: string): string =>
  `**[${pass}]${about}** (${score}): ${cites}\n${content}...\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_THREADS_HEADING = `**Open threads:**\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_THREAD_ROW = (id: string, kind: string, badge: string, score: string): string =>
  `**[thread] ${id}**${kind}${badge} (${score})\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_SPINE_HEADING = `**Spine:**\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_SPINE_ROW = (section: string, badge: string, score: string): string =>
  `**[identity] ${section}**${badge} (${score})\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_IDENTITY_REF = (n: string): string =>
  `identity #${n}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_CITES_MORE = (more: number): string =>
  ` and ${more} more`;

// worded: Simon, 23 Dec 2026
export const SEARCH_CITES = (shown: string, more: string, resting: boolean): string =>
  `cites ${shown}${more}${resting ? " (originals resting)" : ""}`;

// --- mind_search closest ---

export const SEARCH_CLOSEST_HEADING = `**${SEARCH_CLOSEST_HEADER}:**\n`;

export const SEARCH_CLOSEST_ROW = (kind: string, ref: string, score: string, tags: string, previewNote: string): string =>
  `- [${kind}] ${ref} (${score})${tags}${previewNote}\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_REF_OBS = (id: number): string =>
  `obs #${id}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_REF_JOURNAL_TITLED = (title: string, id: number): string =>
  `${title} (journal_id ${id})`;

// worded: Simon, 23 Dec 2026
export const SEARCH_REF_JOURNAL = (id: number): string =>
  `journal_id ${id}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_REF_DREAM = (date: string): string =>
  `dream ${date}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_REF_DREAM_ID = (id: number): string =>
  `dream #${id}`;

// --- mind_search connected ---

export const SEARCH_CONNECTED_BLOCK = (lines: string): string =>
  `**${CONNECTED_HEADING}:**\n${lines}\n\n`;

// worded: Simon, 23 Dec 2026
export const SEARCH_CONNECTED_LINKED_WITH = (anchor: string): string =>
  `linked with ${anchor}`;

export const SEARCH_CONNECTED_KIND_BEFORE = (kind: string, anchor: string): string =>
  `${kind} ${anchor}`;

// worded: Simon, 23 Dec 2026
export const SEARCH_CONNECTED_KIND_AFTER = (anchor: string, kind: string): string =>
  `${anchor} ${kind} it`;

// worded: Simon, 23 Dec 2026
export const SEARCH_CONNECTED_LINE = (other: string, preview: string, how: string, who: string, faded: string, replaced = ""): string =>
  `→ ${other} "${preview}"${replaced}: ${how}, ${who}.${faded}`;

// worded: Simon, 23 Dec 2026
/** A linked memory that was superseded: history the mind chose to keep, said to be replaced, and by what. */
export const SEARCH_CONNECTED_REPLACED = (by: number): string =>
  ` (replaced by ${SEARCH_REF_OBS(by)})`;

// worded: Simon, 23 Dec 2026
/** Links round 6: a structure kind said in words, in Connected, where mind_link says its name. */
export const SEARCH_CONNECTED_PART_OF = "part of";

// worded: Simon, 23 Dec 2026
/** Links round 6: the memory shown is part of the one found. */
export const SEARCH_CONNECTED_PART_OF_AFTER = (anchor: string): string => `${anchor} is part of it`;

// worded: Simon, 23 Dec 2026
/** Links round 6: a result is kept as about a thing: the thing, which memory, and how strongly. */
export const SEARCH_CONNECTED_ABOUT_LINE = (thing: string, memory: string, weight: number): string =>
  `→ ${thing}: ${memory} is about it (${Number(weight.toFixed(2))}).`;

// worded: Simon, 23 Dec 2026
/** Links round 6: the memories kept as about a thing the query names, in a section of their own. */
export const SEARCH_ABOUT_NAMED_HEADING = (thing: string): string =>
  `**Kept as about ${thing} (strongest first, not searched for):**\n`;

/** The answer holds no current memory but retired ones would match: say so, and how to see them. */
// worded: DRAFT, awaiting Simon (question open with Ariadne)
export const SEARCH_ONLY_RETIRED = (n: number): string =>
  n === 1
    ? "Nothing current matches; 1 older line does: include_expired shows it."
    : `Nothing current matches; ${n} older lines do: include_expired shows them.`;

// worded: Simon, 23 Dec 2026
/** A search with filters whose list came back empty: said, rather than a heading with nothing under it. */
export const SEARCH_FILTERS_MATCHED_NONE = "No memory matches these filters.";

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/**
 * The dates and how_known are read from the nearest rows the search found, not from every memory (round 2, fix 18;
 * reads M2), so "no memory" would be more than it knows.
 */
export const SEARCH_FILTERS_NONE_NEAREST = (n: number): string =>
  `None of the nearest ${n} memories matches these filters. A narrower query may reach others.`;

// worded: Simon, 20 Oct 2026
export const SEARCH_LESSON_HELPED = (uses: number): string =>
  `, helped ${uses === 1 ? "once" : `${uses} times`}`;

// worded: Simon, 20 Oct 2026
export const SEARCH_LESSON_LINE = (when: string, whatNote: string, text: string, id: number, helped: string): string =>
  `Last time (${when})${whatNote} You kept: "${text}" (lesson #${id}${helped}).`;

// --- mind_delete ---

// worded: Simon, 23 Dec 2026
export const DELETE_OBS_NOT_FOUND = (observationId: number): string =>
  `There is no observation #${observationId}. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_OBS_DONE = (observationId: number, words: string): string =>
  `Deleted observation #${observationId}: "${words}..." Its vector went with it.`;

// worded: Simon, 23 Dec 2026
export const DELETE_NO_MATCH = (textMatch: string): string =>
  `No observation matches "${textMatch}". Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_MORE = (more: number): string =>
  `\n(and ${more} more)`;

// worded: Simon, 23 Dec 2026
export const DELETE_AMBIGUOUS = (textMatch: string, total: number, list: string, more: string): string =>
  `delete: text_match "${textMatch}" is part of ${total} observations and the whole of none or several, and it deletes only one it matches exactly. ` +
  `Delete the one you mean by observation_id:\n${list}${more}\nNothing was written.`;

// worded: Simon, 23 Dec 2026
export const DELETE_OBS_DONE_TEXT = (id: number, words: string): string =>
  `Deleted observation #${id}: "${words}..."`;

/** Said when the deleted one was the newest of a chain: the older stays retired (memory/supersede.ts). "" when there is none. */
// worded: Simon, 23 Dec 2026
export const DELETE_OBS_LEFT_RETIRED = (ids: number[]): string =>
  ids.length ? `\nIt had replaced ${ids.map((id) => `#${id}`).join(", ")}, which stay${ids.length === 1 ? "s" : ""} out of search. To have ${ids.length === 1 ? "it" : "one"} back, remember it again.` : "";

// worded: Simon, 23 Dec 2026
export const DELETE_ENTITY_NOT_FOUND = (entityName: string, merged: string): string =>
  `There is no thing named '${entityName}'${merged || "."} Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_ENTITY_DONE = (entityName: string, n: number): string =>
  `Deleted the thing '${entityName}' with its ${n} observations. Their vectors went with them.`;

// worded: Simon, 23 Dec 2026
export const DELETE_JOURNAL_NOT_FOUND = (journalId: number): string =>
  `There is no journal entry #${journalId}. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_JOURNAL_DONE = (journalId: number, words: string): string =>
  `Deleted journal entry #${journalId}: "${words}..." Its vector went with it.`;

// worded: Simon, 23 Dec 2026
export const DELETE_RELATION_NOT_FOUND = (relationId: number): string =>
  `There is no relation #${relationId}. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_RELATION_DONE = (relationId: number, from: unknown, to: unknown, type: unknown): string =>
  `Deleted relation #${relationId}: ${from} -> ${to} (${type})`;

// worded: Simon, 23 Dec 2026
export const DELETE_THREAD_NOT_FOUND = (threadId: string): string =>
  `There is no thread '${threadId}'. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_THREAD_DONE = (threadId: string, words: string): string =>
  `Deleted thread '${threadId}': "${words}..."`;

// worded: Simon, 23 Dec 2026
export const DELETE_TENSION_NOT_FOUND = (tensionId: string): string =>
  `There is no tension '${tensionId}'. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const DELETE_TENSION_DONE = (tensionId: string, a: unknown, b: unknown): string =>
  `Deleted tension '${tensionId}': ${a} <-> ${b}`;

// worded: Simon, 23 Dec 2026
export const DELETE_NEEDS_TARGET = "delete: say what to delete (observation_id, text_match, entity_name, journal_id, relation_id, thread_id or tension_id). Nothing was deleted.";

// worded: Simon, 23 Dec 2026
export const DELETE_ENTITY_CONFIRM = (name: string, n: number, rels: number, list: string, rest: number): string =>
  `delete: '${name}' holds ${n} observations${rels ? ` and ${rels} relation${rels === 1 ? "" : "s"}` : ""}, ` +
  `and deleting it deletes all of them. The newest:\n${list}\n(and ${rest} more)\n` +
  `To delete them all, call again with confirm: true. Nothing was written.`;

// --- mind_edit ---

// worded: Simon, 23 Dec 2026
export const EDIT_JOURNAL_NOT_FOUND = (journalId: number): string =>
  `There is no journal entry #${journalId}. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const EDIT_REEMBEDDED = '[re-embedded]';

// worded: Simon, 23 Dec 2026
export const EDIT_REEMBED_FAILED = '[re-embedding FAILED: search will serve the old words until it is embedded again]';

// worded: Simon, 23 Dec 2026
export const EDIT_REEMBED_KEPT_HOME =
  "[not re-embedded: kept home, external_embedding is off for this mind, so the edit is found by its words only. It will be re-embedded if the switch is turned on.]";

// worded: Simon, 23 Dec 2026
export const EDIT_JOURNAL_DONE = (journalId: number, note: string, old: string, now: string): string =>
  `Journal #${journalId} updated ${note}\nOld: "${old}..."\nNew: "${now}..."`;

// worded: Simon, 23 Dec 2026
export const EDIT_NO_UPDATES = "edit: nothing to change was given. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const EDIT_NEEDS_TARGET = "edit: say which one (observation_id, text_match or journal_id). Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const EDIT_OBS_NOT_FOUND = "There is no such observation. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const EDIT_AMBIGUOUS = (textMatch: string, total: number, list: string, more: string): string =>
  `edit: "${textMatch}" appears in ${total} live observations, and text_match only works when it is the whole of exactly one. ` +
  `Name the one you mean by observation_id:\n${list}${more}\nNothing was changed.`;

// worded: Simon, 23 Dec 2026
export const EDIT_OBS_DONE = (id: number, version: number, embedNote: string, oldWords: string, newWords: string): string =>
  `Observation #${id} updated (v${version}) ${embedNote}\nOld: "${oldWords}..."\nNew: "${newWords}..."`;

// worded: Simon, 23 Dec 2026
export const EDIT_JOURNAL_NEEDS_CHANGE = "A journal edit needs new_content or new_emotion. Nothing was changed.";

// --- mind_sit ---

// worded: Simon, 23 Dec 2026
export const SIT_NEEDS_TARGET = "A feeling sits with one observation: give its id. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const SIT_NOT_FOUND = `There is no such observation. Nothing was written.`;

// worded: Simon, 30 Nov 2026 (from Fable's draft) (round 2 reads H1: sit finds by text as mind_edit does)
export const SIT_AMBIGUOUS = (textMatch: string, total: number, list: string, more: string): string =>
  `remember: text_match "${textMatch}" is found inside ${total} observations that are still true, and is the whole text of none of them or of more than one. ` +
  `remember {as: "feeling", id} only sits with a single observation the text matches exactly, so choose the one you mean by observation_id:\n${list}${more}\nNothing was written.`;

// worded: Simon, 23 Dec 2026
export const SIT_FOUND_VIA = (query: string): string =>
  ` *(found via "${query}")*`;

// worded: Simon, 23 Dec 2026
export const SIT_DONE = (id: unknown, entity: unknown, weight: unknown, newCharge: string, matchInfo: string, contentPreview: string, sits: number, sitNote: string): string =>
  `Sat with observation #${id} on **${entity}** [${weight}/${newCharge}]${matchInfo}\n"${contentPreview}..."\n\nSit #${sits}: ${sitNote}`;

// --- write vocabulary ---

// worded: Simon, 23 Dec 2026
export const VOCAB_NOT_KEPT = (tool: string, field: string, shown: string, allowed: string): string =>
  `${toolSaid(tool)}: ${field} ${shown} is not one the house keeps. Use one of: ${allowed} (or leave it out). Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const VOCAB_EMOTION_WORDS = (tool: string): string =>
  `${toolSaid(tool)}: emotion is words: a string, or a list of strings. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const VOCAB_CONSOLIDATED_IS_DAEMONS = (tool: string): string =>
  `${toolSaid(tool)}: source 'consolidated' is the daemon's, for the summaries it makes; your own words written with it would be shown back to you as its reading. If you drew this together yourself, use realization (an insight) or inferred (a conclusion). Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const VOCAB_NOTHING_WRITTEN = "Nothing was written.";

// worded: Simon, 23 Dec 2026
export const VOCAB_DB_WOULD_NOT_KEEP_COLUMN = (tool: string, column: string, allowed: string, ending: string): string =>
  `${toolSaid(tool)}: the database would not keep that ${column}. Use one of: ${allowed} (or leave it out). ${ending}`;

// worded: Simon, 23 Dec 2026
export const VOCAB_DB_WOULD_NOT_KEEP = (tool: string, what: string, message: string, ending: string): string =>
  `${toolSaid(tool)}: the database would not keep this${what}: ${message}. ${ending}`;

// worded: Simon, 23 Dec 2026
export const VOCAB_KEPT_ENDING = (v: string, list: string, n: number): string =>
  `Observation id${v} ${list} ${n > 1 ? "were" : "was"} kept before it; nothing after ${n > 1 ? "them" : "it"} was written.`;

/** A write of several observations that stopped partway for a reason that is not a refused word (a timeout, a lost connection). No tool prefix: the call's failure line already names the tool. */
// worded: Simon, 26 Oct 2026
export const VOCAB_STOPPED_PARTWAY = (v: string, list: string, n: number): string =>
  `it stopped partway. ${VOCAB_KEPT_ENDING(v, list, n)} Add the rest again.`;
