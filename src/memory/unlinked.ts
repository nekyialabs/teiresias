/**
 * Two things that used to be one number (links round 1; the linking analysis, "Wired through everything"; split 25 Nov 2026).
 *
 * "Unlinked" mixed a real gap with a slow one. A journal that reaches no thing and no other memory is an orphan the mind should fix
 * soon. An observation always sits on a thing (observations.entity_id is never NULL), yet it counted as "reaching nothing" only because
 * links between memories are new. So the one number is two, defined here once for every surface that says either: graph_look walk
 * (orphans, unwoven), the dashboard's Sky screen, mind_health's Linked line and orient's beneath line.
 *
 * Only live rows count (not archived, not superseded, not retired), and a link only counts when it stands: a declined about row is
 * not a link, nor is a daemon's shadow row or an offer of memory_links that was not confirmed. A proposed memory_entities row does count
 * as a row (the offer is in front of the mind in ritual_tend; it is not an orphan, it is waiting).
 *
 * ON NO THING ("orphans": the one to fix soon). A live row that is about no thing:
 *
 *   kind          on no thing when it has ...
 *   journals      no memory_entities row
 *   wants         no memory_entities row (quiet wants and small joys, which are all of inner_entries)
 *   predictions   no memory_entities row
 *   lessons       no memory_entities row
 *   events        no participants, no place and no memory_entities row
 *   things        no live observation on it, no relation either way, and no memory_entities row (Decision D, 27 Nov 2026)
 *   observations  never: every observation is on a thing (the kind is not counted, and shows 0)
 *
 * WOVEN TO NO OTHER MEMORY ("unwoven": slow work, not an alarm). A live row with no confirmed, non-shadow memory_links row at either
 * end (the `confirmedLink` test below), for each kind that memory_links can hold and this module counts: journals, lessons, events,
 * observations, wants (inner_entries) and predictions. Things are not memories and memory_links never holds them: the kind has no
 * count here. A lesson with evidence has reached the memories it stands on, so evidence also takes a lesson out of this count (as it
 * has always done). The memory_links tables this module does not count (identity, compass, threads, tensions, images) have no live
 * test defined here; see LINK_TABLES in shared/constants.ts.
 *
 * Every test is a NOT EXISTS probe on an index (idx_memory_entities_memory, idx_memory_entities_entity, idx_memory_links_from,
 * idx_memory_links_to, idx_event_participants_entity / the event_participants key, idx_relations_*_entity_id and the name index for
 * an edge whose id is NULL): the memory's id is cast on the memory's side, never the indexed column's, so no probe is a scan.
 * A page is ordered by date (then id) over the rows that passed the probes only, and each kind reads no more rows than the page
 * reaches.
 *
 * Nothing here decides anything. The night and the name pass read OBSERVATION_LIVE and PREDICTION_LIVE or their own
 * queries; the two counts and the two lists are what is shown.
 */

import type { Q } from "../db";
import {
  LINK_TABLES, UNLINKED_KINDS, UNLINKED_PAGE_DEFAULT, UNLINKED_PAGE_MAX, UNLINKED_WORDS_CHARS,
} from "../shared/constants";
import { snippet } from "../shared/text";
import { UNLINKED_FIX } from "../voice/graph";

export type UnlinkedKind = (typeof UNLINKED_KINDS)[number];

/** The two views: rows on no thing (orphans), and rows woven to no other memory (unwoven). */
export type LinkView = "orphans" | "unwoven";

/** A confirmed link, as a live end of a memory (memory/links.ts): the mind decided it, and it is not the daemon's private working. */
const confirmedLink = (alias: string, table: string): string => `
  NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.from_table = '${table}' AND l.from_id = ${alias}.id::text AND l.status = 'confirmed' AND NOT l.shadow)
  AND NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.to_table = '${table}' AND l.to_id = ${alias}.id::text AND l.status = 'confirmed' AND NOT l.shadow)`;

