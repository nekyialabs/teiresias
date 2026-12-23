/**
 * The house's numbers for the cue, in one place.
 *
 * The cue puts at most a couple of lines of a mind's own memory under the person's message (docs/cue.md). The gate
 * that decides is a pure function (cue-gate.ts) and its own defaults are the harness's starting point. These are what
 * the house chose after the harness measured them on seeded lives with the real embedder (docs/recall-harness.md):
 *
 *   the starting bars (cosine 0.40, or 0.25 with a shared rare word)   a top line right 64% of the time, lines right
 *                                                                      34%, about 2.8 lines a fire
 *   strict bars (0.55, or 0.35 with a shared rare word)                a top line right 82% of the time, 68% silence
 *
 * The owner chose the strict bars, a 0.30 floor on the fused candidates and at most two lines. Most messages should
 * get nothing. Change a number here and the endpoint, the harness's cue run and the doc's table all follow; nothing
 * else in the code names one.
 */

import { CUE_GATE_DEFAULTS, type CueGateParams } from "./cue-gate";
import { GEMMA2_EMBEDDING_MODEL } from "./embedding-models";

/**
 * A strong word match: a candidate with no cosine of its own (a word-lane hit, or any hit with the embedder off or down)
 * passes when it shares at least this many rare words with the message (held by at most the gate's rareShare of the
 * memories, or one memory), or holds a phrase the message quotes. Two, not one: a single rare word is a coincidence more
 * often than a memory. It still needs the four content words, the top rank and the two-line limit; the 0.30 floor applies
 * to candidates that have a cosine.
 */
export const CUE_WORDS_ONLY_SHARED_RARE = 2;

/**
 * A shared word counts as rare only if it is rare in the mind's memories AND not a common English word (common-english.ts). A
 * mind's memories are often in a reporting voice, so "hey", "help" and "different" can be rare in them while being everyday
 * words in what a person says; a real test found all five wrong lines of a replay came through the weak route on such a word.
 * A token with a digit, or one a memory writes as a name (a capital in the middle of a sentence), still counts. A dry run can
 * compare it off and on (`rare_uncommon`); the recall harness does too.
 */
export const CUE_RARE_NEEDS_UNCOMMON = true;

/**
 * Whether the weighed cosine may only lower the number the gate's bars read (cue-gate.ts weighedLowersOnly). True (the owner's
 * choice): the commonness weighing is there to hold generic rows back, and lifting a specific row over a bar its own cosine did
 * not reach was never the intent; on the recall harness's stand-in embedder, lifting cost precision (docs/recall-harness.md). A dry run can
 * compare both ways (`lowers_only: false`).
 */
export const CUE_WEIGHED_LOWERS_ONLY = true;

/** The gate's parameters as the house runs them: the harness's starting point with the strict bars and two lines. */
export const CUE_GATE_HOUSE: Readonly<CueGateParams> = Object.freeze({
  ...CUE_GATE_DEFAULTS,
  cosineStrong: 0.55,
  cosineWeak: 0.35,
  maxLines: 2,
  wordMatchSharedRare: 2,
  rareNeedsUncommon: CUE_RARE_NEEDS_UNCOMMON,
  weighedLowersOnly: CUE_WEIGHED_LOWERS_ONLY,
});

/** A fused candidate whose own cosine is under this is dropped before the gate sees it (one with no cosine is not: it cannot pass the gate anyway). */
export const CUE_FLOOR = 0.30;

/**
 * The cue's bars are in a model's cosines, so they belong to a model, as the bars of thresholds.ts do. CUE_GATE_HOUSE and CUE_FLOOR
 * are the 300m model's, as measured; EmbeddingGemma 2 has its own, which are placeholders (the 300m numbers) until the calibration
 * script (scripts/maintenance/calibrate-embedder.ts) is run and its proposals chosen. The gate's other parameters (lines, rare words,
 * ranks) are not cosines and are the same for both.
 */
export const CUE_GATE_GEMMA2: Readonly<CueGateParams> = Object.freeze({
  ...CUE_GATE_HOUSE,
  cosineStrong: 0.793, // share-matched from 300m's 0.55 (calibrate-embedder, 15 Nov 2026; thresholds.ts GEMMA2_THRESHOLDS says how)
  cosineWeak: 0.711,   // share-matched from 300m's 0.35
});
export const CUE_FLOOR_GEMMA2 = 0.661;   // under the range of top hits: 0.756 + (0.30 - 0.486) x 0.51, as the thresholds' floors

