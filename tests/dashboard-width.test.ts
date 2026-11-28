import assert from "node:assert/strict";
import { test } from "node:test";
import { WIDTH_CHOICES, WIDTH_LABELS, isWidthChoice, naturalWidthOf, widthClass, widthOf } from "../dashboard/src/lib/width";

test("width: the sky and the floor are wide by nature; the levels of words are for reading", () => {
  assert.equal(naturalWidthOf("mindRising"), "wide");
  assert.equal(naturalWidthOf("ownRising"), "wide");
  assert.equal(naturalWidthOf("mindFloor"), "wide");
  for (const view of ["mindSelf", "mindNow", "mindDeep", "mindSettings", "ownSelf", "ownNow", "ownDeep"] as const) {
    assert.equal(naturalWidthOf(view), "reading", view);
  }
  assert.equal(naturalWidthOf(null), "reading");
});

test("width: Auto follows the page; any other choice is the same on every page", () => {
  assert.equal(widthOf("auto", "mindSelf"), "reading");
  assert.equal(widthOf("auto", "mindFloor"), "wide");
  for (const view of ["mindSelf", "mindFloor", "mindRising"] as const) {
    assert.equal(widthOf("reading", view), "reading");
    assert.equal(widthOf("wide", view), "wide");
    assert.equal(widthOf("full", view), "full");
  }
});

test("width: each choice has a label and a class; anything else is not a choice", () => {
  assert.deepEqual([...WIDTH_CHOICES], ["auto", "reading", "wide", "full"]);
  for (const c of WIDTH_CHOICES) assert.ok(WIDTH_LABELS[c].length > 0);
  assert.equal(widthClass("full"), "w-full");
  assert.ok(isWidthChoice("wide"));
  assert.ok(!isWidthChoice("huge"));
  assert.ok(!isWidthChoice(undefined));
});
