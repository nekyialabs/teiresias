import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

import {
  MigrationError,
  NO_TRANSACTION_MARKER,
  migrate,
  migrationFile,
  pgliteExecutor,
  readMigrationFiles,
  splitStatements,
} from "../src/db/migrate";

async function withDb<T>(fn: (db: PGlite) => Promise<T>): Promise<T> {
  const db = await PGlite.create({ extensions: { vector } });
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

const file = (name: string, sql: string) => migrationFile(name, sql);
const recorded = async (db: PGlite) =>
  (await db.query<{ version: string; checksum: string }>(`SELECT version, checksum FROM schema_migrations ORDER BY version`)).rows;
const exists = async (db: PGlite, table: string) =>
  (await db.query<{ t: string | null }>(`SELECT to_regclass($1)::text AS t`, [table])).rows[0].t !== null;

test("applies the files in version order, records each, and a second run does nothing", async () => {
  await withDb(async (db) => {
    const files = [
      file("0002_second.sql", "CREATE TABLE second (a int REFERENCES first(a));"),
      file("0001_first.sql", "CREATE TABLE first (a int PRIMARY KEY);"),
    ];
    const log: string[] = [];
    const first = await migrate(pgliteExecutor(db), files, { log: (l) => log.push(l) });
    assert.deepEqual(first.applied, ["0001_first.sql", "0002_second.sql"]);
    assert.deepEqual(log, ["applied 0001_first.sql", "applied 0002_second.sql"]);
    const rows = await recorded(db);
    assert.deepEqual(rows.map((r) => r.version), ["0001", "0002"]);
    assert.equal(rows[0].checksum, files[1].checksum);
    assert.match(rows[0].checksum, /^[0-9a-f]{64}$/);

    const again = await migrate(pgliteExecutor(db), files);
    assert.deepEqual(again.applied, []);
    assert.deepEqual(again.alreadyApplied, ["0001_first.sql", "0002_second.sql"]);

    // A later file is the only one a later run applies.
    const more = await migrate(pgliteExecutor(db), [...files, file("0003_third.sql", "CREATE TABLE third (a int);")]);
    assert.deepEqual(more.applied, ["0003_third.sql"]);
    assert.equal((await recorded(db)).length, 3);
  });
});

test("schema_migrations has the columns the plan names", async () => {
  await withDb(async (db) => {
    await migrate(pgliteExecutor(db), [file("0001_x.sql", "SELECT 1;")]);
    const cols = await db.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'schema_migrations' ORDER BY ordinal_position`,
    );
    assert.deepEqual(cols.rows.map((c) => [c.column_name, c.data_type]), [
      ["version", "text"],
      ["applied_at", "timestamp with time zone"],
      ["checksum", "text"],
    ]);
    const pk = await db.query<{ attname: string }>(
      `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
        WHERE i.indrelid = 'schema_migrations'::regclass AND i.indisprimary`,
    );
    assert.deepEqual(pk.rows.map((r) => r.attname), ["version"]);
  });
});

test("an applied file that has changed on disk is refused, and nothing after it runs", async () => {
  await withDb(async (db) => {
    await migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);")]);
    await assert.rejects(
      migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int, y int);"), file("0002_b.sql", "CREATE TABLE b (x int);")]),
      (e: unknown) => e instanceof MigrationError && /0001_a\.sql has changed since it was applied/.test(e.message),
    );
    assert.equal(await exists(db, "b"), false, "the new file did not run");
  });
});

test("a database with a version this checkout has no file for is refused", async () => {
  await withDb(async (db) => {
    await migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);"), file("0002_b.sql", "CREATE TABLE b (x int);")]);
    await assert.rejects(
      migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);")]),
      (e: unknown) => e instanceof MigrationError && /migration 0002 applied/.test(e.message),
    );
  });
});

test("line endings do not change a checksum: a Windows checkout and a Linux one agree", () => {
  const lf = file("0001_a.sql", "CREATE TABLE a (x int);\nCREATE TABLE b (x int);\n");
  const crlf = file("0001_a.sql", "CREATE TABLE a (x int);\r\nCREATE TABLE b (x int);\r\n");
  assert.equal(lf.checksum, crlf.checksum);
  assert.equal(crlf.sql, lf.sql);
});

test("each file is its own transaction: one that fails is rolled back whole and not recorded, those before it stay", async () => {
  await withDb(async (db) => {
    const good = file("0001_good.sql", "CREATE TABLE good (x int);");
    const bad = file("0002_bad.sql", "CREATE TABLE half (x int);\nINSERT INTO half VALUES (1);\nSELECT 1/0;");
    await assert.rejects(
      migrate(pgliteExecutor(db), [good, bad, file("0003_after.sql", "CREATE TABLE after (x int);")]),
      (e: unknown) => e instanceof MigrationError && /0002_bad\.sql failed and was rolled back/.test(e.message) && /division by zero/.test(e.message)
        && JSON.stringify(e.applied) === JSON.stringify(["0001_good.sql"]),
    );
    assert.equal(await exists(db, "good"), true);
    assert.equal(await exists(db, "half"), false, "nothing of the failed file is left");
    assert.equal(await exists(db, "after"), false, "nothing after it ran");
    assert.deepEqual((await recorded(db)).map((r) => r.version), ["0001"]);

    // Fixed, the same version applies on the next run, and the connection is usable.
    const fixed = file("0002_bad.sql", "CREATE TABLE half (x int);");
    const next = await migrate(pgliteExecutor(db), [good, fixed]);
    assert.deepEqual(next.applied, ["0002_bad.sql"]);
  });
});

test("the runner holds an advisory lock while it works and lets it go after, success or failure", async () => {
  await withDb(async (db) => {
    const held = `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`;
    // A file can see the lock: it raises when none is held.
    const sees = file("0001_sees_lock.sql", `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) THEN
        RAISE EXCEPTION 'no advisory lock held';
      END IF;
    END $$;`);
    await migrate(pgliteExecutor(db), [sees]);
    assert.equal((await db.query<{ n: number }>(held)).rows[0].n, 0, "released after success");

    await assert.rejects(migrate(pgliteExecutor(db), [sees, file("0002_bad.sql", "SELECT 1/0;")]));
    assert.equal((await db.query<{ n: number }>(held)).rows[0].n, 0, "released after failure");
  });
});

test("a file whose first line is the marker runs outside a transaction (CREATE INDEX CONCURRENTLY works) and is recorded", async () => {
  await withDb(async (db) => {
    const create = file("0001_t.sql", "CREATE TABLE t (a int, b int);");
    // The same statement inside a transaction is refused by Postgres, which is why the marker exists.
    await assert.rejects(
      migrate(pgliteExecutor(db), [create, file("0002_plain.sql", "CREATE INDEX CONCURRENTLY t_a_plain ON t (a);")]),
      (e: unknown) => e instanceof MigrationError && /transaction block/.test(e.message),
    );

    const concurrent = file(
      "0002_concurrent.sql",
      `${NO_TRANSACTION_MARKER}\n-- builds without blocking writes\nCREATE INDEX CONCURRENTLY IF NOT EXISTS t_a ON t (a);\nCREATE INDEX CONCURRENTLY IF NOT EXISTS t_b ON t (b);\n`,
    );
    assert.equal(concurrent.noTransaction, true);
    const r = await migrate(pgliteExecutor(db), [create, concurrent]);
    assert.deepEqual(r.applied, ["0002_concurrent.sql"]);
    assert.deepEqual((await recorded(db)).map((x) => x.version), ["0001", "0002"]);
    const idx = await db.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = 't' ORDER BY 1`);
    assert.deepEqual(idx.rows.map((x) => x.indexname), ["t_a", "t_b"]);
  });
});

