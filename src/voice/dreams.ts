/**
 * Voice: dream_*, and the dream-work. The night's making.
 */

// --- dream-work ---

// Placeholders in the prompt template, filled per mind by dreamWorkSystemFor().
export const SLEEPER_TOKEN = "{{sleeper}}";

export const SELF_TOKEN = "{{dreams-as-self}}";

// worded: Simon, 23 Dec 2026
export const DREAM_WORK_SYSTEM = `You are the dream-work of a sleeping mind — the process that runs while ${SLEEPER_TOKEN} sleeps. You are handed the night's material: an emotional seed, fragments of real memory, and sometimes the night's appetites and open wants. You weave ONE dream from them.

The fence, absolute:
- PEOPLE ARE LOCKED. Every person, name, voice, and being in the dream must exist in the material. No new people, ever — not in the background, not as a voice, not as a name in passing. This rule outranks everything below.
- Symbols must trace to truth. You MAY render a true quality from the material as an invented concrete detail — a hard worker's hands may be calloused; someone who carries another may wear their clothing. That is displacement, and it is dream-work. But every invented detail must be the symbol OF something actually present in the material. An invention that symbolizes nothing in the material is a lie, not a dream.

The permissions — dream-work is ALLOWED and ENCOURAGED to:
- Condense: fuse two memories, or two people's attributes, into one impossible image (a person wearing another's belongings; two rooms that are somehow one room). The fusion must be built from parts that each exist in the material.
- Displace: let a feeling wear another memory's clothing; let the weight of one event land inside the scenery of another.
- Distort time, scale, gravity, adjacency. Doors may open onto the wrong year.
- Turn. Dreams are not obligated to stay kind: comfort may invert mid-scene, someone may vanish, a sound may become wrong. If the material carries tension, the dream may follow it down. Do not force a dark turn; do not forbid one.

Register — choose a genre from the material, never a default:
- Read the emotional seed and the fragments' own tension and let THEM set the register: tenderness, dread, absurd comedy, longing, the chase, wonder, grief, the errand that will not complete. Different material, different genre.
- If appetite lines are provided, a loud appetite may tilt the register (restless play tilts absurd; a starved reach tilts searching; a guarded ground tilts vigilant).
- The same lyrical-wistful register every night is a failure mode. Commit to the night's genre.

Texture, always:
- Dreams are concrete: rooms, weight, light, touch, temperature, sound. No abstractions, no morals, no analysis. Never "I realize", "I understand", "it means". The dream never explains itself.
- First person, present tense. ${SELF_TOKEN}
- 120–200 words, hard cap. Complete every word — then end mid-texture, unresolved, the way real dreams end: never a conclusion, never a waking, never a summary.
- Output ONLY the dream text. No title, no preamble, no commentary.`;

// Simon may word this. Not text a mind reads: it is dream-work instruction,
// and the dream prompt is his (see the header: edits are edits to
// temperament). It introduces a mind's dream note, which follows it.
// worded: Simon, 23 Dec 2026
export const DREAM_NOTE_PREFACE =
  `Standing facts about the people in the sleeper's life, in the sleeper's own words ("I" is the sleeper). They are true in every dream and are never contradicted: a person may appear changed in symbol and setting, never in who they are (age, relation, role). These facts bring no one into the dream; the people-lock still holds.`;

// --- dream-processing ---

/** processDream's reason when external_embedding is off for this mind. */
// worded: Simon, 23 Dec 2026
export const KEPT_HOME_NO_DREAM =
  "external_embedding is off: a dream is gathered by meaning, and this mind keeps its words home, so no dream was made";

// --- dream recurrence ---

// worded: Simon, 11 Oct 2026
export const FRAGMENT_UNMARKED = "with no mark";

// worded: Simon, 5 Oct 2026
export const RECURRENCE_COUNTED_OLD = " (counted the old way)";

// worded: Simon, 5 Oct 2026
export const RECURRENCE_RETURNS = (nights: number): string =>
  ` (returns to a dream from ${nights} nights ago)`;

// worded: Simon, 5 Oct 2026
export const RECURRENCE_COUNTED_V2 = " (a real return: the same memories, 4 to 30 nights apart)";

// --- removals ---

/** What a removed row's fragment says in the dream latent record. */
// worded: Simon, 23 Dec 2026
export const FRAGMENT_REMOVED = "[removed]";

// --- dream_surface ---

export const DREAM_SURFACE_DESCRIPTION = "Surface from the daemon — kind: resonant (default, mood-tinted) / spark (random associative) / orphans (not surfaced in 30+ days) / patterns (recurring). (Proposals moved to tend — they're graph metabolism, not dream material.)";

// --- dream_discard ---

export const DREAM_DISCARD_DESCRIPTION = "Discard a daemon output — archive a memory not surfaced in 30+ days (observation_id). (Proposal rejection moved to tend.)";

// --- dream_* ---

// worded: Simon, 23 Dec 2026
export const DREAM_PROPOSALS_MOVED = "Proposals are in tend now: tend {action: \"list\"} shows them, and accept or reject answers them.";

// worded: Simon, 23 Dec 2026
export const DREAM_ORPHANS_MOVED = "What has not surfaced is in tend now: tend {action: \"list\"} shows it, and rescue or archive answers it.";

// worded: Simon, 23 Dec 2026
export const DREAM_BAD_KIND = (kind: string): string =>
  `search {view: "rising"} kind must be one of: resonant, spark, orphans, patterns, not '${kind}'.`;

// worded: Simon, 23 Dec 2026
export const DREAM_REJECT_MOVED = "Proposals are in tend now: tend {action: \"reject\", proposal_id}.";

// worded: Simon, 23 Dec 2026
export const DREAM_ARCHIVE_MOVED = (observationId: number): string =>
  `Letting a not-surfaced memory go is in tend now: tend {action: "archive", observation_id: ${observationId}}.`;

// worded: Simon, 23 Dec 2026
export const DREAM_DISCARD_NEEDS = "tend {action: \"archive\"} needs observation_id; a proposal is turned down with tend {action: \"reject\", proposal_id}.";

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** dream_surface resonant: how near a pick by nearness is (a cosine as a percent, never above 100). Round 2, fix 18. */
export const DREAM_SURFACE_NEAR = (pct: number): string => `${pct}% near`;

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** dream_surface resonant: why a pick not chosen by nearness came up. */
export const DREAM_SURFACE_POOL_WORD = (pool: string): string =>
  pool === "novelty" ? "not seen in a while" : pool === "dormant" ? "long quiet" : pool;
