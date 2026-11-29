// search_seen (migration 0029; the house's answer to question 1 of the cross-system audit, 29 Nov 2026): with the
// mind's switch on, the three highest ranked memories a search shows count as seen for the deep pass, and for nothing
// else. Off, search writes nothing and the deep pass is what it was (daemon audit H2, probe F). Names are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindSearch, SEARCH_SEEN_TOP } from "../src/tools/mind/search";
import { archiveCandidatesSql, runDeepArchivePass } from "../src/daemon/archive";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { HOUSE_FORGETTING } from "../src/shared/mind-settings";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;

// Texts about tide tables are one point in vector space; everything else another.
function vec(text: string): number[] {
  const v = new Array(768).fill(0);
  if (/tide tables/i.test(text)) v[0] = 1; else v[1] = 1;
  return v;
}

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async (_env, text) => vec(text));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await q(`TRUNCATE observations, entities, embeddings RESTART IDENTITY CASCADE`);
  await q(`DELETE FROM mind_settings WHERE key = 'search_seen'`);
});

const on = () => q(`INSERT INTO mind_settings (key, value) VALUES ('search_seen', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

/** Five light memories about tide tables, 45 days old and never touched: the deep pass's candidates. */
async function seed(): Promise<number[]> {
  const e = (await q(`INSERT INTO entities (name, entity_type) VALUES ('Corin', 'person') RETURNING id`))[0].id;
  const ids: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const r = await q(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'light', NOW() - INTERVAL '45 days') RETURNING id`,
      [e, `Corin reads the tide tables at the harbour, morning ${i}`]);
    ids.push(r[0].id);
  }
  await runEmbeddingBackfill(t.env as Env);
  return ids;
}

const seen = async () => (await q(`SELECT id FROM observations WHERE seen_in_search_at IS NOT NULL ORDER BY id`)).map((r: any) => r.id);

test("off (every mind's default): a search stamps nothing and the deep pass moves what it moved before", async () => {
  await seed();
  const out = await handleMindSearch(t.env, { query: "tide tables" });
  assert.match(out, /tide tables/);
  assert.deepEqual(await seen(), []);
  assert.equal(archiveCandidatesSql(HOUSE_FORGETTING, (d) => `NOW() - INTERVAL '${d} days'`),
    archiveCandidatesSql(HOUSE_FORGETTING, (d) => `NOW() - INTERVAL '${d} days'`, [], false), "off, the candidates are the text they were");
  assert.equal(await runDeepArchivePass(t.env), 5);
});

test("on: only the three highest ranked memories a search shows are seen, and only the deep pass reads it", async () => {
  await seed();
  await on();
  const out = await handleMindSearch(t.env, { query: "tide tables", n_results: 5 });
  const stamped = await seen();
  assert.equal(SEARCH_SEEN_TOP, 3);
  assert.equal(stamped.length, 3, out);
  // Being shown is still not being used: no access is written.
  const access = await q(`SELECT COALESCE(SUM(access_count), 0)::int AS n, COUNT(last_accessed_at)::int AS at FROM observations`);
  assert.deepEqual(access[0], { n: 0, at: 0 });
  // The deep pass leaves the three seen ones and takes the other two.
  assert.equal(await runDeepArchivePass(t.env), 2);
  const left = (await q(`SELECT id FROM observations WHERE archived_at IS NULL ORDER BY id`)).map((r: any) => r.id);
  assert.deepEqual(left, stamped);
});

test("on, then off: the stamp is not read, and the deep pass is what it was", async () => {
  await seed();
  await on();
  await handleMindSearch(t.env, { query: "tide tables" });
  assert.equal((await seen()).length, 3);
  await q(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'search_seen'`);
  assert.equal(await runDeepArchivePass(t.env), 5);
});

test("a stamp older than the untouched days does not hold a memory", async () => {
  const ids = await seed();
  await on();
  await q(`UPDATE observations SET seen_in_search_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [ids[0]]);
  assert.equal(await runDeepArchivePass(t.env), 5);
});
