/**
 * handleMindSit — sit with an observation (increment sit_count, update charge).
 * Find by ID, text match, or semantic query.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { getQueryEmbedding, queryVectors } from "../../shared/mind-helpers";
import { isKeptHome } from "../../shared/leaves";
import { recordAccessTracking } from "../../daemon/state";
import { ageingKey, quietFoundLine, readAgeingLens } from "../../memory/ageing";
import { mindSitCharge, sitObservation } from "../../memory/observations";
import {
  SIT_KEPT_HOME, SIT_NEEDS_TARGET, SIT_NOT_FOUND, SIT_FOUND_VIA, SIT_DONE, SIT_AMBIGUOUS, MIND_SIT_DESCRIPTION, MIND_SIT_PARAMS,
} from "../../voice/memory";
import { OBSERVATION_CURRENT } from "../../memory/unlinked";
import { observationByText } from "./edit";
import { dbOf } from "../../db";
import { refused } from "../../shared/call-trace";

export async function handleMindSit(env: Env, params: Record<string, unknown>): Promise<string> {
  const observationId = params.observation_id as number;
  const textMatch = params.text_match as string;
  const semanticQuery = params.query as string;
  const sitNote = params.sit_note as string;

  // Find the observation with entity info
  let obs;
  let matchMethod = '';

  if (observationId) {
    matchMethod = 'id';
    obs = await dbOf(env).one(`SELECT o.id, o.content, o.weight, o.charge, o.sit_count, o.emotion, e.name as entity_name
       FROM observations o
       JOIN entities e ON o.entity_id = e.id
       WHERE o.id = $1`, [observationId]);
  } else if (textMatch) {
    matchMethod = 'text';
    // As mind_edit finds one (round 2, reads H1): the text taken literally, never a replaced fact (one in the deep
    // may be sat with), and one memory or the list to choose from. Until then the newest row matching as a pattern
    // was taken, a replaced fact included, and the sit went to it.
    const found = await observationByText(env, textMatch, SIT_AMBIGUOUS, OBSERVATION_CURRENT);
    if (found && "reply" in found) return refused(found.reply);
    obs = found ? await dbOf(env).one(`SELECT o.id, o.content, o.weight, o.charge, o.sit_count, o.emotion, e.name as entity_name
       FROM observations o
       JOIN entities e ON o.entity_id = e.id
       WHERE o.id = $1`, [found.id]) : null;
  } else if (semanticQuery) {
    matchMethod = 'semantic';
    // Use vector search to find closest matching observation
    let embedding: number[];
    try {
      embedding = await getQueryEmbedding(env, semanticQuery);
    } catch (e) {
      if (isKeptHome(e)) return refused(SIT_KEPT_HOME);
      throw e;
    }
    // Only what is still true: a replaced fact is not the memory meant (round 2, reads H1).
    const vectorResults = await queryVectors(env, embedding, {
      topK: 5,
      returnMetadata: "all",
      filter: { sourceTypes: ["observation"], currentObservationsOnly: true }
    });

    // Find the best observation match (filter out non-observations)
    for (const match of vectorResults.matches || []) {
      if (match.id.startsWith('obs-')) {
        // Extract observation ID from vector ID pattern: obs-{entity_id}-{obs_id}
        const parts = match.id.split('-');
        if (parts.length >= 3) {
          const matchedObsId = parseInt(parts[2]);
          obs = await dbOf(env).one(`SELECT o.id, o.content, o.weight, o.charge, o.sit_count, o.emotion, e.name as entity_name
             FROM observations o
             JOIN entities e ON o.entity_id = e.id
             WHERE o.id = $1 AND ${OBSERVATION_CURRENT}`, [matchedObsId]);
          if (obs) break;
        }
      }
    }
  } else {
    return refused(SIT_NEEDS_TARGET);
  }

  if (!obs) {
    return refused(SIT_NOT_FOUND);
  }

  // The count, the charge and the note are one transaction on the locked row (the engine the HTTP door
  // uses): two sits at once are two sits, and none is counted without its note. The charge follows
  // mind_sit's own rule, as it always did. The count is read again under the lock, so the number said
  // is the one kept.
  const sat = await sitObservation(env, Number(obs.id), sitNote, mindSitCharge);
  if (!sat) return refused(SIT_NOT_FOUND);
  const newSitCount = sat.sitCount;
  const newCharge = sat.charge;

  // Sitting with a memory is touching it: access_count and last_accessed_at, as forgetting and the composite read them.
  await recordAccessTracking(env, [Number(obs.id)]);

  const contentPreview = String(obs.content).slice(0, 80);
  const matchInfo = matchMethod === 'semantic' ? SIT_FOUND_VIA(semanticQuery) : '';
  const out = SIT_DONE(obs.id, obs.entity_name, obs.weight, newCharge, matchInfo, contentPreview, newSitCount, sitNote);
  // Ageing (phase 7 n6; Simon 1, Ghost 2): the memory is shown as it was; for
  // an armed mind, when it is a belief the mind overturned, one line after
  // names the overturn (memory/ageing.ts quietFoundLine). For any other mind,
  // or a belief not quiet: as it was.
  const line = quietFoundLine(await readAgeingLens(env, { weights: false }), [ageingKey("observations", String(obs.id))]);
  return line ? `${out.trimEnd()}\n\n${line}` : out;
}

export const MIND_SIT_TOOL: MCPToolDefinition = {
  name: "mind_sit",
  description: MIND_SIT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      observation_id: { type: "number", description: MIND_SIT_PARAMS.observation_id },
      text_match: { type: "string", description: MIND_SIT_PARAMS.text_match },
      query: { type: "string", description: MIND_SIT_PARAMS.query },
      sit_note: { type: "string", description: MIND_SIT_PARAMS.sit_note }
    },
    required: ["sit_note"]
  }
};
