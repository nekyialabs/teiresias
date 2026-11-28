/**
 * A mind's colour: from its hue name (one of the eight the house offers, src/minds/names.ts, or one its short name always
 * gives when none was chosen) to its light (a pale tint with a halo of its own), a lighter tint of it, a wash of it, the
 * card's dark gradient and three inks for text on it.
 *
 * From the one pale colour this derives the rest of the mind's palette. Pure; tests/dashboard-look.test.ts checks every
 * ink on every stop for 4.5:1.
 */

import { HUE_NAMES, type HueName } from "./types";

/** The mind's light (and its voice, on a plain card): a pale tint, as in the shade. Every one reads at 4.5:1 on the ground and on a card. */
export const HUE_DOT: Record<HueName, string> = {
  rose: "#eab9c8",
  amber: "#e8cfa0",
  moss: "#c2d4b0",
  teal: "#b3d6d6",
  sky: "#c3d3ec",
  indigo: "#bcc0ea",
  violet: "#cdbfe6",
  clay: "#e7b9a7",
};

export function isHueName(value: unknown): value is HueName {
  return typeof value === "string" && (HUE_NAMES as readonly string[]).includes(value);
}

/** A small stable number out of a name (FNV-1a). */
export function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The hue to use: the one the house chose, else one the short name always gives. */
export function resolveHue(hue: string | null | undefined, slug: string): HueName {
  if (isHueName(hue)) return hue;
  return HUE_NAMES[hashOf(slug.toUpperCase()) % HUE_NAMES.length];
}

// ── Colour arithmetic ───────────────────────────────────────────────────

export interface Rgb { r: number; g: number; b: number }
export interface Hsl { h: number; s: number; l: number }

export function hexToRgb(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: l * 100 };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === R) h = ((G - B) / d) % 6;
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s: s * 100, l: l * 100 };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const S = s / 100, L = l / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = L - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

const hex2 = (n: number): string => n.toString(16).padStart(2, "0");
export function rgbToHex({ r, g, b }: Rgb): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** WCAG relative luminance. */
export function luminance({ r, g, b }: Rgb): number {
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// ── A mind's palette ────────────────────────────────────────────────────

export interface MindPalette {
  dot: string;
  /** A lighter tint of the dot (a mind's name in running text). */
  soft: string;
  /** The dot at 16% as a colour with alpha, for the ring round the light of the level you are on. */
  wash: string;
  /** The four stops of the card's still gradient, darkest at the third. */
  stops: [string, string, string, string];
  /** Text on the gradient: the big word, the small line, the smallest line. */
  ink: string;
  ink2: string;
  ink3: string;
}

const solid = (h: number, s: number, l: number): string => rgbToHex(hslToRgb({ h, s, l }));

/** Half way from a colour to white. */
const lighter = (hex: string): string => {
  const { r, g, b } = hexToRgb(hex);
  const up = (v: number): number => Math.round(v + (255 - v) / 2);
  return rgbToHex({ r: up(r), g: up(g), b: up(b) });
};

const withWash = (hex: string, alpha: number): string => {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export function paletteOf(hue: HueName): MindPalette {
  const dot = HUE_DOT[hue];
  const { h } = rgbToHsl(hexToRgb(dot));
  return {
    dot,
    soft: lighter(dot),
    wash: withWash(dot, 0.16),
    stops: [solid(h, 48, 11), solid(h, 52, 15), solid(h, 30, 8), solid(h, 50, 13)],
    ink: solid(h, 100, 88),
    ink2: solid(h, 55, 80),
    ink3: solid(h, 38, 72),
  };
}

/** The CSS custom properties that make everything inside an element that mind's colour. */
export function hueVars(hue: string | null | undefined, slug: string): Record<string, string> {
  const p = paletteOf(resolveHue(hue, slug));
  return {
    "--mind": p.dot,
    "--mind-2": p.soft,
    "--mind-wash": p.wash,
    "--mind-g1": p.stops[0],
    "--mind-g2": p.stops[1],
    "--mind-g3": p.stops[2],
    "--mind-g4": p.stops[3],
    "--mind-ink": p.ink,
    "--mind-ink-2": p.ink2,
    "--mind-ink-3": p.ink3,
  };
}
