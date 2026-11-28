/**
 * handleMindThread — thread CRUD (list/add/resolve).
 * Active intentions and tracked items.
 * update/delete live in http/handlers/threads.ts, not here.
 *
 * An open thread carries a vector (thread-{id}) so mind_search can find it;
 * resolving withdraws it. See shared/carried-vectors.ts.
 */

import type { Env } from "../../types";
import { generateId } from "../../shared/text";
import { mcpContext, provenanceSql } from "../../memory/context";
import { populateThreadEntities, readThreadTagNames } from "../../shared/thread-entities";
import { bestEffort, syncThreadVector } from "../../shared/carried-vectors";
import { readMindFlag } from "../../shared/mind-settings";
import { houseDay } from "../../shared/time";
import { carryColumns, resolveThread, type ResolvedThreadFields } from "../../memory/threads";
import { receiptedWrite } from "../../memory/receipts";
import { reusingEmbedding, type Embedded } from "../../memory/thread-dedupe";
import {
  areaPath, dayText, effectivePriority, isDue, listAreas, THREAD_FIELD_RESURFACE, waitingLine, AreaRow,
} from "../../memory/thread-areas";
import {
  THREAD_FIELD_AREA, THREAD_FIELD_PEOPLE, THREAD_PRIORITY_DECAY_NOTE, THREADS_NONE_WITH_STATUS,
  THREADS_ACTIVE_HEADING, THREAD_CONTEXT_LINE, THREADS_STALE_HEADING, THREADS_GRAVEYARD_HEADING,
  THREADS_GRAVEYARD_NOTE, THREADS_STATUS_HEADING, THREAD_ADD_NEEDS_CONTENT, THREAD_CREATED, THREAD_RESOLVE_NEEDS_ID,
  THREAD_NOT_FOUND_ID, THREAD_RESOLVED_REPLY, THREAD_FIRST_RESOLUTION_STANDS, THREAD_UNKNOWN_ACTION,
} from "../../voice/threads";
import { dbOf } from "../../db";

