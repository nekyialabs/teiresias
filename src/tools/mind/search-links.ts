/**
 * What links add to mind_search (links round 6). Only for a mind with the `links` switch on: with it off, search.ts never calls this
 * and its answer is what it was, byte for byte. Read-only; nothing here writes.
 *
 *   The link term   A result that stands linked (a confirmed link, by its strength) to another of the strongest results, or that is kept
 *                   as about a thing the query names (an about row, by its weight), rises a little in the composite. Small and bounded
 *                   (SEARCH_LINK_RANK, DRAFT): cosine and words stay the main ranker. Links of kind overturned and changed_mind do not
 *                   count, since they say one memory replaced another, and a replaced memory must not rise for being near its replacement.
 *
 *   A named thing   A query that names a thing the mind keeps (the name scanner, with the mind's allow list: the same one the night's name
 *                   pass and the cue read) shows the memories kept as about that thing, strongest first, in a section of its own
 *                   (namedThingsOf, aboutNamedSection). Its own section rather than merged into Memories by score: the memories about a
 *                   thing are of every kind (lessons, wants, events ...) and have no cosine in this search, so a merge would need a score
 *                   made up for the purpose, and the section keeps the ranked list the ranking of cosine and words made. What the
 *                   Memories already show is not shown twice.
 *
 *   The person rule A person (a person, a peer AI or the mind itself) named in a query pulls nothing and lifts nothing: a person alone
 *                   cannot rank a row, and bond_enter is where a person's memories are read. The mind's own self is skipped by the
 *                   scanner anyway.
 */

import type { Env } from "../../types";
import { Memo } from "../../shared/memo";
import { SEARCH_ABOUT_NAMED, SEARCH_LINK_RANK } from "../../shared/constants";
import { buildNameScanner, type NameScanner } from "../../memory/name-scan";
import { loadScanThings } from "../../memory/name-links";
import { readAboutToThings, readLinkEdges, readStandingAboutOf, type AboutEdge, type LinkEdge } from "../../memory/link-read";
import type { Endpoint } from "../../memory/links";
import type { AboutThisRow, Memory } from "../../memory/memory-entities";
import { PERSON_ENTITY_TYPES } from "../graph/look";
import { dbOf } from "../../db";

/** The kinds of link that say one memory replaced another: they never lift a result. */
const REPLACES = ["overturned", "changed_mind"] as const;

const keyOf = (e: { table: string; id: string }): string => `${e.table}:${e.id}`;

// ---------------------------------------------------------------------------
// The scanner, kept a minute per mind
// ---------------------------------------------------------------------------

/** How long a mind's scanner is kept. The names of a mind change slowly, and the entity-names list search keeps lives as long. */
const SCANNER_CACHE_MS = 60 * 1000;
const scanners = new Memo<NameScanner>(SCANNER_CACHE_MS);

/** Forget every kept scanner (tests that change names between searches). */
export function resetSearchScannersForTests(): void {
  scanners.clear();
}

async function scannerOf(env: Env): Promise<NameScanner> {
  return scanners.remember(env.POSTGRES?.connectionString, async () => {
    const { things, allow } = await loadScanThings(dbOf(env));
    return buildNameScanner(things, { allow });
  });
}

// ---------------------------------------------------------------------------
// Named things
// ---------------------------------------------------------------------------

export interface NamedThing {
  id: number;
  name: string;
}

/**
 * The things the query names, in the order it names them, as the name scanner reads them (names and aliases, on word boundaries, the
 * allow list, nothing short, shared or the mind's own self), without any person (the person rule). Empty when it names none or when
 * the read fails (logged: the search goes on without it).
 */
