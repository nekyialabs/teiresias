/**
 * handleMindFeelToward — relational state CRUD.
 * Record/read/clear/retract feelings toward specific people.
 *
 * clear deletes (the feeling was wrong; Mary: surgical delete is crucial),
 * and the delete takes its affect projection with it. retract keeps the row
 * and marks it (the feeling changed; Simon, 26 Sep: "I'll use retract when
 * a feeling changed rather than was wrong"), so readers stop counting it as
 * current while the history keeps it. Recording goes through the write
 * layer (src/memory/affect.ts), which enriches the affect row in the same
 * transaction.
 *
 * A name merged away (0050) reaches the feelings of the entity it went into,
 * since person_entity_id finds that entity by it, for record, read, clear
 * and retract alike; each reply says so (memory/aliases.ts; review R5B-1).
 * The predicate stays PERSON_MATCH with the name as written, so a feeling
 * kept under the old spelling that links nowhere is still shown and
 * cleared. A read names the entity it went into, as every lookup by a name
 * merged away does (MERGED_NAME_READ; Ghost, 5 Oct); the rest say what was
 * written (MERGED_NAME_ATTACHED).
 */

import type { Env } from "../../types";
import { mcpContext } from "../../memory/context";
import { deleteRecorded } from "../../memory/removals";
import { dropLinksOf } from "../../memory/links";
import { withTx } from "../../memory/tx";
import { logFeelingToward, retractFeelings } from "../../memory/affect";
import { mergedInto } from "../../memory/aliases";
import { MERGED_NAME_ATTACHED, MERGED_NAME_READ } from "../../voice/memory";
import {
  FEEL_NEEDS_PERSON, FEEL_CLEARED, FEEL_DELETED, FEEL_NO_ENTRY, FEEL_NOTHING_RETRACTED, FEEL_NOTHING_CHANGED,
  FEEL_NO_CURRENT, FEEL_NONE_RECORDED, FEEL_HEADING, FEEL_RECORDED,
} from "../../voice/bonds";
import { dbOf } from "../../db";
import { refused } from "../../shared/call-trace";

// Which rows are "toward person": by link (0028), with the name for rows that
// have none, the same predicate bond_enter and /api/bonds use, for read,
// clear, clear_id and retract alike, so every row shown can be removed.
// The person is bound twice, at `first` and the next position.
const personMatch = (first: number) => `(entity_id = (SELECT person_entity_id($${first})) OR (entity_id IS NULL AND person = $${first + 1}))`;

/**
 * Delete the feelings `where` finds, recorded in the removals ledger (0038)
 * as one row (`rowId`, or a batch), and the links from each of them with
 * them (memory/links.ts dropLinksOf; Simon, 5 Oct, answer 11), in one
 * transaction. Returns how many feelings went.
 */
async function clearRecorded(env: Env, where: string, binds: unknown[], rowId: number | null): Promise<number> {
  return withTx(env, async (tx) => {
    const going = (await tx.many(`SELECT id FROM relational_state WHERE ${where} FOR UPDATE`, binds))
      .map((r) => Number((r as { id: unknown }).id));
    await dropLinksOf(tx, "relational_state", going, "self");
    return deleteRecorded(tx, `DELETE FROM relational_state WHERE ${where}`, binds, { table: "relational_state", rowId, actor: "self" });
  });
}

/**
 * `recorded`, when given, collects the id of each feeling this call records
 * (a because links from it, batch L); nothing else changes.
 */
