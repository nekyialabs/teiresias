// HTTP handler for /api/proposals — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { handleMindProposals, MIND_ONLY_KINDS } from "../../tools/ritual/tend";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { renderProximityReason } from "../../voice/tend";
import { dbOf } from "../../db";

export async function handleApiProposals(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const id = pathParts[2] ? parseInt(pathParts[2]) : null;
  const action = pathParts[3]; // accept or reject

  // GET /api/proposals - list all proposals
  if (request.method === "GET" && !id) {
    const status = new URL(request.url).searchParams.get("status") || "pending";

    let query = `
      SELECT dp.*,
             oa.content as from_content, ob.content as to_content,
             ea.name as from_entity_name, eb.name as to_entity_name,
             CASE WHEN dp.proposal_type = 'proximity' THEN
               (SELECT COUNT(*) FROM observations WHERE entity_id = dp.from_entity_id) END as from_entity_obs_count,
             CASE WHEN dp.proposal_type = 'proximity' THEN
               (SELECT COUNT(*) FROM observations WHERE entity_id = dp.to_entity_id) END as to_entity_obs_count,
             cs.co_count
      FROM daemon_proposals dp
      LEFT JOIN observations oa ON dp.from_obs_id = oa.id
      LEFT JOIN observations ob ON dp.to_obs_id = ob.id
      LEFT JOIN entities ea ON dp.from_entity_id = ea.id
      LEFT JOIN entities eb ON dp.to_entity_id = eb.id
      LEFT JOIN co_surfacing cs ON (
        (cs.obs_a_id = dp.from_obs_id AND cs.obs_b_id = dp.to_obs_id) OR
        (cs.obs_a_id = dp.to_obs_id AND cs.obs_b_id = dp.from_obs_id)
      )
    `;

    // An organ growth or a gathering is the mind's own, accepted or rejected
    // only in ritual_tend (an HTTP accept is refused with 409), and has no
    // observation or entity sides to show: the Observatory list leaves it out.
    query += ` WHERE dp.proposal_type NOT IN (${MIND_ONLY_KINDS.map((k) => `'${k}'`).join(", ")})`;
    if (status !== "all") {
      query += ` AND dp.status = $1`;
    }
    query += ` ORDER BY dp.proposed_at DESC LIMIT 100`;

    const results = await dbOf(env).many(query, status !== "all" ? [status] : []);

    // `reason` stays as stored; `rendered_reason` is what to show now. Only
    // proximity reasons carry entity names/counts (co-surfacing reasons quote
    // observation content, which renames and merges don't touch), so the rest
    // pass through. A proposal whose entity is gone keeps its stored text.
    const rows = results.map((p) => ({
      ...p,
      rendered_reason:
        p.proposal_type === "proximity" && p.from_entity_name != null && p.to_entity_name != null
          ? renderProximityReason(p.from_entity_name, p.from_entity_obs_count, p.to_entity_name, p.to_entity_obs_count, p.detail)
          : p.reason,
    }));

    return jsonResponse(rows);
  }

  // POST /api/proposals/:id/accept - accept proposal
  // Delegates entirely to handleMindProposals (tools/ritual/tend.ts),
  // the one engine behind ritual_tend (collision-audit.md C-3/D-1 fix). The
  // old inline implementation here INSERTed into a nonexistent relations.context
  // column (every relation-type accept threw) and had no branches for
  // compass_addition/identity_addition at all (those kinds 409'd as "missing
  // entity"). One door, one engine — this handler now just adapts HTTP <->
  // the MCP action shape and reports the engine's pending-status guard,
  // correct write ordering, and full kind coverage for free.
  if (request.method === "POST" && id && action === "accept") {
    const body = await request.json().catch(() => ({})) as {
      relation_type?: string;
      kind?: string;
      section?: string;
      content?: string;
      valence?: number;
      arousal?: number;
      note?: string;
    };

    const resultText = await handleMindProposals(env, {
      action: "accept",
      proposal_id: id,
      relation_type: body.relation_type,
      kind: body.kind,
      section: body.section,
      content: body.content,
      valence: body.valence,
      arousal: body.arousal,
      note: body.note,
    }, httpContext(request));

    const looksLikeError =
      /it may be answered already|required|is not a kind of value|carries no words of its own|needs relation_type|needs proposal_id|needs how it feels|must be a number|carries no word|only the mind/i.test(resultText);

    return jsonResponse({ success: !looksLikeError, message: resultText }, looksLikeError ? 409 : 200);
  }

  // POST /api/proposals/:id/reject - reject proposal
  // Also delegates — same one-door principle as accept above.
  if (request.method === "POST" && id && action === "reject") {
    const resultText = await handleMindProposals(env, { action: "reject", proposal_id: id }, httpContext(request));
    const looksLikeError = /it may be answered already|needs proposal_id|only the mind/i.test(resultText);

    return jsonResponse({ success: !looksLikeError, message: resultText }, looksLikeError ? 409 : 200);
  }

  return jsonResponse({ error: "Unknown proposals endpoint" }, 404);
}
