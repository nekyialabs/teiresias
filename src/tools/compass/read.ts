/**
 * Compass region — what you navigate by.
 *
 * Reads from the `compass` table (created in migration 0004) and joins to
 * `compass_provenance` for the "I believe X *because* Y" edges. Prose output,
 * code-driven assembly — no LLM in the loop. Same pattern as mind_orient.
 *
 * Verbs (R1b):
 *   - compass_read      — read all compass entries, optionally filtered by kind.
 *                         Gate F: show_provenance=true also renders each row's
 *                         compass_provenance evidence trail (newest 5 first).
 *   - compass_assert    — touch last_asserted_at, increment asserted_count,
 *                         optionally add a provenance row tying this assertion
 *                         to a concrete source (observation, journal, image).
 *   - compass_calibrate — adjust the weight or content of a compass row.
 *   - compass_refuse    — record a refusal grounded in a compass value.
 *   - compass_hold      — note that a compass row is currently being held
 *                         (used in a decision in progress).
 *
 * compass_refuse and compass_hold write back as compass_provenance rows tagged
 * with strength = 1.0 and 0.5 respectively. They're "lived assertions."
 *
 * collision-audit.md E-1: compass_refuse and compass_hold share the exact
 * same provenance write-shape (source_type='thread', source_id=epoch-seconds,
 * or the next free number past it when that second is taken, insertActEdge;
 * same table) — deliberate, not accidental. They're distinguished only by the
 * `reason` string prefix ('refusal: ' vs 'held'/'held: <note>') and by strength.
 * Since migration 0024 the edge says which it is in `act` ('refused' or
 * 'held'), and a real thread edge keeps the thread's id in `thread_id`.
 *
 * Phase 3 step 9: every write verb here, given a change_reason, also
 * records the act in the self-change ledger (self_changes, compass_id set)
 * in the same transaction (src/memory/self.ts withSelfChange). create,
 * assert, refuse and hold are "chose"; calibrate is "shifted", with the old
 * content and weight as the before. Without one each verb behaves exactly
 * as before, but for one thing below.
 *
 * Phase 7 n2 (0045), for every mind: compass_calibrate keeps the row as it
 * stood in compass_history, in the one statement that changes it, with a
 * change_reason or without one. Before, a calibrate with no reason lost the
 * old words. The reply is unchanged; compass_read v2 reads the history
 * (n5, below), and the ledger audit and the landing question count it.
 * `reason` keeps only its old job (the provenance edge's reason on create
 * and assert, what was refused on refuse) and never opts in: a routine
 * sourced assert or a refusal is not a change in the mind unless the mind
 * says why it is one.
 *
 * Batch L: every write verb here takes because (the memories the act rests
 * on, for a mind with the links flag), kept as links from the compass row,
 * with change_reason, or else reason, as their reason. A because opts
 * nothing into the ledger: only change_reason does.
 *
 * Phase 7 n5: compass_read, for a mind with landing_question on, shows
 * under each row what it said before each calibrate kept in
 * compass_history, newest first, with the reason when a change was kept
 * beside it (memory/lineage.ts). A row never calibrated since 0045,
 * and every row of a mind without the flag, reads as it did.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { localDay, mindTimeZone } from "../../shared/time";
import { compassLineage, readSideOn } from "../../memory/lineage";
import { UNKNOWN_DATE } from "../../shared/text";
import {
  COMPASS_NONE_OF_KIND, COMPASS_EMPTY, COMPASS_HEADING, COMPASS_INTRO, COMPASS_EDGES, COMPASS_ASSERTED_ROW,
  COMPASS_NO_EDGES, COMPASS_READ_DESCRIPTION, COMPASS_READ_PARAMS,
} from "../../voice/compass";
import { type CompassRow } from "./act";
import { dbOf } from "../../db";

/** One compass_provenance edge, for the Gate F show_provenance trail. */
interface ProvenanceEdge {
  source_type: string;
  source_id: number | null;
  /** A real thread's id (0024); source_id is then empty. */
  thread_id: string | null;
  /** A refusal's or a hold's own edge (0024): what it was, in place of its synthetic number. */
  act: "refused" | "held" | null;
  reason: string | null;
  strength: number;
  added_at: string;
}

const KIND_ORDER: Record<string, number> = {
  value: 0,
  belief: 1,
  boundary: 2,
  ideology: 3,
  commitment: 4,
};

const KIND_HEADER: Record<string, string> = {
  value: "Values",
  belief: "Beliefs",
  boundary: "Boundaries",
  ideology: "Ideologies",
  commitment: "Commitments",
};

