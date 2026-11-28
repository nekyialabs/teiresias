// Every down file (migrations/postgres/down) against the real schema: run newest first, each twice (migrations/README.md asks that a
// down file be safe to run twice), they take the database back to the baseline; the runner then applies every file again and the
// schema is what it was. The runner never reads these files; they are for a person rolling a deploy back by hand.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

import { migrate, pgliteExecutor, readMigrationFiles } from "../src/db/migrate";

const FILES = readMigrationFiles();

/** The shape of the schema, one line a thing: columns with their defaults, indexes, constraints, functions, triggers, views, and what the runner recorded. */
const SHAPE = `
  SELECT 'column ' || table_name || '.' || column_name || ' ' || data_type || ' default ' || coalesce(column_default, '-') || ' null ' || is_nullable AS line
    FROM information_schema.columns WHERE table_schema = current_schema()
  UNION ALL SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = current_schema()
  UNION ALL SELECT 'constraint ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
  UNION ALL SELECT 'function ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p
    WHERE p.pronamespace = current_schema()::regnamespace AND p.prokind = 'f' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT 'trigger ' || tgrelid::regclass::text || ' ' || tgname FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'view ' || viewname || ' ' || md5(definition) FROM pg_views WHERE schemaname = current_schema()
  UNION ALL SELECT 'migration ' || version FROM schema_migrations
  ORDER BY 1`;

async function shapeOf(db: PGlite): Promise<string[]> {
  return (await db.query<{ line: string }>(SHAPE)).rows.map((r) => r.line);
}

async function fresh(count: number): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { vector } });
  await migrate(pgliteExecutor(db), FILES.slice(0, count));
  return db;
}

const difference = (a: string[], b: string[]): { extra: string[]; missing: string[] } => ({ extra: a.filter((x) => !b.includes(x)), missing: b.filter((x) => !a.includes(x)) });

test("every down file, newest first and each run twice, takes the schema back to the baseline; every file then applies again", { timeout: 300_000 }, async () => {
  const db = await fresh(FILES.length);
  const baseline = await fresh(1);
  try {
    const whole = await shapeOf(db);
    for (const file of [...FILES].slice(1).reverse()) {
      const down = readFileSync(`migrations/postgres/down/${file.version}.down.sql`, "utf8");
      await db.exec(down);
      await assert.doesNotReject(db.exec(down), `${file.version}.down.sql is safe to run twice`);
    }
    const { extra, missing } = difference(await shapeOf(db), await shapeOf(baseline));
    // 0022's down file does not put back the baseline's default for threads.source, which named one mind (it says why); that is the one difference.
    assert.deepEqual(extra, ["column threads.source text default - null YES"]);
    assert.deepEqual(missing, ["column threads.source text default 'simon'::text null YES"]);
    await migrate(pgliteExecutor(db), FILES);
    assert.deepEqual(difference(await shapeOf(db), whole), { extra: [], missing: [] }, "every file applies again, to the same schema");
  } finally {
    await db.close();
    await baseline.close();
  }
});
