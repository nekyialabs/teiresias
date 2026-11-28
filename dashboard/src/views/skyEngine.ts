/**
 * The Sky's canvas, drawn by hand, in the shade: the force layout settling, Links and Meaning arrangements,
 * memories orbiting what they are about, zoom by the wheel at the cursor, drag to pan, double-click to fly to a
 * star, and a level of detail that keeps a sky of about 2,000 entities and 5,000 memories smooth.
 *
 * The picture is "focus, not glow". Depth is age: a recent memory is a crisp point and an old one a soft disc
 * (a bokeh disc, from a pre-drawn radial gradient), so what is fading is literally out of focus. Looking at a
 * star (hover, or a click that keeps it) pulls it and what it touches sharp over about a third of a second while
 * the rest drifts back into the mist. Nothing twinkles and no light travels the lines: when the layout and the
 * focus have settled the engine asks for no more frames. Names are written like a star chart (italic, pale,
 * fading with the focus, the clearest placed first, none on top of another). Stars standing alone wear a dashed
 * lilac ring, memories with no links a coral one. "Chart" is the same sky drawn crisp, for anyone who wants it
 * plain. The decisions (ages, blur, where a name may stand) are pure and live in lib/views/skyDepth.ts.
 *
 * It is imperative on purpose: React owns the box and the controls around it; this owns the pixels. It draws
 * only when something changed or moved, batches lines and crisp points into a handful of paths, draws only what
 * is on screen, caps the soft discs, and slows itself down if a frame takes too long. With
 * `prefers-reduced-motion` it lays the sky out at once, puts every point in focus at once, and draws it still.
 * All the geometry is in lib/views/skyMath.ts and the physics in skySim.ts.
 */

import {
  EDGE_LINK, EDGE_OWN, EDGE_REL, F_ALONE, F_ENTITY, F_FADED, F_PLACED, F_UNEMBEDDED, F_UNLINKED, GROUP_ORDER, isShown, type Graph,
} from "../lib/views/skyGraph";
import { SkySim, type SimSeeds } from "../lib/views/skySim";
import {
  ageHorizon, ageWords, blurTarget, bokehAlpha, bokehRadius, depthOfAge, easeBlur, MAX_BOKEH, nameAlpha, placeNames, SHARP_BELOW, themeMistRadius,
  type NameCandidate,
} from "../lib/views/skyDepth";
import {
  CLUSTER_LABEL_PX, HIT_RADIUS, MAX_IDS, MAX_NAME_CHARS, backingScale, clipName, fitWithLabels, labelExtent, MAX_LABELS, MAX_LABELS_FIT, ZOOM_STEP, glowThinning, boundsOf, composeView, easeView, fitTransform, flyTo, inRect, lod, nearestStar, newCamera, panBy,
  resetCamera, segmentMayShow, visibleRect, withAlpha, zoomAt, type Camera, type LabelExtent,
} from "../lib/views/skyMath";

export interface EnginePalette {
  /** One colour for each of people, places, projects, ideas, self, and a neutral one. */
  groups: string[];
  line: string;
  /** The coral of a memory with no links. (Blood is the offering's, and the sky has no offers to draw.) */
  alert: string;
  /** The lilac of a star standing alone. */
  lilac: string;
  text: string;
  textFaint: string;
  sans: string;
  serif: string;
  display: string;
  mono: string;
}

export interface EngineCallbacks {
  /** A click: the star under the pointer (or -1 for empty sky). */
  onSelect: (index: number) => void;
  /** The pointer moved onto a star, or off one (-1). */
  onHover: (index: number) => void;
  /** The layout is still settling (true) or at rest (false). */
  onSettling: (settling: boolean) => void;
}

type Mode = "links" | "meaning";

/** What a sky read again starts from: where its stars were, and the person's own zoom and pan. */
export interface EngineCarry {
  seeds: SimSeeds;
  z: number;
  tx: number;
  ty: number;
}

/** How old each node is, in days (-1 where not known), by node index: from lib/views/skyDepth.ts nodeAges. */
export interface EngineOptions {
  ages?: Float32Array;
}

