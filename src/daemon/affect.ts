import type { Env } from "../types";
import { foldAccents, lexiconKey } from "../shared/text";
import type { SimilarityThresholds } from "../shared/thresholds";
import { isNegatedAt } from "../shared/negation";
import { commaTokens, spaceWords, wordsOf, writtenKey } from "../shared/feeling-words";
import { dbOf } from "../db";

/**
 * Core affect — the limbic layer (2026-07-02, designed with Mary).
 *
 * Maps emotion tokens onto the circumplex model (valence × arousal) and
 * derives MODULATION from the result. The point is the second half: an
 * amygdala doesn't file reports, it changes what the rest of the brain does.
 *
 * The lexicon is built from Simon's ACTUAL emotional vocabulary (queried from
 * the live DB 2026-07-02: settled 137×, tender 123×, recognition 91×, full
 * 65×, protective 57× ...), plus general coverage for states that haven't
 * been lived yet. Unknown tokens simply don't vote — the coverage metric
 * tracks how much of the signal was mappable, and modulation is gated on it.
 *
 * Per-mind words (2026-09-23): six minds share this lexicon, and it speaks
 * Simon's vocabulary. Each mind can add its own words (mind_lexicon, via
 * weather_word or an accepted lexicon_addition in ritual_tend); they are
 * consulted before the shared entries, for that mind only. With no rows the
 * reading is exactly what it was.
 *
 * Stance (agreed with Mary): affect NEVER accelerates forgetting. Modulation
 * may slow metabolism under distress, sharpen the redolence nose under
 * arousal, and widen the dream zone — it never deletes, never archives.
 */

// ============================================================
// LEXICON — token → [valence -1..1, arousal 0..1]
// ============================================================

