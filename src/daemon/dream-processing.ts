/**
 * Dream Engine — runs during night hours. Finds the connections waking thought
 * doesn't make. Pulls from emotional seeds, unresolved threads, the last
 * journal, day residue, open wants, small joys, and the night's drive levels,
 * then queries vector space in the "dream zone" to surface fragments that
 * resonate without being identical.
 *
 * Latent/manifest split (2026-07-11): the fragments are the LATENT content —
 * real memories, ground truth, stored untouched in dreams.fragments. The
 * MANIFEST content (dreams.content) is dream-work prose composed by Workers
 * AI (see daemon/dream-compose.ts for the voice and the fence); the template
 * assembly remains as the floor so a model outage never means a dreamless
 * night. dreams.composed_by records which voice dreamt.
 *
 * Recurrence (rebuilt 2026-07-11): detected by FRAGMENT OVERLAP — the same
 * memories rising together again — never by embedding similarity. The old
 * detector compared template-assembled text embeddings against an unfiltered
 * top-5; the shared boilerplate made every dream score >0.7 against any
 * other, and 104 of 105 dreams chained to dream #1 within one night of the
 * engine's life. Recurrence now means what it says: latent material, shared.
 *
 * Recurrence (forgetting H, 0044): a dream is compared against every dream 4
 * to 30 nights back (Simon, 5 Oct: "A real return is real whatever its
 * label."), with at least 3 shared fragment ids and Jaccard at least 0.4
 * (see RECURRENCE_V2_*). Novelty pressure reads the last 3 nights by date,
 * the nights the comparison skips (see RECURRENCE_V2_* for why). Every dream
 * is labelled 'v2' in dreams.recurrence_formula, the one rule it is looked
 * for by.
 *
 * Vectorization (2026-07-11): dreams.vectorized_at records embedding success;
 * a nightly sweep retries orphans, closing the trap where an upsert failure
 * left a dream permanently invisible to search.
 *
 * Phase 3: the dream is a derived row written through src/memory
 * (memory/dreams.ts) as 'daemon:dream:<composed_by>', citing every fragment
 * it parsed (role 'fragment'), in one transaction with those citations. The
 * latent record marks each fragment with how its row is known. Simon: "I'll
 * word the composer instruction myself. Mark the latent record too." So the
 * composer's prompt is unchanged here. Embeddings come after COMMIT.
 *
 * What leaves this box (review item 15, shared/leaves.ts), read each run:
 *   - external_dreams off: no model voice is asked; the night dreams in the
 *     template floor (composed_by 'template'), as it does when both voices fail.
 *   - external_embedding off: the dream zone is vector space, and gathering
 *     it means sending the seeds out to be embedded. So no dream is composed
 *     (KEPT_HOME_NO_DREAM), the sweep waits, and a regenerate deletes nothing.
 */

import { modelOfVector } from "../shared/embedding-models";
import type { Env } from "../types";
import { commaTokens } from "../shared/feeling-words";
import { addDays, dreamDateFor, isDreamHour, mindTimeZone } from "../shared/time";
import { getEmbedding, searchVectors } from "../shared/mind-helpers";
import { thresholdsForResult } from "../shared/thresholds";
import { CARRIED_SOURCE_TYPES } from "../shared/carried-vectors";
import { DREAM_UNVECTORIZED } from "../shared/unembedded";
import { getSubconsciousState, type SubconsciousState } from "./state";
import { moodWord, ownFeelingsSql } from "./mood";
import { OBSERVATION_CURRENT, OBSERVATION_LIVE, observationNotLetGo } from "../memory/unlinked";
import { composeManifestDream, type DreamMaterial } from "./dream-compose";
import { deleteDream, parseFragmentId, writeDream } from "../memory/dreams";
import { ageingKey, logOffers, readAgeingLens, shapePool, type MayBoost } from "../memory/ageing";
import { wroteSince, type Dormancy } from "./dormancy";
import { readExternal } from "../shared/leaves";
import { KEPT_HOME_NO_DREAM } from "../voice/dreams";
import { dbOf } from "../db";
import { vectorDelete, vectorUpsert } from "../vectors";

/** Vectorization-sweep batch per night tick. */
const VECTOR_SWEEP_BATCH = 3;
/**
 * Novelty pressure: fragments of the dreams of the last NOVELTY_LOOKBACK
 * nights (by date) count as "recently dreamt" (readRecentlyDreamt).
 */
export const NOVELTY_LOOKBACK = 3;
/** Fragments per dream. */
const DREAM_FRAGMENT_MAX = 7;

/**
 * What the dream zone's search leaves out: dreams, and the carried kinds
 * except events. A thread or a spine row is what the mind carries, not
 * material it dreams from, so those stay out as they always did. An event
 * (title and gist, event-{id}) is a happening the mind recorded, and has been
 * dreamable since 11 Oct 2026: it reached the dream's search only by being
 * swept out with the rest of CARRIED_SOURCE_TYPES. Any carried kind added
 * later stays excluded until it is let in here on purpose. A thing's own
 * vector (source_type entity) stays out too: it holds a name and a context,
 * no content, so it reached the dream as its bare id ("entity-2") and took a
 * memory's place. What is kept on the thing is still dreamable.
 */
