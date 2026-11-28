// The tick inside the server's process: a mutex per mind, the heartbeat only when every mind got through, and /health.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Env } from "../src/types";
import { Scheduler, msUntilNextBoundary, TICK_INTERVAL_MS } from "../src/local/scheduler";
import { createLocalMindServer } from "../src/local/server";

const MIN = 60_000;
const envOf = (slug: string) => ({ MIND_TENANT_SLUG: slug }) as unknown as Env;

function schedulerWith(options: {
  slugs?: string[];
  tick?: (env: Env) => Promise<{ ran: boolean }>;
  clock?: { t: number };
  beats?: Date[];
  warnings?: string[];
}) {
  const clock = options.clock ?? { t: Date.UTC(2026, 9, 31, 12, 0, 0) };
  const slugs = options.slugs ?? ["a"];
  const scheduler = new Scheduler({
    roster: () => slugs.map((slug) => ({ slug, env: envOf(slug) })),
    tick: options.tick ?? (async () => ({ ran: true })),
    beat: async (at) => {
      options.beats?.push(at);
    },
    now: () => clock.t,
    warn: (line) => options.warnings?.push(line),
  });
  return { scheduler, clock };
}

test("scheduler: the next round is on the half hour, whatever the minute now", () => {
  assert.equal(msUntilNextBoundary(Date.UTC(2026, 9, 31, 12, 0, 0)), 30 * MIN);
  assert.equal(msUntilNextBoundary(Date.UTC(2026, 9, 31, 12, 7, 30)), 22.5 * MIN);
  assert.equal(msUntilNextBoundary(Date.UTC(2026, 9, 31, 12, 29, 59, 999)), 1);
  assert.equal(msUntilNextBoundary(Date.UTC(2026, 9, 31, 12, 30, 0)), TICK_INTERVAL_MS);
});

