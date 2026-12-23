/**
 * What mind_search adds around its results (sleep wave, docs/sleep/build-plan.md P3):
 * the lesson line and the Connected block.
 *
 * One entry point, searchExtras, called once (search.ts)
 * with the memories the call showed. Both texts hand it the same kind of list, so
 * both give the same extras.
 *
 *   - Connected: up
 *     to CONNECTED_MAX links from the memories shown, never searched for. Only
 *     confirmed, non-shadow rows (links the mind wrote, accepted in tend, or
 *     confirmed: never an unanswered daemon offer, never a shadow row), either
 *     direction, the other end not already shown and not derived. Ordered by
 *     strength then newest; a link that has faded (strength < 1) is tagged and
 *     may lose its place to the cap, but no floor hides it. No model, no embed.
 *     Showing a link follows it: the ids shown go to touchLinks (restores
 *     strength, below).
 *     Links round 6, with the `links` switch on (`links` in searchExtras): the memory found may be of
 *     any kind and is shown only while live, part_of is said in words, and after the linked memories
 *     come the things a shown memory is kept as about (CONNECTED_ABOUT_MAX). Off: as above.
 *   - Lesson line (with the lessons switch on): the kept lessons whose cue
 *     sounds like the query, at most LESSON_SHOWN_MAX and only above the bar of
 *     the space the query was in. Kept lessons only, so nothing proposed or
 *     retired is ever shown. Showing is a weak use (noteLessonsShown).
 *
 * A failure in either part
 * (a failed read, the embedder down) leaves that part out and never
 * breaks the search.
 */

import { touchLinks } from "../../memory/link-fade";
import type { Env } from "../../types";
import { isSelf, readWords, Endpoint } from "../../memory/links";
import { liveEndpoints } from "../../memory/link-read";
import { readAboutOfMany, type Memory } from "../../memory/memory-entities";
import { readKeptLessonsByIds, noteLessonsShown, effectiveStrength, lessonRankFactor, type LessonRow } from "../../memory/lessons";
import { searchVectors } from "../../shared/mind-helpers";
import { readMindFlag } from "../../shared/mind-settings";
import { thresholdsForResult } from "../../shared/thresholds";
import { CONNECTED_MAX, CONNECTED_ABOUT_MAX, LESSON_SHOWN_MAX } from "../../shared/constants";
import { formatCalendarDay, houseDay } from "../../shared/time";
import {
  CONNECTED_YOU_LINKED, CONNECTED_YOU_ACCEPTED, CONNECTED_FADED, SEARCH_CONNECTED_BLOCK, SEARCH_CONNECTED_LINKED_WITH,
  SEARCH_CONNECTED_KIND_BEFORE, SEARCH_CONNECTED_KIND_AFTER, SEARCH_CONNECTED_LINE, SEARCH_CONNECTED_REPLACED, SEARCH_LESSON_HELPED,
  SEARCH_LESSON_LINE, SEARCH_CONNECTED_PART_OF, SEARCH_CONNECTED_PART_OF_AFTER, SEARCH_CONNECTED_ABOUT_LINE, SEARCH_TAG_ARCHIVED,
} from "../../voice/memory";
import { oneLine } from "../../shared/text";
import { endpointName, kindSaid } from "../../voice/links";
import { dbOf, marks, param } from "../../db";

/** The memories at the head of the results that Connected looks around. */
const CONNECTED_SHOWN_MAX = 8;
/** How many linked rows are read before the exclusions, so the cap can still be filled. */
const CONNECTED_READ = 40;
/** The one-line preview of a connected memory, as Closest keeps it. */
const CONNECTED_PREVIEW = 160;

/**
 * Touching links: what following one does (P2's touchLinks, src/memory/link-fade.ts:
 * restores strength to 1 and stamps last_followed_at). Injected so this file
 * does not need P2's file to exist; the default does nothing.
 * INTEGRATION: when P2 merges, make the default
 *   import { touchLinks } from "../memory/link-fade";   ->   touchLinks: touchLinks
 * in `deps` below (one line). Nothing else here changes.
 */
export type TouchLinks = (env: Env, ids: number[]) => Promise<void>;

interface Deps {
  touchLinks: TouchLinks;
  readKeptLessonsByIds: (env: Env, ids: number[]) => Promise<LessonRow[]>;
  noteLessonsShown: (env: Env, ids: number[], now?: Date) => Promise<void>;
  effectiveStrength: (row: LessonRow, now: Date) => number;
}

