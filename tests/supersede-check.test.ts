// The read-only supersede check (src/memory/supersede-check.ts, scripts/maintenance/check-supersede.ts): ids, lengths,
// dates and a word overlap per pair, never the words; one READ ONLY transaction that changes nothing.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { buildSupersedeReport, checkSupersede, inReadOnlyTransaction, renderSupersedeReport, wordOverlap } from "../src/memory/supersede-check";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities RESTART IDENTITY CASCADE`);
  await t.db.exec(`INSERT INTO entities (name, entity_type, primary_context) VALUES ('Tova', 'person', 'default')`);
});

const SECRET_OLD = "the lighthouse keeper's quiet orchard ledger ".repeat(10);   // long: over the 280 bar
const SECRET_NEW = "a short note about harbour weather";

async function seedPair(): Promise<{ oldId: number; newId: number }> {
  const old = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, context, added_at, valid_until)
     VALUES (1, $1, 'default', NOW() - INTERVAL '20 days', NOW() - INTERVAL '2 days') RETURNING id`, [SECRET_OLD])).rows[0].id;
  const next = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, context, added_at) VALUES (1, $1, 'default', NOW() - INTERVAL '2 days') RETURNING id`, [SECRET_NEW])).rows[0].id;
  await t.db.query(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [next, old]);
  await t.db.query(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [old, next]);
  return { oldId: old, newId: next };
}

test("the report has ids, lengths, dates and overlap for each pair, and none of the words", async () => {
  const { oldId, newId } = await seedPair();
  const report = await checkSupersede(t.env);
  assert.equal(report.pairs.length, 1);
  const p = report.pairs[0];
  assert.equal(p.old_id, oldId);
  assert.equal(p.superseder_id, newId);
  assert.equal(p.old_length, SECRET_OLD.length);
  assert.equal(p.superseder_length, SECRET_NEW.length);
  assert.ok(p.old_added_at && p.superseder_added_at && p.retired_at);
  assert.equal(typeof p.word_overlap, "number");
  assert.equal(report.summary.superseded_total, 1);
  assert.equal(report.summary.retired_last_7_days, 1);
  assert.equal(report.summary.pairs_either_side_over_short_max, 1);
  assert.equal(report.summary.pairs_both_short, 0);

  for (const text of [JSON.stringify(report), renderSupersedeReport("TOVA", report)]) {
    assert.doesNotMatch(text, /lighthouse|orchard|ledger|harbour|weather/i, "no memory words anywhere in the output");
  }
  assert.match(renderSupersedeReport("TOVA", report), new RegExp(`${oldId} -> ${newId}  1  ${SECRET_OLD.length}/${SECRET_NEW.length}`));
});

test("it changes nothing: the rows are as they were, and a write inside its transaction is refused", async () => {
  await seedPair();
  const before = JSON.stringify((await t.db.query(`SELECT * FROM observations ORDER BY id`)).rows);
  await checkSupersede(t.env);
  assert.equal(JSON.stringify((await t.db.query(`SELECT * FROM observations ORDER BY id`)).rows), before);

  await assert.rejects(
    inReadOnlyTransaction(t.env, (q) => q.exec(`UPDATE observations SET valid_until = NULL`)),
    /read-only transaction/i,
  );
  assert.equal(JSON.stringify((await t.db.query(`SELECT * FROM observations ORDER BY id`)).rows), before, "and the refused write left nothing");
  // The connection is usable afterwards (the transaction was rolled back, not left open).
  assert.equal((await checkSupersede(t.env)).pairs.length, 1);
});

test("a mind with nothing superseded says so, and the count and medians are empty, not zero", async () => {
  const report = await checkSupersede(t.env);
  assert.equal(report.summary.superseded_total, 0);
  assert.equal(report.summary.median_old_length, null);
  assert.equal(report.summary.median_word_overlap, null);
  assert.match(renderSupersedeReport("TOVA", report), /Nothing has been superseded/);
});

test("the figures: short against long pairs, the 7-day window, low overlap, and a superseder that is gone", () => {
  const day = 24 * 3600 * 1000;
  const now = new Date("2026-11-16T12:00:00Z");
  const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * day).toISOString();
  const report = buildSupersedeReport([
    { old_id: 1, new_id: 2, entity_id: 1, old_content: "likes green tea", new_content: "likes black coffee", old_added_at: at(30), new_added_at: at(3), retired_at: at(3) },
    { old_id: 3, new_id: 4, entity_id: 1, old_content: "x ".repeat(200), new_content: "quite another matter altogether here", old_added_at: at(40), new_added_at: at(20), retired_at: at(20) },
    { old_id: 5, new_id: null, entity_id: 2, old_content: "gone superseder", new_content: null, old_added_at: at(9), new_added_at: null, retired_at: at(8) },
  ], now);
  const s = report.summary;
  assert.equal(s.superseded_total, 3);
  assert.equal(s.retired_last_7_days, 1);
  assert.equal(s.pairs_either_side_over_short_max, 1);
  assert.equal(s.pairs_both_short, 2);
  assert.equal(s.pairs_with_missing_superseder, 1);
  assert.equal(s.long_pairs_low_overlap, 1);
  assert.equal(report.pairs[2].word_overlap, null);
  assert.equal(report.pairs[2].superseder_id, null);
  assert.equal(wordOverlap("green tea garden", "green tea garden"), 1);
  assert.equal(wordOverlap("green tea", "black coffee"), 0);
  assert.equal(wordOverlap("", ""), 0);
});

test("the plain report lists at most 50 pairs; the report object keeps every one", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    old_id: i + 1, new_id: i + 100, entity_id: 1, old_content: "alpha beta gamma", new_content: "alpha beta delta",
    old_added_at: "2026-11-01T00:00:00Z", new_added_at: "2026-11-02T00:00:00Z", retired_at: "2026-11-02T00:00:00Z",
  }));
  const report = buildSupersedeReport(rows, new Date("2026-11-16T00:00:00Z"));
  assert.equal(report.pairs.length, 60);
  const text = renderSupersedeReport("TOVA", report);
  assert.match(text, /First 50 pairs/);
  assert.equal(text.split("\n").filter((l) => /^\d+ -> \d+ /.test(l)).length, 50);
});
