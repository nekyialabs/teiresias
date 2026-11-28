/**
 * Dreams through the write layer (phase 3, the dream pass's move).
 *
 * A dream is derived: the daemon made it from fragments of other rows, so it
 * is written as known_as 'derived', written_by 'daemon:dream:<composed_by>'
 * (the voice that dreamt, or 'template'), with one citations row per
 * fragment it parsed (role 'fragment'), in one transaction. That is the
 * shape the step 5 backfill gave every older dream, so a reader never has
 * to tell the two apart.
 *
 * The latent record (dreams.fragments) is marked too. Simon, 26 Sep: "Mark
 * the latent record too." Each fragment carries known_as, read from the row
 * it cites inside the same transaction, so a reader can say "from 7
 * memories: 5 lived, 1 told, 1 made by the daemon" without a join. A
 * fragment whose row has no known_as (an entity, which has no provenance
 * block, or a row deleted since it was embedded) is marked null. The
 * manifest composer is not touched: Simon words that instruction himself
 * (see DREAM_PROVENANCE_NOTE in daemon/dream-compose.ts).
 *
 * Embeddings are the caller's, after this returns.
 */

import type { Env } from "../types";
import { daemonContext, provenanceColumns, type KnownAs } from "./context";
import { insertDerived, type Citation } from "./derive";
import { withTx } from "./tx";
import { FRAGMENT_UNMARKED, RECURRENCE_COUNTED_OLD, RECURRENCE_RETURNS, RECURRENCE_COUNTED_V2 } from "../voice/dreams";
import { marks } from "../db";
import { purgeLandingsCiting } from "./landing-log";

// The vector id shapes a dream fragment can carry (src/vectors.ts). The
// observation id is the second number; the first is the entity it was
// filed under when embedded.
const FRAGMENT_ID_SHAPES: Array<[RegExp, string]> = [
  [/^obs-\d+-(\d+)$/, "observations"],
  [/^journal-(\d+)$/, "journals"],
  [/^img-(\d+)$/, "images"],
  [/^entity-(\d+)$/, "entities"],
  [/^identity-(\d+)$/, "identity"],
  [/^dream-(\d+)$/, "dreams"],
  [/^thread-(.+)$/, "threads"],
  [/^event-(\d+)$/, "events"],
];

/** The row a fragment's vector id points at, or null for an id of no known shape. */
export function parseFragmentId(raw: string): { table: string; id: string } | null {
  const shape = FRAGMENT_ID_SHAPES.find(([re]) => re.test(raw));
  return shape ? { table: shape[1], id: raw.match(shape[0])![1] } : null;
}

// Cited tables that carry known_as (0027). entities has no provenance block.
const KNOWN_AS_TABLES = new Set(["observations", "journals", "images", "identity", "threads", "dreams", "events"]);

/** One fragment of the latent record, as dreams.fragments stores it. */
export interface LatentFragment {
  type: string;
  id: string;
  score: number;
  content: string;
  entity?: string;
  /** How the cited row is known; null when it has none. Absent on dreams from before the move. */
  known_as?: KnownAs | null;
}

/** The rule that counted a dream as recurring (0044, forgetting H): the one in daemon/dream-processing.ts. */
export type RecurrenceFormula = "v2";

/** The dream's own columns, apart from fragments and the provenance block. */
export interface DreamInput {
  dream_date: string;
  content: string;
  emotional_seed: string;
  recurring_dream_id: number | null;
  recurrence_count: number;
  composed_by: string;
  /** The rule its recurrence was looked for by. Left out, the row carries none. */
  recurrence_formula?: RecurrenceFormula;
}

export interface WrittenDream {
  id: number;
  /** The latent record as stored, each fragment marked. */
  fragments: LatentFragment[];
  /** Fragment ids of no known shape: stored in the latent record, not cited. */
  unparseable: string[];
}

/**
 * Write one dream, its marked latent record and its citations in one
 * transaction. The pass is recorded as 'daemon:dream:<composed_by>', which
 * derived_must_cite reads as the 'dream' pass.
 */
