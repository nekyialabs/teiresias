/**
 * The words the database keeps, for the columns a mind names when it writes
 * (review 2026-09-29 item 3). Each list is the database CHECK, value for
 * value (tests/write-vocabulary.test.ts reads the constraints back and
 * compares):
 *
 *   observations.weight, certainty, source, salience   0007_enum_constraints.sql
 *   observations.context, entities.entity_type         0009_c4_taxonomy_sweep.sql
 *
 * mind_write and episode_record check what they are given against these
 * before any statement runs, and refuse in the house voice ("<tool>: what was
 * wrong, what to do. Nothing was written.") instead of letting Postgres throw
 * a constraint name back as a JSON-RPC error. The registry lists the same
 * arrays as the schema's enums, so the two cannot drift apart.
 */

import type { WriteContext } from "./context";
import {
  VOCAB_NOT_KEPT, VOCAB_EMOTION_WORDS, VOCAB_CONSOLIDATED_IS_DAEMONS, VOCAB_NOTHING_WRITTEN,
  VOCAB_DB_WOULD_NOT_KEEP_COLUMN, VOCAB_DB_WOULD_NOT_KEEP, VOCAB_KEPT_ENDING, VOCAB_STOPPED_PARTWAY,
} from "../voice/memory";

export const OBSERVATION_CONTEXTS = [
  "default", "emotional-processing", "interests-curiosities", "creative-space",
  "relational-models", "episodic", "values-ethics", "research",
] as const;

export const ENTITY_TYPES = [
  "concept", "project", "infrastructure", "artifact", "moment", "session_log",
  "practice", "research", "journal", "community", "emotional_pattern", "relationship",
  "self", "place", "object", "peer_ai", "person",
] as const;

export const SALIENCES = ["active", "high", "background", "foundational", "medium", "heavy"] as const;
export const WEIGHTS = ["light", "medium", "heavy"] as const;
export const CERTAINTIES = ["tentative", "believed", "known"] as const;
export const SOURCES = ["conversation", "realization", "external", "consolidated", "inferred", "journal"] as const;

/**
 * The sources a mind may name (review item 6). 'consolidated' is the daemon's:
 * a row with it is filed as derived, shown as the daemon's reading and never
 * rises (observations.ts, orient-v2), so a mind that names it would lose its
 * own words to the daemon's shelf.
 */
export const MIND_SOURCES = SOURCES.filter((s) => s !== "consolidated");

/** The database's CHECK constraints on these columns, by name (the 23514 backstop). */
export const CHECKED_COLUMNS: Record<string, { column: string; allowed: readonly string[] }> = {
  observations_context_check: { column: "context", allowed: OBSERVATION_CONTEXTS },
  observations_salience_check: { column: "salience", allowed: SALIENCES },
  observations_weight_check: { column: "weight", allowed: WEIGHTS },
  observations_certainty_check: { column: "certainty", allowed: CERTAINTIES },
  observations_source_check: { column: "source", allowed: MIND_SOURCES },
  entities_entity_type_check: { column: "entity_type", allowed: ENTITY_TYPES },
};

/**
 * What to do with a context the database does not keep. The policy, until
 * Simon chooses otherwise, is to refuse (null): the mind is told the words
 * and nothing is written. To map an unknown context to 'default' instead,
 * return "default" here: that one line is the whole change.
 */
export function contextFor(_unknown: string): string | null {
  return null;
}

const absent = (v: unknown) => v === undefined || v === null || v === "";

function oneOf(tool: string, field: string, value: unknown, allowed: readonly string[]): string | null {
  if (absent(value) || (typeof value === "string" && allowed.includes(value))) return null;
  const shown = typeof value === "string" ? `'${value}'` : JSON.stringify(value);
  return VOCAB_NOT_KEPT(tool, field, shown, allowed.join(", "));
}

/**
 * emotion as words: a string, or a list of them joined with ', '. Returns
 * the string (or undefined when absent), or a refusal.
 */
export function emotionWords(tool: string, value: unknown): { emotion: string | undefined } | string {
  if (absent(value)) return { emotion: undefined };
  if (typeof value === "string") return { emotion: value };
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
    const words = (value as string[]).map((v) => v.trim()).filter(Boolean);
    return { emotion: words.length ? words.join(", ") : undefined };
  }
  return VOCAB_EMOTION_WORDS(tool);
}

/**
 * context against the database's list, through the policy above. Returns
 * the context to write (undefined when absent), or a refusal.
 */
