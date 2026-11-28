/**
 * Session reflection — generates one concise insight from the last ~35 minutes
 * of observations and stores it as a journal entry of type "reflection". The
 * insight is also embedded back into Vectorize so it can echo into future
 * surfacing.
 *
 * Phase 3 step 4: the reflection is a derived row written through src/memory
 * (derive.ts) as 'daemon:reflection:<model>' (the voice that answered), citing every observation it read
 * ('reflects_on'), in one transaction with those citations. It is the
 * daemon's reading, never the mind's own journal (step 0 keeps it out of the
 * journal slots; Simon: "Keep generating them as a labelled reading").
 *
 * Skips if fewer than REFLECTION_MIN_OBS recent observations exist. A memory an
 * earlier reflection reflected on does not count: each is read once (item 17).
 *
 * Resolves to the journal id it wrote (for the night log, 0037), or null
 * when it wrote none.
 *
 * Review item 15: with mind_settings.external_reflection off for this mind
 * nothing is read or sent; null. With external_embedding off the journal is
 * written and left without a vector.
 *
 * Phase 6 b2 (Ghost, 5 Oct 2026): the reading is asked of Cloudflare Workers
 * AI (daemon/text-model.ts), not Google Gemini. Only the asking moved: the
 * reading is embedded by the mind's own provider (getEmbedding below; Workers
 * AI for every mind since 11 Oct 2026), under external_embedding. If no voice answers, nothing
 * is written that tick and the error reaches runPass ("Reflection skipped,
 * nothing written: ..."), so mind_health says so. No fallback to Gemini.
 *
 * Idle thresholds (sleep wave, D14; switch idle_thresholds, off by default):
 * the 35-minute window with REFLECTION_MIN_OBS memories starves a quiet mind.
 * With the switch on, when that window is short and it is the mind's night,
 * and no reflection was written in the last REFLECTION_NIGHT_QUIET_HOURS, and
 * the last REFLECTION_NIGHT_HOURS hold at least REFLECTION_NIGHT_MIN_OBS
 * memories, the pass reflects over those instead (newest first, at most
 * REFLECTION_NIGHT_MAX_OBS). Written as 'daemon:reflection:<model>' citing
 * what it read, exactly as above; at most one a night, because the quiet
 * hours hold any reflection, the 35-minute one too. external_reflection off
 * still reads and sends nothing. With the switch off, nothing here runs and
 * the pass reads what it always read.
 *
 * A cite-guard refusal is let through, not caught: it reaches runPass, which
 * names it in the night log and mind_health (daemon/cite-guard.ts). Every
 * other error is logged and the pass writes nothing, as before.
 */

import type { Env } from "../types";
import {
  REFLECTION_MIN_OBS, REFLECTION_NIGHT_HOURS, REFLECTION_NIGHT_MAX_OBS, REFLECTION_NIGHT_MIN_OBS, REFLECTION_NIGHT_QUIET_HOURS,
} from "../shared/constants";
import { readMindFlag } from "../shared/mind-settings";
import { isNightAt, localDay, mindTimeZone } from "../shared/time";
import { getEmbedding } from "../shared/mind-helpers";
import { daemonContext } from "../memory/context";
import { journalVectorItem } from "../memory/journals";
import { writeDerived } from "../memory/derive";
import type { GenerateText } from "./consolidation";
import { isKeptHome, readExternal } from "../shared/leaves";
import { citeRefusal } from "./cite-guard";
import { workersAiGenerate } from "./text-model";
import { degenerateTextReason } from "./dream-compose";
import { dbOf } from "../db";
import { vectorUpsert } from "../vectors";

/**
 * The pass as written_by records it: 'reflection:<model that answered>', so
 * 'daemon:reflection:<model>', the shape a dream has ('daemon:dream:<composed_by>').
 * derived_must_cite reads the second segment ('reflection') and so does every
 * reader that shows a pass (daemonPassOf, memory/context.ts). journals has no
 * column of its own for the voice (dreams.composed_by, 0013, is the model).
 */
function reflectionPass(model: string): string {
  return `reflection:${model.trim() || "unknown"}`;
}

/**
 * The night fallback's memories (D14): none unless idle_thresholds is on, it is
 * the mind's night at `now`, no reflection was written in the last
 * REFLECTION_NIGHT_QUIET_HOURS, and the last REFLECTION_NIGHT_HOURS hold at
 * least REFLECTION_NIGHT_MIN_OBS. Newest first, at most REFLECTION_NIGHT_MAX_OBS.
 * Day ticks never reach the switch.
 */
/**
 * "Not already reflected on" (item 17: a memory is read by ONE reflection): the memories no reflection cites
 * ('reflects_on').
 */
function notReflectedOn(alias: string): string {
  return `AND NOT EXISTS (
        SELECT 1 FROM citations c
        WHERE c.source_table = 'observations' AND c.source_id = ${alias}.id::text AND c.role = 'reflects_on'
      )`;
}

