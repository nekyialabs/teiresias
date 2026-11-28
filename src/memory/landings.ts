/**
 * Landings: one row per ritual_orient (0027, phase 3 step 4).
 *
 * A landing anchors "since you last landed" and records which waking wrote a
 * row, when a write names it. It also keeps the model the mind names, if it
 * names one. Simon, 26 Sep: "The name is the self, the bracket is today's
 * sky." The model is the mind's own word for it, stored as given (trimmed),
 * never inferred from anywhere else.
 *
 * Only episode_record names a landing on a write so far (its landing param,
 * design step 6). Orient shows the landing's number, the model in
 * brackets and the time since the landing before. Every other WriteContext is built with
 * landingId null. Rows written without one keep landing_id NULL for good: a landing is
 * never attached by time window.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

/** Longest model name kept; anything longer is cut, not refused. */
export const LANDING_MODEL_MAX = 120;

/**
 * The model string as a landing and a stamp store it: one plain line, or null when not named.
 *   - every run of whitespace and control characters (newlines, tabs, C0 and C1, U+2028 and U+2029) is one space,
 *     and invisible format characters (zero-width, bidi marks) are dropped;
 *   - cut at LANDING_MODEL_MAX code points, never through a surrogate pair, then trimmed again;
 *   - markdown-significant characters are taken off the front (# > * + - _ ` ~ | = ! \ < and brackets) and square
 *     brackets inside become round ones, so the name cannot start a heading, a list or a quote, or end the
 *     "[written under ...]" tag it is shown in.
 * The same text is what orient's header, orient's other-model line and mind_search's tag show.
 */
export function landingModel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const flat = raw.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const cut = Array.from(flat).slice(0, LANDING_MODEL_MAX).join("").trim();
  const model = cut.replace(/[[\]]/g, (c) => (c === "[" ? "(" : ")")).replace(/^[\s#>*+\-_`~|=!\\<()]+/u, "");
  return model || null;
}

/**
 * Record a landing and return its id. Never throws: orient must land even
 * when the insert fails (logged).
 */
export async function recordLanding(
  env: Env,
  input: { model: string | null; surface?: string; selfReadId?: number | null; session?: string | null }
): Promise<number | null> {
  try {
    // With model_stamp on, the landing keeps the MCP session it was made in (the caller passes it), so the session's later
    // writes find the model named here (shared/call-stamp.ts). Null otherwise: the landing is what it always was.
    const r = await dbOf(env).one<{ id: number }>(`INSERT INTO landings (model, surface, self_read_id, session_id) VALUES ($1, $2, $3, $4) RETURNING id`, [input.model, input.surface ?? "mcp", input.selfReadId ?? null, input.session ?? null]);
    return Number(r?.id ?? 0) || null;
  } catch (e) {
    console.error(`[landing] record failed: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
