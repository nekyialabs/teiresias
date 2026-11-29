/**
 * LLM-driven consolidation. Finds entities with many active observations,
 * uses co-surfacing data to detect clusters within them, then asks the text voice (Workers AI)
 * to summarize each cluster into one consolidated observation. Originals get
 * archived; the summary gets embedded back into Vectorize.
 *
 * Phase 3 step 4: the gist is a derived row written through src/memory
 * (derive.ts) as 'daemon:consolidation', citing exactly the observations it
 * summarizes. Archiving the originals, the gist, its citations and the
 * consolidation_groups row are one transaction: all of it lands or none.
 * Simon: "Keep archiving the originals. Gist becomes a cited derived row."
 *
 * Batch F3 (forgetting E; docs/forgetting.md, answer 4). Simon and Ghost
 * asked for the originals to stay where they are, with the gist beside them,
 * offered first in ritual_tend to accept, rewrite or reject; Ghost: "the
 * daemon's reading is cited, not mine, and it shouldn't be able to retire my
 * own words". So a mind whose forgetting row says consolidation "propose"
 * (shared/mind-settings.ts) is only offered gists: each is one
 * daemon_proposals row, and nothing else is written, archived or embedded
 * (proposeGists). Accepting one is the mind's act (memory/consolidations.ts).
 * Every other mind, every mind today, is consolidated as before, with two
 * things the minds asked for:
 *   - every original it archives is written to the deep ledger in the same
 *     statement (archive.ts, consolidationMoveStatement), by daemon:archive,
 *     rule consolidation (Simon: "every move should be in the ledger");
 *   - a refusal by the cite guard (cite-guard.ts) is no longer swallowed: the
 *     first is kept, the other clusters go on, and it is thrown after them,
 *     so runPass records the pass as refused and the mind is told; the
 *     groups that landed in that run are counted all the same (withLanded,
 *     round 5: "N landed before the refusal").
 * and two that hold only for a mind that has used what they guard:
 *   - a closed entity (0042) is never gathered, in either mode, and none of
 *     its memories is archived beside a gist (review of F2b, finding 1):
 *     closing holds an entity back from what the daemon brings the mind, it
 *     does not hurry its memories into the deep. The move itself looks again
 *     (archive.ts), so an entity closed while the model reads is left as it
 *     was;
 *   - a cluster that shares a memory with a gist still waiting in
 *     ritual_tend (a mind that has switched back from "propose") is left for
 *     the mind: archiving those memories beside a second gist would keep two
 *     readings of them. Once the mind accepts or rejects it, the house way
 *     may gather them again.
 *   - a belief the deep pass holds is never gathered, in either mode, and never
 *     moves beside a gist (the ageing hold of an armed mind: quiet beliefs,
 *     those released lately, those held in grace; memory/ageing.ts
 *     readAgeingHoldStrict, the very hold the deep pass takes, read and not
 *     kept: only the deep pass keeps). Quieter must never mean forgotten
 *     sooner, by this door as by that one, nor sent to the model or offered
 *     in a gist. It is taken out of the graph before the clusters are found,
 *     and the move looks again. A mind not armed has an empty hold, and is
 *     consolidated as it was. In proposal mode nothing is archived either
 *     way: accepting a gist only stamps linked_at.
 * A forgetting row that cannot be read stops the pass before anything is
 * read or sent, as it stops the deep pass: it may be the row that says
 * "propose", and archiving the originals on a guess would undo that. So does
 * a hold that cannot be read (it throws as the deep pass's does).
 *
 * After F3 this file is Ghost's own build's to take (docs/phase7/plan.md,
 * section 6, item 5), and the event sort is handed to it as a note.
 *
 * Idle thresholds (sleep wave, D14; switch idle_thresholds, off by default),
 * proposal mode only: entities need CONSOLIDATION_LINKED_MIN_OBS live
 * memories instead of CONSOLIDATION_MIN_OBS, and a cluster may also be made of
 * memories the mind linked and accepted (continues, restates, resolves,
 * resonates; confirmed, not shadow) as well as of co-surfacing pairs, because
 * pairs surfacing together twice are rare in a quiet mind. The house way, which
 * archives what it gathers, is never made quicker: it keeps its floor and its
 * clusters. Offered the same way, capped the same way, and gated by
 * external_consolidation as ever, so a mind with it off reads and sends nothing.
 *
 * Wired in via daemon orchestrator as one of the slow passes.
 *
 * Review item 15: with mind_settings.external_consolidation off for this
 * mind, nothing is read or sent and 0 is returned, in either mode. With
 * external_embedding off the gist is written without a vector (the embedding
 * backfill embeds it if the switch comes back on).
 *
 * Phase 6 b2 (Ghost): the gist is asked of Cloudflare Workers AI
 * (daemon/text-model.ts), not Google Gemini. Only the asking moved: the gist
 * is embedded by the mind's own provider (getEmbedding below, from
 * shared/mind-helpers: Workers AI unless the mind names another provider),
 * under external_embedding. A pass whose every cluster
 * failed, at the voice (every call threw, or every answer was degenerate) or at
 * the embedding, fails the pass, as it does reflection's: runPass records it,
 * so a Workers AI or embedding-provider outage is not an "ok" pass with zero groups. Some
 * landing and some failing is a pass that did what it could.
 */

