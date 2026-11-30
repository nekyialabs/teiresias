/**
 * The Sky, as the dashboard reads it: the shape of `GET .../sky` (src/http/screens/sky.ts) and of the Meaning
 * picture (`GET .../meaning`), readers that tolerate whatever the server leaves out, the joining of further
 * pages of memories, the three "to check" lists, what the selected-star panel says, and what Meaning mode
 * says when there is no picture (the switch is off, no night has run, or the session may not see it).
 * Pure, no DOM and no React: tests/dashboard-sky.test.ts holds it. The drawing is in lib/views/skyGraph.ts,
 * skyMath.ts and skySim.ts.
 */

import { groupDigits, plural, possessiveOf } from "../format";
import { count, countOrNull, flag, list, record, text, textOrNull } from "../normalize";
import type { ScreenEnvelope } from "../types";

// ── The shape ───────────────────────────────────────────────────────────

/** The five colours of the legend, from an entity's type (src/http/screens/sky.ts groupOf). */
export const SKY_GROUPS = ["people", "places", "projects", "ideas", "self"] as const;
export type SkyGroup = (typeof SKY_GROUPS)[number];

export interface SkyEntity {
  id: number;
  name: string;
  kind: string | null;
  group: SkyGroup;
  tier: string;
  /** Live memories (not archived, not superseded). */
  memories: number;
  memories_all: number;
  closed: boolean;
}

export interface SkyRelation {
  id: number;
  from: number;
  to: number;
  type: string | null;
}

export interface SkyMemory {
  id: number;
  entity_id: number;
  label: string;
  archived: boolean;
  superseded: boolean;
  superseded_by: number | null;
  embedded: boolean;
  /** Confirmed links to or from anything, over the whole mind. */
  links: number;
  added_at: string | null;
}

export interface SkyLink {
  id: number;
  from: number;
  to: number;
  kind: string | null;
  family: string | null;
}

export interface SkyList<T> {
  /** The whole mind's number, whatever was cut. */
  total: number;
  shown: number;
  items: T[];
}

export interface CheckEntity { id: number; name: string; kind: string | null }
export interface CheckMemory { id: number; entity: string | null; label: string }
/** Links round 1, a mind with links on: how many live rows of one kind reach nothing, and how many there are. */
export interface CheckKind { kind: string; unlinked: number; total: number }
/** A row of a kind besides observations that reaches nothing: named, not drawn (only observations are stars). */
export interface CheckOther { kind: string; id: number; label: string; day: string | null }

export interface SkyView extends ScreenEnvelope {
  caps: { entities: number; relations: number; memories_default: number; memories_max: number; links: number; list: number };
  totals: { entities: number; relations: number; memories: number; memory_links: number };
  self_entity: number | null;
  entities: SkyEntity[];
  relations: SkyRelation[];
  memories: { offset: number; limit: number; returned: number; total: number; items: SkyMemory[] };
  links: SkyLink[];
  truncated: { entities: boolean; relations: boolean; memories: boolean; links: boolean };
  check: {
    alone: SkyList<CheckEntity>; unlinked: SkyList<CheckMemory>; unembedded: SkyList<CheckMemory>;
    /** Per kind, and the rest of the kinds' rows. Empty from a server whose mind has links off (it sends neither). */
    unlinked_kinds: CheckKind[]; unlinked_more: SkyList<CheckOther>;
    /** Links on: the orphans of the kinds besides things (things are in `alone`), per kind and named. Empty with links off. */
    on_no_thing_kinds: CheckKind[]; on_no_thing_more: SkyList<CheckOther>;
  };
}

// ── The readers ─────────────────────────────────────────────────────────

const GROUPS: readonly string[] = SKY_GROUPS;

/** A whole-number id, or null when the value is not one. */
function idOf(v: unknown): number | null {
  const n = countOrNull(v);
  return n !== null && Number.isInteger(n) ? n : null;
}

/** Per-kind counts, whichever key the server counted them under. */
function kindsOf(v: unknown, key: "unlinked" | "on_no_thing"): CheckKind[] {
  return list(v).map(record).map((k): CheckKind | null => {
    const kind = textOrNull(k.kind);
    return kind === null ? null : { kind, unlinked: count(k[key]), total: count(k.total) };
  }).filter((k): k is CheckKind => k !== null);
}

