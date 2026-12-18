/**
 * handleMindHealth — mind health diagnostics.
 * Multi-category health scoring with subconscious + database + threads
 * + journals + identity + activity + living surface + salience.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { CO_SURFACING_TRACE, getSubconsciousState } from "../../daemon/state";
import { moodWord } from "../../daemon/mood";
import { errClass } from "../../shared/err-class";
import { latestParity, parityTotals, type AffectParity, type ParityCount } from "../../daemon/parity";
import { ledgerAuditHealthLine } from "../../daemon/ledger-audit";
import { commitmentsShadowLine } from "../../daemon/commitments";
import { nightLinksShadowLine } from "../../daemon/night-links";
import { linkFadeLine } from "../../memory/link-fade";
import { cueHealthLine } from "../../shared/cue-days";
import { retirementDay, retirementOf } from "../../shared/embedding-providers";
import { InvalidEmbeddingProvider, readLessonProposalsOn, readTellsOfForgetting, readEmbeddingProviderName, readMindFlag } from "../../shared/mind-settings";
import { FAILED_PASSES_WINDOW_HOURS, WAITING_KINDS, EMBEDDING_BACKFILL_CAP } from "../../shared/constants";
import { dormancyLine, livedDaysLine, readDormancy } from "../../daemon/dormancy";
import { readLivedClock } from "../../daemon/lived-days";
import { nightHealthLine, readDeepLastNight, readLastNight } from "../../daemon/night-log";
import { asRefusal } from "../../daemon/cite-guard";
import { countOffersWaiting } from "../../memory/offers-waiting";
import { readExternal, readLeaves, whatLeavesLines } from "../../shared/leaves";
import { weatherLocation } from "../../shared/weather-api";
import { ageingHealthLines } from "../../memory/ageing";
import { countWaitingVectors } from "../../shared/unembedded";
import { readOrganHealth, type OrganHealth } from "../../memory/organs";
import { ageText } from "../../voice/common";
import {
  ORGANS_HEALTH_HEADING, ORGAN_HEALTH_LINE, CO_SURFACING_UNCOUNTED, NOT_YET_EMBEDDED, FAILED_CITE_REFUSED,
  HEALTH_SUBCONSCIOUS_NEVER, HEALTH_MOOD_NONE, HEALTH_MOOD_TOO_FEW, HEALTH_MOOD_UNAVAILABLE, HEALTH_VERY_STALE, HEALTH_EMBEDDING_REFUSED, HEALTH_EMBEDDER_RETIRING, HEALTH_FAILED_PASSES,
  HEALTH_PARITY_NOT_RUN, CUE_HEALTH_UNREADABLE, HEALTH_PARITY_LAST, HEALTH_UNRESOLVED_LINKS, MIND_HEALTH_DESCRIPTION,
  HEALTH_LINKED, HEALTH_SUPERSEDED, HEALTH_AUTO_SUPERSEDE, HEALTH_DORMANCY_UNREAD, HEALTH_OVERALL, HEALTH_FAULT, HEALTH_COMPASS_NOT_MEASURED, HEALTH_COMPASS_NEVER,
  HEALTH_LIVED_DAYS_UNREAD,
} from "../../voice/health";
import { localDay, mindTimeZone } from "../../shared/time";
import { readAutoSupersede } from "../../memory/supersede";
import { linkCounts, OBSERVATION_LIVE, ORPHAN_KINDS, THING_LIVE, thingOnNoThing, UNWOVEN_KINDS } from "../../memory/unlinked";
import { dbOf } from "../../db";

export async function handleMindHealth(env: Env, params: Record<string, unknown> = {}): Promise<string> {
  // A measurement that fails is "couldn't read", never a zero: it is unreadable and withholds the
  // Overall score.
  const unreadable = new Set<string>();
  const observe = <T>(metric: string, read: Promise<T>): Promise<T | null> =>
    read.catch(() => { unreadable.add(metric); return null; });
  const show = (metric: string, value: string | number): string | number =>
    unreadable.has(metric) ? "couldn't read" : value;

  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

  // Get subconscious state first
  const subconscious = await getSubconsciousState(env);
  // Links round 1: about rows count toward a thing standing alone, and the Linked line is shown, only with the switch on.
  const linksOn = await readMindFlag(env, "links");

  const [
    entityCount, obsCount, relationsCount, activeThreads, staleThreads,
    resolvedRecent, journalCount, journalsRecent, identityCount, notesCount,
    contextCount, relationalCount, entitiesByContext, recentObs,
    // v2.0.0 additions
    proposalCount, notSurfacedCount, archivedObsCount,
    salienceFoundational, salienceActive, salienceBackground, salienceArchive,
    avgNovelty, surfacedRecent,
    // Reshape Phase B
    spineCount, compassCount, compassEdges, compassByKind,
    // Reshape Phase H+
    graphStats
  ] = await Promise.all([
    observe("entityCount", dbOf(env).one(`SELECT COUNT(*) as c FROM entities`)),
    observe("obsCount", dbOf(env).one(`SELECT COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE}`)),
    observe("relationsCount", dbOf(env).one(`SELECT COUNT(*) as c FROM relations`)),
    observe("activeThreads", dbOf(env).one(`SELECT COUNT(*) as c FROM threads WHERE status = 'active'`)),
    observe("staleThreads", dbOf(env).one(`SELECT COUNT(*) as c FROM threads WHERE status = 'active' AND updated_at < $1`, [sevenDaysAgo])),
    observe("resolvedRecent", dbOf(env).one(`SELECT COUNT(*) as c FROM threads WHERE status = 'resolved' AND resolved_at > $1`, [sevenDaysAgo])),
    observe("journalCount", dbOf(env).one(`SELECT COUNT(*) as c FROM journals`)),
    observe("journalsRecent", dbOf(env).one(`SELECT COUNT(*) as c FROM journals WHERE created_at > $1`, [sevenDaysAgo])),
    observe("identityCount", dbOf(env).one(`SELECT COUNT(*) as c FROM identity WHERE archived_at IS NULL`)),
    observe("notesCount", dbOf(env).one(`SELECT COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE} AND (o.charge IN ('active', 'processing') OR (o.charge = 'fresh' AND o.added_at < $1))`, [sevenDaysAgo])),
    observe("contextCount", dbOf(env).one(`SELECT COUNT(*) as c FROM context_entries`)),
    observe("relationalCount", dbOf(env).one(`SELECT COUNT(*) as c FROM relational_state`)),
    observe("entitiesByContext", dbOf(env).many(`SELECT o.context, COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE} GROUP BY o.context`)),
    observe("recentObs", dbOf(env).one(`SELECT COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE} AND o.added_at > $1`, [sevenDaysAgo])),
    // v2.0.0 queries
    // Pending as ritual_tend offers them: held by a closed entity (0042), not counted.
    observe("proposalCount", countOffersWaiting(env).then((c) => ({ c }))),
    // Not surfaced for 30 days (once called "orphans"; an orphan is now a row on no thing, memory/unlinked.ts). Live rows only.
    observe("notSurfacedCount", dbOf(env).one(`SELECT COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE} AND (o.last_surfaced_at IS NULL OR o.last_surfaced_at < $1) AND (o.charge != 'metabolized' OR o.charge IS NULL) AND o.added_at < $2`, [thirtyDaysAgo, sevenDaysAgo])),
    observe("archivedObsCount", dbOf(env).one(`SELECT COUNT(*) as c FROM observations WHERE archived_at IS NOT NULL`)),
    observe("salienceFoundational", dbOf(env).one(`SELECT COUNT(*) as c FROM entities WHERE salience = 'foundational'`)),
    observe("salienceActive", dbOf(env).one(`SELECT COUNT(*) as c FROM entities WHERE salience = 'active' OR salience IS NULL`)),
    observe("salienceBackground", dbOf(env).one(`SELECT COUNT(*) as c FROM entities WHERE salience = 'background'`)),
    observe("salienceArchive", dbOf(env).one(`SELECT COUNT(*) as c FROM entities WHERE salience = 'archive'`)),
    observe("avgNovelty", dbOf(env).one(`SELECT AVG(o.novelty_score) as avg FROM observations o WHERE ${OBSERVATION_LIVE} AND o.novelty_score IS NOT NULL`)),
    observe("surfacedRecent", dbOf(env).one(`SELECT COUNT(*) as c FROM observations o WHERE ${OBSERVATION_LIVE} AND o.last_surfaced_at > $1`, [sevenDaysAgo])),
    // Reshape Phase B: spine / compass split. Spine = identity rows that
    // weren't migrated to compass in 0004. Compass = compass table count.
    observe("spineCount", dbOf(env).one(`SELECT COUNT(*) as c FROM identity WHERE section NOT LIKE 'core.values.%' AND archived_at IS NULL`)),
    observe("compassCount", dbOf(env).one(`SELECT COUNT(*) as c FROM compass`)),
    observe("compassEdges", dbOf(env).one(`SELECT COUNT(*) as c FROM compass_provenance`)),
    observe("compassByKind", dbOf(env).many(`SELECT kind, COUNT(*) as c FROM compass GROUP BY kind`)),
    // Reshape Phase H+: graph health — actionable signal for relation work. A relation counts by its ids, or by name where an id is
    // NULL (as memory/unlinked.ts counts it); a memory counts while it is live. Standing alone is memory/unlinked.ts's thing on no thing.
    observe("graphStats", dbOf(env).one(`
      WITH entity_stats AS (
        SELECT e.id, e.name,
          (SELECT COUNT(*) FROM relations r WHERE r.from_entity_id = e.id OR r.to_entity_id = e.id
             OR (r.from_entity_id IS NULL AND r.from_entity = e.name) OR (r.to_entity_id IS NULL AND r.to_entity = e.name)) AS rel_count,
          (SELECT COUNT(*) FROM observations o WHERE o.entity_id = e.id AND ${OBSERVATION_LIVE}) AS obs_count,
          (${THING_LIVE("e")} AND ${thingOnNoThing("e", { about: linksOn })}) AS alone
        FROM entities e
      )
      SELECT
        SUM(CASE WHEN alone THEN 1 ELSE 0 END) AS alone,
        SUM(CASE WHEN rel_count >= 1 THEN 1 ELSE 0 END) AS connected,
        SUM(CASE WHEN obs_count >= 4 AND rel_count <= 1 THEN 1 ELSE 0 END) AS sparse_ripe,
        SUM(CASE WHEN rel_count >= 10 THEN 1 ELSE 0 END) AS hubs,
        SUM(CASE WHEN obs_count = 0 THEN 1 ELSE 0 END) AS no_obs,
        ROUND(AVG(rel_count)::numeric, 2) AS avg_degree,
        MAX(rel_count) AS max_degree
      FROM entity_stats
    `))
  ]);

  // Observations retired as replaced, in all and in the last 7 days (superseded_by set, retired within the week). A count that
  // cannot be read says so, not 0. What the mind chose about auto-supersede is said only when it chose.
  const supersededRow = await observe("supersededCount", dbOf(env).one(
    `SELECT COUNT(*) FILTER (WHERE superseded_by IS NOT NULL) AS total,
            COUNT(*) FILTER (WHERE superseded_by IS NOT NULL AND valid_until >= $1) AS recent
     FROM observations`, [sevenDaysAgo]));
  const autoSupersede = await readAutoSupersede(env);
  const autoSupersedeLine = autoSupersede.mode === "default" ? ""
    : `\n  ${HEALTH_AUTO_SUPERSEDE(autoSupersede.mode, autoSupersede.mode === "bar" ? autoSupersede.bar : undefined)}`;

  const entities = entityCount?.c as number || 0;
  const observations = obsCount?.c as number || 0;
  const relations = relationsCount?.c as number || 0;
  const active = activeThreads?.c as number || 0;
  const stale = staleThreads?.c as number || 0;
  const resolved7d = resolvedRecent?.c as number || 0;
  const journals = journalCount?.c as number || 0;
  const journals7d = journalsRecent?.c as number || 0;
  const identity = identityCount?.c as number || 0;
  const unprocessed = notesCount?.c as number || 0;  // observations needing emotional processing
  const context = contextCount?.c as number || 0;
  const relational = relationalCount?.c as number || 0;
  const recentObsCount = recentObs?.c as number || 0;

  // v2.0.0 values
  const pendingProposals = (proposalCount as Record<string, unknown>)?.c as number || 0;
  const notSurfaced = (notSurfacedCount as Record<string, unknown>)?.c as number || 0;
  const archivedObs = (archivedObsCount as Record<string, unknown>)?.c as number || 0;
  const foundational = (salienceFoundational as Record<string, unknown>)?.c as number || 0;
  const activeEntities = (salienceActive as Record<string, unknown>)?.c as number || 0;
  const background = (salienceBackground as Record<string, unknown>)?.c as number || 0;
  const archived = (salienceArchive as Record<string, unknown>)?.c as number || 0;
  const noveltyAvg = (avgNovelty as Record<string, unknown>)?.avg as number | null ?? null;
  const surfaced7d = (surfacedRecent as Record<string, unknown>)?.c as number || 0;
  const spineEntries = (spineCount as Record<string, unknown>)?.c as number || 0;
  const compassEntries = (compassCount as Record<string, unknown>)?.c as number || 0;
  const compassEdgeCount = (compassEdges as Record<string, unknown>)?.c as number || 0;
  const compassKindBreakdown = ((compassByKind || []) as Array<Record<string, unknown>>)
    .map((r) => `${r.kind}: ${r.c}`)
    .join(", ") || "none";

  // Reshape Phase H: surface daemon signals from subconscious.living_surface
  const livingSurface = (subconscious as unknown as { living_surface?: Record<string, unknown> })?.living_surface;
  const staleThreadsSnapshot = livingSurface?.stale_threads as
    | { cooling?: number; stale?: number; graveyard?: number }
    | undefined;
  const compassExerciseSnapshot = livingSurface?.compass_exercise as
    | { fresh?: number; stale?: number; unexercised?: number; never?: number; unexercised_ids?: number[] }
    | undefined;
  const bondWarmthSnapshot = livingSurface?.bond_warmth as
    | Array<{ state: string; name: string }>
    | undefined;
  const identityHuntProposed = (livingSurface?.identity_hunt_proposed as number | undefined) ?? 0;

  const bondWarmCount = bondWarmthSnapshot?.filter((b) => b.state === 'warm').length || 0;
  const bondCoolingCount = bondWarmthSnapshot?.filter((b) => b.state === 'cooling').length || 0;
  const bondColdCount = bondWarmthSnapshot?.filter((b) => b.state === 'cold').length || 0;
  const bondDistantCount = bondWarmthSnapshot?.filter((b) => b.state === 'distant').length || 0;
  const bondUntouchedCount = bondWarmthSnapshot?.filter((b) => b.state === 'untouched').length || 0;

  const graph = graphStats as Record<string, unknown> | null;
  const graphAlone = Number(graph?.alone ?? 0);
  const graphConnected = Number(graph?.connected ?? 0);
  const graphSparseRipe = Number(graph?.sparse_ripe ?? 0);
  const graphHubs = Number(graph?.hubs ?? 0);
  const graphNoObs = Number(graph?.no_obs ?? 0);
  const graphAvgDegree = Number(graph?.avg_degree ?? 0);
  const graphMaxDegree = Number(graph?.max_degree ?? 0);
  // Green while no thing stands alone (memory/unlinked.ts thingOnNoThing); a thing with memories and no relation is not alone.
  const graphScore = graphAlone === 0 ? 100 : 50;

  const contextBreakdown = (entitiesByContext || [])
    .map((r: Record<string, unknown>) => `${r.context}: ${r.c}`)
    .join(", ");

  // Calculate subconscious health
  let subconsciousScore = 0;
  let subconsciousStatus = HEALTH_SUBCONSCIOUS_NEVER;
  let subconsciousAge = "unknown";
  let subconsciousMood = HEALTH_MOOD_NONE;
  let subconsciousHotCount = 0;

  if (subconscious?.processed_at) {
    const processedAt = new Date(subconscious.processed_at);
    const ageMs = now.getTime() - processedAt.getTime();

    subconsciousAge = ageText(processedAt, now, "nearest");

    // Score based on ageMs to avoid rounding mismatches between ageMins and ageHours
    const ONE_HOUR = 60 * 60 * 1000;
    if (ageMs < ONE_HOUR) {
      subconsciousScore = 100;
      subconsciousStatus = "fresh";
    } else if (ageMs < 2 * ONE_HOUR) {
      subconsciousScore = 70;
      subconsciousStatus = "recent";
    } else if (ageMs < 6 * ONE_HOUR) {
      subconsciousScore = 40;
      subconsciousStatus = "stale";
    } else {
      subconsciousScore = 10;
      subconsciousStatus = HEALTH_VERY_STALE;
    }

    // A tick that could not read the mood says so, as the landing does (MOOD_UNAVAILABLE), never "none detected",
    // which reads as nothing felt (issue #19). A reading under three feelings names no mood, and says so; it is
    // never shown as the mood "insufficient data" (issue #16). "None detected" is left for no snapshot mood at all.
    const word = moodWord(subconscious.mood);
    if (subconscious.mood_unavailable) {
      subconsciousMood = HEALTH_MOOD_UNAVAILABLE;
    } else if (word) {
      subconsciousMood = word;
      if (subconscious.mood?.confidence) {
        subconsciousMood += ` (${subconscious.mood.confidence})`;
      }
    } else if (subconscious.mood) {
      subconsciousMood = HEALTH_MOOD_TOO_FEW;
    }
    subconsciousHotCount = subconscious.hot_entities?.length || 0;
  }

  // Section icons say what is wrong, not how big the mind is (Mary, 27 Nov 2026): no icon on Database, Journals, Identity,
  // Compass or Activity, and Threads goes by its stale threads alone, not by how many are open.
  const threadScore = stale < 3 ? 100 : stale < 6 ? 60 : 30;


  const icon = (s: number) => s >= 70 ? "\u{1F7E2}" : s >= 40 ? "\u{1F7E1}" : "\u{1F534}";

  // Shown only when a pass failed in the window.
  const failedLine = failedPassesLine(livingSurface?.failed_passes, now);
  // Dormancy (review item 9): awake, dormant, or off, read now from tool_log.
  // Read strictly: a failed read is said as one, never as "off" (audit 27 Nov 2026, finding 9).
  // With lived_days on, the forgetting clock is the lived days, and a line says so (round 2, fix 17; daemon L2). Read
  // strictly too: a failed read is said, never taken for the switch being off.
  const lived = await readLivedClock(env, now, { strict: true }).then((c) => c, () => undefined);
  const livedLine = lived === undefined ? HEALTH_LIVED_DAYS_UNREAD : lived ? livedDaysLine(lived) : null;
  const tz = mindTimeZone(env);
  const dormancy = await readDormancy(env, now, { strict: true }).then((d) => dormancyLine(d, tz, Boolean(lived)), () => HEALTH_DORMANCY_UNREAD);
  // What the last night did (0037, p4-nightlog). A mind
  // with its own forgetting row is also told which memories went to the deep
  // (0040, forgetting C); without the row the line is what it was.
  const deep = (await readTellsOfForgetting(env))
    ? await readDeepLastNight(env, now).catch((e) => {
        console.error(`mind_health deep moves not read: ${e instanceof Error ? e.message : e}`);
        return null;
      })
    : null;
  const nightLine = nightHealthLine(await readLastNight(env, now).catch((e) => {
    console.error(`mind_health night log not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }), deep);
  // Shown only when a surface read in the window could not count what
  // surfaced together (src/daemon/state.ts recordCoSurfacing).
  const coSurfacingLine = await coSurfacingUncountedLine(env, now);
  // Shown only when rows are waiting for a vector (a failed embed keeps the
  // row and drops the vector; the daemon backfill fills them in).
  const embeddingsWaitingLine = await notYetEmbeddedLine(env);
  // Commitments (search step 7), for a mind whose commitment_proposals is shadow, and only when some would have been offered this week. Every other mind's report is what it was.
  const commitmentsLine = await commitmentsShadowLine(env).catch((e) => {
    console.error(`mind_health commitments shadow not read: ${e instanceof Error ? e.message : e}`);
    return null;
  });
  // The sleep wave: night links in shadow (only while some pair was weighed this week) and link fade (only while some link was lowered this week). Every other mind's report is what it was.
  const nightLinksLine = await nightLinksShadowLine(env).catch((e) => {
    console.error(`mind_health night links shadow not read: ${e instanceof Error ? e.message : e}`);
    return null;
  });
  const linkFadeText = (await readMindFlag(env, "link_fade"))
    ? await linkFadeLine(env).catch((e) => {
        console.error(`mind_health link fade not read: ${e instanceof Error ? e.message : e}`);
        return null;
      })
    : null;
  // The cue's daily count, only while its switch is on (shared/cue-days.ts). A count that cannot be read says so, not 0.
  const cueText = (await readMindFlag(env, "cue"))
    ? await cueHealthLine(env).catch((e) => {
        console.error(`mind_health cue tally not read: ${errClass(e)}`);
        return CUE_HEALTH_UNREADABLE;
      })
    : null;
  const extraSubconsciousLines = `\n  ${dormancy}` + (livedLine ? `\n  ${livedLine}` : "") + (nightLine ? `\n  ${nightLine}` : "") + (failedLine ? `\n  ${failedLine}` : "")
    + (coSurfacingLine ? `\n  ${coSurfacingLine}` : "") + (embeddingsWaitingLine ? `\n  ${embeddingsWaitingLine}` : "")
    + (commitmentsLine ? `\n  ${commitmentsLine}` : "")
    + (nightLinksLine ? `\n  ${nightLinksLine}` : "") + (linkFadeText ? `\n  ${linkFadeText}` : "")
    + (cueText ? `\n  ${cueText}` : "");

  // Ageing (phase 7 n6, memory/ageing.ts), for every mind: off, waiting n
  // of 30, or armed with the newest week. Read now; never fails the report.
  const ageingSection = (await ageingHealthLines(env)).map((l) => `  ${l}`).join("\n");

  // Grown organs (Simon, 5 Oct): a line each, after BONDS. A mind that has
  // grown none, or whose organs cannot be read, has no section: its report
  // is what it was, byte for byte.
  const organsSection = renderOrgansSection(await readOrganHealth(env).catch((e) => {
    console.error(`mind_health organs not read: ${e instanceof Error ? e.message : e}`);
    return [] as OrganHealth[];
  }), now);

  // What leaves this box (review item 15): each outward flow, where it goes
  // and whether this mind has it on, read now.
  // The embedding provider says where Embeddings goes; one that cannot be read is said to be unreadable, not guessed.
  // A stored value that names no provider refuses every embed and search by meaning: say so here, with the reason.
  let invalidProvider = "";
  const embeddingProvider = await readEmbeddingProviderName(env).catch((e: unknown) => {
    if (e instanceof InvalidEmbeddingProvider) invalidProvider = HEALTH_EMBEDDING_REFUSED(e.message);
    return "unreadable" as const;
  });
  // lesson_proposals on (with lessons) adds one sentence to the Consolidation line (sleep wave): those memories go to the night's model. Off, every line is what it was.
  const lessonProposals = await readLessonProposalsOn(env);
  const leaves = await readLeaves(env);
  // An embedder its service retires (RETIRING_EMBEDDING_PROVIDERS), for a mind that sends its words out: say so, and how to move.
  const retiring = leaves.external_embedding ? retirementOf(embeddingProvider) : null;
  const retiringLine = retiring ? HEALTH_EMBEDDER_RETIRING(retiring.model, retirementDay(retiring.retiresOn), retiring.moveTo, retiring.retired) : "";
  const leavesSection = whatLeavesLines(leaves, { embeddingProvider, ...(lessonProposals ? { lessonProposals } : {}), weatherPlace: weatherLocation(env) }).join("\n") + invalidProvider + retiringLine;

  // Links round 1, for a mind with the links switch: how many of each kind are on no thing, and woven to no other memory, by the
  // definitions of graph_look walk (orphans, unwoven; memory/unlinked.ts). A count that cannot be read says so, not 0. Without the switch: no line.
  const linkedCounts = linksOn ? await observe("linkedCounts", linkCounts(dbOf(env))) : undefined;
  const linkedLine = linkedCounts === undefined ? ""
    : `\n  Linked:        ${show("linkedCounts", HEALTH_LINKED(
      (linkedCounts ?? []).filter((c) => c.total > 0 && ORPHAN_KINDS.includes(c.kind)).map((c) => ({ kind: c.kind, n: c.orphans, total: c.total })),
      (linkedCounts ?? []).filter((c) => c.total > 0 && UNWOVEN_KINDS.includes(c.kind)).map((c) => ({ kind: c.kind, n: c.unwoven, total: c.total })),
    ))}`;

  // Overall (Decision E, 27 Nov 2026): the faults this report finds, not the mind's size. Each is said again, in full, below.
  const onNoThing = (linkedCounts ?? []).filter((c) => c.kind !== "things" && ORPHAN_KINDS.includes(c.kind)).reduce((n, c) => n + c.orphans, 0);
  const faults = [
    unreadable.size ? HEALTH_FAULT.unreadable(unreadable.size) : "",
    !subconscious?.processed_at ? HEALTH_FAULT.daemonNever : subconsciousScore < 70 ? HEALTH_FAULT.daemonStale(subconsciousAge) : "",
    failedLine ? HEALTH_FAULT.failedPasses : "",
    dormancy === HEALTH_DORMANCY_UNREAD ? HEALTH_FAULT.dormancyUnread : "",
    livedLine === HEALTH_LIVED_DAYS_UNREAD ? HEALTH_FAULT.livedUnread : "",
    invalidProvider ? HEALTH_FAULT.embedderRefused : "",
    retiring ? HEALTH_FAULT.embedderRetiring : "",
    embeddingsWaitingLine ? HEALTH_FAULT.vectorsWaiting : "",
    coSurfacingLine ? HEALTH_FAULT.coSurfacingUncounted : "",
    graph && graphAlone > 0 ? HEALTH_FAULT.standingAlone(graphAlone) : "",
    onNoThing > 0 ? HEALTH_FAULT.onNoThing(onNoThing) : "",
  ].filter(Boolean);

  const dateStr = localDay(now, tz);
  const paritySection = await renderParitySection(env);

  return `============================================================
MIND HEALTH \u{2014} ${dateStr}
============================================================

Overall: ${HEALTH_OVERALL(faults)}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F9E0} SUBCONSCIOUS              ${icon(subconsciousScore)}
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Last Processed: ${subconsciousAge} (${subconsciousStatus})${subconsciousScore < 70 ? ' \u{26A0} DAEMON STALE' : ''}
  Current Mood:   ${subconsciousMood}
  Hot Entities:   ${subconsciousHotCount}
  Identity Hunt:  ${identityHuntProposed} proposed (4h window)${extraSubconsciousLines}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F4CA} DATABASE
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Entities:      ${show("entityCount", entities)}
  Observations:  ${show("obsCount", observations)}
  Superseded:    ${show("supersededCount", HEALTH_SUPERSEDED(Number(supersededRow?.total ?? 0), Number(supersededRow?.recent ?? 0)))}${autoSupersedeLine}
  Relations:     ${show("relationsCount", relations)}
  By Context:    ${show("entitiesByContext", contextBreakdown || "none")}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F9F5} THREADS                  ${icon(threadScore)}
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Active:        ${show("activeThreads", active)}
  Stale (7d+):   ${show("staleThreads", stale)}${staleThreadsSnapshot ? ` (${staleThreadsSnapshot.cooling ?? 0} cooling, ${staleThreadsSnapshot.stale ?? 0} stale, ${staleThreadsSnapshot.graveyard ?? 0} graveyard)` : ''}
  Resolved (7d): ${show("resolvedRecent", resolved7d)}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F4D4} JOURNALS
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Total:         ${show("journalCount", journals)}
  This Week:     ${show("journalsRecent", journals7d)}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1FA9E} IDENTITY
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Identity:      ${show("identityCount", identity)} entries
  Context:       ${show("contextCount", context)} entries
  Relational:    ${show("relationalCount", relational)} states
  Unprocessed:   ${show("notesCount", unprocessed)} (need surfacing)

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F9B4} SPINE                    \u{1F7E2}
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Entries:       ${show("spineCount", spineEntries)} (identity rows, non-compass)

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F9ED} COMPASS
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Entries:       ${show("compassCount", compassEntries)}
  By kind:       ${show("compassByKind", compassKindBreakdown)}
  Edges:         ${show("compassEdges", compassEdgeCount)} (provenance)
  Exercise:      ${compassExerciseSnapshot ? `${compassExerciseSnapshot.fresh ?? 0} fresh (<30d) / ${compassExerciseSnapshot.stale ?? 0} stale (30-90d) / ${compassExerciseSnapshot.unexercised ?? 0} unexercised (90d+)${compassExerciseSnapshot.never ? HEALTH_COMPASS_NEVER(compassExerciseSnapshot.never) : ""}` : HEALTH_COMPASS_NOT_MEASURED}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F91D} BONDS                    ${icon(bondWarmthSnapshot ? 100 : 40)}
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Warm:          ${bondWarmCount} (< 1d)
  Cooling:       ${bondCoolingCount} (1-4d)
  Cold:          ${bondColdCount} (4-14d)
  Distant:       ${bondDistantCount} (14d+)
  Untouched:     ${bondUntouchedCount} (no active obs)

${organsSection}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F4DD} ACTIVITY (7d)
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  New Observations: ${show("recentObs", recentObsCount)}
  Surfaced (7d):    ${show("surfacedRecent", surfaced7d)}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F30A} LIVING SURFACE (v2.0)
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Avg Novelty:      ${show("avgNovelty", noveltyAvg !== null ? noveltyAvg.toFixed(2) : 'n/a')}
  Not surfaced (30d+): ${show("notSurfacedCount", notSurfaced)}
  Archived Obs:     ${show("archivedObsCount", archivedObs)}
  Proposals:        ${show("proposalCount", pendingProposals)} pending

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{23F3} AGEING
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
${ageingSection}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F578} GRAPH                    ${unreadable.has("graphStats") ? "?" : icon(graphScore)}
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Connected:     ${show("graphStats", graphConnected)} / ${show("entityCount", entities)} entities have \u{2265}1 relation
  Standing alone: ${show("graphStats", graphAlone)} entities (no live memory, relation or about row)
  Empty:         ${show("graphStats", graphNoObs)} entities (0 live observations)
  Sparse-ripe:   ${show("graphStats", graphSparseRipe)} entities (\u{2265}4 obs, \u{2264}1 rel) \u{2014} candidates for relation work
  Hubs:          ${show("graphStats", graphHubs)} entities (\u{2265}10 relations)
  Degree:        avg ${show("graphStats", graphAvgDegree)} / max ${show("graphStats", graphMaxDegree)}${linkedLine}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F465} ENTITY SALIENCE
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
  Foundational:     ${show("salienceFoundational", foundational)}
  Active:           ${show("salienceActive", activeEntities)}
  Background:       ${show("salienceBackground", background)}
  Archive:          ${show("salienceArchive", archived)}

\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
\u{1F4E4} WHAT LEAVES THIS BOX
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
${leavesSection}
${paritySection}
============================================================`;
}

/**
 * The grown organs section, rules and a blank line after, as every section
 * above ACTIVITY; "" for a mind with none, so its report is unchanged.
 */
