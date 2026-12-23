/** small_joy: bank a small joy as it lands; it brightens PLAY and is a candidate for the night's dreaming. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, provenanceSql } from "../../memory/context";
import { receiptedWrite, releaseReceipt } from "../../memory/receipts";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import {
  DRIVES_EVENT_PAREN, DRIVES_JOY_NEEDS_BODY, DRIVES_JOY_BAD_CHARGE, DRIVES_JOY_FAILED, DRIVES_JOY_PERCEPTION,
  DRIVES_JOY_RECORDED, DRIVES_JOY_NOT_PLAY, SMALL_JOY_DESCRIPTION, SMALL_JOY_PARAMS,
} from "../../voice/drives";
import { clamp, fmt } from "./format";
import { readDriveContext } from "./context";
import { applyNudges, renderNudgeLines } from "./nudges";
import { notKept, refused } from "../../shared/call-trace";

// ============================================================
// small_joy — a joy banked. Inner ledger + PLAY nudge.
// ============================================================

export async function handleSmallJoy(env: Env, params: Record<string, unknown>): Promise<string> {
  const body = (params.body as string | undefined)?.trim();
  // about stays the free text it was; a list of names (links on) is read as things the joy is about (memory_entities, 0011),
  // and its names are the free text too, so the joy reads as it always did.
  const aboutReq = await aboutOf(env, params, "small_joy", true);
  if (typeof aboutReq === "string") return refused(aboutReq);
  const about = aboutReq && !aboutReq.quiet ? aboutReq.items.map((i) => i.name).join(", ")
    : typeof params.about === "string" ? params.about.trim() || undefined : undefined;
  const chargeRaw = (params.charge as number | undefined) ?? 0.4;

  if (!body) return refused(DRIVES_JOY_NEEDS_BODY);
  if (typeof chargeRaw !== "number" || !Number.isFinite(chargeRaw)) {
    return refused(DRIVES_JOY_BAD_CHARGE);
  }
  const charge = clamp(chargeRaw, 0, 1);

  const now = new Date();
  const prov = await provenanceSql(env, mcpContext({ knownAs: "lived" }));
  const entry = (await receiptedWrite(env, async (db) => {
    const row = await db.one(`
      INSERT INTO inner_entries (kind, body, about, charge${prov.columns})
      VALUES ('small_joy', $1, $2, $3${prov.marks(4)})
      RETURNING id
    `, [body, about ?? null, charge, ...prov.values]);
    if (!row) await releaseReceipt(db);
    return row;
  })) as { id: number | string } | null;
  if (!entry) return notKept(DRIVES_JOY_FAILED);
  const entryId = Number(entry.id);

  const ctx = await readDriveContext(env, now);
  const { moved, skipped, warnings, eventId } = await applyNudges(
    env,
    ctx,
    [{ drive: "play", intensity: charge * 0.4, direction: "up" }],
    DRIVES_JOY_PERCEPTION(body),
    "joy"
  );

  let out = DRIVES_JOY_RECORDED(entryId, body, about, fmt(charge));
  if (moved.length > 0) {
    out += renderNudgeLines(moved);
    if (eventId !== null) out += DRIVES_EVENT_PAREN(eventId);
  } else if (skipped.length > 0) {
    out += DRIVES_JOY_NOT_PLAY;
  }
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out + await linkAbout(env, mcpContext({ knownAs: "lived" }), [{ table: "inner_entries", id: String(entryId) }], aboutReq);
}

export const SMALL_JOY_TOOL: MCPToolDefinition = {
  name: "small_joy",
  description: SMALL_JOY_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      body: { type: "string", description: SMALL_JOY_PARAMS.body },
      about: { type: "string", description: SMALL_JOY_PARAMS.about },
      charge: { type: "number", description: SMALL_JOY_PARAMS.charge }
    },
    required: ["body"]
  }
};
