/** active_carry: open a thread, unless one that reads the same is open (then it is added to). threadAreasTools adds the thread_areas parameters to this definition for a mind with the switch on. */

import type { Env, MCPToolDefinition } from "../../types";
import { handleMindThread } from "./thread";
import { dedupeCheck, SimilarThread } from "../../memory/thread-dedupe";
import { mcpContext } from "../../memory/context";
import { resolveThreadFields } from "../../memory/threads";
import { threadAreasOn } from "../../memory/thread-areas";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import { addThreadTags } from "../../shared/thread-entities";
import {
  THREAD_DEDUPE_LOOKS_LIKE, THREAD_DEDUPE_SAME_SOURCE, THREAD_DEDUPE_KEPT_HOME, THREAD_DEDUPE_UNCHECKED,
  ACTIVE_CARRY_NEEDS_CONTENT, THREAD_NOTHING_OPENED, THREAD_FORCE_DESCRIPTION, ACTIVE_CARRY_DESCRIPTION,
  ACTIVE_CARRY_PARAMS,
} from "../../voice/threads";
import { ACTIVE_AMEND_TOOL } from "./amend";
import { dbOf } from "../../db";

export async function handleActiveCarry(env: Env, params: Record<string, unknown>): Promise<string> {
  // about (memory_entities, 0011; links round 1): what the thread is about, checked before anything is written and kept once it is open.
  // Without the links switch it is ignored, as any parameter the tool does not know always was.
  const about = await aboutOf(env, params, "active_carry");
  if (typeof about === "string") return about;
  const reply = await carryThread(env, params);
  if (!about) return reply;
  const id = /^Thread created: (\S+)/.exec(reply)?.[1];
  return reply + await linkAbout(env, mcpContext({ knownAs: "lived" }), id ? [{ table: "threads", id }] : [], about);
}

async function carryThread(env: Env, params: Record<string, unknown>): Promise<string> {
  const content = params.content as string | undefined;
  if (!content) return ACTIVE_CARRY_NEEDS_CONTENT;

  // thread_areas (sleep wave): title, area, waiting_on, waiting_until, resurface_at and people are read, and checked before
  // anything is written. Off, they are not looked at, and the call is what it always was.
  let carried: Awaited<ReturnType<typeof resolveThreadFields>> | null = null;
  if (await threadAreasOn(env)) {
    carried = await resolveThreadFields(dbOf(env), {
      title: params.title, area: params.area, waiting_on: params.waiting_on, waiting_until: params.waiting_until,
      resurface_at: params.resurface_at, people: params.people,
    }, THREAD_NOTHING_OPENED);
    if (carried && !carried.ok) return carried.message;
  }

  // Thread dedupe (search plan step 6): an open thread that reads the same is added to, not doubled,
  // unless force. A check that cannot run opens the thread as it always did, and says so.
  // With thread_areas on, a thread the same source opened a short while ago is held to a lower bar (memory/thread-dedupe.ts).
  const check = await dedupeCheck(env, content, params.context as string | undefined, params.force === true || params.force === "true", {
    writtenBy: mcpContext().actor,
  });
  if (check.kind === "similar") return await dedupeReply(env, check.like);

  const reply = await handleMindThread(env, {
    action: "add",
    content,
    thread_type: params.thread_type ?? "intention",
    context: params.context,
    priority: params.priority ?? "medium",
    // The vector the check made of this thread: the thread's own vector is that one, not a second embed.
    ...(check.kind === "clear" && check.embedded ? { embedded: check.embedded } : {}),
    ...(carried?.ok ? { fields: carried.fields } : {}),
  });
  if (carried?.ok && carried.fields.peopleIds?.length) {
    const id = /^Thread created: (\S+)/.exec(reply)?.[1];
    // The thread is open; a failure to tag it must not make the open look failed.
    if (id) {
      try {
        await addThreadTags(dbOf(env), id, carried.fields.peopleIds);
      } catch (e) {
        console.error(`Tags for ${id} not written (the thread is open): ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  if (check.kind === "unchecked") return `${reply}
${THREAD_DEDUPE_UNCHECKED}`;
  if (check.kind === "kept_home") return `${reply}
${THREAD_DEDUPE_KEPT_HOME}`;
  return reply;
}

/** What active_carry says when the thread looks like one already open: the accepted line, with the same-source clause when that bar caught it. */
async function dedupeReply(env: Env, like: SimilarThread): Promise<string> {
  const pct = Math.round(like.score * 100);
  if (like.sameSourceHours !== undefined) return THREAD_DEDUPE_SAME_SOURCE(like.id, like.preview, pct, like.sameSourceHours);
  return THREAD_DEDUPE_LOOKS_LIKE(like.id, like.preview, pct);
}

const areasToolCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/**
 * \`tools\` with active_carry's new optional parameters (title, area, waiting_on,
 * waiting_until, resurface_at, people) when \`on\` (thread_areas), as dedupeTools
 * adds force; their descriptions are active_amend's. Off: \`tools\` itself, so
 * the list is byte for byte what it was. Built once per registry.
 */
export function threadAreasTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = areasToolCache.get(tools);
  if (known) return known;
  const carry = tools.find((t) => t.name === "active_carry");
  if (!carry) return tools;
  const amend = (ACTIVE_AMEND_TOOL.inputSchema as { properties: Record<string, unknown> }).properties;
  const added: Record<string, unknown> = {};
  for (const key of ["title", "area", "waiting_on", "waiting_until", "resurface_at", "people"]) added[key] = amend[key];
  const patched: MCPToolDefinition = {
    ...carry,
    inputSchema: { ...carry.inputSchema, properties: { ...(carry.inputSchema as { properties: Record<string, unknown> }).properties, ...added } },
  };
  const out = tools.map((t) => (t.name === "active_carry" ? patched : t));
  areasToolCache.set(tools, out);
  return out;
}

export const ACTIVE_CARRY_TOOL: MCPToolDefinition = {
  name: "active_carry",
  description: ACTIVE_CARRY_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      content: { type: "string" },
      thread_type: { type: "string", enum: ["intention", "task", "handoff", "explore", "idea", "project", "creative", "relational"], description: ACTIVE_CARRY_PARAMS.thread_type },
      context: { type: "string" },
      priority: { type: "string", enum: ["low", "medium", "high", "urgent", "critical"] },
      force: { type: "boolean", description: THREAD_FORCE_DESCRIPTION }
    },
    required: ["content"]
  }
};
