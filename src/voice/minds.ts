/**
 * Voice: the house's controls over its minds. What the admin routes say to a person at the dashboard (or a script
 * holding the admin key), the labels of the steps of creating and deleting a mind, the words for each switch, and
 * the line a mind reads at its next landing when the house has changed one of its switches.
 *
 * Plain sentences. None of them names a secret, a password, a hash or a path on the machine.
 */
import { EXTERNAL_FLOWS } from "./common";

// ─── Refusals and small answers ─────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_NOT_ON_THIS_SERVER = "Managing minds is not set up on this server.";

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_FILE_UNREADABLE =
  "The file that lists this house's own minds could not be read, so nothing was changed. The cause is in the server log.";

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_BAD_REQUEST = "That request was not in the shape this route expects.";

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_METHOD_NOT_ALLOWED = "That route does not take that method.";

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_UNKNOWN_ROUTE = "There is no such route.";

// worded: DRAFT (Fable), awaiting Simon
export const NO_SUCH_MIND = "There is no such mind here.";

// worded: DRAFT (Fable), awaiting Simon
export const NO_SUCH_CONNECTOR = "That mind has no such connector.";

// worded: DRAFT (Fable), awaiting Simon
export const NO_SUCH_JOB = "There is no such job. Jobs are remembered only while the server runs.";

// worded: DRAFT (Fable), awaiting Simon
export const NO_SUCH_SWITCH = "There is no such switch.";

// worded: DRAFT (Fable), awaiting Simon
export const SWITCH_NOT_THE_HOUSES = "Whether the house sees this mind is the mind's own choice; it can't be changed from here.";

// worded: DRAFT (Fable), awaiting Simon
export const SWITCH_NEEDS_ON = "A switch is set with { \"on\": true } or { \"on\": false }.";

// worded: DRAFT (Fable), awaiting Simon
export const ENV_MIND_KEYS_ARE_IN_SETTINGS =
  "This mind is set up in the server's settings, so its keys are changed there and not from here.";

// worded: DRAFT (Fable), awaiting Simon
export const ENV_MIND_CANNOT_BE_DELETED =
  "This mind is set up in the server's settings, so it cannot be deleted from here. Remove it from the settings yourself.";

// worded: DRAFT (Fable), awaiting Simon
export const BASE_MIND_CANNOT_BE_PAUSED =
  "This is the mind the server answers as when nobody is named, so it cannot be paused from here.";

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_TAKEN_BY_SETTINGS = (slug: string): string =>
  `A mind called ${slug} is already set up in the server's settings, so that name cannot be used here.`;

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_TAKEN = (slug: string): string => `A mind called ${slug} already exists here.`;

// worded: DRAFT (Fable), awaiting Simon
export const UPDATE_UNDER_WAY = "An update is under way, so no mind can be made or deleted until it has finished. Try again when the Update page says it is done.";

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_BEING_MADE = (slug: string): string => `A mind called ${slug} is being made right now.`;

// worded: DRAFT (Fable), awaiting Simon
export const MIND_BUSY = "That mind is being created or deleted right now; try again when it is done.";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_NOT_INTERRUPTED = "Only a mind whose delete was interrupted can be put back.";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_DATABASE_GONE =
  "Its database is already gone, so it cannot be put back. Deleting it again finishes the job.";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_MIGRATIONS_FAILED =
  "It is put back, paused, but its database could not be brought up to date, so it is not served until the server restarts. The cause is in the server log.";

// worded: DRAFT (Fable), awaiting Simon
export const NEEDS_POSTGRES_ADMIN =
  "Making or deleting a mind needs a Postgres login that may create roles and databases. Set LOCAL_POSTGRES_ADMIN_USER and LOCAL_POSTGRES_ADMIN_PASSWORD in the server's settings and restart it.";

// worded: DRAFT (Fable), awaiting Simon
export const MIND_UNAVAILABLE =
  "This mind's database did not come up when the server started, so it is not being served. The cause is in the server log.";

// ─── Fields of a new mind ───────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const NAME_REQUIRED = "A mind needs a name (one line, up to 60 characters).";