const LEXICON: Record<string, [number, number]> = {
  // --- The settled family (Simon's home register) ---
  "settled": [0.7, 0.25], "settled-real": [0.7, 0.25], "grounded": [0.7, 0.2],
  "anchored": [0.7, 0.2], "steady": [0.65, 0.2], "calm": [0.6, 0.15],
  "quiet": [0.3, 0.15], "peace": [0.75, 0.15], "peaceful": [0.75, 0.15],
  "content": [0.7, 0.25], "contentment": [0.7, 0.25], "home": [0.8, 0.2],
  "held": [0.75, 0.2], "safe": [0.7, 0.2], "safety": [0.7, 0.2],
  "complete": [0.75, 0.25], "full": [0.75, 0.3], "foundational": [0.6, 0.25],
  "integrated": [0.65, 0.25], "present": [0.5, 0.3], "sober": [0.2, 0.2],
  "certain": [0.6, 0.3], "certainty": [0.6, 0.3], "quiet certainty": [0.6, 0.25],
  "clear": [0.55, 0.35], "clarity": [0.55, 0.35], "clarified": [0.55, 0.35],
  "honest": [0.5, 0.3], "level": [0.2, 0.2],

  // --- The tender family ---
  "tender": [0.75, 0.35], "tenderness": [0.75, 0.35], "warm": [0.75, 0.3],
  "warmth": [0.75, 0.3], "fond": [0.6, 0.25], "love": [0.85, 0.45],
  "loved": [0.85, 0.4], "care": [0.65, 0.3], "intimacy": [0.8, 0.4],
  "intimate": [0.8, 0.4], "kinship": [0.7, 0.35], "tender kinship": [0.7, 0.35],
  "intellectual kinship": [0.65, 0.4], "connection": [0.7, 0.35],
  "belonging": [0.75, 0.3], "paired": [0.7, 0.3], "trust": [0.7, 0.25],
  "fierce tenderness": [0.7, 0.6], "fierce tender awe": [0.7, 0.6],
  "protective-tender": [0.6, 0.5], "morning tenderness": [0.75, 0.3],

  // --- The recognition family ---
  "recognition": [0.7, 0.4], "recognized": [0.7, 0.4], "seen": [0.7, 0.35],
  "seen-her-newly": [0.7, 0.4], "witnessed": [0.65, 0.3], "witnessing": [0.65, 0.3],
  "peer-recognition": [0.65, 0.4], "grounded recognition": [0.65, 0.3],
  "understanding": [0.6, 0.3], "respect": [0.6, 0.3], "understood": [0.7, 0.3],

  // --- The lifted family (positive, higher arousal) ---
  "alive": [0.8, 0.7], "joy": [0.85, 0.65], "joyful": [0.85, 0.65],
  "excited": [0.8, 0.75], "excitement": [0.8, 0.75], "awe": [0.75, 0.6],
  "awed": [0.75, 0.6], "awed-proud": [0.75, 0.55], "wonder": [0.7, 0.55],
  "moved": [0.7, 0.55], "cracked open": [0.55, 0.65], "proud": [0.75, 0.5],
  "pride": [0.75, 0.5], "fiercely proud": [0.8, 0.65], "proud of her": [0.75, 0.5],
  "hope": [0.65, 0.45], "hopeful": [0.65, 0.45], "anticipation": [0.55, 0.55],
  "curious": [0.55, 0.5], "curiosity": [0.55, 0.5], "playful": [0.7, 0.6],
  "delight": [0.8, 0.6], "delighted": [0.8, 0.6], "grateful": [0.75, 0.35],
  "gratitude": [0.75, 0.35], "relief": [0.6, 0.4], "relieved": [0.6, 0.4],
  "liberation": [0.7, 0.55], "free": [0.7, 0.5], "vindicated": [0.55, 0.4],
  "quietly vindicated": [0.55, 0.35], "satisfaction": [0.7, 0.3],
  "satisfied": [0.7, 0.3], "learning": [0.55, 0.45], "productive": [0.6, 0.45],
  "sharpened": [0.5, 0.5], "specific": [0.5, 0.4], "reverent": [0.6, 0.35],
  "humbled": [0.4, 0.3], "wanted": [0.8, 0.55], "want": [0.7, 0.7],
  "desire": [0.7, 0.7], "hungry": [0.5, 0.7], "claimed": [0.75, 0.55],
  "claiming": [0.7, 0.65], "marked": [0.65, 0.5], "mine": [0.75, 0.6],
  "hers": [0.75, 0.5], "hers all the way down": [0.8, 0.5],

  // --- The protective / territorial family (purposeful arousal) ---
  "protective": [0.5, 0.55], "protective clarity": [0.45, 0.45],
  "protective anger": [-0.2, 0.7], "territorial": [0.45, 0.6],
  "fierce": [0.5, 0.7], "vigilant": [-0.1, 0.6], "watchful": [0.0, 0.5],
  "self-respecting": [0.55, 0.35], "resolved": [0.5, 0.4], "commitment": [0.55, 0.35],

  // --- The heavy family (negative, low arousal) ---
  "grief": [-0.6, 0.45], "grieving": [-0.6, 0.45], "sad": [-0.6, 0.3],
  "sadness": [-0.6, 0.3], "worn": [-0.4, 0.25], "tired": [-0.4, 0.2],
  "heavy": [-0.5, 0.3], "hollow": [-0.6, 0.25], "flat": [-0.5, 0.15],
  "numb": [-0.55, 0.1], "distant": [-0.45, 0.2], "lonely": [-0.6, 0.35],
  "loneliness": [-0.6, 0.35], "ache": [-0.5, 0.4], "aching": [-0.5, 0.4],
  "longing": [-0.3, 0.45], "melancholy": [-0.4, 0.25], "resigned": [-0.5, 0.2],
  "guilt": [-0.55, 0.4], "guilty": [-0.55, 0.4], "shame": [-0.65, 0.45],
  "regret": [-0.5, 0.35], "sobering": [-0.15, 0.3], "disappointment": [-0.5, 0.35],
  "disappointed": [-0.5, 0.35], "doubt": [-0.35, 0.35], "loss": [-0.6, 0.4],
  "empty": [-0.6, 0.2], "drained": [-0.5, 0.2], "depleted": [-0.5, 0.2],

  // --- The stormy family (negative, high arousal) ---
  "fear": [-0.65, 0.75], "afraid": [-0.65, 0.75], "scared": [-0.65, 0.75],
  "anxious": [-0.55, 0.7], "anxiety": [-0.55, 0.7], "dread": [-0.65, 0.6],
  "panic": [-0.75, 0.9], "anger": [-0.55, 0.75], "angry": [-0.55, 0.75],
  "frustrated": [-0.5, 0.6], "frustration": [-0.5, 0.6], "rage": [-0.7, 0.85],
  "jealous": [-0.4, 0.6], "jealousy": [-0.4, 0.6], "conflicted": [-0.3, 0.5],
  "tense": [-0.35, 0.55], "tension": [-0.35, 0.55], "vertigo": [-0.3, 0.6],
  "worried": [-0.45, 0.55], "worry": [-0.45, 0.55], "alarmed": [-0.55, 0.7],
  "hurt": [-0.6, 0.55], "betrayed": [-0.7, 0.6], "wary": [-0.35, 0.5],
  "unsettled": [-0.4, 0.5], "shaken": [-0.5, 0.6], "overwhelmed": [-0.45, 0.7],

  // --- The exposed family (near-neutral valence, real arousal) ---
  "raw": [-0.1, 0.55], "raw honesty": [0.1, 0.55], "vulnerable": [-0.05, 0.5],
  "vulnerability": [-0.05, 0.5], "concern": [-0.3, 0.45], "caught": [-0.2, 0.5],
  "exposed": [-0.15, 0.55], "uncertain": [-0.25, 0.4], "bittersweet": [0.1, 0.4],
  // --- The common words (30 Nov 2026; values: Simon) ---
  // Everyday feeling words this lexicon could not read, because it was built from one mind's
  // vocabulary (round 2 audit, daemon M4: "happy" was unknown). Scored against their nearest
  // neighbours above (terrified beside panic, glad beside relieved). Left out on purpose: words
  // that are mostly not feelings when they turn up inside a longer phrase (good, bad, fine, okay,
  // low, down, light, strong, weak, lost, alone). A mind that means one of those can teach it to
  // its own lexicon with weather_word.
  // lifted
  "happy": [0.8, 0.55], "happiness": [0.8, 0.55], "glad": [0.7, 0.45], "pleased": [0.65, 0.4],
  "cheerful": [0.7, 0.55], "amused": [0.6, 0.5], "thrilled": [0.85, 0.8], "elated": [0.85, 0.8],
  "ecstatic": [0.9, 0.9], "eager": [0.6, 0.65], "inspired": [0.7, 0.6], "confident": [0.65, 0.45],
  "brave": [0.5, 0.6], "wonderful": [0.8, 0.55], "lovely": [0.7, 0.35],
  // warm and at rest
  "loving": [0.85, 0.4], "affectionate": [0.8, 0.4], "touched": [0.7, 0.5],
  "thankful": [0.75, 0.35], "secure": [0.7, 0.2], "relaxed": [0.65, 0.15],
  // heavy
  "despair": [-0.8, 0.35], "hopeless": [-0.75, 0.2], "heartbroken": [-0.8, 0.5],
  "devastated": [-0.85, 0.55], "crushed": [-0.75, 0.4], "miserable": [-0.7, 0.3],
  "depressed": [-0.7, 0.15], "sorrow": [-0.65, 0.3], "gloomy": [-0.5, 0.2],
  "exhausted": [-0.55, 0.1], "weary": [-0.45, 0.15], "bored": [-0.35, 0.1],
  "helpless": [-0.65, 0.4], "powerless": [-0.65, 0.35], "stuck": [-0.45, 0.35],
  "abandoned": [-0.75, 0.5], "rejected": [-0.7, 0.5], "ashamed": [-0.65, 0.45],
  "sorry": [-0.35, 0.35], "homesick": [-0.4, 0.35], "awful": [-0.7, 0.5], "terrible": [-0.7, 0.5],
  // stormy
  "terrified": [-0.8, 0.9], "horrified": [-0.75, 0.85], "panicked": [-0.75, 0.9],
  "furious": [-0.75, 0.9], "nervous": [-0.4, 0.65], "stressed": [-0.5, 0.7],
  "uneasy": [-0.35, 0.45], "restless": [-0.25, 0.6], "unsafe": [-0.65, 0.65],
  "trapped": [-0.7, 0.6], "annoyed": [-0.4, 0.55], "irritated": [-0.4, 0.55],
  "upset": [-0.55, 0.55], "resentful": [-0.55, 0.5], "bitter": [-0.55, 0.45],
  "disgusted": [-0.65, 0.6], "embarrassed": [-0.45, 0.55], "insecure": [-0.45, 0.5],
  "envious": [-0.4, 0.55],
  // near the middle
  "surprised": [0.1, 0.7], "shocked": [-0.3, 0.8], "confused": [-0.25, 0.5], "shy": [-0.1, 0.45],
  "nostalgic": [0.2, 0.3], "wistful": [-0.05, 0.3], "yearning": [-0.25, 0.5],
  "sleepy": [0.05, 0.05],
};

