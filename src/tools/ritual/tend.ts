/**
 * handleMindProposals — the engine behind `ritual_tend`.
 *
 * ritual_tend reviews BOTH of the daemon's review queues:
 *   - daemon_proposals: co-surfacing patterns proposed as relations,
 *     resonances, proximities, compass/spine additions, and lexicon
 *     additions (emotion words the affect layer can't read) (accept/reject).
 *   - orphan_observations: medium/heavy observations that haven't surfaced
 *     in 30+ days (rescue/archive) — folded in from `tools/ritual/orphans.ts`
 *     per Mind Reshape 2 §1.1 (2026-07-11): tend is where Simon reviews
 *     anything the subconscious raises, and orphans are exactly that.
 *
 * Phase 3 adds two kinds the mind alone disposes of (an HTTP accept or
 * reject of either is refused):
 *   - organ_growth (step 11): an organ the mind asked to grow with
 *     organ_grow. Accept grows it (src/memory/organs.ts).
 *   - event_gather (step 13): observations the daemon thinks belong to one
 *     happening. Accept gathers them into an event, kind 'gathered'
 *     (src/memory/gatherings.ts); a rejection is permanent.
 * Each is listed in a section of its own, and only when one is pending, so
 * the list is unchanged for a mind with none. Their accept lines in the
 * Actions footer are shown whenever one can come (tools_v2 report, 5 Oct,
 * point 11): organ_growth's always (organ_grow is listed), event_gather's
 * for a mind with event_gather on, and either while one is pending. The footer ends with declare's line for every mind
 * (memory/declare.ts TEND_DECLARE_ACTION).
 *
 * Batch F3 adds a third: consolidation, a gist the daemon offers instead of
 * writing, for a mind whose forgetting row says consolidation "propose"
 * (daemon/consolidation.ts). Accept keeps it beside its memories, as the
 * daemon's reading or, with content, in the mind's own words
 * (src/memory/consolidations.ts); a rejection is permanent; the memories stay
 * where they are either way. Listed only when one is pending, like the others.
 *
 * Search step 7 adds one more, for a mind whose commitment_proposals is on
 * (daemon/commitments.ts): commitment, a sentence in the mind's own writing
 * that sounds like something it will do, shown with its source under its own
 * heading. Accept opens a thread with those words (or with content); reject
 * is permanent; nothing is written as a thread without the accept. The
 * mind's alone, like the kinds above. In shadow the same rows are kept with
 * status 'shadow' and are not listed here.
 *
 * The sleep wave adds two more (docs/sleep/build-plan.md), both the mind's
 * alone: link, a pair of memories the daemon read at night and thinks belong
 * together (daemon/night-links.ts, listed while night_links is on; accept
 * keeps the pair as a link the mind confirms, memory/link-proposals.ts), and
 * lesson, a lesson drafted from memories that linked as mistakes or
 * corrections (daemon/lesson-proposals.ts, listed while lesson_proposals is
 * on). Each has its own section and appears only while one is pending.
 *
 * And one for every mind, not behind a switch: supersede, a pair of memories on one thing where one is long and the newer looks
 * like a rewrite of the older (memory/supersede.ts). A write offers it instead of retiring the older one on a likeness alone.
 * The mind's alone: accept retires the older one in favour of the newer, reject keeps both and is permanent for that pair.
 * Listed under "Possible supersedes" only while one is pending.
 *
 * Exposed as `ritual_tend` (2026-07-11) — the ritual region's third
 * practice: wake (ritual_orient), ground (ritual_ground), tend. The old
 * `mind_proposals` MCP name is retired; this is the implementation behind the
 * ritual verb (and the Observatory's HTTP endpoints in http/handlers/proposals.ts).
 */

import type { Env, MCPToolDefinition } from "../../types";
import { handleMindOrphans } from "./orphans";
import { checkFeel } from "../../shared/check-feel";
import { lexiconKey, listToolName } from "../../shared/text";
import { bestEffort, syncIdentityVector } from "../../shared/carried-vectors";
import { mcpContext, provenanceSql, type WriteContext } from "../../memory/context";
import { acceptOrganGrowth, OrganRefused, specOf } from "../../memory/organs";
import { acceptGathering, GatherRefused, gatherDetailOf } from "../../memory/gatherings";
import { declareKnown, DeclareRefused } from "../../memory/declare";
import { acceptConsolidation, ConsolidationRefused, consolidationDetailOf, gistBlanked } from "../../memory/consolidations";
import { gatheringHeldSql, proposalHeldSql } from "../../shared/held-proposals";
import { NOT_SURFACED_QUEUE_SQL, observationCurrent, observationLive } from "../../memory/unlinked";
import { isSelf, writeTendPair, TendPairWritten } from "../../memory/links";
import { ageingArmedNow, ageingKey, logOffers } from "../../memory/ageing";
import { readDeletedBy } from "../../memory/removals";
import { readFadeQuestion, readForgettingPolicy, readMindFlag, readMindFlagStrict } from "../../shared/mind-settings";
import { readLivedClock } from "../../daemon/lived-days";
import { graceEndsAt, readOpenFades } from "../../memory/fade-asks";
import { archiveCandidatesSql } from "../../daemon/archive";
import { cutoffSql, readDormancy, type ActiveClock } from "../../daemon/dormancy";
import { readAgeingHoldStrict } from "../../memory/ageing";
import { localDay, mindTimeZone } from "../../shared/time";
import { FADE_SHOWN_MAX } from "../../shared/constants";
import { withTx, type Tx } from "../../memory/tx";
import { insertRelation } from "../../memory/relations";
import { COMMITMENT_KIND, LESSON_KIND, LINK_KIND, SUPERSEDE_KIND } from "../../daemon/proposals";
import { acceptSupersedeProposal, rejectSupersedeProposal, supersedeOffersSection } from "../../memory/supersede";
import { commitmentDetailOf, readCommitmentMode, readShadowOffers } from "../../daemon/commitments";
import { readNightLinksMode } from "../../daemon/night-links";
import { countOffersWaiting } from "../../memory/offers-waiting";
import { finishOpenedThread, openThread } from "../../memory/threads";
import { acceptLinkProposal, lessonGlue, linkOffersSection, rejectLinkProposal } from "../../memory/link-proposals";
import {
  TEND_GISTS_HEADING, TEND_GISTS_INTRO, TEND_GIST_OFFER, TEND_GIST_BLANKED, TEND_GIST_MEMBER, TEND_GIST_RESTING,
  TEND_GIST_GONE, TEND_GIST_ACTION, GIST_KEPT, GIST_KEPT_OWN, TEND_COMMITMENTS_HEADING, TEND_COMMITMENTS_INTRO,
  TEND_COMMITMENT_OFFER, TEND_COMMITMENTS_SHADOW_HEADING, TEND_COMMITMENTS_SHADOW_INTRO, TEND_COMMITMENT_WOULD_OFFER,
  TEND_COMMITMENT_ACTION, COMMITMENT_OPENED, TEND_PAIR_LINKED, TEND_PAIR_ALREADY, TEND_PAIR_CONFIRMING,
  NEEDS_RELATION_TYPE, TEND_RELATION_EXISTS, TEND_RELATION_EXISTS_LINKED, TEND_DECLARE_ACTION,
  COMMITMENT_THREAD_CONTEXT, KIND_WORDS, renderProximityReason, pairJudgment, describeDeclare, TEND_PENDING_HEADING, TEND_PENDING_MORE,
  TEND_PENDING_NONE, TEND_RESONANCES_HEADING, TEND_RESONANCES_INTRO, TEND_RELATIONS_HEADING, TEND_RELATIONS_INTRO,
  TEND_PROXIMITY_HEADING, TEND_PROXIMITY_INTRO, TEND_COMPASS_HEADING, TEND_COMPASS_INTRO, TEND_SPINE_HEADING,
  TEND_SPINE_INTRO, TEND_LEXICON_HEADING, TEND_LEXICON_INTRO, TEND_ORGAN_HEADING, TEND_ORGAN_INTRO,
  TEND_FADES_HEADING, TEND_FADES_INTRO, TEND_FADE_ROW, TEND_FADES_MORE, TEND_FADE_ACTION,
  TEND_GATHERINGS_HEADING, TEND_GATHERINGS_INTRO, TEND_GATHERING_MORE, TEND_ORPHANS_HEADING, TEND_ORPHANS_INTRO,
  TEND_ORPHANS_NONE, TEND_ORPHAN_ROW, TEND_ORPHAN_RESCUES, TEND_ACTIONS_HEADING, TEND_ACTION_RELATION,
  TEND_ACTION_LINK, TEND_ACTION_SUPERSEDE, TEND_ACTION_COMPASS, TEND_ACTION_SPINE, TEND_ACTION_LEXICON, TEND_ACTION_ORGAN,
  TEND_ACTION_GATHER, TEND_ACTION_REJECT, TEND_ACTION_RESCUE, TEND_ACTION_ARCHIVE, TEND_ACCEPT_NEEDS_ID,
  TEND_NOT_FOUND, TEND_MINDS_TO_ACCEPT, TEND_GROWN_SELF_NOTE, TEND_GROWN, TEND_STILL_PENDING, TEND_GATHER_LEFT_OUT,
  TEND_GATHERED, TEND_ACCEPTED_AFTER, TEND_COMMITMENT_NO_SENTENCE, TEND_BAD_COMPASS_KIND, TEND_NO_SEED,
  TEND_COMPASS_REASON, TEND_COMPASS_CREATED, TEND_SPINE_NEEDS_SECTION, TEND_SPINE_CORE_VALUES, TEND_SPINE_ADDED,
  TEND_LEXICON_NO_WORD, TEND_LEXICON_NEEDS_FEELING, TEND_LEXICON_ADDED, TEND_RELATION_DONE, TEND_RELATION_CREATED,
  TEND_REJECT_NEEDS_ID, TEND_MINDS_TO_REJECT, TEND_REJECTED, TEND_RESCUE_NEEDS_ID, TEND_ARCHIVE_NEEDS_ID,
  TEND_REFUSED, TEND_UNKNOWN_ACTION, RITUAL_TEND_DESCRIPTION, RITUAL_TEND_PARAMS,
} from "../../voice/tend";
import { FRAGMENT_REMOVED } from "../../voice/dreams";
import { answerAbout, readProposedAbout } from "../../memory/memory-entities";
import { TEND_ABOUT_OFFERS_MAX } from "../../shared/constants";
import {
  TEND_ABOUT_HEADING, TEND_ABOUT_INTRO, TEND_ABOUT_ROW, TEND_ABOUT_MORE, TEND_ABOUT_ACTION, TEND_ABOUT_NEEDS_ID,
  TEND_ABOUT_MINDS_ONLY, TEND_ABOUT_GONE, TEND_ABOUT_ACCEPTED, TEND_ABOUT_DECLINED,
} from "../../voice/about";
import { SEARCH_TAG_ARCHIVED, SEARCH_TAG_SUPERSEDED } from "../../voice/memory";
import { dbOf, param } from "../../db";