/** A row of memory_entities for the memory, other than one the mind declined. */
const noAboutRow = (alias: string, table: string): string => `
  NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.mem_table = '${table}' AND me.mem_id = ${alias}.id::text AND me.status <> 'declined')`;

/*
 * What "current" means for a memory (cross-system audit, 29 Nov 2026, conflict 2). Four states, one rule each:
 *   replaced     superseded_by set, or valid_until passed. No longer true: never shown, counted, offered, cued or raised as
 *                current; a reader about history shows it tagged.
 *   in the deep  archived_at set. Still true, faded: search and recall reach it, tagged; never offered or counted as live.
 *   let go       in the deep by the mind's own let_go (deep_moves). Never rises by itself (the house's answer to question 2).
 *   the daemon's own   known_as 'derived' (every consolidated gist is). The daemon's reading: never the mind's activity,
 *                never in a memory's place.
 * observationCurrent, observationLive and observationOwn say each over any alias; the constants are the same over `o`. The
 * vector filter currentObservationsOnly (src/vectors.ts) means CURRENT.
 */

/** A current observation, over the alias given: not replaced (not superseded, and not past its valid_until). It may be in the deep. */
export const observationCurrent = (a: string): string => `${a}.superseded_by IS NULL AND (${a}.valid_until IS NULL OR ${a}.valid_until > now())`;
/** A live observation, over the alias given: current and not in the deep. */
export const observationLive = (a: string): string => `${a}.archived_at IS NULL AND ${observationCurrent(a)}`;
/** The mind's own observation, over the alias given: not the daemon's reading (a derived row; every consolidated gist is one). */
export const observationOwn = (a: string): string => `${a}.known_as IS DISTINCT FROM 'derived'`;
/**
 * Not a memory the mind let go, over the alias given: one not in the deep, or one whose newest move into or out of the deep
 * (deep_moves) is not a let_go. A memory it let go and later rescued is live again, so only the newest move counts; keeping
 * and unkeeping are not moves in or out. The ledger is read only for a row in the deep.
 */
export const observationNotLetGo = (a: string): string => `(${a}.archived_at IS NULL OR NOT EXISTS (
          SELECT 1 FROM (SELECT dm.rule FROM deep_moves dm WHERE dm.observation_id = ${a}.id AND dm.move IN ('to_deep', 'rescued')
                          ORDER BY dm.at DESC, dm.id DESC LIMIT 1) last
           WHERE last.rule = 'let_go'))`;

/** A current observation, over alias `o` (observationCurrent). */
export const OBSERVATION_CURRENT = observationCurrent("o");
/**
 * A live observation, over alias `o`: not archived, not superseded, and not past its valid_until (the same test the cue's night pass uses;
 * memory-entities.ts KINDS says the same of "About this:").
 */
export const OBSERVATION_LIVE = observationLive("o");
/** The mind's own observation, over alias `o` (observationOwn). */
export const OBSERVATION_OWN = observationOwn("o");
/**
 * The daemon's queue of memories not surfaced in 30+ days (the table orphan_observations, named before "orphan" meant a row on no
 * thing), as ritual_tend offers it and the snapshot counts it: a FROM and WHERE over aliases `oo`, `o` and `e`. A live memory, not
 * metabolized, on a thing that is not closed (0042). One count for tend, orient and the Room.
 */
export const NOT_SURFACED_QUEUE_SQL = `FROM orphan_observations oo
        JOIN observations o ON oo.observation_id = o.id
        JOIN entities e ON o.entity_id = e.id
        WHERE ${OBSERVATION_LIVE}
          AND (o.charge != 'metabolized' OR o.charge IS NULL)
          AND e.closed_at IS NULL`;

