// With fade_question off, what a mind reads and what the deep pass does is what it was before the switch existed.
// tests/fixtures/fade-off-golden.json was written by running this very scenario on the code at 9cd3c8d, the commit
// the feature branched from (WRITE_FADE_GOLDEN=<path> writes it; it imports nothing the feature added). The test
// compares the branch's output with it, byte for byte: the ledger, tend's list, the deep lines of the night log,
// mind_health's deep lines, and the tool list (names, and the actions of mind_archive). One deliberate change since:
// mind_store_image left the tool list when the image feature was removed (27 Nov 2026). And another: the house's own
// sentences name the new tools (19 Dec 2026, Mary: "rewrite now"), so the lines that named mind_archive and ritual_tend
// name edit and tend.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { runDeepArchivePass } from "../src/daemon/archive";
import { deepLine, deepNightLine, PASS, readDeepMoves, recordNightLog } from "../src/daemon/night-log";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { listTools, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb();
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => {
  restore();
  resetToolSurfaceForTests();
  await t.stop();
});

async function scenario(withRow: boolean): Promise<Record<string, unknown>> {
  await t.db.exec(`
    TRUNCATE observations, entities, images, night_log, risen, landings, journals, subconscious, orphan_observations, tool_log
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('forgetting', 'lessons', 'fade_question');
  `);
  if (withRow) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)`,
      [JSON.stringify({ light: { age: 30, untouched: 30 }, medium: { age: 90, untouched: 60 }, per_night: 3 })]);
  }
  resetToolSurfaceForTests();
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('The garden', 'place') RETURNING id`)).rows[0].id;
  const mk = (content: string, weight: string, days: number) =>
    t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, NOW() - $4::interval)`, [e, content, weight, `${days} days`]);
  await mk("The rowan by the gate.", "light", 41);
  await mk("The fence leans.", "light", 55);
  await mk("The kettle was left on.", "light", 63);
  await mk("The pond froze early.", "medium", 120);
  await mk("The day the house first spoke back.", "heavy", 400);
  await mk("A new latch.", "light", 3);
  const since = new Date(Date.now() - 60_000);
  const moved = await runDeepArchivePass(t.env);
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: moved }], since, true);
  const night = await readDeepMoves(t.env, since, new Date(Date.now() + 60_000));
  const health = (await handleMindHealth(t.env, {})).split("\n").filter((l) => /To the deep|taught|no answer/.test(l));
  const tools = await listTools(t.env);
  const archiveTool = tools.find((x) => x.name === "mind_archive")!.inputSchema as { properties: { action: { enum: string[] } } };
  return {
    moved,
    ledger: (await t.db.query(`SELECT observation_id, move, by, rule FROM deep_moves ORDER BY id`)).rows,
    tend: await handleMindProposals(t.env, { action: "list" }),
    deepLine: deepLine(night),
    deepNightLine: deepNightLine(night, null),
    health,
    toolNames: tools.map((x) => x.name),
    archiveActions: archiveTool.properties.action.enum,
  };
}

test("switch off: the deep pass and everything a mind reads of it are what they were before the feature", async () => {
  const got = { house: await scenario(false), own: await scenario(true) };
  const out = process.env.WRITE_FADE_GOLDEN;
  if (out) {
    writeFileSync(out, JSON.stringify(got, null, 2));
    return;
  }
  const golden = JSON.parse(readFileSync("tests/fixtures/fade-off-golden.json", "utf8"));
  assert.deepEqual(JSON.parse(JSON.stringify(got)), golden);
});