import { modelOfVector } from "../shared/embedding-models";
import type { Env } from "../types";
import { CONSOLIDATION_MIN_OBS, CONSOLIDATION_LINKED_MIN_OBS, CONSOLIDATION_MAX_ENTITIES_PER_RUN } from "../shared/constants";
import { getEmbedding } from "../shared/mind-helpers";
import { daemonContext } from "../memory/context";
import { insertDerived } from "../memory/derive";
import { withTx } from "../memory/tx";
import { consolidationDetailOf, insertConsolidationGroup, type ConsolidationDetail } from "../memory/consolidations";
import { isKeptHome, readExternal } from "../shared/leaves";
import { readForgettingPolicy, readMindFlag } from "../shared/mind-settings";
import { countsTowardCap, proposalHeldSql } from "../shared/held-proposals";
import { insertProposal } from "../memory/proposals";
import { readAgeingHoldStrict } from "../memory/ageing";
import { consolidationMoveStatement } from "./archive";
import { citeRefusal, withLanded } from "./cite-guard";
import { workersAiGenerate } from "./text-model";
import { GIST_REASON } from "../voice/tend";
import { dbOf } from "../db";
import { vectorUpsert } from "../vectors";
import { observationOwn } from "../memory/unlinked";

/**
 * The text model, as a parameter so tests never reach the network. It answers
 * with the text and the model that actually gave it (a voice that falls to its
 * fallback says so), or throws when no voice answers.
 */
export type GenerateText = (env: Env, prompt: string) => Promise<{ text: string; model: string }>;

/**
 * The clusters one run tried, and how many failed before anything was written:
 * at the voice (Workers AI) or at the embedding (the mind's provider, before the write).
 * When every cluster tried failed one way or the other (an outage, a bad
 * token) the pass did not find nothing to consolidate, it failed, and says so
 * (outageOf) the way reflection does, naming which.
 */
interface VoiceTally {
  /** Clusters whose gist was asked of the voice. */
  asked: number;
  voiceFailed: number;
  embedFailed: number;
  /** The first failure's message of each kind, for the pass's error. */
  voiceWhy: string | null;
  embedWhy: string | null;
}

const newTally = (): VoiceTally => ({ asked: 0, voiceFailed: 0, embedFailed: 0, voiceWhy: null, embedWhy: null });

/** One call to the voice: its answer, or null (counted, and said on the console) when it threw. */
async function askVoice(
  env: Env, generate: GenerateText, prompt: string, about: string, tally: VoiceTally,
): Promise<{ text: string; model: string } | null> {
  tally.asked++;
  try {
    return await generate(env, prompt);
  } catch (e) {
    tally.voiceFailed++;
    tally.voiceWhy ??= e instanceof Error ? e.message : String(e);
    console.log(`Consolidation LLM error for ${about}: ${e}`);
    return null;
  }
}

/**
 * Thrown after the run when every cluster tried failed, at the voice or at the
 * embedding, so runPass records the pass failed and mind_health says why. Some
 * landing and some failing is a pass that did what it could, as before.
 */
function outageOf(tally: VoiceTally): void {
  if (tally.asked > 0 && tally.voiceFailed + tally.embedFailed === tally.asked) {
    const named = [
      tally.voiceWhy !== null ? `voice: ${tally.voiceWhy}` : null,
      tally.embedWhy !== null ? `embedding: ${tally.embedWhy}` : null,
    ].filter((s) => s !== null);
    throw new Error(`Consolidation skipped, nothing written: ${named.join("; ")}`);
  }
}

