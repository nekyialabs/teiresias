/**
 * Links round 1, item 7: an observation moved to another thing (mind_edit move_to). The history it keeps, the vector marked to be made
 * again, the refusals, a name through an alias, an unknown name offered and not made, and what hangs off the observation and the
 * things it leaves and joins.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { resolveTool, resetToolSurfaceForTests, listTools } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { runRetention } from "../src/daemon/retention";
import { moveObservation, parseMoveTarget } from "../src/memory/observation-move";
import { mcpContext } from "../src/memory/context";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
let embedded: string[] = [];

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(vectorOf);
});

/** A vector for a text: one dimension of 768 lit, picked by the text, so different words are not "the same belief" to the supersede check. */
async function vectorOf(_env: Env, text: string): Promise<number[]> {
  embedded.push(text);
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return Array.from({ length: 768 }, (_, i) => (i === h % 768 ? 1 : 0));
}

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

async function switchOn(key: string, on = true): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

beforeEach(async () => {
  console.log = () => {};
  embedded = [];
  await t.db.exec(`
    TRUNCATE memory_entities, memory_links, observations, observation_versions, entities, journals, events, event_participants, relations,
             embeddings, removals, lessons, predictions, entity_aliases, consolidation_groups, orphan_observations, landings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'forgetting');
  `);
  await switchOn("links");
});

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
async function entity(name: string, type = "concept"): Promise<number> {
  return Number((await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id);
}
/** An observation written the way a mind writes one, so it has a vector. */
async function observe(entityName: string, content: string): Promise<number> {
  const before = Number((await q<{ n: number }>(`SELECT COALESCE(MAX(id), 0) AS n FROM observations`))[0].n);
  await call("mind_write", { type: "observation", entity_name: entityName, observations: [content] });
  const id = Number((await q<{ id: number }>(`SELECT MAX(id) AS id FROM observations`))[0].id);
  assert.ok(id > before);
  return id;
}
const obsRow = async (id: number) => (await q<Record<string, unknown>>(`SELECT * FROM observations WHERE id = $1`, [id]))[0];
const vectorsOf = async (id: number) => q<{ id: string; metadata: Record<string, unknown> }>(`SELECT id, metadata FROM embeddings WHERE source_type = 'observation' AND source_id = $1`, [id]);

test("a move by name: the observation joins the right thing, its words stay, and the old thing is kept in its history", async () => {
  const wrong = await entity("Wrong"); const right = await entity("Right");
  const id = await observe("Wrong", "The shed has a blue door.");
  const reply = await call("mind_edit", { observation_id: id, move_to: "Right" });
  assert.match(reply, new RegExp(`^Observation #${id} moved from Wrong to Right\\. Its links, and what it is about, stay with it\\. Its vector is marked to be made again under the new name; the nightly backfill does it\\. Wrong has no live observations now\\.$`));
  const o = await obsRow(id);
  assert.equal(o.entity_id, right);
  assert.equal(o.content, "The shed has a blue door.");
  assert.equal(o.node_id, right, "the routing columns follow the entity");
  assert.equal(o.person_id, null);
  assert.ok(o.touched_at, "the mind's own act is a touch");
  const versions = await q<Record<string, unknown>>(`SELECT * FROM observation_versions WHERE observation_id = $1`, [id]);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version_num, 1);
  assert.equal(versions[0].content, "The shed has a blue door.");
  assert.equal(versions[0].moved_from_entity_id, wrong);
  assert.equal(versions[0].moved_from_name, "Wrong");
  assert.equal(versions[0].moved_by, "self");
  // Moved back, and on: each leaves its row, in order.
  await call("mind_edit", { observation_id: id, move_to: "Wrong" });
  await entity("Third");
  await call("mind_edit", { observation_id: id, move_to: "Third" });
  const trail = await q<{ version_num: number; moved_from_name: string }>(`SELECT version_num, moved_from_name FROM observation_versions WHERE observation_id = $1 ORDER BY version_num`, [id]);
  assert.deepEqual(trail.map((r) => [r.version_num, r.moved_from_name]), [[1, "Wrong"], [2, "Right"], [3, "Wrong"]]);
});

