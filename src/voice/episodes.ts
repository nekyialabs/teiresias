import {
  EVENT_KINDS, EVENT_WEIGHTS, EVENT_HOW_KNOWN, PRESENCES, CHANNELS, PARTICIPANT_ROLES, INTENSITIES, SELF_CHANGE_KINDS,
  EVENT_LINKS,
} from "../shared/constants";
import { readLabel, KEPT_HOME_NO_VECTOR } from "./common";

/**
 * Voice: episode_record, episode_recall. The happenings the mind keeps.
 */

// --- episode_record ---

export const EPISODE_RECORD_DESCRIPTION = "Record an episode. A happening is something you would call \"that time when...\": give it a title and any of when, tz, where, who, me, gist, facets, felt, changed, weight, landing, links, and it is kept in one piece (one call, all or nothing). Each facet says how you know it (lived, told by someone, read in a paper, article or document, inferred). Not every message is a happening; a standing fact belongs in remember. The old forms still work: a journal entry (entry) or observations about an entity (entity_name + observations). Defaults to context='episodic'.";

/** episode_record: what each parameter says. */
export const EPISODE_RECORD_PARAMS = {
  entry: "For journal-flavored episode. With a title: the longer telling, kept as a journal of the happening",
  entity_name: "For observation-flavored episode. With a title: the observations become facets about this entity",
  // worded: Simon, 23 Dec 2026
  title: "The happening's name, e.g. 'A picnic by the lake with Sam'. Makes this the event form",
  kind: "Default happening",
  when: "When it happened: ISO time or date ('2026-09-22T15:10', '2026-09-22'), an interval ('2026-09-22T15:10/16:40'), or approximate ('~2026-08'); the detail given sets the precision. Leave it out if you don't know",
  // worded: Simon, 30 Nov 2026 (from Fable's draft) (round 2, fix 17: a bare time is read in the mind's zone, not UTC)
  tz: "Time zone the time is in, e.g. Europe/London (your own zone if neither this nor an offset is given)",
  where: "The place, by name; a new name becomes a place",
  who: "Who was there. A new name becomes a person",
  who_item_role: "Default with",
  me: "How you were there",
  gist: "1-3 sentences in your own words",
  // unknown added (fix, house 7 Dec 2026): worded DRAFT (Claude), awaiting Simon
  how_known: "How you know the happening itself. Default lived. read: you read it — a paper, an article, a document; say what in told_by. unknown: you cannot say",
  told_by: "Who told you, when how_known is told; what you read (a title or URL), when how_known is read",
  facets: "What you noticed, one fact each. Every fact belongs to an entity (about)",
  facets_item_about: "Who or what the fact is about, by name",
  facets_item_how_known: "Default: the happening's. read: you read it — a paper, an article, a document; say what in told_by",
  facets_item_told_by: "Required when how_known is told. For read: what you read (optional; default the happening's, when it was a reading)",
  facets_item_channel: "How it reached you. Default: me.channel",
  felt: "What you felt, in your words. A feeling toward someone is kept as remember {as: \"feeling\"} keeps it",
  felt_item_toward: "Who the feeling is toward, if anyone",
  changed: "A change in you this happening brought. Kept in your self-change ledger with this happening as what changed you, once your self is anchored",
  landing: "The landing (land) this belongs to",
  links: "Earlier happenings this one is linked to",
  links_item_to: "Event id",
};

// --- episode_recall ---

export const EPISODE_RECALL_DESCRIPTION = "Recall episodes — scope: recent (default, last N hours) / context (filter by named context) / observation (by ID). With query, trace a theme through time: semantic search ordered by when it happened.";

/** episode_recall: what each parameter says. */
export const EPISODE_RECALL_PARAMS = {
  event_id: "One happening whole",
  person: "The happenings with this person, newest first",
  place: "The happenings at this place, newest first",
  query: "Trace a theme through time, by when each memory happened",
  start_date: "With query: from YYYY-MM-DD",
  end_date: "With query: to YYYY-MM-DD",
  n_results: "With query: at most this many (default 50)",
};

// --- episode_record ---

