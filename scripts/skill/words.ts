/**
 * The words the generated pages need and no code says to a reader who does not
 * know the house: what each pass of the night does, and what each per-mind
 * setting holds where the dashboard has no words for it (src/voice/minds.ts
 * SWITCH_WORDS words the ones it shows).
 *
 * Kept by hand, and held to the code two ways: a pass or a setting with no words
 * here stops the generator, and so do words for one that is gone; and every
 * setting a pass is said to ask must be read by the code the pass runs
 * (./night.ts asksChecked).
 */

export interface PassWords {
  /** What the pass does, for someone who has never read the daemon. */
  says: string;
  /** Settings it asks inside itself, so it runs (and may do nothing) whatever they say. A switch in its stage's condition is found by the generator. */
  asks?: readonly string[];
}

// worded: DRAFT (Claude), awaiting Simon
export const PASS_WORDS: Record<string, PassWords> = {
  "Recent observations read": { says: "Reads what the mind itself kept in the last 48 hours, with the things it sits on: the rest of the tick finds what is hot and what recurs from it." },
  "Mood read": { says: "Reads the mood the mind is shown, from the feelings in its affect stream.", asks: ["mood_own_feelings"] },
  "Relations read": { says: "Reads every relation between things, for the most connected ones and the patterns among them." },
  "mood_log insert": { says: "Keeps one row of mood history: the reading at this tick." },
  "Weather front": { says: "Looks for heavy or bright days in a row, up to yesterday, and names the run as a front the landing can show.", asks: ["front_coverage"] },
  Dormancy: { says: "Reads whether the mind is dormant (no tool use for 7 days). While it is, its forgetting clocks stand still. On unless the mind stores it false.", asks: ["dormancy"] },
  "Lived days": { says: "With `lived_days` on, makes the clock the forgetting passes use, counting only days on which the mind did something. If the switch or the days cannot be read, the forgetting that goes by age holds for this tick.", asks: ["lived_days"] },
  Proposals: { says: "Makes offers for `tend`: memories that keep coming up together, and pairs of things that may belong together. Expires old ones nobody answered.", asks: ["proximity_evidence"] },
  "Proximity offers": { says: "Not a pass of its own: a row in the night log that says the half of Proposals that offers pairs of things failed." },
  Orphans: { says: "Keeps the not-surfaced list `tend` shows: medium and heavy memories, 30 or more days old, that never came up and were not read lately. Takes off the ones that no longer fit." },
  Novelty: { says: "Works out every memory's novelty again (it falls as the memory comes up and recovers with rest) and moves its charge on: fresh, active, processing." },
  "Deep archive": { says: "Moves light and medium memories nothing has touched for long to the deep, by the mind's own `forgetting` numbers where it has them. Never a heavy or kept one, nor one on a foundational or closed thing. With `fade_question` on, it asks in `tend` first.", asks: ["forgetting", "fade_question", "search_seen"] },
  "Embedding backfill": { says: "Gives a vector to live rows that have none, or an outdated one, a few a tick: memories, threads, spine lines, happenings, lessons, journals, things. With `external_embedding` off it embeds nothing, and they wait.", asks: ["external_embedding"] },
  Retention: { says: "Thins or removes records that would grow without end: old mood readings, drive events, co-surfacing counts, all but the newest 20 versions of a memory, expired offers, write receipts and, with `tool_log_trim` on, old tool calls. No memory and no feeling toward a person is touched.", asks: ["tool_log_trim"] },
  Consolidation: { says: "Asks the night's model for a gist of memories that belong together. A mind whose `forgetting` row says `\"consolidation\": \"propose\"` is offered it in `tend` and nothing moves; for any other the gist is kept and the memories it gathered go to the deep.", asks: ["forgetting", "idle_thresholds"] },
  Reflection: { says: "Asks the night's model for one short reading of the mind's last half hour or so, kept as a journal entry marked as the daemon's. With too little written there is none.", asks: ["idle_thresholds"] },
  "Dream processing": { says: "Composes at most one dream a night, between 01:00 and 05:00: fragments of the mind's own memories, and prose made from them by the night's model (a plain template with `external_dreams` off). With `external_embedding` off there is no dream.", asks: ["external_dreams", "external_embedding"] },
  "Bond warmth": { says: "Works out how recently each person was written about or felt toward, for `search {view: \"person\"}` and `health`." },
  "Somatic markers": { says: "Works out how each thing sits in the mind: the average feel of the memories on it, kept on the thing.", asks: ["mood_own_feelings"] },
  "Drive tick": { says: "Moves each walked-in drive toward its resting point for the time that passed, under the mood and what the house last told the drives.", asks: ["drive_house_fade"] },
  Redolence: { says: "Lets a memory in the deep rise when something the mind wrote lately is close to it in meaning. It is pointed at, once, at the next landing; it is not brought back." },
  "Risen record": { says: "Keeps what rose until a landing shows it." },
  "Risen prune": { says: "Clears what a landing has already shown, and old ones that no longer fit." },
  "Parity check": { says: "Checks that rows written lately say who wrote them, and that derived memories cite what they came from. `health` shows the result." },
  "Ledger audit": { says: "Counts changes to the spine and the values that were kept with no reason. `health` shows the count." },
  "Identity-hunt": { says: "At most once in four hours, looks for a stance the mind keeps repeating in its own memories, and offers it in `tend` as a value or a spine line." },
  "Lexicon proposals": { says: "Finds feeling words the mind keeps using that the house cannot read, and offers each in `tend`, where the mind says how it feels." },
  "Event gathering": { says: "Offers in `tend` to gather loose memories that look like one happening.", asks: ["event_gather"] },
  "Night links": { says: "Weighs newer memories beside older ones by fixed rules, with no model. In `shadow` it only keeps what it weighed; `on` offers the likely pairs in `tend`. With `links` on it weighs journals and happenings too.", asks: ["links"] },
  "Link fade": { says: "Lowers, in search, links the daemon made that no mind confirmed. Nothing makes such links today, so it finds none." },
  "Lesson proposals": { says: "Drafts a lesson with the night's model from memories linked as mistakes or corrections, and offers it in `tend`." },
  "Stale-threads": { says: "Counts the open threads not touched for 7 or more days, for `search {view: \"threads\"}` and `health`." },
  Commitments: { says: "Finds sentences in the mind's own new writing that promise something, by fixed patterns and no model. In `shadow` it only keeps them; `on` offers each in `tend` as a thread." },
  "Compass-exercise": { says: "Counts which values were stood on lately and which were not, for `health`." },
  Ageing: { says: "For a mind whose ageing has armed, counts once a week what weighing memories by their links changed in what came up." },
  "Cue commonness": { says: "Works out how generic each memory is from the stored vectors, so the cue does not keep offering the ones that fit everything." },
  "Cue passages": { says: "Would embed the pieces of long memories for the cue. Turned off in the code (`CUE_PASSAGES_ON`, `src/shared/cue-defaults.ts`), so it does not run whatever the switches say." },
  "Name pass": { says: "Reads the mind's own memories for the names of its things and links them as low-weight mentions. No model, nothing sent." },
  "Cue index": { says: "Once a night, makes the map of what the mind keeps (its topics and busiest things) that the landing shows and the cue can point at. No model, nothing sent." },
  "Meaning projection": { says: "Places the memories on the dashboard's Meaning picture and gathers them into themes, from the stored vectors alone. Skipped when nothing is new, and for a while after a failure." },
  "Night log": { says: "Writes what this tick did: a row for each pass, with its count and how long it took. Names and numbers, never a memory's words." },
};

