/**
 * handleMindGround — the second wake call.
 *
 * Returns active threads, recent completions, recent journals, and the
 * identity textures (fears, voice, milestones) that ground a new session.
 *
 * Served as ritual_ground (below).
 *
 * Ground has no side effects, so gatherGround reads once and renderGround
 * draws the text: the happenings of the last 48h lead "What's been
 * happening", a journal kept with a happening names it, and a told or
 * derived journal or thread is marked (unknown rows carry no badge).
 *
 * ground_holding (mind_settings, one mind's own choice): a mind holding
 * many threads can ask ground to show fewer under "What you're holding".
 * Stored as
 *   INSERT INTO mind_settings (key, value) VALUES ('ground_holding', '{"days":14,"max":25}')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * With it, every high, urgent or critical thread is shown, then the others
 * opened within `days`, in today's order, until `max` are shown; one line
 * says how many more are held, and names active_open as the whole list.
 * Nothing is closed or hidden anywhere else: active_open still has them
 * all. With no row, ground shows every thread.
 *
 * Grouped ground (search plan 2026-10-11 step 6): the threads ground shows are grouped under a heading per
 * thread_type (eight at most; the thread_type CHECK), each with its count and
 * every high, urgent and critical thread, then ordinary ones to fill
 * GROUND_GROUP_SHOWN (the order ground already uses), and a line saying how
 * many are hidden and where the whole list is (active_open). So at most
 * GROUND_GROUP_SHOWN ordinary threads per type are shown, and no high+ one is
 * ever hidden. Entity grouping instead is a possible later choice (Simon's). Composes with ground_holding: holding picks what is
 * shown, grouping lays it out, and the held line is the same.
 *
 * thread_areas (sleep wave, 0058; docs/sleep/build-plan.md D13): with thread_areas on, the headings are
 * the mind's areas (nested areas under their parent) instead of thread types, and an `Unfiled` heading last. Each shows its
 * count; its top two threads by recency x effective priority (D12: a high thread untouched 21 days reads as medium), every
 * high, urgent or critical one, and every one whose resurface_at has come (marked, and first); the line a thread waits on;
 * and what was resolved in the last 7 days. With thread_areas off, none of it is read and the text
 * is grouped by thread_type.
 *
 * Ageing (phase 7 n6, memory/ageing.ts): for an armed mind only, the
 * journals ground shows are kept as offered unprompted (pool shown), so a
 * link made just after reading them is an echo, never evidence. That write
 * is ground's only side effect; a mind not armed reads its ageing choice
 * (and the armed row) and nothing more.
 *
 * Opened, not touched: updateThread and resolve leave threads.updated_at at
 * its insert default, and making updateThread move it would change what a
 * mind without the key is shown, since the stale-thread counts in
 * mind_health and the daemon, and the thread list's tiers, read it. The one
 * write that moves it is active_append,
 * deliberately, as a touch: an appended thread is not stale. So the age held
 * to is still created_at.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { getSubconsciousState } from "../../daemon/state";
import { readMindFlag, readMindSettingJson } from "../../shared/mind-settings";
import { ageingArmedNow, ageingKey, logOffers } from "../../memory/ageing";
import { dayText, effectivePriority, isDue, isPressing, priorityOrderSql, priorityRank, AreaRow } from "../../memory/thread-areas";
import { THREAD_PRIORITIES } from "../../shared/constants";
import { houseDay } from "../../shared/time";
import { happeningLine, readRecentHappenings, readRowMarks, rowBadge, type Group, type Happened, type RowMark } from "./orient-reads";
import {
  GROUND_HELD_LINE, GROUND_GROUP_HEADING, GROUND_GROUP_MORE, GROUND_UNFILED_HEADING, GROUND_RESOLVED_WEEK,
  GROUND_RESURFACE_MARK, GROUND_WAITING, GROUND_HEADING, GROUND_HOLDING_HEADING, GROUND_NO_THREADS,
  GROUND_COMPLETED_HEADING, GROUND_HAPPENING_HEADING, GROUND_MORE_HAPPENINGS, GROUND_WATCH_FOR,
  GROUND_TEXTURE_HEADING, GROUND_MILESTONES_HEADING, GROUND_PINNED, GROUND_WANT_OPEN, GROUND_BODY_INTERRUPT,
  GROUND_HERE, RITUAL_GROUND_DESCRIPTION,
} from "../../voice/ground";
import { THREAD_PRIORITY_DECAY_NOTE } from "../../voice/threads";
import { dbOf } from "../../db";
import { SectionTrace, type LandingSection, type NotShown } from "./sections";
import { recordLandingLog } from "../../memory/landing-log";
import { callClient } from "../../shared/call-client";

type Rows = Array<Record<string, unknown>>;

/** How a mind asked ground to hold its threads (mind_settings.ground_holding). */
export interface GroundHolding {
  /** Threads opened this many days ago or more are held back (unless always shown). */
  days: number;
  /** At most this many shown, unless more than that are always shown. */
  max: number;
}