export function checkContext(tool: string, value: unknown): { context: string | undefined } | string {
  if (absent(value)) return { context: undefined };
  if (typeof value === "string" && (OBSERVATION_CONTEXTS as readonly string[]).includes(value)) return { context: value };
  const mapped = typeof value === "string" ? contextFor(value) : null;
  if (mapped !== null) return { context: mapped };
  return oneOf(tool, "context", value, OBSERVATION_CONTEXTS)!;
}

/**
 * The fields of an entity or observation write, checked before anything is
 * written. Returns the params to write with (context through the policy,
 * emotion as one string), or the refusal. Only a daemon may name source
 * 'consolidated'.
 */
export function checkWriteFields(
  tool: string,
  params: Record<string, unknown>,
  ctx: WriteContext
): Record<string, unknown> | string {
  const context = checkContext(tool, params.context);
  if (typeof context === "string") return context;
  if (params.type === "entity") {
    const bad = oneOf(tool, "entity_type", params.entity_type, ENTITY_TYPES);
    if (bad) return bad;
  }
  const daemon = ctx.actor.startsWith("daemon:");
  if (params.source === "consolidated" && !daemon) {
    return VOCAB_CONSOLIDATED_IS_DAEMONS(tool);
  }
  const bad =
    oneOf(tool, "salience", params.salience, SALIENCES) ??
    oneOf(tool, "weight", params.weight, WEIGHTS) ??
    oneOf(tool, "certainty", params.certainty, CERTAINTIES) ??
    oneOf(tool, "source", params.source, daemon ? SOURCES : MIND_SOURCES);
  if (bad) return bad;
  const emotion = emotionWords(tool, params.emotion);
  if (typeof emotion === "string") return emotion;
  return { ...params, context: context.context, emotion: emotion.emotion };
}

/**
 * The backstop: a CHECK violation (SQLSTATE 23514) that got past the checks
 * above, as a refusal naming the column, or null for any other error.
 */
export function checkViolation(tool: string, e: unknown): string | null {
  const err = e as { code?: string; constraint?: string; keptIds?: unknown } | null;
  if (err?.code !== "23514") return null;
  const ids = Array.isArray(err.keptIds) ? (err.keptIds as number[]) : [];
  // A write of several observations commits each on its own: one refused
  // after others were kept says which were, rather than "Nothing".
  const ending = ids.length ? keptEnding(ids) : VOCAB_NOTHING_WRITTEN;
  const known = err.constraint ? CHECKED_COLUMNS[err.constraint] : undefined;
  if (known) {
    return VOCAB_DB_WOULD_NOT_KEEP_COLUMN(tool, known.column, known.allowed.join(", "), ending);
  }
  const what = err.constraint ? ` (${err.constraint})` : "";
  return VOCAB_DB_WOULD_NOT_KEEP(tool, what, e instanceof Error ? e.message : String(e), ending);
}

/** What to say after a write of several observations failed part-way: which were kept. */
export function keptEnding(ids: readonly number[]): string {
  return VOCAB_KEPT_ENDING(ids.length > 1 ? "s" : "", ids.join(", "), ids.length);
}

/**
 * Any other error of such a write (a timeout, a lost connection) says which observations were kept, so the mind
 * is not left to guess and a retry adds the rest instead of all of them again. The error is still thrown (the
 * call's receipt settles as failed, tool_log records its class), but its message becomes the sentence: the
 * underlying message is not repeated to the mind, nor logged (it can carry row values). The operator still has the
 * error's class beside the tool name in the server log: the SQLSTATE, and the constraint's name if there is one
 * (shared/err-class.ts), because the error object keeps its code.
 * Done once.
 */
export function sayWhatWasKept(e: unknown): void {
  const err = e as { keptIds?: unknown; keptSaid?: boolean } | null;
  if (!(e instanceof Error) || !Array.isArray(err?.keptIds) || err.keptIds.length === 0 || err.keptSaid) return;
  err.keptSaid = true;
  const ids = err.keptIds as number[];
  e.message = VOCAB_STOPPED_PARTWAY(ids.length > 1 ? "s" : "", ids.join(", "), ids.length);
}

/**
 * The error of a write that failed after some of its observations were
 * committed, marked with their ids for checkViolation. Returns e.
 */
export function keptBefore(e: unknown, ids: readonly number[]): unknown {
  if (ids.length && e && typeof e === "object") (e as { keptIds?: number[] }).keptIds = [...ids];
  return e;
}