export function renderOrgansSection(organs: OrganHealth[], now: Date): string {
  if (!organs.length) return "";
  const rule = "\u{2500}".repeat(60);
  return `${rule}\n${ORGANS_HEALTH_HEADING}\n${rule}\n${organs.map((o) => `  ${ORGAN_HEALTH_LINE(o, now)}`).join("\n")}\n\n`;
}

/**
 * The not-yet-embedded line, or null when nothing is waiting (so a healthy
 * mind's report is what it was). Counted by shared/unembedded.ts, which never
 * throws; a count that could not be made has no line.
 */
export async function notYetEmbeddedLine(env: Env): Promise<string | null> {
  const counts = await countWaitingVectors(env);
  if (!WAITING_KINDS.some((k) => counts[k])) return null;
  if (!(await readExternal(env, "external_embedding"))) return NOT_YET_EMBEDDED(counts, null);
  // The daemon can only fill what a provider can embed: an invalid setting refuses every embed.
  try {
    await readEmbeddingProviderName(env);
  } catch (e) {
    return NOT_YET_EMBEDDED(counts, e instanceof InvalidEmbeddingProvider ? "invalid" : "unreadable");
  }
  return NOT_YET_EMBEDDED(counts, EMBEDDING_BACKFILL_CAP);
}

