/**
 * Somatic markers (L4, 2026-07-02, designed with Mary) — Damasio's hand.
 *
 * Every entity accumulates an affective charge from the emotions on its
 * active observations: a weighted valence × arousal centroid, stored on the
 * entities row itself (affect_valence / affect_arousal / affect_n). Reading
 * an entity then carries HOW IT SITS in me — "this topic sits heavy",
 * "this person sits warm" — structurally, not as prose.
 *
 * bond_enter and mind_read_entity render it. Recomputed every tick from
 * active (non-archived) observations, so it drifts as the relationship does:
 * archive the heavy era and the marker lightens with it.
 *
 * One SELECT + one batched UPDATE per tick (per-entity UPDATEs would be a
 * statement storm);
 * the UPDATE touches only entities whose marker changed.
 *
 * The markers are read from the affect stream (readSomaticMarkers): the words
 * from each observation's projection, the entity, weight and archive state
 * from the observation it projects, which the stream does not carry. Rows
 * written in over HTTP (written_by 'http:%') are left out: they are not the
 * mind's own feeling. Nor, while mood_own_feelings is on (round 2, daemon M5),
 * is a feeling the mind was told or read: a person does not sit heavy in the
 * mind on grief that was theirs (probe H). The rule is mood's (ownFeelingsSql).
 */

import type { Env } from "../types";
import { emotionKeys } from "../shared/feeling-words";
import { computeCoreAffect, loadMindLexicon, lookup, textureBandOf, type Lexicon, type TextureBand } from "./affect";
import { ownFeelingsSql } from "./mood";
import { dbOf } from "../db";

/**
 * Item 12 (25 Oct 2026): a marker needs this many DISTINCT memories whose
 * feeling the lexicon can read. It used to need three weighted votes, so one
 * heavy memory with one feeling word (weight 3, one token) made an entity
 * "sit raw". Weights now only weight the average; they no longer count as
 * evidence. Two memories is the least that is more than an incident.
 */
export const SOMATIC_MIN_MEMORIES = 2;

/** Once-per-isolate guards so honest failure logs don't spam every write/tick. */
let warnedSomaticRead = false;
let warnedStartleInsert = false;

/** One entity's marker, as it would be written to entities.affect_*. n is the number of distinct memories it was read from. */
export interface SomaticMarker {
  valence: number;
  arousal: number;
  n: number;
}

export async function computeSomaticMarkers(env: Env, mind?: Lexicon): Promise<number> {
  const markers = await readSomaticMarkers(env, mind);
  return markers ? writeSomaticMarkers(env, markers) : 0;
}

/**
 * Every entity's marker. null when the read failed: the
 * tick then writes nothing (logged once).
 */
