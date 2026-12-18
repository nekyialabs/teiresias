// The switches that need another one on: said by the dashboard beside the switch, never enforced. Plain: no database.
import assert from "node:assert/strict";
import test from "node:test";

import { SWITCHES } from "../src/minds/switches";

test("switch prerequisites: the pairs, and every one names a real switch", () => {
  const needs = Object.fromEntries(SWITCHES.filter((s) => s.needs?.length).map((s) => [s.key, s.needs]));
  assert.deepEqual(needs, {
    link_names: ["links"],
    lesson_proposals: ["external_consolidation", "lessons"],
    fade_question: ["lessons"],
    lesson_triggers: ["lessons"],
    lesson_strength_rank: ["lessons"],
    tool_shape_only: ["tool_shape"],
  });
  const keys = new Set(SWITCHES.map((s) => s.key));
  for (const s of SWITCHES) for (const n of s.needs ?? []) assert.ok(keys.has(n) && n !== s.key, `${s.key} needs ${n}`);
});

test("switch prerequisites: the switches are the same number and in the same order", () => {
  assert.equal(SWITCHES.length, 33, "24, the three of the regions audit, less link_fade unlisted, tool_log_trim and proximity_evidence (27 Nov 2026), search_seen and front_coverage (29 Nov 2026), cue_index (1 Dec 2026), tool_shape and tool_shape_only (18 Dec 2026)");
  assert.deepEqual(SWITCHES.map((s) => s.key).slice(0, 10), [
    "external_embedding", "external_reflection", "external_consolidation", "external_dreams", "links",
    "link_names", "lessons", "lesson_proposals", "thread_areas", "idle_thresholds",
  ]);
  assert.equal(SWITCHES[SWITCHES.length - 1]!.key, "pride_visible");
});
