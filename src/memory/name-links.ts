/**
 * Reading a mind's memories for the names of its things (links round 2): what the night's name pass and its dry run share.
 *
 * The scanner (./name-scan.ts) is pure. This is the rest of the reading: which things are live and what they are called, which rows
 * of each kind are live and what they say (the same live tests as "About this:", ./memory-entities.ts aboutKindSpec, which are
 * memory/unlinked.ts's), and the dry run, which counts what the pass would write without writing.
 *
 *   things   every thing not in the archive, with its aliases, and the self anchor (mind_self) marked: the scanner skips the self. A mind
 *            with no anchor has no self to skip, and the dry run says so.
 *   rows     journals, observations, events, lessons, predictions, wants, threads and tensions that are live. A thread is read with its
 *            context and a tension with its poles and context. An observation is never linked to the thing it is filed on (its entity,
 *            and the person or node column that older rows carry): that is already its thing.
 *
 * The night pass (daemon/name-pass.ts) writes through putAbout with standing: true. The dry run writes nothing: it reads the newest rows
 * of each kind, up to NAME_DRY_RUN_ROWS a kind and NAME_DRY_RUN_MS in all, and when a kind has more it says "about" and how many it read.
 */

import type { Q } from "../db";
import { NAME_DRY_RUN_MS, NAME_DRY_RUN_ROWS, NAME_PASS_KINDS } from "../shared/constants";
import { aboutKindSpec, type AboutTable } from "./memory-entities";
import { buildNameScanner, nameKey, parseNameAllow, type AllowedName, type NameScanner, type ScanThing, type SkipReason } from "./name-scan";

export type NameKind = (typeof NAME_PASS_KINDS)[number];

/** What the pass reads of a kind, where it is more than the kind's own words (a thread's context, a tension's). */
const WORDS: Partial<Record<NameKind, string>> = {
  threads: "content || ' ' || COALESCE(context, '')",
  tensions: "pole_a || ' / ' || pole_b || ' ' || COALESCE(context, '')",
};

const wordsOf = (kind: NameKind): string => WORDS[kind] ?? aboutKindSpec(kind as AboutTable).words;

/** The key of a mind's allow list in mind_settings: a JSON array of names, or of {name, case: "any" | "capital"} (memory/name-scan.ts parseNameAllow). */
export const NAME_ALLOW_KEY = "name_allow";

/**
 * The things the scanner reads: every thing not in the archive, its aliases, and the self anchor marked; and the mind's allow list
 * (names that are common English words, kept anyway, each with a case rule; none when the mind has set none). Every caller that
 * builds a scanner passes `allow` to it, so the night, the dry run, a thread's tagging and the cue's anchors agree.
 */
export async function loadScanThings(db: Q): Promise<{ things: ScanThing[]; anchored: boolean; allow: AllowedName[] }> {
  const live = `COALESCE(e.salience, 'active') <> 'archive'`;
  const [entities, aliases, self, setting] = await Promise.all([
    db.many<{ id: number; name: string }>(`SELECT e.id, e.name FROM entities e WHERE ${live} ORDER BY e.id`),
    db.many<{ entity_id: number; name: string }>(`SELECT a.entity_id, a.name FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE ${live} ORDER BY a.entity_id, a.name`),
    db.one<{ entity_id: number }>(`SELECT entity_id FROM mind_self WHERE singleton`),
    db.one<{ value: unknown }>(`SELECT value FROM mind_settings WHERE key = $1`, [NAME_ALLOW_KEY]),
  ]);
  const selfId = self ? Number(self.entity_id) : null;
  const byId = new Map<number, ScanThing>();
  for (const e of entities) byId.set(Number(e.id), { id: Number(e.id), name: String(e.name), aliases: [], self: selfId === Number(e.id) });
  for (const a of aliases) (byId.get(Number(a.entity_id))?.aliases as string[] | undefined)?.push(String(a.name));
  // An anchor on a thing in the archive: not live, so not scanned, and nothing is left to skip.
  return { things: [...byId.values()], anchored: selfId !== null, allow: parseNameAllow(setting?.value) };
}

/** A live row, as the scanner reads it. */
export interface NameRow {
  /** Its id, as its table holds it. */
  id: string;
  /**
   * Its place in the order the pass reads: the id for a kind with a number id; for threads and tensions (text ids with a time and a random
   * tail, so the id order is not the order they were made in) "<created_at>|<id>", the order (created_at, id), which is exact.
   */
  key: string;
  text: string;
  /** The things an observation is filed on: never linked from it. Empty for every other kind. */
  filedOn: number[];
}

const isNumeric = (kind: NameKind): boolean => aboutKindSpec(kind as AboutTable).numeric;

/** Before the first row of a kind. */
export const startKey = (kind: NameKind): string => (isNumeric(kind) ? "0" : "-infinity|");

/** The created_at of a row of a kind with text ids, never NULL (a row with none comes first). */
const CREATED = "COALESCE(created_at, '-infinity'::timestamptz)";