/** A ground_holding field left out, or not a number, keeps these. */
const GROUND_HOLDING_DAYS = 14;
const GROUND_HOLDING_MAX = 25;
/** The bounds each stored number is held to. */
const GROUND_HOLDING_DAYS_BOUNDS = [1, 3650] as const;
const GROUND_HOLDING_MAX_BOUNDS = [1, 500] as const;
/** Threads of these priorities are always shown, held or not. */
const GROUND_ALWAYS_SHOWN: ReadonlySet<string> = new Set(["high", "urgent", "critical"]);

/** Grouped ground: ordinary threads shown under each heading, at most (every high, urgent or critical one is shown besides). */
export const GROUND_GROUP_SHOWN = 3;
/** Grouped ground: headings shown, at most; any beyond are gathered under 'other'. */
export const GROUND_GROUP_HEADINGS = 12;

/**
 * The lines of grouped ground: a heading per thread_type, the biggest first
 * (ties by name), each with all its high, urgent and critical threads, then
 * the others in the order given until GROUND_GROUP_SHOWN are shown; the count
 * after "+" is the hidden ones only. `line` renders one thread.
 */
export function groupThreads<T extends Record<string, unknown>>(threads: T[], line: (t: T) => string): string {
  const groups = new Map<string, T[]>();
  for (const t of threads) {
    const type = typeof t.thread_type === "string" && t.thread_type ? t.thread_type : "other";
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type)!.push(t);
  }
  // Named types by size (ties by name); 'other' (no type, or the overflow) is always last.
  const other = groups.get("other") ?? [];
  groups.delete("other");
  let headings: Array<[string, T[]]> = [...groups.entries()].sort((x, y) => y[1].length - x[1].length || (x[0] < y[0] ? -1 : 1));
  if (headings.length + (other.length ? 1 : 0) > GROUND_GROUP_HEADINGS) {
    const rest = headings.slice(GROUND_GROUP_HEADINGS - 1).flatMap(([, ts]) => ts);
    headings = [...headings.slice(0, GROUND_GROUP_HEADINGS - 1), ["other", [...rest, ...other]]];
  } else if (other.length) {
    headings.push(["other", other]);
  }
  const always = (t: T) => (GROUND_ALWAYS_SHOWN.has(String(t.priority)) ? 0 : 1);
  let out = "";
  for (const [type, members] of headings) {
    out += `${GROUND_GROUP_HEADING(type, members.length)}\n`;
    // Array.prototype.sort is stable: the order given holds within each class.
    const ordered = [...members].sort((a, b) => always(a) - always(b));
    const high = ordered.filter((t) => always(t) === 0).length;
    const shown = ordered.slice(0, Math.max(high, GROUND_GROUP_SHOWN));
    for (const t of shown) out += line(t);
    if (members.length > shown.length) out += `${GROUND_GROUP_MORE(members.length - shown.length)}\n`;
  }
  return out;
}
/** Threads of an area shown at least, besides every high+ and every resurfacing one. */
export const GROUND_AREA_SHOWN = 2;


