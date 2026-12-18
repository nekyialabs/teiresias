/**
 * Propose: what the daemon offers the mind, to be tended and never written on
 * its own authority. Three runs of passes, because the tick has always run
 * them apart:
 *   propose            the co-surfacing proposals and the orphan queue, early.
 *   offer              the identity hunt, new words, events to gather, and the
 *                      night's sleep wave (night links, link fade, lessons).
 *   offerCommitments   the sentences of the mind's own that sound like a promise.
 * The order between them, and what each reads of the others, is at the top of
 * ../index.ts. The proposals share one pending cap (sharedPendingCount), so
 * what an earlier one wrote is what a later one finds waiting.
 */

import { runProposals } from "../proposals";
import { cleanupStaleOrphans, identifyOrphans } from "../orphans";
import { runIdentityHunt } from "../identity-hunt";
import { runLexiconProposals } from "../lexicon-proposals";
import { runEventGather } from "../event-gather";
import { readCommitmentMode, runCommitments } from "../commitments";
import { readNightLinksMode, runNightLinks } from "../night-links";
import { runLinkFade } from "../../memory/link-fade";
import { lessonGlue } from "../../memory/link-proposals";
import { readMindFlag } from "../../shared/mind-settings";
import { PASS } from "../night-log";
import { readOrNull } from "../tick-pass";
import { leavesOf, type TickContext } from "./context";

/** Proposals, then Orphans. */
export async function propose(ctx: TickContext): Promise<void> {
  const { env, pass } = ctx;

  // === Living surface — the daemon's metabolism (RESHAPE-2 Gate L, 11 Jul
  // 2026: previously ONE shared try/catch wrapped proposals/orphans/novelty/
  // deep-archive/decay — a bug in the first silently cancelled the other
  // four. Now each is its own runPass, so a failure degrades
  // gracefully pass-by-pass instead of block-by-block.
  const proposalsResult = await pass(PASS.proposals, () => runProposals(env, { night: ctx.isNight }), (r) => ({ n: r.proposalsCreated }));
  if (proposalsResult) {
    ctx.found.proposalsCreated = proposalsResult.proposalsCreated;
    ctx.found.proposalsExpired = proposalsResult.proposalsExpired;
    ctx.found.strongestCoSurface = proposalsResult.strongestCoSurface;
    const failed = proposalsResult.proximityFailed;
    if (failed !== undefined) {
      // The proximity query failed inside Proposals (which still ran): a failed pass of its own, so
      // the night log and mind_health show it. readOrNull records only a failure, so a healthy tick
      // has no such row.
      await readOrNull(env, PASS.proximity, () => Promise.reject(new Error(failed)), ctx.passes);
    }
  }

  // Orphans (../orphans): drops queued memories that no longer qualify, then queues medium and
  // heavy memories never surfaced, 30+ days old and not read in 30 days.
  ctx.found.orphansIdentified = (await pass("Orphans", async () => {
    await cleanupStaleOrphans(env);
    return identifyOrphans(env);
  })) ?? 0;
}

/**
 * Identity hunt, lexicon proposals, event gathering, and the sleep wave:
 * night links, link fade, lesson proposals. In this order.
 */