function select(kind: NameKind): string {
  const { live } = aboutKindSpec(kind as AboutTable);
  const filed = kind === "observations" ? ", ARRAY[entity_id, person_id, node_id] AS filed" : "";
  // Named mid and skey, never id: an ORDER BY id would otherwise sort by the output column, the id as TEXT ("9" after "10"), and a
  // cursor in id order would skip rows.
  const key = isNumeric(kind) ? "id::text" : `${CREATED}::text || '|' || id`;
  return `SELECT id::text AS mid, ${key} AS skey, (${wordsOf(kind)}) AS text${filed} FROM ${kind} WHERE (${live})`;
}

type Found = { mid: string; skey: string; text: string | null; filed?: Array<number | null> | null };

function rowsOf(kind: NameKind, found: Found[]): NameRow[] {
  return found.map((r) => ({
    id: String(r.mid), key: String(r.skey), text: String(r.text ?? ""),
    filedOn: kind === "observations" ? (r.filed ?? []).filter((x): x is number => x !== null && x !== undefined).map(Number) : [],
  }));
}

/** The test "the row is past `key`" (op ">") or "before it" ("<") on a kind's order, with its parameters pushed. */
function past(kind: NameKind, op: ">" | "<" | ">=" | "<=", key: string, params: unknown[]): string {
  if (isNumeric(kind)) {
    params.push(key || "0");
    return `id ${op} $${params.length}::bigint`;
  }
  const cut = key.indexOf("|");
  params.push(cut < 0 ? "-infinity" : key.slice(0, cut), cut < 0 ? "" : key.slice(cut + 1));
  return `(${CREATED}, id) ${op} ($${params.length - 1}::timestamptz, $${params.length}::text)`;
}

const ORDER = (kind: NameKind, dir: "ASC" | "DESC"): string => (isNumeric(kind) ? `id ${dir}` : `${CREATED} ${dir}, id ${dir}`);

/**
 * Up to `limit` live rows of a kind after the key `after` (the start when null), oldest first, and no further than `until` (inclusive)
 * when it is given. The order is exact, so a row is never skipped and never read twice by a cursor that follows it.
 */
export async function readRowsAfter(db: Q, kind: NameKind, after: string | null, limit: number, until: string | null = null): Promise<NameRow[]> {
  const params: unknown[] = [];
  const lower = past(kind, ">", after ?? startKey(kind), params);
  const upper = until === null ? "TRUE" : past(kind, "<=", until, params);
  params.push(limit);
  const found = await db.many<Found>(`${select(kind)} AND ${lower} AND ${upper} ORDER BY ${ORDER(kind, "ASC")} LIMIT $${params.length}`, params);
  return rowsOf(kind, found);
}

/** Up to `limit` live rows of a kind before the key `before` (null for the end), newest first. */
export async function readRowsBefore(db: Q, kind: NameKind, before: string | null, limit: number): Promise<NameRow[]> {
  const params: unknown[] = [];
  const upper = before === null ? "TRUE" : past(kind, "<", before, params);
  params.push(limit);
  const found = await db.many<Found>(`${select(kind)} AND ${upper} ORDER BY ${ORDER(kind, "DESC")} LIMIT $${params.length}`, params);
  return rowsOf(kind, found);
}

/** How many live rows a kind has. */
export async function countLiveRows(db: Q, kind: NameKind): Promise<number> {
  const { live } = aboutKindSpec(kind as AboutTable);
  const r = await db.one<{ n: number | string }>(`SELECT count(*) AS n FROM ${kind} WHERE (${live})`);
  return Number(r?.n ?? 0);
}

/** The things one row names, as the pass would link them: what the scanner finds, less what an observation is filed on. */
export function thingsNamedBy(scanner: NameScanner, row: NameRow): { hits: number[]; skipped: ReturnType<NameScanner["scan"]>["skipped"]; names: string[] } {
  const r = scanner.scan(row.text);
  const kept = r.things.filter((h) => !row.filedOn.includes(h.id));
  return { hits: kept.map((h) => h.id), skipped: r.skipped, names: kept.flatMap((h) => h.names) };
}

// ---------------------------------------------------------------------------
// The dry run
// ---------------------------------------------------------------------------

export interface DryRunKind {
  kind: NameKind;
  /** Live rows. */
  live: number;
  /** Rows read (the newest, when a kind has more than the cap or the time ran out). */
  read: number;
  /** Rows read that would gain at least one link. */
  rowsLinked: number;
  /** Links it would write (a row naming three things gains three). */
  links: number;
  /** Named things that already have a row for the memory, in any state but declined: left alone. */
  alreadyLinked: number;
  /** Named things the mind declined for the memory: left alone, never written again. */
  declined: number;
}