/** Alpha levels a crisp point may be drawn at; points are batched by colour and level. */
const LEVELS = [1, 0.92, 0.5, 0.4, 0.3];
const L_ENTITY = 0, L_MEMORY = 1, L_ENTITY_FADED = 2, L_MEMORY_FADED = 3, L_SPILL = 4;
const TAU = Math.PI * 2;
/** The frame time over which the engine halves its frame rate rather than make the page stutter. */
const SLOW_FRAME_MS = 14;
/** Time given to the layout in one frame in a large sky. */
const SIM_BUDGET_MS = 8;
/** The pixel size of the one soft disc drawn for each colour. */
const DISC = 64;

export class SkyEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly g: Graph;
  private readonly sim: SkySim;
  private readonly pal: EnginePalette;
  private readonly cb: EngineCallbacks;
  private readonly disc: Array<HTMLCanvasElement | null> = [];
  private readonly ages: Float32Array;
  private readonly horizon: number;

  private cam: Camera = newCamera();
  private mode: Mode = "links";
  private rings = true;
  private chart = false;
  private byAge = true;
  private reduced: boolean;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private sx: Float32Array;
  private sy: Float32Array;
  private shown: Uint8Array;
  private lit: Uint8Array;
  private litList: number[] = [];
  /** How out of focus each point is now, and how out of focus it is coming to be. */
  private readonly blur: Float32Array;
  private readonly want: Float32Array;
  private easing = false;
  /** The width of each name in the ordinary face, measured once (0 where not yet). */
  private readonly nameWidth: Float32Array;
  private hover = -1;
  private selected = -1;
  private raf = 0;
  private dirty = true;
  private fitting = true;
  private gliding = false;
  private wasSettling = true;
  private lastDrawAt = 0;
  private lastCost = 0;
  private dead = false;
  private drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly bucket: number[][];
  private readonly hollow: number[][];

  constructor(canvas: HTMLCanvasElement, graph: Graph, palette: EnginePalette, reduced: boolean, callbacks: EngineCallbacks, carry?: EngineCarry, options?: EngineOptions) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw the sky (no 2D canvas).");
    this.canvas = canvas;
    this.ctx = ctx;
    this.g = graph;
    this.pal = palette;
    this.cb = callbacks;
    this.reduced = reduced;
    this.sim = new SkySim(graph, carry?.seeds);
    if (carry) this.cam = { ...this.cam, z: carry.z, tx: carry.tx, ty: carry.ty };
    const n = graph.nodes.length;
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.shown = new Uint8Array(n);
    this.lit = new Uint8Array(n);
    this.blur = new Float32Array(n);
    this.want = new Float32Array(n);
    this.nameWidth = new Float32Array(graph.entityCount);
    this.ages = options?.ages && options.ages.length === n ? options.ages : new Float32Array(n).fill(-1);
    this.horizon = ageHorizon(this.ages);
    this.bucket = Array.from({ length: GROUP_ORDER.length * LEVELS.length }, () => []);
    this.hollow = Array.from({ length: GROUP_ORDER.length * LEVELS.length }, () => []);
    this.buildDiscs();
    this.recomputeShown();
    this.retarget(true);

    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("dblclick", this.onDouble);
    canvas.addEventListener("keydown", this.onKey);
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
    }
    this.resize();
    if (this.reduced) this.restNow();
    this.wasSettling = !this.sim.settled && !this.reduced;
    this.cb.onSettling(this.wasSettling);
    // The names are in a face that may still be on its way: when it arrives, measure and fit again.
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (this.dead) return;
        this.nameWidth.fill(0);
        this.fitting = true;
        this.dirty = true;
        this.wake();
      });
    }
    this.wake();
  }

  // ── What the page tells it ────────────────────────────────────────────

  setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.recomputeShown();
    this.clearFocus();
    this.cam = resetCamera(this.cam);
    this.fitting = true;
    if (mode === "meaning") {
      if (this.reduced) this.sim.snapToMeaning();
      else this.gliding = true;
    } else {
      this.gliding = false;
      this.sim.reheat();
      if (this.reduced) this.restNow();
    }
    this.retarget(false);
    this.wake();
  }

  setRings(on: boolean): void {
    this.rings = on;
    this.dirty = true;
    this.wake();
  }

  /** Chart draws the sky crisp (no soft discs, no mist, no halos); Veil is the default. */
  setChart(on: boolean): void {
    if (on === this.chart) return;
    this.chart = on;
    this.retarget(false);
    this.wake();
  }

  /** Depth by age: recent sharp, old soft. Off, every point sits at one gentle depth. */
  setDepthByAge(on: boolean): void {
    if (on === this.byAge) return;
    this.byAge = on;
    this.retarget(false);
    this.wake();
  }

  setReduced(reduced: boolean): void {
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    if (reduced) this.restNow();
    this.retarget(false);
    this.dirty = true;
    this.wake();
  }

  setSelected(index: number): void {
    if (index === this.selected) return;
    this.selected = index;
    this.refreshFocus();
    this.retarget(false);
    this.wake();
  }

  zoomBy(factor: number): void {
    this.cam = zoomAt(this.cam, factor, this.w / 2, this.h / 2);
    this.dirty = true;
    this.wake();
  }

  fit(): void {
    this.cam = resetCamera(this.cam);
    this.fitting = true;
    this.dirty = true;
    this.wake();
  }

  /** Fly to a star: centred, and zoomed in to at least 2.4 times the fit. */
  flyToStar(index: number): void {
    if (index < 0 || index >= this.g.nodes.length || !this.shown[index]) return;
    this.cam = flyTo(this.cam, this.sim.x[index], this.sim.y[index], this.w, this.h);
    this.dirty = true;
    this.wake();
  }

  /** Fly to a point in the sky's own units (a theme's name). */
  flyToPoint(x: number, y: number): void {
    this.cam = flyTo(this.cam, x, y, this.w, this.h);
    this.dirty = true;
    this.wake();
  }

  /** What the next sky of this mind (more memories, or a fresh read) starts from, so it does not start again. */
  carry(): EngineCarry {
    return { seeds: this.sim.snapshot(), z: this.cam.z, tx: this.cam.tx, ty: this.cam.ty };
  }

  destroy(): void {
    this.dead = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    const c = this.canvas;
    c.removeEventListener("wheel", this.onWheel);
    c.removeEventListener("pointerdown", this.onPointerDown);
    c.removeEventListener("pointermove", this.onPointerMove);
    c.removeEventListener("pointerup", this.onPointerUp);
    c.removeEventListener("pointercancel", this.onPointerCancel);
    c.removeEventListener("pointerleave", this.onPointerLeave);
    c.removeEventListener("dblclick", this.onDouble);
    c.removeEventListener("keydown", this.onKey);
    this.resizeObserver?.disconnect();
  }

  // ── Size and what is shown ────────────────────────────────────────────

  private resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    const dpr = backingScale(w, h, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.fitting = true;
    this.snapFit();
    this.dirty = true;
    this.wake();
  }

  private recomputeShown(): void {
    for (let i = 0; i < this.g.nodes.length; i += 1) this.shown[i] = isShown(this.g, i, this.mode) ? 1 : 0;
  }

  /** The bounds the fit is made to: everything laid out (Links), or where Meaning puts what it places. */
  private fitTarget() {
    const g = this.g;
    if (this.mode === "meaning") {
      // The picture is the points and the themes' names above them; a name is drawn at a fixed size, so the fit leaves room for its words, not only its place.
      const b = boundsOf(g.mx, g.my, g.nodes.length, (i) => (g.flags[i] & F_PLACED) !== 0 && (g.flags[i] & F_ENTITY) === 0);
      return fitWithLabels(b, this.themeExtents(), this.w, this.h);
    }
    return fitTransform(boundsOf(this.sim.x, this.sim.y, g.simCount), this.w, this.h);
  }

  /** Where each theme's name reaches on the canvas, measured in the face and size it is drawn in (see draw). */
  private themeExtents(): LabelExtent[] {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `italic ${CLUSTER_LABEL_PX}px ${this.pal.display}`;
    const out = this.g.clusters.map((c) => {
      const m = ctx.measureText(c.label);
      return labelExtent(c.x, c.y, m.width, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent);
    });
    ctx.restore();
    return out;
  }

  private snapFit(): void {
    const t = this.fitTarget();
    this.cam.view.s = t.s; this.cam.view.ox = t.ox; this.cam.view.oy = t.oy;
  }

  /** The layout, finished at once (for a person who asked for less motion). Given a second and a half at most. */
  private restNow(): void {
    const stop = performance.now() + 1500;
    this.sim.settle(this.sim.settleTicks, () => performance.now() > stop);
    this.gliding = false;
    if (this.mode === "meaning") this.sim.snapToMeaning();
    this.snapFit();
    this.fitting = false;
  }

  // ── Focus: the star looked at, its neighbours, and how soft the rest is ──

  private clearFocus(): void {
    this.hover = -1;
    this.refreshFocus();
  }

  private focusNode(): number {
    return this.hover >= 0 ? this.hover : this.selected;
  }

  private refreshFocus(): void {
    for (const i of this.litList) this.lit[i] = 0;
    this.litList.length = 0;
    const f = this.focusNode();
    if (f < 0) return;
    const g = this.g;
    this.lit[f] = 1; this.litList.push(f);
    for (let k = g.adjStart[f]; k < g.adjStart[f + 1]; k += 1) {
      const o = g.adjNode[k];
      if (!this.lit[o]) { this.lit[o] = 1; this.litList.push(o); }
    }
  }

  /** Work out how soft every point should come to be; they ease there over a third of a second (at once if asked, or for reduced motion). */
  private retarget(snap: boolean): void {
    const g = this.g, n = g.nodes.length;
    const focusing = this.focusNode() >= 0;
    const meaning = this.mode === "meaning";
    for (let i = 0; i < n; i += 1) {
      this.want[i] = blurTarget({
        depth: depthOfAge(this.ages[i], this.horizon, this.byAge),
        isEntity: (g.flags[i] & F_ENTITY) !== 0,
        meaning,
        chart: this.chart,
        focusing,
        lit: this.lit[i] === 1,
      });
    }
    if (snap || this.reduced) {
      this.blur.set(this.want);
      this.easing = false;
    } else {
      this.easing = true;
    }
    this.dirty = true;
  }

  /** One frame of the focus pull. True while any point has further to go. */
  private ease(): boolean {
    const blur = this.blur, want = this.want;
    let more = false;
    for (let i = 0; i < blur.length; i += 1) {
      if (blur[i] === want[i]) continue;
      blur[i] = easeBlur(blur[i], want[i]);
      if (blur[i] !== want[i]) more = true;
    }
    return more;
  }

  // ── The loop ──────────────────────────────────────────────────────────

  private wake(): void {
    if (this.dead || this.raf) return;
    this.raf = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.dead) return;
    // A heavy sky draws every other frame rather than stutter.
    if (this.lastCost > SLOW_FRAME_MS && now - this.lastDrawAt < 30) { this.wake(); return; }
    const began = performance.now();
    let busy = false;

    if (this.mode === "links" && !this.sim.settled && !this.reduced) {
      const n = this.g.simCount;
      if (n < 600) this.sim.step();
      else {
        const stop = performance.now() + SIM_BUDGET_MS;
        do this.sim.step(); while (!this.sim.settled && performance.now() < stop);
      }
      busy = true;
      this.dirty = true;
    }
    const settling = this.mode === "links" && !this.sim.settled && !this.reduced;
    if (settling !== this.wasSettling) {
      this.wasSettling = settling;
      this.cb.onSettling(settling);
    }

    if (this.mode === "meaning" && this.gliding) {
      const far = this.sim.glide();
      if (far < 0.4) { this.sim.snapToMeaning(); this.gliding = false; }
      busy = true;
      this.dirty = true;
    }

    if (this.fitting) {
      const stillMoving = easeView(this.cam.view, this.fitTarget());
      this.fitting = stillMoving || busy;
      this.dirty = true;
    }

    if (this.easing) {
      this.easing = this.ease();
      this.dirty = true;
    }

    // Nothing else moves: an idle sky, with its focus settled, draws nothing and asks for nothing.
    if (this.dirty) {
      this.draw();
      this.dirty = false;
      this.lastDrawAt = now;
    }
    this.lastCost = performance.now() - began;
    if (busy || this.fitting || this.easing) this.wake();
  };

  // ── Drawing ───────────────────────────────────────────────────────────

  private project(): void {
    const t = composeView(this.cam);
    const { x, y } = this.sim;
    const n = this.g.nodes.length;
    for (let i = 0; i < n; i += 1) {
      this.sx[i] = x[i] * t.s + t.ox;
      this.sy[i] = y[i] * t.s + t.oy;
    }
  }

  /** One soft disc for each colour: full at the middle, half at about the half way out, none at the edge. Drawn at any size and strength. */
  private buildDiscs(): void {
    for (let gi = 0; gi < GROUP_ORDER.length; gi += 1) {
      const c = document.createElement("canvas");
      c.width = DISC; c.height = DISC;
      const x = c.getContext("2d");
      if (!x) { this.disc.push(null); continue; }
      const half = DISC / 2;
      const grad = x.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0, withAlpha(this.pal.groups[gi], 1));
      grad.addColorStop(0.55, withAlpha(this.pal.groups[gi], 0.55));
      grad.addColorStop(1, withAlpha(this.pal.groups[gi], 0));
      x.fillStyle = grad;
      x.fillRect(0, 0, DISC, DISC);
      this.disc.push(c);
    }
  }

  private draw(): void {
    const ctx = this.ctx, g = this.g, pal = this.pal;
    const { w, h } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.project();
    const t = composeView(this.cam);
    const meaning = this.mode === "meaning";
    const chart = this.chart;
    const rect = visibleRect(w, h, 30);
    const f = this.focusNode();
    const hasFocus = f >= 0;
    const { sx, sy, shown, blur } = this;
    const detail = lod(this.cam.z);
    const count = g.nodes.length;

    // Themes, under everything, in Meaning mode: a bank of mist, and the theme's name large in the display face.
    if (meaning) {
      ctx.font = `italic ${CLUSTER_LABEL_PX}px ${pal.display}`;
      ctx.textAlign = "center";
      for (const c of g.clusters) {
        const cx = c.x * t.s + t.ox, cy = c.y * t.s + t.oy;
        if (!chart) {
          const reach = themeMistRadius(c.size) * t.s;
          const mist = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
          mist.addColorStop(0, withAlpha(pal.text, 0.06));
          mist.addColorStop(1, withAlpha(pal.text, 0));
          ctx.fillStyle = mist;
          ctx.beginPath();
          ctx.arc(cx, cy, reach, 0, TAU);
          ctx.fill();
        }
        ctx.fillStyle = withAlpha(pal.text, chart ? 0.4 : 0.22);
        ctx.fillText(c.label, cx, cy);
      }
      ctx.textAlign = "left";
    }

    // Lines, in three batches by kind; fainter while something is in focus (the lit ones are drawn over).
    const { edgeA, edgeB, edgeKind } = g;
    const dimmer = hasFocus ? 0.3 : 1;
    for (let kind = 0; kind < 3; kind += 1) {
      if (meaning && kind !== EDGE_LINK) continue;
      const alpha = (kind === EDGE_REL ? 0.2 : kind === EDGE_OWN ? 0.06 : 0.1) * dimmer;
      ctx.strokeStyle = withAlpha(kind === EDGE_LINK ? pal.lilac : pal.line, alpha);
      ctx.lineWidth = kind === EDGE_REL ? 0.9 : 0.6;
      ctx.beginPath();
      for (let e = 0; e < edgeA.length; e += 1) {
        if (edgeKind[e] !== kind) continue;
        const a = edgeA[e], b = edgeB[e];
        if (!shown[a] || !shown[b]) continue;
        const ax = sx[a], ay = sy[a], bx = sx[b], by = sy[b];
        if (!segmentMayShow(rect, ax, ay, bx, by)) continue;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
    }
    if (hasFocus) this.drawLitLines(f, meaning, rect);

    // Points. Soft ones first, as discs (the farther and older, the softer); crisp ones after, batched by colour and level, so they sit on top.
    for (const b of this.bucket) b.length = 0;
    for (const b of this.hollow) b.length = 0;
    const levels = LEVELS.length;
    const radius = g.radius;
    let soft = 0;
    let haloes = 0;
    for (let i = 0; i < count; i += 1) {
      if (!shown[i]) continue;
      const x = sx[i], y = sy[i];
      if (!inRect(rect, x, y)) continue;
      const flags = g.flags[i];
      const isEnt = (flags & F_ENTITY) !== 0;
      const faded = (flags & F_FADED) !== 0;
      const b = blur[i];
      const gi = g.group[i];
      if (!chart && b >= SHARP_BELOW) {
        const sprite = this.disc[gi];
        if (sprite && soft < MAX_BOKEH) {
          const reach = bokehRadius(radius[i], b);
          ctx.globalAlpha = bokehAlpha(b, isEnt, faded);
          ctx.drawImage(sprite, x - reach, y - reach, reach * 2, reach * 2);
          soft += 1;
        } else {
          this.bucket[gi * levels + L_SPILL].push(i);
        }
        continue;
      }
      if (isEnt && !chart && !meaning) haloes += 1;
      const level = isEnt ? (faded ? L_ENTITY_FADED : L_ENTITY) : faded ? L_MEMORY_FADED : L_MEMORY;
      const hollow = !isEnt && !meaning && (flags & F_UNEMBEDDED) !== 0;
      (hollow ? this.hollow : this.bucket)[gi * levels + level].push(i);
    }
    ctx.globalAlpha = 1;

    // A faint halo round each crisp star (not in Chart): thinned as the sky fills, so a crowd does not flood.
    if (haloes > 0) {
      const thin = glowThinning(haloes);
      for (let gi = 0; gi < GROUP_ORDER.length; gi += 1) {
        const sprite = this.disc[gi];
        if (!sprite) continue;
        for (const level of [L_ENTITY, L_ENTITY_FADED]) {
          for (const i of this.bucket[gi * levels + level]) {
            const reach = radius[i] * 4 * thin.size;
            ctx.globalAlpha = 0.22 * thin.alpha;
            ctx.drawImage(sprite, sx[i] - reach, sy[i] - reach, reach * 2, reach * 2);
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    for (let gi = 0; gi < GROUP_ORDER.length; gi += 1) {
      for (let level = 0; level < levels; level += 1) {
        const list = this.bucket[gi * levels + level];
        if (list.length) {
          ctx.globalAlpha = LEVELS[level];
          ctx.fillStyle = pal.groups[gi];
          ctx.beginPath();
          for (const i of list) { const r = radius[i]; ctx.moveTo(sx[i] + r, sy[i]); ctx.arc(sx[i], sy[i], r, 0, TAU); }
          ctx.fill();
        }
        const ring = this.hollow[gi * levels + level];
        if (ring.length) {
          ctx.globalAlpha = LEVELS[level];
          ctx.strokeStyle = pal.groups[gi];
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (const i of ring) { const r = radius[i] + 0.5; ctx.moveTo(sx[i] + r, sy[i]); ctx.arc(sx[i], sy[i], r, 0, TAU); }
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    // Rings: stars standing alone (dashed, lilac), and memories with no links (coral, only while they are in or near focus).
    if (!meaning) {
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1;
      for (let i = 0; i < g.entityCount; i += 1) {
        if (!shown[i] || (g.flags[i] & F_ALONE) === 0) continue;
        if (!inRect(rect, sx[i], sy[i])) continue;
        ctx.strokeStyle = withAlpha(pal.lilac, 0.75 * (1 - blur[i] * 0.6));
        ctx.beginPath();
        ctx.arc(sx[i], sy[i], radius[i] + 7, 0, TAU);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (this.rings) {
      const steps = [1, 0.8, 0.6];
      const by: number[][] = [[], [], []];
      for (let i = g.entityCount; i < count; i += 1) {
        if (!shown[i] || (g.flags[i] & F_UNLINKED) === 0 || blur[i] >= 0.5) continue;
        if (!inRect(rect, sx[i], sy[i])) continue;
        const fade = 1 - blur[i];
        by[fade > 0.85 ? 0 : fade > 0.7 ? 1 : 2].push(i);
      }
      ctx.lineWidth = 1;
      for (let s = 0; s < by.length; s += 1) {
        if (!by[s].length) continue;
        ctx.strokeStyle = withAlpha(pal.alert, 0.8 * steps[s]);
        ctx.beginPath();
        for (const i of by[s]) {
          const r = radius[i] + 3.5;
          ctx.moveTo(sx[i] + r, sy[i]);
          ctx.arc(sx[i], sy[i], r, 0, TAU);
        }
        ctx.stroke();
      }
    }

    // The star looked at: a still ring round it.
    if (hasFocus && shown[f]) {
      ctx.strokeStyle = withAlpha(pal.text, 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(sx[f], sy[f], radius[f] + 8, 0, TAU);
      ctx.stroke();
    }

    // Names, like a star chart.
    if (!meaning) this.drawNames(rect, detail.labels);
    if (detail.ids && !meaning) this.drawIds(rect);
    if (hasFocus && !meaning && f >= g.entityCount && shown[f]) {
      const node = g.nodes[f];
      const age = ageWords(this.ages[f]);
      ctx.font = `11px ${pal.mono}`;
      ctx.fillStyle = withAlpha(pal.text, 0.85);
      ctx.fillText(`memory ${node.id}${node.name ? ` · ${clipName(node.name, 60)}` : ""}${age ? ` · ${age}` : ""}`, sx[f] + 10, sy[f] - 9);
    }
  }

  /** The lines at the star looked at, brighter, still. */
  private drawLitLines(f: number, meaning: boolean, rect: ReturnType<typeof visibleRect>): void {
    const ctx = this.ctx, g = this.g, pal = this.pal;
    const { sx, sy, shown } = this;
    const own: number[] = [], other: number[] = [], link: number[] = [];
    for (let k = g.adjStart[f]; k < g.adjStart[f + 1]; k += 1) {
      const e = g.adjEdge[k];
      const kind = g.edgeKind[e];
      if (meaning && kind !== EDGE_LINK) continue;
      if (!shown[g.edgeA[e]] || !shown[g.edgeB[e]]) continue;
      (kind === EDGE_OWN ? own : kind === EDGE_LINK ? link : other).push(e);
    }
    const stroke = (edges: number[], colour: string, alpha: number): void => {
      if (!edges.length) return;
      ctx.strokeStyle = withAlpha(colour, alpha);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (const e of edges) {
        const a = g.edgeA[e], b = g.edgeB[e];
        if (!segmentMayShow(rect, sx[a], sy[a], sx[b], sy[b])) continue;
        ctx.moveTo(sx[a], sy[a]);
        ctx.lineTo(sx[b], sy[b]);
      }
      ctx.stroke();
    };
    stroke(own, pal.line, 0.32);
    stroke(other, pal.line, 0.6);
    stroke(link, pal.lilac, 0.6);
  }

  /** The names of entities: italic and pale, the clearest placed first, and none on top of another. */
  private drawNames(rect: ReturnType<typeof visibleRect>, zoomedIn: boolean): void {
    const ctx = this.ctx, g = this.g, pal = this.pal;
    const { sx, sy, shown, lit, blur } = this;
    const f = this.focusNode();
    const hasFocus = f >= 0;
    const ordinary = `italic 400 14px ${pal.serif}`;
    const focused = `italic 400 17px ${pal.serif}`;
    const cands: NameCandidate[] = [];
    for (let i = 0; i < g.entityCount; i += 1) {
      if (!shown[i]) continue;
      const x = sx[i], y = sy[i];
      if (!inRect(rect, x, y)) continue;
      const alone = (g.flags[i] & F_ALONE) !== 0;
      const big = g.radius[i] >= 7.7;
      const isLit = hasFocus && lit[i] === 1;
      if (!(zoomedIn || big || isLit || alone)) continue;
      let width: number;
      if (i === f) {
        ctx.font = focused;
        width = ctx.measureText(clipName(g.nodes[i].name, MAX_NAME_CHARS)).width;
      } else {
        width = this.nameWidth[i];
        if (width === 0) {
          ctx.font = ordinary;
          width = ctx.measureText(clipName(g.nodes[i].name, MAX_NAME_CHARS)).width;
          this.nameWidth[i] = width;
        }
      }
      cands.push({ index: i, x, y, width, must: i === f, order: blur[i] * 100 - g.radius[i] - (isLit ? 1000 : 0) });
    }
    for (const i of placeNames(cands, zoomedIn ? MAX_LABELS : MAX_LABELS_FIT)) {
      ctx.font = i === f ? focused : ordinary;
      ctx.fillStyle = withAlpha(pal.text, nameAlpha(blur[i], this.chart));
      ctx.fillText(clipName(g.nodes[i].name, MAX_NAME_CHARS), sx[i] + 10, sy[i] + 4);
    }
  }

  private drawIds(rect: ReturnType<typeof visibleRect>): void {
    const ctx = this.ctx, g = this.g, pal = this.pal;
    const { sx, sy, shown, lit } = this;
    const hasFocus = this.focusNode() >= 0;
    ctx.font = `10px ${pal.mono}`;
    ctx.fillStyle = withAlpha(pal.textFaint, 0.9);
    let drawn = 0;
    for (let i = g.entityCount; i < g.nodes.length && drawn < MAX_IDS; i += 1) {
      if (!shown[i] || (hasFocus && !lit[i]) || !inRect(rect, sx[i], sy[i])) continue;
      ctx.fillText(String(g.nodes[i].id), sx[i] + 5, sy[i] + 3);
      drawn += 1;
    }
  }

  // ── The pointer and the keys ──────────────────────────────────────────

  private localPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private starAt(x: number, y: number): number {
    if (this.dirty) this.project();
    return nearestStar(this.sx, this.sy, this.g.nodes.length, x, y, (i) => this.shown[i] === 1, HIT_RADIUS);
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const p = this.localPoint(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    this.cam = zoomAt(this.cam, Math.exp(-e.deltaY * unit * 0.0015), p.x, p.y);
    this.dirty = true;
    this.wake();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    const p = this.localPoint(e);
    this.pointers.set(e.pointerId, p);
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* a pointer that has already gone */ }
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = Math.hypot(a.x - b.x, a.y - b.y);
      this.drag = null;
      return;
    }
    this.drag = { x: p.x, y: p.y, tx: this.cam.tx, ty: this.cam.ty, moved: false };
    this.canvas.style.cursor = "grabbing";
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const p = this.localPoint(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2 && this.pinch > 0) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      this.cam = zoomAt(this.cam, d / this.pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinch = d;
      this.dirty = true;
      this.wake();
      return;
    }
    if (this.drag) {
      const dx = p.x - this.drag.x, dy = p.y - this.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) this.drag.moved = true;
      this.cam = { ...this.cam, tx: this.drag.tx + dx, ty: this.drag.ty + dy };
      this.dirty = true;
      this.wake();
      return;
    }
    const star = this.starAt(p.x, p.y);
    if (star !== this.hover) {
      this.hover = star;
      this.refreshFocus();
      this.retarget(false);
      this.canvas.style.cursor = star >= 0 ? "pointer" : "grab";
      this.cb.onHover(star);
      this.wake();
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const p = this.localPoint(e);
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = 0;
    const drag = this.drag;
    this.drag = null;
    this.canvas.style.cursor = this.hover >= 0 ? "pointer" : "grab";
    if (drag && !drag.moved) this.cb.onSelect(this.starAt(p.x, p.y));
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    this.pinch = 0;
    this.drag = null;
  };

  private readonly onPointerLeave = (): void => {
    if (this.drag) return;
    if (this.hover !== -1) {
      this.hover = -1;
      this.refreshFocus();
      this.retarget(false);
      this.cb.onHover(-1);
      this.wake();
    }
  };

  private readonly onDouble = (e: MouseEvent): void => {
    const p = this.localPoint(e);
    const star = this.starAt(p.x, p.y);
    if (star >= 0) {
      this.flyToStar(star);
      this.cb.onSelect(star);
    }
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? 200 : 60;
    switch (e.key) {
      case "+": case "=": this.zoomBy(ZOOM_STEP); break;
      case "-": case "_": this.zoomBy(1 / ZOOM_STEP); break;
      case "0": this.fit(); break;
      case "ArrowLeft": this.cam = panBy(this.cam, step, 0); break;
      case "ArrowRight": this.cam = panBy(this.cam, -step, 0); break;
      case "ArrowUp": this.cam = panBy(this.cam, 0, step); break;
      case "ArrowDown": this.cam = panBy(this.cam, 0, -step); break;
      case "Escape": this.cb.onSelect(-1); break;
      default: return;
    }
    e.preventDefault();
    this.dirty = true;
    this.wake();
  };
}
