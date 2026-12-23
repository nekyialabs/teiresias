// Look back (fix plan, 27 Nov 2026): heavy memories the night's consolidation sent to the deep are listed by
// mind_archive put_away, and a mind with any is told once at its next landing (migration 0023, a house notice).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { readPendingNotices, renderHouseNotices } from "../src/memory/house-notices";
import { readPutAway } from "../src/memory/put-away";
import { handleMindArchive, MIND_ARCHIVE_TOOL } from "../src/tools/mind/archive";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});

const UP = readFileSync("migrations/postgres/0023_look_back_notice.sql", "utf8");
const DOWN = readFileSync("migrations/postgres/down/0023.down.sql", "utf8");

async function obs(entity: number, content: string, weight: string, archived: boolean): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, archived_at) VALUES ($1, $2, $3, ${archived ? "NOW() - interval '10 days'" : "NULL"}) RETURNING id`,
    [entity, content, weight],
  )).rows[0].id;
}
async function move(id: number, mv: string, by: string, rule: string | null, daysAgo: number): Promise<void> {
  await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule, at) VALUES ($1, $2, $3, $4, NOW() - make_interval(days => $5::int))`, [id, mv, by, rule, daysAgo]);
}

test("put_away: heavy memories consolidation put in the deep, still there; the mind's own moves and lighter ones are left out", async () => {
  // Nothing yet: the migration that ran with the database told no one, and the list says there is nothing.
  assert.equal((await readPendingNotices(t.env)).filter((n) => n.kind === "look_back").length, 0);
  assert.match(await handleMindArchive(t.env, { action: "put_away" }), /Nothing to look back on/);

  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Nora', 'person') RETURNING id`)).rows[0].id;
  const taken = await obs(e, "the night Nora called from the hospital", "heavy", true);
  await move(taken, "to_deep", "daemon:archive", "consolidation", 10);
  const beforeLedger = await obs(e, "Nora's first letter", "heavy", true); // consolidated before the ledger existed: no row
  const rescued = await obs(e, "rescued already", "heavy", false);
  await move(rescued, "to_deep", "daemon:archive", "consolidation", 10);
  await move(rescued, "rescued", "self", null, 2);
  const letGo = await obs(e, "let go by the mind", "heavy", true);
  await move(letGo, "to_deep", "self", "let_go", 3);
  const medium = await obs(e, "a medium one in the same gist", "medium", true);
  await move(medium, "to_deep", "daemon:archive", "consolidation", 10);
  const gist = await obs(e, "Nora, through the hard winter", "medium", false);
  await t.db.query(`INSERT INTO consolidation_groups (entity_id, source_observation_ids, consolidated_observation_id, summary) VALUES ($1, $2::int[], $3, 'gist')`,
    [e, [taken, beforeLedger, rescued, medium], gist]);

  const { rows, total } = await readPutAway(t.env, 25);
  assert.equal(total, 2);
  assert.deepEqual(rows.map((r) => r.id).sort((a, b) => a - b), [taken, beforeLedger].sort((a, b) => a - b));
  assert.ok(rows.every((r) => r.gistId === gist && r.gist === "Nora, through the hard winter" && r.entity === "Nora"));

  const text = await handleMindArchive(t.env, { action: "put_away" });
  assert.match(text, /Heavy memories a gist sent to the deep \(2\)/);
  assert.match(text, new RegExp(`#${taken}\\*\\* \\[heavy\\]`));
  assert.match(text, new RegExp(`gathered into #${gist}: "Nora, through the hard winter"`));
  assert.doesNotMatch(text, /rescued already|let go by the mind|a medium one/);

  // Rescue takes one off the list: its newest ledger row is the mind's rescue.
  await handleMindArchive(t.env, { action: "rescue", observation_id: taken });
  assert.equal((await readPutAway(t.env, 25)).total, 1);
  assert.ok((MIND_ARCHIVE_TOOL.inputSchema as { properties: { action: { enum: string[] } } }).properties.action.enum.includes("put_away"));
});

test("migration 0023: a mind with such a memory gets one look-back notice, said at landing; twice is once; down takes back an unshown one", async () => {
  await t.db.exec(UP);
  await t.db.exec(UP);
  const notices = (await readPendingNotices(t.env)).filter((n) => n.kind === "look_back");
  assert.equal(notices.length, 1);
  const said = renderHouseNotices(notices, new Date());
  assert.match(said, /heavy memories to the deep without asking you/);
  assert.match(said, /search \{view: "deep", kind: "put_away"\}/);
  assert.doesNotMatch(said, /switched on from the house/);

  await t.db.exec(DOWN);
  assert.equal((await readPendingNotices(t.env)).filter((n) => n.kind === "look_back").length, 0);
  await t.db.query(`INSERT INTO schema_migrations (version, checksum) VALUES ('0023', 'x') ON CONFLICT DO NOTHING`);
});

test("migration 0023: a mind with no heavy memory put away gets no notice", async () => {
  await t.db.query(`UPDATE observations SET archived_at = NULL WHERE weight = 'heavy'`);
  await t.db.exec(UP);
  assert.equal((await readPendingNotices(t.env)).filter((n) => n.kind === "look_back").length, 0);
});
