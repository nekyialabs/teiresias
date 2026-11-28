/**
 * Asked what it taught, before it fades (fade_question, 0006; docs/forgetting.md).
 *
 * The idea is mnemos's "softening" (Apache-2.0): when a memory is about to
 * fade, ask what impact it had and keep the answer as a lesson. This is a
 * re-implementation in the house's terms, and the one rule it holds hardest
 * is that the server never writes the answer for the mind.
 *
 * For a mind with the switch on (and lessons on, since "it taught ..." is a
 * lesson), the deep pass (daemon/archive.ts) does not move a candidate the
 * night it finds it. It marks it asked here (askFades), and ritual_tend puts
 * the question to the mind (readOpenFades). Four things can follow:
 *
 *   it taught ...  the mind writes a lesson that cites the memory in its
 *                  evidence (lesson_keep; settled inside the lesson's own
 *                  insert, memory/lessons.ts settleByLesson). The memory then
 *                  fades as planned: the next deep pass moves it without
 *                  waiting, unless the mind keeps it. That answer belongs to
 *                  this one asking only: see "spent" below.
 *   keep it        mind_archive keep. Settled in the same statement as the
 *                  keep (shared/archive-observation.ts). It never fades.
 *   nothing        mind_archive let_go, or tend's archive. It goes to the
 *                  deep now, as the mind's own move; settled in the same
 *                  statement as the move.
 *   silence        after the grace period (FADE_GRACE_DAYS, or the mind's
 *                  fade_grace) the deep pass moves it as it would have, by
 *                  daemon:archive, and settles the ask as silence.
 *
 * An answer is settled with answered_by the mind (self or self:tend; the
 * table refuses anything else). Silence and a memory that stopped being a
 * candidate (lapsed) have no answerer. Nothing here ever writes a lesson, a
 * keep or a let-go: those are the mind's doors, and this module only
 * records, after the fact and in the same statement, that one of them
 * answered an open question.
 *
 * An asking is "spent" (spent_at) once its memory goes to the deep by any
 * door, or stops being a candidate. Only an unspent asking counts, so an
 * answer is never carried to a later fade: a memory rescued and fading again
 * is asked afresh, with its grace period. A lesson answer also stops counting
 * if its lesson is deleted (lesson_id is then NULL), and the memory is asked
 * again rather than moved at once.
 *
 * The pass's steps, in order, each bounded by the same room the move is
 * (daemon/archive.ts):
 *   lapseFades        an unspent ask whose memory is no longer a candidate is
 *                     spent (an open one is settled lapsed).
 *   lockMovableFades  the asks that may move now, locked FOR UPDATE in the
 *                     move's transaction, oldest asked first: out of grace
 *                     with no answer, or taught by a live lesson. The lock
 *                     is why a lesson written as the grace period ends is
 *                     either seen (it moves as taught) or waits for the move
 *                     (it is recorded after silence); the record is true
 *                     either way.
 *   askFades          the candidates with no counting ask are asked.
 */

import type { Env } from "../types";
import { dbOf, type Q } from "../db";

/** The fade_asks outcomes the mind answers with; the table holds answered_by only for these. */
export const FADE_ANSWERS = ["lesson", "keep", "nothing"] as const;

/** SQL: an ask that counts now: open, or a lesson answer whose lesson still exists, and not spent. `f` is the alias. */
export const countingAskSql = (f = "f"): string =>
  `(${f}.spent_at IS NULL AND (${f}.outcome IS NULL OR (${f}.outcome = 'lesson' AND ${f}.lesson_id IS NOT NULL)))`;

/**
 * The asks that may move now, locked for the rest of the transaction `q`
 * runs in, oldest asked first, at most `limit`, as the memory ids to move:
 * an open ask out of grace (`graceCut` is SQL for the moment the grace
 * period ends, on the forgetting clock), or a lesson answer from a lesson
 * that still exists. Only memories among `candidates` (a SELECT of ids,
 * archiveCandidatesSql). The locks are held so that a lesson written as the
 * move is decided waits for it and is recorded after it, never before a
 * silence it did not get. Observations are locked before asks, the order
 * every other path takes (see the body).
 */