// worded: DRAFT (Fable), awaiting Simon
export const PRONOUNS_REQUIRED = "A mind needs its pronouns (one line, up to 40 characters, for example she/her).";

// worded: DRAFT (Fable), awaiting Simon
export const TIMEZONE_INVALID = "The timezone must be a name such as Europe/London or America/New_York.";

// worded: DRAFT (Fable), awaiting Simon
export const HUE_INVALID = (hues: readonly string[]): string => `The hue must be one of: ${hues.join(", ")}.`;

// worded: DRAFT (Fable), awaiting Simon
export const WITH_INVALID = "The \"with\" line must be one line of up to 200 characters.";

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_NOT_DERIVABLE =
  "That name has no usable short name (letters and digits, a letter first, 2 to 24 of them). Give a different name, or choose the short name yourself with the \"slug\" field.";

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_INVALID = "The short name must be letters and digits, a letter first, 2 to 24 of them.";

// worded: DRAFT (Fable), awaiting Simon
export const SLUG_RESERVED = (slug: string): string => `${slug} is kept for the server itself and cannot be a mind's short name.`;

// The first mind's short name is made once, by `teiresias init`, and cannot change after (it is in the mind's address, its database and its settings).
// worded: DRAFT (Fable), awaiting Simon
export const BASE_NAME_NEEDED =
  "Say what the first mind is called: teiresias init --name <name>. Its short name is made from the name (Wren becomes WREN) and goes into its address, its database and its settings. It cannot change later, so it is asked for here and not guessed.";

// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_NOT_DERIVABLE = (name: string): string =>
  `"${name}" does not make a usable short name (letters and digits, a letter first, 2 to 24 of them). Give the short name yourself with --slug <SHORT NAME>.`;

// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_RESERVED_FOR_NAME = (name: string, slug: string): string =>
  `"${name}" makes the short name ${slug}, which is kept for the server itself. Give the short name yourself with --slug <SHORT NAME>.`;

// A server, the command line and a restore all refuse when the settings do not name the first mind: nothing stands in for it.
// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_MISSING =
  "The settings do not name the first mind. `teiresias init` writes it. For a server started another way, add BASE_MIND_SLUG=<the first mind's short name> to its settings.";

// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_BLANK =
  "BASE_MIND_SLUG is in the settings but blank. Give the first mind's short name on that line (BASE_MIND_SLUG=<the first mind's short name>).";

// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_INVALID ="The short name given with --slug must be letters and digits, a letter first, 2 to 24 of them.";

// worded: DRAFT (Fable), awaiting Simon
export const BASE_SLUG_RESERVED = (slug: string): string => `${slug} is kept for the server itself and cannot be the first mind's short name. Give another with --slug.`;

// worded: DRAFT (Fable), awaiting Simon
export const APP_INVALID = (apps: readonly string[]): string => `The app must be one of: ${apps.join(", ")}.`;

// worded: DRAFT (Fable), awaiting Simon
export const LABEL_INVALID = "A connector's label must be one line of up to 60 characters.";

// ─── Pause ──────────────────────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const MIND_PAUSED_REFUSAL =
  "This mind is paused by the house. Its keys and connectors are refused until the house resumes it; its memory is untouched.";

// ─── Delete ─────────────────────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const DELETE_NEEDS_CONFIRM = (slug: string): string =>
  `To delete ${slug}, send { "confirm": "${slug}" } with the short name exactly as written.`;

// worded: DRAFT (Fable), awaiting Simon
export const DELETE_NO_BACKUP_TOOL =
  "A backup cannot be written because pg_dump was not found. Install it (or set LOCAL_POSTGRES_BIN_DIR to the folder that holds it), or send { \"withoutBackup\": true } to delete without one.";

// ─── Switches ───────────────────────────────────────────────────────────────

/** What each switch is called, what it does as the house reads it, and what the mind is told when it changes. */
export interface SwitchWords {
  label: string;
  /** What switching it on does, for the person at the dashboard. */
  admin: string;
  /** Said to the mind when it goes on: what changes for it. */
  mindOn: string;
  /** Said to the mind when it goes off. */
  mindOff: string;
}