const deps: Deps = {
  // Following a link restores it (P2, src/memory/link-fade.ts); wired at integration.
  touchLinks: async (env, ids) => { await touchLinks(env, ids); },
  readKeptLessonsByIds,
  noteLessonsShown,
  effectiveStrength,
};

/** Replace some of what this file calls (tests; the integrator's touchLinks). Returns the undo. */
export function configureSearchExtras(over: Partial<Deps>): () => void {
  const before = { ...deps };
  Object.assign(deps, over);
  return () => Object.assign(deps, before);
}

/**
 * The first CONNECTED_SHOWN_MAX lived memories among what a call showed, as link endpoints,
 * in the order shown: observations (a vector id obs-<entity>-<id>) and journals (journal-<id>).
 * Dreams and derived rows are not memories a link can name, and are left out.
 */
export function shownEndpoints(shown: ReadonlyArray<{ id: string; kind: string; derived?: boolean }>): Endpoint[] {
  const out: Endpoint[] = [];
  for (const m of shown) {
    if (out.length >= CONNECTED_SHOWN_MAX) break;
    if (m.derived) continue;
    const parts = m.id.split("-");
    if (m.kind === "observation" && m.id.startsWith("obs-") && /^\d+$/.test(parts[2] ?? "")) out.push({ table: "observations", id: String(Number(parts[2])) });
    else if (m.kind === "journal" && /^\d+$/.test(parts[1] ?? "")) out.push({ table: "journals", id: String(Number(parts[1])) });
  }
  return out;
}

export async function searchExtras(
  env: Env,
  i: {
    query: string;
    shown: Endpoint[];
    /**
     * True when no filter that cuts the pool is on (entity, source, weight, keyword, date,
     * how_known: search.ts passes `!closestOnlyMemories`). With any of them
     * on, nothing is shown, as Closest's pool is limited then.
     */
    onlyMemories: boolean;
    /** The embedder was down: the lesson line, which needs a query vector, is left out. */
    wordsOnly?: boolean;
    /** The search's include_expired: with it a superseded or expired observation may be shown as connected; without it, never (the search keeps them out of its results, and of this block, the same way). */
    includeExpired?: boolean;
    /**
     * Links round 6: the mind has the links switch on. Connected then shows the live memories of every kind a result is linked to
     * (not only observations and journals), says the structure kinds in words, and adds the things a result is kept as about,
     * strongest first. Left out or false: Connected is as it was.
     */
    links?: boolean;
  },
): Promise<{ lessonLines: string; connected: string }> {
  const none = { lessonLines: "", connected: "" };
  if (!i.onlyMemories) return none;
  // A failure leaves that part out and never breaks the search, but it is said in the log (a failure is said, not hidden).
  const left = (part: string) => (e: unknown): string => {
    console.error(`[search] ${part} left out, it could not be read: ${e instanceof Error ? e.message : e}`);
    return "";
  };
  const lessonLines = i.wordsOnly ? "" : await lessonLinesFor(env, i.query).catch(left("the lesson line"));
  const connected = await connectedFor(env, i.shown.slice(0, CONNECTED_SHOWN_MAX), !!i.includeExpired, !!i.links).catch(left("Connected"));
  return { lessonLines, connected };
}

// ---------------------------------------------------------------------------
// Connected
// ---------------------------------------------------------------------------

interface LinkRow {
  id: number;
  from: Endpoint;
  to: Endpoint;
  kind: string | null;
  writtenBy: string;
  strength: number;
  lastFollowedAt: Date | null;
  createdAt: Date;
}

const key = (e: Endpoint): string => `${e.table}:${e.id}`;
const asDate = (v: unknown): Date | null => (v instanceof Date ? v : v == null ? null : new Date(String(v)));

