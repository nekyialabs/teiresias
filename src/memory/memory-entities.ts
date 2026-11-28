/**
 * What a memory is about (memory_entities, 0011; the linking analysis, step 2).
 *
 * A row says one memory (an observation, a journal, a lesson, a want ...) is ABOUT a thing, or only MENTIONS it. A memory has many
 * rows and a thing has many memories: the key is (memory kind, memory id, entity, role), and every row carries a weight, 0 to 1.
 * thread_entities and event_participants keep their own tables; this is for the rest.
 *
 *   about: on a write   the mind's own word, on the write verbs (mind_write, lesson_keep, predict, quietly_want, small_joy,
 *                       weather_log, episode_record, spine_amend). A list of names, or {name, weight?, new?}. Behind the `links`
 *                       switch, as `because` is. aboutOf reads and checks it before the verb writes anything (a shape it
 *                       cannot read refuses, with nothing written); linkAbout keeps it after, in a transaction of its own, and
 *                       never throws: the verb has done its work.
 *   names               resolve as other writes by name do: exactly, apart from case, apart from case and spaces, and through an
 *                       alias or a merged-away name. A name that resolves to nothing is NOT made: the reply offers it ("create
 *                       new: about [{name, new: type}]"). With `new: <entity_type>` it is made, through the entity write
 *                       mind_write type entity uses, and linked. A `new` on a name that is already a thing is ignored, and said.
 *   rows written        role about, known_as lived, status confirmed, written_by the actor. The first name with no weight is 1
 *                       (ABOUT_MAIN_WEIGHT), the others 0.6 (ABOUT_OTHER_WEIGHT); a weight given is kept. A name twice is one row,
 *                       the higher weight.
 *   editing             addAbout, removeAbout, declineAbout: the engines under mind_edit (about_add ...) and graph_shape. A row the
 *                       mind wrote is removed; a row a pass read from the words (known_as derived) is declined, never deleted, so
 *                       the same link is not proposed again. Declined rows are for the readers to skip.
 *   a memory deleted    takes its rows (dropAboutOf, called by links.ts dropLinksOf, recorded in the removals ledger); the trigger of
 *                       0011 is the backstop for kinds with no delete door of their own.
 *   a merge             repoints the rows with the entity (the foreign key, shared/surgery.ts) and folds the two a memory had into
 *                       one: the higher weight, the stronger role (about beats mentions), the better status (mergeAboutRows).
 *   readers             readAboutThis ("About this:" under a thing, in graph_look and bond_enter), readAboutOfMany (the cue's dry run).
 *
 * The daemon's name pass (daemon/name-pass.ts, links round 2; the `link_names` switch with `links`) writes role mentions, known_as
 * derived, written_by daemon:names, at ABOUT_DERIVED_MENTION_WEIGHT, through putAbout with `standing: true`: status confirmed at once,
 * confirmed_by NULL, resolved_at now (migration 0013 lets the table hold that one shape). It stands: it counts straight away and has
 * no confirmer. The mind declines it the way it declines any row read from the words (graph_shape / mind_edit about_decline), and
 * the declined row stays, so the pass never writes it again. Every other daemon writer proposes, as before.
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { deleteRecorded } from "./removals";
import { writeEntity } from "./entities";
import { resolveEntity } from "./entity-resolve";
import { ENTITY_TYPES } from "./vocabulary";
import { readMindFlag } from "../shared/mind-settings";
import { snippet } from "../shared/text";
import {
  ABOUT_TABLES, ABOUT_MAX, ABOUT_MAIN_WEIGHT, ABOUT_OTHER_WEIGHT, ABOUT_MENTION_WEIGHT, ABOUT_DERIVED_MENTION_WEIGHT,
  ABOUT_THIS_LINES, ABOUT_THIS_CHARS,
} from "../shared/constants";
import {
  ABOUT_SHAPE, ABOUT_EMPTY, ABOUT_TOO_MANY, ABOUT_BAD_WEIGHT, ABOUT_BAD_NEW, ABOUT_REFUSED, ABOUT_KEPT, ABOUT_NAMED, ABOUT_OFFER,
  ABOUT_NEW_IGNORED, ABOUT_FAILED, ABOUT_NOTHING, ABOUT_THIS_HEADING, ABOUT_THIS_LINE, ABOUT_THIS_MORE, ABOUT_NO_MEMORY,
  ABOUT_DONE_ADDED, ABOUT_DONE_MENTIONS, ABOUT_DONE_REMOVED, ABOUT_DONE_DECLINED, ABOUT_DECLINE_IS_YOURS, ABOUT_NOT_LINKED,
  ABOUT_NOTHING_CHANGED,
} from "../voice/about";
import { mcpContext } from "./context";
import { dbOf, type Q } from "../db";

export type AboutTable = (typeof ABOUT_TABLES)[number];
export type AboutRole = "about" | "mentions";

/** One memory: its kind and its id as the table holds it (a number id canonical). */
export interface Memory {
  table: AboutTable;
  id: string;
}

/** How each kind is read: its words, what makes it live, the name it goes by, and whether its ids are numbers. */
const KINDS: Record<AboutTable, { label: string; words: string; live: string; numeric: boolean }> = {
  observations: { label: "observation", words: "content", live: "archived_at IS NULL AND (valid_until IS NULL OR valid_until > now()) AND superseded_by IS NULL", numeric: true },
  journals: { label: "journal", words: "content", live: "TRUE", numeric: true },
  events: { label: "event", words: "title", live: "archived_at IS NULL", numeric: true },
  lessons: { label: "lesson", words: "text", live: "status = 'kept'", numeric: true },
  predictions: { label: "prediction", words: "claim", live: "status <> 'withdrawn'", numeric: true },
  inner_entries: { label: "want", words: "body", live: "archived_at IS NULL", numeric: true },
  threads: { label: "thread", words: "content", live: "merged_into IS NULL", numeric: false },
  tensions: { label: "tension", words: "pole_a || ' / ' || pole_b", live: "resolved_at IS NULL", numeric: false },
  identity: { label: "spine", words: "content", live: "archived_at IS NULL", numeric: true },
  compass: { label: "bearing", words: "content", live: "TRUE", numeric: true },
  images: { label: "image", words: "description", live: "archived_at IS NULL", numeric: true },
  relational_state: { label: "feeling", words: "feeling || ' toward ' || person", live: "retracted_at IS NULL", numeric: true },
};

/**
 * How a kind is read: its words (an SQL expression over the table's own columns), the test for a live row, and whether its ids are
 * numbers. The one place the live tests are written: "About this:" reads them, and so do the name pass and its dry run (the same tests
 * as memory/unlinked.ts, which holds the observation's and the prediction's as OBSERVATION_LIVE and PREDICTION_LIVE).
 */
export function aboutKindSpec(table: AboutTable): { words: string; live: string; numeric: boolean } {
  const { words, live, numeric } = KINDS[table];
  return { words, live, numeric };
}

