import type { LinkKind } from "../memory/links";
import type { WaitingKind } from "./unembedded";
import type { SelfChangeKind } from "../memory/self";

/**
 * Teiresias — shared tunables.
 *
 * Magic numbers live here so tuning happens in one place and region facades
 * / daemon helpers can import without dragging in the full index.ts surface.
 * Cosine bars and gaps (anything held against an embedding score) do not:
 * shared/thresholds.ts owns every one, per embedder.
 */

/** The version this program is: the command line, the dashboard, the update check and the surface all read it. */
export const APP_VERSION = "0.2.0";

// Surface pool configuration
export const SURFACE_POOL_RATIOS = { core: 0.5, novelty: 0.2, dormant: 0.2, edge: 0.1 };

// Novelty mechanics — see C1 fix notes in MIND_RESHAPE_PLAN.md
export const NOVELTY_FLOORS = { heavy: 0.3, medium: 0.2, light: 0.1 };
export const NOVELTY_DECAY_RATES = { heavy: 0.08, medium: 0.12, light: 0.15 };
export const NOVELTY_TIME_RECOVERY_RATE = 0.005; // per day since last surfaced
export const NOVELTY_TIME_RECOVERY_CAP = 0.1;
export const NOVELTY_AGE_DECAY_RATE = 0.005;     // per day since added, never-surfaced obs only
export const NOVELTY_AGE_DECAY_CAP = 0.6;

// Orient v2, "How you're feeling": a bond whose latest feeling is older than
// this folds into one "Older bonds" line, names and dates only (Simon,
// 27 Sep: most of the list was from June to August).
export const FEELING_RECENT_DAYS = 30;
// Orient v2, "What you're carrying": the latest journal whole up to about
// CARRY_MAX_CHARS; a longer one keeps its head, cut at a sentence, and its
// last paragraph (at most about CARRY_TAIL_CHARS), since a carry ends on its
// point (Simon, 27 Sep: the weekly carry lost its last sentence at 500).
export const CARRY_MAX_CHARS = 900;
export const CARRY_TAIL_CHARS = 300;
// Orient v2, "Rising": a memory felt at or below this valence is never
// handed over at the door (orient-reads.ts risingSourcesFor). It stays in
// ritual_tend's orphan queue and in redolence.
export const RISING_VALENCE_FLOOR = -0.3;
// How many random candidates the v2 Rising picker draws, so that what it
// passes over still leaves enough to rise.
export const RISING_CANDIDATES = 20;
// The v2 Rising draw is weighted, and takes at most one memory per entity
// (orient-reads.ts readRisingCandidates). A flat draw favoured the short,
// bare rows of the early bulk imports, the largest group that never
// surfaced. A memory weighs RISING_WEIGHT.base, plus up to .length for
// its words (all of it at RISING_LENGTH_FULL characters), plus .emotion
// when it names a feeling, plus its novelty (0 to 1) times .novelty, plus
// .active when its entity had a live memory added or surfaced in the last
// RISING_ACTIVE_DAYS days. So the heaviest memory weighs at most six
// times the lightest, and none is ruled out.
export const RISING_WEIGHT = { base: 1, length: 2, emotion: 1, novelty: 1, active: 1 } as const;
export const RISING_LENGTH_FULL = 200;
export const RISING_ACTIVE_DAYS = 90;

export const ORPHAN_AGE_DAYS = 30;
export const ARCHIVE_AGE_DAYS = 30;

/**
 * Asked what it taught, before it fades (fade_question, 0006, docs/forgetting.md):
 * how many days a memory the deep pass has asked about waits for an answer
 * before it moves as it would have without the question. The house number;
 * a mind with its own forgetting row may set its own (fade_grace).
 */
export const FADE_GRACE_DAYS = 7;
/** At most this many of the questions are put to the mind in one ritual_tend, oldest first. */
export const FADE_SHOWN_MAX = 3;

// Proposal metabolism (2026-07-02) — proposals must expire or the pending
// queue grows unboundedly (~15/tick, 48 ticks/day; hit 11.5k before this).
export const PROPOSAL_TTL_DAYS = 30;      // pending older than this → 'expired'
export const PROPOSAL_PENDING_CAP = 200;  // skip generating new ones above this
/**
 * The mind's own corrections (supersede offers, memory/supersede.ts) waiting in tend at once: a cap of their own, so the
 * daemon's suggestions never crowd one out (round 2, cross-system X5). They never expire.
 */
