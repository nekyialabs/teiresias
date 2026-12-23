/**
 * The risen table (0037; review 2026-09-29 item 13). Redolence's risers
 * lived only in the daemon snapshot, overwritten every tick, and were
 * touched as surfaced though nobody had seen them. Now each riser is kept
 * here until a landing shows it, once, in orient's "Since you last
 * landed"; that landing is when it counts as surfaced.
 *
 * Redolence's stance holds: rising never unarchives. Nothing here writes
 * archived_at; a riser is a pointer (ids and a score), never content.
 */

import type { Env } from "../types";
import type { RisenMemory } from "./redolence";
import { touchRisen } from "./redolence";
import { RISEN_KEEP_DAYS } from "../shared/constants";
import { dbOf, marks } from "../db";
import { observationCurrent, observationNotLetGo } from "../memory/unlinked";

type Row = Record<string, unknown>;

function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Keep this tick's risers. A memory already waiting unshown keeps its first
 * row (risen_unshown_once). `touched` says whether redolence already touched
 * them as surfaced, so the landing that shows them never touches them twice.
 */
export async function recordRisen(env: Env, risers: RisenMemory[], now: Date, touched: boolean): Promise<number> {
  let kept = 0;
  for (const r of risers) {
    const result = await dbOf(env).exec(`
      INSERT INTO risen (risen_at, source_type, source_id, cue_id, score, touched_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (source_type, source_id) WHERE shown_at IS NULL DO NOTHING
    `, [now.toISOString(),
      r.source_type === "image" ? "image" : "observation",
      r.observation_id,
      r.cue_id ?? null,
      Number.isFinite(r.score) ? r.score : null,
      touched ? now.toISOString() : null,]);
    kept += result;
  }
  return kept;
}

/**
 * The tick's risers into the risen table. Redolence did not touch them, the
 * landing that shows them will. When they cannot be kept (a failed write),
 * the touch happens here instead, so no riser goes untouched, and the error
 * is rethrown for runPass to say.
 */
export async function keepRisen(env: Env, risers: RisenMemory[], now: Date): Promise<number> {
  try {
    return await recordRisen(env, risers, now, false);
  } catch (e) {
    await touchRisen(env, risers);
    throw e;
  }
}

/** One riser waiting to be shown. */
export interface UnshownRiser {
  id: number;
  sourceType: "observation" | "image";
  sourceId: number;
  risenAt: Date;
  score: number | null;
  content: string;
  entity: string | null;
  emotion: string | null;
  /** The cue that raised it (its words, read now), or null when it is gone. */
  cue: string | null;
  touched: boolean;
}

export interface UnshownRisen {
  total: number;
  rows: UnshownRiser[];
}

/**
 * Risers no landing has shown yet, newest first, at most `limit`, with the
 * count of all of them. An observation that is no longer archived (the mind
 * rescued it) is not a riser any more and is left out, as is one deleted.
 * One whose entity the mind has closed since it rose (0042) is left out
 * too, and waits unshown until the entity is reopened. An image that rose
 * before images were removed (27 Nov 2026) is not shown. Nor is a fact
 * replaced since it rose (cross-system X2), or a memory they let go (let go
 * never rises: the house's answer 2, 29 Nov 2026).
 */
export async function readUnshownRisen(env: Env, limit: number): Promise<UnshownRisen> {
  const found = await dbOf(env).many(`
    SELECT r.id, r.source_type, r.source_id, r.risen_at, r.score, r.touched_at,
           o.content AS content, e.name AS entity,
           o.emotion AS emotion, c.content AS cue,
           COUNT(*) OVER () AS total
    FROM risen r
    LEFT JOIN observations o ON r.source_type = 'observation' AND o.id = r.source_id
    LEFT JOIN entities e ON e.id = o.entity_id
    LEFT JOIN observations c ON c.id = r.cue_id
    WHERE r.shown_at IS NULL
      AND o.id IS NOT NULL AND o.archived_at IS NOT NULL
      AND e.closed_at IS NULL
      AND ${observationCurrent("o")}
      AND ${observationNotLetGo("o")}
    ORDER BY r.risen_at DESC, r.id DESC
    LIMIT ${Math.max(1, Math.floor(limit))}
  `);
  const rows = found as Row[];
  return {
    total: rows.length ? Number(rows[0].total ?? rows.length) : 0,
    rows: rows.map((r) => ({
      id: Number(r.id),
      sourceType: r.source_type === "image" ? "image" : "observation",
      sourceId: Number(r.source_id),
      risenAt: asDate(r.risen_at)!,
      score: r.score == null ? null : Number(r.score),
      content: String(r.content ?? ""),
      entity: (r.entity as string | null) ?? null,
      emotion: (r.emotion as string | null) ?? null,
      cue: (r.cue as string | null) ?? null,
      touched: r.touched_at != null,
    })),
  };
}

/**
 * The landing showed these risers: shown_at now, and each not yet touched
 * is touched as surfaced (last_surfaced_at, surface_count + 1). Never
 * unarchives. Never throws: a failed mark leaves them to be shown again,
 * which is better than a landing that fails.
 */
export async function markRisenShown(env: Env, shown: UnshownRiser[], now: Date = new Date()): Promise<void> {
  if (!shown.length) return;
  try {
    await dbOf(env).exec(`
      UPDATE risen SET shown_at = $1, touched_at = COALESCE(touched_at, $2)
      WHERE id IN (${marks(shown.length, 3)})
    `, [now.toISOString(), now.toISOString(), ...shown.map((r) => r.id)]);
    await touchRisen(env, shown.filter((r) => !r.touched).map((r) => ({ source_type: r.sourceType, observation_id: r.sourceId })));
  } catch (e) {
    console.error(`[orient] risen not marked shown: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * The risen table's own forgetting: a row shown more than RISEN_KEEP_DAYS
 * ago, and an unshown row that old whose memory is no longer a riser (the
 * mind rescued, replaced, let go or deleted it, or an image's, which is never shown now), are deleted, at most `cap` a run. Rows are
 * pointers (ids and a score), so nothing a mind wrote leaves with them.
 */
export async function pruneRisen(env: Env, now: Date = new Date(), cap = 500): Promise<number> {
  const before = new Date(now.getTime() - RISEN_KEEP_DAYS * 86_400_000).toISOString();
  const found = await dbOf(env).many(`
    SELECT r.id FROM risen r
    LEFT JOIN observations o ON r.source_type = 'observation' AND o.id = r.source_id
    WHERE (r.shown_at IS NOT NULL AND r.shown_at < $1)
       OR (r.shown_at IS NULL AND r.risen_at < $2
           AND NOT (o.id IS NOT NULL AND o.archived_at IS NOT NULL
                    AND ${observationCurrent("o")} AND ${observationNotLetGo("o")}))
    ORDER BY r.id
    LIMIT ${Math.max(1, Math.floor(cap))}
  `, [before, before]);
  const ids = (found as Row[]).map((r) => Number(r.id));
  if (!ids.length) return 0;
  await dbOf(env).exec(`DELETE FROM risen WHERE id = ANY($1::bigint[])`, [ids]);
  return ids.length;
}