async function nightFallback(env: Env, now: Date): Promise<Array<Record<string, unknown>>> {
  if (!isNightAt(mindTimeZone(env), now)) return [];
  if (!(await readMindFlag(env, "idle_thresholds"))) return [];
  const quietSince = new Date(now.getTime() - REFLECTION_NIGHT_QUIET_HOURS * 3600 * 1000).toISOString();
  const recent = await dbOf(env).one(`
    SELECT 1 AS written FROM journals WHERE journal_type = 'reflection' AND created_at > $1::timestamptz LIMIT 1
  `, [quietSince]);
  if (recent) return [];
  const since = new Date(now.getTime() - REFLECTION_NIGHT_HOURS * 3600 * 1000).toISOString();
  const rows = await dbOf(env).many(`
    SELECT o.id, o.content, o.emotion, o.weight, e.name as entity_name
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > $1::timestamptz
      ${notReflectedOn("o")}
    ORDER BY o.added_at DESC
    LIMIT ${REFLECTION_NIGHT_MAX_OBS}
  `, [since]);
  const results = rows as Array<Record<string, unknown>>;
  return results.length >= REFLECTION_NIGHT_MIN_OBS ? results : [];
}

export async function generateSessionReflection(
  env: Env,
  generate: GenerateText = workersAiGenerate,
  now: Date = new Date(),
): Promise<number | null> {
  if (!(await readExternal(env, "external_reflection"))) return null;
  const recentObs = await dbOf(env).many(`
    SELECT o.id, o.content, o.emotion, o.weight, e.name as entity_name
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > NOW() - INTERVAL '35 minutes'
      -- Item 17 (25 Oct 2026): a memory is read by ONE reflection. The window is a little wider than a
      -- tick (35 minutes against 30) so a late tick loses nothing, and what a reflection already reflected
      -- on is cited ('reflects_on'), so the next one leaves it out instead of reading it again.
      ${notReflectedOn("o")}
    ORDER BY o.added_at DESC
  `);

  let read: Array<Record<string, any>> = recentObs;
  if (read.length < REFLECTION_MIN_OBS) {
    read = await nightFallback(env, now);
    if (!read.length) return null;
  }

  const obsText = read.map((o: any) =>
    `[${o.entity_name}] ${o.content}${o.emotion ? ` (${o.emotion})` : ''}`
  ).join('\n');

  const prompt = `You are reflecting on recent experiences stored in memory. Based on these ${read.length} recent memories, generate one concise insight (1-2 sentences) about what pattern or theme emerges. Be specific and observational, not generic.\n\n${obsText}\n\nInsight:`;

  // Asked outside the try below: if no voice answers, the error reaches runPass,
  // so mind_health and the night log say Reflection failed and why, instead of
  // the pass looking fine. Nothing has been written at this point.
  let insight: string;
  let voice: string;
  try {
    ({ text: insight, model: voice } = await generate(env, prompt));
  } catch (e) {
    throw new Error(`Reflection skipped, nothing written: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!insight || insight.length < 10) return null;
  // The same check the voices apply (text-model.ts): a reading that is junk is not written, and so cites nothing,
  // so it uses up no memory (item 17: a cited memory is not read again).
  const junk = degenerateTextReason(insight);
  if (junk) {
    console.error(`Reflection skipped, nothing written or cited: the reading is degenerate (${junk}; ${insight.length} chars)`);
    return null;
  }

  let written: number | null = null;
  try {
    // The mind's own day (audit 5, finding 7): a reading written just after midnight in its zone is dated that day, not by UTC.
    const entryDate = localDay(now, mindTimeZone(env));
    // Exactly the rows the prompt showed: those are what it read.
    const cited = read.map((o: any) => ({
      sourceTable: "observations", sourceId: o.id as number, role: "reflects_on" as const,
    }));
    const journalId = await writeDerived(env, daemonContext(reflectionPass(voice)), "journals", {
      entry_date: entryDate,
      content: insight.trim(),
      tags: '["reflection","daemon"]',
      emotion: null,
      journal_type: "reflection",
    }, cited);
    written = journalId;

    // Vectorize the reflection, after COMMIT
    const embedding = await getEmbedding(env, insight.trim());
    await vectorUpsert(dbOf(env), [journalVectorItem({
      id: journalId, entry: insight.trim(), entryDate, journalType: "reflection", addedAt: new Date().toISOString(),
    }, embedding)]);

    console.log(`Reflection generated: ${insight.trim().slice(0, 80)}...`);
  } catch (e) {
    // The cite guard refused the reading: say so where the mind can see it (runPass).
    if (citeRefusal(e)) throw e;
    // A vector kept home (external_embedding off) is the mind's choice, not an error.
    if (!isKeptHome(e)) console.log(`Reflection error: ${e}`);
  }
  // Written even when the vector after COMMIT failed: the journal is there.
  return written;
}
