/**
 * Reading the model stamp back (migration 0005; the stamp itself is written by memory/context.ts stampColumns).
 *
 * Two readers, both behind the model_stamp switch (shared/call-stamp.ts) and both small:
 *   otherModelsSince   for ritual_orient: how many lines were written, since the last landing, under a model other
 *                      than the one this orient names, and which. One UNION over the stamped tables, each bounded
 *                      by its own time column, counting only rows that carry a stamp.
 *   modelTag           for mind_search: ' [written under <model>]' beside a line, only when the line's model
 *                      differs from the model of the session that is searching.
 *
 * Neither guesses. A line with no stamp is unsigned and is neither counted nor tagged; a session that has named no
 * model has nothing to differ from, so nothing is tagged and nothing is said.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { callStamp } from "../shared/call-stamp";
import { groupModels, sameModel } from "../shared/model-name";
import { SEARCH_WRITTEN_UNDER } from "../voice/memory";

/** The tables the stamp is on that a mind reads as "its lines", with the column that says when each was written. */
const COUNTED: ReadonlyArray<{ table: string; at: string }> = [
  { table: "observations", at: "added_at" },
  { table: "journals", at: "created_at" },
  { table: "entities", at: "created_at" },
  { table: "threads", at: "created_at" },
  { table: "events", at: "recorded_at" },
  { table: "lessons", at: "created_at" },
  { table: "identity", at: '"timestamp"' },
  { table: "self_changes", at: "recorded_at" },
];

export interface OtherModels {
  /** Lines written since, under a model other than `current`. */
  count: number;
  /** Which models, most lines first (then by name). */
  models: Array<{ model: string; lines: number }>;
}

/**
 * The lines written after `since` under a model other than `current`, or null when there are none. Rows with no
 * stamp are not counted. Never throws: a failed read is "nothing to say" (logged), as the landing goes on.
 */
export async function otherModelsSince(env: Env, since: Date, current: string): Promise<OtherModels | null> {
  try {
    const parts = COUNTED.map(({ table, at }) =>
      `SELECT written_model FROM ${table} WHERE written_model IS NOT NULL AND ${at} > $1`);
    const rows = await dbOf(env).many<{ model: string; lines: string | number }>(
      `SELECT written_model AS model, COUNT(*) AS lines FROM (${parts.join(" UNION ALL ")}) w GROUP BY written_model`,
      [since.toISOString()]);
    // Two names of one model (case, spacing, "claude-opus-5-5" beside "Opus 5.5") are one model, by the one rule
    // (shared/model-name.ts): not another model when it is the current one, and kept under the spelling written most.
    const other = rows.filter((r) => !sameModel(r.model, current));
    const models = groupModels(other, (r) => r.model, (r) => Number(r.lines))
      .map(({ model, items }) => ({ model, lines: items.reduce((n, r) => n + Number(r.lines), 0) }))
      .sort((a, b) => b.lines - a.lines || a.model.localeCompare(b.model));
    const count = models.reduce((n, m) => n + m.lines, 0);
    return count ? { count, models } : null;
  } catch (e) {
    console.error(`[model stamp] other models since the last landing not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * The tag mind_search puts beside a line: '' unless the call runs under a stamp that names the searching session's
 * model, the line carries a model, and the two differ.
 */
export function modelTag(writtenModel: string | null | undefined): string {
  const stamp = callStamp();
  if (!stamp?.model || !writtenModel) return "";
  return sameModel(stamp.model, writtenModel) ? "" : SEARCH_WRITTEN_UNDER(writtenModel);
}
