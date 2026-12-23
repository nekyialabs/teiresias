/**
 * The name scanner's allow list in a mind (mind_settings 'name_allow'): the night pass, the dry run, a thread's tagging and the cue's
 * anchors all read it through loadScanThings, so they agree; a change of the list is a change of names to the pass; and the default,
 * no row, is the scanner as it was. Invented names, real words from the common list ("Aware", "Rusty").
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runNamePass } from "../src/daemon/name-pass";
import { dryRunNames, loadScanThings } from "../src/memory/name-links";
import { buildNameScanner } from "../src/memory/name-scan";
import { dbOf } from "../src/db";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { populateThreadEntities } from "../src/shared/thread-entities";
import { walkNames } from "../src/tools/graph/names";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { resetToolSurfaceForTests(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

async function allow(value: unknown | null): Promise<void> {
  if (value === null) await t.db.query(`DELETE FROM mind_settings WHERE key = 'name_allow'`);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('name_allow', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(value)]);
}

let aware = 0; let rusty = 0; let orrin = 0; let bramble = 0;
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, name_pass_cursor, name_pass_run, observations, observation_versions, entities, entity_aliases, mind_self, journals, events,
             event_participants, lessons, predictions, inner_entries, threads, thread_entities, tensions, removals, night_log
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names', 'name_allow');
  `);
  const e = async (name: string, type = "concept"): Promise<number> => Number((await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id);
  aware = await e("Aware");
  rusty = await e("Rusty", "self");
  orrin = await e("Orrin", "person");
  bramble = await e("bramble-clock");
  await q(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [rusty]);
  const journals = [
    "Aware came to the door. Rusty let her in.",
    "She felt aware of the draught, and Orrin laughed.",
    "the bramble-clock fired at noon",
  ];
  for (const [i, text] of journals.entries()) await q(`INSERT INTO journals (entry_date, content) VALUES ($1, $2)`, [`2026-11-0${i + 1}`, text]);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb), ('link_names', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
});

const links = async (): Promise<string[]> => (await q<{ mem_id: string; name: string }>(
  `SELECT me.mem_id, e.name FROM memory_entities me JOIN entities e ON e.id = me.entity_id ORDER BY me.mem_table, me.mem_id::int, e.name`)).map((r) => `${r.mem_id}:${r.name}`);

test("no row: the scanner is as it was (a common name is skipped), apart from the hyphenated name that is a name", async () => {
  const loaded = await loadScanThings(dbOf(t.env));
  assert.deepEqual(loaded.allow, []);
  await runNamePass(t.env, new Date("2026-11-10T23:00:00Z"));
  assert.deepEqual(await links(), ["2:Orrin", "3:bramble-clock"]);
});

test("the night pass links an allowed name by its case rule, and the mind's own self stays skipped even when allowed", async () => {
  await allow([{ name: "Aware", case: "capital" }, { name: "Rusty", case: "any" }]);
  const loaded = await loadScanThings(dbOf(t.env));
  assert.deepEqual(loaded.allow, [{ name: "Aware", case: "capital" }, { name: "Rusty", case: "any" }]);
  await runNamePass(t.env, new Date("2026-11-10T23:00:00Z"));
  // Journal 1 has "Aware" (a capital); journal 2 has "aware" (not linked). Rusty is the self: skipped though allowed.
  assert.deepEqual(await links(), ["1:Aware", "2:Orrin", "3:bramble-clock"]);
});

test("rule any links the lower-case word too", async () => {
  await allow(["Aware"]);
  await runNamePass(t.env, new Date("2026-11-10T23:00:00Z"));
  assert.deepEqual(await links(), ["1:Aware", "2:Aware", "2:Orrin", "3:bramble-clock"]);
});

test("a junk value is no list: nothing is lifted, and nothing breaks", async () => {
  for (const junk of ["Aware", { name: "Aware" }, 7, [null, 3, { case: "any" }]]) {
    await allow(junk);
    assert.deepEqual((await loadScanThings(dbOf(t.env))).allow, [], JSON.stringify(junk));
  }
});

test("a change of the list is a change of names: the fingerprint moves, and the pass reads older rows again for it", async () => {
  await runNamePass(t.env, new Date("2026-11-10T23:00:00Z"));
  const h0 = (await q<{ names_hash: string }>(`SELECT names_hash FROM name_pass_run WHERE id = 1`))[0].names_hash;
  await allow([{ name: "Aware", case: "capital" }]);
  const r = await runNamePass(t.env, new Date("2026-11-10T23:30:00Z"));
  const h1 = (await q<{ names_hash: string }>(`SELECT names_hash FROM name_pass_run WHERE id = 1`))[0].names_hash;
  assert.notEqual(h1, h0);
  assert.equal(r.namesChanged, true);
  assert.deepEqual(await links(), ["1:Aware", "2:Orrin", "3:bramble-clock"], "the older journal was read again with the new list");
});

test("the dry run shows an allowed name as kept, with its rule and its rows, and the skipped ones with their reasons as before", async () => {
  await allow([{ name: "Aware", case: "capital" }]);
  const run = await dryRunNames(dbOf(t.env));
  assert.deepEqual(run.allowed, [{ name: "Aware", rule: "capital", rows: 1 }]);
  assert.ok(!run.skipped.some((s) => s.name === "Aware"));
  const out = await walkNames(t.env, {});
  assert.match(out, /Names you allowed, kept although they are common English words:/);
  assert.match(out, /· Aware \(only with a capital\): in 1 rows/);
  assert.match(out, /· Rusty \(a common English word\): in 1 rows/);
  await allow(null);
  const none = await dryRunNames(dbOf(t.env));
  assert.deepEqual(none.allowed, []);
  assert.ok(none.skipped.some((s) => s.name === "Aware" && s.reason === "common"));
  assert.doesNotMatch(await walkNames(t.env, {}), /Names you allowed/);
});

test("a thread's tagging and the structure lane's scanner read the same list as the pass", async () => {
  await allow([{ name: "Aware", case: "capital" }]);
  const tag = async (id: string, content: string): Promise<string[]> => {
    await q(`INSERT INTO threads (id, thread_type, content) VALUES ($1, 'intention', $2)`, [id, content]);
    await populateThreadEntities(t.env, id, content, null);
    return (await q<{ name: string }>(`SELECT e.name FROM thread_entities te JOIN entities e ON e.id = te.entity_id WHERE te.thread_id = $1 ORDER BY e.name`, [id])).map((r) => r.name);
  };
  assert.deepEqual(await tag("a", "ask Aware about the bramble-clock"), ["Aware", "bramble-clock"]);
  assert.deepEqual(await tag("b", "stay aware of the bramble-clock"), ["bramble-clock"]);
  // The cue's anchors build their scanner from the same load.
  const { things, allow: list } = await loadScanThings(dbOf(t.env));
  const sc = buildNameScanner(things, { allow: list });
  assert.deepEqual(sc.scan("Aware, aware, Orrin").things.map((h) => [h.id, h.count]), [[aware, 1], [orrin, 1]]);
  void bramble;
});
