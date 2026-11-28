// HTTP handler for /api/observations/bulk — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { objectBody } from "../../shared/parameters";
import type { Env } from "../../types";
import { deleteObservationIn } from "../../shared/surgery";
import { withTx } from "../../memory/tx";
import { arrayLimitFor } from "../../mcp/input-limits";
import { httpContext } from "../../memory/context";
import { resolveObservations, setObservationWeights } from "../../memory/observations";

/** The most observations one bulk call may name: the tools' ceiling for a list of ids (objectBody enforces it on the body). */
export const BULK_MAX_IDS = arrayLimitFor("ids");

export async function handleApiBulkObservations(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const body = await objectBody(request) as { action: string; ids: number[]; data?: Record<string, unknown> };
  const { action, data } = body;
  let ids = body.ids;

  if (!ids || !ids.length) return jsonResponse({ error: "No ids provided" }, 400);
  if (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id))) return jsonResponse({ error: "ids must be a list of whole numbers" }, 400);
  // Ascending and once each: every call takes its row locks in the same order, so two overlapping calls (the
  // dashboard in two tabs, a retry) wait for each other and never deadlock.
  ids = [...new Set(ids)].sort((a, b) => a - b);

  switch (action) {
    case "delete":
      // Hale Wave 4 gate: was a fourth incomplete inline cleanup (sits + row
      // only — stale embeddings kept surfacing in mind_search forever).
      // Converged to the one surgery engine (audit D-3, Gate N one-engine rule).
      // One transaction: a failure part-way no longer leaves half the batch deleted (as for weight and resolve below).
      {
        const actor = httpContext(request).actor;
        await withTx(env, async (tx) => {
          for (const id of ids) await deleteObservationIn(tx, id, actor);
        });
      }
      return jsonResponse({ deleted: ids.length });

    case "weight":
      if (!data?.weight) return jsonResponse({ error: "No weight provided" }, 400);
      // One transaction: a failure part-way no longer leaves half the batch changed.
      await setObservationWeights(env, ids, data.weight);
      return jsonResponse({ updated: ids.length });

    case "resolve":
      await resolveObservations(env, ids);
      return jsonResponse({ resolved: ids.length });

    default:
      return jsonResponse({ error: "Unknown action" }, 400);
  }
}
