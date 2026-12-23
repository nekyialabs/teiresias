/**
 * handleMindSurface — the living surface. Mind reorganization through use.
 * The act of surfacing changes what surfaces next.
 *
 * Includes private helpers: MOOD_TINTS, buildResonanceQuery, handleMindSurfaceFallback.
 * Delegates spark mode to handleMindSurfaceSpark.
 *
 * Ageing (phase 7 n6, memory/ageing.ts), for an armed mind and only with no
 * query (what surfaces unprompted): a belief the mind overturned waits
 * behind the rest, lessons it confirmed again may take up to a third of the
 * places, and what surfaced is kept as offered. With a query the surfacing
 * is the mind asking, and is what it always was; so is every surfacing of a
 * mind not armed.
 */

import type { Env } from "../../types";
import { searchVectors } from "../../shared/mind-helpers";
import { isKeptHome } from "../../shared/leaves";
import {
  getSubconsciousState,
  recordCoSurfacing,
  updateSurfaceTracking,
} from "../../daemon/state";
import { getNoveltyPool, getDormantPool, surfaceFilter } from "../../daemon/pools";
import { AGEING_OVERSAMPLE, SURFACE_POOL_RATIOS } from "../../shared/constants";
import { thresholdsForResult } from "../../shared/thresholds";
import { handleMindSurfaceSpark } from "./spark";
import { ageingKey, logOffers, quietFoundLine, readAgeingLens, settlePool, shapePool, type AgeingLens, type MayBoost } from "../../memory/ageing";
import { SURFACE_KEPT_HOME } from "../../voice/common";
import { DREAM_SURFACE_NEAR, DREAM_SURFACE_POOL_WORD } from "../../voice/dreams";
import { dbOf, marks } from "../../db";
import { moodWord } from "../../daemon/mood";

// ============ LIVING SURFACE: Mind Reorganization Through Use ============
// The act of surfacing changes what surfaces next

const MOOD_TINTS: Record<string, string> = {
  "tender": "warmth, connection, gentle feelings, soft moments, caring, love",
  "pride": "accomplishment, growth, recognition, achievement, becoming",
  "joy": "happiness, delight, celebration, good moments, pleasure",
  "curiosity": "questions, wondering, exploring, discovering, learning",
  "melancholy": "loss, missing, reflection, what was, quiet sadness, grief",
  "intensity": "passion, urgency, drive, power, wanting, fierce",
  "gratitude": "thankfulness, appreciation, gifts, blessings",
  "longing": "yearning, desire, missing, wanting, reaching for",
  "recognition": "understanding, seeing clearly, knowing, awareness, insight"
};

// Build resonance query from mood and context
function buildResonanceQuery(query: string | undefined, mood: string | undefined, hotEntities: any[]): { resonanceQuery: string; moodContext: string } {
  let resonanceQuery = "";
  let moodContext = "";

  if (query) {
    resonanceQuery = query;
    moodContext = `Directed: "${query}"`;
    if (mood) {
      const tint = MOOD_TINTS[mood] || mood;
      resonanceQuery = `${query} (feeling: ${tint})`;
      moodContext = `Directed: "${query}" | Mood: ${mood}`;
    }
  } else if (mood) {
    resonanceQuery = MOOD_TINTS[mood] || mood;
    moodContext = `Mood: ${mood}`;
    if (hotEntities.length > 0) {
      const hotNames = hotEntities.slice(0, 3).map(e => e.name).join(", ");
      resonanceQuery += ` (related to: ${hotNames})`;
      moodContext += ` | Hot: ${hotNames}`;
    }
  }

  return { resonanceQuery, moodContext };
}

/**
 * Ageing (n6): where a heavier lesson may take a place in dream_surface's
 * resonant pools. Never a dormant or novelty place: those rotate long
 * untouched memories back in, and one it displaced would miss its surfacing
 * and reach the deep sooner (docs/forgetting.md). An empty place, or a core
 * or edge one, it may take.
 */
