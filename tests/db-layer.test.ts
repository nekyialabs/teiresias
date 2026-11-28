import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { dbOf, marks, param, tuples } from "../src/db";
import { getPool } from "../src/pool";
import { tenantEnvFor } from "../src/tenant";
import type { Env } from "../src/types";
import { failingDb } from "./helpers/spy-db";
import { startTestDb, type TestDb } from "./helpers/test-db";

// The query layer (src/db.ts): the three verbs, the helpers that number placeholders,
// which database an env means, and what a connection does with a client that failed.

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

test("one is the first row or null, many every row, exec the rows changed", async () => {
  const db = dbOf(t.env);
  assert.equal(await db.one("SELECT 1 AS n WHERE false"), null);
  assert.deepEqual(await db.one("SELECT $1::int AS n", [4]), { n: 4 });
  assert.deepEqual(await db.many("SELECT n FROM generate_series(1, 3) AS n"), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.deepEqual(await db.many("SELECT 1 WHERE false"), []);
  assert.equal(await db.exec("INSERT INTO entities (name, entity_type) VALUES ($1, 'concept'), ($2, 'concept')", ["a", "b"]), 2);
  assert.equal(await db.exec("DELETE FROM entities WHERE name = 'nobody'"), 0);
  assert.equal(await db.exec("DELETE FROM entities WHERE name = ANY($1)", [["a", "b"]]), 2);
});

test("param, marks and tuples number the placeholders where the values are bound", () => {
  const values: unknown[] = ["first"];
  assert.equal(param(values, "second"), "$2");
  assert.equal(param(values, "third"), "$3");
  assert.deepEqual(values, ["first", "second", "third"]);
  assert.equal(marks(3), "$1, $2, $3");
  assert.equal(marks(2, 4), "$4, $5");
  assert.equal(marks(0), "");
  assert.equal(tuples(2, 3), "($1, $2, $3), ($4, $5, $6)");
  assert.equal(tuples(2, 2, 3), "($3, $4), ($5, $6)");
});

test("an env means the database of its connection, or the Db it carries instead", async () => {
  const db = dbOf(t.env);
  assert.equal(dbOf(t.env), db, "the same Db for the same connection");
  const double = failingDb(() => new Error("not this one"));
  assert.equal(dbOf({ ...t.env, DB_OVERRIDE: double } as Env), double);
  assert.equal(dbOf({ DB_OVERRIDE: double }), double, "an env with only a double needs no connection");
  assert.throws(() => dbOf({}), /no database/);
});

test("a tenant's env never inherits the base env's override", () => {
  const base = {
    ...t.env,
    DB_OVERRIDE: failingDb(() => new Error("the base's")),
    TENANT_SLUGS: "LINNET",
    POSTGRES_LINNET: { connectionString: "postgresql://linnet" },
    IMAGES_LINNET: {},
    LINNET_MIND_API_KEY: "linnet-secret",
  } as unknown as Env;
  const linnet = tenantEnvFor("LINNET", base)!;
  assert.equal(linnet.DB_OVERRIDE, undefined);
  assert.equal(linnet.POSTGRES.connectionString, "postgresql://linnet");
});

test("a connection goes back to the pool healthy, and a discarded one is destroyed instead", async () => {
  const db = dbOf(t.env);
  const pool = getPool(t.env.POSTGRES.connectionString);
  await db.one("SELECT 1");
  const total = pool.totalCount;
  assert.ok(total >= 1);
  assert.equal(await db.connection(async (conn) => (await conn.one<{ n: number }>("SELECT 1 AS n"))!.n), 1);
  assert.equal(pool.totalCount, total, "a healthy client goes back to the pool");
  await db.connection(async (conn) => { await conn.one("SELECT 1"); conn.discard(new Error("suspect")); });
  assert.equal(pool.totalCount, total - 1, "a discarded client is destroyed, not handed to the next caller");
});
