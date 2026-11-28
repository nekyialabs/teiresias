/**
 * The one way a row goes into daemon_proposals (Phase 2 D1, item 6).
 *
 * Ten writers put proposals in the queue (the co-surface and proximity pass,
 * lexicon words, identity additions, commitments, gists, gatherings, night
 * links, lessons, organ growths), each with its own INSERT. They are one
 * function now, so a column added to the table is added here, and a writer
 * names only what it sets: a column it leaves out keeps the table's default
 * (status 'pending', confidence 0.5, proposed_at now), exactly as an INSERT
 * that did not list it did.
 *
 * The queue's reading side (which proposals count toward a cap, which a closed
 * entity holds) is shared/held-proposals.ts.
 */

import type { Q } from "../db";

/** dbOf(env), a transaction (memory/tx.ts) or a receipted write's handle: anything that can run a statement. */
export type ProposalDb = Q;

export interface NewProposal {
  type: string;
  reason: string;
  fromObsId?: number | null;
  toObsId?: number | null;
  fromEntityId?: number | null;
  toEntityId?: number | null;
  /** lexicon_addition: the word. */
  lexiconTerm?: string;
  confidence?: number;
  /** 'pending' unless the writer says otherwise ('shadow', or 'expired' for a skipped lesson group). */
  status?: string;
  /** Stored as JSON. */
  detail?: unknown;
  /** ISO time; the table's now() when left out. */
  proposedAt?: string;
  /** ISO time, for a proposal written already resolved. */
  resolvedAt?: string;
  /** A night link offer of a pair that is not two observations (links rounds 4 and 5): the two ends, sorted (memory/link-ends.ts pairKeyOf). */
  pairKey?: string;
}

/** The columns a proposal can set, in the order they are written: its field, its column, and how the value is bound. */
const COLUMNS: ReadonlyArray<{ field: keyof NewProposal; column: string; cast?: string; json?: boolean }> = [
  { field: "type", column: "proposal_type" },
  { field: "fromObsId", column: "from_obs_id" },
  { field: "toObsId", column: "to_obs_id" },
  { field: "fromEntityId", column: "from_entity_id" },
  { field: "toEntityId", column: "to_entity_id" },
  { field: "lexiconTerm", column: "lexicon_term" },
  { field: "reason", column: "reason" },
  { field: "confidence", column: "confidence" },
  { field: "status", column: "status" },
  { field: "detail", column: "detail", cast: "::jsonb", json: true },
  { field: "proposedAt", column: "proposed_at", cast: "::timestamptz" },
  { field: "resolvedAt", column: "resolved_at", cast: "::timestamptz" },
  { field: "pairKey", column: "pair_key" },
];

/** Put a proposal in the queue; resolves to its id. A failed insert throws; each writer keeps its own answer to that. */
export async function insertProposal(db: ProposalDb, p: NewProposal): Promise<number> {
  const set = COLUMNS.filter((c) => p[c.field] !== undefined);
  const values = set.map((c) => (c.json ? JSON.stringify(p[c.field]) : p[c.field]));
  const row = await db.one(
    `INSERT INTO daemon_proposals (${set.map((c) => c.column).join(", ")})
     VALUES (${set.map((c, i) => `$${i + 1}${c.cast ?? ""}`).join(", ")})
     RETURNING id`,
    values,
  );
  return Number(row!.id);
}