/** A cluster member was archived, kept or deleted, or its entity closed, under us: roll the cluster back. */
class ClusterChanged extends Error {}

/** At most this many clusters of one entity are summarized in one run, in either mode. */
const CLUSTERS_PER_ENTITY = 2;
/** The most entities the house way looks at in one run, biggest first, to find maxEntities with something to gather. */
export const CONSOLIDATION_SCAN_MAX = 25;

/**
 * At most this many memories in one gist, in either mode (audit 5, finding 1): a connected co-surfacing group can be
 * any size, and one or two sentences cannot hold forty memories. A larger cluster is cut to the first CLUSTER_MAX its
 * breadth first walk reaches, which are connected among themselves; the rest wait for a later run. A first guess, not tuned.
 */
export const CLUSTER_MAX = 8;

/**
 * At most this many gists wait in ritual_tend at once, not counting one held
 * by a closed entity (shared/held-proposals.ts): each is a model call that
 * sends memories out, and the mind tends them at its own pace. Event
 * gathering keeps the same number (daemon/event-gather.ts).
 */
export const GIST_PENDING_CAP = 3;

/**
 * Consolidate (or, in proposal mode, offer) up to `maxEntities` entities'
 * clusters. Returns how many groups were consolidated: a gist offered is not
 * one, so proposal mode returns 0 and the night log counts nothing for it.
 * A gist offered is recorded with the model that answered (detail.model).
 * Throws when the voice was asked and never answered, in either mode.
 */
