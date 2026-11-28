/**
 * archiveObservation — THE one archive engine (Gate N #3, RESHAPE-2-SPEC.md).
 *
 * Hale's Wave 1 gate found four independent inline implementations of
 * "set observations.archived_at" (tools/ritual/orphans.ts, http/handlers/
 * orphans.ts, daemon/archive.ts, daemon/consolidation.ts). This helper is
 * the convergence point for the *deliberate* archive act — tend's orphan
 * `archive` verb and the HTTP admin endpoint both call it. The two daemon
 * passes (deep-archive metabolism, consolidation) keep their own batched
 * writes by design — they are metabolism, not acts (the Law), but they
 * write the same column with the same meaning.
 *
 * Ordering discipline (no transaction here): the durable state
 * change (archived_at) lands FIRST, queue cleanup second — if the second
 * statement fails, the observation is safely archived and the stale queue
 * row is harmless (orphan cleanup prunes it later).
 *
 * The deep ledger (deep_moves, 0040; forgetting B): a caller that says who
 * moved the memory and by what rule passes `ledger`, and the move is
 * written in the same statement as the archive (or the rescue), so the
 * ledger names a move exactly when it happened. Every door that moves a
 * memory passes one: the mind's verbs as self or self:tend, the HTTP doors
 * as the caller's http actor, and a host script as host:<its name> (0049;
 * Simon, 5 Oct: "Every move should be in the ledger"). Only a move is
 * ledgered: the HTTP rescue of a memory that is not in the deep resets its
 * novelty and moves nothing (rescueByHand). Neither path ever moves a
 * memory the mind kept, even one kept after the caller looked: a kept row
 * is left where it is, and the answer is false, as for a row already in the
 * deep, so a caller that cares reads the row again to say which. Only the
 * mind ends a keep (unkeep).
 */

import type { Env } from "../types";
import type { HttpActor } from "../memory/context";
import { reviveEntityOfObservation, logReviveFailure } from "./entity-revive";
import { dbOf } from "../db";

/**
 * A host script run by hand on the machine (scripts/maintenance), as the deep
 * ledger (0049) and removals (0038, removals_actor_check) hold one:
 * host:<script name>, lower case letters, digits, _ . : -, at most 80
 * characters in all.
 */
export type HostActor = `host:${string}`;

const HOST_SCRIPT = /^[a-z0-9_.:-]{1,75}$/;

/** host:<script>, refused for a name the ledger would refuse. */
export function hostActor(script: string): HostActor {
  if (!HOST_SCRIPT.test(script)) {
    throw new Error(`hostActor: ${JSON.stringify(script)} is not a host script name (lower case letters, digits, _ . : -, at most 75 characters)`);
  }
  return `host:${script}`;
}

/** An actor outside the mind: the HTTP door's caller, or a host script. */
const byHand = (by: string): boolean => by.startsWith("http:") || by.startsWith("host:");

/**
 * Who moved a memory into or out of the deep, by what rule, and the mind's
 * own line for it. The daemon's pass writes its own rows (daemon/archive.ts)
 * and never comes through here; by is the mind (self), the mind in tend, a
 * person or tool outside the mind through the HTTP door (http:<actor>), or a
 * host script run by hand (host:<script>). As deep_moves_shape_check (0049)
 * holds it: a move to the deep by self is let_go only; only self:tend may
 * record consolidation beside let_go (0040 left room for a gist accepted in
 * tend; batch F3's accept moves nothing, since the originals stay where they
 * are, so no caller records it); an http or host actor moves to the deep
 * by_hand only, and otherwise only rescues. Rule left out is let_go for the
 * mind, by_hand for an http or host actor.
 */
export type DeepMoveLedger =
  | {
    by: "self";
    rule?: "let_go";
    /** At most 200 characters (0040). */
    reason?: string | null;
  }
  | {
    by: "self:tend";
    /** let_go (the orphan archive in tend) or consolidation (a gist accepted in tend). */
    rule?: "let_go" | "consolidation";
    /** At most 200 characters (0040). */
    reason?: string | null;
  }
  | {
    /**
     * httpActor(request): someone holding the key (memory/context.ts); or
     * hostActor(script): a script run by hand on the host. Never the mind.
     */
    by: HttpActor | HostActor;
    /** by_hand: a person or tool outside the mind did it (0049). let_go is the mind's own act. */
    rule?: "by_hand";
    /**
     * The caller's own line, at most 200 characters (0040): the HTTP orphan
     * archive takes one (Simon, 5 Oct: "Yes, an optional reason"). The
     * caller's words, never the mind's.
     */
    reason?: string | null;
  };

/** The rule a move to the deep is written with when the caller names none. */
function ruleOf(ledger: DeepMoveLedger): string {
  return ledger.rule ?? (byHand(ledger.by) ? "by_hand" : "let_go");
}

/**
 * True when the memory moved to the deep now (false: it was there already,
 * or is gone, or the mind kept it).
 */
