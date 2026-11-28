/**
 * What the Sky's rendering decides, as numbers: how old each star is, how far out of focus it should be (a
 * recent memory sharp, an old one soft; whatever is looked at pulled sharp with what it touches), how a soft
 * point is drawn, and where a name may stand on the chart without sitting on another. Pure, no DOM and no React:
 * tests/dashboard-sky.test.ts holds it. The pixels are drawn by views/skyEngine.ts.
 *
 * A point's blur runs from 0 (sharp) to 1 (lost in the mist). The picture is "focus, not glow": nothing shines
 * in colour; a point is either a crisp dot or a soft disc, and looking at one pulls it and its neighbours sharp
 * over about a third of a second while the rest drifts back.
 */

import type { SkyView } from "./sky";
import type { Graph } from "./skyGraph";

const DAY_MS = 86_400_000;

/** A memory this old (or older) is as far back as the sky goes, when the mind's own oldest is not older. */
export const MIN_HORIZON_DAYS = 14;
/** A year is the farthest the mist reaches: nothing is softer for being older than that. */
export const MAX_HORIZON_DAYS = 365;
/** With "depth by age" off, every point sits at one gentle depth. */
export const FLAT_DEPTH = 0.15;
/** A star about which nothing is known (no memory of it was drawn) sits part-way back. */
export const UNKNOWN_DEPTH = 0.3;

/** Below this a point is drawn as a crisp dot; at or above it, as a soft disc. */
export const SHARP_BELOW = 0.12;
/** Each frame a point covers this much of the distance to its target: about a third of a second at 60 frames a second. */
export const FOCUS_EASE = 0.16;
/** A point closer than this to its target has arrived. */
export const FOCUS_DONE = 0.01;
/** Soft discs drawn in one frame, at most; the rest are drawn as plain dim dots. */
export const MAX_BOKEH = 1400;

// ── Age ─────────────────────────────────────────────────────────────────

/** Whole days since `addedAt`, or -1 when there is no time to count from. A time ahead of now is today. */
export function ageInDays(addedAt: string | null | undefined, nowMs: number): number {
  if (!addedAt) return -1;
  const t = Date.parse(addedAt);
  if (!Number.isFinite(t)) return -1;
  return Math.max(0, Math.floor((nowMs - t) / DAY_MS));
}

/**
 * The age in days of every node: a memory's from the time it was added, an entity's from its newest memory in
 * the pages that were drawn. -1 where it is not known (an entity none of whose memories were drawn, a memory
 * known only to Meaning).
 */
export function nodeAges(g: Graph, sky: SkyView, nowMs: number): Float32Array {
  const ages = new Float32Array(g.nodes.length).fill(-1);
  for (const m of sky.memories.items) {
    const i = g.memoryIndex.get(m.id);
    if (i === undefined) continue;
    const age = ageInDays(m.added_at, nowMs);
    ages[i] = age;
    const owner = g.nodes[i].entity;
    if (owner >= 0 && age >= 0 && (ages[owner] < 0 || age < ages[owner])) ages[owner] = age;
  }
  return ages;
}

/** How far back the sky goes: the oldest age drawn, held between a fortnight and a year. */
export function ageHorizon(ages: ArrayLike<number>): number {
  let oldest = 0;
  for (let i = 0; i < ages.length; i += 1) if (ages[i] > oldest) oldest = ages[i];
  return Math.min(MAX_HORIZON_DAYS, Math.max(MIN_HORIZON_DAYS, oldest));
}

/** How deep a point sits, 0 (near) to 1 (far): its age over the horizon, or one gentle depth when "depth by age" is off. */
export function depthOfAge(age: number, horizon: number, byAge: boolean): number {
  if (!byAge) return FLAT_DEPTH;
  if (age < 0) return UNKNOWN_DEPTH;
  return Math.min(1, age / Math.max(1, horizon));
}

