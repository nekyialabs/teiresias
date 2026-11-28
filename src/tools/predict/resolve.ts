/** predict_resolve: close an open prediction as held, failed or withdrawn, with evidence and, if given, the lesson. setLessonKeeperForTests swaps the lesson writer for a test. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { withSelfChange } from "../../memory/self";
import { keepLesson as realKeepLesson, type LessonEvidence } from "../../memory/lessons";
import { readMindFlag } from "../../shared/mind-settings";
import { LESSON_MAX, EVIDENCE_TABLES } from "../../shared/constants";
import {
  PREDICT_LESSON_KEPT, PREDICT_LESSON_NOT_KEPT, PREDICT_LESSON_WITH_IT, EVIDENCE_KEPT, PREDICT_TOO_LONG, EVIDENCE_WHY,
  EVIDENCE_UNREAD, EVIDENCE_MISSING, LESSON_LEARNED, PREDICT_RESOLVE_NEEDS_ID, PREDICT_NONE, PREDICT_ALREADY_CLOSED,
  PREDICT_RACED, PREDICT_RESOLVE_BAD_STATUS, PREDICT_RESOLVE_DESCRIPTION, PREDICT_RESOLVE_PARAMS,
} from "../../voice/predict";
import { COLUMNS, type PredictionRow, renderRow, clockOf } from "./rows";
import { param } from "../../db";

const TERMINAL_STATUSES = ["held", "failed", "withdrawn"] as const;
type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

// ============================================================
// predict_resolve — close a claim: held / failed / withdrawn.
// ============================================================

let keepLesson: typeof realKeepLesson = realKeepLesson;
/** Swap the lesson writer for a test; returns the way back. */
export function setLessonKeeperForTests(fn: typeof realKeepLesson): () => void {
  const was = keepLesson;
  keepLesson = fn;
  return () => { keepLesson = was; };
}

export async function handlePredictResolve(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = params.id as number | undefined;
  const status = (params.status as string | undefined)?.trim() as TerminalStatus | undefined;
  const resolution = (params.resolution as string | undefined)?.trim();

  if (typeof id !== "number" || !Number.isFinite(id)) return PREDICT_RESOLVE_NEEDS_ID;
  if (!status || !TERMINAL_STATUSES.includes(status)) {
    return PREDICT_RESOLVE_BAD_STATUS(TERMINAL_STATUSES.join(", "), status ?? "undefined");
  }

  // n2: lesson, evidence and change_reason, listed with the verb (src/mcp/surface.ts lessonTools).
  const lesson = typeof params.lesson === "string" && params.lesson.trim() ? params.lesson.trim() : null;
  if (lesson && lesson.length > LESSON_MAX) return PREDICT_TOO_LONG;
  const evidence = readEvidence(params.evidence);
  if (typeof evidence === "string") return EVIDENCE_UNREAD(evidence);
  const ledger = resolveLedgerReason(lesson, params.change_reason);

  // Set inside the transaction below once the claim is closed, for the lesson row after it.
  const closedClaim: { now: { claim: string; status: TerminalStatus } | null } = { now: null };

  // A lesson is kept as a change in the mind (kind learned), as a
  // change_reason is (kind unnamed): the resolution and its ledger row in
  // one transaction. Neither given, this runs on dbOf(env) as it always did.
  const reply = await withSelfChange(env, mcpContext({ knownAs: "lived" }), ledger.reason, async ({ db }) => {
    const existing = (await db.one(`
      SELECT ${COLUMNS}
      FROM predictions WHERE id = $1
    `, [id])) as PredictionRow | null;
    if (!existing) return { reply: PREDICT_NONE(id), change: null };
    if (existing.status !== "open") {
      return { reply: PREDICT_ALREADY_CLOSED(id, existing.status), change: null };
    }
    // ?::bigint: observations and journals ids are int4, and an id past
    // that range is a row that is not there, not an out-of-range error.
    if (evidence && !(await db.one(`SELECT 1 AS present FROM ${evidence.table} WHERE id = $1::bigint`, [evidence.id]))) {
      return { reply: EVIDENCE_MISSING(evidence.table, evidence.id), change: null };
    }

    // Guard via the rows changed — WHERE status='open' loses a concurrent race honestly.
    const binds: unknown[] = [status, resolution ?? null];
    const kept = [...(lesson ? [`, lesson = ${param(binds, lesson)}`] : []), ...(evidence ? [`, evidence_table = ${param(binds, evidence.table)}, evidence_id = ${param(binds, evidence.id)}`] : [])].join("");
    const res = await db.exec(`
      UPDATE predictions
      SET status = $1, resolved_at = NOW(), resolution = $2${kept}
      WHERE id = ${param(binds, id)} AND status = 'open'
    `, binds);

    if (res !== 1) {
      return { reply: PREDICT_RACED(id), change: null };
    }

    const now = new Date();
    const closed: PredictionRow = { ...existing, status, resolution: resolution ?? null, resolved_at: now.toISOString() };
    closedClaim.now = { claim: existing.claim, status };
    return {
      reply: `Resolved — ${renderRow(closed, clockOf(env, now))}${lesson ? `\n${PREDICT_LESSON_WITH_IT(lesson)}` : ""}${evidence ? `\n${EVIDENCE_KEPT(evidence.table, evidence.id)}` : ""}`,
      change: {
        kind: lesson ? "learned" : null, what: `${status}: ${existing.claim}${ledger.learned ? LESSON_LEARNED(ledger.learned) : ""}`,
        organ: "predictions", predictionId: Number(id),
      },
    };
  });
  // Sleep wave D8: the lesson as a lessons row too, when the mind has lessons on. After COMMIT, best effort.
  if (lesson && closedClaim.now && (await readMindFlag(env, "lessons"))) {
    const line = await keepPredictionLesson(env, {
      id, lesson, claim: closedClaim.now.claim, status: closedClaim.now.status, resolution: resolution ?? null, evidence,
    });
    return `${reply}
${line}`;
  }
  return reply;
}

