/**
 * handleMindContext — read / set / update / clear the context layer.
 *
 * Context entries are scoped notes (work, personal, etc.) with optional links
 * that orient a session without bloating identity or active threads.
 *
 * Engine only — as of Gate C (Mind Reshape 2, 2026-07-11) this is folded
 * into the Active region as `active_context`, the third
 * duration of carry (context = short-lived, threads = long-lived, tensions
 * = contradictions carried). mind_context is retired from the MCP surface.
 * (This header previously claimed a fold into Compass that never happened
 * — corrected here.)
 */

import type { Env, MCPToolDefinition } from "../../types";
import { generateId } from "../../shared/text";
import { mcpContext, provenanceSql } from "../../memory/context";
import { deleteRecorded } from "../../memory/removals";
import { receiptedWrite } from "../../memory/receipts";
import {
  CONTEXT_NONE, CONTEXT_HEADING, CONTEXT_LINKS, CONTEXT_CREATED, CONTEXT_UPDATED, CONTEXT_DELETED,
  CONTEXT_SCOPE_DELETED, CONTEXT_CLEARED, CONTEXT_UNKNOWN_ACTION, ACTIVE_CONTEXT_DESCRIPTION, ACTIVE_CONTEXT_PARAMS, CONTEXT_SET_NEEDS,
  CONTEXT_UPDATE_NEEDS, CONTEXT_NO_SUCH, CONTEXT_NO_SUCH_SCOPE,
} from "../../voice/threads";
import { dbOf } from "../../db";

export async function handleMindContext(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string) || "read";

  switch (action) {
    case "read": {
      const scope = params.scope as string;
      const query = scope
        ? `SELECT * FROM context_entries WHERE scope = $1 ORDER BY updated_at DESC`
        : `SELECT * FROM context_entries ORDER BY updated_at DESC`;
      const results = await dbOf(env).many(query, scope ? [scope] : []);

      if (!results.length) {
        return CONTEXT_NONE;
      }

      let output = CONTEXT_HEADING;
      for (const r of results) {
        output += `**[${r.scope}]** ${r.content}\n`;
        if (r.links && r.links !== '[]') output += CONTEXT_LINKS(r.links);
        output += "\n";
      }
      return output;
    }

    case "set": {
      const id = generateId("ctx");
      const scope = params.scope as string;
      const content = params.content as string;
      // Both are NOT NULL: said, rather than failing with the database's error.
      if (typeof scope !== "string" || !scope.trim() || typeof content !== "string" || !content.trim()) return CONTEXT_SET_NEEDS;
      const links = params.links || "[]";

      const prov = await provenanceSql(env, mcpContext());
      // With a write receipt in play (memory/receipts.ts) the row is written on a transaction that takes it first.
      await receiptedWrite(env, (db) => db.exec(
        `INSERT INTO context_entries (id, scope, content, links${prov.columns}) VALUES ($1, $2, $3, $4${prov.marks(5)})`,
        [id, scope, content, links, ...prov.values],
      ));

      return CONTEXT_CREATED(id);
    }

    case "update": {
      const id = params.id as string;
      const content = params.content as string;

      if (typeof id !== "string" || !id.trim() || typeof content !== "string" || !content.trim()) return CONTEXT_UPDATE_NEEDS;
      const changed = await dbOf(env).exec(`UPDATE context_entries SET content = $1, updated_at = NOW() WHERE id = $2`, [content, id]);

      return changed ? CONTEXT_UPDATED(id) : CONTEXT_NO_SUCH(id);
    }

    case "clear": {
      const id = params.id as string;
      const scope = params.scope as string;

      if (id) {
        const n = await deleteRecorded(dbOf(env), `DELETE FROM context_entries WHERE id = $1`, [id], { table: "context_entries", rowId: id, actor: "self" });
        return n ? CONTEXT_DELETED(id) : CONTEXT_NO_SUCH(id);
      } else if (scope) {
        const n = await deleteRecorded(dbOf(env), `DELETE FROM context_entries WHERE scope = $1`, [scope], { table: "context_entries", rowId: null, actor: "self" });
        return n ? CONTEXT_SCOPE_DELETED(scope) : CONTEXT_NO_SUCH_SCOPE(scope);
      } else {
        // Clear ALL context entries
        const n = await deleteRecorded(dbOf(env), `DELETE FROM context_entries`, [], { table: "context_entries", rowId: null, actor: "self" });
        return CONTEXT_CLEARED(n);
      }
    }

    default:
      return CONTEXT_UNKNOWN_ACTION(action);
  }
}

export async function handleActiveContext(env: Env, params: Record<string, unknown>): Promise<string> {
  return handleMindContext(env, params);
}

export const ACTIVE_CONTEXT_TOOL: MCPToolDefinition = {
  name: "active_context",
  description: ACTIVE_CONTEXT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["read", "set", "update", "clear"], description: ACTIVE_CONTEXT_PARAMS.action },
      scope: { type: "string" },
      content: { type: "string" },
      links: { type: "string" },
      id: { type: "string" }
    },
    required: []
  }
};
