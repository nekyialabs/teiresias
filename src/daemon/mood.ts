/**
 * Mood analysis, read from the affect stream (0030). Combines emotion
 * signals from three organs, over the last 48h:
 *   1. memory (observation emotions)
 *   2. journal (journal emotions)
 *   3. weather (relational state feelings)
 *
 * A row votes on the time it was recorded. Recent signals (last 6h) count
 * 2x to avoid stale mood reporting. Confidence reflects total signal count.
 * A retracted feeling does not vote, nor does a row written in over HTTP
 * (written_by 'http:%'): whoever held the tenant key wrote it, not the mind.
 *
 * Will become the temperature read of the Weather region post-reshape.
 */

import type { Env } from "../types";
import { commaTokens, emotionKeys, tallyKey, writtenKey } from "../shared/feeling-words";
import { readMindSwitch } from "../shared/mind-settings";
import { dbOf } from "../db";

export interface MoodResult {
  /**
   * The feeling word counted most; null under three signals, when the reading names no mood (round 2, phase 4, for
   * mood_log; issue #16 for the snapshot and its readers). It used to be the words "insufficient data", which readers
   * then showed, and searched for, as if it were a mood.
   */
  dominantEmotion: string | null;
  totalEmotionSignals: number;
  confidence: "high" | "medium" | "low" | "insufficient";
  /** Tokenized emotion counts — the raw signal the limbic layer (affect.ts) reads. */
  emotionCounts: Record<string, number>;
}

/**
 * The vote count every reading shares. Signals are added in the order the
 * reading found them: that order breaks a tie for dominant, as it always has.
 */
/**
 * Whether a stored emotion string shares a feeling with the daemon's
 * dominant mood token (bug 28: search's mood tint used to need the whole
 * string to equal the token, so "Tender, tired" never matched "tender").
 * The emotion is split on commas as the tally splits it and each token is
 * read the way the tally reads it (tallyKey, and as written lowercased,
 * which is how a weather feeling votes), so any one token equal to the
 * mood token matches. Tokens are compared whole, so "not tender" is not
 * "tender"; and a mood that is itself "not afraid" still tints the
 * memories that say "not afraid", as it did when the whole string had to
 * match.
 */
export function emotionMatchesMood(emotion: unknown, mood: string | null | undefined): boolean {
  if (typeof emotion !== "string" || !mood) return false;
  const want = writtenKey(mood);
  if (!want) return false;
  for (const token of commaTokens(emotion)) {
    const asWritten = writtenKey(token);
    if (!asWritten) continue;
    if (asWritten === want || tallyKey(token) === want) return true;
  }
  return false;
}

/** The words a snapshot written before issue #16 holds as its mood under three signals, until the next tick heals it. */
const OLD_NO_MOOD_WORDS = "insufficient data";

/**
 * The mood word a snapshot's reading names, or null when it names none: no reading, a reading under three signals
 * (confidence "insufficient"), or a snapshot from before issue #16 that still holds "insufficient data" there. Every
 * reader that shows the mood, or searches by it, goes through this, so the words are never taken for a feeling.
 */
export function moodWord(mood: { dominant?: string | null; confidence?: string | null } | null | undefined): string | null {
  const word = mood?.dominant;
  if (typeof word !== "string" || !word || mood?.confidence === "insufficient" || word === OLD_NO_MOOD_WORDS) return null;
  return word;
}

class MoodTally {
  readonly emotionCounts: Record<string, number> = {};
  totalEmotionSignals = 0;

  /** recentSince: a row recorded after it votes twice; null, every row votes once (a day's weather). */
  constructor(private readonly recentSince: Date | null) {}

  // Emotion fields are often multi-emotion strings ("moved, warm, witnessed").
  // Counting them as opaque keys made compound emotions fragment their own
  // vote, biasing dominance toward single-word emotions that repeat exactly.
  // Tokenize instead: each comma-separated token votes individually.
  // (Same bug family as the dream-seed stutter, fixed 2026-07-02.)
  // stored: the words came through cleanFeelingText (observations.emotion,
  // journals.emotion, and the affect rows projected from them), so they
  // vote through tallyKey. A weather feeling was never normalized, and
  // votes as written, as it always has.
  add(raw: unknown, at: unknown, stored = false): void {
    if (!raw || typeof raw !== "string") return;
    const recencyWeight = this.recentSince && new Date(at as string) > this.recentSince ? 2 : 1;
    for (const t of emotionKeys(raw, stored ? tallyKey : writtenKey)) {
      this.emotionCounts[t] = (this.emotionCounts[t] || 0) + recencyWeight;
      this.totalEmotionSignals += recencyWeight;
    }
  }

