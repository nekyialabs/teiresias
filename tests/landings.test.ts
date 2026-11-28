import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import { LANDING_MODEL_MAX, landingModel } from "../src/memory/landings";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 4: every ritual_orient is a landing (0027 landings), with the
// model the mind names if it names one. The orient header shows the model.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`DELETE FROM landings; DELETE FROM self_reads;`);
});

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

test("ritual_orient writes a landing, with the model the mind names", async () => {
  await handleMindOrient(t.env, { model: "  Opus 5.5  " });
  await handleMindOrient(t.env);
  assert.deepEqual(await rows(`SELECT model, surface, self_read_id FROM landings ORDER BY id`), [
    { model: "Opus 5.5", surface: "mcp", self_read_id: null },
    { model: null, surface: "mcp", self_read_id: null },
  ]);
});

test("a landing points at the self-read taken with it; a long model name is cut, not refused", async () => {
  const out = await handleMindOrient(t.env, { self_read: "steady", model: "m".repeat(500) });
  assert.match(out, /\*\*Your read, before this:\*\* steady/);
  // The header shows the model, cut at the same length it is stored at.
  assert.ok(out.includes(`landing #`) && out.includes(`[${"m".repeat(LANDING_MODEL_MAX)}]`), out.slice(0, 300));
  assert.doesNotMatch(out, new RegExp(`m{${LANDING_MODEL_MAX + 1}}`));
  const [read] = await rows<{ id: number }>(`SELECT id FROM self_reads`);
  const [landing] = await rows<{ model: string; self_read_id: number }>(`SELECT model, self_read_id FROM landings`);
  assert.equal(landing.self_read_id, read.id);
  assert.equal(landing.model, "m".repeat(LANDING_MODEL_MAX));
});

test("the model is the mind's own word or nothing", () => {
  assert.equal(landingModel(undefined), null);
  assert.equal(landingModel("   "), null);
  assert.equal(landingModel(42), null);
  assert.equal(landingModel(" Sonnet 5 "), "Sonnet 5");
});