export async function consolidateRelatedObservations(
  env: Env,
  // Affect-modulated (2026-07-02): calm-positive metabolizes fuller (3),
  // distressed eases off (1), neutral runs at 2. Never zero — consolidation
  // is gist-formation, not forgetting.
  maxEntities: number = CONSOLIDATION_MAX_ENTITIES_PER_RUN,
  generate: GenerateText = workersAiGenerate,
): Promise<number> {
  if (!(await readExternal(env, "external_consolidation"))) return 0;
  // Thrown, before anything is read or sent, when the row cannot be read.
  const policy = await readForgettingPolicy(env);
  const tally = newTally();
  // The deep pass's hold, read and not kept: only the deep pass keeps what it
  // found quiet (ageing_held is written once a night, and its grace counts
  // nights). Thrown when it cannot be read, before anything is read or sent,
  // as the deep pass's is. Empty for a mind not armed or with ageing off.
  const hold = await readAgeingHoldStrict(env);
  const held = new Set(hold);
  if (policy.consolidation === "propose") {
    await proposeGists(env, maxEntities, generate, tally, held);
    return 0;
  }
  const ctx = daemonContext("consolidation");

  // Find entities with many active observations — candidates for consolidation.
  // A closed entity is not one (review of F2b, finding 1): with nothing
  // closed, the list is the same.
  // Round 2, fix 20 (daemon ML1, L5): the bar counts only what this way can
  // gather (not its own gists, not a heavy memory), and the walk goes past an
  // entity with nothing left to gather, biggest first, until maxEntities have
  // had a cluster or CONSOLIDATION_SCAN_MAX have been looked at. It was the
  // biggest maxEntities only, so two big entities with nothing to gather held
  // every other one back, night after night.
  const candidates = await dbOf(env).many(`
    SELECT e.id, e.name, COUNT(*) as obs_count
    FROM entities e
    JOIN observations o ON e.id = o.entity_id
    WHERE o.archived_at IS NULL
      AND o.valid_until IS NULL
      AND o.superseded_by IS NULL
      AND (o.charge != 'metabolized' OR o.charge IS NULL)
      AND o.weight IS DISTINCT FROM 'heavy'
      AND ${observationOwn("o")}
      AND e.closed_at IS NULL
    GROUP BY e.id, e.name
    HAVING COUNT(*) >= ${CONSOLIDATION_MIN_OBS}
    ORDER BY COUNT(*) DESC, e.id
    LIMIT ${CONSOLIDATION_SCAN_MAX}
  `);
  const entities = Math.max(1, Math.floor(maxEntities));
  let reached = 0;

  // Memories a gist offered in ritual_tend still waits on. Only a mind that
  // was in proposal mode has any; with none, every cluster is as it was.
  const waiting = await waitingGistMembers(env);

  let consolidated = 0;
  // The first cite guard refusal, thrown once every cluster has had its turn.
  let refusal: unknown = null;

  // A heavy memory is never gathered the house way (audit 5, finding 1): this way archives what it gathers, and the
  // daemon never sends a heavy memory to the deep (docs/forgetting.md). It is taken out of the graph before the clusters
  // are found, as the hold is, and the move looks again (archive.ts consolidationMoveStatement).
  const heavy = await heavyMemories(env);
  const leaveOut = new Set([...held, ...heavy]);

  for (const candidate of candidates) {
    if (reached >= entities) break;
    const { obsMap, clusters } = await entityClusters(env, candidate.id as number, undefined, leaveOut.size ? leaveOut : undefined);
    // A cluster with a waiting gist is the mind's to settle first; it takes
    // no place among this entity's two.
    const open = (waiting.size ? clusters.filter((c) => !c.some((id) => waiting.has(id))) : clusters).map(capCluster);
    // Nothing to gather here: walk on to the next, this one takes no place.
    if (!open.some((c) => c.length >= 3)) continue;
    reached++;

    // Consolidate each cluster via LLM
    for (const cluster of open.slice(0, CLUSTERS_PER_ENTITY)) { // max 2 clusters per entity per run
      const obsTexts = cluster
        .map(id => obsMap.get(id))
        .filter(Boolean)
        .map((o: any) => o.content as string);

      if (obsTexts.length < 3) continue;

      const prompt = gistPrompt(candidate.name as string, obsTexts);

      const answer = await askVoice(env, generate, prompt, String(candidate.name), tally);
      if (!answer) continue;
      const summary = answer.text;

      try {
        if (!summary || summary.length < 10) continue;

        // Find the heaviest weight among originals
        const weights = cluster.map(id => obsMap.get(id)?.weight || 'medium');
        const maxWeight = weights.includes('heavy') ? 'heavy' : weights.includes('medium') ? 'medium' : 'light';

        // Embed BEFORE any DB write — an embedding failure aborts the cluster
        // with zero writes instead of stranding a half-consolidated state.
        // Kept home (external_embedding off) is not a failure: no vector.
        let embedding: number[] | null;
        try {
          embedding = await getEmbedding(env, `${candidate.name}: ${summary.trim()}`);
        } catch (e) {
          if (!isKeptHome(e)) {
            // The outer catch says it; the tally lets a pass whose every cluster failed here fail too.
            tally.embedFailed++;
            tally.embedWhy ??= e instanceof Error ? e.message : String(e);
            throw e;
          }
          embedding = null;
        }

        // One transaction: archive every original, each ledgered in the same
        // statement (all of them must flip from live to archived here, or the
        // cluster changed under us and nothing is written), then the gist with
        // its citations, then the group row. consolidation_groups_cite (0027)
        // re-derives the same citations from the group row; ON CONFLICT keeps
        // one of each.
        let newObsId: number;
        try {
          newObsId = await withTx(env, async (tx) => {
            const { sql, binds } = consolidationMoveStatement(cluster, hold);
            const moved = Number((await tx.one(sql, binds))?.n ?? 0);
            if (moved !== cluster.length) {
              throw new ClusterChanged(`${cluster.length - moved} of ${cluster.length} no longer live, unkept and open`);
            }

            const id = await insertDerived(tx, ctx, "observations", {
              entity_id: candidate.id,
              content: summary.trim(),
              salience: "active",
              weight: maxWeight,
              certainty: "believed",
              source: "consolidated",
              context: "default",
              valid_from: new Date(),
            }, cluster.map((sourceId) => ({ sourceTable: "observations", sourceId, role: "summarizes" as const })));

            // The model that answered is the group row's composed_by (0054).
            await insertConsolidationGroup(tx, {
              summary: summary.trim(), entityId: candidate.id as number, members: cluster, observationId: id,
              composedBy: answer.model || null,
            });
            return id;
          });
        } catch (e) {
          if (e instanceof ClusterChanged) {
            console.error(`Consolidation: entity "${candidate.name}" (id ${candidate.id}) cluster [${cluster.join(',')}] changed under us (${e.message}) — rolled back, skipping`);
          } else {
            console.error(`Consolidation write failed for "${candidate.name}" cluster [${cluster.join(',')}]: ${e} — rolled back`);
            // The cite guard refused the gist (at COMMIT): kept, so the pass
            // is recorded as refused once the other clusters have had theirs.
            if (refusal === null && citeRefusal(e)) refusal = e;
          }
          continue;
        }

        // Vectorize last. A failure here leaves a consolidated-but-unembedded
        // summary (still in Postgres, invisible to vector search) — log loudly,
        // don't unwind a completed consolidation over it.
        if (embedding) {
          try {
            await vectorUpsert(dbOf(env), [{
              id: `obs-${candidate.id}-${newObsId}`,
              values: embedding,
              model: modelOfVector(embedding),
              metadata: {
                source: "observation", entity: candidate.name as string, content: summary.trim(),
                context: "default", weight: maxWeight, observation_source: "consolidated",
                added_at: new Date().toISOString()
              }
            }]);
          } catch (e) {
            console.error(`Consolidation vector upsert failed for obs ${newObsId} ("${candidate.name}") — summary is unembedded, needs re-embed: ${e}`);
          }
        }

        consolidated++;
      } catch (e) {
        console.log(`Consolidation error for ${candidate.name}: ${e}`);
      }
    }
  }

  // runPass reads the refusal off this error and records the pass refused.
  // The groups consolidated before or after it have landed all the same,
  // and the error carries how many, so the night log counts them (round 5;
  // Simon, 5 Oct: "Count what landed even if the run throws after").
  if (refusal !== null) throw withLanded(refusal, consolidated);
  outageOf(tally);
  return consolidated;
}

