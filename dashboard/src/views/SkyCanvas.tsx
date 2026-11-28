/**
 * The Sky's canvas as a React component: it owns the <canvas>, makes a SkyEngine for a graph, hands it the
 * page's choices (arrangement, how it is drawn, depth by age, rings, selection), and gives the page a handle for
 * the zoom buttons and for flying to a star or a theme. The pixels are drawn by views/skyEngine.ts; the colours
 * come from the tokens (kind colours, coral, lilac, the text) read once from the page's styles.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { Graph } from "../lib/views/skyGraph";
import { ZOOM_STEP } from "../lib/views/skyMath";
import { SkyEngine, type EngineCarry, type EnginePalette } from "./skyEngine";

export interface SkyCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  flyToStar: (index: number) => void;
  flyToPoint: (x: number, y: number) => void;
}

interface Props {
  graph: Graph;
  /** How old each node is, in days (-1 where not known), by node index. */
  ages: Float32Array;
  mode: "links" | "meaning";
  /** Veil (soft, by age) or Chart (crisp). */
  look: "veil" | "chart";
  /** Depth by age: recent sharp, old soft. */
  depth: boolean;
  rings: boolean;
  /** The selected star's node index, or -1. */
  selected: number;
  label: string;
  describedBy: string;
  onSelect: (index: number) => void;
  onSettling: (settling: boolean) => void;
}

function readPalette(el: Element): EnginePalette {
  const style = getComputedStyle(el);
  const get = (name: string): string => style.getPropertyValue(name).trim() || style.color;
  return {
    groups: ["--kind-people", "--kind-places", "--kind-projects", "--kind-ideas", "--kind-self", "--text-2"].map(get),
    line: get("--text"),
    alert: get("--red"),
    lilac: get("--lilac"),
    text: get("--text"),
    textFaint: get("--text-2"),
    sans: get("--sans"),
    serif: get("--serif"),
    display: get("--display"),
    mono: get("--mono"),
  };
}

const reducedQuery = (): MediaQueryList | null => (typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null);

export const SkyCanvas = forwardRef<SkyCanvasHandle, Props>(function SkyCanvas({ graph, ages, mode, look, depth, rings, selected, label, describedBy, onSelect, onSettling }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<SkyEngine | null>(null);
  // Where this mind's stars and camera were when the graph last changed (more memories, a fresh read): the next engine starts from it.
  const carried = useRef<EngineCarry | null>(null);
  // The latest choices, for the engine's callbacks and for the engine made after them.
  const live = useRef({ mode, look, depth, rings, selected, onSelect, onSettling });
  live.current = { mode, look, depth, rings, selected, onSelect, onSettling };

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const media = reducedQuery();
    let made: SkyEngine;
    try {
      made = new SkyEngine(el, graph, readPalette(el), media?.matches ?? false, {
        onSelect: (i) => live.current.onSelect(i),
        onHover: () => undefined,
        onSettling: (s) => live.current.onSettling(s),
      }, carried.current ?? undefined, { ages });
    } catch {
      return;
    }
    engine.current = made;
    made.setRings(live.current.rings);
    made.setChart(live.current.look === "chart");
    made.setDepthByAge(live.current.depth);
    made.setMode(live.current.mode);
    made.setSelected(live.current.selected);
    const onChange = (): void => made.setReduced(media?.matches ?? false);
    media?.addEventListener("change", onChange);
    return () => {
      media?.removeEventListener("change", onChange);
      carried.current = made.carry();
      made.destroy();
      engine.current = null;
    };
  }, [graph, ages]);

  useEffect(() => engine.current?.setMode(mode), [mode]);
  useEffect(() => engine.current?.setRings(rings), [rings]);
  useEffect(() => engine.current?.setChart(look === "chart"), [look]);
  useEffect(() => engine.current?.setDepthByAge(depth), [depth]);
  useEffect(() => engine.current?.setSelected(selected), [selected]);

  useImperativeHandle(ref, () => ({
    zoomIn: () => engine.current?.zoomBy(ZOOM_STEP),
    zoomOut: () => engine.current?.zoomBy(1 / ZOOM_STEP),
    fit: () => engine.current?.fit(),
    flyToStar: (i) => engine.current?.flyToStar(i),
    flyToPoint: (x, y) => engine.current?.flyToPoint(x, y),
  }), []);

  return <canvas ref={canvas} className="sky-canvas" tabIndex={0} role="img" aria-label={label} aria-describedby={describedBy} />;
});