test("reading the observation by id shows where it sat, apart from the edits of its words; a mind with links off is shown the edits only", async () => {
  await entity("Wrong"); await entity("Right");
  const id = await observe("Wrong", "The shed has a blue door.");
  await call("mind_edit", { observation_id: id, new_content: "The shed has a green door." });
  await call("mind_edit", { observation_id: id, move_to: "Right" });
  const read = async () => JSON.parse(await call("episode_recall", { scope: "observation", observation_id: id }));
  const on = await read();
  assert.equal(on.entity.name, "Right");
  assert.deepEqual(on.edit_history.map((v: any) => v.previous_content), ["The shed has a blue door."], "one edit, one earlier wording; the move is not an edit of the words");
  assert.deepEqual(on.moved_from.map((m: any) => [m.from_thing, m.by]), [["Wrong", "self"]]);
  await switchOn("links", false);
  const off = await read();
  assert.deepEqual(off.edit_history.map((v: any) => v.previous_content), ["The shed has a blue door."]);
  assert.equal(off.moved_from, undefined);
});

test("the vector is marked to be made again under the new name, the way a rename does, and the backfill moves it", async () => {
  await entity("Wrong"); const right = await entity("Right");
  const id = await observe("Wrong", "The shed has a blue door.");
  const [was] = await vectorsOf(id);
  assert.match(was.id, new RegExp(`^obs-\\d+-${id}$`));
  await call("mind_edit", { observation_id: id, move_to: "Right" });
  const [marked] = await vectorsOf(id);
  assert.equal(marked.id, was.id, "the old vector stays findable until the new one lands");
  assert.equal(marked.metadata.entity, "Right", "search shows the new name at once");
  assert.equal(marked.metadata.reembed, true);
  embedded = [];
  // The embedder is the test's (setEmbedderForTests), reached the way the daemon reaches it, so the vector is stamped with its model.
  const r = await runEmbeddingBackfill(t.env, { cap: 10 });
  assert.ok(r.embedded >= 1, JSON.stringify(r));
  assert.ok(embedded.includes("Right: The shed has a blue door."), embedded.join(" | "));
  const now = await vectorsOf(id);
  assert.equal(now.length, 1, "one vector, the old id withdrawn");
  assert.equal(now[0].id, `obs-${right}-${id}`);
  assert.equal(now[0].metadata.entity, "Right");
  assert.notEqual(now[0].metadata.reembed, true);
  // Without a vector there is nothing to flag, and the reply says so.
  await t.db.exec(`DELETE FROM embeddings`);
  assert.match(await call("mind_edit", { observation_id: id, move_to: "Wrong" }), /It has no vector yet, so it will be embedded under the new name when it gets one\./);
});

test("a name through an alias, apart from case, an id, #id and an object resolve to the thing", async () => {
  await entity("Wrong"); const right = await entity("Right");
  await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('The Correct One', $1, 'self:alias')`, [right]);
  const a = await observe("Wrong", "One.");
  assert.match(await call("mind_edit", { observation_id: a, move_to: "The Correct One" }), /moved from Wrong to Right \(as 'The Correct One'\)/);
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { observation_id: a, move_to: "right" }), /moved from Wrong to Right \(as 'right'\)/);
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { observation_id: a, move_to: right }), /moved from Wrong to Right\./);
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { observation_id: a, move_to: `#${right}` }), /moved from Wrong to Right\./);
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { observation_id: a, move_to: { id: right } }), /moved from Wrong to Right\./);
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { observation_id: a, move_to: String(right) }), /moved from Wrong to Right\./, "digits that are no thing's name are an id");
  assert.match(await call("mind_edit", { observation_id: a, move_to: 99999 }), /No thing has the id 99999, so nothing was moved\./);
  assert.match(await call("mind_edit", { observation_id: a, move_to: true }), /move_to is a name, an id/);
  assert.match(await call("mind_edit", { observation_id: a, move_to: { name: "X", new: "wizard" } }), /move_to is a name, an id/);
  assert.equal(parseMoveTarget("  "), null);
  assert.equal(parseMoveTarget(0), null);
  assert.equal(parseMoveTarget("{\"name\":\"Right\",\"new\":\"place\"}")?.kind, "name", "a JSON string is read as the object");
  // text_match finds the observation too.
  await call("mind_edit", { observation_id: a, move_to: "Wrong" });
  assert.match(await call("mind_edit", { text_match: "One.", move_to: "Right" }), /moved from Wrong to Right\./);
});

