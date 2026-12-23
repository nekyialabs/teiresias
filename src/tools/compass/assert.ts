/** compass_assert: assert a compass row (counted, optionally tied to a source). With no id, new content and a kind, a new row is named. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, provenanceSql } from "../../memory/context";
import {
  ASSERTED, COMPASS_ASSERT_NEEDS_CONTENT, COMPASS_ASSERT_NEEDS_KIND, COMPASS_BAD_KIND, COMPASS_EXISTS,
  COMPASS_INSERT_FAILED, COMPASS_PROVENANCE_SKIPPED, COMPASS_EDGE_NOTE, COMPASS_EDGE_FAILED, COMPASS_CREATED,
  COMPASS_ASSERT_NEEDS_TARGET, COMPASS_NO_MATCH, COMPASS_ASSERTED_NOTE, COMPASS_BAD_SOURCE, COMPASS_EDGE_ADDED,
  COMPASS_ASSERT_DESCRIPTION, COMPASS_ASSERT_PARAMS,
} from "../../voice/compass";
import { VALID_KINDS, PROVENANCE_SOURCES } from "../../shared/constants";
import { findCompassByContent, compassAct, insertSourceEdge, type CompassRow } from "./act";
import { dbOf } from "../../db";
import { notKept, refused } from "../../shared/call-trace";

const sourceTypeIsThread = (params: Record<string, unknown>): boolean => params.source_type === "thread";

export async function handleCompassCreate(env: Env, params: Record<string, unknown>): Promise<string> {
  const content = (params.content as string | undefined)?.trim();
  const kind = (params.kind as string | undefined)?.trim();
  const weight = (params.weight as number | undefined) ?? 0.7;
  const sourceType = params.source_type as string | undefined;
  // A thread is named by its own text id (thread_id; audit 27 Nov 2026), every other source by its number.
  const sourceId = sourceTypeIsThread(params) ? (params.thread_id ?? params.source_id) as string | number | undefined : params.source_id as number | undefined;
  const reason = params.reason as string | undefined;

  if (!content) return refused(COMPASS_ASSERT_NEEDS_CONTENT);
  if (!kind) return refused(COMPASS_ASSERT_NEEDS_KIND);
  if (!VALID_KINDS.includes(kind)) return refused(COMPASS_BAD_KIND(kind));

  const prov = await provenanceSql(env, mcpContext());
  return compassAct(env, params, "compass_assert", async ({ db, attempt }) => {
    // Dedup against existing content (case-insensitive exact match).
    const existing = await findCompassByContent(db, content);

    if (existing) {
      return {
        reply: COMPASS_EXISTS(existing.id, existing.content),
        change: null,
      };
    }

    const inserted = await db.one<{ id: number }>(
      `INSERT INTO compass (kind, content, weight, asserted_count, last_asserted_at${prov.columns})
       VALUES ($1, $2, $3, 1, NOW()${prov.marks(4)})
       RETURNING id`,
      [kind, content, weight, ...prov.values],
    );

    if (!inserted) return { reply: notKept(COMPASS_INSERT_FAILED), change: null };

    // Optional provenance edge tying creation to a source.
    let provenanceMsg = "";
    if (sourceType && sourceId) {
      if (!PROVENANCE_SOURCES.includes(sourceType)) {
        provenanceMsg = COMPASS_PROVENANCE_SKIPPED(sourceType);
      } else {
        try {
          const edge = await insertSourceEdge(db, attempt, Number(inserted.id), sourceType, sourceId, reason ?? null);
          provenanceMsg = edge.kept ? COMPASS_EDGE_NOTE(sourceType, edge.id, reason ? ` — ${reason}` : "") : edge.message;
        } catch (e) {
          provenanceMsg = COMPASS_EDGE_FAILED(e instanceof Error ? e.message : String(e));
        }
      }
    }

    return {
      reply: COMPASS_CREATED(inserted.id, kind, content, provenanceMsg),
      change: { kind: "chose", what: `${kind}: ${content}`, organ: "compass", compassId: Number(inserted.id) },
    };
  });
}

export async function handleCompassAssert(env: Env, params: Record<string, unknown>): Promise<string> {
  const compassId = params.compass_id as number | undefined;
  const content = params.content as string | undefined;
  const sourceType = params.source_type as string | undefined;
  // A thread is named by its own text id (thread_id; audit 27 Nov 2026), every other source by its number.
  const sourceId = sourceTypeIsThread(params) ? (params.thread_id ?? params.source_id) as string | number | undefined : params.source_id as number | undefined;
  const reason = params.reason as string | undefined;

  if (!compassId && !content) {
    return refused(COMPASS_ASSERT_NEEDS_TARGET);
  }

  return compassAct(env, params, "compass_assert", async ({ db, attempt }) => {
    // Find by id, or by content match
    let row: CompassRow | null = null;
    if (compassId) {
      row = (await db.one(`SELECT * FROM compass WHERE id = $1`, [compassId])) as CompassRow | null;
    } else if (content) {
      const found = await findCompassByContent(db, content);
      row = found ? (await db.one(`SELECT * FROM compass WHERE id = $1`, [found.id])) as CompassRow | null : null;
    }

    if (!row) {
      return {
        reply: refused(COMPASS_NO_MATCH(compassId ? `id=${compassId}` : `content='${content?.slice(0, 60)}'`)),
        change: null,
      };
    }

    const updated = (await db.one(`
      UPDATE compass
      SET asserted_count = asserted_count + 1,
          last_asserted_at = NOW()
      WHERE id = $1
      RETURNING asserted_count
    `, [row.id])) as { asserted_count: number | null } | null;
    const count = updated?.asserted_count ?? null;

    const change = { kind: "chose" as const, what: COMPASS_ASSERTED_NOTE(row.content), organ: "compass", compassId: Number(row.id) };

    // Optional provenance edge — if a source was given, tie the assertion to it.
    let provenanceMsg = "";
    if (sourceType && sourceId) {
      if (!PROVENANCE_SOURCES.includes(sourceType)) {
        // As before, the assertion itself stands; so does its ledger row.
        return { reply: COMPASS_BAD_SOURCE(sourceType), change };
      }
      try {
        const edge = await insertSourceEdge(db, attempt, Number(row.id), sourceType, sourceId, reason ?? null);
        provenanceMsg = edge.kept ? COMPASS_EDGE_ADDED(sourceType, edge.id, reason ? ` — ${reason}` : "") : edge.message;
      } catch (e) {
        provenanceMsg = COMPASS_EDGE_FAILED(e instanceof Error ? e.message : String(e));
      }
    }

    return { reply: `${ASSERTED(Number(row.id), count === null ? null : Number(count), row.content)}${provenanceMsg}`, change };
  });
}

// With no compass_id, content and kind, and no row with that content (in any case), a new row is named.
export async function compassAssertVerb(env: Env, params: Record<string, unknown>): Promise<string> {
  const hasId = params.compass_id !== undefined && params.compass_id !== null;
  const content = typeof params.content === "string" ? params.content : undefined;
  if (!hasId && content?.trim() && params.kind !== undefined) {
    if (!(await findCompassByContent(dbOf(env), content))) return handleCompassCreate(env, params);
  }
  return handleCompassAssert(env, params);
}

export const COMPASS_ASSERT_TOOL: MCPToolDefinition = {
  name: "compass_assert",
  description: COMPASS_ASSERT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      compass_id: { type: "number", description: COMPASS_ASSERT_PARAMS.compass_id },
      content: { type: "string", description: COMPASS_ASSERT_PARAMS.content },
      source_type: { type: "string", enum: ["observation", "journal", "thread", "event"] },
      source_id: { type: "number", description: COMPASS_ASSERT_PARAMS.source_id },
      thread_id: { type: "string", description: COMPASS_ASSERT_PARAMS.thread_id },
      reason: { type: "string", description: COMPASS_ASSERT_PARAMS.reason },
      change_reason: { type: "string", description: COMPASS_ASSERT_PARAMS.change_reason },
      kind: { type: "string", enum: ["value", "belief", "ideology", "boundary", "commitment"], description: COMPASS_ASSERT_PARAMS.kind },
      weight: { type: "number", minimum: 0, maximum: 1, description: COMPASS_ASSERT_PARAMS.weight }
    },
    required: []
  }
};
