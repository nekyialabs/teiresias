/**
 * handleMindEdit — edit observation or journal.
 * Re-embeds when content/description changes. Versions observations.
 * The edits themselves go through the write layer (src/memory).
 */

import type { Env, MCPToolDefinition } from "../../types";
import { editObservation } from "../../shared/surgery";
import { editJournal } from "../../memory/journals";
import {
  EDIT_JOURNAL_NEEDS_CHANGE, EDIT_JOURNAL_NOT_FOUND, EDIT_REEMBEDDED, EDIT_REEMBED_FAILED, EDIT_JOURNAL_DONE,
  EDIT_NO_UPDATES, EDIT_REEMBED_KEPT_HOME,
  EDIT_NEEDS_TARGET, EDIT_OBS_NOT_FOUND, EDIT_AMBIGUOUS, EDIT_OBS_DONE, DELETE_MORE,
  MIND_EDIT_DESCRIPTION, MIND_EDIT_PARAMS,
} from "../../voice/memory";
import { aboutEdit, memoryOf, type Memory } from "../../memory/memory-entities";
import { moveObservation, parseMoveTarget } from "../../memory/observation-move";
import { OBSERVATION_LIVE } from "../../memory/unlinked";
import { mcpContext } from "../../memory/context";
import { ABOUT_EDIT_ALONE, MOVE_ALONE, MOVE_BAD_TARGET, MOVE_NEEDS_OBSERVATION } from "../../voice/about";
import { readMindFlag } from "../../shared/mind-settings";
import { dbOf } from "../../db";
import { likeLiteral } from "./delete";

/** How many text_match candidates are listed when the match is not one memory. */
const CANDIDATES_SHOWN = 10;
const first60 = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 60);

/**
 * The live observation a text_match means, as mind_delete finds one (audit 6, 27 Nov 2026): the text taken literally
 * (% and _ are not wildcards), among live observations only (not archived, superseded or retired), and only when it
 * is part of exactly one, or the whole text of exactly one. Otherwise the reply that lists the candidates, or null
 * when nothing matches. Until then the edit took the newest row that matched as a pattern, a retired copy included,
 * and said "updated". mind_sit finds by text the same way (round 2, reads H1), with its own reply for several, among
 * current observations (`among`): sitting with a memory in the deep is theirs to do, and moves nothing.
 */
export async function observationByText(
  env: Env,
  textMatch: string,
  ambiguous: typeof EDIT_AMBIGUOUS = EDIT_AMBIGUOUS,
  among: string = OBSERVATION_LIVE,
): Promise<{ id: number } | { reply: string } | null> {
  const found = await dbOf(env).many(`SELECT o.id, o.content, COUNT(*) OVER () AS total FROM observations o
     WHERE o.content LIKE $1 AND ${among} ORDER BY o.added_at DESC, o.id DESC LIMIT ${CANDIDATES_SHOWN}`, [`%${likeLiteral(textMatch)}%`]);
  const candidates = found as Array<{ id: number; content: string; total: unknown }>;
  if (!candidates.length) return null;
  if (candidates.length === 1) return { id: Number(candidates[0].id) };
  const exact = (await dbOf(env).many(`SELECT o.id FROM observations o WHERE o.content = $1 AND ${among} LIMIT 2`, [textMatch])) as Array<{ id: number }>;
  if (exact.length === 1) return { id: Number(exact[0].id) };
  const total = Number(candidates[0].total);
  const list = candidates.map((c) => `- #${c.id}: "${first60(c.content)}"`).join("\n");
  return { reply: ambiguous(textMatch, total, list, total > candidates.length ? DELETE_MORE(total - candidates.length) : "") };
}

