/**
 * The name pass (links round 2; docs/links.md): at night, read the mind's own memories for the names and aliases of its things and link
 * them as low-weight mentions.
 *
 * Most of a mind's journals, wants and predictions name something it already has, by name or alias, and a plain word match can link
 * them. Matching a name needs no meaning, so code decides it alone: no model is asked and nothing leaves the box. The scanner
 * (memory/name-scan.ts) says which things a text names and which names it skips (too short, a common English word, shared by two things,
 * the mind's own self); the reading of rows and things is memory/name-links.ts.
 *
 * Only for a mind with BOTH `links` and `link_names` on (the stage asks; the pass asks again): with either off nothing is read or
 * written. And only for a mind with a self anchor (mind_self): without one the mind's own name, which is in nearly every row, would be
 * linked everywhere, so the pass does not run (reason "no-self") until a self is anchored. A link it writes stands at once: confirmed, no
 * confirmer, role mentions, known_as derived, written_by daemon:names, at ABOUT_DERIVED_MENTION_WEIGHT (putAbout standing: true). It
 * counts straight away and the mind can decline it. A row already there, the mind's own, an offer, or one the mind declined, is never
 * touched, so a pass cannot overrule the mind nor write a no again.
 *
 * Bounded and resumable, as the cue's hubs are (daemon/cue-hubs.ts):
 *   - the kinds in NAME_PASS_KINDS (journals, observations, events, lessons, predictions, wants, threads, tensions): only live rows
 *     (the tests memory/unlinked.ts uses), an observation never linked to the thing it is filed on;
 *   - a batch of NAME_PASS_BATCH rows is read, scanned and written in ONE short transaction, with its cursor, so a killed pass loses at
 *     most the batch in flight and never leaves a cursor past rows it did not write;
 *   - at most NAME_PASS_PER_NIGHT rows per mind per local night (name_pass_run.night, night_rows), however many ticks the night has,
 *     and at most NAME_PASS_TICK_MS of one tick.
 *
 * Two walks, so a mind that adds a thing most days is never starved of its newer rows (migration 0014):
 *   - FORWARD (name_pass_cursor.after_key): the last row read, per kind. Never reset. Each night it is read first: at the start,
 *     everything, oldest first; afterwards only what is new. The order is exact (the id, or for threads and tensions, whose ids are text,
 *     created_at then id), so a row made in the same second as the cursor's is not skipped.
 *   - A LAP, when the set of names changes (a new thing, an alias, a rename, a merge, an archived thing, a moved self anchor: the
 *     fingerprint in name_pass_run.names_hash). The rows the forward walk had already passed are read again, with the names as they are
 *     now, from what is left of the night after the forward walk, with cursors of its own (lap_after, up to lap_until, the forward cursor
 *     when the lap began). Another change during a lap does not restart it: it marks lap_pending, and one more lap runs when this one is
 *     done. The night log line and the dry run say a lap is in progress.
 * A row whose words are edited later, or that becomes live behind a cursor (a lesson kept long after it was made, an observation rescued
 * from the deep), is not read again until the names next change. Its night-log line is counts only: no text and no name.
 */

import { dbOf } from "../db";
import type { Env } from "../types";
import { withTx } from "../memory/tx";
import { NAME_PASS_ACTOR, putAboutMany, type PutAbout } from "../memory/memory-entities";
import { buildNameScanner } from "../memory/name-scan";
import { loadScanThings, readRowsAfter, thingsNamedBy, type NameKind } from "../memory/name-links";
import { NAME_PASS_BATCH, NAME_PASS_KINDS, NAME_PASS_PER_NIGHT, NAME_PASS_TICK_MS, ABOUT_DERIVED_MENTION_WEIGHT } from "../shared/constants";
import { readNamePassOn } from "../shared/mind-settings";
import { nightDateFor, mindTimeZone } from "../shared/time";

export interface NamePassOptions {
  perNight?: number;
  batch?: number;
  tickMs?: number;
}

export interface NamePassResult {
  /** The pass did not run (nothing was read); `reason` says why. */
  off: boolean;
  /** "switch": link_names or links is off. "no-self": the mind has no self anchor (mind_self), and its own name would be linked in nearly every row. */
  reason: "switch" | "no-self" | null;
  /** Rows read in this run: the forward walk's and the lap's. */
  rows: number;
  forwardRows: number;
  lapRows: number;
  /** Links written in this run. */
  written: number;
  /** Named things that already had a row (the mind's, an offer, a declined one, one that stands): left alone. */
  alreadyThere: number;
  /** Why it stopped. */
  stoppedBy: "done" | "nightly-cap" | "tick-time";
  /** Rows read so far tonight (this run included). */
  tonight: number;
  /** The set of names changed since the last run: a rescan lap began, or (one was on) one more was marked as needed. */
  namesChanged: boolean;
  /** A rescan lap is in progress after this run, and whether one more waits. */
  lapActive: boolean;
  lapPending: boolean;
  ms: number;
}