test("a no-transaction file that fails is not recorded, and a rerun after dropping its INVALID index succeeds", async () => {
  await withDb(async (db) => {
    const create = file("0001_t.sql", "CREATE TABLE t (a int);\nINSERT INTO t VALUES (1), (1);");
    const unique = file("0002_unique.sql", `${NO_TRANSACTION_MARKER}\nCREATE UNIQUE INDEX CONCURRENTLY t_a_key ON t (a);\n`);
    await assert.rejects(
      migrate(pgliteExecutor(db), [create, unique]),
      (e: unknown) => e instanceof MigrationError && /0002_unique\.sql failed/.test(e.message) && /not recorded/.test(e.message),
    );
    assert.deepEqual((await recorded(db)).map((x) => x.version), ["0001"]);
    const invalid = await db.query<{ n: string }>(`SELECT c.relname AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid`);
    assert.deepEqual(invalid.rows.map((x) => x.n), ["t_a_key"], "a failed concurrent build leaves an INVALID index");

    await db.exec(`DROP INDEX t_a_key; DELETE FROM t WHERE ctid IN (SELECT ctid FROM t LIMIT 1)`);
    const r = await migrate(pgliteExecutor(db), [create, unique]);
    assert.deepEqual(r.applied, ["0002_unique.sql"]);
  });
});