/** Proposal kinds only the mind accepts or rejects, each listed in a section of its own. */
export const MIND_ONLY_KINDS = ["organ_growth", "event_gather", "consolidation", COMMITMENT_KIND, LINK_KIND, LESSON_KIND, SUPERSEDE_KIND];

/** Words cut to `n` characters, one line, with "..." when cut. */
/**
 * An offered memory no longer live, tagged as search tags it (round 2, links #3): an offer made before the night
 * stopped pairing them, or one whose memory went to the deep or was replaced since.
 */
function offerTags(deep: unknown, replaced: unknown): string {
  return `${replaced === true ? SEARCH_TAG_SUPERSEDED : ""}${deep === true ? SEARCH_TAG_ARCHIVED : ""}`;
}

function clip(text: unknown, n: number): string {
  const c = String(text ?? "").replace(/\s+/g, " ").trim();
  return `${c.slice(0, n)}${c.length > n ? "..." : ""}`;
}

/**
 * Batch L (docs/phase7/plan.md section 4 L): a pair of observations the mind
 * accepts is kept as a resonates link too, newer to older, the daemon's
 * proposal confirmed by the mind (src/memory/links.ts writeTendPair). It is
 * the mind linking them, so for a mind whose forgetting row names link both
 * count as touched. Kept for every mind, whatever its links flag; the reply
 * says so only to a mind with the flag (tendPairLine, answer 13). Best-effort:
 * an endpoint now derived or gone, or an accept by anyone but the mind keeps
 * no link, and the relation stands either way (the link is written in a
 * savepoint of the accept's own transaction).
 */
