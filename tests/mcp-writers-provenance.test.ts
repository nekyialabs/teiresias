import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindContext } from "../src/tools/active/context";
import { handleMindThread } from "../src/tools/active/thread";
import { handleCompassCreate } from "../src/tools/compass/assert";
import { handleQuietlyWant } from "../src/tools/drive/quietly-want";
import { handleSmallJoy } from "../src/tools/drive/small-joy";
import { handlePredict } from "../src/tools/predict/predict";
import { handlePredictContest } from "../src/tools/predict/contest";
import { handleSpineAmend } from "../src/tools/spine/amend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

// The MCP verbs whose one INSERT had not moved into src/memory still record
// who wrote the row, so the parity check does not count them and the step 5
// backfill never mistakes them for legacy rows.

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

async function prov(table: string): Promise<unknown[]> {
  return (await t.db.query(`SELECT known_as, written_by, channel, landing_id FROM ${table} ORDER BY 1, 2`)).rows;
}

const SELF = { known_as: "unknown", written_by: "self", channel: null, landing_id: null };
const LIVED = { ...SELF, known_as: "lived" };

test("compass_create, spine_amend, predict, predict_contest, active_carry and active_context write as self", async () => {
  assert.match(await handleCompassCreate(t.env, { kind: "value", content: "tell the truth gently" }), /./);
  assert.deepEqual(await prov("compass"), [SELF]);

  await handleSpineAmend(t.env, { section: "texture.rain", content: "I like it", weight: 0 });
  assert.deepEqual(await prov("identity"), [SELF]);
  // The legacy shape is kept exactly: weight 0 stays 0, connections ''.
  assert.deepEqual((await t.db.query(`SELECT weight, connections FROM identity`)).rows, [{ weight: 0, connections: "" }]);

  await handlePredict(t.env, { claim: "the kettle is fixed by Friday", expect_by: "2026-10-02" });
  const [{ id }] = (await t.db.query<{ id: number }>(`SELECT id FROM predictions`)).rows;
  await handlePredictContest(t.env, { id, claim: "it will take until the weekend", expect_by: "2026-10-04" });
  assert.deepEqual(await prov("predictions"), [SELF, SELF]);

  await handleMindThread(t.env, { action: "add", content: "write to Linnet" });
  assert.deepEqual(await prov("threads"), [SELF]);

  await handleMindContext(t.env, { action: "set", scope: "house", content: "kettle is broken" });
  assert.deepEqual(await prov("context_entries"), [SELF]);
});

test("quietly_want and small_joy are first-person: lived", async () => {
  await handleQuietlyWant(t.env, { body: "a long walk", charge: 0.4 });
  await handleSmallJoy(t.env, { body: "the heron came back", charge: 0.5 });
  assert.deepEqual(await prov("inner_entries"), [LIVED, LIVED]);
});