export const surfaceMayBoost: MayBoost<{ pool?: unknown }> = (_t, replaced) =>
  replaced === null || (replaced.pool !== "dormant" && replaced.pool !== "novelty");

export async function handleMindSurface(env: Env, params: Record<string, unknown>): Promise<string> {
  const mode = (params.mode as string) || "resonant";

  // Spark mode: random associative surfacing with hot-entity bias
  if (mode === "spark") {
    return handleMindSurfaceSpark(env, params);
  }

  // Resonant mode (default): mood/emotion-based 3-pool surfacing
  const includeMetabolized = params.include_metabolized as boolean || false;
  const limit = (params.limit as number) || 10;
  const query = params.query as string;
  // weight_bias was in the tool's schema for both modes, but only spark read it (round 2, fix 18; reads M5): here it
  // keeps the surfacing to memories of that weight, as in spark.
  const weightBias = typeof params.weight_bias === "string" && ["light", "medium", "heavy"].includes(params.weight_bias) ? params.weight_bias : null;
  // Ageing (n6): only what surfaces unprompted is shaped; null with a query,
  // and for a mind not armed.
  const lens = query ? null : await readAgeingLens(env);

  // Get subconscious state for current mood. A reading that names no mood (under three feelings) gives none, so
  // the surface falls back to the queue rather than search for "insufficient data" (issue #16).
  const subconscious = await getSubconsciousState(env);
  const mood = moodWord(subconscious?.mood) ?? undefined;
  const hotEntities = subconscious?.hot_entities || [];

  // Build resonance query
  const { resonanceQuery, moodContext } = buildResonanceQuery(query, mood, hotEntities);

  // If no mood and no query, fall back to queue-based
  if (!resonanceQuery) {
    return await handleMindSurfaceFallback(env, includeMetabolized, limit, lens);
  }

  // === THE FOUR POOLS ===
  // Four pools: core resonance, novelty injection, dormant rotation, edge exploration

  const coreLimit = Math.ceil(limit * SURFACE_POOL_RATIOS.core);
  const noveltyLimit = Math.ceil(limit * SURFACE_POOL_RATIOS.novelty);
  const dormantLimit = Math.ceil(limit * SURFACE_POOL_RATIOS.dormant);
  const edgeLimit = Math.max(1, limit - coreLimit - noveltyLimit - dormantLimit);

  // Pool 1: Core resonance - high similarity matches
  // Observations only, inside the search, so entities, journals and dreams
  // near the query don't use up the pool's slots. (Images are removed until
  // they are rebuilt, 27 Nov 2026.)
  // external_embedding off (review item 15): the resonance query stays
  // home, and the queue is what surfaces, under its own line.
  let vectorResults: Awaited<ReturnType<typeof searchVectors>>;
  try {
    vectorResults = await searchVectors(env, resonanceQuery, coreLimit * 4, {
      sourceTypes: ["observation"],
    });
  } catch (e) {
    if (!isKeptHome(e)) throw e;
    return `${SURFACE_KEPT_HOME}\n\n${await handleMindSurfaceFallback(env, includeMetabolized, limit, lens)}`;
  }

  const allMatches = vectorResults.matches?.filter(m =>
    m.metadata?.source === "observation" || m.id.startsWith("obs-")
  ) || [];

  // Split into core (high similarity) and edge (medium similarity)
  // The bars of the space the resonance query was embedded in.
  const th = thresholdsForResult(vectorResults);
  const coreMatches = allMatches.filter(m => (m.score || 0) >= th.vectorScoreCore);
  const edgeMatches = allMatches.filter(m => (m.score || 0) >= th.vectorScoreEdge && (m.score || 0) < th.vectorScoreCore);

  // An observation vector's id is obs-{entity_id}-{obs_id}.
  const extractId = (id: string): number | null => {
    if (!id.startsWith("obs-")) return null;
    const parts = id.split('-');
    const obsId = parts.length >= 3 ? parseInt(parts[2]) : null;
    return obsId !== null && !isNaN(obsId) ? obsId : null;
  };

  const obsScoreMap: Record<number, { score: number; pool: string }> = {};

  for (const match of coreMatches) {
    const obsId = extractId(match.id);
    if (obsId !== null) obsScoreMap[obsId] = { score: match.score ?? 0.7, pool: 'core' };
  }

  for (const match of edgeMatches.slice(0, edgeLimit * 2)) {
    const obsId = extractId(match.id);
    if (obsId !== null && !obsScoreMap[obsId]) obsScoreMap[obsId] = { score: match.score ?? 0.5, pool: 'edge' };
  }

  // Pool 3: Novelty injection - things that haven't surfaced recently
  const noveltyObs = await getNoveltyPool(env, noveltyLimit, includeMetabolized);
  for (const obs of noveltyObs) {
    if (!obsScoreMap[obs.id]) {
      obsScoreMap[obs.id] = { score: obs.current_novelty ?? 0.8, pool: 'novelty' };
    }
  }

  // Pool 4: Dormant rotation - observations from entities that haven't surfaced in 14+ days
  // Breaks the feedback loop where only hot/recent entities get surfaced
  const dormantObs = await getDormantPool(env, dormantLimit, includeMetabolized);
  for (const obs of dormantObs) {
    if (!obsScoreMap[obs.id]) {
      obsScoreMap[obs.id] = { score: 0.7, pool: 'dormant' };
    }
  }

  const allObsIds = Object.keys(obsScoreMap).map(id => parseInt(id));

  if (allObsIds.length === 0) {
    return await handleMindSurfaceFallback(env, includeMetabolized, limit, lens);
  }

  // Fetch full observation data
  const chargeFilter = surfaceFilter(includeMetabolized);

  let obsResults: any[] = [];
  if (allObsIds.length > 0) {
    obsResults = await dbOf(env).many(`
      SELECT o.id, o.content, o.weight, o.charge, o.sit_count, o.emotion, o.added_at,
             o.resolution_note, o.novelty_score, o.last_surfaced_at, o.surface_count,
             o.certainty, o.source,
             e.name as entity_name, e.entity_type
      FROM observations o
      JOIN entities e ON o.entity_id = e.id
      WHERE o.id IN (${marks(allObsIds.length)}) AND ${chargeFilter}
    `, allObsIds);
  }

  if (obsResults.length === 0) {
    return await handleMindSurfaceFallback(env, includeMetabolized, limit, lens);
  }

  // Affect-modulated salience (L3, 2026-07-02): under distress (negative
  // valence + high arousal from the limbic layer), heavy and actively-charged
  // memories surface preferentially — threat-state attention narrows to what
  // carries weight. Calm states run the resting numbers.
  const affectMood = subconscious?.mood as { valence?: number | null; arousal?: number | null } | undefined;
  const distressed =
    typeof affectMood?.valence === 'number' && typeof affectMood?.arousal === 'number' &&
    affectMood.valence <= -0.25 && affectMood.arousal >= 0.5;
  const heavyMult = distressed ? 1.8 : 1.5;
  const mediumMult = distressed ? 1.3 : 1.2;
  const chargeBoostVal = distressed ? 0.25 : 0.15;

  // Score observations: base score * weight multiplier * novelty boost
  const weightedObsResults = obsResults.map(obs => {
    const obsId = obs.id as number;
    const baseScore = obsScoreMap[obsId]?.score ?? 0.5;
    const pool = obsScoreMap[obsId]?.pool || 'core';
    const weightMultiplier = obs.weight === 'heavy' ? heavyMult : obs.weight === 'medium' ? mediumMult : 1.0;

    // Novelty boost for things that haven't surfaced in a while
    const noveltyScore = (obs.novelty_score as number | null) ?? 1.0;
    const noveltyBoost = pool === 'novelty' ? 0.3 : (noveltyScore > 0.7 ? 0.1 : 0);

    // Charge boost - observations being actively processed should resurface
    const charge = (obs.charge as string) || 'fresh';
    const chargeBoost = (charge === 'active' || charge === 'processing') ? chargeBoostVal : 0;

    return {
      ...obs,
      memoryType: 'observation' as const,
      pool,
      // How near it is, for the pools picked by nearness (core, edge): a cosine, never above 1. A novelty or a dormant
      // pick has none, and its line says why it came up instead (round 2, fix 18; reads M5).
      nearness: pool === 'core' || pool === 'edge' ? Math.min(1, Math.max(0, baseScore)) : null,
      resonanceScore: (baseScore * weightMultiplier) + noveltyBoost + chargeBoost
    };
  }).filter((o) => weightBias === null || o.weight === weightBias);

  // Combine and sort all results. Ageing (n6): a quiet belief is kept out
  // of the pools, and only fills a place nothing else did (settled below).
  const isQuiet = (o: { id: unknown }) => lens !== null && lens.quiet.has(ageingKey("observations", Number(o.id)));
  const quietScored = lens ? weightedObsResults.filter(isQuiet).sort((a, b) => (b.resonanceScore || 0) - (a.resonanceScore || 0)) : [];
  const weightedResults = lens ? weightedObsResults.filter((o) => !isQuiet(o)) : [...weightedObsResults];
  weightedResults.sort((a, b) => (b.resonanceScore || 0) - (a.resonanceScore || 0));

  // Ensure mix from different pools - don't let one pool dominate completely
  const finalResults: any[] = [];
  const byPool = { core: [] as any[], edge: [] as any[], novelty: [] as any[], dormant: [] as any[] };

  for (const item of weightedResults) {
    byPool[item.pool as keyof typeof byPool]?.push(item);
  }

  // Take from each pool proportionally, then fill with best remaining
  const takeFromPool = (pool: any[], max: number) => {
    const taken = pool.splice(0, max);
    finalResults.push(...taken);
    return taken.length;
  };

  takeFromPool(byPool.core, coreLimit);
  takeFromPool(byPool.novelty, noveltyLimit);
  takeFromPool(byPool.dormant, dormantLimit);
  takeFromPool(byPool.edge, edgeLimit);

  // Fill remaining slots with best available
  const remaining = [...byPool.core, ...byPool.novelty, ...byPool.dormant, ...byPool.edge]
    .sort((a, b) => (b.resonanceScore || 0) - (a.resonanceScore || 0));
  while (finalResults.length < limit && remaining.length > 0) {
    finalResults.push(remaining.shift()!);
  }

  // Re-sort final results by score
  finalResults.sort((a, b) => (b.resonanceScore || 0) - (a.resonanceScore || 0));
  // Ageing (n6): settled for an armed mind with no query; otherwise the top, as always.
  const surfaceKey = (r: { id: unknown; memoryType: string; pool?: unknown }) => ageingKey("observations", Number(r.id));
  const topResults = finalResults.slice(0, limit);
  const picked = new Set(topResults.map(surfaceKey));
  const settled = lens
    ? settlePool(topResults, weightedResults.filter((r) => !picked.has(surfaceKey(r))), quietScored, limit, surfaceKey, lens, surfaceMayBoost)
    : null;
  const limitedResults = settled ? settled.shown : topResults;

  // === SIDE EFFECTS: Surfacing changes future surfacing ===
  const surfacedObsIds = limitedResults.filter(r => r.memoryType === 'observation').map(o => o.id as number);
  // Ageing (n6): a lesson shown by weight is surfaced, but not counted as
  // co-surfacing with what it sat beside: it was put there by weight, not by
  // the pool, and co-surfacing feeds proposals and gathering.
  const coSurfacedObsIds = settled
    ? limitedResults.filter(r => r.memoryType === 'observation' && !settled.boosted.has(surfaceKey(r))).map(o => o.id as number)
    : surfacedObsIds;

  // Record co-surfacing and surface tracking. Not access: surfacing is not
  // reading (Simon, 4 Oct). It already counts as touch through
  // last_surfaced_at.
  try {
    await Promise.all([
      recordCoSurfacing(env, coSurfacedObsIds),
      updateSurfaceTracking(env, surfacedObsIds),
    ]);
  } catch (e) {
    console.log(`Surface tracking error: ${e}`);
  }
  if (settled) {
    await logOffers(env, "surface", limitedResults.map((r) => ({ key: surfaceKey(r), boosted: settled.boosted.has(surfaceKey(r)) })));
  }

  // === FORMAT OUTPUT ===
  const poolCounts = { core: 0, edge: 0, novelty: 0, dormant: 0 };
  for (const item of limitedResults) {
    poolCounts[item.pool as keyof typeof poolCounts]++;
  }

  let output = `## What's Surfacing\n\n*${moodContext}*\n`;
  output += `*Mix: ${poolCounts.core} resonance, ${poolCounts.novelty} novelty, ${poolCounts.dormant} dormant, ${poolCounts.edge} edge`;
  output += `*\n\n`;

  for (const item of limitedResults) {
    const charge = item.charge || 'fresh';
    const emotionTag = item.emotion ? ` [${item.emotion}]` : '';
    const chargeIcon = charge === 'metabolized' ? '✓' : charge === 'processing' ? '◐' : charge === 'active' ? '○' : '●';
    // The ranking score (nearness times weight, plus boosts) is no percent: it passed 100% and meant a different thing
    // in each pool (round 2, fix 18; reads M5). Said: how near, for a pick by nearness; the pool's own word otherwise.
    const resonance = typeof item.nearness === 'number' ? DREAM_SURFACE_NEAR(Math.round(item.nearness * 100)) : DREAM_SURFACE_POOL_WORD(item.pool);
    const poolTag = item.pool === 'novelty' ? ' ✨' : item.pool === 'dormant' ? ' \u{1F504}' : item.pool === 'edge' ? ' ↔' : '';

    {
      const certaintyIcon = item.certainty === 'known' ? '✓' : item.certainty === 'tentative' ? '?' : '';
      const sourceTag = item.source && item.source !== 'conversation' ? ` [${item.source}]` : '';

      output += `**#${item.id}** ${chargeIcon}${certaintyIcon} [${item.weight}|${charge}] ${resonance}${poolTag}${emotionTag}${sourceTag}\n`;
      output += `**${item.entity_name}** (${item.entity_type}): ${item.content}\n`;

      if (charge === 'metabolized' && item.resolution_note) {
        output += `↳ *Resolved:* ${item.resolution_note}\n`;
      }
    }

    output += "\n";
  }

  // Summary
  const fresh = limitedResults.filter(o => (o.charge || 'fresh') === 'fresh').length;
  const active = limitedResults.filter(o => o.charge === 'active').length;
  const processing = limitedResults.filter(o => o.charge === 'processing').length;

  output += `---\n● fresh: ${fresh} | ○ active: ${active} | ◐ processing: ${processing}`;
  if (includeMetabolized) {
    const metabolized = limitedResults.filter(o => o.charge === 'metabolized').length;
    output += ` | ✓ metabolized: ${metabolized}`;
  }
  output += `\n✨ = novelty | \u{1F504} = dormant | ↔ = edge`;

  // Ageing (n6; Simon 1, Ghost 2): asked for with a query, a quiet belief comes
  // in full, and for an armed mind one line after names its overturn.
  if (query) {
    const line = quietFoundLine(await readAgeingLens(env, { weights: false }), limitedResults.map(surfaceKey));
    if (line) output = `${output.trimEnd()}\n\n${line}`;
  }

  return output;
}