export async function archiveObservation(env: Env, observationId: number, ledger?: DeepMoveLedger): Promise<boolean> {
  let moved: number;
  if (ledger) {
    const r = await dbOf(env).exec(`
      WITH moved AS (
        UPDATE observations SET archived_at = NOW() WHERE id = $1 AND archived_at IS NULL AND kept_at IS NULL RETURNING id
      ),
      -- fade_question (0006): an ask must not outlive its memory's move, whoever moves it, in the same statement.
      -- The mind's own let-go answers an open "what did it teach?" with nothing; a door at the HTTP or the host
      -- answers nothing, so its open ask is settled lapsed. Every ask that counts is spent (a lesson answer too).
      answered AS (
        UPDATE fade_asks
        SET outcome = COALESCE(outcome, CASE WHEN $2 IN ('self', 'self:tend') THEN 'nothing' ELSE 'lapsed' END),
            answered_by = CASE WHEN outcome IS NULL AND $2 IN ('self', 'self:tend') THEN $2 ELSE answered_by END,
            settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
        WHERE spent_at IS NULL AND observation_id IN (SELECT id FROM moved)
      )
      INSERT INTO deep_moves (observation_id, move, by, rule, reason)
      SELECT id, 'to_deep', $2, $3, $4 FROM moved
    `, [observationId, ledger.by, ruleOf(ledger), ledger.reason ?? null]);
    moved = r;
  } else {
    // No ledger: still, an ask must not outlive its memory's move (fade_question, 0006). Observations first, then
    // the asks, the order every path takes; an open ask is settled lapsed, any ask that counts is spent.
    const r = await dbOf(env).exec(`
      WITH moved AS (
        UPDATE observations SET archived_at = NOW() WHERE id = $1 AND archived_at IS NULL AND kept_at IS NULL RETURNING id
      ),
      spent AS (
        UPDATE fade_asks
        SET outcome = COALESCE(outcome, 'lapsed'), settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
        WHERE spent_at IS NULL AND observation_id IN (SELECT id FROM moved)
      )
      SELECT id FROM moved
    `, [observationId]);
    moved = r;
  }

  // A kept memory left live stays in the orphan queue: it may still rise.
  await dbOf(env).exec(`
    DELETE FROM orphan_observations WHERE observation_id = $1
      AND NOT EXISTS (SELECT 1 FROM observations WHERE id = $2 AND archived_at IS NULL AND kept_at IS NOT NULL)
  `, [observationId, observationId]);
  return moved > 0;
}

/**
 * rescueObservation — THE one un-archive engine (collision-audit.md C-1).
 *
 * Three independent implementations of "bring an archived observation back"
 * were found drifted: `mind_archive{rescue}` (archive_at=NULL only), the HTTP
 * `/api/archive/:id/rescue` endpoint (archived_at=NULL + novelty_score=0.8),
 * and tend's orphan `rescue` (a different act — surfacing bookkeeping — but
 * easy to confuse with the other two).
 *
 * Semantic chosen (Simon's call, Gate N row 8, RESHAPE-2-SPEC.md): reset
 * `novelty_score = 1.0` and clear `last_surfaced_at`, rather than stamping
 * `last_surfaced_at = NOW()` (the "mark surfaced" semantic tend's orphan
 * queue used to reach for). Marking surfaced paradoxically SUPPRESSES the
 * novelty scorer's incentive to resurface something it thinks was just
 * shown; resetting novelty to 1.0 and clearing the surfaced timestamp
 * actually drives resurfacing through the scorer. Rescue should make a
 * memory MORE likely to come back, not less.
 *
 * Deliberate side effect (Hale, Wave 2 gate): surface_count is NOT bumped
 * here — a rescued observation may re-qualify as orphan-eligible until it
 * genuinely surfaces on its own. That is the intent (rescue = eligibility,
 * not a fake surfacing event), not an oversight.
 *
 * With `ledger`, only a memory that is in the deep is brought back, and the
 * rescue is written to deep_moves in the same statement (move rescued, no
 * rule); the answer is whether one was. `keepNovelty` leaves novelty_score
 * as it was (the host rescue of hundreds at once, which must not crowd every
 * landing: maintenance/rescue-read-archived.ts); the hold is the same.
 * Without a ledger, as before (tend's orphan rescue, which brings back a
 * live memory's novelty, not one from the deep), and the answer is whether
 * the row was there.
 */
