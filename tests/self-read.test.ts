import assert from "node:assert/strict";
import test from "node:test";

import { compareSelfRead, recordSelfRead, scoreSelfRead, selfReadTokens } from "../src/memory/self-read";
import type { Env } from "../src/types";

const SNAPSHOT = { dominant: "clear", valence: 0.71, arousal: 0.29 };

test("free text splits into phrases without the filler", () => {
  assert.deepEqual(selfReadTokens("I'm quiet, a little unsteady and proud. Grateful toward Tova"), [
    "quiet",
    "unsteady",
    "proud",
    "grateful toward tova",
  ]);
});

test("a read that matches the snapshot says so", () => {
  assert.match(compareSelfRead("warm and settled", SNAPSHOT), /^Read vs snapshot: close\./);
});

test("a read on the other side of zero is apart, whatever the size", () => {
  assert.match(compareSelfRead("tired, flat, a bit raw", SNAPSHOT), /^Read vs snapshot: apart\./);
});

test("words the lexicon doesn't know are admitted, not guessed", () => {
  assert.equal(scoreSelfRead("zxqv, blorp"), null);
  assert.match(compareSelfRead("zxqv, blorp", SNAPSHOT), /no scorable words the affect lexicon knows/);
});

test("no snapshot still gives the read's own reading", () => {
  assert.match(compareSelfRead("warm and settled", null), /^Not set beside the snapshot \(fewer than three of your recent feeling words are ones the house can read\): your words read as warm, settled/);
});

test("the self-read is stored with the snapshot it met", async () => {
  const writes: Array<{ sql: string; args: unknown[] }> = [];
  const env = {
    DB_OVERRIDE: {
      one: async (sql: string, args: readonly unknown[]) => (writes.push({ sql, args: [...args] }), { id: 1 }),
    },
  } as unknown as Env;
  await recordSelfRead(env, "warm and settled", { ...SNAPSHOT, as_of: "2026-09-23T17:00:00Z" });
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /INSERT INTO self_reads/);
  assert.deepEqual(writes[0].args, ["warm and settled", 0.73, 0.28, "clear", 0.71, 0.29, "2026-09-23T17:00:00Z"]);
});

const ANXIOUS = { dominant: "anxious", valence: -0.5, arousal: 0.7 };

test("negation never counts as agreement", () => {
  // Corin's case.
  const out = compareSelfRead("I am not anxious", ANXIOUS);
  assert.doesNotMatch(out, /close/);
  assert.match(out, /1 negated phrase set aside/);
  for (const text of ["not anxious", "I don't feel anxious", "I’m not anxious at all", "no longer anxious", "never anxious"]) {
    assert.equal(scoreSelfRead(text), null, text);
  }
});

test("a negated phrase doesn't cancel the others", () => {
  assert.deepEqual(selfReadTokens("warm, not anxious, settled"), ["warm", "settled"]);
  assert.match(compareSelfRead("warm, not anxious, settled", SNAPSHOT), /^Read vs snapshot: close\..*1 negated phrase set aside/);
});

test("words that merely contain 'no' are not negations", () => {
  assert.deepEqual(selfReadTokens("nostalgic, known"), ["nostalgic", "known"]);
});
