import assert from "node:assert/strict";
import { test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

/**
 * Two small tables with rules of their own: judgments (what a judge model
 * said in shadow, beside what the rule did) and entity_aliases (names merged
 * away) with person_entity_id, which resolves a name through them. Each test
 * has its own database, so entity names and judgments do not meet.
 */

async function withDb(fn: (t: TestDb) => Promise<void>): Promise<void> {
  const t = await startTestDb();
  try {
    await fn(t);
  } finally {
    await t.stop();
  }
}

// ---------------------------------------------------------------------------
// judgments
// ---------------------------------------------------------------------------

const row = (t: TestDb, cols: string, values: string) => t.db.query<{ id: number }>(
  `INSERT INTO judgments (${cols}) VALUES (${values}) RETURNING id`);

test("a judgment takes a pass, slugs, ids and numbers, and starts with no label", () => withDb(async (t) => {
  const full = await row(t, `pass, question_set, question_set_version, model, provider, call_id, question_key, distribution, confidence, chosen, rule_did,
               input_tokens, cited, subject_type, subject_id`,
    `'redolence', 'redolence', 'redolence-1', 'typesafe/jev', 'workers-ai', '0f8e-11', 'about_same', '{"p": 0.71}', 0.9, 'abstain',
     'held', 88, '[{"table": "observations", "id": 3}]', 'observation', 3`);
  await row(t, `pass, question_key, distribution, chosen, subject_type, subject_id`,
    `'context', 'which', '{"probabilities": {"research": 0.8}}', 'emotional-processing', 'context', 1`);
  await row(t, `pass, chosen, rule_did, subject_type, word`, `'context', 'pending', 'refused', 'context', 'grief-work'`);
  // A model slug may carry an @ (a pinned version).
  await row(t, `pass, model`, `'links', 'meta/llama@3.1'`);
  // A pair names both of its halves.
  await row(t, `pass, subject_type, subject_id, subject_b_id`, `'links', 'pair', 4, 5`);

  const r = await t.db.query(`SELECT label, labelled_by, labelled_at FROM judgments WHERE id = $1`, [full.rows[0].id]);
  assert.deepEqual(r.rows, [{ label: null, labelled_by: null, labelled_at: null }]);
  assert.ok((await t.db.query<{ at: Date | null }>(`SELECT at FROM judgments WHERE id = $1`, [full.rows[0].id])).rows[0].at, "at defaults to now");
  // Every pass on the list goes in.
  for (const pass of ["redolence", "proposals", "context", "name", "links"]) await row(t, "pass", `'${pass}'`);
  // So does every rule the code names.
  for (const rule of ["rose", "held", "top3", "not", "refused", "asked", "none", "offered", "kept"]) await row(t, "pass, rule_did", `'links', '${rule}'`);
  // And every subject type but a pair on its own.
  for (const subject of ["observation", "image", "proposal", "context", "entity"]) await row(t, "pass, subject_type", `'links', '${subject}'`);
}));

test("a judgment with a pass not on the list, words where a slug goes, or a rule the code never names is refused", () => withDb(async (t) => {
  await assert.rejects(row(t, `pass`, `'feelings'`), /judgments_pass_check/);
  await assert.rejects(row(t, `pass, chosen`, `'redolence', 'Yes, the same memory'`), /judgments_chosen_check/);
  await assert.rejects(row(t, `pass, chosen`, `'redolence', ''`), /judgments_chosen_check/);
  await assert.rejects(row(t, `pass, chosen`, `'redolence', '${"x".repeat(41)}'`), /judgments_chosen_check/);
  await assert.rejects(row(t, `pass, rule_did`, `'redolence', 'forgot'`), /judgments_rule_did_check/);
  await assert.rejects(row(t, `pass, subject_type`, `'redolence', 'spine'`), /judgments_subject_check/);
  await assert.rejects(row(t, `pass, question_key`, `'redolence', 'Is this the same?'`), /judgments_slugs_check/);
  await assert.rejects(row(t, `pass, model`, `'redolence', 'TypeSafe Jev'`), /judgments_slugs_check/);
  await assert.rejects(row(t, `pass, question_set`, `'redolence', 'Redolence One'`), /judgments_slugs_check/);
  await assert.rejects(row(t, `pass, provider`, `'redolence', 'Workers AI'`), /judgments_slugs_check/);
  await assert.rejects(row(t, `pass, call_id`, `'redolence', '0F8E_11'`), /judgments_slugs_check/);
  // A pair has both halves, and only a pair has a second.
  await assert.rejects(row(t, `pass, subject_type, subject_id`, `'links', 'pair', 4`), /judgments_pair_check/);
  await assert.rejects(row(t, `pass, subject_type, subject_b_id`, `'links', 'pair', 4`), /judgments_pair_check/);
  await assert.rejects(row(t, `pass, subject_type, subject_id, subject_b_id`, `'links', 'observation', 4, 5`), /judgments_pair_check/);
}));

test("a judgment's word sits on a context note only, never beside an id, never long", () => withDb(async (t) => {
  await row(t, `pass, subject_type, word`, `'context', 'context', '${"x".repeat(64)}'`);
  await assert.rejects(row(t, `pass, subject_type, word`, `'name', 'context', 'Maud'`), /judgments_word_check/);
  await assert.rejects(row(t, `pass, subject_type, subject_id, word`, `'context', 'context', 4, 'gardening'`), /judgments_word_check/);
  await assert.rejects(row(t, `pass, subject_type, word`, `'context', 'context', '${"x".repeat(65)}'`), /judgments_word_check/);
  await assert.rejects(row(t, `pass, subject_type, word`, `'context', 'context', ''`), /judgments_word_check/);
  await assert.rejects(row(t, `pass, subject_type, word`, `'context', 'observation', 'gardening'`), /judgments_word_check/);
  // NULL-safe: a word needs its subject_type (a NULL there would make the check unknown, and pass).
  await assert.rejects(row(t, `pass, word`, `'context', 'gardening'`), /judgments_word_check/);
  await assert.rejects(row(t, `pass, chosen, rule_did, word`, `'context', 'pending', 'refused', 'gardening'`), /judgments_word_check/);
}));

test("a judgment's label comes whole, from someone other than the daemon", () => withDb(async (t) => {
  const id = (await row(t, `pass, chosen`, `'redolence', 'abstain'`)).rows[0].id;
  const label = (set: string) => t.db.query(`UPDATE judgments SET ${set} WHERE id = $1`, [id]);

  await label(`label = 'accepted', labelled_by = 'self:tend', labelled_at = NOW()`);
  await label(`label = 'rejected', labelled_by = 'http:dashboard', labelled_at = NOW()`);
  // Not the daemon, not a word that is no label, not a half-written one.
  await assert.rejects(label(`labelled_by = 'daemon:judge'`), /judgments_label_check/);
  await assert.rejects(label(`labelled_by = 'daemon'`), /judgments_label_check/);
  await assert.rejects(label(`labelled_by = 'Maud'`), /judgments_label_check/);
  await assert.rejects(label(`label = 'expired'`), /judgments_label_check/);
  await assert.rejects(label(`labelled_at = NULL`), /judgments_label_check/);
  // NULL-safe: a label with no labelled_by, and a labelled_by and labelled_at with no label, are refused too.
  await assert.rejects(label(`labelled_by = NULL`), /judgments_label_check/);
  await assert.rejects(label(`label = NULL`), /judgments_label_check/);
  await assert.rejects(row(t, `pass, label`, `'redolence', 'accepted'`), /judgments_label_check/);
  await assert.rejects(row(t, `pass, label, labelled_at`, `'redolence', 'accepted', NOW()`), /judgments_label_check/);
  await assert.rejects(row(t, `pass, labelled_by, labelled_at`, `'redolence', 'self:tend', NOW()`), /judgments_label_check/);
  // A label stands unchanged through all the refused tries.
  assert.deepEqual((await t.db.query(`SELECT label, labelled_by FROM judgments WHERE id = $1`, [id])).rows,
    [{ label: "rejected", labelled_by: "http:dashboard" }]);
  // A label taken back whole is no label.
  await label(`label = NULL, labelled_by = NULL, labelled_at = NULL`);
  assert.deepEqual((await t.db.query(`SELECT label, labelled_by, labelled_at FROM judgments WHERE id = $1`, [id])).rows,
    [{ label: null, labelled_by: null, labelled_at: null }]);
}));

// ---------------------------------------------------------------------------
// entity_aliases and person_entity_id
// ---------------------------------------------------------------------------

async function entity(t: TestDb, name: string, type = "person"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).rows[0].id;
}

