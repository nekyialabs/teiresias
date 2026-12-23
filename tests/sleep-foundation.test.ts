/**
 * The sleep wave's shared foundation:
 * the constants, the switches, the bars, the lesson vector kind, the stubs'
 * names and the tool definitions. This is the contract the five builders
 * compile against; it asserts shape and values, not behaviour, so a builder
 * replacing a stub body leaves it green. Everything here is switch-off: no
 * stub is called.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import * as constants from "../src/shared/constants";
import { CARRIED_SOURCE_TYPES, SEARCHED_CARRIED_SOURCE_TYPES, lessonVectorId } from "../src/shared/carried-vectors";
import { whatLeavesLines, Leaves } from "../src/shared/leaves";
import type { MindFlag } from "../src/shared/mind-settings";
import { buildVectorUpsert } from "../src/vectors";
import { LESSON_KIND, LINK_KIND, OWN_CAP_KINDS_SQL } from "../src/daemon/proposals";
import * as lessons from "../src/memory/lessons";
import { LESSON_KEEP_TOOL, handleLessonKeep } from "../src/tools/lesson/keep";
import { LESSON_OUTCOME_TOOL, handleLessonOutcome } from "../src/tools/lesson/outcome";
const lessonTools = { LESSON_KEEP_TOOL, handleLessonKeep, LESSON_OUTCOME_TOOL, handleLessonOutcome };
import { ACTIVE_AMEND_TOOL, handleActiveAmend } from "../src/tools/active/amend";
import { threadAreasTools } from "../src/tools/active/carry";
import { ACTIVE_MERGE_TOOL, handleActiveMerge } from "../src/tools/active/merge";
import { ACTIVE_AREA_TOOL, effectiveThreadPriority, handleActiveArea } from "../src/tools/active/area";
const active = { ACTIVE_AMEND_TOOL, handleActiveAmend, threadAreasTools, ACTIVE_MERGE_TOOL, handleActiveMerge, ACTIVE_AREA_TOOL, effectiveThreadPriority, handleActiveArea };
import * as lessonProposalsDaemon from "../src/daemon/lesson-proposals";
import * as lessonProposalsTend from "../src/memory/lesson-proposals";
import { searchExtras } from "../src/tools/mind/search-connected";
import { LESSON_TEXT_MAX } from "../src/shared/constants";
import { LEAVES_LESSON_PROPOSALS, EXTERNAL_FLOWS } from "../src/voice/common";

test("the shared constants have the plan's values", () => {
  const want: Record<string, number> = {
    LINK_NIGHT_WINDOW_DAYS: 3, LINK_NIGHT_CANDIDATES: 40, LINK_TICK_CANDIDATES: 8, LINK_NEIGHBOURS: 5, LINK_PENDING_CAP: 20,
    LINK_OFFER_NIGHTLY: 5, LINK_OFFER_CONFIDENCE: 0.6, LINK_PROPOSAL_TTL_DAYS: 21, LINK_FADE_AFTER_DAYS: 60, LINK_FADE_STEP: 0.05,
    LINK_FADE_FLOOR: 0.3, CONNECTED_MAX: 3, LESSON_PENDING_CAP: 3, LESSON_NIGHTLY: 1, LESSON_MIN_EVIDENCE: 2, LESSON_SHOWN_MAX: 2,
    LESSON_TEXT_MAX: 600, LESSON_SHOWN_WEIGHT: 0.2, LESSON_SHOWN_CAP: 10, THREAD_PRIORITY_DECAY_DAYS: 21, THREAD_TITLE_MAX: 80,
    THREAD_SAME_SOURCE_HOURS: 48, REFLECTION_NIGHT_MIN_OBS: 3, REFLECTION_NIGHT_HOURS: 24, REFLECTION_NIGHT_MAX_OBS: 40,
    REFLECTION_NIGHT_QUIET_HOURS: 20, CONSOLIDATION_LINKED_MIN_OBS: 6,
  };
  for (const [k, v] of Object.entries(want)) assert.equal((constants as Record<string, unknown>)[k], v, k);
});

test("the five sleep-wave switches are MindFlags", () => {
  const flags: MindFlag[] = ["lessons", "lesson_proposals", "thread_areas", "idle_thresholds", "link_fade"];
  assert.equal(new Set(flags).size, 5);
});

test("lesson is a carried source type, never a searched carried section; its vector id parses to source_type lesson", () => {
  assert.ok(CARRIED_SOURCE_TYPES.includes("lesson"));
  assert.ok(!SEARCHED_CARRIED_SOURCE_TYPES.includes("lesson"));
  assert.equal(lessonVectorId(12), "lesson-12");
  const { params } = buildVectorUpsert({ id: lessonVectorId(12), values: [1], model: "m", metadata: { content: "cue" } });
  assert.equal(params[1], "lesson");
  assert.equal(params[2], 12);
  // Only a whole lesson-<digits> id is a lesson.
  assert.equal(buildVectorUpsert({ id: "lesson-x", values: [1], model: "m" }).params[1], "unknown");
});

test("What leaves: the lesson sentence joins the Consolidation line only while lesson_proposals is on and consolidation is on", () => {
  const leaves = Object.fromEntries(EXTERNAL_FLOWS.map((f) => [f.key, true])) as Leaves;
  const consolidation = (lines: string[]) => lines.find((l) => l.trimStart().startsWith("Consolidation:"))!;
  const plain = whatLeavesLines(leaves);
  assert.deepEqual(whatLeavesLines(leaves, { lessonProposals: false }), plain, "absent or false: what it was");
  const on = whatLeavesLines(leaves, { lessonProposals: true });
  assert.equal(consolidation(on), `${consolidation(plain)}. ${LEAVES_LESSON_PROPOSALS}`);
  assert.match(LEAVES_LESSON_PROPOSALS, /^While lesson_proposals is on, up to 6 whole memories .* \(once a night at most\)\.$/);
  assert.deepEqual(on.filter((l) => !l.trimStart().startsWith("Consolidation:")), plain.filter((l) => !l.trimStart().startsWith("Consolidation:")));
  const off = whatLeavesLines({ ...leaves, external_consolidation: false }, { lessonProposals: true });
  assert.deepEqual(off, whatLeavesLines({ ...leaves, external_consolidation: false }), "Rusty: consolidation off, nothing leaves, nothing said");
});

test("the stubs export the contract's names, and the proposal kinds are the plan's", () => {
  for (const f of ["lessonCueText", "keepLesson", "recordOutcome", "readKeptLessonsByIds", "listLessons", "noteLessonsShown", "effectiveStrength"]) {
    assert.equal(typeof (lessons as Record<string, unknown>)[f], "function", f);
  }
  for (const f of ["handleLessonKeep", "handleLessonOutcome"]) assert.equal(typeof (lessonTools as Record<string, unknown>)[f], "function", f);
  for (const f of ["handleActiveAmend", "handleActiveMerge", "handleActiveArea", "threadAreasTools", "effectiveThreadPriority"]) {
    assert.equal(typeof (active as Record<string, unknown>)[f], "function", f);
  }
  assert.equal(typeof lessonProposalsDaemon.runLessonProposals, "function");
  for (const f of ["lessonOffersSection", "acceptLessonProposal", "rejectLessonProposal"]) {
    assert.equal(typeof (lessonProposalsTend as Record<string, unknown>)[f], "function", f);
  }
  assert.equal(LINK_KIND, "link");
  assert.equal(LESSON_KIND, "lesson");
  // P2 owns the cap list: both kinds have a cap of their own and take no place under the shared one.
  assert.match(OWN_CAP_KINDS_SQL, /'link'/);
  assert.match(OWN_CAP_KINDS_SQL, /'lesson'/);
});

test("the five tools are defined with their names and Corin's descriptions, and none is in the registry", async () => {
  const defs = [lessonTools.LESSON_KEEP_TOOL, lessonTools.LESSON_OUTCOME_TOOL, active.ACTIVE_AMEND_TOOL, active.ACTIVE_MERGE_TOOL, active.ACTIVE_AREA_TOOL];
  assert.deepEqual(defs.map((d) => d.name), ["lesson_keep", "lesson_outcome", "active_amend", "active_merge", "active_area"]);
  for (const d of defs) {
    assert.ok(d.description.length > 40, d.name);
    assert.equal((d.inputSchema as { type: string }).type, "object", d.name);
  }
  assert.match(lessonTools.LESSON_KEEP_TOOL.description, /^Keep a lesson: what you learned, when it will matter/);
  assert.match(String((lessonTools.LESSON_KEEP_TOOL.inputSchema as { properties: { text: { description: string } } }).properties.text.description), new RegExp(`${LESSON_TEXT_MAX}`));
  assert.deepEqual((lessonTools.LESSON_OUTCOME_TOOL.inputSchema as { required: string[] }).required, ["id", "outcome"]);
  assert.deepEqual(Object.keys((active.ACTIVE_AMEND_TOOL.inputSchema as { properties: object }).properties),
    ["thread_id", "title", "content", "priority", "area", "waiting_on", "waiting_until", "resurface_at", "people", "note"]);
  assert.deepEqual((active.ACTIVE_MERGE_TOOL.inputSchema as { required: string[] }).required, ["from_id", "into_id"]);
  assert.deepEqual(Object.keys((active.ACTIVE_AREA_TOOL.inputSchema as { properties: object }).properties),
    ["action", "name", "new_name", "parent", "thread_id"]);
  const { TOOLS } = await import("../src/mcp/registry");
  const names = new Set((TOOLS as Array<{ name: string }>).map((t) => t.name));
  for (const d of defs) assert.ok(!names.has(d.name), `${d.name} is listed only with its switch`);
});

test("with its switch off threadAreasTools returns the list it was given, and a fresh thread keeps its stored priority", () => {
  const tools = [{ name: "active_carry", description: "d", inputSchema: {} }];
  assert.equal(active.threadAreasTools(tools, false), tools);
  const now = new Date();
  assert.deepEqual(active.effectiveThreadPriority({ priority: "high", updated_at: now, priority_set_at: now }, now), { priority: "high", decayedFromDays: null });
  assert.equal(typeof searchExtras, "function");
});
