/**
 * What the readers ask of links and about rows (links round 6). Read-only: nothing here writes, and nothing here checks the `links`
 * switch: the reader that calls it does, so a mind with links off never reaches it.
 *
 * Only what stands is read. A link counts when it is confirmed and not a shadow row (a link the mind wrote, accepted in tend, or
 * that stands with the mind's word); an about row counts when it is confirmed (the mind's own, or one that stands, the name pass's).
 * A proposal waiting for an answer, a declined row and a retracted link are never read here.
 *
 *   readLinkEdges          the links between memories: for the link term of mind_search's ranking
 *   readAboutToThings      which of some memories are about which of some things, and how strongly
 *   readStandingAboutOf    the memories that stand as about one thing, live ones only, strongest first
 *   liveEndpoints          which endpoints are live (a lesson kept, a want not archived ...), for a block that shows other kinds
 *   readStructureOfEvent   the parts of a happening (part_of links to it) and the larger memory it is part of
 */

import type { Env } from "../types";
import { dbOf, param } from "../db";
import { readWords, type Endpoint, type FromTable } from "./links";
import { aboutKindLabel, aboutKindSpec, aboutTableOf, type AboutRole, type AboutTable, type AboutThisRow, type Memory } from "./memory-entities";

/** A standing link between two memories, with the strength it has now. */
export interface LinkEdge {
  from: Endpoint;
  to: Endpoint;
  kind: string | null;
  strength: number;
}

const keyOf = (e: { table: string; id: string }): string => `${e.table}:${e.id}`;

/** The most links one read returns: a search reads the links among the dozens of results it holds, never a mind's whole table. */
const EDGES_MAX = 2000;

/**
 * The standing links from or to any of `ends`, minus the kinds in `leaveOut`. Both ends can be anything; the caller picks the ones it
 * wants. Never a shadow row, never a proposal, never a declined or retracted link.
 */
export async function readLinkEdges(env: Env, ends: Endpoint[], leaveOut: readonly string[] = []): Promise<LinkEdge[]> {
  if (!ends.length) return [];
  const binds: unknown[] = [];
  const clauses: string[] = [];
  for (const table of new Set(ends.map((e) => e.table))) {
    const ids = [...new Set(ends.filter((e) => e.table === table).map((e) => e.id))];
    // The ids are bound twice, once for each end of the link.
    clauses.push(`(from_table = ${param(binds, table)} AND from_id = ANY(${param(binds, ids)}::text[]))`);
    clauses.push(`(to_table = ${param(binds, table)} AND to_id = ANY(${param(binds, ids)}::text[]))`);
  }
  const out = leaveOut.length ? `AND (kind IS NULL OR kind <> ALL(${param(binds, [...leaveOut])}::text[]))` : "";
  const rows = await dbOf(env).many<{ from_table: string; from_id: string; to_table: string; to_id: string; kind: string | null; strength: number }>(`
    SELECT from_table, from_id, to_table, to_id, kind, strength
    FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow AND (${clauses.join(" OR ")}) ${out}
    ORDER BY strength DESC, id DESC
    LIMIT ${EDGES_MAX}
  `, binds);
  return rows.map((r) => ({
    from: { table: r.from_table as FromTable, id: String(r.from_id) },
    to: { table: r.to_table as FromTable, id: String(r.to_id) },
    kind: r.kind ?? null,
    strength: Number(r.strength),
  }));
}

/** A standing about row of a memory, by the thing and the weight. */
export interface AboutEdge {
  memory: Memory;
  entityId: number;
  weight: number;
}

/**
 * Of these memories, the confirmed about rows (role about, not mentions) that name one of these things. A mention is not read: it says
 * a name is in the words, not that the memory is about the thing.
 */
export async function readAboutToThings(env: Env, mems: Memory[], entityIds: number[]): Promise<AboutEdge[]> {
  if (!mems.length || !entityIds.length) return [];
  const rows = await dbOf(env).many<{ mem_table: string; mem_id: string; entity_id: number; weight: number }>(`
    SELECT mem_table, mem_id, entity_id, weight FROM memory_entities
    WHERE entity_id = ANY($1::int[]) AND status = 'confirmed' AND role = 'about'
      AND (mem_table || ':' || mem_id) = ANY($2::text[])
  `, [entityIds, mems.map((m) => `${m.table}:${m.id}`)]);
  return rows.map((r) => ({ memory: { table: r.mem_table as AboutTable, id: String(r.mem_id) }, entityId: Number(r.entity_id), weight: Number(r.weight) }));
}

/** The most rows of one thing's about rows read before the live test (as readAboutThis reads). */
const ABOUT_READ = 300;

/**
 * The live memories that stand as about one thing (confirmed rows of the given roles), strongest first, the newest first among equal
 * weights, `limit` of them. The thing's own observations are left out (its page, and the search's pull of a named thing, list those).
 * The live tests are "About this:"'s (aboutKindSpec). Declined rows and offers waiting for an answer are never read.
 */