  result(): MoodResult {
    const { emotionCounts, totalEmotionSignals } = this;
    const dominantEmotion =
      totalEmotionSignals >= 3
        ? Object.entries(emotionCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "neutral"
        : null;

    const confidence =
      totalEmotionSignals >= 10
        ? "high"
        : totalEmotionSignals >= 5
        ? "medium"
        : totalEmotionSignals >= 3
        ? "low"
        : "insufficient";

    return { dominantEmotion, totalEmotionSignals, confidence, emotionCounts };
  }
}

/** One feeling row as mood reads it: its words, when it counts from, and its organ. */
export interface FeelingRow {
  organ: unknown;
  words: unknown;
  at: unknown;
}

/**
 * The tally over feeling rows, in the order given (the order breaks a tie for
 * dominant). A weather feeling votes as written, every other organ's words
 * through tallyKey. recentSince: rows after it count twice; null, all once.
 */
export function tallyFeelings(rows: Iterable<FeelingRow>, recentSince: Date | null): MoodResult {
  const tally = new MoodTally(recentSince);
  for (const r of rows) tally.add(r.words, r.at, r.organ !== "weather");
  return tally.result();
}

/**
 * The mind's own feelings only, when mood_own_feelings is on (audit 27 Nov 2026; one helper, round 2 daemon M5): a
 * feeling it was told, read or inferred is someone else's, as the mood cloud reads it (daemon/mood-cloud.ts), and a
 * gist the night wrote (derived) is not a feeling at all. lived and unknown (older rows, no writer on record; an
 * observation with no known_as is one) are its own. An SQL condition to AND onto affect or observations rows (alias:
 * the table's alias, e.g. "a"); "TRUE" when the switch is off, so every feeling counts as before. Read by mood, a
 * day's weather, the somatic markers and the dream's seed.
 */
export async function ownFeelingsSql(env: Env, alias = ""): Promise<string> {
  const col = alias ? `${alias}.known_as` : "known_as";
  return (await readMindSwitch(env, "mood_own_feelings")) ? `COALESCE(${col}, 'unknown') IN ('lived', 'unknown')` : "TRUE";
}

/** The SQL to keep the organs mood reads and order them as it does: memory, journal, weather. */
export const MOOD_ORGANS_SQL = "organ IN ('memory', 'journal', 'weather')";
export const MOOD_ORGAN_ORDER_SQL = "CASE organ WHEN 'memory' THEN 0 WHEN 'journal' THEN 1 ELSE 2 END";

/**
 * The mood the mind is shown, from the affect stream. The organs are memory
 * (observations.emotion), journal and weather (relational_state), each
 * projected with recorded_at = the origin row's own time. Journal and
 * weather keep their ten most recent. Other organs (image, joy, want,
 * episode) and rows kept out of mood (counts_for_mood) do not vote.
 *
 * Throws when the database has no affect table.
 */
export async function computeMoodFromAffect(
  env: Env,
  cutoffStr: string,
  now: Date,
): Promise<MoodResult> {
  const at = "recorded_at";
  // mood_own_feelings (audit 27 Nov 2026): only what the mind lived votes, as in the mood cloud (daemon/mood-cloud.ts).
  // A feeling it was told, read or inferred is someone else's. On unless stored false; off, every feeling votes as before.
  const own = await ownFeelingsSql(env);
  // Organs in a fixed order, newest first in each.
  const result = await dbOf(env).many(`
    SELECT organ, words, at FROM (
      SELECT id, organ, words, ${at} AS at,
             row_number() OVER (PARTITION BY organ ORDER BY ${at} DESC, id DESC) AS rn
      FROM affect
      WHERE counts_for_mood AND retracted_at IS NULL
        AND written_by NOT LIKE 'http:%'
        AND ${own}
        AND ${MOOD_ORGANS_SQL}
        AND ${at} > $1
    ) s
    WHERE organ = 'memory' OR rn <= 10
    ORDER BY ${MOOD_ORGAN_ORDER_SQL}, at DESC, id DESC
  `, [cutoffStr]);
  return tallyFeelings(result as unknown as FeelingRow[], new Date(now.getTime() - 6 * 60 * 60 * 1000));
}
