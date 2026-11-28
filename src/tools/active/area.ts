/** active_area (thread_areas): list, create, rename and nest the areas threads are filed under, and file a thread. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import {
  areaOrRefusal, createArea, effectivePriority, fileThread, listAreas, nestArea, renameArea, type AreaRow,
  type ThreadPriorityRow,
} from "../../memory/thread-areas";
import {
  AREA_CREATED, AREA_RENAMED, AREA_NESTED, AREA_NEEDS, AREA_NONE_YET, AREA_LIST_HEADING, AREA_UNKNOWN_ACTION,
  THREAD_AMEND_RESOLVED, THREAD_FILED, THREAD_NONE, ACTIVE_AREA_DESCRIPTION, ACTIVE_AREA_PARAMS, ACTIVE_AREA_ROW,
  ACTIVE_AREA_UNFILED, AREA_WHAT_NAME, AREA_WHAT_NAME_AND_NEW, AREA_WHAT_NAME_AND_THREAD,
} from "../../voice/threads";
import { text } from "./amend";
import { dbOf } from "../../db";

// active_area's definition.
export const ACTIVE_AREA_TOOL: MCPToolDefinition = {
  name: "active_area",
  description: ACTIVE_AREA_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "create", "rename", "nest", "file"] },
      name: { type: "string", description: ACTIVE_AREA_PARAMS.name },
      new_name: { type: "string", description: ACTIVE_AREA_PARAMS.new_name },
      parent: { type: "string", description: ACTIVE_AREA_PARAMS.parent },
      thread_id: { type: "string", description: ACTIVE_AREA_PARAMS.thread_id },
    },
  },
};

export async function handleActiveArea(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = text(params.action) || "list";
  const name = text(params.name);
  switch (action) {
    case "list": {
      const areas = await listAreas(dbOf(env));
      const counts = await dbOf(env).many(`SELECT area_id, COUNT(*) AS n FROM threads WHERE status = 'active' GROUP BY area_id`);
      const open = new Map<number | null, number>(counts.map((r) => [r.area_id == null ? null : Number(r.area_id), Number(r.n)]));
      if (!areas.length) return AREA_NONE_YET;
      const lines: string[] = [AREA_LIST_HEADING];
      const walk = (parent: number | null, depth: number, seen: Set<number>): void => {
        for (const a of areas.filter((x: AreaRow) => x.parent_id === parent)) {
          if (seen.has(a.id)) continue;
          seen.add(a.id);
          lines.push(ACTIVE_AREA_ROW("  ".repeat(depth), a.id, a.name, open.get(a.id) ?? 0));
          walk(a.id, depth + 1, seen);
        }
      };
      walk(null, 0, new Set());
      lines.push(ACTIVE_AREA_UNFILED(open.get(null) ?? 0));
      return lines.join("\n");
    }
    case "create": {
      if (!name) return AREA_NEEDS("create", AREA_WHAT_NAME);
      const made = await createArea(env, { name, parent: text(params.parent) || null, writtenBy: mcpContext().actor });
      return made.ok ? AREA_CREATED(made.area.name) : made.message;
    }
    case "rename": {
      const to = text(params.new_name);
      if (!name || !to) return AREA_NEEDS("rename", AREA_WHAT_NAME_AND_NEW);
      const done = await renameArea(env, name, to);
      return done.ok ? AREA_RENAMED(done.previous ?? name, done.area.name) : done.message;
    }
    case "nest": {
      if (!name) return AREA_NEEDS("nest", AREA_WHAT_NAME);
      const done = await nestArea(env, name, text(params.parent) || null);
      return done.ok ? AREA_NESTED(done.area.name, done.parent?.name ?? null) : done.message;
    }
    case "file": {
      const threadId = text(params.thread_id);
      if (!name || !threadId) return AREA_NEEDS("file", AREA_WHAT_NAME_AND_THREAD);
      const area = await areaOrRefusal(dbOf(env), name);
      if (!area.ok) return area.message;
      const done = await fileThread(env, { threadId, areaId: area.area.id, editedBy: mcpContext().actor });
      if (done.ok) return THREAD_FILED(threadId, area.area.name);
      return done.reason === "missing" ? THREAD_NONE(threadId) : THREAD_AMEND_RESOLVED(threadId);
    }
    default:
      return AREA_UNKNOWN_ACTION(action);
  }
}

export type { ThreadPriorityRow };

/**
 * The priority a thread is SHOWN with (D12): a high thread whose
 * GREATEST(updated_at, priority_set_at) is older than THREAD_PRIORITY_DECAY_DAYS
 * reads as medium, with decayedFromDays set to the days untouched; urgent and
 * critical never decay. The stored value is never rewritten. (memory/thread-areas.ts)
 */
export function effectiveThreadPriority(row: ThreadPriorityRow, now: Date): { priority: string; decayedFromDays: number | null } {
  return effectivePriority(row, now);
}