/**
 * A kind by exactly the name the schema lists (graph_shape's `t` enum is ABOUT_TABLES): the handler offers no alias the schema does
 * not, so the two agree. Case and surrounding space are forgiven; nothing else.
 */
export function aboutTableOf(v: unknown): AboutTable | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  return (ABOUT_TABLES as readonly string[]).includes(t) ? (t as AboutTable) : null;
}

/**
 * A table's id compared with a list of ids as the index can use it: a number id against numbers (never `id::text`, which reads every
 * row), a text id against text. `idsFor` makes the list: for a number id only the ones that are whole numbers (a canonical id is, and
 * anything else names no row, so it is left out rather than failing the cast).
 */
const idAny = (numeric: boolean): string => (numeric ? "id = ANY($1::bigint[])" : "id = ANY($1::text[])");
const idsFor = (numeric: boolean, ids: string[]): string[] => (numeric ? ids.filter((i) => /^\d{1,15}$/.test(i)) : ids);

/** The largest id a SERIAL (int4) table holds; a bigserial table's ids are read to 15 digits. */
const INT4_MAX = 2147483647;
const SERIAL: ReadonlySet<AboutTable> = new Set(["observations", "journals", "identity", "compass", "images", "relational_state"]);

/**
 * A memory's id as kept: a number id by its number ("07" is "7"), a text id as given. Null when it names nothing, an id past what its
 * table can hold included (so it is "no such memory" and never a database error).
 */
export function aboutIdOf(table: AboutTable, v: unknown): string | null {
  const raw = typeof v === "number" || typeof v === "string" ? String(v).trim().replace(/^#/, "") : "";
  if (!raw) return null;
  if (!KINDS[table].numeric) return raw;
  if (!/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return SERIAL.has(table) && n > INT4_MAX ? null : String(n);
}

/** The name a kind goes by: "observation", "journal", "want" (the cue's structure lane prints it in a line). */
export const aboutKindLabel = (table: AboutTable): string => KINDS[table].label;

/** The name a memory goes by in a reply: "journal #12". */
export const memoryLabel = (m: Memory): string => `${KINDS[m.table].label} #${m.id}`;

const ACTOR = /^(self|daemon):[a-z][a-z0-9_]{0,31}$/;
/** The name pass (daemon/name-pass.ts): the one daemon writer whose rows stand at once (putAbout standing). */
export const NAME_PASS_ACTOR = "daemon:names";
/** First key of the advisory lock putAbout takes on one memory (the second is its table and id). Unique to this: tend.ts uses 54020. */
const ABOUT_MEMORY_LOCK = 54021;
const isDaemon = (actor: string): boolean => actor.startsWith("daemon:");
/**
 * Who a row is written by. The column holds the mind (`self`, `self:<door>`) or a daemon pass and nothing else (its CHECK), so any
 * other actor (an HTTP caller's `http:<x>`) is refused rather than recorded as the mind. No HTTP route reaches these writers today.
 */
function writerOf(actor: string): string {
  if (actor === "self" || ACTOR.test(actor)) return actor;
  throw new Error(`an about is written by the mind or a daemon pass, not '${actor}'`);
}

/** The id as its table holds it: a number written any way ("007") is that number; a text id is itself. */
const tableId = (m: Memory): string => (KINDS[m.table].numeric ? String(Number(m.id)) : m.id);

/**
 * The per-memory advisory lock (ABOUT_MEMORY_LOCK, hashtext of "table:id") for every distinct memory in `mems`, taken together, in sorted
 * order of the key. Both writers that take more than one (putAboutMany, and writeAbout, which a mind's write goes through) lock this
 * way, so two transactions never wait on each other for two memories in opposite order: a mind's write (thing by thing) and a night
 * batch (memory by memory) used to ask for them in different orders. putAbout's own lock on a memory already held is taken again at no cost.
 */
async function lockMemories(tx: Tx, mems: readonly Memory[]): Promise<void> {
  const keys = [...new Set(mems.map((m) => `${m.table}:${m.id}`))].sort();
  if (!keys.length) return;
  await tx.many(
    `SELECT pg_advisory_xact_lock($1::int, hashtext(s.k)) FROM (SELECT k FROM unnest($2::text[]) AS k ORDER BY k) s`,
    [ABOUT_MEMORY_LOCK, keys]);
}

// ---------------------------------------------------------------------------
// Reading about:
// ---------------------------------------------------------------------------

export interface AboutItem {
  name: string;
  /** A weight the mind gave, or null for the default. */
  weight: number | null;
  /** An entity_type to make the thing with, when no thing has the name. */
  newType: string | null;
}

export interface AboutRequest {
  items: AboutItem[];
  /** The string of a free-text about (quietly_want, small_joy): a name that resolves is linked, one that does not is only text. */
  quiet: boolean;
}

/** MCP clients sometimes send a list as a JSON string. */
function structured(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s.startsWith("[") && !s.startsWith("{")) return v;
  try { return JSON.parse(s); } catch { return v; }
}

/** `about` as items, or a problem (said to the mind; nothing is written then). A name, an {name, weight?, new?}, or a list of them. */
export function parseAbout(raw: unknown): AboutItem[] | string {
  const v = structured(raw);
  const list = Array.isArray(v) ? v : [v];
  if (!list.length) return ABOUT_EMPTY;
  if (list.length > ABOUT_MAX) return ABOUT_TOO_MANY(list.length);
  const items: AboutItem[] = [];
  for (const x of list) {
    if (typeof x === "string") {
      if (!x.trim()) return ABOUT_SHAPE;
      items.push({ name: x.trim(), weight: null, newType: null });
      continue;
    }
    if (!x || typeof x !== "object" || Array.isArray(x)) return ABOUT_SHAPE;
    const o = x as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name) return ABOUT_SHAPE;
    let weight: number | null = null;
    if (o.weight !== undefined && o.weight !== null && o.weight !== "") {
      // A number, as the schema says; a numeric string is not read as one.
      const w = o.weight;
      if (typeof w !== "number" || !Number.isFinite(w) || w < 0 || w > 1) return ABOUT_BAD_WEIGHT(name);
      weight = w;
    }
    let newType: string | null = null;
    if (o.new !== undefined && o.new !== null && o.new !== "") {
      if (typeof o.new !== "string" || !(ENTITY_TYPES as readonly string[]).includes(o.new.trim())) return ABOUT_BAD_NEW(name, ENTITY_TYPES);
      newType = o.new.trim();
    }
    items.push({ name, weight, newType });
  }
  return items;
}

/**
 * about on a verb, read before the verb writes anything. null when there is none, or when this mind has not switched links on (then
 * it is ignored, as any parameter the verb does not know always was). A string is the whole reply: the about cannot be read, and the
 * verb must write nothing. `freeText`: the verb already has a free-text `about` (quietly_want, small_joy); a plain string there stays
 * that text and is also tried as the name of a thing.
 */
