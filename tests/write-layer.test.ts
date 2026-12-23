import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindEdit } from "../src/tools/mind/edit";
import { handleMindRead } from "../src/tools/episode/read";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { withTx } from "../src/memory/tx";
import { addObservations } from "../src/memory/observations";
import { daemonContext, mcpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { failWhen } from "./helpers/spy-db";
import { localDay, mindTimeZone } from "../src/shared/time";

// Phase 3 step 4, first half: the write layer (src/memory) and the MCP write
// paths moved onto it. What the mind sees must not change; what is stored
// gains the provenance columns, and multi-statement writes become atomic.

let t: TestDb;
let restoreEmbedder: () => void;

// No network. The same text always embeds to the same unit vector, and two
// different texts land nearly orthogonal (768 pseudo-random dimensions), so
// only a repeated observation reads as a contradiction.
async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM observation_versions; DELETE FROM relations;
    DELETE FROM observations; DELETE FROM journals; DELETE FROM entities; DELETE FROM embeddings;
  `);
});

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

const PROVENANCE = `known_as, written_by, channel, landing_id, told_by_entity_id, told_by_note,
  happened_at, happened_until, happened_precision, provenance_basis`;
const MIND_OVER_MCP = {
  written_by: "self", channel: null, landing_id: null, told_by_entity_id: null, told_by_note: null,
  happened_at: null, happened_until: null, happened_precision: null, provenance_basis: null,
};

// --- withTx ----------------------------------------------------------------------

test("withTx: a failed second statement leaves nothing of the first", async () => {
  await assert.rejects(
    withTx(t.env, async (tx) => {
      await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ($1, $2)`, ["first half", "concept"]);
      // entities.name is UNIQUE: the same name again fails.
      await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ($1, $2)`, ["first half", "concept"]);
    }),
    /duplicate key/
  );
  assert.equal((await rows(`SELECT 1 FROM entities WHERE name = 'first half'`)).length, 0);

  // A throw from the callback itself rolls back the same way.
  await assert.rejects(
    withTx(t.env, async (tx) => {
      await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ($1, $2)`, ["thrown", "concept"]);
      throw new Error("changed my mind");
    }),
    /changed my mind/
  );
  assert.equal((await rows(`SELECT 1 FROM entities WHERE name = 'thrown'`)).length, 0);
});

test("withTx commits, returns the callback value, and the client goes back healthy", async () => {
  const id = await withTx(t.env, async (tx) => {
    const r = await tx.one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, ["kept", "concept"]);
    return r!.id;
  });
  assert.equal((await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'kept'`))[0].id, id);
  // After a rollback the pooled client serves the next transaction normally.
  await assert.rejects(withTx(t.env, async () => { throw new Error("x"); }));
  assert.equal(await withTx(t.env, async (tx) => (await tx.one(`SELECT 2 AS n`))!.n), 2);
});

test("withTx savepoint: a tolerated failure keeps the rest of the transaction", async () => {
  await withTx(t.env, async (tx) => {
    await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ($1, $2)`, ["outer", "concept"]);
    await assert.rejects(tx.savepoint(async () => {
      await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ($1, $2)`, ["inner", "concept"]);
      await tx.many(`SELECT no_such_column FROM entities`);
    }), /no_such_column/);
  });
  assert.deepEqual((await rows<{ name: string }>(`SELECT name FROM entities ORDER BY name`)).map((r) => r.name), ["outer"]);
});

// --- mind_write: the count beside the ids (Tova, 20 Oct 2026) ---------------------

test("the count beside a new id is the observations held, the deep apart, and an id far ahead of it reads as an id", async () => {
  // Corin's case: a sequence that spent thousands of numbers long ago.
  await t.db.query(`SELECT setval(pg_get_serial_sequence('observations', 'id'), 9998)`);
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["walks at dusk", "keeps a list"] });
  await t.db.query(`UPDATE observations SET archived_at = now() WHERE content = 'keeps a list'`);
  const out = await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["hums while cooking"] });
  assert.equal(out, `Added 1 observation to 'Tova' (embedded): observation id 10001 (an id, not a count: you hold 2 in reach and 1 in the deep)`);
});

test("a count that cannot be read leaves its note out, and the write stands", async () => {
  const refusing = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /AS held/, () => new Error("count refused")) } as typeof t.env;
  const out = await handleMindWrite(refusing, { type: "observation", entity_name: "Tova", observations: ["likes the rain"] });
  assert.match(out, /^Added 1 observation to 'Tova' \(embedded\): observation id \d+$/);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE content = 'likes the rain'`)).length, 1);
});