const alias = (t: TestDb, name: string, id: number, by = "self") =>
  t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, $3)`, [name, id, by]);

const resolve = async (t: TestDb, p: string) =>
  (await t.db.query<{ id: number | null }>(`SELECT person_entity_id($1) AS id`, [p])).rows[0].id;

test("person_entity_id resolves a name merged away, apart from case and spaces", () => withDb(async (t) => {
  const maud = await entity(t, "Maud");
  const silas = await entity(t, "Silas");
  await alias(t, "Maud Hale", maud);
  await alias(t, "Silas Hale", silas, "http:dashboard");

  assert.equal(await resolve(t, "Maud Hale"), maud);
  assert.equal(await resolve(t, "maud  HALE"), maud, "apart from case and spaces");
  assert.equal(await resolve(t, "Silas Hale"), silas);
  assert.equal(await resolve(t, "Maud Ann"), null, "anything looser stays unresolved");
  // A live entity's own name still resolves, exactly or apart from case and spaces.
  assert.equal(await resolve(t, "Maud"), maud);
  assert.equal(await resolve(t, "maud"), maud);
  assert.equal(await resolve(t, "Nobody Here"), null);

  // A feeling written to the old spelling links through the relational_state trigger.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Maud Hale', 'held', 'strong')`);
  assert.deepEqual((await t.db.query(`SELECT entity_id FROM relational_state`)).rows, [{ entity_id: maud }]);
}));