export async function lockMovableFades(q: Q, candidates: string, graceCut: string, limit: number): Promise<number[]> {
  if (limit <= 0) return [];
  const movable = `
      f.spent_at IS NULL
      AND ((f.outcome IS NULL AND f.asked_at <= ${graceCut})
        OR (f.outcome = 'lesson' AND f.lesson_id IS NOT NULL))`;
  // Lock order, everywhere: the observations rows first (by id), then the asks. keepObservation and the archive
  // doors update an observation and then its asks in one statement, so they take the locks in that order too, and
  // no two paths can wait on each other. So: pick the ids, lock their observations, then lock the asks and read
  // again what is still movable once both are held.
  const picked = (await q.many(`
    SELECT f.observation_id FROM fade_asks f
    WHERE ${movable} AND f.observation_id IN (SELECT c.id FROM (${candidates}) c)
    ORDER BY f.asked_at, f.id
    LIMIT ${Math.floor(limit)}
  `)) as Array<Record<string, unknown>>;
  const ids = [...new Set(picked.map((r) => Number(r.observation_id)))];
  if (!ids.length) return [];
  await q.many(`SELECT o.id FROM observations o WHERE o.id = ANY($1::int[]) ORDER BY o.id FOR UPDATE`, [ids]);
  const held = (await q.many(`
    SELECT f.observation_id FROM fade_asks f
    WHERE ${movable} AND f.observation_id = ANY($1::int[])
    ORDER BY f.asked_at, f.id
    FOR UPDATE OF f
  `, [ids])) as Array<Record<string, unknown>>;
  return [...new Set(held.map((r) => Number(r.observation_id)))];
}

/** A SELECT of ids for a fixed list of whole memory ids (those lockMovableFades returned), in the order given. */
export function idsSql(ids: readonly number[]): string {
  const safe = ids.filter((id) => Number.isSafeInteger(id) && id > 0);
  return safe.length
    ? `SELECT u.id FROM unnest(ARRAY[${safe.join(", ")}]::int[]) WITH ORDINALITY AS u(id, n) ORDER BY u.n`
    : `SELECT NULL::int AS id WHERE false`;
}

/**
 * Spend every ask that counts whose memory is no longer a candidate: it was
 * touched, kept, rescued, or sent to the deep by some other door. An open
 * one is settled lapsed (nobody answered); a lesson answer is only spent.
 * Returns how many. One statement.
 */
export async function lapseFades(env: Env, candidates: string): Promise<number> {
  return dbOf(env).exec(`
    UPDATE fade_asks
    SET outcome = COALESCE(outcome, 'lapsed'), settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
    WHERE ${countingAskSql("fade_asks")} AND observation_id NOT IN (SELECT c.id FROM (${candidates}) c)
  `);
}

/**
 * Ask about up to `limit` candidates that have no ask that counts, oldest
 * memory first. A memory with a live lesson answer is not asked: it is moved
 * as taught (lockMovableFades). A memory whose earlier ask was spent, or
 * whose lesson was deleted, is asked afresh. Returns how many were asked.
 * One statement; the partial unique index (one open ask per memory) refuses
 * a second ask for the same memory, so two ticks at once ask once.
 */
export async function askFades(env: Env, candidates: string, limit: number): Promise<number> {
  if (limit <= 0) return 0;
  return dbOf(env).exec(`
    INSERT INTO fade_asks (observation_id)
    SELECT c.id FROM (${candidates}) c JOIN observations o ON o.id = c.id
    WHERE NOT EXISTS (SELECT 1 FROM fade_asks f WHERE f.observation_id = c.id AND ${countingAskSql("f")})
    ORDER BY o.added_at, o.id
    LIMIT ${Math.floor(limit)}
    ON CONFLICT DO NOTHING
  `);
}

/** One open question, as ritual_tend shows it. */
export interface OpenFade {
  askId: number;
  observationId: number;
  content: string;
  askedAt: Date;
  entityName: string | null;
}

/**
 * The questions waiting for an answer, oldest asked first, at most `limit`,
 * and how many wait in all. Only a memory the deep pass would still move:
 * `candidates` (archiveCandidatesSql, the pass's own rules) applies, so one
 * the mind has since kept, touched, sat with, or whose entity was closed
 * (Simon's rule: a closed entity's memories are never offered), or that
 * another door moved, is not a question any more, whether or not the night's
 * lapse sweep has run.
 */
