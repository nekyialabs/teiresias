/**
 * handleMindArchive — list/rescue/explore the deep archive.
 * Memories that have faded — light (30d+) and medium (90d+) without engagement.
 *
 * Forgetting B (0040): keep, unkeep, let_go and policy. Keep marks a live
 * memory never to go to the deep, with a one-line reason so a later self
 * knows why (Ghost, answer 3); let_go sends one to the deep now, heavy ones
 * too, because it is the mind's own act ("Forgetting I choose is mine too",
 * Simon); policy shows the mind's own numbers. Every keep, unkeep, let_go
 * and rescue is written to the deep ledger (deep_moves) as the mind's. The
 * new actions are listed only to a mind with its own forgetting row
 * (mcp/surface.ts, forgettingTools), and answered for any mind that calls
 * them: each is the mind's own act on its own memory, and changes nothing
 * the daemon does for a mind that never calls one.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { searchVectors } from "../../shared/mind-helpers";
import { isKeptHome } from "../../shared/leaves";
import {
  archiveObservation, keepObservation, keptReasonOf, rescueObservation, unkeepObservation,
} from "../../shared/archive-observation";
import { hasForgettingKey, readForgettingPolicy, type ForgettingPolicy } from "../../shared/mind-settings";
import { describePolicy } from "../../memory/forgetting-counts";
import { DEEP_REASON_MAX } from "../../shared/constants";
import { MEANING_LOOKUP_KEPT_HOME } from "../../voice/common";
import {
  KEEP_NEEDS_REASON, LET_GO_REASON_TOO_LONG, KEEP_IN_DEEP, KEPT, NOT_KEPT, UNKEPT, ALREADY_DEEP, LET_GO_KEPT, LET_GO,
  POLICY_CLOSED, POLICY_GISTS_PROPOSED, POLICY_UNREAD, UNKNOWN_ACTION_FORGETTING, ARCHIVE_TOUCH_READ,
  ARCHIVE_TOUCH_EDITS, ARCHIVE_TOUCH_LINKS_GISTS, ARCHIVE_TOUCH_LINKS, ARCHIVE_POLICY_OWN, ARCHIVE_POLICY_HOUSE,
  ARCHIVE_TOUCHED, ARCHIVE_HEAVY_NEVER, ARCHIVE_EMPTY, ARCHIVE_LIST_HEADING, ARCHIVE_LIST_INTRO, ARCHIVE_RESCUE_HINT,
  ARCHIVE_EXPLORE_HINT, ARCHIVE_RESCUE_NEEDS_ID, ARCHIVE_NOT_IN_ARCHIVE, ARCHIVE_RESCUED, ARCHIVE_EXPLORE_NEEDS_QUERY,
  ARCHIVE_NOTHING_RESONATES, ARCHIVE_ALL_STILL_ACTIVE, ARCHIVE_EXPLORE_HEADING, ARCHIVE_EXPLORE_INTRO,
  ARCHIVE_EXPLORE_TAIL, ARCHIVE_KEEP_NEEDS_ID, ARCHIVE_OBS_NOT_FOUND, ARCHIVE_UNKEEP_NEEDS_ID,
  ARCHIVE_LET_GO_NEEDS_ID, ARCHIVE_UNKNOWN_ACTION, MIND_ARCHIVE_DESCRIPTION, MIND_ARCHIVE_PARAMS,
  PUT_AWAY_NONE, PUT_AWAY_HEADING, PUT_AWAY_GIST, PUT_AWAY_TAIL,
} from "../../voice/archive";
import { readPutAway } from "../../memory/put-away";
import { dbOf, marks } from "../../db";
import { houseDay } from "../../shared/time";

// The policy action (voice/archive): the mind's own numbers, or the
// house's. A mind whose row counts links and has gists proposed is told a
// gist it accepts touches the memories tend showed it (round 5, answer 28);
// any other mind's policy is as it was.
const POLICY_LINES = (p: ForgettingPolicy, kept: number): string => {
  const touch = [ARCHIVE_TOUCH_READ];
  if (p.touch.includes(ARCHIVE_TOUCH_EDITS)) touch.push("your edits");
  if (p.touch.includes("link")) {
    touch.push(p.consolidation === "propose"
      ? ARCHIVE_TOUCH_LINKS_GISTS
      : ARCHIVE_TOUCH_LINKS);
  }
  return [
    p.own
      ? ARCHIVE_POLICY_OWN(describePolicy(p))
      : ARCHIVE_POLICY_HOUSE(describePolicy(p)),
    ARCHIVE_TOUCHED(touch.join(", ")),
    ARCHIVE_HEAVY_NEVER(kept),
    // Only for the mind's own row (review identity-2): a mind with none is
    // not listed close, and its policy reads as it did at 2ff26a8.
    ...(p.own ? [POLICY_CLOSED] : []),
    ...(p.consolidation === "propose" ? [POLICY_GISTS_PROPOSED] : []),
  ].join("\n");
};

/** How many put-away memories one answer lists. */
const PUT_AWAY_SHOWN_MAX = 25;

