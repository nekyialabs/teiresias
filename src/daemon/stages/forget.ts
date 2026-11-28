/**
 * Forget: how the mind lets go. Novelty and charge (with the decay of the unaccessed), the deep archive, retention (forget), and, at the end of
 * the tick, the ageing week (forgetAgeing). The clock-based passes hold when
 * the dormancy read failed (the context's forgetting clock), and the deep
 * ones run only at night.
 *
 * One pass here does not forget: the embedding backfill. It keeps rows
 * findable, and it sits among the forgetting passes only because that is
 * where the tick has always run it; it has to come before redolence (see the
 * order at the top of ../index.ts), and nothing on either side of it reads
 * what it writes.
 */

import { recalcNoveltyScores, progressCharge } from "../novelty";
import { runDeepArchivePass } from "../archive";
import { runRetention } from "../retention";
import { runEmbeddingBackfill } from "../embedding-backfill";
import { ageingHoldForDeepPass } from "../../memory/ageing";
import { ageingWeekDue, ageingWeekNews, armAgeing, runAgeingWeek } from "../ageing";
import { PASS } from "../night-log";
import { pruneCueDays } from "../../shared/cue-days";
import { pruneCueHintShown } from "../../shared/cue-hint";
import { pruneLessonTriggerFired } from "../../memory/lesson-triggers";
import { errClass } from "../../shared/err-class";
import { clockOf, type TickContext } from "./context";

/**
 * The embedding backfill's line, or null when it did nothing. Never worded
 * as a failure: a row not embedded yet is retried next tick.
 */
export function backfillLine(r: { embedded: number; failed: number }): string | null {
  if (r.failed) return `Embedding backfill: +${r.embedded} embedded, ${r.failed} not yet (retry next tick)`;
  if (r.embedded) return `Embedding backfill: +${r.embedded} embedded`;
  return null;
}

/**
 * Novelty (with the decay of the unaccessed), deep archive, embedding
 * backfill, retention. In this order.
 */
export async function forget(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;
  const { clock, holdForgetting } = clockOf(ctx);

  // Novelty: every score recalculated from its formula, then charge moves on. The decay of the
  // unaccessed is part of that formula (../novelty unaccessedPenaltySql): it used to be a pass of its
  // own here, Decay-unaccessed, taking off what the recalc had just put back (27 Nov 2026).
  await pass("Novelty", async () => {
    if (!holdForgetting) await recalcNoveltyScores(env, clock);
    await progressCharge(env);
  });

  // Ageing (n6): a belief the mind overturned surfaces less while it is
  // armed, so the deep pass holds it out of its candidates (and keeps what
  // it found quiet, so one quiet no longer is held the grace however it
  // stopped being quiet). For a mind not armed the hold is empty, nothing is
  // written, and the pass is the one it always was; a hold that cannot be
  // read or kept fails the pass, which then moves nothing.
  if (isNight && !holdForgetting) {
    await pass(PASS.archive, () => ageingHoldForDeepPass(env).then((hold) => runDeepArchivePass(env, clock, { now, hold })), (n) => ({ n }));
  }

  // Embedding backfill (hygiene finding 3) — live observations whose vector
  // never landed. Runs before redolence so a backfilled row can rise this tick.
  // Quiet unless it did something: a row that could not be embedded is
  // retried next tick (the embedder being down is weather, not an error).
  const backfill = await pass(PASS.backfill, () => runEmbeddingBackfill(env), (r) => ({ n: r.embedded }));
  const backfillNews = backfill ? backfillLine(backfill) : null;
  if (backfillNews) say(backfillNews);

  // Retention (RESHAPE-2 Gate D, 11 Jul 2026) — "the mind must forget."
  // Night-gated same as deep-archive; its own runPass (defense in depth —
  // every sub-pass inside runRetention already self-guards and returns 0 on
  // failure rather than throwing, but a throw here must never take out the
  // passes still queued below it).
  if (isNight) {
    ctx.found.retention = await pass("Retention", () => runRetention(env));
    const retentionSummary = ctx.found.retention;
    if (retentionSummary) {
      const { mood_log_thinned, drive_events_deleted, inner_entries_archived, co_surfacing_pruned, observation_versions_pruned, expired_proposals_pruned, write_receipts_pruned, tool_log_trimmed } = retentionSummary;
      // Said whenever any of it did something, expired proposals included (audit 27 Nov 2026, finding 8).
      if (mood_log_thinned || drive_events_deleted || inner_entries_archived || co_surfacing_pruned || observation_versions_pruned || expired_proposals_pruned || write_receipts_pruned || tool_log_trimmed) {
        say(`Retention: mood_log -${mood_log_thinned}, drive_events -${drive_events_deleted}, inner_entries archived +${inner_entries_archived}, co_surfacing -${co_surfacing_pruned}, observation_versions -${observation_versions_pruned}, expired proposals -${expired_proposals_pruned}, write_receipts -${write_receipts_pruned}, tool_log -${tool_log_trimmed}`);
      }
    }
    // The cue's daily tally keeps 400 days (shared/cue-days.ts). Its own try/catch and no pass of its own: it is machinery,
    // runs whether or not the cue switch is still on, and leaves the night's log and the retention summary as they were.
    try {
      await pruneCueDays(env);
    } catch (e) {
      console.error(`retention: cue_days prune failed: ${errClass(e)}`);
    }
    // The name hint's shown log keeps 400 days too (shared/cue-hint.ts, migration 0018), on the same terms.
    try {
      await pruneCueHintShown(env);
    } catch (e) {
      console.error(`retention: cue_hint_shown prune failed: ${errClass(e)}`);
    }
    // The lesson triggers' fired log keeps 400 days too (memory/lesson-triggers.ts, migration 0020), on the same terms.
    try {
      await pruneLessonTriggerFired(env);
    } catch (e) {
      console.error(`retention: lesson_trigger_fired prune failed: ${errClass(e)}`);
    }
  }
}

/**
 * Ageing, the last thing the tick does before it writes the snapshot: arming
 * and the week's count.
 */
export async function forgetAgeing(ctx: TickContext): Promise<void> {
  const { env, now, pass, say } = ctx;

  // Ageing (phase 7 n6, daemon/ageing.ts): a mind whose choice is auto or
  // on arms once it has made or confirmed 30 links. Not a pass, so a mind
  // that does not arm has no night_log row and its tick is what it was. An
  // armed mind has its week counted once a week, as a pass of its own.
  const armed = await armAgeing(env);
  if (armed) say(`Ageing armed at ${armed.links} links`);
  const week = await ageingWeekDue(env, now);
  if (week) {
    const counted = await pass(PASS.ageing, () => runAgeingWeek(env, week), (r) => ({ n: r.offered }));
    if (counted) say(ageingWeekNews(counted));
  }
}
