/**
 * The Sky's graph, built from what the server sent: entities as the stars, memories as the points that
 * orbit the entity they are about, the relations between entities and the links the mind confirmed between
 * memories as lines, and (in Meaning mode) where each memory sits on the plane of meaning. Flat arrays, so
 * a sky of about 2,000 entities and 5,000 memories is cheap to simulate, draw and hit-test.
 *
 * Node order: entities first, then the memories of the pages that were read, then (only for Meaning mode)
 * memories the Meaning picture places that those pages did not carry. The simulation moves the first
 * `simCount` nodes. Pure: tests/dashboard-sky.test.ts.
 */

import type { MeaningView, SkyGroup, SkyView } from "./sky";
import { SKY_GROUPS, standsAlone } from "./sky";

export type NodeGroup = SkyGroup | "none";

/** Colour keys, in the order of the typed `group` array: people, places, projects, ideas, self, then "none". */
export const GROUP_ORDER: readonly NodeGroup[] = [...SKY_GROUPS, "none"];
export const groupIndex = (g: NodeGroup): number => GROUP_ORDER.indexOf(g);

/** The flags of a node. */
export const F_ENTITY = 1;
export const F_ALONE = 2;
export const F_UNLINKED = 4;
export const F_UNEMBEDDED = 8;
/** Archived, superseded or closed: drawn faded. */
export const F_FADED = 16;
export const F_PLACED = 32;
/** Known only from the Meaning picture: not in the pages of memories that were read. */
export const F_MEANING_ONLY = 64;

export const EDGE_REL = 0;
export const EDGE_OWN = 1;
export const EDGE_LINK = 2;

/** The plane of meaning is a unit disc; this is how large it is drawn in the sky's own units. */
export const MEANING_SCALE = 600;

export interface GraphNode {
  index: number;
  type: "ent" | "mem";
  /** The entity's id or the memory's id. */
  id: number;
  /** The entity's name, or the memory's first words (empty for a memory known only from Meaning). */
  name: string;
  group: NodeGroup;
  /** For a memory: the entity it is about, as a node index, or -1. */
  entity: number;
  cluster: number;
}

export interface GraphCluster { id: number; label: string; x: number; y: number; size: number }

export interface Graph {
  nodes: GraphNode[];
  flags: Uint8Array;
  group: Uint8Array;
  radius: Float32Array;
  /** Where Meaning puts a placed memory, in the sky's units. */
  mx: Float64Array;
  my: Float64Array;
  entityCount: number;
  simCount: number;
  edgeA: Int32Array;
  edgeB: Int32Array;
  edgeKind: Uint8Array;
  /** Lines at each node: adjStart[i] to adjStart[i + 1] index into adjNode (the other end) and adjEdge (the line). */
  adjStart: Int32Array;
  adjNode: Int32Array;
  adjEdge: Int32Array;
  entityIndex: Map<number, number>;
  memoryIndex: Map<number, number>;
  clusters: GraphCluster[];
  stats: GraphStats;
}

export interface GraphStats {
  entities: number;
  memories: number;
  lines: number;
  alone: number;
  unlinked: number;
  unembedded: number;
  placed: number;
}

export const isEntity = (g: Graph, i: number): boolean => (g.flags[i] & F_ENTITY) !== 0;
export const hasFlag = (g: Graph, i: number, flag: number): boolean => (g.flags[i] & flag) !== 0;

/** An entity's size on screen, in pixels; a memory is always a small point. */
export function entityRadius(lines: number, memories: number): number {
  return 3.2 + Math.sqrt(lines + memories) * 1.5;
}
export const MEMORY_RADIUS = 2;

