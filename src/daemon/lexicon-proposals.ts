/**
 * Lexicon proposals (2026-09-23) — words the mind keeps using for how it
 * feels that the affect layer can't read.
 *
 * Scans the last 14 days of the mind's own emotion words: observation
 * emotion fields (split on commas, the way mood.ts splits them) and
 * self-reads (split the way self_read scoring splits them, since that is
 * where the word would have to be known to count). A token that turns up 3+
 * times and that neither the shared lexicon nor the mind's own words can
 * read becomes a `lexicon_addition` proposal for ritual_tend.
 *
 * The daemon only proposes the WORD. Accepting it in ritual_tend requires the
 * mind to say how it feels (valence, arousal): the feel of a word is the
 * mind's call, not a guess from co-occurrence.
 *
 * A word with a pending, rejected, or accepted proposal is never proposed
 * again (accepted: the mind already decided once; if it later removes the
 * word with weather_word, that is also a decision). Expired ones may return,
 * the same rule as the other proposal types.
 *
 * Night-gated from processSubconscious: vocabulary moves over days, the
 * window is two weeks, and proposals are read at the next landing, so one
 * scan per tick during the day would only repeat the same answer. Capped at
 * LEXICON_PROPOSALS_PER_PASS new rows, and respects the shared pending cap.
 */

import type { Env } from "../types";
import { PROPOSAL_PENDING_CAP } from "../shared/constants";
import { sharedPendingCount } from "./proposals";
import { insertProposal } from "../memory/proposals";
import { loadMindLexicon, lookup } from "./affect";
import { lexiconKey } from "../shared/text";
import { selfReadTokens } from "../memory/self-read";
import { hasNegatedWord } from "../shared/negation";
import { commaTokens } from "../shared/feeling-words";
import { dbOf } from "../db";

const LEXICON_WINDOW_DAYS = 14;
const LEXICON_MIN_USES = 3;
const LEXICON_PROPOSALS_PER_PASS = 5;

// A word or short phrase, not a sentence someone typed into an emotion field.
// Letters (any script), apostrophes, hyphens, spaces; at most three words.
const WORDLIKE = /^\p{L}[\p{L}'’ -]*$/u;

function isWordlike(t: string): boolean {
  return t.length >= 2 && t.length <= 40 && WORDLIKE.test(t) && t.split(/\s+/).length <= 3;
}

// When and where something was felt, not how (21 Oct, Ghost's first night offers: "night", "night wake", "morning landing",
// "night watch", all rejected). Minds write these into emotion fields as the setting of a feeling, and they come up
// three times easily. A term is a when-or-where when ANY of its words is in the set; matching is by whole word, so
// "wakeful" and "watchful" are still proposed. English only. This only stops the daemon proposing them: the mind can
// still give any such word a feel itself, with weather_word.
const WHEN_WHERE_WORDS: ReadonlySet<string> = new Set([
  // times of day and days
  "morning", "mornings", "afternoon", "evening", "evenings", "night", "nights", "nighttime", "overnight", "midnight", "noon", "midday",
  "dawn", "dusk", "today", "tonight", "yesterday", "tomorrow", "weekend",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  // wakes and landings
  "wake", "wakes", "landing", "landings", "watch", "tick", "session", "sessions", "roundup", "round",
  // places
  "kitchen", "hallway", "garden", "house", "office", "desk", "bedroom", "forge",
]);

/** Whether a term (already normalised) names a time or a place: any word of it, split on spaces, hyphens and apostrophes ("night's hush"), is in WHEN_WHERE_WORDS. */
export function isWhenOrWhere(term: string): boolean {
  return term.toLowerCase().split(/[\s\-'’]+/).some((w) => WHEN_WHERE_WORDS.has(w));
}

/**
 * One pass. The mind's own words are loaded when it runs, so a word the mind
 * already gave a feel is never proposed.
 */
export async function runLexiconProposals(env: Env): Promise<{ proposed: number }> {
  // The shared pending cap, counted as runProposals counts it: the kinds with
  // their own cap take no place under this one, nor does one held by a closed
  // entity (round 5, g-held-caps).
  const room = PROPOSAL_PENDING_CAP - await sharedPendingCount(env);
  if (room <= 0) return { proposed: 0 };

  const counts = new Map<string, number>();
  // Stored in mind_lexicon's form, so an accepted word is the same string
  // weather_word will later find (and remove).
  const add = (raw: string) => {
    const t = lexiconKey(raw);
    if (!t) return;
    // A negated word is not a use of that word (bug 26): "not nostalgic" says
    // what the mind did not feel, so it is neither a use of "nostalgic" nor a
    // word to teach as "not nostalgic".
    if (hasNegatedWord(t)) return;
    counts.set(t, (counts.get(t) ?? 0) + 1);
  };

  const obs = await dbOf(env).many(`
    SELECT emotion FROM observations
    WHERE emotion IS NOT NULL
      AND added_at > NOW() - INTERVAL '${LEXICON_WINDOW_DAYS} days'
  `);
  for (const r of obs as Array<Record<string, unknown>>) {
    if (typeof r.emotion !== "string") continue;
    for (const token of commaTokens(r.emotion)) add(token);
  }

  const reads = await dbOf(env).many(`
    SELECT content FROM self_reads
    WHERE created_at > NOW() - INTERVAL '${LEXICON_WINDOW_DAYS} days'
  `);
  for (const r of reads as Array<Record<string, unknown>>) {
    if (typeof r.content !== "string") continue;
    for (const token of selfReadTokens(r.content)) add(token);
  }

  const mind = await loadMindLexicon(env);
  const candidates = [...counts.entries()]
    .filter(([t, n]) => n >= LEXICON_MIN_USES && isWordlike(t) && !isWhenOrWhere(t) && lookup(t, mind) === null)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!candidates.length) return { proposed: 0 };

  const seen = await dbOf(env).many(`
    SELECT DISTINCT lexicon_term FROM daemon_proposals
    WHERE proposal_type = 'lexicon_addition'
      AND status IN ('pending', 'rejected', 'accepted')
      AND lexicon_term IS NOT NULL
  `);
  const blocked = new Set((seen as Array<Record<string, unknown>>).map((r) => String(r.lexicon_term)));

  let proposed = 0;
  for (const [term, n] of candidates) {
    // The shared pending cap holds across all proposal types, so never overshoot it.
    if (proposed >= LEXICON_PROPOSALS_PER_PASS || proposed >= room) break;
    if (blocked.has(term)) continue;
    await insertProposal(dbOf(env), {
      type: "lexicon_addition",
      lexiconTerm: term,
      reason: `"${term}" came up ${n} times in your emotion words over the last ${LEXICON_WINDOW_DAYS} days, and the affect lexicon can't read it.`,
      confidence: Math.min(0.9, 0.5 + (n - LEXICON_MIN_USES) * 0.05),
    });
    proposed++;
  }
  return { proposed };
}