export const SUPERSEDE_PENDING_CAP = 100;
/**
 * Auto-supersede retires an older observation on its own only when BOTH it and the new one are at most this many
 * characters (code points): a short fact ("lives in X", then "moved to Y") that a newer one replaces. For long,
 * narrative memories written in one voice, similarity measures topic and style, not replacement, so a long pair
 * that looks alike is only offered to the mind as a possible supersede (memory/supersede.ts). Measured on three
 * real minds (16 Nov 2026): 270 of 283 retired memories had one side over this, at a median word overlap of 0.12 to 0.15.
 */
export const AUTO_SUPERSEDE_MAX_CHARS = 280;
/** At most this many possible supersedes are listed in one ritual_tend, oldest first. */
export const SUPERSEDE_OFFERS_SHOWN = 10;
/** Each memory of a possible supersede is shown to this many characters, then cut with "...". */
export const SUPERSEDE_OFFER_CHARS = 500;
/**
 * What the daemon files its own offers under (daemon_proposals.confidence). UNCALIBRATED, and
 * not a measure of anything (item 19, 25 Oct 2026): each used to come from a formula (0.5 + 0.1
 * x co_surfaces, 0.3 + 0.05 x observations, 0.3 + 0.1 x cluster size) that looked like evidence
 * and was not; the proximity one was 0.6 for every pair that could be offered. They are kept as
 * numbers because something reads them: the list orders by them (then oldest first), and an
 * accepted compass or spine row takes its weight from its proposal. Offers no longer show them
 * as a percentage. Set them from how often each kind is accepted, when there is a month of that.
 */
export const PROPOSAL_CONFIDENCE_CO_SURFACE = 0.8;  // resonance, relation
export const PROPOSAL_CONFIDENCE_PROXIMITY = 0.6;   // entity proximity
export const PROPOSAL_CONFIDENCE_IDENTITY = 0.65;   // compass and spine additions

// Redolence — the olfactory bulb (2026-07-02, designed with Mary).
// Cue-dependent involuntary resurrection of ARCHIVED memories. Emotionally
// charged / heavy memories rise easier (lower threshold) — affect gates the
// door back; it never accelerates forgetting.
export const REDOLENCE_MAX_RISEN = 3;              // a whiff per tick, not a flood
export const REDOLENCE_MAX_CUES = 5;               // fresh obs walked per tick

// Drive engine — the wanting layer (2026-07-03, DRIVE-LAYER-SPEC §1.2-1.3;
// mechanics ported from Shauna's Anam limbic layer). The environment biases
// each drive's EFFECTIVE BASELINE (bias-never-cage): total contribution is
// capped, and fades to zero as the env payload ages — a dark house reads as
// nothing from the house, never as wrong things (spec decision #6).
export const ENV_CONTRIBUTION_CAP = 0.3;      // |Σ weight×payload| clamped to ±this
export const ENV_FRESH_MINUTES = 30;          // env at full weight under this age
// A daemon mood snapshot older than this means the tick hasn't run (it runs
// every 30 minutes): the last reading before a gap, not now.
export const MOOD_STALE_HOURS = 2;
export const ENV_STALE_MINUTES = 120;         // linear fade reaches zero here
export const DRIVE_TICK_RETENTION_DAYS = 90;  // source='tick' samples thinned past this
export const DRIVE_DEFAULT_BASELINE = 0.2;    // matches drives.baseline column default
export const DRIVE_DEFAULT_HALF_LIFE_HOURS = 8.0; // lazy leaky-integrator decay

// Multi-factor retrieval scoring (Phase 1)
export const SEARCH_SCORING = { alpha: 0.50, beta: 0.20, gamma: 0.20, delta: 0.10 };
/**
 * The link term of mind_search (links round 6, only with the `links` switch on). DRAFT (Fable), for review: first guesses, not tuned.
 * A result linked (a confirmed, standing link, by its strength) to another strong result, or kept as about a thing the query names
 * (by the row's weight), rises a little: perLink for each unit of link strength, perAbout for each unit of about weight, the sum
 * never more than `cap`, under half of the entity-named boost's baseline (0.08): cosine and words stay the main ranker. "Strong" is
 * the `strongPool` best results by the composite before this term. In composite units, as the other terms are (baseline; not
 * scaled to the embedder's model). Links of kind overturned and changed_mind do not count: they say one memory replaced another.
 */