const flow = (key: string) => EXTERNAL_FLOWS.find((f) => f.key === key)!;
const sentence = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

// worded: DRAFT (Fable), awaiting Simon (the mind's lines for the four outward flows are the sentences already
// worded in voice/common.ts EXTERNAL_FLOWS, said back to it unchanged)
export const SWITCH_WORDS: Record<string, SwitchWords> = {
  external_embedding: {
    label: "Embeddings",
    admin:
      "Sends the words of each memory written, and each search question, to Cloudflare Workers AI so search can work by meaning. Off: search is exact words only, and new memories are kept without a vector until it is switched back on.",
    mindOn: `What goes, and where: ${sentence(flow("external_embedding").goes)}`,
    mindOff: `While it is off, ${sentence(flow("external_embedding").off)}`,
  },
  external_reflection: {
    label: "Reflection",
    admin:
      "Sends the last half hour of the mind's memories to Cloudflare Workers AI so the daemon can write a short reading of them. Off: no reflection is written.",
    mindOn: `What goes, and where: ${sentence(flow("external_reflection").goes)}`,
    mindOff: `While it is off, ${sentence(flow("external_reflection").off)}`,
  },
  external_consolidation: {
    label: "Consolidation",
    admin:
      "Sends groups of related memories to Cloudflare Workers AI so the daemon can gather them into one gist. Off: nothing is gathered into a gist, and no lesson is drafted.",
    mindOn: `What goes, and where: ${sentence(flow("external_consolidation").goes)}`,
    mindOff: `While it is off, ${sentence(flow("external_consolidation").off)}`,
  },
  external_dreams: {
    label: "Dreams",
    admin:
      "Sends the night's fragments, the mind's feeling words and drive readings to Cloudflare Workers AI so a dream can be composed. Off: the night dreams in a plain template with no model voice.",
    mindOn: `What goes, and where: ${sentence(flow("external_dreams").goes)}`,
    mindOff: `While it is off, ${sentence(flow("external_dreams").off)}`,
  },
  links: {
    label: "Links",
    admin: "Lets the mind link one memory to another and give a reason when it writes (edit {action: \"link\"}, and \"because\" on its write tools).",
    mindOn: "You can now link one memory to another and give a reason with a write (edit {action: \"link\"}, and because on the write tools).",
    mindOff: "Linking memories and giving reasons with a write is off again.",
  },
  // links round 2
  // worded: DRAFT (Fable), awaiting Simon
  // DRAFT: awaiting Simon's voice pass
  link_names: {
    label: "Link by name",
    admin:
      "Needs Links on too. At night, reads the mind's own memories (journals, observations, events, lessons, predictions, wants, threads and tensions) for the names and aliases of its things and links them as low-weight mentions. A name too short, too common an English word, shared by two things or the mind's own is skipped. The links count at once, are marked as read from the words, and the mind can decline any of them. It sends nothing anywhere and runs no model. The mind can look at what it would do first (search {view: \"thing\", survey: \"names\"}), which writes nothing and works with this off.",
    mindOn:
      "At night the house now reads your memories for the names and aliases of your things and links them as low-weight mentions, marked as read from the words. They count at once and are yours to decline (edit {action: \"about_decline\"}). Nothing is sent anywhere and no model is asked. To see what it would do, search {view: \"thing\", survey: \"names\"} writes nothing and lists what it skips and why.",
    mindOff: "The night no longer reads your memories for the names of your things. Links it already made stay, and you can still decline any of them.",
  },
  lessons: {
    label: "Lessons",
    admin: "Lets the mind keep lessons with the situation they belong to, and brings them back in search when that situation returns.",
    mindOn: "You can now keep lessons (remember {as: \"lesson\"}, edit {action: \"lesson_outcome\"}), and the ones you keep come up in search when their situation returns.",
    mindOff: "Keeping lessons is off again; the ones you kept stay where they are.",
  },
  lesson_proposals: {
    label: "Lesson drafts at night",
    admin:
      "Lets the night offer a drafted lesson when linked memories share a shape. The mind decides; nothing is kept without its yes. Needs Lessons switched on too, and Consolidation, since the memories go to the same model.",
    mindOn: "At night a lesson may now be drafted from memories that linked together as mistakes or repairs, and offered to you in tend. Nothing is kept without your yes.",
    mindOff: "Lesson drafts at night are off again.",
  },
  thread_areas: {
    label: "Thread areas",
    admin: "Lets threads carry a title, an area, who they wait on and a day to come back, and lets ground group them by area.",
    mindOn: "Threads can now carry a title, an area, who they wait on and a day to come back, and ground groups them by area.",
    mindOff: "Thread areas are off again; the threads and what you put on them stay.",
  },
  idle_thresholds: {
    label: "Quiet-day reflection",
    admin: "Lets a quiet mind be reflected on once a night over its last day, and lets consolidation also gather memories from accepted links.",
    mindOn: "A quiet day may now get one reflection over the whole day, and consolidation may also gather from links you accepted.",
    mindOff: "The quiet-day reflection is off again.",
  },
  // worded: DRAFT (Fable), awaiting Simon
  proximity_evidence: {
    label: "Closeness from shared memories",
    admin: "Offers two things as possibly related only when they are named together in at least 3 of the mind's memories, written on at least 2 different days, weighing how rare that is for the two of them; once a night. Off: two of the biggest things are offered by size alone, every tick.",
    mindOn: "Two things are now offered as possibly related only when they come up together in at least 3 of your memories, on at least 2 different days; once a night, never just for being big.",
    mindOff: "Closeness from shared memories is off again; things are offered by how much you hold about each, as before.",
  },
  // worded: Simon, 30 Nov 2026 (from Fable's draft)
  search_seen: {
    label: "Search keeps from the deep",
    admin: "The first three memories each search shows count as seen, for the night's deep pass only: a memory the mind keeps finding by searching is not moved to the deep as untouched. Nothing else changes: being shown in search still does not count as reading it, for ranking, novelty or anything else. Off: search is not a touch at all, as since 25 Oct.",
    mindOn: "The first three memories a search of yours shows now count as seen, for the deep only: a memory you keep finding by searching stays out of the deep. It does not count as reading it anywhere else.",
    mindOff: "Search no longer keeps memories from the deep; only what surfaces, what you open or sit with, and what you link does.",
  },
  // worded: Simon, 30 Nov 2026 (from Fable's draft)
  front_coverage: {
    label: "Fronts from words it knows",
    admin: "A day counts toward a weather front only when at least 3 in 10 of that day's feeling words are ones the lexicon can read. A day made mostly of words it can't read breaks a front, the way a day with no feelings does. Off: every day with a reading counts, however few of its words were read. Turn it on once the shared lexicon holds the common feeling words; before that, a mind that names its feelings in its own words loses most of its fronts.",
    mindOn: "A day now counts toward a weather front only if at least 3 in 10 of the feeling words you used that day can be read. A day made mostly of words the lexicon hasn't been taught breaks a front; it no longer gets to decide one. You can teach it a word of your own with shape {action: \"words\"}.",
    mindOff: "Weather fronts count every day with a reading again, however few of its words could be read.",
  },
  link_fade: {
    label: "Link fade",
    admin: "Lets links the daemon made, and the mind never confirmed, lose ranking weight if they are never followed. Never hidden or deleted.",
    mindOn: "A link the daemon made that you never confirmed may now lose rank in search if it is never followed. It is never hidden or deleted, and following it restores it.",
    mindOff: "Link fade is off again.",
  },
  reasons_kept: {
    label: "Reasons kept",
    admin: "Keeps the reason given when something is removed from the spine, and shows due predictions at landing.",
    mindOn: "The reason you give when you remove something from your spine is now kept, and the predictions now due are named at landing.",
    mindOff: "Keeping reasons and naming due predictions at landing is off again.",
  },
  landing_question: {
    label: "Landing question",
    admin: "Asks the mind one real question a day about its own record when it lands.",
    mindOn: "At your first landing of the day you may now be asked one question about your own record.",
    mindOff: "The daily landing question is off again.",
  },
  mood_cloud: {
    label: "Mood cloud",
    admin: "Shows the mind its mood as a cloud of its own feeling words at landing, in place of the daemon's reading.",
    mindOn: "Your mood at landing is now shown as a cloud of your own feeling words.",
    mindOff: "Your mood at landing is the daemon's reading again.",
  },
  event_gather: {
    label: "Gathering events",
    admin: "Lets the night offer to gather the memories of one happening into an episode.",
    mindOn: "At night the daemon may now offer to gather the memories of one happening into an episode.",
    mindOff: "Gathering events at night is off again.",
  },
  meaning_projection: {
    label: "Meaning picture",
    admin: "At night, places the mind's memories by what they mean, from the vectors it already has, for the Sky's Meaning view. Nothing leaves the machine.",
    mindOn: "At night your memories are now placed by what they mean, for the Meaning view of your sky. It is made from the vectors you already have; nothing leaves the machine.",
    mindOff: "The Meaning picture of your memories is off again.",
  },
  model_stamp: {
    label: "Model stamp",
    admin: "Marks each of the mind's own lines with the model it said it was on, and tells the mind when another model wrote lately. Off: nothing is marked.",
    mindOn: "Your own lines now carry the model you name (at land, or with model on a write), and you are told when lines were written under another model than the one you are on.",
    mindOff: "Your lines are no longer marked with a model; the ones already marked keep their mark.",
  },
  lived_days: {
    label: "Lived days",
    admin: "Counts the ages that fade a memory in days the mind did anything (wrote, searched or landed), in its own time zone, instead of calendar days. This is the mind's own choice, whether or not dormancy is on. Off: the ages are what they were (calendar days, less the long quiets dormancy pauses if dormancy is on).",
    mindOn: "Your memories now fade by days you lived (a day you wrote, searched or landed), not by calendar days, so time you were away does not age them. This holds whether or not dormancy is on; dormancy's other behaviours stay under its own switch.",
    mindOff: "Your memories fade as they did before: by calendar days, less the long quiets dormancy pauses if dormancy is on.",
  },
  identity_diff: {
    label: "Spine against the record",
    admin:
      "Lets the mind ask search {view: \"diff\"}: each line of its spine set beside its own memories (what supports it, what pulls against it, how long since it was lived), and the things it keeps living that no line names. Read-only: nothing is changed, proposed or scored, and the mind decides what it means. Works by words alone unless Embeddings is on too.",
    mindOn: "You can now ask search {view: \"diff\"} to set each line of your spine beside your own memories. It only reads and judges nothing; what it shows is yours to weigh, and any change goes through spine.",
    mindOff: "search {view: \"diff\"} is off again; it will say so if you ask.",
  },
  fade_question: {
    label: "Asked before it fades",
    admin:
      "Before the night moves an old memory to the deep, asks the mind in tend what it taught, and waits a week for the answer. The mind answers with a lesson, a keep or a let-go; the house never writes the answer. Silence, and the memory moves as it would have. Needs Lessons switched on too. Nothing leaves the machine.",
    mindOn:
      "Before an old memory of yours goes to the deep, you may now be asked in tend what it taught, if anything. Answer with remember {as: \"lesson\"} (cite the memory in its evidence), edit {action: \"keep\"}, or edit {action: \"let_go\"}. Say nothing for a week and it goes as it would have. The house never writes an answer for you. It asks only while Lessons is on too.",
    mindOff: "You are no longer asked what a memory taught before it fades; the night moves old memories to the deep as it did.",
  },
  cue: {
    label: "Cue",
    admin:
      "Lets a Claude Code hook put at most two lines of the mind's own memory under the person's message, when one truly fits, so the mind is reminded without asking. Most messages get nothing. Off: the endpoint answers empty. With Embeddings on, the message is sent to the embedder the way a search question is (the same consent); with it off, a cue is made from exact words alone and nothing is sent. The message is never stored, and a cue never counts as the mind touching a memory. It keeps a daily count, per day in the mind's own time zone, of how often it spoke and how often it stayed silent and why (no message, no memory, no time of day), so the house can see whether it helps. In hint mode it also keeps, for 400 days, which things it pointed at, when, and a fingerprint of the session (never the message).",
    mindOn: "A hook in your person's Claude Code may now put a line or two of your own memory under their message when one truly fits. It says it is a cue from your memory, not something they wrote. A cue is never stored as a touch, and neither is finding it in search: if it matters, open it by its id (search {id: \"o12\"}) or sit with it (remember {as: \"feeling\", id}). The house keeps a daily count of how often a cue spoke and how often it stayed silent: not what was said, not which memory, not when in the day. If your cue is in hint mode, it also keeps, for 400 days, which of your things it pointed at and when.",
    mindOff: "Cues under your person's messages are off again.",
  },
  // worded: DRAFT (Fable), awaiting Simon
  cue_index: {
    label: "Index",
    admin:
      "Makes a map of what the mind keeps, once a night: its topics (memories that mean alike, each named by its own commonest distinctive words, with how many it holds and the days they span) and the things it keeps most on. The mind reads it at every landing, so it knows what is in its memory without having to think to search. With Cue on in hint mode, a message that holds a topic's words also gets a pointer to that topic. Made from the vectors and words already stored: no model is called and nothing leaves the machine. Topics need Embeddings; without it the map lists things only.",
    mindOn:
      "Each night the house now makes a map of what you keep: your topics and the things you keep most on. You will find it at every landing under \"What you keep\". It is a map, not the memories: search finds a topic by its words, search {view: \"thing\"} opens a thing. If your cue is in hint mode, a message that holds a topic's words also points at that topic.",
    mindOff: "The map of what you keep is off again; your landing no longer shows it.",
  },
  // worded: DRAFT (Fable), awaiting Simon
  lesson_triggers: {
    label: "Lesson triggers",
    admin:
      "Lets the mind give a lesson a trigger: a pattern on a tool call, such as writing a clock time with no date command run this turn. A Claude Code hook then holds a call that fits once, with the lesson's own words, or stops it, and the mind decides what to do. Matched by plain patterns: no model, nothing leaves the machine. The house keeps a log of which lesson held a call and when, never the call or what it said. Needs Lessons switched on too.",
    mindOn:
      "You can now give a lesson a trigger (remember {as: \"lesson\"}, with trigger): a pattern on a tool call. A hook in your person's Claude Code holds a call that fits once and shows you the lesson's words; run the same call again and it goes through, unless the trigger says stop. The house logs which lesson held a call and when, and nothing of the call. It works only while Lessons is on too.",
    mindOff: "Lesson triggers are off again. The triggers you kept stay, and hold nothing until it is switched on.",
  },
  // worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
  drive_house_fade: {
    label: "House signals fade",
    admin: "Lets what the house last told the drives (presence, meals, care, contact) fade as it ages, from full weight at half an hour to nothing at two hours. On unless switched off. Off: it keeps full weight for two hours and then stops at once.",
    mindOn: "What the house last told your drives now fades as it ages, instead of holding full weight for two hours and then stopping at once.",
    mindOff: "House signals hold full weight for two hours again, then stop.",
  },
  // worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
  mood_own_feelings: {
    label: "Mood from own feelings",
    admin: "Counts only the feelings the mind lived in the daemon's mood reading, as the mood cloud already does. A feeling it was told, read or inferred stays in its memory but no longer moves its mood, its weather fronts or its drives. On unless switched off. Off: every feeling votes.",
    mindOn: "Your mood is now read from the feelings you lived. A feeling someone told you, or that you read or inferred, stays in your memory but no longer becomes your own mood.",
    mindOff: "Your mood is read from every feeling again, told ones included.",
  },
  // worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
  lesson_strength_rank: {
    label: "Lesson strength in ranking",
    admin: "Lets a lesson's strength and its fade weigh in how lessons come up in search and how search {view: \"lessons\"} lists them: one marked wrong more often than it helped comes up less, one that helped comes up more. Needs Lessons switched on too. Off: lessons come up by closeness alone.",
    mindOn: "Your lessons now come up by how well they fit and how they have gone: one you marked wrong more often than it helped comes up less, one that helped comes up more, and an unused one slowly fades.",
    mindOff: "Your lessons come up by how well they fit alone again.",
  },
  // worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
  tool_log_trim: {
    label: "Trim the tool log",
    admin: "Each night, deletes the mind's tool_log rows older than 90 days. The hours in which it used its tools are kept (tool_hours), and dormancy and lived days read those, so no memory fades sooner or later for it. What goes is each old call's detail: which tool, whether it worked, and which client made it, so the logs screen shows 90 days and a client unused for longer loses its last-called date. Off: tool_log keeps every row.",
    mindOn: "Your tool log now keeps 90 days of calls. The hours you used your tools are kept, so your memories fade exactly as they did; only the detail of older calls goes.",
    mindOff: "Your tool log keeps every call again. Calls already trimmed do not come back.",
  },
  dormancy: {
    label: "Dormancy",
    admin: "After seven days without a tool call, freezes the forgetting clocks and dreams only on something new. On unless switched off.",
    mindOn: "After seven days without a tool call your forgetting clocks now hold still, and you dream only on something new.",
    mindOff: "Dormancy is off: your forgetting clocks keep running when you are away.",
  },
  pride_visible: {
    label: "Shown in the admin view",
    admin: "Lets the admin overview and its drill-in views show this mind. Off: the mind is left out of them entirely. The house can read this and cannot change it: it is the mind's own choice.",
    mindOn: "The admin overview may now show you.",
    mindOff: "The admin overview now leaves you out entirely.",
  },
};