/** Recency x effective priority: the weight of the priority shown, over (1 + days since last touched / 7). Untimed counts as fresh. */
export function threadScore(t: Record<string, unknown>, now: Date): number {
  const eff = effectivePriority({ priority: t.priority as string | null, updated_at: t.updated_at as Date | null, priority_set_at: t.priority_set_at as Date | null }, now);
  const times = [t.updated_at, t.priority_set_at, t.opened_at]
    .map((v) => (v == null ? NaN : new Date(v as Date | string).getTime()))
    .filter(Number.isFinite);
  const days = times.length ? Math.max(0, (now.getTime() - Math.max(...times)) / 86_400_000) : 0;
  // The weight of the priority shown: low 1 to critical 5 (one order, thread-areas.ts priorityRank); unknown as medium.
  const rank = priorityRank(eff.priority);
  const weight = rank > THREAD_PRIORITIES.length ? 2 : THREAD_PRIORITIES.length + 1 - rank;
  return weight / (1 + days / 7);
}

/** One thread's ground line under thread_areas: the mark when it is due, the marker of the priority SHOWN, the title or words, and what it waits on. */
export function areaThreadLine(t: Record<string, unknown>, now: Date, badge: string): string {
  const eff = effectivePriority({ priority: t.priority as string | null, updated_at: t.updated_at as Date | null, priority_set_at: t.priority_set_at as Date | null }, now);
  const due = isDue(t, houseDay(now));
  const marker = isPressing(eff.priority) ? "→" : "·";
  const words = typeof t.title === "string" && t.title.trim() ? t.title.trim() : String(t.content);
  const note = eff.decayedFromDays == null ? "" : ` ${THREAD_PRIORITY_DECAY_NOTE(String(t.priority), eff.decayedFromDays)}`;
  let out = `${due ? `${GROUND_RESURFACE_MARK} ` : ""}${marker} ${words.slice(0, 70)}${note}${badge}\n`;
  const who = typeof t.waiting_on === "string" ? t.waiting_on.trim() : "";
  if (who) {
    const until = dayText(t.waiting_until);
    out += GROUND_WAITING(who, until);
  }
  return out;
}

/**
 * The lines of grouped ground under thread_areas: a heading per area in the
 * mind's order (nested areas indented under their parent), then `Unfiled`. Each
 * heading counts the open threads in it and under it; shows every thread due to
 * resurface (first) and every high+ one (by the priority SHOWN), then the best
 * by recency x effective priority until GROUND_AREA_SHOWN are shown; says how
 * many more there are; and how many were resolved in the last 7 days. An area
 * with nothing open in it or under it is not shown. `line` renders one thread.
 */