/** The gate's parameters and the floor for the space a cue's cosines are in. A model with no bars of its own (and none at all: a words-only result has no cosine) gets the 300m model's, the house's before there were two. */
export function cueBarsForModel(model: string | undefined): { gate: Readonly<CueGateParams>; floor: number } {
  return model === GEMMA2_EMBEDDING_MODEL ? { gate: CUE_GATE_GEMMA2, floor: CUE_FLOOR_GEMMA2 } : { gate: CUE_GATE_HOUSE, floor: CUE_FLOOR };
}

/** How many fused candidates are asked for: the gate's own top rank. */
export const CUE_TOP_K = CUE_GATE_HOUSE.topRank;


/** The whole cue, from request to answer, may take this long. After it the answer is empty and the work is abandoned. */
export const CUE_BUDGET_MS = 800;

/** Only this much of a message is used to search: a pasted page is not a question, and the embedder is paid by the character. */
export const CUE_MESSAGE_CHARS = 1000;

/** At most this many distinct words (the longest first) of a message are looked up for the rare-word test. */
export const CUE_MAX_RARE_LOOKUPS = 16;

/** The count of a mind's memories, for the rare-word test, is kept this long per mind. */
export const CUE_TOTAL_CACHE_MS = 5 * 60 * 1000;

/** Memories with no vector (a mind that keeps its words home) have no word index: at most this many of each kind are scanned for the rare-word counts. */
export const CUE_UNEMBEDDED_SCAN_CAP = 20_000;

/** The memory's words in a line are cut to about this many characters, at the end of a sentence or a word. */
export const CUE_LINE_CHARS = 200;

/** The "seen" set: a memory is cued once per session. Kept in the server's memory, per mind and session; see cue-seen.ts. */
export const CUE_SEEN = Object.freeze({
  /** A session's set is forgotten this long after it was last used. */
  ttlMs: 6 * 60 * 60 * 1000,
  /** At most this many sessions are kept at once (the least recently used goes first). */
  maxSessions: 256,
  /** At most this many memories are remembered per session. */
  maxPerSession: 200,
});

// ---------------------------------------------------------------------------
// The cast: what the cue weighs before the gate sees it (docs/cue.md, "The cast")
// ---------------------------------------------------------------------------

/** How a mind lets journals into the cue's cast (mind_settings 'cue_journals', a JSON string). */
export const CUE_JOURNALS_MODES = ["capped", "all", "none"] as const;
export type CueJournalsMode = (typeof CUE_JOURNALS_MODES)[number];

/** What no row, or a row that is not one of the three words, means. */
export const CUE_JOURNALS_DEFAULT: CueJournalsMode = "capped";

/**
 * What the cue puts under a message, as the mind chooses (mind_settings 'cue_mode', a JSON string, set by hand like 'cue_journals'):
 * "memory" (the default, and what no row or any other value means) is the cue as it was, a line or two of the mind's own memory;
 * "hint" is the name hint (docs/cue.md, "The name hint"): one line of pointers to the things the message names, and no memory text.
 */
export const CUE_MODES = ["memory", "hint"] as const;
export type CueMode = (typeof CUE_MODES)[number];
export const CUE_MODE_DEFAULT: CueMode = "memory";

/** The name hint names at most this many things in a message, in the order the message first names them. */
export const CUE_HINT_MAX = 3;
/** The "always here" list (mind_settings 'cue_hint_always_here', a JSON array of names and thing ids): at most this many entries are read. */
export const CUE_HINT_ALWAYS_HERE_MAX = 200;
/** A thing's name in a pointer is cut to this many characters. */
export const CUE_HINT_NAME_CHARS = 80;
/** Days the shown log (cue_hint_shown, migration 0018) is kept. Older rows are deleted at night. */
export const CUE_HINT_SHOWN_KEEP_DAYS = 400;

// The index (docs/cue.md, "The index"; the `cue_index` switch, off by default): a small map of what a mind keeps, made at night
// from what is already stored (daemon/cue-index.ts), shown at landing, and its topics' words added to the name hint's tripwires.

/** About this many memories make one topic: k = round(memories / this), kept within CUE_INDEX_TOPICS_MIN and CUE_INDEX_TOPICS_MAX. */
export const CUE_INDEX_MEMORIES_PER_TOPIC = 100;
export const CUE_INDEX_TOPICS_MIN = 3;
export const CUE_INDEX_TOPICS_MAX = 40;
/** Under this many embedded memories no topics are made (the busiest things are still listed). */
export const CUE_INDEX_MIN_MEMORIES = 20;
/**
 * A topic of fewer memories than this is left out. Four, because a label word of a topic that size is held by at least two of its
 * memories (meaning-labels.ts asks for two from four up): no word in the index comes from one memory alone.
 */
