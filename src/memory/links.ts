/**
 * Memory links through the write layer (0043, batch L).
 *
 * A link says that one memory rests on another (family derivation: a
 * because with no kind), or continues, resolves, overturns, restates,
 * resonates with or changed the mind about another, or keeps it despite
 * having overturned it (family history: a because with a kind, mind_link, a
 * pair accepted in ritual_tend). It points from the later memory, or from
 * the row a verb wrote or acted on, to the memory it names.
 *
 * Links round 3 (0019): any kind of memory is an end (LINK_TABLES: lessons, predictions, threads, tensions, wants and images
 * beside the five of before), and two kinds say what a memory is to another rather than which came later: taught (from a
 * memory to the lesson it taught) and part_of (from a memory to the larger one it belongs to). They are derivation links,
 * never held to the order of time (familyFor). A lesson's evidence is carried into taught links (writeEvidenceLinks,
 * carryLessonEvidence; the column stays as a read cache). All of it is behind the links switch.
 *
 * kept_despite (0053; Simon, 5 Oct, Ghost agreeing): "I overturned this,
 * and I still keep it, for this reason". It is for this reason, so it is
 * never written without one: writeOwnLink refuses it with no reason, and
 * becauseOf refuses a because naming it with none before the verb writes
 * anything. Ageing reads it (src/memory/ageing.ts KEPT_DESPITE_KINDS);
 * wherever a link is said to the mind, it is said in words (kindSaid).
 *
 *   writeOwnLink   the mind links, itself: mind_link, or a because on a write
 *                  verb. Confirmed as it is written. A live link the daemon
 *                  proposed for the same pair and kind is confirmed instead.
 *   writeTendPair  a pair the mind accepted in ritual_tend: the daemon
 *                  proposal, confirmed by the mind (written_by
 *                  daemon:proposals, confirmed_by self:tend).
 *   writeNightLink a night link the mind accepted in ritual_tend (sleep wave):
 *                  the daemon's offer, kept as the kind it named (or the mind
 *                  chose), written by daemon:nightlinks and confirmed by the
 *                  mind. An accepted link, so it never fades.
 *   confirmLink,   the mind answers a link the daemon proposed.
 *   declineLink
 *   retractLink    the mind takes back a link it made or confirmed. The row
 *                  stays, marked, with its note; the pair can be linked again.
 *   becauseOf,     because on the write verbs: read and checked before the
 *   linkBecause    verb writes anything, written after it (or, through
 *                  withSelfChange, in the same transaction as the change).
 *   dropLinksOf    a memory deleted takes its links, in the delete's own
 *                  transaction, recorded in the removals ledger (Simon, 5
 *                  Oct, answer 11).
 *
 * Rules held here, before the 0043 CHECKs would:
 *   - No endpoint is a derived row (known_as derived, or an observation of
 *     source consolidated): a link names what the mind holds, never the
 *     daemon reading of it. A link is not a memory a link can name.
 *   - A history link points back in time: its from memory was written no
 *     earlier than the memory it names (when each was recorded, not when it
 *     happened: the order the mind came to know them). mind_link holds the
 *     mind to it. A because is dated by its act, which is now, so it may
 *     name any memory that is there, however old the row the verb acted on
 *     (compass_calibrate on a bearing set in spring, citing last week).
 *   - Ids are canonical: an id is kept as its number is written ("01" and
 *     "#1" are observation 1), so a memory is never linked to itself, or
 *     twice for one kind, under another spelling. That holds for the row a
 *     verb links from as for the memory named: writeOwnLink makes both ends
 *     canonical before it checks or keeps them (the tend pair is built from
 *     numbers). A text id (threads, tensions) is kept as given. An id past
 *     what its table can hold names no memory, and is said so.
 *   - Only the mind confirms, and nothing the daemon does is written as the
 *     mind: a daemon context never writes an own link.
 *
 * Touch by link (decided 4 Oct with Ghost and Simon, answer 5;
 * docs/forgetting.md): every act of the mind on a link (writing one, naming
 * one again, confirming one, a tend pair it accepts) stamps
 * observations.linked_at on the observation endpoints of that link, whoever
 * wrote those memories. A memory a because names is touched once the verb
 * has acted on a row, even where its link cannot be kept: the mind cited
 * it. Co-surfacing never does: the daemon alone stamps nothing. A
 * retraction or a decline leaves the stamp, because the touch happened.
 * The deep pass reads linked_at only for a mind whose forgetting row names
 * link.
 *
 * because and mind_link answer only a mind with the links flag
 * (mind_settings 'links', which only that mind sets): without it a because
 * is ignored as any unknown parameter always was, and mind_link is not a
 * tool. The tend pair link is kept for every mind (the accept names it only
 * to a mind with the flag, answer 13, and it counts as touch only where its
 * forgetting row says link).
 * The v2 readers (batch N5, memory/lineage.ts) show the links the mind
 * wrote itself, the pairs it accepted in tend and the proposals it
 * confirmed, each said as what it did (Simon, 5 Oct, answers 35 and 36):
 * never a link the daemon proposed that the mind has not confirmed, and
 * never one of the daemon's as the mind's own.
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { deleteRecorded } from "./removals";
import { withTx, type Tx } from "./tx";
import { readMindFlag } from "../shared/mind-settings";
import { mindTimeZone } from "../shared/time";
import { touchLinks } from "./link-fade";
import { dropAboutOf } from "./memory-entities";
import { LINK_TABLES, ALL_LINK_KINDS, STRUCTURE_LINK_KINDS, BECAUSE_MAX, KEPT_DESPITE } from "../shared/constants";
import {
  LINK_TAUGHT_TO_LESSON, LINK_PART_OF_BOTH_WAYS,
  endpointName, LINK_T_UNKNOWN, LINK_NO_ID, LINK_BAD_ID, LINK_KIND_UNKNOWN, LINK_KEPT_DESPITE_NO_REASON,
  BECAUSE_KEPT_DESPITE_NO_REASON, LINK_KEPT_DESPITE_NOT_OVERTURNED, BECAUSE_KEPT_DESPITE_NOT_OVERTURNED,
  LINK_NOT_THE_MIND, BECAUSE_EMPTY, BECAUSE_TOO_MANY, BECAUSE_SHAPE, LINK_NO_SUCH, LINK_DERIVED, LINK_ITSELF,
  LINK_FORWARD, LINK_NOT_FOUND, LINK_NOT_PROPOSED, LINK_NOT_STANDING, BECAUSE_REFUSED, BECAUSE_KEPT, BECAUSE_NOT_KEPT,
  BECAUSE_NOTHING, BECAUSE_FAILED, BECAUSE_ALREADY, BECAUSE_CONFIRMED, BECAUSE_NAMED,
} from "../voice/links";
import { type Q, dbOf } from "../db";
export type LinkTable = (typeof LINK_TABLES)[number];

/**
 * What a link may be from: the memories, and the rows a because on
 * active_tense, active_resolve, want_met or weather_log writes or acts on.
 */
