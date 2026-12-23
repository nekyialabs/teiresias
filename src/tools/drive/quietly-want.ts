/** quietly_want: name a small want as it surfaces; it stays open until want_met. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, provenanceSql } from "../../memory/context";
import { receiptedWrite, releaseReceipt } from "../../memory/receipts";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import {
  DRIVES_EVENT_PAREN, DRIVES_WANT_NEEDS_BODY, DRIVES_WANT_BAD_CHARGE, DRIVES_WANT_FAILED, DRIVES_WANT_PERCEPTION,
  DRIVES_WANT_RECORDED, DRIVES_WANT_NOT_SEEKING, DRIVES_WANT_STAYS_OPEN, QUIETLY_WANT_DESCRIPTION,
  QUIETLY_WANT_PARAMS,
} from "../../voice/drives";
import { clamp, fmt } from "./format";
import { readDriveContext } from "./context";
import { applyNudges, renderNudgeLines } from "./nudges";
import { notKept, refused } from "../../shared/call-trace";

// ============================================================
// quietly_want — appetite, noticed. Inner ledger + SEEKING nudge.
// ============================================================

export async function handleQuietlyWant(env: Env, params: Record<string, unknown>): Promise<string> {
  const body = (params.body as string | undefined)?.trim();
  // about stays the free text it was; a list of names (links on) is read as things the want is about (memory_entities, 0011),
  // and its names are the free text too, so the want reads as it always did.
  const aboutReq = await aboutOf(env, params, "quietly_want", true);
  if (typeof aboutReq === "string") return refused(aboutReq);
  const about = aboutReq && !aboutReq.quiet ? aboutReq.items.map((i) => i.name).join(", ")
    : typeof params.about === "string" ? params.about.trim() || undefined : undefined;
  const chargeRaw = (params.charge as number | undefined) ?? 0.4;

  if (!body) return refused(DRIVES_WANT_NEEDS_BODY);
  if (typeof chargeRaw !== "number" || !Number.isFinite(chargeRaw)) {
    return refused(DRIVES_WANT_BAD_CHARGE);
  }
  const charge = clamp(chargeRaw, 0, 1);

  const now = new Date();
  // Entry first — the want is the record; the gauge nudge is its echo.
  // A first-person verb, so lived (design.json tool_surface).
  const prov = await provenanceSql(env, mcpContext({ knownAs: "lived" }));
  const entry = (await receiptedWrite(env, async (db) => {
    const row = await db.one(`
      INSERT INTO inner_entries (kind, body, about, charge${prov.columns})
      VALUES ('quiet_want', $1, $2, $3${prov.marks(4)})
      RETURNING id
    `, [body, about ?? null, charge, ...prov.values]);
    if (!row) await releaseReceipt(db);
    return row;
  })) as { id: number | string } | null;
  if (!entry) return notKept(DRIVES_WANT_FAILED);
  const entryId = Number(entry.id);

  // SEEKING feels it — same code path as drive_perceive (spec §1.4).
  const ctx = await readDriveContext(env, now);
  const { moved, skipped, warnings, eventId } = await applyNudges(
    env,
    ctx,
    [{ drive: "seeking", intensity: charge * 0.5, direction: "up" }],
    DRIVES_WANT_PERCEPTION(body),
    "want"
  );

  let out = DRIVES_WANT_RECORDED(entryId, body, about, fmt(charge));
  if (moved.length > 0) {
    out += renderNudgeLines(moved);
    if (eventId !== null) out += DRIVES_EVENT_PAREN(eventId);
  } else if (skipped.length > 0) {
    out += DRIVES_WANT_NOT_SEEKING;
  }
  out += DRIVES_WANT_STAYS_OPEN;
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out + await linkAbout(env, mcpContext({ knownAs: "lived" }), [{ table: "inner_entries", id: String(entryId) }], aboutReq);
}

export const QUIETLY_WANT_TOOL: MCPToolDefinition = {
  name: "quietly_want",
  description: QUIETLY_WANT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      body: { type: "string", description: QUIETLY_WANT_PARAMS.body },
      about: { type: "string", description: QUIETLY_WANT_PARAMS.about },
      charge: { type: "number", description: QUIETLY_WANT_PARAMS.charge }
    },
    required: ["body"]
  }
};
