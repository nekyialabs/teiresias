/**
 * ritual_tend {action: 'declare'}: the mind says how it knows rows it
 * already holds (review of 29 Sep item 11). Simon chose to re-declare the
 * GPT-era vault himself, in batches, rather than have a script promote it;
 * this is the verb.
 *
 *   - Up to DECLARE_MAX ids, all of one table: observations or journals.
 *   - how_known: lived | told (needs told_by) | read (told_by: what was
 *     read) | inferred. Never derived, never unknown.
 *   - Each row gets known_as, told_by_entity_id / told_by_note (a teller by
 *     exact entity name, else a note; cleared for lived and inferred), and
 *     written_by 'self:tend'.
 *   - provenance_basis keeps what it was before, so it can be undone:
 *     'declared-from:<old known_as>' ('null' when it had none), then
 *     '; written-by:<who wrote the row>' (its written_by before the first
 *     declaration, carried over when a row is declared again, 'null' when
 *     it had none), then '; note: <note>' when one is given. Undo, per table:
 *       UPDATE observations
 *       SET known_as = NULLIF(substring(provenance_basis FROM '^declared-from:([a-z]+)'), 'null'),
 *           written_by = NULLIF(substring(provenance_basis FROM '^declared-from:[a-z]+; written-by:([^;]*)'), 'null')
 *       WHERE provenance_basis LIKE 'declared-from:%' AND id IN (...);
 *     (the teller columns are not restored: the reply names what each row
 *     was.)
 *   - Derived rows are never touched: a daemon's row (known_as derived,
 *     written_by daemon:*, a consolidated gist, a reflection) refuses the
 *     whole batch, by id.
 *   - One transaction: every row or none. A self_change (kind
 *     DECLARE_CHANGE_KIND) is recorded in it only when change_reason is
 *     given and the self is anchored (the keep list: a self_change only
 *     with a reason).
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { sourceOf } from "./source-of";
import { insertSelfChange, readSelf } from "./self";
import { withTx } from "./tx";
import { DECLARE_MAX, DECLARE_HOW_KNOWN, DECLARE_CHANGE_KIND } from "../shared/constants";
import {
  DECLARE_CHANGE_WHAT, TEND_DECLARE_BAD_TABLE, TEND_DECLARE_NEEDS_IDS, TEND_DECLARE_BAD_IDS, TEND_DECLARE_TOO_MANY,
  TEND_DECLARE_BAD_HOW_KNOWN, TEND_DECLARE_TOLD_NEEDS_TOLD_BY, TEND_DECLARE_TOLD_BY_GOES_WITH, TEND_DECLARE_ONLY_MIND,
  TEND_DECLARE_NO_SUCH, TEND_DECLARE_DERIVED,
} from "../voice/tend";
const DECLARE_TABLES = ["observations", "journals"] as const;
export type DeclareTable = (typeof DECLARE_TABLES)[number];

/** Why a declaration was not kept. Nothing was written. */
export class DeclareRefused extends Error {}

export interface DeclareInput {
  ids?: unknown;
  table?: unknown;
  howKnown?: unknown;
  toldBy?: unknown;
  note?: unknown;
  changeReason?: unknown;
}

