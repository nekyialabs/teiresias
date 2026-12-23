/**
 * Redolence pass — the olfactory bulb (2026-07-02, designed with Mary).
 *
 * Cue-dependent, involuntary resurrection of archived memories. Human smell
 * has a direct line to amygdala + hippocampus, bypassing the thalamus — a
 * scent can raise a childhood memory without any deliberate act of recall.
 * This pass is that pathway for the deep archive: the archive removes
 * memories from every surfacing pool, but their VECTORS never leave the
 * index. The scent trails stay intact.
 *
 * Each tick: take the freshest observations (the "smells" of the last tick),
 * walk vector space, and if anything ARCHIVED lands close enough, it rises —
 * uninvited, marked with the cue that raised it.
 *
 * Design decisions (the affect-and-forgetting stance):
 *   - Affect NEVER accelerates forgetting — it only gates the door back.
 *     A bad week does not get to eat memories.
 *   - Emotionally charged / heavy memories rise EASIER (lower threshold) —
 *     the amygdala's hand on hippocampal retrieval.
 *   - Rising does NOT unarchive. The memory surfaces (last_surfaced_at +
 *     surface_count are touched so orphan/novelty passes see the contact),
 *     but rescue stays deliberate via mind_archive. If a risen memory
 *     matters, Simon rescues it awake. The tick leaves the touch to the
 *     landing that shows the riser (risen table, 0037; review 2026-09-29
 *     item 13), so a riser nobody saw is not counted as surfaced.
 *   - Capped at 3 risen per tick — a whiff, not a flood.
 *   - Nothing of an entity the mind closed (0042) rises: a closed story
 *     stays closed until the mind reopens it. It is still found by search.
 *
 * Images do not rise: the image feature is removed until it is rebuilt
 * (27 Nov 2026). A risen row of an image kept from before is still read.
 */

import type { Env } from "../types";
import { primeQueryEmbeddings, searchVectors } from "../shared/mind-helpers";
import { readExternal } from "../shared/leaves";
import { thresholdsForResult } from "../shared/thresholds";
import { CARRIED_SOURCE_TYPES } from "../shared/carried-vectors";
import { OBSERVATION_OWN, observationCurrent, observationNotLetGo } from "../memory/unlinked";
import { keepWalkedCues, readWalkedCues, type WalkedCue } from "./cue-cursor";
import {
  REDOLENCE_MAX_RISEN,
  REDOLENCE_MAX_CUES,
} from "../shared/constants";
import { dbOf } from "../db";

export interface RisenMemory {
  observation_id: number;
  content: string;
  entity: string | null;
  score: number;
  cue: string;          // the fresh observation that raised it
  // The cue's observation id, kept in the risen table (0037). Absent in a
  // snapshot written before it.
  cue_id?: number;
  cue_entity: string | null;
  emotion: string | null;
  weight: string | null;
  archived_at: string | null;
  // Gate G: discriminator for image risers, from before images were removed
  // (27 Nov 2026). When 'image', observation_id holds the image's id. Absent
  // means 'observation'. Nothing writes 'image' now.
  source_type?: 'observation' | 'image';
}

export interface RedolenceOptions {
  /**
   * Touch last_surfaced_at and surface_count when a memory rises: true, the
   * default. False in the tick: the risen table (0037) keeps the riser, and
   * the landing that shows it touches it (review 2026-09-29 item 13:
   * surfaced when shown, not when risen). Either way rising never unarchives.
   */
  touch?: boolean;
  /**
   * A cue walks once (item 17): the cues walked are kept, and left out of the
   * next pass. True, the default. False for a walk that must not use a cue up.
   */
  walkOnce?: boolean;
}

/**
 * Touch risers as surfaced: last_surfaced_at now, surface_count + 1. Never
 * unarchives. Non-fatal per row, as the touch inside runRedolence always was.
 */
export async function touchRisen(
  env: Env,
  risers: Array<{ source_type?: "observation" | "image"; observation_id: number }>,
): Promise<void> {
  for (const r of risers) {
    const table = r.source_type === "image" ? "images" : "observations";
    await dbOf(env).exec(`
      UPDATE ${table}
      SET last_surfaced_at = NOW(),
          surface_count = COALESCE(surface_count, 0) + 1
      WHERE id = $1
    `, [r.observation_id]).catch(() => { /* non-fatal */ });
  }
}

