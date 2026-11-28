/**
 * handleMindTension — list / add / sit-with / resolve / delete tensions.
 *
 * Tensions are unresolved pole-pairs (A vs B) the mind holds and visits
 * without forcing resolution. Sitting increments visit count; resolving
 * collapses the poles into something new.
 *
 * Served as active_tense (below).
 */

import type { Env, MCPToolDefinition } from "../../types";
import { generateId } from "../../shared/text";
import { deleteRecorded } from "../../memory/removals";
import { dropLinksOf, becauseOf, linkBecause, Endpoint } from "../../memory/links";
import { withTx } from "../../memory/tx";
import { receiptedWrite } from "../../memory/receipts";
import {
  TENSION_HEADING, TENSION_WHY, TENSION_SAT, TENSION_NONE, TENSION_RESOLVED_COUNT, TENSION_ADD_NEEDS_POLES,
  TENSION_ADDED, TENSION_SIT_NEEDS_ID, TENSION_NOT_FOUND, TENSION_SIT_PROMPT, TENSION_RESOLVE_NEEDS_ID,
  TENSION_RESOLVED, TENSION_DELETE_NEEDS_ID, TENSION_DELETED, TENSION_BAD_ACTION, BECAUSE_TENSE_ACTIONS,
  ACTIVE_TENSE_DESCRIPTION, TENSION_ID_TOO_SHORT, TENSION_ID_AMBIGUOUS,
} from "../../voice/threads";
import { mcpContext } from "../../memory/context";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import { ABOUT_ONLY_ON_ADD } from "../../voice/about";
import { BECAUSE_REFUSED } from "../../voice/links";
import { dbOf, type Q } from "../../db";

/** The shortest prefix of a tension id that is taken for a name (the id's own "tension-" is 8 and names nothing). */
export const TENSION_PREFIX_MIN = 10;
/** A delete cannot be undone, so a prefix must reach the minute: "tension-" + YYYYMMDDHHMM (generateId makes tension-YYYYMMDDHHMMSS-xxxx). */
export const TENSION_DELETE_PREFIX_MIN = 20;

type TensionPick = { ok: true; row: Record<string, unknown> } | { ok: false; error: string };

/**
 * The one tension a tension_id names: an exact id first; else a prefix of one tension, with % and _ taken as
 * themselves. A prefix too short, or one that starts several tensions, is refused (so nothing is written for it).
 */
async function pickTension(q: Pick<Q, "one" | "many">, tensionId: string, columns = "*", minPrefix = TENSION_PREFIX_MIN): Promise<TensionPick> {
  const exact = await q.one(`SELECT ${columns} FROM tensions WHERE id = $1`, [tensionId]);
  if (exact) return { ok: true, row: exact };
  if (tensionId.length < minPrefix) return { ok: false, error: TENSION_ID_TOO_SHORT(tensionId) };
  const like = tensionId.replace(/[\\%_]/g, (c) => `\\${c}`) + "%";
  const n = Number((await q.one<{ n: unknown }>(`SELECT count(*) AS n FROM tensions WHERE id LIKE $1 ESCAPE '\\'`, [like]))?.n ?? 0);
  if (n === 0) return { ok: false, error: TENSION_NOT_FOUND(tensionId) };
  if (n > 1) return { ok: false, error: TENSION_ID_AMBIGUOUS(tensionId, n) };
  const row = await q.one(`SELECT ${columns} FROM tensions WHERE id LIKE $1 ESCAPE '\\'`, [like]);
  return row ? { ok: true, row } : { ok: false, error: TENSION_NOT_FOUND(tensionId) };
}