const result = (started: number, over: Partial<NamePassResult>): NamePassResult => ({
  off: false, reason: null, rows: 0, forwardRows: 0, lapRows: 0, written: 0, alreadyThere: 0, stoppedBy: "done", tonight: 0,
  namesChanged: false, lapActive: false, lapPending: false, ms: Date.now() - started, ...over,
});

export async function runNamePass(env: Env, now: Date = new Date(), options: NamePassOptions = {}): Promise<NamePassResult> {
  const started = Date.now();
  // Asked again here as well as by the stage: a pass called by anything else is still behind both switches.
  if (!(await readNamePassOn(env))) return result(started, { off: true, reason: "switch" });
  const db = dbOf(env);
  const perNight = options.perNight ?? NAME_PASS_PER_NIGHT;
  const batch = options.batch ?? NAME_PASS_BATCH;
  const tickMs = options.tickMs ?? NAME_PASS_TICK_MS;

  const { things, anchored, allow } = await loadScanThings(db);
  // Without a self anchor its own name would be linked in nearly every row. Not run, and nothing is kept.
  if (!anchored) return result(started, { off: true, reason: "no-self" });
  const scanner = buildNameScanner(things, { allow });

  // The night's progress: a new night (22:00 to 05:00, keyed as a dream is: from 22:00 it is the next date) starts the count again.
  const night = nightDateFor(now, mindTimeZone(env));
  await db.exec(`INSERT INTO name_pass_run (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  await db.exec(`UPDATE name_pass_run SET night = $1::date, night_rows = 0 WHERE id = 1 AND night IS DISTINCT FROM $1::date`, [night]);
  const run = await db.one<{ names_hash: string | null; night_rows: number }>(`SELECT names_hash, night_rows FROM name_pass_run WHERE id = 1`);
  let tonight = Number(run?.night_rows ?? 0);

  // The set of names changed: a lap, or a mark that one more is needed. The forward cursors are never touched.
  let namesChanged = false;
  if (run?.names_hash !== scanner.hash) {
    const first = run?.names_hash === null || run?.names_hash === undefined;
    await withTx(env, async (tx) => {
      const lap = await tx.one<{ lap_active: boolean }>(`SELECT lap_active FROM name_pass_run WHERE id = 1 FOR UPDATE`);
      if (first) {
        // Nothing has been read under an earlier set: the forward walk covers every row with this one.
        await tx.exec(`UPDATE name_pass_run SET names_hash = $1, rounds = rounds + 1, started_at = now(), updated_at = now() WHERE id = 1`, [scanner.hash]);
      } else if (lap?.lap_active) {
        await tx.exec(`UPDATE name_pass_run SET names_hash = $1, rounds = rounds + 1, lap_pending = true, updated_at = now() WHERE id = 1`, [scanner.hash]);
      } else {
        await startLap(tx, scanner.hash);
      }
    });
    namesChanged = !first;
  }

  // No usable name (every one is skipped, or there are no things): there is nothing to match, so no row is read and no cursor moves.
  // The first name that arrives is a new set and starts a lap over what was passed.
  if (scanner.kept === 0) {
    const s = await lapState();
    return result(started, { tonight, namesChanged, lapActive: s.active, lapPending: s.pending });
  }

  const cursors = new Map((await db.many<{ mem_table: string; after_key: string; lap_after: string | null; lap_until: string | null }>(
    `SELECT mem_table, after_key, lap_after, lap_until FROM name_pass_cursor`)).map((r) => [r.mem_table, r]));

  let forwardRows = 0;
  let lapRows = 0;
  let written = 0;
  let alreadyThere = 0;
  let stoppedBy: NamePassResult["stoppedBy"] = "done";

  /** What stops the run now, or null. */
  const stop = (): NamePassResult["stoppedBy"] | null =>
    tonight >= perNight ? "nightly-cap" : Date.now() - started >= tickMs ? "tick-time" : null;

  /** One batch of a kind: read after `after` (up to `until`), scan, write the links and the cursor in one transaction. Null when there is no row. */
  async function readBatch(kind: NameKind, after: string | null, until: string | null, room: number, lap: boolean): Promise<{ n: number; last: string } | null> {
    const found = await readRowsAfter(db, kind, after, room, until);
    if (!found.length) return null;
    const last = found[found.length - 1].key;
    const planned = found.map((row) => ({ row, hits: thingsNamedBy(scanner, row).hits }));
    let wrote = 0;
    let there = 0;
    await withTx(env, async (tx) => {
      const puts: PutAbout[] = [];
      for (const p of planned) {
        for (const entityId of p.hits) {
          puts.push({
            mem: { table: kind, id: p.row.id }, entityId, weight: ABOUT_DERIVED_MENTION_WEIGHT, explicit: false, actor: NAME_PASS_ACTOR, standing: true,
          });
        }
      }
      // One set-based write for the batch (the same rows putAbout writes one by one: see putAboutMany).
      for (const r of await putAboutMany(tx, puts)) {
        if (r === "added") wrote++; else there++;
      }
      if (lap) await tx.exec(`UPDATE name_pass_cursor SET lap_after = $2, updated_at = now() WHERE mem_table = $1`, [kind, last]);
      else {
        await tx.exec(
          `INSERT INTO name_pass_cursor (mem_table, after_key, updated_at) VALUES ($1, $2, now())
           ON CONFLICT (mem_table) DO UPDATE SET after_key = EXCLUDED.after_key, updated_at = now()`, [kind, last]);
      }
      await tx.exec(`UPDATE name_pass_run SET night_rows = night_rows + $1, updated_at = now() WHERE id = 1`, [found.length]);
    });
    tonight += found.length;
    written += wrote;
    alreadyThere += there;
    return { n: found.length, last };
  }

  // 1. Forward: new rows first, always, before any lap.
  forward: for (const kind of NAME_PASS_KINDS as readonly NameKind[]) {
    for (;;) {
      const s = stop();
      if (s) { stoppedBy = s; break forward; }
      const room = Math.min(batch, perNight - tonight);
      const got = await readBatch(kind, cursors.get(kind)?.after_key ?? null, null, room, false);
      if (!got) break;
      cursors.set(kind, { mem_table: kind, after_key: got.last, lap_after: cursors.get(kind)?.lap_after ?? null, lap_until: cursors.get(kind)?.lap_until ?? null });
      forwardRows += got.n;
      if (got.n < room) break;
    }
  }

  // 2. The lap, with what the forward walk left of the night: each kind from lap_after to lap_until.
  if (stoppedBy === "done") {
    lap: for (const kind of NAME_PASS_KINDS as readonly NameKind[]) {
      const c = cursors.get(kind);
      if (!c || c.lap_until === null) continue;
      let after = c.lap_after;
      for (;;) {
        const s = stop();
        if (s) { stoppedBy = s; break lap; }
        const room = Math.min(batch, perNight - tonight);
        const got = await readBatch(kind, after, c.lap_until, room, true);
        if (!got) break;
        after = got.last;
        lapRows += got.n;
        if (got.n < room) break;
      }
      // This kind's lap is done: it read to the end.
      await db.exec(`UPDATE name_pass_cursor SET lap_after = NULL, lap_until = NULL WHERE mem_table = $1`, [kind]);
      cursors.set(kind, { ...c, lap_after: null, lap_until: null });
    }
  }

  // 3. A lap that has nothing left to read is over; if the names changed during it, one more begins.
  let state = await lapState();
  if (state.active && !(await db.one(`SELECT 1 AS one FROM name_pass_cursor WHERE lap_until IS NOT NULL`))) {
    await withTx(env, async (tx) => {
      const r = await tx.one<{ lap_pending: boolean }>(`SELECT lap_pending FROM name_pass_run WHERE id = 1 FOR UPDATE`);
      if (r?.lap_pending) await startLap(tx, null);
      else await tx.exec(`UPDATE name_pass_run SET lap_active = false, updated_at = now() WHERE id = 1`);
    });
    state = await lapState();
  }
  return result(started, {
    rows: forwardRows + lapRows, forwardRows, lapRows, written, alreadyThere, stoppedBy, tonight, namesChanged, lapActive: state.active, lapPending: state.pending,
  });

  async function lapState(): Promise<{ active: boolean; pending: boolean }> {
    const s = await db.one<{ lap_active: boolean; lap_pending: boolean }>(`SELECT lap_active, lap_pending FROM name_pass_run WHERE id = 1`);
    return { active: s?.lap_active === true, pending: s?.lap_pending === true };
  }
}

/**
 * Begin a lap over the rows the forward walk has passed: each kind's lap runs from the start to where the forward cursor is now (rows after
 * it are the forward walk's). A fingerprint, when given, is kept at the same time. With no cursor yet there is nothing passed, no lap.
 */
async function startLap(tx: import("../memory/tx").Tx, hash: string | null): Promise<void> {
  await tx.exec(`UPDATE name_pass_cursor SET lap_after = NULL, lap_until = after_key`);
  await tx.exec(
    `UPDATE name_pass_run SET ${hash === null ? "" : "names_hash = $1, rounds = rounds + 1,"} lap_active = EXISTS (SELECT 1 FROM name_pass_cursor),
       lap_pending = false, laps = laps + 1, updated_at = now() WHERE id = 1`, hash === null ? [] : [hash]);
}