export async function readOpenFades(env: Env, limit: number, candidates: string): Promise<{ rows: OpenFade[]; total: number }> {
  const rows = (await dbOf(env).many(`
    SELECT f.id, f.observation_id, f.asked_at, o.content, e.name AS entity_name, COUNT(*) OVER () AS total
    FROM fade_asks f
    JOIN observations o ON o.id = f.observation_id
    LEFT JOIN entities e ON e.id = o.entity_id
    WHERE f.outcome IS NULL AND f.spent_at IS NULL AND o.archived_at IS NULL AND o.kept_at IS NULL
      AND f.observation_id IN (SELECT c.id FROM (${candidates}) c)
    ORDER BY f.asked_at, f.id
    LIMIT ${Math.floor(limit)}
  `)) as Array<Record<string, unknown>>;
  return {
    total: rows.length ? Number(rows[0].total) : 0,
    rows: rows.map((r) => ({
      askId: Number(r.id),
      observationId: Number(r.observation_id),
      content: String(r.content ?? ""),
      askedAt: new Date(r.asked_at as string | Date),
      entityName: (r.entity_name as string | null) ?? null,
    })),
  };
}

/**
 * What the night's deep line says apart: of the memories the deep pass sent
 * to the deep in a window, the ones that went after the mind said what they
 * taught (a lesson cites each), and the ones that went with no answer after
 * the grace period. Counts and ids; words are read where they are shown.
 */
export interface FadeNight {
  taught: Array<{ id: number; lessonId: number | null }>;
  silent: number[];
}

/**
 * Of the memories daemon:archive moved in (since, until], those whose last
 * ask was settled lesson (taught) or silence (no answer), at or before the
 * move. Newest first. Empty for a mind that never had the switch on. Never
 * throws: a failed read is said and reads as no fades, so the deep line
 * stays what it was (as its siblings in night-log.ts degrade).
 */
export async function readFadeNight(env: Env, since: Date, until: Date): Promise<FadeNight> {
  try {
    const rows = (await dbOf(env).many(`
      SELECT d.observation_id, f.outcome, f.lesson_id
      FROM deep_moves d
      JOIN LATERAL (
        SELECT outcome, lesson_id FROM fade_asks
        WHERE observation_id = d.observation_id AND outcome IN ('lesson', 'silence') AND settled_at <= d.at
        ORDER BY settled_at DESC, id DESC LIMIT 1
      ) f ON true
      WHERE d.move = 'to_deep' AND d.by = 'daemon:archive' AND d.at > $1 AND d.at <= $2
      ORDER BY d.at DESC, d.id DESC
    `, [since.toISOString(), until.toISOString()])) as Array<Record<string, unknown>>;
    return {
      taught: rows.filter((r) => r.outcome === "lesson").map((r) => ({ id: Number(r.observation_id), lessonId: r.lesson_id == null ? null : Number(r.lesson_id) })),
      silent: rows.filter((r) => r.outcome === "silence").map((r) => Number(r.observation_id)),
    };
  } catch (e) {
    console.error(`night log: fade answers not read (the deep line is told without them): ${e instanceof Error ? e.message : e}`);
    return { taught: [], silent: [] };
  }
}

/**
 * When an ask's grace period ends, on the forgetting clock the move uses
 * (daemon/dormancy.ts): `graceDays` active days after `askedAt`, stepping over
 * the stretches the mind was dormant, which do not count. `exact` is false
 * when a dormant stretch lay in the way (or one is running now), or when the
 * answer would shift if the mind goes quiet again before then; it is true
 * only when no stretch touched the wait, and the date is then the wall-clock
 * one. Callers say "about" when it is not exact.
 */
export function graceEndsAt(askedAt: Date, graceDays: number, spans: ReadonlyArray<{ from: Date; to: Date }>): { at: Date; exact: boolean } {
  const DAY = 86_400_000;
  let remaining = graceDays * DAY;
  let t = askedAt.getTime();
  let touched = false;
  for (const s of [...spans].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    if (s.to.getTime() <= t) continue;
    const start = Math.max(s.from.getTime(), t);
    if (start - t >= remaining) break;
    remaining -= Math.max(0, start - t);
    t = s.to.getTime();
    touched = true;
  }
  return { at: new Date(t + remaining), exact: !touched };
}