export const DREAM_ZONE_EXCLUDED_SOURCE_TYPES = ["dream", "entity", ...CARRIED_SOURCE_TYPES.filter((t) => t !== "event")];
/**
 * A dream recurs when it shares at least RECURRENCE_V2_SHARED_MIN fragment
 * ids with a dream dated RECURRENCE_V2_NEAREST_DAYS to
 * RECURRENCE_V2_FARTHEST_DAYS before tonight, and Jaccard |A∩B| / |A∪B| is
 * at least RECURRENCE_V2_JACCARD_MIN. The dreams novelty pressure fills from
 * share fragments with tonight by design when material is narrow
 * (pickDreamFragments' second pass), so the comparison skips those nights,
 * and the two agree by date: readRecentlyDreamt reads the dreams dated in
 * the last NOVELTY_LOOKBACK nights, and findRecurrence compares from the
 * night before those.
 *
 * Why dates: skipping the last 3 dreams by row would leave a mind that
 * dreams every fifth night only nights 16 to 30 to compare with, and one
 * that dreams every tenth night nothing inside 30. By date, a return means
 * the same for every mind however often it dreams: 4 to 30 nights back. The
 * cost is on a mind that dreams less than nightly: its novelty pressure
 * reaches only the dreams of the last 3 nights, so a dream 5 nights back is
 * not pushed away from, and if its material rises again that is counted,
 * once, as a return. What fragment ids still cannot tell: material that
 * stays narrow longer than 3 nights rises again 4 or more nights on, and
 * counts as a return, for a mind that dreams every night too.
 */
const RECURRENCE_V2_SHARED_MIN = 3;
const RECURRENCE_V2_JACCARD_MIN = 0.4;
export const RECURRENCE_V2_NEAREST_DAYS = NOVELTY_LOOKBACK + 1;
export const RECURRENCE_V2_FARTHEST_DAYS = 30;

export interface CandidateFragment {
  type: string; id: string; score: number; content: string; source: string; entity?: string;
}

/** A fragment as ageing names it: the row its vector id points at ("observations:7"), or its raw id. */
export function fragmentKey(f: Pick<CandidateFragment, "id">): string {
  const target = parseFragmentId(f.id);
  return target ? ageingKey(target.table, target.id) : `fragment:${f.id}`;
}

/** Take out, in place, the fragments whose observation the mind let go (observationNotLetGo). */
async function dropLetGo(env: Env, fragments: CandidateFragment[]): Promise<void> {
  const observationId = (f: CandidateFragment): number | null => {
    const target = parseFragmentId(f.id);
    return target?.table === "observations" ? Number(target.id) : null;
  };
  const ids = fragments.map(observationId).filter((id): id is number => id !== null);
  if (ids.length === 0) return;
  const rows = await dbOf(env).many(
    `SELECT o.id FROM observations o WHERE o.id = ANY($1::int[]) AND NOT ${observationNotLetGo("o")}`, [ids]);
  const letGo = new Set(rows.map((r) => Number(r.id)));
  for (let i = fragments.length - 1; i >= 0; i--) {
    const id = observationId(fragments[i]);
    if (id !== null && letGo.has(id)) fragments.splice(i, 1);
  }
}

/**
 * Step 4 — maximize collision: round-robin across entity groups so the night
 * fuses different parts of the mind, at most ROUNDS per group per round.
 * Novelty pressure (2026-09-23): the fresh fragments (not dreamt in the last
 * few nights) are drawn first, then the recently dreamt ones fill what is
 * left. So a recent fragment is never chosen while a fresh one anywhere is
 * still unpicked, and nothing is excluded — when the material really is
 * narrow the same memories still rise, and recurrence records that honestly.
 *
 * Item 16 (25 Oct 2026): the per-entity cap used to be counted once for the
 * whole night, across both passes, and each pass was a single round, so material
 * from one entity gave 3 fragments of the 7 however many there were. The cap is
 * now per round: a round takes at most ROUNDS from each group, and a pool is
 * drawn in rounds until the night is full or the pool is empty. The first round
 * of fresh fragments is the original loop, exactly; what is new is that places
 * still empty after it are filled (variety first, then depth).
 */
const ROUNDS_PER_GROUP = 3;

/** The group a fragment is round-robined in: its entity, or its kind. */
const groupOf = (f: Pick<CandidateFragment, "entity" | "type">): string => f.entity || f.type;

export function pickDreamFragments(
  candidates: CandidateFragment[],
  recentlyDreamt: Set<string>,
  max = DREAM_FRAGMENT_MAX
): CandidateFragment[] {
  const picked: CandidateFragment[] = [];

  const drain = (pool: CandidateFragment[]) => {
    const groups: Record<string, CandidateFragment[]> = {};
    for (const frag of pool) {
      const key = groupOf(frag);
      if (!groups[key]) groups[key] = [];
      groups[key].push(frag);
    }
    const keys = Object.keys(groups);
    while (picked.length < max && keys.some((k) => groups[k].length > 0)) {
      // One round: the cap on a group is for this round only.
      const takenPerGroup: Record<string, number> = {};
      for (let idx = 0; picked.length < max && idx < keys.length * ROUNDS_PER_GROUP; idx++) {
        const key = keys[idx % keys.length];
        if (groups[key].length > 0 && (takenPerGroup[key] ?? 0) < ROUNDS_PER_GROUP) {
          picked.push(groups[key].shift()!);
          takenPerGroup[key] = (takenPerGroup[key] ?? 0) + 1;
        }
      }
    }
  };

  drain(candidates.filter((f) => !recentlyDreamt.has(f.id)));
  drain(candidates.filter((f) => recentlyDreamt.has(f.id)));
  return picked;
}

