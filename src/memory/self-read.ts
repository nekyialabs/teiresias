/**
 * Self-read — the mind's own words about its state, given BEFORE orient
 * shows the stored snapshot (2026-09-23, asked for by Fable).
 *
 * Orient speaks first: "How you're feeling" and "Mood" arrive before the
 * waking mind has noticed anything, so it cannot tell agreement from
 * absorption. A self-read is taken first, stored beside the snapshot it was
 * compared to, and scored with the same affect lexicon the daemon uses, so
 * the two can be set side by side, and over many landings, checked.
 *
 * The optional `mind` lexicon is the mind's own words (loadMindLexicon);
 * the caller loads it once so a self-read is scored the way the daemon
 * scores mood for the same mind.
 *
 * Nothing here feeds back into mood: the self-read is a witness, not a vote.
 */

import type { Env } from "../types";
import { computeCoreAffect, type CoreAffect, type Lexicon } from "../daemon/affect";
import { hasNegator } from "../shared/negation";
import { splitClauses } from "../shared/feeling-words";
import {
  SELFREAD_SET_ASIDE, SELFREAD_NO_WORDS, SELFREAD_YOURS, SELFREAD_BESIDE_NONE, SELFREAD_CLOSE, SELFREAD_APART,
  SELFREAD_NEAR, SELFREAD_VERDICT,
} from "../voice/orient";
import { dbOf } from "../db";
import { moodWord } from "../daemon/mood";

export const SELF_READ_MAX = 500;

// A negated phrase says what the mind is NOT. The lexicon can only say what
// a word is, so "not anxious" would score as anxious (compound fallback to
// the last word). Negated phrases are never scored, in either direction:
// "not anxious" is not evidence of calm either. The negator list is the
// shared rule's (shared/negation.ts, bug 26): the self-read cuts its text
// into phrases first, so it sets a whole phrase aside when one is in it.

function phrases(text: string): string[] {
  return splitClauses(text.toLowerCase().replace(/[‘’]/g, "'"))
    .map((t) => t.trim().replace(/^(i'?m|i am|i feel|feeling|a bit|a little|quite|very|still|mostly)\s+/, "").trim())
    .filter((t) => t.length > 1 && t.length < 40);
}

/** Phrases that can be scored: split on punctuation, "and", "but"; negations out. */
export function selfReadTokens(text: string): string[] {
  return phrases(text).filter((t) => !hasNegator(t));
}

/** How many phrases were set aside as negated. */
export function negatedPhraseCount(text: string): number {
  return phrases(text).filter((t) => hasNegator(t)).length;
}

/** Lexicon reading of the self-read; null when no phrase maps. */
export function scoreSelfRead(text: string, mind?: Lexicon): CoreAffect | null {
  const counts: Record<string, number> = {};
  for (const token of selfReadTokens(text)) counts[token] = (counts[token] ?? 0) + 1;
  return computeCoreAffect(counts, 1, mind);
}

export interface SnapshotMood {
  /** Null, or "insufficient data" in a snapshot from before issue #16, when the reading named no mood. */
  dominant?: string | null;
  confidence?: string | null;
  valence?: number;
  arousal?: number;
  as_of?: string | null;
}

/** One or two honest lines setting the self-read beside the snapshot. */
export function compareSelfRead(text: string, snapshot: SnapshotMood | null, mind?: Lexicon): string {
  const mine = scoreSelfRead(text, mind);
  const snapV = typeof snapshot?.valence === "number" ? snapshot.valence : null;
  const snapA = typeof snapshot?.arousal === "number" ? snapshot.arousal : null;
  const sign = (v: number) => `${v >= 0 ? "+" : ""}${v}`;

  const negated = negatedPhraseCount(text);
  const setAside = negated ? SELFREAD_SET_ASIDE(negated, negated > 1 ? "s" : "") : "";
  if (!mine) {
    return SELFREAD_NO_WORDS(setAside);
  }
  const yours = SELFREAD_YOURS(mine.texture, sign(mine.valence), mine.arousal, mine.matched, mine.signals);
  if (snapV === null || snapA === null) return SELFREAD_BESIDE_NONE(yours, setAside);
  const dv = Math.abs(mine.valence - snapV);
  const da = Math.abs(mine.arousal - snapA);
  const verdict =
    dv < 0.25 && da < 0.2 ? SELFREAD_CLOSE : dv >= 0.5 || (mine.valence >= 0) !== (snapV >= 0) ? SELFREAD_APART : SELFREAD_NEAR;
  return SELFREAD_VERDICT(verdict, yours[0].toUpperCase(), yours.slice(1), sign(snapV), snapA, setAside);
}

/**
 * Store the self-read with the snapshot it met, and return its id (the
 * landing points at it). A failed store is logged and returns null.
 */
export async function recordSelfRead(env: Env, text: string, snapshot: SnapshotMood | null, mind?: Lexicon): Promise<number | null> {
  const mine = scoreSelfRead(text, mind);
  try {
    const r = await dbOf(env).one<{ id: number }>(`INSERT INTO self_reads (content, read_valence, read_arousal, snapshot_dominant, snapshot_valence, snapshot_arousal, snapshot_as_of)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [text,
        mine?.valence ?? null,
        mine?.arousal ?? null,
        // The mood the snapshot named, never "insufficient data" (issue #16).
        moodWord(snapshot),
        typeof snapshot?.valence === "number" ? snapshot.valence : null,
        typeof snapshot?.arousal === "number" ? snapshot.arousal : null,
        snapshot?.as_of ?? null]);
    return Number(r?.id ?? 0) || null;
  } catch (e) {
    console.error(`[self-read] store failed: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