/**
 * A thing on no thing (an orphan thing, "standing alone"), over the entities alias given: no live memory sits on it, no relation names
 * it at either end, and no memory is said to be about it (a declined about row is not one). The one definition (Decision D, 27 Nov
 * 2026) for every surface that counts or lists lone things: graph_look walk, the Sky, the Lab's Graph instrument, orient and
 * mind_health. An edge counts by its ids; where a relation was written before its entity existed (an id NULL), by the name.
 * About rows are links round 1's: a surface read for a mind with the links switch off passes `about: false`, so rows the switch
 * keeps change nothing it reads.
 */
export const thingOnNoThing = (e: string, opts: { about?: boolean } = {}): string =>
  `NOT EXISTS (SELECT 1 FROM observations o WHERE o.entity_id = ${e}.id AND ${OBSERVATION_LIVE})
      AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.from_entity_id = ${e}.id)
      AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.to_entity_id = ${e}.id)
      AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.from_entity_id IS NULL AND r.from_entity = ${e}.name)
      AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.to_entity_id IS NULL AND r.to_entity = ${e}.name)${opts.about === false ? "" : `
      AND NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.entity_id = ${e}.id AND me.status <> 'declined')`}`;
/** A live thing, over the entities alias given: not archived (no salience counts as active). */
export const THING_LIVE = (e: string): string => `COALESCE(${e}.salience, 'active') <> 'archive'`;

/** A live prediction, over alias `p`: one the mind has not withdrawn (open, held, failed and contested are claims it stands behind or was proved on). */
export const PREDICTION_LIVE = "p.status <> 'withdrawn'";

interface Spec {
  kind: UnlinkedKind;
  /** What the mind calls one, in a row. */
  label: string;
  table: string;
  alias: string;
  /** The test for a live row, over `alias`. */
  live: string;
  /** What more makes a live row an orphan (on no thing), over `alias`; null where the kind can never be one (observations). */
  orphan: string | null;
  /** What more makes a live row woven to no other memory, over `alias`; null where memory_links cannot hold the kind (things). */
  unwoven: string | null;
  /** The row's words, over `alias`. */
  words: string;
  /** When it was made, as a timestamp, over `alias`. */
  at: string;
  /** The call that would put an orphan on a thing (its id as the table holds it, and its name where it has one). */
  fixOrphan: (id: string, name: string) => string;
  /** The call that would weave a row to another memory. */
  fixUnwoven: (id: string) => string;
  /** A name for the row, over `alias`, where the fix needs one (a thing's); else none. */
  name?: string;
  /** The day to show for it (YYYY-MM-DD), where it is not the day it was made on (a journal's own entry date); else the day of `at`. */
  day?: string;
  /** Where the rows come from, when a page also reads the thing the row sits on (observations): the table, its alias, and the join. */
  from?: string;
}

