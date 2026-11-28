/**
 * Derived rows and their citations, in one transaction (phase 3 step 4).
 *
 * Cite, don't assert: a row a pass derived from other rows (a consolidation
 * gist, a reflection, a dream, a proposal the mind accepted) is written with
 * known_as 'derived' and at least one citations row saying what it came
 * from. derived_must_cite (0027) is a deferred constraint trigger, checked at
 * COMMIT, so the row and its citations must share a transaction: that is
 * what this module is for. The daemon passes move onto it in the second half
 * of step 4; the trigger is enabled per pass only after that.
 *
 * Embeddings for a derived row are the caller's, after this returns.
 */

import type { Env } from "../types";
import { provenanceColumns, type WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { marks } from "../db";

/** Tables a derived row can live in (the ones derived_must_cite watches). */
export type DerivedTable = "observations" | "journals" | "dreams";
const DERIVED_TABLES: ReadonlySet<string> = new Set<DerivedTable>(["observations", "journals", "dreams"]);

/**
 * The daemon passes that write their derived row and its citations inside
 * one withTx, with the table each writes, in the order derived_must_cite is
 * switched on for them (design step 12, scripts/maintenance/tighten.ts). A pass
 * joins this list only once it writes that way: the trigger is deferred to
 * COMMIT, so a pass that inserts its citations in another transaction would
 * be refused every time.
 */
export const CITING_PASSES = [
  { pass: "consolidation", table: "observations" }, // daemon/consolidation.ts
  { pass: "reflection", table: "journals" },        // daemon/reflection.ts
  { pass: "dream", table: "dreams" },               // memory/dreams.ts, from daemon/dream-processing.ts
] as const;
export type CitingPass = (typeof CITING_PASSES)[number]["pass"];

export type CitationRole = "summarizes" | "reflects_on" | "fragment" | "inferred_from" | "gathered_from" | "proposed_by";

export interface Citation {
  sourceTable: string;
  /** TEXT in the table: threads.id and vault chunk ids are not integers. */
  sourceId: string | number;
  role: CitationRole;
}

// Column names are interpolated into SQL, so they must be plain identifiers.
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
// The provenance block is the context's to set, never the row's.
const PROVENANCE = new Set(["known_as", "written_by", "channel", "landing_id", "provenance_basis"]);

/**
 * Insert one derived row and its citations on an open transaction. `row` is
 * the legacy columns (content, source, journal_type, ...); known_as is
 * always 'derived' and written_by is ctx.actor, which is also the pass
 * recorded on each citation. Returns the new row's id.
 */
export async function insertDerived(
  tx: Tx,
  ctx: WriteContext,
  table: DerivedTable,
  row: Record<string, unknown>,
  citations: Citation[]
): Promise<number> {
  if (!DERIVED_TABLES.has(table)) throw new Error(`insertDerived: '${table}' does not hold derived rows`);
  if (citations.length === 0) throw new Error(`insertDerived: a derived ${table} row must cite at least one source`);
  const own = Object.keys(row);
  for (const column of own) {
    if (!IDENTIFIER.test(column)) throw new Error(`insertDerived: bad column name '${column}'`);
    if (PROVENANCE.has(column)) throw new Error(`insertDerived: '${column}' comes from the WriteContext, not the row`);
  }

  const prov = provenanceColumns(ctx, "derived");
  const columns = [...own, ...prov.columns];
  const inserted = await tx.one<{ id: number }>(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${marks(columns.length)}) RETURNING id`,
    [...own.map((c) => row[c]), ...prov.values],
  );
  const id = Number(inserted?.id ?? 0);

  for (const c of citations) {
    await tx.exec(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING`, [table, id, c.sourceTable, String(c.sourceId), c.role, ctx.actor]);
  }
  return id;
}

/** insertDerived in its own transaction: the row and its citations land together or not at all. */
export async function writeDerived(
  env: Env,
  ctx: WriteContext,
  table: DerivedTable,
  row: Record<string, unknown>,
  citations: Citation[]
): Promise<number> {
  return withTx(env, (tx) => insertDerived(tx, ctx, table, row, citations));
}