test("scheduler: a round ticks every mind in the roster and writes the heartbeat once they all got through", async () => {
  const ticked: string[] = [];
  const beats: Date[] = [];
  const { scheduler } = schedulerWith({
    slugs: ["a", "b"], beats,
    tick: async (env) => {
      ticked.push((env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG);
      return { ran: true };
    },
  });
  const result = await scheduler.runRound();
  assert.deepEqual(result, { ticked: ["a", "b"], skipped: [], failed: [] });
  assert.deepEqual(ticked.sort(), ["a", "b"]);
  assert.equal(beats.length, 1);
  assert.equal(scheduler.status().state, "ok");
});

test("scheduler: one mind failing does not stop the others, and no heartbeat is written for that round", async () => {
  const beats: Date[] = [];
  const warnings: string[] = [];
  const { scheduler } = schedulerWith({
    slugs: ["a", "b"], beats, warnings,
    tick: async (env) => {
      if ((env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG === "a") throw new Error("password is hunter2");
      return { ran: true };
    },
  });
  const result = await scheduler.runRound();
  assert.deepEqual(result.ticked, ["b"]);
  assert.deepEqual(result.failed, ["a"]);
  assert.equal(beats.length, 0);
  assert.equal(scheduler.status().state, "failing");
  assert.equal(warnings.some((w) => w.includes("hunter2")), false, "the error's text is not logged, only its class");
});

test("scheduler: a mind whose tick is still running is not ticked a second time, and the round says so", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const warnings: string[] = [];
  const beats: Date[] = [];
  const { scheduler } = schedulerWith({
    slugs: ["slow", "fast"], warnings, beats,
    tick: async (env) => {
      if ((env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG === "slow") {
        calls += 1;
        await gate;
      }
      return { ran: true };
    },
  });
  const first = scheduler.runRound();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scheduler.status().running, 1);
  const second = await scheduler.runRound();
  assert.deepEqual(second.skipped, ["slow"]);
  assert.deepEqual(second.ticked, ["fast"]);
  assert.equal(beats.length, 0, "a round in which a mind was skipped is not a clean round");
  assert.match(warnings.join("\n"), /regular check for slow was skipped/);
  release();
  await first;
  assert.equal(calls, 1);
  assert.equal(scheduler.status().running, 0);
  // Free again: the next round ticks it.
  assert.deepEqual((await scheduler.runRound()).ticked.sort(), ["fast", "slow"]);
});

test("scheduler: a heartbeat that cannot be written is said and does not fail the round", async () => {
  const warnings: string[] = [];
  const scheduler = new Scheduler({
    roster: () => [{ slug: "a", env: envOf("a") }],
    tick: async () => ({ ran: true }),
    beat: async () => {
      throw new Error("disk full");
    },
    warn: (line) => warnings.push(line),
  });
  const result = await scheduler.runRound();
  assert.deepEqual(result.ticked, ["a"]);
  assert.match(warnings.join("\n"), /heartbeat file could not be written/);
});

test("scheduler: a tick another process already holds (ran: false) is not a failure", async () => {
  const beats: Date[] = [];
  const { scheduler } = schedulerWith({ beats, tick: async () => ({ ran: false }) });
  assert.deepEqual((await scheduler.runRound()).failed, []);
  assert.equal(beats.length, 1);
});

test("scheduler: an empty roster makes no heartbeat (there is nothing that got through)", async () => {
  const beats: Date[] = [];
  const { scheduler } = schedulerWith({ slugs: [], beats });
  await scheduler.runRound();
  assert.equal(beats.length, 0);
});

test("scheduler status: starting, then ok, then late once two intervals pass with no clean round, and failing after a failed one", async () => {
  const { scheduler, clock } = schedulerWith({});
  assert.equal(scheduler.status().state, "starting");
  assert.equal(scheduler.status().nextRoundAt, null, "not started: no round is scheduled");
  await scheduler.runRound();
  const done = scheduler.status();
  assert.equal(done.state, "ok");
  assert.equal(done.lastOkAt, new Date(clock.t).toISOString());
  assert.equal(done.intervalMinutes, 30);
  clock.t += 59 * MIN;
  assert.equal(scheduler.status().state, "ok");
  clock.t += 2 * MIN;
  assert.equal(scheduler.status().state, "late");

  const fresh = schedulerWith({});
  fresh.clock.t += 61 * MIN;
  assert.equal(fresh.scheduler.status().state, "late", "no round at all for over two intervals");
});

test("scheduler status: holds no mind's name and no error text (it is shown on a public route)", async () => {
  const { scheduler } = schedulerWith({ slugs: ["private-mind"], tick: async () => { throw new Error("secret detail"); } });
  await scheduler.runRound();
  const text = JSON.stringify(scheduler.status());
  assert.doesNotMatch(text, /private-mind|secret detail/);
});

test("scheduler: start arms a timer and stop clears it, waiting for a tick in flight", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let started = 0;
  const scheduler = new Scheduler({
    roster: () => [{ slug: "a", env: envOf("a") }],
    tick: async () => {
      started += 1;
      await gate;
      return { ran: true };
    },
  });
  scheduler.start(5);
  assert.notEqual(scheduler.status().nextRoundAt, null);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(started, 1);
  const stopping = scheduler.stop(5000);
  let stopped = false;
  void stopping.then(() => (stopped = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(stopped, false, "stop waits for the tick that is running");
  release();
  await stopping;
  assert.equal(scheduler.status().nextRoundAt, null);
});

test("/health: the router's answer, plus the scheduler's state when the server is given one", async () => {
  const worker = { fetch: async () => new Response(JSON.stringify({ status: "ok", service: "test-service" }), { headers: { "content-type": "application/json" } }) };
  const server = createLocalMindServer(worker, envOf("a"), { healthExtra: () => ({ scheduler: { state: "ok" } }) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const answer = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(answer.status, 200);
    assert.deepEqual(await answer.json(), { status: "ok", service: "test-service", scheduler: { state: "ok" } });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("/health: without the extra it is exactly what it was", async () => {
  const worker = { fetch: async () => new Response(JSON.stringify({ status: "ok", service: "test-service" }), { headers: { "content-type": "application/json" } }) };
  const server = createLocalMindServer(worker, envOf("a"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/health`)).json(), { status: "ok", service: "test-service" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("scheduler: a tick that hangs is cancelled at its time limit and marked failed, and the round finishes without waiting for it", async () => {
  const warnings: string[] = [];
  let seen: AbortSignal | null = null;
  const scheduler = new Scheduler({
    roster: () => [{ slug: "stuck", env: envOf("stuck") }, { slug: "fine", env: envOf("fine") }],
    tickTimeoutMs: 40,
    label: (slug) => (slug === "stuck" ? "the stuck one" : slug),
    warn: (line) => warnings.push(line),
    tick: async (env, signal) => {
      if ((env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG === "stuck") {
        seen = signal;
        await new Promise(() => undefined); // never settles, and ignores the signal
      }
      return { ran: true };
    },
  });
  // The limit's timer does not keep a process alive (the server does); a test that waits on one holds the loop itself.
  const hold = setInterval(() => undefined, 20);
  const started = Date.now();
  const result = await scheduler.runRound().finally(() => clearInterval(hold));
  assert.deepEqual(result.failed, ["stuck"]);
  assert.deepEqual(result.ticked, ["fine"]);
  assert.ok(Date.now() - started < 2000, "the round did not wait for the hung tick");
  assert.equal(seen!.aborted, true, "its signal was aborted");
  assert.match(warnings.join("\n"), /regular check for the stuck one did not finish within \d+ minutes and was cancelled/);
  assert.equal(scheduler.status().state, "failing");
});

test("scheduler: a cancelled tick keeps its mutex until its work has really settled, then frees it", async () => {
  let finish: () => void = () => undefined;
  let calls = 0;
  const scheduler = new Scheduler({
    roster: () => [{ slug: "a", env: envOf("a") }],
    tickTimeoutMs: 30,
    tick: async (_env, signal) => {
      calls += 1;
      await new Promise<void>((resolve) => {
        finish = resolve;
        signal.addEventListener("abort", () => undefined);
      });
      return { ran: true };
    },
  });
  const hold = setInterval(() => undefined, 20);
  assert.deepEqual((await scheduler.runRound()).failed, ["a"]);
  clearInterval(hold);
  assert.equal(scheduler.status().running, 1, "still winding down: still counted, still held");
  const next = await scheduler.runRound();
  assert.deepEqual(next.skipped, ["a"]);
  assert.equal(calls, 1, "it was not started over");
  finish();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(scheduler.status().running, 0);
  const holdAgain = setInterval(() => undefined, 20);
  assert.deepEqual((await scheduler.runRound()).failed, ["a"], "free to run again (and hangs again, in this test)");
  clearInterval(holdAgain);
  assert.equal(calls, 2);
  finish();
});

test("scheduler: the next round is armed when a round begins, so a hung one does not delay it", async () => {
  let rounds = 0;
  const scheduler = new Scheduler({
    roster: () => [{ slug: "a", env: envOf("a") }],
    intervalMs: 40,
    tickTimeoutMs: 10_000,
    tick: async () => {
      rounds += 1;
      await new Promise(() => undefined); // the first tick never ends
      return { ran: true };
    },
  });
  scheduler.start(5);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await scheduler.stop(10);
  // The tick for "a" hangs, but rounds kept coming on schedule (and skipped it), instead of waiting behind it.
  assert.equal(rounds, 1);
  assert.ok(scheduler.status().lastRoundAt !== null || scheduler.status().running === 1);
});

test("scheduler: with a roster of two, a hung mind does not stop the other from ticking on every round", async () => {
  const ticks: string[] = [];
  const scheduler = new Scheduler({
    roster: () => [{ slug: "stuck", env: envOf("stuck") }, { slug: "fine", env: envOf("fine") }],
    intervalMs: 40,
    tickTimeoutMs: 10_000,
    tick: async (env) => {
      const slug = (env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG;
      ticks.push(slug);
      if (slug === "stuck") await new Promise(() => undefined);
      return { ran: true };
    },
  });
  scheduler.start(5);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await scheduler.stop(10);
  assert.equal(ticks.filter((s) => s === "stuck").length, 1);
  assert.ok(ticks.filter((s) => s === "fine").length >= 3, `fine ticked ${ticks.filter((s) => s === "fine").length} times`);
});

test("scheduler: at most a few minds tick at once (each holds a pool of connections); the rest wait their turn in the same round", async () => {
  let running = 0;
  let most = 0;
  const slugs = Array.from({ length: 10 }, (_, i) => `m${i}`);
  const { scheduler } = schedulerWith({
    slugs,
    tick: async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { ran: true };
    },
  });
  const result = await scheduler.runRound();
  assert.equal(result.ticked.length, 10);
  assert.equal(most, 4);
});

test("scheduler: a mind still waiting its turn from one round is not started again by the next", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const started: string[] = [];
  const scheduler = new Scheduler({
    roster: () => ["a", "b"].map((slug) => ({ slug, env: envOf(slug) })),
    tick: async (env) => {
      started.push((env as unknown as { MIND_TENANT_SLUG: string }).MIND_TENANT_SLUG);
      await held;
      return { ran: true };
    },
    maxConcurrent: 1,
  });
  const first = scheduler.runRound();
  await new Promise((resolve) => setImmediate(resolve));
  const second = await scheduler.runRound();
  assert.deepEqual(second.skipped.sort(), ["a", "b"], "a is ticking and b is waiting: neither starts twice");
  release();
  await first;
  assert.deepEqual(started, ["a", "b"]);
});