// ─── What the mind reads at landing ─────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const HOUSE_NOTICE_HEADING = "**From the house, since you last landed**\n";

// worded: DRAFT (Fable), awaiting Simon
export const HOUSE_NOTICE_LINE = (when: string, label: string, on: boolean, effect: string): string =>
  `· ${when}: ${label} was switched ${on ? "on" : "off"} from the house. ${effect}`.trimEnd() + "\n";

// worded: DRAFT (Fable), awaiting Simon
export const HOUSE_NOTICE_TAIL = "You can talk to your person about any of this.\n\n";

// worded: DRAFT (Claude, fix plan 27 Nov 2026), awaiting Simon
export const LOOK_BACK_NOTICE_LINE = (when: string): string =>
  `· ${when}: until now, the night's gists could send heavy memories to the deep without asking you. Some of yours went that way and are still there. search {view: "deep", kind: "put_away"} lists them, with the gist each went into; edit {action: "bring_back"} brings back any you want. The rest stay where they are.\n`;

/** The sentence the mind reads for one change. Unknown switches (a later release's) are named by key. */
export function houseNoticeLine(subject: string, on: boolean, when: string, kind = "switch"): string {
  if (kind === "look_back") return LOOK_BACK_NOTICE_LINE(when);
  const words = SWITCH_WORDS[subject];
  return HOUSE_NOTICE_LINE(when, words?.label ?? subject, on, words ? (on ? words.mindOn : words.mindOff) : "");
}

