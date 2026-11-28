/**
 * The camera and the geometry of the Sky, with no canvas in it: how the picture is fitted to the box, how
 * a wheel zooms at the cursor (the point under it stays put), how double-click flies to a star, what is
 * worth drawing at this zoom (level of detail), which stars are on screen, which one the pointer is on, and
 * which labels are kept when they would pile up. Pure and deterministic (tests/dashboard-sky.test.ts).
 *
 * The camera is two layers, as in the approved prototype: `view` is the fit (it eases toward the box as the
 * layout settles), and `z`, `tx`, `ty` are the person's own zoom and pan on top of it. A star's place on
 * screen is x * (view.s * z) + (view.ox * z + tx).
 */

export interface Transform { s: number; ox: number; oy: number }

export interface Camera {
  /** The fit: scale and offset that put the whole picture in the box. */
  view: Transform;
  /** The person's zoom on top of the fit; 1 is the fit itself. */
  z: number;
  tx: number;
  ty: number;
}

export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }

export const Z_MIN = 0.4;
export const Z_MAX = 8;
/** Names of entities are drawn from this zoom on (the big ones, the lone ones and the lit ones always). */
export const LABEL_ZOOM = 1.6;
/** Memory numbers are drawn from this zoom on. */
export const ID_ZOOM = 3.5;
/** A step of the + and − buttons and keys. */
export const ZOOM_STEP = 1.4;
/** At most this many lines carry a travelling pulse when a star is lit: a hub with hundreds of lines is not a fireworks display. */
export const MAX_PULSES = 80;
/** At most this many entity names, and this many memory numbers, are drawn in one frame. */
export const MAX_LABELS = 260;
/** Seen whole (not zoomed in), a sky names only this many: the biggest, the lone ones and the lit ones. */
export const MAX_LABELS_FIT = 45;
export const MAX_IDS = 400;
/** An entity's name is cut to this many characters on the canvas (the panel has all of it). */
export const MAX_NAME_CHARS = 28;

/** A name cut to `max` characters with an ellipsis, counting what a person sees (a character made of two code units is one). */
export function clipName(name: string, max: number): string {
  const chars = Array.from(name);
  return chars.length <= max ? name : `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…`;
}

/** How far from a star the pointer may be and still be on it, in pixels. */
export const HIT_RADIUS = 14;

export const clampZoom = (z: number): number => Math.min(Z_MAX, Math.max(Z_MIN, z));

/** What is worth drawing at this zoom. */
export function lod(z: number): { labels: boolean; ids: boolean } {
  return { labels: z > LABEL_ZOOM, ids: z > ID_ZOOM };
}

export function newCamera(): Camera {
  return { view: { s: 1, ox: 0, oy: 0 }, z: 1, tx: 0, ty: 0 };
}

/** Where the picture is drawn: the fit and the person's zoom and pan, as one scale and offset. */
export function composeView(cam: Camera): Transform {
  return { s: cam.view.s * cam.z, ox: cam.view.ox * cam.z + cam.tx, oy: cam.view.oy * cam.z + cam.ty };
}

/** The bounding box of the points `include` accepts (all, when omitted). Null for none. */
export function boundsOf(xs: ArrayLike<number>, ys: ArrayLike<number>, count: number, include?: (i: number) => boolean): Bounds | null {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    if (include && !include(i)) continue;
    const x = xs[i], y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return minX === Infinity ? null : { minX, maxX, minY, maxY };
}

/** The least width or height the fit will magnify: a single star (or a few on one line) is centred and shown at a sensible size, not blown up to fill the box. */
export const MIN_FIT_SPAN = 200;

/**
 * The scale and offset that fit `b` in a box of w by h with `pad` pixels to spare, centred. Nothing at all
 * fits at scale 1 in the middle; a very small picture is treated as MIN_FIT_SPAN units across, so one star
 * is centred at a modest zoom rather than magnified without end.
 */
