/**
 * The surface: what upstream promises to keep stable for a fork or a house layer, and what changes in it between two
 * versions. It is the tool names and their input schemas, the HTTP routes and who may call them, the settings (the
 * environment keys and each mind's switches, with their defaults) and the database schema as the migrations make it.
 * Words (descriptions, replies, refusals) are not part of it: they are the house's voice, and may be reworded.
 *
 * Each release carries a surface.json made at build time from the source of truth (scripts/release/surface.ts reads the
 * tool registry, route-table.ts, the settings and migrations/), and lists it with its sha256 in the signed list. This
 * file is the part that runs in the installed program too: the shape of a surface, the diff of two, a fork's layer
 * file (teiresias-layer.json) and the check of a layer against a diff. Pure: nothing here reads a file or the network.
 *
 * `teiresias compat` prints this. The "For forks" line of a release in the list is made from the same diff (with no
 * layer), so the dashboard, the notes and the command agree.
 */
import { isVersion } from "./version";

export const SURFACE_FORMAT = 1;
export const LAYER_FORMAT = 1;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Surface {
  format: typeof SURFACE_FORMAT;
  version: string;
  /** Each tool by name, with its input schema as the mind is given it (descriptions left out: they are words). */
  tools: Record<string, { schema: Json }>;
  /** Each route as "METHOD /path", with who may call it. */
  routes: Record<string, { auth: string }>;
  settings: {
    /** The environment keys the example files name. */
    env: string[];
    /** The per-mind switches (`mind_settings` keys) and what a mind has when it has no row. */
    switches: Record<string, { default: string }>;
  };
  /** The schema's steps, in order: what each touches. */
  migrations: Array<{ id: string; sha256: string; touches: Record<string, string[]> }>;
}

export class SurfaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SurfaceError";
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The surface in `bytes`, or a SurfaceError saying what is wrong with it. */
export function parseSurface(bytes: Uint8Array): Surface {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new SurfaceError("The surface file is not JSON.");
  }
  if (!isObject(v) || v.format !== SURFACE_FORMAT || typeof v.version !== "string" || !isVersion(v.version)) throw new SurfaceError("The surface file is not in a shape this version reads.");
  if (!isObject(v.tools) || !isObject(v.routes) || !isObject(v.settings) || !Array.isArray(v.migrations)) throw new SurfaceError("The surface file is missing a part.");
  const s = v.settings;
  if (!Array.isArray(s.env) || !isObject(s.switches)) throw new SurfaceError("The surface file is missing the settings.");
  for (const entry of Object.values(v.tools)) if (!isObject(entry) || !("schema" in entry)) throw new SurfaceError("A tool in the surface file has no schema.");
  for (const entry of Object.values(v.routes)) if (!isObject(entry) || typeof entry.auth !== "string") throw new SurfaceError("A route in the surface file has no auth.");
  for (const m of v.migrations) {
    if (!isObject(m) || typeof m.id !== "string" || typeof m.sha256 !== "string" || !isObject(m.touches)) throw new SurfaceError("A migration in the surface file is not in a shape this version reads.");
  }
  return v as unknown as Surface;
}

// ─── Canonical text ─────────────────────────────────────────────────────────────

/** `value` with every object's keys in code-point order, so equal things print equally. */
export function canonical(value: unknown): Json {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    const out: Record<string, Json> = {};
    for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) out[key] = canonical(value[key]);
    return out;
  }
  return value as Json;
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The text of a surface file: canonical, two-space indent, one newline at the end. */
export const surfaceText = (surface: Surface): string => `${JSON.stringify(canonical(surface), null, 2)}\n`;

// ─── The diff ───────────────────────────────────────────────────────────────────

export interface MigrationNote {
  id: string;
  touches: Record<string, string[]>;
}

export interface SurfaceDiff {
  from: string;
  to: string;
  tools: { added: string[]; removed: string[]; changed: Array<{ name: string; details: string[] }> };
  routes: { added: string[]; removed: string[]; authChanged: Array<{ route: string; from: string; to: string }> };
  settings: { added: string[]; removed: string[]; defaultChanged: Array<{ key: string; from: string; to: string }> };
  migrations: { added: MigrationNote[]; removed: string[]; editedInPlace: string[] };
}

