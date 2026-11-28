// Migration 0003: the landing log and the client on tool_log. What the constraints refuse, what deleting a landing
// does, and that the down file takes it all back and the runner can bring it forward again.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { migrate, pgliteExecutor, readMigrationFiles } from "../src/db/migrate";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

const refused = (sql: string, params: unknown[], constraint: string) =>
  assert.rejects(t.db.query(sql, params), (e: { constraint?: string; message: string }) => e.constraint === constraint || e.message.includes(constraint), constraint);

const insert = `INSERT INTO landing_log (tool, client, text, chars, sections, not_shown) VALUES ($1, $2, 'x', $3, $4::jsonb, $5::jsonb)`;

test("a landing log row: the tools it may be for, a client that is a name, a size, and lists", async () => {
  await t.db.query(insert, ["ritual_orient", "claude-code", 1, "[]", "[]"]);
  await t.db.query(insert, ["ritual_ground", null, 0, "[]", "[]"]);
  await refused(insert, ["ritual_tend", null, 1, "[]", "[]"], "landing_log_tool_check");
  await refused(insert, ["ritual_orient", "bad;client", 1, "[]", "[]"], "landing_log_client_check");
  await refused(insert, ["ritual_orient", "", 1, "[]", "[]"], "landing_log_client_check");
  await refused(insert, ["ritual_orient", null, -1, "[]", "[]"], "landing_log_chars_check");
  await refused(insert, ["ritual_orient", null, 1, "{}", "[]"], "landing_log_sections_check");
  await refused(insert, ["ritual_orient", null, 1, "[]", "{}"], "landing_log_not_shown_check");
  await t.db.query(`DELETE FROM landing_log`);
});

test("a landing deleted leaves its log row, without the landing", async () => {
  const landing = Number((await t.db.query<{ id: string }>(`INSERT INTO landings (model) VALUES ('m') RETURNING id`)).rows[0].id);
  await t.db.query(`INSERT INTO landing_log (tool, landing_id, text, chars) VALUES ('ritual_orient', $1, 'x', 1)`, [landing]);
  await t.db.query(`DELETE FROM landings WHERE id = $1`, [landing]);
  assert.equal((await t.db.query<{ landing_id: string | null }>(`SELECT landing_id FROM landing_log`)).rows[0].landing_id, null);
  await t.db.query(`DELETE FROM landing_log`);
});

test("tool_log.client: a name or nothing", async () => {
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, client) VALUES ('a', true, 1, 'claude-code'), ('b', true, 1, NULL)`);
  await assert.rejects(t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, client) VALUES ('c', true, 1, 'x y;z')`), /tool_log_client_check/);
  await assert.rejects(t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, client) VALUES ('c', true, 1, $1)`, ["a".repeat(65)]), /tool_log_client_check/);
  await t.db.query(`DELETE FROM tool_log`);
});

test("the down file takes 0003 back, is safe to run twice, and the runner brings it forward again", async () => {
  const down = readFileSync(join(__dirname, "..", "migrations", "postgres", "down", "0003.down.sql"), "utf8");
  const has = async () => (await t.db.query<{ a: string | null; b: boolean }>(
    `SELECT to_regclass('landing_log')::text AS a, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tool_log' AND column_name = 'client') AS b`,
  )).rows[0];
  assert.deepEqual(await has(), { a: "landing_log", b: true });
  // The runner applies in order, so a later file is taken back first (its own down file), and comes forward again with 0003.
  const later = readMigrationFiles().map((x) => x.version).filter((v) => v > "0003").sort().reverse();
  for (const version of later) await t.db.exec(readFileSync(join(__dirname, "..", "migrations", "postgres", "down", `${version}.down.sql`), "utf8"));
  await t.db.exec(down);
  assert.deepEqual(await has(), { a: null, b: false });
  assert.deepEqual((await t.db.query<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version`)).rows.map((r) => r.version), readMigrationFiles().map((x) => x.version).filter((v) => v < "0003"), "the earlier files stay applied");
  await t.db.exec(down);
  const files = readMigrationFiles();
  const applied = await migrate(pgliteExecutor(t.db), files);
  assert.ok(JSON.stringify(applied).includes("0003"));
  assert.deepEqual(await has(), { a: "landing_log", b: true });
});