export function buildGraph(sky: SkyView, meaning: MeaningView | null): Graph {
  const nodes: GraphNode[] = [];
  const flagList: number[] = [];
  const groupList: number[] = [];
  const radiusList: number[] = [];
  const entityIndex = new Map<number, number>();
  const memoryIndex = new Map<number, number>();

  // Who stands alone: the server's own judgement (it knows the whole mind), as the panel says it (sky.ts standsAlone).
  const aloneIds = new Set(sky.check.alone.items.map((e) => e.id));

  const lines = new Map<number, number>();
  for (const r of sky.relations) {
    lines.set(r.from, (lines.get(r.from) ?? 0) + 1);
    lines.set(r.to, (lines.get(r.to) ?? 0) + 1);
  }

  for (const e of sky.entities) {
    if (entityIndex.has(e.id)) continue;
    const index = nodes.length;
    entityIndex.set(e.id, index);
    const deg = lines.get(e.id) ?? 0;
    // One question with the panel (round 2, fix 19; dashboard #5): a star with no drawn line but memories on it is not alone.
    const alone = standsAlone(sky, e, deg, aloneIds);
    nodes.push({ index, type: "ent", id: e.id, name: e.name, group: e.group, entity: -1, cluster: -1 });
    flagList.push(F_ENTITY | (alone ? F_ALONE : 0) | (e.closed ? F_FADED : 0));
    groupList.push(groupIndex(e.group));
    radiusList.push(entityRadius(deg, e.memories));
  }
  const entityCount = nodes.length;

  const point = new Map(meaning ? meaning.points.filter((p) => Number.isFinite(p.x * MEANING_SCALE) && Number.isFinite(p.y * MEANING_SCALE)).map((p) => [p.id, p]) : []);
  const mxList: number[] = new Array(entityCount).fill(0);
  const myList: number[] = new Array(entityCount).fill(0);

  const addMemory = (id: number, name: string, entityNode: number, flags: number, group: NodeGroup): number => {
    const index = nodes.length;
    memoryIndex.set(id, index);
    // A coordinate that overflows when scaled is no place at all: the memory is simply not placed.
    const found = point.get(id);
    const p = found && Number.isFinite(found.x * MEANING_SCALE) && Number.isFinite(found.y * MEANING_SCALE) ? found : undefined;
    nodes.push({ index, type: "mem", id, name, group, entity: entityNode, cluster: p ? p.cluster : -1 });
    flagList.push(flags | (p ? F_PLACED : 0));
    groupList.push(groupIndex(group));
    radiusList.push(MEMORY_RADIUS);
    mxList.push(p ? p.x * MEANING_SCALE : 0);
    myList.push(p ? p.y * MEANING_SCALE : 0);
    return index;
  };

  for (const m of sky.memories.items) {
    if (memoryIndex.has(m.id)) continue;
    const entityNode = entityIndex.get(m.entity_id) ?? -1;
    const live = !m.archived && !m.superseded;
    const group: NodeGroup = entityNode >= 0 ? nodes[entityNode].group : "none";
    const flags = (live && m.links === 0 ? F_UNLINKED : 0) | (!m.embedded ? F_UNEMBEDDED : 0) | (live ? 0 : F_FADED);
    addMemory(m.id, m.label, entityNode, flags, group);
  }
  const simCount = nodes.length;

  // Memories the picture of meaning places that the pages of memories did not carry: Meaning mode draws them, Links mode does not.
  if (meaning) {
    for (const p of meaning.points) {
      if (memoryIndex.has(p.id) || !point.has(p.id)) continue;
      addMemory(p.id, "", -1, F_MEANING_ONLY, "none");
    }
  }
  const count = nodes.length;

  // The lines.
  const ea: number[] = [];
  const eb: number[] = [];
  const ek: number[] = [];
  for (const r of sky.relations) {
    const a = entityIndex.get(r.from);
    const b = entityIndex.get(r.to);
    if (a === undefined || b === undefined || a === b) continue;
    ea.push(a); eb.push(b); ek.push(EDGE_REL);
  }
  for (let i = entityCount; i < simCount; i += 1) {
    const owner = nodes[i].entity;
    if (owner >= 0) { ea.push(owner); eb.push(i); ek.push(EDGE_OWN); }
  }
  for (const l of sky.links) {
    const a = memoryIndex.get(l.from);
    const b = memoryIndex.get(l.to);
    if (a === undefined || b === undefined || a === b) continue;
    ea.push(a); eb.push(b); ek.push(EDGE_LINK);
  }
  const edgeA = Int32Array.from(ea);
  const edgeB = Int32Array.from(eb);
  const edgeKind = Uint8Array.from(ek);

  // Adjacency, flat: how many lines at each node, then where each node's lines start.
  const adjStart = new Int32Array(count + 1);
  for (let e = 0; e < edgeA.length; e += 1) { adjStart[edgeA[e] + 1] += 1; adjStart[edgeB[e] + 1] += 1; }
  for (let i = 0; i < count; i += 1) adjStart[i + 1] += adjStart[i];
  const fill = adjStart.slice(0, count);
  const adjNode = new Int32Array(edgeA.length * 2);
  const adjEdge = new Int32Array(edgeA.length * 2);
  for (let e = 0; e < edgeA.length; e += 1) {
    const a = edgeA[e], b = edgeB[e];
    adjNode[fill[a]] = b; adjEdge[fill[a]] = e; fill[a] += 1;
    adjNode[fill[b]] = a; adjEdge[fill[b]] = e; fill[b] += 1;
  }

  const flags = Uint8Array.from(flagList);
  // A memory about a star that stands alone is alone with it: the simulation sends them out together.
  for (let i = entityCount; i < simCount; i += 1) {
    const owner = nodes[i].entity;
    if (owner >= 0 && (flags[owner] & F_ALONE) !== 0) flags[i] |= F_ALONE;
  }

  let alone = 0, unlinked = 0, unembedded = 0, placed = 0;
  for (let i = 0; i < count; i += 1) {
    const f = flags[i];
    if (i < entityCount && (f & F_ALONE) !== 0) alone += 1;
    if ((f & F_UNLINKED) !== 0) unlinked += 1;
    if ((f & F_UNEMBEDDED) !== 0) unembedded += 1;
    if ((f & F_PLACED) !== 0) placed += 1;
  }

  const clusters: GraphCluster[] = (meaning?.clusters ?? []).filter((c) => Number.isFinite(c.x * MEANING_SCALE) && Number.isFinite(c.y * MEANING_SCALE)).map((c) => ({ id: c.id, label: c.label, x: c.x * MEANING_SCALE, y: c.y * MEANING_SCALE, size: c.size }));

  return {
    nodes,
    flags,
    group: Uint8Array.from(groupList),
    radius: Float32Array.from(radiusList),
    mx: Float64Array.from(mxList),
    my: Float64Array.from(myList),
    entityCount,
    simCount,
    edgeA,
    edgeB,
    edgeKind,
    adjStart,
    adjNode,
    adjEdge,
    entityIndex,
    memoryIndex,
    clusters,
    stats: { entities: entityCount, memories: simCount - entityCount, lines: edgeA.length, alone, unlinked, unembedded, placed },
  };
}