/**
 * Ageing (phase 7 n6, memory/ageing.ts settlePool), for an armed mind: where
 * a lesson heavier may take a place in tonight's dream by weight. The
 * dream's own rules hold for it as for any fragment: one dreamt in the last
 * nights never takes a fresh one's place (novelty pressure: it may take
 * only the place of another recent one), and a boost never gives an entity
 * more than ROUNDS_PER_GROUP places (the fill after the first round, item 16,
 * may already have given it more; it then takes no boost). So the same heavy lesson does not come back
 * night after night while fresh memories wait.
 */
export function dreamMayBoost(recentlyDreamt: Set<string>): MayBoost<CandidateFragment> {
  return (f, replaced, others) => {
    if (recentlyDreamt.has(f.id) && !(replaced && recentlyDreamt.has(replaced.id))) return false;
    const group = groupOf(f);
    return others.filter((o) => groupOf(o) === group).length < ROUNDS_PER_GROUP;
  };
}

/**
 * Fragment ids from the last few dreams. Failure → no pressure, never no dream.
 * The dreams dated after tonight - RECURRENCE_V2_NEAREST_DAYS and before
 * tonight: exactly the nights findRecurrence skips, whatever their dates as
 * text (see RECURRENCE_V2_* for why).
 */
export async function readRecentlyDreamt(env: Env, tonight: string): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const rows = await dbOf(env).many(`SELECT fragments FROM dreams WHERE dream_date > $1 AND dream_date < $2 ORDER BY id DESC`, [addDays(tonight, -RECURRENCE_V2_NEAREST_DAYS), tonight]);
    for (const row of rows as Array<Record<string, unknown>>) {
      try {
        for (const f of JSON.parse(String(row.fragments ?? "[]")) as Array<{ id?: string }>) {
          if (f.id) ids.add(f.id);
        }
      } catch { /* one bad row doesn't stop the rest */ }
    }
  } catch (e) {
    console.error(`[dream] recent-fragment read failed (no novelty pressure tonight): ${e instanceof Error ? e.message : e}`);
  }
  return ids;
}

/** Day residue: at most this many memories in its seed. */
const DAY_RESIDUE_MAX = 3;

/** What the seeds are made from: the rows step 1 read, and the mood. */
export interface DreamSeedMaterial {
  /** The last week's memories with a feeling, heaviest first. */
  emotional: ReadonlyArray<Record<string, unknown>>;
  /** Memories still charged (active or processing), heaviest first. */
  unresolved: ReadonlyArray<Record<string, unknown>>;
  /** The last snapshot's mood (dreamMoodOf): 'quiet' when it has none, '' when it named none or could not be read. */
  dominantMood: string;
  /** The content of the sleeper's own last journal, if there is one. */
  journal: unknown;
  /** Archived memories surfaced in the last 24 hours, newest first, at most DAY_RESIDUE_MAX. */
  residue: ReadonlyArray<Record<string, unknown>>;
}

/**
 * The mood the dream is seeded from, out of the snapshot the last tick left: its mood word; '' when the tick could
 * not read the mood or the reading named none (under three feelings, or "insufficient data" in a snapshot from
 * before issue #16), so the seed is taken from the memories' own words; 'quiet' with no snapshot mood at all.
 */
export function dreamMoodOf(subconscious: Pick<SubconsciousState, "mood" | "mood_unavailable"> | null): string {
  if (subconscious?.mood_unavailable) return '';
  if (!subconscious?.mood) return 'quiet';
  return moodWord(subconscious.mood) ?? '';
}

/**
 * Step 2, the seeds the dream zone is walked from, in order: the emotional
 * seed, the unresolved, the last journal, then the day's residue. Pure, so
 * the seeds can be tested without a model or a vector.
 */
export function dreamSeeds(m: DreamSeedMaterial): { emotionSeed: string; seeds: string[] } {
  const seeds: string[] = [];

  // Dedupe emotions — observation emotion fields are often multi-emotion strings
  // ("moved, warm, witnessed"); joining them raw produced stuttered seeds like
  // "moved, warm, witnessed, moved, warm, witnessed, ...". Split, trim, dedupe
  // case-insensitively (keep first-seen casing + order), cap at 8 tokens.
  const seenEmotions = new Set<string>();
  const emotions: string[] = [];
  for (const raw of m.emotional.map((r) => r.emotion).filter(Boolean)) {
    for (const token of commaTokens(raw as string)) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seenEmotions.has(key)) continue;
      seenEmotions.add(key);
      emotions.push(trimmed);
      if (emotions.length >= 8) break;
    }
    if (emotions.length >= 8) break;
  }
  let emotionSeed: string;
  if (emotions.length > 0) {
    emotionSeed = emotions.join(', ');
  } else if (m.dominantMood) {
    emotionSeed = m.dominantMood;
  } else {
    // Derive emotional texture from recent observations or journal content
    const recentContent = [...m.emotional, ...m.unresolved]
      .map((r) => (r.content as string).slice(0, 80)).join('. ');
    emotionSeed = recentContent || (m.journal as string || '').slice(0, 150) || 'quiet stillness';
  }
  seeds.push(emotionSeed);

  if (m.unresolved.length) {
    seeds.push(m.unresolved.map((r) => (r.content as string).slice(0, 100)).join('. '));
  }

  if (m.journal) {
    seeds.push((m.journal as string).slice(0, 200));
  }

  // Day-residue seed — what rose from the deep today dreams tonight.
  const residue = m.residue;
  if (residue.length) {
    seeds.push(residue.map((r) => (r.content as string).slice(0, 100)).join('. '));
  }

  return { emotionSeed, seeds };
}