const otherRow = (m: Record<string, unknown>): CheckOther | null => {
  const id = idOf(m.id);
  const kind = textOrNull(m.kind);
  return id === null || kind === null ? null : { kind, id, label: text(m.label, "(no words)"), day: textOrNull(m.day) };
};

function listOf<T>(v: unknown, item: (r: Record<string, unknown>) => T | null): SkyList<T> {
  const r = record(v);
  const items = list(r.items).map(record).map(item).filter((x): x is T => x !== null);
  return { total: Math.max(count(r.total), items.length), shown: items.length, items };
}

/** GET .../sky, with every field there. Rows that cannot be told apart from nothing (no id) are dropped. */
export function normalizeSky(v: unknown): SkyView {
  const s = record(v);
  const slug = text(s.slug, "MIND");
  const caps = record(s.caps);
  const totals = record(s.totals);
  const mem = record(s.memories);
  const trunc = record(s.truncated);
  const check = record(s.check);

  const entities: SkyEntity[] = [];
  for (const raw of list(s.entities)) {
    const e = record(raw);
    const id = idOf(e.id);
    if (id === null) continue;
    entities.push({
      id,
      name: text(e.name, `(entity ${id})`),
      kind: textOrNull(e.kind),
      group: GROUPS.includes(e.group as string) ? (e.group as SkyGroup) : "ideas",
      tier: text(e.tier, "active"),
      memories: count(e.memories),
      memories_all: count(e.memories_all),
      closed: flag(e.closed),
    });
  }
  const relations: SkyRelation[] = [];
  for (const raw of list(s.relations)) {
    const r = record(raw);
    const from = idOf(r.from);
    const to = idOf(r.to);
    if (from === null || to === null) continue;
    relations.push({ id: idOf(r.id) ?? relations.length, from, to, type: textOrNull(r.type) });
  }
  const items: SkyMemory[] = [];
  for (const raw of list(mem.items)) {
    const m = record(raw);
    const id = idOf(m.id);
    if (id === null) continue;
    items.push({
      id,
      entity_id: idOf(m.entity_id) ?? -1,
      label: text(m.label, "(no words)"),
      archived: flag(m.archived),
      superseded: flag(m.superseded),
      superseded_by: idOf(m.superseded_by),
      embedded: m.embedded !== false,
      links: count(m.links),
      added_at: textOrNull(m.added_at),
    });
  }
  const links: SkyLink[] = [];
  for (const raw of list(s.links)) {
    const l = record(raw);
    const from = idOf(l.from);
    const to = idOf(l.to);
    if (from === null || to === null) continue;
    links.push({ id: idOf(l.id) ?? links.length, from, to, kind: textOrNull(l.kind), family: textOrNull(l.family) });
  }
  const offset = count(mem.offset);
  return {
    view: "sky",
    slug,
    generated_at: text(s.generated_at, new Date(0).toISOString()),
    caps: {
      entities: count(caps.entities, 2000), relations: count(caps.relations, 10_000), memories_default: count(caps.memories_default, 1500),
      memories_max: count(caps.memories_max, 5000), links: count(caps.links, 20_000), list: count(caps.list, 200),
    },
    totals: {
      entities: count(totals.entities, entities.length), relations: count(totals.relations, relations.length),
      memories: count(totals.memories, count(mem.total, items.length)), memory_links: count(totals.memory_links, links.length),
    },
    self_entity: idOf(s.self_entity),
    entities,
    relations,
    memories: { offset, limit: count(mem.limit, items.length), returned: items.length, total: count(mem.total, count(totals.memories, items.length)), items },
    links,
    truncated: { entities: flag(trunc.entities), relations: flag(trunc.relations), memories: flag(trunc.memories), links: flag(trunc.links) },
    check: {
      alone: listOf(check.alone, (e): CheckEntity | null => {
        const id = idOf(e.id);
        return id === null ? null : { id, name: text(e.name, `(entity ${id})`), kind: textOrNull(e.kind) };
      }),
      unlinked: listOf(check.unlinked, memoryRow),
      unembedded: listOf(check.unembedded, memoryRow),
      unlinked_kinds: kindsOf(check.unlinked_kinds, "unlinked"),
      unlinked_more: listOf(check.unlinked_more, otherRow),
      on_no_thing_kinds: kindsOf(check.on_no_thing_kinds, "on_no_thing"),
      on_no_thing_more: listOf(check.on_no_thing_more, otherRow),
    },
  };
}