const SPECS: Record<UnlinkedKind, Spec> = {
  journals: {
    kind: "journals", label: "journal", table: "journals", alias: "j", live: "TRUE",
    orphan: noAboutRow("j", "journals"),
    unwoven: confirmedLink("j", "journals"),
    words: "j.content", at: "j.created_at",
    day: "COALESCE(NULLIF(btrim(j.entry_date), ''), to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))",
    fixOrphan: (id) => UNLINKED_FIX.about("journals", id), fixUnwoven: (id) => UNLINKED_FIX.link("journals", id),
  },
  lessons: {
    kind: "lessons", label: "lesson", table: "lessons", alias: "l", live: "l.status = 'kept'",
    orphan: noAboutRow("l", "lessons"),
    unwoven: `${confirmedLink("l", "lessons")} AND (jsonb_typeof(l.evidence) IS DISTINCT FROM 'array' OR jsonb_array_length(l.evidence) = 0)`,
    words: "l.text", at: "l.created_at",
    fixOrphan: (id) => UNLINKED_FIX.about("lessons", id), fixUnwoven: (id) => UNLINKED_FIX.link("lessons", id),
  },
  events: {
    kind: "events", label: "event", table: "events", alias: "ev", live: "ev.archived_at IS NULL",
    orphan: `ev.place_entity_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM event_participants ep WHERE ep.event_id = ev.id)
      AND ${noAboutRow("ev", "events")}`,
    unwoven: confirmedLink("ev", "events"),
    words: "ev.title", at: "COALESCE(ev.happened_at, ev.recorded_at)",
    fixOrphan: (id) => UNLINKED_FIX.about("events", id), fixUnwoven: (id) => UNLINKED_FIX.link("events", id),
  },
  observations: {
    kind: "observations", label: "observation", table: "observations", alias: "o", live: OBSERVATION_LIVE,
    orphan: null,
    unwoven: confirmedLink("o", "observations"),
    words: "o.content", at: "o.added_at",
    from: "observations o LEFT JOIN entities ent ON ent.id = o.entity_id",
    fixOrphan: (id) => UNLINKED_FIX.link("observations", id), fixUnwoven: (id) => UNLINKED_FIX.link("observations", id),
  },
  things: {
    kind: "things", label: "thing", table: "entities", alias: "e", live: THING_LIVE("e"),
    orphan: thingOnNoThing("e"),
    unwoven: null,
    words: "e.name || ' (' || e.entity_type || ')'", at: "e.created_at", name: "e.name",
    fixOrphan: (_id, name) => UNLINKED_FIX.relation(name), fixUnwoven: (_id) => "",
  },
  wants: {
    kind: "wants", label: "want", table: "inner_entries", alias: "w", live: "w.archived_at IS NULL",
    orphan: noAboutRow("w", "inner_entries"),
    unwoven: confirmedLink("w", "inner_entries"),
    words: "w.body", at: "w.created_at",
    fixOrphan: (id) => UNLINKED_FIX.about("inner_entries", id), fixUnwoven: (id) => UNLINKED_FIX.link("inner_entries", id),
  },
  predictions: {
    kind: "predictions", label: "prediction", table: "predictions", alias: "p", live: PREDICTION_LIVE,
    orphan: noAboutRow("p", "predictions"),
    unwoven: confirmedLink("p", "predictions"),
    words: "p.claim", at: "p.made_at",
    fixOrphan: (id) => UNLINKED_FIX.about("predictions", id), fixUnwoven: (id) => UNLINKED_FIX.link("predictions", id),
  },
};

// A kind memory_links holds has a table in LINK_TABLES; a kind with an unwoven test must be one.
for (const s of Object.values(SPECS)) {
  if (s.unwoven !== null && !(LINK_TABLES as readonly string[]).includes(s.table)) throw new Error(`unlinked: ${s.table} is not a table memory_links holds`);
}

/** The kinds that can be on no thing, in UNLINKED_KINDS order (every kind but observations). */
export const ORPHAN_KINDS: readonly UnlinkedKind[] = UNLINKED_KINDS.filter((k) => SPECS[k].orphan !== null);
/** The kinds that can be woven to no other memory, in UNLINKED_KINDS order (every kind memory_links holds: not things). */
export const UNWOVEN_KINDS: readonly UnlinkedKind[] = UNLINKED_KINDS.filter((k) => SPECS[k].unwoven !== null);
/** The kinds a view can count. */
export const viewKinds = (view: LinkView): readonly UnlinkedKind[] => (view === "orphans" ? ORPHAN_KINDS : UNWOVEN_KINDS);

/** The view a mind asked for: orphans, unwoven, or "unlinked" (the older name for orphans); null when it is none of them. */
export function linkViewOf(v: unknown): LinkView | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return s === "orphans" || s === "unlinked" ? "orphans" : s === "unwoven" ? "unwoven" : null;
}

/** The kind a mind asked for: one of the seven, by its name or the singular and the older names for it; null for none given. */
export function unlinkedKindOf(v: unknown): UnlinkedKind | null | "bad" {
  if (v === undefined || v === null || v === "" || v === "all") return null;
  if (typeof v !== "string") return "bad";
  const s = v.trim().toLowerCase();
  if ((UNLINKED_KINDS as readonly string[]).includes(s)) return s as UnlinkedKind;
  const names: Record<string, UnlinkedKind> = {
    journal: "journals", lesson: "lessons", event: "events", observation: "observations", thing: "things", entity: "things",
    entities: "things", want: "wants", joy: "wants", joys: "wants", inner_entries: "wants", prediction: "predictions",
  };
  return names[s] ?? "bad";
}

