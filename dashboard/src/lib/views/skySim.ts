/**
 * The Sky's force layout, with no canvas in it. The physics are the approved prototype's: stars push each
 * other apart (entities harder than memories, and only within 300 units), relations hold stars at about 130,
 * a memory is held close to its entity, a link between two memories is a loose thread, everything is drawn
 * gently to the middle, and a star that stands alone (with its memories) drifts out to a ring at the edge.
 * Two changes make it hold at about 2,000 entities and 5,000 memories: the push is found with a grid of
 * cells rather than by comparing every pair (so a tick costs about what the stars within reach cost), and
 * a spring's pull is shared by weight (a hub with 400 memories is heavy, so it is not flung about by 400
 * springs). The motion is a settle: the heat falls from 1 to 0.02 over 500 ticks and the layout then holds
 * still until it is warmed again (when Meaning mode is left). Deterministic: the same sky always settles
 * the same way. Pure (tests/dashboard-sky.test.ts).
 */

import { F_ALONE, F_ENTITY, F_MEANING_ONLY, F_PLACED, EDGE_LINK, EDGE_OWN, EDGE_REL, type Graph } from "./skyGraph";

/** Ticks until the layout has settled. */
export const SETTLE_TICKS = 500;
export const ALPHA_MIN = 0.02;
/** How far a push is felt: between entities, and from a memory. (The prototype felt every push to 300.) */
const ENTITY_REACH = 300;
const MEMORY_REACH = 120;
const DAMPING = 0.82;
const MAX_SPEED = 60;
const GRAVITY = 0.0016;

/** The heat at tick `n`: 1, falling to 0.02 by tick `total` (500 unless the sky is large). */
export const alphaAt = (tick: number, total: number = SETTLE_TICKS): number => Math.max(ALPHA_MIN, 1 - tick / total);

/** A large sky cools faster: 500 ticks to 1,500 stars, fewer beyond (never under 220), so the wait is a few seconds, not a minute. */
export function settleTicksFor(nodes: number): number {
  return Math.round(Math.min(SETTLE_TICKS, Math.max(220, SETTLE_TICKS * Math.sqrt(1500 / Math.max(1, nodes)))));
}

const REST = [130, 26, 90];
const STIFF = [0.012, 0.06, 0.004];

