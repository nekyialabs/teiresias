/**
 * Home: one card for a mind. The house assembles the cards of all its minds
 * (handlers/screens.ts, GET /api/admin/pride/home); this is one mind's.
 */

import { dbOf } from "../../db";
import { EMBEDDING_PROVIDER_KEY } from "../../shared/embedding-models";
import { retirementDay, retirementOf } from "../../shared/embedding-providers";
import { CALL_FAILED_SQL, iso, isOn, mindFace, num, readSwitches, type ScreenCtx } from "./common";
import { memoryCounts, threadCounts, startOfToday } from "./lab";
import { TICK_EVERY_MINUTES, lastTick } from "./night";
import { presence } from "./room";
import { weatherNow } from "./weather";

/** A tick this many intervals late is something to look at: the scheduler's own bar (src/local/scheduler.ts status, "late" after two intervals with nothing done). */
export const LATE_TICKS = 2;

export interface Attention {
  kind: "tick_failed" | "tick_late" | "tick_never" | "embedder_retiring" | "threads_stale" | "unembedded" | "calls_failed";
  text: string;
}

export async function homeCard(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const today = await startOfToday(ctx);
  const [face, here, weather, memories, threads, tick, switches, landing, failed, born] = await Promise.all([
    mindFace(ctx), presence(ctx), weatherNow(ctx), memoryCounts(ctx), threadCounts(ctx), lastTick(ctx), readSwitches(ctx),
    db.one(`SELECT l.landed_at, l.model, (SELECT g.client FROM landing_log g WHERE g.landing_id = l.id LIMIT 1) AS client FROM landings l ORDER BY l.id DESC LIMIT 1`),
    db.one(`SELECT count(*) AS c FROM tool_log WHERE at >= $1 AND ${CALL_FAILED_SQL}`, [today]),
    databaseBorn(ctx),
  ]);

  const attention: Attention[] = [];
  if (tick && tick.passes_failed > 0) {
    const names = tick.detail.filter((p) => p.status === "fail").map((p) => p.pass).slice(0, 3).join(", ");
    attention.push({ kind: "tick_failed", text: `${tick.passes_failed} ${tick.passes_failed === 1 ? "pass" : "passes"} failed at the last tick (${names}).` });
  }
  if (tick) {
    const lateBy = Math.floor((ctx.now.getTime() - Date.parse(tick.at)) / 60_000);
    if (lateBy > TICK_EVERY_MINUTES * LATE_TICKS) {
      attention.push({ kind: "tick_late", text: `The daemon has not ticked for ${Math.floor(lateBy / 60)} h ${lateBy % 60} min.` });
    }
  }
  // No tick at all: the daemon has never run for this mind (not scheduled, or failing before it writes). A database younger than the
  // late bar is a mind just made, whose first tick is still to come; one whose age cannot be read is not flagged.
  if (!tick && born) {
    const age = Math.floor((ctx.now.getTime() - born.getTime()) / 60_000);
    if (age > TICK_EVERY_MINUTES * LATE_TICKS) {
      attention.push({ kind: "tick_never", text: `The daemon has never ticked for this mind (its database was made ${Math.floor(age / 60)} h ${age % 60} min ago).` });
    }
  }
  // An embedder the service retires: only a mind that sends its words out uses it, so only that one is told.
  const retiring = isOn(switches, "external_embedding") ? retirementOf(switches.get(EMBEDDING_PROVIDER_KEY)?.value, ctx.now) : null;
  if (retiring) {
    const day = retirementDay(retiring.retiresOn);
    const move = `teiresias embedder move --mind ${ctx.slug} --to ${retiring.moveTo}`;
    attention.push({
      kind: "embedder_retiring",
      text: retiring.retired
        ? `Its embedder (${retiring.model}) was retired on ${day}: new memories get no vector and search by meaning fails. Move it: ${move}.`
        : `Its embedder (${retiring.model}) is retired on ${day}. Move it before then: ${move}.`,
    });
  }
  if (threads.stale >= 3) attention.push({ kind: "threads_stale", text: `${threads.stale} open threads have not been touched for a week.` });
  // A mind that keeps its embedding at home is not "waiting for a vector": it chose to have none.
  if (memories.unembedded > 0 && isOn(switches, "external_embedding")) {
    attention.push({ kind: "unembedded", text: `${memories.unembedded} memories are waiting for a vector.` });
  }
  const failedToday = num(failed?.c);
  if (failedToday > 0) attention.push({ kind: "calls_failed", text: `${failedToday} tool ${failedToday === 1 ? "call" : "calls"} failed today.` });

  return {
    mind: face,
    ...here,
    weather: {
      word: weather.word, source: weather.source, as_of: weather.as_of, stale: weather.stale,
      running_days: weather.running_days, from_feelings: weather.from_feelings,
      unavailable: weather.unavailable, too_few: weather.too_few,
    },
    last_landing: landing ? { at: iso(landing.landed_at), model: landing.model ?? null, client: landing.client ?? null } : null,
    // The memories they can reach: live, not the deep, the replaced or the night's gists' rows past (round 2, X6). Today and
    // the week count what they wrote (memoryCounts), not the gists the night wrote.
    memories: { total: memories.live, today: memories.today, week: memories.week },
    threads_open: threads.open,
    last_tick: tick && { at: tick.at, passes: tick.passes, passes_failed: tick.passes_failed },
    attention,
  };
}

/** When this mind's database was made: its first migration. Null when that cannot be read (no table, no row, an error). */
async function databaseBorn(ctx: ScreenCtx): Promise<Date | null> {
  try {
    const row = await dbOf(ctx.env).one<{ born: unknown }>(`SELECT min(applied_at) AS born FROM schema_migrations`);
    const at = row?.born instanceof Date ? row.born : typeof row?.born === "string" ? new Date(row.born) : null;
    return at && Number.isFinite(at.getTime()) ? at : null;
  } catch {
    return null;
  }
}