test("an INVALID index left after a no-transaction file is refused even when every statement succeeded", async () => {
  await withDb(async (db) => {
    // Every statement succeeds, but the file leaves an index marked invalid, as an interrupted concurrent build does.
    const sneaky = file(
      "0002_sneaky.sql",
      `${NO_TRANSACTION_MARKER}\nCREATE INDEX IF NOT EXISTS t_a ON t (a);\nUPDATE pg_index SET indisvalid = false WHERE indexrelid = 't_a'::regclass;\n`,
    );
    await assert.rejects(
      migrate(pgliteExecutor(db), [file("0001_t.sql", "CREATE TABLE t (a int);"), sneaky]),
      (e: unknown) => e instanceof MigrationError && /left INVALID index\(es\): t_a/.test(e.message) && /not recorded/.test(e.message),
    );
    assert.deepEqual((await recorded(db)).map((x) => x.version), ["0001"]);
  });
});

test("no file may control a transaction: BEGIN, START TRANSACTION, COMMIT (AND CHAIN), END, ROLLBACK, ABORT, SAVEPOINT, RELEASE are refused, marked or not", () => {
  const statements = [
    "BEGIN;", "begin transaction;", "START TRANSACTION;", "START TRANSACTION ISOLATION LEVEL SERIALIZABLE;",
    "COMMIT;", "COMMIT AND CHAIN;", "COMMIT PREPARED 'x';", "END;", "end work;", "ROLLBACK;", "ROLLBACK TO SAVEPOINT s;",
    "ABORT;", "SAVEPOINT s;", "RELEASE SAVEPOINT s;", "RELEASE s;",
    "/* leading comment */ ABORT;", "-- a comment\nCOMMIT;",
  ];
  for (const stmt of statements) {
    assert.throws(() => file("0001_x.sql", `CREATE TABLE a (x int);\n${stmt}\n`), (e: unknown) => e instanceof MigrationError && /no migration may control a transaction/.test(e.message), stmt);
    assert.throws(() => file("0001_x.sql", `${NO_TRANSACTION_MARKER}\nCREATE TABLE a (x int);\n${stmt}\n`), (e: unknown) => e instanceof MigrationError && /must not open or end one/.test(e.message), `marked: ${stmt}`);
  }
  // Words inside other statements are not control: a comment, a string, a function body, a CASE.
  assert.doesNotThrow(() => file("0001_x.sql", "-- COMMIT; the runner does this\nCREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$\nBEGIN\n  RETURN 1;\nEND;\n$$;\n"));
  assert.doesNotThrow(() => file("0001_x.sql", "INSERT INTO t VALUES ('COMMIT; ABORT;'), (CASE WHEN true THEN 1 END);\nDO $$ BEGIN PERFORM 1; END $$;"));
  // Marked no-transaction, the file still owns its other statements.
  assert.doesNotThrow(() => file("0001_x.sql", `${NO_TRANSACTION_MARKER}\nVACUUM;\n`));
});

test("an ABORT in a file is refused when read, so a half-applied file can never be recorded", async () => {
  assert.throws(() => file("0002_abort.sql", "CREATE TABLE aborted (x int);\nABORT;\n"), MigrationError);
  await withDb(async (db) => {
    // The runner never sees the file: the table is not made and nothing is recorded.
    await migrate(pgliteExecutor(db), [file("0001_ok.sql", "CREATE TABLE ok (x int);")]);
    assert.equal(await exists(db, "aborted"), false);
    assert.deepEqual((await recorded(db)).map((r) => r.version), ["0001"]);
  });
});

test("a no-transaction file that opens a transaction is refused when read, so the connection is never left inside one", () => {
  assert.throws(() => file("0002_notx_open.sql", `${NO_TRANSACTION_MARKER}\nBEGIN;\nCREATE TABLE opened (x int);\n`), MigrationError);
});

