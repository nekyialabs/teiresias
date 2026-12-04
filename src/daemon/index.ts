/**
 * Subconscious orchestrator. Runs on cron schedule. Pulls recent observations
 * and the full relation graph, then composes the daemon's passes into a single
 * `subconscious` table snapshot that wake-up reads can consume.
 *
 * Each pass lives in its own module and the passes are gathered in stages
 * (./stages: feel, propose, forget, consolidate, audit, meaning, snapshot). This file
 * only builds the tick's context and calls the stages in order.
 *
 * Will become the Dreams region's heartbeat post-reshape.
 *
 * ---------------------------------------------------------------------------
 * THE ORDER, AND WHY IT IS THE ORDER
 *
 * The passes do not fall into six blocks: the tick has always interleaved
 * them, so a stage that has two runs of passes has two functions (feel and
 * feelBody, propose, offer and offerCommitments, forget and forgetAgeing,
 * consolidate and rise, surfaceThreads and surfaceCompass). The order below is
 * today's, pass for pass. tests/tick-order.test.ts pins it from the night log;
 * change it only knowing what is written here.
 *
 *   openTick           Recent observations read · Mood read · Relations read · analyses
 *   feel               mood_log insert · Weather front · Dormancy · Lived days (a mind's own
 *                      switch, lived_days: its clock takes dormancy's place for the passes below)
 *   propose            Proposals · Orphans
 *   forget             Novelty (with the decay of the unaccessed) · Deep archive ·
 *                      Embedding backfill · Retention
 *   consolidate        (leaves read) Consolidation · Reflection · Dream processing
 *   feelBody           Bond warmth · Somatic markers · Drive tick
 *   rise               Redolence · Risen record · Risen prune
 *   audit              Parity check · Ledger audit
 *   offer              Identity-hunt · Lexicon proposals · Event gathering ·
 *                      Night links · Link fade · Lesson proposals
 *   surfaceThreads     Stale-threads
 *   offerCommitments   Commitments
 *   surfaceCompass     Compass-exercise · (the counts orient shows)
 *   forgetAgeing       (arming) · Ageing
 *   projectMeaning     Cue commonness · Cue passages · Name pass · Cue index · Meaning projection (night only, each a
 *                      mind's own switch; the name pass needs links and link_names)
 *   snapshot           (failed passes) · Night log · the snapshot written
 *
 * Where a later pass reads what an earlier one wrote in the same tick (writer
 * -> reader, and why). Reorder any of these and the later pass reads the
 * wrong thing, with no error:
 *
 *  1. (Was mood_log insert -> Weather front. Since round 2, phase 4, the front
 *     reads each day's own feelings, daemon/day-weather.ts, and not the row
 *     this tick writes; the two keep their order, and nothing waits on it.)
 *  2. Dormancy (clock, holdForgetting) -> Novelty (and its decay of the
 *     unaccessed), Deep archive, and Dormancy -> Dream processing (a dormant
 *     mind dreams only on something new). In the context, not a table; clockOf
 *     throws if a stage asks before feel has read it.
 *  3. Proposals -> Identity-hunt -> Lexicon proposals. All three hold to one
 *     shared pending cap (sharedPendingCount), so each finds waiting whatever
 *     the earlier ones wrote this tick.
 *  4. Novelty (recalc, then progressCharge). The recalc writes every score
 *     from its formula, the decay of the unaccessed included (it was a pass of
 *     its own, Decay-unaccessed, until 27 Nov 2026). progressCharge -> Deep archive (a memory in charge 'processing' is not a
 *     candidate) and -> Dream processing (it seeds from charge active or
 *     processing).
 *  5. Deep archive -> Redolence (only archived memories rise) and -> Dream
 *     processing (it seeds from live ones). Consolidation also archives
 *     originals, so Consolidation -> Redolence and -> Dream too.
 *  6. Embedding backfill -> Redolence (a backfilled row can rise this tick:
 *     its vector must be there) and -> Night links (reads stored vectors only).
 *  7. Reader before writer, the other way: Orphans (its cleanup drops queue
 *     rows whose memory is archived) runs before Deep archive, so a memory
 *     archived tonight leaves the queue next tick, not this one; and the
 *     Ageing hold the Deep archive reads is armed by forgetAgeing at the end
 *     of the tick, so a mind that arms tonight is held from tomorrow's deep
 *     pass. Deep archive keeps the hold; Consolidation, after it, reads the
 *     same hold and keeps nothing.
 *  8. Deep archive's nightly cap reads night_log. This tick's own rows are
 *     written only by "Night log" at the end, so the cap counts earlier ticks
 *     (and its own DEEP_MOVED rows), never this tick's pass rows.
 *  9. Redolence -> Risen record -> Risen prune, in the context (risers). Risers
 *     -> the snapshot (risen_from_the_deep). Redolence needs the leaves
 *     (external_embedding) that consolidate read, as Lesson proposals needs
 *     external_consolidation; leavesOf throws if asked before consolidate.
 * 10. Consolidation, Reflection, Dream processing (the derived rows) -> Parity
 *     check, which counts derived rows that cite nothing, so a row written
 *     uncited tonight is counted tonight.
 * 11. Dream processing reads the snapshot the PREVIOUS tick left (mood, drives),
 *     so it comes before the snapshot is written at the end; the Drive tick
 *     after it feeds the next tick's dream through that snapshot, not this
 *     one's.
 * 12. Every proposal writer (Proposals, Identity-hunt, Lexicon proposals, Event
 *     gathering, Night links, Lesson proposals, Commitments), Orphans and
 *     Novelty -> the counts surfaceCompass reads (pending
 *     proposals, orphans, novelty distribution) -> the snapshot.
 * 13. Embedding backfill, Deep archive, Consolidation (which archives its originals) and every
 *     other pass that embeds, archives or supersedes a memory -> Meaning projection. It places
 *     the live memories that have a vector, so it reads the set as the tick has left it. It
 *     comes last but for the snapshot: it writes only its own three tables, and no pass reads them.
 *     The Name pass (just before it) reads the same way: live rows (not archived, not superseded) as the tick has left them,
 *     and writes memory_entities and its own cursor tables, which no earlier pass reads.
 *     Name pass -> Cue index (between them): the index counts the memories about each thing as the hint does, and tonight's
 *     name links are among them. It reads the live set as the tick has left it too, and writes only its own three tables.
 * 14. Every pass -> Night log and the failed passes (they read the record of
 *     the tick), and those -> the snapshot written last. Retention, Bond
 *     warmth, the Drive tick, the weather front, Stale-threads and
 *     Compass-exercise each hand their result to the snapshot in the context.
 * ---------------------------------------------------------------------------
 */