export interface SettingWords {
  /** What it holds and what it does, for someone who has never read the reader. */
  says: string;
  /** The values it takes, where it is not simply true or false. */
  takes?: string;
  /** What a mind has with no row, where that is not simply off. */
  noRow?: string;
}

/**
 * The settings the dashboard has no words for: they are not simply on or off, or the house does not offer them. One
 * with words in both places (link_fade, pride_visible) is said as it is here.
 */
// worded: DRAFT (Claude), awaiting Simon
export const SETTING_WORDS: Record<string, SettingWords> = {
  ageing: {
    takes: "`true` or `false`",
    noRow: "arms by itself at 30 links",
    says: "Whether the links a mind made may change what is offered to it unasked: a lesson it confirmed again comes up more, a belief it overturned less. It starts once the mind has made or confirmed 30 links, and only with `links` on; the landing says so, with how to stop it. `false`: never. Search never changes.",
  },
  auto_supersede: {
    takes: "`\"off\"`, or a number above 0 up to 1",
    noRow: "on, at the embedding model's own bar",
    says: "What happens when a new memory says nearly the same as an old one. Two short ones (280 characters at most) that are this alike: the older is retired, and the reply says so. Longer ones are offered in `tend`. A number moves the bar; `\"off\"` only ever offers. A value that cannot be read counts as `\"off\"`.",
  },
  commitment_proposals: {
    takes: "`\"off\"`, `\"shadow\"` or `\"on\"`",
    says: "Whether the night looks in the mind's own new writing for something it said it would do. `\"shadow\"` finds and only counts, `\"on\"` offers each in `tend` as a thread to open. Fixed patterns, no model.",
  },
  cue_hint_always_here: {
    takes: "a list of names and thing ids, at most 200",
    noRow: "an empty list",
    says: "Things the cue's name hint never points at, because they are always there: the person the mind lives with, the house.",
  },
  cue_journals: {
    takes: "`\"capped\"`, `\"all\"` or `\"none\"`",
    noRow: "`\"capped\"`",
    says: "How many journals the cue's memory mode may choose from: at most one in any four in a row, all of them, or none.",
  },
  cue_mode: {
    takes: "`\"memory\"` or `\"hint\"`",
    noRow: "`\"memory\"`",
    says: "What the cue answers a message with, once `cue` is on: the opening words of one memory close to it, or up to three names of things the mind holds something about, with nothing that was written about them (`references/cue-name-hint-and-hooks.md`).",
  },
  derived_must_cite: {
    takes: "an object with `dream`, `reflection` and `consolidation`, each `true` or `false`",
    noRow: "each `false` (the baseline writes that row)",
    says: "Whether the database itself refuses a derived row that cites nothing, for each of the three passes. The program already refuses one in its own write path; this is the second lock. Never by hand: `scripts/maintenance/tighten.ts` checks the rows first and switches one pass at a time.",
  },
  dream_note: {
    takes: "text, at most 500 characters",
    noRow: "no note",
    says: "Words of the mind's own for whoever writes its dreams: what to keep out, whose voice it is. It goes to the night's model with the dream's fragments when `external_dreams` is on.",
  },
  embedding_provider: {
    takes: "an embedder's name",
    noRow: "`\"workers-gemma-2\"`",
    says: "The model that made this mind's vectors. Never by hand: every stored vector would stop matching. `teiresias embedder move` makes the new vectors and changes the row (`docs/embedders.md`).",
  },
  forgetting: {
    takes: "an object: `light` and `medium` (each `age` and `untouched`, in days), `per_night`, `touch`, `consolidation`, `fade_grace`",
    noRow: "the house numbers: light 30 days old and 30 untouched, medium 90 and 60, and gists are written, not offered",
    says: "The mind's own forgetting: when a light or medium memory goes to the deep (7 to 3650 days), at most how many a night (0 to 200, 50 if left out), what counts as touching one besides coming up and being read (`edit`, `link`), and how long a fade question waits (`fade_grace`, 1 to 90 days, 7 if left out). `\"consolidation\": \"propose\"` offers a gist instead of writing it and putting its memories away; a mind made by the installer or the dashboard starts with that. A row that cannot be read stops the deep pass until it is mended.",
  },
  ground_holding: {
    takes: "an object: `days` and `max`",
    noRow: "every thread is shown",
    says: "How many threads the landing shows under what the mind is holding: every high, urgent or critical one, then those opened within `days` (14 if left out) until `max` (25 if left out) are shown. One line counts the rest; `search {view: \"threads\"}` has them all.",
  },
  link_fade: {
    says: "Would let a link the daemon made, and no mind confirmed, lose rank if it is never followed. Nothing in the program makes such links today, so it does nothing.",
  },
  name_allow: {
    takes: "a list of names, or of objects with `name` and `case` (`any` or `capital`)",
    noRow: "an empty list",
    says: "Names of the mind's things that are also common English words. The reader of names leaves such a word alone; one on this list counts as the name after all, in any case or only with a capital.",
  },
  night_links: {
    takes: "`\"off\"`, `\"shadow\"` or `\"on\"`",
    says: "Whether the night weighs newer memories beside older ones for links. `\"shadow\"` only keeps what it weighed; `\"on\"` offers the likely pairs in `tend`. Fixed rules on the stored vectors, no model.",
  },
  pride_visible: {
    takes: "`true` or `false`",
    noRow: "shown",
    says: "Whether the house's admin overview shows this mind. `false` leaves it out entirely. The house can read this and cannot change it: it is the mind's own choice.",
  },
};