export async function aboutOf(env: Env, params: Record<string, unknown>, tool: string, freeText = false): Promise<AboutRequest | string | null> {
  const raw = params.about;
  if (raw === undefined || raw === null || raw === "") return null;
  if (!(await readMindFlag(env, "links"))) return null;
  if (freeText && typeof raw === "string") {
    const s = raw.trim();
    if (!s.startsWith("[") && !s.startsWith("{")) return s ? { items: [{ name: s, weight: null, newType: null }], quiet: true } : null;
  }
  const items = parseAbout(raw);
  if (typeof items === "string") return ABOUT_REFUSED(tool, items);
  return { items, quiet: false };
}

// ---------------------------------------------------------------------------
// Resolving names
// ---------------------------------------------------------------------------

export interface ResolvedAbout {
  item: AboutItem;
  entity: { id: number; name: string } | null;
  /** The name as written, when it reached the thing through an alias or another spelling. */
  via: string | null;
  /** The thing was made now, by `new`. */
  made: boolean;
  /** `new` was given and the name already was a thing. */
  newIgnored: boolean;
}

/**
 * Each name to its thing, through aliases as writes by name do; a name that is no thing is made when it gave `new`, and otherwise
 * left unresolved (never made silently).
 */
export async function resolveAbout(env: Env, ctx: WriteContext, items: AboutItem[], allowNew = true): Promise<ResolvedAbout[]> {
  const out: ResolvedAbout[] = [];
  // Things this call made: a later mention of one is the same thing, and its `new` is not "ignored".
  const madeHere = new Set<number>();
  for (const item of items) {
    const found = await resolveEntity(env, item.name, { live: ["exact", "case", "case-and-space"], alias: true });
    if (found) {
      out.push({
        item, entity: { id: found.id, name: found.name }, via: found.name === item.name ? null : item.name, made: false,
        newIgnored: item.newType !== null && !madeHere.has(found.id),
      });
      continue;
    }
    if (item.newType && allowNew) {
      const made = await writeEntity(env, ctx, { name: item.name, entityType: item.newType, contents: [], fields: { context: "default" } });
      if (made.entityId !== null) {
        madeHere.add(made.entityId);
        out.push({ item, entity: { id: made.entityId, name: made.merged ? made.merged.name : item.name }, via: made.merged ? item.name : null, made: true, newIgnored: false });
        continue;
      }
    }
    out.push({ item, entity: null, via: null, made: false, newIgnored: false });
  }
  return out;
}

interface Chosen {
  entity: { id: number; name: string };
  weight: number;
  /** Some mention of the thing gave a weight: it stands over any default, and over a row already there. */
  explicit: boolean;
  r: ResolvedAbout;
}

/**
 * The weight each resolved thing gets, once per thing. A weight the mind gave wins over every default (the highest given, if several
 * mentions gave one); with none given, the place of its first mention decides: the first is the main one, the others less.
 */
function weighted(resolved: ResolvedAbout[], defaultFirst: number, defaultOther: number): Chosen[] {
  const byEntity = new Map<number, Chosen>();
  resolved.forEach((r, i) => {
    if (!r.entity) return;
    const given = r.item.weight;
    const there = byEntity.get(r.entity.id);
    if (!there) {
      byEntity.set(r.entity.id, { entity: r.entity, weight: given ?? (i === 0 ? defaultFirst : defaultOther), explicit: given !== null, r });
    } else if (given !== null && (!there.explicit || given > there.weight)) {
      there.weight = given;
      there.explicit = true;
    }
  });
  return [...byEntity.values()];
}

// ---------------------------------------------------------------------------
// Writing rows
// ---------------------------------------------------------------------------

export interface PutAbout {
  mem: Memory;
  entityId: number;
  /** Left out: `about` for the mind, `mentions` for a daemon pass (the name pass reads mentions). */
  role?: AboutRole;
  weight: number;
  /** The mind named the weight itself: a row that was there takes it. Otherwise a row there keeps the higher. */
  explicit: boolean;
  actor: string;
  /**
   * The mind answers an offer: the id of the proposed row it accepts. The row is confirmed in place (status confirmed, confirmed_by
   * the actor, resolved_at now) and stays what it was otherwise (role, weight, who wrote it, read from the words), as a link the mind
   * confirms stays the daemon's (memory_links). Only the mind answers; a row that is not proposed is "already".
   */
  confirmRow?: number;
  /**
   * The name pass's row (links round 2): a new row stands at once. Status confirmed, known_as derived, confirmed_by NULL, resolved_at
   * now, written_by daemon:names, role mentions, weight ABOUT_DERIVED_MENTION_WEIGHT, whatever `role` and `weight` say. Only the name
   * pass asks for it (actor daemon:names; any other actor throws). Every other daemon writer keeps writing proposed. A row already
   * there is left alone exactly as for any daemon: the mind's, a proposal, a declined one.
   */
  standing?: boolean;
}

/**
 * One row for a memory and a thing, in the caller's transaction. A memory has at most one row for a thing.
 *
 * The mind (actor self, self:<door>) writes it confirmed and lived, or turns what is there (the daemon's reading, proposed or
 * declined, a mention) into its own, at the higher weight. A daemon pass (actor daemon:<pass>) can only propose: a new row is status
 * proposed, known_as derived, and a row already there, whoever wrote it and whatever it says (declined included), is left alone, so
 * a pass never overrules the mind or proposes again what it declined. Returns what happened.
 */