export interface DryRun {
  /** Things the scanner reads, and the names and aliases it can match / skips. */
  things: number;
  usable: number;
  skippedNames: number;
  anchored: boolean;
  kinds: DryRunKind[];
  /** The things that would gain the most rows. */
  top: Array<{ id: number; name: string; rows: number }>;
  /** The skipped names that appear in the rows read, most rows first. */
  skipped: Array<{ name: string; reason: SkipReason; rows: number }>;
  /** Skipped names that appear in no row read. */
  skippedUnseen: number;
  /** The names kept because the mind allowed them (a common English word with a case rule), with the rows read that name each, most rows first. */
  allowed: Array<{ name: string; rule: "any" | "capital"; rows: number }>;
  /** Every kind was read whole: the numbers are counts. Otherwise they are of what was read, and the caller says "about". */
  exact: boolean;
  /** The night pass is reading older rows again for names that changed (active), and one more lap waits (pending). */
  rescan: { active: boolean; pending: boolean };
  /** The time ran out before every kind was read. */
  cutShort: boolean;
}

const BATCH = 250;

/**
 * What the name pass would do on this mind now, written nowhere. Reads each kind's newest rows (all of them when there are no more than
 * the cap), scans them with the scanner the pass would use, and counts: rows that would gain links, links, what is already there (left
 * alone, a declined link included), the things that would gain most, and every skipped name that appears with its reason.
 */
export async function dryRunNames(db: Q, options: { rowCap?: number; maxMs?: number } = {}): Promise<DryRun> {
  const cap = options.rowCap ?? NAME_DRY_RUN_ROWS;
  const maxMs = options.maxMs ?? NAME_DRY_RUN_MS;
  const started = Date.now();
  const { things, anchored, allow } = await loadScanThings(db);
  const scanner = buildNameScanner(things, { allow });
  const allowedSeen = new Map<string, { name: string; rule: "any" | "capital"; rows: number }>(scanner.allowed.map((a) => [a.key, { name: a.name, rule: a.rule, rows: 0 }]));
  const nameOf = new Map(things.map((t) => [t.id, t.name]));
  const gained = new Map<number, number>();
  const seen = new Map<string, { name: string; reason: SkipReason; rows: number }>();
  const kinds: DryRunKind[] = [];
  let exact = true;
  let cutShort = false;
  for (const kind of NAME_PASS_KINDS) {
    const live = await countLiveRows(db, kind);
    const k: DryRunKind = { kind, live, read: 0, rowsLinked: 0, links: 0, alreadyLinked: 0, declined: 0 };
    let before: string | null = null;
    while (k.read < Math.min(cap, live)) {
      if (Date.now() - started >= maxMs) { cutShort = true; break; }
      const rows = await readRowsBefore(db, kind, before, Math.min(BATCH, cap - k.read));
      if (!rows.length) break;
      before = rows[rows.length - 1].key;
      k.read += rows.length;
      const planned = rows.map((row) => ({ row, ...thingsNamedBy(scanner, row) }));
      const wanted = planned.filter((p) => p.hits.length);
      const there = new Map<string, string>();
      if (wanted.length) {
        const existing = await db.many<{ mem_id: string; entity_id: number; status: string }>(
          `SELECT mem_id, entity_id, status FROM memory_entities WHERE mem_table = $1 AND mem_id = ANY($2::text[])`, [kind, wanted.map((p) => p.row.id)]);
        for (const e of existing) there.set(`${e.mem_id}:${e.entity_id}`, e.status);
      }
      for (const p of planned) {
        let gains = 0;
        for (const id of p.hits) {
          const status = there.get(`${p.row.id}:${id}`);
          if (status === undefined) { gains++; k.links++; gained.set(id, (gained.get(id) ?? 0) + 1); }
          else if (status === "declined") k.declined++;
          else k.alreadyLinked++;
        }
        if (gains) k.rowsLinked++;
        for (const key of new Set(p.names.map(nameKey))) { const a = allowedSeen.get(key); if (a) a.rows++; }
        for (const s of p.skipped) {
          const key = `${s.reason}\u0000${s.name.toLowerCase()}`;
          const was = seen.get(key);
          if (was) was.rows++; else seen.set(key, { name: s.name, reason: s.reason, rows: 1 });
        }
      }
    }
    if (k.read < live) exact = false;
    kinds.push(k);
  }
  const top = [...gained.entries()]
    .map(([id, rows]) => ({ id, name: nameOf.get(id) ?? `#${id}`, rows }))
    .sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  const skipped = [...seen.values()].sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  const appeared = new Set([...seen.values()].map((s) => `${s.reason}\u0000${s.name.toLowerCase()}`));
  const skippedUnseen = scanner.skips.filter((s) => !appeared.has(`${s.reason}\u0000${s.name.toLowerCase()}`)).length;
  // A rescan lap in progress (the names changed and rows from before are being read again): said, so a mind reads the picture as it is.
  const lap = await db.one<{ lap_active: boolean; lap_pending: boolean }>(`SELECT lap_active, lap_pending FROM name_pass_run WHERE id = 1`).catch(() => null);
  return {
    things: things.length, usable: scanner.kept, skippedNames: scanner.skips.length, anchored, kinds, top, skipped, skippedUnseen, exact, cutShort,
    allowed: [...allowedSeen.values()].sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name)),
    rescan: { active: lap?.lap_active === true, pending: lap?.lap_pending === true },
  };
}
