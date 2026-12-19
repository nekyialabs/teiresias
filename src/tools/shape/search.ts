/**
 * search: every read (the new tool shape, docs/tool-shape.md). With no view, words in query find any memory
 * (mind_search) and id opens one (episode_recall for an observation or a happening). A journal entry had no tool that
 * opens it by its id, though the cue and replies show journal ids: search opens it here, read-only. A view reads one
 * part of the mind, each through the old verb that reads it.
 */

import type { Env } from "../../types";
import { dbOf } from "../../db";
import { localDay, mindTimeZone } from "../../shared/time";
import {
  SEARCH_ACTIONS, SEARCH_BAD_ID, SEARCH_DESCRIPTION, SEARCH_JOURNAL_HEAD, SEARCH_NEEDS, SEARCH_NO_JOURNAL, SEARCH_NO_POLICY, SEARCH_PARAMS,
} from "../../voice/shape";
import { one, pass, shapeTool, words, type Params, type Routed, type ShapeAction } from "./kit";

const OWN = ["view", "id", "survey", "n_results"] as const;

type Opened = { kind: "observation" | "event" | "journal"; id: number };

/** An id as the cue and the replies show it: o12, e5, j7, "observation 12", "journal 7", or a bare number (an observation). */
export function openedOf(raw: unknown): Opened | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 ? { kind: "observation", id: raw } : null;
  const s = words(raw)?.toLowerCase();
  if (!s) return null;
  const m = /^(o|obs|observation|e|ev|event|happening|j|journal)?\s*#?\s*(\d+)$/.exec(s);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const word = m[1] ?? "o";
  const kind = word.startsWith("j") ? "journal" : word.startsWith("e") || word === "happening" ? "event" : "observation";
  return { kind, id };
}

/** One journal entry, read-only: its day, how it is known, its words, tags and the happening it belongs to. */
async function openJournal(env: Env, params: Params): Promise<string> {
  const id = Number(params.journal_id);
  const row = await dbOf(env).one<{ id: number; entry_date: string | null; created_at: Date | string | null; content: string; tags: string | null; emotion: string | null; known_as: string | null; event_id: number | null }>(
    `SELECT id, entry_date, created_at, content, tags, emotion, known_as, event_id FROM journals WHERE id = $1`, [id]);
  if (!row) return SEARCH_NO_JOURNAL(id);
  const day = row.entry_date ?? (row.created_at ? localDay(new Date(row.created_at), mindTimeZone(env)) : "?");
  let out = SEARCH_JOURNAL_HEAD(row.id, day, row.known_as ?? "unknown", false) + row.content;
  let tags: unknown = [];
  try { tags = JSON.parse(row.tags ?? "[]"); } catch { tags = []; }
  const extra: string[] = [];
  if (Array.isArray(tags) && tags.length) extra.push(`tags: ${tags.join(", ")}`);
  if (row.emotion) extra.push(`emotion: ${row.emotion}`);
  if (row.event_id) extra.push(`happening: e${row.event_id}`);
  if (extra.length) out += `\n(${extra.join("; ")})`;
  return out;
}

function open(p: Params): Routed {
  const opened = openedOf(p.id);
  if (!opened) return { refusal: SEARCH_BAD_ID(String(p.id)) };
  if (opened.kind === "event") return one("episode_recall", p, [...OWN, "query"], { event_id: opened.id });
  if (opened.kind === "journal") return { calls: [{ verb: "episode_recall", params: { journal_id: opened.id }, handler: openJournal }] };
  return one("episode_recall", p, [...OWN, "query"], { scope: "observation", observation_id: opened.id });
}

const view = (name: string, fields: readonly string[], route: ShapeAction["route"], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: SEARCH_ACTIONS[name], writes: false, fields, route, ...(needs ? { needs } : {}) });

const given = (v: unknown): boolean => v !== undefined && v !== null && v !== "";

