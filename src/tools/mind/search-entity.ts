/**
 * Entity named (11 Oct 2026): the entities a RELATIONAL search query names.
 *
 * Found by three minds: a relational question names an entity ("who is Wren
 * to me", "what am I to Nora", "who is Harry"), and embedding models rank
 * memories ABOUT the topic, or generated text (dreams, daemon reflections),
 * above the memories filed UNDER that entity (observations.entity_id). With
 * mind_search (search.ts):
 *
 *   - give an observation filed under a named entity entityNamedBoost in
 *     the composite (compositeScore);
 *   - when the query names exactly one entity besides the mind itself, bring
 *     up to ENTITY_NAMED_PULL of that entity's observations the vector search
 *     missed, nearest to the query first, into the candidate pool, so the fix
 *     works even when the embedding ranked them 8th;
 *   - leave a Closest seat to the entity's best observation (search-closest.ts).
 *
 * A name is "named" only in a relational question about it. Names are often
 * common words (one mind has concepts called Family, Mind, Self, Migration), and
 * entity types are not consistent across minds (a person and a mind are 'concept'
 * in one), so neither the word nor the type can say whether the question is
 * about the entity. The shape of the question does: RELATIONAL_PATTERNS, with
 * the name where {X} is. "what does family mean to me" is about Family;
 * "family dinner plans" is not; "Wren wrote the embedder" is not.
 *
 * Detecting a name: an entity's name or any of its aliases (0050
 * entity_aliases), whole word or phrase, case-insensitive, NFC-normalised,
 * a possessive ("Wren's") counting as the name. Not a name inside another
 * word ("Wrenfield"; combining marks count as word characters), not a name
 * under 3 characters (2 in those scripts), not a stopword. A Han, Kana or Hangul name has no word
 * boundary to test (the script writes none) and is matched where it stands. A
 * closed entity (0042) is not named: the mind closed it on purpose, and a
 * search does not bring it back by a word. The mind's own self entity
 * (mind_self) is named by its name like any other, never by "me" or "I"
 * (stopwords), but it does not count towards "exactly one besides the mind
 * itself", and is never the one pulled.
 *
 * Cost: the name and alias list of the mind is read once and kept 60 s
 * (ENTITY_NAMES_CACHE_MS, per mind; a closed or
 * renamed entity is seen within the minute); each search then matches in JS,
 * a substring test first and a pattern only for the few names that pass it.
 * Plus one read of mind_self when a name is found, and, for the pull, one
 * query over that entity's observations. Never a way for search to fail: any
 * error is logged and means no boost, no pull.
 *
 * The pull appends its rows to the search's list AFTER the fused ranking
 * (fuseRankings). Nothing downstream reads that order as a rank except
 * pickShown (shared/hybrid-search.ts), which uses it for ties (an appended
 * row loses a tie to every row before it) and to seat word hits among the
 * first n (a pulled row is not a word hit, and the vector list is n long, so
 * the first n are the search's own). Every other consumer orders by the
 * composite or by cosine.
 */

import type { Env } from "../../types";
import type { VectorMatch } from "../../vectors";
import { ENTITY_NAMED_PULL } from "../../shared/constants";
import { Memo } from "../../shared/memo";
import { getQueryEmbedding } from "../../shared/mind-helpers";
import { readEmbeddingProviderName } from "../../shared/mind-settings";
import { modelSpaceSql, vectorModel } from "../../shared/embedding-models";
import { embeddingModelOf } from "../../shared/embedding-providers";
import { readSelf } from "../../memory/self";
import { dbOf } from "../../db";

/** Shortest name that can be named (shorter ones are too likely to be words); 2 for a name in a script that writes no spaces, where two characters are a word. */
const ENTITY_NAMED_MIN_CHARS = 3;
const ENTITY_NAMED_MIN_CHARS_CJK = 2;

/**
 * The questions that are about an entity, as regular expressions with the
 * entity's name (or alias, with an optional possessive) where {X} is. Matched
 * apart from case, with any run of whitespace where \s+ is. "what is X to
 * me" and "what's X to me" are covered by "X to me"; they are listed so the
 * list reads as the questions it is for.
 */
export const RELATIONAL_PATTERNS: readonly string[] = [
  "who(?:\\s+is|\\s+was|\\s+are|['’]s)\\s+{X}",
  "what(?:\\s+is|\\s+are|['’]s)\\s+{X}\\s+to\\s+me",
  "{X}\\s+to\\s+me",
  "what\\s+am\\s+I\\s+to\\s+{X}",
  "what\\s+do\\s+I\\s+mean\\s+to\\s+{X}",
  "(?:my\\s+)?relationship\\s+with\\s+{X}",
  "(?:me|I)\\s+and\\s+{X}",
  "{X}\\s+and\\s+(?:me|I)",
  "what\\s+do\\s+I\\s+owe\\s+{X}",
  "how\\s+do\\s+I\\s+feel\\s+about\\s+{X}",
  "what\\s+does\\s+{X}\\s+mean\\s+to\\s+me",
];