function memoryRow(m: Record<string, unknown>): CheckMemory | null {
  const id = idOf(m.id);
  return id === null ? null : { id, entity: textOrNull(m.entity), label: text(m.label, "(no words)") };
}

// ── Pages of memories ───────────────────────────────────────────────────

/** How many memories the sky draws without being asked for more. The simulation and the drawing stay smooth to about this many. */
export const SKY_DRAW_BUDGET = 5000;
/** The most one page of memories is ever asked to hold, whatever the server says it may give. */
export const SKY_PAGE_CEILING = 5000;

/** The next page of memories to ask for, or null when the sky has what it may draw (all of them, or the budget). */
export function nextMemoryPage(sky: SkyView, budget: number = SKY_DRAW_BUDGET): { offset: number; limit: number } | null {
  if (!sky.truncated.memories) return null;
  const have = sky.memories.items.length;
  if (have >= budget || have === 0) return null;
  const limit = Math.min(Math.max(1, sky.caps.memories_max), SKY_PAGE_CEILING, budget - have);
  return { offset: sky.memories.offset + have, limit };
}

/** The page "Draw more" asks for: one more page, from where the sky ends, never larger than the server's cap or the ceiling. Null when nothing is left. */
export function moreMemoryPage(sky: SkyView): { offset: number; limit: number } | null {
  const have = sky.memories.items.length;
  if (!sky.truncated.memories || have === 0) return null;
  return { offset: sky.memories.offset + have, limit: Math.min(Math.max(1, sky.caps.memories_max), SKY_PAGE_CEILING) };
}

/** A further page joined on, and how many memories it really added (a page of repeats adds none, and the caller stops asking). */
export function mergeMore(base: SkyView, more: SkyView): { sky: SkyView; added: number } {
  const sky = mergeSkyPages(base, more);
  return { sky, added: sky.memories.items.length - base.memories.items.length };
}

/**
 * Join a further page of memories (and the links among it) onto the sky already held. The graph, the lists
 * and the totals stay the first answer's; memories and links are added, a repeat (a memory written between
 * the two asks moves the pages) is dropped, and `truncated` is worked out again. A link between a memory
 * on one page and a memory on another is not served: the server finds links among one page.
 */
export function mergeSkyPages(base: SkyView, more: SkyView): SkyView {
  const seen = new Set(base.memories.items.map((m) => m.id));
  const items = base.memories.items.concat(more.memories.items.filter((m) => !seen.has(m.id)));
  const linkIds = new Set(base.links.map((l) => l.id));
  const links = base.links.concat(more.links.filter((l) => !linkIds.has(l.id)));
  const total = Math.max(base.memories.total, more.memories.total);
  return {
    ...base,
    memories: { offset: base.memories.offset, limit: base.memories.limit, returned: items.length, total, items },
    links,
    truncated: { ...base.truncated, memories: total > base.memories.offset + items.length, links: base.truncated.links || more.truncated.links },
  };
}

/** Reads one page of the sky view with these query parameters (none: the server's own default). */
export type SkyPageReader = (query: Record<string, number> | undefined) => Promise<unknown>;

export interface SkyLoad {
  sky: SkyView;
  /** Set when a later page of memories could not be read: the sky is drawn with what was. */
  partial: unknown;
}

/**
 * Read the sky with as many pages of memories as the draw budget allows. The first ask is for the most a page
 * may hold (so a mind of up to 5,000 memories takes one round trip); when `refused` says the server will not
 * give a page that big (a 400), it is asked again plainly. A later page that fails does not lose the first.
 */