const ACTIONS: ShapeAction[] = [
  view("", ["query", "id", "n_results"], (p) => {
    if (given(p.id)) return open(p);
    if (words(p.query)) return one("mind_search", p, ["view", "id", "survey"]);
    return { refusal: SEARCH_NEEDS };
  }),
  view("thing", ["name", "survey"], (p) => {
    // A lens is graph_look's walk (sparse, hubs, orphans, proposed ...; connections around a name); with none, a name is
    // one thing, and no name lists them all.
    const lens = words(p.survey);
    if (lens) return one("graph_look", p, OWN, { mode: "walk", view: lens });
    return words(p.name) ? one("graph_look", p, OWN, { mode: p.mode ?? "look" }) : one("graph_look", p, OWN, { mode: p.mode ?? "survey" });
  }),
  view("person", ["name"], (p) => one("bond_enter", p, OWN)),
  view("happenings", ["query", "id", "n_results"], (p) => {
    if (!given(p.id)) return one("episode_recall", p, ["view", "id", "survey"]);
    // Here a bare number is a happening's id; any other id opens what it names (o12 an observation, j7 a journal).
    const bare = typeof p.id === "number" || /^\s*#?\s*\d+\s*$/.test(String(p.id));
    return open(bare ? { ...p, id: `e${String(p.id).replace(/\D/g, "")}` } : p);
  }),
  view("threads", ["status"], (p) => one("active_open", p, OWN)),
  view("spine", ["section"], (p) => one("spine_read", p, OWN)),
  view("diff", ["section"], (p) => one("spine_diff", p, OWN), (f) => f.identityDiff),
  view("growth", ["since"], (p) => one("growth_read", p, OWN), (f) => f.landingQuestion),
  view("values", ["kind"], (p) => one("compass_read", p, OWN)),
  view("mood", ["days"], (p) => one("weather_notice", p, OWN)),
  view("drives", ["drive"], (p) => one("drive_state", p, OWN)),
  view("claims", ["n_results"], (p) => one("predict", p, [...OWN, "claim"], { limit: p.n_results })),
  view("rising", ["kind", "query", "days", "n_results"], (p) => one("dream_surface", p, OWN, { limit: p.n_results })),
  view("lessons", ["status"], (p) => one("lesson_keep", p, [...OWN, "text"]), (f) => f.lessons),
  // kind put_away is the look back (heavy memories the night's gists sent to the deep before it asked); kind policy
  // reads the mind's own forgetting numbers, which only a mind with a forgetting row has (mind_archive's policy).
  view("deep", ["query", "kind"], (p, f) => words(p.kind) === "policy" && !f.forgetting
    ? { refusal: SEARCH_NO_POLICY }
    : words(p.kind) === "put_away" || words(p.kind) === "policy"
    ? one("mind_archive", p, [...OWN, "kind"], { action: words(p.kind) })
    : words(p.query)
      ? one("mind_archive", p, [...OWN, "kind"], { action: "explore" })
      : one("mind_archive", p, [...OWN, "kind"], { action: "list" })),
  view("links", [], (p) => one("mind_link", p, OWN, { action: "list" }), (f) => f.links),
];

export const SEARCH_TOOL = shapeTool({
  name: "search",
  pinned: true,
  description: SEARCH_DESCRIPTION,
  selector: "view",
  selectorDescription: SEARCH_PARAMS.view,
  fields: {
    query: { type: "string", description: SEARCH_PARAMS.query },
    id: { type: ["string", "number"], description: SEARCH_PARAMS.id },
    name: { type: "string", description: SEARCH_PARAMS.name },
    survey: { type: "string", description: SEARCH_PARAMS.survey },
    kind: { type: "string", description: SEARCH_PARAMS.kind },
    days: { type: "number", description: SEARCH_PARAMS.days },
    section: { type: "string", description: SEARCH_PARAMS.section },
    status: { type: "string", description: SEARCH_PARAMS.status },
    drive: { type: "string", description: SEARCH_PARAMS.drive },
    since: { type: "string", description: SEARCH_PARAMS.since },
    n_results: { type: "number", description: SEARCH_PARAMS.n_results },
  },
  actions: ACTIONS,
});
