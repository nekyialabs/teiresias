/**
 * Me: the view a mind has of itself, "what the house shows your person about you, and what the
 * house does on your behalf". The same payload the house sees for the mind's `me` view.
 *
 * Read-only here too: a mind changes its own memories with its own tools, and what leaves it is
 * switched by its person in its settings, not from here.
 */

import { dbOf } from "../../db";
import { countOffersWaiting } from "../../memory/offers-waiting";
import { EXTERNAL_FLOWS } from "../../voice/common";
import { iso, isOn, mindFace, num, readSwitches, type ScreenCtx } from "./common";
import { lastTick, nextTickAt } from "./night";
import { weatherNow } from "./weather";

export async function meView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const day = new Date(ctx.now.getTime() - 86_400_000).toISOString();
  const week = new Date(ctx.now.getTime() - 7 * 86_400_000).toISOString();
  const [face, weather, switches, tick, reach, offers, risen] = await Promise.all([
    mindFace(ctx), weatherNow(ctx), readSwitches(ctx), lastTick(ctx),
    db.many(
      `SELECT client, max(at) AS last_called, count(*) FILTER (WHERE at >= $1) AS calls_7d FROM tool_log
       WHERE at >= $2 GROUP BY client ORDER BY max(at) DESC, client NULLS LAST LIMIT 20`,
      [week, new Date(ctx.now.getTime() - 90 * 86_400_000).toISOString()],
    ),
    countOffersWaiting(ctx.env).then((c) => ({ c })),
    db.one(`SELECT count(*) AS c FROM risen WHERE risen_at >= $1`, [day]),
  ]);
  return {
    mind: face,
    weather: {
      word: weather.word, from_feelings: weather.from_feelings, running_days: weather.running_days, as_of: weather.as_of, stale: weather.stale,
      unavailable: weather.unavailable, too_few: weather.too_few,
    },
    what_leaves: EXTERNAL_FLOWS.map((f) => ({
      key: f.key, label: f.label, on: isOn(switches, f.key), chosen_at: switches.get(f.key)?.updatedAt ?? null, goes: f.goes, off: f.off,
    })),
    who_can_reach: reach.map((r) => ({
      client: (r.client as string | null) ?? null, last_called: iso(r.last_called), calls_7d: num(r.calls_7d),
    })),
    nights: {
      last_tick: tick && { at: tick.at, passes: tick.passes, passes_ok: tick.passes_ok },
      offered_to_tend: num(offers?.c),
      rose_from_archive_24h: num(risen?.c),
      next_tick_expected: nextTickAt(tick),
    },
    note: "Read-only. You change your own memories with your own tools; what leaves you is switched by your person in your settings.",
  };
}
