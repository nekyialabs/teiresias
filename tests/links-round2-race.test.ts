/**
 * Links round 2 review: putAbout under concurrency. A memory is written by one transaction at a time (an advisory lock on the memory),
 * a mind's about and the name pass's mentions for one memory and thing end as one row, and a memory deleted under a pass leaves no
 * row behind. The concurrent cases need real Postgres (PGlite is one backend and cannot hold two transactions open at once), so they
 * run when TEIRESIAS_PG_BIN names a bundle; the case of a memory that is already gone runs on both.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { dbOf } from "../src/db";
import { NAME_PASS_ACTOR, putAbout } from "../src/memory/memory-entities";
import { withTx } from "../src/memory/tx";
import { PG_BIN, pgSkip } from "./helpers/real-pg";
import { startTestDb } from "./helpers/test-db";

const skip = pgSkip();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("a memory that is gone gets no row from a pass: it is skipped, not written", async () => {
  const t = await startTestDb();
  try {
    await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
    const r = await withTx(t.env, (tx) => putAbout(tx, { mem: { table: "journals", id: "99" }, entityId: 1, weight: 0.2, explicit: false, actor: NAME_PASS_ACTOR, standing: true }));
    assert.equal(r, "already");
    const r2 = await withTx(t.env, (tx) => putAbout(tx, { mem: { table: "threads", id: "no-such" }, entityId: 1, weight: 0.2, explicit: false, actor: "daemon:other" }));
    assert.equal(r2, "already");
    assert.equal((await t.db.query(`SELECT 1 FROM memory_entities`)).rows.length, 0);
  } finally {
    await t.stop();
  }
});

async function realMind(): Promise<{ env: import("../src/types").Env; stop: () => Promise<void> }> {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const real = await startRealPostgres(PG_BIN!);
  const db = dbOf(real.env);
  await db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  await db.exec(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Tova.')`);
  return { env: real.env, stop: () => real.stop() };
}

for (const order of ["the mind first, then the pass", "the pass first, then the mind"] as const) {
  test(`a mind's about and the pass's standing mention for one memory and thing end as one row (${order})`, { skip, timeout: 120_000 }, async () => {
    const real = await realMind();
    try {
      const mind = (tx: Parameters<Parameters<typeof withTx>[1]>[0]) => putAbout(tx, { mem: { table: "journals", id: "1" }, entityId: 1, weight: 1, explicit: false, actor: "self" });
      const pass = (tx: Parameters<Parameters<typeof withTx>[1]>[0]) => putAbout(tx, { mem: { table: "journals", id: "1" }, entityId: 1, weight: 0.2, explicit: false, actor: NAME_PASS_ACTOR, standing: true });
      const [first, second] = order === "the mind first, then the pass" ? [mind, pass] : [pass, mind];
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      let firstDone!: () => void;
      const firstWrote = new Promise<void>((r) => { firstDone = r; });
      // The first transaction writes and keeps its transaction open; the second starts meanwhile and has to wait for it.
      const a = withTx(real.env, async (tx) => { const r = await first(tx); firstDone(); await held; return r; });
      await firstWrote;
      const b = withTx(real.env, (tx) => second(tx));
      await sleep(400);
      release();
      const results = await Promise.all([a, b]);
      const rows = await dbOf(real.env).many<{ role: string; status: string; known_as: string }>(`SELECT role, status, known_as FROM memory_entities`);
      assert.equal(rows.length, 1, `one row, not ${rows.length}`);
      if (order === "the mind first, then the pass") {
        assert.deepEqual(results, ["added", "already"]);
        assert.deepEqual([rows[0].role, rows[0].known_as], ["about", "lived"], "the mind's row stands, the pass left it alone");
      } else {
        assert.deepEqual(results, ["added", "set"]);
        assert.deepEqual([rows[0].role, rows[0].known_as], ["about", "lived"], "the mind turned the pass's row into its own");
      }
    } finally {
      await real.stop();
    }
  });
}

test("two passes writing the same pair at once make one row and abort nothing", { skip, timeout: 120_000 }, async () => {
  const real = await realMind();
  try {
    const one = () => withTx(real.env, (tx) => putAbout(tx, { mem: { table: "journals", id: "1" }, entityId: 1, weight: 0.2, explicit: false, actor: NAME_PASS_ACTOR, standing: true }));
    const results = await Promise.all([one(), one(), one()]);
    assert.deepEqual([...results].sort(), ["added", "already", "already"]);
    assert.equal((await dbOf(real.env).many(`SELECT 1 FROM memory_entities`)).length, 1);
  } finally {
    await real.stop();
  }
});

test("a memory deleted while the pass holds it leaves no row: the delete waits for the pass, and its trigger takes the row", { skip, timeout: 120_000 }, async () => {
  const real = await realMind();
  try {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let wrote!: () => void;
    const didWrite = new Promise<void>((r) => { wrote = r; });
    const pass = withTx(real.env, async (tx) => {
      const r = await putAbout(tx, { mem: { table: "journals", id: "1" }, entityId: 1, weight: 0.2, explicit: false, actor: NAME_PASS_ACTOR, standing: true });
      wrote();
      await held;
      return r;
    });
    await didWrite;
    let deleted = false;
    const del = dbOf(real.env).exec(`DELETE FROM journals WHERE id = 1`).then(() => { deleted = true; });
    await sleep(500);
    assert.equal(deleted, false, "the delete waits for the pass");
    release();
    assert.equal(await pass, "added");
    await del;
    assert.equal((await dbOf(real.env).many(`SELECT 1 FROM memory_entities`)).length, 0, "no row names a memory that is gone");
  } finally {
    await real.stop();
  }
});
