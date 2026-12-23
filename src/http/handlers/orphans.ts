// HTTP handler for /api/orphans — extracted from src/index.ts.
import { jsonResponse } from "../response";
import type { Env } from "../../types";
import { archiveObservation, keptReasonOf } from "../../shared/archive-observation";
import { resurfaceOrphan } from "../../memory/observations";
import { httpActor } from "../../memory/context";
import { DEEP_REASON_MAX } from "../../shared/constants";
import { dbOf } from "../../db";

/** The archive door's answer for a memory the mind kept. */
function keptRefusal(id: number): Response {
  return jsonResponse({
    error: `observation ${id} is kept by the mind (edit {action: "keep"}): it is not archived from here; the mind can unkeep it`,
    kept: true,
  }, 409);
}

/**
 * The orphan archive's optional reason (Simon, 5 Oct: "Yes, an optional
 * reason"), from a JSON body {reason}: one line, at most DEEP_REASON_MAX
 * characters, trimmed, kept in the deep ledger beside the caller's name. No
 * body, an empty one, or a blank or null reason is no reason, as the door
 * always took it. A body that is not JSON, a reason that is not a string,
 * or one too long is refused, and nothing moves.
 */
async function archiveReason(request: Request): Promise<{ reason: string | null } | { refused: string }> {
  const text = await request.text().catch(() => "");
  if (!text.trim()) return { reason: null };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { refused: "the body is not JSON; send {\"reason\": \"...\"} or no body" };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { refused: "the body is not a JSON object; send {\"reason\": \"...\"} or no body" };
  }
  const raw = (body as Record<string, unknown>).reason;
  if (raw === undefined || raw === null) return { reason: null };
  if (typeof raw !== "string") return { refused: "reason is not a string" };
  const reason = raw.trim();
  if (reason.length > DEEP_REASON_MAX) return { refused: `reason is one line, at most ${DEEP_REASON_MAX} characters` };
  return { reason: reason || null };
}

export async function handleApiOrphans(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const id = pathParts[2] ? parseInt(pathParts[2]) : null;
  const action = pathParts[3]; // surface or archive

  // GET /api/orphans - list orphaned observations
  if (request.method === "GET" && !id) {
    const results = await dbOf(env).many(`
      SELECT oo.*, o.content, o.weight, o.emotion, o.added_at, o.charge,
             e.name as entity_name, e.entity_type,
             EXTRACT(DAY FROM AGE(NOW(), o.added_at))::INTEGER as days_old
      FROM orphan_observations oo
      JOIN observations o ON oo.observation_id = o.id
      JOIN entities e ON o.entity_id = e.id
      WHERE o.archived_at IS NULL
      ORDER BY oo.first_marked DESC
      LIMIT 100
    `);

    return jsonResponse(results);
  }

  // POST /api/orphans/:id/surface - force surface an orphan
  if (request.method === "POST" && id && action === "surface") {
    // Off the orphan list, novelty reset so it surfaces (one transaction).
    await resurfaceOrphan(env, id);
    return jsonResponse({ success: true });
  }

  // POST /api/orphans/:id/archive - archive an orphan
  // Gate N #3: delegates to the shared archive engine (archived_at + queue
  // cleanup, correct ordering) instead of its own inline SQL. Not the mind's
  // own act: it is in the deep ledger as the caller (http:<X-Mind-Actor>,
  // rule by_hand, 0049; Simon, 5 Oct: "Every move should be in the
  // ledger"), never as a let_go. A memory the mind kept is refused here
  // (409), and only the mind ends a keep. The engine refuses it too, for a
  // keep that lands between the two statements, and that is refused with
  // the same 409. An optional reason in the body goes into the ledger with
  // the move (archiveReason); a bad one is a 400 and moves nothing.
  if (request.method === "POST" && id && action === "archive") {
    const asked = await archiveReason(request);
    if ("refused" in asked) return jsonResponse({ error: asked.refused }, 400);
    if ((await keptReasonOf(env, id)) !== null) return keptRefusal(id);
    const by = httpActor(request);
    if (!(await archiveObservation(env, id, { by, rule: "by_hand", reason: asked.reason })) && (await keptReasonOf(env, id)) !== null) {
      return keptRefusal(id);
    }
    return jsonResponse({ success: true });
  }

  return jsonResponse({ error: "Unknown orphans endpoint" }, 404);
}