export async function namedThingsOf(env: Env, query: string): Promise<NamedThing[]> {
  try {
    const hit = (await scannerOf(env)).scan(query).things;
    if (!hit.length) return [];
    const ids = hit.map((h) => h.id);
    const rows = await dbOf(env).many<{ id: number; name: string; entity_type: string | null }>(
      `SELECT id, name, entity_type FROM entities WHERE id = ANY($1::int[])`, [ids]);
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    return hit.flatMap((h) => {
      const r = byId.get(h.id);
      return r && !PERSON_ENTITY_TYPES.includes(String(r.entity_type)) ? [{ id: Number(r.id), name: String(r.name) }] : [];
    });
  } catch (e) {
    console.error(`[search] the things the query names were not read: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

export interface AboutNamedSection {
  thing: NamedThing;
  rows: AboutThisRow[];
}

/**
 * For each named thing (up to SEARCH_ABOUT_NAMED.things), the memories kept as about it (role about, standing, live), strongest first,
 * up to SEARCH_ABOUT_NAMED.perThing, leaving out any the search already shows (`shown`, "table:id"). A thing with none is left out.
 * A failed read is logged and shows nothing.
 */
export async function aboutNamedSections(env: Env, named: readonly NamedThing[], shown: ReadonlySet<string>): Promise<AboutNamedSection[]> {
  const out: AboutNamedSection[] = [];
  for (const thing of named.slice(0, SEARCH_ABOUT_NAMED.things)) {
    try {
      // More are read than shown, so what the Memories already hold does not leave the section short.
      const rows = (await readStandingAboutOf(env, thing.id, SEARCH_ABOUT_NAMED.perThing + shown.size, ["about"]))
        .filter((r) => !shown.has(keyOf(r.memory)))
        .slice(0, SEARCH_ABOUT_NAMED.perThing);
      if (rows.length) out.push({ thing, rows });
    } catch (e) {
      console.error(`[search] the memories about ${thing.name} were not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The link term
// ---------------------------------------------------------------------------

export interface RankCandidate {
  end: Endpoint;
  /** Its composite before this term: who the strongest results are is decided on it. */
  base: number;
}

/**
 * The pure part: each candidate's term, from the links among the candidates and the about rows to the named things.
 * `strong` is the SEARCH_LINK_RANK.strongPool best candidates by `base`. A candidate gets perLink for each unit of strength of its
 * strongest link to each other strong candidate (either direction; one neighbour counts once), and perAbout for each unit of weight of an about row to a named thing, the sum
 * never more than the cap. A candidate with neither is not in the map.
 */
export function linkTerms(
  candidates: readonly RankCandidate[], edges: readonly LinkEdge[], abouts: readonly AboutEdge[],
): Map<string, number> {
  const strong = new Set(
    [...candidates].sort((a, b) => b.base - a.base || (keyOf(a.end) < keyOf(b.end) ? -1 : 1))
      .slice(0, SEARCH_LINK_RANK.strongPool).map((c) => keyOf(c.end)),
  );
  const have = new Set(candidates.map((c) => keyOf(c.end)));
  const sum = new Map<string, number>();
  const add = (k: string, v: number) => sum.set(k, (sum.get(k) ?? 0) + v);
  // Each end rises for the link to the other, when the other is one of the strongest results: once per neighbour, by the
  // strongest link between them. Two links between the same two results (continues and resonates) lifted it twice (round 2,
  // fix 20; links #8), where the about rows below already count the stronger row once.
  const strongest = new Map<string, number>();
  const meet = (k: string, other: string, strength: number) => {
    const pair = `${k}>${other}`;
    strongest.set(pair, Math.max(strongest.get(pair) ?? 0, strength));
  };
  for (const l of edges) {
    const a = keyOf(l.from);
    const b = keyOf(l.to);
    if (a === b) continue;
    if (have.has(a) && strong.has(b)) meet(a, b, l.strength);
    if (have.has(b) && strong.has(a)) meet(b, a, l.strength);
  }
  for (const [pair, strength] of strongest) add(pair.slice(0, pair.indexOf(">")), SEARCH_LINK_RANK.perLink * strength);
  // A memory kept as about the same thing twice (two names of it) counts the stronger row once.
  const best = new Map<string, number>();
  for (const r of abouts) {
    const k = keyOf(r.memory);
    if (have.has(k)) best.set(`${k}|${r.entityId}`, Math.max(best.get(`${k}|${r.entityId}`) ?? 0, r.weight));
  }
  for (const [k, w] of best) add(k.slice(0, k.lastIndexOf("|")), SEARCH_LINK_RANK.perAbout * w);
  const out = new Map<string, number>();
  for (const [k, v] of sum) if (v > 0) out.set(k, Math.min(SEARCH_LINK_RANK.cap, v));
  return out;
}

/**
 * The link term of each candidate, by "table:id". Two reads (the standing links among the candidates, and the about rows to the named
 * things), none when there is nothing to read. A failed read is logged and ranks as it would without the term.
 */
export async function linkTermsFor(env: Env, candidates: readonly RankCandidate[], named: readonly NamedThing[]): Promise<Map<string, number>> {
  if (candidates.length < 2 && !named.length) return new Map();
  try {
    const mems: Memory[] = candidates.map((c) => ({ table: c.end.table as Memory["table"], id: c.end.id }));
    const [edges, abouts] = await Promise.all([
      candidates.length > 1 ? readLinkEdges(env, candidates.map((c) => c.end), REPLACES) : Promise.resolve([]),
      named.length ? readAboutToThings(env, mems, named.map((n) => n.id)) : Promise.resolve([]),
    ]);
    return linkTerms(candidates, edges, abouts);
  } catch (e) {
    console.error(`[search] the link term was not read, results ranked without it: ${e instanceof Error ? e.message : e}`);
    return new Map();
  }
}