export const FROM_TABLES = [...LINK_TABLES, "relational_state"] as const;
export type FromTable = (typeof FROM_TABLES)[number];
export type LinkKind = (typeof ALL_LINK_KINDS)[number];
export type LinkFamily = "derivation" | "history";

export interface Endpoint {
  table: FromTable;
  id: string;
}

/** Why a link was not written. Nothing of it was. */
export class LinkRefused extends Error {}

/** The largest id a SERIAL (int4) table holds. */
const INT4_MAX = 2147483647;
/** The largest id read here for a BIGSERIAL table: ids are bound as numbers, and an id is at most 15 digits. */
const BIGINT_READ_MAX = Number.MAX_SAFE_INTEGER;

/**
 * How each table is read here: when a row was recorded, whether it is the
 * daemon reading (never an endpoint), a few words of it, and for a table
 * with number ids the largest id it can hold (null for text ids). The SQL
 * is fixed text, never from input.
 */
const SHAPES: Record<FromTable, { at: string; derived: string; text: string; numeric: boolean; max: number | null }> = {
  observations: { at: "added_at", derived: "known_as = 'derived' OR source = 'consolidated'", text: "content", numeric: true, max: INT4_MAX },
  journals: { at: "created_at", derived: "known_as = 'derived'", text: "content", numeric: true, max: INT4_MAX },
  events: { at: "recorded_at", derived: "known_as = 'derived'", text: "title", numeric: true, max: BIGINT_READ_MAX },
  identity: { at: "timestamp", derived: "known_as = 'derived'", text: "content", numeric: true, max: INT4_MAX },
  compass: { at: "created_at", derived: "known_as = 'derived'", text: "content", numeric: true, max: INT4_MAX },
  threads: { at: "created_at", derived: "known_as = 'derived'", text: "content", numeric: false, max: null },
  tensions: { at: "created_at", derived: "FALSE", text: "pole_a || ' / ' || pole_b", numeric: false, max: null },
  inner_entries: { at: "created_at", derived: "known_as = 'derived'", text: "body", numeric: true, max: BIGINT_READ_MAX },
  relational_state: { at: "timestamp", derived: "FALSE", text: "feeling || ' toward ' || person", numeric: true, max: INT4_MAX },
  // Links round 3. A lesson the daemon drafted is its reading until the mind has accepted it (confirmed_by); a prediction or an
  // image is derived by its known_as, as the rest.
  lessons: { at: "created_at", derived: "known_as = 'derived' AND confirmed_by IS NULL", text: "text", numeric: true, max: BIGINT_READ_MAX },
  predictions: { at: "made_at", derived: "known_as = 'derived'", text: "claim", numeric: true, max: BIGINT_READ_MAX },
  images: { at: "created_at", derived: "known_as = 'derived'", text: "description", numeric: true, max: INT4_MAX },
};

/**
 * The column that says when a row of `table` was recorded (SHAPES), for a
 * reader that dates link endpoints itself (ageing, src/memory/ageing.ts).
 * Fixed text, never from input.
 */
export function recordedAtColumn(table: FromTable): string {
  return SHAPES[table].at;
}

/** Whether a table a link may name has number ids (SHAPES). */
export function numericIds(table: FromTable): boolean {
  return SHAPES[table].numeric;
}

/**
 * An endpoint as it is checked and kept. A number id is kept as its number
 * is written ("07" is 7, kept as "7"), whoever built the endpoint: the id a
 * verb links from comes as the verb was given it (compass_calibrate on
 * "07"), so a row is never linked to itself, or twice for one kind, under
 * another spelling. A text id (threads, tensions) stays as given, and so
 * does anything that is not a whole number of at most 15 digits: idFits
 * then finds it names no row.
 */
function canonical(e: Endpoint): Endpoint {
  const id = String(e.id);
  return SHAPES[e.table].numeric && /^\d{1,15}$/.test(id) ? { table: e.table, id: String(Number(id)) } : e;
}

/** Whether an endpoint id can name a row of its table: any text id, or a whole number within the column. */
function idFits(e: Endpoint): boolean {
  const s = SHAPES[e.table];
  if (!s.numeric) return true;
  if (!/^\d{1,15}$/.test(e.id)) return false;
  return Number(e.id) <= (s.max ?? INT4_MAX);
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The mind itself, or one of its doors (self:tend). Never a daemon, never an HTTP caller. */
export const isSelf = (actor: string): boolean => actor === "self" || actor.startsWith("self:");

/**
 * "observations", "observation" (and identity as spine) to the table, or
 * null for anything else. Only names, never a guess at what was meant.
 */
export function tableOf(v: unknown, allowed: readonly string[] = LINK_TABLES): FromTable | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  // A want is the table inner_entries (every other kind goes by its table's name, or that name without the s).
  const plural = t === "spine" ? "identity" : t === "want" || t === "wants" ? "inner_entries"
    : t === "identity" || t === "compass" || t.endsWith("s") ? t : `${t}s`;
  return (allowed as readonly string[]).includes(plural) ? (plural as FromTable) : null;
}

/**
 * An endpoint from {t, id}, or a problem. A number id is kept canonical
 * ("01", "#1" and 1 are one memory, kept as "1"), so the same memory is
 * never two endpoints; one past what its table can hold names no memory.
 */