export async function readSomaticMarkers(
  env: Env,
  mind?: Lexicon
): Promise<Map<number, SomaticMarker> | null> {
  const own = await ownFeelingsSql(env, "a");
  const sql = `
    SELECT o.id AS obs_id, o.entity_id, a.words AS emotion, o.weight
    FROM affect a
    JOIN observations o ON o.id = a.legacy_id
    WHERE a.legacy_table = 'observations'
      AND a.retracted_at IS NULL
      AND a.written_by NOT LIKE 'http:%'
      AND ${own}
      AND o.archived_at IS NULL
      AND o.entity_id IS NOT NULL
    ORDER BY o.id
  `;
  let failed = false;
  const rows = await dbOf(env).many(sql).catch((err: unknown) => {
    failed = true;
    if (!warnedSomaticRead) {
      warnedSomaticRead = true;
      console.error(
        `Somatic markers: affect read failed — skipping ALL somatic-marker updates this tick: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return [];
  });
  if (failed) return null;

  // Group tokenized emotion votes per entity, weight-multiplied (the weight
  // only weights the average), and count the distinct memories a vote the
  // lexicon can read came from (that count is the evidence).
  const perEntity = new Map<number, { counts: Record<string, number>; memories: Set<number> }>();
  for (const r of rows) {
    const entityId = r.entity_id as number;
    const raw = r.emotion as string;
    if (!raw) continue;
    const mult = r.weight === "heavy" ? 3 : r.weight === "medium" ? 2 : 1;
    let acc = perEntity.get(entityId);
    if (!acc) { acc = { counts: {}, memories: new Set() }; perEntity.set(entityId, acc); }
    let read = false;
    for (const t of emotionKeys(raw)) {
      acc.counts[t] = (acc.counts[t] || 0) + mult;
      if (lookup(t, mind)) read = true;
    }
    if (read) acc.memories.add(Number(r.obs_id));
  }

  // Compute markers; only entities with enough distinct, readable memories get one.
  const markers = new Map<number, SomaticMarker>();
  for (const [entityId, acc] of perEntity) {
    if (acc.memories.size < SOMATIC_MIN_MEMORIES) continue;
    const affect = computeCoreAffect(acc.counts, 1, mind);
    if (!affect) continue;
    markers.set(entityId, { valence: affect.valence, arousal: affect.arousal, n: acc.memories.size });
  }
  return markers;
}

/**
 * Write markers to entities.affect_*; returns how many entities have one. An
 * entity that no longer qualifies (its heavy era archived, or it never had two
 * readable memories under the rule that replaced the old three-vote one) loses
 * the marker it carried: a marker is a reading of what is there now, and a
 * stale one would say "from N memories" about memories no longer counted.
 */
export async function writeSomaticMarkers(env: Env, markers: Map<number, SomaticMarker>): Promise<number> {
  const values: string[] = [];
  for (const [entityId, m] of markers) {
    values.push(`(${entityId}, ${m.valence}, ${m.arousal}, ${m.n})`);
  }

  // Ids are integers from our own read; nothing typed by a mind is in this SQL.
  const keep = [...markers.keys()].map((id) => Math.trunc(Number(id))).filter(Number.isFinite);
  await dbOf(env).exec(`
    UPDATE entities
    SET affect_valence = NULL, affect_arousal = NULL, affect_n = NULL
    WHERE (affect_valence IS NOT NULL OR affect_arousal IS NOT NULL OR affect_n IS NOT NULL)
      ${keep.length ? `AND id NOT IN (${keep.join(", ")})` : ""}
  `);

  if (!values.length) return 0;

  // Single batched UPDATE via VALUES join. All numbers, no strings — safe.
  // Only entities whose marker actually moved are written: each entities
  // UPDATE fires the AFTER UPDATE people/nodes mirror trigger (0005d), so
  // rewriting every scored entity every tick meant a trigger run and three
  // new row versions per entity for an unchanged number. The casts compare
  // exactly what the assignment would store in the float8/int columns.
  await dbOf(env).exec(`
    UPDATE entities e
    SET affect_valence = v.val, affect_arousal = v.ar, affect_n = v.n
    FROM (VALUES ${values.join(", ")}) AS v(id, val, ar, n)
    WHERE e.id = v.id
      AND (e.affect_valence IS DISTINCT FROM v.val::double precision
        OR e.affect_arousal IS DISTINCT FROM v.ar::double precision
        OR e.affect_n IS DISTINCT FROM v.n::integer)
  `);

  return values.length;
}

/**
 * Startle reflex (fast-path amygdala, 2026-07-02). Called at observation
 * WRITE time — not on the cron. A heavy-or-medium observation whose emotion
 * reads strongly negative + high-arousal (fear, panic, betrayal, rage,
 * alarm) lands a row in `startles`; orient surfaces unacknowledged startles
 * on the next wake, prominently, then marks them seen. The slow cortex
 * (daemon tick) can be up to 30 minutes behind — this is the pathway that
 * doesn't wait. Best-effort: never blocks or fails the write.
 */
export async function checkStartle(
  env: Env,
  observationId: number,
  content: string,
  emotion: string | null | undefined,
  weight: string | null | undefined
): Promise<void> {
  try {
    if (!emotion || weight === "light") return;
    const counts: Record<string, number> = {};
    for (const t of emotionKeys(emotion)) counts[t] = (counts[t] || 0) + 1;
    // The mind's own words count here too: a word it taught the lexicon as
    // frightening should startle. Only read when there is an emotion to score.
    const mind = await loadMindLexicon(env);
    const affect = computeCoreAffect(counts, 1, mind); // single-write gate, not the mood gate
    if (!affect) return;
    if (!(affect.valence <= -0.45 && affect.arousal >= 0.55)) return;

    await dbOf(env).exec(`
      INSERT INTO startles (observation_id, content, valence, arousal)
      VALUES ($1, $2, $3, $4)
    `, [observationId, content.slice(0, 300), affect.valence, affect.arousal]);
    console.log(`Startle: obs ${observationId} (valence ${affect.valence}, arousal ${affect.arousal})`);
  } catch (err: unknown) {
    /* startle is never allowed to break a write — but it fails honestly */
    if (!warnedStartleInsert) {
      warnedStartleInsert = true;
      console.error(
        `Startle: INSERT failed for obs ${observationId} — startle fast-path is not recording: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

/**
 * Human phrase for how an entity sits, used by bond_enter / read_entity. It is
 * chosen from the eight bands textureOf names (affect.ts textureBandOf), so a
 * reading has one vocabulary.
 */
// worded: Simon, 26 Oct 2026 (how an entity sits, for the eight bands)
const SIT_PHRASES: Record<TextureBand, string> = {
  bright: "sits bright in me",
  warm: "sits warm in me",
  mildPositive: "sits settled in me",
  charged: "sits charged in me",
  quiet: "sits quiet in me",
  mildNegative: "sits uneasy in me",
  heavy: "sits heavy in me",
  raw: "sits raw in me",
};

export function somaticPhrase(valence: number | null, arousal: number | null): string | null {
  if (valence === null || valence === undefined || arousal === null || arousal === undefined) return null;
  return SIT_PHRASES[textureBandOf(valence, arousal)];
}