/** The nodes at the ends of the lines at `i`, and `i` itself: what lights up when `i` is hovered or selected. */
export function neighbourhood(g: Graph, i: number): Set<number> {
  const set = new Set<number>([i]);
  for (let k = g.adjStart[i]; k < g.adjStart[i + 1]; k += 1) set.add(g.adjNode[k]);
  return set;
}

/** What the canvas says to a screen reader (the lists beside it name the stars). */
export function canvasLabel(g: Graph, mode: "links" | "meaning", name: string, ownerSky: string): string {
  if (mode === "meaning") {
    return `${ownerSky.charAt(0).toUpperCase() + ownerSky.slice(1)}, arranged by meaning: ${g.stats.placed} memories in ${g.clusters.length} themes. The list beside it names the themes.`;
  }
  const s = g.stats;
  return `${name}'s sky: ${s.entities} entities and ${s.memories} memories, ${s.lines} lines. ${s.alone} entities standing alone, ${s.unlinked} memories with no links, ${s.unembedded} not embedded. The lists beside it name them.`;
}

/** Which node a selection is, if it is in the graph. */
export function indexOfSelection(g: Graph, sel: { type: "ent" | "mem"; id: number } | null): number {
  if (!sel) return -1;
  const found = sel.type === "ent" ? g.entityIndex.get(sel.id) : g.memoryIndex.get(sel.id);
  return found ?? -1;
}

/** Whether node `i` is drawn in this mode: Meaning mode shows only placed memories; Links mode shows every node the pages carried. */
export function isShown(g: Graph, i: number, mode: "links" | "meaning"): boolean {
  const f = g.flags[i];
  return mode === "meaning" ? (f & F_ENTITY) === 0 && (f & F_PLACED) !== 0 : (f & F_MEANING_ONLY) === 0;
}
