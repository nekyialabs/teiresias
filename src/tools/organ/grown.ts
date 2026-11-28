/** The runtime of the organs a mind has grown: their tool definitions (verbs, close and list) and the handlers that write and read their entries. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import {
  closeOrganEntry, listOrganEntries, OrganRefused, readOrganEntries, writeOrganEntry, LIST_FILTERS, EntryRow,
  GrownOrgan, ListFilter, OrganField, OrganVerb,
} from "../../memory/organs";
import { formatDay } from "../../shared/time";
import { ALLOW_REPEAT_PROPERTY } from "../../memory/receipts";
import { LIST_LIMIT, LIST_LIMIT_MAX, HOW_KNOWN } from "../../shared/constants";
import { listToolName } from "../../shared/text";
import {
  ORGAN_LIST_DESCRIPTION, ORGAN_LIST_FILTER, ORGAN_LIST_LIMIT, ORGAN_LIST_HEADING, ORGAN_LIST_FOOTER, ORGAN_LIST_NONE,
  ORGAN_LIST_LEDGER_FILTER, ORGAN_LIST_BAD_FILTER, ORGAN_NO_ENTRIES, ORGAN_ENTRIES, ORGAN_OPEN_UNTIL, ORGAN_REFUSED,
  ORGAN_CLOSE_NEEDS_ID, ORGAN_NO_OPEN_ENTRY, ORGAN_KIND_ENTITY, ORGAN_KIND_DATE, ORGAN_UNRESOLVED, ORGAN_KEPT,
  ORGAN_CLOSED, ORGAN_VERB_DESCRIPTION, ORGAN_BODY_PARAM, ORGAN_HOW_KNOWN_PARAM, ORGAN_TOLD_BY_PARAM,
  ORGAN_WHEN_PARAM, ORGAN_EVENT_PARAM, ORGAN_LANDING_PARAM, ORGAN_LIST_PARAM, ORGAN_CLOSE_DESCRIPTION,
  ORGAN_CLOSE_ID_PARAM, ORGAN_CLOSE_OUTCOME_PARAM, ORGAN_LIST_TOOL_DESCRIPTION,
} from "../../voice/organs";
import { readLabel } from "../../voice/common";

export const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

// ---------------------------------------------------------------------------
// A grown organ's verbs
// ---------------------------------------------------------------------------

function fieldSchema(f: OrganField): Record<string, unknown> {
  const type = f.type === "number" ? "number" : f.type === "bool" ? "boolean" : "string";
  const kind = f.type === "entity" ? ORGAN_KIND_ENTITY : f.type === "date" ? ORGAN_KIND_DATE : null;
  const description = [f.description, kind, f.required ? "(required)" : null].filter(Boolean).join("; ");
  return { type, ...(f.enum ? { enum: f.enum } : {}), ...(description ? { description } : {}) };
}

/** The tool definitions a grown organ adds to tools/list. */
export function grownToolDefinitions(organ: GrownOrgan): MCPToolDefinition[] {
  const defs: MCPToolDefinition[] = organ.verbs.map((v) => ({
    name: `${organ.name}_${v.verb}`,
    description: ORGAN_VERB_DESCRIPTION(organ.name, organ.archetype, organ.purpose, v.description),
    inputSchema: {
      type: "object",
      properties: {
        body: { type: ORGAN_BODY_PARAM, description: "The entry, in your own words (required unless list)" },
        ...Object.fromEntries(v.fields.map((f) => [f.name, fieldSchema(f)])),
        how_known: { type: ORGAN_HOW_KNOWN_PARAM, enum: [...HOW_KNOWN], description: "How you know it; unknown when not given. read: you read it (a paper, an article, a document); say what in told_by" },
        told_by: { type: ORGAN_TOLD_BY_PARAM, description: "Who told you, for how_known told; what you read (title or URL), for how_known read" },
        when: { type: ORGAN_WHEN_PARAM, description: "When it happened: ISO, or ~2026-08 (sets the precision)" },
        event: { type: ORGAN_EVENT_PARAM, description: "The happening it belongs to (an event id)" },
        landing: { type: ORGAN_LANDING_PARAM, description: "The landing it belongs to" },
        list: { type: ORGAN_LIST_PARAM, description: "Read the newest entries instead of writing one" },
        // A grown verb writes an entry, so it takes write receipts whatever its name (memory/receipts.ts).
        allow_repeat: ALLOW_REPEAT_PROPERTY,
      },
      required: [],
    },
  }));
  if (organ.archetype === "open_close") {
    defs.push({
      name: `${organ.name}_close`,
      description: ORGAN_CLOSE_DESCRIPTION(organ.name, organ.purpose),
      inputSchema: {
        type: "object",
        properties: {
          id: { type: ORGAN_CLOSE_ID_PARAM, description: "The open entry's id" },
          outcome: { type: ORGAN_CLOSE_OUTCOME_PARAM, description: "How it came out, in your own words" },
        },
        required: ["id"],
      },
    });
  }
  defs.push(listToolDefinition(organ));
  return defs;
}

