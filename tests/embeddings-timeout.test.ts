import assert from "node:assert/strict";
import { test } from "node:test";

import { withTimeout } from "../src/shared/with-timeout";

// The daemon tick is a short-lived process: once its work and pools are done,
// nothing may hold it open. An embedder deadline used to leave its timer
// running after the call settled, so a tick that embedded anything lingered
// ~10 s (EMBEDDING_TIMEOUT_MS) before exiting.

const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

test("a settled embedder call leaves no deadline timer behind", async () => {
  const before = timers();
  assert.deepEqual(await withTimeout(Promise.resolve([1, 2]), 10_000, "embed"), [1, 2]);
  assert.equal(timers(), before, "resolved: timer cleared");

  await assert.rejects(withTimeout(Promise.reject(new Error("quota")), 10_000, "embed"), /quota/);
  assert.equal(timers(), before, "rejected: timer cleared");
});

test("the deadline still fires on a call that hangs", async () => {
  const before = timers();
  await assert.rejects(withTimeout(new Promise(() => {}), 20, "Workers AI getEmbedding"), /Workers AI getEmbedding timed out after 20ms/);
  assert.equal(timers(), before);
});