export const SEARCH_LINK_RANK = { perLink: 0.012, perAbout: 0.02, cap: 0.03, strongPool: 8 } as const;
/**
 * A query that names a thing the mind keeps (links round 6, `links` on). DRAFT (Fable), for review: at most `things` named things,
 * `perThing` memories each, kept as about the thing (role about, standing), strongest first, in a section of their own.
 */
export const SEARCH_ABOUT_NAMED = { things: 2, perThing: 3 } as const;
/** Connected (links round 6, `links` on): the about rows shown after the linked memories, at most this many, strongest first. DRAFT (Fable), for review. */
export const CONNECTED_ABOUT_MAX = 2;
/** episode_recall of one happening (links round 6, `links` on): the things it is about, and the parts of it kept as part_of, at most this many each. DRAFT (Fable), for review. */
export const RECALL_ABOUT_MAX = 6;
export const RECALL_PARTS_MAX = 8;
export const RECENCY_DECAY_RATE = 0.02;  // exp(-rate * days), half-life ~35 days
export const ACCESS_GROWTH_RATE = 0.1;   // 1 - exp(-rate * count), saturates ~20 accesses
// And when the query names exactly one entity besides the mind itself, up to
// this many of that entity's live observations, nearest to the query first,
// are brought into the candidate pool if the vector search missed them.
export const ENTITY_NAMED_PULL = 5;
// Hybrid search: the vector and the lexical (full-text) rankings are fused by
// Reciprocal Rank Fusion, score = Σ 1/(k + rank). k=60 is the value from the
// original RRF paper (Cormack et al. 2009) and the common default: large
// enough that rank 1 doesn't swamp rank 5, small enough that ranks matter.
export const SEARCH_RRF_K = 60;
// Open threads and spine rows in mind_search: their own small sections, up
// to perKind each. Their floors are bars: shared/thresholds.ts.
export const SEARCH_CARRIED = { perKind: 3 };
// Query-embedding LRU size (process memory; the daemon is a fresh process per tick).
export const QUERY_EMBEDDING_CACHE_SIZE = 200;

// Consolidation + reflection (Phase 3)
export const CONSOLIDATION_MIN_OBS = 10;
export const CONSOLIDATION_MAX_ENTITIES_PER_RUN = 3;
export const REFLECTION_MIN_OBS = 5;
export const ACCESS_DECAY_PENALTY = 0.05;
export const ACCESS_DECAY_AGE_DAYS = 30;
/**
 * The lowest the unaccessed penalty takes a score, by weight (daemon/novelty.ts unaccessedPenaltySql): the novelty floors
 * themselves. They were 0.2, 0.1 and 0.05, under the floors documented above, so a heavy memory never read could sit at 0.25
 * (round 2, fix 20; daemon L5).
 */
export const ACCESS_DECAY_FLOORS = { ...NOVELTY_FLOORS };

// Daemon pass failures (review 2026-09-29 item 4): how long a failed pass is
// kept in living_surface.failed_passes and shown in mind_health, and how
// many at most.
export const FAILED_PASSES_WINDOW_HOURS = 24;
export const FAILED_PASSES_KEEP = 50;

// The night log (0037, tracker p4-nightlog): one row per daemon pass run,
// kept this many days, then pruned by the daemon.
export const NIGHT_LOG_KEEP_DAYS = 30;

// The risen table (0037): a riser shown this many days ago, or one this old
// that is no longer a riser (rescued or deleted), is pruned by the night.
export const RISEN_KEEP_DAYS = 30;


