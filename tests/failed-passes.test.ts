/**
 * Review item #4 (29 Sep), the remainder: runPass gives each pass of a tick
 * back as {pass, ok, ms}; the tick keeps the failures of the last 24h in
 * living_surface.failed_passes (carried from one snapshot to the next), and
 * mind_health shows one line while any is inside the window, and nothing
 * otherwise.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { carryFailedPasses, runPass, type PassRecord } from "../src/daemon/index";
import { failedPassesLine, handleMindHealth } from "../src/tools/mind/health";
import { FAILED_PASSES_KEEP } from "../src/shared/constants";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const grain = { MIND_TENANT_SLUG: "GRAIN" } as unknown as Env;
const real = { log: console.log, error: console.error };
beforeEach(() => {
  console.log = () => {};
  console.error = () => {};
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

test("runPass records each pass: ok, failed", async () => {
  const record: PassRecord[] = [];
  await runPass(grain, "Redolence", async () => 1, record);
  await runPass(grain, "Dream processing", async () => { throw new Error("llama timed out"); }, record);
  assert.deepEqual(record.map(({ pass, ok }) => ({ pass, ok })), [
    { pass: "Redolence", ok: true },
    { pass: "Dream processing", ok: false },
  ]);
  for (const r of record) assert.ok(Number.isInteger(r.ms) && r.ms >= 0);
});

test("carryFailedPasses keeps this tick's failures first and earlier ones inside 24h", () => {
  const now = new Date("2026-10-02T03:30:00Z");
  const earlier = [
    { pass: "Redolence", ms: 4, at: "2026-10-01T22:00:00Z" },
    { pass: "Deep archive", ms: 9, at: "2026-10-01T03:00:00Z" }, // 24.5h ago: dropped
    { pass: "nonsense" },                                        // no time: dropped
  ];
  const carried = carryFailedPasses(earlier, [
    { pass: "Proposals", ok: true, ms: 2 },
    { pass: "Dream processing", ok: false, ms: 30 },
  ], now);
  assert.deepEqual(carried, [
    { pass: "Dream processing", ms: 30, at: now.toISOString() },
    { pass: "Redolence", ms: 4, at: "2026-10-01T22:00:00Z" },
  ]);
  assert.deepEqual(carryFailedPasses(undefined, [{ pass: "Proposals", ok: true, ms: 1 }], now), []);
  const many = Array.from({ length: FAILED_PASSES_KEEP + 5 }, (_, i) => ({ pass: `p${i}`, ok: false, ms: 1 }));
  assert.equal(carryFailedPasses([], many, now).length, FAILED_PASSES_KEEP);
});

test("failedPassesLine: null when none in 24h, one line naming each pass and the latest", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  assert.equal(failedPassesLine(undefined, now), null);
  assert.equal(failedPassesLine([], now), null);
  assert.equal(failedPassesLine([{ pass: "Redolence", ms: 1, at: "2026-10-01T11:00:00Z" }], now), null);
  assert.equal(
    failedPassesLine([
      { pass: "Dream processing", ms: 1, at: "2026-10-02T03:30:00Z" },
      { pass: "Redolence", ms: 1, at: "2026-10-02T01:00:00Z" },
      { pass: "Dream processing", ms: 1, at: "2026-10-02T02:00:00Z" },
    ], now),
    "Failed passes:  Dream processing x2, Redolence (last 24h; latest 2026-10-02 03:30 UTC)",
  );
});

let t: TestDb;
before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});

async function snapshot(livingSurface: Record<string, unknown>) {
  await t.db.exec(`TRUNCATE subconscious`);
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [
    JSON.stringify({ processed_at: new Date().toISOString(), living_surface: livingSurface }),
  ]);
}

test("mind_health shows the line under SUBCONSCIOUS only while a pass failed in the last 24h", async () => {
  await snapshot({ failed_passes: [] });
  let out = await handleMindHealth(t.env);
  assert.ok(!out.includes("Failed passes"));

  const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await snapshot({ failed_passes: [{ pass: "Dream processing", ms: 12, at }] });
  out = await handleMindHealth(t.env);
  const lines = out.split("\n");
  const hunt = lines.findIndex((l) => l.startsWith("  Identity Hunt:"));
  assert.match(lines[hunt + 1], /^  Dormancy: /);
  // 0037: the night log line sits between them; nothing is logged here.
  assert.equal(lines[hunt + 2], "  Last night:     nothing recorded yet");
  assert.equal(lines[hunt + 3], `  Failed passes:  Dream processing (last 24h; latest ${at.slice(0, 16).replace("T", " ")} UTC)`);

  // A snapshot from before item 4 has no key: no line.
  await snapshot({});
  out = await handleMindHealth(t.env);
  assert.ok(!out.includes("Failed passes"));
});
