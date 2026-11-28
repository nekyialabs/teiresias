// One owner for lessons (Phase 2 D1, item 7). The four trim-a-field helpers
// that lesson_keep, lessonDetailOf, the model-answer parser and the store each
// had are cleanField; LESSON_KEPT is defined once. Held to the originals.
import test from "node:test";
import assert from "node:assert/strict";

import { LESSON_FIELD_MAX, cleanField, parseLessonAnswer } from "../src/memory/lessons";
import { LESSON_TEXT_MAX } from "../src/shared/constants";
import { LESSON_KEPT } from "../src/voice/lessons";

// The originals, copied as they were.
const oldStore = (v: string | null | undefined): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? null : s;
};
const oldRegion = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const oldDetail = oldRegion;
const oldParse = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, 200).trim();
  return s || null;
};

const odd = ["", " ", "\n\t", "a", "  a  ", "a  b", " x ", "﻿x", "x".repeat(199) + " " + "y".repeat(20), "x".repeat(200), "x".repeat(201), " " + "x".repeat(250) + " ", "x".repeat(199) + "  tail"];
const notStrings = [null, undefined, 0, 7, true, {}, ["a"]];

test("cleanField is the trim each of the three copies did", () => {
  for (const s of odd) {
    assert.equal(cleanField(s), oldStore(s), JSON.stringify(s));
    assert.equal(cleanField(s), oldRegion(s), JSON.stringify(s));
    assert.equal(cleanField(s), oldDetail(s), JSON.stringify(s));
  }
  for (const v of notStrings) {
    assert.equal(cleanField(v), oldRegion(v));
    assert.equal(cleanField(v), oldStore(v as null | undefined));
  }
});

test("the model-answer parser clips its cue fields as it did", () => {
  assert.equal(LESSON_FIELD_MAX, 200);
  for (const s of odd) {
    const parsed = parseLessonAnswer(JSON.stringify({ text: "Run the migration before the app.", goal: s, task_kind: s, failure_mode: s, broke: s }));
    assert.equal(parsed?.goal, oldParse(s), JSON.stringify(s));
    assert.equal(parsed?.broke, oldParse(s), JSON.stringify(s));
  }
  for (const v of notStrings) {
    assert.equal(parseLessonAnswer(JSON.stringify({ text: "Run the migration before the app.", goal: v }))?.goal, null);
  }
  assert.equal(parseLessonAnswer(JSON.stringify({ text: "x".repeat(LESSON_TEXT_MAX + 1) })), null);
});

test("LESSON_KEPT: one wording, for lesson_keep and for accepting an offer", () => {
  assert.equal(LESSON_KEPT(71), "Lesson #71 kept.");
});
