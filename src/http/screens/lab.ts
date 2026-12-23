/**
 * Lab: read-only instruments over a mind's substrate. A stethoscope, not a scalpel.
 *
 * Every number is one aggregate statement (counts with FILTERs, one anti-join), so a mind with ten
 * thousand memories answers in a few statements, not a loop. Nothing here marks a memory as seen.
 *
 * The state of an instrument is "ok" (nothing to look at), "watch" (worth a look, not a fault) or
 * "unknown" (it could not be read, or has not been made yet). There is no red: the Lab reads, it
 * does not judge a mind.
 */

import { dbOf } from "../../db";
import { OBSERVATION_CURRENT, OBSERVATION_LIVE, OBSERVATION_OWN, THING_LIVE, thingOnNoThing } from "../../memory/unlinked";
import { readMindFlag } from "../../shared/mind-settings";
import { localDay } from "../../shared/time";
import { getSubconsciousState } from "../../daemon/state";
import { iso, num, numOrNull, isOn, readSwitches, type ScreenCtx } from "./common";
import { lastTick, nextTickAt, TICK_EVERY_MINUTES } from "./night";
import { weatherDays, weatherNow } from "./weather";

const DAY = 86_400_000;

/** The start of the mind's day today, as an ISO instant. */
export async function startOfToday(ctx: ScreenCtx): Promise<string> {
  const row = await dbOf(ctx.env).one<{ t: unknown }>(
    `SELECT date_trunc('day', $1::timestamptz AT TIME ZONE $2::text) AT TIME ZONE $2::text AS t`,
    [ctx.now.toISOString(), ctx.tz],
  );
  return iso(row?.t) ?? new Date(ctx.now.getTime() - DAY).toISOString();
}

export interface MemoryCounts {
  total: number;
  live: number;
  archived: number;
  superseded: number;
  today: number;
  week: number;
  /** Memories not in the deep with no vector yet: they are found by words only, and the backfill embeds them. */
  unembedded: number;
  /** Memories not in the deep (live and superseded): the ones the backfill looks after, so the base the embedded share is of. */
  embeddable: number;
}

/**
 * Memories counted once, by state; a memory is archived, or superseded, or live (common.ts obsStateSql). Superseded
 * is replaced: superseded, or past its valid_until (round 2, X8: an expired fact counted as live). Today and the week
 * count what the mind wrote, not the night's gists (X6: a mind that wrote nothing read "+3 today" after a night).
 */