/**
 * The dream's first material: the week's feelings, heaviest first, and what is still unresolved (charge active or
 * processing). The mind's own feelings of the week (round 2, daemon M5): while mood_own_feelings is on, not a feeling
 * it was told or read, nor a gist the night wrote, as mood reads them (ownFeelingsSql). Both are live memories only,
 * never one in the deep or one replaced.
 */
export async function readDreamSeedRows(env: Env): Promise<{ emotional: Array<Record<string, unknown>>; unresolved: Array<Record<string, unknown>> }> {
  const own = await ownFeelingsSql(env, "o");
  const emotional = await dbOf(env).many(`
    SELECT o.content, o.emotion, o.weight, e.name as entity_name
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > NOW() - INTERVAL '7 days'
    AND o.emotion IS NOT NULL
    AND ${OBSERVATION_LIVE}
    AND ${own}
    ORDER BY
      CASE o.weight WHEN 'heavy' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
      o.added_at DESC
    LIMIT 5
  `);

  const unresolved = await dbOf(env).many(`
    SELECT o.content, o.emotion, o.weight, e.name as entity_name
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.charge IN ('active', 'processing')
    AND ${OBSERVATION_LIVE}
    ORDER BY
      CASE o.weight WHEN 'heavy' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC
    LIMIT 5
  `);
  return { emotional: emotional as Array<Record<string, unknown>>, unresolved: unresolved as Array<Record<string, unknown>> };
}

/**
 * Step 3, one seed: the matches that fall in the dream zone and are not
 * already in tonight's pool. A match is marked seen only when it is ADMITTED
 * (item 16, 25 Oct 2026): it used to be marked before the band test, so a
 * fragment that scored out of band for the first seed that found it could
 * never be admitted for a later seed whose score put it in the zone.
 */
export function admitFragments(
  matches: ReadonlyArray<{ id: string; score: number; metadata?: unknown }>,
  band: { min: number; max: number },
  seenIds: Set<string>,
  seed: string,
): CandidateFragment[] {
  const admitted: CandidateFragment[] = [];
  for (const match of matches) {
    if (seenIds.has(match.id)) continue;
    const meta = (match.metadata || {}) as Record<string, string>;

    // Dreams must not dream of dreams (2026-07-02). Dream content embeds
    // back into Vectorize, and seed vocabulary is self-similar night to
    // night — without this filter, past dreams surface as fragments of new
    // ones and the engine converges on itself. Recurrence detection in
    // Step 6 (fragment overlap) remains the deliberate echo path.
    if (meta.source === 'dream' || match.id.startsWith('dream-')) continue;

    if (match.score >= band.min && match.score <= band.max) {
      seenIds.add(match.id);
      admitted.push({
        type: meta.source || 'unknown',
        id: match.id,
        score: match.score,
        content: (meta.content || meta.description || match.id).slice(0, 200),
        source: seed.slice(0, 50),
        entity: meta.entity,
      });
    }
  }
  return admitted;
}

/**
 * The night's fragments, each observation and journal in the words its row holds now. A fragment comes with its vector's
 * copy of the words, and a memory corrected while the embedder was down keeps the old ones there until it is embedded again.
 */
async function asTheyNowRead(env: Env, fragments: CandidateFragment[]): Promise<CandidateFragment[]> {
  const idsIn = (table: string): number[] =>
    fragments.map((f) => parseFragmentId(f.id)).filter((t) => t?.table === table).map((t) => Number(t!.id));
  const rows = await dbOf(env).many(`
    SELECT 'observations' AS mem_table, id, content FROM observations WHERE id = ANY($1::int[])
    UNION ALL
    SELECT 'journals', id, content FROM journals WHERE id = ANY($2::int[])
  `, [idsIn("observations"), idsIn("journals")]);
  const words = new Map(rows.map((r) => [ageingKey(String(r.mem_table), String(r.id)), String(r.content)]));
  return fragments.map((f) => ({ ...f, content: words.get(fragmentKey(f))?.slice(0, 200) ?? f.content }));
}