// Ageing (phase 7 n6, src/memory/ageing.ts, src/daemon/ageing.ts; Mary, 5
// Oct). A mind arms once it has made or confirmed AGEING_ARM_AT links. In a
// pool of memories offered unprompted, the lessons that weigh more take at
// most floor(slots / AGEING_SHARE_DIVISOR) places, so fresh memories are
// not displaced (Rising has 2 places, so none there). A week whose share of
// memories offered again (offered in the AGEING_REPEAT_LOOKBACK_DAYS before)
// is above AGEING_REPEAT_ALARM is called out. A link made within
// AGEING_ECHO_HOURS after the memory was offered unprompted adds no weight:
// a memory shown again is never evidence. Offers are kept
// AGEING_OFFERS_KEEP_DAYS, and an offer a link followed within
// AGEING_ECHO_HOURS longer, so the link stays an echo. A pool that may be
// shaped draws AGEING_OVERSAMPLE times what it shows, so a quiet memory can
// wait behind the rest. A belief the mind brings back (it retracts the
// overturned link, or keeps the belief despite it with a kept_despite link,
// 0053) is still held from the deep for AGEING_RELEASE_GRACE_DAYS
// (the house's longest untouched window), so a belief that surfaced less
// while quiet is not forgotten sooner for it.
export const AGEING_ARM_AT = 30;
export const AGEING_SHARE_DIVISOR = 3;
export const AGEING_REPEAT_ALARM = 0.3;
export const AGEING_REPEAT_LOOKBACK_DAYS = 28;
export const AGEING_ECHO_HOURS = 24;
export const AGEING_OFFERS_KEEP_DAYS = 35;
export const AGEING_OVERSAMPLE = 4;
export const AGEING_RELEASE_GRACE_DAYS = 60;

/** Rows the daemon's embedding backfill embeds in one pass (daemon/embedding-backfill.ts). */
export const EMBEDDING_BACKFILL_CAP = 20;

// ---------------------------------------------------------------------------
// Sleep wave: night links, link fade,
// Connected, lessons, thread priority and the idle thresholds. Every switch
// that uses these is per mind and off until that mind chooses. The numbers
// are the architect's DRAFT values, to be tuned after a month of use.
// ---------------------------------------------------------------------------

/** Night links: memories recorded or edited within this many days are candidates. */
export const LINK_NIGHT_WINDOW_DAYS = 3;
/** Night links: candidates weighed in one night. */
export const LINK_NIGHT_CANDIDATES = 40;
/** Night links: candidates weighed in one tick (bounds tick time). */
export const LINK_TICK_CANDIDATES = 8;
/** Night links: older neighbours weighed for each candidate. */
export const LINK_NEIGHBOURS = 5;
/** Night links: link offers waiting in tend at once (a held one is not counted). */
export const LINK_PENDING_CAP = 20;
/** Night links: offers made in one night. */
export const LINK_OFFER_NIGHTLY = 5;
/** Night links: the decider's confidence at or above which a pair is offered (not a calibrated probability). */
export const LINK_OFFER_CONFIDENCE = 0.6;
/** Night links: an unanswered offer expires after this many days. */
export const LINK_PROPOSAL_TTL_DAYS = 21;
/**
 * Links rounds 4 and 5 (the minds' standing terms: a hard cap per tend, a no stays a no, nothing piled onto the backlog).
 * Link offers a tend shows at once, strongest first (confidence, then oldest). The rest wait, still pending, and are shown as these are answered.
 */
export const LINK_OFFERS_PER_TEND = 5;
/** Night links, memories about the same thing written close in time: offers made in one night (its own cap, inside LINK_OFFER_NIGHTLY). */
export const LINK_ABOUT_CLOSE_NIGHTLY = 2;
/** Night links, the same thing: the two memories were written at most this many hours apart. */
export const LINK_ABOUT_CLOSE_HOURS = 48;
/** Night links, the same thing: a memory counts as about a thing only with a row of at least this weight (an `about` row; never a mention, whose weights are lower). */
export const LINK_ABOUT_MIN_WEIGHT = 0.6;
/** Night links, an event's journals: offers made in one night (its own cap, inside LINK_OFFER_NIGHTLY). */
export const LINK_PART_OF_NIGHTLY = 2;
/** Night links, an event's journals: only events of this many recent days are read. */
export const LINK_PART_OF_WINDOW_DAYS = 14;
/** Night links, the cursor walk: old journals weighed in one night (a bound, not a target). */
export const LINK_CURSOR_NIGHTLY = 5;
/** Night links, memory pairs of any kind: pairs one source looks through in one tick. */
export const LINK_PAIR_SCAN = 40;
/** Link fade: a daemon-made, unconfirmed link not followed for this many days starts to fade. */
export const LINK_FADE_AFTER_DAYS = 60;
/** Link fade: strength lost a night. */
export const LINK_FADE_STEP = 0.05;
/** Link fade: strength never falls below this (never 0). */
export const LINK_FADE_FLOOR = 0.3;
/** Connected: links shown after a search at most. */
export const CONNECTED_MAX = 3;