export interface LinkCount {
  kind: UnlinkedKind;
  /** Live rows. */
  total: number;
  /** Live rows on no thing. Always 0 for a kind that is never one (observations); read only the kinds in ORPHAN_KINDS. */
  orphans: number;
  /** Live rows woven to no other memory. Always 0 for a kind memory_links cannot hold (things); read only the kinds in UNWOVEN_KINDS. */
  unwoven: number;
}

/** The counts of one kind, as one SELECT row that names its kind. */
const countRow = (kind: UnlinkedKind): string => {
  const s = SPECS[kind];
  const count = (test: string | null): string => (test === null ? "0" : `(SELECT count(*) FROM ${s.table} ${s.alias} WHERE ${s.live} AND ${test})`);
  return `SELECT '${kind}' AS kind,
      (SELECT count(*) FROM ${s.table} ${s.alias} WHERE ${s.live}) AS total,
      ${count(s.orphan)} AS orphans,
      ${count(s.unwoven)} AS unwoven`;
};

const toCount = (kind: UnlinkedKind, r: { total: unknown; orphans: unknown; unwoven: unknown } | undefined): LinkCount =>
  ({ kind, total: Number(r?.total ?? 0), orphans: Number(r?.orphans ?? 0), unwoven: Number(r?.unwoven ?? 0) });

/**
 * For each kind (in UNLINKED_KINDS order): how many live rows there are, how many are on no thing and how many are woven to no other
 * memory. One statement, one round trip: the kinds are UNION ALL'd. Always exact, never cached.
 */
export async function linkCounts(db: Q): Promise<LinkCount[]> {
  const rows = await db.many<{ kind: string; total: unknown; orphans: unknown; unwoven: unknown }>(UNLINKED_KINDS.map(countRow).join("\nUNION ALL\n"));
  const byKind = new Map(rows.map((r) => [r.kind, r]));
  return UNLINKED_KINDS.map((kind) => toCount(kind, byKind.get(kind)));
}

/**
 * The same counts, one query for each kind. Not used by any surface: it is the earlier shape of `linkCounts`, kept so a test can
 * hold the one-statement version to it on a database that has every kind.
 */
export async function linkCountsPerKind(db: Q): Promise<LinkCount[]> {
  return Promise.all(UNLINKED_KINDS.map(async (kind) => {
    const r = await db.one<{ total: unknown; orphans: unknown; unwoven: unknown }>(countRow(kind).replace(`'${kind}' AS kind,`, ""));
    return toCount(kind, r ?? undefined);
  }));
}

/** The sum of one count over the kinds the view counts. */
export const viewTotal = (counts: readonly LinkCount[], view: LinkView): number =>
  counts.filter((c) => viewKinds(view).includes(c.kind)).reduce((n, c) => n + (view === "orphans" ? c.orphans : c.unwoven), 0);

export interface LinkRow {
  kind: UnlinkedKind;
  label: string;
  /** The id as its table holds it. */
  id: string;
  /** The first words of it. */
  words: string;
  at: Date | null;
  /** YYYY-MM-DD, UTC. */
  day: string;
  /** The exact call that would fix it: put an orphan on a thing, or weave a row to another memory. */
  fix: string;
  /** For an observation: the thing it sits on (its name and its type). Null for every other kind. */
  thing: { name: string; type: string } | null;
}

export interface LinkPage {
  view: LinkView;
  kind: UnlinkedKind | null;
  order: "newest" | "oldest";
  limit: number;
  offset: number;
  rows: LinkRow[];
}