/** A reason as given: trimmed, or null when there is none. */
function reasonOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export async function handleMindArchive(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string) || "list";
  const observationId = params.observation_id as number;
  const query = params.query as string;

  switch (action) {
    case "list": {
      const archived = await dbOf(env).many(`
        SELECT o.id, o.content, o.weight, o.emotion, o.added_at, o.archived_at,
               e.name as entity_name, e.entity_type
        FROM observations o
        JOIN entities e ON o.entity_id = e.id
        WHERE o.archived_at IS NOT NULL
        ORDER BY o.archived_at DESC
        LIMIT 20
      `);

      if (!archived?.length) {
        return ARCHIVE_EMPTY;
      }

      let output = ARCHIVE_LIST_HEADING(archived.length);
      output += ARCHIVE_LIST_INTRO;

      for (const obs of archived) {
        const emotionTag = obs.emotion ? ` [${obs.emotion}]` : '';
        const archivedDate = obs.archived_at ? new Date(obs.archived_at as string).toLocaleDateString() : '';
        output += `**#${obs.id}** [${obs.weight}] archived ${archivedDate}${emotionTag}\n`;
        output += `**${obs.entity_name}** (${obs.entity_type}): ${String(obs.content).slice(0, 100)}...\n\n`;
      }
      output += `---\n**Actions:**\n`;
      output += ARCHIVE_RESCUE_HINT;
      output += ARCHIVE_EXPLORE_HINT;
      return output;
    }

    case "rescue": {
      if (!observationId) return ARCHIVE_RESCUE_NEEDS_ID;

      const obs = await dbOf(env).one(`
        SELECT o.id, o.content, e.name as entity_name
        FROM observations o
        JOIN entities e ON o.entity_id = e.id
        WHERE o.id = $1 AND o.archived_at IS NOT NULL
      `, [observationId]);

      if (!obs) return ARCHIVE_NOT_IN_ARCHIVE(observationId);

      // Un-archive via the shared engine (collision-audit.md C-1): clears
      // archived_at + resets novelty_score/last_surfaced_at so the scorer
      // actually resurfaces this again, rather than a bare inline UPDATE.
      // The rescue is the mind's, and goes in the deep ledger (0040).
      await rescueObservation(env, observationId, { by: "self" });

      return ARCHIVE_RESCUED(observationId, obs.entity_name, String(obs.content).slice(0, 100));
    }

    case "put_away": {
      // Look back (fix plan, 27 Nov 2026): heavy memories consolidation sent to the deep and still there. A read only.
      const { rows, total } = await readPutAway(env, PUT_AWAY_SHOWN_MAX);
      if (!rows.length) return PUT_AWAY_NONE;
      let output = PUT_AWAY_HEADING(rows.length, total);
      for (const r of rows) {
        const when = r.archivedAt ? ` archived ${houseDay(r.archivedAt)}` : "";
        output += `**#${r.id}** [heavy]${when}\n**${r.entity}**: ${r.content.slice(0, 200)}${r.content.length > 200 ? "..." : ""}\n`;
        if (r.gistId !== null && r.gist) output += PUT_AWAY_GIST(r.gistId, r.gist.slice(0, 120));
        output += "\n";
      }
      output += PUT_AWAY_TAIL(total - rows.length);
      return output;
    }

    case "explore": {
      if (!query) return ARCHIVE_EXPLORE_NEEDS_QUERY;

      // Semantic search within archived observations — the archived filter
      // runs inside the vector search, so active memories crowding the
      // neighbourhood can't push the archived ones out of the top 20.
      // external_embedding off (review item 15): the query stays home.
      let vectorResults: Awaited<ReturnType<typeof searchVectors>>;
      try {
        vectorResults = await searchVectors(env, query, 20, { archivedObservationsOnly: true });
      } catch (e) {
        if (isKeptHome(e)) return MEANING_LOOKUP_KEPT_HOME;
        throw e;
      }

      if (!vectorResults.matches?.length) {
        return ARCHIVE_NOTHING_RESONATES(query);
      }

      // Get observation IDs from vector results
      const obsIds: number[] = [];
      for (const match of vectorResults.matches) {
        if (match.id.startsWith('obs-')) {
          const parts = match.id.split('-');
          if (parts.length >= 3) {
            obsIds.push(parseInt(parts[2]));
          }
        }
      }

      if (!obsIds.length) {
        return ARCHIVE_NOTHING_RESONATES(query);
      }

      // Fetch only archived observations from those IDs
      const archived = await dbOf(env).many(`
        SELECT o.id, o.content, o.weight, o.emotion, o.archived_at,
               e.name as entity_name, e.entity_type
        FROM observations o
        JOIN entities e ON o.entity_id = e.id
        WHERE o.id IN (${marks(obsIds.length)}) AND o.archived_at IS NOT NULL
        ORDER BY o.archived_at DESC
        LIMIT 10
      `, obsIds);

      if (!archived.length) {
        return ARCHIVE_ALL_STILL_ACTIVE(query);
      }

      let output = ARCHIVE_EXPLORE_HEADING(query);
      output += ARCHIVE_EXPLORE_INTRO;

      for (const obs of archived) {
        const emotionTag = obs.emotion ? ` [${obs.emotion}]` : '';
        output += `**#${obs.id}** [${obs.weight}]${emotionTag}\n`;
        output += `**${obs.entity_name}** (${obs.entity_type}): ${String(obs.content).slice(0, 150)}...\n\n`;
      }
      output += ARCHIVE_EXPLORE_TAIL;
      return output;
    }

    case "keep": {
      if (!observationId) return ARCHIVE_KEEP_NEEDS_ID;
      const reason = reasonOf(params.reason);
      if (!reason || reason.length > DEEP_REASON_MAX) return KEEP_NEEDS_REASON;
      const obs = await dbOf(env).one(`SELECT id, archived_at FROM observations WHERE id = $1`, [observationId]);
      if (!obs) return ARCHIVE_OBS_NOT_FOUND(observationId);
      if (obs.archived_at || !(await keepObservation(env, observationId, reason))) return KEEP_IN_DEEP(observationId);
      return KEPT(observationId, reason);
    }

    case "unkeep": {
      if (!observationId) return ARCHIVE_UNKEEP_NEEDS_ID;
      const obs = await dbOf(env).one(`SELECT id FROM observations WHERE id = $1`, [observationId]);
      if (!obs) return ARCHIVE_OBS_NOT_FOUND(observationId);
      if (!(await unkeepObservation(env, observationId))) return NOT_KEPT(observationId);
      return UNKEPT(observationId);
    }

    case "let_go": {
      if (!observationId) return ARCHIVE_LET_GO_NEEDS_ID;
      const reason = reasonOf(params.reason);
      if (reason && reason.length > DEEP_REASON_MAX) return LET_GO_REASON_TOO_LONG;
      const obs = await dbOf(env).one(`SELECT id, archived_at, kept_at, kept_reason FROM observations WHERE id = $1`, [observationId]);
      if (!obs) return ARCHIVE_OBS_NOT_FOUND(observationId);
      if (obs.archived_at) return ALREADY_DEEP(observationId);
      // Two acts, both the mind's and both ledgered: a keep is ended by
      // unkeep, never passed over by let_go.
      if (obs.kept_at) return LET_GO_KEPT(observationId, String(obs.kept_reason ?? ""));
      // Any weight, heavy too: a heavy memory never fades on a timer, only
      // by the mind's own act (Simon and Ghost, answer 2).
      if (!(await archiveObservation(env, observationId, { by: "self", rule: "let_go", reason }))) {
        // Kept since the read above: the keep stands, said as a keep.
        const keptReason = await keptReasonOf(env, observationId);
        return keptReason !== null ? LET_GO_KEPT(observationId, keptReason) : ALREADY_DEEP(observationId);
      }
      return LET_GO(observationId);
    }

    case "policy": {
      let policy: ForgettingPolicy;
      try {
        policy = await readForgettingPolicy(env);
      } catch (e) {
        return POLICY_UNREAD(e instanceof Error ? e.message : String(e));
      }
      const kept = await dbOf(env).one(`SELECT COUNT(*)::int AS n FROM observations WHERE kept_at IS NOT NULL AND archived_at IS NULL`);
      return POLICY_LINES(policy, Number(kept?.n ?? 0));
    }

    default:
      if (await hasForgettingKey(env)) return UNKNOWN_ACTION_FORGETTING(action);
      return ARCHIVE_UNKNOWN_ACTION(action);
  }
}

export const MIND_ARCHIVE_TOOL: MCPToolDefinition = {
  name: "mind_archive",
  description: MIND_ARCHIVE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "rescue", "explore", "put_away"],
        description: MIND_ARCHIVE_PARAMS.action
      },
      observation_id: {
        type: "number",
        description: MIND_ARCHIVE_PARAMS.observation_id
      },
      query: {
        type: "string",
        description: MIND_ARCHIVE_PARAMS.query
      }
    },
    required: []
  }
};
