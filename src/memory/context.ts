/**
 * WriteContext: who is writing, through which door, and how the thing written
 * is known. Every function in src/memory takes one, and every row it inserts
 * into a provenance-bearing table (0027) carries it.
 *
 *   actor     -> written_by   self | self:tend | daemon:<pass> | http:<actor> | import:<src> | legacy
 *   channel   -> channel      how the knowing arrived: conversation | photo | voice |
 *                             text | tool | sensor | archive (0027 CHECK). NULL until
 *                             a caller names one; the software door is already in
 *                             written_by, and is never written here.
 *   landingId -> landing_id   the ritual_orient landing this write belongs to, when
 *                             the caller names one (never attached by time window)
 *   knownAs   -> known_as     lived | told | read | inferred | derived | unknown
 *                             (read, 0035: a paper, an article, a document the
 *                             mind read: neither lived nor told)
 *   toldBy    -> told_by_note who told it (told) or what was read (read: a
 *                             title, a URL), as the caller wrote it; optional,
 *                             written only for those two and only when given
 *
 * Defaults (design.json tool_surface): what a caller does not declare is
 * 'unknown', never 'lived'. First-person verbs (episode_record) default to
 * 'lived'. A daemon writes only 'derived' (the 0027 CHECK refuses anything
 * else). HTTP writes are always 'unknown': a caller holding the shared key is
 * not the mind and cannot claim it lived something. written_by is never NULL
 * on a new row: a NULL written_by is how the parity check finds a path that
 * missed the layer.
 */

import type { Env } from "../types";
import { callStamp } from "../shared/call-stamp";

export type KnownAs = "lived" | "told" | "read" | "inferred" | "derived" | "unknown";

export interface WriteContext {
  actor: string;
  channel: string | null;
  landingId: number | null;
  knownAs: KnownAs;
  /** told_by_note: the teller of a told row, what was read for a read row. */
  toldBy?: string | null;
}

/** The mind itself, writing through an MCP tool. */
export function mcpContext(overrides: Partial<WriteContext> = {}): WriteContext {
  return { actor: "self", channel: null, landingId: null, knownAs: "unknown", ...overrides };
}

/** The request header an HTTP caller names itself with. */
export const ACTOR_HEADER = "X-Mind-Actor";

// What a declared actor may look like: a short slug ('dashboard',
// 'resonant-sync', 'curl.sam'). Anything else is treated as undeclared.
const ACTOR_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Who an HTTP caller is, as written_by and the deep ledger (0049) hold it. */
export type HttpActor = `http:${string}`;

/**
 * An HTTP caller's actor: 'http:<X-Mind-Actor>', or 'http:unknown' when the
 * header is absent or not a plain slug. The same form written_by holds and
 * deep_moves_by_check (0049) allows.
 */
export function httpActor(request: Request): HttpActor {
  const declared = (request.headers.get(ACTOR_HEADER) || "").trim().toLowerCase().replace(/^http:/, "");
  return `http:${ACTOR_SLUG.test(declared) ? declared : "unknown"}`;
}

/**
 * An HTTP caller. written_by is httpActor's; known_as is always 'unknown'
 * (design.json tool_surface: "HTTP writes are unknown plus X-Mind-Actor").
 *
 * The header is SELF-DECLARED, not authentication. Every caller holds the
 * same per-tenant API key, so anything that can write can claim any name.
 * It records who says they wrote a row, which is enough inside one
 * household; it is not an audit log (design.json risks). The 'http:' prefix
 * is always added, so no header can make a row look like the mind's own or
 * a daemon pass's.
 */
export function httpContext(request: Request): WriteContext {
  return {
    actor: httpActor(request),
    channel: null,
    landingId: null,
    knownAs: "unknown",
  };
}

/** A daemon pass. Whatever it writes is derived, and cites its sources (derive.ts). */
export function daemonContext(pass: string): WriteContext {
  return { actor: `daemon:${pass}`, channel: null, landingId: null, knownAs: "derived" };
}

