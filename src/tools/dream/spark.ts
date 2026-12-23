/**
 * handleMindSurfaceSpark — random associative surfacing with hot-entity bias.
 * 20% chance to include archived observations bubbling up.
 *
 * Ageing (phase 7 n6, memory/ageing.ts), for an armed mind: each half draws
 * AGEING_OVERSAMPLE times as many, a belief the mind overturned waits
 * behind the rest, lessons it confirmed again may take up to a third of the
 * sparks, and what sparked is kept as offered unprompted. A mind not armed
 * sparks as it always did.
 */

import type { Env } from "../../types";
import { getSubconsciousState } from "../../daemon/state";
import { AGEING_OVERSAMPLE } from "../../shared/constants";
import { ageingKey, logOffers, readAgeingLens, shapePool } from "../../memory/ageing";
import { dbOf, marks, param } from "../../db";
import { OBSERVATION_CURRENT, OBSERVATION_LIVE, observationNotLetGo } from "../../memory/unlinked";

export async function handleMindSurfaceSpark(env: Env, params: Record<string, unknown>): Promise<string> {
  const count = (params.limit as number) || 5;
  const context = params.context as string;
  const weightBias = params.weight_bias as string;

  // 20% chance to include archived observations - old memories bubbling up.
  // Never a replaced fact, and never a memory they let go (cross-system
  // conflict 2; let go never rises: the house's answer 2, 29 Nov 2026).
  const includeArchived = Math.random() < 0.2;
  const stateFilter = includeArchived ? `${OBSERVATION_CURRENT} AND ${observationNotLetGo("o")}` : OBSERVATION_LIVE;
  const archivedFilter = `AND ${stateFilter}`;

  // Ageing (n6): null for a mind not armed, which draws as it always did.
  const lens = await readAgeingLens(env);
  const draw = lens ? AGEING_OVERSAMPLE : 1;

  // Get hot entities from subconscious to bias selection
  const subconscious = await getSubconsciousState(env);
  const hotEntityNames = subconscious?.hot_entities?.slice(0, 5).map(e => e.name) || [];

  // Split count: half from hot entities, half random (if hot entities exist)
  const hotCount = hotEntityNames.length > 0 ? Math.ceil(count / 2) : 0;
  const randomCount = count - hotCount;

  let allResults: Array<Record<string, unknown>> = [];

  // Get sparks from hot entities first
  if (hotCount > 0 && hotEntityNames.length > 0) {
    const hotQuery = `SELECT o.id, o.content, o.weight, o.emotion, o.archived_at, e.name as entity_name
                      FROM observations o
                      LEFT JOIN entities e ON o.entity_id = e.id
                      WHERE e.name IN (${marks(hotEntityNames.length)}) ${archivedFilter}
                      ORDER BY RANDOM() LIMIT $${hotEntityNames.length + 1}`;
    const hotResults = await dbOf(env).many(hotQuery, [...hotEntityNames, hotCount * draw]);
    allResults = allResults.concat(hotResults);
  }

  // Get random sparks
  if (randomCount > 0) {
    let query = `SELECT o.id, o.content, o.weight, o.emotion, o.archived_at, e.name as entity_name
                 FROM observations o
                 LEFT JOIN entities e ON o.entity_id = e.id`;

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (context) {
      conditions.push(`o.context = ${param(bindings, context)}`);
    }
    if (weightBias) {
      conditions.push(`o.weight = ${param(bindings, weightBias)}`);
    }
    conditions.push(stateFilter);

    if (conditions.length > 0) {
      query += " WHERE " + conditions.join(" AND ");
    }

    query += ` ORDER BY RANDOM() LIMIT ${param(bindings, randomCount * draw)}`;

    const randomResults = await dbOf(env).many(query, bindings);
    allResults = allResults.concat(randomResults);
  }

  if (!allResults.length) {
    return "No observations found to spark from.";
  }

  // Shuffle combined results
  for (let i = allResults.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [allResults[i], allResults[j]] = [allResults[j], allResults[i]];
  }

  // Ageing (n6): the sparks shaped from the larger draw, and kept as offered.
  if (lens) {
    const sparkKey = (o: Record<string, unknown>) => ageingKey("observations", Number(o.id));
    const settled = await shapePool(allResults, count, sparkKey, lens, (xs, n) => xs.slice(0, n));
    allResults = settled.shown;
    await logOffers(env, "spark", allResults.map((o) => ({ key: sparkKey(o), boosted: settled.boosted.has(sparkKey(o)) })));
  }

  let output = "## Sparks\n\n";
  if (hotCount > 0) {
    output += `*Biased toward what's hot: ${hotEntityNames.slice(0, 3).join(', ')}...*\n\n`;
  }
  if (includeArchived) {
    output += `*Including memories from the deep*\n\n`;
  }
  for (const obs of allResults) {
    const entity = obs.entity_name ? ` [${obs.entity_name}]` : "";
    const weight = obs.weight ? ` {${obs.weight}}` : "";
    const emotion = obs.emotion ? ` (${obs.emotion})` : "";
    const archived = obs.archived_at ? ` [from the deep]` : "";
    output += `- ${obs.content}${entity}${weight}${emotion}${archived}\n`;
  }
  output += `\n*${allResults.length} observations for associative thinking*`;
  return output;
}