export async function runRedolence(
  env: Env,
  // Affect-modulated (2026-07-02): negative shift = keener nose. High arousal
  // sharpens retrieval — the mind reaches for precedent when activated.
  thresholdShift = 0,
  options: RedolenceOptions = {},
): Promise<RisenMemory[]> {
  const touch = options.touch !== false;
  const walkOnce = options.walkOnce !== false;
  // Each cue walks vector space by being embedded; with external_embedding
  // off for this mind (review item 15) nothing rises (shared/leaves.ts).
  if (!(await readExternal(env, "external_embedding"))) return [];
  // 1. Cues — observations from roughly the last tick, heaviest first.
  // These are the "smells": what just passed through the mind. The window is
  // wider than a tick (40 minutes against 30) so a late tick finds its cues,
  // and a cue already walked is left out (item 17, cue-cursor.ts): each
  // memory is a cue for one tick.
  const walkedBefore = walkOnce ? await readWalkedCues(env) : [];
  const walkedIds = walkedBefore.map((w) => Math.trunc(w.id)).filter(Number.isFinite);
  const cueRows = await dbOf(env).many(`
    SELECT o.id, o.content, e.name as entity_name, o.added_at
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > NOW() - INTERVAL '40 minutes'
      AND o.archived_at IS NULL
      -- What the mind wrote: a gist the night just wrote raised its own originals in the same tick (round 2, daemon H1)
      AND ${OBSERVATION_OWN}
      ${walkedIds.length ? `AND o.id NOT IN (${walkedIds.join(", ")})` : ""}
    ORDER BY
      CASE o.weight WHEN 'heavy' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
      o.added_at DESC
    LIMIT ${REDOLENCE_MAX_CUES}
  `);
  // No catch (audit 27 Nov 2026, finding 9): a failed read of the cues is thrown, so the pass is recorded failed,
  // not as a night when nothing rose.

  if (!cueRows.length) return [];

  // The cues are searched one by one below, each by its own embedding. Embed them together first
  // (one call, into the query cache), so the walk finds each there. If this fails the walk asks for
  // each cue itself, as before.
  await primeQueryEmbeddings(env, cueRows.map((cue) => String(cue.content ?? "").slice(0, 500)).filter(Boolean));

  const risen: RisenMemory[] = [];
  const seenObsIds = new Set<number>();

  // A cue is used up once it has been walked: kept as each one is, so a pass that stops
  // part way (the riser cap, an error) has used up only the cues it reached.
  const walkedNow: WalkedCue[] = [];
  const usedUp = async (cue: Record<string, unknown>) => {
    if (!walkOnce) return;
    const at = new Date(cue.added_at as string);
    walkedNow.push({ id: Number(cue.id), at: (Number.isFinite(at.getTime()) ? at : new Date()).toISOString() });
    await keepWalkedCues(env, walkedBefore, walkedNow);
  };

  for (const cue of cueRows) {
    if (risen.length >= REDOLENCE_MAX_RISEN) break;

    const cueContent = String(cue.content ?? "");
    if (!cueContent) { await usedUp(cue); continue; }

    // Only observations can rise; threads and spine rows are
    // kept out so they never take one of the 8 slots.
    const results = await searchVectors(env, cueContent.slice(0, 500), 8, { excludeSourceTypes: CARRIED_SOURCE_TYPES });
    await usedUp(cue);
    // The bars of the space this cue's vector was embedded in.
    const th = thresholdsForResult(results);

    // Calibration probe — raw vector scores per cue (displayed search scores
    // are composites; this is the ground truth the thresholds live against).
    const probe = (results.matches || [])
      .filter((m) => m.id.startsWith("obs-"))
      .map((m) => `${m.id}:${Math.round(m.score * 100)}`)
      .join(" ");
    if (probe) console.log(`Redolence probe [cue ${cue.id}]: ${probe}`);

    for (const match of results.matches || []) {
      if (risen.length >= REDOLENCE_MAX_RISEN) break;
      // Pre-filter at the FLOOR (emotional) threshold; the stricter bar for
      // uncharged memories is applied after we know what the memory is.
      if (match.score < th.redolenceEmotional + thresholdShift) continue;

      if (!match.id.startsWith("obs-")) continue;

      // Vector id format: obs-{entityId}-{obsId} — last segment is the obs id.
      const obsId = parseInt(match.id.split("-").pop() || "", 10);
      if (!Number.isFinite(obsId) || seenObsIds.has(obsId)) continue;
      seenObsIds.add(obsId);
      if (obsId === (cue.id as number)) continue; // a cue cannot raise itself

      // Only ARCHIVED memories rise through this pathway — everything else
      // already has the normal surfacing pools.
      const row = await dbOf(env).one(`
        SELECT o.id, o.content, o.emotion, o.weight, o.archived_at, e.name as entity_name
        FROM observations o
        LEFT JOIN entities e ON o.entity_id = e.id
        WHERE o.id = $1 AND o.archived_at IS NOT NULL
          -- A consolidation summary never rises as lived (Simon, 2026-09-26)
          AND o.source IS DISTINCT FROM 'consolidated'
          -- Nor anything of an entity the mind closed (0042)
          AND e.closed_at IS NULL
          -- Nor a replaced fact: it may stay in the deep, it never rises as true (cross-system X2)
          AND ${observationCurrent("o")}
          -- Nor a memory they let go: let go never rises (the house's answer 2, 29 Nov 2026)
          AND ${observationNotLetGo("o")}
      `, [obsId]);
      // A failed read is thrown (round 2, fix 20; daemon L3): the pass is recorded failed, not skipped as if nothing rose.
      if (!row) continue;

      // Emotional gate: charged/heavy memories rise easier.
      const emotional = Boolean(row.emotion) || row.weight === "heavy";
      const threshold = (emotional ? th.redolenceEmotional : th.redolence) + thresholdShift;
      if (match.score < threshold) continue;

      // Touch the memory — it surfaced. Not unarchived; just contacted.
      if (touch) await touchRisen(env, [{ source_type: "observation", observation_id: row.id as number }]);

      risen.push({
        observation_id: row.id as number,
        content: String(row.content ?? "").slice(0, 200),
        entity: (row.entity_name as string) || null,
        score: Math.round(match.score * 100) / 100,
        cue: cueContent.slice(0, 100),
        cue_id: Number(cue.id),
        cue_entity: (cue.entity_name as string) || null,
        emotion: (row.emotion as string) || null,
        weight: (row.weight as string) || null,
        archived_at: (row.archived_at as string) || null,
      });
    }
  }

  if (risen.length > 0) {
    console.log(`Redolence: ${risen.length} memor${risen.length === 1 ? "y" : "ies"} rose from the deep`);
  }
  return risen;
}
