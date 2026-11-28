/**
 * Identity (spine) rows through the write layer: the /api/identity and
 * /api/spine doors, moved out of http/handlers/identity.ts in phase 3 step 4.
 * spine_amend and ritual_tend's identity_addition keep their own inserts
 * until the self step (design step 9) gives them self_changes.
 *
 * Carried vectors are synced after the row is written, best-effort, as before.
 */

import type { Env } from "../types";
import { bestEffort, sweepCarriedVectors, syncIdentityVector } from "../shared/carried-vectors";
import { provenanceColumns, type WriteContext } from "./context";
import { withTx } from "./tx";
import { takeReceipt } from "./receipts";
import { dbOf, marks } from "../db";

export interface IdentityInput {
  section: unknown;
  content: unknown;
  weight?: unknown;
  connections?: unknown;
}

/** Insert one identity row (weight 1.0 and no connections unless given). Returns its id. */
export async function insertIdentity(env: Env, ctx: WriteContext, input: IdentityInput): Promise<number> {
  const id = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried POST is not written twice.
    await takeReceipt(tx);
    const prov = provenanceColumns(ctx);
    const columns = ["section", "content", "weight", "connections", ...prov.columns];
    const inserted = await tx.one<{ id: number }>(
      `INSERT INTO identity (${columns.join(", ")}) VALUES (${marks(columns.length)}) RETURNING id`,
      [input.section, input.content, input.weight || 1.0, input.connections || null, ...prov.values],
    );
    return Number(inserted?.id ?? 0);
  });
  if (id) await bestEffort(`Identity vector for ${id}`, () => syncIdentityVector(env, id));
  return id;
}

/**
 * Rewrite every row in a section (the HTTP PUT has always been by section).
 * An edit changes what the rows say, not how they were known.
 */
export async function updateIdentitySection(env: Env, section: string, input: Omit<IdentityInput, "section">): Promise<void> {
  await dbOf(env).exec(
// A weight not sent is the weight the rows have: it is kept, not set to nothing.
    "UPDATE identity SET content = $1, weight = COALESCE($2, weight), connections = $3 WHERE section = $4", [input.content, input.weight ?? null, input.connections || null, section]);
  // The update is by section, so every row in it may carry new content.
  await bestEffort(`Identity vectors for ${section}`, async () => {
    const rows = await dbOf(env).many("SELECT id FROM identity WHERE section = $1", [section]);
    for (const r of rows) await syncIdentityVector(env, Number(r.id));
  });
}

/** Soft-archive a section: identity rows fade, they don't vanish. Returns how many rows it archived. */
export async function archiveIdentitySection(env: Env, section: string): Promise<number> {
  const result = await dbOf(env).exec("UPDATE identity SET archived_at = NOW() WHERE section = $1 AND archived_at IS NULL", [section]);
  await bestEffort("Identity vector withdrawal", () => sweepCarriedVectors(env));
  return result ?? 0;
}