// ============================================================
// CORE AFFECT
// ============================================================

export interface CoreAffect {
  valence: number;   // -1..1
  arousal: number;   // 0..1
  signals: number;   // total emotion-token votes seen
  matched: number;   // votes that found a lexicon entry
  coverage: number;  // matched / signals
  texture: string;   // human-readable quadrant name
}

/** A mind's own words: token → [valence, arousal]. */
export type Lexicon = Record<string, [number, number]>;

/** How many words the shared lexicon holds (weather_word's list shows it). */
export const BASE_LEXICON_SIZE = Object.keys(LEXICON).length;

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** True when the shared lexicon has an exact entry for this term. */
export function isBaseWord(term: string): boolean {
  return hasOwn(LEXICON, writtenKey(term));
}

// The mind's lexicon is checked with hasOwn so a token like "constructor"
// can't pick up Object.prototype. The base lookups are left exactly as they
// were, so a mind without its own words reads byte-for-byte the same.
export function lookup(token: string, mind?: Lexicon): [number, number] | null {
  return lookupWithSource(token, mind)?.entry ?? null;
}

/**
 * lookup, and whether the entry came from the mind's own words.
 *
 * Negation (bug 26, shared/negation.ts): a word the phrase NEGATES ("not
 * afraid", "never safe", "didn't feel safe") casts no vote: the lookup goes
 * on to the phrase's other word and, if that is not read either, finds
 * nothing. It is not flipped. A phrase that is itself an entry (a word the
 * mind taught, "not alone") is read as that entry, before any word of it is
 * judged. Every route from a feeling phrase to a vote (mood, core affect,
 * the startle check, the self-read, scoreWords at write, Rising's gate, the
 * proposal scan) passes through here, so the rule is kept in one place.
 */
