/**
 * handleMindOrphans — surface/archive orphaned observations.
 * Medium/heavy observations that haven't surfaced in 30+ days.
 *
 * As of Mind Reshape 2 §1.1 (2026-07-11), review of this queue moved to
 * `ritual_tend` — the daemon's two review queues (proposals + orphans) live
 * in one place now. This file stays as the engine underneath: 'surface' is
 * tend's `rescue` action (rescued from dead-code status — dead-code-report.md
 * §3 confirmed it was unreachable from any MCP path), 'archive' is tend's
 * `archive` action (delegates to the shared archiveObservation engine,
 * Gate N #3). The old 'list' case was deleted at the Wave 1 Hale gate —
 * tend's list section (tools/ritual/tend.ts) renders the orphan queue
 * itself. `dream_surface{kind:'orphans'}` / `dream_discard{observation_id}`
 * redirect to ritual_tend instead of calling this handler directly.
 *
 * The archive is the mind's own act in tend, so it goes through the deep
 * ledger as {by: 'self:tend', rule: 'let_go'} (deep_moves, 0040), and it
 * never moves a memory the mind kept: a keep is ended by unkeep, as for
 * mind_archive let_go. A kept orphan stays live, kept, and in the queue.
 */

import type { Env } from "../../types";
import { archiveObservation, keptReasonOf, rescueObservation } from "../../shared/archive-observation";
import {
  ORPHAN_ARCHIVE_KEPT, TEND_ORPHAN_SURFACE_NEEDS_ID, TEND_ORPHAN_NOT_LISTED, TEND_ORPHAN_RESCUED,
  TEND_ORPHAN_ARCHIVE_NEEDS_ID, TEND_ORPHAN_ARCHIVED, TEND_ORPHAN_UNKNOWN_ACTION,
} from "../../voice/tend";
import { dbOf } from "../../db";

export async function handleMindOrphans(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string) || "surface";
  const observationId = params.observation_id as number;

  switch (action) {
    case "surface": {
      if (!observationId) return TEND_ORPHAN_SURFACE_NEEDS_ID;

      // Check if it's actually an orphan
      const orphan = await dbOf(env).one(`
        SELECT oo.id, o.content, e.name as entity_name
        FROM orphan_observations oo
        JOIN observations o ON oo.observation_id = o.id
        JOIN entities e ON o.entity_id = e.id
        WHERE oo.observation_id = $1
      `, [observationId]);

      if (!orphan) return TEND_ORPHAN_NOT_LISTED(observationId);

      // Update rescue tracking — orphan-queue bookkeeping, not the rescue act
      // itself; stays here regardless of which engine does the actual rescue.
      await dbOf(env).exec(`
        UPDATE orphan_observations
        SET rescue_attempts = rescue_attempts + 1, last_rescue_attempt = NOW()
        WHERE observation_id = $1
      `, [observationId]);

      // The rescue act itself (collision-audit.md C-1): shared engine, same
      // one mind_archive{rescue} and the HTTP endpoint call. This replaces
      // the old inline "mark surfaced" UPDATE — novelty-reset is what
      // actually drives resurfacing through the scorer, so the message below
      // ("will now appear in normal surfacing") is honest now, not aspirational.
      await rescueObservation(env, observationId);

      // Remove from orphan table — queue logic, not the rescue act.
      await dbOf(env).exec(`
        DELETE FROM orphan_observations WHERE observation_id = $1
      `, [observationId]);

      return TEND_ORPHAN_RESCUED(observationId, orphan.entity_name, String(orphan.content).slice(0, 100));
    }

    case "archive": {
      if (!observationId) return TEND_ORPHAN_ARCHIVE_NEEDS_ID;

      const orphan = await dbOf(env).one(`
        SELECT oo.id, o.content, e.name as entity_name, o.kept_at, o.kept_reason
        FROM orphan_observations oo
        JOIN observations o ON oo.observation_id = o.id
        JOIN entities e ON o.entity_id = e.id
        WHERE oo.observation_id = $1
      `, [observationId]);

      if (!orphan) return TEND_ORPHAN_NOT_LISTED(observationId);
      if (orphan.kept_at) return ORPHAN_ARCHIVE_KEPT(observationId, String(orphan.kept_reason ?? ""));

      // Gate N #3 (RESHAPE-2-SPEC.md): ONE archive engine — shared with the
      // HTTP admin endpoint via shared/archive-observation.ts. Built at the
      // Wave 1 Hale gate after the review found four divergent inline
      // implementations of this exact act. Ledgered as the mind's own let go
      // in tend; the reply is as it was. Not moved: a keep that landed since
      // the read above is answered as a keep.
      if (!(await archiveObservation(env, observationId, { by: "self:tend", rule: "let_go" }))) {
        const reason = await keptReasonOf(env, observationId);
        if (reason !== null) return ORPHAN_ARCHIVE_KEPT(observationId, reason);
      }

      return TEND_ORPHAN_ARCHIVED(observationId, orphan.entity_name);
    }

    default:
      return TEND_ORPHAN_UNKNOWN_ACTION(action);
  }
}