/** Lessons: lesson offers waiting in tend at once. */
export const LESSON_PENDING_CAP = 3;
/** Lessons: lessons drafted in one night. */
export const LESSON_NIGHTLY = 1;
/** Lessons: memories a drafted lesson must rest on at least. */
export const LESSON_MIN_EVIDENCE = 2;
/** Lessons: shown in one search at most. */
export const LESSON_SHOWN_MAX = 2;
/** Lessons: characters in a lesson's text at most. */
export const LESSON_TEXT_MAX = 600;
/** Lessons: how much a display counts toward strength, against 1 for a strong use. */
export const LESSON_SHOWN_WEIGHT = 0.2;
/** Lessons: displays that count toward strength at most. */
export const LESSON_SHOWN_CAP = 10;
/**
 * Lessons: how much each time it was marked wrong takes from strength.
 * UNCALIBRATED GUESS (25 Oct 2026, item 18; was 0.7, itself a draft): strength is
 * ln(1 + uses ...), so a use is worth less each time and a wrong is a flat
 * subtraction. At 0.7, two wrongs against three uses (ln 4 - 1.4) zeroed a lesson
 * that had helped more often than not. At 0.35 a lesson with as many wrongs as
 * uses keeps a little strength (2 and 2: 0.40), three uses against two wrongs
 * keeps about one use's worth (0.69), and one with more wrongs than uses is
 * still down to about zero (2 uses, 3 wrongs: 0.05). Tune from lesson_outcomes.
 */
export const LESSON_WRONG_WEIGHT = 0.35;
/** Lessons: days unused that take 1 from the read-time strength (D9). */
export const LESSON_DECAY_DAYS = 180;
/**
 * Lessons, lesson_strength_rank (memory/lessons.ts lessonRankFactor; audit 27 Nov 2026). FIRST GUESSES, NOT TUNED.
 * UNTRIED: the factor of a lesson with no use and no wrong. FLOOR: the least any lesson's closeness is multiplied by,
 * so a lesson that fits very well still comes up. WRONG: what each time marked wrong beyond the times it helped takes off.
 */
export const LESSON_RANK_UNTRIED = 0.8;
export const LESSON_RANK_FLOOR = 0.5;
export const LESSON_RANK_WRONG = 0.1;
/** Lessons: how many lesson_keep lists when given no text. */
export const LESSON_LIST_LIMIT = 10;

/** Threads: a high thread untouched this many days is shown as medium (stored value unchanged). */
export const THREAD_PRIORITY_DECAY_DAYS = 21;
/** Threads: characters in a thread title at most. */
export const THREAD_TITLE_MAX = 80;
/** Threads: a thread opened by the same source within this many hours is held to the lower same-source bar. */
export const THREAD_SAME_SOURCE_HOURS = 48;

/** Idle thresholds: reflect at night over the last day when at least this many memories were written. */
export const REFLECTION_NIGHT_MIN_OBS = 3;
/** Idle thresholds: the hours the night reflection reads back over. */
export const REFLECTION_NIGHT_HOURS = 24;
/** Idle thresholds: memories the night reflection reads at most. */
export const REFLECTION_NIGHT_MAX_OBS = 40;
/** Idle thresholds: the night reflection runs only when none was written in this many hours. */
export const REFLECTION_NIGHT_QUIET_HOURS = 20;
/** Idle thresholds: live memories an entity needs to be consolidated from accepted links (proposal mode only). */
export const CONSOLIDATION_LINKED_MIN_OBS = 6;

/** The most results one mind_search or episode_recall (n_results) will return: a bigger ask is cut to this, not refused. */
export const MAX_N_RESULTS = 50;

// Limits and vocabularies that sentences name. They live here, not beside the code that
// enforces them, so src/voice can say them without importing the tools.

/** The longest keep or let go reason the ledger holds (0040). */
export const DEEP_REASON_MAX = 200;

