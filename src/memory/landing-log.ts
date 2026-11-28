/**
 * The landing log: what each real arrival handed the mind (0003).
 *
 * Every real ritual_orient and ritual_ground leaves one row: the text the mind was
 * given (cut at LANDING_TEXT_MAX characters, with `truncated` saying so; `chars` is the whole
 * length), how it was built (one note per section: LandingSection, tools/ritual/sections.ts),
 * what was left out of the text and why, the time, the program that called and, for an orient,
 * the landing it made. Only the last LANDING_LOG_KEEP are kept: the insert prunes. The
 * dashboard's Landing view reads it back; a preview made there (previewOrient, previewGround)
 * writes nothing here, and nothing here is read by the mind or changes what a landing hands it.
 *
 * It is a copy of what was shown, so it is bound by the rule that a delete is a delete: each row
 * lists the rows its text names or quotes (`cited`, as 'table:id'), and deleting one of them
 * deletes every landing that cites it, in the same transaction (purgeLandingsCiting, called by
 * each hard-delete path). Archiving or superseding a memory does not: it still exists.
 */

import type { Env } from "../types";
import { dbOf, type Q } from "../db";
import { errClass } from "../shared/err-class";
import type { LandingSection, NotShown } from "../tools/ritual/sections";

/** Landings kept in the log, newest first. */
export const LANDING_LOG_KEEP = 50;
/** The most of a landing's text the log keeps (a landing is a few thousand characters; this is far above). */
export const LANDING_TEXT_MAX = 65_536;

export type LandingTool = "ritual_orient" | "ritual_ground";

export interface LandingLogInput {
  tool: LandingTool;
  client: string | null;
  landingId?: number | null;
  model?: string | null;
  text: string;
  /** The rows the text names or quotes, as 'table:id'. */
  cited?: readonly string[];
  sections: LandingSection[];
  notShown: NotShown[];
}

/** The tables whose rows a landing can cite, and so whose deletes must reach the log. */
export type CitedTable = "observations" | "journals" | "events" | "threads" | "images" | "dreams";

export const cites = (table: CitedTable, id: string | number): string => `${table}:${id}`;

/**
 * Keep one landing, and prune the log to the last LANDING_LOG_KEEP. Never throws: a landing is
 * handed over whether or not its log was kept (the server log says why not, by class). Resolves to
 * the row's id (even if the prune failed: the row is kept, and the next insert prunes), or null.
 */
export async function recordLandingLog(env: Env, input: LandingLogInput): Promise<number | null> {
  let id: number | null = null;
  try {
    const row = await dbOf(env).one<{ id: number | string }>(
      `INSERT INTO landing_log (tool, client, landing_id, model, text, chars, truncated, cited, sections, not_shown)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9::jsonb, $10::jsonb) RETURNING id`,
      [
        input.tool, input.client, input.landingId ?? null, input.model ?? null, input.text.slice(0, LANDING_TEXT_MAX), input.text.length,
        input.text.length > LANDING_TEXT_MAX, [...new Set(input.cited ?? [])], JSON.stringify(input.sections), JSON.stringify(input.notShown),
      ],
    );
    id = row ? Number(row.id) : null;
  } catch (e) {
    console.error(`[landing] the landing log was not kept (${errClass(e)})`);
    return null;
  }
  try {
    await dbOf(env).exec(
      `DELETE FROM landing_log WHERE id IN (SELECT id FROM landing_log ORDER BY at DESC, id DESC OFFSET $1)`,
      [LANDING_LOG_KEEP],
    );
  } catch (e) {
    console.error(`[landing] the landing log was not pruned (${errClass(e)})`);
  }
  return id;
}

/**
 * Delete every kept landing that cites any of these rows. Called inside the transaction that deletes
 * them (`db` is the transaction), so the copy goes when the memory does or not at all. Resolves to how
 * many landings went.
 */
export async function purgeLandingsCiting(db: Q, rows: ReadonlyArray<{ table: CitedTable; id: string | number }>): Promise<number> {
  if (!rows.length) return 0;
  return db.exec(`DELETE FROM landing_log WHERE cited && $1::text[]`, [rows.map((r) => cites(r.table, r.id))]);
}