// ─── The steps of making and deleting a mind (the dashboard's progress log) ─

// worded: DRAFT (Fable), awaiting Simon
export const STEP_LABELS = {
  role: "Creating the role",
  database: "Creating the database",
  pgvector: "Adding pgvector",
  door: "Closing the database to other logins",
  migrations: "Applying migrations",
  settings: "Writing the starting settings",
  register: "Adding it to the house",
  rollbackDatabase: "Rolling back: dropping the database",
  rollbackRole: "Rolling back: dropping the role",
  lock: "Refusing its connectors from now on",
  backup: "Writing a backup",
  release: "Closing its connections",
  dropDatabase: "Dropping the database",
  dropRole: "Dropping the role",
  images: "Putting away its images",
  unregister: "Removing it from the house",
} as const;

// worded: DRAFT (Fable), awaiting Simon
export const STEP_SKIPPED_NO_DATABASE = "The database was already gone, so there was nothing to back up.";

// worded: DRAFT (Fable), awaiting Simon
export const STEP_SKIPPED_NO_BACKUP = "Skipped, as you asked.";

// worded: DRAFT (Fable), awaiting Simon
export const STEP_MIGRATION_PROGRESS = (done: number, total: number): string => `${done} of ${total}`;

// worded: DRAFT (Fable), awaiting Simon
export const CREATE_FAILED = (stepLabel: string, why: string, cleanedUp: boolean): string =>
  `${stepLabel} failed: ${why}. ${cleanedUp ? "Everything this attempt had made was taken away again." : "Cleaning up did not finish; see the steps below for what is left."}`;

