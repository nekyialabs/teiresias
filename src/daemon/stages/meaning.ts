/**
 * Meaning: the nightly picture of what a mind's memories mean (../meaning.ts).
 * One pass, night only, and only for a mind that has switched it on
 * (mind_settings.meaning_projection, off by default). It reads the vectors the
 * tick has already settled, so it runs after every pass that embeds, archives
 * or supersedes a memory (forget, consolidate), and just before the snapshot,
 * so it is on the night log and takes no time from the passes a mind can feel.
 * A pass that failed is not tried again for MEANING_RETRY_AFTER_FAILURE_HOURS, so a failure that repeats costs one attempt a night.
 * It sends nothing anywhere: it reads stored vectors and writes three tables.
 *
 * Before it, for a mind whose `cue` switch is on, the cue's commonness (../cue-hubs.ts): how generic each memory is, from the
 * same stored vectors. It is bounded and resumable (a nightly row cap, a time cap per tick) and sends nothing either.
 * After it, for the same minds and only with `external_embedding` on, the cue's passages (../cue-passages.ts): the pieces of long
 * memories, embedded under that switch like the rows they belong to. Bounded and resumable the same way. The house has them OFF
 * (CUE_PASSAGES_ON = false, cue-defaults.ts): the pass does not run and the embedder is not called.
 * Then, for a mind with `links` and `link_names` both on, the name pass (../name-pass.ts): the mind's own memories read for the names and
 * aliases of its things, linked as low-weight mentions that stand. Bounded and resumable like the hubs; no model, nothing sent anywhere.
 * Then, for a mind with `cue_index` on, the cue's index (../cue-index.ts): a map of what the mind keeps, its topics and its busiest things,
 * made once a night from the stored vectors, words and counts. No model, nothing sent anywhere.
 */

import { dbOf } from "../../db";
import { cuePassagesOn } from "../../shared/cue-defaults";
import { clearCueIndex } from "../../shared/cue-index";
import { errClass } from "../../shared/err-class";
import { readExternal } from "../../shared/leaves";
import { readMindFlag } from "../../shared/mind-settings";
import { runCueHubs } from "../cue-hubs";
import { cueIndexFailedTonight, runCueIndex } from "../cue-index";
import { runNamePass } from "../name-pass";
import { runCuePassages } from "../cue-passages";
import { meaningFailedRecently, MEANING_RETRY_AFTER_FAILURE_HOURS, runMeaningProjection } from "../meaning";
import { PASS } from "../night-log";
import type { TickContext } from "./context";

/** Cue commonness, then Cue passages, then the Name pass, then the Cue index, then Meaning projection. Night only, each behind the mind's own switch. */
export async function projectMeaning(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;
  if (!isNight) return;

  // The cue's hubs, for a mind with `cue` on. It reads stored vectors and keeps a
  // number for each memory: no consent switch of its own. n is what this tick computed, or nothing when there was nothing to do.
  if (await readMindFlag(env, "cue")) {
    const hubs = await pass(PASS.cueHubs, () => runCueHubs(env, now), (r) => ({ n: r.computed || null }));
    if (hubs?.computed) say(`Cue commonness: ${hubs.computed} hubs (${hubs.tonight} tonight, ${hubs.ms} ms, ${hubs.stoppedBy})`);

    // The cue's passages: the pieces of long memories, embedded, for a mind with `cue` on and external_embedding on. They ARE
    // the mind's own text sent to its embedding provider, so the pass runs only with that switch on (and the pass reads it again, and
    // every embed call refuses without it). n is the rows it made passages for in this tick, or nothing when there was nothing to do.
    // The house has passages off (CUE_PASSAGES_ON, cue-defaults.ts): the pass is not started, as for any switch that is off. It is not
    // logged and the embedder is not reached; passages already made are left where they are.
    if (cuePassagesOn() && await readExternal(env, "external_embedding")) {
      const passages = await pass(PASS.cuePassages, () => runCuePassages(env, now), (r) => ({ n: r.rows || null }));
      if (passages?.rows) say(`Cue passages: ${passages.passages} passages for ${passages.rows} rows (${passages.tonight} rows tonight, ${passages.ms} ms, ${passages.stoppedBy})`);
    }
  }

  // The name pass, for a mind with `links` AND `link_names` on (links round 2): it reads the mind's own memories for the names and aliases
  // of its things and links them as low-weight mentions that stand. No model and nothing sent anywhere, so no consent switch beyond the
  // mind's own. It reads rows as the tick has left them (after forget, consolidate and the archive), and writes only memory_entities and
  // its own two progress tables. n is the links it wrote in this tick, or nothing when there was nothing to do. The line says counts only.
  if ((await readMindFlag(env, "links")) && (await readMindFlag(env, "link_names"))) {
    const names = await pass(PASS.names, () => runNamePass(env, now), (r) => ({ n: r.written || null }));
    if (names?.reason === "no-self") say("Name pass: not run, no self is anchored");
    else if (names && !names.off && (names.rows || names.namesChanged)) {
      say(`Name pass: ${names.written} links in ${names.rows} rows (${names.forwardRows} new, ${names.lapRows} rescan; ${names.tonight} rows tonight, ${names.ms} ms, ${names.stoppedBy}` +
        `${names.lapActive ? `, rescan lap in progress${names.lapPending ? ", one more waits" : ""}` : ""})`);
    }
  }

  // The cue's index, for a mind with `cue_index` on: a map of what the mind keeps (its topics and its busiest things), made once a local
  // night from the stored vectors, words and counts, after the name pass so the things' counts include tonight's name links. No model and
  // nothing sent anywhere. n is how many memories its topics were made from, or nothing when it was already made this night. A pass that
  // failed tonight waits for the next night, and says so once, at the first tick after the failure. With the switch off, a map made
  // while it was on is emptied: its labels are memories' words.
  if (await readMindFlag(env, "cue_index")) {
    const held = await cueIndexFailedTonight(env, now).catch(() => "no" as const);
    if (held === "no") {
      const index = await pass(PASS.cueIndex, () => runCueIndex(env, now), (r) => ({ n: r.ran ? r.memories : null }));
      if (index?.ran) say(`Cue index: ${index.topics} topic${index.topics === 1 ? "" : "s"} from ${index.memories} of ${index.live} memories, ${index.things} things (${index.ms} ms)`);
    } else if (held === "just-failed") say("Cue index: not tried again tonight after a failure");
  } else if (await clearCueIndex(dbOf(env)).catch((e: unknown) => { console.error(`[cue index] not emptied (${errClass(e)})`); return false; })) {
    say("Cue index: emptied, the switch is off");
  }

  if (!(await readMindFlag(env, "meaning_projection"))) return;

  // A pass that failed is not tried again at the full cost every half hour: it waits, and tries once more the next night.
  // (The failure itself was said when it happened and stays in the failed passes; a read that cannot tell is no reason to hold back.)
  if (await meaningFailedRecently(env, now).catch(() => false)) {
    say(`Meaning: not tried again for ${MEANING_RETRY_AFTER_FAILURE_HOURS} hours after a failure`);
    return;
  }

  // n is what it placed, or nothing when the night was skipped (nothing new, or it ran a few hours ago).
  const result = await pass(PASS.meaning, () => runMeaningProjection(env, now), (r) => ({ n: r.ran ? r.placed : null }));
  if (result?.ran) {
    say(`Meaning: ${result.placed} of ${result.total} memories placed in ${result.themes} theme${result.themes === 1 ? "" : "s"} (${result.ms} ms${result.converged ? "" : ", the plane had not settled"})`);
  }
}