export async function readSky(read: SkyPageReader, refused: (error: unknown) => boolean, aborted: () => boolean): Promise<SkyLoad> {
  let sky: SkyView;
  try {
    sky = normalizeSky(await read({ memory_limit: SKY_DRAW_BUDGET }));
  } catch (error) {
    if (aborted() || !refused(error)) throw error;
    sky = normalizeSky(await read(undefined));
  }
  let partial: unknown = null;
  // A guard, not a limit: the budget ends the loop long before this does.
  for (let round = 0; round < 20; round += 1) {
    const page = nextMemoryPage(sky);
    if (!page) break;
    try {
      const more = normalizeSky(await read({ memory_limit: page.limit, memory_offset: page.offset }));
      const joined = mergeMore(sky, more);
      // A page that brings nothing new (empty, or only repeats) ends the reading; asking again would only repeat it.
      if (joined.added === 0) break;
      sky = joined.sky;
    } catch (error) {
      if (aborted()) throw error;
      partial = error;
      break;
    }
  }
  return { sky, partial };
}

// ── The "to check" lists ────────────────────────────────────────────────

export type SkySelection = { type: "ent"; id: number } | { type: "mem"; id: number };

export const selectionKey = (s: SkySelection): string => `${s.type}:${s.id}`;
export const sameSelection = (a: SkySelection | null, b: SkySelection | null): boolean => (a === null || b === null ? a === b : a.type === b.type && a.id === b.id);

export interface CheckItem {
  key: string;
  selection: SkySelection;
  /** The name, or the memory's words. */
  label: string;
  /** For a memory: the entity it is about (the id, for the mono column). */
  sub: string;
}

export interface CheckLists {
  alone: { total: number; items: CheckItem[] };
  unlinked: { total: number; items: CheckItem[] };
  unembedded: { total: number; items: CheckItem[] };
  /** Links on: the other kinds that reach nothing, counted per kind and named (null when the mind sent none). */
  unlinkedKinds: KindsList | null;
  /** Links on: journals, wants, predictions, lessons and events on no thing (orphans), the ones to fix soon (null when none were sent). */
  onNoThing: KindsList | null;
}

export type KindsList = { total: number; kinds: CheckKind[]; line: string; items: Array<{ key: string; label: string; sub: string }> };

const kindsList = (kinds: CheckKind[], more: SkyList<CheckOther>): KindsList | null => kinds.length === 0 ? null : {
  total: more.total,
  kinds,
  line: unlinkedKindsLine(kinds),
  items: more.items.map((m) => ({ key: `${m.kind}:${m.id}`, label: m.label, sub: m.day ?? "" })),
};

/** "journals 278 of 281 · lessons 12 of 12": what each kind has unlinked, of how many live. */
export function unlinkedKindsLine(kinds: CheckKind[]): string {
  return kinds.map((k) => `${k.kind} ${groupDigits(k.unlinked)} of ${groupDigits(k.total)}`).join(" · ");
}

/** The three lists, as items a person can pick: the server's whole-mind totals, and as many rows as it sent. */
export function checkLists(sky: SkyView): CheckLists {
  const mem = (m: CheckMemory): CheckItem => {
    const selection: SkySelection = { type: "mem", id: m.id };
    return { key: selectionKey(selection), selection, label: m.label, sub: String(m.id) };
  };
  return {
    alone: {
      total: sky.check.alone.total,
      items: sky.check.alone.items.map((e) => {
        const selection: SkySelection = { type: "ent", id: e.id };
        return { key: selectionKey(selection), selection, label: e.name, sub: e.kind ?? "" };
      }),
    },
    unlinked: { total: sky.check.unlinked.total, items: sky.check.unlinked.items.map(mem) },
    unembedded: { total: sky.check.unembedded.total, items: sky.check.unembedded.items.map(mem) },
    unlinkedKinds: kindsList(sky.check.unlinked_kinds, sky.check.unlinked_more),
    onNoThing: kindsList(sky.check.on_no_thing_kinds, sky.check.on_no_thing_more),
  };
}

const SUBJECT: Record<string, string> = { her: "she", his: "he", their: "they", its: "it" };

/** "her sky", or "Wren's sky" for a mind whose pronouns are not known. */
export function skyOf(pronouns: string | null | undefined, name: string): string {
  const her = possessiveOf(pronouns);
  return her ? `${her} sky` : `${name}'s sky`;
}

