// Audit 6 (27 Nov 2026), writes that touched the wrong thing: each test is the audit's probe, held to the fix.
//   archive_old reads a thing's last activity, not its row's updated_at; no salience counts as active; an archived thing comes back on a write.
//   mind_edit text_match is literal, live-only, and edits one memory or lists the candidates.
//   An edited observation's vector keeps the metadata every observation vector has.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { startTestDb, allowExternalFlowsForTests, type TestDb } from "./helpers/test-db";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { recordLandingLog } from "../src/memory/landing-log";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindEdit } from "../src/tools/mind/edit";
import { handleGraphShape } from "../src/tools/graph/shape";

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async (_env, text) => {
    const v = new Array(768).fill(0);
    for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 7 + i) % 768] += 1;
    return v;
  });
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, images, landing_log, removals, embeddings, journals, dreams RESTART IDENTITY CASCADE`);
});
const q = async <T = any>(sql: string, p: unknown[] = []) => (await t.db.query<T>(sql, p)).rows;
const salienceOf = async (name: string) => (await q<{ salience: string | null }>(`SELECT salience FROM entities WHERE name = $1`, [name]))[0].salience;

test("archive_old leaves a thing written to today, archives a quiet one with no salience, and a write brings an archived thing back", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Nora", observations: ["Nora called this morning."] });
  // Made 60 days ago and never renamed: its row's updated_at is old, but a memory went on it today.
  await q(`UPDATE entities SET updated_at = now() - interval '60 days', created_at = now() - interval '60 days' WHERE name = 'Nora'`);
  await q(`INSERT INTO entities (name, entity_type, salience, created_at, updated_at) VALUES ('Old Thing', 'concept', NULL, now() - interval '90 days', now() - interval '90 days')`);
  // Quiet in itself, but a relation to it was written yesterday.
  await q(`INSERT INTO entities (name, entity_type, created_at, updated_at) VALUES ('Shed', 'place', now() - interval '90 days', now() - interval '90 days')`);
  await q(`INSERT INTO relations (from_entity, to_entity, relation_type, created_at) VALUES ('Old Thing', 'Shed', 'near', now() - interval '1 day')`);
  await q(`UPDATE relations SET from_entity_id = NULL WHERE from_entity = 'Old Thing'`);

  assert.match(await handleGraphShape(t.env, { action: "archive_old" }), /^Archived 0 things/);
  assert.equal(await salienceOf("Nora"), "active", "written to today: not old");
  assert.equal(await salienceOf("Shed"), "active", "a relation to it yesterday: not old");
  // The relation went by name to Old Thing too; take it away and Old Thing is quiet. No salience counts as active, so it goes.
  await q(`DELETE FROM relations`);
  assert.match(await handleGraphShape(t.env, { action: "archive_old" }), /^Archived 2 things/);
  assert.equal(await salienceOf("Old Thing"), "archive");
  assert.equal(await salienceOf("Shed"), "archive");
  assert.equal(await salienceOf("Nora"), "active");

  // A hand archive is undone by a new memory on the thing: it is in use.
  await handleMindWrite(t.env, { type: "observation", entity_name: "Shed", observations: ["The shed roof is fixed."] });
  assert.equal(await salienceOf("Shed"), "active");
});

async function image(desc: string): Promise<number> {
  return Number((await q(`INSERT INTO images (path, description) VALUES ('', $1) RETURNING id`, [desc]))[0].id);
}

test("mind_edit text_match: literal, live rows only, and one memory or a list of candidates", async () => {
  const e = Number((await q(`INSERT INTO entities (name, entity_type) VALUES ('Sam', 'person') RETURNING id`))[0].id);
  const live = Number((await q(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'Sam lives in York.', now() - interval '2 days') RETURNING id`, [e]))[0].id);
  const archived = Number((await q(`INSERT INTO observations (entity_id, content, added_at, archived_at) VALUES ($1, 'Sam lives in York, near the river.', now() - interval '1 day', now()) RETURNING id`, [e]))[0].id);
  // The archived copy is newer, and reads alike: the live one is edited.
  assert.match(await handleMindEdit(t.env, { text_match: "Sam lives in York", new_weight: "heavy" }), new RegExp(`^Observation #${live} updated \\(v2\\)`));
  assert.deepEqual(await q(`SELECT id, weight FROM observations WHERE entity_id = $1 ORDER BY id`, [e]), [{ id: live, weight: "heavy" }, { id: archived, weight: "medium" }]);

  // % is a percent sign, not "anything".
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Sam owes 100 pounds.')`, [e]);
  assert.equal(await handleMindEdit(t.env, { text_match: "100%", new_weight: "light" }), "There is no such observation. Nothing was changed.");

  // Part of two live ones and the whole of neither: listed, nothing changed.
  const lunch = Number((await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Sam likes tea.') RETURNING id`, [e]))[0].id);
  const lunch2 = Number((await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Sam likes tea with honey.') RETURNING id`, [e]))[0].id);
  const listed = await handleMindEdit(t.env, { text_match: "likes tea", new_weight: "heavy" });
  assert.match(listed, /^edit: "likes tea" appears in 2 live observations/);
  assert.match(listed, new RegExp(`#${lunch}: "Sam likes tea\\."`));
  assert.match(listed, /Nothing was changed\.$/);
  assert.deepEqual((await q(`SELECT weight FROM observations WHERE id = ANY($1::int[])`, [[lunch, lunch2]])).map((r: any) => r.weight), ["medium", "medium"]);
  // The whole text of exactly one is that one.
  assert.match(await handleMindEdit(t.env, { text_match: "Sam likes tea.", new_weight: "heavy" }), new RegExp(`^Observation #${lunch} updated`));
});

test("an edited observation's vector keeps its context, certainty, source and date", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Garden", observations: ["The roses came back."], context: "default", certainty: "known" });
  const id = Number((await q(`SELECT id FROM observations WHERE content = 'The roses came back.'`))[0].id);
  const meta = async () => (await q<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM embeddings WHERE source_type = 'observation' AND source_id = $1`, [id]))[0].metadata;
  const before = await meta();
  assert.match(await handleMindEdit(t.env, { observation_id: id, new_content: "The roses came back, all six." }), /\[re-embedded\]/);
  const afterEdit = await meta();
  assert.deepEqual(Object.keys(afterEdit).sort(), Object.keys(before).sort());
  assert.equal(afterEdit.content, "The roses came back, all six.");
  assert.equal(afterEdit.certainty, "known");
  assert.ok(typeof afterEdit.added_at === "string" && Math.abs(Date.parse(String(afterEdit.added_at)) - Date.parse(String(before.added_at))) < 60_000, "the date it was written, kept");
});

test("a journal's feeling can be edited on its own; its words and vector stay", async () => {
  await handleMindWrite(t.env, { type: "journal", entry: "A long walk by the river." });
  const id = Number((await q(`SELECT id FROM journals`))[0].id);
  const reply = await handleMindEdit(t.env, { journal_id: id, new_emotion: "calm" });
  assert.doesNotMatch(reply, /required/);
  assert.deepEqual(await q(`SELECT content, emotion FROM journals WHERE id = $1`, [id]), [{ content: "A long walk by the river.", emotion: "calm" }]);
  assert.equal(await handleMindEdit(t.env, { journal_id: id }), "A journal edit needs new_content or new_emotion. Nothing was changed.");
});
