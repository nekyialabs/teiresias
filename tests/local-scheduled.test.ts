import assert from "node:assert/strict";
import test from "node:test";

import type { Env } from "../src/types";
import { runLocalScheduledTick, scheduledTask } from "../src/local/scheduled";

test("local scheduled tick waits for Worker waitUntil tasks", async () => {
  let completed = false;
  const worker = {
    async scheduled(_event: ScheduledEvent, _env: Env, ctx: ExecutionContext) {
      ctx.waitUntil(
        Promise.resolve().then(() => {
          completed = true;
        }),
      );
    },
  };

  await runLocalScheduledTick(worker, {} as Env, 1234567890);

  assert.equal(completed, true);
});

test("scheduled task logging preserves rejection for systemd visibility", async () => {
  const originalError = new Error("database unavailable");
  const logged: string[] = [];

  await assert.rejects(
    scheduledTask("daemon[linnet]", Promise.reject(originalError), (message) => logged.push(message)),
    originalError,
  );
  assert.deepEqual(logged, ["daemon[linnet] failed: database unavailable"]);
});

test("local scheduled tick waits for siblings before propagating a task failure", async () => {
  let siblingCompleted = false;
  const worker = {
    async scheduled(_event: ScheduledEvent, _env: Env, ctx: ExecutionContext) {
      ctx.waitUntil(Promise.reject(new Error("tenant failed")));
      ctx.waitUntil(new Promise<void>((resolve) => {
        setTimeout(() => {
          siblingCompleted = true;
          resolve();
        }, 5);
      }));
    },
  };

  await assert.rejects(runLocalScheduledTick(worker, {} as Env), /1 local Mind scheduled task\(s\) failed/);
  assert.equal(siblingCompleted, true);
});
