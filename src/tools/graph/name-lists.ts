/**
 * graph_names: a mind keeps its own two name lists (mind_settings), which were only ever set by hand.
 *
 *   name_allow             names of its things that are also ordinary English words ("Hope", "Bridge"), which the name scanner would
 *                          skip as common. Each has a case rule: "capital" (matched only with a capital first letter) or "any".
 *                          Read by memory/name-scan.ts parseNameAllow, through loadScanThings, by the night's name pass, the names
 *                          dry run, thread tagging, the cue's structure lane and the name hint. A name that is too short, that two
 *                          things share, or that is the mind's own self is still skipped when allowed.
 *   cue_hint_always_here   names (any name or alias of a thing, compared as the scanner compares) and thing ids the cue's name hint
 *                          never points at: the person the mind lives with, the house. Read by shared/cue-hint.ts parseAlwaysHere.
 *
 * Only the mind changes them (its own MCP connection). The tool is core: it writes only these two rows, both of which start empty,
 * and nothing changes until the mind uses it.
 *
 * Consent first: a stored value that exists but cannot be read as the list (not an array, or an entry the parser would drop) is shown as
 * unreadable and never written over. The parsers are forgiving on purpose (they read what they can); this reader is strict, because a
 * write replaces the whole value and must not lose what someone set by hand.
 *
 * Limits are the parsers' own: NAME_ALLOW_MAX (name-scan.ts) and CUE_HINT_ALWAYS_HERE_MAX (shared/cue-defaults.ts). A name is at most
 * 500 characters, by the schema's ceiling (mcp/input-limits.ts).
 *
 * When a change is read (checked in the code): loadScanThings reads name_allow on every call, so the dry run, thread tagging, the
 * structure lane and the hint see a change at once. The night's name pass builds its scanner from the same read, and its fingerprint
 * (scanner.hash) includes the allowed names, so a change makes its next run read the older rows again (daemon/name-pass.ts). The hint
 * reads the always-here list on every message.
 *
 * Two calls at the same moment from one mind could each read the list before the other writes; the last write wins. A mind does not
 * normally make them.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { dbOf } from "../../db";
import { NAME_ALLOW_KEY, loadScanThings } from "../../memory/name-links";
import { NAME_ALLOW_MAX, nameKey, type CaseRule } from "../../memory/name-scan";
import { CUE_HINT_ALWAYS_HERE_MAX } from "../../shared/cue-defaults";
import { readCueMode } from "../../shared/cue-hint";
import {
  GRAPH_NAMES_DESCRIPTION, GRAPH_NAMES_PARAMS, NAMES_ALLOW_ABSENT, NAMES_ALLOW_ADDED, NAMES_ALLOW_CHANGED, NAMES_ALLOW_EMPTY,
  NAMES_ALLOW_ENTRY, NAMES_ALLOW_HEADING, NAMES_ALLOW_HOW_TO_WIDEN, NAMES_ALLOW_IS_SELF, NAMES_ALLOW_REMOVED, NAMES_ALLOW_SAME,
  NAMES_ALLOW_STILL_SKIPPED, NAMES_ALLOW_WHEN, NAMES_ALWAYS_ABSENT, NAMES_ALWAYS_ADDED, NAMES_ALWAYS_EMPTY, NAMES_ALWAYS_HEADING,
  NAMES_ALWAYS_ID, NAMES_ALWAYS_NAME, NAMES_ALWAYS_NO_MATCH, NAMES_ALWAYS_NO_THING, NAMES_ALWAYS_REMOVED, NAMES_ALWAYS_SAME,
  NAMES_ALWAYS_WHEN, NAMES_BAD_CASE, NAMES_BAD_ID, NAMES_CANNOT_WRITE, NAMES_CUE_MODE, NAMES_FULL, NAMES_LIST_HEADING, NAMES_NEEDS_NAME,
  NAMES_NEEDS_ONE, NAMES_UNKNOWN_ACTION, NAMES_UNREADABLE,
} from "../../voice/graph";

export const ALWAYS_HERE_KEY = "cue_hint_always_here";

interface AllowEntry { name: string; case: CaseRule }
type AlwaysEntry = { name: string } | { id: number };

/** A stored list: no row, a list read in full, or a value that is there and cannot be read as the list. */
type Stored<T> = { state: "none" } | { state: "ok"; entries: T[] } | { state: "unreadable" };

async function readRaw(env: Env, key: string): Promise<{ present: false } | { present: true; value: unknown } | { present: true; unreadable: true }> {
  const row = await dbOf(env).one<{ v: string | null }>(`SELECT value::text AS v FROM mind_settings WHERE key = $1`, [key]);
  if (!row) return { present: false };
  try {
    return { present: true, value: JSON.parse(String(row.v)) as unknown };
  } catch {
    return { present: true, unreadable: true };
  }
}

