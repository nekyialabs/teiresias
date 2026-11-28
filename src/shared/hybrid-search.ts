/**
 * Rank fusion for hybrid search: the vector ranking (what a query means) and
 * the lexical ranking (what it says — exact names, rare words) become one
 * candidate list with one relevance number each.
 *
 * Order: Reciprocal Rank Fusion. Cosine and ts_rank_cd live on unrelated
 * scales, so only ranks are combined: score = Σ 1/(k + rank) over the lists
 * a candidate appears in.
 *
 * Scale: the composite scorer (mind_search) was tuned on cosine similarity —
 * alpha weighs it against recency, importance and access. Raw RRF numbers
 * (~0.016–0.033) would silently change that balance, so RRF decides only the
 * ORDER of the fused list; each candidate keeps its OWN cosine as its score.
 * (Until 11 Oct 2026 the fused order was laid onto the sorted cosines — the
 * i-th fused candidate got the i-th highest cosine of the list — so a word
 * match promoted by RRF showed, and was composited on, some other memory's
 * similarity. It is now its own.) A word match that arrives with a cosine
 * (the lexical half computed it from the stored vector) carries that; one
 * without (another model's vector, or no query embedding) sits at the floor
 * of the vector scale for ordering and is marked wordMatch, so a reader says
 * "word match" instead of printing a similarity it does not have. With no
 * lexical hits the fused order is the vector order and nothing is marked, so
 * search ranks exactly as it did before fusion.
 */

import type { LexicalMatch, VectorMatch } from "../vectors";
import { SEARCH_RRF_K } from "./constants";
import { WORD_MATCH_LABEL } from "../voice/memory";

/** A relevance as readers print it: "62.5%" (digits after the point), or WORD_MATCH_LABEL for a word match with no cosine. */
export function scoreText(score: number, wordMatch: boolean | undefined, digits = 1): string {
  return wordMatch ? WORD_MATCH_LABEL : `${(clampShare(score) * 100).toFixed(digits)}%`;
}

/**
 * A score said as a percentage stays within 0 to 100. The composite (search.ts compositeScore) can pass 1 when a fresh, heavy,
 * much-used memory is also named and matches the mood (about 1.27 on 300m); the order is still the score's, only the words are held.
 */
export function clampShare(score: number): number {
  return Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
}

export function fuseRankings(
  vector: VectorMatch[],
  lexical: LexicalMatch[],
  k: number = SEARCH_RRF_K,
): VectorMatch[] {
  // Nothing to fuse: the vector list as it came, scores untouched.
  if (!lexical.length) return vector.map((m) => ({ ...m }));

  const byId = new Map<string, { match: VectorMatch; rrf: number; cosine: number }>();
  vector.forEach((m, i) => {
    byId.set(m.id, { match: { ...m }, rrf: 1 / (k + i + 1), cosine: m.score });
  });
  // A lexical-only hit without a similarity (caller passed no embedding, or
  // its vector is of another model) sits at the floor of the vector scale for
  // ordering and is marked, rather than inventing a cosine.
  const floor = vector.length ? Math.min(...vector.map((m) => m.score)) : 0;
  // Word matches that tie on score share the rank of the first of them. The word lane breaks such a tie by recency so
  // its list is stable, but that is an ordering for display, not evidence that the newer one answers better; counted as
  // separate ranks it would outvote the vector lane's judgement of which of the equally-worded memories is closer.
  let tiedAt = 0;
  lexical.forEach((m, j) => {
    if (j > 0 && m.score !== lexical[j - 1]!.score) tiedAt = j;
    const i = tiedAt;
    const seen = byId.get(m.id);
    if (seen) {
      seen.rrf += 1 / (k + i + 1);
      seen.match.foundByWords = true;
    } else {
      byId.set(m.id, {
        match: m.similarity === undefined
          ? { id: m.id, score: floor, metadata: m.metadata, wordMatch: true, foundByWords: true }
          : { id: m.id, score: m.similarity, metadata: m.metadata, foundByWords: true },
        rrf: 1 / (k + i + 1),
        cosine: m.similarity ?? floor,
      });
    }
  });

  // Ties (rank 1 in one list vs rank 1 in the other) go to the nearer
  // vector, then to the id, so the order is deterministic.
  return [...byId.values()]
    .sort((a, b) => b.rrf - a.rrf || b.cosine - a.cosine || a.match.id.localeCompare(b.match.id))
    .map((c) => c.match);
}

/**
 * The n memories to show, from candidates in fused order, ranked by `key`
 * (the composite) with ties kept in fused order.
 *
 * Names keep their seat. The composite rewards a memory's own cosine, so
 * once each candidate shows its own (above), an exact name or a rare word
 * whose vector is nowhere near the query would be outranked by n nearer
 * memories and never shown, which is what the lexical half is for. So a
 * candidate the words found and that fused ranking placed in the first n is
 * shown: it takes the place of the lowest-ranked candidate that is not a
 * seated word hit. At most ceil(n/3) are seated, the first in fused order:
 * a lexical rank 1 weighs like a vector rank 1 in the fusion, so without a
 * cap two weak word hits could displace strong semantic ones. The shown
 * list is still in composite order, and a search with no word hits is the
 * plain top n of the composite, as before.
 */
export function pickShown<T extends { foundByWords?: true }>(inFusedOrder: T[], n: number, key: (c: T) => number): T[] {
  const ranked = inFusedOrder
    .map((c, i) => ({ c, i }))
    .sort((a, b) => key(b.c) - key(a.c) || a.i - b.i);
  const top = ranked.slice(0, n);
  const seated = new Set(inFusedOrder.slice(0, n).filter((c) => c.foundByWords).slice(0, Math.ceil(n / 3)));
  const out = new Set(top.map((x) => x.c));
  const missing = [...seated].filter((c) => !out.has(c));
  if (!missing.length) return top.map((x) => x.c);
  // Make room from the bottom: those the words did not find first.
  let room = missing.length;
  const kept = [...top];
  for (let j = kept.length - 1; j >= 0 && room > 0; j--) {
    if (!seated.has(kept[j].c)) { kept.splice(j, 1); room--; }
  }
  const have = new Set(kept.map((x) => x.c));
  const chosen = [...kept, ...ranked.filter((x) => seated.has(x.c) && !have.has(x.c))].slice(0, n);
  return chosen.sort((a, b) => key(b.c) - key(a.c) || a.i - b.i).map((x) => x.c);
}
