/**
 * Lessons: what a mind learned, kept with the cue that should bring it back
 * (sleep wave, 0056).
 *
 * A lesson is a sentence the mind keeps about what it learned, with the cue
 * that should bring it back (goal, task kind, what broke), the rows it rests
 * on, and a strength that grows when it helps and shrinks when it is wrong.
 * It is kept by the mind (lesson_keep), by a prediction it resolved with a
 * lesson (src/tools/predict/resolve.ts), or accepted in tend from a night draft
 * (src/memory/lesson-proposals.ts). Status is kept or retired and nothing
 * else (D7): a night draft waits in daemon_proposals, so "search shows only
 * what the mind kept" is true by construction.
 *
 *   keepLesson      the row first (one INSERT); its vector after, best-effort
 *                   (bestEffort, carried-vectors.ts), so a lesson is kept
 *                   without a vector when external_embedding is off or the
 *                   embedder is down, and the daemon backfill makes it up.
 *   recordOutcome   helped (a strong use), wrong (a wrong_count, and with
 *                   `broke` a child lesson beside it), retire (status
 *                   retired, vector withdrawn). One lesson_outcomes row per
 *                   call, and a second ('broke', carrying the child) when a
 *                   break wrote one.
 *   noteLessonsShown  a display is a weak use (D9): shown_count moves, and
 *                   strength with it; uses and last_used_at never do (item 18,
 *                   25 Oct 2026: a lesson that is shown and never used still
 *                   fades).
 *
 * Strength (D9, DRAFT numbers): stored
 *   strength = max(0, ln(1 + uses + 0.2 * min(shown_count, 10)) - 0.35 * wrong_count)
 * (LESSON_WRONG_WEIGHT; it was 0.7 until item 18, 25 Oct 2026)
 * recomputed on each event; read-time effectiveStrength takes days since last
 * use (helped; or creation) / 180 off it, floored at 0. A display is not a use.
 *
 * A lesson's vector is `lesson-<id>` (source_type 'lesson', a CARRIED kind:
 * out of every search that already excludes carried kinds), embeds cue_text,
 * and holds cue_text as embeddings.content.
 *
 * Row names are the table's own (snake_case, as ThreadRow and EventRow are),
 * so a SELECT * maps straight onto LessonRow through lessonRow().
 */