/**
 * The co-surfacing line, or null: the tool calls of the last
 * FAILED_PASSES_WINDOW_HOURS logged with the trace co_surfacing:<class>
 * (tool_log.err, src/mcp/protocol.ts). Null when there were none, and when
 * tool_log cannot be read: the report is never failed by it.
 */
export async function coSurfacingUncountedLine(env: Env, now: Date): Promise<string | null> {
  try {
    const floor = new Date(now.getTime() - FAILED_PASSES_WINDOW_HOURS * 3_600_000);
    const row = await dbOf(env).one<{ reads: number; latest: unknown; err: string | null }>(`
      SELECT COUNT(*)::int AS reads, MAX(at) AS latest, (ARRAY_AGG(err ORDER BY at DESC))[1] AS err
      FROM tool_log
      WHERE starts_with(err, $1) AND at >= $2 AND at <= $3
    `, [CO_SURFACING_TRACE, floor.toISOString(), now.toISOString()]);
    const reads = Number(row?.reads ?? 0);
    if (!reads || !row?.err) return null;
    const latest = row.latest instanceof Date ? row.latest : new Date(String(row.latest));
    if (!Number.isFinite(latest.getTime())) return null;
    return CO_SURFACING_UNCOUNTED(reads, row.err.slice(CO_SURFACING_TRACE.length), FAILED_PASSES_WINDOW_HOURS,
      latest.toISOString().slice(0, 16).replace("T", " "));
  } catch (e) {
    console.error(`mind_health co-surfacing traces not read: ${errClass(e)}`);
    return null;
  }
}