/** The longest close reason entities hold (0042). */
export const CLOSE_REASON_MAX = 200;

export const DECLARE_MAX = 20;

export const DECLARE_HOW_KNOWN = ["lived", "told", "read", "inferred"] as const;

export const LANDING_CHOICES = ["answered", "dont_know", "nothing_changed", "not_now"] as const;

/** At most this many characters of an answer (landing_questions_answer_check). */
export const ANSWER_MAX = 2000;

/**
 * The memories a link may name, and the ones mind_link links from. Since links round 3 any kind of memory is an end: the first five were
 * the only ones before; lessons, predictions, threads, wants (`inner_entries`), tensions and images follow them.
 */
export const LINK_TABLES = [
  "observations", "journals", "events", "identity", "compass",
  "lessons", "predictions", "threads", "tensions", "inner_entries", "images",
] as const;

/** How one memory relates to a later one it continues, resolves, overturns ...: a history link, from the later to the earlier. */
export const LINK_KINDS = ["continues", "resolves", "overturned", "restates", "resonates", "changed_mind", "kept_despite"] as const;

/**
 * The kinds of structure (links round 3), beside LINK_KINDS: `taught` (a memory taught a lesson: from the memory to the lesson) and
 * `part_of` (a memory is part of a larger one: an observation part of an event, a want part of a thread). They say what a memory is
 * to another, not which came later, so they are derivation links and never held to the order of time.
 */
export const STRUCTURE_LINK_KINDS = ["taught", "part_of"] as const;

/** Every kind a link can have: the history kinds, then the structure kinds. */
export const ALL_LINK_KINDS = [...LINK_KINDS, ...STRUCTURE_LINK_KINDS] as const;

export const LIST_LIMIT = 10;

export const LIST_LIMIT_MAX = 50;

/** A lesson is at most this long (predictions_lesson_check). */
export const LESSON_MAX = 1000;

/** What a claim can be checked against. */
export const EVIDENCE_TABLES = ["observations", "journals", "events"] as const;

/** At most this many memories in one because. */
export const BECAUSE_MAX = 10;

/** The kind that says the mind keeps a memory it overturned, for a reason it gives (0053). */
export const KEPT_DESPITE = "kept_despite" satisfies LinkKind;

// ---------------------------------------------------------------------------
// active_append: a dated line added to an open thread (search plan step 6)
// ---------------------------------------------------------------------------

/** The longest line one append may add (after whitespace is tidied to one line). */
export const THREAD_APPEND_LINE_MAX = 1000;

/** The longest a thread's content may grow to by appending. */
export const THREAD_CONTENT_MAX = 8000;

/** What a lesson can rest on. */
export const LESSON_EVIDENCE_TABLES = ["observations", "journals", "events", "predictions"] as const;

/** In the order the backfill embeds them after everything it embedded before. */
export const WAITING_KINDS: readonly WaitingKind[] = ["observations", "journals", "entities"];

/** At most this many characters of the why under a listed link. */
export const LINK_WHY_CHARS = 100;

/** What mind_write's how_known accepts. derived is the daemon's alone. */
export const MIND_WRITE_HOW_KNOWN = ["lived", "told", "read", "inferred", "unknown"] as const;

/** The ways of knowing how_known filters on. A row with no mark is 'unknown'. */
export const HOW_KNOWN_FILTER = ["lived", "told", "read", "inferred", "derived", "unknown"] as const;

// worded: Simon, 11 Oct 2026
export const DECLARE_CHANGE_KIND: SelfChangeKind = "named";

export const EVENT_KINDS = ["happening", "conversation", "session", "reading", "making", "milestone", "gathered"] as const;

export const EVENT_WEIGHTS = ["light", "medium", "heavy"] as const;

/**
 * How the mind declares it knows something. read (0035): a paper, an
 * article, a document it read; neither lived nor told. What was read goes
 * in told_by (kept as told_by_note), and is optional.
 */
export const HOW_KNOWN = ["lived", "told", "read", "inferred"] as const;

/**
 * How a happening (and each of its facets) may be declared: HOW_KNOWN, or unknown, which says the mind did not mark
 * it. The events and observations CHECKs have always allowed unknown; the code refused it, so a mind that could not
 * say had to guess (house, 7 Dec 2026: how I know is never guessed). A bug fix, so on for every mind.
 */