export function fitTransform(b: Bounds | null, w: number, h: number, pad = 60): Transform {
  if (!b || w <= 0 || h <= 0) return { s: 1, ox: w / 2, oy: h / 2 };
  const spanX = Math.max(MIN_FIT_SPAN, b.maxX - b.minX);
  const spanY = Math.max(MIN_FIT_SPAN, b.maxY - b.minY);
  const s = Math.max(0.0001, Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY));
  return { s, ox: w / 2 - ((b.minX + b.maxX) / 2) * s, oy: h / 2 - ((b.minY + b.maxY) / 2) * s };
}

// ── Fitting a picture that has words in it ─────────────────────────────

/** The size, in pixels, a theme's name is drawn at in the Meaning picture (it does not grow with the zoom or the fit). */
export const CLUSTER_LABEL_PX = 30;
/** Room kept around a theme's name when the picture is fitted, in pixels, on top of the fit's own padding. */
export const LABEL_MARGIN = 12;

/**
 * A theme's name as the fit sees it: where it is anchored in the sky's own units, and how far the drawn text reaches
 * from that point in *pixels* (a name is drawn at a fixed size, so its reach in the sky's units depends on the scale the
 * fit settles on). `halfWidth` is to each side (the name is centred on its anchor), `up` above the baseline and `down` below it.
 */
export interface LabelExtent { x: number; y: number; halfWidth: number; up: number; down: number }

/** A name's extent from what the canvas measured. A browser that does not report the height of the ink is given the usual proportions of the face. */
export function labelExtent(x: number, y: number, width: number, ascent: number | undefined, descent: number | undefined, px = CLUSTER_LABEL_PX): LabelExtent {
  const up = typeof ascent === "number" && Number.isFinite(ascent) && ascent > 0 ? ascent : px * 0.8;
  const down = typeof descent === "number" && Number.isFinite(descent) && descent >= 0 ? descent : px * 0.25;
  return { x, y, halfWidth: Math.max(0, Number.isFinite(width) ? width : 0) / 2, up, down };
}

interface Reach { v: number; before: number; after: number }

/** How much room the items need along one axis at scale `s`: from the leftmost edge to the rightmost, in pixels. */
function spanAt(items: readonly Reach[], s: number): { from: number; to: number } {
  let from = Infinity, to = -Infinity;
  for (const it of items) {
    from = Math.min(from, it.v * s - it.before);
    to = Math.max(to, it.v * s + it.after);
  }
  return { from, to };
}

