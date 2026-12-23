/** What the compass verbs share: the self-ledger write for an act on a compass row, the row shape, the lookup by content, and the provenance edge a refusal or a hold leaves. */

import type { Env } from "../../types";
import { mcpContext } from "../../memory/context";
import { withSelfChange, type LedgerDoor, type VerbOutcome } from "../../memory/self";
import { becauseOf } from "../../memory/links";
import type { Q } from "../../db";
import { COMPASS_SOURCE_BAD_ID, COMPASS_SOURCE_MISSING } from "../../voice/compass";
import { refused } from "../../shared/call-trace";

// The mind's own act: a ledger row it writes is lived.
export const selfCtx = () => mcpContext({ knownAs: "lived" });

/**
 * withSelfChange for a compass verb, with its because (batch L): read and
 * checked before anything is written, and linked from the compass row the
 * act named or touched (the one its change names), so a verb that found no
 * row links nothing.
 */
export async function compassAct(
  env: Env,
  params: Record<string, unknown>,
  tool: string,
  body: (door: LedgerDoor) => Promise<VerbOutcome>,
): Promise<string> {
  const because = await becauseOf(env, params, tool);
  if (typeof because === "string") return refused(because);
  return withSelfChange(env, selfCtx(), params.change_reason, async (door) => {
    const out = await body(door);
    const id = out.change?.compassId;
    return id ? { ...out, linkFrom: [{ table: "compass" as const, id: String(id) }] } : out;
  }, because);
}

export interface CompassRow {
  id: number;
  kind: string;
  content: string;
  weight: number;
  asserted_count: number;
  last_asserted_at: string | null;
  source_identity_id: number | null;
  created_at: string;
  provenance_count: number;
}

/**
 * The row whose content is `content`, case-insensitively (an exact spelling
 * first, if two rows differ only in case). The one lookup compass_assert's
 * dispatch, its assert and its create all use, so a row that exists in any
 * case is asserted, never created again.
 */
export async function findCompassByContent(
  db: Q,
  content: string,
): Promise<{ id: number; content: string } | null> {
  const wanted = content.trim();
  const row = await db.one(`SELECT id, content FROM compass WHERE LOWER(content) = LOWER($1) ORDER BY (content = $1) DESC, id ASC LIMIT 1`, [wanted]);
  return row ? { id: Number(row.id), content: String(row.content) } : null;
}

/** How many times an act's edge is tried when another act took its number first. */
export const ACT_EDGE_TRIES = 3;

/**
 * Tracker r17: a refusal or a hold, kept as its own compass_provenance edge
 * (source_type 'thread'). Its source_id is the epoch second, as it always
 * was, unless an edge of this compass already holds that second or a later
 * one: then it is the next number past the newest. Two acts in one second
 * shared a key under UNIQUE (compass_id, source_type, source_id), and the
 * second was lost ("persisting the refusal reason FAILED"); now both are
 * kept, in the order they came. The number is read and written in one
 * statement; an act racing this one that takes it first (23505) is met by
 * reading again, up to ACT_EDGE_TRIES times. Real thread ids are far below
 * the epoch range, so a real thread edge of compass_assert is never the
 * newest, nor ever taken. The id of the edge, or null when no row came back.
 * Since 0024 the edge also says what it is (act: refused or held), and a real
 * thread edge keeps the thread's text id in thread_id with no source_id, so
 * it never takes part in this numbering.
 */
export async function insertActEdge(
  db: LedgerDoor["db"],
  attempt: LedgerDoor["attempt"],
  compassId: number,
  reason: string,
  strength: number,
  act: "refused" | "held",
): Promise<{ id: number } | null> {
  const second = Math.floor(Date.now() / 1000);
  for (let tried = 1; ; tried++) {
    try {
      return (await attempt(() => db.one(`
        INSERT INTO compass_provenance (compass_id, source_type, source_id, reason, strength, act)
        SELECT $1::int, 'thread', GREATEST($2::int, COALESCE(MAX(p.source_id) + 1, $2::int)), $3::text, $4::double precision, $5::text
        FROM compass_provenance p
        WHERE p.compass_id = $1::int AND p.source_type = 'thread' AND p.source_id >= $2::int
        RETURNING id
      `, [compassId, second, reason, strength, act]))) as { id: number } | null;
    } catch (e) {
      if ((e as { code?: string } | undefined)?.code !== "23505" || tried >= ACT_EDGE_TRIES) throw e;
    }
  }
}

/** The table each provenance source_type names. */
const SOURCE_TABLES: Record<string, string> = {
  observation: "observations", journal: "journals", image: "images", event: "events", thread: "threads",
};

/** What an attempt at an assertion's source edge came to: kept (with the id as said back), or why not. */
export type SourceEdge = { kept: true; id: string } | { kept: false; message: string };

/**
 * The edge tying an assertion (or a new row) to its source, checked first (audit 27 Nov 2026, regions' tools
 * finding 5). A thread is named by its own text id and kept in thread_id (migration 0024); every other source by its
 * row id in source_id, as before. The source must exist: an id that names no row is said, and no edge is written
 * (it used to be kept, pointing at nothing). The same source named again strengthens the one edge. A failed insert
 * throws, as before, for the caller to say.
 */
export async function insertSourceEdge(
  db: LedgerDoor["db"],
  attempt: LedgerDoor["attempt"],
  compassId: number,
  sourceType: string,
  rawId: unknown,
  reason: string | null,
): Promise<SourceEdge> {
  const table = SOURCE_TABLES[sourceType];
  if (sourceType === "thread") {
    const id = typeof rawId === "string" ? rawId.trim() : typeof rawId === "number" ? String(rawId) : "";
    if (!id) return { kept: false, message: COMPASS_SOURCE_BAD_ID(sourceType) };
    if (!(await db.one(`SELECT 1 AS present FROM threads WHERE id = $1`, [id]))) {
      return { kept: false, message: COMPASS_SOURCE_MISSING(sourceType, id) };
    }
    await attempt(() => db.exec(`
      INSERT INTO compass_provenance (compass_id, source_type, thread_id, reason, strength)
      VALUES ($1, 'thread', $2, $3, 1.0)
      ON CONFLICT (compass_id, thread_id) WHERE thread_id IS NOT NULL DO UPDATE
      SET reason = COALESCE(EXCLUDED.reason, compass_provenance.reason),
          strength = GREATEST(compass_provenance.strength, EXCLUDED.strength)
    `, [compassId, id, reason]));
    return { kept: true, id };
  }
  const n = typeof rawId === "string" && /^\d+$/.test(rawId.trim()) ? Number(rawId.trim()) : rawId;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0 || n > 2147483647) {
    return { kept: false, message: COMPASS_SOURCE_BAD_ID(sourceType) };
  }
  if (!(await db.one(`SELECT 1 AS present FROM ${table} WHERE id = $1::bigint`, [n]))) {
    return { kept: false, message: COMPASS_SOURCE_MISSING(sourceType, String(n)) };
  }
  await attempt(() => db.exec(`
    INSERT INTO compass_provenance (compass_id, source_type, source_id, reason, strength)
    VALUES ($1, $2, $3, $4, 1.0)
    ON CONFLICT (compass_id, source_type, source_id) DO UPDATE
    SET reason = COALESCE(EXCLUDED.reason, compass_provenance.reason),
        strength = GREATEST(compass_provenance.strength, EXCLUDED.strength)
  `, [compassId, sourceType, n, reason]));
  return { kept: true, id: String(n) };
}
