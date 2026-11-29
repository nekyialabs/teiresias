import assert from "node:assert/strict";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { after, before, test } from "node:test";

import { closeAllPools, closePool, getPool, poolCount } from "../src/pool";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorSearch, vectorUpsert } from "../src/vectors";

let t: TestDb;
let env: Env;
let connectionString: string;
let entityId: number;

const vec = (i: number) => Array.from({ length: 768 }, (_, j) => (j === i % 768 ? 1 : 0));

before(async () => {
  t = await startTestDb();
  env = t.env;
  connectionString = env.POSTGRES.connectionString;
  entityId = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`
  )).rows[0].id;
});

after(async () => {
  await t.stop();
});

test("a burst of statements through the query layer and the vector functions shares one bounded pool", async () => {
  // Count every server connection opened during the burst. With a Client per
  // statement this was one per statement (40 here); pooled it is at most max.
  let opened = 0;
  const onConnection = () => { opened++; };
  t.server.addEventListener("connection", onConnection);
  try {
    await closePool(connectionString); // start from an empty pool
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 15; i++) {
      work.push(dbOf(env).one("SELECT $1 AS n", [i]));
      work.push(
        dbOf(env).exec("INSERT INTO observations (entity_id, content) VALUES ($1, $2)", [entityId, `burst ${i}`])
      );
    }
    for (let i = 0; i < 5; i++) {
      work.push(vectorUpsert(dbOf(env), [{ id: `entity-${1000 + i}`, values: vec(i), model: WORKERS_EMBEDDING_MODEL, metadata: { content: `v${i}` } }]));
    }
    const results = await Promise.all(work);
    // vectorSearch runs BEGIN / SET LOCAL / SELECT / COMMIT on one client.
    // PGlite serves every socket connection from ONE backend session, so a
    // transaction there would swallow the other connections' concurrent
    // statements (real Postgres gives each pooled client its own session).
    // So the searches go in their own concurrent burst, after the writes.
    const searches = await Promise.all(
      Array.from({ length: 5 }, (_, i) => vectorSearch(dbOf(env), vec(i), { topK: 3 }))
    );
    assert.equal(results.length + searches.length, 40);
    assert.ok(opened > 0, "the burst opened connections");
    assert.ok(opened <= 5, `opened ${opened} server connections for 40 statements; want <= 5`);
    // One pool for this tenant, shared by the query layer and the vector functions.
    assert.equal(getPool(connectionString), getPool(connectionString));
    assert.equal(poolCount(), 1);
  } finally {
    t.server.removeEventListener("connection", onConnection);
  }
});

test("one, many and exec give what Postgres gives, over the pool", async () => {
  const ins = await dbOf(env).one<{ id: number }>("INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id", ["Corin", "person"]);
  assert.ok(Number(ins!.id) > 0, "RETURNING id gives the id of the row");
  assert.equal(await dbOf(env).exec("INSERT INTO entities (name, entity_type) VALUES ($1, $2)", ["Linnet", "person"]), 1, "exec counts the rows it changed");

  const dup = await dbOf(env).exec("INSERT INTO entities (name, entity_type) VALUES ($1, $2) ON CONFLICT DO NOTHING", ["Corin", "person"]);
  assert.equal(dup, 0, "ON CONFLICT DO NOTHING still ignores");
  assert.equal(await dbOf(env).one("INSERT INTO entities (name, entity_type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id", ["Corin", "person"]), null, "and returns no row");
  assert.deepEqual((await dbOf(env).many<{ name: string }>("SELECT name FROM entities WHERE name IN ('Corin', 'Linnet') ORDER BY id")).map((r) => r.name), ["Corin", "Linnet"], "many gives every row");

  await assert.rejects(dbOf(env).many("SELECT * FROM no_such_table"), /no_such_table/);
  // A failed statement must not poison the pool for the next one.
  const row = await dbOf(env).one<{ name: string }>("SELECT name FROM entities WHERE id = $1", [ins!.id]);
  assert.equal(row?.name, "Corin");
});

test("closeAllPools empties the registry, and the next statement opens a fresh pool", async () => {
  await dbOf(env).one("SELECT 1");
  assert.ok(poolCount() >= 1);
  await closeAllPools();
  assert.equal(poolCount(), 0);
  const again = await dbOf(env).one<{ n: number }>("SELECT 2 AS n");
  assert.equal(again?.n, 2);
  assert.equal(poolCount(), 1);
});