export async function offer(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;

  // Identity-hunt (D1) — scan recent stances, propose spine/compass additions.
  // Rate-limits itself to once per 4h; safe to call every tick.
  const huntResult = await pass("Identity-hunt", () => runIdentityHunt(env));
  ctx.found.identityHuntProposed = huntResult?.proposed ?? 0;
  if (ctx.found.identityHuntProposed > 0) {
    say(`identity-hunt proposed ${ctx.found.identityHuntProposed} identity/compass additions`);
  }

  // Lexicon proposals — emotion words the mind keeps using that the affect
  // layer can't read. Night only: the window is 14 days and the answer
  // barely moves tick to tick; proposals wait for the next ritual_tend.
  if (isNight) {
    const lex = await pass("Lexicon proposals", () => runLexiconProposals(env));
    if (lex && lex.proposed > 0) say(`Lexicon proposals: +${lex.proposed} words for ritual_tend`);
  }

  // Event gathering (phase 3 step 13, mind_settings.event_gather, off) —
  // unplaced observations that seem to be one happening, proposed for
  // ritual_tend, at most 3 pending. Night only. It never attaches anything:
  // the mind gathers them when it accepts.
  if (isNight) {
    const gathered = await pass("Event gathering", () => runEventGather(env));
    if (gathered && gathered.proposed > 0) say(`Event gathering: +${gathered.proposed} proposals for ritual_tend`);
  }

  // The sleep wave (docs/sleep/build-plan.md D16), night only, each its own
  // pass so a failure isolates, and each asked here, so a mind with the
  // switch off runs no pass, reads none of its memories and has no night_log
  // row for one: its tick is what it was (tests/tick.test.ts).
  //   Night links (mind_settings night_links, off | shadow | on): newer
  //   memories weighed beside older ones by the baseline rules; kept in
  //   judgments, and under "on" the pairs worth the mind's attention are
  //   offered in ritual_tend. Reads stored vectors only, no embed call, so it
  //   runs whatever external_embedding says.
  //   Link fade (link_fade): daemon-made links no mind confirmed lose rank in
  //   Connected after 60 days unfollowed; never hidden, never below a floor.
  //   Lesson proposals (lesson_proposals with lessons, and external_consolidation,
  //   since the memories go to the same night model as a gist): a lesson drafted
  //   from memories that linked as mistakes or corrections, offered in tend.
  if (isNight) {
    const nightLinksMode = await readNightLinksMode(env, { fresh: true });
    if (nightLinksMode !== "off") {
      const linked = await pass(PASS.nightLinks, () => runNightLinks(env, now, nightLinksMode), (r) => ({ n: r.weighed }));
      if (linked && linked.weighed > 0) {
        say(`Night links (${nightLinksMode}): ${linked.weighed} pairs weighed${nightLinksMode === "on" ? `, ${linked.offered} offered in ritual_tend` : ""}`);
      }
    }
    if (await readMindFlag(env, "link_fade")) {
      const faded = await pass(PASS.linkFade, () => runLinkFade(env, now), (r) => ({ n: r.lowered }));
      if (faded && faded.lowered > 0) say(`Link fade: ${faded.lowered} daemon-made links lowered`);
    }
    if (leavesOf(ctx).external_consolidation && (await readMindFlag(env, "lesson_proposals")) && (await readMindFlag(env, "lessons"))) {
      const lessons = await pass(PASS.lessons, () => lessonGlue.runLessonProposals(env, now), (r) => ({ n: r.proposed }));
      if (lessons && lessons.proposed > 0) say(`Lesson proposals: +${lessons.proposed} for ritual_tend`);
    }
  }
}

/** Commitments: night only, and only for a mind whose switch is shadow or on. */
export async function offerCommitments(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;

  // Commitments (search plan 2026-10-11, step 7; mind_settings
  // commitment_proposals: off, shadow or on, off for every mind): sentences
  // in the mind's own new journals and memories that commit it to a future
  // action ("I'll ...", "I owe ..."), fixed patterns, no model. In shadow
  // they are only kept (status shadow) and counted in mind_health; on, at
  // most 3 a night are offered in ritual_tend. No thread is opened here:
  // "nothing written without my accept". Night only. The switch is read
  // here, so a mind with it off runs no pass, reads none of its writing and
  // has no night_log row for one: its tick is what it was.
  if (isNight) {
    const commitmentMode = await readCommitmentMode(env, { fresh: true });
    if (commitmentMode !== "off") {
      const commitments = await pass(PASS.commitments, () => runCommitments(env, now, commitmentMode), (r) => ({ n: r.offered }));
      if (commitments && commitments.offered > 0) {
        say(`Commitments (${commitmentMode}): ${commitments.offered} ${commitmentMode === "on" ? "offered in ritual_tend" : "kept in shadow"}`);
      }
    }
  }
}
