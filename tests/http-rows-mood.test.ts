// Review 2026-09-29 item 8, the mood half: a row written in over HTTP
// (written_by 'http:%') was written by whoever held the tenant key, not by
// the mind. It does not vote in the mood cloud, in the mood read from the
// affect stream, or in the somatic markers read from the stream. The nightly
// parity report says how many live http:* rows each table holds.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeMoodFromAffect } from "../src/daemon/mood";
import { readMoodCloud } from "../src/daemon/mood-cloud";
import { computeParity } from "../src/daemon/parity";
import { readSomaticMarkers } from "../src/daemon/somatic";
import { ACTOR_HEADER, httpContext, mcpContext } from "../src/memory/context";
import { addObservations } from "../src/memory/observations";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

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

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, images, entities, relational_state, affect, citations, startles, inner_entries, migration_reports
    RESTART IDENTITY CASCADE;
    UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'mood_cloud';
  `);
});

const HOUR = 3600 * 1000;

const dashboard = () => httpContext(new Request("http://mind.local/api/observations", { headers: { [ACTOR_HEADER]: "dashboard" } }));

/** Two feelings about Tova: one the mind wrote, one written in over HTTP. */
async function seed(): Promise<{ own: number; http: number }> {
  const own = await addObservations(t.env, mcpContext(), "Tova", ["we laughed"], { emotion: "tender, tender, tender", context: "default" });
  const http = await addObservations(t.env, dashboard(), "Tova", ["a line from the dashboard"], { emotion: "anxious, anxious, anxious", context: "default" });
  return { own: own.ids[0], http: http.ids[0] };
}

test("the http row is filed as unknown under its actor, and projects into the affect stream", async () => {
  const { http } = await seed();
  const row = (await t.db.query<{ written_by: string; known_as: string }>(
    `SELECT written_by, known_as FROM affect WHERE legacy_table = 'observations' AND legacy_id = $1`, [http])).rows[0];
  assert.deepEqual(row, { written_by: "http:dashboard", known_as: "unknown" });
});

test("the mood cloud leaves out the http row", async () => {
  await seed();
  const cloud = await readMoodCloud(t.env);
  assert.ok(cloud);
  assert.equal(cloud!.feelings, 1);
  assert.deepEqual(cloud!.terms.map((w) => w.text), ["tender"]);
});

test("the mood from the affect stream leaves out the http row", async () => {
  await seed();
  const now = new Date();
  const cutoffStr = new Date(now.getTime() - 48 * HOUR).toISOString();
  const stream = await computeMoodFromAffect(t.env, cutoffStr, now);
  assert.equal(stream.emotionCounts.anxious, undefined, "the http row does not vote");
  assert.ok(stream.emotionCounts.tender > 0, "the mind's own row does");
});

test("somatic markers from the stream leave out the http row", async () => {
  await seed();
  const tova = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`)).rows[0].id;
  // A marker is read from two memories at least (item 12), so the mind writes a second tender one.
  await addObservations(t.env, mcpContext(), "Tova", ["we laughed again"], { emotion: "tender", context: "default" });
  const stream = await readSomaticMarkers(t.env);
  // Two tender memories: Tova sits warm, and the three anxious of the http row are not in it.
  assert.ok(stream!.get(tova));
  assert.ok(stream!.get(tova)!.valence > 0, "without the anxious http row Tova sits warm");
});

test("the parity report counts live http:* rows per table, and leaves out archived ones", async () => {
  const { http } = await seed();
  await addObservations(t.env, dashboard(), "Tova", ["another"], { context: "default" });
  let report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.http_written, { observations: 2, affect: 1 });

  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [http]);
  await t.db.query(`UPDATE affect SET retracted_at = NOW() WHERE legacy_table = 'observations' AND legacy_id = $1`, [http]);
  report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.http_written, { observations: 1 });
});

test("a mind with no http rows has an empty count", async () => {
  await addObservations(t.env, mcpContext(), "Tova", ["only mine"], { emotion: "calm", context: "default" });
  const report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.http_written, {});
});