export function groupThreadsByArea<T extends Record<string, unknown>>(
  threads: T[],
  data: GroundAreas,
  line: (t: T) => string,
  now: Date
): string {
  const known = new Set(data.areas.map((a) => a.id));
  const byArea = new Map<number | null, T[]>();
  for (const t of threads) {
    const id = t.area_id == null || !known.has(Number(t.area_id)) ? null : Number(t.area_id);
    if (!byArea.has(id)) byArea.set(id, []);
    byArea.get(id)!.push(t);
  }
  const children = (parent: number | null): AreaRow[] => data.areas.filter((a) => a.parent_id === parent || (parent === null && a.parent_id != null && !known.has(a.parent_id)));
  const total = (id: number, seen: Set<number>): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    return (byArea.get(id)?.length ?? 0) + children(id).reduce((n, c) => n + total(c.id, seen), 0);
  };
  const today = houseDay(now);
  const block = (members: T[], heading: string, resolved: number, indent: string): string => {
    const eff = (t: T) => effectivePriority({ priority: t.priority as string | null, updated_at: t.updated_at as Date | null, priority_set_at: t.priority_set_at as Date | null }, now).priority;
    const must = (t: T) => isDue(t, today) || GROUND_ALWAYS_SHOWN.has(eff(t));
    const scored = members.map((t, i) => ({ t, i, score: threadScore(t, now), due: isDue(t, today), must: must(t) }));
    const forced = scored.filter((x) => x.must);
    const room = Math.max(0, GROUND_AREA_SHOWN - forced.length);
    const fill = scored.filter((x) => !x.must).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, room);
    const shown = [...forced, ...fill].sort((a, b) => Number(b.due) - Number(a.due) || b.score - a.score || a.i - b.i);
    let out = `${indent}${heading}\n`;
    for (const x of shown) out += line(x.t).split("\n").filter(Boolean).map((l) => `${indent}${l}`).join("\n") + "\n";
    if (members.length > shown.length) out += `${indent}${GROUND_GROUP_MORE(members.length - shown.length)}\n`;
    if (resolved > 0) out += `${indent}${GROUND_RESOLVED_WEEK(resolved)}\n`;
    return out;
  };
  const walk = (parent: number | null, depth: number, seen: Set<number>): string => {
    let out = "";
    for (const a of children(parent)) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const n = total(a.id, new Set());
      if (n === 0) continue;
      out += block(byArea.get(a.id) ?? [], GROUND_GROUP_HEADING(a.name, n), data.resolvedWeek.get(a.id) ?? 0, "  ".repeat(depth));
      out += walk(a.id, depth + 1, seen);
    }
    return out;
  };
  let out = walk(null, 0, new Set());
  const unfiled = byArea.get(null) ?? [];
  if (unfiled.length) out += block(unfiled, GROUND_UNFILED_HEADING(unfiled.length), data.resolvedWeek.get(null) ?? 0, "");
  return out;
}

function bounded(v: unknown, [min, max]: readonly [number, number], fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}

/**
 * A stored ground_holding value. A field missing or not a number keeps its
 * default, and one out of bounds is held to the nearest bound. A value that
 * is not an object carries no numbers, and reads as no row: today's ground.
 */
export function parseGroundHolding(raw: unknown): GroundHolding | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    days: bounded(r.days, GROUND_HOLDING_DAYS_BOUNDS, GROUND_HOLDING_DAYS),
    max: bounded(r.max, GROUND_HOLDING_MAX_BOUNDS, GROUND_HOLDING_MAX),
  };
}