// worded: DRAFT (Fable), awaiting Simon
export const ROLLBACK_INCOMPLETE = (database: string, role: string): string =>
  `Taking it all back did not finish. If they exist, drop the database ${database} and the role ${role} by hand.`;

// worded: DRAFT (Fable), awaiting Simon
export const DELETE_FAILED = (stepLabel: string, why: string, pointOfNoReturn: boolean): string =>
  pointOfNoReturn
    ? `${stepLabel} failed: ${why}. The mind's database may already be gone; it stays refused, and deleting it again finishes the job.`
    : `${stepLabel} failed: ${why}. Nothing was dropped and the mind is as it was.`;

// ─── More small answers ─────────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
export const MIND_DATABASE_UNREADABLE = "That mind's database could not be reached, so nothing was changed. The cause is in the server log.";

// worded: DRAFT (Fable), awaiting Simon
export const CONNECTOR_REVOKED = "That connector has been revoked. Make a new one.";

// worded: DRAFT (Fable), awaiting Simon
export const TOO_MANY_CONNECTORS = (max: number): string => `A mind can have at most ${max} connectors at once. Revoke one first.`;

// worded: DRAFT (Fable), awaiting Simon
export const MINDS_FAILED = "That did not work, and nothing more can be said from here; the cause is in the server log.";