export interface DeclareResult {
  table: DeclareTable;
  ids: number[];
  howKnown: string;
  toldBy: string | null;
  /** What the rows were before, by known_as ('null' for none), with their ids. */
  before: Array<{ knownAs: string; ids: number[] }>;
  /** The self change kept, or null. */
  changeId: number | null;
  /** change_reason was given but the mind has no anchor, so no change was kept. */
  notAnchored: boolean;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function validate(input: DeclareInput): { table: DeclareTable; ids: number[]; how: string; toldBy: string | null; note: string | null } {
  const table = (input.table ?? "observations") as DeclareTable;
  if (!(DECLARE_TABLES as readonly unknown[]).includes(table)) {
    throw new DeclareRefused(TEND_DECLARE_BAD_TABLE(DECLARE_TABLES.join(", ")));
  }
  if (!Array.isArray(input.ids) || !input.ids.length) throw new DeclareRefused(TEND_DECLARE_NEEDS_IDS);
  const ids = [...new Set(input.ids.map((v) => (typeof v === "string" && v.trim() ? Number(v) : v)))];
  const bad = ids.filter((v) => !(typeof v === "number" && Number.isInteger(v) && v > 0));
  if (bad.length) throw new DeclareRefused(TEND_DECLARE_BAD_IDS(bad.map((b) => JSON.stringify(b)).join(", ")));
  if (ids.length > DECLARE_MAX) throw new DeclareRefused(TEND_DECLARE_TOO_MANY(ids.length));
  const how = input.howKnown;
  if (typeof how !== "string" || !(DECLARE_HOW_KNOWN as readonly string[]).includes(how)) {
    throw new DeclareRefused(TEND_DECLARE_BAD_HOW_KNOWN);
  }
  const toldBy = text(input.toldBy);
  if (how === "told" && !toldBy) throw new DeclareRefused(TEND_DECLARE_TOLD_NEEDS_TOLD_BY);
  if (toldBy && how !== "told" && how !== "read") throw new DeclareRefused(TEND_DECLARE_TOLD_BY_GOES_WITH);
  return { table, ids: ids as number[], how, toldBy, note: text(input.note) };
}

/**
 * Declare how the mind knows the given rows. ctx is the mind's (written_by
 * 'self:tend'). Throws DeclareRefused when it cannot be kept; nothing is
 * written then.
 */
export async function declareKnown(env: Env, ctx: WriteContext, input: DeclareInput): Promise<DeclareResult> {
  const { table, ids, how, toldBy, note } = validate(input);
  if (!ctx.actor.startsWith("self")) throw new DeclareRefused(TEND_DECLARE_ONLY_MIND);
  const reason = text(input.changeReason);
  const self = reason ? await readSelf(env) : null;

  const derivedShape = table === "observations"
    ? `source IS NOT DISTINCT FROM 'consolidated'`
    : `journal_type IS NOT DISTINCT FROM 'reflection'`;

  return await withTx(env, async (tx) => {
    const found = ((await tx.many(`
      SELECT id, known_as,
             (known_as IS NOT DISTINCT FROM 'derived' OR COALESCE(written_by, '') LIKE 'daemon:%' OR ${derivedShape}) AS derived
      FROM ${table} WHERE id = ANY($1::bigint[])
      ORDER BY id FOR UPDATE
    `, [ids]))) as Array<{ id: unknown; known_as: string | null; derived: boolean }>;

    const have = new Set(found.map((r) => Number(r.id)));
    const missing = ids.filter((id) => !have.has(id));
    if (missing.length) throw new DeclareRefused(TEND_DECLARE_NO_SUCH(table, missing.map((m) => `#${m}`).join(", ")));
    const derived = found.filter((r) => r.derived).map((r) => Number(r.id));
    if (derived.length) {
      throw new DeclareRefused(TEND_DECLARE_DERIVED(derived.map((d) => `#${d}`).join(", "), derived.length));
    }

    const byBefore = new Map<string, number[]>();
    for (const r of found) {
      const k = r.known_as ?? "null";
      byBefore.set(k, [...(byBefore.get(k) ?? []), Number(r.id)]);
    }

    const who = await sourceOf(tx, how, toldBy);
    await tx.exec(`
      UPDATE ${table}
      SET known_as = $1, told_by_entity_id = $2, told_by_note = $3, written_by = $4,
          provenance_basis = 'declared-from:' || COALESCE(known_as, 'null')
            || '; written-by:' || COALESCE(
                 CASE WHEN provenance_basis LIKE 'declared-from:%'
                      THEN substring(provenance_basis FROM '^declared-from:[a-z]+; written-by:([^;]*)') END,
                 written_by, 'null')
            || COALESCE('; note: ' || $5::text, '')
      WHERE id = ANY($6::bigint[])
    `, [how, who.entityId, who.note, "self:tend", note, ids]);

    let changeId: number | null = null;
    if (reason && self?.state === "anchored") {
      changeId = await insertSelfChange(tx, { ...ctx, actor: "self:tend", knownAs: "lived", toldBy: null }, {
        kind: DECLARE_CHANGE_KIND, what: DECLARE_CHANGE_WHAT(ids.length, table, how), reason, organ: "ritual",
      });
    }

    return {
      table, ids: [...ids].sort((a, b) => a - b), howKnown: how, toldBy,
      before: [...byBefore].map(([knownAs, rowIds]) => ({ knownAs, ids: rowIds })),
      changeId, notAnchored: Boolean(reason) && self?.state !== "anchored",
    };
  });
}
