import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  HUE_DOT,
  contrast,
  hashOf,
  hexToRgb,
  hslToRgb,
  hueVars,
  paletteOf,
  resolveHue,
  rgbToHex,
  rgbToHsl,
} from "../dashboard/src/lib/hues";
import { HUE_NAMES } from "../dashboard/src/lib/types";

const DASH = "dashboard";

/** The values in tokens.css's first (dark) block, by name. */
function tokens(): Record<string, string> {
  const css = readFileSync(path.join(DASH, "src", "styles", "tokens.css"), "utf8");
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(root, "a :root block");
  const out: Record<string, string> = {};
  for (const m of root[1].matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** Lay a translucent rgba over an opaque #rrggbb. */
function over(rgba: string, base: string): string {
  const m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(rgba);
  assert.ok(m, rgba);
  const b = hexToRgb(base);
  const a = Number(m[4]);
  const mix = (top: string, under: number): number => Math.round(Number(top) * a + under * (1 - a));
  return rgbToHex({ r: mix(m[1], b.r), g: mix(m[2], b.g), b: mix(m[3], b.b) });
}

test("tokens: the shade's own values", () => {
  const t = tokens();
  assert.equal(t.ground, "#121013");
  assert.equal(t["ground-2"], "#0e0d10");
  assert.equal(t.card, "#18161a");
  assert.equal(t["card-2"], "#1e1b20");
  assert.equal(t["card-3"], "#27232a");
  assert.equal(t.text, "#efebf0");
  assert.equal(t.lilac, "#aaa1c6");
  assert.equal(t.blue, t.lilac, "the actions' blue is the lilac");
  assert.equal(t.focus, t.lilac);
  assert.equal(t["btn-primary"], "#efebf0");
  assert.equal(t["on-primary"], "#121013");
  assert.equal(t.blood, "#b0302e");
  assert.equal(t["blood-hi"], "#bd3833");
  assert.equal(t["on-blood"], "#efebf0");
  assert.equal(t.red, "#e08a86");
  assert.equal(t.amber, "#d9cc9c");
  assert.equal(t.green, "#b5d0b0");
  assert.equal(t["r-card"], "18px");
  for (const [kind, colour] of Object.entries({ people: "#e7b9a7", places: "#b9d3c6", projects: "#c3b9e0", ideas: "#c9d3e6", self: "#f6f2f6" })) assert.equal(t[`kind-${kind}`], colour, kind);
  assert.equal(t["sky-ground"], "#0d0b0e");
  assert.equal(t["sky-glow"], "#19161b");
  // Blood is the offering's alone: nothing but its own button takes it.
  for (const name of Object.keys(t)) if (/blood/.test(name)) assert.ok(["blood", "blood-hi", "on-blood"].includes(name), name);
});

test("tokens: text is readable (4.5:1) on every surface it sits on", () => {
  const t = tokens();
  // The surfaces, and a veil (the card's glow, a button, a chip) laid over the ground and over a card.
  const surfaces: Record<string, string> = {
    ground: t.ground, "ground-2": t["ground-2"], card: t.card, "card-2": t["card-2"], "card-3": t["card-3"],
    "veil over ground": over(t.veil, t.ground), "veil-lift over ground": over(t["veil-lift"], t.ground),
    "veil over card": over(t.veil, t.card), "veil-lift over card": over(t["veil-lift"], t.card),
  };
  for (const [surface, colour] of Object.entries(surfaces)) {
    for (const text of ["text", "text-2", "text-3", "blue-text", "green", "amber", "red"]) {
      assert.ok(contrast(t[text], colour) >= 4.5, `${text} on ${surface}: ${contrast(t[text], colour).toFixed(2)}`);
    }
  }
  // Buttons.
  assert.ok(contrast(t["on-primary"], t["btn-primary"]) >= 4.5);
  assert.ok(contrast(t["on-primary"], t["btn-primary-hover"]) >= 4.5);
  assert.ok(contrast(t["on-blue"], t.blue) >= 4.5);
  assert.ok(contrast(t["on-blue"], t["blue-text"]) >= 4.5);
  assert.ok(contrast(t["on-blood"], t.blood) >= 4.5, "the offering's text on blood");
  assert.ok(contrast(t["on-blood"], t["blood-hi"]) >= 4.5, "the offering's text on blood, hovered");
  assert.ok(contrast(t.red, t.card) >= 4.5);
});

test("tokens: chips and notes are readable on their washes", () => {
  const t = tokens();
  for (const surface of ["ground", "card"]) {
    const base = t[surface];
    const pairs: Array<[string, string]> = [
      ["blue-text", "blue-wash"], ["amber", "amber-wash"], ["red", "red-wash"],
      ["note-blue-text", "blue-wash"], ["note-amber-text", "amber-wash"], ["note-red-text", "red-wash"],
    ];
    for (const [text, wash] of pairs) {
      const ground = over(t[wash], base);
      assert.ok(contrast(t[text], ground) >= 4.5, `${text} on ${wash} over ${surface}: ${contrast(t[text], ground).toFixed(2)}`);
    }
  }
});

test("tokens: the switch and the focus ring are visible (3:1)", () => {
  const t = tokens();
  assert.ok(contrast(t["switch-off"], t.card) >= 3, "an off switch against the card");
  assert.ok(contrast(t["switch-off"], t.ground) >= 3, "an off switch against the ground");
  assert.ok(contrast(t["btn-primary"], t.card) >= 3, "an on switch (pale) against the card");
  assert.ok(contrast(t["switch-knob"], t["switch-off"]) >= 3, "the knob against an off track");
  assert.ok(contrast(t["switch-knob-on"], t["btn-primary"]) >= 3, "the knob against an on track");
  assert.ok(contrast(t.focus, t.ground) >= 3);
  assert.ok(contrast(t.focus, t.card) >= 3);
  assert.ok(contrast(t.focus, over(t.veil, t.ground)) >= 3);
});

test("tokens: a light theme has a place to go and components name no colour of their own", () => {
  const css = readFileSync(path.join(DASH, "src", "styles", "tokens.css"), "utf8");
  assert.match(css, /\[data-theme="light"\]/);
  // Components and pages take colours from tokens. (A mind's own palette arrives as custom properties.)
  const colour = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(css|tsx)$/.test(name) && name !== "tokens.css") files.push(full);
    }
  };
  walk(path.join(DASH, "src"));
  const allowed = [/^\s*\*|^\s*\/\//]; // comments
  for (const file of files) {
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (!colour.test(line)) return;
      if (allowed.some((re) => re.test(line))) return;
      // The shadow under a switch knob is the one literal: black at low alpha is not a theme colour.
      if (/box-shadow: 0 1px 2px rgba\(0, 0, 0, 0\.4\)/.test(line)) return;
      assert.fail(`${file}:${i + 1} names a colour: ${line.trim()}`);
    });
  }
});

