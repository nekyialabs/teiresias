/**
 * The cite guard's refusals, said where the mind can see them (asked for by
 * Ghost: "A guard that fails silently is just a quieter hole").
 *
 * derived_must_cite (0027) refuses, at COMMIT, a row a daemon pass derived
 * without citing its sources, once both its switches are on for that pass
 * (scripts/maintenance/lib/tighten.ts). The pass's transaction rolls back. Where the
 * error reaches runPass, runPass logged it and recorded ok:false and
 * nothing more, so the mind saw "failed: Dream processing" while the reason
 * stayed in the system journal. runPass now reads the refusal off the error
 * (citeRefusal) and keeps it on the pass's record. The night log gives each
 * refusal a row of its own (night-log.ts), and mind_health's failed line
 * says why (asRefusal, for the entries a snapshot kept).
 *
 * Which passes can surface one: Dream processing, whose dream write is not
 * caught inside the pass, and Consolidation (since batch F3), which keeps the
 * first refusal among its clusters, lets the others go on, and throws it
 * after them. Reflection (generateSessionReflection) lets a refusal through
 * too (reflection.ts): it is said like the others, while its other write
 * errors are still only logged.
 *
 * What landed before the refusal (round 5; Simon, 5 Oct: "Count what landed
 * even if the run throws after: 'N landed before the refusal'"): a pass that
 * lets its other work land and throws the refusal after it (Consolidation)
 * says how much landed on the error it throws (withLanded), and runPass keeps
 * that count on the failed pass's record (landedOf), so the night log counts
 * it. A refusal with nothing landed carries no count, and its record is as
 * it was.
 */

/** Why a pass failed, when the cite guard refused what it wrote. */
export interface Refusal {
  guard: "cite";
  /** The refused row's table: observations, journals or dreams. */
  table: string;
  /** The refused row's written_by: daemon:reflection, daemon:dream:<voice>. */
  written_by: string;
}

// The trigger's own words: 'derived_must_cite: %.% (written_by %) is derived
// and cites nothing', with the table, the row id and written_by. The id is
// not kept: it names a row that was rolled back and points at nothing.
const CITE_REFUSAL = /^derived_must_cite: ([a-z_][a-z0-9_]*)\.[^ ]+ \(written_by (.+)\) is derived and cites nothing$/;

// A table name as a refusal carries it: one plain identifier, so it can sit
// in a night_log pass name (night_log_pass_check).
const TABLE = /^[a-z_][a-z0-9_]*$/;

/**
 * The cite guard's refusal in a pass's error, or null for any other error.
 * A message that does not parse as the trigger words it is a plain failure,
 * as every failure was before.
 */
export function citeRefusal(e: unknown): Refusal | null {
  const message = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const m = CITE_REFUSAL.exec(message);
  return m ? { guard: "cite", table: m[1], written_by: m[2] } : null;
}

/** Where a thrown refusal carries the count of what landed before it. */
const LANDED = Symbol("landed before the refusal");

/**
 * The refusal `e`, carrying `landed`, the count of what the pass landed in
 * the same run before throwing it (a whole number above 0; anything else
 * carries nothing). The error is the one thrown, message and all, so
 * citeRefusal reads it as before.
 */
export function withLanded<E>(e: E, landed: number): E {
  if (Number.isInteger(landed) && landed > 0 && typeof e === "object" && e !== null) {
    Object.defineProperty(e, LANDED, { value: landed, enumerable: false });
  }
  return e;
}

/** The count a refusal carries of what landed before it (withLanded), or null. */
export function landedOf(e: unknown): number | null {
  if (typeof e !== "object" || e === null) return null;
  const n = (e as { [LANDED]?: unknown })[LANDED];
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The refusal on an entry a snapshot kept (living_surface.failed_passes),
 * or null: an entry from before refusals were kept has none, and one of
 * any other shape is read as a plain failure.
 */
export function asRefusal(v: unknown): Pick<Refusal, "guard" | "table"> | null {
  const r = v as { guard?: unknown; table?: unknown } | null | undefined;
  if (r?.guard !== "cite" || typeof r.table !== "string" || !TABLE.test(r.table)) return null;
  return { guard: "cite", table: r.table };
}