async function keepTendPair(tx: Tx, ctx: WriteContext, proposal: Record<string, unknown>): Promise<TendPairWritten | null> {
  try {
    return await tx.savepoint(() => writeTendPair(tx, ctx, {
      a: Number(proposal.from_obs_id), b: Number(proposal.to_obs_id), judgment: pairJudgment(proposal),
    }));
  } catch (e) {
    console.error(`[links] tend pair #${proposal.id} not kept as a link: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * The line an accepted pair adds to the reply (Simon, 5 Oct, answer 13):
 * only for a mind with the links flag, and only when the link was kept.
 * "" otherwise, so every other mind's reply is what it was.
 */
async function tendPairLine(env: Env, w: TendPairWritten | null): Promise<string> {
  if (!w || !(await readMindFlag(env, "links"))) return "";
  const line = w.confirmedNow ? TEND_PAIR_CONFIRMING(w) : w.existing ? TEND_PAIR_ALREADY(w) : TEND_PAIR_LINKED(w);
  return `\n${line}`;
}

/**
 * The relations that already join two entities, of any type and in either
 * direction. Relations join entities by id, with the names a display cache
 * kept current by triggers (0028), so the ids decide; a name is read only
 * for an end whose id is null (an edge written before its entity existed, or
 * one whose entity was deleted). The proximity pass, which asks the same
 * question for entities, still reads names (src/daemon/proposals.ts). Two
 * ends that are the same entity (a resonance within one entity) ask for a
 * relation from the entity to itself, which is what such an accept writes,
 * and nothing else counts: an entity's relations to others do not join it to
 * itself. Oldest first; the types only, de-duplicated.
 */
async function relationTypesJoining(
  tx: Tx, a: { id: unknown; name: unknown }, b: { id: unknown; name: unknown },
): Promise<string[]> {
  // Every placeholder is numbered as its value is bound, so the two sides read in the order they are written.
  const binds: unknown[] = [];
  const end = (col: "from" | "to", e: { id: unknown; name: unknown }): string =>
    `(${e.id == null ? "" : `r.${col}_entity_id = ${param(binds, e.id)} OR `}(r.${col}_entity_id IS NULL AND r.${col}_entity = ${param(binds, e.name)}))`;
  const side = (f: { id: unknown; name: unknown }, t: { id: unknown; name: unknown }): string =>
    `(${end("from", f)} AND ${end("to", t)})`;
  const forward = side(a, b);
  const back = side(b, a);
  const rows = await tx.many(`
    SELECT r.relation_type FROM relations r WHERE ${forward} OR ${back} ORDER BY r.id
  `, binds);
  return [...new Set(rows.map((r) => String(r.relation_type)))];
}

/** The accept found it needs a relation_type after all: its transaction, claim and all, is undone. */
class NeedsRelationType extends Error {}

/** First key of the advisory lock an accept of a pair takes on its two entities (the second is the pair). */
const RELATION_PAIR_LOCK = 54020;

/**
 * What accepting an organ's growth needs of the tool surface: the names a new
 * verb must not take, and the surface forgotten once it has grown. Passed in
 * by mcp/surface.ts (resolveTool): the surface imports the registry, which
 * imports this file, so this file cannot import the surface.
 */
export interface OrganGrowthSurface {
  knownToolNames(env: Env): Promise<ReadonlySet<string>>;
  forgetSurface(env: Env): void;
}

/**
 * ctx is who accepts: the mind through ritual_tend ('self:tend', the
 * default) or an HTTP caller (http/handlers/proposals.ts). The compass,
 * identity and relation rows an accept materializes carry it (phase 3
 * step 4); nothing the mind sees changes. `surface` is only for accepting an
 * organ's growth.
 */
export async function handleMindProposals(
  env: Env,
  params: Record<string, unknown>,
  ctx: WriteContext = mcpContext({ actor: "self:tend" }),
  surface?: OrganGrowthSurface
): Promise<string> {
  const prov = await provenanceSql(env, ctx);
  const provCols = prov.columns;
  const provMarks = prov.marks;
  const action = (params.action as string) || "list";
  const proposalId = params.proposal_id as number;
  const relationType = params.relation_type as string;
  const observationId = params.observation_id as number;

  switch (action) {
    case "list": {
      const proposals = await dbOf(env).many(`
        SELECT dp.id, dp.proposal_type, dp.from_obs_id, dp.to_obs_id,
               dp.from_entity_id, dp.to_entity_id, dp.reason, dp.confidence,
               dp.proposed_at, dp.detail,
               oa.content as content_a, ob.content as content_b,
               oa.archived_at IS NOT NULL as deep_a, ob.archived_at IS NOT NULL as deep_b,
               (oa.id IS NOT NULL AND NOT (${observationCurrent("oa")})) as replaced_a,
               (ob.id IS NOT NULL AND NOT (${observationCurrent("ob")})) as replaced_b,
               ea.name as entity_a, eb.name as entity_b,
               ea.entity_type as type_a, eb.entity_type as type_b,
               -- Live memories, as the offer was made on (round 2, links #4): the deep and the replaced made a thing
               -- read three times its size.
               CASE WHEN dp.proposal_type = 'proximity' THEN
                 (SELECT COUNT(*) FROM observations ca WHERE ca.entity_id = dp.from_entity_id AND ${observationLive("ca")}) END as count_a,
               CASE WHEN dp.proposal_type = 'proximity' THEN
                 (SELECT COUNT(*) FROM observations cb WHERE cb.entity_id = dp.to_entity_id AND ${observationLive("cb")}) END as count_b
        FROM daemon_proposals dp
        LEFT JOIN observations oa ON dp.from_obs_id = oa.id
        LEFT JOIN observations ob ON dp.to_obs_id = ob.id
        LEFT JOIN entities ea ON dp.from_entity_id = ea.id
        LEFT JOIN entities eb ON dp.to_entity_id = eb.id
        WHERE dp.status = 'pending' AND dp.proposal_type NOT IN ('lexicon_addition', 'organ_growth', 'event_gather', 'consolidation', 'commitment', 'link', 'lesson', 'supersede')
          -- A proposal made before an entity was closed (0042) waits unshown
          -- while it is closed, and is offered again once it is reopened.
          AND NOT ${proposalHeldSql("dp")}
        ORDER BY dp.confidence DESC, dp.proposed_at ASC
        LIMIT 20
      `);

      // Lexicon additions are read on their own so a long relation queue
      // can't bury them under the LIMIT.
      const lex = await dbOf(env).many(`
        SELECT id, lexicon_term, reason FROM daemon_proposals
        WHERE status = 'pending' AND proposal_type = 'lexicon_addition'
        ORDER BY confidence DESC, proposed_at ASC
        LIMIT 10
      `);
      const lexiconAdds = lex as Array<Record<string, unknown>>;

      // Growths and gatherings are read on their own too.
      const own = await dbOf(env).many(`
        SELECT id, proposal_type, reason, detail FROM daemon_proposals dp
        WHERE status = 'pending' AND proposal_type IN ('organ_growth', 'event_gather')
          -- A gathering with a member on a closed entity (0042) waits
          -- unshown, and is offered again once the entity is reopened.
          AND NOT ${gatheringHeldSql("dp")}
        ORDER BY proposed_at ASC, id ASC
        LIMIT 10
      `);
      const rows = own as Array<Record<string, unknown>>;
      const growths = rows.filter((r) => r.proposal_type === 'organ_growth');
      const gatherings = rows.filter((r) => r.proposal_type === 'event_gather');

      // Gists (batch F3) on their own too, so neither queue buries the
      // other. Only a mind in proposal mode has any.
      const offered = await dbOf(env).many(`
        SELECT dp.id, dp.reason, dp.detail, e.name AS entity_name
        FROM daemon_proposals dp
        LEFT JOIN entities e ON e.id = dp.from_entity_id
        WHERE dp.status = 'pending' AND dp.proposal_type = 'consolidation'
          AND NOT ${proposalHeldSql("dp")}
        ORDER BY dp.proposed_at ASC, dp.id ASC
        LIMIT 10
      `);
      const gists = offered as Array<Record<string, unknown>>;

      // Commitments (search step 7, commitment_proposals on) on their own
      // too: the sentence and where it was written are kept with the proposal
      // (detail), so nothing is read from the source. One held by a closed
      // entity waits unshown. Only a mind with the switch on has any: the mode
      // is asked first (kept 60 s), and with it off or in shadow no statement
      // about pending commitments is run, so switched back to off they are
      // shown nowhere, and come back if it is switched on again. In shadow the
      // would-be offers are read instead, read-only (below).
      const commitmentMode = await readCommitmentMode(env);
      const wouldOffer = commitmentMode === "shadow" ? await readShadowOffers(env) : [];
      let commitments: Array<Record<string, unknown>> = [];
      if (commitmentMode === "on") {
        const offered = await dbOf(env).many(`
          SELECT dp.id, dp.reason, dp.detail FROM daemon_proposals dp
          WHERE dp.status = 'pending' AND dp.proposal_type = 'commitment'
            AND NOT ${proposalHeldSql("dp")}
          ORDER BY dp.proposed_at ASC, dp.id ASC
          LIMIT 10
        `);
        commitments = offered as Array<Record<string, unknown>>;
      }

      // Night links and drafted lessons (sleep wave) on their own too, each
      // only while its switch is on: night_links "on" (the mode is kept 60 s),
      // lesson_proposals. With a switch off, or back off, pending offers are
      // shown nowhere and no statement about them is run; they come back if it
      // is switched on again. A held one (closed entity) waits unshown.
      let linkOffers: { count: number; text: string } = { count: 0, text: "" };
      if ((await readNightLinksMode(env)) === "on") {
        linkOffers = await linkOffersSection(env);
      }
      let lessonOffers: { count: number; text: string } = { count: 0, text: "" };
      if (await readMindFlag(env, "lesson_proposals")) {
        lessonOffers = await lessonGlue.lessonOffersSection(env).catch((e) => {
          console.error(`ritual_tend: lesson offers not read: ${e instanceof Error ? e.message : e}`);
          return { count: 0, text: "" };
        });
      }

      // Possible supersedes (memory/supersede.ts): a long pair that looked like a rewrite and was not retired. Not behind a switch:
      // a write makes them for every mind, so they are listed for every mind. One held by a closed entity waits unshown.
      const supersedeOffers = await supersedeOffersSection(env).catch((e) => {
        console.error(`ritual_tend: possible supersedes not read: ${e instanceof Error ? e.message : e}`);
        return { count: 0, text: "" };
      });

      // About offers (links round 1), for a mind with the links switch: the links a pass read from the words and offered, a few at a
      // time, newest first. A read that fails is said and shows none, never a guess. Without the switch no statement is run.
      let aboutOffers: Awaited<ReturnType<typeof readProposedAbout>> = { rows: [], total: 0 };
      if (await readMindFlag(env, "links")) {
        aboutOffers = await readProposedAbout(env, TEND_ABOUT_OFFERS_MAX).catch((e) => {
          console.error(`ritual_tend: about offers not read: ${e instanceof Error ? e.message : e}`);
          return { rows: [], total: 0 };
        });
      }

      // Asked what it taught, before it fades (fade_question, memory/fade-asks.ts): the memories the deep pass is
      // about to move, a few at a time, oldest asked first. Only for a mind that has the switch on; a failed read
      // is said and shows none, never a guess. The grace days are the mind's own when it has chosen numbers.
      let fades: Awaited<ReturnType<typeof readOpenFades>> = { rows: [], total: 0 };
      let fadeGrace = 0;
      let fadeClock: ActiveClock | undefined;
      if (await readFadeQuestion(env)) {
        try {
          // The questions are the memories the pass would still move: the pass's own candidacy, on its own clock and
          // hold, so a closed entity's memories, a touched one, one sat with, are never offered.
          const policy = await readForgettingPolicy(env);
          fadeClock = await readDormancy(env);
          // With lived_days on the pass counts lived days, not dormancy's spans (daemon/tick-reads.ts), so tend does
          // too: the question's day and which memories are still candidates come from the clock the move will use
          // (audit 27 Nov 2026, finding 3). A failed read is thrown, and tend shows no fading memories, never a guess.
          const lived = await readLivedClock(env, fadeClock.now, { strict: true });
          if (lived) fadeClock = { ...fadeClock, spans: lived.spans, indexed: true };
          const ago = (days: number) => cutoffSql(fadeClock, days, `NOW() - INTERVAL '${days} days'`);
          fades = await readOpenFades(env, FADE_SHOWN_MAX,
            archiveCandidatesSql(policy, ago, await readAgeingHoldStrict(env), await readMindFlagStrict(env, "search_seen")));
          fadeGrace = policy.fadeGrace;
        } catch (e) {
          console.error(`ritual_tend: fading memories not read: ${e instanceof Error ? e.message : e}`);
          fades = { rows: [], total: 0 };
        }
      }

      // The " [NN%]" that followed each offer's heading is gone from resonances, relations, proximities,
      // compass and spine additions: it was a number made up by a formula, not a measure (item 19; see
      // PROPOSAL_CONFIDENCE_* in shared/constants.ts). Simon accepted this on 26 Oct 2026.
      const resonances = proposals.filter(p => p.proposal_type === 'resonance');
      const proximities = proposals.filter(p => p.proposal_type === 'proximity');
      const compassAdds = proposals.filter(p => p.proposal_type === 'compass_addition');
      const identityAdds = proposals.filter(p => p.proposal_type === 'identity_addition');
      const relations = proposals.filter(p => !['resonance', 'proximity', 'compass_addition', 'identity_addition', LINK_KIND, LESSON_KIND].includes(p.proposal_type as string));

      const shownCount = proposals.length + lexiconAdds.length + growths.length + gatherings.length + gists.length + commitments.length
        + linkOffers.count + lessonOffers.count + supersedeOffers.count + aboutOffers.rows.length + fades.rows.length;
      // The offers waiting (memory/offers-waiting.ts, the count orient and the dashboard give) that no section
      // has room for: each section shows a few at a time, so say how many more there are rather than nothing.
      // About offers and fading memories are not proposals and are not in that count. A failed read says nothing.
      const shownOffers = shownCount - aboutOffers.rows.length - fades.rows.length;
      const waiting = await countOffersWaiting(env).catch((e) => {
        console.error(`ritual_tend: offers waiting not counted: ${e instanceof Error ? e.message : e}`);
        return shownOffers;
      });
      let output = shownCount
        ? TEND_PENDING_HEADING(shownCount)
        : TEND_PENDING_NONE;
      if (waiting > shownOffers) output += TEND_PENDING_MORE(waiting - shownOffers);

      if (resonances.length > 0) {
        output += TEND_RESONANCES_HEADING(resonances.length);
        output += TEND_RESONANCES_INTRO;
        for (const p of resonances) {
          output += `**#${p.id}** [${p.entity_a}]\n`;
          if (p.content_a) output += `  "${String(p.content_a).slice(0, 60)}..."${offerTags(p.deep_a, p.replaced_a)}\n`;
          if (p.content_b) output += `  "${String(p.content_b).slice(0, 60)}..."${offerTags(p.deep_b, p.replaced_b)}\n`;
          output += `  *${p.reason}*\n\n`;
        }
      }

      if (relations.length > 0) {
        output += TEND_RELATIONS_HEADING(relations.length);
        output += TEND_RELATIONS_INTRO;
        for (const p of relations) {
          output += `**#${p.id}** ${p.entity_a} (${p.type_a}) ↔ ${p.entity_b} (${p.type_b})\n`;
          if (p.content_a) output += `  "${String(p.content_a).slice(0, 60)}..."${offerTags(p.deep_a, p.replaced_a)}\n`;
          if (p.content_b) output += `  "${String(p.content_b).slice(0, 60)}..."${offerTags(p.deep_b, p.replaced_b)}\n`;
          output += `  *${p.reason}*\n\n`;
        }
      }

      if (proximities.length > 0) {
        output += TEND_PROXIMITY_HEADING(proximities.length);
        output += TEND_PROXIMITY_INTRO;
        for (const p of proximities) {
          output += `**#${p.id}** ${p.entity_a} ↔ ${p.entity_b}\n`;
          // The stored reason bakes in names and obs counts at proposal time and
          // goes stale after renames/merges (hygiene audit #9) — render it live.
          output += `  *${renderProximityReason(p.entity_a, p.count_a, p.entity_b, p.count_b, p.detail)}*\n\n`;
        }
      }

      if (compassAdds.length > 0) {
        output += TEND_COMPASS_HEADING(compassAdds.length);
        output += TEND_COMPASS_INTRO;
        for (const p of compassAdds) {
          output += `**#${p.id}**\n`;
          if (p.content_a) output += `  "${String(p.content_a).slice(0, 200)}..."\n`;
          output += `  *${p.reason}*\n\n`;
        }
      }

      if (identityAdds.length > 0) {
        output += TEND_SPINE_HEADING(identityAdds.length);
        output += TEND_SPINE_INTRO;
        for (const p of identityAdds) {
          output += `**#${p.id}**\n`;
          if (p.content_a) output += `  "${String(p.content_a).slice(0, 200)}..."\n`;
          output += `  *${p.reason}*\n\n`;
        }
      }

      if (lexiconAdds.length > 0) {
        output += TEND_LEXICON_HEADING(lexiconAdds.length);
        output += TEND_LEXICON_INTRO;
        for (const p of lexiconAdds) {
          output += `**#${p.id}** "${p.lexicon_term}"\n`;
          output += `  *${p.reason}*\n\n`;
        }
      }

      if (growths.length > 0) {
        output += TEND_ORGAN_HEADING(growths.length);
        output += TEND_ORGAN_INTRO;
        for (const p of growths) {
          const spec = specOf(p.detail);
          if (!spec) { output += `**#${p.id}** ${p.reason}\n\n`; continue; }
          output += `**#${p.id}** ${spec.name} (${spec.archetype}): ${spec.purpose}\n`;
          for (const v of spec.verbs) {
            const fields = v.fields.map((f) => `${f.name}: ${f.type}${f.enum ? ` [${f.enum.join("|")}]` : ""}${f.required ? "" : "?"}`).join(", ");
            output += `  ${spec.name}_${v.verb}(body${fields ? `, ${fields}` : ""}): ${v.description}\n`;
          }
          if (spec.archetype === "open_close") output += `  ${spec.name}_close(id, outcome)\n`;
          // Its read, made for every grown organ (grownToolNames), as the accept reply names it.
          output += `  ${listToolName(spec.name)}(${spec.archetype === "open_close" ? "filter?, " : ""}limit?)\n`;
          output += `  feeds: ${[spec.feeds.search ? "search" : null, spec.feeds.orient ? "orient" : null].filter(Boolean).join(", ") || "nothing"}\n\n`;
        }
      }

      if (gatherings.length > 0) {
        output += TEND_GATHERINGS_HEADING(gatherings.length);
        output += TEND_GATHERINGS_INTRO;
        for (const p of gatherings) {
          const d = gatherDetailOf(p.detail);
          output += `**#${p.id}**${d ? ` "${d.title}"` : ""}\n  *${p.reason}*\n`;
          if (d) {
            const members = await dbOf(env).many(`
              SELECT o.id, o.content, e.name AS entity_name FROM observations o JOIN entities e ON e.id = o.entity_id
              WHERE o.id = ANY($1::int[]) ORDER BY o.added_at, o.id LIMIT 6
            `, [d.members]);
            for (const m of members as Array<Record<string, unknown>>) {
              const c = String(m.content).replace(/\s+/g, " ");
              output += `  · #${m.id} (${m.entity_name}) ${c.slice(0, 90)}${c.length > 90 ? "..." : ""}\n`;
            }
            if (d.members.length > 6) output += TEND_GATHERING_MORE(d.members.length - 6);
          }
          output += "\n";
        }
      }

      if (gists.length > 0) {
        output += TEND_GISTS_HEADING(gists.length);
        output += TEND_GISTS_INTRO;
        for (const p of gists) {
          const d = consolidationDetailOf(p.detail);
          if (!d) { output += `**#${p.id}** ${p.reason}\n\n`; continue; }
          const entityName = String(p.entity_name ?? `#${d.entity_id}`);
          // Every member, read now, so a deleted one is named. Each live one
          // is shown whole, in its own words (round 5, answer 28, on Ghost's
          // condition): accepting the gist touches by link exactly these
          // (memory/consolidations.ts). One gone to the deep since is named,
          // not shown, and not touched.
          const members = ((await dbOf(env).many(`
            SELECT o.id, o.content, o.archived_at IS NOT NULL AS resting FROM observations o
            WHERE o.id = ANY($1::int[]) ORDER BY o.added_at, o.id
          `, [d.members]))) as Array<Record<string, unknown>>;
          const present = new Set(members.map((m) => Number(m.id)));
          const gone = d.members.filter((id) => !present.has(id));
          // Its words let go with a memory it gathered (round 5): no line to
          // offer, and who deleted it is said as the ledger tells it, never
          // the mind unless it was (review R5A-1).
          output += gistBlanked(d)
            ? TEND_GIST_BLANKED(p.id, d.members.length, entityName, await readDeletedBy(dbOf(env), "observations", gone))
            : TEND_GIST_OFFER(p.id, d.members.length, entityName, d.gist.replace(/\s+/g, " ").trim());
          for (const m of members.filter((m) => m.resting !== true)) output += TEND_GIST_MEMBER(m.id, String(m.content ?? ""));
          const resting = members.filter((m) => m.resting === true).map((m) => Number(m.id));
          if (resting.length) output += TEND_GIST_RESTING(resting);
          if (gone.length) output += TEND_GIST_GONE(gone);
          output += "\n";
        }
      }

      // After the gists (sleep wave): the links the daemon found, then the lessons it drafted.
      output += linkOffers.text;
      output += lessonOffers.text;
      output += supersedeOffers.text;

      if (aboutOffers.rows.length > 0) {
        output += TEND_ABOUT_HEADING(aboutOffers.rows.length, aboutOffers.total);
        output += TEND_ABOUT_INTRO;
        for (const r of aboutOffers.rows) output += TEND_ABOUT_ROW(r.id, r.label, r.entity, r.role, r.weight, r.writtenBy, clip(r.words, 100));
        if (aboutOffers.total > aboutOffers.rows.length) output += TEND_ABOUT_MORE(aboutOffers.total - aboutOffers.rows.length);
      }

      if (fades.rows.length > 0) {
        output += TEND_FADES_HEADING(fades.rows.length, fades.total);
        output += TEND_FADES_INTRO(fadeGrace);
        for (const f of fades.rows) {
          // On the forgetting clock the move uses, in the mind's own time zone, and always "about": a stretch away
          // that has not happened yet can still move the day.
          const ends = graceEndsAt(f.askedAt, fadeGrace, fadeClock?.spans ?? []);
          output += TEND_FADE_ROW(f.observationId, clip(f.content, 160), localDay(ends.at, mindTimeZone(env)));
        }
        if (fades.total > fades.rows.length) output += TEND_FADES_MORE(fades.total - fades.rows.length);
      }

      if (commitments.length > 0) {
        output += TEND_COMMITMENTS_HEADING(commitments.length);
        output += TEND_COMMITMENTS_INTRO;
        for (const p of commitments) {
          const d = commitmentDetailOf(p.detail);
          output += d ? TEND_COMMITMENT_OFFER(p.id, d.sentence, d.source.table, d.source.id) : `**#${p.id}** ${p.reason}\n`;
          output += "\n";
        }
      }

      if (wouldOffer.length > 0) {
        output += TEND_COMMITMENTS_SHADOW_HEADING;
        output += TEND_COMMITMENTS_SHADOW_INTRO;
        for (const d of wouldOffer) output += TEND_COMMITMENT_WOULD_OFFER(d.sentence, d.source.table, d.source.id);
        output += "\n";
      }

      // -------- not surfaced in 30+ days: the daemon's other review queue (orphan_observations) --------
      // One on an entity closed since it was queued (0042) is not
      // offered, nor counted, though the tick has not cleaned it out yet;
      // reopened, it is offered again. entity_id is NOT NULL with a foreign
      // key, so the join leaves the count as it was with nothing closed.
      const orphanTotal = await dbOf(env).one(`
        SELECT COUNT(*) as count ${NOT_SURFACED_QUEUE_SQL}
      `);
      const orphanCount = Number(orphanTotal?.count) || 0;

      const orphans = await dbOf(env).many(`
        SELECT oo.observation_id, oo.first_marked, oo.rescue_attempts,
               o.content, o.weight, o.charge, o.emotion, o.added_at,
               e.name as entity_name, e.entity_type,
               EXTRACT(DAY FROM AGE(NOW(), oo.first_marked))::INTEGER as days_orphaned
        ${NOT_SURFACED_QUEUE_SQL}
        ORDER BY oo.first_marked ASC, oo.observation_id ASC
        LIMIT 10
      `);

      // Ageing (phase 7 n6, memory/ageing.ts), for an armed mind: the
      // orphans the mind is shown are offered unprompted, kept for the echo
      // rule only (the list is not shaped). Nothing for any other mind.
      if (isSelf(ctx.actor) && orphans?.length && (await ageingArmedNow(env))) {
        await logOffers(env, "tend", orphans.map((o) => ({ key: ageingKey("observations", Number(o.observation_id)) })));
      }

      output += TEND_ORPHANS_HEADING(orphanCount, orphans?.length || 0);
      output += TEND_ORPHANS_INTRO;

      if (!orphans?.length) {
        output += TEND_ORPHANS_NONE;
      } else {
        for (const o of orphans) {
          const weightIcon = o.weight === 'heavy' ? '⬛' : o.weight === 'medium' ? '◼' : '▪';
          const emotionTag = o.emotion ? ` [${o.emotion}]` : '';
          output += TEND_ORPHAN_ROW(o.observation_id, weightIcon, o.weight, o.days_orphaned, emotionTag);
          output += `**${o.entity_name}** (${o.entity_type}): ${String(o.content).slice(0, 100)}...\n`;
          if ((o.rescue_attempts as number) > 0) {
            output += TEND_ORPHAN_RESCUES(o.rescue_attempts);
          }
          output += "\n";
        }
      }

      // A kind only the mind accepts has its line whenever one can come, not
      // only while one waits (tools_v2 report, 5 Oct, point 11): a growth is
      // always possible (organ_grow is listed), a gathering for a mind the night
      // pass gathers for (event_gather). The flag is read only when none of
      // its kind is listed.
      const gatherLine = gatherings.length > 0 || (await readMindFlag(env, "event_gather"));

      output += TEND_ACTIONS_HEADING;
      output += TEND_ACTION_RELATION;
      // Bug 22: only where link offers are shown, so the list without them reads as before.
      if (linkOffers.count > 0) output += TEND_ACTION_LINK;
      if (supersedeOffers.count > 0) output += TEND_ACTION_SUPERSEDE;
      output += TEND_ACTION_COMPASS;
      output += TEND_ACTION_SPINE;
      output += TEND_ACTION_LEXICON;
      output += TEND_ACTION_ORGAN;
      if (gatherLine) output += TEND_ACTION_GATHER;
      if (gists.length > 0) output += TEND_GIST_ACTION;
      if (fades.rows.length > 0) output += TEND_FADE_ACTION;
      if (aboutOffers.rows.length > 0) output += TEND_ABOUT_ACTION;
      if (commitments.length > 0) output += TEND_COMMITMENT_ACTION;
      output += TEND_ACTION_REJECT;
      output += TEND_ACTION_RESCUE;
      output += TEND_ACTION_ARCHIVE;
      output += `\n${TEND_DECLARE_ACTION}`;
      return output;
    }

    case "accept": {
      if (!proposalId) return TEND_ACCEPT_NEEDS_ID;

      // Pull the proposal + the seed observation (for compass/identity additions)
      const proposal = await dbOf(env).one(`
        SELECT dp.*,
               ea.name as entity_a, eb.name as entity_b,
               ea.primary_context as context_a, eb.primary_context as context_b,
               oa.content as seed_content
        FROM daemon_proposals dp
        LEFT JOIN entities ea ON dp.from_entity_id = ea.id
        LEFT JOIN entities eb ON dp.to_entity_id = eb.id
        LEFT JOIN observations oa ON dp.from_obs_id = oa.id
        WHERE dp.id = $1 AND dp.status = 'pending'
      `, [proposalId]);

      if (!proposal) return TEND_NOT_FOUND(proposalId);

      const ptype = proposal.proposal_type as string;

      if (MIND_ONLY_KINDS.includes(ptype) && ctx.actor !== 'self:tend') {
        return TEND_MINDS_TO_ACCEPT(proposalId, KIND_WORDS[ptype]);
      }

      // -------- organ_growth: grow the organ the mind asked for ----------
      if (ptype === 'organ_growth') {
        if (!surface) throw new Error("ritual_tend: accepting an organ's growth needs the tool surface (mcp/surface.ts resolveTool passes it)");
        try {
          const grown = await acceptOrganGrowth(env, ctx, proposalId, await surface.knownToolNames(env));
          surface.forgetSurface(env);
          const note = grown.selfNote ? TEND_GROWN_SELF_NOTE(grown.selfNote) : "";
          return TEND_GROWN(grown.name, grown.tools.join(", "), note, proposalId);
        } catch (e) {
          if (e instanceof OrganRefused) return TEND_STILL_PENDING(e.message, proposalId);
          throw e;
        }
      }

      // -------- event_gather: gather the observations into one happening ----------
      if (ptype === 'event_gather') {
        try {
          const g = await acceptGathering(env, ctx, proposalId, {
            title: typeof params.title === 'string' ? params.title : null,
            gist: typeof params.gist === 'string' ? params.gist : null,
          });
          const left = g.leftOut.length ? TEND_GATHER_LEFT_OUT(g.leftOut.map((id) => `#${id}`).join(", ")) : "";
          return TEND_GATHERED(g.members.length, g.eventId, g.title, left, proposalId);
        } catch (e) {
          if (e instanceof GatherRefused) return TEND_STILL_PENDING(e.message, proposalId);
          throw e;
        }
      }

      // -------- consolidation: keep the gist beside its memories ----------
      // As offered it is the daemon's reading; with content, the mind's own
      // words. Either way the memories stay where they are.
      if (ptype === 'consolidation') {
        try {
          const g = await acceptConsolidation(env, ctx, proposalId, {
            content: typeof params.content === 'string' ? params.content : null,
          });
          const kept = g.rewritten ? GIST_KEPT_OWN(g.observationId, g.members.length) : GIST_KEPT(g.observationId, g.members.length);
          return TEND_ACCEPTED_AFTER(kept, proposalId);
        } catch (e) {
          if (e instanceof ConsolidationRefused) return TEND_STILL_PENDING(e.message, proposalId);
          throw e;
        }
      }

      // -------- link (sleep wave): keep the pair as a link the mind confirms ----------
      // A disagreement needs the mind's kind; without it nothing is written and
      // the offer stays pending. For any other offer kind is optional and the
      // mind's wins over the daemon's; relation_type is answered, not taken. The pair is kept as a link written by
      // daemon:nightlinks, confirmed by self:tend (memory/link-proposals.ts).
      if (ptype === LINK_KIND) {
        const r = await acceptLinkProposal(env, ctx, proposal, params);
        if (r.text !== undefined) return r.text;
        const w = r.kept;
        const said = w.confirmedNow ? TEND_PAIR_CONFIRMING(w) : w.existing ? TEND_PAIR_ALREADY(w) : TEND_PAIR_LINKED(w);
        return TEND_ACCEPTED_AFTER(said, proposalId);
      }

      // -------- lesson (sleep wave): keep the drafted lesson, as offered or in the mind's words ----------
      if (ptype === LESSON_KIND) return lessonGlue.acceptLessonProposal(env, ctx, proposal, params);

      // -------- supersede: retire the older memory of a long pair, in favour of the newer ----------
      // The mind's alone (above). Nothing is retired without this accept (memory/supersede.ts).
      if (ptype === SUPERSEDE_KIND) return acceptSupersedeProposal(env, ctx, proposal);

      // -------- commitment (search step 7): accept opens the thread ----------
      // Ghost's condition: nothing written without my accept. This is that
      // accept. The thread is opened through the write layer's door for
      // threads (memory/threads.ts openThread: the same insert, entity links
      // and carried vector as active_carry) as who accepts, so its written_by
      // says the mind accepted it in tend (self:tend), not that it carried it.
      // The proposal is claimed first, so two accepts at once open one thread.
      if (ptype === COMMITMENT_KIND) {
        const d = commitmentDetailOf(proposal.detail);
        if (!d) return TEND_COMMITMENT_NO_SENTENCE(proposalId);
        const own = typeof params.content === 'string' ? params.content.trim() : '';
        const content = own || d.sentence;
        // The claim, the thread's row and the proposal's note of it are one transaction: all of them or
        // none, so a failure (or the process going) between them leaves the proposal pending, never
        // accepted with no thread. The entity links and the carried vector follow the commit.
        const context = COMMITMENT_THREAD_CONTEXT(d.source.table, d.source.id);
        const threadId = await withTx(env, async (tx) => {
          const claimed = await tx.one(`
            UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
            WHERE id = $1 AND status = 'pending'
            RETURNING id
          `, [proposalId]);
          if (!claimed) return null;
          // The mind has just accepted this very sentence and the pass already deduped it against
          // open threads (daemon/commitments.ts), so the thread dedupe's "this looks like thread X" is
          // not asked a second time: force.
          const opened = await openThread(env, ctx, {
            content, threadType: 'intention', priority: 'medium', context, force: true,
          }, tx);
          await tx.exec(`
            UPDATE daemon_proposals SET detail = detail || jsonb_build_object('thread_id', $1::text) WHERE id = $2
          `, [opened, proposalId]);
          return opened;
        });
        if (threadId === null) return TEND_NOT_FOUND(proposalId);
        await finishOpenedThread(env, threadId, content, context);
        return COMMITMENT_OPENED(Number(proposalId), threadId, content);
      }

      // -------- compass_addition: materialize a compass row ----------
      if (ptype === 'compass_addition') {
        const kind = (params.kind as string | undefined) || 'value';
        if (!['value', 'belief', 'ideology', 'boundary', 'commitment'].includes(kind)) {
          return TEND_BAD_COMPASS_KIND(kind);
        }
        const overrideContent = params.content as string | undefined;
        const content = overrideContent?.trim() || (proposal.seed_content as string | null)?.trim();
        if (!content) return TEND_NO_SEED(proposalId);

        // Claimed first, in one transaction with the row it makes (as the lessons are): two accepts at
        // once make one row, and a failure leaves the proposal pending with nothing written.
        const inserted = await withTx(env, async (tx) => {
          const claimed = await tx.one(`
            UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
            WHERE id = $1 AND status = 'pending'
            RETURNING id
          `, [proposalId]);
          if (!claimed) return null;
          const row = await tx.one<{ id: number }>(`
            INSERT INTO compass (kind, content, weight, asserted_count, last_asserted_at${provCols})
            VALUES ($1, $2, $3, 1, NOW()${provMarks(4)})
            RETURNING id
          `, [kind, content, (proposal.confidence as number) || 0.7, ...prov.values]);

          if (proposal.from_obs_id && row) {
            try {
              // A savepoint: the provenance is optional, and its failure must not abort the transaction.
              await tx.savepoint(() => tx.exec(`
                INSERT INTO compass_provenance (compass_id, source_type, source_id, reason, strength)
                VALUES ($1, 'observation', $2, $3, 1.0)
                ON CONFLICT (compass_id, source_type, source_id) DO NOTHING
              `, [row.id, proposal.from_obs_id, TEND_COMPASS_REASON]));
            } catch {
              /* provenance is optional */
            }
          }
          return row ?? { id: undefined };
        });
        if (!inserted) return TEND_NOT_FOUND(proposalId);

        return TEND_COMPASS_CREATED(inserted?.id, kind, content.slice(0, 120), content.length > 120 ? '...' : '', proposalId);
      }

      // -------- identity_addition: materialize an identity (spine) row ----------
      if (ptype === 'identity_addition') {
        const section = (params.section as string | undefined)?.trim();
        if (!section) return TEND_SPINE_NEEDS_SECTION;
        if (section.startsWith('core.values.')) {
          return TEND_SPINE_CORE_VALUES;
        }
        const overrideContent = params.content as string | undefined;
        const content = overrideContent?.trim() || (proposal.seed_content as string | null)?.trim();
        if (!content) return TEND_NO_SEED(proposalId);

        // Claimed first, in one transaction with the row it makes: see compass_addition. The vector follows the commit.
        const made = await withTx(env, async (tx) => {
          const claimed = await tx.one(`
            UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
            WHERE id = $1 AND status = 'pending'
            RETURNING id
          `, [proposalId]);
          if (!claimed) return null;
          const inserted = await tx.one<{ id: number }>(
            `INSERT INTO identity (section, content, weight, connections${provCols}) VALUES ($1, $2, $3, $4${provMarks(5)}) RETURNING id`,
            [section, content, (proposal.confidence as number) || 0.7, '', ...prov.values],
          );
          const identityId = Number(inserted?.id ?? 0);
          // The row cites where it came from, in the same transaction (audit 4#4): the memory it was seeded from, and
          // the proposal that offered it. A compass accept keeps compass_provenance; a spine row had nothing.
          if (identityId) {
            await tx.exec(`
              INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
              VALUES ('identity', $1, 'daemon_proposals', $2, 'proposed_by', $3)
              ON CONFLICT DO NOTHING
            `, [identityId, String(proposalId), ctx.actor]);
            if (proposal.from_obs_id != null) {
              await tx.exec(`
                INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
                VALUES ('identity', $1, 'observations', $2, 'inferred_from', $3)
                ON CONFLICT DO NOTHING
              `, [identityId, String(proposal.from_obs_id), ctx.actor]);
            }
          }
          return { identityId };
        });
        if (!made) return TEND_NOT_FOUND(proposalId);
        const identityId = made.identityId;
        if (identityId) await bestEffort(`Identity vector for ${identityId}`, () => syncIdentityVector(env, identityId));

        return TEND_SPINE_ADDED(section, content.slice(0, 120), content.length > 120 ? '...' : '', proposalId);
      }

      // -------- lexicon_addition: the mind gives the word its feel ----------
      // The daemon only knows the word recurs; how it feels is the mind's to
      // say, so accept without valence/arousal is refused, not defaulted.
      if (ptype === 'lexicon_addition') {
        const term = lexiconKey(proposal.lexicon_term);
        if (!term) return TEND_LEXICON_NO_WORD(proposalId);
        if (params.valence === undefined || params.arousal === undefined) {
          return TEND_LEXICON_NEEDS_FEELING(term);
        }
        const bad = checkFeel(params.valence, params.arousal);
        if (bad) return bad;
        const note = typeof params.note === 'string' && params.note.trim() ? params.note.trim() : null;

        // Claimed first, in one transaction with the word it writes, as every other accept is (audit 4#6): two
        // accepts at once write once, and an accept that races a reject writes nothing.
        const taught = await withTx(env, async (tx) => {
          const claimed = await tx.one(`
            UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
            WHERE id = $1 AND status = 'pending'
            RETURNING id
          `, [proposalId]);
          if (!claimed) return false;
          await tx.exec(`
            INSERT INTO mind_lexicon (term, valence, arousal, note, source)
            VALUES ($1, $2, $3, $4, 'tend')
            ON CONFLICT (term) DO UPDATE
              SET valence = EXCLUDED.valence, arousal = EXCLUDED.arousal, note = EXCLUDED.note,
                  source = 'tend', updated_at = NOW()
          `, [term, params.valence, params.arousal, note]);
          return true;
        });
        if (!taught) return TEND_NOT_FOUND(proposalId);

        return TEND_LEXICON_ADDED(term, params.valence, params.arousal, proposalId);
      }

      // -------- default: relation/resonance/proximity — needs relation_type ----------
      // A co-surfacing pair is offered whether or not its entities are related
      // (Simon, 11 Oct 2026, CS-2); accepting one whose entities already are
      // writes the memory link and no second relation, and then needs no
      // relation_type. Proximity is about the entities, and is never offered
      // for a related pair, so it always writes one. Everything is one
      // transaction that claims the proposal first, so two accepts at once
      // (the dashboard and the mind, a double submit) cannot both write.
      const isPair = (ptype === 'relation' || ptype === 'resonance') && Boolean(proposal.from_obs_id && proposal.to_obs_id);
      if (!relationType && !isPair) return NEEDS_RELATION_TYPE;

      const accepted = await withTx(env, async (tx) => {
        const claimed = await tx.one(`
          UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
          WHERE id = $1 AND status = 'pending'
          RETURNING id
        `, [proposalId]);
        if (!claimed) return null;

        let alreadyRelated: string[] = [];
        if (isPair) {
          // Two different proposals for the same two entities are ordered too.
          if (proposal.from_entity_id != null && proposal.to_entity_id != null) {
            const [lo, hi] = [Number(proposal.from_entity_id), Number(proposal.to_entity_id)].sort((x, y) => x - y);
            await tx.one(`SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))`, [RELATION_PAIR_LOCK, `${lo}:${hi}`]);
          }
          alreadyRelated = await relationTypesJoining(
            tx,
            { id: proposal.from_entity_id, name: proposal.entity_a },
            { id: proposal.to_entity_id, name: proposal.entity_b },
          );
        }
        // Nothing is written yet: the claim goes back with the refusal.
        if (alreadyRelated.length === 0 && !relationType) throw new NeedsRelationType();

        if (alreadyRelated.length === 0) {
          await insertRelation(tx, ctx, {
            from: proposal.entity_a as string,
            to: proposal.entity_b as string,
            type: relationType,
            fromContext: proposal.context_a,
            toContext: proposal.context_b,
            storeIn: proposal.context_a,
          });
        }

        let kept: TendPairWritten | null = null;
        if (proposal.from_obs_id && proposal.to_obs_id) {
          const [smaller, larger] = (proposal.from_obs_id as number) < (proposal.to_obs_id as number)
            ? [proposal.from_obs_id, proposal.to_obs_id]
            : [proposal.to_obs_id, proposal.from_obs_id];
          await tx.exec(`
            UPDATE co_surfacing SET relation_created = 1 WHERE obs_a_id = $1 AND obs_b_id = $2
          `, [smaller, larger]);
          kept = await keepTendPair(tx, ctx, proposal);
        }
        return { alreadyRelated, kept };
      }).catch((e) => {
        if (e instanceof NeedsRelationType) return "needs-type" as const;
        throw e;
      });

      if (accepted === "needs-type") return NEEDS_RELATION_TYPE;
      if (!accepted) return TEND_NOT_FOUND(proposalId);

      const linked = await tendPairLine(env, accepted.kept);

      if (accepted.alreadyRelated.length > 0) {
        const said = TEND_RELATION_EXISTS(proposal.entity_a, proposal.entity_b, accepted.alreadyRelated);
        const also = accepted.kept !== null && !linked ? ` ${TEND_RELATION_EXISTS_LINKED}` : "";
        return TEND_RELATION_DONE(said, also, linked, proposalId);
      }

      return TEND_RELATION_CREATED(proposal.entity_a, relationType, proposal.entity_b, linked, proposalId);
    }

    case "reject": {
      if (!proposalId) return TEND_REJECT_NEEDS_ID;

      if (ctx.actor !== 'self:tend') {
        const kind = await dbOf(env).one(`SELECT proposal_type FROM daemon_proposals WHERE id = $1`, [proposalId]);
        if (kind && MIND_ONLY_KINDS.includes(kind.proposal_type as string)) {
          return TEND_MINDS_TO_REJECT(proposalId, KIND_WORDS[kind.proposal_type as string]);
        }
      }

      // Gate J (RESHAPE-2-SPEC.md, 2026-07-11): stamp the pair's live
      // co_surfacing.co_count at rejection time, so a future daemon pass can
      // tell a stale "no" from new evidence (co_count has since climbed well
      // past what Simon actually reviewed). NULL when there's no obs pair to
      // look up (proximity/compass/identity_addition proposals) or no
      // co_surfacing row yet — those rejections stay sticky forever, no
      // retroactive flood.
      let coCountAtResolution: number | null = null;
      const pairRow = await dbOf(env).one(`
        SELECT from_obs_id, to_obs_id, proposal_type FROM daemon_proposals WHERE id = $1
      `, [proposalId]);

      // A night link offer rejected is rejected for good, without Gate J's
      // stamp: the pair is never offered again. A drafted lesson rejected
      // blanks its words and keeps its ids (the lesson glue, as a gist below).
      if (pairRow?.proposal_type === LINK_KIND) return rejectLinkProposal(env, ctx, Number(proposalId));
      // A possible supersede rejected keeps both memories, and the row: the pair is never offered again.
      if (pairRow?.proposal_type === SUPERSEDE_KIND) return rejectSupersedeProposal(env, Number(proposalId));
      if (pairRow?.proposal_type === LESSON_KIND) {
        const row = await dbOf(env).one(`SELECT * FROM daemon_proposals WHERE id = $1`, [proposalId]);
        return row ? lessonGlue.rejectLessonProposal(env, ctx, row) : TEND_NOT_FOUND(proposalId);
      }

      // A gist rejected keeps only the ids it gathered (round 5; Simon, 5
      // Oct: "Blank the gist text on reject ... keep the ids only"): its
      // words go in the same statement as the rejection, as a deleted kept
      // gist's do (shared/surgery.ts). The ids stay, so the daemon never
      // offers the same gathering again. A gist has no pair to stamp.
      if (pairRow?.proposal_type === 'consolidation') {
        const rejected = await dbOf(env).exec(`
          UPDATE daemon_proposals
          SET status = 'rejected', resolved_at = NOW(),
              detail = CASE WHEN jsonb_typeof(detail) = 'object' THEN jsonb_set(detail, '{gist}', to_jsonb($1::text)) ELSE detail END
          WHERE id = $2 AND status = 'pending'
        `, [FRAGMENT_REMOVED, proposalId]);
        if (rejected === 0) return TEND_NOT_FOUND(proposalId);
        return TEND_REJECTED(proposalId);
      }

      if (pairRow?.from_obs_id && pairRow?.to_obs_id) {
        const [smaller, larger] = (pairRow.from_obs_id as number) < (pairRow.to_obs_id as number)
          ? [pairRow.from_obs_id, pairRow.to_obs_id]
          : [pairRow.to_obs_id, pairRow.from_obs_id];
        const coSurfaceRow = await dbOf(env).one(`
          SELECT co_count FROM co_surfacing WHERE obs_a_id = $1 AND obs_b_id = $2
        `, [smaller, larger]);
        coCountAtResolution = coSurfaceRow ? Number(coSurfaceRow.co_count) : null;
      }

      const result = await dbOf(env).exec(`
        UPDATE daemon_proposals
        SET status = 'rejected', resolved_at = NOW(), co_count_at_resolution = $1
        WHERE id = $2 AND status = 'pending'
      `, [coCountAtResolution, proposalId]);

      if (result === 0) {
        return TEND_NOT_FOUND(proposalId);
      }

      return TEND_REJECTED(proposalId);
    }

    case "rescue": {
      if (!observationId) return TEND_RESCUE_NEEDS_ID;
      return handleMindOrphans(env, { action: "surface", observation_id: observationId });
    }

    case "archive": {
      if (!observationId) return TEND_ARCHIVE_NEEDS_ID;
      return handleMindOrphans(env, { action: "archive", observation_id: observationId });
    }

    case "declare": {
      // Review item 11: the mind says how it knows rows it holds (memory/declare.ts).
      try {
        const r = await declareKnown(env, ctx, {
          ids: params.ids, table: params.table, howKnown: params.how_known, toldBy: params.told_by,
          note: params.note, changeReason: params.change_reason,
        });
        return describeDeclare(r);
      } catch (e) {
        if (e instanceof DeclareRefused) return TEND_REFUSED(e.message);
        throw e;
      }
    }

    // About offers (links round 1): the mind answers a link a pass offered. For a mind without the links switch these are
    // the unknown actions they always were.
    case "about_accept":
    case "about_decline": {
      if (!(await readMindFlag(env, "links"))) return TEND_UNKNOWN_ACTION(action);
      // Only the mind answers: an HTTP caller's accept of an offer is refused, as the other mind-only kinds are.
      if (!(ctx.actor === "self" || ctx.actor.startsWith("self:"))) return TEND_ABOUT_MINDS_ONLY(action);
      const aboutId = Number(params.about_id);
      if (!Number.isSafeInteger(aboutId) || aboutId < 1) return TEND_ABOUT_NEEDS_ID(action);
      const r = await answerAbout(env, ctx, aboutId, action === "about_accept" ? "accept" : "decline");
      if (r.status === "gone") return TEND_ABOUT_GONE(aboutId);
      return r.status === "accepted"
        ? TEND_ABOUT_ACCEPTED(aboutId, r.label, r.entity, r.role)
        : TEND_ABOUT_DECLINED(aboutId, r.label, r.entity);
    }

    default:
      return TEND_UNKNOWN_ACTION(action);
  }
}