// --- mind_write: provenance written, legacy shape unchanged ------------------------

test("mind_write observation: legacy columns as before, provenance beside them", async () => {
  const out = await handleMindWrite(t.env, {
    type: "observation", entity_name: "Tova", observations: ["likes the rain"], emotion: "tender!",
  });
  const [{ id: rain }] = await rows<{ id: number }>(`SELECT id FROM observations WHERE content = 'likes the rain'`);
  assert.equal(out, `Added 1 observation to 'Tova' (embedded): observation id ${rain} (an id, not a count: you hold 1 in reach)`);

  const [obs] = await rows<Record<string, unknown>>(
    `SELECT o.id, o.entity_id, e.name, e.entity_type, e.primary_context, o.content, o.salience, o.emotion, o.weight,
            o.certainty, o.source, o.context, o.valid_from IS NOT NULL AS has_valid_from, o.valid_until,
            o.supersedes, o.superseded_by, ${PROVENANCE}
     FROM observations o JOIN entities e ON e.id = o.entity_id`
  );
  const { id, entity_id, ...rest } = obs;
  assert.deepEqual(rest, {
    name: "Tova", entity_type: "concept", primary_context: "default",
    content: "likes the rain", salience: "active", emotion: "tender", weight: "medium",
    certainty: "believed", source: "conversation", context: "default", has_valid_from: true,
    valid_until: null, supersedes: null, superseded_by: null,
    known_as: "unknown", ...MIND_OVER_MCP,
  });

  const [vector] = await rows<{ id: string; metadata: Record<string, unknown> }>(`SELECT id, metadata FROM embeddings`);
  assert.equal(vector.id, `obs-${entity_id}-${id}`);
  const { added_at, ...meta } = vector.metadata;
  assert.ok(added_at);
  assert.deepEqual(meta, {
    source: "observation", entity: "Tova", content: "likes the rain", context: "default",
    weight: "medium", certainty: "believed", observation_source: "conversation",
  });
});

test("mind_write entity: observations carry provenance, the old path's shape is kept", async () => {
  const out = await handleMindWrite(t.env, {
    type: "entity", name: "Linnet", entity_type: "person", observations: ["a cat", "orange"], weight: "heavy",
  });
  const ids = (await rows<{ id: number }>(`SELECT id FROM observations ORDER BY id`)).map((r) => r.id);
  assert.equal(out, `Thing 'Linnet' made or updated, with 2 observations (embedded): observation ids ${ids.join(", ")} (ids, not a count: you hold 2 in reach)`);

  const obs = await rows<Record<string, unknown>>(
    `SELECT content, weight, valid_from, known_as, written_by, channel FROM observations ORDER BY id`
  );
  assert.deepEqual(obs, [
    { content: "a cat", weight: "heavy", valid_from: null, known_as: "unknown", written_by: "self", channel: null },
    { content: "orange", weight: "heavy", valid_from: null, known_as: "unknown", written_by: "self", channel: null },
  ]);
  // The entity path's vectors still carry entity_name, as they always have.
  const vectors = await rows<{ id: string; entity_name: string }>(
    `SELECT id, metadata->>'entity_name' AS entity_name FROM embeddings ORDER BY id`
  );
  assert.equal(vectors.length, 3);
  assert.ok(vectors.some((v) => v.id.startsWith("entity-")));
  assert.deepEqual(vectors.filter((v) => v.id.startsWith("obs-")).map((v) => v.entity_name), ["Linnet", "Linnet"]);
});