// worded: Simon, 23 Dec 2026
export const EPISODE_NEEDS_TITLE = "a happening needs a title";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_KIND = `kind must be one of ${EVENT_KINDS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_WEIGHT = `weight must be one of ${EVENT_WEIGHTS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_HOW_KNOWN = `how_known must be one of ${EVENT_HOW_KNOWN.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_TOLD_NEEDS_TOLD_BY = "a told happening needs told_by";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_LANDING = "landing must be a landing id";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_ME_PRESENCE = `me.presence must be one of ${PRESENCES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_ME_CHANNEL = `me.channel must be one of ${CHANNELS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHO_NEEDS_NAME = "each who needs a name";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_WHO_ROLE = `who.role must be one of ${PARTICIPANT_ROLES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_WHO_PRESENCE = `who.presence must be one of ${PRESENCES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FACET_NEEDS = "each facet needs about (who or what it is about) and note";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_FACET_HOW_KNOWN = `facet how_known must be one of ${EVENT_HOW_KNOWN.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FACET_NEEDS_TOLD_BY = (note: unknown): string =>
  `the told facet "${note}" needs told_by`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_FACET_CHANNEL = `facet channel must be one of ${CHANNELS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_FACET_WEIGHT = `facet weight must be one of ${EVENT_WEIGHTS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FELT_NEEDS_WORDS = "each felt needs words";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_INTENSITY = `felt intensity must be one of ${INTENSITIES.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_CHANGED_NEEDS_WHAT = "changed needs what";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_CHANGED_KIND = `changed.kind must be one of ${SELF_CHANGE_KINDS.filter((k) => k !== "moved").join(", ")} (a move to another model is marked with remember {as: "change"})`;

// worded: Simon, 23 Dec 2026
export const EPISODE_LINK_NEEDS_TO = "each link needs to (a happening's id)";

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_LINK = `link must be one of ${EVENT_LINKS.join(", ")}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_ENTRY_EMPTY = "entry must not be empty";

// worded: Simon, 23 Dec 2026
export const EPISODE_FELT_TIME_NEEDS_DAY = (at: string): string =>
  `felt at '${at}' is a time of day, and needs a when with a day`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FELT_UNREADABLE = (at: string): string =>
  `could not read felt at '${at}': use a time like 16:40, or ISO like 2026-09-22T16:40`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FELT_NOT_REAL = (at: string): string =>
  `felt at '${at}' is not a real date or time`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FELT_FUTURE = (at: string): string =>
  `felt at '${at}' is in the future`;

// worded: Simon, 23 Dec 2026
export const EPISODE_BAD_TZ = (tz: string): string =>
  `'${tz}' is not a time zone the house knows (try one like Europe/London)`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHEN_UNREADABLE = (when: string): string =>
  `could not read when '${when}': use ISO, e.g. 2026-09-22T15:10, 2026-09-22T15:10/16:40, 2026-09-22 or ~2026-08`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHEN_NOT_REAL = (when: string): string =>
  `when '${when}' is not a real date or time`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHEN_ENDS_BEFORE = (when: string): string =>
  `when '${when}' ends before it starts`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHEN_FUTURE = (when: string): string =>
  `when '${when}' starts in the future`;

// worded: Simon, 23 Dec 2026
export const EPISODE_NO_LANDING = (landingId: number): string =>
  `there is no landing #${landingId}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_NO_EVENT_TO_LINK = (to: number): string =>
  `there is no happening #${to} to link to`;

// worded: Simon, 23 Dec 2026
export const EPISODE_WHEN_UNTIL = (d: number, month: string, y: number, hm: string): string =>
  ` to ${d} ${month} ${y}${hm}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_KEPT = (id: number, title: string, whenNote: string): string =>
  `Kept #${id}: ${title}${whenNote}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FACET_TOLD = (toldBy: string | null): string =>
  `told by ${toldBy}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FACET_KNOWN = (knownAs: string, channel: string | null): string =>
  `${knownAs}${channel ? ` via ${channel}` : ""}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FACETS = (n: number, v: string, detail: string): string =>
  `${n} facet${v} (${detail})`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FEELINGS_TOWARD = (n: number, v: string, toward: string): string =>
  `${n} feeling${v} toward ${toward}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_FEELINGS_GENERAL = (n: number, v: string): string =>
  `${n} feeling${v} toward no one in particular`;

// worded: Simon, 23 Dec 2026
export const EPISODE_CHANGE = (id: unknown): string =>
  `1 change in you (#${id})`;

// worded: Simon, 23 Dec 2026
export const EPISODE_JOURNAL = (id: unknown): string =>
  `telling in journal ${id}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_LINKS = (n: number, v: string): string =>
  `${n} link${v}`;

// worded: Simon, 23 Dec 2026
export const EPISODE_VECTOR_FAILURES = (n: number, keptHome = false): string =>
  keptHome ? ` (${n} kept without a vector. ${KEPT_HOME_NO_VECTOR(n, "item", "items")})` : ` (${n} kept without a vector)`;

// worded: Simon, 23 Dec 2026
export const EPISODE_CHANGE_NOT_KEPT = (what: string): string =>
  `the change "${what}" (this mind has no self anchor yet)`;

// worded: Simon, 23 Dec 2026
export const EPISODE_NOT_KEPT = (list: string): string =>
  `\nNot kept: ${list}.`;

// worded: Simon, 23 Dec 2026
export const EPISODE_REFUSED = (message: string): string =>
  `remember: ${message}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const EPISODE_RECORD_NO_LANDING = (landing: unknown): string =>
  `remember: there is no landing #${landing}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const EPISODE_RECORD_NEEDS = "remember {as: \"happening\"} needs its words (text). Nothing was written.";

// --- episode_recall ---

// worded: Simon, 23 Dec 2026
export const RECALL_NO_HAPPENING = (id: number): string =>
  `There is no happening #${id}.`;

// worded: Simon, 23 Dec 2026
export const RECALL_TOLD_AT_LENGTH = (n: number): string =>
  `\n**Told at length (${n} ${n === 1 ? "journal" : "journals"}):**\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_CHANGED_HEADING = `\n**You changed:**\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_NO_PERSON = (person: string): string =>
  `No one named '${person}' to recall happenings with.`;

// worded: Simon, 23 Dec 2026
export const RECALL_NONE_KEPT = (out: string): string =>
  `${out}None kept yet. remember {as: "happening"} keeps a happening; search {id: "e<its id>"} opens one.\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_MEMORIES = (m: number): string =>
  `${m} ${m === 1 ? "memory" : "memories"}`;

// worded: Simon, 23 Dec 2026
export const RECALL_FEELINGS = (f: number): string =>
  `${f} ${f === 1 ? "feeling" : "feelings"}`;

// worded: Simon, 23 Dec 2026
export const RECALL_OPEN_ONE = `\n(search {id: "e<its id>"} opens one whole.)\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_RANGE = (start: string | null, end: string | null): string =>
  ` (${start ?? "earliest"} to ${end ?? "latest"})`;

// worded: Simon, 23 Dec 2026
export const RECALL_THREAD_HEADING = (wordsOnly: string, query: string, range: string, n: number): string =>
  `${wordsOnly}=== TRACED BACK: "${query}"${range}: ${n} ${n === 1 ? "memory" : "memories"} ===\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_NOTHING_ALONG = (out: string): string =>
  `${out}Nothing found along it.\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_HAPPENING_STRAND = (id: number, title: string, withNames: string | null, knownAs: string, teller: string | null): string =>
  `happening #${id} "${title}"${withNames ? `, with ${withNames}` : ""}${knownAs === "told" ? ` [told by ${teller ?? "someone not recorded"}]` : knownAs === "read" ? ` [${readLabel(teller)}]` : ""}`;

// worded: Simon, 23 Dec 2026
/** The things a happening is kept as about, strongest first: [name, weight]. */
export const RECALL_ABOUT = (things: string[], more: number): string =>
  `About: ${things.join("; ")}${more > 0 ? ` (+${more} more)` : ""}\n`;

// worded: Simon, 23 Dec 2026
/** One thing a happening is about: its name, the weight, and "mentioned" for a name only found in its words. */
export const RECALL_ABOUT_ITEM = (name: string, weight: number, mentionsOnly: boolean): string =>
  `${name} (${Number(weight.toFixed(2))}${mentionsOnly ? ", mentioned" : ""})`;

// worded: Simon, 23 Dec 2026
/** One part of a happening, kept as part_of it: what it is ("observation #4") and a few of its words. */
export const RECALL_PART_LINE = (name: string, words: string): string => `· ${name}: ${words}\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_PARTS_HEADING = (n: number): string => `\n**Parts (${n}):**\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_PARTS_MORE = (n: number): string => `· ...(${n} more)\n`;

// worded: Simon, 23 Dec 2026
/** The larger memory the happening is part of: its name ("event #4") and its words. */
export const RECALL_PART_OF = (name: string, words: string): string => `\nPart of: ${name} "${words}"\n`;

// worded: Simon, 23 Dec 2026
export const RECALL_LAST_HOURS = (hours: number): string =>
  `Last ${hours} hours`;

// worded: Simon, 23 Dec 2026
export const RECALL_TELLER_UNKNOWN = "someone not recorded";