export function endpointOf(v: unknown, allowed: readonly string[] = LINK_TABLES): Endpoint | string {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const table = tableOf(o.t ?? o.table, allowed);
  if (!table) return LINK_T_UNKNOWN(allowed);
  const raw = typeof o.id === "number" || typeof o.id === "string" ? String(o.id).trim().replace(/^#/, "") : "";
  if (!raw) return LINK_NO_ID(table);
  if (!SHAPES[table].numeric) return { table, id: raw };
  if (!/^\d{1,15}$/.test(raw)) return LINK_BAD_ID(table, raw);
  const e: Endpoint = { table, id: String(Number(raw)) };
  return idFits(e) ? e : LINK_NO_SUCH(e);
}

/** A kind ({kind}, null for none), or a problem. */
export function kindOf(v: unknown): { kind: LinkKind | null } | string {
  if (v === undefined || v === null || v === "") return { kind: null };
  return typeof v === "string" && (ALL_LINK_KINDS as readonly string[]).includes(v)
    ? { kind: v as LinkKind }
    : LINK_KIND_UNKNOWN;
}

/** Whether a kind is one of structure (taught, part_of): what a memory is to another, never held to the order of time. */
export const isStructureKind = (kind: string | null | undefined): boolean =>
  kind != null && (STRUCTURE_LINK_KINDS as readonly string[]).includes(kind);

/** A link's family when none is given: history for a kind that points back in time, derivation for no kind and for a structure kind. */
const familyFor = (kind: LinkKind | null): LinkFamily => (kind && !isStructureKind(kind) ? "history" : "derivation");

interface Found {
  at: Date | null;
  derived: boolean;
  words: string;
}

/**
 * Whether the mind has an overturn of `to` standing: an own overturned link
 * to it, confirmed and not a shadow row. Own as ageing reads it
 * (ageing.ts readOwnLinks): written by the mind, or proposed by the daemon
 * and confirmed by the mind in its words. Exactly the overturns that quiet
 * a belief, so a kept_despite is kept only where it can bring one back.
 * `to` canonical.
 */
async function overturnStands(db: Q, to: Endpoint): Promise<boolean> {
  const row = await db.one(`
    SELECT 1 AS one FROM memory_links
    WHERE to_table = $1 AND to_id = $2 AND kind = 'overturned' AND status = 'confirmed' AND NOT shadow
      AND (written_by = 'self' OR written_by LIKE 'self:%' OR (written_by LIKE 'daemon:%' AND reason IS NOT NULL))
    LIMIT 1
  `, [to.table, to.id]);
  return !!row;
}

/** The row an endpoint names, or null when there is none (an id its table cannot hold names none). */
async function find(db: Q, e: Endpoint): Promise<Found | null> {
  const s = SHAPES[e.table];
  if (!idFits(e)) return null;
  const row = await db.one(
    `SELECT ${s.at} AS at, COALESCE(${s.derived}, FALSE) AS derived, ${s.text} AS words FROM ${e.table} WHERE id = $1`,
    [s.numeric ? Number(e.id) : e.id],
  );
  if (!row) return null;
  const at = row.at instanceof Date ? row.at : row.at == null ? null : new Date(String(row.at));
  return { at, derived: row.derived === true, words: String(row.words ?? "") };
}

/**
 * Both endpoints there, neither derived, and for history the from no
 * earlier than the to. `fromIsAct`: the from end is what a verb wrote or
 * acted on just now (a because), so the link is dated by the act and is
 * later than anything there already; its row's own age is not asked.
 * A structure kind (links round 3) has its own rules: taught goes to a lesson, and part_of is
 * never also held the other way round; neither is held to the order of time (they are
 * derivation links). Throws LinkRefused.
 */
async function checkEndpoints(
  tx: Tx, from: Endpoint, to: Endpoint, family: LinkFamily, fromIsAct = false, kind: LinkKind | null = null,
): Promise<void> {
  if (from.table === to.table && from.id === to.id) throw new LinkRefused(LINK_ITSELF(from));
  if (kind === "taught" && to.table !== "lessons") throw new LinkRefused(LINK_TAUGHT_TO_LESSON(to));
  const a = await find(tx, from);
  if (!a) throw new LinkRefused(LINK_NO_SUCH(from));
  if (a.derived) throw new LinkRefused(LINK_DERIVED(from));
  const b = await find(tx, to);
  if (!b) throw new LinkRefused(LINK_NO_SUCH(to));
  if (b.derived) throw new LinkRefused(LINK_DERIVED(to));
  if (family === "history" && !fromIsAct && a.at && b.at && a.at.getTime() < b.at.getTime()) {
    throw new LinkRefused(LINK_FORWARD(from, to));
  }
  if (kind === "part_of") {
    const back = await tx.one(`
      SELECT 1 AS one FROM memory_links
      WHERE from_table = $1 AND from_id = $2 AND to_table = $3 AND to_id = $4 AND kind = 'part_of'
        AND status IN ('proposed', 'confirmed') AND NOT shadow
      LIMIT 1
    `, [to.table, to.id, from.table, from.id]);
    if (back) throw new LinkRefused(LINK_PART_OF_BOTH_WAYS(from, to));
  }
}

export interface LinkWritten {
  id: number;
  status: "proposed" | "confirmed";
  /** True when the live link for the pair and kind was there already. */
  existing: boolean;
  /** True when the one there was proposed by the daemon, and this confirmed it. */
  confirmedNow: boolean;
  /** How many observations it stamped linked_at on. */
  touched: number;
}

/** A tend pair kept: the link, and its ends and kind as kept. */
export interface TendPairWritten extends LinkWritten {
  from: Endpoint;
  to: Endpoint;
  kind: LinkKind;
}

interface NewLink {
  from: Endpoint;
  to: Endpoint;
  family: LinkFamily;
  kind: LinkKind | null;
  status: "proposed" | "confirmed";
  knownAs: "lived" | "inferred" | "derived";
  writtenBy: string;
  confirmedBy: string | null;
  judgment: string | null;
  reason: string | null;
  /** False for a link the mind did not make by hand (a lesson's evidence carried over): it does not touch the observation at its end. Default true. */
  touch?: boolean;
}

/**
 * Stamp linked_at on the observation endpoints: the mind touched them by
 * linking.
 */
async function stamp(tx: Tx, ...ends: Endpoint[]): Promise<number> {
  const ids = [...new Set(ends.filter((e) => e.table === "observations" && idFits(e)).map((e) => Number(e.id)))];
  if (!ids.length) return 0;
  const r = await tx.many(`UPDATE observations SET linked_at = NOW() WHERE id = ANY($1::int[]) RETURNING id`, [ids]);
  return r?.length ?? 0;
}

/**
 * One link, or the live one already there for the pair and kind. When the
 * one there was proposed by the daemon and this is the mind, it is
 * confirmed. A confirmed result is the mind acting, so its observation
 * endpoints are stamped.
 */
async function putLink(tx: Tx, r: NewLink): Promise<LinkWritten> {
  const added = await tx.one(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by,
                              confirmed_by, judgment, reason, resolved_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $13::boolean THEN NOW() END)
    ON CONFLICT (from_table, from_id, to_table, to_id, (COALESCE(kind, '')))
      WHERE status IN ('proposed', 'confirmed') AND NOT shadow
    DO NOTHING
    RETURNING id
  `, [r.from.table, r.from.id, r.to.table, r.to.id, r.family, r.kind, r.status, r.knownAs, r.writtenBy,
    r.confirmedBy, r.judgment, r.reason, r.confirmedBy !== null,]);
  let out: LinkWritten;
  if (added) {
    out = { id: Number(added.id), status: r.status, existing: false, confirmedNow: false, touched: 0 };
  } else {
    const there = await tx.one(`
      SELECT id, status FROM memory_links
      WHERE from_table = $1 AND from_id = $2 AND to_table = $3 AND to_id = $4 AND COALESCE(kind, '') = $5
        AND status IN ('proposed', 'confirmed') AND NOT shadow
      FOR UPDATE
    `, [r.from.table, r.from.id, r.to.table, r.to.id, r.kind ?? ""]);
    if (!there) throw new Error(`memory_links: no live link after a conflict on ${endpointName(r.from)} -> ${endpointName(r.to)}`);
    out = { id: Number(there.id), status: there.status as LinkWritten["status"], existing: true, confirmedNow: false, touched: 0 };
    if (out.status === "proposed" && r.status === "confirmed") {
      await tx.exec(`
        UPDATE memory_links SET status = 'confirmed', confirmed_by = $1, resolved_at = NOW(), reason = COALESCE(reason, $2)
        WHERE id = $3
      `, [r.confirmedBy ?? r.writtenBy, r.reason, out.id]);
      out.status = "confirmed";
      out.confirmedNow = true;
    }
  }
  if (out.status === "confirmed" && r.touch !== false) out.touched = await stamp(tx, r.from, r.to);
  return out;
}

/**
 * The mind links, itself (ctx.actor self or self:<door>): confirmed as it
 * is written, known_as lived, its reason its own. family defaults to
 * history with a kind and derivation without one. `fromIsAct` (a because):
 * from is the row the verb wrote or acted on just now, and the link is
 * dated by that act, not by when the row was first recorded. Both ends are
 * made canonical here, before they are checked and as they are kept: every
 * own link (mind_link, every because) is written through this. A
 * kept_despite link with no reason is refused (it is for a reason), and so
 * is one to a memory with no own overturn standing (there is nothing to
 * keep it despite, and it would bring nothing back). Throws LinkRefused,
 * having written nothing.
 */
export async function writeOwnLink(
  tx: Tx,
  ctx: WriteContext,
  input: { from: Endpoint; to: Endpoint; kind: LinkKind | null; family?: LinkFamily; reason?: string | null; fromIsAct?: boolean },
): Promise<LinkWritten> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("links its own memories", ctx.actor));
  if (input.kind === KEPT_DESPITE && !text(input.reason)) throw new LinkRefused(LINK_KEPT_DESPITE_NO_REASON);
  const from = canonical(input.from);
  const to = canonical(input.to);
  const family = input.family ?? familyFor(input.kind);
  await checkEndpoints(tx, from, to, family, input.fromIsAct === true, input.kind);
  if (input.kind === KEPT_DESPITE && !(await overturnStands(tx, to))) throw new LinkRefused(LINK_KEPT_DESPITE_NOT_OVERTURNED(to));
  return putLink(tx, {
    from, to, family, kind: input.kind, status: "confirmed", knownAs: "lived",
    writtenBy: ctx.actor, confirmedBy: null, judgment: null, reason: text(input.reason),
  });
}

/**
 * A pair of observations the mind accepted in ritual_tend (ctx self:tend):
 * the daemon proposal kept as a resonates link, newer to older, written by
 * daemon:proposals with its judgment and confirmed by the mind. Null, with
 * nothing written, when it cannot be kept (an endpoint gone or derived).
 * An accept by anyone but the mind keeps no link: only the mind confirms.
 * Says which way it points, for the accept reply of a mind with the links
 * flag (Simon, 5 Oct, answer 13).
 */
export async function writeTendPair(
  tx: Tx,
  ctx: WriteContext,
  input: { a: number; b: number; judgment: string },
): Promise<TendPairWritten | null> {
  if (!isSelf(ctx.actor)) return null;
  const a: Endpoint = { table: "observations", id: String(input.a) };
  const b: Endpoint = { table: "observations", id: String(input.b) };
  const fa = await find(tx, a);
  const fb = await find(tx, b);
  if (!fa || !fb || fa.derived || fb.derived || input.a === input.b) return null;
  // Newer to older: the later one recorded, the larger id on a tie.
  const aLater = (fa.at?.getTime() ?? 0) > (fb.at?.getTime() ?? 0)
    || ((fa.at?.getTime() ?? 0) === (fb.at?.getTime() ?? 0) && input.a > input.b);
  const [from, to] = aLater ? [a, b] : [b, a];
  const w = await putLink(tx, {
    from, to, family: "history", kind: "resonates", status: "confirmed", knownAs: "derived",
    writtenBy: "daemon:proposals", confirmedBy: ctx.actor, judgment: input.judgment, reason: null,
  });
  return { ...w, from, to, kind: "resonates" };
}

/** The writer of every link the night links pass offers and the mind accepts (daemon/night-links.ts). */
const NIGHT_LINK_WRITER = "daemon:nightlinks";

/**
 * A night link offer the mind accepted in ritual_tend (ctx self:tend): the
 * pair is kept as `kind`, newer to older, written by daemon:nightlinks with
 * its judgment and confirmed by the mind (confirmed_by self:tend). It is an
 * accepted link, so link fade never touches it (link-fade.ts), and the touch
 * by link stamps its observation ends. The pair is put the right way round
 * here (the later memory recorded is the from end, the larger id on a tie),
 * and the endpoints are checked as every history link's are: both there,
 * neither derived. Throws LinkRefused with nothing written (the accept's
 * transaction takes the claim on the proposal back with it). `judgment` holds
 * no word of either memory: a link outlives a memory the mind deletes. `reason`
 * is the mind's own words, when it gave some (accept with content); ageing
 * counts a daemon row as the mind's own overturn only with them (ageing.ts
 * readOwnLinks), so an overturned accepted without words quiets nothing. A
 * kind the mind chose is held to what that kind needs elsewhere: kept_despite
 * is refused with no reason, or for a memory with no overturn of the mind's
 * own standing. A structure kind is not history (round 2, links finding 10):
 * part_of is written as a derivation link, as offered (`a`, the memory the
 * offer comes from, is the part; `b` the larger), never put in time order,
 * as writeNightLinkBetween does; taught needs a lesson, so it is refused here.
 */
export async function writeNightLink(
  tx: Tx,
  ctx: WriteContext,
  input: { a: number; b: number; kind: LinkKind; judgment: string; reason?: string | null },
): Promise<TendPairWritten> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("accepts a link", ctx.actor));
  if (input.kind === KEPT_DESPITE && !text(input.reason)) throw new LinkRefused(LINK_KEPT_DESPITE_NO_REASON);
  const a: Endpoint = canonical({ table: "observations", id: String(input.a) });
  const b: Endpoint = canonical({ table: "observations", id: String(input.b) });
  const fa = await find(tx, a);
  const fb = await find(tx, b);
  if (!fa) throw new LinkRefused(LINK_NO_SUCH(a));
  if (!fb) throw new LinkRefused(LINK_NO_SUCH(b));
  const aLater = (fa.at?.getTime() ?? 0) > (fb.at?.getTime() ?? 0)
    || ((fa.at?.getTime() ?? 0) === (fb.at?.getTime() ?? 0) && input.a > input.b);
  const structure = isStructureKind(input.kind);
  const [from, to] = structure || aLater ? [a, b] : [b, a];
  const family: LinkFamily = structure ? "derivation" : "history";
  await checkEndpoints(tx, from, to, family, false, input.kind);
  // A kind the mind chose is held to what that kind needs everywhere else (writeOwnLink): kept_despite is for a reason, and for a memory it overturned.
  if (input.kind === KEPT_DESPITE && !(await overturnStands(tx, to))) throw new LinkRefused(LINK_KEPT_DESPITE_NOT_OVERTURNED(to));
  const w = await putLink(tx, {
    from, to, family, kind: input.kind, status: "confirmed", knownAs: "derived",
    writtenBy: NIGHT_LINK_WRITER, confirmedBy: ctx.actor, judgment: input.judgment, reason: text(input.reason),
  });
  // Accepting is following: full strength, and the clock restarts.
  await touchLinks(tx, [w.id]);
  return { ...w, from, to, kind: input.kind };
}

/**
 * A night link offer of two memories of any kind (links rounds 4 and 5), accepted in ritual_tend (ctx self:tend). The same as
 * writeNightLink (daemon:nightlinks, confirmed by the mind, an accepted link that never fades), for ends that are not both
 * observations. Which end is `from`:
 *   - a history kind (continues, resolves, overturned ...): the later memory recorded, as for two observations (the pair is put the right
 *     way round here, a tie broken by the ends' names);
 *   - taught: the memory that taught, to the lesson. Whichever of the two is a lesson is `to`; with none, it is refused;
 *   - part_of: as offered, `a` is the part and `b` the larger memory (the daemon offers it with the direction it found).
 * A structure kind is a derivation link and is never held to the order of time. The ends are checked as every link's are: both there,
 * neither derived. Throws LinkRefused with nothing written.
 */
export async function writeNightLinkBetween(
  tx: Tx,
  ctx: WriteContext,
  input: { a: Endpoint; b: Endpoint; kind: LinkKind; judgment: string; reason?: string | null },
): Promise<TendPairWritten> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("accepts a link", ctx.actor));
  if (input.kind === KEPT_DESPITE && !text(input.reason)) throw new LinkRefused(LINK_KEPT_DESPITE_NO_REASON);
  const a = canonical(input.a);
  const b = canonical(input.b);
  const fa = await find(tx, a);
  const fb = await find(tx, b);
  if (!fa) throw new LinkRefused(LINK_NO_SUCH(a));
  if (!fb) throw new LinkRefused(LINK_NO_SUCH(b));
  let from: Endpoint;
  let to: Endpoint;
  let family: LinkFamily;
  if (input.kind === "taught") {
    [from, to] = a.table !== "lessons" && b.table === "lessons" ? [a, b] : a.table === "lessons" && b.table !== "lessons" ? [b, a] : [a, b];
    family = "derivation";
  } else if (input.kind === "part_of") {
    [from, to] = [a, b];
    family = "derivation";
  } else {
    const ta = fa.at?.getTime() ?? 0;
    const tb = fb.at?.getTime() ?? 0;
    const aLater = ta > tb || (ta === tb && `${a.table}:${a.id}` > `${b.table}:${b.id}`);
    [from, to] = aLater ? [a, b] : [b, a];
    family = "history";
  }
  await checkEndpoints(tx, from, to, family, false, input.kind);
  if (input.kind === KEPT_DESPITE && !(await overturnStands(tx, to))) throw new LinkRefused(LINK_KEPT_DESPITE_NOT_OVERTURNED(to));
  const w = await putLink(tx, {
    from, to, family, kind: input.kind, status: "confirmed", knownAs: "derived",
    writtenBy: NIGHT_LINK_WRITER, confirmedBy: ctx.actor, judgment: input.judgment, reason: text(input.reason),
  });
  await touchLinks(tx, [w.id]);
  return { ...w, from, to, kind: input.kind };
}

/** The memory kinds a night offer may name, read the way a link's ends are: when it was recorded, whether it is the daemon's reading, and its words. */
export function endShape(table: FromTable): { at: string; derived: string; text: string; numeric: boolean } {
  const { at, derived, text: words, numeric } = SHAPES[table];
  return { at, derived, text: words, numeric };
}

/** An endpoint with its id as the table keeps it ("07" is "7"), for a caller that builds one from a row. */
export function canonicalEnd(e: Endpoint): Endpoint {
  return canonical(e);
}

// ---------------------------------------------------------------------------
// A lesson's evidence as links (links round 3)
// ---------------------------------------------------------------------------

/** The writer of a taught link carried over from the evidence of a lesson the mind kept itself. The mind's own word, said through no door of its own. */
export const EVIDENCE_LINK_WRITER = "self:evidence";
/** The writer of one carried over from a lesson the daemon drafted and the mind accepted (daemon:lessons is that lesson's writer). */
export const EVIDENCE_LINK_DAEMON_WRITER = "daemon:lessons";
/** The judgment a daemon-drafted lesson's links carry (a daemon row needs one; it holds no word of any memory). */
const EVIDENCE_JUDGMENT = "cited as evidence by the lesson when it was drafted";

/** The tables a lesson's evidence names (`lessons.evidence`: {t, id}). */
const EVIDENCE_FROM: readonly string[] = ["observations", "journals", "events", "predictions"];

/** The lesson whose evidence is carried: who wrote it and who accepted it decide how its links are written. */
export interface EvidenceLesson {
  id: number;
  writtenBy: string;
  confirmedBy: string | null;
}

/** What carrying a lesson's evidence into links came to: counts only. */
export interface EvidenceLinked {
  /** Links written now. */
  written: number;
  /** Links that were there already (a second run writes none). */
  existing: number;
  /** Evidence that names no row any more (deleted, or an id the table cannot hold). Skipped. */
  gone: number;
  /** Evidence that is the daemon's reading, which no link may name. Skipped. */
  derived: number;
  /** Evidence whose link the mind retracted or declined: a no stays a no. Skipped. */
  declined: number;
  /** Links that could not be written (a database refusal). Said, never hidden. */
  failed: number;
  /** True when the lesson is not the mind's to carry: a draft of the daemon's that the mind has not accepted, or a writer this does not know. Nothing was written. */
  notCarried: boolean;
}

/**
 * One taught link from each memory a lesson cites as evidence to the lesson, in the caller's transaction: the
 * `lessons.evidence` column, which stays as a read cache, said as links. Never a duplicate, never a revival: a pair that already
 * has a live taught link is left (counted as existing), and one the mind retracted or declined is not written again.
 * Evidence that is gone or derived is skipped and counted.
 *
 * Written confirmed (the lesson cites it: that was the mind's word) as the lesson itself was: by `self:evidence` for a lesson the mind
 * wrote, known_as inferred; for a lesson the daemon drafted and the mind accepted, by `daemon:lessons` with the mind's confirmer
 * and a judgment that names no memory. It is a derivation link, so no order of time is asked of it, and it does not touch the
 * observation at its end (the mind did not link by hand, and the touch counts toward the deep pass). Each link is its own savepoint.
 */
export async function writeEvidenceLinks(
  tx: Tx, lesson: EvidenceLesson, evidence: ReadonlyArray<{ t: string; id: number }>,
): Promise<EvidenceLinked> {
  const out: EvidenceLinked = { written: 0, existing: 0, gone: 0, derived: 0, declined: 0, failed: 0, notCarried: false };
  const own = isSelf(lesson.writtenBy);
  const accepted = lesson.writtenBy.startsWith("daemon:") && lesson.confirmedBy !== null && isSelf(lesson.confirmedBy);
  if (!own && !accepted) { out.notCarried = true; return out; }
  const to: Endpoint = { table: "lessons", id: String(lesson.id) };
  const seen = new Set<string>();
  for (const e of evidence) {
    if (!e || !EVIDENCE_FROM.includes(e.t)) { out.gone++; continue; }
    const from = canonical({ table: e.t as FromTable, id: String(e.id) });
    const key = `${from.table}:${from.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!idFits(from)) { out.gone++; continue; }
    const found = await find(tx, from);
    if (!found) { out.gone++; continue; }
    if (found.derived) { out.derived++; continue; }
    const refused = await tx.one(`
      SELECT 1 AS one FROM memory_links
      WHERE from_table = $1 AND from_id = $2 AND to_table = $3 AND to_id = $4 AND kind = 'taught'
        AND status IN ('declined', 'retracted') AND NOT shadow
      LIMIT 1
    `, [from.table, from.id, to.table, to.id]);
    if (refused) { out.declined++; continue; }
    try {
      const w = await tx.savepoint(() => putLink(tx, {
        from, to, family: "derivation", kind: "taught", status: "confirmed",
        knownAs: own ? "inferred" : "derived",
        writtenBy: own ? EVIDENCE_LINK_WRITER : EVIDENCE_LINK_DAEMON_WRITER,
        confirmedBy: own ? null : lesson.confirmedBy,
        judgment: own ? null : EVIDENCE_JUDGMENT,
        reason: null,
        touch: false,
      }));
      if (w.existing) out.existing++; else out.written++;
    } catch (err) {
      out.failed++;
      console.error(`[links] a lesson's evidence link was not kept: ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}

/** Whether the mind has the links switch on, read on the handle given (a transaction or the pool). Off when it cannot be read. */
export async function linksOnIn(db: Q): Promise<boolean> {
  try {
    const row = await db.one(`SELECT value = 'true'::jsonb AS is_on FROM mind_settings WHERE key = 'links'`);
    return row?.is_on === true;
  } catch {
    return false;
  }
}

/**
 * A new lesson's evidence, as links, for a mind with the links switch on: nothing at all without it. In the transaction given, and
 * inside a savepoint, so a failure cannot take the lesson with it; returns null when the switch is off or when it failed (logged).
 */
export async function carryLessonEvidence(
  tx: Tx, lesson: EvidenceLesson, evidence: ReadonlyArray<{ t: string; id: number }>,
): Promise<EvidenceLinked | null> {
  if (!evidence.length) return null;
  try {
    if (!(await linksOnIn(tx))) return null;
    return await tx.savepoint(() => writeEvidenceLinks(tx, lesson, evidence));
  } catch (err) {
    console.error(`[links] a lesson's evidence was not carried into links: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

export interface MemoryLink {
  id: number;
  from: Endpoint;
  to: Endpoint;
  family: LinkFamily;
  kind: LinkKind | null;
  status: "proposed" | "confirmed" | "declined" | "retracted";
  writtenBy: string;
  confirmedBy: string | null;
  judgment: string | null;
  /** The words in the from memory the daemon read as naming the other (a daemon row only). */
  quote: string | null;
  reason: string | null;
  resolutionNote: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

const asDate = (v: unknown): Date | null => (v instanceof Date ? v : v == null ? null : new Date(String(v)));

function rowOf(r: Record<string, unknown>): MemoryLink {
  return {
    id: Number(r.id),
    from: { table: r.from_table as FromTable, id: String(r.from_id) },
    to: { table: r.to_table as FromTable, id: String(r.to_id) },
    family: r.family as LinkFamily,
    kind: (r.kind as LinkKind | null) ?? null,
    status: r.status as MemoryLink["status"],
    writtenBy: String(r.written_by),
    confirmedBy: (r.confirmed_by as string | null) ?? null,
    judgment: (r.judgment as string | null) ?? null,
    quote: (r.quote as string | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    resolutionNote: (r.resolution_note as string | null) ?? null,
    createdAt: asDate(r.created_at) ?? new Date(0),
    resolvedAt: asDate(r.resolved_at),
  };
}

const LINK_COLUMNS = `id, from_table, from_id, to_table, to_id, family, kind, status, written_by, confirmed_by,
  judgment, quote, reason, resolution_note, created_at, resolved_at`;

/** One link the mind can see (never a shadow row), locked for an answer. */
async function liveLink(tx: Tx, id: number): Promise<MemoryLink | null> {
  const row = await tx.one(`SELECT ${LINK_COLUMNS} FROM memory_links WHERE id = $1 AND NOT shadow FOR UPDATE`, [id]);
  return row ? rowOf(row) : null;
}

/**
 * The mind confirms a link the daemon proposed. Stamps the touch. No pass
 * proposes kept_despite (it is the mind keeping what it overturned); should
 * a row of that kind ever wait, it is confirmed only with a reason and an
 * own overturn of its to end standing, as the mind links it. Throws
 * LinkRefused.
 */
export async function confirmLink(tx: Tx, ctx: WriteContext, id: number, reason?: string | null): Promise<MemoryLink> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("confirms a link", ctx.actor));
  const link = await liveLink(tx, id);
  if (!link) throw new LinkRefused(LINK_NOT_FOUND(id));
  if (link.status !== "proposed") throw new LinkRefused(LINK_NOT_PROPOSED(id, link.status));
  if (link.kind === KEPT_DESPITE && !text(reason) && !text(link.reason)) throw new LinkRefused(LINK_KEPT_DESPITE_NO_REASON);
  await checkEndpoints(tx, link.from, link.to, link.family, false, link.kind);
  if (link.kind === KEPT_DESPITE && !(await overturnStands(tx, link.to))) throw new LinkRefused(LINK_KEPT_DESPITE_NOT_OVERTURNED(link.to));
  await tx.exec(`
    UPDATE memory_links SET status = 'confirmed', confirmed_by = $1, resolved_at = NOW(), reason = COALESCE($2, reason)
    WHERE id = $3
  `, [ctx.actor, text(reason), id]);
  await stamp(tx, link.from, link.to);
  await touchLinks(tx, [id]);
  return { ...link, status: "confirmed", confirmedBy: ctx.actor, reason: text(reason) ?? link.reason };
}

/** The mind declines a link the daemon proposed. The touch stays as it was. Throws LinkRefused. */
export async function declineLink(tx: Tx, ctx: WriteContext, id: number, note?: string | null): Promise<MemoryLink> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("declines a link", ctx.actor));
  const link = await liveLink(tx, id);
  if (!link) throw new LinkRefused(LINK_NOT_FOUND(id));
  if (link.status !== "proposed") throw new LinkRefused(LINK_NOT_PROPOSED(id, link.status));
  await tx.exec(`UPDATE memory_links SET status = 'declined', resolved_at = NOW(), resolution_note = $1 WHERE id = $2`, [text(note), id]);
  await touchLinks(tx, [id]);
  return { ...link, status: "declined", resolutionNote: text(note) };
}

/**
 * The mind takes back a link it made or confirmed. The row stays, retracted,
 * with the note; the pair can be linked again. linked_at stays: a
 * retraction does not un-touch. Throws LinkRefused.
 */
export async function retractLink(tx: Tx, ctx: WriteContext, id: number, note?: string | null): Promise<MemoryLink> {
  if (!isSelf(ctx.actor)) throw new LinkRefused(LINK_NOT_THE_MIND("retracts a link", ctx.actor));
  const link = await liveLink(tx, id);
  if (!link) throw new LinkRefused(LINK_NOT_FOUND(id));
  if (link.status !== "confirmed") throw new LinkRefused(LINK_NOT_STANDING(id, link.status));
  await tx.exec(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW(), resolution_note = $1 WHERE id = $2`, [text(note), id]);
  await touchLinks(tx, [id]);
  return { ...link, status: "retracted", resolutionNote: text(note) };
}

/** The table the removals ledger names for links that went with a memory. */
const LINKS_TABLE = "memory_links";

/**
 * Before memories are deleted, in the delete's own transaction: every link
 * from or to one of them goes with them (Simon, 5 Oct, answer 11: "The
 * delete takes its links, recorded in removals"). Every status goes, a
 * retracted or declined one too, and the daemon's shadow rows (batch N3):
 * a link to a memory that is gone names nothing. Recorded in the removals
 * ledger like any other delete, by the delete's own actor: one row, the
 * link's id when one went, a batch (no id) when several did. The ledger
 * keeps no word of a link, as of anything (0038).
 *
 * `ids` are the deleted rows' ids as their table holds them; a number id is
 * kept canonical here, as every link keeps it. Returns how many went.
 */
export async function dropLinksOf(tx: Tx, table: FromTable, ids: Array<string | number>, actor: string): Promise<number> {
  const keys = [...new Set(ids.map((id) => canonical({ table, id: String(id) }).id))];
  if (!keys.length) return 0;
  // What the memory was about (memory_entities, 0011) goes with it, recorded the same way.
  await dropAboutOf(tx, table, keys, actor);
  const found = ((await tx.many(`
    SELECT id FROM memory_links
    WHERE (from_table = $1 AND from_id = ANY($2::text[])) OR (to_table = $3 AND to_id = ANY($4::text[]))
    ORDER BY id
    FOR UPDATE
  `, [table, keys, table, keys]))).map((r) => Number((r as { id: unknown }).id));
  if (!found.length) return 0;
  return deleteRecorded(tx, `DELETE FROM memory_links WHERE id = ANY($1::bigint[])`, [found],
    { table: LINKS_TABLE, rowId: found.length === 1 ? found[0] : null, actor });
}

/**
 * The links the mind can see from or to one memory, newest first, every
 * status (a retracted link is part of the history); or, with no memory, the
 * live ones (proposed and confirmed), newest first. Never a shadow row.
 */
export async function readLinks(env: Env, of: Endpoint | null, limit = 20): Promise<{ total: number; rows: MemoryLink[] }> {
  const where = of
    ? `NOT shadow AND ((from_table = $1 AND from_id = $2) OR (to_table = $3 AND to_id = $4))`
    : `NOT shadow AND status IN ('proposed', 'confirmed')`;
  const binds = of ? [of.table, of.id, of.table, of.id] : [];
  const rows = await dbOf(env).many(`
    SELECT ${LINK_COLUMNS}, COUNT(*) OVER () AS total FROM memory_links
    WHERE ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT ${Math.max(1, Math.min(100, Math.round(limit)))}
  `, binds);
  return { total: rows.length ? Number(rows[0].total) : 0, rows: rows.map(rowOf) };
}

/** A few words of each endpoint, by "table:id"; a row that is gone is left out. */
export async function readWords(env: Env, ends: Endpoint[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of ends) {
    const key = `${e.table}:${e.id}`;
    if (out.has(key) || !SHAPES[e.table]) continue;
    const found = await find(dbOf(env), e).catch(() => null);
    if (found) out.set(key, found.words);
  }
  return out;
}

/**
 * When each endpoint was recorded, and its words, by "table:id"; a row that
 * is gone is left out. For a reader that dates what it quotes (the landing
 * question, phase 7 n5).
 */
export async function readEnds(env: Env, ends: Endpoint[]): Promise<Map<string, { at: Date | null; words: string }>> {
  const out = new Map<string, { at: Date | null; words: string }>();
  for (const e of ends) {
    const key = `${e.table}:${e.id}`;
    if (out.has(key) || !SHAPES[e.table]) continue;
    const found = await find(dbOf(env), e).catch(() => null);
    if (found) out.set(key, { at: found.at, words: found.words });
  }
  return out;
}

/** The memories recorded on one day of the mind's, a few of each table, for the mind to pick one by id. Never derived ones. */
export async function readDay(env: Env, day: string, only: LinkTable | null, per = 8): Promise<Array<{ e: Endpoint; words: string }>> {
  const out: Array<{ e: Endpoint; words: string }> = [];
  for (const table of only ? [only] : LINK_TABLES) {
    const s = SHAPES[table];
    const r = await dbOf(env).many(`
      SELECT id, ${s.text} AS words FROM ${table}
      WHERE (${s.at} AT TIME ZONE $1)::date = $2::date AND NOT COALESCE(${s.derived}, FALSE)
      ORDER BY ${s.at}, id
      LIMIT ${per}
    `, [mindTimeZone(env), day]);
    for (const row of r) {
      out.push({ e: { table, id: String(row.id) }, words: String(row.words ?? "") });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// because on the write verbs
// ---------------------------------------------------------------------------

export interface BecauseItem {
  to: Endpoint;
  kind: LinkKind | null;
}

export interface BecauseRequest {
  items: BecauseItem[];
  /** The mind's why, kept on each link: change_reason when given, else reason. */
  reason: string | null;
}

/** MCP clients sometimes send a list or an object as a JSON string. */
function structured(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s.startsWith("[") && !s.startsWith("{")) return v;
  try { return JSON.parse(s); } catch { return v; }
}

/**
 * params.because read as items, or a problem (said to the mind; nothing
 * is written then). One {t, id, kind?} or a list of them.
 */
export function parseBecause(raw: unknown): BecauseItem[] | string {
  const v = structured(raw);
  const list = Array.isArray(v) ? v : [v];
  if (!list.length) return BECAUSE_EMPTY;
  if (list.length > BECAUSE_MAX) return BECAUSE_TOO_MANY(list.length);
  const items: BecauseItem[] = [];
  for (const x of list) {
    if (!x || typeof x !== "object" || Array.isArray(x)) {
      return BECAUSE_SHAPE;
    }
    const to = endpointOf(x);
    if (typeof to === "string") return to;
    const k = kindOf((x as Record<string, unknown>).kind);
    if (typeof k === "string") return k;
    const kind = k.kind;
    if (!items.some((i) => i.to.table === to.table && i.to.id === to.id && i.kind === kind)) items.push({ to, kind });
  }
  return items;
}

/**
 * because on a verb, read before the verb writes anything. null when there
 * is none, or when this mind has not switched links on (then it is ignored,
 * as any parameter the verb does not know always was). A string is the
 * whole reply: the because cannot be kept, and the verb must write nothing.
 * Otherwise every memory it names is there and is not derived.
 *
 * The reason kept on each link is the verb's change_reason when given (it
 * is then the change's reason too, through withSelfChange), else its
 * reason (spine_amend's, compass's, or the one listed beside because);
 * `fallback` is a verb's own last word on why (episode_record changed.reason).
 * A because that names kind kept_despite is refused here, before the verb
 * writes anything, when the verb was given no reason or change_reason (the
 * fallback does not count: a tension's context or a resolution note is not
 * why the mind keeps what it overturned), or when the memory it names has
 * no own overturn standing (writeOwnLink).
 */
export async function becauseOf(
  env: Env,
  params: Record<string, unknown>,
  tool: string,
  fallback: unknown = null,
): Promise<BecauseRequest | string | null> {
  if (params.because === undefined || params.because === null) return null;
  if (!(await readMindFlag(env, "links"))) return null;
  const items = parseBecause(params.because);
  if (typeof items === "string") return BECAUSE_REFUSED(tool, items);
  const own = text(params.change_reason) ?? text(params.reason);
  const reason = own ?? text(fallback);
  if (!own && items.some((i) => i.kind === KEPT_DESPITE)) return BECAUSE_REFUSED(tool, BECAUSE_KEPT_DESPITE_NO_REASON);
  for (const item of items) {
    const found = await find(dbOf(env), item.to);
    if (!found) return BECAUSE_REFUSED(tool, LINK_NO_SUCH(item.to));
    if (found.derived) return BECAUSE_REFUSED(tool, LINK_DERIVED(item.to));
    if (item.kind === KEPT_DESPITE && !(await overturnStands(dbOf(env), canonical(item.to)))) {
      return BECAUSE_REFUSED(tool, BECAUSE_KEPT_DESPITE_NOT_OVERTURNED(item.to));
    }
  }
  return { items, reason };
}

export interface BecauseOutcome {
  kept: Array<{ to: Endpoint; kind: LinkKind | null; id: number; existing: boolean; confirmedNow: boolean }>;
  notKept: Array<{ to: Endpoint; why: string }>;
}

/**
 * Every link a because asks for, from each row the verb wrote or acted on,
 * in the caller's transaction. Each is dated by the act (now), so a kind
 * may name a memory newer than the row acted on. A link that cannot be
 * kept (the memory went between the check and now, the row acted on is the
 * memory named) is said, and the rest are kept: each runs in a savepoint.
 * Every observation the because names is touched, kept or not: the mind
 * cited it, and the verb has acted.
 */
export async function writeBecause(tx: Tx, ctx: WriteContext, from: Endpoint[], req: BecauseRequest): Promise<BecauseOutcome> {
  const out: BecauseOutcome = { kept: [], notKept: [] };
  for (const f of from) {
    for (const item of req.items) {
      try {
        const w = await tx.savepoint(() =>
          writeOwnLink(tx, ctx, { from: f, to: item.to, kind: item.kind, reason: req.reason, fromIsAct: true }));
        out.kept.push({ to: item.to, kind: item.kind, id: w.id, existing: w.existing, confirmedNow: w.confirmedNow });
      } catch (e) {
        if (!(e instanceof LinkRefused)) throw e;
        out.notKept.push({ to: item.to, why: e.message });
      }
    }
  }
  // A kept link stamped its ends already (putLink); a named memory whose link was not kept is stamped here.
  if (out.notKept.length && isSelf(ctx.actor)) await stamp(tx, ...out.notKept.map((n) => n.to));
  return out;
}

/** The lines a because adds to a reply, each on its own line, or "". */
export function describeBecause(out: BecauseOutcome): string {
  const lines: string[] = [];
  // One name per memory named, however many rows it was linked from.
  const names = new Map<string, string>();
  for (const k of out.kept) {
    const key = `${k.to.table}:${k.to.id}:${k.kind ?? ""}`;
    if (!names.has(key)) names.set(key, BECAUSE_NAMED(k.to, k.kind, k.confirmedNow ? BECAUSE_CONFIRMED : k.existing ? BECAUSE_ALREADY : ""));
  }
  if (names.size) lines.push(BECAUSE_KEPT([...names.values()]));
  const whys = [...new Set(out.notKept.map((n) => n.why))];
  if (whys.length) lines.push(BECAUSE_NOT_KEPT(whys));
  return lines.length ? `\n${lines.join("\n")}` : "";
}

/**
 * The links of a because, after the verb has written, in a transaction of
 * their own. Never throws: the verb has done its work, and what could not
 * be linked is said in the reply. "" when there is no because.
 */
export async function linkBecause(env: Env, ctx: WriteContext, from: Endpoint[], req: BecauseRequest | null): Promise<string> {
  if (!req) return "";
  if (!from.length) return `\n${BECAUSE_NOTHING}`;
  try {
    return describeBecause(await withTx(env, (tx) => writeBecause(tx, ctx, from, req)));
  } catch (e) {
    console.error(`[links] because not kept: ${e instanceof Error ? e.message : e}`);
    return `\n${BECAUSE_FAILED}`;
  }
}