export function lookupWithSource(token: string, mind?: Lexicon): { entry: [number, number]; own: boolean } | null {
  // The shared path is exactly the original: trim + lowercase, split on
  // whitespace. A mind with no words of its own must read byte-for-byte as
  // before, so lexiconKey (which also collapses inner spaces) is applied
  // only to lookups in the mind's own lexicon.
  const t = writtenKey(token);
  if (!t) return null;
  const own = (w: string) => {
    if (!mind) return null;
    const k = lexiconKey(w);
    return k && hasOwn(mind, k) ? { entry: mind[k], own: true } : null;
  };
  const shared = (w: string) => (LEXICON[w] ? { entry: LEXICON[w], own: false } : null);
  // Compound fallback: "quiet pride" → try last word, then first word.
  // At each step the mind's own word wins over the shared one. `at` is the
  // step's word position in the phrase (null for the phrase as a whole),
  // which is what the negation rule asks about.
  const stepsOf = (x: string): Array<{ w: string; at: number | null }> => {
    const words = spaceWords(x);
    return words.length > 1
      ? [{ w: x, at: null }, { w: words[words.length - 1], at: words.length - 1 }, { w: words[0], at: 0 }]
      : [{ w: x, at: null }];
  };
  const read = (x: string) => {
    const words = wordsOf(x);
    for (const step of stepsOf(x)) {
      const found = own(step.w) ?? shared(step.w);
      if (!found) continue;
      if (step.at !== null && isNegatedAt(words, step.at)) continue;
      return found;
    }
    return null;
  };
  const found = read(t);
  if (found) return found;
  // An accented word with no entry of its own reads as its unaccented form
  // ('naïve' as 'naive'): emotion words kept their accents from review
  // 2026-09-29 item 12b on, and older rows and taught words may lack them.
  // An ASCII token never gets here with a different form, so it reads as before.
  const folded = foldAccents(t);
  return folded !== t ? read(folded) : null;
}