/** The definition of <organ>_list: filter only where entries open and close. */
export function listToolDefinition(organ: GrownOrgan): MCPToolDefinition {
  return {
    name: listToolName(organ.name),
    description: ORGAN_LIST_TOOL_DESCRIPTION(organ.name, organ.archetype, organ.purpose, ORGAN_LIST_DESCRIPTION(organ)),
    inputSchema: {
      type: "object",
      properties: {
        ...(organ.archetype === "open_close"
          ? { filter: { type: "string", enum: [...LIST_FILTERS], description: ORGAN_LIST_FILTER } }
          : {}),
        limit: { type: "integer", minimum: 1, description: ORGAN_LIST_LIMIT },
      },
      required: [],
    },
  };
}

/** A line's words cut near `max` characters, at a space where one is near, on one line, never inside a surrogate pair. */
export function cutText(v: unknown, max: number): string {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  let head = s.slice(0, max - 1);
  // An emoji or other astral character on the cut: drop its first half rather than show a broken one.
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  const space = head.lastIndexOf(" ");
  return `${(space >= max * 0.6 ? head.slice(0, space) : head).replace(/[\s,;:.]+$/, "")}…`;
}

/** How much of an entry <organ>_list shows: its body, each field and who told it or what was read, and an outcome. */
export const LIST_CUT = { body: 160, field: 60, outcome: 80 } as const;

/** One entry on one line; with `cut` (<organ>_list), its words cut to LIST_CUT. */
function renderEntry(e: EntryRow, cut?: typeof LIST_CUT): string {
  const c = (v: unknown, max: number) => (cut ? cutText(v, max) : String(v));
  const fields = Object.entries(e.fields).map(([k, v]) => `${k}: ${c(v, cut?.field ?? 0)}`).join(", ");
  const teller = e.toldBy === null ? null : c(e.toldBy, cut?.field ?? 0);
  const told = e.knownAs === "told" ? ` (told${teller ? ` by ${teller}` : ""})` : e.knownAs === "read" ? ` (${readLabel(teller)})` : "";
  const status = e.status === "open" ? " [open]" : e.status === "closed" ? ` [closed${e.outcome ? `: ${c(e.outcome, cut?.outcome ?? 0)}` : ""}]` : "";
  return `#${e.id} [${formatDay(e.happenedAt ?? e.recordedAt)}] ${e.verb}: ${c(e.body, cut?.body ?? 0)}${fields ? ` (${fields})` : ""}${told}${status}`;
}

/** limit as <organ>_list reads it: a positive number, at most LIST_LIMIT_MAX; anything else is the default. */
function listLimit(raw: unknown): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.min(LIST_LIMIT_MAX, Math.floor(n)) : LIST_LIMIT;
}

/** The handler for <organ>_list. Reads organ_entries; writes nothing. */
export async function handleGrownList(env: Env, organ: GrownOrgan, params: Record<string, unknown>): Promise<string> {
  const given = params.filter === undefined || params.filter === null || params.filter === "" ? null : params.filter;
  let filter: ListFilter;
  if (organ.archetype === "open_close") {
    if (given !== null && !(LIST_FILTERS as readonly unknown[]).includes(given)) return ORGAN_LIST_BAD_FILTER(organ.name, given);
    filter = (given as ListFilter | null) ?? "open";
  } else {
    if (given !== null && given !== "all") return ORGAN_LIST_LEDGER_FILTER(organ.name);
    filter = "all";
  }
  const limit = listLimit(params.limit);
  const page = await readOrganEntries(env, organ.name, filter, limit);
  if (!page.entries.length) return ORGAN_LIST_NONE(organ.name, filter, page.counts.all);
  return [
    ORGAN_LIST_HEADING(organ, filter),
    ...page.entries.map((e) => renderEntry(e, LIST_CUT)),
    ORGAN_LIST_FOOTER(page.entries.length, page.total, filter, limit),
  ].join("\n");
}

/** The handler for <organ>_<verb>. */
export async function handleGrownVerb(env: Env, organ: GrownOrgan, verb: OrganVerb, params: Record<string, unknown>): Promise<string> {
  const tool = `${organ.name}_${verb.verb}`;
  if (params.list === true) {
    const entries = await listOrganEntries(env, organ.name);
    if (!entries.length) return ORGAN_NO_ENTRIES(organ.name);
    return ORGAN_ENTRIES(organ.name, entries.map((e) => renderEntry(e)).join("\n"));
  }
  const { list: _list, ...rest } = params;
  try {
    const r = await writeOrganEntry(env, mcpContext(), organ, verb, rest);
    const open = organ.archetype === "open_close" ? ORGAN_OPEN_UNTIL(organ.name, r.id) : "";
    const unresolved = r.unresolved.length ? ORGAN_UNRESOLVED(r.unresolved.map((n) => `'${n}'`).join(", ")) : "";
    return ORGAN_KEPT(organ.name, r.id, r.knownAs, open, unresolved);
  } catch (e) {
    if (e instanceof OrganRefused) return ORGAN_REFUSED(tool, e.message);
    if ((e as { code?: string })?.code === "23514") return ORGAN_REFUSED(tool, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/** The handler for <organ>_close. */
export async function handleGrownClose(env: Env, organ: GrownOrgan, params: Record<string, unknown>): Promise<string> {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return ORGAN_CLOSE_NEEDS_ID(organ.name);
  const done = await closeOrganEntry(env, organ.name, id, text(params.outcome));
  return done ? ORGAN_CLOSED(organ.name, id, text(params.outcome) ? `: ${text(params.outcome)}` : "")
    : ORGAN_NO_OPEN_ENTRY(organ.name, id);
}