/** The sentence under each list, in the mind's own terms. */
export function checkAdvice(kind: "alone" | "unlinked" | "unembedded", pronouns: string | null | undefined, name: string, you = false): string {
  const her = possessiveOf(pronouns);
  switch (kind) {
    case "alone": return `No memory on them, no line to anything else, nothing said to be about them. In ${you ? "your sky" : skyOf(pronouns, name)} they drift at the edge.`;
    case "unlinked": return `Normal in small numbers. Night links may offer some; ${you ? "you decide" : `${her ? SUBJECT[her] : name} decides`}.`;
    case "unembedded": return "No vector yet, so they are found by words alone and cannot appear in Meaning. The night tries again each tick while search by meaning is on; if the mind keeps it home (external_embedding off), they wait by its choice, not by a fault.";
  }
}

/** "Showing 200 of 1,204" when a list was cut, otherwise nothing. */
export function listCutNote(total: number, shown: number): string | null {
  return total > shown ? `Showing ${groupDigits(shown)} of ${groupDigits(total)}.` : null;
}

// ── The selected star ───────────────────────────────────────────────────

export interface SelectedInfo {
  title: string;
  kindLabel: string;
  group: SkyGroup | "none";
  facts: string;
  text: string;
  flag: string;
  /** False when the thing is named by a list but is not in the sky that was loaded (cut by a cap). */
  drawn: boolean;
  /** The memory's own number, for a link to the database. */
  memoryId: number | null;
}

export interface SkyLookup {
  entity: (id: number) => SkyEntity | undefined;
  memory: (id: number) => SkyMemory | undefined;
  /** Drawn lines at an entity (relations), or a memory's confirmed links. */
  degreeOfEntity: (id: number) => number;
  /** The distinct other things an entity is linked to: two relations to one thing are one, a relation to itself is none. */
  othersOfEntity: (id: number) => number;
}

/**
 * Whether a drawn thing stands alone: the server's set (memory/unlinked.ts: no live memory, relation or about row). Past the
 * list's cut, a drawn thing with no line and no memory is taken as alone (an about row cannot be seen here). The star's mark,
 * the heading's count and the panel all ask this one question (round 2, fix 19; dashboard #5).
 */
export function standsAlone(sky: SkyView, e: Pick<SkyEntity, "id" | "memories">, lines: number, alone?: ReadonlySet<number>): boolean {
  const named = alone ?? new Set(sky.check.alone.items.map((x) => x.id));
  if (named.has(e.id)) return true;
  const listCut = sky.check.alone.total > sky.check.alone.items.length;
  return listCut && lines === 0 && e.memories === 0 && !sky.truncated.entities && !sky.truncated.relations;
}

/** Index a sky for selection: by id, with the count of relations at each entity. */
export function lookupOf(sky: SkyView): SkyLookup {
  const ents = new Map(sky.entities.map((e) => [e.id, e]));
  const mems = new Map(sky.memories.items.map((m) => [m.id, m]));
  const degree = new Map<number, number>();
  const others = new Map<number, Set<number>>();
  const meet = (a: number, b: number): void => {
    if (a === b) return;
    const set = others.get(a) ?? new Set<number>();
    set.add(b);
    others.set(a, set);
  };
  for (const r of sky.relations) {
    degree.set(r.from, (degree.get(r.from) ?? 0) + 1);
    degree.set(r.to, (degree.get(r.to) ?? 0) + 1);
    meet(r.from, r.to);
    meet(r.to, r.from);
  }
  return {
    entity: (id) => ents.get(id),
    memory: (id) => mems.get(id),
    degreeOfEntity: (id) => degree.get(id) ?? 0,
    othersOfEntity: (id) => others.get(id)?.size ?? 0,
  };
}

const sentenceCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What the panel says of the selection: from the loaded sky when it is there, from the list it came from when it is not. */
export function selectionInfo(sky: SkyView, lookup: SkyLookup, sel: SkySelection, ownerSky: string, lists: CheckLists): SelectedInfo {
  const alone = new Set(sky.check.alone.items.map((e) => e.id));
  if (sel.type === "ent") {
    const e = lookup.entity(sel.id);
    if (!e) {
      const row = sky.check.alone.items.find((x) => x.id === sel.id);
      return {
        title: row?.name ?? `Entity ${sel.id}`, kindLabel: row?.kind ?? "entity", group: "none", facts: "not drawn",
        text: `Named by the list, but not among the ${groupDigits(sky.entities.length)} entities this sky draws (the ones with most memories).`,
        flag: row ? "Standing alone" : "", drawn: false, memoryId: null,
      };
    }
    const lines = lookup.degreeOfEntity(e.id);
    const othersOf = lookup.othersOfEntity(e.id);
    const isAlone = standsAlone(sky, e, lines, alone);
    return {
      title: e.name,
      kindLabel: e.kind ?? "entity",
      group: e.group,
      facts: `${plural(e.memories, "memory", "memories")} · ${plural(lines, "line", "lines")}${e.tier && e.tier !== "active" ? ` · ${e.tier}` : ""}${e.closed ? " · closed" : ""}`,
      text: isAlone
        ? `No memory on this, and nothing links it to anything else in ${ownerSky}.`
        // worded: Simon, 30 Nov 2026 (from Fable's draft). Distinct things, not relations: two lines to one thing are one thing (round 2, fix 19).
        : othersOf === 0
          ? `Not linked to any other thing in ${ownerSky}.`
          : `Linked to ${groupDigits(othersOf)} other ${othersOf === 1 ? "thing" : "things"} in ${ownerSky}.`,
      flag: isAlone ? "Standing alone" : "",
      drawn: true,
      memoryId: null,
    };
  }
  const m = lookup.memory(sel.id);
  if (!m) {
    const row = [...sky.check.unlinked.items, ...sky.check.unembedded.items].find((x) => x.id === sel.id);
    const inUnlinked = lists.unlinked.items.some((i) => i.selection.id === sel.id);
    const inUnembedded = lists.unembedded.items.some((i) => i.selection.id === sel.id);
    return {
      title: `Memory ${sel.id}`, kindLabel: row?.entity ? `about ${row.entity}` : "memory", group: "none", facts: "not drawn",
      text: row ? `“${sentenceCase(row.label)}”` : "This memory is not among the ones this sky has loaded.",
      flag: inUnembedded ? "Not embedded yet: absent from Meaning" : inUnlinked ? "No links to other memories" : "", drawn: false, memoryId: sel.id,
    };
  }
  const e = lookup.entity(m.entity_id);
  const flagText = m.archived ? "Archived" : m.superseded ? `Superseded${m.superseded_by !== null ? ` by memory ${m.superseded_by}` : ""}`
    : !m.embedded ? "Not embedded yet: absent from Meaning" : m.links === 0 ? "No links to other memories" : "";
  return {
    title: `Memory ${m.id}`,
    kindLabel: e ? `about ${e.name}` : "memory",
    group: e ? e.group : "none",
    facts: plural(m.links, "link", "links"),
    text: `“${sentenceCase(m.label)}”`,
    flag: flagText,
    drawn: true,
    memoryId: m.id,
  };
}

// ── Meaning ─────────────────────────────────────────────────────────────

export interface MeaningPoint { id: number; x: number; y: number; cluster: number }
export interface MeaningCluster { id: number; label: string; x: number; y: number; size: number }

export interface MeaningView {
  computedAt: string | null;
  model: string | null;
  placed: number;
  total: number;
  unembedded: number;
  otherModel: number;
  overCap: number;
  points: MeaningPoint[];
  clusters: MeaningCluster[];
  note: string | null;
}

/** GET .../meaning, with every field there. */
export function normalizeMeaning(v: unknown): MeaningView {
  const m = record(v);
  const points: MeaningPoint[] = [];
  for (const raw of list(m.points)) {
    const p = record(raw);
    const id = idOf(p.id);
    const x = countOrNull(p.x);
    const y = countOrNull(p.y);
    if (id === null || x === null || y === null) continue;
    points.push({ id, x, y, cluster: idOf(p.cluster) ?? -1 });
  }
  const clusters: MeaningCluster[] = [];
  for (const raw of list(m.clusters)) {
    const c = record(raw);
    const id = idOf(c.id);
    const x = countOrNull(c.x);
    const y = countOrNull(c.y);
    if (id === null || x === null || y === null) continue;
    clusters.push({ id, label: text(c.label, "(unnamed theme)"), x, y, size: count(c.size) });
  }
  return {
    computedAt: textOrNull(m.computedAt),
    model: textOrNull(m.model),
    placed: count(m.placed, points.length),
    total: count(m.total),
    unembedded: count(m.unembedded),
    otherModel: count(m.otherModel),
    overCap: count(m.overCap),
    points,
    clusters,
    note: textOrNull(m.note),
  };
}