test("an unknown name is offered and nothing is made; with new it is made and the observation joins it", async () => {
  await entity("Wrong");
  const id = await observe("Wrong", "By the shed.");
  const offer = await call("mind_edit", { observation_id: id, move_to: "Garden shed" });
  assert.equal(offer, `'Garden shed' isn't a thing yet. To make it: move_to {name: "Garden shed", new: "<type>"}, with type one of person, place, project, concept, object, ... Nothing was moved.`);
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'Garden shed'`))[0].n), 0, "not made silently");
  assert.equal(Number((await obsRow(id)).entity_id) > 0, true);
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM observation_versions`))[0].n), 0, "no history for a move that did not happen");
  const made = await call("mind_edit", { observation_id: id, move_to: { name: "Garden shed", new: "place" } });
  assert.match(made, /moved from Wrong to Garden shed, made now\./);
  const shed = (await q<{ id: number; entity_type: string }>(`SELECT id, entity_type FROM entities WHERE name = 'Garden shed'`))[0];
  assert.equal(shed.entity_type, "place");
  assert.equal((await obsRow(id)).entity_id, shed.id);
  // `new` on a name that is already a thing is not a second thing.
  await entity("Right");
  await call("mind_edit", { observation_id: id, move_to: { name: "Right", new: "person" } });
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'Right'`))[0].n), 1);
  assert.equal((await q<{ entity_type: string }>(`SELECT entity_type FROM entities WHERE name = 'Right'`))[0].entity_type, "concept");
});

test("refused, with the reason: superseded, archived, a gist, a closed target, the same thing, an observation that is not there, words with it", async () => {
  const wrong = await entity("Wrong"); await entity("Right"); await entity("Closed");
  const id = await observe("Wrong", "One.");
  const old = await observe("Wrong", "Old belief.");
  await t.db.query(`UPDATE observations SET superseded_by = $1, valid_until = NOW() WHERE id = $2`, [id, old]);
  assert.equal(await call("mind_edit", { observation_id: old, move_to: "Right" }),
    `Observation #${old} was replaced by #${id}, so it is history and stays where it was written. Move #${id} if it is the one on the wrong thing.`);
  const resting = await observe("Wrong", "Resting.");
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [resting]);
  assert.match(await call("mind_edit", { observation_id: resting, move_to: "Right" }), /rests in the deep\. Bring it back \(edit \{action: "bring_back"\}\) first/);
  const gist = await observe("Wrong", "A gist of the rest.");
  await t.db.query(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('s', $1, ARRAY[$2]::int[], $3)`, [wrong, id, gist]);
  assert.match(await call("mind_edit", { observation_id: gist, move_to: "Right" }), /is a gist kept beside the memories of Wrong, and a gist stays with the memories it gathers\./);
  await call("graph_shape", { action: "close", entity_name: "Closed", reason: "the story is over" });
  assert.equal(await call("mind_edit", { observation_id: id, move_to: "Closed" }),
    "Closed is closed (the story is over): its story is over, so nothing is moved onto it. Reopen it (shape {action: \"reopen\"}) first, or choose another thing.");
  assert.equal(await call("mind_edit", { observation_id: id, move_to: "Wrong" }), `Observation #${id} is already on Wrong. Nothing changed.`);
  assert.equal(await call("mind_edit", { observation_id: 9999, move_to: "Right" }), "No observation #9999 found, so nothing was moved.");
  assert.match(await call("mind_edit", { observation_id: id, move_to: "Right", new_content: "Changed." }), /move_to stands alone/);
  assert.match(await call("mind_edit", { observation_id: id, move_to: "Right", about_add: ["Right"] }), /move_to stands alone/);
  assert.match(await call("mind_edit", { journal_id: 1, move_to: "Right" }), /move_to moves an observation/);
  assert.match(await call("mind_edit", { move_to: "Right" }), /Must provide observation_id|observation_id/);
  // None of the refusals wrote a thing.
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM observation_versions`))[0].n), 0);
  assert.equal((await obsRow(id)).entity_id, wrong);
});

test("what hangs off it stays: its links and its about rows keep their ids, a group it was a member of is left alone, the archived target comes back, the source may be empty", async () => {
  const wrong = await entity("Wrong"); const right = await entity("Right"); const other = await entity("Other");
  const id = await observe("Wrong", "Moves.");
  const stay = await observe("Wrong", "Stays.");
  // links and about rows of the observation
  await t.db.query(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by) VALUES ('observations', $1, 'observations', $2, 'history', 'confirmed', 'lived', 'self')`, [String(id), String(stay)]);
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, written_by) VALUES ('observations', $1, $2, 'self')`, [String(id), other]);
  await t.db.query(`INSERT INTO orphan_observations (observation_id) VALUES ($1)`, [id]);
  // a group it is a member of (the gist stays on Wrong)
  const gist = await observe("Wrong", "Gist.");
  await t.db.query(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('s', $1, ARRAY[$2, $3]::int[], $4)`, [wrong, id, stay, gist]);
  // the target was archived (by the old husk pass)
  await t.db.query(`UPDATE entities SET salience = 'archive', archived_by = 'daemon:husk' WHERE id = $1`, [right]);
  const links = await q(`SELECT id FROM memory_links ORDER BY id`);
  const abouts = await q(`SELECT id, entity_id FROM memory_entities ORDER BY id`);

  const reply = await call("mind_edit", { observation_id: id, move_to: "Right" });
  assert.match(reply, /moved from Wrong to Right\./);
  assert.doesNotMatch(reply, /has no live observations now/, "Wrong still has others");
  assert.deepEqual(await q(`SELECT id FROM memory_links ORDER BY id`), links);
  assert.deepEqual(await q(`SELECT id, entity_id FROM memory_entities ORDER BY id`), abouts, "about rows of the observation are not about where it sits");
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM orphan_observations WHERE observation_id = $1`, [id]))[0].n), 1);
  assert.deepEqual((await q<{ source_observation_ids: number[]; consolidated_observation_id: number; entity_id: number }>(`SELECT * FROM consolidation_groups`))[0].source_observation_ids, [id, stay]);
  const husk = (await q<{ salience: string; archived_by: string | null }>(`SELECT salience, archived_by FROM entities WHERE id = $1`, [right]))[0];
  assert.deepEqual(husk, { salience: "active", archived_by: null }, "gaining a live observation brings an archived thing back");
  // A hand archive comes back too (audit 6, 27 Nov 2026): a memory moved onto a thing means it is in use.
  await t.db.query(`UPDATE entities SET salience = 'archive', archived_by = NULL WHERE id = $1`, [other]);
  await call("mind_edit", { observation_id: stay, move_to: "Other" });
  assert.equal((await q<{ salience: string }>(`SELECT salience FROM entities WHERE id = $1`, [other]))[0].salience, "active");
  // The last live one leaves: the source is empty and the reply says so; the walk lists it as empty.
  await call("mind_edit", { observation_id: gist, move_to: "Right" }).then((r) => assert.match(r, /is a gist/));
  await t.db.query(`DELETE FROM consolidation_groups`);
  const last = await call("mind_edit", { observation_id: gist, move_to: "Right" });
  assert.match(last, /Wrong has no live observations now\.$/);
  assert.match(await call("graph_look", { mode: "walk", view: "empty" }), /\*\*Wrong\*\*/);
});

test("a move does not fire the startle fast path again", async () => {
  await entity("Wrong"); await entity("Right");
  const id = await observe("Wrong", "Something heavy and bad.");
  await t.db.query(`UPDATE observations SET emotion = 'dread', weight = 'heavy' WHERE id = $1`, [id]);
  const before = Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM startles`))[0].n);
  await call("mind_edit", { observation_id: id, move_to: "Right" });
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM startles`))[0].n), before);
});

test("the move row is never pruned by retention, whatever the edits after it", async () => {
  await entity("Wrong"); await entity("Right");
  const id = await observe("Wrong", "Moves, then is edited a lot.");
  await call("mind_edit", { observation_id: id, move_to: "Right" });
  for (let v = 2; v <= 30; v++) {
    await t.db.query(`INSERT INTO observation_versions (observation_id, version_num, content) VALUES ($1, $2, $3)`, [id, v, `edit ${v}`]);
  }
  await runRetention(t.env);
  const left = await q<{ version_num: number; moved_by: string | null }>(`SELECT version_num, moved_by FROM observation_versions WHERE observation_id = $1 ORDER BY version_num`, [id]);
  assert.equal(left[0].version_num, 1);
  assert.equal(left[0].moved_by, "self", "the oldest row is the move, and it stays");
  assert.equal(left.length, 21, "the newest 20 edits and the move");
});

test("without the links switch move_to is not a parameter and does nothing; with it the schema lists it", async () => {
  await entity("Wrong"); await entity("Right");
  const id = await observe("Wrong", "Stays put.");
  await switchOn("links", false);
  const off = ((await listTools(t.env)).find((x) => x.name === "mind_edit")!.inputSchema as any).properties;
  assert.equal(off.move_to, undefined);
  assert.match(await call("mind_edit", { observation_id: id, move_to: "Right" }), /nothing to change was given|nothing to update|No changes/i);
  assert.equal(Number((await obsRow(id)).entity_id) > 0, true);
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM observation_versions`))[0].n), 0);
  assert.equal((await q<{ name: string }>(`SELECT e.name FROM observations o JOIN entities e ON e.id = o.entity_id WHERE o.id = $1`, [id]))[0].name, "Wrong");
  await switchOn("links");
  const on = ((await listTools(t.env)).find((x) => x.name === "mind_edit")!.inputSchema as any).properties;
  assert.deepEqual(on.move_to.type, ["string", "number", "object"]);
});

