/** spine_amend: add to or remove from the spine, with the reason a removal is kept. */

import type { MCPToolDefinition, Env } from "../../types";
import {
  SPINE_AMEND_DESCRIPTION, SPINE_AMEND_PARAMS, REMOVED_BECAUSE, SPINE_AMEND_NEEDS_SECTION, SPINE_AMEND_NEEDS_CONTENT,
  SPINE_ADD_CORE_VALUES, SPINE_ADDED, SPINE_REMOVE_NEEDS_TARGET, SPINE_REMOVE_NEEDS_REASON, SPINE_REMOVE_CORE_VALUES,
  SPINE_TARGET_ID, SPINE_TARGET_SECTION, SPINE_NO_ROW_ID, SPINE_NO_ROWS_SECTION, SPINE_ARCHIVED, SPINE_ARCHIVED_NOTE,
} from "../../voice/compass";
import { mcpContext, provenanceSql } from "../../memory/context";
import { withSelfChange } from "../../memory/self";
import { becauseOf } from "../../memory/links";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import { bestEffort, sweepCarriedVectors, syncIdentityVector } from "../../shared/carried-vectors";
import { readMindFlag } from "../../shared/mind-settings";

export const SPINE_AMEND_TOOL: MCPToolDefinition = {
  name: "spine_amend",
  description: SPINE_AMEND_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "remove"], description: SPINE_AMEND_PARAMS.action },
      section: { type: "string", description: SPINE_AMEND_PARAMS.section },
      content: { type: "string", description: SPINE_AMEND_PARAMS.content },
      weight: { type: "number", minimum: 0, maximum: 1, description: SPINE_AMEND_PARAMS.weight },
      connections: { type: "string", description: SPINE_AMEND_PARAMS.connections },
      id: { type: "number", description: SPINE_AMEND_PARAMS.id },
      reason: { type: "string", description: SPINE_AMEND_PARAMS.reason },
      change_reason: { type: "string", description: SPINE_AMEND_PARAMS.change_reason }
    },
    required: []
  }
};

export async function handleSpineAmend(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string | undefined) ?? "add";

  if (action === "remove") {
    return handleSpineRemove(env, params);
  }

  const section = params.section as string | undefined;
  const content = params.content as string | undefined;
  const weight = (params.weight as number | undefined) ?? 0.7;
  const connections = (params.connections as string | undefined) ?? "";

  if (!section) return SPINE_AMEND_NEEDS_SECTION;
  if (!content) return SPINE_AMEND_NEEDS_CONTENT;
  if (section.startsWith("core.values.")) {
    return SPINE_ADD_CORE_VALUES;
  }

  // because (batch L): checked before anything is written.
  const because = await becauseOf(env, params, "spine_amend");
  if (typeof because === "string") return because;
  // about (memory_entities, 0011): what the new line is about, checked before anything is written.
  const about = await aboutOf(env, params, "spine_amend");
  if (typeof about === "string") return about;

  const prov = await provenanceSql(env, mcpContext());
  let newId = 0;
  // The ledger row is the mind's own act, so it is lived; the spine row keeps
  // what mcpContext declares, as before.
  const reply = await withSelfChange(env, mcpContext({ knownAs: "lived" }), params.change_reason, async ({ db }) => {
    const inserted = await db.one<{ id: number }>(
      `INSERT INTO identity (section, content, weight, connections${prov.columns}) VALUES ($1, $2, $3, $4${prov.marks(5)}) RETURNING id`,
      [section, content, weight, connections, ...prov.values],
    );
    newId = Number(inserted?.id ?? 0);
    return {
      reply: SPINE_ADDED(section),
      change: { kind: "named", what: `${section}: ${content}`, organ: "spine", identityId: newId || null },
      linkFrom: newId ? [{ table: "identity", id: String(newId) }] : [],
    };
  }, because);

  // Amending the spine makes the entry findable by mind_search (identity-{id}).
  if (newId) await bestEffort(`Identity vector for ${newId}`, () => syncIdentityVector(env, newId));

  return reply + await linkAbout(env, mcpContext({ knownAs: "lived" }), newId ? [{ table: "identity", id: String(newId) }] : [], about);
}