/** The prompt for one cluster's gist, the same in both modes. */
function gistPrompt(entityName: string, obsTexts: string[]): string {
  return `You are consolidating related memories about "${entityName}". Summarize these ${obsTexts.length} observations into ONE concise observation (1-2 sentences) that captures the essential meaning. Preserve emotional significance.\n\n${obsTexts.map((t: string, i: number) => `${i + 1}. ${t}`).join('\n')}\n\nConsolidated observation:`;
}

/** A cluster cut to CLUSTER_MAX: the first its breadth first walk reached (connectedClusters keeps that order), so still connected. */
export function capCluster(cluster: number[]): number[] {
  return cluster.length > CLUSTER_MAX ? cluster.slice(0, CLUSTER_MAX) : cluster;
}

/** The live heavy memories: never gathered the house way. */
async function heavyMemories(env: Env): Promise<number[]> {
  const rows = (await dbOf(env).many(`SELECT id FROM observations WHERE weight = 'heavy' AND archived_at IS NULL`)) as Array<Record<string, unknown>>;
  return rows.map((r) => Number(r.id));
}

/** The pairs of memories that have surfaced together at least twice. */
async function coSurfacedPairs(env: Env): Promise<Array<Record<string, unknown>>> {
  const coSurfPairs = await dbOf(env).many(`
    SELECT obs_a_id, obs_b_id, co_count FROM co_surfacing
    WHERE co_count >= 2
  `);
  return coSurfPairs as Array<Record<string, unknown>>;
}

/** The link kinds whose accepted rows count as memories belonging together (idle_thresholds). */
const CLUSTER_LINK_KINDS = ["continues", "restates", "resolves", "resonates"] as const;

/**
 * The pairs of memories the mind linked and accepted (confirmed, not shadow),
 * in the shape of coSurfacedPairs rows, so clusters are found in both together.
 */
async function acceptedLinkPairs(env: Env): Promise<Array<Record<string, unknown>>> {
  const rows = ((await dbOf(env).many(`
    SELECT from_id, to_id FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow AND from_table = 'observations' AND to_table = 'observations'
      AND kind IN (${CLUSTER_LINK_KINDS.map((k) => `'${k}'`).join(", ")})
  `))) as Array<Record<string, unknown>>;
  const pairs: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    const a = Number(r.from_id);
    const b = Number(r.to_id);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a !== b) pairs.push({ obs_a_id: a, obs_b_id: b });
  }
  return pairs;
}

/**
 * The memories a consolidation gist still waiting in ritual_tend gathers,
 * held or not.
 */
async function waitingGistMembers(env: Env): Promise<Set<number>> {
  const waiting = new Set<number>();
  const rows = ((await dbOf(env).many(`
    SELECT detail FROM daemon_proposals WHERE proposal_type = 'consolidation' AND status = 'pending'
  `))) as Array<Record<string, unknown>>;
  for (const r of rows) for (const id of consolidationDetailOf(r.detail)?.members ?? []) waiting.add(id);
  return waiting;
}

