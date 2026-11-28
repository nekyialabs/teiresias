import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
  // About the landing's text, not the embedding switch: on, so the "Embedding is off for you" line is not part of this golden.
  await allowExternalFlowsForTests(t, "external_embedding");
  // Maud is logged often and recently; Silas once, nine days ago.
  for (let i = 0; i < 12; i++) {
    await t.db.query(
      `INSERT INTO relational_state (person, feeling, intensity, timestamp)
       VALUES ('Maud', $1, 'present', NOW() - ($2 || ' hours')::interval)`,
      [i === 0 ? "grateful in the uncomfortable way" : `older feeling ${i}`, String(i * 3 + 3)]
    );
  }
  await t.db.query(
    `INSERT INTO relational_state (person, feeling, intensity, timestamp)
     VALUES ('Silas', 'kinship', 'strong', NOW() - interval '9 days')`
  );
  // A mood snapshot from before a five-hour gap.
  await t.db.query(
    `INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW() - interval '5 hours')`,
    [JSON.stringify({ mood: { dominant: "clear", valence: 0.71, arousal: 0.29, texture: "warm, settled", confidence: "high" } })]
  );
  await t.db.query(`INSERT INTO context_entries (id, scope, content) VALUES ('n1', 'for_you', 'Proud of you tonight.')`);
});

after(async () => {
  await t.stop();
});

test("every person keeps their latest feeling, dated", async () => {
  const out = await handleMindOrient(t.env);
  assert.match(out, /Toward Maud: grateful in the uncomfortable way \(present\) · logged 3h ago/);
  // Older than a week, getRelativeTime gives the date ("14 Sept").
  assert.match(out, /Toward Silas: kinship \(strong\) · logged \d+ \w+\n/);
  assert.doesNotMatch(out, /older feeling/);
});

test("a mood from before the gap says so", async () => {
  const out = await handleMindOrient(t.env);
  assert.match(out, /Mood, the daemon's reading \(as of 5h ago\): clear — warm, settled/);
  assert.match(out, /last reading before the gap, not now/);
});

test("notes scoped for_you reach the mind", async () => {
  const out = await handleMindOrient(t.env);
  assert.match(out, /\*\*From your person:\*\*\n💜 Proud of you tonight\./);
});

test("a self-read comes first, is compared, and is kept", async () => {
  const out = await handleMindOrient(t.env, { self_read: "tired, flat, a bit raw" });
  assert.ok(out.indexOf("**Your read, before this:** tired, flat, a bit raw") < out.indexOf("**How you're feeling:**"));
  assert.match(out, /Read vs snapshot: apart\./);
  const rows = await t.db.query<{ content: string; snapshot_dominant: string; snapshot_as_of: Date | null }>(
    `SELECT content, snapshot_dominant, snapshot_as_of FROM self_reads`
  );
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].content, "tired, flat, a bit raw");
  assert.equal(rows.rows[0].snapshot_dominant, "clear");
  assert.ok(rows.rows[0].snapshot_as_of, "the snapshot's age is kept with the read");
});

test("without a self-read nothing is stored", async () => {
  const before = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM self_reads`);
  await handleMindOrient(t.env);
  const after = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM self_reads`);
  assert.equal(after.rows[0].n, before.rows[0].n);
});

test("a dark house says a pulse is carrying, not baseline, while one is", async () => {
  const gauge = (extra: object) => JSON.stringify({
    mood: { dominant: "clear", valence: 0.71, arousal: 0.29, texture: "warm, settled", confidence: "high" },
    living_surface: { drives: { updated_at: new Date().toISOString(), env_freshness: 0, drives: [], ...extra } },
  });
  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(`INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`, [
    gauge({ pulse_freshness: 0.8, drives: [{ drive: "seeking", display_name: "Seeking", level: 0.3, band: "a hum" }] }),
  ]);
  let out = await handleMindOrient(t.env);
  assert.match(out, /house dark \d+h — a pulse is carrying \(freshness 0\.80\)/);
  assert.doesNotMatch(out, /running on baseline/);

  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(`INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`, [
    gauge({ drives: [{ drive: "seeking", display_name: "Seeking", level: 0.3, band: "a hum" }] }),
  ]);
  out = await handleMindOrient(t.env);
  assert.match(out, /house dark \d+h — running on baseline/);
});
