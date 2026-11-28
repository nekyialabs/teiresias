/**
 * Review item #4 (29 Sep), the daemon half: every pass runs through runPass,
 * which tags its lines with the mind, says a real failure with
 * console.error, and never lets one pass stop the tick. The embedding
 * backfill's line is quiet unless it did something, and never an error.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { backfillLine, runPass } from "../src/daemon/index";
import type { Env } from "../src/types";

const env = { MIND_TENANT_SLUG: "GRAIN" } as unknown as Env;
let logs: string[] = [];
let errors: string[] = [];
const real = { log: console.log, error: console.error };

beforeEach(() => {
  logs = [];
  errors = [];
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

test("a pass that works gives back its value and says nothing", async () => {
  assert.equal(await runPass(env, "Redolence", async () => 3), 3);
  assert.deepEqual([logs, errors], [[], []]);
});

test("a pass that fails is an error line naming the mind and the pass, and gives back undefined", async () => {
  const r = await runPass(env, "Dream processing", async () => {
    throw new Error("llama timed out");
  });
  assert.equal(r, undefined);
  assert.deepEqual(errors, ["[daemon GRAIN] Dream processing failed: llama timed out"]);
  assert.deepEqual(logs, []);
});

test("one failing pass never stops the next", async () => {
  const ran: string[] = [];
  await runPass(env, "Proposals", async () => {
    throw new Error("boom");
  });
  await runPass(env, "Orphans", async () => void ran.push("orphans"));
  await runPass(env, "Novelty", async () => {
    throw "not even an Error";
  });
  await runPass(env, "Decay-unaccessed", async () => void ran.push("decay"));
  assert.deepEqual(ran, ["orphans", "decay"]);
  assert.deepEqual(errors, [
    "[daemon GRAIN] Proposals failed: boom",
    "[daemon GRAIN] Novelty failed: not even an Error",
  ]);
});

test("the backfill line: nothing when nothing happened, never the word failed", () => {
  assert.equal(backfillLine({ embedded: 0, failed: 0 }), null);
  assert.equal(backfillLine({ embedded: 20, failed: 0 }), "Embedding backfill: +20 embedded");
  assert.equal(backfillLine({ embedded: 3, failed: 17 }), "Embedding backfill: +3 embedded, 17 not yet (retry next tick)");
  for (const r of [{ embedded: 20, failed: 0 }, { embedded: 0, failed: 5 }]) {
    assert.doesNotMatch(backfillLine(r) ?? "", /fail|error/i);
  }
});

test("a mind with no slug is still tagged, as '?'", async () => {
  await runPass({} as Env, "Bond warmth", async () => {
    throw new Error("x");
  });
  assert.deepEqual(errors, ["[daemon ?] Bond warmth failed: x"]);
});