const names = (o: Record<string, unknown>): string[] => Object.keys(o).sort();
const onlyIn = (a: string[], b: Set<string>): string[] => a.filter((x) => !b.has(x));

/** What differs between two tool schemas, in short phrases ("parameter \"limit\" added (optional)"). */
export function schemaChanges(before: Json, after: Json): string[] {
  const out: string[] = [];
  const b = isObject(before) ? before : {};
  const a = isObject(after) ? after : {};
  const bp = isObject(b.properties) ? (b.properties as Record<string, Json>) : {};
  const ap = isObject(a.properties) ? (a.properties as Record<string, Json>) : {};
  const bReq = new Set(Array.isArray(b.required) ? (b.required as string[]) : []);
  const aReq = new Set(Array.isArray(a.required) ? (a.required as string[]) : []);
  for (const p of names(ap)) {
    if (!(p in bp)) out.push(`parameter "${p}" added (${aReq.has(p) ? "required" : "optional"})`);
  }
  for (const p of names(bp)) {
    if (!(p in ap)) out.push(`parameter "${p}" removed`);
    else {
      if (!same(bp[p], ap[p])) out.push(`parameter "${p}" changed`);
      if (!bReq.has(p) && aReq.has(p)) out.push(`parameter "${p}" is now required`);
      if (bReq.has(p) && !aReq.has(p)) out.push(`parameter "${p}" is no longer required`);
    }
  }
  // Anything outside the parameters (additionalProperties, a oneOf ...) that moved.
  const rest = (o: Record<string, unknown>): Record<string, unknown> => {
    const { properties: _p, required: _r, ...others } = o;
    return others;
  };
  if (!same(rest(b), rest(a))) out.push("the rules around its parameters changed");
  return out.length > 0 ? out : ["its schema changed"];
}

/** What changed between the surface of `from` and the surface of `to`. */
export function diffSurfaces(from: Surface, to: Surface): SurfaceDiff {
  const fromTools = new Set(names(from.tools));
  const toTools = new Set(names(to.tools));
  const changedTools: SurfaceDiff["tools"]["changed"] = [];
  for (const name of names(to.tools)) {
    if (fromTools.has(name) && !same(from.tools[name].schema, to.tools[name].schema)) {
      changedTools.push({ name, details: schemaChanges(from.tools[name].schema, to.tools[name].schema) });
    }
  }
  const fromRoutes = new Set(names(from.routes));
  const toRoutes = new Set(names(to.routes));
  const authChanged: SurfaceDiff["routes"]["authChanged"] = [];
  for (const route of names(to.routes)) {
    if (fromRoutes.has(route) && from.routes[route].auth !== to.routes[route].auth) authChanged.push({ route, from: from.routes[route].auth, to: to.routes[route].auth });
  }
  const keysOf = (s: Surface): string[] => [...s.settings.env, ...Object.keys(s.settings.switches)];
  const fromKeys = new Set(keysOf(from));
  const toKeys = new Set(keysOf(to));
  const defaultChanged: SurfaceDiff["settings"]["defaultChanged"] = [];
  for (const key of names(to.settings.switches)) {
    const was = from.settings.switches[key];
    if (was && was.default !== to.settings.switches[key].default) defaultChanged.push({ key, from: was.default, to: to.settings.switches[key].default });
  }
  const fromMig = new Map(from.migrations.map((m) => [m.id, m]));
  const toMig = new Map(to.migrations.map((m) => [m.id, m]));
  return {
    from: from.version,
    to: to.version,
    tools: { added: onlyIn(names(to.tools), fromTools), removed: onlyIn(names(from.tools), toTools), changed: changedTools },
    routes: { added: onlyIn(names(to.routes), fromRoutes), removed: onlyIn(names(from.routes), toRoutes), authChanged },
    settings: { added: onlyIn([...toKeys].sort(), fromKeys), removed: onlyIn([...fromKeys].sort(), toKeys), defaultChanged },
    migrations: {
      added: to.migrations.filter((m) => !fromMig.has(m.id)).map((m) => ({ id: m.id, touches: m.touches })),
      removed: from.migrations.filter((m) => !toMig.has(m.id)).map((m) => m.id),
      editedInPlace: to.migrations.filter((m) => fromMig.has(m.id) && fromMig.get(m.id)!.sha256 !== m.sha256).map((m) => m.id),
    },
  };
}