export type MeaningState =
  /** There is a picture to draw (and perhaps a note about it, such as the cap). */
  | { kind: "ready"; note: string | null }
  /** The picture is empty and the server says why. `canSwitchOn` is true only when the note says the switch is off. */
  | { kind: "empty"; note: string; canSwitchOn: boolean }
  /** The picture is empty and the server did not say why (a night has not run, or nothing could be placed). */
  | { kind: "none" }
  /** This server does not have the Meaning view (a 404). */
  | { kind: "missing" }
  /** This session may not see it (a mind's own session is refused by the server). */
  | { kind: "house-only" };

/** What Meaning mode should show, from what was read (null when the server answered 404) and who is looking. */
export function meaningState(meaning: MeaningView | null, looking: "house" | "mind"): MeaningState {
  if (looking === "mind") return { kind: "house-only" };
  if (meaning === null) return { kind: "missing" };
  if (meaning.points.length > 0) return { kind: "ready", note: meaning.note };
  if (meaning.note) return { kind: "empty", note: meaning.note, canSwitchOn: /\bis off\b/i.test(meaning.note) };
  return { kind: "none" };
}

/** How to turn Meaning on, said plainly for the person (the switch is theirs, in the mind's Settings). */
export const MEANING_HOW_TO =
  "To turn it on: open this mind's Settings and switch on Meaning (the night's work, meaning_projection). The picture is made at the next night's tick, on this computer, from vectors the mind already has; nothing leaves the machine.";

/** "23 of 31 memories placed by meaning · 4 have no vector yet" under the sky in Meaning mode. */
export function meaningFooter(m: MeaningView, drawn: number): string {
  const parts = [`${groupDigits(drawn)} of ${plural(m.total || drawn, "memory", "memories")} placed by meaning`];
  if (m.unembedded > 0) parts.push(`${groupDigits(m.unembedded)} without a vector`);
  if (m.otherModel > 0) parts.push(`${groupDigits(m.otherModel)} in another model`);
  if (m.overCap > 0) parts.push(`${groupDigits(m.overCap)} left out to bound the work`);
  return parts.join(" · ");
}

/** The words for the arrangement toggle's hint line. */
export function modeHint(mode: "links" | "meaning"): string {
  return mode === "meaning" ? "Memories placed by what they mean. Closer means more alike." : "Entities and their lines, memories orbiting what they are about.";
}

// ── Words under and around the sky ──────────────────────────────────────

export interface FooterCounts { entities: number; memories: number; lines: number; placed: number }

/** The mono line in the corner of the sky: what is drawn, and how to move around. */
export function skyFooter(counts: FooterCounts, mode: "links" | "meaning", meaning: MeaningView | null): string {
  const how = "scroll to zoom, drag to move, double-click a star to fly to it";
  if (mode === "meaning" && meaning) return `${meaningFooter(meaning, counts.placed)} · ${how}`;
  return `${plural(counts.entities, "entity", "entities")} · ${plural(counts.memories, "memory", "memories")} · ${plural(counts.lines, "line", "lines")} · ${how}`;
}

/** What was left out of the picture by the server's caps or the draw budget, one sentence each; none when it is all here. */
export function truncationNotes(sky: SkyView): string[] {
  const notes: string[] = [];
  if (sky.truncated.entities) notes.push(`Drawing the ${groupDigits(sky.entities.length)} entities with the most memories, of ${groupDigits(sky.totals.entities)}.`);
  if (sky.truncated.relations) notes.push(`Some relations are not drawn (at most ${groupDigits(sky.caps.relations)} are served).`);
  if (sky.truncated.memories) notes.push(`Drawing ${groupDigits(sky.memories.items.length)} of ${groupDigits(sky.memories.total)} memories, live ones first and the newest first.`);
  if (sky.truncated.links) notes.push(`Some links between memories are not drawn (at most ${groupDigits(sky.caps.links)} are served).`);
  return notes;
}

/** The themes of the Meaning picture as a list for the panel, largest first. */
export function themeList(m: MeaningView): MeaningCluster[] {
  return m.clusters.slice().sort((a, b) => b.size - a.size || a.id - b.id);
}