export async function putAbout(tx: Tx, p: PutAbout): Promise<"added" | "set" | "already"> {
  const writer = writerOf(p.actor);
  const daemon = isDaemon(writer);
  const standing = p.standing === true;
  if (standing && writer !== NAME_PASS_ACTOR) throw new Error(`only ${NAME_PASS_ACTOR} writes a standing row, not '${p.actor}'`);
  const wanted: AboutRole = standing ? "mentions" : p.role ?? (daemon ? "mentions" : "about");
  // One writer at a time for one memory. The key of the table includes the role, so with no row yet to lock (the FOR UPDATE below
  // locks nothing) a mind's `about` and a pass's `mentions` could both insert for one memory and one thing. The lock is the
  // transaction's own and ends with it; its first key is ABOUT_MEMORY_LOCK, which no other advisory lock in the repo uses
  // (tend.ts takes 54020 for a relation pair; the daemon and migrations use single bigint keys, a different lock space).
  await tx.one(`SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))`, [ABOUT_MEMORY_LOCK, `${p.mem.table}:${p.mem.id}`]);
  const rows = await tx.many<{ id: number; role: string; status: string; known_as: string; weight: number }>(`
    SELECT id, role, status, known_as, weight FROM memory_entities
    WHERE mem_table = $1 AND mem_id = $2 AND entity_id = $3
    ORDER BY (role = 'about') DESC, id
    FOR UPDATE
  `, [p.mem.table, p.mem.id, p.entityId]);
  if (p.confirmRow !== undefined) {
    if (daemon) throw new Error("only the mind confirms an about offer");
    const offer = rows.find((r) => Number(r.id) === p.confirmRow);
    if (!offer || offer.status !== "proposed") return "already";
    await tx.exec(`UPDATE memory_entities SET status = 'confirmed', confirmed_by = $1, resolved_at = NOW() WHERE id = $2`, [writer, offer.id]);
    return "set";
  }
  if (!rows.length) {
    if (daemon) {
      // A memory deleted while a pass was reading it would leave a row naming nothing (the delete's trigger has already run). Hold the
      // memory row itself, FOR KEY SHARE: a delete then waits for this transaction and its trigger takes the row with it. Gone: no row.
      const { numeric } = KINDS[p.mem.table];
      const held = await tx.one(`SELECT 1 AS one FROM ${p.mem.table} WHERE id = $1 FOR KEY SHARE`, [numeric ? Number(p.mem.id) : p.mem.id]);
      if (!held) return "already";
    }
    // A daemon proposes (resolved_at waits for the answer); the name pass's row stands, so it is resolved as it is written.
    const made = await tx.many(`
      INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${daemon && !standing ? "NULL" : "NOW()"})
      ${daemon ? "ON CONFLICT (mem_table, mem_id, entity_id, role) DO NOTHING" : ""}
      RETURNING id
    `, [p.mem.table, p.mem.id, p.entityId, wanted, standing ? ABOUT_DERIVED_MENTION_WEIGHT : p.weight,
      daemon && !standing ? "proposed" : "confirmed", daemon ? "derived" : "lived", writer]);
    return made.length ? "added" : "already";
  }
  if (daemon) return "already";
  const keep = rows[0];
  // A second row for the same thing (about and mentions both) folds into the first: the stronger role, the higher weight.
  if (rows.length > 1) await tx.exec(`DELETE FROM memory_entities WHERE id = ANY($1::bigint[])`, [rows.slice(1).map((r) => r.id)]);
  const mine = keep.status === "confirmed" && keep.known_as === "lived";
  // The stronger role stands: the mind saying "mentions" of what it said is about leaves it about.
  const role: AboutRole = rows.some((r) => r.role === "about") || wanted === "about" ? "about" : "mentions";
  if (rows.length === 1 && mine && role === keep.role && (!p.explicit || Number(keep.weight) === p.weight)) return "already";
  const weight = p.explicit ? p.weight : Math.max(...rows.map((r) => Number(r.weight)), p.weight);
  await tx.exec(`
    UPDATE memory_entities SET role = $1, weight = $2, status = 'confirmed', known_as = 'lived', written_by = $3,
      confirmed_by = NULL, resolved_at = NOW()
    WHERE id = $4
  `, [role, weight, writer, keep.id]);
  return "set";
}

/**
 * Many putAbout calls in one transaction, with the same result for each as if they had been made one after another, and the outcomes
 * in the order of `items`. The night name pass writes up to a hundred rows' hits per transaction; each putAbout costs about four
 * round trips, this costs a fixed few for the whole batch.
 *
 * Every rule of putAbout, for the daemon path this is made for (an actor `daemon:<pass>`, with or without `standing`, never
 * `confirmRow`):
 *   - an actor that is not the mind or a daemon pass is refused, and `standing` for any actor but the name pass throws, before
 *     anything is written (writerOf, the same message);
 *   - one writer at a time for one memory: the same transaction advisory lock (ABOUT_MEMORY_LOCK, hashtext of "table:id") for each
 *     distinct memory, taken before anything is read, in sorted order (putAbout takes them in call order; a fixed order is no
 *     weaker, and keeps two batches from waiting on each other);
 *   - a row already there for the memory and the thing, in either role and whatever its status, whoever wrote it (the mind's, a
 *     proposal, a declined one, a mention, an about, a standing one) is left alone and the outcome is "already": nothing is updated,
 *     nothing is upgraded, nothing is downgraded, and a declined row stays declined;
 *   - a memory that is gone (deleted under the pass) gets no row, "already"; a memory that is there is held FOR KEY SHARE until the
 *     transaction ends, so a delete waits and its trigger takes the new row with it;
 *   - a new row is: role `mentions` (or the item's role for a non-standing pass), weight the item's, status proposed, known_as
 *     derived, resolved_at empty, written_by the actor; for `standing` it is role mentions, weight ABOUT_DERIVED_MENTION_WEIGHT,
 *     confirmed, derived, confirmed_by empty, resolved_at now, written_by daemon:names;
 *   - the insert is ON CONFLICT DO NOTHING on the table's key (a racing writer's row wins and the outcome is "already");
 *   - the same memory and thing named twice in one call: the first is added, the later ones are "already", as when they are made
 *     one after another (this is why the batch is de-duplicated first: with two roles the key alone would let both in).
 *
 * The mind's own writes (actor self, self:<door>) and the answering of an offer (confirmRow) turn existing rows and fold duplicates,
 * which is per-row work, and none of them is a batch; if any item is one, every item goes through putAbout in order.
 */