/** This mind's ground_holding, or null. A failed read is null too: ground shows every thread rather than fail. */
async function readGroundHolding(env: Env): Promise<GroundHolding | null> {
  try {
    return parseGroundHolding(await readMindSettingJson(env, "ground_holding"));
  } catch (e) {
    console.error(`[ground] ground_holding not read, every thread shown: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * The threads ground shows under a holding, in the order given, and how
 * many it holds back. A thread with no date is never held for its age, as
 * its age is not known.
 */
export function holdThreads<T extends Record<string, unknown>>(threads: T[], holding: GroundHolding, now: Date): { shown: T[]; held: number } {
  const floor = now.getTime() - holding.days * 86_400_000;
  const always = (t: T) => GROUND_ALWAYS_SHOWN.has(String(t.priority));
  let room = Math.max(0, holding.max - threads.filter(always).length);
  const shown = threads.filter((t) => {
    if (always(t)) return true;
    const opened = t.opened_at instanceof Date ? t.opened_at : t.opened_at == null ? null : new Date(String(t.opened_at));
    if (opened && Number.isFinite(opened.getTime()) && opened.getTime() < floor) return false;
    if (room <= 0) return false;
    room--;
    return true;
  });
  return { shown, held: threads.length - shown.length };
}

/** What thread_areas reads beyond the threads themselves. */
interface GroundAreas {
  areas: AreaRow[];
  /** Threads resolved in the last 7 days (not merged away), by area id; null is unfiled. */
  resolvedWeek: Map<number | null, number>;
}

interface GroundData {
  threads: Rows;
  resolved: Rows;
  journals: Rows;
  fears: Rows;
  texture: Rows;
  milestones: Rows;
  subconscious: any;
  /** mind_settings.ground_holding; null for today's whole list. */
  holding: GroundHolding | null;
  /** thread_areas on (and its read worked): the headings are areas. */
  areaData?: GroundAreas;
}

/** What ground reads besides the threads: the happenings, and how each journal and thread is known. */
interface GroundMarks {
  happenings: Group<Happened>;
  journalMarks: Map<string, RowMark>;
  threadMarks: Map<string, RowMark>;
}

/** Happenings ground shows, at most, ahead of the journals. */
const GROUND_HAPPENINGS = 3;

/** The columns and area data thread_areas adds to ground's thread read; null when it is off, or the read failed. */
async function gatherAreas(env: Env): Promise<{ threads: Rows; areaData: GroundAreas } | null> {
  if (!(await readMindFlag(env, "thread_areas"))) return null;
  try {
    const [threads, areas, resolved] = await Promise.all([
      dbOf(env).many(`SELECT id, content, priority, created_at AS opened_at, thread_type, title, area_id, waiting_on,
                to_char(waiting_until, 'YYYY-MM-DD') AS waiting_until, to_char(resurface_at, 'YYYY-MM-DD') AS resurface_at,
                updated_at, priority_set_at
         FROM threads WHERE status = 'active'
         ORDER BY ${priorityOrderSql()}, created_at DESC NULLS LAST, id`),
      dbOf(env).many(`SELECT id, name, parent_id, position FROM thread_areas ORDER BY position, lower(name), id`),
      dbOf(env).many(`SELECT area_id, COUNT(*) AS n FROM threads
         WHERE status = 'resolved' AND resolved_at > NOW() - INTERVAL '7 days' AND merged_into IS NULL GROUP BY area_id`),
    ]);
    return {
      threads,
      areaData: {
        areas: areas.map((r) => ({
          id: Number(r.id), name: String(r.name), parent_id: r.parent_id == null ? null : Number(r.parent_id), position: Number(r.position ?? 0),
        })),
        resolvedWeek: new Map(resolved.map((r) => [r.area_id == null ? null : Number(r.area_id), Number(r.n)])),
      },
    };
  } catch (e) {
    // A failed read: ground groups by type, as it did.
    console.error(`[ground] areas not read, grouped by type: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

async function gatherGround(env: Env): Promise<GroundData> {
  const holding = await readGroundHolding(env);
  const areas = await gatherAreas(env);
  // All ground queries are independent — run in parallel
  const [threads, resolved, journals, fears, texture, milestones, subconscious] = await Promise.all([
    // Held: the same order, newest opened first within a priority, so the
    // threads shown up to max are the newest.
    areas
      ? Promise.resolve(areas.threads)
      : dbOf(env).many(`SELECT id, content, priority, created_at AS opened_at, thread_type FROM threads WHERE status = 'active'
         ORDER BY ${priorityOrderSql()}, created_at DESC NULLS LAST, id`),
    dbOf(env).many(`SELECT id, content, resolution FROM threads
       WHERE status = 'resolved' AND resolved_at > NOW() - INTERVAL '72 hours'
       ORDER BY resolved_at DESC LIMIT 3`),
    dbOf(env).many(`SELECT id, entry_date, content FROM journals
       WHERE created_at > NOW() - INTERVAL '48 hours'
         AND journal_type IS DISTINCT FROM 'reflection'  -- reflections are the daemon reading the mind, not its writing
       ORDER BY created_at DESC LIMIT 2`),
    dbOf(env).many(`SELECT section FROM identity WHERE section LIKE 'fears.%' AND archived_at IS NULL LIMIT 5`),
    dbOf(env).many(`SELECT content FROM identity WHERE section LIKE 'texture.%' AND archived_at IS NULL LIMIT 2`),
    dbOf(env).many(`SELECT content FROM identity WHERE section LIKE 'milestones.%' AND archived_at IS NULL LIMIT 3`),
    getSubconsciousState(env),
  ]);
  return { threads, resolved, journals, fears, texture, milestones, subconscious, holding, areaData: areas?.areaData };
}

async function gatherGroundMarks(env: Env, d: GroundData): Promise<GroundMarks> {
  const [happenings, journalMarks, threadMarks] = await Promise.all([
    readRecentHappenings(env, 48, GROUND_HAPPENINGS),
    readRowMarks(env, "journals", d.journals.map((j) => j.id as number)),
    readRowMarks(env, "threads", d.threads.map((t) => t.id as string)),
  ]);
  return { happenings, journalMarks, threadMarks };
}

/** The ground text from `d` and the marks read for it. */
function renderGround(d: GroundData, v2: GroundMarks, trace: SectionTrace = new SectionTrace()): string {
  const { threads, resolved, journals, fears, texture, milestones, subconscious } = d;
  let output = GROUND_HEADING;
  trace.close(output, { key: "opening", name: "Opening line", from: "The line that starts every grounding." });

  // Threads - what you're holding. With ground_holding, the mind's own cap.
  output += GROUND_HOLDING_HEADING;
  let threadLines = 0;
  let heldBack = 0;
  if (threads?.length) {
    const { shown, held } = d.holding
      ? holdThreads(threads, d.holding, new Date())
      : { shown: threads, held: 0 };
    const line = (t: Record<string, unknown>): string => {
      threadLines++;
      trace.cite("threads", String(t.id));
      const marker = isPressing(t.priority as string | null) ? "→" : "·";
      const badge = rowBadge(v2.threadMarks.get(String(t.id)));
      return `${marker} ${String(t.content).slice(0, 70)}${badge}\n`;
    };
    if (d.areaData) {
      const now = new Date();
      output += groupThreadsByArea(shown, d.areaData, (t) => { threadLines++; trace.cite("threads", String(t.id)); return areaThreadLine(t, now, rowBadge(v2.threadMarks.get(String(t.id)))); }, now);
    }
    else output += groupThreads(shown, line);
    heldBack = d.holding ? held : 0;
    if (held && d.holding) output += `${GROUND_HELD_LINE(held, d.holding.days, d.holding.max)}\n`;
  } else {
    output += GROUND_NO_THREADS;
  }

  {
    const total = threads?.length ?? 0;
    const folded = Math.max(0, total - threadLines - heldBack);
    const notes: string[] = [];
    if (heldBack > 0 && d.holding) notes.push(`${heldBack} are held back by the mind's own ground_holding choice (opened ${d.holding.days} days ago or more, or over ${d.holding.max}).`);
    if (folded > 0) notes.push(`${folded} ordinary threads are counted under their headings but not listed.`);
    if (notes.length) notes.push("search {view: \"threads\"} lists every thread.");
    trace.close(output, {
      key: "holding", name: "What you're holding",
      from: d.areaData ? "Open threads, grouped by the mind's areas, with those due to come back first." : "Open threads, grouped by their kind, highest priority first.",
      shown: threadLines, available: total, left_out: notes.length ? notes.join(" ") : null,
    });
  }

  // Recent completions
  if (resolved?.length) {
    output += GROUND_COMPLETED_HEADING;
    for (const c of resolved) {
      output += `+ ${cut(String(c.content), 50)}`;
      if (c.resolution) output += ` → ${cut(String(c.resolution), 30)}`;
      output += "\n";
    }
  }

  for (const c of resolved ?? []) trace.cite("threads", String(c.id));
  trace.close(output, {
    key: "completed", name: "Recently completed", from: "Threads resolved in the last 72 hours, newest first.",
    shown: resolved?.length ?? 0, available: resolved?.length ?? 0,
    left_out: (resolved?.length ?? 0) >= 3 ? "At most 3 are listed." : null,
  });

  // Recent journals. The happenings of the last 48h first, then the
  // journals, each naming its happening and marked when told.
  const happenings = v2.happenings.rows;
  if (journals?.length || happenings.length) {
    output += GROUND_HAPPENING_HEADING;
    for (const h of happenings) {
      output += `${happeningLine(h)}\n`;
    }
    if (v2.happenings.total > happenings.length) {
      output += GROUND_MORE_HAPPENINGS(v2.happenings.total - happenings.length);
    }
    for (const j of journals) {
      const mark = v2.journalMarks.get(String(j.id));
      const during = mark?.eventId != null ? `[#${mark.eventId}] ` : "";
      output += `${j.entry_date}: ${during}${cut(String(j.content), 150)}${rowBadge(mark)}\n`;
    }
  }

  {
    const shownHappenings = happenings.length;
    for (const h of happenings) trace.cite("events", h.id);
    for (const j of journals ?? []) trace.cite("journals", String(j.id));
    const moreHappenings = Math.max(0, v2.happenings.total - shownHappenings);
    const notes: string[] = [];
    if (moreHappenings > 0) notes.push(`${moreHappenings} more happenings from the last 48 hours are not listed.`);
    notes.push("Journals are the mind's own, from the last 48 hours (at most 2); the daemon's reflections are left out.");
    trace.close(output, {
      key: "happening", name: "What's been happening", from: "Happenings of the last 48 hours, then the mind's own recent journals.",
      shown: shownHappenings + (journals?.length ?? 0), available: v2.happenings.total + (journals?.length ?? 0),
      left_out: notes.join(" "),
    });
    if (!shownHappenings && !journals?.length) trace.absent("What's been happening", "No happenings or journals in the last 48 hours.");
  }

  // Vulnerabilities - fears to watch
  if (fears?.length) {
    const fearNames = fears
      .map((f: any) => String(f.section || "").replace("fears.", "").replace(/_/g, " "))
      .filter(Boolean);
    if (fearNames.length) {
      output += GROUND_WATCH_FOR(fearNames.join(", "));
    }
  }

  trace.close(output, {
    key: "watch_for", name: "What to watch for", from: "Spine rows under fears.*.",
    shown: fears?.length ?? 0, available: fears?.length ?? 0, left_out: (fears?.length ?? 0) >= 5 ? "At most 5 are named." : null,
  });
  if (!fears?.length) trace.absent("What to watch for", "The spine has no fears.* rows.");

  // Texture - quirks, voice
  if (texture?.length) {
    output += GROUND_TEXTURE_HEADING;
    output += texture.map((t: any) => String(t.content).slice(0, 40)).join(" · ") + "\n";
  }

  trace.close(output, {
    key: "texture", name: "Texture", from: "Spine rows under texture.*.",
    shown: texture?.length ?? 0, available: texture?.length ?? 0, left_out: (texture?.length ?? 0) >= 2 ? "At most 2 are shown, each cut to its first 40 characters." : null,
  });
  if (!texture?.length) trace.absent("Texture", "The spine has no texture.* rows.");

  // Milestones - where we are in time
  if (milestones?.length) {
    output += GROUND_MILESTONES_HEADING;
    output += milestones.map((m: any) => String(m.content).slice(0, 40)).join(" · ") + "\n";
  }

  trace.close(output, {
    key: "milestones", name: "Milestones", from: "Spine rows under milestones.*.",
    shown: milestones?.length ?? 0, available: milestones?.length ?? 0, left_out: (milestones?.length ?? 0) >= 3 ? "At most 3 are shown, each cut to its first 40 characters." : null,
  });
  if (!milestones?.length) trace.absent("Milestones", "The spine has no milestones.* rows.");

  // Body interrupt — the wanting layer's exception surface (DRIVE-LAYER-SPEC
  // §1.5). Ground stays lean: ONE line, only when (a) a drive sits pinned at
  // ceiling/floor, or (b) a quiet want has gone unmet past 48h while still
  // charged (>= 0.5). Silence otherwise — the body interrupts grounding only
  // when it needs to. Same data source as orient (the subconscious blob),
  // mirroring how startles surface there: loud once, never a standing section.
  try {
    const gauge = subconscious?.living_surface?.drives;
    if (gauge && Array.isArray(gauge.drives) && gauge.drives.length > 0) {
      const interrupts: string[] = [];

      for (const d of gauge.drives) {
        // Prefer the gauge's own verdict when the tick publishes one
        // (at_limit — gauge extension, see spec §1.5 verify notes); until
        // then fall back to the default bounds [0,1]. Custom floors/ceilings
        // stay silent under the fallback — a false quiet, never a false alarm.
        const atLimit = (d as unknown as Record<string, unknown>).at_limit;
        const pinned =
          atLimit === "ceiling" || atLimit === "floor"
            ? (atLimit as string)
            : d.level >= 1 ? "ceiling" : d.level <= 0 ? "floor" : null;
        if (pinned) {
          interrupts.push(GROUND_PINNED(d.display_name, pinned, d.level.toFixed(2)));
        }
      }

      // Oldest open want — needs the gauge extension (oldest_open_want:
      // { body, charge, created_at }); absent field = silent, by design.
      const want = (gauge as unknown as Record<string, unknown>).oldest_open_want as
        | { body?: string; charge?: number | null; created_at?: string }
        | undefined;
      if (want?.created_at && typeof want.charge === "number" && want.charge >= 0.5) {
        const ageHours = (Date.now() - new Date(want.created_at).getTime()) / 3600000;
        if (Number.isFinite(ageHours) && ageHours >= 48) {
          const body = String(want.body ?? "");
          const preview = body.length > 80 ? body.slice(0, 80) + "..." : body;
          interrupts.push(GROUND_WANT_OPEN(Math.round(ageHours), want.charge, preview));
        }
      }

      if (interrupts.length > 0) {
        output += GROUND_BODY_INTERRUPT(interrupts.join(" · "));
      }
    }
  } catch (e) {
    // The body's interrupt line must never take grounding down.
    console.error(`ground body-interrupt block failed: ${e instanceof Error ? e.message : e}`);
  }

  trace.close(output, { key: "body", name: "Body interrupt", from: "One line, only when a drive sits at its limit or a charged want has gone unmet for more than two days." });
  output += GROUND_HERE;
  trace.close(output, { key: "closing", name: "Closing line", from: "The line that ends every grounding." });

  return output;
}

/** The first `n` characters, with "..." only when something was cut (a short journal used to end in "..." too). */
function cut(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}...` : text;
}

/** The text a grounding hands the mind, and how it was built. */
export interface ComposedGround {
  text: string;
  sections: LandingSection[];
  notShown: NotShown[];
}

/**
 * What ritual_ground would hand the mind right now, drawn as it draws it and written nowhere: the same
 * reads and the same renderGround, without the one thing handleMindGround writes (the journals shown,
 * kept as offered for a mind with ageing armed).
 */
export async function previewGround(env: Env): Promise<ComposedGround> {
  const data = await gatherGround(env);
  const trace = new SectionTrace();
  const text = renderGround(data, await gatherGroundMarks(env, data), trace);
  return { text, sections: trace.sections, notShown: trace.notShown };
}

export async function handleMindGround(env: Env): Promise<string> {
  const data = await gatherGround(env);
  const trace = new SectionTrace();
  const out = renderGround(data, await gatherGroundMarks(env, data), trace);
  // Ageing (n6): the journals shown, kept as offered for an armed mind only (the echo rule).
  const journals = data.journals.map((j) => ({ key: ageingKey("journals", String(j.id)) }));
  if (journals.length && await ageingArmedNow(env)) await logOffers(env, "shown", journals);
  // What was handed over is kept for the house to read back (never costs the grounding).
  await recordLandingLog(env, { tool: "ritual_ground", client: callClient(), text: out, cited: [...trace.cited], sections: trace.sections, notShown: trace.notShown });
  return out;
}

export const RITUAL_GROUND_TOOL: MCPToolDefinition = {
  name: "ritual_ground",
  description: RITUAL_GROUND_DESCRIPTION,
  inputSchema: { type: "object", properties: {}, required: [] }
};