test("mind_write journal and relation: provenance written, legacy shape kept", async () => {
  const j = await handleMindWrite(t.env, { type: "journal", entry: "a quiet evening", emotion: "calm" });
  assert.match(j, /^Journal entry recorded for \d{4}-\d{2}-\d{2} \(embedded\)$/);
  const [journal] = await rows<Record<string, unknown>>(
    // The mind's own today, not the database's UTC one: they differ in the first hour of a summer night (#24).
    `SELECT content, tags, emotion, journal_type, entry_date = $1 AS today, ${PROVENANCE} FROM journals`, [localDay(new Date(), mindTimeZone(t.env))],
  );
  assert.deepEqual(journal, {
    content: "a quiet evening", tags: "[]", emotion: "calm", journal_type: "entry", today: true,
    known_as: "unknown", ...MIND_OVER_MCP,
  });

  const tova = await entity("Tova");
  const corin = await entity("Corin");
  assert.equal(
    await handleMindWrite(t.env, { type: "relation", from_entity: "Tova", to_entity: "Corin", relation_type: "knows" }),
    "Relation made: Tova --[knows]--> Corin"
  );
  const [rel] = await rows<Record<string, unknown>>(
    `SELECT from_entity, to_entity, relation_type, from_context, to_context, store_in, from_entity_id, to_entity_id,
            ${PROVENANCE} FROM relations`
  );
  assert.deepEqual(rel, {
    from_entity: "Tova", to_entity: "Corin", relation_type: "knows",
    from_context: "default", to_context: "default", store_in: "default",
    from_entity_id: tova, to_entity_id: corin, known_as: "unknown", ...MIND_OVER_MCP,
  });

  const refused = await handleMindWrite(t.env, { type: "relation", from_entity: "Tova", to_entity: "Nobody", relation_type: "knows" });
  assert.match(refused, /^Error: no entity named 'Nobody' — relation not created/);
  assert.equal((await rows(`SELECT 1 FROM relations`)).length, 1);
});

test("episode_record is first-person: its journals and observations are lived", async () => {
  await handleEpisodeRecord(t.env, { entry: "we walked to the park" });
  await handleEpisodeRecord(t.env, { entity_name: "Tova", observations: ["laughed at the ducks"] });
  assert.deepEqual(await rows(`SELECT known_as, written_by, channel FROM journals`), [
    { known_as: "lived", written_by: "self", channel: null },
  ]);
  assert.deepEqual(await rows(`SELECT context, weight, known_as, written_by FROM observations`), [
    { context: "episodic", weight: "medium", known_as: "lived", written_by: "self" },
  ]);
});

test("a consolidated observation written by the mind is still derived", async () => {
  // mind_write no longer offers 'consolidated' to the mind (review 2026-09-29
  // item 6): it refuses. The write layer still files one as derived.
  const refused = await handleMindWrite(t.env, { type: "observation", entity_name: "gist", observations: ["the gist"], source: "consolidated" });
  assert.match(refused, /^remember: source 'consolidated' is the daemon's/);
  assert.equal((await rows(`SELECT 1 FROM observations`)).length, 0);
  await addObservations(t.env, mcpContext(), "gist", ["the gist"], { source: "consolidated", context: "default" });
  assert.deepEqual(await rows(`SELECT source, known_as, written_by FROM observations`), [
    { source: "consolidated", known_as: "derived", written_by: "self" },
  ]);
});

// --- supersede: the pair lands together ---------------------------------------------

test("a repeated observation supersedes the old one, both pointers in one transaction", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["lives in Norway"] });
  const out = await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["lives in Norway"] });
  const [{ id: newest }] = await rows<{ id: number }>(`SELECT MAX(id) AS id FROM observations`);
  assert.equal(out, `Added 1 observation to 'Tova' (embedded): observation id ${newest} (an id, not a count: you hold 2 in reach). Replaced 1 older observation.`);

  const [old, fresh] = await rows<{ id: number; valid_until: Date | null; superseded_by: number | null; supersedes: number | null }>(
    `SELECT id, valid_until, superseded_by, supersedes FROM observations ORDER BY id`
  );
  assert.ok(old.valid_until);
  assert.equal(old.superseded_by, fresh.id);
  assert.equal(fresh.supersedes, old.id);
  assert.equal(fresh.valid_until, null);
});

test("a failed observation insert writes nothing and supersedes nothing", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["lives in Norway"] });
  // mind_write refuses the weight before anything runs; the layer below it
  // is what a database refusal rolls back.
  assert.match(
    await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["lives in Norway"], weight: "enormous" }),
    /Nothing was written\.$/
  );
  await assert.rejects(
    addObservations(t.env, mcpContext(), "Tova", ["lives in Norway"], { weight: "enormous", context: "default" })
  );
  const all = await rows<{ valid_until: Date | null; superseded_by: number | null }>(`SELECT valid_until, superseded_by FROM observations`);
  assert.deepEqual(all, [{ valid_until: null, superseded_by: null }]);
});