export async function putAboutMany(tx: Tx, items: readonly PutAbout[]): Promise<Array<"added" | "set" | "already">> {
  const writers = items.map((p) => writerOf(p.actor));
  items.forEach((p, i) => {
    if (p.standing === true && writers[i] !== NAME_PASS_ACTOR) throw new Error(`only ${NAME_PASS_ACTOR} writes a standing row, not '${p.actor}'`);
  });
  if (items.some((p, i) => !isDaemon(writers[i]) || p.confirmRow !== undefined)) {
    const out: Array<"added" | "set" | "already"> = [];
    for (const p of items) out.push(await putAbout(tx, p));
    return out;
  }
  const outcome: Array<"added" | "set" | "already"> = items.map(() => "already");
  if (!items.length) return outcome;

  // 1. The memory locks, one per distinct memory, in sorted order.
  await lockMemories(tx, items.map((p) => p.mem));

  // 2. The first item for each memory and thing. A later one is "already", as it would be after the first was written.
  const firstOf = new Map<string, number>();
  items.forEach((p, i) => {
    const key = `${p.mem.table}\u0000${p.mem.id}\u0000${p.entityId}`;
    if (!firstOf.has(key)) firstOf.set(key, i);
  });
  const wanted = [...firstOf.values()];

  // 3. The memories that are there, each held FOR KEY SHARE (a table at a time, its ids in order).
  const byTable = new Map<AboutTable, string[]>();
  for (const i of wanted) {
    const { table, id } = items[i].mem;
    byTable.set(table, [...(byTable.get(table) ?? []), id]);
  }
  const present = new Set<string>();
  for (const [table, ids] of byTable) {
    const { numeric } = KINDS[table];
    const distinct = [...new Set(ids)];
    const held = await tx.many<{ id: string }>(
      numeric
        ? `SELECT id::text AS id FROM ${table} WHERE id = ANY($1::bigint[]) ORDER BY id FOR KEY SHARE`
        : `SELECT id::text AS id FROM ${table} WHERE id = ANY($1::text[]) ORDER BY id FOR KEY SHARE`,
      [numeric ? distinct.map(Number) : distinct]);
    for (const r of held) present.add(`${table}:${r.id}`);
  }
  // Looked up by the number the table holds ("007" is memory 7, as putAbout's `WHERE id = $1` reads it); the row is written with the id as given.
  const live = wanted.filter((i) => present.has(`${items[i].mem.table}:${tableId(items[i].mem)}`));
  if (!live.length) return outcome;

  // 4. One insert for every item whose memory is there and that has no row for the thing in either role.
  const standing = live.map((i) => items[i].standing === true);
  const inserted = await tx.many<{ mem_table: string; mem_id: string; entity_id: number; role: string }>(`
    INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
    SELECT i.mem_table, i.mem_id, i.entity_id, i.role, i.weight, i.status, 'derived', i.written_by, CASE WHEN i.stands THEN now() END
    FROM unnest($1::text[], $2::text[], $3::int[], $4::text[], $5::real[], $6::text[], $7::text[], $8::boolean[])
         WITH ORDINALITY AS i(mem_table, mem_id, entity_id, role, weight, status, written_by, stands, ord)
    WHERE NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.mem_table = i.mem_table AND me.mem_id = i.mem_id AND me.entity_id = i.entity_id)
    ORDER BY i.ord
    ON CONFLICT (mem_table, mem_id, entity_id, role) DO NOTHING
    RETURNING mem_table, mem_id, entity_id, role
  `, [
    live.map((i) => items[i].mem.table),
    live.map((i) => items[i].mem.id),
    live.map((i) => items[i].entityId),
    live.map((k, n) => (standing[n] ? "mentions" : items[k].role ?? "mentions")),
    live.map((k, n) => (standing[n] ? ABOUT_DERIVED_MENTION_WEIGHT : items[k].weight)),
    live.map((_, n) => (standing[n] ? "confirmed" : "proposed")),
    live.map((i) => writers[i]),
    standing,
  ]);
  const added = new Set(inserted.map((r) => `${r.mem_table}\u0000${r.mem_id}\u0000${Number(r.entity_id)}`));
  for (const i of live) if (added.has(`${items[i].mem.table}\u0000${items[i].mem.id}\u0000${items[i].entityId}`)) outcome[i] = "added";
  return outcome;
}

export interface AboutOutcome {
  kept: Array<{ name: string; weight: number; via: string | null; made: boolean }>;
  /** Names that are no thing yet. */
  unknown: string[];
  newIgnored: Array<{ name: string; entity: string }>;
}

/** The rows a resolved `about` asks for, from each memory, in the caller's transaction. */
export async function writeAbout(tx: Tx, ctx: WriteContext, mems: Memory[], resolved: ResolvedAbout[], given?: AboutRole): Promise<AboutOutcome> {
  const out: AboutOutcome = { kept: [], unknown: [], newIgnored: [] };
  // A daemon pass reads mentions, low; the mind's default is about.
  const role: AboutRole = given ?? (isDaemon(ctx.actor) ? "mentions" : "about");
  const first = isDaemon(ctx.actor) ? ABOUT_DERIVED_MENTION_WEIGHT : role === "about" ? ABOUT_MAIN_WEIGHT : ABOUT_MENTION_WEIGHT;
  const rest = isDaemon(ctx.actor) ? ABOUT_DERIVED_MENTION_WEIGHT : role === "about" ? ABOUT_OTHER_WEIGHT : ABOUT_MENTION_WEIGHT;
  const chosen = weighted(resolved, first, rest);
  for (const r of resolved) {
    if (!r.entity) out.unknown.push(r.item.name);
    else if (r.newIgnored) out.newIgnored.push({ name: r.item.name, entity: r.entity.name });
  }
  // Every memory's lock first, in the sorted order putAboutMany uses (see lockMemories), before the loop that is thing by thing.
  if (chosen.length) await lockMemories(tx, mems);
  for (const c of chosen) {
    for (const mem of mems) {
      await putAbout(tx, { mem, entityId: c.entity.id, role, weight: c.weight, explicit: c.explicit, actor: ctx.actor });
    }
    out.kept.push({ name: c.entity.name, weight: c.weight, via: c.r.via, made: c.r.made });
  }
  return out;
}

/** The lines an about adds to a reply, each on its own line, or "". */
export function describeAbout(out: AboutOutcome, quiet = false): string {
  const lines: string[] = [];
  if (out.kept.length) lines.push(ABOUT_KEPT(out.kept.map((k) => ABOUT_NAMED(k.name, k.weight, k.via, k.made))));
  for (const n of out.newIgnored) lines.push(ABOUT_NEW_IGNORED(n.name, n.entity));
  if (!quiet) for (const name of out.unknown) lines.push(ABOUT_OFFER(name));
  return lines.length ? `\n${lines.join("\n")}` : "";
}

/**
 * The rows of an about, after the verb has written, in a transaction of their own. Never throws: the verb has done its work, and what
 * could not be kept is said in the reply. "" when there is no about.
 */
export async function linkAbout(env: Env, ctx: WriteContext, mems: Memory[], req: AboutRequest | null): Promise<string> {
  if (!req) return "";
  if (!mems.length) return `\n${ABOUT_NOTHING}`;
  try {
    const resolved = await resolveAbout(env, ctx, req.items, !req.quiet);
    const out = await withTx(env, (tx) => writeAbout(tx, ctx, mems, resolved));
    return describeAbout(out, req.quiet);
  } catch (e) {
    console.error(`[about] not kept: ${e instanceof Error ? e.message : e}`);
    return `\n${ABOUT_FAILED}`;
  }
}

/** A memory of `table` by id, as a Memory (the id made canonical). */
export function memoryOf(table: AboutTable, id: unknown): Memory | null {
  const k = aboutIdOf(table, id);
  return k === null ? null : { table, id: k };
}

// ---------------------------------------------------------------------------
// Editing: add, remove, decline
// ---------------------------------------------------------------------------

/** Whether the memory is there. */
export async function memoryExists(db: Q, m: Memory): Promise<boolean> {
  const row = await db.one(`SELECT 1 AS one FROM ${m.table} WHERE id = $1`, [KINDS[m.table].numeric ? Number(m.id) : m.id]);
  return !!row;
}

export interface EditOutcome {
  added: string[];
  removed: string[];
  declined: string[];
  absent: string[];
  yours: string[];
  unknown: string[];
  newIgnored: Array<{ name: string; entity: string }>;
  kept: AboutOutcome["kept"];
}

const none = (): EditOutcome => ({ added: [], removed: [], declined: [], absent: [], yours: [], unknown: [], newIgnored: [], kept: [] });