test("hues: every name has a dot that reads on the card, and a palette whose inks read on every stop", () => {
  const t = tokens();
  for (const name of HUE_NAMES) {
    assert.ok(contrast(HUE_DOT[name], t.card) >= 4.5, `${name} dot on card`);
    assert.ok(contrast(HUE_DOT[name], t.ground) >= 4.5, `${name} dot on ground`);
    const p = paletteOf(name);
    for (const stop of p.stops) {
      assert.ok(contrast(p.ink, stop) >= 7, `${name} ink on ${stop}`);
      assert.ok(contrast(p.ink2, stop) >= 4.5, `${name} ink2 on ${stop}`);
      assert.ok(contrast(p.ink3, stop) >= 4.5, `${name} ink3 on ${stop}: ${contrast(p.ink3, stop).toFixed(2)}`);
    }
    // The gradient stays dark, so it sits in the ground and not on top of it.
    for (const stop of p.stops) assert.ok(rgbToHsl(hexToRgb(stop)).l <= 20, `${name} ${stop}`);
  }
});

test("hues: every mind is a pale light, the clay-rose is the Wren-like default, and no two are alike", () => {
  assert.equal(HUE_DOT.clay, "#e7b9a7");
  assert.equal(HUE_DOT.amber, "#e8cfa0");
  assert.equal(HUE_DOT.sky, "#c3d3ec");
  assert.equal(HUE_DOT.moss, "#c2d4b0");
  assert.equal(new Set(Object.values(HUE_DOT)).size, HUE_NAMES.length);
  for (const name of HUE_NAMES) assert.ok(rgbToHsl(hexToRgb(HUE_DOT[name])).l >= 70, `${name} is a pale tint`);
  // The mind's own colour on an element that set none is the clay-rose.
  assert.equal(tokens().mind, HUE_DOT.clay);
});

test("hues: the house's choice is used; otherwise the short name always gives the same one", () => {
  assert.equal(resolveHue("sky", "WREN"), "sky");
  const a = resolveHue(null, "WREN");
  assert.equal(resolveHue(undefined, "wren"), a, "case of the slug does not change it");
  assert.equal(resolveHue("not-a-hue", "WREN"), a);
  assert.ok((HUE_NAMES as readonly string[]).includes(a));
  assert.equal(hashOf("WREN"), hashOf("WREN"));
  const spread = new Set(["WREN", "ORRIN", "ADA", "ALDER", "PIP", "MOSS", "ELM", "FERN"].map((s) => resolveHue(null, s)));
  assert.ok(spread.size >= 3, "names spread over the hues");
});