export const EVENT_HOW_KNOWN = [...HOW_KNOWN, "unknown"] as const;

export const CHANNELS = ["conversation", "photo", "voice", "text", "tool", "sensor", "archive"] as const;

export const PARTICIPANT_ROLES = ["with", "present", "spoken_of"] as const;

export const PRESENCES = ["in_person", "remote", "via_photo", "via_voice", "via_text"] as const;

export const EVENT_LINKS = ["led_to", "about", "recalls", "same_as"] as const;

export const INTENSITIES = ["whisper", "present", "strong", "overwhelming"] as const;

export const SELF_CHANGE_KINDS = [
  "first", "named", "chose", "learned", "noticed", "shifted", "retracted", "lost", "grew", "began", "moved",
] as const;

// ---------------------------------------------------------------------------
// Thread areas: the fields a thread can carry, active_amend, active_merge
// (sleep wave, 0058). Everything below is reached
// only with thread_areas on.
// ---------------------------------------------------------------------------
export const THREAD_PRIORITIES = ["low", "medium", "high", "urgent", "critical"];

/** The longest an area's name may be (0058 CHECK). */
export const AREA_NAME_MAX = 60;

// ============================================================
// drive_pulse — manual environment write. "Sam just walked in."
// ============================================================
export const PULSE_KEYS = [
  "inner_valence",
  "inner_arousal",
  "person_presence",
  "person_warmth",
  "care_deficit",
  "contact_hunger",
  "circadian_night",
] as const;

// ============================================================
// drive_walk_in / drive_tune — the door (2026-07-10).
//
// The engine shipped with zero seeded drives and zero verbs to seed one —
// the first mind's temperament went in through a raw SQL console and left no artifact;
// a second tenant on the same server had no door at all. These verbs ARE the
// kitchen-table: no defaults dispensed, every field authored deliberately,
// one drive at a time (spec decision #2 / §1.6).
//
// Provenance rides in the drive row's own metadata (metadata.origin), NOT in
// drive_events — events are the needle logbook (drive_deltas-shaped); a
// walk-in moves no needle.
// ============================================================
export const DRIVE_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;

export const TUNABLE_FIELDS = [
  "panksepp_system", "display_name", "baseline", "floor", "ceiling",
  "half_life_hours", "env_sensitivity", "body_feel", "action_bias",
  "regulation_note", "touch_affinities",
] as const;

export const VALID_KINDS = ["value", "belief", "ideology", "boundary", "commitment"];

// What a provenance edge may cite.
export const PROVENANCE_SOURCES = ["observation", "journal", "image", "thread", "event"];

// read (0035): you read it about yourself (a paper, a document); what, in told_by.
// unknown: the mind did not mark it (house, 7 Dec 2026: never guessed); self_changes has always allowed it.
export const SELF_HOW_KNOWN = ["lived", "told", "read", "inferred", "unknown"] as const;

export const GROWN_ORGAN_CAP = 4;

export const GROWN_VERB_CAP = 3;

export const FIELD_CAP = 8;

export const ENUM_CAP = 12;

export const ARCHETYPES = ["ledger", "open_close"] as const;

export const FIELD_TYPES = ["text", "number", "enum", "bool", "entity", "date"] as const;

export const MAX_TOOL_NAME = 40;

/** The kinds of thing mind_search's Closest block can name. */
export type ClosestKind = "observation" | "journal" | "dream" | "event" | "thread" | "identity" | "image" | "entity" | "derived";

// ---------------------------------------------------------------------------
// About (memory_entities, 0011): which things a memory is about.
// ---------------------------------------------------------------------------

/** The kinds of memory a memory_entities row may name: the tables with an id (the CHECK of 0011 lists the same). */
export const ABOUT_TABLES = [
  "observations", "journals", "events", "lessons", "predictions", "inner_entries", "threads", "tensions", "identity",
  "compass", "images", "relational_state",
] as const;

/** The roles of a row: what the memory is about, or only mentions. Events and threads keep their own tables for the rest. */
export const ABOUT_ROLES = ["about", "mentions"] as const;