/**
 * Review item 4: one line when any daemon pass failed in the last
 * FAILED_PASSES_WINDOW_HOURS (living_surface.failed_passes, kept by the
 * tick), or null. "Failed passes:  Dream processing x2, Redolence (last 24h;
 * latest 2026-10-02 03:30 UTC)". A pass the cite guard refused says why:
 * "Dream processing x2 (cite guard x1: a dreams row cited nothing)". Dream
 * processing and Consolidation are the passes whose refusal reaches the
 * record today (src/daemon/cite-guard.ts); a reflection refusal would read
 * the same way once that pass lets one through. An entry with no refusal
 * (every one kept before refusals were) reads as it always has.
 */
export function failedPassesLine(failed: unknown, now: Date): string | null {
  const floor = now.getTime() - FAILED_PASSES_WINDOW_HOURS * 3_600_000;
  const recent = (Array.isArray(failed) ? failed : [])
    .map((f) => ({
      pass: String((f as { pass?: unknown })?.pass ?? ""),
      at: Date.parse(String((f as { at?: unknown })?.at)),
      refused: asRefusal((f as { refused?: unknown })?.refused),
    }))
    .filter((f) => f.pass && Number.isFinite(f.at) && f.at >= floor && f.at <= now.getTime())
    .sort((a, b) => b.at - a.at);
  if (!recent.length) return null;
  const counts = new Map<string, number>();
  // Per pass, its cite guard refusals by table.
  const refused = new Map<string, Map<string, number>>();
  for (const f of recent) {
    counts.set(f.pass, (counts.get(f.pass) ?? 0) + 1);
    if (f.refused) {
      const tables = refused.get(f.pass) ?? new Map<string, number>();
      tables.set(f.refused.table, (tables.get(f.refused.table) ?? 0) + 1);
      refused.set(f.pass, tables);
    }
  }
  const names = [...counts].map(([pass, n]) => {
    const tables = refused.get(pass);
    if (!tables) return n > 1 ? `${pass} x${n}` : pass;
    return `${pass} x${n} (${[...tables].map(([table, times]) => FAILED_CITE_REFUSED(table, times, n)).join("; ")})`;
  }).join(", ");
  const latest = new Date(recent[0].at).toISOString().slice(0, 16).replace("T", " ");
  return HEALTH_FAILED_PASSES(names, FAILED_PASSES_WINDOW_HOURS, latest);
}