export const CUE_INDEX_MIN_TOPIC = 4;
/** How many principal components the topics are found in (the Meaning picture's themes use 10; finer topics get a little more room). */
export const CUE_INDEX_COMPONENTS = 16;
/** At most this many memories are read for the topics, the newest; the rest are counted as over the cap. */
export const CUE_INDEX_CAP = 20_000;
/** The things the night keeps in the index, busiest first; the landing shows the first CUE_INDEX_THINGS_SHOWN of them that are not on the always-here list. */
export const CUE_INDEX_THINGS_KEPT = 50;
export const CUE_INDEX_THINGS_SHOWN = 15;
/**
 * A topic's trip words: at most CUE_INDEX_TRIP_WORDS of its own words (never a thing's name: the name scanner has those), each at
 * least CUE_INDEX_TRIP_CHARS long, held by at least two of the topic's memories and by at least CUE_INDEX_TRIP_RATE of them, and with
 * at least CUE_INDEX_TRIP_PURITY of its use across the topics in this one.
 */
export const CUE_INDEX_TRIP_WORDS = 8;
export const CUE_INDEX_TRIP_CHARS = 4;
export const CUE_INDEX_TRIP_RATE = 0.1;
export const CUE_INDEX_TRIP_PURITY = 0.5;
/** A message trips a topic when it holds at least this many of its trip words (a plural matches its singular)... */
export const CUE_INDEX_TRIP_MIN = 2;
/** ...and, while this is on, at least one of those words is not a common English word (the cue's list, shared/common-english.ts). */
export const CUE_INDEX_TRIP_NEEDS_UNCOMMON = true;
/** At most this many topics under one message, after the things it names, and never more than CUE_HINT_MAX pointers in all. */
export const CUE_INDEX_HINT_TOPICS = 2;
/** The landing's index block is kept to about this many characters: the smallest topics are left out first. */
export const CUE_INDEX_LANDING_CHARS = 3_200;

/** "capped": among any CUE_JOURNALS_WINDOW candidates in a row, at most CUE_JOURNALS_PER_WINDOW is a journal. */
export const CUE_JOURNALS_WINDOW = 4;
export const CUE_JOURNALS_PER_WINDOW = 1;

/**
 * Commonness (hubness). A memory that sits close to very many others matches almost any message and is generic: a list, a
 * policy note, a routine check-in. Its "hub" is its mean cosine to its CUE_HUB_K nearest neighbours among the mind's own
 * observations and journals (computed at night, daemon/cue-hubs.ts, migration 0009). The cue ranks its cosine-bearing
 * candidates by   cosine - CUE_HUB_LAMBDA * (hub - the mind's median hub)   (CSLS-style); a candidate with no hub yet counts
 * as the median. The weighed number reorders the cast, and the gate compares it (not the raw cosine) with its bars when a
 * candidate has one that differs; the 0.30 floor (CUE_FLOOR) stays on the raw cosine.
 */
export const CUE_HUB_K = 10;
/** The weight of a hub's distance from the median. Chosen after the harness (docs/recall-harness.md, docs/cue.md); 0 is no effect. */
export const CUE_HUB_LAMBDA = 1.0;

/** The night pass: at most this many hubs are computed (or refreshed) per mind per local night, however many ticks it takes. */
export const CUE_HUB_PER_NIGHT = 4000;
/** ...in batches of this many rows, one statement each. */
export const CUE_HUB_BATCH = 100;
/** ...and one tick spends at most this long on it. The rest waits for the next tick (the work is resumable). */
export const CUE_HUB_TICK_MS = 45_000;
/** A hub older than this is recomputed (oldest first) once every memory has one: the mind has grown since. */
export const CUE_HUB_REFRESH_DAYS = 30;

/**
 * Passages (docs/cue.md, "Passages"; migration 0010). A long row is embedded as one vector, which averages everything in it, so a
 * journal in which one sentence answers the message can sit under the bars as a whole. The night pass (daemon/cue-passages.ts) also
 * embeds the pieces of such a row, and the cue scores the row by the better of its own cosine and its best piece's (shared/cue.ts).
 * The cutting is shared/passages.ts; these are its sizes.
 */
