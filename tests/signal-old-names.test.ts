/**
 * The two signals about the mind's person changed names (Simon, 23 Dec 2026: no mind is assumed to be a "her"):
 * her_presence and her_warmth are person_presence and person_warmth, and the house's payload says `person`, not `her`.
 * The old names are read wherever one can still arrive, and nothing is written under them.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runDriveTick } from "../src/daemon/drives";
import { handleApiDrivesEnv } from "../src/http/handlers/drives-env";
import { personBlock, signalsNow } from "../src/shared/signal-names";
import { readDriveContext } from "../src/tools/drive/context";
import { handleDrivePulse } from "../src/tools/drive/pulse";
import { handleDriveTune } from "../src/tools/drive/tune";
import { handleDriveWalkIn } from "../src/tools/drive/walk-in";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => { await t.db.exec(`DELETE FROM drive_states; DELETE FROM drives`); });

const drive = (sensitivity: Record<string, number>) => t.db.query(
  `INSERT INTO drives (drive, display_name, baseline, env_sensitivity, body_feel) VALUES ('care', 'Care', 0.2, $1::jsonb, '[{"min":0,"label":"x"}]'::jsonb)`,
  [JSON.stringify(sensitivity)]);
const content = async (where: string) => (await t.db.query<{ content: Record<string, unknown> }>(
  `SELECT content FROM drive_states WHERE state_type = 'environment' AND ${where} ORDER BY id DESC LIMIT 1`)).rows[0].content;
const send = (body: unknown) => handleApiDrivesEnv(new Request("http://mind/api/drives/env", { method: "POST", body: JSON.stringify(body) }), t.env);

test("signalsNow: old names become the names now, others stay, and a value under the name now is the one taken", () => {
  assert.deepEqual(signalsNow({ her_presence: 0.4, inner_valence: 0.1, her_warmth: -0.2 }), { person_presence: 0.4, inner_valence: 0.1, person_warmth: -0.2 });
  assert.deepEqual(signalsNow({ her_presence: 0.4, person_presence: 0.9 }), { person_presence: 0.9 });
  assert.deepEqual(signalsNow({ person_presence: 0.9, her_presence: 0.4 }), { person_presence: 0.9 });
  assert.equal(personBlock({ her: 1 }), 1);
  assert.equal(personBlock({ person: 2 }), 2);
});

test("a pulse given under the old names is felt, and kept under the names now", async () => {
  await drive({ person_presence: 0.2 });
  const reply = await handleDrivePulse(t.env, { her_presence: 0.5, her_warmth: 0.25 });
  assert.match(reply, /person_presence=0\.50, person_warmth=0\.25/);
  assert.match(reply, /CARE → resting toward 0\.30/);
  assert.deepEqual(await content(`source = 'pulse'`), { person_presence: 0.5, person_warmth: 0.25 });
  assert.match(await handleDrivePulse(t.env, { her_presence: 9 }), /Nothing was written\.$/, "out of range is refused under either name");
});

test("a drive wired with the old names before still feels the house, and rows kept under them are still read", async () => {
  await drive({ her_presence: 0.2 });
  await t.db.query(`INSERT INTO drive_states (state_type, content, source, created_at) VALUES
    ('environment', '{"her_warmth": 0.4, "inner_valence": 0.1}'::jsonb, 'tick', NOW() - interval '6 minutes'),
    ('environment', '{"her_presence": 0.5}'::jsonb, 'pulse', NOW() - interval '5 minutes')`);
  const now = await readDriveContext(t.env, new Date());
  assert.deepEqual(now.payload, { person_warmth: 0.4, inner_valence: 0.1, person_presence: 0.5 });
  assert.equal(Math.round(now.states[0].effBase * 100) / 100, 0.3, "0.2 + 0.2 x 0.5");
  await runDriveTick(t.env, null, new Date());
  const tick = await content(`source = 'tick'`);
  assert.equal(tick.person_presence, 0.5);
  assert.ok(!Object.keys(tick).some((k) => k.startsWith("her")), JSON.stringify(tick));
});

test("walk_in and tune take the old names, and keep the names now", async () => {
  const kept = async () => (await t.db.query<{ env_sensitivity: Record<string, number> }>(`SELECT env_sensitivity FROM drives`)).rows[0].env_sensitivity;
  const walked = await handleDriveWalkIn(t.env, { drive: "play", env_sensitivity: { her_presence: 0.2 }, body_feel: [{ min: 0, label: "a hum" }] });
  assert.match(walked, /person_presence \+0\.20/, walked);
  assert.deepEqual(await kept(), { person_presence: 0.2 });
  await t.db.query(`UPDATE drives SET env_sensitivity = '{"her_warmth": 0.1}'::jsonb`);
  await handleDriveTune(t.env, { drive: "play", baseline: 0.3 });
  assert.deepEqual(await kept(), { person_warmth: 0.1 }, "a drive tuned for anything is kept under the names now");
});

test("the house's payload says person, or her as it used to; not both, and a wrong field is named as it was sent", async () => {
  const at = new Date().toISOString();
  const block = { sleepMin: 480, sleepAgeMin: 30, mealAgeMin: 0 };
  for (const name of ["person", "her"]) {
    await t.db.exec(`DELETE FROM drive_states`);
    assert.equal((await send({ at, presence: { state: "active", minutesSinceActivity: 0 }, [name]: block })).status, 200);
    await runDriveTick(t.env, null, new Date());
    const tick = await content(`source = 'tick'`);
    assert.equal(Math.round(Number(tick.person_warmth) * 10) / 10, 1, name);
    assert.equal(Math.round(Number(tick.person_presence) * 10) / 10, 1, name);
    const bad = (await (await send({ at, [name]: { sleepMin: "long", hair: "red" } })).json()) as { problems: string[] };
    assert.ok(bad.problems.some((p) => p.includes(`\`${name}.sleepMin\``)) && bad.problems.some((p) => p.includes(`\`${name}\` key(s): hair`)), bad.problems.join("\n"));
  }
  const both = await send({ at, person: block, her: block });
  assert.equal(both.status, 400);
  assert.match(await both.text(), /not both/);
});