test("hues: the custom properties a mind sets", () => {
  const vars = hueVars("amber", "WREN");
  assert.equal(vars["--mind"], "#e8cfa0");
  for (const key of ["--mind-2", "--mind-g1", "--mind-g2", "--mind-g3", "--mind-g4", "--mind-ink", "--mind-ink-2", "--mind-ink-3"]) assert.match(vars[key], /^#[0-9a-f]{6}$/, key);
  assert.equal(vars["--mind-wash"], "rgba(232, 207, 160, 0.16)");
  // The lighter tint is lighter than the light, and reads on the ground too.
  assert.ok(rgbToHsl(hexToRgb(vars["--mind-2"])).l > rgbToHsl(hexToRgb(vars["--mind"])).l);
  for (const name of HUE_NAMES) assert.ok(contrast(paletteOf(name).soft, tokens().ground) >= 4.5, `${name} soft on ground`);
});

test("colour arithmetic round-trips", () => {
  for (const hex of ["#f5b971", "#8ab4f8", "#09090b", "#ffffff"]) {
    const back = rgbToHex(hslToRgb(rgbToHsl(hexToRgb(hex))));
    const a = hexToRgb(hex), b = hexToRgb(back);
    assert.ok(Math.abs(a.r - b.r) <= 1 && Math.abs(a.g - b.g) <= 1 && Math.abs(a.b - b.b) <= 1, `${hex} -> ${back}`);
  }
  assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 0.01);
  assert.throws(() => hexToRgb("red"));
});

// ── Fonts ───────────────────────────────────────────────────────────────

const FONTS = path.join(DASH, "public", "fonts");

test("fonts: the files are here, are the ones that were approved, and fonts.md says so", () => {
  const sums: Record<string, string> = {
    "BodoniModa-Italic-opsz.woff2": "b737328c13b92784ee78d99e62e3bcc38eeef0f2dba41d107637b3acea46781f",
    "Newsreader-opsz.woff2": "6e4f2958c3a7c4a80acde4e5a679abe7e01bc1e30b92be3c7a8b696ef401d101",
    "Newsreader-Italic-opsz.woff2": "5dfcd10d24af8c82927ba57f7983dd997f7b200594c09c35a1b1ed9fc4597506",
    "Manrope-Variable.woff2": "a30ddcd349703aff7464c34bef3fffdff405ee50c113440d7c8693c02d210972",
    "IBMPlexMono-400.woff2": "08949f728dc52d528e69b1667d15c89a5686a4ee9a296ff90983985f99c380f7",
    "IBMPlexMono-500.woff2": "01d285447409c8a588692162439a038b8cbd7871309ee20267b0d2d91c6e8e22",
  };
  const readme = readFileSync(path.join(DASH, "fonts.md"), "utf8");
  for (const [file, sum] of Object.entries(sums)) {
    const bytes = readFileSync(path.join(FONTS, file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sum, file);
    assert.ok(readme.includes(file) && readme.includes(sum), `${file} is in the README with its checksum`);
  }
  for (const licence of ["OFL-BodoniModa.txt", "OFL-Newsreader.txt", "OFL-Manrope.txt", "OFL-IBMPlexMono.txt"]) {
    assert.ok(existsSync(path.join(FONTS, licence)), licence);
    assert.match(readFileSync(path.join(FONTS, licence), "utf8"), /SIL OPEN FONT LICENSE/i);
  }
  // The faces that were dropped are gone, with their licences.
  for (const gone of ["Geist-Variable.woff2", "GeistMono-Variable.woff2", "InstrumentSerif-Regular.ttf", "InstrumentSerif-Italic.ttf", "OFL-Geist.txt", "OFL-InstrumentSerif.txt"]) {
    assert.ok(!existsSync(path.join(FONTS, gone)), `${gone} is removed`);
  }
});

test("fonts: every @font-face points at a file in the folder, with weights and swap", () => {
  const css = readFileSync(path.join(FONTS, "fonts.css"), "utf8");
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(faces.length, 6);
  for (const face of faces) {
    const file = /url\("([^"]+)"\)/.exec(face);
    assert.ok(file, face);
    assert.ok(existsSync(path.join(FONTS, file[1])), file[1]);
    assert.match(face, /font-display:\s*swap/);
    assert.match(face, /format\("woff2"\)/);
  }
  assert.match(css, /font-family: "Bodoni Moda";\s*font-style: italic;\s*font-weight: 400 900/);
  assert.match(css, /font-family: "Newsreader";\s*font-style: normal;\s*font-weight: 200 800/);
  assert.match(css, /font-family: "Newsreader";\s*font-style: italic;\s*font-weight: 200 800/);
  assert.match(css, /font-family: "Manrope";[\s\S]*?font-weight: 200 800/);
  assert.match(css, /font-family: "IBM Plex Mono";\s*font-style: normal;\s*font-weight: 400;/);
  assert.match(css, /font-family: "IBM Plex Mono";\s*font-style: normal;\s*font-weight: 500;/);
});