/** The tables the new migrations touch, once each, in order. */
export function tablesTouched(notes: readonly MigrationNote[]): string[] {
  return [...new Set(notes.flatMap((m) => Object.keys(m.touches)))].sort();
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * The changes that can break something that leans on the surface, one short line each: a tool or route or setting that
 * went, a tool whose input changed, a route whose caller changed, a switch whose default changed, a migration that was
 * edited after it shipped. What was only added is not here (it breaks nothing); `additionsLine` says it.
 */
export function breakingLines(d: SurfaceDiff): string[] {
  const out: string[] = [];
  for (const name of d.tools.removed) out.push(`Tool ${name} is gone`);
  for (const t of d.tools.changed) out.push(`Tool ${t.name} changed: ${t.details.join("; ")}`);
  for (const route of d.routes.removed) out.push(`Route ${route} is gone`);
  for (const r of d.routes.authChanged) out.push(`Route ${r.route} is now for ${r.to} (was ${r.from})`);
  for (const key of d.settings.removed) out.push(`Setting ${key} is gone`);
  for (const s of d.settings.defaultChanged) out.push(`Switch ${s.key} now starts ${s.to} (was ${s.from})`);
  for (const id of d.migrations.editedInPlace) out.push(`Migration ${id} was edited after it shipped`);
  for (const id of d.migrations.removed) out.push(`Migration ${id} is no longer there`);
  return out;
}

/** What was only added, in a clause ("2 tools, 1 route, 1 setting"), or "" when nothing was. */
export function additionsLine(d: SurfaceDiff): string {
  const parts = [
    d.tools.added.length ? plural(d.tools.added.length, "tool") : "",
    d.routes.added.length ? plural(d.routes.added.length, "route") : "",
    d.settings.added.length ? plural(d.settings.added.length, "setting") : "",
  ].filter(Boolean);
  return parts.join(", ");
}

/**
 * The "For forks" part of a release, from the diff to the release before it (null for a first release, which has
 * nothing to compare with). The same lines `teiresias compat` prints with no layer.
 */
export function forForksOf(d: SurfaceDiff | null): { summary: string; items: string[] } {
  if (d === null) return { summary: "This is the first release in this list, so there is nothing to compare it with.", items: [] };
  const breaking = breakingLines(d);
  const added = additionsLine(d);
  const tables = tablesTouched(d.migrations.added);
  const changes = d.migrations.added.length;
  const touching = tables.join(", ") || "no table that holds data";
  const news = [added ? `Added: ${added}` : "", changes > 0 ? `${plural(changes, "database change")}, touching ${touching}` : ""].filter(Boolean);
  const items = [...breaking, ...news];
  if (breaking.length > 0) {
    const first = breaking.slice(0, 3).join("; ");
    const more = breaking.length > 3 ? `; and ${breaking.length - 3} more` : "";
    return { summary: `${plural(breaking.length, "thing")} a house layer may rely on changed: ${first}${more}.`.slice(0, 590), items };
  }
  if (changes > 0) {
    const verb = changes === 1 ? "touches" : "touch";
    return { summary: `Tools, routes and settings are as they were. ${plural(changes, "database change")} ${verb} ${touching}; teiresias compat checks a layer's own.`.slice(0, 590), items };
  }
  return { summary: "Nothing a house layer relies on has changed.", items };
}

// ─── A layer ────────────────────────────────────────────────────────────────────

/**
 * teiresias-layer.json: what a fork's or house's own layer leans on, so `teiresias compat` can check each thing.
 *
 *   { "format": 1, "name": "teiresias-house",
 *     "tools": ["mind_write", "mind_search"],
 *     "routes": ["GET /api/search", "POST /api/observations"],
 *     "settings": ["MIND_NAME", "links"],
 *     "migrations": [{ "id": "9003_house_notes", "tables": ["observations"] }] }
 *
 * Every list is optional. A route is written as the route table writes it (method, a space, the path with `:name`).
 * `settings` are environment keys or switch keys. A migration is the layer's own, with the tables it touches.
 */
export interface Layer {
  format: typeof LAYER_FORMAT;
  name: string;
  tools: string[];
  routes: string[];
  settings: string[];
  migrations: Array<{ id: string; tables: string[] }>;
}

const strings = (v: unknown, what: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim() !== "" && x.length < 300)) throw new SurfaceError(`The layer file's "${what}" has to be a list of names.`);
  return [...new Set((v as string[]).map((x) => x.trim()))];
};