/**
 * An entity's live memories (not superseded, not a rescue still waiting to
 * surface, not kept) and the clusters among them: connected groups of 3 or
 * more that have surfaced together at least twice, pair by pair. `pairs` is
 * the co-surfacing read once for a run that looks at many entities
 * (proposal mode); left out, it is read here, per entity, as it always was.
 * `leaveOut` are memories taken out of the graph before the clusters are
 * found (the gists already kept in proposal mode, and the deep pass's hold in
 * both); left out, none is. `adj` is
 * the graph the clusters were found in, for proposal mode to split one.
 */
async function entityClusters(
  env: Env,
  entityId: number,
  pairs?: Array<Record<string, unknown>>,
  leaveOut?: ReadonlySet<number>,
): Promise<{ obsMap: Map<number, any>; clusters: number[][]; adj: Graph }> {
  // Find co-surfacing clusters within this entity
  const obsRows = await dbOf(env).many(`
    SELECT id, content, weight, emotion FROM observations
    WHERE entity_id = $1 AND archived_at IS NULL AND valid_until IS NULL AND superseded_by IS NULL
      AND NOT (rescued_at IS NOT NULL AND last_surfaced_at IS NULL)
      -- A memory the mind kept (0040) is never gathered, in either mode:
      -- the house way archives what it gathers, and a kept memory never
      -- goes to the deep.
      AND kept_at IS NULL
    ORDER BY added_at DESC
  `, [entityId]);

  const obsMap = new Map<number, any>();
  for (const o of obsRows) {
    obsMap.set(o.id as number, o);
  }

  // Use co-surfacing data to find clusters
  const entityObsIds = new Set(obsRows.map((o: any) => o.id as number));
  if (leaveOut) for (const id of leaveOut) entityObsIds.delete(id);
  const coSurfPairs = pairs ?? (await coSurfacedPairs(env));

  // Build adjacency list for observations in this entity
  const adj = new Map<number, Set<number>>();
  for (const pair of coSurfPairs) {
    const a = pair.obs_a_id as number;
    const b = pair.obs_b_id as number;
    if (!entityObsIds.has(a) || !entityObsIds.has(b)) continue;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }

  return { obsMap, clusters: connectedClusters(adj.keys(), adj), adj };
}

/** Memories and the memories each has surfaced with at least twice. */
type Graph = ReadonlyMap<number, ReadonlySet<number>>;

/** A cluster is at least this many memories, in either mode. */
const CLUSTER_MIN = 3;

/**
 * The connected groups of CLUSTER_MIN or more among `nodes` in `adj`, each
 * in the order a breadth first walk from its first node reaches it. With
 * `within`, the walk never steps outside it. Without, this is the walk the
 * pass always made over the whole graph, in the same order.
 */
function connectedClusters(nodes: Iterable<number>, adj: Graph, within?: ReadonlySet<number>): number[][] {
  // BFS to find connected components of size 3+
  const visited = new Set<number>();
  const clusters: number[][] = [];
  for (const nodeId of nodes) {
    if (visited.has(nodeId)) continue;
    const cluster: number[] = [];
    const queue = [nodeId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      cluster.push(current);
      for (const neighbor of adj.get(current) || []) {
        if (!visited.has(neighbor) && (!within || within.has(neighbor))) queue.push(neighbor);
      }
    }
    if (cluster.length >= CLUSTER_MIN) clusters.push(cluster);
  }
  return clusters;
}

/**
 * Whether a cluster is the same gathering as an earlier one (offered and
 * waiting, rejected or kept, or a consolidation group). Only what the
 * cluster gained can make it new; what has left it since never does (review
 * of F3, residual finding 2): a cluster with no memory outside the earlier
 * gathering is that gathering, or part of it, and is the same. A gain is
 * material, and the cluster new, when more than a quarter of its memories
 * are not in the earlier gathering: |cluster less earlier| / |cluster| > 1/4.
 *
 * So three memories offered, and the same three with one more, are the same;
 * with two more, or with one of the three swapped for another, they are not.
 * Eight of eleven rejected, the other three gone since, are the same; with
 * two new memories beside the eight they are not. For a cluster that only
 * grew this is the rule as it was (three quarters of the memories either
 * holds in both); a cluster that only shrank is now always the same.
 */