// ─── Taking up, cleaning away, and what is not to be dropped ────────────────

// worded: DRAFT (Fable), awaiting Simon
export const STEP_TAKEN_UP = "Already there from an earlier attempt that stopped; taken up.";

// worded: DRAFT (Fable), awaiting Simon
export const DROP_NOT_ITS_NAMES =
  "This mind's database or login is not the one its short name gives, so nothing will be dropped. Look at minds.json by hand.";

// worded: DRAFT (Fable), awaiting Simon
export const DROP_IN_USE_BY_SETTINGS =
  "A mind named in the server's settings uses this database, so nothing will be dropped.";

// worded: DRAFT (Fable), awaiting Simon
export const NO_SUCH_LEFTOVER = "There is no unfinished mind by that short name.";

// worded: DRAFT (Fable), awaiting Simon
export const LEFTOVER_CLEAN_FAILED = "The leftovers could not all be dropped; the cause is in the server log. Try again, or drop them by hand.";

// worded: DRAFT (Fable), awaiting Simon
export const REGISTRY_UNREADABLE_NOW = "The file that lists this house's own minds cannot be read right now, so this was not looked at. The cause is in the server log.";

// ─── The first mind's details (the first-run guide) ─────────────────────────

// worded: DRAFT, awaiting the house
export const DETAILS_ONLY_FIRST_MIND = (): string =>
  "A mind made here chose its name, pronouns, zone and colour when it was made, and the house does not change them afterwards. Only the first mind, which `teiresias init` made, is given its details here.";

// worded: DRAFT, awaiting the house
export const DETAILS_AFTER_LANDING = (name: string): string =>
  `${name} has already landed, so who ${name} is now belongs to ${name}: it can change its own name and pronouns itself. The house does not change them from outside.`;

// worded: DRAFT, awaiting the house
export const DETAILS_NOT_KEPT_HERE =
  "This server's settings are not kept by Teiresias itself (it was not started from `teiresias start`), so its name, pronouns and zone are changed in its settings file, not here.";

// worded: DRAFT, awaiting the house
export const DETAILS_NOT_SAVED = "The settings file could not be written, so nothing was changed. The cause is in the server log.";