async function connectedFor(env: Env, shown: Endpoint[], includeExpired = false, links = false): Promise<string> {
  if (!shown.length) return "";
  const clauses: string[] = [];
  const binds: unknown[] = [];
  for (const table of ["observations", "journals"] as const) {
    const ids = [...new Set(shown.filter((e) => e.table === table).map((e) => e.id))];
    if (!ids.length) continue;
    // The ids are bound twice, once for each end of the link, so each list is numbered where it is bound.
    const bindAll = () => ids.map((id) => param(binds, id)).join(", ");
    const fromTable = param(binds, table);
    const fromIds = bindAll();
    const toTable = param(binds, table);
    const toIds = bindAll();
    clauses.push(`(from_table = ${fromTable} AND from_id IN (${fromIds})) OR (to_table = ${toTable} AND to_id IN (${toIds}))`);
  }
  if (!clauses.length) return "";

  const r = await dbOf(env).many(`
    SELECT id, from_table, from_id, to_table, to_id, kind, written_by, strength, last_followed_at, created_at
    FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow AND (${clauses.join(" OR ")})
    ORDER BY strength DESC, created_at DESC, id DESC
    LIMIT ${CONNECTED_READ}
  `, binds);
  const rows: LinkRow[] = r.map((x) => ({
    id: Number(x.id),
    from: { table: x.from_table as Endpoint["table"], id: String(x.from_id) },
    to: { table: x.to_table as Endpoint["table"], id: String(x.to_id) },
    kind: (x.kind as string | null) ?? null,
    writtenBy: String(x.written_by),
    strength: Number(x.strength),
    lastFollowedAt: asDate(x.last_followed_at),
    createdAt: asDate(x.created_at) ?? new Date(0),
  }));

  const shownKeys = new Set(shown.map(key));
  // The side that is shown, and the side that is found; a link between two shown memories adds nothing.
  const candidates = rows.flatMap((l) => {
    const fromShown = shownKeys.has(key(l.from));
    const toShown = shownKeys.has(key(l.to));
    if (fromShown === toShown) return [];
    return [{ l, anchor: fromShown ? l.from : l.to, other: fromShown ? l.to : l.from, otherIsFrom: !fromShown }];
  });
  // With links on, the things a result is kept as about follow the linked memories; with none linked there may still be those.
  if (!candidates.length) return links ? connectedAbout(env, shown, []) : "";

  const derived = await derivedAmong(env, candidates.map((c) => c.other));
  // Links round 6: a memory of another kind (a lesson, a want, an event ...) is shown only while it is live, as "About this:" reads it.
  const live = links ? await liveEndpoints(env, candidates.map((c) => c.other).filter((e) => e.table !== "observations" && e.table !== "journals")) : null;
  // A fact that ran out is not connected back into a result the search kept it out of (unless include_expired asks). A fact
  // the mind replaced, and then linked to a live memory it shows, is history the mind chose to keep: it is shown here, said
  // to be replaced and by what, never as an answer (this block is not ranked). Reached any other way it stays hidden.
  const retired = await retiredAmong(env, candidates.map((c) => c.other));
  // One in the deep is tagged as the results list tags it (round 2, links #11): the same memory read "in the deep" there
  // and plain here.
  const deep = await deepAmong(env, candidates.map((c) => c.other));
  const seenOther = new Set<string>();
  const now = new Date();
  const lines: string[] = [];
  const touched: number[] = [];
  for (const c of candidates) {
    if (lines.length >= CONNECTED_MAX) break;
    if (derived.has(key(c.other))) continue;
    if (live && c.other.table !== "observations" && c.other.table !== "journals" && !live.has(key(c.other))) continue;
    const replacedBy = retired.get(key(c.other)) ?? null;
    if (retired.has(key(c.other)) && replacedBy === null && !includeExpired) continue;
    // One line per memory found: a second link to the same memory adds nothing new to see.
    if (seenOther.has(key(c.other))) continue;
    const words = (await readWords(env, [c.other])).get(key(c.other));
    if (words === undefined) continue; // the memory is gone
    seenOther.add(key(c.other));
    lines.push(connectedLine(c.l, c.anchor, c.other, c.otherIsFrom, words, now, replacedBy, links, deep.has(key(c.other))));
    touched.push(c.l.id);
  }
  if (!lines.length) return links ? connectedAbout(env, shown, []) : "";
  // Showing a link follows it: it comes back to full strength. (An about row has no such stamp: the table keeps none.)
  await deps.touchLinks(env, touched).catch((e: unknown) => {
    console.error(`[search] the links Connected showed were not touched (their strength is not restored this time): ${e instanceof Error ? e.message : e}`);
  });
  return links ? connectedAbout(env, shown, lines) : SEARCH_CONNECTED_BLOCK(lines.join("\n"));
}

/**
 * Links round 6: the block with the linked memories (`lines`, already chosen, strongest link first, at most CONNECTED_MAX) and, after
 * them, the things the shown memories are kept as about (a confirmed about row of role about; a mention is not one), strongest weight
 * first, one line for each thing, at most CONNECTED_ABOUT_MAX. "" when there is neither.
 */