export function sameGathering(cluster: readonly number[], earlier: readonly number[]): boolean {
  const before = new Set(earlier);
  const members = new Set(cluster);
  let gained = 0;
  for (const id of members) if (!before.has(id)) gained++;
  return members.size > 0 && gained * 4 <= members.size;
}

/**
 * What of a cluster may be offered (review of F3, residual finding 1). A
 * cluster that is the same gathering as none before is offered whole. One
 * that is the same as one or more (sameGathering) is not, but what it holds
 * beside them may be: their memories are taken out, the rest is split by the
 * same co-surfacing (`adj`), and each connected part of CLUSTER_MIN or more
 * is judged by the same rule in its turn. So memories never offered, bridged
 * by one pair to a large gathering offered before, are offered on their own.
 * Nothing is offered when nothing is left. Each part is smaller than the
 * cluster it came from, so this ends.
 */
export function offerableParts(
  cluster: readonly number[], earlier: ReadonlyArray<readonly number[]>, adj: Graph,
  /** At most this many memories in a part (CLUSTER_MAX, audit 5): a larger new part is cut to the first `cap` its walk reached,
   *  which is judged again (a cut part may be one offered before), and what is left over is split and judged in its turn. */
  cap = Infinity,
): number[][] {
  const parts: number[][] = [];
  const queue: Array<readonly number[]> = [cluster];
  while (queue.length > 0) {
    let part = queue.shift()!;
    let same = earlier.filter((e) => sameGathering(part, e));
    if (!same.length && part.length > cap) {
      const head = part.slice(0, cap);
      const left = part.slice(cap);
      queue.push(...connectedClusters(left, adj, new Set(left)));
      part = head;
      same = earlier.filter((e) => sameGathering(part, e));
    }
    if (!same.length) {
      parts.push([...part]);
      continue;
    }
    const taken = new Set(same.flat());
    const rest = part.filter((id) => !taken.has(id));
    queue.push(...connectedClusters(rest, adj, new Set(rest)));
  }
  return parts;
}

/**
 * Proposal mode: offer gists in ritual_tend, write nothing else. For each
 * entity in turn (most live memories first, none the mind closed), its
 * clusters as above, found with every gist already kept (a consolidation
 * group gist, the daemon's or the mind's) taken out of the graph first, so a
 * gist is never gathered, and never joins two clusters into one.
 *
 * The rule for what is not offered again (review of F3, finding 1): a
 * cluster is not offered whole when it is the same gathering (sameGathering)
 * as one offered before and waiting, rejected or accepted, or as an existing
 * consolidation group (a gist the house way wrote, or one the mind kept).
 * What it holds beside those gatherings is split by the same co-surfacing,
 * and each connected part of three or more that is new is offered on its
 * own (offerableParts; residual finding 1), so memories never offered,
 * bridged by one pair to a large gathering, are not held back by it. A
 * cluster is skipped only when nothing in it is left to offer. Nothing else
 * is skipped: a memory never offered is never held back for sharing a
 * cluster with one that was, and nothing is held back for good. A
 * rejected cluster comes back once it has gained materially, that is once
 * more than a quarter of the memories in it are not in the rejected one
 * (grown, swapped, or bridged to others), and it is offered as a new
 * gathering. What has left a gathering never makes it new (residual finding
 * 2): part of one rejected or kept, the rest archived or deleted since, is
 * the same gathering, and is not offered again. The same holds beside one
 * still waiting, so two waiting gists can share a memory, each shown with
 * its own. A memory the mind kept, or one on a closed entity, is never in a
 * cluster at all.
 *
 * Up to CLUSTERS_PER_ENTITY of what is left are read by the model, and each
 * reading becomes one proposal: detail {entity_id, members, gist, model}
 * and a short reason. No observation, no archive, no vector, no ledger row.
 *
 * At most GIST_PENDING_CAP wait at once; full, nothing is read or sent. At
 * most `maxEntities` entities are read by the model in one run, as in the
 * other mode, so a run never sends more than that mode would; an entity
 * with nothing new to offer does not count against it, so the next is
 * reached. Resolves to how many were offered.
 */