// Tables with a count, most first: "observations 3, threads 1".
function perTable(counts: Record<string, ParityCount>): string {
  return Object.entries(counts)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([table, c]) => `${table} ${c.count}`)
    .join(", ");
}

/**
 * Phase 3 step 4: the nightly parity check (daemon/parity.ts) and the links
 * 0028 could not resolve by name.
 */
async function renderParitySection(env: Env): Promise<string> {
  // Names that match no entity now, each counted once: asked of the rows
  // themselves, not of migration_reports, which keeps names a later entity
  // or rename has since resolved.
  let unresolved: number | null = null;
  try {
    const row = await dbOf(env).one(`
      SELECT COUNT(DISTINCT name) AS c FROM (
        SELECT r.from_entity AS name FROM relations r
        WHERE r.from_entity_id IS NULL AND NOT EXISTS (SELECT 1 FROM entities e WHERE e.name = r.from_entity)
        UNION ALL
        SELECT r.to_entity FROM relations r
        WHERE r.to_entity_id IS NULL AND NOT EXISTS (SELECT 1 FROM entities e WHERE e.name = r.to_entity)
        UNION ALL
        SELECT rs.person FROM relational_state rs
        WHERE rs.entity_id IS NULL AND person_entity_id(rs.person) IS NULL
      ) unlinked
    `);
    unresolved = Number(row?.c ?? 0);
  } catch {
    // A count that cannot be read leaves its line out; the report goes on.
  }
  const parity = await latestParity(env).catch(() => null);

  const rule = "\u{2500}".repeat(60);
  const lines: string[] = [];
  let clean = true;
  if (!parity) {
    lines.push(HEALTH_PARITY_NOT_RUN);
    clean = false;
  } else {
    const { missing, uncited, affectDrift } = parityTotals(parity.report);
    if (missing || uncited || affectDrift) clean = false;
    const stamp = (iso: string) => iso.slice(0, 16).replace("T", " ");
    lines.push(HEALTH_PARITY_LAST(stamp(parity.at), stamp(parity.report.since)));
    lines.push(`  No written_by:    ${missing} new rows${missing ? ` (${perTable(parity.report.missing_written_by)}) \u{2014} a writer missed the write layer` : ""}`);
    lines.push(`  Uncited derived:  ${uncited}${uncited ? ` (${perTable(parity.report.uncited_derived)})` : ""}`);
    const affect = parity.report.affect;
    if (affect) {
      const tally = (pick: (a: AffectParity) => number) => Object.values(affect).reduce((n, a) => n + pick(a), 0);
      const drift = Object.entries(affect)
        .filter(([, a]) => a.missing.count || a.orphaned.count)
        .map(([table, a]) => `${table}${a.missing.count ? ` ${a.missing.count} not projected` : ""}${a.orphaned.count ? ` ${a.orphaned.count} origin gone` : ""}`)
        .join(", ");
      lines.push(`  Affect stream:    ${tally((a) => a.projected)} projected of ${tally((a) => a.source)} feelings in their tables` +
        (affectDrift ? ` (${drift})` : ""));
    }
  }
  if (unresolved !== null) lines.push(HEALTH_UNRESOLVED_LINKS(unresolved));
  // Phase 7 n2 (Simon, 5 Oct, answer 27): what the nightly ledger audit
  // last counted, for a mind with reasons_kept on. Every other mind's
  // report is what it was: the audit runs for all, and is shown to these.
  if (await readMindFlag(env, "reasons_kept")) {
    const audit = await ledgerAuditHealthLine(env).catch((e) => {
      console.error(`mind_health ledger audit not read: ${e instanceof Error ? e.message : e}`);
      return null;
    });
    if (audit) lines.push(`  ${audit}`);
  }

  return `
${rule}
\u{1F9FE} PROVENANCE PARITY        ${clean ? "\u{1F7E2}" : "\u{1F7E1}"}
${rule}
${lines.join("\n")}
`;
}

export const MIND_HEALTH_TOOL: MCPToolDefinition = {
  name: "mind_health",
  description: MIND_HEALTH_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
  }
};
