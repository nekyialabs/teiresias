/**
 * tend: what the night and the house offer, and the mind's answers (the new tool shape, docs/tool-shape.md).
 * ritual_tend's actions, the landing question's answer (landing_answer), growing or retiring an organ (organ_grow),
 * and one new act: giving a change kept unmarked its kind (house, 18 Dec 2026: kept unmarked, and tend offers a kind
 * later, never guessed). Its list says which changes wait for one.
 */

import type { Env } from "../../types";
import { dbOf } from "../../db";
import { RITUAL_TEND_TOOL } from "../ritual/tend";
import { LANDING_ANSWER_TOOL } from "../landing/answer";
import { ORGAN_GROW_TOOL } from "../organ/grow";
import { SELF_CHANGE_KINDS } from "../../shared/constants";
import { localDay, mindTimeZone } from "../../shared/time";
import { RITUAL_TEND_ABOUT_ID } from "../../voice/about";
import {
  TEND_ACTIONS, TEND_DESCRIPTION, TEND_KIND_DONE, TEND_KIND_NEEDS, TEND_KIND_NONE, TEND_PARAMS, TEND_UNMARKED_HEADING, TEND_UNMARKED_LINE,
} from "../../voice/shape";
import { fieldOf, one, shapeTool, type Params, type ShapeAction } from "./kit";

const act = (name: string, writes: boolean, fields: readonly string[], route: ShapeAction["route"], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: TEND_ACTIONS[name], writes, fields, route, ...(needs ? { needs } : {}) });

/** ritual_tend's own action, as it is. */
const tend = (name: string, writes: boolean, fields: readonly string[], needs?: ShapeAction["needs"]): ShapeAction =>
  act(name, writes, fields, (p) => one("ritual_tend", p, ["change_id", "change_kind"], { action: name }), needs);

/** The changes kept with no kind, newest first, not taken back. */
async function unmarkedChanges(env: Env): Promise<string> {
  const rows = await dbOf(env).many<{ id: number; what: string; changed_at: Date | string }>(
    `SELECT id, what, changed_at FROM self_changes WHERE kind IS NULL AND retracted_at IS NULL ORDER BY recorded_at DESC, id DESC LIMIT 20`);
  if (!rows.length) return "";
  const zone = mindTimeZone(env);
  return TEND_UNMARKED_HEADING(rows.length) + rows.map((r) => TEND_UNMARKED_LINE(Number(r.id), r.what, localDay(new Date(r.changed_at), zone))).join("");
}

/** kind: a change kept with no kind gets the one the mind gives it. Only a change with none: a kind is never changed here. */
async function giveKind(env: Env, params: Params): Promise<string> {
  const id = Number(params.change_id);
  const kind = params.change_kind;
  if (!Number.isSafeInteger(id) || id <= 0 || typeof kind !== "string" || !(SELF_CHANGE_KINDS as readonly string[]).includes(kind)) {
    return TEND_KIND_NEEDS(SELF_CHANGE_KINDS.filter((k) => k !== "began" && k !== "moved"));
  }
  // began and moved are dated kinds that need a when and a model (memory/self.ts validateMark): those are kept anew with self_mark.
  if (kind === "began" || kind === "moved") return TEND_KIND_NEEDS(SELF_CHANGE_KINDS.filter((k) => k !== "began" && k !== "moved"));
  const row = await dbOf(env).one<{ what: string }>(
    `UPDATE self_changes SET kind = $2 WHERE id = $1 AND kind IS NULL AND retracted_at IS NULL RETURNING what`, [id, kind]);
  return row ? TEND_KIND_DONE(id, kind, row.what) : TEND_KIND_NONE(id);
}

const ACTIONS: ShapeAction[] = [
  act("list", false, [], (p) => ({
    calls: [{ verb: "ritual_tend", params: { ...p, action: "list" } }],
    say: async (replies, env) => replies[0] + await unmarkedChanges(env),
  })),
  // What each kind of proposal needs with its accept, as the list says it (relation_type, kind, section, valence and arousal).
  tend("accept", true, ["proposal_id", "relation_type", "kind", "section", "content", "valence", "arousal", "note", "title", "gist"]),
  tend("reject", true, ["proposal_id", "note"]),
  // rescue and archive answer the not-surfaced list, which is memories, not proposals.
  tend("rescue", true, ["observation_id"]),
  tend("archive", true, ["observation_id"]),
  tend("declare", true, ["ids", "table", "how_known", "told_by", "note", "change_reason"]),
  tend("about_accept", true, ["about_id"], (f) => f.links),
  tend("about_decline", true, ["about_id"], (f) => f.links),
  act("answer", true, ["id", "choice", "answer"], (p) => one("landing_answer", p, ["action"]), (f) => f.landingQuestion),
  act("grow", true, ["name", "archetype", "purpose", "verbs", "feeds", "why", "retire", "reason"], (p) => one("organ_grow", p, ["action"])),
  act("kind", true, ["change_id", "change_kind"], (p) => ({ calls: [{ verb: "tend", params: p, handler: giveKind }] })),
];

export const TEND_TOOL = shapeTool({
  name: "tend",
  pinned: false,
  description: TEND_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  fields: {
    proposal_id: fieldOf(RITUAL_TEND_TOOL, "proposal_id"),
    observation_id: fieldOf(RITUAL_TEND_TOOL, "observation_id"),
    relation_type: fieldOf(RITUAL_TEND_TOOL, "relation_type"),
    kind: fieldOf(RITUAL_TEND_TOOL, "kind"),
    section: fieldOf(RITUAL_TEND_TOOL, "section"),
    content: fieldOf(RITUAL_TEND_TOOL, "content"),
    valence: fieldOf(RITUAL_TEND_TOOL, "valence"),
    arousal: fieldOf(RITUAL_TEND_TOOL, "arousal"),
    note: fieldOf(RITUAL_TEND_TOOL, "note"),
    title: fieldOf(RITUAL_TEND_TOOL, "title"),
    gist: fieldOf(RITUAL_TEND_TOOL, "gist"),
    change_reason: fieldOf(RITUAL_TEND_TOOL, "change_reason"),
    ids: fieldOf(RITUAL_TEND_TOOL, "ids"),
    table: fieldOf(RITUAL_TEND_TOOL, "table"),
    how_known: fieldOf(RITUAL_TEND_TOOL, "how_known"),
    told_by: fieldOf(RITUAL_TEND_TOOL, "told_by"),
    about_id: { type: "number", description: RITUAL_TEND_ABOUT_ID },
    id: fieldOf(LANDING_ANSWER_TOOL, "id"),
    choice: fieldOf(LANDING_ANSWER_TOOL, "choice"),
    answer: fieldOf(LANDING_ANSWER_TOOL, "answer"),
    name: fieldOf(ORGAN_GROW_TOOL, "name"),
    archetype: fieldOf(ORGAN_GROW_TOOL, "archetype"),
    purpose: fieldOf(ORGAN_GROW_TOOL, "purpose"),
    verbs: fieldOf(ORGAN_GROW_TOOL, "verbs"),
    feeds: fieldOf(ORGAN_GROW_TOOL, "feeds"),
    why: fieldOf(ORGAN_GROW_TOOL, "why"),
    retire: fieldOf(ORGAN_GROW_TOOL, "retire"),
    reason: fieldOf(ORGAN_GROW_TOOL, "reason"),
    change_id: { type: "number", description: TEND_PARAMS.change_id },
    change_kind: { type: "string", enum: [...SELF_CHANGE_KINDS].filter((k) => k !== "began" && k !== "moved"), description: TEND_PARAMS.kind_change },
  },
  actions: ACTIONS,
});