/** about_add: the same rows an about: writes, on a memory already there. */
export async function addAbout(env: Env, ctx: WriteContext, mem: Memory, items: AboutItem[], role: AboutRole = "about"): Promise<EditOutcome> {
  const resolved = await resolveAbout(env, ctx, items);
  const out = await withTx(env, (tx) => writeAbout(tx, ctx, [mem], resolved, role));
  return { ...none(), added: out.kept.map((k) => k.name), unknown: out.unknown, newIgnored: out.newIgnored, kept: out.kept };
}

/**
 * about_remove: the mind takes names off. A row it wrote is deleted (recorded); a row a pass read from the words is declined instead,
 * so it is not offered again. Names resolve through aliases and are never made.
 */
export async function removeAbout(env: Env, ctx: WriteContext, mem: Memory, names: AboutItem[]): Promise<EditOutcome> {
  const resolved = await resolveAbout(env, ctx, names.map((n) => ({ ...n, newType: null })), false);
  const out = none();
  const done = new Set<number>();
  await withTx(env, async (tx) => {
    for (const r of resolved) {
      if (!r.entity) { out.unknown.push(r.item.name); continue; }
      // A thing named twice (by its name and an alias) is dealt with once, and not reported "not linked" for the second.
      if (done.has(r.entity.id)) continue;
      done.add(r.entity.id);
      const rows = await tx.many<{ id: number; known_as: string; status: string }>(
        `SELECT id, known_as, status FROM memory_entities WHERE mem_table = $1 AND mem_id = $2 AND entity_id = $3 FOR UPDATE`,
        [mem.table, mem.id, r.entity.id]);
      if (!rows.length) { out.absent.push(r.entity.name); continue; }
      const lived =rows.filter((x) => x.known_as === "lived").map((x) => x.id);
      const derived = rows.filter((x) => x.known_as === "derived" && x.status !== "declined").map((x) => x.id);
      if (lived.length) {
        await deleteRecorded(tx, `DELETE FROM memory_entities WHERE id = ANY($1::bigint[])`, [lived],
          { table: "memory_entities", rowId: lived.length === 1 ? lived[0] : null, actor: ctx.actor });
        out.removed.push(r.entity.name);
      }
      if (derived.length) {
        await tx.exec(`UPDATE memory_entities SET status = 'declined', resolved_at = NOW() WHERE id = ANY($1::bigint[])`, [derived]);
        out.declined.push(r.entity.name);
      }
      if (!lived.length && !derived.length) out.absent.push(r.entity.name);
    }
  });
  return out;
}