/** The layer in `text`; a SurfaceError says what is wrong with it. */
export function parseLayer(text: string): Layer {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new SurfaceError("The layer file is not JSON.");
  }
  if (!isObject(v)) throw new SurfaceError("The layer file has to be an object.");
  if (v.format !== LAYER_FORMAT) throw new SurfaceError(`The layer file has to say "format": ${LAYER_FORMAT}.`);
  const known = new Set(["format", "name", "tools", "routes", "settings", "migrations", "comment"]);
  const unknown = Object.keys(v).find((k) => !known.has(k));
  if (unknown) throw new SurfaceError(`The layer file has "${unknown.slice(0, 40)}", which this version does not read.`);
  const routes = strings(v.routes, "routes");
  for (const r of routes) {
    if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|\*)(,(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS))* \/\S*$/.test(r)) throw new SurfaceError(`The layer file's route "${r.slice(0, 60)}" has to be a method and a path, like "GET /api/search".`);
  }
  const migrations: Layer["migrations"] = [];
  if (v.migrations !== undefined) {
    if (!Array.isArray(v.migrations)) throw new SurfaceError(`The layer file's "migrations" has to be a list.`);
    for (const m of v.migrations) {
      if (!isObject(m) || typeof m.id !== "string" || !/^\d+_[A-Za-z0-9_-]+$/.test(m.id)) throw new SurfaceError(`Each of the layer file's migrations needs an "id" like "9003_house_notes".`);
      migrations.push({ id: m.id, tables: strings(m.tables, "tables") });
    }
  }
  return {
    format: LAYER_FORMAT,
    name: typeof v.name === "string" && v.name.trim() ? v.name.trim().slice(0, 80) : "your layer",
    tools: strings(v.tools, "tools"),
    routes,
    settings: strings(v.settings, "settings"),
    migrations,
  };
}

export interface Finding {
  /** What the layer leans on. */
  item: string;
  /** Why it needs a look. */
  reason: string;
}

export interface LayerPart {
  /** How many things the layer lists in this part. */
  total: number;
  /** The ones that need a look. */
  problems: Finding[];
}

export interface LayerReport {
  name: string;
  tools: LayerPart;
  routes: LayerPart;
  settings: LayerPart;
  migrations: LayerPart;
  /** How many things need a look, in all. */
  count: number;
}

const KIND_WORDS: Record<string, string> = {
  "create-table": "creates it",
  "alter-table": "alters it",
  "drop-table": "drops it",
  "create-index": "adds an index there",
  "trigger": "adds a trigger there",
  "data": "changes rows there",
};

const numberOf = (id: string): number => Number.parseInt(id, 10);

/** How the new upstream migrations act on a table, in a phrase ("adds an index there (0047)"). */
function actionsOn(table: string, added: readonly MigrationNote[]): string {
  const by = new Map<string, string[]>();
  for (const m of added) {
    for (const kind of m.touches[table] ?? []) {
      const word = KIND_WORDS[kind] ?? "touches it";
      by.set(word, [...(by.get(word) ?? []), m.id.split("_")[0]]);
    }
  }
  return [...by].map(([word, ids]) => `${word} (${[...new Set(ids)].join(", ")})`).join("; ");
}

/**
 * Check a layer against what changes from the running version (`running`) to the target (`diff`, made from the two).
 * A tool, route or setting the layer leans on is a problem when it is gone or its shape or caller changed; one the
 * running version does not have either is a problem too (the layer names something that is not there). A migration
 * of the layer is a problem when the target's new migrations touch a table it touches, when a new one has a number a
 * layer migration already holds, and when a new one is numbered below a layer migration, because the migration runner
 * applies in order and refuses a file numbered below one already applied (migrations/README.md).
 */