/** The largest scale up to `cap` at which the items fit in `avail` pixels (a quarter of the cap at the least, so a narrow box shrinks the picture and does not erase it). */
function scaleToFit(items: readonly Reach[], avail: number, cap: number): number {
  const fits = (s: number): boolean => {
    const { from, to } = spanAt(items, s);
    return to - from <= avail;
  };
  if (fits(cap)) return cap;
  let lo = cap * 0.25, hi = cap;
  if (!fits(lo)) return lo;
  // The room needed is a convex function of the scale, so what fits is one stretch of scales and this finds its far end.
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

/**
 * Like `fitTransform`, for a picture that also has words in it: the points in `b`, and names drawn at a fixed pixel size
 * beside them. The scale is the largest at which the points *and* every name (with LABEL_MARGIN to spare) sit inside the box
 * less `pad`; the whole, names included, is centred. With no names it is exactly `fitTransform`. A name wider than the box
 * is more than a fit can save, so the picture is not shrunk past a quarter of its fit on its account.
 */
export function fitWithLabels(b: Bounds | null, labels: readonly LabelExtent[], w: number, h: number, pad = 60): Transform {
  const base = fitTransform(b, w, h, pad);
  const named = labels.filter((l) => Number.isFinite(l.x) && Number.isFinite(l.y));
  if (!b || named.length === 0 || w <= 0 || h <= 0) return base;
  const xs: Reach[] = [{ v: b.minX, before: 0, after: 0 }, { v: b.maxX, before: 0, after: 0 }];
  const ys: Reach[] = [{ v: b.minY, before: 0, after: 0 }, { v: b.maxY, before: 0, after: 0 }];
  for (const l of named) {
    xs.push({ v: l.x, before: l.halfWidth + LABEL_MARGIN, after: l.halfWidth + LABEL_MARGIN });
    ys.push({ v: l.y, before: l.up + LABEL_MARGIN, after: l.down + LABEL_MARGIN });
  }
  const s = Math.min(base.s, scaleToFit(xs, w - pad * 2, base.s), scaleToFit(ys, h - pad * 2, base.s));
  const x = spanAt(xs, s), y = spanAt(ys, s);
  return { s, ox: w / 2 - (x.from + x.to) / 2, oy: h / 2 - (y.from + y.to) / 2 };
}

/** Move `view` a fraction `k` of the way to `target`; returns true while it is still noticeably apart. */
export function easeView(view: Transform, target: Transform, k = 0.08): boolean {
  view.s += (target.s - view.s) * k;
  view.ox += (target.ox - view.ox) * k;
  view.oy += (target.oy - view.oy) * k;
  return Math.abs(target.s - view.s) > target.s * 0.002 || Math.abs(target.ox - view.ox) > 0.5 || Math.abs(target.oy - view.oy) > 0.5;
}

export const worldToScreen = (t: Transform, x: number, y: number): [number, number] => [x * t.s + t.ox, y * t.s + t.oy];
export const screenToWorld = (t: Transform, mx: number, my: number): [number, number] => [(mx - t.ox) / t.s, (my - t.oy) / t.s];

/**
 * Zoom by `factor` about the screen point (mx, my): whatever star is under it stays under it. The zoom stays
 * between Z_MIN and Z_MAX (asking for more changes nothing, and moves nothing). Returns a new camera.
 */
export function zoomAt(cam: Camera, factor: number, mx: number, my: number): Camera {
  const cur = composeView(cam);
  const [wx, wy] = screenToWorld(cur, mx, my);
  const z = clampZoom(cam.z * factor);
  const b = cam.view;
  return { view: b, z, tx: mx - wx * b.s * z - b.ox * z, ty: my - wy * b.s * z - b.oy * z };
}

/** The camera that puts world point (x, y) at the middle of the box, zoomed to at least `minZoom`. */
export function flyTo(cam: Camera, x: number, y: number, w: number, h: number, minZoom = 2.4): Camera {
  const z = clampZoom(Math.max(cam.z, minZoom));
  const b = cam.view;
  return { view: b, z, tx: w / 2 - x * b.s * z - b.ox * z, ty: h / 2 - y * b.s * z - b.oy * z };
}

/** Pan by (dx, dy) pixels. */
export function panBy(cam: Camera, dx: number, dy: number): Camera {
  return { ...cam, tx: cam.tx + dx, ty: cam.ty + dy };
}

/** Back to the fit: no zoom, no pan. */
export function resetCamera(cam: Camera): Camera {
  return { view: cam.view, z: 1, tx: 0, ty: 0 };
}

// ── What is on screen ───────────────────────────────────────────────────

export interface Rect { x0: number; y0: number; x1: number; y1: number }

/** The box with `margin` pixels around it (so a star just off the edge, and its glow, are still drawn). */
export function visibleRect(w: number, h: number, margin = 24): Rect {
  return { x0: -margin, y0: -margin, x1: w + margin, y1: h + margin };
}

export const inRect = (r: Rect, x: number, y: number): boolean => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

/** Whether a line from (ax, ay) to (bx, by) can touch the rect. False only when both ends are off the same side (the line cannot cross). */
export function segmentMayShow(r: Rect, ax: number, ay: number, bx: number, by: number): boolean {
  if (ax < r.x0 && bx < r.x0) return false;
  if (ax > r.x1 && bx > r.x1) return false;
  if (ay < r.y0 && by < r.y0) return false;
  if (ay > r.y1 && by > r.y1) return false;
  return true;
}

/**
 * The star the pointer is on: the nearest of those `visible` accepts within `radius` pixels of (mx, my), or -1.
 * `sx` and `sy` are the stars' places on screen.
 */
export function nearestStar(sx: ArrayLike<number>, sy: ArrayLike<number>, count: number, mx: number, my: number, visible: (i: number) => boolean, radius = HIT_RADIUS): number {
  let best = -1;
  let bestD = radius * radius;
  for (let i = 0; i < count; i += 1) {
    const dx = sx[i] - mx;
    if (dx > radius || dx < -radius) continue;
    const dy = sy[i] - my;
    if (dy > radius || dy < -radius) continue;
    const d = dx * dx + dy * dy;
    if (d < bestD && visible(i)) { bestD = d; best = i; }
  }
  return best;
}

// ── Labels that do not pile up ──────────────────────────────────────────

export interface LabelCandidate { index: number; x: number; y: number; priority: number }

/**
 * Keep the labels worth drawing: the most important first, each only if no kept label is already in its
 * cell (a cell is `cellW` by `cellH` pixels, and a label also claims the cell to its right), and no more than `cap`.
 */
export function thinLabels(candidates: LabelCandidate[], cellW: number, cellH: number, cap = MAX_LABELS): LabelCandidate[] {
  const order = candidates.slice().sort((a, b) => b.priority - a.priority || a.index - b.index);
  const taken = new Set<number>();
  const kept: LabelCandidate[] = [];
  const cell = (cx: number, cy: number): number => (cx + 4096) * 8192 + (cy + 4096);
  for (const c of order) {
    if (kept.length >= cap) break;
    const cx = Math.floor(c.x / cellW);
    const cy = Math.floor(c.y / cellH);
    if (taken.has(cell(cx, cy)) || taken.has(cell(cx + 1, cy))) continue;
    taken.add(cell(cx, cy));
    taken.add(cell(cx + 1, cy));
    kept.push(c);
  }
  return kept;
}

/**
 * How much glow a crowded sky can bear: full for up to 120 entities in view, then fainter and smaller, so
 * two thousand stars do not blur into one cloud. `size` multiplies a glow's reach, `alpha` its strength.
 */
export function glowThinning(entitiesInView: number): { size: number; alpha: number } {
  const t = Math.min(1, 120 / Math.max(1, entitiesInView));
  return { size: Math.max(0.45, Math.sqrt(t)), alpha: Math.max(0.12, t ** 0.8) };
}

// ── Pulses along a lit star's lines ─────────────────────────────────────

/** How far along its line (0 to 1) a pulse is at time `t` seconds; each line is a little behind the one before. */
export function pulsePhase(t: number, edgeIndex: number): number {
  const p = (t * 0.6 + edgeIndex * 0.137) % 1;
  return p < 0 ? p + 1 : p;
}

// ── The canvas's own pixels ─────────────────────────────────────────────

/** The most pixels the canvas's backing store may hold, and the finest scale it is given (a 4K screen asks for 3 or more). */
export const MAX_BACKING_PIXELS = 12_000_000;
export const MAX_BACKING_SCALE = 2;

/** The pixel ratio to draw at: the screen's, but no finer than 2 and never so fine that the backing store passes 12 million pixels. */
export function backingScale(width: number, height: number, deviceRatio: number): number {
  const wanted = Math.min(MAX_BACKING_SCALE, Number.isFinite(deviceRatio) && deviceRatio > 0 ? deviceRatio : 1);
  const area = Math.max(1, width * height);
  return Math.max(0.25, Math.min(wanted, Math.sqrt(MAX_BACKING_PIXELS / area)));
}

// ── Colour with an alpha, for the canvas ────────────────────────────────

/** "rgba(r, g, b, a)" from a #rrggbb token value; anything else is handed back as it was. */
export function withAlpha(colour: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(colour.trim());
  if (!m) return colour;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.round(alpha * 1000) / 1000})`;
}