export const RITUAL_TEND_TOOL: MCPToolDefinition = {
  name: "ritual_tend",
  description: RITUAL_TEND_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "accept", "reject", "rescue", "archive", "declare"],
        description: RITUAL_TEND_PARAMS.action
      },
      proposal_id: {
        type: "number",
        description: RITUAL_TEND_PARAMS.proposal_id
      },
      observation_id: {
        type: "number",
        description: RITUAL_TEND_PARAMS.observation_id
      },
      relation_type: {
        type: "string",
        description: RITUAL_TEND_PARAMS.relation_type
      },
      kind: {
        type: "string",
        description: RITUAL_TEND_PARAMS.kind
      },
      section: {
        type: "string",
        description: RITUAL_TEND_PARAMS.section
      },
      content: {
        type: "string",
        description: RITUAL_TEND_PARAMS.content
      },
      valence: {
        type: "number",
        description: RITUAL_TEND_PARAMS.valence
      },
      arousal: {
        type: "number",
        description: RITUAL_TEND_PARAMS.arousal
      },
      note: {
        type: "string",
        description: RITUAL_TEND_PARAMS.note
      },
      ids: {
        type: "array",
        items: { type: "number" },
        description: RITUAL_TEND_PARAMS.ids
      },
      table: {
        type: "string",
        enum: ["observations", "journals"],
        description: RITUAL_TEND_PARAMS.table
      },
      how_known: {
        type: "string",
        enum: ["lived", "told", "read", "inferred"],
        description: RITUAL_TEND_PARAMS.how_known
      },
      told_by: {
        type: "string",
        description: RITUAL_TEND_PARAMS.told_by
      },
      change_reason: {
        type: "string",
        description: RITUAL_TEND_PARAMS.change_reason
      },
      title: {
        type: "string",
        description: RITUAL_TEND_PARAMS.title
      },
      gist: {
        type: "string",
        description: RITUAL_TEND_PARAMS.gist
      }
    },
    required: []
  }
};