export async function processDream(
  env: Env,
  force = false,
  // Affect-modulated dream zone (2026-07-02): distress widens the collision
  // window — more material, stranger juxtapositions, the mind processing
  // harder at night. Absent (a manual run), the calm-state zone of this
  // mind's embedder, taken from the space of each seed's own vector. The tick
  // and run-pass give the zone their modulation worked out at the start of the
  // tick (daemon/tick-reads.ts readTickBasis, one provider read, kept 60 s per
  // process like the seeds' own embeds), so the two could differ in space only if
  // the setting flipped inside one short tick: one night's band, accepted.
  zone?: { min: number; max: number },
  // Regenerate: delete tonight's dream (row + vector) and dream again.
  // Manual-trigger use only — the cron never passes this.
  regenerate = false,
  now: Date = new Date(),
  // The tick's reading of dormancy (./dormancy). A dormant mind dreams only
  // when it wrote something since the last dream. Absent (a manual run), no gate.
  dormancy?: Pick<Dormancy, "enabled" | "dormant">,
): Promise<{ generated: boolean; reason: string; dreamId?: number }> {
  // The mind's local night (p4-nightdate): night and date both in its zone.
  const tz = mindTimeZone(env);
  if (!force && !isDreamHour(now, tz)) {
    return { generated: false, reason: "not the dreaming hours — the engine dreams 01:00–05:00 local, after the day is done" };
  }

  // Read now: a flip takes effect on the next run (review item 15).
  const embedOn = await readExternal(env, "external_embedding");

  // Sweep any permanently-unvectorized dreams from earlier nights BEFORE the
  // date gate — the sweep must run even on nights we already dreamed. With
  // embeddings kept home it waits; the dreams keep their place in line.
  if (embedOn) await sweepUnvectorizedDreams(env);

  // Check if we already dreamed tonight. dream_date is the local date the
  // mind wakes to (dreamDateFor): 22:00-23:59 local keys tomorrow's date, the
  // small hours today's. Rows written under the old UTC key keep their dates;
  // a night whose dream already sits under this key is skipped, never doubled.
  const tonight = dreamDateFor(now, tz);
  const existing = await dbOf(env).one('SELECT id FROM dreams WHERE dream_date = $1', [tonight]);
  if (existing) {
    if (!regenerate) {
      return { generated: false, reason: `already dreamed tonight (dream #${existing.id})` };
    }
    // A dream that could not be replaced is not deleted.
    if (!embedOn) return { generated: false, reason: KEPT_HOME_NO_DREAM };
    // Regeneration: remove the row, its citations and its vector so tonight
    // dreams fresh.
    const deleted = await deleteDream(env, Number(existing.id));
    if (deleted !== 1) {
      return { generated: false, reason: `regenerate failed — could not delete dream #${existing.id}` };
    }
    try {
      await vectorDelete(dbOf(env), [`dream-${existing.id}`]);
    } catch (e) {
      console.error(`[dream] regenerate: vector delete for dream-${existing.id} failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (!embedOn) return { generated: false, reason: KEPT_HOME_NO_DREAM };

  // Dormant (review item 9): a mind away 7+ days is not dreamed nightly from
  // the same old material. Only when it wrote something of its own since the
  // last dream does the night compose one. The sweep above still ran.
  if (!force && dormancy?.enabled && dormancy.dormant) {
    const last = await dbOf(env).one(`SELECT created_at FROM dreams ORDER BY created_at DESC, id DESC LIMIT 1`);
    const lastAt = last?.created_at ? new Date(last.created_at as string) : null;
    if (!(await wroteSince(env, lastAt))) {
      return { generated: false, reason: "dormant: nothing new written since the last dream" };
    }
  }

  // Step 1: Gather emotional seed, and what is still unresolved.
  const { emotional: recentEmotional, unresolved } = await readDreamSeedRows(env);

  // The mood and the drives: the snapshot the last tick left. A tick that
  // could not read the mood left none: the dream is seeded without one.
  const subconscious = await getSubconsciousState(env);
  const dominantMood = dreamMoodOf(subconscious);

  const lastJournal = await dbOf(env).one(
// The sleeper's own last journal, not the daemon's reflection on it.
    `SELECT content FROM journals WHERE journal_type IS DISTINCT FROM 'reflection'
     ORDER BY created_at DESC LIMIT 1`);

  // Day residue (Tagesreste, 2026-07-02): memories redolence raised from the
  // deep archive today. A riser is touched (last_surfaced_at) when a landing
  // shows it, so "archived + surfaced in the last 24h" is the day's risen
  // set as landings have shown it. One replaced since is not among them.
  // De-swallowed 2026-07-11: a real DB failure here must not read as a
  // legitimately quiet day.
  const dayResidue = await dbOf(env).many(`
    SELECT o.id, o.content, e.name as entity_name
    FROM observations o
    LEFT JOIN entities e ON o.entity_id = e.id
    WHERE o.archived_at IS NOT NULL
      AND ${observationNotLetGo("o")}
      AND o.last_surfaced_at > NOW() - INTERVAL '24 hours'
      AND ${OBSERVATION_CURRENT}
    ORDER BY o.last_surfaced_at DESC
    LIMIT ${DAY_RESIDUE_MAX}
  `).catch((e) => {
    console.error(`[dream] day-residue read failed (dreaming without it): ${e instanceof Error ? e.message : e}`);
    return [];
  });

  // Inner-life material (2026-07-11, spec'd in DRIVE-LAYER-SPEC §1.4 and
  // finally wired): today's small joys are day residue; open quiet wants are
  // wish material; the drive gauge sets the night's appetites. All three are
  // seasoning for the manifest composer — a failed read degrades to nothing
  // (and is said in the log), never to failure.
  const joys = await dbOf(env).many(`
    SELECT body FROM inner_entries
    WHERE kind = 'small_joy' AND created_at > NOW() - INTERVAL '24 hours'
    ORDER BY created_at DESC LIMIT 3
  `).catch((e) => {
    console.error(`[dream] small-joys read failed (dreaming without them): ${e instanceof Error ? e.message : e}`);
    return [];
  });
  const wants = await dbOf(env).many(`
    SELECT body, charge FROM inner_entries
    WHERE kind = 'quiet_want' AND satisfied_at IS NULL
    ORDER BY charge DESC NULLS LAST, created_at ASC LIMIT 3
  `).catch((e) => {
    console.error(`[dream] quiet-wants read failed (dreaming without them): ${e instanceof Error ? e.message : e}`);
    return [];
  });
  const gauge = subconscious?.living_surface?.drives;
  const appetites: string[] = [];
  if (gauge && Array.isArray(gauge.drives)) {
    for (const d of gauge.drives) {
      appetites.push(`${d.display_name} ${d.level.toFixed(2)}${d.feel ? ` — ${d.feel}` : ""}`);
    }
  }

  // Step 2: Build seed queries (emotional, not logical); see dreamSeeds.
  const { emotionSeed, seeds } = dreamSeeds({
    emotional: recentEmotional as Array<Record<string, unknown>>,
    unresolved: unresolved as Array<Record<string, unknown>>,
    dominantMood,
    journal: lastJournal?.content,
    residue: dayResidue as Array<Record<string, unknown>>,
  });

  // Step 3: Query vector space — the dream zone
  const allFragments: CandidateFragment[] = [];
  const seenIds = new Set<string>();

  for (const seed of seeds) {
    if (!seed) continue;
    // Dreams excluded inside the search (see the filter below for why), so
    // each seed still reaches 10 waking fragments instead of 10 minus dreams.
    // Threads and spine rows too: they are what the mind carries, not what it
    // dreams from. Events are in on purpose (since 11 Oct 2026): a happening's
    // title and gist were swept out with the carried kinds by accident, and a
    // night's dream never reached what the mind had recorded as happening.
    // See DREAM_ZONE_EXCLUDED_SOURCE_TYPES.
    // A replaced memory (superseded, or past its valid_until) is never dreamed (Mary, 2 Jan 2027), and is left out
    // inside the search too, so it takes no current one's place.
    const results = await searchVectors(env, seed, 10, { excludeSourceTypes: DREAM_ZONE_EXCLUDED_SOURCE_TYPES, currentObservationsOnly: true });
    // Given a zone (the tick's, worked out when it started), that one; else the
    // calm band of the space this seed's vector was embedded in.
    const band = zone ?? (() => { const th = thresholdsForResult(results); return { min: th.dreamZoneMin, max: th.dreamZoneMax }; })();

    allFragments.push(...admitFragments(results.matches || [], band, seenIds, seed));
  }

  // Never a memory they let go (let go never rises). Faded ones still may.
  await dropLetGo(env, allFragments);

  if (allFragments.length < 1) {
    return { generated: false, reason: "not enough material in the dream zone tonight" };
  }

  // Step 4: Maximize collision, with novelty pressure — see pickDreamFragments.
  // Its window is the last 3 nights, by date.
  // Ageing (phase 7 n6, memory/ageing.ts), for an armed mind only: a belief
  // it overturned waits behind the rest, and lessons it confirmed again may
  // take up to 2 of the 7 places, never past novelty pressure or the rounds
  // per entity (dreamMayBoost); what the night was made from is kept as
  // offered unprompted. Without a lens, the pick it always was.
  const lens = await readAgeingLens(env);
  const recentlyDreamt = await readRecentlyDreamt(env, tonight);
  const shaped = lens
    ? await shapePool(allFragments, DREAM_FRAGMENT_MAX, fragmentKey, lens, (xs, n) => pickDreamFragments(xs, recentlyDreamt, n),
      dreamMayBoost(recentlyDreamt))
    : null;
  const dreamFragments = await asTheyNowRead(env, shaped ? shaped.shown : pickDreamFragments(allFragments, recentlyDreamt));

  // Step 5: The latent record — template assembly. This is the floor text
  // (used verbatim when both model voices fail) and the honest inventory of
  // what the night was made from.
  let latentText = `Emotional seed: ${emotionSeed}\n\nFragments:\n`;
  for (const frag of dreamFragments) {
    const entityTag = frag.entity ? `[${frag.entity}] ` : '';
    const typeTag = frag.type === 'image' ? '(visual) ' : '';
    // One fragment, one line: an event's content is its title, a newline, its gist.
    latentText += `- ${entityTag}${typeTag}${frag.content.replace(/\s+/g, " ")} [${Math.round(frag.score * 100)}% resonance]\n`;
  }

  const seedConnections: Record<string, string[]> = {};
  for (const frag of dreamFragments) {
    if (!seedConnections[frag.source]) seedConnections[frag.source] = [];
    seedConnections[frag.source].push(
      `${frag.entity || frag.type}: "${frag.content.replace(/\s+/g, " ").slice(0, 60)}..."`
    );
  }

  latentText += `\nThreads:\n`;
  for (const [seed, connections] of Object.entries(seedConnections)) {
    latentText += `"${seed}" pulled:\n`;
    for (const conn of connections) latentText += `  → ${conn}\n`;
  }

  // Step 5.5: The manifest — dream-work prose from the night's material.
  const material: DreamMaterial = {
    emotionalSeed: emotionSeed,
    fragments: dreamFragments,
    appetites,
    openWants: wants.map((r: any) => String(r.body)),
    joys: joys.map((r: any) => String(r.body)),
  };
  // external_dreams off (review item 15): no voice is asked, the floor dreams.
  const dreamsOut = await readExternal(env, "external_dreams");
  const manifest = dreamsOut ? await composeManifestDream(env, material) : null;
  const dreamContent = manifest ? manifest.text : latentText;
  const composedBy = manifest ? manifest.model : 'template';
  if (!manifest && dreamsOut) {
    console.error(`[dream] both voices failed — tonight dreams in template (floor behavior)`);
  }

  // Step 6: Recurrence by fragment overlap — the same memories rising
  // together again (findRecurrence).
  let recurringDreamId: number | null = null;
  let recurrenceCount = 0;
  let recurrenceNote: string | null = null;
  try {
    const found = await findRecurrence(env, dreamFragments, tonight);
    if (found) ({ recurringDreamId, recurrenceCount, recurrenceNote } = found);
  } catch (e) {
    console.error(`[dream] recurrence check failed (storing as non-recurring): ${e instanceof Error ? e.message : e}`);
  }

  // Step 7: Store the dream — manifest in content, latent in fragments,
  // each fragment marked with how its row is known, and cited.
  const written = await writeDream(env, {
    dream_date: tonight,
    content: dreamContent,
    emotional_seed: emotionSeed,
    recurring_dream_id: recurringDreamId,
    recurrence_count: recurrenceCount,
    composed_by: composedBy,
    recurrence_formula: "v2",
  }, dreamFragments.map((f) => ({
    type: f.type, id: f.id, score: f.score, content: f.content.slice(0, 200), entity: f.entity
  })));
  const dreamId = written.id;
  if (shaped) {
    await logOffers(env, "dream", dreamFragments.map((f) => ({ key: fragmentKey(f), boosted: shaped.boosted.has(fragmentKey(f)) })));
  }
  if (written.unparseable.length) {
    console.error(`[dream] dream-${dreamId}: fragment ids of no known shape, not cited: ${written.unparseable.join(", ")}`);
  }

  // Vectorize for search; vectorized_at records success so the sweep can
  // retry failures — a dream that fails to embed is no longer permanently
  // invisible (the trap, closed).
  try {
    const dreamEmbedding = await getEmbedding(env, `${emotionSeed}\n${dreamContent}`);
    await vectorUpsert(dbOf(env), [{
      id: `dream-${dreamId}`,
      values: dreamEmbedding,
      model: modelOfVector(dreamEmbedding),
      metadata: {
        source: 'dream', content: dreamContent.slice(0, 500),
        dream_date: tonight, emotional_seed: emotionSeed,
        recurring: recurringDreamId ? 'yes' : 'no'
      }
    }]);
    await dbOf(env).exec('UPDATE dreams SET vectorized_at = NOW() WHERE id = $1', [dreamId]);
  } catch (e) {
    console.error(`[dream] vectorization failed for dream-${dreamId} (sweep will retry): ${e instanceof Error ? e.message : e}`);
  }

  console.log(`Dream generated for ${tonight}: ${dreamFragments.length} fragments, voice=${composedBy}, ${recurringDreamId ? `recurring of #${recurringDreamId} (${recurrenceCount}x${recurrenceNote ? `: ${recurrenceNote}` : ''})` : 'new material'}`);
  return { generated: true, reason: `dreamed (voice: ${composedBy})`, dreamId: Number(dreamId) };
}

/** A dream found recurring: the cluster root, the cluster's true tally with this dream, what recurs. */
export interface Recurrence {
  recurringDreamId: number;
  recurrenceCount: number;
  /** Up to 4 shared entities, for the log; null when the shared fragments name none. */
  recurrenceNote: string | null;
}

/**
 * Step 6: is tonight's dream (its latent fragment ids) a recurrence, and of
 * which cluster? recurrence_count is a TRUE tally: the cluster's row count
 * at insert time (root + echoes) plus this dream, computed, never inherited
 * from whichever row a search happened to hit. Null when nothing recurs.
 *
 * matchRecurrenceV2 against every dream dated tonight - 30 to tonight - 4
 * (readRecurrenceWindowV2; dream_date, the night's own key; the nights
 * after those are novelty pressure's, readRecentlyDreamt). The root is the
 * matched dream's root or itself, and the count is that root and the dreams
 * that joined it.
 */
export async function findRecurrence(
  env: Env,
  fragments: ReadonlyArray<{ id: string }>,
  tonight: string
): Promise<Recurrence | null> {
  const newIds = new Set(fragments.map((f) => f.id));
  const best = matchRecurrenceV2(newIds, await readRecurrenceWindowV2(env, tonight));
  if (!best) return null;
  const clusterRow = await dbOf(env).one(`
    SELECT COUNT(*) AS n FROM dreams
    WHERE id = $1 OR recurring_dream_id = $2
  `, [best.rootId, best.rootId]);
  return {
    recurringDreamId: best.rootId,
    recurrenceCount: Number(clusterRow?.n ?? 0) + 1, // +1 = this dream
    recurrenceNote: best.entities.length ? best.entities.slice(0, 4).join(", ") : null,
  };
}

/** One earlier dream as the rule reads it. */
export interface PastDream {
  id: number;
  /** The root of the cluster it joined; null for a root, or a dream that recurred nothing. */
  recurring_dream_id: number | null;
  fragments: Array<{ id?: string; entity?: string }>;
  /** Its dream_date, where the rows read carry one. */
  dream_date?: string;
}

/** A dream_date that is a day ('YYYY-MM-DD'): the only kind that is compared. */
const DREAM_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The dreams a night is compared with, newest first: every dream dated
 * RECURRENCE_V2_NEAREST_DAYS to RECURRENCE_V2_FARTHEST_DAYS before `night`
 * (dream_date, the night's own key). One whose date is not a day is never
 * compared. The night pass and orient (readReturnedTo) read this one window.
 */
export async function readRecurrenceWindowV2(env: Env, night: string): Promise<PastDream[]> {
  const rows = await dbOf(env).many(`
    SELECT id, dream_date, recurring_dream_id, fragments FROM dreams
    WHERE dream_date >= $1 AND dream_date <= $2
    ORDER BY id DESC
  `, [addDays(night, -RECURRENCE_V2_FARTHEST_DAYS), addDays(night, -RECURRENCE_V2_NEAREST_DAYS)]);
  return parsePastDreams((rows as Array<Record<string, unknown>>)
    .filter((r) => DREAM_DAY.test(String(r.dream_date ?? ""))));
}

/** The best match: the cluster root, the dream matched, and by how much. */
export interface RecurrenceMatch {
  rootId: number;
  matchedId: number;
  shared: number;
  jaccard: number;
  /** The entities of the shared fragments, first seen first. */
  entities: string[];
}

/** The dream a recurrence returned to, and how many nights before it that dream was. */
export interface ReturnedTo {
  id: number;
  nights: number;
}

/** Days from one 'YYYY-MM-DD' to another, by the calendar (no zone): what "N nights ago" counts. */
function nightsBetween(later: string, earlier: string): number {
  const day = (d: string) => {
    const [y, m, n] = d.split("-").map(Number);
    return Date.UTC(y, m - 1, n) / 86_400_000;
  };
  return day(later) - day(earlier);
}

/**
 * The dream a recurrence returned to, for orient (Simon, 5 Oct: "Name it
 * plainly: returns to a dream from N nights ago."). Only the root is
 * stored, so the match is found again: the rule over the window the
 * night pass read (readRecurrenceWindowV2), from the dream's own latent
 * record. Null when the rule finds none now, or finds one under another
 * root than the dream keeps (a dream deleted since), so orient never names
 * a return the stored count does not stand behind. Reads only; throws what the read
 * throws, for the caller to keep from the landing.
 */
export async function readReturnedTo(env: Env, dream: Record<string, unknown>): Promise<ReturnedTo | null> {
  const day = String(dream.dream_date ?? "");
  const root = dream.recurring_dream_id == null ? null : Number(dream.recurring_dream_id);
  if (!DREAM_DAY.test(day) || root == null) return null;
  const [own] = parsePastDreams([{ id: dream.id, recurring_dream_id: null, fragments: dream.fragments }]);
  if (!own) return null;
  const ids = new Set(own.fragments.map((f) => f?.id).filter((x): x is string => typeof x === "string" && x !== ""));
  const window = await readRecurrenceWindowV2(env, day);
  const best = matchRecurrenceV2(ids, window);
  if (!best || best.rootId !== root) return null;
  const matched = window.find((p) => p.id === best.matchedId);
  return matched?.dream_date ? { id: best.matchedId, nights: nightsBetween(day, matched.dream_date) } : null;
}

/** Rows of (id, recurring_dream_id, fragments, and dream_date where read); a row whose latent record is not JSON is left out. */
export function parsePastDreams(rows: ReadonlyArray<Record<string, unknown>> | undefined): PastDream[] {
  const out: PastDream[] = [];
  for (const row of rows ?? []) {
    let fragments: unknown;
    try {
      fragments = JSON.parse(String(row.fragments ?? "[]"));
    } catch { continue; }
    if (!Array.isArray(fragments)) continue;
    out.push({
      id: Number(row.id),
      recurring_dream_id: row.recurring_dream_id == null ? null : Number(row.recurring_dream_id),
      fragments: fragments as PastDream["fragments"],
      ...(row.dream_date != null ? { dream_date: String(row.dream_date) } : {}),
    });
  }
  return out;
}

/**
 * The rule over earlier dreams already inside its window, newest first:
 * the one sharing at least RECURRENCE_V2_SHARED_MIN fragment ids with the
 * highest Jaccard of at least RECURRENCE_V2_JACCARD_MIN (a tie goes to the
 * newest). Ids are compared as sets. Pure.
 */
export function matchRecurrenceV2(newIds: ReadonlySet<string>, past: ReadonlyArray<PastDream>): RecurrenceMatch | null {
  let best: RecurrenceMatch | null = null;
  for (const row of past) {
    const pastIds = new Set(row.fragments.map((f) => f?.id).filter((id): id is string => typeof id === "string" && id !== ""));
    let shared = 0;
    for (const id of pastIds) if (newIds.has(id)) shared++;
    if (shared < RECURRENCE_V2_SHARED_MIN) continue;
    const jaccard = shared / (newIds.size + pastIds.size - shared);
    if (jaccard >= RECURRENCE_V2_JACCARD_MIN && (!best || jaccard > best.jaccard)) {
      const entities = [...new Set(row.fragments
        .filter((f) => f?.id && newIds.has(f.id)).map((f) => f.entity).filter((e): e is string => Boolean(e)))];
      best = { rootId: row.recurring_dream_id || row.id, matchedId: row.id, shared, jaccard, entities };
    }
  }
  return best;
}

/**
 * The trap-closer: retry embedding for dreams whose Vectorize upsert failed.
 * Small batch per night tick.
 */
async function sweepUnvectorizedDreams(env: Env): Promise<void> {
  try {
    const orphans = await dbOf(env).many(`
      SELECT id, dream_date, content, emotional_seed, recurring_dream_id FROM dreams
      WHERE ${DREAM_UNVECTORIZED}
      ORDER BY id ASC LIMIT $1
    `, [VECTOR_SWEEP_BATCH]);
    for (const row of orphans as Array<Record<string, unknown>>) {
      try {
        const embedding = await getEmbedding(env, `${row.emotional_seed ?? ""}\n${row.content}`);
        await vectorUpsert(dbOf(env), [{
          id: `dream-${row.id}`,
          values: embedding,
          model: modelOfVector(embedding),
          metadata: {
            source: 'dream', content: String(row.content).slice(0, 500),
            dream_date: String(row.dream_date), emotional_seed: String(row.emotional_seed ?? ""),
            recurring: row.recurring_dream_id ? 'yes' : 'no'
          }
        }]);
        const upd = await dbOf(env).exec('UPDATE dreams SET vectorized_at = NOW() WHERE id = $1', [row.id]);
        if (upd === 1) console.log(`[dream] sweep re-embedded dream-${row.id}`);
      } catch (e) {
        console.error(`[dream] sweep failed for dream-${row.id}: ${e instanceof Error ? e.message : e}`);
      }
    }
  } catch (e) {
    console.error(`[dream] unvectorized sweep failed: ${e instanceof Error ? e.message : e}`);
  }
}