test("a live entity of the name wins over an alias, which never takes a name", () => withDb(async (t) => {
  const maud = await entity(t, "Maud");
  await alias(t, "Maud Hale", maud);
  const newHale = await entity(t, "maud hale");
  assert.equal(await resolve(t, "Maud Hale"), newHale);
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [newHale]);
  assert.equal(await resolve(t, "Maud Hale"), maud, "the alias answers again once the entity is gone");
}));

test("two survivors for one folded name resolve to neither, never a guess", () => withDb(async (t) => {
  const maud = await entity(t, "Maud");
  const silas = await entity(t, "Silas");
  await alias(t, "Silas Hale", silas);
  await alias(t, "SILAS HALE", maud);
  assert.equal(await resolve(t, "silas hale"), null);
  assert.equal(await resolve(t, "Silas Hale"), silas, "the exact one still resolves");
  assert.equal(await resolve(t, "SILAS HALE"), maud, "and so does the other, exactly");
  await t.db.query(`DELETE FROM entity_aliases WHERE name = 'SILAS HALE'`);
  assert.equal(await resolve(t, "silas hale"), silas);
}));

test("an alias is words, made by a slug, for a survivor that is there, under a name no one else holds", () => withDb(async (t) => {
  const maud = await entity(t, "Maud");
  const silas = await entity(t, "Silas");
  await alias(t, "Maud Hale", maud);
  for (const by of ["self", "self:tend", "http:dashboard", "host:merge-maud-hale-into-maud"]) await alias(t, `Maud of ${by}`, maud, by);

  await assert.rejects(alias(t, " ", maud), /entity_aliases_name_check/);
  await assert.rejects(alias(t, "", maud), /entity_aliases_name_check/);
  await assert.rejects(alias(t, "M.", maud, "Maud said so"), /entity_aliases_made_by_check/);
  await assert.rejects(alias(t, "M.", maud, ""), /entity_aliases_made_by_check/);
  await assert.rejects(alias(t, "M.", 99999), /entity_aliases_entity_fk/);
  await assert.rejects(alias(t, "Maud Hale", silas), /entity_aliases_pkey/);
  assert.ok((await t.db.query<{ made_at: Date | null }>(`SELECT made_at FROM entity_aliases WHERE name = 'Maud Hale'`)).rows[0].made_at,
    "made_at defaults to now");
}));

test("a survivor deleted takes its aliases with it", () => withDb(async (t) => {
  const maud = await entity(t, "Maud");
  const silas = await entity(t, "Silas");
  await alias(t, "Maud Hale", maud);
  await alias(t, "Silas Hale", silas);
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [silas]);
  assert.deepEqual((await t.db.query(`SELECT name FROM entity_aliases ORDER BY name`)).rows, [{ name: "Maud Hale" }]);
  assert.equal(await resolve(t, "Silas Hale"), null);
}));