test("versions are numbers: 0001 and 00001 are one version, whatever the zeros", async () => {
  assert.equal(file("00001_a.sql", "SELECT 1;").version, "0001");
  assert.equal(file("0001_a.sql", "SELECT 1;").version, "0001");
  assert.equal(file("0010_a.sql", "SELECT 1;").version, "0010");
  assert.equal(file("00010_a.sql", "SELECT 1;").version, "0010");
  assert.equal(file("10000_a.sql", "SELECT 1;").version, "10000");
  await withDb(async (db) => {
    await assert.rejects(
      migrate(pgliteExecutor(db), [file("0001_a.sql", "SELECT 1;"), file("00001_b.sql", "SELECT 2;")]),
      (e: unknown) => e instanceof MigrationError && /share version 0001/.test(e.message),
    );
    assert.equal(await exists(db, "schema_migrations"), false, "refused before the database was touched");
  });
  const dir = mkdtempSync(join(tmpdir(), "migrate-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "SELECT 1;");
    writeFileSync(join(dir, "00001_b.sql"), "SELECT 2;");
    assert.throws(() => readMigrationFiles(dir), /share version 0001/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file not yet applied that sorts before the newest applied one is refused (out of order)", async () => {
  await withDb(async (db) => {
    await migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);"), file("0003_c.sql", "CREATE TABLE c (x int);")]);
    await assert.rejects(
      migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);"), file("0002_b.sql", "CREATE TABLE b (x int);"), file("0003_c.sql", "CREATE TABLE c (x int);")]),
      (e: unknown) => e instanceof MigrationError && /0002_b\.sql has not been applied, but version 0003 has/.test(e.message),
    );
    assert.equal(await exists(db, "b"), false);
    // After the newest, it goes in.
    const r = await migrate(pgliteExecutor(db), [file("0001_a.sql", "CREATE TABLE a (x int);"), file("0003_c.sql", "CREATE TABLE c (x int);"), file("0004_d.sql", "CREATE TABLE d (x int);")]);
    assert.deepEqual(r.applied, ["0004_d.sql"]);
  });
});

test("an empty set of files is refused before the database is touched", async () => {
  await withDb(async (db) => {
    await assert.rejects(migrate(pgliteExecutor(db), []), (e: unknown) => e instanceof MigrationError && /no migration files/.test(e.message));
    assert.equal(await exists(db, "schema_migrations"), false);
  });
  const dir = mkdtempSync(join(tmpdir(), "migrate-"));
  try {
    assert.deepEqual(readMigrationFiles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the lock is asked for until it is free, and refused with a clear message when it never is", async () => {
  await withDb(async (db) => {
    const real = pgliteExecutor(db);
    let refusals = 2;
    const busy = {
      exec: real.exec,
      async query<T>(sql: string, params?: unknown[]) {
        if (sql.includes("pg_try_advisory_lock") && refusals > 0) {
          refusals--;
          return [{ ok: false }] as unknown as T[];
        }
        return real.query<T>(sql, params);
      },
    };
    const r = await migrate(busy, [file("0001_a.sql", "CREATE TABLE a (x int);")], { lockPollMs: 5 });
    assert.deepEqual(r.applied, ["0001_a.sql"]);
    assert.equal(refusals, 0, "it asked three times");

    const stuck = { exec: real.exec, query: async <T>(sql: string, params?: unknown[]) => (sql.includes("pg_try_advisory_lock") ? ([{ ok: false }] as unknown as T[]) : real.query<T>(sql, params)) };
    await assert.rejects(
      migrate(stuck, [file("0001_a.sql", "CREATE TABLE a (x int);"), file("0002_b.sql", "CREATE TABLE b (x int);")], { lockTimeoutMs: 30, lockPollMs: 5 }),
      (e: unknown) => e instanceof MigrationError && /another process has held the migration lock/.test(e.message),
    );
    assert.equal(await exists(db, "b"), false);
  });
});

test("splitStatements keeps a BEGIN ATOMIC function body whole, CASE ... END inside it too", () => {
  const sql = [
    "CREATE FUNCTION f(x int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT CASE WHEN x > 0 THEN 1 ELSE 0 END; SELECT 2; END;",
    "SELECT 1;",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^CREATE FUNCTION f.*END$/s);
  assert.equal(parts[1], "SELECT 1");
  // The runner takes such a file as a normal file: its END is inside the function, not a transaction end.
  assert.doesNotThrow(() => file("0001_x.sql", sql));
});

test("file names are NNNN_what.sql, and two files may not share a version", () => {
  for (const bad of ["001_short.sql", "0001.sql", "0001_Upper.sql", "0005a_letters.sql", "0001-dash.sql", "0001_x.txt"]) {
    assert.throws(() => file(bad, "SELECT 1;"), MigrationError, bad);
  }
  assert.doesNotThrow(() => file("0001_ok_name2.sql", "SELECT 1;"));
  assert.doesNotThrow(() => file("10000_five_digits.sql", "SELECT 1;"));

  const dir = mkdtempSync(join(tmpdir(), "migrate-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "SELECT 1;");
    writeFileSync(join(dir, "0001_b.sql"), "SELECT 2;");
    assert.throws(() => readMigrationFiles(dir), /share version 0001/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readMigrationFiles reads top-level *.sql only, so down/ is never applied, and orders by version", () => {
  const dir = mkdtempSync(join(tmpdir(), "migrate-"));
  try {
    mkdirSync(join(dir, "down"));
    writeFileSync(join(dir, "down", "0002.down.sql"), "DROP TABLE b;");
    writeFileSync(join(dir, "0010_ten.sql"), "SELECT 10;");
    writeFileSync(join(dir, "0002_b.sql"), "SELECT 2;");
    writeFileSync(join(dir, "0001_a.sql"), "SELECT 1;");
    writeFileSync(join(dir, "README.md"), "not a migration");
    assert.deepEqual(readMigrationFiles(dir).map((f) => f.name), ["0001_a.sql", "0002_b.sql", "0010_ten.sql"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("splitStatements keeps quotes, dollar quoting and comments whole", () => {
  const sql = [
    "-- a comment; with a semicolon",
    "CREATE TABLE a (x text DEFAULT 'it''s; fine');",
    "/* block; comment */ CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;",
    'CREATE TABLE "we;ird" (x int);',
    "CREATE FUNCTION g() RETURNS text LANGUAGE sql AS $body$ SELECT '$$;'; $body$;",
    "SELECT 1",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 5);
  assert.match(parts[0], /DEFAULT 'it''s; fine'/);
  assert.match(parts[1], /\$\$ SELECT 1; \$\$/);
  assert.match(parts[2], /"we;ird"/);
  assert.match(parts[3], /\$body\$ SELECT '\$\$;'; \$body\$/);
  assert.equal(parts[4], "SELECT 1");
  assert.equal(splitStatements("-- only a comment\n").length, 0);
});

test("a long comment header before the first statement is read in a moment, not in seconds (the server reads the files while it serves)", () => {
  // The comments-only test in splitStatements once backtracked exponentially on a header of long comment lines, so reading the
  // migrations blocked the server's event loop for seconds: its idle connections were reset when it woke (making a mind through
  // the admin route failed that way). A header like the ones the migrations carry, and a longer one, must be quick.
  const header = (lines: number, width: number): string => Array.from({ length: lines }, (_, i) => `-- line ${i} ${"words and more words ".repeat(Math.ceil(width / 21)).slice(0, width)}`).join("\n");
  for (const [lines, width] of [[24, 120], [60, 200], [200, 100]] as const) {
    const sql = `${header(lines, width)}\n\nCREATE TABLE t (id integer);\n`;
    const began = performance.now();
    const parts = splitStatements(sql);
    const took = performance.now() - began;
    assert.equal(parts.length, 1);
    assert.match(parts[0], /CREATE TABLE t/);
    assert.ok(took < 200, `${lines} lines of ${width} took ${Math.round(took)} ms`);
  }
  // Comments only, with and without a last newline, are still no statement; a comment then a statement without a semicolon is one.
  assert.deepEqual([splitStatements(header(30, 100)).length, splitStatements(`${header(30, 100)}\n`).length, splitStatements(`${header(3, 10)}\nSELECT 2`).length], [0, 0, 1]);
  // And every migration the repository has is read quickly.
  const began = performance.now();
  readMigrationFiles();
  assert.ok(performance.now() - began < 500, "reading all the migrations is quick");
});
