/**
 * What part B's v2 readers share (phase 3 step 10: search, bond_enter,
 * spine_read, graph_*, episode_recall, weather_*). Read-only.
 *
 * The rules are part A's (orient-reads.ts):
 *   - Only told, read and derived rows carry a badge. A legacy 'unknown'
 *     row, and a lived or inferred one, reads as it always did, never as
 *     doubted. A read row (0035) says what was read: '[read: <what>]'.
 *   - A memory with no happened_at is dated by when it was recorded, as a
 *     bound: "by at least 14 Nov 2025".
 *   - A derived row is "The daemon's reading — cited, not mine".
 *
 * A read that fails is logged and reads as no marks (queryRows): marks are
 * an addition to a reply, never a reason for one to fail.
 */

import type { Env } from "../types";
import { formatDay, HOUSE_TZ } from "../shared/time";
import { formatWhen, Precision } from "./when";
import { WORDS } from "../voice/orient";
import { oneLine } from "../shared/text";
import { readLabel } from "../voice/common";
import { dbOf, marks } from "../db";

type Row = Record<string, unknown>;

export function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Rows, or none when the read fails (logged): a failed read never fails the whole reply. */
export async function queryRows(env: Env, where: string, sql: string, ...values: unknown[]): Promise<Row[]> {
  try {
    return await dbOf(env).many(sql, values);
  } catch (e) {
    console.error(`[reads v2] ${where} failed: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

// ============================================================================
// Marks: how a row is known, and when it happened
// ============================================================================

export interface Mark {
  knownAs: string | null;
  writtenBy: string | null;
  teller: string | null;
  happenedAt: Date | null;
  happenedUntil: Date | null;
  precision: string | null;
  recordedAt: Date | null;
  eventId: number | null;
  /** The model the mind said it was on when it wrote the row (model_stamp, 0005); null when unsigned or the table has none. */
  writtenModel?: string | null;
}

/** The recorded-time column of each 0027 table the readers mark. */
const RECORDED: Record<MarkedTable, string> = {
  observations: "added_at", journals: "created_at", dreams: "created_at", images: "created_at",
  identity: "timestamp", threads: "created_at",
};
const HAS_EVENT: ReadonlySet<MarkedTable> = new Set(["observations", "journals", "images"]);

export type MarkedTable = "observations" | "journals" | "dreams" | "images" | "identity" | "threads";

/** The marks of the given rows of one table, by id as text. */
export async function readMarks(env: Env, table: MarkedTable, ids: Array<number | string>): Promise<Map<string, Mark>> {
  const out = new Map<string, Mark>();
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) return out;
  const found = await queryRows(env, `${table} marks`, `
    SELECT t.id::text AS id, t.known_as, t.written_by, COALESCE(te.name, t.told_by_note) AS teller,
           t.happened_at, t.happened_until, t.happened_precision, t.${RECORDED[table]} AS recorded_at,
           ${HAS_EVENT.has(table) ? "t.event_id" : "NULL"} AS event_id,
           ${table === "dreams" ? "NULL" : "t.written_model"} AS written_model
    FROM ${table} t LEFT JOIN entities te ON te.id = t.told_by_entity_id
    WHERE t.id::text IN (${marks(unique.length)})
  `, ...unique);
  for (const r of found) out.set(String(r.id), markOf(r));
  return out;
}

/** A Mark from a row carrying the provenance columns under their own names. */
export function markOf(r: Row): Mark {
  return {
    knownAs: (r.known_as as string | null) ?? null,
    writtenBy: (r.written_by as string | null) ?? null,
    teller: (r.teller as string | null) ?? null,
    happenedAt: asDate(r.happened_at),
    happenedUntil: asDate(r.happened_until),
    precision: (r.happened_precision as string | null) ?? null,
    recordedAt: asDate(r.recorded_at),
    eventId: r.event_id == null ? null : Number(r.event_id),
    writtenModel: (r.written_model as string | null | undefined) ?? null,
  };
}

/** Derived by mark, or by the shape step 0 knew (a consolidation, a reflection). */
export function isDerived(mark: Mark | undefined, legacyShape = false): boolean {
  return mark?.knownAs === "derived" || legacyShape;
}

/**
 * '[told by Sam · heard 22 Sep 2026]' for a told row, '[read: <what>]'
 * for a read one, '[the daemon's reading — cited, not mine]' for a derived
 * one, '' for every other row.
 */
export function badge(mark: Mark | undefined, derivedShape = false): string {
  if (mark?.knownAs === "told") {
    const heard = mark.recordedAt ? ` · heard ${formatDay(mark.recordedAt)}` : "";
    return ` [told by ${mark.teller ?? "someone not recorded"}${heard}]`;
  }
  if (mark?.knownAs === "read") return ` [${readLabel(mark.teller)}]`;
  if (isDerived(mark, derivedShape)) return ` [${WORDS.derivedGroup}]`;
  return "";
}

/** '22 Sep 2026' (or its range, at its precision) when it happened then; 'by at least 14 Nov 2025' otherwise. */
export function whenOf(happenedAt: Date | null, until: Date | null, precision: string | null, tz: string | null, recordedAt: Date | null): string {
  if (happenedAt) {
    const p = (precision === "era" ? "year" : precision ?? "day") as Precision;
    return formatWhen(happenedAt, until, p, tz ?? HOUSE_TZ) ?? formatDay(happenedAt);
  }
  return recordedAt ? `${WORDS.byAtLeast} ${formatDay(recordedAt)}` : "";
}

export function markWhen(mark: Mark | undefined, fallbackRecorded: Date | null = null): string {
  if (!mark) return fallbackRecorded ? whenOf(null, null, null, null, fallbackRecorded) : "";
  return whenOf(mark.happenedAt, mark.happenedUntil, mark.precision, null, mark.recordedAt ?? fallbackRecorded);
}

// ============================================================================
// Happenings
// ============================================================================

export interface Happening {
  id: number;
  title: string;
  kind: string;
  gist: string | null;
  at: Date | null;
  until: Date | null;
  precision: string;
  tz: string | null;
  recordedAt: Date | null;
  place: string | null;
  knownAs: string;
  teller: string | null;
  withNames: string | null;
  weight: string;
}

/** The columns and joins a Happening is read with; `e` is the events alias. */
export const HAPPENING_SELECT = `
  e.id, e.title, e.kind, e.gist, e.happened_at, e.happened_until, e.happened_precision, e.tz, e.recorded_at,
  e.known_as, e.weight, COALESCE(pl.name, e.place_note) AS place, COALESCE(tb.name, e.told_by_note) AS teller,
  (SELECT string_agg(en.name, ', ' ORDER BY en.name) FROM event_participants p
     JOIN entities en ON en.id = p.entity_id WHERE p.event_id = e.id AND p.role = 'with') AS with_names`;
export const HAPPENING_JOINS = `
  LEFT JOIN entities pl ON pl.id = e.place_entity_id
  LEFT JOIN entities tb ON tb.id = e.told_by_entity_id`;

export function happeningOf(r: Row): Happening {
  return {
    id: Number(r.id), title: String(r.title), kind: String(r.kind ?? "happening"), gist: (r.gist as string | null) ?? null,
    at: asDate(r.happened_at), until: asDate(r.happened_until), precision: String(r.happened_precision ?? "minute"),
    tz: (r.tz as string | null) ?? null, recordedAt: asDate(r.recorded_at), place: (r.place as string | null) ?? null,
    knownAs: String(r.known_as ?? "unknown"), teller: (r.teller as string | null) ?? null,
    withNames: (r.with_names as string | null) ?? null, weight: String(r.weight ?? "medium"),
  };
}

/** The happenings with these ids, by id. */
export async function readHappenings(env: Env, ids: number[]): Promise<Map<number, Happening>> {
  const out = new Map<number, Happening>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  const found = await queryRows(env, "happenings", `
    SELECT ${HAPPENING_SELECT} FROM events e ${HAPPENING_JOINS}
    WHERE e.id IN (${marks(unique.length)}) AND e.archived_at IS NULL
  `, ...unique);
  for (const r of found) out.set(Number(r.id), happeningOf(r));
  return out;
}

/**
 * '22 Sep 2026 15:10-16:40 · Millbrook Park, Riverside · with Sam: "A picnic
 * at Millbrook Park" [#12]', with a told happening's teller in the
 * brackets. A kind other than 'happening' is named.
 */
export function happeningLine(h: Happening, extra: string[] = []): string {
  const when = whenOf(h.at, h.until, h.precision, h.tz, h.recordedAt);
  const parts = [when, h.place, h.withNames ? `with ${h.withNames}` : null].filter(Boolean);
  const tags = [`#${h.id}`];
  if (h.kind !== "happening") tags.push(h.kind);
  if (h.knownAs === "told") tags.push(`told by ${h.teller ?? "someone not recorded"}`);
  if (h.knownAs === "read") tags.push(readLabel(h.teller));
  tags.push(...extra);
  return `${parts.join(" · ")}: "${oneLine(h.title, 120)}" [${tags.join(" · ")}]`;
}

// ============================================================================
// Edges by id (0028)
// ============================================================================

export interface Edge {
  /** The relation's id: what graph_shape relation_date takes. */
  id: number;
  relationType: string;
  other: string;
  direction: "out" | "in";
  /** The other end has no entity id: the edge is known by its name only. */
  byNameOnly: boolean;
  /** When it held, if the mind dated it (a relation's happened_at, happened_until, happened_precision). */
  happenedAt: Date | null;
  happenedUntil: Date | null;
  precision: string | null;
}

/**
 * One entity's relations, walked by from_entity_id / to_entity_id. A row
 * the backfill could not resolve (its id NULL) is matched by name, as
 * today, so no edge is lost; the other end's name is the entity's current
 * name where there is an id, and the cached name where there is not.
 */
export async function edgesOf(env: Env, entityId: number, name: string, limit?: number): Promise<Edge[]> {
  const found = await dbOf(env).many(`
    SELECT r.id, r.relation_type, direction, other, other_id, happened_at, happened_until, happened_precision FROM (
      SELECT r.id, r.relation_type, r.happened_at, r.happened_until, r.happened_precision,
             CASE WHEN r.from_entity_id = $1 OR (r.from_entity_id IS NULL AND r.from_entity = $2) THEN 'out' ELSE 'in' END AS direction,
             CASE WHEN r.from_entity_id = $3 OR (r.from_entity_id IS NULL AND r.from_entity = $4)
                  THEN COALESCE(te.name, r.to_entity) ELSE COALESCE(fe.name, r.from_entity) END AS other,
             CASE WHEN r.from_entity_id = $5 OR (r.from_entity_id IS NULL AND r.from_entity = $6)
                  THEN r.to_entity_id ELSE r.from_entity_id END AS other_id
      FROM relations r
      LEFT JOIN entities fe ON fe.id = r.from_entity_id
      LEFT JOIN entities te ON te.id = r.to_entity_id
      WHERE r.from_entity_id = $7 OR r.to_entity_id = $8
         OR (r.from_entity_id IS NULL AND r.from_entity = $9)
         OR (r.to_entity_id IS NULL AND r.to_entity = $10)
    ) r
    ORDER BY r.relation_type, r.other
    ${limit ? `LIMIT ${Math.max(1, Math.floor(limit))}` : ""}
  `, [entityId, name, entityId, name, entityId, name, entityId, entityId, name, name]);
  return (found as Row[]).map((r) => ({
    id: Number(r.id), relationType: String(r.relation_type), other: String(r.other), direction: r.direction === "out" ? "out" : "in",
    byNameOnly: r.other_id == null,
    happenedAt: asDate(r.happened_at), happenedUntil: asDate(r.happened_until),
    precision: (r.happened_precision as string | null) ?? null,
  }));
}

/** ' (by name only)' after an edge whose other end is no entity, and ' [Mar 2026 to Sep 2026]' after a dated one. */
export function edgeNote(e: Edge): string {
  const when = e.happenedAt ? ` [${whenOf(e.happenedAt, e.happenedUntil, e.precision, null, null)}]` : "";
  return (e.byNameOnly ? " (by name only)" : "") + when;
}

/** edgeNote and the relation's id, ' r#7': where a mind reads edges to act on them (graph_look, walk). */
export function edgeTag(e: Edge): string {
  return `${edgeNote(e)} r#${e.id}`;
}
