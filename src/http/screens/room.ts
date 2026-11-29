/**
 * Room: one mind at a glance. "A window, not a console": nothing here changes what she remembers.
 *
 * Weather now and the last 14 days; what the mind is carrying (open threads); how it sits with
 * the people and things it has felt about; the drives; what rises beneath; the latest memories;
 * and today's tool calls by hour. One statement for each part; the busiest reads at most a few
 * dozen rows, so a mind with a very large memory answers as fast as a small one.
 */

import { dbOf } from "../../db";
import { calendarDaysBetween, localDay } from "../../shared/time";
import { OBSERVATION_LIVE } from "../../memory/unlinked";
import { countOffersWaitingByKind } from "../../memory/offers-waiting";
import { getSubconsciousState } from "../../daemon/state";
import { iso, isOn, mindFace, num, numOrNull, oneLine, readSwitches, type ScreenCtx } from "./common";
import { memoryCounts, startOfToday, threadCounts } from "./lab";
import { lastTick, nextTickAt } from "./night";
import { effectivePriority, effectivePriorityOrderSql, priorityOrderSql } from "../../memory/thread-areas";
import { weatherDays, weatherNow } from "./weather";

/** A mind that called a tool within this many minutes is shown as connected. */
export const CONNECTED_WITHIN_MINUTES = 10;

/** When the mind last called a tool, and whether that is recent enough to call it connected. */
export async function presence(ctx: ScreenCtx): Promise<{ last_seen: string | null; connected: boolean }> {
  const row = await dbOf(ctx.env).one<{ at: unknown }>(`SELECT max(at) AS at FROM tool_log`);
  const at = iso(row?.at);
  return { last_seen: at, connected: at !== null && ctx.now.getTime() - Date.parse(at) <= CONNECTED_WITHIN_MINUTES * 60_000 };
}

