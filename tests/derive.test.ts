import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { withTx } from "../src/memory/tx";
import { daemonContext } from "../src/memory/context";
import { insertDerived, writeDerived, type Citation } from "../src/memory/derive";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 4: src/memory/derive.ts writes a derived row and its citations
// in one transaction, the shape derived_must_cite (0027) checks at COMMIT.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM journals;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
  `);
});

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

test("writeDerived: the row is derived and cites its sources, under the pass that wrote it", async () => {
  const [{ id: source }] = await rows<{ id: number }>(`INSERT INTO journals (content) VALUES ('what happened') RETURNING id`);

  const id = await writeDerived(t.env, daemonContext("reflection"), "journals",
    { entry_date: "2026-09-26", content: "a reading of the day", journal_type: "reflection" },
    [{ sourceTable: "journals", sourceId: source, role: "reflects_on" }]
  );
  assert.deepEqual(await rows(`SELECT journal_type, known_as, written_by, channel FROM journals WHERE id = $1`, [id]), [
    { journal_type: "reflection", known_as: "derived", written_by: "daemon:reflection", channel: null },
  ]);
  assert.deepEqual(await rows(`SELECT derived_table, derived_id, source_table, source_id, role, pass FROM citations`), [
    { derived_table: "journals", derived_id: id, source_table: "journals", source_id: String(source), role: "reflects_on", pass: "daemon:reflection" },
  ]);

  await assert.rejects(writeDerived(t.env, daemonContext("reflection"), "journals", { content: "x" }, []), /must cite/);
  await assert.rejects(
    writeDerived(t.env, daemonContext("reflection"), "journals", { content: "x", written_by: "self" }, [{ sourceTable: "journals", sourceId: 1, role: "reflects_on" }]),
    /WriteContext/
  );
});

test("writeDerived: a citation that fails takes the derived row with it", async () => {
  const bad = [{ sourceTable: "journals", sourceId: 1, role: "not a role" }] as unknown as Citation[];
  await assert.rejects(
    writeDerived(t.env, daemonContext("reflection"), "journals", { content: "orphaned reading", journal_type: "reflection" }, bad),
    /citations_role_check/
  );
  assert.equal((await rows(`SELECT 1 FROM journals`)).length, 0);
});

test("with derived_must_cite on, a derived row and its citations pass the COMMIT check together", async () => {
  await t.db.exec(`
    ALTER TABLE journals ENABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": true, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
  const ctx = daemonContext("reflection");
  await writeDerived(t.env, ctx, "journals", { content: "cited", journal_type: "reflection" },
    [{ sourceTable: "journals", sourceId: 1, role: "reflects_on" }]);

  // Without the layer, a bare derived insert fails at COMMIT and leaves nothing.
  await assert.rejects(
    withTx(t.env, async (tx) => {
      await tx.exec(`INSERT INTO journals (content, journal_type, known_as, written_by) VALUES ($1, $2, $3, $4)`, ["uncited", "reflection", "derived", "daemon:reflection"]);
    }),
    /derived_must_cite/
  );
  // insertDerived on an open transaction is the same shape the daemon passes will use.
  await withTx(t.env, (tx) => insertDerived(tx, ctx, "journals", { content: "also cited", journal_type: "reflection" },
    [{ sourceTable: "journals", sourceId: 2, role: "reflects_on" }]));
  assert.deepEqual((await rows<{ content: string }>(`SELECT content FROM journals ORDER BY id`)).map((r) => r.content), ["cited", "also cited"]);
});