async function handleSpineRemove(env: Env, params: Record<string, unknown>): Promise<string> {
  const section = params.section as string | undefined;
  const id = params.id as number | undefined;
  const reason = params.reason as string | undefined;

  if (!section && !id) return SPINE_REMOVE_NEEDS_TARGET;
  if (!reason) return SPINE_REMOVE_NEEDS_REASON;
  if (section && section.startsWith("core.values.")) {
    return SPINE_REMOVE_CORE_VALUES;
  }

  // because (batch L): checked before anything is written. Its links go from
  // each row this archives; the removal's reason is theirs when there is no
  // change_reason.
  const because = await becauseOf(env, params, "spine_amend");
  if (typeof because === "string") return because;

  const target = id ? SPINE_TARGET_ID(id) : SPINE_TARGET_SECTION(section);
  // reasons_kept (n2): a removal always has a reason, and with the flag on
  // that reason is kept in the self-change ledger, change_reason or not.
  // Off, only a change_reason opts in, as Simon asked.
  const kept = await readMindFlag(env, "reasons_kept") ? removalLedgerReason(params.change_reason, reason) : null;
  let changed = 0;
  const reply = await withSelfChange(env, mcpContext({ knownAs: "lived" }), kept?.reason ?? params.change_reason, async ({ db, recording }) => {
    // What the spine said, for the ledger's before; read only when a change
    // is recorded, or when a because needs the rows to link from.
    const before = recording || because
      ? ((id
          ? await db.many(`SELECT id, section, content FROM identity WHERE id = $1 AND archived_at IS NULL`, [id])
          : await db.many(`SELECT id, section, content FROM identity WHERE section = $1 AND archived_at IS NULL ORDER BY id`, [section])
        ) as Array<{ id: number; section: string; content: string }>)
      : [];

    // Soft archive only — never a hard DELETE. Identity rows are spine; a
    // deliberate act on them gets provenance (echoed reason), not erasure.
    const result = id
      ? await db.exec(`UPDATE identity SET archived_at = NOW() WHERE id = $1 AND archived_at IS NULL`, [id])
      : await db.exec(`UPDATE identity SET archived_at = NOW() WHERE section = $1 AND archived_at IS NULL`, [section]);

    changed = Number(result ?? 0);
    if (!changed) {
      return {
        reply: id
          ? SPINE_NO_ROW_ID(id)
          : SPINE_NO_ROWS_SECTION(section),
        change: null,
      };
    }
    return {
      reply: SPINE_ARCHIVED(changed, target, reason),
      change: {
        kind: "retracted", what: SPINE_ARCHIVED_NOTE(target, kept?.removedBecause ? REMOVED_BECAUSE(kept.removedBecause) : ""),
        organ: "spine", identityId: id ?? null,
        before: recording && before.length ? before.map((r) => `${r.section}: ${r.content}`).join("\n") : null,
      },
      linkFrom: before.map((r) => ({ table: "identity" as const, id: String(r.id) })),
    };
  }, because);

  // Archived rows leave search. One sweep covers a whole-section archive.
  if (changed) await bestEffort("Identity vector withdrawal", () => sweepCarriedVectors(env));

  return reply;
}

/**
 * What a removal keeps in the ledger under reasons_kept: the change_reason
 * when one is given, else the removal's own reason (required, so there is
 * always one). Both given and different, the removal's reason goes into
 * what the change says (removedBecause) and the change_reason is the
 * ledger's reason.
 */
function removalLedgerReason(changeReason: unknown, reason: unknown): { reason: string; removedBecause: string | null } {
  const own = String(reason).trim();
  const given = typeof changeReason === "string" && changeReason.trim() ? changeReason.trim() : null;
  if (!given) return { reason: own, removedBecause: null };
  return { reason: given, removedBecause: given === own ? null : own };
}
