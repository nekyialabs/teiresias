// PR 13 (27 Nov 2026), one meaning of orphan, and mind_health (audit 6 #6, audit 3 #3 and #7, audit 4 #2; Decision D and E).
//   An orphan thing is a live thing with no live memory, relation or about row: the walk, the Sky, the Lab and mind_health agree.
//   "Not surfaced (30d+)" counts live rows; tend and the snapshot count the same queue.
//   Compass exercise with no snapshot says "not measured yet"; Overall names faults, not size.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { linkCounts } from "../src/memory/unlinked";
import { skyView } from "../src/http/screens/sky";
import { graphCounts } from "../src/http/screens/lab";
import { screenCtx } from "../src/http/screens/common";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { dbOf } from "../src/db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, relations, memory_entities, journals, orphan_observations, compass, subconscious, mind_settings RESTART IDENTITY CASCADE`);
});
const q = async <T = any>(sql: string, p: unknown[] = []) => (await t.db.query<T>(sql, p)).rows;
const entity = async (name: string) => Number((await q(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name]))[0].id);
const links = (on: boolean) => q(`INSERT INTO mind_settings (key, value) VALUES ('links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(on)]);

test("a thing is alone only with no live memory, relation or about row: the walk, the Sky, the Lab and mind_health agree", async () => {
  await links(true);
  const kept = await entity("Kept");          // a live memory on it
  const retired = await entity("Retired");    // only a superseded memory: alone
  await entity("Bare");                        // nothing at all: alone
  const gone = await entity("Gone");           // archived: not counted
  await q(`UPDATE entities SET salience = 'archive' WHERE id = $1`, [gone]);
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Kept is kept.')`, [kept]);
  const live = Number((await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Newer.') RETURNING id`, [kept]))[0].id);
  await q(`INSERT INTO observations (entity_id, content, superseded_by) VALUES ($1, 'Old fact.', $2)`, [retired, live]);

  const things = (await linkCounts(dbOf(t.env))).find((c) => c.kind === "things")!;
  assert.deepEqual({ orphans: things.orphans, total: things.total }, { orphans: 2, total: 3 });
  const sky = await skyView(screenCtx(t.env, new URL("http://x/sky"), "CORIN")) as any;
  assert.deepEqual(sky.check.alone.items.map((e: any) => e.name).sort(), ["Bare", "Retired"]);
  assert.ok(!sky.check.on_no_thing_kinds.some((k: any) => k.kind === "things"), "things are the alone list, not counted twice");
  assert.equal((await graphCounts(screenCtx(t.env, new URL("http://x/lab"), "CORIN"))).alone, 2);
  const health = await handleMindHealth(t.env);
  assert.match(health, /Standing alone: 2 entities/);
  assert.match(health, /things 2 of 3/);
  assert.match(health, /Overall: .*2 things standing alone/);
});

test("mind_health: Not surfaced counts live rows, Observations counts live rows, compass says not measured yet", async () => {
  const e = await entity("Sam");
  const old = "now() - interval '60 days'";
  await q(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'quiet and live', ${old})`, [e]);
  const live = Number((await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'newer') RETURNING id`, [e]))[0].id);
  await q(`INSERT INTO observations (entity_id, content, added_at, superseded_by) VALUES ($1, 'quiet and replaced', ${old}, $2)`, [e, live]);
  await q(`INSERT INTO observations (entity_id, content, added_at, archived_at) VALUES ($1, 'quiet and archived', ${old}, now())`, [e]);
  await q(`INSERT INTO compass (kind, content) VALUES ('value', 'Tell the truth.')`);
  const out = await handleMindHealth(t.env);
  assert.match(out, /Not surfaced \(30d\+\): 1\n/);
  assert.doesNotMatch(out, /Orphans/);
  assert.match(out, /Observations: +2\n/);
  assert.match(out, /Exercise: +not measured yet/);
  assert.doesNotMatch(out, /unexercised \(90d\+\)/);
  // Size is not a fault: a small mind is not marked down for being small. The night never having run is, and so are memories with no vector.
  assert.match(out, /Overall: \S+ 2 to look at: the night has never run; memories waiting for a vector\n/);
  assert.doesNotMatch(out, /Overall: [█░]/);
  // No section is marked by size (Mary, 27 Nov 2026): Database, Journals, Identity, Compass and Activity carry no icon.
  for (const section of ["DATABASE", "JOURNALS", "IDENTITY", "COMPASS", "ACTIVITY \\(7d\\)"]) {
    assert.match(out, new RegExp(`${section}\\n`), section);
  }
});

test("tend's not-surfaced queue (the snapshot counts it by the same SQL): live, not metabolized, on an open thing", async () => {
  const e = await entity("Moor");
  const ids: number[] = [];
  for (const sql of [
    `INSERT INTO observations (entity_id, content, weight) VALUES ($1, 'the moor at dusk', 'heavy') RETURNING id`,
    `INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, 'archived', now()) RETURNING id`,
    `INSERT INTO observations (entity_id, content, charge) VALUES ($1, 'metabolized', 'metabolized') RETURNING id`,
  ]) ids.push(Number((await q(sql, [e]))[0].id));
  for (const id of ids) await q(`INSERT INTO orphan_observations (observation_id) VALUES ($1)`, [id]);
  const listed = await handleMindProposals(t.env, { action: "list" });
  assert.match(listed, /### Not Surfaced in 30\+ Days \(1 total, showing 1\)/);
  assert.doesNotMatch(listed, /Orphans Awaiting Review|orphaned/);
});