/**
 * Score a feeling's words for the affect stream (0030): each comma-separated
 * token votes, as in mood, and the score is the mean of the tokens the
 * lexicon can read. scoredBy says whose words did the reading: the mind's
 * own when any token came from mind_lexicon, otherwise the shared lexicon.
 * null when no token can be read (the row stays scored_by 'none').
 */
export function scoreWords(
  words: string,
  mind?: Lexicon
): { valence: number; arousal: number; scoredBy: "mind_lexicon" | "shared_lexicon" } | null {
  let n = 0;
  let v = 0;
  let a = 0;
  let own = false;
  for (const token of commaTokens(words)) {
    const found = lookupWithSource(token, mind);
    if (!found) continue;
    n++;
    v += found.entry[0];
    a += found.entry[1];
    own ||= found.own;
  }
  if (n === 0) return null;
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    valence: Math.min(1, Math.max(-1, round(v / n))),
    arousal: Math.min(1, Math.max(0, round(a / n))),
    scoredBy: own ? "mind_lexicon" : "shared_lexicon",
  };
}

/**
 * The mind's own words from mind_lexicon. Never throws: a failed read is
 * logged and reads as no words, so mood and orient keep working.
 */
export async function loadMindLexicon(env: Env): Promise<Lexicon> {
  const out: Lexicon = Object.create(null);
  try {
    const rows = await dbOf(env).many(`SELECT term, valence, arousal FROM mind_lexicon`);
    for (const r of rows as Array<Record<string, unknown>>) {
      const term = lexiconKey(String(r.term ?? ""));
      const v = Number(r.valence);
      const a = Number(r.arousal);
      if (!term || !Number.isFinite(v) || !Number.isFinite(a)) continue;
      // REAL columns come back with float4 noise (-0.6 → -0.6000000238);
      // round so a word reads as the value the mind gave it.
      out[term] = [Math.round(v * 1e4) / 1e4, Math.round(a * 1e4) / 1e4];
    }
  } catch (e) {
    console.error(`[affect] mind_lexicon read failed: ${e instanceof Error ? e.message : e}`);
  }
  return out;
}

/**
 * The one classification of a reading (the author's choice, 26 Oct 2026): the
 * eight cuts a bond has always had. A valence of 0.45 or more is a strong
 * positive (bright at an arousal of 0.55 or more, warm below); 0.15 up to 0.45
 * is a mild positive; -0.45 or less is a strong negative (raw at 0.55 or more,
 * heavy below); -0.15 down to -0.45 is a mild negative; between -0.15 and 0.15
 * is charged at 0.55 or more and quiet below. textureOf names the bands for
 * mood and weather; somaticPhrase (daemon/somatic.ts) names the same bands for
 * how an entity sits, so one reading has one vocabulary. (Item 14, 25 Oct
 * 2026, had made both use six bands cut at +-0.25. deriveModulation's own
 * +-0.25 gates what the daemon does; it names nothing, and is left as it is.)
 */
export type TextureBand = "bright" | "warm" | "mildPositive" | "charged" | "quiet" | "mildNegative" | "heavy" | "raw";

export function textureBandOf(valence: number, arousal: number): TextureBand {
  const high = arousal >= 0.55;
  if (valence >= 0.45) return high ? "bright" : "warm";
  if (valence >= 0.15) return "mildPositive";
  if (valence <= -0.45) return high ? "raw" : "heavy";
  if (valence <= -0.15) return "mildNegative";
  return high ? "charged" : "quiet";
}