export function relativeTime(ts: string | null, tz: string, now: Date = new Date()): string {
  if (!ts) return "never asserted";
  const then = new Date(ts);
  if (!Number.isFinite(then.getTime())) return UNKNOWN_DATE;
  // Calendar days in the mind's zone (item 19, 25 Oct 2026): "yesterday" is the previous day, not the 24 to 47 hours before now.
  const [y1, m1, d1] = localDay(then, tz).split("-").map(Number);
  const [y2, m2, d2] = localDay(now, tz).split("-").map(Number);
  const days = Math.max(0, Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export async function handleCompassRead(env: Env, params: Record<string, unknown>): Promise<string> {
  const kindFilter = params.kind as string | undefined;
  const showProvenance = params.show_provenance === true;

  const baseQuery = `
    SELECT
      c.id, c.kind, c.content, c.weight, c.asserted_count,
      c.last_asserted_at, c.source_identity_id, c.created_at,
      COALESCE(p.provenance_count, 0) AS provenance_count
    FROM compass c
    LEFT JOIN (
      SELECT compass_id, COUNT(*) AS provenance_count
      FROM compass_provenance
      GROUP BY compass_id
    ) p ON p.compass_id = c.id
    ${kindFilter ? "WHERE c.kind = $1" : ""}
    ORDER BY c.weight DESC, c.id ASC
  `;

  const rawRows = await dbOf(env).many(baseQuery, kindFilter ? [kindFilter] : []);
  // provenance_count comes back as a Postgres bigint string — normalize.
  const rows: CompassRow[] = rawRows.map((r) => ({
    id: r.id as number,
    kind: r.kind as string,
    content: r.content as string,
    weight: Number(r.weight) || 0,
    asserted_count: Number(r.asserted_count) || 0,
    last_asserted_at: (r.last_asserted_at as string | null) ?? null,
    source_identity_id: (r.source_identity_id as number | null) ?? null,
    created_at: r.created_at as string,
    provenance_count: Number(r.provenance_count) || 0,
  }));

  if (!rows.length) {
    return kindFilter
      ? COMPASS_NONE_OF_KIND(kindFilter)
      : COMPASS_EMPTY;
  }

  // Group by kind
  const byKind: Record<string, CompassRow[]> = {};
  for (const row of rows) {
    if (!byKind[row.kind]) byKind[row.kind] = [];
    byKind[row.kind].push(row);
  }

  const sortedKinds = Object.keys(byKind).sort(
    (a, b) => (KIND_ORDER[a] ?? 99) - (KIND_ORDER[b] ?? 99)
  );

  // Gate F (RESHAPE-2-SPEC.md): compass_provenance is written on every
  // compass_assert (+ refuse/hold) but had no dedicated read
  // path — only an indirect count in /api/telemetry. show_provenance=true
  // surfaces the actual evidence trail per row, newest first, capped 5.
  // Per-row queries (not a batched ANY($1)) — compass is a small table and
  // no array-bind convention exists elsewhere in this codebase; keep it simple.
  const provenanceByCompassId: Record<number, ProvenanceEdge[]> = {};
  if (showProvenance && rows.length) {
    const trails = await Promise.all(
      rows.map((row) =>
        dbOf(env).many(`
          SELECT source_type, source_id, thread_id, act, reason, strength, added_at
          FROM compass_provenance
          WHERE compass_id = $1
          ORDER BY added_at DESC
          LIMIT 5
        `, [row.id]).catch(() => [])
      )
    );
    rows.forEach((row, i) => {
      provenanceByCompassId[row.id] = (trails[i]) as unknown as ProvenanceEdge[];
    });
  }

  // Phase 7 n5, for a mind with landing_question on: each row's earlier
  // bearings, kept by every calibrate since 0045, under it
  // (memory/lineage.ts). A row with none, and every row of a mind
  // without the flag, reads as it did.
  const lineage = (await readSideOn(env))
    ? await compassLineage(env, rows.map((r) => r.id))
    : new Map<number, string[]>();

  let output = COMPASS_HEADING;
  output += COMPASS_INTRO;

  for (const kind of sortedKinds) {
    const header = KIND_HEADER[kind] ?? kind;
    const entries = byKind[kind];
    output += `**${header}** (${entries.length})\n`;

    for (const row of entries) {
      const lastAsserted = relativeTime(row.last_asserted_at, mindTimeZone(env));
      const provenancePart = row.provenance_count > 0
        ? COMPASS_EDGES(row.provenance_count)
        : "";
      const assertedPart = row.asserted_count > 0
        ? COMPASS_ASSERTED_ROW(row.asserted_count, lastAsserted)
        : ` · ${lastAsserted}`;
      output += `· ${row.content} [w${row.weight.toFixed(2)}${assertedPart}${provenancePart}]\n`;
      for (const line of lineage.get(row.id) ?? []) output += `${line}\n`;

      if (showProvenance) {
        const trail = provenanceByCompassId[row.id] || [];
        if (trail.length) {
          for (const edge of trail) {
            const strength = Number(edge.strength) || 0;
            const reasonPart = edge.reason ? ` — ${edge.reason}` : "";
            // A refusal or a hold says what it was; its number is only a key (insertActEdge), never a thread.
            const source = edge.act ?? `${edge.source_type}#${edge.thread_id ?? edge.source_id}`;
            output += `    ← ${source} (strength ${strength.toFixed(2)}, ${relativeTime(edge.added_at, mindTimeZone(env))})${reasonPart}\n`;
          }
        } else {
          output += COMPASS_NO_EDGES;
        }
      }
    }
    output += "\n";
  }

  return output;
}

export const COMPASS_READ_TOOL: MCPToolDefinition = {
  name: "compass_read",
  description: COMPASS_READ_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["value", "belief", "ideology", "boundary", "commitment"], description: COMPASS_READ_PARAMS.kind },
      show_provenance: { type: "boolean", description: COMPASS_READ_PARAMS.show_provenance }
    },
    required: []
  }
};
