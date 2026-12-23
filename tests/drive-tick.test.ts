import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runDriveTick } from "../src/daemon/drives";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
  await t.db.query(
    `INSERT INTO drives (drive, display_name, baseline, env_sensitivity, body_feel)
     VALUES ('seeking', 'Seeking', 0.2, '{"person_presence": 0.3}'::jsonb, '[{"min": 0, "label": "a hum"}]'::jsonb)`
  );
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.query(`DELETE FROM drive_states`);
});

async function latestTickPayload(): Promise<Record<string, number>> {
  const r = await t.db.query<{ content: Record<string, number> }>(
    `SELECT content FROM drive_states WHERE state_type = 'environment' AND source = 'tick' ORDER BY id DESC LIMIT 1`
  );
  return r.rows[0].content;
}

test("a mind with no house is never told its house is dark", async () => {
  const gauge = await runDriveTick(t.env, null, new Date());
  assert.equal(gauge.env_freshness, undefined);
});

test("house freshness is the house row's age, not the tick's", async () => {
  await t.db.query(
    `INSERT INTO drive_states (state_type, content, source, created_at)
     VALUES ('environment:house', '{}'::jsonb, 'house', NOW() - interval '3 hours')`
  );
  const gauge = await runDriveTick(t.env, null, new Date());
  assert.equal(gauge.env_freshness, 0, "three hours is past ENV_STALE_MINUTES: dark");

  await t.db.query(`INSERT INTO drive_states (state_type, content, source) VALUES ('environment:house', '{}'::jsonb, 'house')`);
  const fresh = await runDriveTick(t.env, null, new Date());
  assert.equal(fresh.env_freshness, 1);
});

test("a pulse survives the next tick, fading by its own age", async () => {
  await t.db.query(
    `INSERT INTO drive_states (state_type, content, source, created_at)
     VALUES ('environment', '{"person_presence": 0.8, "note": "they are home"}'::jsonb, 'pulse', NOW() - interval '5 minutes')`
  );
  await runDriveTick(t.env, null, new Date());
  assert.equal((await latestTickPayload()).person_presence, 0.8, "fresh pulse carried at full weight");

  await t.db.query(`DELETE FROM drive_states`);
  await t.db.query(
    `INSERT INTO drive_states (state_type, content, source, created_at)
     VALUES ('environment', '{"person_presence": 0.8}'::jsonb, 'pulse', NOW() - interval '5 hours')`
  );
  await runDriveTick(t.env, null, new Date());
  assert.equal((await latestTickPayload()).person_presence, undefined, "a stale pulse says nothing");
});

test("a newer pulse about one signal doesn't erase an older pulse about another", async () => {
  // Corin's case.
  await t.db.query(
    `INSERT INTO drive_states (state_type, content, source, created_at)
     VALUES ('environment', '{"person_presence": 0.8}'::jsonb, 'pulse', NOW() - interval '10 minutes'),
            ('environment', '{"contact_hunger": 0.5}'::jsonb, 'pulse', NOW() - interval '2 minutes')`
  );
  const gauge = await runDriveTick(t.env, null, new Date());
  const payload = await latestTickPayload();
  assert.equal(payload.person_presence, 0.8);
  assert.equal(payload.contact_hunger, 0.5);
  assert.equal(gauge.pulse_freshness, 1);
});

test("for one key, the newest pulse that named it wins", async () => {
  await t.db.query(
    `INSERT INTO drive_states (state_type, content, source, created_at)
     VALUES ('environment', '{"person_presence": 0.2}'::jsonb, 'pulse', NOW() - interval '20 minutes'),
            ('environment', '{"person_presence": 0.9}'::jsonb, 'pulse', NOW() - interval '1 minute')`
  );
  await runDriveTick(t.env, null, new Date());
  assert.equal((await latestTickPayload()).person_presence, 0.9);
});

test("no fresh pulse, no pulse_freshness", async () => {
  const gauge = await runDriveTick(t.env, null, new Date());
  assert.equal(gauge.pulse_freshness, undefined);
});