/** A page size: whole, from 1 to the most, the default when not a number. */
export function pageLimit(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return UNLINKED_PAGE_DEFAULT;
  return Math.max(1, Math.min(UNLINKED_PAGE_MAX, Math.trunc(n)));
}

/** A page offset: whole, from 0. */
export function pageOffset(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(Math.trunc(n), 1_000_000) : 0;
}

/**
 * One page of the live rows of a view (on no thing, or woven to no other memory), of one kind or of all the kinds the view counts, in
 * the order they were made (newest first, or oldest). Each kind is asked for as many rows as the page reaches (offset plus limit), in
 * that order, and the kinds are merged by date: the page is exact, and no kind reads more than that many rows. An observation's row
 * carries the thing it sits on, read in the same statement.
 */
export async function linkRows(
  db: Q, opts: { view: LinkView; kind?: UnlinkedKind | null; except?: readonly UnlinkedKind[]; order?: "newest" | "oldest"; limit?: number; offset?: number },
): Promise<LinkPage> {
  const { view } = opts;
  const kind = opts.kind ?? null;
  const order = opts.order === "oldest" ? "oldest" : "newest";
  const limit = opts.limit ?? UNLINKED_PAGE_DEFAULT;
  const offset = opts.offset ?? 0;
  const dir = order === "oldest" ? "ASC" : "DESC";
  // `except`: all the kinds but these (the dashboard lists the observations its own way). A kind the view does not count has no rows in it.
  const kinds = (kind ? [kind] : UNLINKED_KINDS.filter((k) => !(opts.except ?? []).includes(k))).filter((k) => viewKinds(view).includes(k));
  const found: Array<LinkRow & { sort: number; n: number }> = [];
  await Promise.all(kinds.map(async (k) => {
    const s = SPECS[k];
    const test = view === "orphans" ? s.orphan : s.unwoven;
    if (test === null) return;
    const rows = await db.many<{ id: unknown; words: unknown; at: unknown; day: unknown; name: unknown; thing_name: unknown; thing_type: unknown }>(`
      SELECT ${s.alias}.id::text AS id, left(${s.words}, ${UNLINKED_WORDS_CHARS + 1}) AS words, ${s.at} AS at, ${s.name ?? "NULL::text"} AS name,
             ${s.day ?? `to_char(${s.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`} AS day,
             ${s.from ? "ent.name" : "NULL::text"} AS thing_name, ${s.from ? "ent.entity_type" : "NULL::text"} AS thing_type
      FROM ${s.from ?? `${s.table} ${s.alias}`}
      WHERE ${s.live} AND ${test}
      ORDER BY ${s.at} ${dir}, ${s.alias}.id ${dir}
      LIMIT $1
    `, [offset + limit]);
    for (const r of rows) {
      const at = r.at instanceof Date ? r.at : r.at ? new Date(String(r.at)) : null;
      const id = String(r.id);
      found.push({
        kind: k, label: s.label, id, words: snippet(String(r.words ?? ""), UNLINKED_WORDS_CHARS), at,
        day: r.day ? String(r.day) : "",
        fix: view === "orphans" ? s.fixOrphan(id, String(r.name ?? "")) : s.fixUnwoven(id),
        thing: r.thing_name === null || r.thing_name === undefined ? null : { name: String(r.thing_name), type: String(r.thing_type ?? "") },
        sort: at ? at.getTime() : 0, n: Number(r.id),
      });
    }
  }));
  // Merged by date, then by the order of the kinds, then by id: the same page every time.
  const rank = new Map(UNLINKED_KINDS.map((k, i) => [k, i]));
  const sign = order === "oldest" ? 1 : -1;
  found.sort((a, b) => sign * (a.sort - b.sort) || (rank.get(a.kind)! - rank.get(b.kind)!) || sign * (a.n - b.n));
  const rows = found.slice(offset, offset + limit).map(({ sort: _sort, n: _n, ...row }) => row);
  return { view, kind, order, limit, offset, rows };
}