export async function handleMindThread(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = params.action as string;

  switch (action) {
    case "list": {
      const status = (params.status as string) || "active";
      const verbose = params.verbose === true;
      const query = status === "all"
        ? `SELECT * FROM threads ORDER BY created_at DESC`
        : `SELECT * FROM threads WHERE status = $1 ORDER BY created_at DESC`;
      const results = await dbOf(env).many(query, status === "all" ? [] : [status]);

      if (!results.length) return THREADS_NONE_WITH_STATUS(status);

      // thread_areas (sleep wave): a high thread untouched for THREAD_PRIORITY_DECAY_DAYS is shown as medium (stored as it was),
      // and a thread's title, area, who it waits on, when it should come back and who it is about are said beside its words.
      // Off: neither is read, and the text is what it was.
      const areasOn = await readMindFlag(env, "thread_areas");
      const now = new Date();
      let areas: AreaRow[] = [];
      let tags = new Map<string, string[]>();
      if (areasOn) {
        try {
          areas = await listAreas(dbOf(env));
          tags = await readThreadTagNames(dbOf(env), results.map((t) => String(t.id)));
        } catch (e) {
          console.error(`[active_open] areas not read: ${e instanceof Error ? e.message : e}`);
        }
      }
      const today = houseDay(now);
      /** The priority shown, and the decay note that goes with it. */
      const shown = (t: Record<string, unknown>): { priority: unknown; note: string } => {
        if (!areasOn) return { priority: t.priority, note: "" };
        const eff = effectivePriority({ priority: t.priority as string | null, updated_at: t.updated_at as Date | null, priority_set_at: t.priority_set_at as Date | null }, now);
        return { priority: eff.priority, note: eff.decayedFromDays == null ? "" : ` ${THREAD_PRIORITY_DECAY_NOTE(String(t.priority), eff.decayedFromDays)}` };
      };
      const fieldsLine = (t: Record<string, unknown>): string => {
        if (!areasOn) return "";
        const parts: string[] = [];
        const area = t.area_id == null ? undefined : areas.find((a) => a.id === Number(t.area_id));
        if (area) parts.push(THREAD_FIELD_AREA(areaPath(area, areas)));
        const waiting = waitingLine(t);
        if (waiting) parts.push(waiting);
        if (t.resurface_at != null) parts.push(THREAD_FIELD_RESURFACE(dayText(t.resurface_at), isDue(t, today)));
        const people = tags.get(String(t.id));
        if (people?.length) parts.push(THREAD_FIELD_PEOPLE(people));
        return parts.length ? `${parts.join(" · ")}\n` : "";
      };
      const heading = (t: Record<string, unknown>): string => {
        const s = shown(t);
        const title = areasOn && typeof t.title === "string" && t.title.trim() ? ` — ${t.title.trim()}` : "";
        return `**${t.id}** [${s.priority}] ${t.thread_type}${s.note}${title}\n`;
      };

      // Tiered rendering for the active list (2026-07-02). Rendering every
      // active thread in full grew to an 82KB dump once fossils accumulated —
      // the holding region drowned every wake. Tiers mirror the D3 staleness
      // strata: fresh (<14d since touched) render full, stale (14-30d) render
      // one-line, graveyard (30d+) render title-only. `verbose: true` restores
      // the full dump when the whole attic is genuinely wanted.
      if (status === "active" && !verbose) {
        const ageDays = (t: Record<string, unknown>): number => {
          const ts = t.updated_at ?? t.created_at;
          const ms = Date.now() - new Date(String(ts)).getTime();
          return Number.isFinite(ms) ? ms / 86_400_000 : 0;
        };

        const fresh: Record<string, unknown>[] = [];
        const stale: Record<string, unknown>[] = [];
        const graveyard: Record<string, unknown>[] = [];
        for (const t of results) {
          const age = ageDays(t);
          if (age >= 30) graveyard.push(t);
          else if (age >= 14) stale.push(t);
          else fresh.push(t);
        }

        const oneLine = (t: Record<string, unknown>, chars: number) => {
          const content = String(t.content ?? "").replace(/\s+/g, " ");
          const clipped = content.length > chars ? `${content.slice(0, chars)}...` : content;
          return `- **${t.id}** [${shown(t).priority}] ${clipped}\n`;
        };

        let output = THREADS_ACTIVE_HEADING(results.length, fresh.length, stale.length, graveyard.length);

        for (const t of fresh) {
          output += heading(t);
          output += `${t.content}\n`;
          if (t.context) output += THREAD_CONTEXT_LINE(t.context);
          output += fieldsLine(t);
          output += "\n";
        }

        if (stale.length) {
          output += THREADS_STALE_HEADING;
          for (const t of stale) output += oneLine(t, 140);
          output += "\n";
        }

        if (graveyard.length) {
          output += THREADS_GRAVEYARD_HEADING;
          for (const t of graveyard) output += oneLine(t, 80);
          output += THREADS_GRAVEYARD_NOTE;
        }

        return output;
      }

      let output = THREADS_STATUS_HEADING(status.toUpperCase());
      for (const t of results) {
        output += heading(t);
        output += `${t.content}\n`;
        if (t.context) output += THREAD_CONTEXT_LINE(t.context);
        output += fieldsLine(t);
        output += "\n";
      }
      return output;
    }

    case "add": {
      const content = params.content as string;
      if (!content) {
        return THREAD_ADD_NEEDS_CONTENT;
      }
      const id = generateId("thread");
      const thread_type = (params.thread_type as string) || "intention";
      const context = (params.context as string) || null;
      const priority = (params.priority as string) || "medium";

      const prov = await provenanceSql(env, mcpContext());
      // thread_areas: active_carry hands over the new fields, already checked (memory/threads.ts resolveThreadFields). Only that door does.
      const extra = params.fields ? carryColumns(params.fields as ResolvedThreadFields) : null;
      // With a write receipt in play (memory/receipts.ts) the row is written on a transaction that takes it first.
      await receiptedWrite(env, (db) => db.exec(
        `INSERT INTO threads (id, thread_type, content, context, priority, status${prov.columns}${extra?.columns ?? ""})
         VALUES ($1, $2, $3, $4, $5, 'active'${prov.marks(6)}${extra?.marks(6 + prov.values.length) ?? ""})`,
        [id, thread_type, content, context, priority, ...prov.values, ...(extra?.values ?? [])],
      ));

      await populateThreadEntities(env, id, content, context);
      const embed = reusingEmbedding(params.embedded as Embedded | undefined);
      await bestEffort(`Thread vector for ${id}`, () => syncThreadVector(env, id, embed));

      return THREAD_CREATED(id, content);
    }

    case "resolve": {
      const thread_id = params.thread_id as string;
      if (!thread_id) return THREAD_RESOLVE_NEEDS_ID;
      const resolution = (params.resolution as string) || null;

      // One rule for every door (memory/threads.ts resolveThread): a retry must not replace the first resolution.
      const outcome = await resolveThread(env, thread_id, resolution, "mind");
      if (outcome === "missing") return THREAD_NOT_FOUND_ID(thread_id);
      if (outcome === "different") return THREAD_FIRST_RESOLUTION_STANDS(thread_id);
      return THREAD_RESOLVED_REPLY(thread_id);
    }

    // update/delete live in http/handlers/threads.ts (independent inline SQL,
    // no caller in this facade ever passes those actions — dead-code report §3).

    default:
      return THREAD_UNKNOWN_ACTION(action);
  }
}