export async function readStandingAboutOf(
  env: Env, entityId: number, limit: number, roles: readonly AboutRole[] = ["about"],
): Promise<AboutThisRow[]> {
  const links = await dbOf(env).many<{ mem_table: string; mem_id: string; role: string; weight: number; known_as: string }>(`
    SELECT mem_table, mem_id, role, weight, known_as FROM memory_entities
    WHERE entity_id = $1 AND status = 'confirmed' AND role = ANY($2::text[])
    ORDER BY weight DESC, (role = 'about') DESC, created_at DESC, id DESC
    LIMIT ${ABOUT_READ}
  `, [entityId, [...roles]]);
  if (!links.length) return [];
  const live = new Map<string, string>();
  for (const table of new Set(links.map((l) => l.mem_table))) {
    if (!isAboutTable(table)) continue;
    const kind = aboutKindSpec(table);
    const ids = links.filter((l) => l.mem_table === table).map((l) => l.mem_id).filter((i) => !kind.numeric || /^\d{1,15}$/.test(i));
    if (!ids.length) continue;
    const own = table === "observations" ? ` AND entity_id <> ${Number(entityId)}` : "";
    try {
      const found = await dbOf(env).many<{ id: number | string; words: string }>(
        `SELECT id, ${kind.words} AS words FROM ${table} WHERE id = ANY($1::${kind.numeric ? "bigint" : "text"}[]) AND (${kind.live})${own}`, [ids]);
      for (const f of found) live.set(`${table}:${f.id}`, String(f.words ?? ""));
    } catch (e) {
      console.error(`[links] ${table} not read for the memories about a thing: ${e instanceof Error ? e.message : e}`);
    }
  }
  const out: AboutThisRow[] = [];
  for (const l of links) {
    const words = live.get(`${l.mem_table}:${l.mem_id}`);
    if (words === undefined) continue;
    const memory: Memory = { table: l.mem_table as AboutTable, id: l.mem_id };
    out.push({ memory, label: aboutLabel(memory.table), role: l.role as AboutRole, weight: Number(l.weight), derived: l.known_as === "derived", words });
    if (out.length >= limit) break;
  }
  return out;
}

const aboutLabel = aboutKindLabel;
const isAboutTable = (t: string): t is AboutTable => aboutTableOf(t) === t;

/**
 * Which of these endpoints are live, by "table:id": a lesson that is kept, a want not archived, a thread not merged and so on, by
 * "About this:"'s tests. A table it does not know is left out. An observation is tested too (not archived, not superseded, not past its time), so a
 * caller that treats retired observations another way leaves them out of `ends`.
 */
export async function liveEndpoints(env: Env, ends: Endpoint[]): Promise<Set<string>> {
  const live = new Set<string>();
  for (const table of new Set(ends.map((e) => e.table))) {
    if (!isAboutTable(table)) continue;
    const kind = aboutKindSpec(table);
    const ids = [...new Set(ends.filter((e) => e.table === table).map((e) => e.id))].filter((i) => !kind.numeric || /^\d{1,15}$/.test(i));
    if (!ids.length) continue;
    try {
      const found = await dbOf(env).many<{ id: number | string }>(
        `SELECT id FROM ${table} WHERE id = ANY($1::${kind.numeric ? "bigint" : "text"}[]) AND (${kind.live})`, [ids]);
      for (const f of found) live.add(`${table}:${f.id}`);
    } catch (e) {
      console.error(`[links] ${table} not tested for liveness: ${e instanceof Error ? e.message : e}`);
    }
  }
  return live;
}

/** A part of a happening, or the larger memory it is part of, with its words. */
export interface StructureEnd {
  end: Endpoint;
  words: string;
  strength: number;
}

/**
 * The parts of a happening (memories kept `part_of` it) and the larger memory it is itself part of, from standing links only, the
 * strongest first and the newest first among equals. A memory that is gone is left out. Parts are counted in all: `parts` holds every
 * one read (to EDGES_MAX), and the caller caps what it shows.
 */
export async function readStructureOfEvent(env: Env, eventId: number): Promise<{ parts: StructureEnd[]; whole: StructureEnd[] }> {
  const id = String(eventId);
  const rows = await dbOf(env).many<{ from_table: string; from_id: string; to_table: string; to_id: string; strength: number }>(`
    SELECT from_table, from_id, to_table, to_id, strength FROM memory_links
    WHERE kind = 'part_of' AND status = 'confirmed' AND NOT shadow
      AND ((to_table = 'events' AND to_id = $1) OR (from_table = 'events' AND from_id = $1))
    ORDER BY strength DESC, created_at DESC, id DESC
    LIMIT ${EDGES_MAX}
  `, [id]);
  const parts: Endpoint[] = [];
  const whole: Endpoint[] = [];
  const strength = new Map<string, number>();
  for (const r of rows) {
    if (r.to_table === "events" && String(r.to_id) === id) {
      const e: Endpoint = { table: r.from_table as FromTable, id: String(r.from_id) };
      parts.push(e);
      strength.set(keyOf(e), Number(r.strength));
    } else {
      const e: Endpoint = { table: r.to_table as FromTable, id: String(r.to_id) };
      whole.push(e);
      strength.set(keyOf(e), Number(r.strength));
    }
  }
  const words = await readWords(env, [...parts, ...whole]);
  const live = await liveEndpoints(env, [...parts, ...whole]);
  const shape = (ends: Endpoint[]): StructureEnd[] => ends
    .filter((e) => words.has(keyOf(e)) && live.has(keyOf(e)))
    .map((e) => ({ end: e, words: words.get(keyOf(e)) ?? "", strength: strength.get(keyOf(e)) ?? 1 }));
  return { parts: shape(parts), whole: shape(whole) };
}