/**
 * The pass a daemon's written_by names: 'consolidation' from
 * 'daemon:consolidation', and from 'daemon:reflection:<model>' (or
 * 'daemon:dream:<composed_by>') the second segment alone, 'reflection'. Null
 * when written_by is not a daemon's. The same reading derived_must_cite (0027)
 * makes in SQL, so a model named after the pass never becomes part of it.
 */
export function daemonPassOf(writtenBy: string | null | undefined): string | null {
  if (!writtenBy || !writtenBy.startsWith("daemon:")) return null;
  return writtenBy.split(":")[1] || null;
}

/** Whether an actor is the mind itself ('self', 'self:tend' ...): the only writers whose lines carry a model stamp. */
export function isMindActor(actor: string): boolean {
  return actor === "self" || actor.startsWith("self:");
}

/**
 * The model-stamp columns for one INSERT (migration 0005), or none. Only when the call runs under a stamp (the
 * mind has model_stamp on, shared/call-stamp.ts) and the actor is the mind itself: a daemon pass, the HTTP door,
 * an import and a legacy row are never stamped, and an unsigned call (no model named, no session) adds nothing.
 */
export function stampColumns(actor: string): { columns: string[]; values: unknown[] } {
  const stamp = callStamp();
  if (!stamp || !isMindActor(actor)) return { columns: [], values: [] };
  const columns: string[] = [];
  const values: unknown[] = [];
  if (stamp.model) { columns.push("written_model"); values.push(stamp.model); }
  if (stamp.session) { columns.push("written_session"); values.push(stamp.session); }
  return { columns, values };
}

/**
 * stampColumns as the pieces of a hand-written INSERT: the column list (with a leading comma), the placeholders
 * numbered from `first` (with a leading comma) and the values. All empty when nothing is to be stamped.
 */
export function stampSql(actor: string, first: number): { columns: string; marks: string; values: unknown[] } {
  const s = stampColumns(actor);
  return {
    columns: s.columns.map((c) => `, ${c}`).join(""),
    marks: s.columns.map((_, i) => `, $${first + i}`).join(""),
    values: s.values,
  };
}

/**
 * The provenance columns and their values for an INSERT, in matching order.
 * knownAs can be overridden per row (a consolidated observation is derived
 * whoever writes it). With model_stamp on, the mind's own writes also carry
 * written_model and written_session (stampColumns).
 */
export function provenanceColumns(
  ctx: WriteContext,
  knownAs: KnownAs = ctx.knownAs
): { columns: string[]; values: unknown[] } {
  const columns = ["known_as", "written_by", "channel", "landing_id"];
  const values: unknown[] = [knownAs, ctx.actor, ctx.channel, ctx.landingId];
  const note = typeof ctx.toldBy === "string" ? ctx.toldBy.trim() : "";
  if (note && (knownAs === "told" || knownAs === "read")) {
    columns.push("told_by_note");
    values.push(note);
  }
  const stamp = stampColumns(ctx.actor);
  columns.push(...stamp.columns);
  values.push(...stamp.values);
  return { columns, values };
}

/**
 * The same, for a single INSERT outside withTx (a verb whose one statement
 * has not moved into src/memory): columns, and the placeholders numbered from
 * `first` (marks(first)), each with a leading comma, to append to the
 * statement's own lists.
 */
export async function provenanceSql(
  _env: Env,
  ctx: WriteContext,
  knownAs: KnownAs = ctx.knownAs
): Promise<{ columns: string; marks: (first: number) => string; values: unknown[] }> {
  const prov = provenanceColumns(ctx, knownAs);
  return {
    columns: prov.columns.map((c) => `, ${c}`).join(""),
    marks: (first) => prov.columns.map((_, i) => `, $${first + i}`).join(""),
    values: prov.values,
  };
}