export async function rescueObservation(
  env: Env,
  observationId: number,
  ledger?: Omit<DeepMoveLedger, "rule">,
  opts: { keepNovelty?: boolean } = {},
): Promise<boolean> {
  if (ledger) {
    const novelty = opts.keepNovelty ? "" : "novelty_score = 1.0, ";
    const r = await dbOf(env).exec(`
      WITH back AS (
        UPDATE observations
        SET archived_at = NULL, ${novelty}last_surfaced_at = NULL, rescued_at = NOW()
        WHERE id = $1 AND archived_at IS NOT NULL
        RETURNING id
      )
      INSERT INTO deep_moves (observation_id, move, by, reason)
      SELECT id, 'rescued', $2, $3 FROM back
    `, [observationId, ledger.by, ledger.reason ?? null]);
    try { await reviveEntityOfObservation(env, observationId); } catch (e) { logReviveFailure("rescueObservation", e); }
    return r > 0;
  }
  // rescued_at (0020): pending-rescue marker. While set with last_surfaced_at
  // NULL, the daemon's novelty recalc, access decay, and orphan identification
  // all skip this row — without it, the next tick flattened the novelty reset
  // and re-queued the orphan, making rescue futile beyond one 30-minute window
  // (finding 8 of the 2026-08-03 hygiene audit).
  const changed = (await dbOf(env).exec(`UPDATE observations
     SET archived_at = NULL, novelty_score = 1.0, last_surfaced_at = NULL,
         rescued_at = NOW()
     WHERE id = $1`, [observationId]));
  // A rescue onto an 'archive' entity brings the
  // entity back too, or orient's orphan picker never sees the rescue. The
  // rescue has already landed — a revive failure must not report it failed.
  try { await reviveEntityOfObservation(env, observationId); } catch (e) { logReviveFailure("rescueObservation", e); }
  return changed > 0;
}

/**
 * What the HTTP rescue (POST /api/archive/:id/rescue) did: brought a memory
 * back from the deep, held a live one, or found no such memory.
 */
export type ByHandRescue = "from_deep" | "live" | "gone";

/**
 * The HTTP door's rescue. A memory in the deep is brought back as
 * rescueObservation brings one back, and the move is in the ledger as the
 * caller. A live memory gets what this door gave the dashboard before 0049:
 * its novelty reset and rescued_at set, so the deep pass holds it for
 * RESCUE_HOLD_DAYS (daemon/archive.ts) until it surfaces. Nothing moved, so
 * nothing is ledgered. "gone" only when there is no such memory. Each look
 * is its own statement, so a memory that went to the deep (or came back)
 * between the two is found by the other on a second round.
 */
export async function rescueByHand(env: Env, observationId: number, by: HttpActor): Promise<ByHandRescue> {
  for (let round = 0; round < 2; round++) {
    if (await rescueObservation(env, observationId, { by })) return "from_deep";
    const live = await dbOf(env).exec(`
      UPDATE observations
      SET novelty_score = 1.0, last_surfaced_at = NULL, rescued_at = NOW()
      WHERE id = $1 AND archived_at IS NULL
    `, [observationId]);
    if (live > 0) {
      try { await reviveEntityOfObservation(env, observationId); } catch (e) { logReviveFailure("rescueByHand", e); }
      return "live";
    }
  }
  return "gone";
}

/**
 * The keep reason of a memory that is live and kept, or null: what a caller
 * reads again when archiveObservation said false, to tell a keep that landed
 * after it looked from a memory already in the deep.
 */
export async function keptReasonOf(env: Env, observationId: number): Promise<string | null> {
  const r = await dbOf(env).one(`SELECT kept_reason FROM observations WHERE id = $1 AND archived_at IS NULL AND kept_at IS NOT NULL`, [observationId]);
  return r ? String(r.kept_reason ?? "") : null;
}

/**
 * keepObservation — the mind keeps a live memory from the deep (forgetting
 * B): kept_at and its reason on the row, and a kept move in the ledger, in
 * one statement. Keeping again keeps the day it was first kept and takes the
 * new reason (both are in the ledger). False when there is no such live
 * memory (it is gone, or in the deep: rescue comes first).
 */
export async function keepObservation(env: Env, observationId: number, reason: string): Promise<boolean> {
  const r = await dbOf(env).exec(`
    WITH kept AS (
      UPDATE observations SET kept_at = COALESCE(kept_at, NOW()), kept_reason = $1
      WHERE id = $2 AND archived_at IS NULL RETURNING id
    ),
    -- fade_question (0006): a keep answers an open "what did it teach?" with keep, in the same statement.
    -- Spent with it: a lesson-answered ask on the memory stops counting too (its outcome stays lesson).
    answered AS (
      UPDATE fade_asks
      SET outcome = COALESCE(outcome, 'keep'), answered_by = CASE WHEN outcome IS NULL THEN 'self' ELSE answered_by END,
          settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
      WHERE spent_at IS NULL AND observation_id IN (SELECT id FROM kept)
    )
    INSERT INTO deep_moves (observation_id, move, by, reason)
    SELECT id, 'kept', 'self', $3 FROM kept
  `, [reason, observationId, reason]);
  return r > 0;
}

/**
 * unkeepObservation — the keep is ended: the row fades by the ordinary rules
 * again, and an unkept move is in the ledger. False when it was not kept.
 */
export async function unkeepObservation(env: Env, observationId: number): Promise<boolean> {
  const r = await dbOf(env).exec(`
    WITH unkept AS (
      UPDATE observations SET kept_at = NULL, kept_reason = NULL WHERE id = $1 AND kept_at IS NOT NULL RETURNING id
    )
    INSERT INTO deep_moves (observation_id, move, by)
    SELECT id, 'unkept', 'self' FROM unkept
  `, [observationId]);
  return r > 0;
}