/** A small deterministic stream of numbers in [0, 1), so a sky always starts the same way. */
export function stream(seed: number): () => number {
  let s = (seed >>> 0) % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** Where stars were when the sky was last drawn, by id, so a sky read again (more memories) keeps what is already laid out. */
export interface SimSeeds {
  entities: Map<number, [number, number]>;
  memories: Map<number, [number, number]>;
}

export class SkySim {
  readonly graph: Graph;
  readonly x: Float64Array;
  readonly y: Float64Array;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  /** How much of a spring's pull a node feels: 1 for a light node, less for a hub. */
  private readonly give: Float64Array;
  private readonly next: Int32Array;
  private readonly entity: Uint8Array;
  /** The ring (radius) that stars standing alone are drawn out to. */
  ringRadius = 520;
  tick = 0;
  /** How many stars were placed where they already were (see SimSeeds). */
  private seeded = 0;
  /** The tick at which the layout is at rest. */
  readonly settleTicks: number;

  constructor(graph: Graph, seeds?: SimSeeds) {
    this.graph = graph;
    const n = graph.nodes.length;
    this.settleTicks = settleTicksFor(graph.simCount);
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.give = new Float64Array(n).fill(1);
    this.next = new Int32Array(graph.simCount);
    this.entity = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) {
      this.entity[i] = (graph.flags[i] & F_ENTITY) !== 0 ? 1 : 0;
      const lines = graph.adjStart[i + 1] - graph.adjStart[i];
      this.give[i] = 1 / Math.max(1, lines / 2);
    }
    this.place(seeds);
    this.updateRing();
    // Seeded, the layout is already mostly settled: only what is new needs to find its place, so it starts part-way cool.
    if (seeds && this.seeded > 0) this.tick = Math.floor(this.settleTicks * 0.7);
  }

  /** Stars start on a spiral, the biggest nearest the middle; stars standing alone start out at the ring; a memory starts beside its entity. */
  private place(seeds?: SimSeeds): void {
    const g = this.graph;
    const rnd = stream(g.nodes.length * 7 + 11);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const spread = 34;
    let k = 0;
    const seedOf = (i: number): [number, number] | undefined => {
      const node = g.nodes[i];
      const at = node.type === "ent" ? seeds?.entities.get(node.id) : seeds?.memories.get(node.id);
      return at && Number.isFinite(at[0]) && Number.isFinite(at[1]) ? at : undefined;
    };
    for (let i = 0; i < g.entityCount; i += 1) {
      if ((g.flags[i] & F_ALONE) !== 0) continue;
      const r = spread * Math.sqrt(k + 1);
      const jx = (rnd() - 0.5) * 6, jy = (rnd() - 0.5) * 6;
      const at = seedOf(i);
      this.x[i] = at ? at[0] : Math.cos(k * golden) * r + jx;
      this.y[i] = at ? at[1] : Math.sin(k * golden) * r + jy;
      if (at) this.seeded += 1;
      k += 1;
    }
    const aloneCount = Math.max(1, g.stats.alone);
    this.ringRadius = Math.max(520, spread * Math.sqrt(k + 1) * 1.25 + 60);
    let a = 0;
    for (let i = 0; i < g.entityCount; i += 1) {
      if ((g.flags[i] & F_ALONE) === 0) continue;
      const angle = (a / aloneCount) * Math.PI * 2 + rnd() * 0.3;
      const at = seedOf(i);
      this.x[i] = at ? at[0] : Math.cos(angle) * this.ringRadius;
      this.y[i] = at ? at[1] : Math.sin(angle) * this.ringRadius;
      if (at) this.seeded += 1;
      a += 1;
    }
    for (let i = g.entityCount; i < g.simCount; i += 1) {
      const owner = g.nodes[i].entity;
      const ox = owner >= 0 ? this.x[owner] : (rnd() - 0.5) * this.ringRadius;
      const oy = owner >= 0 ? this.y[owner] : (rnd() - 0.5) * this.ringRadius;
      const at = seedOf(i);
      this.x[i] = at ? at[0] : ox + (rnd() - 0.5) * 60;
      this.y[i] = at ? at[1] : oy + (rnd() - 0.5) * 60;
      if (at) this.seeded += 1;
    }
    // Memories known only from Meaning are not simulated: they begin where Meaning puts them.
    for (let i = g.simCount; i < g.nodes.length; i += 1) {
      this.x[i] = g.mx[i];
      this.y[i] = g.my[i];
    }
  }

  get alpha(): number {
    return alphaAt(this.tick, this.settleTicks);
  }

  get settled(): boolean {
    return this.tick >= this.settleTicks;
  }

  /** Warm the layout again (leaving Meaning mode, or a changed sky): it settles from tick `from`. */
  reheat(from = 150): void {
    this.tick = Math.min(this.tick, from);
    this.vx.fill(0);
    this.vy.fill(0);
  }

  /** Run to rest without drawing: for a person who asked for less motion. Stops at `maxTicks` or when `deadline()` says time is up. */
  settle(maxTicks = this.settleTicks, deadline?: () => boolean): void {
    // Never past rest: a step at rest does nothing, so asking for more than rest must not wait for it.
    const stop = Math.min(Number.isFinite(maxTicks) ? maxTicks : this.settleTicks, this.settleTicks);
    while (this.tick < stop && !(deadline && deadline())) this.step();
  }

  /** Where every drawn star is now, by id, for the next sky to start from. */
  snapshot(): SimSeeds {
    const entities = new Map<number, [number, number]>();
    const memories = new Map<number, [number, number]>();
    const g = this.graph;
    for (let i = 0; i < g.simCount; i += 1) {
      const node = g.nodes[i];
      (node.type === "ent" ? entities : memories).set(node.id, [this.x[i], this.y[i]]);
    }
    return { entities, memories };
  }

  /** One tick of the layout. */
  step(): void {
    if (this.settled) return;
    const g = this.graph;
    const n = g.simCount;
    const { x, y, vx, vy } = this;
    const alpha = this.alpha;

    this.repel();

    // Springs, shared by weight.
    const { edgeA, edgeB, edgeKind } = g;
    for (let e = 0; e < edgeA.length; e += 1) {
      const a = edgeA[e], b = edgeB[e];
      if (b >= n || a >= n) continue;
      const kind = edgeKind[e];
      const ex = x[b] - x[a], ey = y[b] - y[a];
      const el = Math.sqrt(ex * ex + ey * ey) || 1;
      const s = (el - REST[kind]) * STIFF[kind];
      const fx = (ex / el) * s, fy = (ey / el) * s;
      vx[a] += fx * this.give[a]; vy[a] += fy * this.give[a];
      vx[b] -= fx * this.give[b]; vy[b] -= fy * this.give[b];
    }

    const ring = this.ringRadius;
    const flags = g.flags;
    for (let i = 0; i < n; i += 1) {
      const lone = (flags[i] & F_ALONE) !== 0;
      if (!lone) {
        vx[i] -= x[i] * GRAVITY;
        vy[i] -= y[i] * GRAVITY;
      } else if (this.entity[i] === 1) {
        // Out to the edge, where the dashed ring will mark it.
        const r = Math.sqrt(x[i] * x[i] + y[i] * y[i]) || 1;
        const pull = Math.max(-40, Math.min(40, (ring - r) * 0.01));
        vx[i] += (x[i] / r) * pull;
        vy[i] += (y[i] / r) * pull;
      }
      vx[i] *= DAMPING;
      vy[i] *= DAMPING;
      const sp = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
      if (sp > MAX_SPEED) { vx[i] = (vx[i] / sp) * MAX_SPEED; vy[i] = (vy[i] / sp) * MAX_SPEED; }
      x[i] += vx[i] * alpha;
      y[i] += vy[i] * alpha;
      if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) { x[i] = 0; y[i] = 0; vx[i] = 0; vy[i] = 0; }
    }

    this.tick += 1;
    if (this.tick % 20 === 0) this.updateRing();
  }

  /** The ring sits a little beyond the main body of stars: 1.2 times the radius that holds 95 in 100 of those not alone. */
  private updateRing(): void {
    const g = this.graph;
    const radii: number[] = [];
    for (let i = 0; i < g.simCount; i += 1) {
      if ((g.flags[i] & F_ALONE) !== 0) continue;
      radii.push(Math.hypot(this.x[i], this.y[i]));
    }
    if (radii.length === 0) { this.ringRadius = 520; return; }
    radii.sort((a, b) => a - b);
    const p95 = radii[Math.min(radii.length - 1, Math.floor(radii.length * 0.95))];
    // Move toward the new radius rather than jump to it.
    const want = Math.max(520, p95 * 1.2 + 60);
    this.ringRadius += (want - this.ringRadius) * 0.5;
  }

  /**
   * Every pair within reach pushes apart: entities against entities at 2600 / d² within 300, anything with a
   * memory at 520 / d² within 120 (a memory's push is felt only close by). Each is found with a grid of
   * cells as wide as the reach, so a tick costs about the pairs that are really near.
   */
  private repel(): void {
    const g = this.graph;
    const { x, y, next } = this;
    const key = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);

    // Entities among themselves.
    const ents = new Map<number, number>();
    for (let i = 0; i < g.entityCount; i += 1) {
      const k = key(Math.floor(x[i] / ENTITY_REACH), Math.floor(y[i] / ENTITY_REACH));
      next[i] = ents.get(k) ?? -1;
      ents.set(k, i);
    }
    this.pairs(ents, 2600, ENTITY_REACH * ENTITY_REACH);

    // Memories among themselves, and against the entities near them.
    const mems = new Map<number, number>();
    for (let i = g.entityCount; i < g.simCount; i += 1) {
      const k = key(Math.floor(x[i] / MEMORY_REACH), Math.floor(y[i] / MEMORY_REACH));
      next[i] = mems.get(k) ?? -1;
      mems.set(k, i);
    }
    this.pairs(mems, 520, MEMORY_REACH * MEMORY_REACH);
    const reach2 = MEMORY_REACH * MEMORY_REACH;
    for (let e = 0; e < g.entityCount; e += 1) {
      const cx = Math.floor(x[e] / MEMORY_REACH), cy = Math.floor(y[e] / MEMORY_REACH);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          for (let m = mems.get(key(cx + dx, cy + dy)) ?? -1; m !== -1; m = next[m]) this.push(e, m, 520, reach2);
        }
      }
    }
  }

  /** One pair: pushed apart along the line between them, by strength / d². */
  private push(a: number, b: number, strength: number, reach2: number): void {
    const { x, y, vx, vy } = this;
    let dx = x[a] - x[b], dy = y[a] - y[b];
    let d2 = dx * dx + dy * dy;
    if (d2 > reach2) return;
    if (d2 < 1e-6) { dx = ((a * 2654435761) % 1000) / 1000 - 0.5 || 0.1; dy = ((b * 40503) % 1000) / 1000 - 0.5 || 0.1; d2 = dx * dx + dy * dy; }
    if (d2 < 16) d2 = 16;
    const f = strength / (d2 * Math.sqrt(d2));
    const fx = dx * f, fy = dy * f;
    vx[a] += fx; vy[a] += fy;
    vx[b] -= fx; vy[b] -= fy;
  }

  /** Each pair of nodes in one cell, or in neighbouring cells, once. */
  private pairs(head: Map<number, number>, strength: number, reach2: number): void {
    const next = this.next;
    for (const [k, first] of head) {
      const cx = Math.floor(k / 65536) - 32768;
      const cy = (k % 65536) - 32768;
      const right = head.get((cx + 1 + 32768) * 65536 + (cy + 32768)) ?? -1;
      const below = head.get((cx + 32768) * 65536 + (cy + 1 + 32768)) ?? -1;
      const belowLeft = head.get((cx - 1 + 32768) * 65536 + (cy + 1 + 32768)) ?? -1;
      const belowRight = head.get((cx + 1 + 32768) * 65536 + (cy + 1 + 32768)) ?? -1;
      for (let a = first; a !== -1; a = next[a]) {
        for (let b = next[a]; b !== -1; b = next[b]) this.push(a, b, strength, reach2);
        for (let b = right; b !== -1; b = next[b]) this.push(a, b, strength, reach2);
        for (let b = below; b !== -1; b = next[b]) this.push(a, b, strength, reach2);
        for (let b = belowLeft; b !== -1; b = next[b]) this.push(a, b, strength, reach2);
        for (let b = belowRight; b !== -1; b = next[b]) this.push(a, b, strength, reach2);
      }
    }
  }

  /**
   * Meaning mode: placed memories glide to where Meaning puts them (a fraction `k` of the way); entities and
   * memories that are not placed stay where they are, hidden. Returns how far the farthest placed memory
   * still has to go.
   */
  glide(k = 0.08): number {
    const g = this.graph;
    let far = 0;
    for (let i = g.entityCount; i < g.nodes.length; i += 1) {
      if ((g.flags[i] & F_PLACED) === 0) continue;
      const dx = g.mx[i] - this.x[i];
      const dy = g.my[i] - this.y[i];
      this.x[i] += dx * k;
      this.y[i] += dy * k;
      const d = Math.abs(dx) + Math.abs(dy);
      if (d > far) far = d;
    }
    return far * (1 - k);
  }

  /** Put every placed memory where Meaning puts it, at once. */
  snapToMeaning(): void {
    const g = this.graph;
    for (let i = g.entityCount; i < g.nodes.length; i += 1) {
      if ((g.flags[i] & F_PLACED) === 0) continue;
      this.x[i] = g.mx[i];
      this.y[i] = g.my[i];
    }
  }

  /** After Meaning mode, a memory only Meaning knows is not simulated; park it at its meaning place so it is ready for the next time. */
  parkMeaningOnly(): void {
    const g = this.graph;
    for (let i = g.simCount; i < g.nodes.length; i += 1) {
      if ((g.flags[i] & F_MEANING_ONLY) === 0) continue;
      this.x[i] = g.mx[i];
      this.y[i] = g.my[i];
    }
  }
}

/** The spring constants, for a test that wants to know what "rest" means for each kind of line. */
export const SPRINGS = { rel: { kind: EDGE_REL, rest: REST[EDGE_REL] }, own: { kind: EDGE_OWN, rest: REST[EDGE_OWN] }, link: { kind: EDGE_LINK, rest: REST[EDGE_LINK] } } as const;