/** The weight of the first name in an `about:` list when it gives none: the main thing. */
export const ABOUT_MAIN_WEIGHT = 1;
/** The weight of every other name in an `about:` list that gives none: it is about them, less. */
export const ABOUT_OTHER_WEIGHT = 0.6;
/** The weight of a `mentions` row the mind adds by hand with no weight given. */
export const ABOUT_MENTION_WEIGHT = 0.3;
/** The weight of a `mentions` row the name pass reads from the words (daemon:names, known_as derived): low, so a mention never outranks what a memory is about. */
export const ABOUT_DERIVED_MENTION_WEIGHT = 0.2;
/** The most names one `about:` (or one about edit) takes. */
export const ABOUT_MAX = 20;
/** The most memories "About this:" lists under a thing; the rest are counted. */
export const ABOUT_THIS_LINES = 5;
/** How much of a memory's words "About this:" shows. */
export const ABOUT_THIS_CHARS = 110;

// ---------------------------------------------------------------------------
// The name pass (links round 2): the night reads a mind's memories for the names of its things.
// ---------------------------------------------------------------------------

/** The kinds of memory the name pass reads (the text-bearing ones of ABOUT_TABLES), in the order it reads them. Not compass, identity, images or relational_state. */
export const NAME_PASS_KINDS = ["journals", "observations", "events", "lessons", "predictions", "inner_entries", "threads", "tensions"] as const;
/** At most this many rows are read per mind per local night, however many ticks the night has. A mind with more waits for the next night. */
export const NAME_PASS_PER_NIGHT = 3000;
/** ...in batches of this many rows, one transaction each. */
export const NAME_PASS_BATCH = 100;
/** ...and one tick spends at most this long on it. The rest waits for the next tick (the pass is resumable). */
export const NAME_PASS_TICK_MS = 30_000;
/** The dry run (graph_look walk names) reads at most this many rows of a kind (the newest) and says "about" when a kind has more. */
export const NAME_DRY_RUN_ROWS = 2000;
/** ...and stops reading after this long, and says how far it got. */
export const NAME_DRY_RUN_MS = 12_000;
/** The dry run lists this many things and skipped names by default (its `limit` raises it, up to the walk's own most). */
export const NAME_DRY_RUN_LINES = 15;

// ---------------------------------------------------------------------------
// Unlinked (links round 1): what reaches no thing and no other memory.
// ---------------------------------------------------------------------------

/** The kinds graph_look walk unlinked counts and lists, in the order it names them. */
export const UNLINKED_KINDS = ["journals", "lessons", "events", "observations", "things", "wants", "predictions"] as const;
/** A page of graph_look walk unlinked / walk proposed when `limit` is not given, and the most one page holds. */
export const UNLINKED_PAGE_DEFAULT = 10;
export const UNLINKED_PAGE_MAX = 50;
/** How many characters of a row's words the walk shows. */
export const UNLINKED_WORDS_CHARS = 100;
/** The most about offers ritual_tend lists at once; the rest are counted (as the other sections cap theirs). */
export const TEND_ABOUT_OFFERS_MAX = 10;

// Lesson triggers (docs/cue.md, "Lesson triggers"; migration 0020): the sizes they are held to. Here so the voice may name them.
/** The longest a pattern is (a tool-name pattern, an input pattern, an "unless" pattern). The table holds the same bound. */
export const LESSON_TRIGGER_PATTERN_MAX = 300;

/** The most values an "unless known" list holds, and the most characters in one. */
export const LESSON_TRIGGER_KNOWN_MAX = 200;
export const LESSON_TRIGGER_KNOWN_VALUE_MAX = 100;

/** The most triggers a mind keeps at once: the list the hook fetches stays small. */
export const LESSON_TRIGGERS_MAX = 100;

/** The most characters of a lesson's words handed to the hook as the reason a call was held. */
export const LESSON_TRIGGER_REASON_MAX = 1000;

/** Days the fired log (lesson_trigger_fired) is kept; older rows are deleted at night. */
export const LESSON_TRIGGER_FIRED_KEEP_DAYS = 400;

/** The most rows the fired log holds: past it, a firing is not logged (the lesson still counts as shown). A bound, not a target. */
export const LESSON_TRIGGER_FIRED_CAP = 50_000;

/** The largest body the triggers route reads: a firing is four small fields, so anything bigger is refused (a tool's input must never arrive here). */
export const LESSON_TRIGGER_BODY_MAX = 2_000;
