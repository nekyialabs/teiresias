/**
 * The night's work as the dashboard reads it: one tick is one run of the daemon, its passes the rows
 * night_log keeps (a pass, whether it worked, how long, and its count where it has one: numbers
 * and names, never content; src/daemon/night-log.ts).
 *
 * night_log records only the passes that ran. A pass that is switched off, or has nothing to do
 * on a tick, leaves no row, so a tick here has no "skipped" passes to show: ok and failed are the
 * two states the record can tell apart.
 */

import { dbOf } from "../../db";
import { PASS } from "../../daemon/night-log";
import { MAX_OFFSET, ScreenError, iso, num, numOrNull, type ScreenCtx } from "./common";

/** How often the daemon ticks, in minutes (docs/ARCHITECTURE.md, "The daemon"). */
export const TICK_EVERY_MINUTES = 30;

export interface TickPass {
  pass: string;
  status: "ok" | "fail";
  ms: number | null;
  /** The pass's count, where it has one. */
  n: number | null;
  /** A row the pass made (a dream's id), where it made one. */
  ref: number | null;
  /** A short note in numbers and names, never content. */
  note: string | null;
}

export interface Tick {
  at: string;
  /** The tick ran in the night window (22:00 to 05:00 in the mind's zone). */
  night: boolean;
  passes: number;
  passes_ok: number;
  passes_failed: number;
  ms: number;
  /** What the tick did, in a line, from the counts of its passes; null when it counted nothing. */
  notes: string | null;
  detail: TickPass[];
}

/** What a pass's count means, by the names the tick gives runPass (night-log.ts PASS). */
const COUNTED: Record<string, [one: string, many: string]> = {
  [PASS.consolidation]: ["group gathered", "groups gathered"],
  [PASS.reflection]: ["reflection written", "reflections written"],
  [PASS.dream]: ["dream composed", "dreams composed"],
  [PASS.redolence]: ["older memory rose", "older memories rose"],
  [PASS.archive]: ["memory moved to the deep", "memories moved to the deep"],
  [PASS.husks]: ["husk demoted", "husks demoted"],
  [PASS.proposals]: ["offer made to tend", "offers made to tend"],
  [PASS.backfill]: ["row embedded", "rows embedded"],
  [PASS.parity]: ["row to look at", "rows to look at"],
  [PASS.ledgerAudit]: ["change with no reason kept", "changes with no reason kept"],
  [PASS.ageing]: ["memory offered unprompted", "memories offered unprompted"],
  [PASS.commitments]: ["commitment found", "commitments found"],
  [PASS.nightLinks]: ["pair weighed", "pairs weighed"],
  [PASS.linkFade]: ["link lowered in rank", "links lowered in rank"],
  [PASS.lessons]: ["lesson drafted", "lessons drafted"],
  // worded: Simon, 30 Nov 2026 (from Fable's draft) (round 2, fix 19; dashboard #12: these four were "ran; nothing to count")
  [PASS.meaning]: ["memory placed in the picture", "memories placed in the picture"],
  [PASS.cueHubs]: ["memory weighed for commonness", "memories weighed for commonness"],
  [PASS.cuePassages]: ["long memory cut into passages", "long memories cut into passages"],
  [PASS.names]: ["name link written", "name links written"],
  // worded: DRAFT (Fable), awaiting Simon
  [PASS.cueIndex]: ["memory mapped into the index", "memories mapped into the index"],
};

const CITE_GUARD = /^Cite guard: (.+) \(([a-z_][a-z0-9_]*)\)$/;

function noteFor(pass: string, ok: boolean, n: number | null): string | null {
  const cite = CITE_GUARD.exec(pass);
  if (cite) return `the cite guard refused ${cite[1]} (${cite[2]})`;
  const words = COUNTED[pass];
  if (n === null) return ok ? null : "failed; the cause is in the server log";
  // A count with no words of its own is still a count: said as one, never "nothing to count".
  const counted = words ? `${n} ${n === 1 ? words[0] : words[1]}` : `${n} counted`;
  return ok ? counted : `failed; ${counted} before it stopped`;
}

/** The ticks, newest first: `size` of them from `page` (1 is the newest), each with its passes. */
export async function readTicks(ctx: ScreenCtx, page: number, size: number): Promise<{ total: number; ticks: Tick[] }> {
  if ((page - 1) * size > MAX_OFFSET) throw new ScreenError(400, `page is too far in: this view reaches no further than row ${MAX_OFFSET.toLocaleString("en-GB")}.`);
  const db = dbOf(ctx.env);
  const [{ c: total }, heads] = await Promise.all([
    db.one<{ c: string }>(`SELECT count(DISTINCT tick_at) AS c FROM night_log`).then((r) => r ?? { c: "0" }),
    db.many<{ tick_at: unknown; night: boolean }>(
      `SELECT tick_at, bool_or(night) AS night FROM night_log GROUP BY tick_at ORDER BY tick_at DESC LIMIT $1 OFFSET $2`,
      [size, (page - 1) * size],
    ),
  ]);
  if (!heads.length) return { total: num(total), ticks: [] };
  const at = heads.map((h) => iso(h.tick_at) as string);
  const rows = await db.many<{ tick_at: unknown; pass: string; ok: boolean; ms: number | null; n: number | null; ref_id: string | null }>(
    `SELECT tick_at, pass, ok, ms, n, ref_id FROM night_log WHERE tick_at = ANY($1::timestamptz[]) ORDER BY tick_at DESC, id`,
    [at],
  );
  const byTick = new Map<string, Tick>();
  for (const h of heads) {
    const key = iso(h.tick_at) as string;
    byTick.set(key, { at: key, night: h.night === true, passes: 0, passes_ok: 0, passes_failed: 0, ms: 0, notes: null, detail: [] });
  }
  const notes = new Map<string, string[]>();
  for (const r of rows) {
    const key = iso(r.tick_at) as string;
    const tick = byTick.get(key);
    if (!tick) continue;
    const n = numOrNull(r.n);
    const note = noteFor(r.pass, r.ok, n);
    tick.detail.push({
      pass: r.pass, status: r.ok ? "ok" : "fail", ms: numOrNull(r.ms), n, ref: numOrNull(r.ref_id), note,
    });
    // A cite guard row is a note on the pass it refused, not a pass of its own.
    if (CITE_GUARD.test(r.pass)) continue;
    tick.passes++;
    if (r.ok) tick.passes_ok++; else tick.passes_failed++;
    tick.ms += num(r.ms);
    if (note && r.ok && n) notes.set(key, [...(notes.get(key) ?? []), note]);
  }
  for (const [key, list] of notes) byTick.get(key)!.notes = list.slice(0, 4).join(" · ");
  return { total: num(total), ticks: heads.map((h) => byTick.get(iso(h.tick_at) as string)!) };
}

/** The newest tick, or null before the daemon has ever run. */
export async function lastTick(ctx: ScreenCtx): Promise<Tick | null> {
  return (await readTicks(ctx, 1, 1)).ticks[0] ?? null;
}

/** When the next tick is expected: the last one plus the interval. An estimate: the timer lives outside the database. */
export function nextTickAt(last: Tick | null): string | null {
  if (!last) return null;
  return new Date(Date.parse(last.at) + TICK_EVERY_MINUTES * 60_000).toISOString();
}
