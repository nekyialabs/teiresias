/**
 * context_entries through the write layer: the /api/context doors, moved
 * out of http/handlers/context.ts in phase 3 step 4. (Named for the table;
 * context.ts is the WriteContext.) active_context (tools/active/context.ts)
 * keeps its own statements for now.
 */

import type { Env } from "../types";
import { provenanceColumns, type WriteContext } from "./context";
import { deleteRecorded } from "./removals";
import { withTx } from "./tx";
import { takeReceipt } from "./receipts";
import { dbOf, marks } from "../db";

export interface ContextEntryInput {
  id?: unknown;
  scope?: unknown;
  content: unknown;
  links?: unknown;
}

/** Insert one entry; the id is the caller's, or ctx-<ms> as before. Returns the id. */
export async function createContextEntry(env: Env, ctx: WriteContext, input: ContextEntryInput): Promise<string> {
  const id = String(input.id || `ctx-${Date.now()}`);
  await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried POST is not written twice.
    await takeReceipt(tx);
    const prov = provenanceColumns(ctx);
    const columns = ["id", "scope", "content", "links", ...prov.columns];
    await tx.exec(
      `INSERT INTO context_entries (${columns.join(", ")}) VALUES (${marks(columns.length)})`,
      [id, input.scope || "default", input.content, input.links || "[]", ...prov.values],
    );
  });
  return id;
}

/** Replace an entry's content. Provenance is how it was known, left as it is. */
export async function updateContextEntry(env: Env, id: string, content: unknown): Promise<void> {
  await dbOf(env).exec("UPDATE context_entries SET content = $1, updated_at = NOW() WHERE id = $2", [content, id]);
}

/** Delete one entry, recorded in the removals ledger (0038) by `actor`. */
export async function deleteContextEntry(env: Env, id: string, actor: string): Promise<void> {
  await deleteRecorded(dbOf(env), "DELETE FROM context_entries WHERE id = $1", [id], { table: "context_entries", rowId: id, actor });
}