async function connectedAbout(env: Env, shown: Endpoint[], lines: string[]): Promise<string> {
  const about = await aboutLinesFor(env, shown).catch((e) => {
    console.error(`[search] what the results are about was not read for Connected: ${e instanceof Error ? e.message : e}`);
    return [] as string[];
  });
  const all = [...lines, ...about];
  return all.length ? SEARCH_CONNECTED_BLOCK(all.join("\n")) : "";
}

async function aboutLinesFor(env: Env, shown: Endpoint[]): Promise<string[]> {
  const refs = await readAboutOfMany(env, shown.map((e) => ({ table: e.table as Memory["table"], id: e.id })));
  const best = new Map<number, { entity: string; weight: number; at: Endpoint; order: number }>();
  shown.forEach((e, order) => {
    for (const r of refs.get(key(e)) ?? []) {
      if (r.status !== "confirmed" || r.role !== "about") continue;
      const there = best.get(r.entityId);
      if (!there || r.weight > there.weight) best.set(r.entityId, { entity: r.entity, weight: r.weight, at: e, order });
    }
  });
  return [...best.values()]
    .sort((a, b) => b.weight - a.weight || a.order - b.order || (a.entity < b.entity ? -1 : 1))
    .slice(0, CONNECTED_ABOUT_MAX)
    .map((b) => SEARCH_CONNECTED_ABOUT_LINE(b.entity, endpointName(b.at), b.weight));
}

/** Of these endpoints, those that are the daemon's reading (a link never names one, but a row can become one). */
async function derivedAmong(env: Env, ends: Endpoint[]): Promise<Set<string>> {
  const out = new Set<string>();
  const sql: Record<string, string> = {
    observations: "SELECT id FROM observations WHERE id IN (%) AND (known_as = 'derived' OR source = 'consolidated')",
    journals: "SELECT id FROM journals WHERE id IN (%) AND known_as = 'derived'",
  };
  for (const table of Object.keys(sql)) {
    const ids = [...new Set(ends.filter((e) => e.table === table && /^\d{1,15}$/.test(e.id)).map((e) => Number(e.id)))];
    if (!ids.length) continue;
    const found = await dbOf(env).many(sql[table].replace("%", marks(ids.length)), ids).catch(() => null);
    for (const row of found ?? []) out.add(`${table}:${Number(row.id)}`);
  }
  return out;
}

/**
 * Of these endpoints, the observations that are superseded or past their time: the rows mind_search's own filter drops
 * unless include_expired asks for them (journals have no such state). Each maps to the observation that replaced it, or
 * null when it only ran out.
 */
async function retiredAmong(env: Env, ends: Endpoint[]): Promise<Map<string, number | null>> {
  const ids = [...new Set(ends.filter((e) => e.table === "observations" && /^\d{1,15}$/.test(e.id)).map((e) => Number(e.id)))];
  const out = new Map<string, number | null>();
  if (!ids.length) return out;
  const found = await dbOf(env).many(
    `SELECT id, superseded_by FROM observations WHERE id IN (${marks(ids.length)}) AND (superseded_by IS NOT NULL OR (valid_until IS NOT NULL AND valid_until < NOW()))`, ids);
  for (const row of found) out.set(`observations:${Number(row.id)}`, row.superseded_by == null ? null : Number(row.superseded_by));
  return out;
}

/** The observations among `ends` that are in the deep, as 'observations:<id>'. */
async function deepAmong(env: Env, ends: Endpoint[]): Promise<Set<string>> {
  const ids = [...new Set(ends.filter((e) => e.table === "observations" && /^\d{1,15}$/.test(e.id)).map((e) => Number(e.id)))];
  if (!ids.length) return new Set();
  const found = await dbOf(env).many(`SELECT id FROM observations WHERE id IN (${marks(ids.length)}) AND archived_at IS NOT NULL`, ids);
  return new Set(found.map((row) => `observations:${Number(row.id)}`));
}

