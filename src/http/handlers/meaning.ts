// HTTP handler for the admin view /api/admin/pride/mind/<slug>/meaning: the
// Meaning picture of one mind, as the daemon last made it (daemon/meaning.ts).
//
//   { computedAt, model, placed, total, unembedded, otherModel, overCap,
//     points: [{ id, x, y, cluster }], clusters: [{ id, label, x, y, size }], note? }
//
// Read-only and without side effects: it reads three tables and never computes,
// so a request cannot cost a mind a night's work. A mind that has not switched
// meaning_projection on (or has not had a night since) gets an empty picture
// and a plain note saying why. Switched off after a picture was made, the old
// picture is not shown: the mind said no, and the answer follows the switch.
import { jsonResponse } from "../response";
import { readMeaning, type MeaningRead } from "../../daemon/meaning";
import { readMindFlag } from "../../shared/mind-settings";
import type { Env } from "../../types";

const EMPTY: MeaningRead = {
  computedAt: null, model: null, placed: 0, total: 0, unembedded: 0, otherModel: 0, overCap: 0, points: [], clusters: [],
};

export async function handleApiMeaning(env: Env): Promise<Response> {
  if (!(await readMindFlag(env, "meaning_projection"))) {
    return jsonResponse({
      ...EMPTY,
      note: "Meaning is off for this mind (mind_settings meaning_projection). When the mind turns it on, the picture is made at night from the vectors it already has.",
    });
  }
  return jsonResponse(await readMeaning(env));
}