import type { Env } from "../types";
import { withDaemonLock } from "./lock";
import { openTick } from "./stages/context";
import { feel, feelBody } from "./stages/feel";
import { propose, offer, offerCommitments } from "./stages/propose";
import { forget, forgetAgeing } from "./stages/forget";
import { consolidate, rise } from "./stages/consolidate";
import { audit } from "./stages/audit";
import { projectMeaning } from "./stages/meaning";
import { surfaceThreads, surfaceCompass, snapshot } from "./stages/snapshot";
import { withMindClock } from "../shared/time";

// What callers have always named here (tests, scripts/maintenance): each lives
// with the stage or the helper that owns it now.
export { runPass } from "./tick-pass";
export type { PassCount, PassRecord } from "./tick-pass";
export { readTickBasis, readTickClock } from "./tick-reads";
export type { TickBasis } from "./tick-reads";
export { backfillLine } from "./stages/forget";
export { carryFailedPasses, persistSubconscious } from "./stages/snapshot";
export type { FailedPass } from "./stages/snapshot";

/**
 * One subconscious tick for one mind, under that mind's tick lock (see
 * ./lock). Resolves { ran: false } when another tick — the 30-minute daemon
 * or a manual /process — is already running on this mind.
 */
export async function processSubconscious(env: Env): Promise<{ ran: boolean }> {
  // The tick's days and times (an event's title, a line's date) are the mind's (round 2, fix 17).
  return withMindClock(env, () => withDaemonLock(env, () => runSubconscious(env)));
}

async function runSubconscious(env: Env): Promise<void> {
  const now = new Date();
  const ctx = await openTick(env, now);

  await feel(ctx);
  await propose(ctx);
  await forget(ctx);
  await consolidate(ctx);
  await feelBody(ctx);
  await rise(ctx);
  await audit(ctx);
  await offer(ctx);
  await surfaceThreads(ctx);
  await offerCommitments(ctx);
  await surfaceCompass(ctx);
  await forgetAgeing(ctx);
  await projectMeaning(ctx);
  await snapshot(ctx);
}