function connectedLine(
  l: LinkRow, anchor: Endpoint, other: Endpoint, otherIsFrom: boolean, words: string, now: Date, replacedBy: number | null = null, links = false,
  inDeep = false,
): string {
  // A link is said from its from-end to its to-end ("B continues A"), so with the found memory
  // as the from-end it reads "continues #A", and as the to-end, "#A continues it".
  // Links round 6: part_of is said in words ("part of event #4", "observation #2 is part of it").
  const partOf = links && l.kind === "part_of";
  const kind = l.kind === null ? null : partOf ? SEARCH_CONNECTED_PART_OF : kindSaid(l.kind);
  const how = kind === null
    ? SEARCH_CONNECTED_LINKED_WITH(endpointName(anchor))
    : otherIsFrom ? SEARCH_CONNECTED_KIND_BEFORE(kind, endpointName(anchor))
      : partOf ? SEARCH_CONNECTED_PART_OF_AFTER(endpointName(anchor)) : SEARCH_CONNECTED_KIND_AFTER(endpointName(anchor), kind);
  const who = isSelf(l.writtenBy) ? CONNECTED_YOU_LINKED : CONNECTED_YOU_ACCEPTED;
  const faded = l.strength < 1 ? CONNECTED_FADED(daysSince(l.lastFollowedAt ?? l.createdAt, now)) : "";
  const tags = `${replacedBy === null ? "" : SEARCH_CONNECTED_REPLACED(replacedBy)}${inDeep ? SEARCH_TAG_ARCHIVED : ""}`;
  return SEARCH_CONNECTED_LINE(endpointName(other), oneLine(words, CONNECTED_PREVIEW), how, who, faded, tags);
}

const daysSince = (at: Date, now: Date): number => Math.max(0, Math.floor((now.getTime() - at.getTime()) / 86_400_000));

// ---------------------------------------------------------------------------
// Lesson line
// ---------------------------------------------------------------------------

async function lessonLinesFor(env: Env, query: string): Promise<string> {
  if (!(await readMindFlag(env, "lessons"))) return "";
  const found = await searchVectors(env, query, 2 * LESSON_SHOWN_MAX, { sourceTypes: ["lesson"] });
  // The bar of the space the query's own vector was in.
  const bar = thresholdsForResult(found).lessonCue;
  const cosine = new Map<number, number>();
  for (const m of found.matches || []) {
    const id = /^lesson-(\d+)$/.exec(m.id)?.[1];
    if (id === undefined || m.wordMatch || !(m.score >= bar)) continue;
    cosine.set(Number(id), Math.max(cosine.get(Number(id)) ?? 0, m.score));
  }
  if (!cosine.size) return "";
  // Kept lessons only: a retired one, or one never accepted, is not read back.
  const kept = (await deps.readKeptLessonsByIds(env, [...cosine.keys()])).map((row) => ({ ...row, id: Number(row.id) }));
  const now = new Date();
  // lesson_strength_rank (audit 27 Nov 2026): closeness times the lesson's record (lessonRankFactor), so one marked
  // wrong more often than it helped comes up less. The bar above is still on closeness alone: a record never lifts a
  // lesson that does not fit. Off: closeness alone, the strength breaking only an exact tie, as before.
  const ranked = await readMindFlag(env, "lesson_strength_rank");
  const top = kept
    .filter((row) => row.status === "kept")
    .map((row) => {
      const cos = cosine.get(row.id) ?? 0;
      return { row, cos, rank: ranked ? cos * lessonRankFactor(row, now) : cos, strength: deps.effectiveStrength(row, now) };
    })
    .sort((a, b) => b.rank - a.rank || b.strength - a.strength || a.row.id - b.row.id)
    .slice(0, LESSON_SHOWN_MAX);
  if (!top.length) return "";
  // Showing is a weak use: it moves shown_count, never uses or last_used_at.
  await deps.noteLessonsShown(env, top.map((t) => t.row.id), now).catch((e: unknown) => {
    console.error(`[search] the lessons shown were not counted as shown: ${e instanceof Error ? e.message : e}`);
  });
  return `${top.map((t) => lessonLine(t.row, now)).join("\n")}\n\n`;
}

// `helped N times` is dropped when N is 0 (voice/memory, SEARCH_LESSON_HELPED).
function lessonLine(row: LessonRow, now: Date): string {
  const when = formatCalendarDay(houseDay(new Date(row.created_at)), now);
  const what = (row.broke || row.goal || row.failure_mode || row.task_kind || "").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  const helped = row.uses > 0 ? SEARCH_LESSON_HELPED(row.uses) : "";
  const text = row.text.replace(/\s+/g, " ").trim();
  return SEARCH_LESSON_LINE(when, what ? `: ${what}.` : ".", text, row.id, helped);
}