/** The allow list, strictly: every entry must be one parseNameAllow keeps as it is. */
async function readAllow(env: Env): Promise<Stored<AllowEntry>> {
  const raw = await readRaw(env, NAME_ALLOW_KEY);
  if (!raw.present) return { state: "none" };
  if ("unreadable" in raw || !Array.isArray(raw.value)) return { state: "unreadable" };
  const entries: AllowEntry[] = [];
  for (const item of raw.value) {
    const obj = item !== null && typeof item === "object" && !Array.isArray(item) ? (item as { name?: unknown; case?: unknown }) : null;
    const name = typeof item === "string" ? item : obj && typeof obj.name === "string" ? obj.name : null;
    if (name === null || !nameKey(name)) return { state: "unreadable" };
    const rule = obj ? obj.case : undefined;
    if (rule !== undefined && rule !== "any" && rule !== "capital") return { state: "unreadable" };
    entries.push({ name: name.trim(), case: rule === "capital" ? "capital" : "any" });
  }
  return { state: "ok", entries };
}

/** The always-here list, strictly: every entry a name with letters or a positive whole number. */
async function readAlways(env: Env): Promise<Stored<AlwaysEntry>> {
  const raw = await readRaw(env, ALWAYS_HERE_KEY);
  if (!raw.present) return { state: "none" };
  if ("unreadable" in raw || !Array.isArray(raw.value)) return { state: "unreadable" };
  const entries: AlwaysEntry[] = [];
  for (const item of raw.value) {
    if (typeof item === "string" && nameKey(item)) entries.push({ name: item.trim() });
    else if (typeof item === "number" && Number.isSafeInteger(item) && item > 0) entries.push({ id: item });
    else return { state: "unreadable" };
  }
  return { state: "ok", entries };
}

async function writeList(env: Env, key: string, entries: unknown[]): Promise<void> {
  await dbOf(env).exec(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(entries)],
  );
}

/** The allow list with each name once (by how the scanner compares), the stricter rule standing, in first-seen order. */
function dedupeAllow(entries: readonly AllowEntry[]): AllowEntry[] {
  const out = new Map<string, AllowEntry>();
  for (const e of entries) {
    const key = nameKey(e.name);
    const had = out.get(key);
    if (!had) out.set(key, { ...e });
    else if (e.case === "capital") had.case = "capital";
  }
  return [...out.values()];
}

const asName = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** The live things as the scanner reads them: names and aliases by comparison key, and the self's names. */
async function liveNames(env: Env): Promise<{ keys: Set<string>; selfKeys: Set<string>; byId: Map<number, string> }> {
  const { things } = await loadScanThings(dbOf(env));
  const keys = new Set<string>();
  const selfKeys = new Set<string>();
  const byId = new Map<number, string>();
  for (const t of things) {
    byId.set(t.id, t.name);
    for (const n of [t.name, ...(t.aliases ?? [])]) {
      keys.add(nameKey(n));
      if (t.self) selfKeys.add(nameKey(n));
    }
  }
  return { keys, selfKeys, byId };
}

async function listBoth(env: Env): Promise<string> {
  const [allow, always, live, mode] = await Promise.all([readAllow(env), readAlways(env), liveNames(env), readCueMode(env)]);
  const parts: string[] = [NAMES_LIST_HEADING, ""];
  if (allow.state === "unreadable") parts.push(NAMES_UNREADABLE("allow list"));
  else if (allow.state === "none" || !allow.entries.length) parts.push(NAMES_ALLOW_EMPTY);
  else parts.push(NAMES_ALLOW_HEADING(allow.entries.length), ...allow.entries.map((e) => NAMES_ALLOW_ENTRY(e.name, e.case)));
  parts.push("");
  if (always.state === "unreadable") parts.push(NAMES_UNREADABLE("always-here list"));
  else if (always.state === "none" || !always.entries.length) parts.push(NAMES_ALWAYS_EMPTY);
  else {
    parts.push(NAMES_ALWAYS_HEADING(always.entries.length));
    for (const e of always.entries) {
      parts.push("name" in e ? NAMES_ALWAYS_NAME(e.name, live.keys.has(nameKey(e.name))) : NAMES_ALWAYS_ID(e.id, live.byId.get(e.id) ?? null));
    }
  }
  parts.push("", NAMES_CUE_MODE(mode));
  return parts.join("\n");
}