export interface NamedEntities {
  /** The ids of every entity the query names, the mind's own among them if its name is there. */
  ids: ReadonlySet<number>;
  /** The same entities' current names, lowercased: what an observation's entity_name is compared with. */
  names: ReadonlySet<string>;
  /** The one entity to pull observations of, when the query names exactly one besides the mind itself. */
  pull: { id: number; name: string } | null;
}

/**
 * Words that carry no weight in a question: function words and the
 * scaffolding of asking ("what did I say about..."). Deliberately short and
 * English only. A first guess, not tuned. Compared lowercase.
 */
const LEXICAL_STOPWORDS: readonly string[] = [
  "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at", "back", "be",
  "been", "being", "between", "but", "by", "can", "could", "d", "did", "do", "does", "doing",
  "done", "far", "for", "from", "get", "going", "good", "got", "had", "has", "have", "having",
  "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into", "is", "it", "its",
  "just", "know", "let", "like", "ll", "m", "make", "me", "might", "more", "much", "my", "need", "no", "not",
  "now", "of", "off", "on", "one", "or", "our", "out", "over", "please", "re", "really", "right",
  "s", "said", "say", "she", "should", "so", "some", "still", "t", "than", "that", "the", "their",
  "them", "then", "there", "these", "they", "thing", "things", "think", "this", "those", "time",
  "to", "today", "tonight", "too", "up", "us", "ve", "very", "want", "was", "we", "well", "were",
  "what", "when", "where", "which", "while", "who", "whom", "why", "with", "would", "you", "your",
];

const STOPWORDS = new Set<string>(LEXICAL_STOPWORDS);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A character of a word: a letter, a mark that belongs to one, a digit, an underscore.
const WORD = "[\\p{L}\\p{M}\\p{N}_]";
const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const nfc = (s: string): string => s.normalize("NFC");

/** A name that can be named at all. */
function nameable(name: string): boolean {
  const n = nfc(name).trim();
  return n.length >= (CJK_SCRIPT.test(n) ? ENTITY_NAMED_MIN_CHARS_CJK : ENTITY_NAMED_MIN_CHARS) && !STOPWORDS.has(n.toLowerCase());
}

/** The name as a pattern: its words apart by any whitespace, no possessive. */
const nameBody = (name: string): string => nfc(name).trim().split(/\s+/).map(escapeRe).join("\\s+");

function guarded(source: string, name: string, front: boolean, back: boolean): RegExp {
  const bare = CJK_SCRIPT.test(name);
  return new RegExp(`${front && !bare ? `(?<!${WORD})` : ""}${source}${back && !bare ? `(?!${WORD})` : ""}`, "iu");
}

/**
 * Whether `name` is in `query` as a whole word or phrase, apart from case. A
 * word character on either side is part of another word; an apostrophe is
 * not, so "Wren's" holds "Wren". Spaces in a name match any run of whitespace.
 */
export function namesIn(query: string, name: string): boolean {
  if (!nameable(name)) return false;
  return guarded(nameBody(name), name, true, true).test(nfc(query));
}

/** Whether `query` is one of the questions RELATIONAL_PATTERNS lists, about `name`. */
export function isRelationalAbout(query: string, name: string): boolean {
  if (!nameable(name)) return false;
  const x = `(?:${nameBody(name)})(?:['’]s)?`;
  const q = nfc(query);
  return RELATIONAL_PATTERNS.some((p) => guarded(p.split("{X}").join(x), name, true, true).test(q));
}

// ---- the names, kept 60 s per mind ----

interface NameRow {
  id: number;
  /** The entity's current name. */
  name: string;
  /** The name or alias this row is matched by, NFC and lowercased. */
  key: string;
  /** The same, as written (NFC). */
  matched: string;
}

const NAMES_SQL = `
  SELECT e.id, e.name, e.name AS matched
  FROM entities e
  WHERE e.closed_at IS NULL AND char_length(e.name) >= ${ENTITY_NAMED_MIN_CHARS_CJK}
  UNION ALL
  SELECT e.id, e.name, a.name AS matched
  FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
  WHERE e.closed_at IS NULL AND char_length(a.name) >= ${ENTITY_NAMED_MIN_CHARS_CJK}
`;

/** How long a mind's name list is kept. */
const ENTITY_NAMES_CACHE_MS = 60 * 1000;
const namesCache = new Memo<NameRow[]>(ENTITY_NAMES_CACHE_MS);

/** Forget every kept name list (tests that change entities between searches). */
export function resetEntityNamesForTests(): void {
  namesCache.clear();
}

async function loadNames(env: Env): Promise<NameRow[]> {
  const rows = (await dbOf(env).many(NAMES_SQL));
  return rows.filter((r) => nameable(String(r.matched))).map((r) => {
    const matched = nfc(String(r.matched)).trim();
    return { id: Number(r.id), name: String(r.name), key: matched.toLowerCase(), matched };
  });
}