/** about_decline: the mind says no to what a pass read from the words. The row stays, declined. A row the mind wrote is its own: remove it. */
export async function declineAbout(env: Env, ctx: WriteContext, mem: Memory, names: AboutItem[]): Promise<EditOutcome> {
  const resolved = await resolveAbout(env, ctx, names.map((n) => ({ ...n, newType: null })), false);
  const out = none();
  const done = new Set<number>();
  await withTx(env, async (tx) => {
    for (const r of resolved) {
      if (!r.entity) { out.unknown.push(r.item.name); continue; }
      if (done.has(r.entity.id)) continue;
      done.add(r.entity.id);
      const rows = await tx.many<{ id: number; known_as: string; status: string }>(
        `SELECT id, known_as, status FROM memory_entities WHERE mem_table = $1 AND mem_id = $2 AND entity_id = $3 FOR UPDATE`,
        [mem.table, mem.id, r.entity.id]);
      if (!rows.length) { out.absent.push(r.entity.name); continue; }
      const derived =rows.filter((x) => x.known_as === "derived" && x.status !== "declined").map((x) => x.id);
      if (derived.length) {
        await tx.exec(`UPDATE memory_entities SET status = 'declined', resolved_at = NOW() WHERE id = ANY($1::bigint[])`, [derived]);
        out.declined.push(r.entity.name);
      } else if (rows.some((x) => x.known_as === "lived")) {
        out.yours.push(r.entity.name);
      } else {
        out.absent.push(r.entity.name);
      }
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// A memory deleted, a thing merged
// ---------------------------------------------------------------------------

/**
 * Before memories are deleted, in the delete's own transaction: their rows here go with them, recorded in the removals ledger like
 * the links (memory/links.ts dropLinksOf, which calls this). `ids` as their table holds them. Returns how many went.
 */
export async function dropAboutOf(tx: Tx, table: string, ids: Array<string | number>, actor: string): Promise<number> {
  const kind = aboutTableOf(table);
  if (!kind || kind !== table) return 0;
  const keys = [...new Set(ids.map((id) => aboutIdOf(kind, id) ?? String(id)))];
  if (!keys.length) return 0;
  const found = (await tx.many<{ id: number | string }>(
    `SELECT id FROM memory_entities WHERE mem_table = $1 AND mem_id = ANY($2::text[]) ORDER BY id FOR UPDATE`, [kind, keys]))
    .map((r) => Number(r.id));
  if (!found.length) return 0;
  return deleteRecorded(tx, `DELETE FROM memory_entities WHERE id = ANY($1::bigint[])`, [found],
    { table: "memory_entities", rowId: found.length === 1 ? found[0] : null, actor });
}

interface FullRow {
  id: number | string;
  mem_table: string;
  mem_id: string;
  entity_id: number;
  role: string;
  weight: number;
  status: string;
  known_as: string;
  written_by: string;
  confirmed_by: string | null;
  created_at: Date;
  resolved_at: Date | null;
}

const STATUS_RANK: Record<string, number> = { confirmed: 0, proposed: 1, declined: 2 };

/**
 * Before the rows of a merged-away thing are repointed to the survivor: a memory that would have more than one row for the survivor
 * once repointed (rows on both, or an about and a mentions row that sit on one of them alone) gets one, for the survivor. The weight
 * is the highest, the role the stronger (about beats mentions), the status the better (confirmed, then proposed, then declined); who
 * wrote it, and how it is known, come from the row that decided the status. Memories with a single row are left for the repoint.
 */
export async function mergeAboutRows(tx: Tx, fromId: number, intoId: number): Promise<void> {
  const rows = await tx.many<FullRow>(`
    SELECT * FROM memory_entities
    WHERE entity_id IN ($1, $2)
      AND (mem_table, mem_id) IN (
        SELECT mem_table, mem_id FROM memory_entities WHERE entity_id IN ($1, $2)
        GROUP BY mem_table, mem_id HAVING COUNT(*) > 1)
    ORDER BY id
    FOR UPDATE
  `, [fromId, intoId]);
  if (!rows.length) return;
  const groups = new Map<string, FullRow[]>();
  for (const r of rows) {
    const k = `${r.mem_table}\u0000${r.mem_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  await tx.exec(`DELETE FROM memory_entities WHERE id = ANY($1::bigint[])`, [rows.map((r) => Number(r.id))]);
  for (const group of groups.values()) {
    const best = [...group].sort((a, b) =>
      (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9)
      || Number(b.role === "about") - Number(a.role === "about")
      || Number(b.weight) - Number(a.weight) || Number(a.id) - Number(b.id))[0];
    // A row that stands (the name pass's) is a mention and nothing else: the table holds no other shape of it (0013).
    const standing = best.written_by === NAME_PASS_ACTOR && best.status === "confirmed" && best.confirmed_by === null;
    const role = !standing && group.some((r) => r.role === "about") ? "about" : "mentions";
    const weight = Math.max(...group.map((r) => Number(r.weight)));
    const created = group.map((r) => new Date(r.created_at).getTime()).reduce((a, b) => Math.min(a, b));
    await tx.exec(`
      INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, confirmed_by, created_at, resolved_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    `, [best.mem_table, best.mem_id, intoId, role, weight, best.status, best.known_as, best.written_by, best.confirmed_by,
      new Date(created), best.resolved_at]);
  }
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export interface AboutRef {
  entityId: number;
  entity: string;
  role: AboutRole;
  weight: number;
  status: "confirmed" | "proposed";
  derived: boolean;
}

/** The things each memory is about (declined rows left out), strongest first, by "table:id". */
export async function readAboutOfMany(env: Env, mems: Memory[]): Promise<Map<string, AboutRef[]>> {
  const out = new Map<string, AboutRef[]>();
  // Switch off means the feature is off: a mind without links is shown nothing of it.
  if (!mems.length || !(await readMindFlag(env, "links"))) return out;
  const tables = [...new Set(mems.map((m) => m.table))];
  for (const table of tables) {
    const ids = mems.filter((m) => m.table === table).map((m) => m.id);
    const rows = await dbOf(env).many<{ mem_id: string; entity_id: number; name: string; role: string; weight: number; status: string; known_as: string }>(`
      SELECT me.mem_id, me.entity_id, e.name, me.role, me.weight, me.status, me.known_as
      FROM memory_entities me JOIN entities e ON e.id = me.entity_id
      WHERE me.mem_table = $1 AND me.mem_id = ANY($2::text[]) AND me.status <> 'declined'
      ORDER BY me.weight DESC, (me.role = 'about') DESC, e.name
    `, [table, ids]);
    for (const r of rows) {
      const key = `${table}:${r.mem_id}`;
      if (!out.has(key)) out.set(key, []);
      out.get(key)!.push({
        entityId: Number(r.entity_id), entity: r.name, role: r.role as AboutRole, weight: Number(r.weight),
        status: r.status as AboutRef["status"], derived: r.known_as === "derived",
      });
    }
  }
  return out;
}

export interface AboutThisRow {
  memory: Memory;
  label: string;
  role: AboutRole;
  weight: number;
  derived: boolean;
  words: string;
}

/**
 * The memories about a thing, of every kind, strongest first: live ones only (not superseded, archived, resolved or retracted), none
 * declined, and not the thing's own observations (its page lists those). `limit` of them, with how many there are in all.
 */
export async function readAboutThis(env: Env, entityId: number, limit = ABOUT_THIS_LINES): Promise<{ total: number; rows: AboutThisRow[] }> {
  const links = await dbOf(env).many<{ mem_table: string; mem_id: string; role: string; weight: number; known_as: string }>(`
    SELECT mem_table, mem_id, role, weight, known_as FROM memory_entities
    WHERE entity_id = $1 AND status <> 'declined'
    ORDER BY weight DESC, (role = 'about') DESC, created_at DESC, id DESC
    LIMIT 300
  `, [entityId]);
  if (!links.length) return { total: 0, rows: [] };
  const live = new Map<string, string>();
  for (const table of new Set(links.map((l) => l.mem_table))) {
    const kind = KINDS[table as AboutTable];
    if (!kind) continue;
    const ids = links.filter((l) => l.mem_table === table).map((l) => l.mem_id);
    const own = table === "observations" ? ` AND entity_id <> ${Number(entityId)}` : "";
    try {
      const found = await dbOf(env).many<{ id: number | string; words: string }>(
        `SELECT id, ${kind.words} AS words FROM ${table} WHERE ${idAny(kind.numeric)} AND (${kind.live})${own}`, [idsFor(kind.numeric, ids)]);
      for (const f of found) live.set(`${table}:${f.id}`, String(f.words ?? ""));
    } catch (e) {
      console.error(`[about] ${table} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  const all: AboutThisRow[] = [];
  for (const l of links) {
    const words = live.get(`${l.mem_table}:${l.mem_id}`);
    if (words === undefined) continue;
    const memory: Memory = { table: l.mem_table as AboutTable, id: l.mem_id };
    all.push({ memory, label: KINDS[memory.table].label, role: l.role as AboutRole, weight: Number(l.weight), derived: l.known_as === "derived", words });
  }
  return { total: all.length, rows: all.slice(0, limit) };
}

/** "About this:" and its lines, ending in a newline; "" when nothing is about the thing. */
export async function aboutThisBlock(env: Env, entityId: number, limit = ABOUT_THIS_LINES): Promise<string> {
  try {
    if (!(await readMindFlag(env, "links"))) return "";
    const { total, rows } = await readAboutThis(env, entityId, limit);
    if (!rows.length) return "";
    let out = `${ABOUT_THIS_HEADING}\n`;
    for (const r of rows) out += `${ABOUT_THIS_LINE(r.label, r.memory.id, r.role, r.weight, r.derived, snippet(r.words, ABOUT_THIS_CHARS))}\n`;
    if (total > rows.length) out += `${ABOUT_THIS_MORE(total - rows.length)}\n`;
    return out;
  } catch (e) {
    console.error(`[about] About this not read: ${e instanceof Error ? e.message : e}`);
    return "";
  }
}

// ---------------------------------------------------------------------------
// The words of an edit (mind_edit about_add ..., graph_shape about_add ...)
// ---------------------------------------------------------------------------

/**
 * One about edit on one memory, as the mind is told it. `raw` is the names as given (a list, a name, or {name, weight?, new?}; `new`
 * only means anything for an add); `field` is what the mind called it, for a refusal. Nothing is written for a refusal.
 */
export async function aboutEdit(
  env: Env, op: "add" | "remove" | "decline", mem: Memory, raw: unknown, field: string, role: AboutRole = "about",
): Promise<string> {
  const items = parseAbout(raw);
  if (typeof items === "string") return ABOUT_REFUSED(field, items);
  const label = memoryLabel(mem);
  if (!(await memoryExists(dbOf(env), mem))) return ABOUT_NO_MEMORY(label);
  const ctx = mcpContext();
  const lines: string[] = [];
  if (op === "add") {
    const r = await addAbout(env, ctx, mem, items, role);
    if (r.kept.length) {
      const named = r.kept.map((k) => ABOUT_NAMED(k.name, k.weight, k.via, k.made));
      lines.push(role === "about" ? ABOUT_DONE_ADDED(label, named) : ABOUT_DONE_MENTIONS(label, named));
    }
    for (const n of r.newIgnored) lines.push(ABOUT_NEW_IGNORED(n.name, n.entity));
    for (const name of r.unknown) lines.push(ABOUT_OFFER(name));
  } else {
    const r = op === "remove" ? await removeAbout(env, ctx, mem, items) : await declineAbout(env, ctx, mem, items);
    if (r.removed.length) lines.push(ABOUT_DONE_REMOVED(label, r.removed));
    if (r.declined.length) lines.push(ABOUT_DONE_DECLINED(label, r.declined));
    if (r.yours.length) lines.push(ABOUT_DECLINE_IS_YOURS(r.yours));
    const absent = [...r.absent, ...r.unknown];
    if (absent.length) lines.push(ABOUT_NOT_LINKED(label, absent));
  }
  return lines.length ? lines.join("\n") : ABOUT_NOTHING_CHANGED;
}

// ---------------------------------------------------------------------------
// Offers waiting for an answer (links round 1): graph_look walk proposed, ritual_tend's About offers
// ---------------------------------------------------------------------------

/** The words of some memories, whatever their state, by "table:id". A kind that cannot be read is left out, and said. */
async function wordsOfMemories(env: Env, mems: Memory[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const table of new Set(mems.map((m) => m.table))) {
    const kind = KINDS[table];
    const ids = mems.filter((m) => m.table === table).map((m) => m.id);
    try {
      const found = await dbOf(env).many<{ id: number | string; words: string }>(
        `SELECT id, ${kind.words} AS words FROM ${table} WHERE ${idAny(kind.numeric)}`, [idsFor(kind.numeric, ids)]);
      for (const f of found) out.set(`${table}:${f.id}`, String(f.words ?? ""));
    } catch (e) {
      console.error(`[about] ${table} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

export interface ProposedAbout {
  /** The id of the memory_entities row: what the mind answers by. */
  id: number;
  memory: Memory;
  /** "journal #281". */
  label: string;
  entityId: number;
  entity: string;
  role: AboutRole;
  weight: number;
  /** Who offered it: daemon:<pass>. */
  writtenBy: string;
  words: string;
}

/** The about rows a pass offered that the mind has not answered, newest first: a page, with how many wait in all. */
export async function readProposedAbout(env: Env, limit: number, offset = 0): Promise<{ total: number; rows: ProposedAbout[] }> {
  const found = await dbOf(env).many<{ id: number | string; mem_table: string; mem_id: string; entity_id: number; name: string; role: string; weight: number; written_by: string; total: number | string }>(`
    SELECT me.id, me.mem_table, me.mem_id, me.entity_id, e.name, me.role, me.weight, me.written_by, count(*) OVER () AS total
    FROM memory_entities me JOIN entities e ON e.id = me.entity_id
    WHERE me.status = 'proposed'
    ORDER BY me.created_at DESC, me.id DESC
    LIMIT $1 OFFSET $2
  `, [limit, offset]);
  if (!found.length) {
    // A page past the end has no rows to carry the count: ask for it.
    const total = offset > 0 ? Number((await dbOf(env).one<{ n: number | string }>(`SELECT count(*) AS n FROM memory_entities WHERE status = 'proposed'`))?.n ?? 0) : 0;
    return { total, rows: [] };
  }
  const mems = found.map((f) => ({ table: f.mem_table as AboutTable, id: f.mem_id }));
  const words = await wordsOfMemories(env, mems);
  return {
    total: Number(found[0].total),
    rows: found.map((f, i) => ({
      id: Number(f.id), memory: mems[i], label: memoryLabel(mems[i]), entityId: Number(f.entity_id), entity: f.name,
      role: f.role as AboutRole, weight: Number(f.weight), writtenBy: f.written_by, words: words.get(`${f.mem_table}:${f.mem_id}`) ?? "",
    })),
  };
}

export type AnswerOutcome =
  | { status: "gone" }
  | { status: "accepted" | "declined"; id: number; label: string; entity: string; role: AboutRole };

/** The mind alone answers an offer: only self and self:<door> may. */
const isMind = (actor: string): boolean => actor === "self" || actor.startsWith("self:");

/**
 * The mind answers one offer. Accept makes the row its own through putAbout (the one writer of the table's rows): confirmed, confirmed_by
 * the actor, resolved_at now. Decline goes through declineAbout, the path mind_edit about_decline takes: declined, kept, never offered
 * again. A row that is not (or no longer) proposed is "gone": nothing is changed.
 */
export async function answerAbout(env: Env, ctx: WriteContext, rowId: number, answer: "accept" | "decline"): Promise<AnswerOutcome> {
  if (!isMind(ctx.actor)) throw new Error(`an about offer is answered by the mind, not '${ctx.actor}'`);
  const row = await dbOf(env).one<{ id: number | string; mem_table: string; mem_id: string; entity_id: number; name: string; role: string; weight: number; status: string }>(`
    SELECT me.id, me.mem_table, me.mem_id, me.entity_id, e.name, me.role, me.weight, me.status
    FROM memory_entities me JOIN entities e ON e.id = me.entity_id WHERE me.id = $1
  `, [rowId]);
  if (!row || row.status !== "proposed") return { status: "gone" };
  const mem: Memory = { table: row.mem_table as AboutTable, id: row.mem_id };
  const role = row.role as AboutRole;
  const done = { id: rowId, label: memoryLabel(mem), entity: row.name, role };
  if (answer === "accept") {
    const r = await withTx(env, (tx) => putAbout(tx, {
      mem, entityId: Number(row.entity_id), role, weight: Number(row.weight), explicit: false, actor: ctx.actor, confirmRow: rowId,
    }));
    return r === "set" ? { status: "accepted", ...done } : { status: "gone" };
  }
  const out = await declineAbout(env, ctx, mem, [{ name: row.name, weight: null, newType: null }]);
  return out.declined.length ? { status: "declined", ...done } : { status: "gone" };
}

export interface AboutRowOf {
  entity: string;
  role: AboutRole;
  weight: number;
  status: "confirmed" | "proposed" | "declined";
  derived: boolean;
}

/** Every about row of one memory, declined ones too (mind_link list says what each is): the mind's own first, strongest first. */
export async function readAboutRowsOf(env: Env, mem: Memory): Promise<AboutRowOf[]> {
  const rows = await dbOf(env).many<{ name: string; role: string; weight: number; status: string; known_as: string }>(`
    SELECT e.name, me.role, me.weight, me.status, me.known_as
    FROM memory_entities me JOIN entities e ON e.id = me.entity_id
    WHERE me.mem_table = $1 AND me.mem_id = $2
    ORDER BY (me.status = 'declined'), (me.status = 'proposed'), me.weight DESC, (me.role = 'about') DESC, e.name
  `, [mem.table, mem.id]);
  return rows.map((r) => ({
    entity: r.name, role: r.role as AboutRole, weight: Number(r.weight), status: r.status as AboutRowOf["status"], derived: r.known_as === "derived",
  }));
}