export async function writeDream(env: Env, dream: DreamInput, fragments: LatentFragment[]): Promise<WrittenDream> {
  const ctx = daemonContext(`dream:${dream.composed_by}`);
  return withTx(env, async (tx) => {
    const citations: Citation[] = [];
    const unparseable: string[] = [];
    const marked: LatentFragment[] = [];
    for (const f of fragments) {
      const target = parseFragmentId(f.id);
      if (target) citations.push({ sourceTable: target.table, sourceId: target.id, role: "fragment" });
      else unparseable.push(f.id);
      let knownAs: KnownAs | null = null;
      if (target && KNOWN_AS_TABLES.has(target.table)) {
        const row = await tx.one(`SELECT known_as FROM ${target.table} WHERE id::text = $1`, [target.id]);
        knownAs = (row?.known_as as KnownAs | null | undefined) ?? null;
      }
      marked.push({ ...f, known_as: knownAs });
    }

    const row: Record<string, unknown> = { ...dream, fragments: JSON.stringify(marked) };
    if (row.recurrence_formula === undefined) delete row.recurrence_formula;
    let id: number;
    if (citations.length > 0) {
      id = await insertDerived(tx, ctx, "dreams", row, citations);
    } else {
      // No fragment could be cited (every id of an unknown shape). The night
      // still dreams: the row lands derived and uncited, the parity check
      // reports it, and derived_must_cite refuses it once the dream pass is
      // switched on there.
      const own = Object.keys(row) as Array<keyof typeof row>;
      const prov = provenanceColumns(ctx, "derived");
      const columns = [...own, ...prov.columns];
      const inserted = await tx.one<{ id: number }>(
        `INSERT INTO dreams (${columns.join(", ")}) VALUES (${marks(columns.length)}) RETURNING id`,
        [...own.map((c) => row[c]), ...prov.values],
      );
      id = Number(inserted?.id ?? 0);
    }
    return { id: Number(id), fragments: marked, unparseable };
  });
}

/** Delete one dream and the citations it made, together. Returns how many dreams it deleted (0 or 1). */
export async function deleteDream(env: Env, id: number): Promise<number> {
  return withTx(env, async (tx) => {
    await tx.exec(`DELETE FROM citations WHERE derived_table = 'dreams' AND derived_id = $1`, [id]);
    await purgeLandingsCiting(tx, [{ table: "dreams", id }]);
    const result = await tx.exec(`DELETE FROM dreams WHERE id = $1`, [id]);
    return result ?? 0;
  });
}

// How a reader names each mark, in the order it lists them. unknown and
// unmarked carry no badge of their own (Simon: "backfill as unknown with no
// badge"); they are counted together at the end, so the parts always add up
// to the total (Ghost, 2 Oct: "from 7 memories: 1 told, 2 inferred" left four
// unaccounted for).
const MARK_WORDS: ReadonlyArray<[KnownAs, string]> = [
  ["lived", "lived"],
  ["told", "told"],
  ["read", "read"],
  ["inferred", "inferred"],
  ["derived", "made by the daemon"],
];

/**
 * How orient names a recurrence: a dream not labelled 'v2' was counted the
 * old way; for a v2 one, the dream it returned to and how many nights back it
 * was (daemon/dream-processing.ts readReturnedTo), when known.
 */
export function recurrenceCountedBy(formula: unknown, nights?: number | null): string {
  if (formula !== "v2") return RECURRENCE_COUNTED_OLD;
  return nights != null ? RECURRENCE_RETURNS(nights) : RECURRENCE_COUNTED_V2;
}

/**
 * "from 7 memories: 5 lived, 1 told, 1 made by the daemon", from a latent
 * record, with the rest counted as "N with no mark" so the parts add up to
 * the total. Null for a dream written before the move (no fragment is
 * marked): nothing is said rather than something guessed.
 */
export function describeFragmentProvenance(fragments: ReadonlyArray<{ known_as?: string | null }>): string | null {
  if (!fragments.some((f) => "known_as" in f)) return null;
  const counts = new Map<string, number>();
  for (const f of fragments) if (f.known_as) counts.set(f.known_as, (counts.get(f.known_as) ?? 0) + 1);
  const named = MARK_WORDS.filter(([k]) => counts.has(k));
  const parts = named.map(([k, word]) => `${counts.get(k)} ${word}`);
  const unmarked = fragments.length - named.reduce((n, [k]) => n + counts.get(k)!, 0);
  if (unmarked > 0) parts.push(`${unmarked} ${FRAGMENT_UNMARKED}`);
  const total = `from ${fragments.length} ${fragments.length === 1 ? "memory" : "memories"}`;
  return `${total}: ${parts.join(", ")}`;
}