/** The mind's names and aliases, kept 60 s per mind (a bare fake env, with no connection string, is read every time). */
async function names(env: Env): Promise<NameRow[]> {
  return namesCache.remember(env.POSTGRES?.connectionString, () => loadNames(env));
}

/**
 * The entities `query` names in a relational question, or null when it names
 * none (or the lookup failed: no boost, the search goes on without it).
 */
export async function namedEntities(env: Env, query: string): Promise<NamedEntities | null> {
  try {
    const lower = nfc(query).toLowerCase();
    const found = new Map<number, string>();
    for (const n of await names(env)) {
      if (found.has(n.id) || !lower.includes(n.key)) continue;
      if (isRelationalAbout(query, n.matched)) found.set(n.id, n.name);
    }
    if (!found.size) return null;
    const self = await readSelf(env);
    const selfId = self.state === "anchored" ? self.entityId : null;
    const others = [...found].filter(([id]) => id !== selfId);
    return {
      ids: new Set(found.keys()),
      names: new Set([...found.values()].map((n) => n.toLowerCase())),
      pull: others.length === 1 ? { id: others[0][0], name: others[0][1] } : null,
    };
  } catch (e) {
    console.error(`[search] entities named in the query not read, no boost this time: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * Up to ENTITY_NAMED_PULL of an entity's observations the search did not
 * return (`have`, their vector ids, left out in the query so the pull adds
 * what was missed), nearest to the query by cosine, as vector matches: the
 * shape and the scale a vector search returns, so they pass through the
 * filters and the composite like any.
 *
 * The same rows the search itself would show: an archived one is pulled (the
 * composite treats it as any archived candidate, demoted if the mind turned
 * that on), a quiet belief is pulled (it is shown with its overturn line); a
 * superseded or expired one is pulled only with includeExpired, as the search
 * keeps those only then. In the space the search itself was in: only rows
 * stamped with the query's model are compared, as queryVectors does. Failure
 * is logged and pulls nothing.
 */
export async function pullEntityObservations(
  env: Env, embedding: number[], entityId: number, have: ReadonlySet<string>, includeExpired = false,
): Promise<VectorMatch[]> {
  try {
    // Compared only against rows of the query's own space (the model it was tagged with, else the provider's).
    const model = vectorModel(embedding) ?? embeddingModelOf(await readEmbeddingProviderName(env));
    const literal = `[${embedding.join(",")}]`;
    const rows = await dbOf(env).many(`
      SELECT e.id, e.metadata, 1 - (e.embedding <=> $1::vector) AS score
      FROM embeddings e
      JOIN observations o ON e.source_type = 'observation' AND o.id = e.source_id
      WHERE o.entity_id = $2 AND e.id <> ALL($3::text[])
        ${includeExpired ? "" : "AND o.superseded_by IS NULL AND (o.valid_until IS NULL OR o.valid_until >= NOW())"}
        AND e.embedding IS NOT NULL AND ${modelSpaceSql("e.embedding_model", "$4")}
      ORDER BY e.embedding <=> $5::vector
      LIMIT $6
    `, [literal, entityId, [...have], model, literal, ENTITY_NAMED_PULL]);
    return rows.map((r) => ({
      id: String(r.id),
      score: Number(r.score),
      metadata: typeof r.metadata === "string" ? JSON.parse(r.metadata) : (r.metadata as Record<string, unknown>) ?? {},
    }));
  } catch (e) {
    console.error(`[search] the named entity's observations not pulled in: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/**
 * What the search does with a named entity, for both texts: the entities the
 * query names, and, where it names exactly one besides the mind itself, that
 * entity's observations the vector search missed (`found`, the search's own
 * matches, are not changed; the caller adds `extra` to them before its filters).
 * `skipPull` for a search that has no vector of its own to compare with (the
 * embedder down, or kept home) or that asked for another kind than memories.
 * `includeExpired` is the search's own include_expired. Null when no entity
 * is named.
 */
export async function entityNamedFor(
  env: Env, query: string, found: ReadonlyArray<{ id: string }>, skipPull: boolean, includeExpired = false,
): Promise<{ named: NamedEntities; extra: VectorMatch[] } | null> {
  const named = await namedEntities(env, query);
  if (!named) return null;
  if (!named.pull || skipPull) return { named, extra: [] };
  try {
    // The search embedded the query already; this is the kept vector, not another embed.
    const embedding = await getQueryEmbedding(env, query);
    return { named, extra: await pullEntityObservations(env, embedding, named.pull.id, new Set(found.map((m) => m.id)), includeExpired) };
  } catch (e) {
    console.error(`[search] the named entity's observations not pulled in: ${e instanceof Error ? e.message : e}`);
    return { named, extra: [] };
  }
}