export function checkLayer(layer: Layer, running: Surface, target: Surface, diff: SurfaceDiff): LayerReport {
  const tools: LayerPart = { total: layer.tools.length, problems: [] };
  for (const name of layer.tools) {
    if (!(name in running.tools)) tools.problems.push({ item: name, reason: `${name} is not a tool of the version you run (${running.version})` });
    else if (!(name in target.tools)) tools.problems.push({ item: name, reason: `${name} is gone in ${target.version}` });
    else {
      const changed = diff.tools.changed.find((t) => t.name === name);
      if (changed) tools.problems.push({ item: name, reason: `${name} changed: ${changed.details.join("; ")}` });
    }
  }
  const routes: LayerPart = { total: layer.routes.length, problems: [] };
  for (const written of layer.routes) {
    const [methods, path] = [written.slice(0, written.indexOf(" ")), written.slice(written.indexOf(" ") + 1)];
    const wanted = methods === "*" ? null : methods.split(",");
    const keysIn = (s: Surface): string[] => Object.keys(s.routes).filter((k) => k.slice(k.indexOf(" ") + 1) === path && (wanted === null || wanted.includes(k.slice(0, k.indexOf(" ")))));
    const inRunning = keysIn(running);
    const inTarget = new Set(keysIn(target));
    if (inRunning.length === 0) routes.problems.push({ item: written, reason: `${written} is not a route of the version you run (${running.version})` });
    else {
      const gone = inRunning.filter((k) => !inTarget.has(k));
      if (gone.length > 0) routes.problems.push({ item: written, reason: `${gone.join(", ")} is gone in ${target.version}` });
      for (const k of inRunning.filter((x) => inTarget.has(x))) {
        const moved = diff.routes.authChanged.find((r) => r.route === k);
        if (moved) routes.problems.push({ item: written, reason: `${k} is now for ${moved.to} (was ${moved.from})` });
      }
    }
  }
  const settings: LayerPart = { total: layer.settings.length, problems: [] };
  const has = (s: Surface, key: string): boolean => s.settings.env.includes(key) || key in s.settings.switches;
  for (const key of layer.settings) {
    if (!has(running, key)) settings.problems.push({ item: key, reason: `${key} is not a setting of the version you run (${running.version})` });
    else if (!has(target, key)) settings.problems.push({ item: key, reason: `${key} is gone in ${target.version}` });
    else {
      const moved = diff.settings.defaultChanged.find((s) => s.key === key);
      if (moved) settings.problems.push({ item: key, reason: `${key} now starts ${moved.to} (was ${moved.from})` });
    }
  }
  const migrations: LayerPart = { total: layer.migrations.length, problems: [] };
  const added = diff.migrations.added;
  const highestOfLayer = layer.migrations.reduce((n, m) => Math.max(n, numberOf(m.id)), -1);
  for (const mine of layer.migrations) {
    for (const table of mine.tables) {
      const acts = actionsOn(table, added);
      if (acts) migrations.problems.push({ item: mine.id, reason: `${mine.id} touches ${table}; ${target.version} ${acts}` });
    }
    const clash = added.find((m) => numberOf(m.id) === numberOf(mine.id));
    if (clash) migrations.problems.push({ item: mine.id, reason: `${mine.id} has the number of ${clash.id}, which ${target.version} adds` });
  }
  const below = added.filter((m) => numberOf(m.id) < highestOfLayer);
  if (below.length > 0 && highestOfLayer >= 0) {
    const top = layer.migrations.find((m) => numberOf(m.id) === highestOfLayer)!;
    migrations.problems.push({
      item: below.map((m) => m.id).join(", "),
      reason: `${below.map((m) => m.id.split("_")[0]).join(", ")} ${below.length === 1 ? "is" : "are"} numbered below ${top.id}, and migrations apply in order: renumber yours above ${below[below.length - 1].id.split("_")[0]} before you update`,
    });
  }
  const count = [tools, routes, settings, migrations].reduce((n, part) => n + part.problems.length, 0);
  return { name: layer.name, tools, routes, settings, migrations, count };
}