test("migration 0012 down refuses while a move is on record, and takes the columns back otherwise", async () => {
  const { readFileSync } = await import("node:fs");
  const down = readFileSync("migrations/postgres/down/0012.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0012_links_round1.sql", "utf8");
  const present = async () => (await q(`SELECT 1 FROM information_schema.columns WHERE table_name = 'observation_versions' AND column_name = 'moved_by'`)).length > 0;
  await entity("Wrong"); await entity("Right");
  const id = await observe("Wrong", "Moves.");
  await call("mind_edit", { observation_id: id, move_to: "Right" });
  await assert.rejects(t.db.exec(down), /refusing to drop/);
  assert.equal(await present(), true);
  await t.db.exec(`UPDATE observation_versions SET moved_from_entity_id = NULL, moved_from_name = NULL, moved_by = NULL`);
  try {
    await t.db.exec(down);
    assert.equal(await present(), false);
    assert.equal((await q(`SELECT 1 FROM pg_indexes WHERE indexname = 'idx_memory_entities_proposed'`)).length, 0);
    await t.db.exec(down); // twice
    await t.db.exec(up);
    assert.equal(await present(), true);
    assert.equal((await q(`SELECT 1 FROM pg_indexes WHERE indexname = 'idx_memory_entities_proposed'`)).length, 1);
  } finally {
    if (!(await present())) await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0012', 'test') ON CONFLICT DO NOTHING`);
  }
});