test("fonts: the stacks fall back to what is on the machine", () => {
  const t = tokens();
  assert.match(t.display, /^"Bodoni Moda"/);
  assert.match(t.display, /Georgia/);
  assert.match(t.serif, /^"Newsreader"/);
  assert.match(t.serif, /Georgia/);
  assert.match(t.sans, /^"Manrope"/);
  assert.match(t.sans, /system-ui/);
  assert.match(t.mono, /^"IBM Plex Mono"/);
  assert.match(t.mono, /ui-monospace/);
});

test("the dashboard asks no third party for anything: no outside host in its page, styles or source", () => {
  const targets = [path.join(DASH, "index.html"), path.join(FONTS, "fonts.css")];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(css|tsx?|html|svg)$/.test(name)) targets.push(full);
    }
  };
  walk(path.join(DASH, "src"));
  for (const file of targets) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg|jsdelivr/i.test(text), `${file} names a CDN or font host`);
    for (const m of text.matchAll(/(?:src|href|url\()\s*=?\s*["']?(https?:)?\/\/[^\s"')]+/g)) {
      assert.fail(`${file} loads from outside: ${m[0]}`);
    }
  }
});

test("the dashboard keeps nothing secret in the browser: no localStorage, sessionStorage, indexedDB or cookie writes", () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.join(DASH, "src"))) {
    const code = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|Authorization|Bearer/.test(code), `${file} touches storage or an auth header`);
  }
});

// ── Motion ──────────────────────────────────────────────────────────────

/** Every .css and .tsx file under src, with its text. */
function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(css|tsx)$/.test(name)) out.push({ file: full, text: readFileSync(full, "utf8") });
    }
  };
  walk(path.join(DASH, "src"));
  return out;
}

test("motion: the house keeps one loop (a mind's light breathing); the ambient ones are gone from the base and from every file", () => {
  const base = readFileSync(path.join(DASH, "src", "styles", "base.css"), "utf8");
  const names = [...base.matchAll(/@keyframes\s+([a-z-]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(names, ["breathe", "came-across", "came-down", "came-up", "drawer-in", "fade-only", "sink", "surface"]);
  // The page arrives out of the mist the way the design says: 420 ms, blur 10px to 0, 16px up or down; across is 240 ms and blur 4px.
  assert.match(base, /\.came-down \{ animation: came-down 0\.42s var\(--ease\) both; \}/);
  assert.match(base, /@keyframes came-down \{ from \{ opacity: 0; transform: translateY\(16px\); filter: blur\(10px\)/);
  assert.match(base, /@keyframes came-up \{ from \{ opacity: 0; transform: translateY\(-16px\); filter: blur\(10px\)/);
  assert.match(base, /\.came-across \{ animation: came-across 0\.24s ease-out both; \}/);
  assert.match(base, /@keyframes came-across \{ from \{ opacity: 0; filter: blur\(4px\)/);
  assert.match(base, /prefers-reduced-motion: reduce/);

  const removed = /\b(drift|twinkle|ripple|beam|pulse|slide|upd-spin|upd-twinkle|upd-glow|upd-sweep)\b/;
  for (const { file, text } of sources()) {
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      if (/@keyframes/.test(line) && removed.test(line)) assert.fail(`${file}:${i + 1} still defines a removed keyframe: ${line.trim()}`);
      if (/animation(-name)?\s*:/.test(line) && removed.test(line)) assert.fail(`${file}:${i + 1} still uses a removed keyframe: ${line.trim()}`);
      // Nothing else repeats for ever.
      if (/\binfinite\b/.test(line) && !/animation: breathe 6s ease-in-out infinite/.test(line)) assert.fail(`${file}:${i + 1} loops: ${line.trim()}`);
    }
  }
});

test("motion: with reduced motion nothing travels and nothing loops; a page and a drawer only cross-fade", () => {
  const base = readFileSync(path.join(DASH, "src", "styles", "base.css"), "utf8");
  const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*)\n\}/.exec(base);
  assert.ok(block, "a reduced-motion block in base.css");
  assert.match(block[1], /\.breath, \.surface, \.sink \{ animation: none !important; \}/);
  assert.match(block[1], /\.came-down, \.came-up, \.came-across \{ animation: fade-only/);
  assert.match(block[1], /\.drawer \{ animation: fade-only/);
});