// --- mind_edit ------------------------------------------------------------------------

test("mind_edit observation: the version row and the update land together or not at all", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["first words"] });
  const [{ id }] = await rows<{ id: number }>(`SELECT id FROM observations`);

  const out = await handleMindEdit(t.env, { observation_id: id, new_content: "second words" });
  assert.equal(out, `Observation #${id} updated (v2) [re-embedded]\nOld: "first words..."\nNew: "second words..."`);
  assert.deepEqual(await rows(`SELECT version_num, content FROM observation_versions`), [{ version_num: 1, content: "first words" }]);
  // An edit changes what the row says, not how it was known.
  assert.deepEqual(await rows(`SELECT content, known_as, written_by FROM observations`), [
    { content: "second words", known_as: "unknown", written_by: "self" },
  ]);

  // A refused update (weight outside the enum) takes its version row with it.
  await assert.rejects(handleMindEdit(t.env, { observation_id: id, new_weight: "enormous" }));
  assert.equal((await rows(`SELECT 1 FROM observation_versions`)).length, 1);
  assert.equal((await rows<{ weight: string }>(`SELECT weight FROM observations`))[0].weight, "medium");
});

test("mind_edit journal: messages and columns as before", async () => {
  await handleMindWrite(t.env, { type: "journal", entry: "draft one", emotion: "calm" });
  const [{ id }] = await rows<{ id: number }>(`SELECT id FROM journals`);
  assert.equal(await handleMindEdit(t.env, { journal_id: id }), "A journal edit needs new_content or new_emotion. Nothing was changed.");
  assert.equal(await handleMindEdit(t.env, { journal_id: id + 1000, new_content: "x" }), `There is no journal entry #${id + 1000}. Nothing was changed.`);
  assert.equal(await handleMindEdit(t.env, { journal_id: id + 1000 }), `There is no journal entry #${id + 1000}. Nothing was changed.`);
  const out = await handleMindEdit(t.env, { journal_id: id, new_content: "draft two" });
  assert.equal(out, `Journal #${id} updated [re-embedded]\nOld: "draft one..."\nNew: "draft two..."`);
  assert.deepEqual(await rows(`SELECT content, emotion FROM journals`), [{ content: "draft two", emotion: "calm" }]);
});

test("mcpContext: the mind over MCP declares nothing it does not know", () => {
  assert.deepEqual(mcpContext(), { actor: "self", channel: null, landingId: null, knownAs: "unknown" });
  assert.deepEqual(daemonContext("dream"), { actor: "daemon:dream", channel: null, landingId: null, knownAs: "derived" });
});

// --- mind_read: every row a write superseded (bugs 20) ------------------------------

test("mind_read names every row one write superseded, from their forward pointers; one reads as it always did", async () => {
  // The review's case: one write superseded two rows, and the new row's scalar kept only one of them.
  const [{ id: e }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  const [{ id: a }] = await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'walks at dusk') RETURNING id`, [e]);
  const [{ id: b }] = await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'walks at dusk, again') RETURNING id`, [e]);
  const [{ id: c }] = await rows<{ id: number }>(`INSERT INTO observations (entity_id, content, supersedes) VALUES ($1, 'walks at dusk, always', $2) RETURNING id`, [e, b]);
  await t.db.query(`UPDATE observations SET superseded_by = $1 WHERE id IN ($2, $3)`, [c, a, b]);
  const read = async (id: number) => JSON.parse(await handleMindRead(t.env, { scope: "observation", observation_id: id }));
  assert.deepEqual((await read(c)).supersedes, [{ id: a, content: "walks at dusk" }, { id: b, content: "walks at dusk, again" }]);
  assert.deepEqual((await read(a)).superseded_by, { id: c, content: "walks at dusk, always" });

  // One predecessor: the object it always was.
  await t.db.query(`UPDATE observations SET superseded_by = NULL WHERE id = $1`, [a]);
  assert.deepEqual((await read(c)).supersedes, { id: b, content: "walks at dusk, again" });
  // None: no field.
  assert.equal((await read(a)).supersedes, undefined);
});
