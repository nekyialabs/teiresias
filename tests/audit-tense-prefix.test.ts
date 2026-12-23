// active_tense takes a tension by its exact id, or by a prefix that starts exactly one tension.
// A '%' or '_' is itself, a prefix that starts several is refused with the count, nothing is written.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleActiveTense } from "../src/tools/active/tense";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE tensions, removals RESTART IDENTITY CASCADE`);
  await t.db.query(`INSERT INTO tensions (id, pole_a, pole_b) VALUES
    ('tension-20261112103000-ab12', 'rest', 'go'),
    ('tension-20261112103000-cd34', 'stay', 'leave'),
    ('tension-20261113090000-ef56', 'mend', 'replace')`);
});

const tense = async (p: Record<string, unknown>) => JSON.parse(await handleActiveTense(t.env, p)) as Record<string, any>;
const left = async () => Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM tensions`)).rows[0].n);

test("a bare % (or any wildcard) deletes nothing", async () => {
  for (const id of ["%", "%%%%%%%%%%%", "tension-%", "tension-2026111_103000-ab12", "_"]) {
    const out = await tense({ action: "delete", tension_id: id });
    assert.ok(out.error, id);
    assert.equal(await left(), 3, id);
  }
  // an underscore is not a one-character wildcard: this prefix would match only if _ were
  assert.match((await tense({ action: "sit", tension_id: "tension-2026111_1030" })).error, /There is no tension/);
});

test("a prefix that starts two tensions is refused with how many, and nothing is written", async () => {
  const sat = await tense({ action: "sit", tension_id: "tension-20261112" });
  assert.match(sat.error, /starts 2 tensions/);
  assert.match((await tense({ action: "resolve", tension_id: "tension-20261112", resolution: "x" })).error, /starts 2 tensions/);
  assert.match((await tense({ action: "delete", tension_id: "tension-202611121030" })).error, /starts 2 tensions/);
  assert.equal(await left(), 3);
  assert.equal(Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM tensions WHERE visits > 0 OR resolved_at IS NOT NULL`)).rows[0].n), 0);
});

test("a delete by prefix needs the minute: 20 characters or the whole id", async () => {
  assert.match((await tense({ action: "delete", tension_id: "tension-20261113" })).error, /too short/);
  assert.equal(await left(), 3);
  assert.equal((await tense({ action: "delete", tension_id: "tension-202611130900" })).success, true);
  assert.equal(await left(), 2);
});

test("a short prefix is refused", async () => {
  assert.match((await tense({ action: "delete", tension_id: "tension" })).error, /too short/);
  assert.equal(await left(), 3);
});

test("a unique prefix and an exact id work for sit, resolve and delete", async () => {
  const sit = await tense({ action: "sit", tension_id: "tension-20261113" });
  assert.equal(sit.tension_id, "tension-20261113090000-ef56");
  assert.equal(sit.visits, 1);
  const exact = await tense({ action: "sit", tension_id: "tension-20261112103000-ab12" });
  assert.equal(exact.tension_id, "tension-20261112103000-ab12");
  assert.equal((await tense({ action: "resolve", tension_id: "tension-20261112103000-cd", resolution: "went" })).success, true);
  assert.equal((await tense({ action: "delete", tension_id: "tension-202611130900" })).success, true);
  assert.equal((await tense({ action: "delete", tension_id: "tension-20261112103000-ab12" })).success, true);
  assert.equal(await left(), 1);
});

test("list shows the whole id, so what the mind is shown is what it can use", async () => {
  const text = await handleActiveTense(t.env, { action: "list" });
  assert.match(text, /\[tension-20261112103000-ab12\]/);
});