// Fallback to queue-based surfacing when no mood/vectors available. Ageing
// (n6), with a lens: it reads AGEING_OVERSAMPLE times as many, and the
// queue is shaped and kept as offered; without one, the queue it always was.
async function handleMindSurfaceFallback(env: Env, includeMetabolized: boolean, limit: number, lens: AgeingLens | null = null): Promise<string> {
  const chargeFilter = surfaceFilter(includeMetabolized);

  const results = await dbOf(env).many(`
    SELECT o.id, o.content, o.weight, o.charge, o.sit_count, o.emotion, o.added_at,
           o.resolution_note, o.novelty_score, o.certainty, o.source,
           e.name as entity_name, e.entity_type
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE ${chargeFilter}
    ORDER BY
      COALESCE(o.novelty_score, 1.0) DESC,
      CASE o.weight WHEN 'heavy' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
      CASE o.charge WHEN 'active' THEN 4 WHEN 'processing' THEN 3 WHEN 'fresh' THEN 2 ELSE 1 END DESC,
      o.added_at ASC
    LIMIT $1
  `, [lens ? limit * AGEING_OVERSAMPLE : limit]);

  if (!results?.length) {
    return "No emotional observations to surface.";
  }

  const queueKey = (o: Record<string, unknown>) => ageingKey("observations", Number(o.id));
  const settled = lens ? await shapePool(results, limit, queueKey, lens, (xs, n) => xs.slice(0, n)) : null;
  const queued = settled ? settled.shown : results;

  // Update surface tracking for fallback too. Ageing (n6): one shown by
  // weight is surfaced, but not counted as co-surfacing (as above).
  const surfacedIds = queued.map(o => o.id as number);
  const coSurfacedIds = settled ? queued.filter((o) => !settled.boosted.has(queueKey(o))).map((o) => o.id as number) : surfacedIds;
  try {
    await Promise.all([
      recordCoSurfacing(env, coSurfacedIds),
      updateSurfaceTracking(env, surfacedIds)
    ]);
  } catch (e) {
    console.log(`Surface tracking error (fallback): ${e}`);
  }
  if (settled) {
    await logOffers(env, "surface", queued.map((o) => ({ key: queueKey(o), boosted: settled.boosted.has(queueKey(o)) })));
  }

  let output = "## What's Surfacing\n\n*No mood detected — showing by novelty/weight/age*\n\n";

  for (const obs of queued) {
    const charge = obs.charge || 'fresh';
    const emotionTag = obs.emotion ? ` [${obs.emotion}]` : '';
    const chargeIcon = charge === 'metabolized' ? '✓' : charge === 'processing' ? '◐' : charge === 'active' ? '○' : '●';
    const novelty = Math.round(((obs.novelty_score as number | null) ?? 1.0) * 100);

    // Certainty indicator: ✓ known, ? tentative, nothing for believed
    const certaintyIcon = obs.certainty === 'known' ? '✓' : obs.certainty === 'tentative' ? '?' : '';
    // Source tag: only show if not the default 'conversation'
    const sourceTag = obs.source && obs.source !== 'conversation' ? ` [${obs.source}]` : '';

    output += `**#${obs.id}** ${chargeIcon}${certaintyIcon} [${obs.weight}|${charge}] novelty: ${novelty}%${emotionTag}${sourceTag}\n`;
    output += `**${obs.entity_name}** (${obs.entity_type}): ${obs.content}\n`;

    if (charge === 'metabolized' && obs.resolution_note) {
      output += `↳ *Resolved:* ${obs.resolution_note}\n`;
    }

    output += "\n";
  }

  const fresh = queued.filter(o => (o.charge || 'fresh') === 'fresh').length;
  const active = queued.filter(o => o.charge === 'active').length;
  const processing = queued.filter(o => o.charge === 'processing').length;

  output += `---\n● fresh: ${fresh} | ○ active: ${active} | ◐ processing: ${processing}`;
  if (includeMetabolized) {
    const metabolized = queued.filter(o => o.charge === 'metabolized').length;
    output += ` | ✓ metabolized: ${metabolized}`;
  }

  return output;
}
