/**
 * What a tick reads before its stages run, and the forgetting clock it reads
 * a little after: the 48-hour observation window, the mood the mind is shown,
 * core affect and modulation (readTickBasis), and the dormancy clock
 * (readTickClock). Shared by the tick (./stages/context, ./stages/feel) and by
 * scripts/maintenance/run-pass.ts, so a pass run on its own sees what the tick
 * would have given it. Reads only. ./index re-exports both.
 */

import type { Env } from "../types";
import { computeMoodFromAffect, type MoodResult } from "./mood";
import { computeCoreAffect, deriveModulation, loadMindLexicon, type CoreAffect } from "./affect";
import { readDormancy, type Dormancy } from "./dormancy";
import { readLivedClock } from "./lived-days";
import { readMindFlagStrict } from "../shared/mind-settings";
import { thresholdsFor } from "../shared/thresholds";
import { readOrNull, runPass, say, type PassRecord } from "./tick-pass";
import { dbOf } from "../db";
import { OBSERVATION_OWN } from "../memory/unlinked";

/**
 * What a tick reads before its passes: the 48-hour observation window, the
 * mood the mind is shown (from the affect stream), the mind's lexicon, core
 * affect and the modulation the passes ride on. The window and the mood are
 * read as a pass is (a failure is
 * recorded as a failed pass): if the window cannot be read, `recentObs` is
 * null and the analysis of it is held back; if the mood cannot be read,
 * `mood` is null, no mood is invented, core affect is null and the
 * modulation is the default. Shared by the tick and by
 * scripts/maintenance/run-pass.ts, so a pass run on its own sees what the tick
 * would have given it. Reads only.
 */
export async function readTickBasis(env: Env, now: Date, passes?: PassRecord[]) {
  const cutoffHours = 48;
  const cutoff = new Date(now.getTime() - cutoffHours * 60 * 60 * 1000);
  const cutoffStr = cutoff.toISOString();

  // Pull recent observations (with entities + weight for emotional intensity). Read as the mood
  // is: a failed read is recorded as a failed pass, and `recentObs` is null (the basis is
  // unavailable). Only the analysis that needs these rows is held back; the passes that read
  // their own data run as they always did.
  const recentObs: Array<Record<string, unknown>> | null = (await readOrNull(env, "Recent observations read", () => dbOf(env).many(`
    SELECT e.name, e.entity_type, o.context, o.content, o.added_at, o.emotion, o.weight
    FROM observations o
    JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > $1
      -- What the mind wrote: the night's gists are not their activity, and made every gathered thing "hot" (round 2, daemon M2)
      AND ${OBSERVATION_OWN}
    ORDER BY o.added_at DESC
  `, [cutoffStr]), passes));

  // Mood is read from the affect stream, on the time each feeling was recorded.
  // A read that fails costs the mood-dependent steps of this tick, not the tick.
  const mood: MoodResult | null = (await runPass(env, "Mood read", () => computeMoodFromAffect(env, cutoffStr, now), passes)) ?? null;

  // === Limbic layer (2026-07-02) — core affect + modulation ===
  // Valence × arousal centroid over the tokenized emotion signal. The
  // modulation object is the amygdala's hands: it adjusts the dream zone,
  // consolidation aggressiveness, and redolence sensitivity downstream.
  // The mind's own words (mind_lexicon) are read first; none → the shared
  // lexicon alone, exactly as before. loadMindLexicon never throws.
  const mindLexicon = await loadMindLexicon(env);
  const coreAffect: CoreAffect | null = mood ? computeCoreAffect(mood.emotionCounts, 3, mindLexicon) : null;
  // The dream zone is a cosine band in the mind's embedder's space. No vector exists
  // yet at this point, so it is taken from one provider read (thresholdsFor); the
  // seeds' own embeds read the same kept name (see processDream for the accepted gap).
  const modulation = deriveModulation(coreAffect, await thresholdsFor(env));

  return { cutoffStr, recentObs, mood, mindLexicon, coreAffect, modulation };
}

export type TickBasis = Awaited<ReturnType<typeof readTickBasis>>;

/**
 * The tick's forgetting clock (review item 9). The Dormancy pass reads it
 * strictly: when the read fails, the pass
 * is recorded failed (so failed_passes shows it) and holdForgetting is true,
 * and the clock-based forgetting (deep archive, decay of the
 * unaccessed, the novelty age penalty) skips this tick instead of running on
 * wall-clock ages a dormant mind's paused clock was protecting it from.
 */
export async function readTickClock(env: Env, now: Date, passes?: PassRecord[]): Promise<{
  dormancy: Dormancy | undefined;
  clock: Dormancy | undefined;
  holdForgetting: boolean;
}> {
  const dormancy = await runPass(env, "Dormancy", () => readDormancy(env, now, { strict: true }), passes);
  if (!dormancy) {
    say(env, "Dormancy unread: archive, decay and novelty age hold this tick");
    return { dormancy, clock: undefined, holdForgetting: true };
  }
  // lived_days (./lived-days, off by default) is the mind's own choice, whether or not dormancy is on: a mind that switched it
  // on has its fading ages (deep archive, decay of the unaccessed, the novelty age) counted in days it lived, in place of
  // dormancy's paused spans, even with the dormancy switch off. Dormancy's other behaviours (the dream gate, the away line,
  // mind_health) stay under dormancy's own switch. A mind with lived_days off never reaches the pass: no pass is recorded and the
  // clock is dormancy's if dormancy is on, else none, as before.
  // The switch is read strictly (audit 27 Nov 2026, finding 2): a failed read is not "off", which would run this tick on
  // dormancy's clock or the calendar for a mind that chose lived days. It is recorded as the pass failing, and the
  // forgetting passes hold, as they do when the lived days themselves cannot be read.
  // readOrNull records only a failure, so a mind with the switch off has no pass on its night, as before.
  const livedOn = await readOrNull(env, "Lived days", () => readMindFlagStrict(env, "lived_days"), passes);
  if (livedOn === null) {
    say(env, "Lived days unread: archive, husk, decay and novelty age hold this tick");
    return { dormancy, clock: undefined, holdForgetting: true };
  }
  if (livedOn) {
    const lived = await runPass(env, "Lived days", () => readLivedClock(env, now, { strict: true }), passes);
    if (!lived) {
      say(env, "Lived days unread: archive, decay and novelty age hold this tick");
      return { dormancy, clock: undefined, holdForgetting: true };
    }
    // Dormancy's own fields stay (the dream gate and the away line read them); only the paused spans are the lived-day clock's.
    return { dormancy, clock: { ...dormancy, now: lived.now, spans: lived.spans, indexed: true }, holdForgetting: false };
  }
  return { dormancy, clock: dormancy.enabled ? dormancy : undefined, holdForgetting: false };
}