export async function handleMindTension(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = params.action as string;

  try {
    if (action === "list") {
      const tensions = await dbOf(env).many(`SELECT id, pole_a, pole_b, context, created_at, visits
         FROM tensions WHERE resolved_at IS NULL
         ORDER BY created_at DESC`);

      const resolved = await dbOf(env).one(`SELECT COUNT(*) as count FROM tensions WHERE resolved_at IS NOT NULL`);

      const output: string[] = [];
      output.push("=".repeat(50));
      output.push(TENSION_HEADING);
      output.push("=".repeat(50));

      if (tensions?.length) {
        for (const t of tensions) {
          const created = new Date(t.created_at as string);
          const now = new Date();
          const days = Math.floor((now.getTime() - created.getTime()) / (24 * 60 * 60 * 1000));

          output.push("");
          output.push(`[${String(t.id)}] (${days}d)`);
          output.push(`   A: ${String(t.pole_a).slice(0, 60)}`);
          output.push(`   B: ${String(t.pole_b).slice(0, 60)}`);
          if (t.context) output.push(TENSION_WHY(String(t.context).slice(0, 50)));
          if (t.visits) output.push(TENSION_SAT(t.visits));
        }
      } else {
        output.push("");
        output.push(TENSION_NONE);
      }

      output.push("");
      output.push(TENSION_RESOLVED_COUNT((resolved?.count as number) || 0));
      output.push("=".repeat(50));

      return output.join("\n");
    }

    if (action === "add") {
      const poleA = params.pole_a as string;
      const poleB = params.pole_b as string;

      if (!poleA || !poleB) {
        return JSON.stringify({ error: TENSION_ADD_NEEDS_POLES });
      }

      const tensionId = generateId('tension');
      const tensionContext = params.context as string;

      // With a write receipt in play (memory/receipts.ts) the row is written on a transaction that takes it first.
      await receiptedWrite(env, (db) => db.exec(`INSERT INTO tensions (id, pole_a, pole_b, context, visits, created_at)
         VALUES ($1, $2, $3, $4, 0, NOW())`, [tensionId, poleA, poleB, tensionContext || null]));

      return JSON.stringify({
        success: true,
        tension_id: tensionId,
        message: TENSION_ADDED,
        tension: { pole_a: poleA, pole_b: poleB, context: tensionContext }
      }, null, 2);
    }

    if (action === "sit") {
      const tensionId = params.tension_id as string;

      if (!tensionId) {
        return JSON.stringify({ error: TENSION_SIT_NEEDS_ID });
      }

      const picked = await pickTension(dbOf(env), tensionId);
      if (!picked.ok) return JSON.stringify({ error: picked.error });
      const tension = picked.row;

      await dbOf(env).exec(`UPDATE tensions SET visits = visits + 1, last_visited = NOW() WHERE id = $1`, [tension.id as string]);

      return JSON.stringify({
        success: true,
        tension_id: tension.id,
        pole_a: tension.pole_a,
        pole_b: tension.pole_b,
        context: tension.context,
        visits: (tension.visits as number) + 1,
        prompt: TENSION_SIT_PROMPT
      }, null, 2);
    }

    if (action === "resolve") {
      const tensionId = params.tension_id as string;
      const resolution = params.resolution as string;

      if (!tensionId) {
        return JSON.stringify({ error: TENSION_RESOLVE_NEEDS_ID });
      }

      const picked = await pickTension(dbOf(env), tensionId);
      if (!picked.ok) return JSON.stringify({ error: picked.error });
      const tension = picked.row;

      await dbOf(env).exec(`UPDATE tensions SET resolved_at = NOW(), resolution = $1 WHERE id = $2`, [resolution || null, tension.id as string]);

      return JSON.stringify({
        success: true,
        tension_id: tension.id,
        resolution,
        message: TENSION_RESOLVED
      }, null, 2);
    }

    if (action === "delete") {
      const tensionId = params.tension_id as string;
      if (!tensionId) return JSON.stringify({ error: TENSION_DELETE_NEEDS_ID });
      // One tension, found by its exact id or by a prefix that starts only it; the delete, its links and the record are by that id.
      const outcome = await withTx(env, async (tx) => {
        const picked = await pickTension(tx, tensionId, "id, pole_a, pole_b", TENSION_DELETE_PREFIX_MIN);
        if (!picked.ok) return picked;
        const id = String(picked.row.id);
        await tx.exec(`SELECT 1 FROM tensions WHERE id = $1 FOR UPDATE`, [id]);
        await dropLinksOf(tx, "tensions", [id], "self");
        await deleteRecorded(tx, `DELETE FROM tensions WHERE id = $1`, [id], { table: "tensions", rowId: id, actor: "self" });
        return picked;
      });
      if (!outcome.ok) return JSON.stringify({ error: outcome.error });
      return JSON.stringify({ success: true, message: TENSION_DELETED(outcome.row.pole_a, outcome.row.pole_b) });
    }

    return JSON.stringify({ error: TENSION_BAD_ACTION(action) });
  } catch (error) {
    return JSON.stringify({ error: String(error) });
  }
}

/** The actions of active_tense a because goes with: the ones that write or act on one tension. */
const TENSE_BECAUSE_ACTIONS = ["add", "sit", "resolve"];

export async function handleActiveTense(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string | undefined) ?? "list";
  // because (batch L): checked before anything is written; the replies here are JSON.
  const because = await becauseOf(env, params, "active_tense", params.resolution ?? params.context);
  if (typeof because === "string") return JSON.stringify({ error: because });
  if (because && !TENSE_BECAUSE_ACTIONS.includes(action)) {
    return JSON.stringify({ error: BECAUSE_REFUSED("active_tense", BECAUSE_TENSE_ACTIONS) });
  }
  // about (memory_entities, 0011; links round 1): what the tension is about, on add; checked before anything is written. Without the
  // links switch it is ignored.
  const about = await aboutOf(env, params, "active_tense");
  if (typeof about === "string") return JSON.stringify({ error: about });
  if (about && action !== "add") return JSON.stringify({ error: ABOUT_ONLY_ON_ADD("active_tense") });
  const reply = await handleMindTension(env, { ...params, action });
  if (!because && !about) return reply;
  let out: Record<string, unknown>;
  try {
    out = JSON.parse(reply) as Record<string, unknown>;
  } catch {
    return reply;
  }
  const id = out.success === true && typeof out.tension_id === "string" ? out.tension_id : null;
  const from: Endpoint[] = id ? [{ table: "tensions", id }] : [];
  const extra: Record<string, unknown> = {};
  if (because) extra.because = (await linkBecause(env, mcpContext(), from, because)).trim().split("\n").join(" ");
  if (about) extra.about = (await linkAbout(env, mcpContext({ knownAs: "lived" }), id ? [{ table: "tensions", id }] : [], about)).trim().split("\n").join(" ");
  return JSON.stringify({ ...out, ...extra }, null, 2);
}

export const ACTIVE_TENSE_TOOL: MCPToolDefinition = {
  name: "active_tense",
  description: ACTIVE_TENSE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "add", "sit", "resolve", "delete"] },
      pole_a: { type: "string" },
      pole_b: { type: "string" },
      context: { type: "string" },
      tension_id: { type: "string" },
      resolution: { type: "string" }
    },
    required: ["action"]
  }
};