test("text_match chooses among live observations only, for the move and for about edits", async () => {
  await entity("Wrong"); await entity("Right");
  const live = await observe("Wrong", "The vent on the south side sticks.");
  const newer = await observe("Wrong", "A newer note about that vent, now overtaken.");
  await t.db.query(`UPDATE observations SET superseded_by = $1, valid_until = NOW() WHERE id = $2`, [live, newer]);
  const past = await observe("Wrong", "Another vent note whose time has passed.");
  await t.db.query(`UPDATE observations SET valid_until = NOW() - interval '1 day' WHERE id = $1`, [past]);
  assert.match(await call("mind_edit", { text_match: "vent", move_to: "Right" }), new RegExp(`^Observation #${live} moved from Wrong to Right`));
  assert.equal(Number((await obsRow(newer)).entity_id) === Number((await obsRow(live)).entity_id), false, "the newer superseded one stayed");
  assert.match(await call("mind_edit", { text_match: "vent", move_to: "Wrong" }), new RegExp(`^Observation #${live} moved`), "still the live one");
  assert.match(await call("mind_edit", { text_match: "vent", about_add: ["Right"] }), /observation #\d+: now about Right/);
  assert.equal((await q<{ mem_id: string }>(`SELECT mem_id FROM memory_entities`))[0].mem_id, String(live));
});

test("a move refused at the locked re-check (the observation was archived meanwhile) says so, and a thing it was to make is not left behind", async () => {
  // The test database is one backend, so a second writer cannot be made to wait on a lock; the seam runs the other writer in the gap
  // between the move's checks and its lock, which is exactly where one would get in.
  await entity("Wrong");
  const id = await observe("Wrong", "Moves, but not today.");
  const reply = await moveObservation(t.env, mcpContext(), id, { kind: "name", name: "Garden shed", newType: "place", idFallback: null }, {
    beforeLock: async () => { await t.db.query("UPDATE observations SET archived_at = NOW() WHERE id = $1", [id]); },
  });
  assert.equal(reply, `Observation #${id} changed while it was being moved (edited, replaced, sent to the deep or moved already). Nothing was moved; look at it and try again.`);
  // Moved by another writer in the gap: the same answer.
  const id2 = await observe("Wrong", "Moves too, but elsewhere first.");
  const elsewhere = await entity("Elsewhere");
  const reply2 = await moveObservation(t.env, mcpContext(), id2, { kind: "name", name: "Right", newType: "concept", idFallback: null }, {
    beforeLock: async () => { await t.db.query("UPDATE observations SET entity_id = $1 WHERE id = $2", [elsewhere, id2]); },
  });
  assert.match(reply2, /changed while it was being moved/);
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'Right'`))[0].n), 0, "no stray thing");
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'Garden shed'`))[0].n), 0, "no stray thing");
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM observation_versions`))[0].n), 0);
});

test("a thing made by move_to is made in the move's own transaction: with the move it stands, typed, and the observation is on it", async () => {
  await entity("Wrong");
  const id = await observe("Wrong", "By the shed.");
  assert.match(await call("mind_edit", { observation_id: id, move_to: { name: "Garden shed", new: "place" } }), /moved from Wrong to Garden shed, made now\./);
  const shed = (await q<{ id: number; entity_type: string; primary_context: string }>(`SELECT id, entity_type, primary_context FROM entities WHERE name = 'Garden shed'`))[0];
  assert.equal(shed.entity_type, "place");
  assert.equal(shed.primary_context, "default");
  assert.equal((await obsRow(id)).entity_id, shed.id);
  assert.equal(Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM nodes WHERE name = 'Garden shed'`))[0].n), 1, "the people/nodes mirror follows");
});
