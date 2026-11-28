/**
 * Consolidate: the night's making. Gists, the session reflection and the dream
 * (consolidate), and the memories that rise from the deep, kept until a landing
 * shows them (rise). Two functions because the readings kept on the body
 * (./feel feelBody) run between them, as the tick has always run them.
 *
 * consolidate also reads what leaves this box (shared/leaves.ts) for the tick,
 * fresh, where it has always been read: after retention and before the first
 * pass that asks. The context holds it for the stages after (leavesOf).
 */

import { consolidateRelatedObservations } from "../consolidation";
import { generateSessionReflection } from "../reflection";
import { processDream } from "../dream-processing";
import { runRedolence, type RisenMemory } from "../redolence";
import { keepRisen, pruneRisen } from "../risen";
import { readLeaves } from "../../shared/leaves";
import { PASS } from "../night-log";
import { clockOf, leavesOf, type TickContext } from "./context";

/** Consolidation, reflection, dream processing. In this order. */
export async function consolidate(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;
  const { modulation } = ctx.basis;
  const { dormancy } = clockOf(ctx);

  // What leaves this box (review item 15, shared/leaves.ts), read fresh this
  // tick. A pass whose model this mind keeps home does not run at all, so the
  // night log never counts it; all on (no rows) is every tick before.
  ctx.found.leaves = await readLeaves(env);
  const leaves = leavesOf(ctx);

  if (leaves.external_consolidation) {
    const consolidationCap = isNight ? modulation.consolidationMaxEntities : 1;
    const consolidatedCount = await pass(PASS.consolidation, () => consolidateRelatedObservations(env, consolidationCap), (n) => ({ n }));
    if (consolidatedCount) say(`Consolidated ${consolidatedCount} observation groups (${isNight ? 'night-full' : 'day-light'})`);
  }

  if (leaves.external_reflection) {
    await pass(PASS.reflection, () => generateSessionReflection(env, undefined, now), (id) => ({ n: id != null ? 1 : 0, ref: id }));
  }

  // Dream processing — independent, runs during night hours (22:00-05:00).
  // Zone width rides core affect: distress dreams wider. It reads the
  // snapshot the last tick left.
  await pass(PASS.dream, () =>
    processDream(env, false, { min: modulation.dreamZoneMin, max: modulation.dreamZoneMax }, false, now, dormancy),
    (d) => ({ n: d.generated ? 1 : 0, ref: d.generated ? d.dreamId ?? null : null }));
}

/**
 * Redolence, the risen record, the risen prune. In this order.
 *
 * Redolence — the olfactory bulb. Fresh observations walk vector space;
 * archived memories that land close enough rise, uninvited. Sensitivity
 * rides core affect: arousal sharpens the nose.
 *
 * Each riser is also kept in the risen table (0037, review item 13) until
 * a landing shows it in orient. Its risers are touched as surfaced when
 * that landing shows them, not when they rise.
 *
 * Each cue is embedded to walk vector space, so with external_embedding
 * off for this mind nothing rises and the pass does not run.
 *
 * It needs only what the tick read first (core affect, modulation); it runs
 * after the dream. Shown risers, and old ones no longer risers, leave the
 * risen table at night.
 */
export async function rise(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass } = ctx;
  const { modulation } = ctx.basis;
  const leaves = leavesOf(ctx);

  const risen: RisenMemory[] = leaves.external_embedding
    ? (await pass(PASS.redolence,
      () => runRedolence(env, modulation.redolenceShift, { touch: false }),
      (r) => ({ n: r.length }))) ?? []
    : [];
  ctx.found.risen = risen;
  if (risen.length) {
    await pass("Risen record", () => keepRisen(env, risen, now));
  }
  if (isNight) await pass("Risen prune", () => pruneRisen(env, now), (n) => ({ n }));
}
