// HTTP handler for /api/weather/cloud — the mood cloud's weighted terms
// (JSON), so a dashboard can draw a real cloud with font sizes: each term
// has its weight, its size relative to the heaviest (0..1), its tier and the
// number of feelings it comes from.
// Read-only. The cloud is read only for a mind that has mind_settings.mood_cloud
// on; with it off the JSON says so and holds no terms.
import { jsonResponse } from "../response";
import { moodCloudJson, readMoodCloud } from "../../daemon/mood-cloud";
import { readMindFlag } from "../../shared/mind-settings";
import type { Env } from "../../types";

export async function handleApiMoodCloud(env: Env): Promise<Response> {
  const on = await readMindFlag(env, "mood_cloud");
  return jsonResponse(moodCloudJson(on ? await readMoodCloud(env) : null, on));
}