export async function memoryCounts(ctx: ScreenCtx): Promise<MemoryCounts> {
  const db = dbOf(ctx.env);
  const today = await startOfToday(ctx);
  const week = new Date(ctx.now.getTime() - 7 * DAY).toISOString();
  const [row, waiting] = await Promise.all([
    db.one(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE ${OBSERVATION_LIVE}) AS live,
              count(*) FILTER (WHERE o.archived_at IS NOT NULL) AS archived,
              count(*) FILTER (WHERE o.archived_at IS NULL AND NOT (${OBSERVATION_CURRENT})) AS superseded,
              count(*) FILTER (WHERE o.added_at >= $1 AND ${OBSERVATION_OWN}) AS today,
              count(*) FILTER (WHERE o.added_at >= $2 AND ${OBSERVATION_OWN}) AS week
       FROM observations o`,
      [today, week],
    ),
    // Archived memories are left out: the backfill (daemon/embedding-backfill.ts) embeds only what is not in the deep, so one
    // archived without a vector would be "waiting" for ever (audit 3#2; Decision G: count live ones).
    db.one(`SELECT count(*) AS c FROM observations o WHERE o.archived_at IS NULL AND NOT EXISTS (
              SELECT 1 FROM embeddings e WHERE e.source_type = 'observation' AND e.source_id = o.id)`),
  ]);
  return {
    total: num(row?.total), live: num(row?.live), archived: num(row?.archived), superseded: num(row?.superseded),
    today: num(row?.today), week: num(row?.week), unembedded: num(waiting?.c), embeddable: num(row?.total) - num(row?.archived),
  };
}

export interface ThreadCounts {
  open: number;
  /** Open threads not touched for 7 days (the same line the health report draws). */
  stale: number;
  resolved: number;
  resolved_week: number;
}

export async function threadCounts(ctx: ScreenCtx): Promise<ThreadCounts> {
  const week = new Date(ctx.now.getTime() - 7 * DAY).toISOString();
  const row = await dbOf(ctx.env).one(
    `SELECT count(*) FILTER (WHERE status = 'active') AS open,
            count(*) FILTER (WHERE status = 'active' AND updated_at < $1) AS stale,
            count(*) FILTER (WHERE status = 'resolved') AS resolved,
            count(*) FILTER (WHERE status = 'resolved' AND resolved_at > $1) AS resolved_week
     FROM threads`,
    [week],
  );
  return { open: num(row?.open), stale: num(row?.stale), resolved: num(row?.resolved), resolved_week: num(row?.resolved_week) };
}

export interface GraphCounts {
  entities: number;
  connected: number;
  alone: number;
  relations: number;
}

/**
 * A thing is alone when it is on no thing (memory/unlinked.ts, thingOnNoThing): no live memory on it, no relation, nothing said to be
 * about it. The same definition as the Sky's "Entities standing alone", graph_look walk and mind_health. Connected is a thing some
 * relation names; the two need not add up to the whole, since a thing with memories but no relation is neither.
 */
export async function graphCounts(ctx: ScreenCtx): Promise<GraphCounts> {
  const about = await readMindFlag(ctx.env, "links");
  const row = await dbOf(ctx.env).one(
    `WITH linked AS (
       SELECT from_entity_id AS id FROM relations WHERE from_entity_id IS NOT NULL
       UNION
       SELECT to_entity_id FROM relations WHERE to_entity_id IS NOT NULL
     )
     SELECT count(*) AS entities, count(l.id) AS connected,
            count(*) FILTER (WHERE ${THING_LIVE("e")} AND ${thingOnNoThing("e", { about })}) AS alone,
            (SELECT count(*) FROM relations) AS relations
     FROM entities e LEFT JOIN linked l ON l.id = e.id`,
  );
  return { entities: num(row?.entities), connected: num(row?.connected), alone: num(row?.alone), relations: num(row?.relations) };
}

export type InstrumentState = "ok" | "watch" | "unknown";

export interface Instrument {
  key: string;
  label: string;
  state: InstrumentState;
  /** The reading in a line of plain words. */
  detail: string;
  numbers: Record<string, number | string | null>;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

function subconsciousAge(minutes: number | null): { status: string; state: InstrumentState } {
  if (minutes === null) return { status: "not run yet", state: "unknown" };
  if (minutes < 60) return { status: "fresh", state: "ok" };
  if (minutes < 120) return { status: "recent", state: "ok" };
  if (minutes < 360) return { status: "stale", state: "watch" };
  return { status: "very stale", state: "watch" };
}

export async function labView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const week = new Date(ctx.now.getTime() - 7 * DAY).toISOString();
  const [switches, memories, threads, graph, state, days, tick] = await Promise.all([
    readSwitches(ctx),
    memoryCounts(ctx),
    threadCounts(ctx),
    graphCounts(ctx),
    getSubconsciousState(ctx.env),
    weatherDays(ctx, 14),
    lastTick(ctx),
  ]);
  const [journals, events, spine, compass, lessons, predictions, dreams, drives] = await Promise.all([
    db.one(`SELECT count(*) FILTER (WHERE journal_type IS DISTINCT FROM 'reflection') AS total,
                  count(*) FILTER (WHERE journal_type IS DISTINCT FROM 'reflection' AND created_at > $1) AS week,
                  count(*) FILTER (WHERE journal_type = 'reflection') AS reflections FROM journals`, [week]),
    db.one(`SELECT count(*) AS total, count(*) FILTER (WHERE recorded_at > $1) AS week FROM events`, [week]),
    db.one(`SELECT count(*) AS c FROM identity WHERE archived_at IS NULL`),
    db.one(`SELECT count(*) AS c FROM compass`),
    db.one(`SELECT count(*) FILTER (WHERE status = 'kept') AS kept, count(*) FILTER (WHERE last_used_at > $1) AS used_week FROM lessons`, [week]),
    // The next due is the next to come; the overdue are said apart (round 2, fix 19; dashboard #15: "the next is due" a past day).
    db.one(`SELECT count(*) FILTER (WHERE status = 'open') AS open,
                   to_char(min(expect_by) FILTER (WHERE status = 'open' AND expect_by >= $1::date), 'YYYY-MM-DD') AS next_due,
                   count(*) FILTER (WHERE status = 'open' AND expect_by < $1::date) AS overdue,
                   to_char(min(expect_by) FILTER (WHERE status = 'open' AND expect_by < $1::date), 'YYYY-MM-DD') AS overdue_since
            FROM predictions`, [localDay(ctx.now, ctx.tz)]),
    db.one(`SELECT count(*) AS c, max(dream_date) AS last FROM dreams`),
    db.one(`SELECT count(*) AS c FROM drives WHERE enabled`),
  ]);
  const now = await weatherNow(ctx, days);

  const asOf = state?.as_of ? Date.parse(state.as_of) : NaN;
  const minutes = Number.isFinite(asOf) ? Math.max(0, Math.round((ctx.now.getTime() - asOf) / 60_000)) : null;
  const sub = subconsciousAge(minutes);
  const embeddingOn = isOn(switches, "external_embedding");

  const instruments: Instrument[] = [
    {
      key: "subconscious", label: "Subconscious", state: sub.state,
      detail: minutes === null ? "the daemon has not left a reading yet" : `${sub.status} · ${minutes} min ago`,
      numbers: { status: sub.status, age_minutes: minutes, processed_at: state?.processed_at ?? null },
    },
    {
      key: "database", label: "Database", state: "ok",
      detail: `${plural(graph.entities, "entity", "entities")} · ${plural(memories.total, "memory", "memories")}`,
      numbers: { entities: graph.entities, memories: memories.total, relations: graph.relations },
    },
    {
      key: "threads", label: "Threads", state: threads.stale >= 3 ? "watch" : "ok",
      detail: `${threads.open} open · ${threads.stale} stale`,
      numbers: { open: threads.open, stale: threads.stale, resolved: threads.resolved },
    },
    {
      key: "journals", label: "Journals", state: "ok",
      detail: `${num(journals?.total)} · ${num(journals?.week)} in 7 days`,
      // The mind's own; the daemon's reflections (its reading of the mind) are counted apart.
      numbers: { total: num(journals?.total), week: num(journals?.week), reflections: num(journals?.reflections) },
    },
    {
      key: "embedding", label: "Search by meaning",
      // Kept home is the mind's choice, not a fault: Home does not flag it, and neither does the Lab.
      state: memories.unembedded === 0 || !embeddingOn ? "ok" : "watch",
      detail: `${(memories.embeddable - memories.unembedded).toLocaleString("en-GB")} of ${memories.embeddable.toLocaleString("en-GB")} embedded`
        + (memories.unembedded > 0 && !embeddingOn ? " (kept home: search by meaning is off for this mind)" : ""),
      numbers: { embedded: memories.embeddable - memories.unembedded, total: memories.embeddable, unembedded: memories.unembedded, switched_on: embeddingOn ? 1 : 0 },
    },
    {
      key: "graph", label: "Graph", state: graph.alone === 0 ? "ok" : "watch",
      detail: `${graph.connected} of ${graph.entities} connected · ${graph.alone} alone`,
      numbers: { connected: graph.connected, alone: graph.alone, entities: graph.entities },
    },
    {
      key: "activity", label: "Activity", state: "ok",
      detail: `${memories.week} new memories · 7 days`,
      numbers: { memories_7d: memories.week, memories_today: memories.today },
    },
    {
      key: "compass", label: "Compass", state: "ok",
      detail: plural(num(compass?.c), "entry", "entries"),
      numbers: { entries: num(compass?.c) },
    },
  ];
  const watching = instruments.filter((i) => i.state === "watch").length;

  const gauge = state?.living_surface?.drives;
  const gaugeDrives = Array.isArray(gauge?.drives) ? gauge!.drives : [];
  const highest = gaugeDrives.reduce<{ name: string; level: number } | null>(
    (best, d) => (!best || d.level > best.level ? { name: d.display_name, level: d.level } : best), null);

  return {
    status: watching === 0 ? "all well" : `${watching} to look at`,
    instruments,
    counts: {
      entities: graph.entities,
      memories: { total: memories.total, live: memories.live, archived: memories.archived, superseded: memories.superseded },
      threads: { open: threads.open, resolved: threads.resolved, stale: threads.stale },
      episodes: { total: num(events?.total), week: num(events?.week) },
      spine: num(spine?.c),
      compass: num(compass?.c),
      lessons: { kept: num(lessons?.kept), used_week: num(lessons?.used_week) },
      predictions: {
        open: num(predictions?.open), next_due: (predictions?.next_due as string | null) ?? null,
        overdue: num(predictions?.overdue), overdue_since: (predictions?.overdue_since as string | null) ?? null,
      },
      weather: { days, now: now.word, fronts: now.front ? 1 : 0, running_days: now.running_days },
      dreams: {
        // A dream is made only while embeddings are on (its gathering walks vector space); its text voice is the
        // mind's separate choice (external_dreams): off, the dream is the template floor.
        dreaming: embeddingOn,
        model_voice: isOn(switches, "external_dreams"),
        total: num(dreams?.c),
        last_date: (dreams?.last as string | null) ?? null,
      },
      drives: { count: num(drives?.c), highest: highest ? { name: highest.name, level: Math.round(highest.level * 100) / 100 } : null },
    },
    last_tick: tick,
    next_tick_expected: nextTickAt(tick),
    tick_every_minutes: TICK_EVERY_MINUTES,
    unembedded_note: numOrNull(memories.unembedded) ? "Memories without a vector are found by words only until the daemon's backfill embeds them (20 a tick, when search by meaning is on)." : null,
  };
}