async function allowAction(env: Env, params: Record<string, unknown>, add: boolean): Promise<string> {
  const name = asName(params.name);
  if (!name) return NAMES_NEEDS_NAME;
  const rawCase = params.case;
  if (add && rawCase !== undefined && rawCase !== null && rawCase !== "any" && rawCase !== "capital") return NAMES_BAD_CASE;
  const rule: CaseRule = rawCase === "any" ? "any" : "capital";

  const stored = await readAllow(env);
  if (stored.state === "unreadable") return NAMES_CANNOT_WRITE("allow list");
  const entries = dedupeAllow(stored.state === "ok" ? stored.entries : []);
  const key = nameKey(name);
  const at = entries.findIndex((e) => nameKey(e.name) === key);

  if (!add) {
    if (at < 0) return NAMES_ALLOW_ABSENT(name);
    const [gone] = entries.splice(at, 1);
    await writeList(env, NAME_ALLOW_KEY, entries);
    return `${NAMES_ALLOW_REMOVED(gone.name)}\n${NAMES_ALLOW_WHEN}`;
  }

  let said: string;
  if (at >= 0) {
    const was = entries[at].case;
    if (was === rule) return NAMES_ALLOW_SAME(entries[at].name, rule);
    said = NAMES_ALLOW_CHANGED(entries[at].name, was, rule);
    entries[at] = { name: entries[at].name, case: rule };
  } else {
    if (entries.length >= NAME_ALLOW_MAX) return NAMES_FULL("allow list", NAME_ALLOW_MAX);
    said = NAMES_ALLOW_ADDED(name, rule);
    entries.push({ name, case: rule });
  }
  await writeList(env, NAME_ALLOW_KEY, entries);

  const out = [said];
  if (rule === "capital") out.push(NAMES_ALLOW_HOW_TO_WIDEN);
  const live = await liveNames(env);
  if (live.selfKeys.has(key)) out.push(NAMES_ALLOW_IS_SELF(name));
  out.push(NAMES_ALLOW_STILL_SKIPPED, NAMES_ALLOW_WHEN);
  return out.join("\n");
}

async function alwaysAction(env: Env, params: Record<string, unknown>, add: boolean): Promise<string> {
  const name = asName(params.name);
  const hasId = params.thing_id !== undefined && params.thing_id !== null;
  if (name !== null && hasId) return NAMES_NEEDS_ONE;
  if (name === null && !hasId) return params.name !== undefined && params.name !== null ? NAMES_NEEDS_NAME : NAMES_NEEDS_ONE;
  let id = 0;
  if (hasId) {
    const n = params.thing_id;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return NAMES_BAD_ID;
    id = n;
  }

  const stored = await readAlways(env);
  if (stored.state === "unreadable") return NAMES_CANNOT_WRITE("always-here list");
  // Dedupe by how the hint compares: a name by nameKey, an id as itself; the mind's own spelling is kept.
  const seen = new Set<string>();
  const entries: AlwaysEntry[] = [];
  for (const e of stored.state === "ok" ? stored.entries : []) {
    const k = "name" in e ? `n:${nameKey(e.name)}` : `i:${e.id}`;
    if (!seen.has(k)) { seen.add(k); entries.push(e); }
  }
  const wanted = name !== null ? `n:${nameKey(name)}` : `i:${id}`;
  const at = entries.findIndex((e) => ("name" in e ? `n:${nameKey(e.name)}` : `i:${e.id}`) === wanted);
  const stand = (e: AlwaysEntry | null): string => (name !== null ? `'${e && "name" in e ? e.name : name}'` : `thing #${id}`);

  if (!add) {
    if (at < 0) return NAMES_ALWAYS_ABSENT(stand(null));
    const [gone] = entries.splice(at, 1);
    await writeList(env, ALWAYS_HERE_KEY, entries.map((e) => ("name" in e ? e.name : e.id)));
    return `${NAMES_ALWAYS_REMOVED(stand(gone))}\n${NAMES_ALWAYS_WHEN}`;
  }
  if (at >= 0) return NAMES_ALWAYS_SAME(stand(entries[at]));
  if (entries.length >= CUE_HINT_ALWAYS_HERE_MAX) return NAMES_FULL("always-here list", CUE_HINT_ALWAYS_HERE_MAX);
  entries.push(name !== null ? { name } : { id });
  await writeList(env, ALWAYS_HERE_KEY, entries.map((e) => ("name" in e ? e.name : e.id)));

  const live = await liveNames(env);
  const out = [NAMES_ALWAYS_ADDED(stand(null))];
  if (name !== null && !live.keys.has(wanted.slice(2))) out.push(NAMES_ALWAYS_NO_MATCH);
  if (name === null && !live.byId.has(id)) out.push(NAMES_ALWAYS_NO_THING);
  out.push(NAMES_ALWAYS_WHEN);
  return out.join("\n");
}

export async function handleGraphNames(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = params.action;
  switch (action) {
    case "list": return listBoth(env);
    case "allow": return allowAction(env, params, true);
    case "unallow": return allowAction(env, params, false);
    case "always_here": return alwaysAction(env, params, true);
    case "not_always_here": return alwaysAction(env, params, false);
    default: return NAMES_UNKNOWN_ACTION(String(action ?? ""));
  }
}

export const GRAPH_NAMES_TOOL: MCPToolDefinition = {
  name: "graph_names",
  description: GRAPH_NAMES_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "allow", "unallow", "always_here", "not_always_here"], description: GRAPH_NAMES_PARAMS.action },
      name: { type: "string", description: GRAPH_NAMES_PARAMS.name },
      thing_id: { type: "number", description: GRAPH_NAMES_PARAMS.thing_id },
      case: { type: "string", enum: ["capital", "any"], description: GRAPH_NAMES_PARAMS.case },
    },
    required: ["action"],
  },
};