import type { Env } from "../types";
import { stampSql, type WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { receiptedWrite, takeReceipt } from "./receipts";
import { carryLessonEvidence } from "./links";
import { readMindFlag } from "../shared/mind-settings";
import { bestEffort, lessonVectorId, type CarriedEmbedOutcome } from "../shared/carried-vectors";
import { getEmbedding } from "../shared/mind-helpers";
import type { EmbedFn } from "../shared/observation-vector";
import { modelOfVector } from "../shared/embedding-models";
import { readExternal } from "../shared/leaves";
import {
  LESSON_DECAY_DAYS, LESSON_LIST_LIMIT, LESSON_RANK_FLOOR, LESSON_RANK_UNTRIED, LESSON_RANK_WRONG, LESSON_SHOWN_CAP, LESSON_SHOWN_WEIGHT, LESSON_TEXT_MAX, LESSON_WRONG_WEIGHT,
  LESSON_EVIDENCE_TABLES,
} from "../shared/constants";
import { LESSON_BLANK, LESSON_TOO_LONG, LESSON_MISSING, LESSON_RETIRED } from "../voice/lessons";
import { FRAGMENT_REMOVED } from "../voice/dreams";
import { dbOf, type Q } from "../db";
import { vectorDelete, vectorUpsert } from "../vectors";

/** One thing a lesson rests on: an observation, journal, event or prediction, by row id. */
export type LessonEvidence = { t: "observations" | "journals" | "events" | "predictions"; id: number };

export type LessonStatus = "kept" | "retired";
export type LessonSource = "self" | "tend" | "prediction";

/** A row of `lessons` (0056). Dates are ISO strings, as the other row types read them. */
export interface LessonRow {
  id: number;
  text: string;
  goal: string | null;
  task_kind: string | null;
  failure_mode: string | null;
  /** The expectation that broke. */
  broke: string | null;
  /** What the lesson's vector embeds (lessonCueText). */
  cue_text: string;
  evidence: LessonEvidence[];
  /** Stored strength, recomputed on each event (D9). Read-time decay is effectiveStrength. */
  strength: number;
  /** Strong uses: an outcome said it helped. */
  uses: number;
  /** Weak uses: shown in a search. Never grows `uses`. */
  shown_count: number;
  wrong_count: number;
  last_used_at: string | null;
  status: LessonStatus;
  parent_lesson_id: number | null;
  source: LessonSource;
  prediction_id: number | null;
  known_as: "inferred" | "derived";
  written_by: string;
  confirmed_by: string | null;
  retired_at: string | null;
  retired_note: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Input a caller can fix: a blank or over-long text, no such lesson, a lesson
 * already retired. The tool handlers say message to the mind; nothing was
 * written when one is thrown.
 */
export class LessonInputError extends Error {}

/** A text field as kept: trimmed, and null when it is not a string or is blank. The one trim for a lesson's fields, from a tool, a model's answer or a proposal's detail. */
export const cleanField = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? null : s;
};

/**
 * The text a lesson's vector embeds, built from its cue fields and its text:
 * goal, task kind, failure mode, what broke, then the lesson, a line each,
 * blank ones left out. It is also embeddings.content, which the backfill
 * compares to the row to tell a stale vector.
 */
export function lessonCueText(i: {
  goal?: string | null;
  taskKind?: string | null;
  failureMode?: string | null;
  broke?: string | null;
  text: string;
}): string {
  return [i.goal, i.taskKind, i.failureMode, i.broke, i.text].map(cleanField).filter((x): x is string => x !== null).join("\n");
}

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const num = (v: unknown): number | null => (v == null ? null : Number(v));

/** A `lessons` row as the driver returns it (ids are bigint text, dates are Dates) as a LessonRow. */
export function lessonRow(r: Record<string, unknown>): LessonRow {
  const evidence = typeof r.evidence === "string" ? JSON.parse(r.evidence) : r.evidence;
  return {
    id: Number(r.id),
    text: String(r.text),
    goal: (r.goal as string | null) ?? null,
    task_kind: (r.task_kind as string | null) ?? null,
    failure_mode: (r.failure_mode as string | null) ?? null,
    broke: (r.broke as string | null) ?? null,
    cue_text: String(r.cue_text),
    evidence: Array.isArray(evidence) ? (evidence as LessonEvidence[]) : [],
    strength: Number(r.strength),
    uses: Number(r.uses),
    shown_count: Number(r.shown_count),
    wrong_count: Number(r.wrong_count),
    last_used_at: iso(r.last_used_at),
    status: r.status as LessonStatus,
    parent_lesson_id: num(r.parent_lesson_id),
    source: r.source as LessonSource,
    prediction_id: num(r.prediction_id),
    known_as: r.known_as as "inferred" | "derived",
    written_by: String(r.written_by),
    confirmed_by: (r.confirmed_by as string | null) ?? null,
    retired_at: iso(r.retired_at),
    retired_note: (r.retired_note as string | null) ?? null,
    created_at: iso(r.created_at)!,
    updated_at: iso(r.updated_at)!,
  };
}

/** D9: stored strength from the counters. Also what the SQL below computes. */
export function lessonStrength(c: { uses: number; shown_count: number; wrong_count: number }): number {
  const raw = Math.log(1 + c.uses + LESSON_SHOWN_WEIGHT * Math.min(c.shown_count, LESSON_SHOWN_CAP)) - LESSON_WRONG_WEIGHT * c.wrong_count;
  return Math.max(0, raw);
}

/** strength minus days since last use (or creation) / 180, floored at 0. */
export function effectiveStrength(row: LessonRow, now: Date): number {
  const since = new Date(row.last_used_at ?? row.created_at).getTime();
  const days = Math.max(0, (now.getTime() - since) / 86400000);
  return Math.max(0, row.strength - days / LESSON_DECAY_DAYS);
}

/**
 * lesson_strength_rank (audit 27 Nov 2026): how much a lesson's record weighs in its rank, a factor from
 * LESSON_RANK_FLOOR to 1 that search multiplies a lesson's closeness by. An untried lesson (no use, no wrong) sits
 * at LESSON_RANK_UNTRIED; its read-time strength (effectiveStrength, so a lesson unused for long fades back down)
 * lifts it toward 1 at a strength of 1 (about two uses); each time it was marked wrong more often than it helped
 * takes LESSON_RANK_WRONG off, never below the floor. A first guess, not tuned: tune from lesson_outcomes.
 *   untried 0.8 · helped twice (strength 1.1) 1.0 · wrong 3 times, never helped 0.5
 */
export function lessonRankFactor(row: LessonRow, now: Date): number {
  const lift = (1 - LESSON_RANK_UNTRIED) * Math.min(1, effectiveStrength(row, now));
  const wrongBeyond = Math.max(0, row.wrong_count - row.uses);
  return Math.max(LESSON_RANK_FLOOR, Math.min(1, LESSON_RANK_UNTRIED + lift - LESSON_RANK_WRONG * wrongBeyond));
}

// ---------------------------------------------------------------------------
// The vector
// ---------------------------------------------------------------------------

/**
 * Embed one kept lesson's cue_text as `lesson-<id>`. The embed takes seconds,
 * so the row is read again before anything is written: if it was retired,
 * deleted or its cue changed meanwhile, nothing is written (the writer that
 * changed it syncs its own vector; the backfill catches the rest). Same shape
 * as embedEventRow (carried-vectors.ts).
 */
export async function embedLessonRow(
  env: Env,
  row: { id: number; cue_text: string },
  embed: EmbedFn = getEmbedding,
): Promise<CarriedEmbedOutcome> {
  const values = await embed(env, row.cue_text);
  const now = await dbOf(env).one(`SELECT cue_text, status, text, goal, task_kind FROM lessons WHERE id = $1`, [row.id]);
  if (!now || now.status !== "kept" || String(now.cue_text) !== row.cue_text) return "changed";
  await vectorUpsert(dbOf(env), [{
    id: lessonVectorId(row.id),
    values,
    model: modelOfVector(values),
    metadata: {
      source: "lesson", lesson_id: Number(row.id), content: row.cue_text,
      text: String(now.text), goal: (now.goal as string | null) ?? null, task_kind: (now.task_kind as string | null) ?? null,
    },
  }]);
  return "written";
}

/** Embed after commit unless the mind keeps embedding home. True when a vector was written. */
async function embedAfterCommit(env: Env, row: LessonRow, embed?: EmbedFn): Promise<boolean> {
  if (!(await readExternal(env, "external_embedding"))) return false;
  let written = false;
  await bestEffort(`Lesson vector for ${row.id}`, async () => {
    written = (await embedLessonRow(env, row, embed)) === "written";
  });
  return written;
}

// ---------------------------------------------------------------------------
// Keeping
// ---------------------------------------------------------------------------

export interface KeepLessonInput {
  text: string;
  goal?: string | null;
  taskKind?: string | null;
  failureMode?: string | null;
  broke?: string | null;
  /** The cue as the writer gives it; otherwise lessonCueText. */
  cue?: string | null;
  evidence?: LessonEvidence[];
  source: LessonSource;
  predictionId?: number | null;
  parentId?: number | null;
  knownAs?: "inferred" | "derived";
  writtenBy?: string;
  confirmedBy?: string | null;
}

type Db = Q;

const selfish = (who: string): boolean => who === "self" || who.startsWith("self:");

/**
 * The one INSERT, on a handle (dbOf(env) or a Tx). Provenance: written_by is the
 * given writer or the context's actor; known_as is the given one, else derived
 * for a daemon writer and inferred for the rest (the 0056 CHECK ties them);
 * confirmed_by is the given one, else the actor when it is the mind (self or
 * self:*), else none. A derived lesson with no evidence is refused by the
 * table's own CHECK.
 */
async function insertLesson(db: Db, ctx: WriteContext, i: KeepLessonInput): Promise<LessonRow> {
  const text = i.text.trim();
  if (!text) throw new LessonInputError(LESSON_BLANK);
  if (text.length > LESSON_TEXT_MAX) throw new LessonInputError(LESSON_TOO_LONG);
  const goal = cleanField(i.goal), taskKind = cleanField(i.taskKind), failureMode = cleanField(i.failureMode), broke = cleanField(i.broke);
  const cue = cleanField(i.cue) ?? lessonCueText({ goal, taskKind, failureMode, broke, text });
  const writtenBy = i.writtenBy ?? ctx.actor;
  const knownAs = i.knownAs ?? (writtenBy.startsWith("daemon:") ? "derived" : "inferred");
  const confirmedBy = i.confirmedBy !== undefined ? i.confirmedBy : selfish(ctx.actor) ? ctx.actor : null;
  // The mind's own lesson carries the model and session with model_stamp on; a daemon's draft never does (stampSql looks at who wrote it).
  const stamp = stampSql(writtenBy, 14);
  const res = await db.one<{ id: number }>(`
    INSERT INTO lessons (text, goal, task_kind, failure_mode, broke, cue_text, evidence, source, prediction_id,
                         parent_lesson_id, known_as, written_by, confirmed_by${stamp.columns})
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13${stamp.marks})
    RETURNING id
  `, [text, goal, taskKind, failureMode, broke, cue, JSON.stringify(i.evidence ?? []), i.source, i.predictionId ?? null,
    i.parentId ?? null, knownAs, writtenBy, confirmedBy, ...stamp.values]);
  await settleByLesson(db, writtenBy, Number(res?.id ?? 0), i.evidence ?? []);
  const row = await db.one(`SELECT * FROM lessons WHERE id = $1`, [Number(res?.id ?? 0)]);
  return lessonRow(row as Record<string, unknown>);
}

/**
 * A lesson the mind wrote that cites a memory the deep pass asked about
 * (fade_question, memory/fade-asks.ts) is the mind's answer to that
 * question: "it taught ...". Settled in the lesson's own transaction, so the
 * lesson and the answer land together or not at all. Only the mind's own
 * writing answers (self, self:tend): a lesson the daemon drafted, even one the
 * mind then accepts as offered, is the daemon's reading and answers nothing.
 * With no open ask this changes no row.
 */
async function settleByLesson(db: Db, writtenBy: string, lessonId: number, evidence: LessonEvidence[]): Promise<void> {
  if (writtenBy !== "self" && writtenBy !== "self:tend") return;
  const ids = [...new Set(evidence.filter((e) => e.t === "observations" && Number.isSafeInteger(e.id) && e.id > 0 && e.id <= 2147483647).map((e) => e.id))];
  if (!ids.length || !lessonId) return;
  await db.exec(`
    UPDATE fade_asks SET outcome = 'lesson', settled_at = NOW(), answered_by = $1, lesson_id = $2
    WHERE outcome IS NULL AND observation_id = ANY($3::int[])
  `, [writtenBy, lessonId, ids]);
}

/**
 * Keep a lesson. The row first; its vector best-effort after commit through
 * bestEffort (carried-vectors.ts), so a lesson is kept without a vector when
 * external_embedding is off and the backfill makes it up. `embedded` says
 * whether the vector was written. Throws LessonInputError for a blank or
 * over-long text; nothing is written then.
 *
 * With `tx` the row is written inside that transaction, with the caller's
 * other writes, and no vector is written: the caller commits, then calls
 * embedKeptLesson with the returned `row` (a vector written before COMMIT
 * could outlive a rollback). `embedded` is false then.
 */
export async function keepLesson(
  env: Env,
  ctx: WriteContext,
  i: KeepLessonInput,
  embed?: EmbedFn,
  tx?: Tx,
): Promise<{ id: number; embedded: boolean; row?: LessonRow }> {
  if (tx) {
    const row = await insertLesson(tx, ctx, i);
    // Links round 3: with the links switch on, its evidence is also said as taught links, in the same transaction (a savepoint, so it
    // cannot take the lesson with it). With the switch off this reads one setting and writes nothing.
    await carryLessonEvidence(tx, evidenceLessonOf(row), row.evidence);
    return { id: row.id, embedded: false, row };
  }
  // With a write receipt in play (memory/receipts.ts) the row is written on a transaction that takes it first; otherwise on dbOf(env), as it was.
  const row = await receiptedWrite(env, (db) => insertLesson(db, ctx, i));
  await carryEvidenceAfter(env, row);
  return { id: row.id, embedded: await embedAfterCommit(env, row, embed) };
}

/** The parts of a lesson row that decide how its evidence is carried into links (memory/links.ts writeEvidenceLinks). */
function evidenceLessonOf(row: LessonRow): { id: number; writtenBy: string; confirmedBy: string | null } {
  return { id: row.id, writtenBy: row.written_by, confirmedBy: row.confirmed_by };
}

/**
 * The evidence of a lesson just kept outside a caller's transaction, said as taught links in one of its own: after the lesson
 * committed, and only with the links switch on. Never throws and never undoes the lesson; a failure is logged and the evidence
 * column (the read cache) still has the citations, so the backfill (scripts/maintenance/link-lesson-evidence.ts) makes it up.
 */
async function carryEvidenceAfter(env: Env, row: LessonRow): Promise<void> {
  if (!row.evidence.length || !(await readMindFlag(env, "links"))) return;
  try {
    await withTx(env, (tx) => carryLessonEvidence(tx, evidenceLessonOf(row), row.evidence));
  } catch (err) {
    console.error(`[lessons] lesson #${row.id}: evidence not carried into links: ${err instanceof Error ? err.message : err}`);
  }
}

/** The vector of a lesson kept inside a transaction, best-effort, after that transaction committed. True when it was written. */
export function embedKeptLesson(env: Env, row: LessonRow, embed?: EmbedFn): Promise<boolean> {
  return embedAfterCommit(env, row, embed);
}

/** Each evidence row that is not there, as `table #id`; empty when all are. */
export async function missingEvidence(env: Env, evidence: LessonEvidence[]): Promise<string[]> {
  const missing: string[] = [];
  for (const e of evidence) {
    // The table name is one of the four above, never the caller's text.
    if (!(LESSON_EVIDENCE_TABLES as readonly string[]).includes(e.t)) { missing.push(`${e.t} #${e.id}`); continue; }
    // ?::bigint: observation and journal ids are int4, and an id past that range is a row that is not there.
    const found = await dbOf(env).one(`SELECT 1 AS present FROM ${e.t} WHERE id = $1::bigint`, [e.id]);
    if (!found) missing.push(`${e.t} #${e.id}`);
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

/**
 * Say how a lesson went. helped is a strong use (uses + 1, last_used_at now);
 * wrong adds to wrong_count and recomputes strength (with `broke`, also writes
 * a child lesson linked by parent_lesson_id, carrying the parent's cue fields,
 * `broke` as its text); retire sets status retired and withdraws the vector.
 * Every call appends a lesson_outcomes row; a break that wrote a child
 * appends a second, 'broke', carrying child_lesson_id. A retired lesson takes
 * no outcome. Throws LessonInputError (nothing written) for a lesson that is
 * not there or is retired, and for a `broke` that is blank or over-long.
 */
export async function recordOutcome(
  env: Env,
  ctx: WriteContext,
  id: number,
  o: { outcome: "helped" | "wrong" | "retire"; note?: string; broke?: string },
  embed?: EmbedFn,
): Promise<{ lesson: LessonRow; child?: LessonRow }> {
  const note = cleanField(o.note);
  const broke = o.outcome === "wrong" ? cleanField(o.broke) : null;
  if (broke && broke.length > LESSON_TEXT_MAX) throw new LessonInputError(LESSON_TOO_LONG);

  const done = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (memory/receipts.ts): a retried helped or wrong is not counted twice.
    await takeReceipt(tx);
    const found = await tx.one(`SELECT * FROM lessons WHERE id = $1 FOR UPDATE`, [id]);
    if (!found) throw new LessonInputError(LESSON_MISSING(id));
    const row = lessonRow(found);
    if (row.status !== "kept") throw new LessonInputError(LESSON_RETIRED(id));

    let child: LessonRow | undefined;
    if (o.outcome === "helped") {
      const uses = row.uses + 1;
      await tx.exec(`UPDATE lessons SET uses = $1, strength = $2, last_used_at = NOW(), updated_at = NOW() WHERE id = $3`, [uses, lessonStrength({ ...row, uses }), id]);
    } else if (o.outcome === "wrong") {
      const wrong = row.wrong_count + 1;
      await tx.exec(`UPDATE lessons SET wrong_count = $1, strength = $2, updated_at = NOW() WHERE id = $3`, [wrong, lessonStrength({ ...row, wrong_count: wrong }), id]);
    } else {
      await tx.exec(`UPDATE lessons SET status = 'retired', retired_at = NOW(), retired_note = $1, updated_at = NOW() WHERE id = $2`, [note, id]);
    }
    await tx.exec(`INSERT INTO lesson_outcomes (lesson_id, outcome, note, by) VALUES ($1, $2, $3, $4)`, [id, o.outcome === "retire" ? "retired" : o.outcome, note, ctx.actor]);

    if (broke) {
      child = await insertLesson(tx, ctx, {
        text: broke, goal: row.goal, taskKind: row.task_kind, failureMode: row.failure_mode, broke,
        source: "self", parentId: id, knownAs: "inferred", writtenBy: ctx.actor,
      });
      await tx.exec(`INSERT INTO lesson_outcomes (lesson_id, outcome, note, by, child_lesson_id) VALUES ($1, 'broke', $2, $3, $4)`, [id, broke, ctx.actor, child.id]);
    }
    const after = await tx.one(`SELECT * FROM lessons WHERE id = $1`, [id]);
    return { lesson: lessonRow(after as Record<string, unknown>), child };
  });

  // After COMMIT, best effort: the retired lesson's vector goes, a child's comes.
  if (o.outcome === "retire") {
    await bestEffort(`Lesson vector withdrawal for ${id}`, () => vectorDelete(dbOf(env), [lessonVectorId(id)]));
  }
  if (done.child) await embedAfterCommit(env, done.child, embed);
  return done.child ? done : { lesson: done.lesson };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Kept lessons by id (retired ones are never returned: search shows only what the mind kept). */
export async function readKeptLessonsByIds(env: Env, ids: number[]): Promise<LessonRow[]> {
  if (!ids.length) return [];
  const rows = await dbOf(env).many(`SELECT * FROM lessons WHERE id = ANY($1::bigint[]) AND status = 'kept' ORDER BY id`, [ids]);
  return rows.map((r) => lessonRow(r as Record<string, unknown>));
}

/** Lessons in strength order (default status kept, default limit 10). */
export async function listLessons(env: Env, o: { status?: LessonStatus; limit?: number } = {}): Promise<LessonRow[]> {
  const limit = Math.max(1, Math.min(100, Math.floor(o.limit ?? LESSON_LIST_LIMIT)));
  // lesson_strength_rank (audit 27 Nov 2026): the order is the read-time strength, faded by days unused as
  // effectiveStrength fades it, so a lesson unused for a year no longer heads the list. Off: the stored strength, as before.
  const order = (await readMindFlag(env, "lesson_strength_rank"))
    ? `GREATEST(0, strength - GREATEST(0, EXTRACT(EPOCH FROM (NOW() - COALESCE(last_used_at, created_at)))) / 86400.0 / ${LESSON_DECAY_DAYS}) DESC, strength DESC`
    : "strength DESC";
  const rows = await dbOf(env).many(`SELECT * FROM lessons WHERE status = $1 ORDER BY ${order}, id DESC LIMIT $2`, [o.status ?? "kept", limit]);
  return rows.map((r) => lessonRow(r as Record<string, unknown>));
}

/**
 * A weak use (D9): bumps shown_count, never uses and never last_used_at.
 * Strength is recomputed with the new shown_count (a display counts 0.2, to
 * 10). Only kept lessons are touched.
 *
 * Item 18 (25 Oct 2026): showing a lesson used to reset its decay clock
 * (last_used_at), so a lesson search kept showing and the mind never used
 * never faded. Only a real use (helped) moves last_used_at now.
 */
export async function noteLessonsShown(env: Env, ids: number[], now: Date = new Date()): Promise<void> {
  if (!ids.length) return;
  // The weights are constants of this file, not input: they are written into the statement.
  await dbOf(env).exec(`
    UPDATE lessons
    SET shown_count = shown_count + 1,
        updated_at = $1::timestamptz,
        strength = GREATEST(0, ln(1 + uses + ${LESSON_SHOWN_WEIGHT} * LEAST(shown_count + 1, ${LESSON_SHOWN_CAP})) - ${LESSON_WRONG_WEIGHT} * wrong_count)
    WHERE id = ANY($2::bigint[]) AND status = 'kept'
  `, [now.toISOString(), ids]);
}

// ---------------------------------------------------------------------------
// Drafting: what the night's voice writes, and what a proposal carries
// (daemon/lesson-proposals.ts asks; memory/lesson-proposals.ts offers and accepts)
// ---------------------------------------------------------------------------

/** The most a goal, task kind, failure mode or broke is kept at, when a model's answer gives it. */
export const LESSON_FIELD_MAX = 200;

/** What a lesson proposal carries (daemon_proposals.detail). */
export interface LessonDetail {
  /** Observation ids, ascending. */
  members: number[];
  text: string;
  goal: string | null;
  task_kind: string | null;
  failure_mode: string | null;
  broke: string | null;
  /** The text model that wrote it. */
  model: string;
}

/** The detail a lesson proposal carries, or null when it is not one that can be read. */
export function lessonDetailOf(detail: unknown): LessonDetail | null {
  let d: unknown = detail;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  const c = d as Partial<LessonDetail> | null;
  if (!c || typeof c !== "object") return null;
  if (!Array.isArray(c.members) || !c.members.length || !c.members.every((m) => Number.isInteger(m))) return null;
  if (typeof c.text !== "string") return null;
  return {
    members: c.members as number[], text: c.text, goal: cleanField(c.goal), task_kind: cleanField(c.task_kind),
    failure_mode: cleanField(c.failure_mode), broke: cleanField(c.broke), model: typeof c.model === "string" ? c.model : "",
  };
}

/** The prompt for one group's lesson. Asks for JSON and nothing else. */
export function lessonPrompt(members: ReadonlyArray<{ content: string }>): string {
  return [
    `You are reading ${members.length} memories that one mind linked together as one thread of experience. At least two of them mark a mistake, a correction, or something that went wrong and was fixed.`,
    "Draft ONE lesson they might teach: what to do, or watch for, next time. Write it as plain advice in the imperative, at most 400 characters, not as a story.",
    'Answer with JSON only, no other words, in this shape: {"text": "...", "goal": "...", "task_kind": "...", "failure_mode": "...", "broke": "..."}',
    "text is the lesson itself. goal is what the work was trying to do. task_kind is the kind of task, in a few words. failure_mode is how it went wrong, in a few words. broke is the expectation that turned out wrong. Leave a field as an empty string if the memories do not say.",
    "",
    "Memories, newest first:",
    ...members.map((m, i) => `${i + 1}. ${m.content}`),
    "",
    "JSON:",
  ].join("\n");
}

/**
 * The model's answer as a lesson, or null when it is not one: no JSON object,
 * a text under 10 or over LESSON_TEXT_MAX characters. The other fields are
 * trimmed, clipped, and null when blank.
 */
export function parseLessonAnswer(raw: string): Pick<LessonDetail, "text" | "goal" | "task_kind" | "failure_mode" | "broke"> | null {
  const open = raw.indexOf("{");
  const close = raw.lastIndexOf("}");
  if (open < 0 || close <= open) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw.slice(open, close + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.text !== "string") return null;
  const text = o.text.trim();
  if (text.length < 10 || text.length > LESSON_TEXT_MAX) return null;
  const field = (v: unknown): string | null => cleanField(cleanField(v)?.slice(0, LESSON_FIELD_MAX));
  return { text, goal: field(o.goal), task_kind: field(o.task_kind), failure_mode: field(o.failure_mode), broke: field(o.broke) };
}

/** When a lesson would come up: the cue fields as the proposal gives them, in a line, or null when it gives none. */
export function offerCue(d: Pick<LessonDetail, "goal" | "task_kind" | "failure_mode" | "broke">): string | null {
  const parts = [d.goal, d.task_kind, d.failure_mode, d.broke].filter((p): p is string => !!p && p !== FRAGMENT_REMOVED);
  return parts.length ? parts.map((p) => p.replace(/\s+/g, " ").replace(/[.\s]+$/, "")).join("; ") : null;
}