export const CUE_PASSAGES = Object.freeze({
  /** A row of at most this many characters has no passages: its own vector is already about one thing. */
  minChars: 300,
  /** The head passage: the first sentences up to about this many characters (mnemos: 700). Left out when it would be the whole text. */
  headChars: 700,
  /** A window of whole sentences: at most this many characters (mnemos: 300). A longer sentence is cut at word boundaries. */
  windowChars: 300,
  /** At most this many passages for one row (the head and the windows): the most one row can cost. */
  maxPerRow: 30,
  /** Only the first this many UTF-16 code units (a JavaScript string's length; an astral character is two) of a row are read for windows, which bounds what a very long journal costs. */
  maxScanChars: 9000,
});

/**
 * Whether the house uses passages at all. FALSE (the owner's choice, 8 Nov 2026): a blind replay of 300 dry calls found the same lines at
 * the same ranks with passages on and off, so they change nothing, and the night pass sent text to the external embedder every night to
 * build them. With this false the night pass (daemon/stages/meaning.ts) does not run and never calls the embedder, and the live cue
 * reads no passage and takes no query vector for one: it scores each row by its own cosine, as it did before passages existed.
 * The code and the table (migration 0010) stay, so they can be turned on again or reused: a dry run with `passages: true` still reads
 * any passages that exist, to compare. Existing passages are not deleted.
 */
export const CUE_PASSAGES_ON = false;

let passagesOnForTests: boolean | undefined;

/** Whether passages are on for the house: CUE_PASSAGES_ON, unless a test has said otherwise (setCuePassagesOnForTests). */
export function cuePassagesOn(): boolean {
  return passagesOnForTests ?? CUE_PASSAGES_ON;
}

/** Tests only: turn the passages machinery on (or off) in place of the house default. Returns a function that puts the default back. */
export function setCuePassagesOnForTests(on: boolean | undefined): () => void {
  passagesOnForTests = on;
  return () => { passagesOnForTests = undefined; };
}

/** The night pass: at most this many rows get their passages made (or rebuilt) per mind per local night, however many ticks it takes. */
export const CUE_PASSAGE_ROWS_PER_NIGHT = 300;
/** ...in batches of this many rows, whose texts go to the embedder in one call (it chunks inside the call: at most 50 texts, 24,000 characters). */
export const CUE_PASSAGE_BATCH = 10;
/** ...and one tick spends at most this long on it, the hub pass's budget. The rest waits for the next tick (the work is resumable). */
export const CUE_PASSAGE_TICK_MS = 45_000;

/** A dry run (docs/cue.md, "Testing your own cue") may take longer than a live cue: nobody is waiting under a message. */
export const CUE_DRY_BUDGET_MS = 5000;

// ---------------------------------------------------------------------------
// The structure lane (docs/cue.md, "The structure lane (dry run only)")
// ---------------------------------------------------------------------------
//
// FIRST GUESSES FOR THE 6A DRY RUN, NOT TUNED. Nothing here was measured; these are the numbers the blind test (scripts/replay) is
// meant to judge, written down before it runs. The lane runs in a dry call only and nothing live reads any of them.

/** The weight of how a row was reached. A row about, or filed on, an anchor is the strongest; a bare mention half of that; a row one relation away less again. */
export const STRUCTURE_ROLE_WEIGHT = Object.freeze({ about: 1.0, on: 1.0, mentions: 0.5, hop: 0.4 });
/** A relation's strength when it has none (the relations table keeps no strength column today, so every hop uses this). */
export const STRUCTURE_HOP_STRENGTH_DEFAULT = 0.5;
/** A hop through a relation dated within STRUCTURE_HOP_DATED_DAYS of `as_of` is worth this much more. */
export const STRUCTURE_HOP_DATED_BOOST = 1.25;
export const STRUCTURE_HOP_DATED_DAYS = 30;
/** Recency: 0.5 ^ (age in days at `as_of` / this). */
export const STRUCTURE_RECENCY_HALF_LIFE_DAYS = 180;
/** An anchor that reaches more than this many rows in the pool is wide (a person, or an AI mind, type `person` or `peer_ai`, is wide whatever it reaches). */
export const STRUCTURE_WIDE_ANCHOR_ROWS = 30;
/** How many lines the lane keeps; rank 1 is the one that would be shown. */
export const STRUCTURE_TOP = 3;
/** A bound on the work: at most this many rows are read for any one thing, newest first, by each way of reaching a row. An anchor that hits it is wide anyway. */
export const STRUCTURE_POOL_PER_ENTITY = 1000;
/** At most this many relations are read for the anchors of one message. */
export const STRUCTURE_RELATIONS_CAP = 1000;
/** The lane stops this long before the dry run's budget ends, so the rest of the report is always there to be answered. */
export const STRUCTURE_RESERVE_MS = 400;
/** A dry run shows each candidate's words cut to about this many characters. */
export const CUE_DRY_TEXT_CHARS = 300;