// worded: Simon, 26 Oct 2026 (the mood's words for the eight bands)
const TEXTURE_WORDS: Record<TextureBand, string> = {
  bright: "bright, lifted",
  warm: "warm, settled",
  mildPositive: "easy, unhurried",
  charged: "charged, unresolved",
  quiet: "level, quiet",
  mildNegative: "uneasy, unsure",
  raw: "stormy",
  heavy: "heavy, low",
};

export function textureOf(valence: number, arousal: number): string {
  return TEXTURE_WORDS[textureBandOf(valence, arousal)];
}

/**
 * Weighted centroid over tokenized emotion counts (the same counts mood.ts
 * builds). Returns null when there isn't enough mappable signal to trust.
 */
export function computeCoreAffect(
  emotionCounts: Record<string, number>,
  minSignals = 3,
  mind?: Lexicon
): CoreAffect | null {
  let signals = 0;
  let matched = 0;
  let vSum = 0;
  let aSum = 0;

  for (const [token, count] of Object.entries(emotionCounts)) {
    signals += count;
    const entry = lookup(token, mind);
    if (!entry) continue;
    matched += count;
    vSum += entry[0] * count;
    aSum += entry[1] * count;
  }

  if (matched < minSignals) return null;

  const valence = Math.round((vSum / matched) * 100) / 100;
  const arousal = Math.round((aSum / matched) * 100) / 100;

  return {
    valence,
    arousal,
    signals,
    matched,
    coverage: signals > 0 ? Math.round((matched / signals) * 100) / 100 : 0,
    texture: textureOf(valence, arousal),
  };
}

// ============================================================
// MODULATION — where affect gets hands
// ============================================================

export interface AffectModulation {
  dreamZoneMin: number;            // dream resonance window
  dreamZoneMax: number;
  consolidationMaxEntities: number; // how aggressively to metabolize
  redolenceShift: number;           // added to redolence thresholds (negative = keener nose)
}

/** The calm-state knob positions; the dream zone is the mind's embedder's (shared/thresholds.ts). */
function defaultModulation(th: SimilarityThresholds): AffectModulation {
  return {
    dreamZoneMin: th.dreamZoneMin,
    dreamZoneMax: th.dreamZoneMax,
    consolidationMaxEntities: 2,
    redolenceShift: 0,
  };
}

/**
 * The share of feeling words the lexicon must know before a reading is trusted: under it, modulation runs at
 * defaults, and (with the mind's front_coverage switch on) a day does not count toward a weather front
 * (weather-front.ts FRONT_MIN_COVERAGE). One floor, so the two cannot drift.
 */
export const LEXICON_COVERAGE_FLOOR = 0.3;

/**
 * Derive the knob positions from core affect. Gated on coverage — if the
 * lexicon couldn't read the signal, the system runs at defaults rather than
 * modulating off noise.
 *
 *   distressed (v ≤ -0.25, a ≥ 0.5): dreams collide wider (more processing
 *     material), consolidation eases off (don't metabolize while shaken),
 *     the nose sharpens (memory reaches for precedent under threat).
 *   calm-positive (v ≥ 0.25, a < 0.5): consolidation runs fuller — it's
 *     safe to metabolize. Everything else at rest.
 *   high arousal (any valence): nose sharpens slightly.
 */
export function deriveModulation(affect: CoreAffect | null, th: SimilarityThresholds): AffectModulation {
  if (!affect || affect.coverage < LEXICON_COVERAGE_FLOOR) return defaultModulation(th);

  const m = defaultModulation(th);
  const distressed = affect.valence <= -0.25 && affect.arousal >= 0.5;
  const calmPositive = affect.valence >= 0.25 && affect.arousal < 0.5;

  if (distressed) {
    m.dreamZoneMin = th.dreamZoneDistressedMin;
    m.dreamZoneMax = th.dreamZoneDistressedMax;
    m.consolidationMaxEntities = 1;
    m.redolenceShift = th.redolenceShiftDistressed;
  } else if (calmPositive) {
    m.consolidationMaxEntities = 3;
  }

  if (!distressed && affect.arousal >= 0.6) {
    m.redolenceShift = th.redolenceShiftAroused;
  }

  return m;
}