export async function handleMindFeelToward(env: Env, params: Record<string, unknown>, recorded: number[] = []): Promise<string> {
  const person = params.person as string;
  const feeling = params.feeling as string;
  const intensity = params.intensity as string;

  if (!person) {
    return refused(FEEL_NEEDS_PERSON);
  }
  // Who the replies name: the name as written, and where it went when it was merged away.
  const merged = await mergedInto(env, person);
  const who = merged ? `${person}${MERGED_NAME_ATTACHED(merged)}` : person;

  // Clear all relational state for this person
  const clear = params.clear as boolean;
  const clearId = params.clear_id as number;

  if (clear) {
    // Recorded in the removals ledger (0038), with the links of each
    // feeling, in one transaction.
    const n = await clearRecorded(env, personMatch(1), [person, person], null);
    return FEEL_CLEARED(n, who);
  }

  if (clearId) {
    const n = await clearRecorded(env, `id = $1 AND ${personMatch(2)}`, [clearId, person, person], clearId);
    return n > 0
      ? FEEL_DELETED(clearId, who)
      : FEEL_NO_ENTRY(clearId, who);
  }

  const retract = params.retract === true;
  // Some clients send numbers as strings ("12"): coerced, and anything that
  // is not an entry id is refused rather than read as no retract at all.
  let retractId: number | undefined;
  if (params.retract_id != null && params.retract_id !== "") {
    retractId = Number(params.retract_id);
    if (!Number.isInteger(retractId) || retractId <= 0) {
      return refused(`remember: retract_id must be an entry id, not ${JSON.stringify(params.retract_id)}. Nothing changed.`);
    }
  }
  if (retract || retractId !== undefined) {
    const note = typeof params.note === "string" && params.note.trim() ? params.note.trim() : null;
    const ids = await retractFeelings(env, { person, id: retractId, note });
    // Nothing changed only when nothing was retracted and nothing recorded.
    const unchanged = feeling ? FEEL_NOTHING_RETRACTED : FEEL_NOTHING_CHANGED;
    let out: string;
    if (!ids.length) {
      out = retractId !== undefined
        ? `No current feeling #${retractId} toward ${who} to retract (already retracted, cleared, or not theirs). ${unchanged}`
        : FEEL_NO_CURRENT(who, unchanged);
    } else {
      const which = ids.map((id) => `#${id}`).join(", ");
      out = `Retracted ${ids.length} feeling${ids.length === 1 ? "" : "s"} toward ${who} (${which})${note ? `: ${note}` : ""}. ` +
        `Kept in the history, marked retracted, no longer read as current.`;
    }
    // The feeling changed into this one: retracted first, so the new
    // feeling is never among what was retracted.
    if (feeling) out += `\n${await recordFeeling(env, person, feeling, intensity, recorded, who)}`;
    return out;
  }

  // If feeling provided, record new state
  if (feeling) return recordFeeling(env, person, feeling, intensity, recorded, who);

  // Otherwise, read current state for this person
  const states = await dbOf(env).many(
    `SELECT id, feeling, intensity, timestamp, retracted_at, retraction_note FROM relational_state WHERE ${personMatch(1)} ORDER BY timestamp DESC LIMIT 10`,
    [person, person],
  );

  // A read names whom it read: the entity a name merged away went into.
  const read = merged ? `${merged.name}${MERGED_NAME_READ(merged)}` : person;
  if (!states.length) {
    return FEEL_NONE_RECORDED(read);
  }

  let output = FEEL_HEADING(read);
  for (const s of states) {
    output += `- #${s.id} **${s.feeling}** (${s.intensity}) — ${s.timestamp}`;
    if (s.retracted_at) output += ` · retracted ${s.retracted_at}${s.retraction_note ? `: ${s.retraction_note}` : ""}`;
    output += "\n";
  }
  return output;
}

/** who: the person as the reply names them (handleMindFeelToward). */
async function recordFeeling(
  env: Env, person: string, feeling: string, intensity: string | undefined, recorded: number[], who: string = person
): Promise<string> {
  const validIntensity = intensity || "present";
  // weather_log is a first-person verb: lived (design.json tool_surface).
  const { id } = await logFeelingToward(env, mcpContext({ knownAs: "lived" }), { person, feeling, intensity: validIntensity });
  recorded.push(id);
  return FEEL_RECORDED(feeling, validIntensity, who);
}