/** "today", "1 day old", "12 days old"; nothing when the age is not known. */
export function ageWords(age: number): string {
  if (!(age >= 0)) return "";
  if (age === 0) return "today";
  return `${age} ${age === 1 ? "day" : "days"} old`;
}

// ── Focus ───────────────────────────────────────────────────────────────

export interface BlurInput {
  /** The point's depth from depthOfAge. */
  depth: number;
  isEntity: boolean;
  meaning: boolean;
  /** Chart is crisp: nothing is soft. */
  chart: boolean;
  /** Something is in focus (hovered or selected). */
  focusing: boolean;
  /** This point is the one in focus, or touches it. */
  lit: boolean;
}

/** How out of focus a point should come to be (0 sharp, 1 lost in the mist). */
export function blurTarget(i: BlurInput): number {
  if (i.chart) return 0;
  if (i.focusing) return i.lit ? 0 : 0.55 + 0.45 * i.depth;
  if (i.meaning) return 0.05 + i.depth * 0.55;
  return i.isEntity ? i.depth * 0.45 : 0.1 + i.depth * 0.8;
}

/** One frame of the focus pull: where a point's blur goes next. It has arrived when this equals the target. */
export function easeBlur(current: number, target: number): number {
  const d = target - current;
  return Math.abs(d) <= FOCUS_DONE ? target : current + d * FOCUS_EASE;
}

/** The radius, in pixels, a soft disc is spread over: a point of radius `r` at blur `b`. */
export const bokehRadius = (r: number, b: number): number => r * (1 + b * 3.2);

/** How strong a soft disc is: fainter and flatter the softer it is; a faded (archived or superseded) point is half as strong. */
export function bokehAlpha(b: number, isEntity: boolean, faded: boolean): number {
  const base = (isEntity ? 0.95 : 0.9) * (1 - b * 0.6) / (1 + b * 0.8);
  return faded ? base * 0.5 : base;
}

/** How strongly a name is written: clear when sharp, nearly gone when lost in the mist (never quite gone). */
export function nameAlpha(b: number, chart: boolean): number {
  return chart ? 0.85 : Math.max(0.12, 0.9 * (1 - b * 1.1));
}

// ── Names, placed like a star chart ─────────────────────────────────────

export interface NameCandidate {
  index: number;
  /** Where the star is, on screen. */
  x: number;
  y: number;
  /** The width of the name as it will be written. */
  width: number;
  /** The one in focus is always written, whatever it sits on. */
  must: boolean;
  /** Clearest first: lower is placed earlier. */
  order: number;
}

/** The box a name takes to the right of its star: x from 8 to 12 beyond the name's width, y from 11 above to 6 below. */
export function nameBox(x: number, y: number, width: number): [number, number, number, number] {
  return [x + 8, y - 11, x + 12 + width, y + 6];
}

/**
 * Which names are written: in order (the one in focus first, then the clearest), each only if its box does not
 * touch one already placed, up to `cap`. A name that would sit on another waits for a closer zoom.
 */
export function placeNames(cands: readonly NameCandidate[], cap: number): number[] {
  const sorted = [...cands].sort((a, b) => (a.must === b.must ? a.order - b.order : a.must ? -1 : 1));
  const boxes: Array<[number, number, number, number]> = [];
  const out: number[] = [];
  for (const c of sorted) {
    if (out.length >= cap) break;
    const box = nameBox(c.x, c.y, c.width);
    let clash = false;
    for (const o of boxes) {
      if (box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]) { clash = true; break; }
    }
    if (clash && !c.must) continue;
    boxes.push(box);
    out.push(c.index);
  }
  return out;
}

// ── The mist behind a theme in Meaning ──────────────────────────────────

/** How far the mist behind a theme reaches, in the sky's own units: wider for a theme with more in it, never huge. */
export function themeMistRadius(size: number): number {
  return Math.min(220, 70 + Math.sqrt(Math.max(0, size)) * 9);
}