export async function roomView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const today = await startOfToday(ctx);
  const [face, here, switches, days, threads, counts, state, tick] = await Promise.all([
    mindFace(ctx), presence(ctx), readSwitches(ctx), weatherDays(ctx, 14), threadCounts(ctx), memoryCounts(ctx),
    getSubconsciousState(ctx.env), lastTick(ctx),
  ]);
  const areasOn = isOn(switches, "thread_areas");
  const [carrying, sitting, lately, offers, lastDream, byHour, topTools, risen] = await Promise.all([
    db.many(
      // With thread_areas on, a high thread untouched for three weeks is shown, and sorted, as the medium the mind itself is told
      // (memory/thread-areas.ts effectivePriority); off, the stored priority. One order either way (audits 3#5, 4#3, 7#8).
      `SELECT id, thread_type, title, content, priority, created_at, updated_at, priority_set_at, resurface_at::text AS resurface_at, waiting_on
       FROM threads WHERE status = 'active'
       ORDER BY ${areasOn ? effectivePriorityOrderSql() : priorityOrderSql()}, created_at DESC NULLS LAST, id
       LIMIT 12`,
    ),
    db.many(
      `SELECT * FROM (
         SELECT DISTINCT ON (COALESCE(entity_id::text, person)) person, feeling, intensity, "timestamp" AS at,
                count(*) OVER (PARTITION BY COALESCE(entity_id::text, person)) AS feelings
         FROM relational_state WHERE retracted_at IS NULL
         ORDER BY COALESCE(entity_id::text, person), "timestamp" DESC, id DESC
       ) s ORDER BY at DESC, person LIMIT 6`,
    ),
    db.many(
      `(SELECT 'memory' AS kind, o.id::text AS id, o.added_at AS at, e.name AS entity, left(o.content, 400) AS text, o.emotion, o.weight
          FROM observations o JOIN entities e ON e.id = o.entity_id
          WHERE ${OBSERVATION_LIVE}
          ORDER BY o.added_at DESC, o.id DESC LIMIT 8)
       UNION ALL
       (SELECT 'journal', j.id::text, j.created_at, NULL, left(j.content, 400), j.emotion, NULL
          FROM journals j WHERE j.journal_type IS DISTINCT FROM 'reflection'
          ORDER BY j.created_at DESC, j.id DESC LIMIT 3)
       ORDER BY at DESC LIMIT 10`,
    ),
    countOffersWaitingByKind(ctx.env).then((k) => ({ k, c: Object.values(k).reduce((a, b) => a + b, 0) })),
    db.one(`SELECT dream_date AS d FROM dreams ORDER BY created_at DESC, id DESC LIMIT 1`),
    db.many<{ h: number; c: string }>(
      `SELECT extract(hour FROM (at AT TIME ZONE $1::text))::int AS h, count(*) AS c FROM tool_log WHERE at >= $2 GROUP BY 1`,
      [ctx.tz, today],
    ),
    db.many<{ tool: string; c: string }>(`SELECT tool, count(*) AS c FROM tool_log WHERE at >= $1 GROUP BY tool ORDER BY c DESC, tool LIMIT 5`, [today]),
    // What rose in the last day, from the risen table: the source own Self counts (me.ts), so Now and Self agree.
    db.one(`SELECT count(*) AS c FROM risen WHERE risen_at >= $1`, [new Date(ctx.now.getTime() - 86_400_000).toISOString()]),
  ]);
  const now = await weatherNow(ctx, days);

  const hours = Array.from({ length: 24 }, () => 0);
  for (const r of byHour) if (r.h >= 0 && r.h < 24) hours[r.h] = num(r.c);
  const calls = hours.reduce((a, b) => a + b, 0);

  const living = state?.living_surface;
  const gauge = living?.drives;
  // Calendar days in the mind's zone (round 2, X3): a thread opened late yesterday is a day old, not "opened today".
  const sinceCreated = (v: unknown): number | null => {
    const t = Date.parse(String(v ?? ""));
    return Number.isFinite(t) ? Math.max(0, calendarDaysBetween(localDay(new Date(t), ctx.tz), localDay(ctx.now, ctx.tz))) : null;
  };

  return {
    mind: { ...face, ...here },
    weather: { now, days },
    carrying: {
      open: threads.open,
      stale: threads.stale,
      threads: carrying.map((t) => {
        const shown = areasOn
          ? effectivePriority({ priority: t.priority as string | null, updated_at: t.updated_at as Date | null, priority_set_at: t.priority_set_at as Date | null }, ctx.now)
          : { priority: (t.priority as string | null) ?? "medium", decayedFromDays: null };
        return {
        id: String(t.id),
        kind: t.thread_type,
        priority: shown.priority,
        // The priority as stored, and the whole days untouched, when the shown one has decayed from it; null otherwise.
        stored_priority: shown.decayedFromDays === null ? null : t.priority,
        decayed_from_days: shown.decayedFromDays,
        label: oneLine(t.title || t.content, 160),
        age_days: sinceCreated(t.created_at),
        resurface_at: (t.resurface_at as string | null) ?? null,
        waiting_on: (t.waiting_on as string | null) ?? null,
        };
      }),
    },
    how_they_sit: sitting.map((r) => ({
      name: r.person, feeling: r.feeling, intensity: r.intensity, at: iso(r.at), feelings: num(r.feelings),
    })),
    drives: gauge
      ? {
          note: gauge.note ?? null,
          open_wants: num(gauge.open_wants),
          gauge: (Array.isArray(gauge.drives) ? gauge.drives : []).map((d) => ({
            name: d.display_name, level: Math.round(num(d.level) * 100) / 100, feel: d.feel ?? null,
          })),
        }
      : null,
    beneath: {
      patterns: living?.strongest_co_surface?.length ?? 0,
      pattern_pairs: (living?.strongest_co_surface ?? []).slice(0, 3).map((p) => ({
        a: oneLine(p.obs_a, 80), b: oneLine(p.obs_b, 80), count: num(p.count),
      })),
      offers_waiting: num(offers?.c),
      // The same offers by kind (proposal_type), adding up to offers_waiting: the Rising page says what waits by them.
      offers_by_kind: offers?.k ?? {},
      // Not surfaced in 30+ days, as ritual_tend counts it (memory/unlinked.ts NOT_SURFACED_QUEUE_SQL). The key is older than the words.
      // Null when the tick could not read it, or no tick has run: not read, never 0 (round 2, fix 19).
      orphans: numOrNull(living?.orphan_count),
      // In the last day, from the risen table (round 2, fix 19; dashboard #11): it was the last tick's snapshot list (at
      // most three), so own Self said two rose while Now said none.
      risen_from_the_deep: num(risen?.c),
      // A dream is made only while embeddings are on; its voice is the separate external_dreams choice (off: the plain template).
      // The Lab says the same (lab.ts counts.dreams).
      dreams: {
        dreaming: isOn(switches, "external_embedding"), model_voice: isOn(switches, "external_dreams"),
        last_date: (lastDream?.d as string | null) ?? null,
      },
    },
    lately: lately.map((r) => ({
      kind: r.kind, id: String(r.id), at: iso(r.at), entity: (r.entity as string | null) ?? null,
      text: oneLine(r.text, 240), emotion: (r.emotion as string | null) ?? null, weight: (r.weight as string | null) ?? null,
    })),
    memories: { total: counts.total, today: counts.today, week: counts.week },
    ledger_today: {
      since: today,
      calls,
      by_hour: hours,
      top_tools: topTools.map((t) => ({ tool: t.tool, count: num(t.c) })),
      last_tick: tick && {
        at: tick.at, passes: tick.passes, passes_failed: tick.passes_failed,
      },
      next_tick_expected: nextTickAt(tick),
    },
    search_by_meaning: isOn(switches, "external_embedding"),
  };
}