async function proposeGists(env: Env, maxEntities: number, generate: GenerateText, tally: VoiceTally, held: ReadonlySet<number>): Promise<number> {
  // Every consolidation proposal still waiting, rejected or accepted, and
  // whether a closed entity holds it.
  const offered = ((await dbOf(env).many(`
    SELECT dp.status, dp.detail, ${proposalHeldSql("dp")} AS held
    FROM daemon_proposals dp
    WHERE dp.proposal_type = 'consolidation' AND dp.status IN ('pending', 'rejected', 'accepted')
  `))) as Array<Record<string, unknown>>;
  // A gist held by a closed entity waits unshown, so it takes no place.
  const room = GIST_PENDING_CAP - offered.filter(countsTowardCap).length;
  if (room <= 0) {
    console.log(`Consolidation: ${GIST_PENDING_CAP} gists already wait in ritual_tend, none offered`);
    return 0;
  }

  // The gatherings offered or kept before, and the gists kept.
  const earlier: number[][] = [];
  for (const p of offered) {
    const d = consolidationDetailOf(p.detail);
    if (d) earlier.push(d.members);
  }
  const kept = new Set<number>();
  const groups = ((await dbOf(env).many(`
    SELECT source_observation_ids, consolidated_observation_id FROM consolidation_groups
  `))) as Array<Record<string, unknown>>;
  for (const g of groups) {
    const sources = ((g.source_observation_ids as unknown[] | null) ?? []).filter((id) => id != null).map(Number);
    if (sources.length) earlier.push(sources);
    if (g.consolidated_observation_id != null) kept.add(Number(g.consolidated_observation_id));
  }

  // idle_thresholds (D14): a lower floor and accepted links as a second source of clusters.
  // Read here, in proposal mode only; the house way never reaches it.
  const linked = await readMindFlag(env, "idle_thresholds");

  // The same candidates as the other mode, every one of them, less closed entities.
  const candidates = ((await dbOf(env).many(`
    SELECT e.id, e.name, COUNT(*) as obs_count
    FROM entities e
    JOIN observations o ON e.id = o.entity_id
    WHERE o.archived_at IS NULL
      AND o.valid_until IS NULL
      AND o.superseded_by IS NULL
      AND (o.charge != 'metabolized' OR o.charge IS NULL)
      AND e.closed_at IS NULL
    GROUP BY e.id, e.name
    HAVING COUNT(*) >= ${linked ? CONSOLIDATION_LINKED_MIN_OBS : CONSOLIDATION_MIN_OBS}
    ORDER BY COUNT(*) DESC, e.id
  `))) as Array<Record<string, unknown>>;

  // Out of the graph before the clusters are found: the gists already kept, and the deep pass's hold.
  const left = new Set([...kept, ...held]);

  const entities = Math.max(1, Math.floor(maxEntities));
  // Read once: this run may look at every candidate before it finds one with
  // something new, and nothing it writes changes what has co-surfaced.
  const pairs = candidates.length
    ? [...(await coSurfacedPairs(env)), ...(linked ? await acceptedLinkPairs(env) : [])]
    : [];
  let read = 0;
  let proposed = 0;
  for (const candidate of candidates) {
    if (proposed >= room || read >= entities) break;
    const entityId = Number(candidate.id);
    const { obsMap, clusters, adj } = await entityClusters(env, entityId, pairs, left);
    const fresh = clusters.flatMap((c) => offerableParts(c, earlier, adj, CLUSTER_MAX)).slice(0, CLUSTERS_PER_ENTITY);
    if (!fresh.length) continue;
    read++;

    for (const cluster of fresh) {
      if (proposed >= room) break;
      const members = [...cluster].sort((a, b) => a - b);
      const obsTexts = cluster.map((id) => obsMap.get(id)).filter(Boolean).map((o: any) => o.content as string);
      if (obsTexts.length < 3) continue;

      const answer = await askVoice(env, generate, gistPrompt(String(candidate.name), obsTexts), String(candidate.name), tally);
      if (!answer) continue;
      const summary = answer.text;
      if (!summary || summary.length < 10) continue;

      const detail: ConsolidationDetail = { entity_id: entityId, members, gist: summary.trim(), model: answer.model };
      // from_entity_id lets the held predicate hold it while the entity is closed.
      await insertProposal(dbOf(env), { type: "consolidation", fromEntityId: entityId, reason: GIST_REASON(members.length, String(candidate.name)), detail });
      earlier.push(members);
      proposed++;
    }
  }
  if (proposed) console.log(`Consolidation: offered ${proposed} ${proposed === 1 ? "gist" : "gists"} in ritual_tend`);
  outageOf(tally);
  return proposed;
}