/**
 * Keep a resolved claim's lesson as a lessons row (D8): as the mind, directly,
 * its own words. Resolves to the line the reply gains; never throws, since the
 * resolution has committed and stands.
 */
async function keepPredictionLesson(env: Env, k: {
  id: number; lesson: string; claim: string; status: TerminalStatus; resolution: string | null;
  evidence: { table: EvidenceTable; id: number } | null;
}): Promise<string> {
  try {
    const evidence: LessonEvidence[] = [{ t: "predictions", id: Number(k.id) }];
    if (k.evidence) evidence.push({ t: k.evidence.table, id: k.evidence.id });
    const kept = await keepLesson(env, mcpContext({ knownAs: "inferred" }), {
      text: k.lesson, goal: k.claim, failureMode: k.status === "failed" ? k.resolution : null,
      evidence, source: "prediction", predictionId: Number(k.id), knownAs: "inferred",
    });
    return PREDICT_LESSON_KEPT(kept.id);
  } catch (e) {
    console.error(`predict_resolve: lesson for prediction #${k.id} not kept as a lesson: ${e instanceof Error ? e.message : e}`);
    return PREDICT_LESSON_NOT_KEPT;
  }
}
export type EvidenceTable = (typeof EVIDENCE_TABLES)[number];

/**
 * evidence as given: {t, id} (t one of EVIDENCE_TABLES, id a row id), that
 * object as a JSON string, or `table` for t. Absent is null; anything else
 * is what is wrong with it, as a string, and nothing is changed.
 */
export function readEvidence(raw: unknown): { table: EvidenceTable; id: number } | null | string {
  if (raw === undefined || raw === null || raw === "") return null;
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return EVIDENCE_WHY.shape; }
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return EVIDENCE_WHY.shape;
  const o = v as Record<string, unknown>;
  const table = o.t ?? o.table;
  if (typeof table !== "string" || !(EVIDENCE_TABLES as readonly string[]).includes(table)) return EVIDENCE_WHY.table;
  const id = typeof o.id === "string" && /^\d+$/.test(o.id.trim()) ? Number(o.id) : o.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return EVIDENCE_WHY.id;
  return { table: table as EvidenceTable, id };
}

/**
 * What a resolution keeps in the ledger: the reason (a change_reason when
 * one is given, else the lesson), and the lesson to say in what the change
 * says when it is not already the reason. The same words given as both are
 * said once.
 */
export function resolveLedgerReason(lesson: string | null, changeReason: unknown): { reason: string | null; learned: string | null } {
  const given = typeof changeReason === "string" && changeReason.trim() ? changeReason.trim() : null;
  if (!given) return { reason: lesson, learned: null };
  return { reason: given, learned: lesson && lesson !== given ? lesson : null };
}

export const PREDICT_RESOLVE_TOOL: MCPToolDefinition = {
  name: "predict_resolve",
  description: PREDICT_RESOLVE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "number", description: PREDICT_RESOLVE_PARAMS.id },
      status: { type: "string", enum: ["held", "failed", "withdrawn"], description: PREDICT_RESOLVE_PARAMS.status },
      resolution: { type: "string", description: PREDICT_RESOLVE_PARAMS.resolution },
      lesson: { type: "string", description: PREDICT_RESOLVE_PARAMS.lesson },
      evidence: {
        type: "object",
        description: PREDICT_RESOLVE_PARAMS.evidence,
        properties: {
          t: { type: "string", enum: [...EVIDENCE_TABLES] },
          id: { type: "number", description: PREDICT_RESOLVE_PARAMS.evidence_id }
        },
        required: ["t", "id"]
      },
      change_reason: { type: "string", description: PREDICT_RESOLVE_PARAMS.change_reason }
    },
    required: ["id", "status"]
  }
};
