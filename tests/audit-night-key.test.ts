// The night's counters (name pass, cue hubs, cue passages) reset with the night (22:00 to 05:00), not at local midnight:
// 23:30 and 01:30 of one night share a quota, and the next night starts again.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runNamePass } from "../src/daemon/name-pass";
import { runCueHubs } from "../src/daemon/cue-hubs";
import { runCuePassages } from "../src/daemon/cue-passages";
import { nightDateFor } from "../src/shared/time";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { seedNamesWorld } from "./helpers/names-world";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => { restoreEmbedder(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, name_pass_cursor, name_pass_run, observations, observation_versions, entities, entity_aliases, mind_self, journals, events,
             event_participants, lessons, predictions, inner_entries, threads, thread_entities, tensions, removals, night_log, embeddings, hub_run, passage_run
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names');
  `);
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = "UTC";
  for (const key of ["links", "link_names"]) await q(`INSERT INTO mind_settings (key, value) VALUES ($1, 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key]);
});

const at = (s: string) => new Date(s);

test("nightDateFor: from 22:00 it is the next date; before 22:00 it is today's", () => {
  assert.equal(nightDateFor(at("2026-11-02T23:30:00Z"), "UTC"), "2026-11-03");
  assert.equal(nightDateFor(at("2026-11-03T01:30:00Z"), "UTC"), "2026-11-03");
  assert.equal(nightDateFor(at("2026-11-03T04:59:00Z"), "UTC"), "2026-11-03");
  assert.equal(nightDateFor(at("2026-11-03T22:00:00Z"), "UTC"), "2026-11-04");
});

test("the name pass: 23:30 and 01:30 of one night share a quota; the next night resets", async () => {
  await seedNamesWorld(t.db);
  await q(`DELETE FROM journals`);
  for (let i = 1; i <= 8; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', $1)`, [`Maud, entry ${i}.`]);
  const late = await runNamePass(t.env, at("2026-11-02T23:30:00Z"), { perNight: 3, batch: 2 });
  assert.deepEqual([late.rows, late.stoppedBy, late.tonight], [3, "nightly-cap", 3]);
  const after_midnight = await runNamePass(t.env, at("2026-11-03T01:30:00Z"), { perNight: 3, batch: 2 });
  assert.deepEqual([after_midnight.rows, after_midnight.stoppedBy, after_midnight.tonight], [0, "nightly-cap", 3], "the same night: nothing more");
  const next = await runNamePass(t.env, at("2026-11-03T23:30:00Z"), { perNight: 3, batch: 2 });
  assert.deepEqual([next.rows, next.tonight], [3, 3], "the next night starts again");
});

test("the cue's hub and passage counters keep one key across midnight, and a new one at 22:00", async () => {
  await runCueHubs(t.env, at("2026-11-02T23:30:00Z"));
  await q(`UPDATE hub_run SET night_rows = 7`);
  await runCueHubs(t.env, at("2026-11-03T01:30:00Z"));
  assert.deepEqual((await q<{ night: string; night_rows: number }>(`SELECT night::text AS night, night_rows FROM hub_run`))[0], { night: "2026-11-03", night_rows: 7 });
  await runCueHubs(t.env, at("2026-11-03T22:30:00Z"));
  assert.deepEqual((await q<{ night: string; night_rows: number }>(`SELECT night::text AS night, night_rows FROM hub_run`))[0], { night: "2026-11-04", night_rows: 0 });

  await runCuePassages(t.env, at("2026-11-02T23:30:00Z"));
  await q(`UPDATE passage_run SET night_rows = 5`);
  await runCuePassages(t.env, at("2026-11-03T01:30:00Z"));
  assert.deepEqual((await q<{ night: string; night_rows: number }>(`SELECT night::text AS night, night_rows FROM passage_run`))[0], { night: "2026-11-03", night_rows: 5 });
  await runCuePassages(t.env, at("2026-11-03T22:30:00Z"));
  assert.deepEqual((await q<{ night: string; night_rows: number }>(`SELECT night::text AS night, night_rows FROM passage_run`))[0], { night: "2026-11-04", night_rows: 0 });
});
