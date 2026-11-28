/**
 * Review item #4 (29 Sep), the part the first pass left out: a failed
 * subconscious persist is logged and rethrown, so the mind's scheduled task
 * fails and the tick exits non-zero instead of reporting a settled tick
 * while orient reads stale state.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { persistSubconscious } from "../src/daemon/index";
import { scheduledTask } from "../src/local/scheduled";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});

test("the persist writes the state", async () => {
  const now = new Date();
  await persistSubconscious(t.env, { hot_entities: [] }, now);
  const r = await t.db.query<{ data: unknown }>(`SELECT data FROM subconscious WHERE id = 1`);
  assert.equal(r.rows.length, 1);
});

test("a failed persist is said with console.error, named by the mind, and rethrown to the scheduled task", async () => {
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  await t.db.exec(`ALTER TABLE subconscious RENAME TO subconscious_away`);
  try {
    await assert.rejects(
      scheduledTask("daemon[SILAS]", persistSubconscious(t.env, { hot_entities: [] }, new Date())),
    );
  } finally {
    await t.db.exec(`ALTER TABLE subconscious_away RENAME TO subconscious`);
    console.error = real;
  }
  assert.match(errors[0], /^\[daemon SILAS\] subconscious persist FAILED/);
  assert.match(errors[1], /^daemon\[SILAS\] failed: /);
});
