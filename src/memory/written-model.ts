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
import { callStamp, normalModel, sameModel } from "../shared/call-stamp";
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

const normal = normalModel;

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
      `SELECT written_model AS model, COUNT(*) AS lines FROM (${parts.join(" UNION ALL ")}) w
        WHERE lower(btrim(regexp_replace(written_model, '\\s+', ' ', 'g'))) <> $2
        GROUP BY written_model`,
      [since.toISOString(), normal(current)]);
    // Two spellings of one model (case, spacing) are one model: kept under the spelling written most often.
    const merged = new Map<string, { model: string; lines: number; best: number }>();
    for (const r of rows) {
      const lines = Number(r.lines);
      const key = normal(r.model);
      const have = merged.get(key);
      if (!have) merged.set(key, { model: r.model, lines, best: lines });
      else { have.lines += lines; if (lines > have.best) { have.model = r.model; have.best = lines; } }
    }
    const models = [...merged.values()].map(({ model, lines }) => ({ model, lines }))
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