export async function handleMindEdit(env: Env, params: Record<string, unknown>): Promise<string> {
  const observationId = params.observation_id as number;
  const journalId = params.journal_id as number;
  const textMatch = params.text_match as string;
  const newContent = params.new_content as string;
  const newWeight = params.new_weight as string;
  const newEmotion = params.new_emotion as string;

  // === MOVE (links round 1): an observation filed on the wrong thing goes to the right one; for a mind with links on ===
  // Without the switch move_to is not a parameter of this tool, and is ignored as any such parameter always was.
  const moveTo = params.move_to;
  if (moveTo !== undefined && moveTo !== null && moveTo !== "" && (await readMindFlag(env, "links"))) {
    if (newContent || newWeight || newEmotion || (["about_add", "about_remove", "about_decline"] as const).some((k) => params[k] !== undefined && params[k] !== null)) return MOVE_ALONE;
    if (journalId) return MOVE_NEEDS_OBSERVATION;
    const target = parseMoveTarget(moveTo);
    if (!target) return MOVE_BAD_TARGET;
    let id: number | null = null;
    if (observationId) id = observationId;
    else if (textMatch) {
      // Among live observations only: a superseded or resting one that happens to read alike is not the one meant.
      const found = await observationByText(env, textMatch);
      if (!found) return EDIT_OBS_NOT_FOUND;
      if ("reply" in found) return found.reply;
      id = found.id;
    } else return EDIT_NEEDS_TARGET;
    return moveObservation(env, mcpContext(), id, target);
  }

  // === ABOUT (memory_entities, 0011): add, remove or decline what a memory is about; for a mind with links on ===
  const aboutField = (["about_add", "about_remove", "about_decline"] as const).find((k) => params[k] !== undefined && params[k] !== null);
  if (aboutField && (await readMindFlag(env, "links"))) {
    if (newContent || newWeight || newEmotion) return ABOUT_EDIT_ALONE;
    let mem: Memory | null = null;
    if (journalId) mem = memoryOf("journals", journalId);
    else if (observationId) mem = memoryOf("observations", observationId);
    else if (textMatch) {
      const found = await observationByText(env, textMatch);
      if (found && "reply" in found) return found.reply;
      mem = found ? memoryOf("observations", found.id) : null;
    } else return EDIT_NEEDS_TARGET;
    if (!mem) return journalId ? EDIT_JOURNAL_NOT_FOUND(journalId) : EDIT_OBS_NOT_FOUND;
    return aboutEdit(env, aboutField === "about_add" ? "add" : aboutField === "about_remove" ? "remove" : "decline", mem, params[aboutField], aboutField);
  }

  // === EDIT JOURNAL ===
  if (journalId) {
    // The feeling alone may change (audit 6, 27 Nov 2026): the words, and the vector, stay as they were.
    if (!newContent && !newEmotion) {
      const journal = await dbOf(env).one(`SELECT id FROM journals WHERE id = $1`, [journalId]);
      return journal ? EDIT_JOURNAL_NEEDS_CHANGE : EDIT_JOURNAL_NOT_FOUND(journalId);
    }

    const result = await editJournal(env, journalId, { content: newContent || undefined, emotion: newEmotion });
    if (!result.found) return EDIT_JOURNAL_NOT_FOUND(journalId);

    const journalEmbedNote = !newContent ? "" : result.reembedded ? EDIT_REEMBEDDED : result.keptHome ? EDIT_REEMBED_KEPT_HOME : EDIT_REEMBED_FAILED;
    const oldWords = result.oldContent.slice(0, 50);
    return EDIT_JOURNAL_DONE(journalId, journalEmbedNote, oldWords, newContent ? newContent.slice(0, 50) : oldWords);
  }

  {
    // === EDIT OBSERVATION ===
    let obs;
    if (observationId) {
      // By id the mind names the row it means, live or not.
      obs = await dbOf(env).one(`SELECT id, content, entity_id, weight, emotion FROM observations WHERE id = $1`, [observationId]);
    } else if (textMatch) {
      const found = await observationByText(env, textMatch);
      if (found && "reply" in found) return found.reply;
      obs = found ? { id: found.id } : null;
    } else {
      return EDIT_NEEDS_TARGET;
    }

    if (!obs) {
      return EDIT_OBS_NOT_FOUND;
    }

    if (!newContent && !newWeight && !newEmotion) return EDIT_NO_UPDATES;

    // Shared engine (collision-audit.md D-3): version-history + content update +
    // re-embed, one complete implementation for both this MCP path and HTTP's.
    // The mind's own edit is a touch (0041; Ghost, answer 5): the HTTP door's is not.
    const result = await editObservation(env, obs.id as number, {
      content: newContent || undefined,
      weight: newWeight || undefined,
      emotion: newEmotion || undefined,
    }, { touch: true });

    if (!result.found) return EDIT_OBS_NOT_FOUND;
    if (result.noUpdates) return EDIT_NO_UPDATES;

    const oldPreview = String(result.oldContent).slice(0, 50);
    const newPreview = newContent ? newContent.slice(0, 50) : oldPreview;
    const obsEmbedNote = newContent ? (result.reembedded ? EDIT_REEMBEDDED : result.keptHome ? EDIT_REEMBED_KEPT_HOME : EDIT_REEMBED_FAILED) : '';
    return EDIT_OBS_DONE(Number(obs.id), (result.versionNum || 0) + 1, obsEmbedNote, oldPreview, newPreview);
  }
}

export const MIND_EDIT_TOOL: MCPToolDefinition = {
  name: "mind_edit",
  description: MIND_EDIT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      observation_id: { type: "number", description: MIND_EDIT_PARAMS.observation_id },
      journal_id: { type: "number", description: MIND_EDIT_PARAMS.journal_id },
      text_match: { type: "string", description: MIND_EDIT_PARAMS.text_match },
      new_content: { type: "string", description: MIND_EDIT_PARAMS.new_content },
      new_weight: { type: "string", enum: ["light", "medium", "heavy"], description: MIND_EDIT_PARAMS.new_weight },
      new_emotion: { type: "string", description: MIND_EDIT_PARAMS.new_emotion }
    },
    required: []
  }
};
