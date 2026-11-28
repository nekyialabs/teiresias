/**
 * The affect stream through the write layer (0030, phase 3 step 7).
 *
 * Most of affect is written by the database: every feeling-bearing origin
 * row (observations.emotion, journals.emotion, images.emotion,
 * relational_state, inner_entries, self_reads, drive_events) is projected by
 * a trigger through one SQL mapping, affect_origin. What the layer adds, in
 * the same transaction as the origin row:
 *
 *   enrichProjection   what the mapping cannot know: who wrote it, when it
 *                      was felt, the event it belongs to, and a score from
 *                      the lexicon (the mapping leaves scored_by 'none').
 *   insertAffect       a feeling with no legacy home: felt toward no one,
 *                      from episode_record.
 *   logFeelingToward   weather_log: the relational_state row, and its
 *                      projection enriched (written_by, felt_at = now, score).
 *   retractFeelings    weather_log retract: the feeling changed. The row is
 *                      kept and marked; the trigger marks its projection;
 *                      readers stop counting it as current. clear is still a
 *                      delete, and the delete takes the projection with it.
 *
 * The stream never holds a daemon's reading: written_by 'daemon:%' and
 * known_as 'derived' are refused by its CHECKs, and the mapping skips
 * derived origins.
 */

import { loadMindLexicon, scoreWords, type Lexicon } from "../daemon/affect";
import type { Env } from "../types";
import type { WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { takeReceipt } from "./receipts";
import { dbOf, param } from "../db";

/** The origin tables, and which of their rows can map at all (a cheap filter before affect_origin). */
export const AFFECT_ORIGINS: ReadonlyArray<{ table: string; candidates: string }> = [
  { table: "observations", candidates: "emotion IS NOT NULL" },
  { table: "journals", candidates: "emotion IS NOT NULL" },
  { table: "images", candidates: "emotion IS NOT NULL" },
  { table: "relational_state", candidates: "feeling IS NOT NULL" },
  { table: "inner_entries", candidates: "body IS NOT NULL" },
  { table: "self_reads", candidates: "content IS NOT NULL" },
  { table: "drive_events", candidates: "perception IS NOT NULL" },
];

/**
 * The SQL that keeps retracted feelings out of a reader's "current".
 * alias is the relational_state alias in the caller's query, if it has one.
 */
export function currentFeelingSql(_env: Env, alias = ""): string {
  return ` AND ${alias ? `${alias}.` : ""}retracted_at IS NULL`;
}

export type Score = ReturnType<typeof scoreWords>;

/** Score words with the current lexicon (the mind's own words first). Before BEGIN: it reads mind_lexicon. */
export async function scoreFeeling(env: Env, words: string[], mind?: Lexicon): Promise<Score[]> {
  const lexicon = mind ?? (await loadMindLexicon(env));
  return words.map((w) => scoreWords(w, lexicon));
}

export interface Enrichment {
  writtenBy?: string;
  knownAs?: "lived" | "told" | "read" | "inferred" | "unknown";
  feltAt?: Date | null;
  feltPrecision?: string | null;
  eventId?: number | null;
  landingId?: number | null;
  score?: Score;
}

/**
 * Add to the projection of one origin row what the mapping could not know.
 * Only the fields given are set. Returns the affect id, or null when the
 * origin did not project (nothing to enrich).
 */
export async function enrichProjection(
  tx: Tx,
  legacyTable: string,
  legacyId: number,
  e: Enrichment
): Promise<number | null> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ${param(values, value)}`);
  };
  if (e.writtenBy !== undefined) set("written_by", e.writtenBy);
  if (e.knownAs !== undefined) set("known_as", e.knownAs);
  if (e.feltAt !== undefined) {
    set("felt_at", e.feltAt);
    set("felt_precision", e.feltAt ? e.feltPrecision ?? "minute" : null);
  }
  if (e.eventId !== undefined) set("event_id", e.eventId);
  if (e.landingId !== undefined) set("landing_id", e.landingId);
  if (e.score) {
    set("valence", e.score.valence);
    set("arousal", e.score.arousal);
    set("scored_by", e.score.scoredBy);
  }
  if (!sets.length) {
    const row = await tx.one(`SELECT id FROM affect WHERE legacy_table = $1 AND legacy_id = $2`, [legacyTable, legacyId]);
    return row ? Number(row.id) : null;
  }
  const row = await tx.one(
    `UPDATE affect SET ${sets.join(", ")} WHERE legacy_table = ${param(values, legacyTable)} AND legacy_id = ${param(values, legacyId)} RETURNING id`,
    values,
  );
  return row ? Number(row.id) : null;
}

export interface DirectAffect {
  words: string;
  intensity?: string | null;
  organ: string;
  targetEntityId?: number | null;
  feltAt?: Date | null;
  feltPrecision?: string | null;
  eventId?: number | null;
  score?: Score;
  /** false keeps it out of mood (an imported past: arrive-import). Default true. */
  countsForMood?: boolean;
  /** told_by_note: the teller, or what was read. Written only when given. */
  toldByNote?: string | null;
}

/**
 * A feeling with no legacy home, written straight to affect: no
 * legacy_table, counted in mood like any feeling of the mind's own unless
 * countsForMood is false. known_as comes from ctx and must not be 'derived'
 * (the CHECK refuses it).
 */
export async function insertAffect(tx: Tx, ctx: WriteContext, a: DirectAffect): Promise<number> {
  const row = await tx.one(`
    INSERT INTO affect (words, intensity, valence, arousal, scored_by, target_entity_id, organ,
                        felt_at, felt_precision, event_id, known_as, written_by, landing_id,
                        counts_for_mood, told_by_note)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    RETURNING id
  `, [a.words, a.intensity ?? null, a.score?.valence ?? null, a.score?.arousal ?? null, a.score?.scoredBy ?? "none",
    a.targetEntityId ?? null, a.organ, a.feltAt ?? null, a.feltAt ? a.feltPrecision ?? "minute" : null,
    a.eventId ?? null, ctx.knownAs, ctx.actor, ctx.landingId,
    a.countsForMood ?? true, a.toldByNote ?? null]);
  return Number(row!.id);
}

export interface FeelingTowardResult {
  id: number;
  affectId: number | null;
}

/**
 * weather_log's record: one relational_state row, as it has always been
 * written, and its projection enriched in the same transaction. The verb is
 * present tense, so felt_at is when it was logged.
 */
export async function logFeelingToward(
  env: Env,
  ctx: WriteContext,
  input: { person: string; feeling: string; intensity: string }
): Promise<FeelingTowardResult> {
  const [score] = await scoreFeeling(env, [input.feeling]);
  return withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried weather_log is not logged twice.
    await takeReceipt(tx);
    const row = await tx.one(`INSERT INTO relational_state (person, feeling, intensity) VALUES ($1, $2, $3) RETURNING id, timestamp`, [input.person, input.feeling, input.intensity]);
    const id = Number(row!.id);
    const at = row!.timestamp instanceof Date ? row!.timestamp : new Date(String(row!.timestamp));
    const affectId = await enrichProjection(tx, "relational_state", id, {
      writtenBy: ctx.actor, knownAs: ctx.knownAs === "derived" ? "unknown" : ctx.knownAs,
      feltAt: at, feltPrecision: "minute", landingId: ctx.landingId, score: score ?? undefined,
    });
    return { id, affectId };
  });
}

/**
 * weather_log retract: the feeling changed, it was not wrong. Marks the
 * current (not yet retracted) rows toward person (by link, name where there
 * is none: the predicate feel_toward reads with), or just #id, with the time
 * and an optional note; one statement, and the projection trigger marks the
 * affect rows in it. Returns the ids retracted (empty when there was none).
 */
export async function retractFeelings(
  env: Env,
  input: { person: string; id?: number; note?: string | null }
): Promise<number[]> {
  const byId = input.id !== undefined;
  const rows = await dbOf(env).many(`
    UPDATE relational_state SET retracted_at = NOW(), retraction_note = $1
    WHERE (entity_id = (SELECT person_entity_id($2)) OR (entity_id IS NULL AND person = $3))
      AND retracted_at IS NULL${byId ? " AND id = $4" : ""}
    RETURNING id
  `, [input.note ?? null, input.person, input.person, ...(byId ? [input.id] : [])]);
  return rows.map((r) => Number(r.id)).sort((a, b) => a - b);
}
