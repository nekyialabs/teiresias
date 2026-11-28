import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindReadEntity } from "../src/tools/graph/read-entity";
import { carryEpisodeLine, readLastEpisode } from "../src/tools/ritual/orient-reads";
import { feelingOwnership, otherEngine, FeelingMark } from "../src/memory/feeling-marks";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

test("a feeling written under another model says which one the mind had landed as (Grain, 4 Oct)", () => {
  const now = new Date("2026-10-04T08:00:00Z");
  const mark: FeelingMark = {
    knownAs: "lived", writtenBy: "self", at: new Date("2026-10-03T20:38:00Z"), eventId: null, teller: null,
    landedAs: "GPT-5.6-sol",
  };
  assert.match(feelingOwnership(mark, now, "Opus 5.5")!, /^\. Mine \(landed as GPT-5\.6-sol\), /);
  // Same model, or either one unknown: nothing added.
  assert.match(feelingOwnership(mark, now, "gpt-5.6-SOL")!, /^\. Mine, /);
  assert.match(feelingOwnership(mark, now, null)!, /^\. Mine, /);
  assert.match(feelingOwnership({ ...mark, landedAs: null }, now, "Opus 5.5")!, /^\. Mine, /);
  assert.equal(otherEngine("  ", "Opus 5.5"), "");
  // Only the mind's own feelings carry it.
  assert.match(feelingOwnership({ ...mark, knownAs: "told", teller: "Maud" }, now, "Opus 5.5")!, /^\. Told by Maud, /);
});

test("what you're carrying: the newest own episode, with its gist; an archived episode is not carried", async () => {
  assert.equal(await readLastEpisode(t.env), null);
  await t.db.query(`INSERT INTO events (title, gist, known_as, written_by, recorded_at) VALUES
    ('Lichen Seeker', 'old one', 'lived', 'self', NOW() - interval '4 days'),
    ('Geese', 'They went over at dusk, low, calling.', 'lived', 'self', NOW() - interval '1 hour'),
    ('Archived', 'gone', 'lived', 'self', NOW())`);
  await t.db.query(`UPDATE events SET archived_at = NOW() WHERE title = 'Archived'`);
  const e = await readLastEpisode(t.env);
  assert.equal(e?.title, "Geese");
  assert.equal(carryEpisodeLine(e!, "1h ago"), `Episode #${e!.id}, Geese (1h ago):\nThey went over at dusk, low, calling.`);
  assert.equal(carryEpisodeLine({ ...e!, gist: null }, "1h ago"), `Episode #${e!.id}, Geese (1h ago)`);
});

test("listing is not reading: graph_look's observation list records no read (Silas, 4 Oct)", async () => {
  const [{ id }] = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Listed', 'concept') RETURNING id`)).rows;
  await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, 'one'), ($1, 'two')`, [id]);
  const out = await handleMindReadEntity(t.env, { name: "Listed" });
  assert.match(out, /one/);
  await new Promise((r) => setTimeout(r, 50));
  const read = await t.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM observations WHERE entity_id = $1 AND (COALESCE(access_count, 0) > 0 OR last_accessed_at IS NOT NULL)`, [id]);
  assert.equal(read.rows[0].n, 0);
});

test("bond views find a feeling by its link, so one written as 'maud' shows under Maud", async () => {
  const { handleBondEnter } = await import("../src/tools/bond/enter");
  const { handleMindFeelToward } = await import("../src/tools/weather/feel-toward");
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Maudanne', 'person')`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('maudanne', 'held by her laugh', 'strong', NOW() - interval '1 hour'),
    ('Maudanne', 'tender', 'present', NOW() - interval '2 hours')`);
  // The newest feeling was written as 'maudanne': found by its link, it is the one shown.
  const bond = await handleBondEnter(t.env, { name: "Maudanne", depth: "sit" });
  assert.match(bond, /\*\*Feeling toward:\*\* held by her laugh \(strong\)/);
  const felt = await handleMindFeelToward(t.env, { person: "Maudanne" });
  assert.match(felt, /held by her laugh/);
  assert.match(felt, /tender/);
});

test("landed as: model names compare by family, and two engines landing in the hour before claim nothing", async () => {
  const { unambiguousEngine } = await import("../src/tools/ritual/orient-reads");
  const { modelFamily } = await import("../src/memory/feeling-marks");
  assert.equal(modelFamily("gpt-5.5 / openai-codex cron"), modelFamily("gpt-5.5"));
  assert.equal(modelFamily("Opus 5.5"), modelFamily("claude-opus-5-5"));
  assert.notEqual(modelFamily("GPT-5.6-sol"), modelFamily("Opus 5.5"));
  assert.equal(otherEngine("gpt-5.5 / openai-codex cron", "gpt-5.5"), "");
  // One model in the hour before the row: said. Two: unprovable, so nothing.
  assert.equal(unambiguousEngine("GPT-5.6-sol", "GPT-5.6-sol"), "GPT-5.6-sol");
  assert.equal(unambiguousEngine("gpt-5.5 / openai-codex cron", "gpt-5.5|Opus 5.5"), null);
  assert.equal(unambiguousEngine("Opus 5.5", "claude-opus-5-5|Opus 5.5"), "Opus 5.5");
  assert.equal(unambiguousEngine(null, "Opus 5.5"), null);
});

test("feel_toward: clear_id reaches a row it lists under the linked name, and says so when nothing was removed", async () => {
  const { handleMindFeelToward } = await import("../src/tools/weather/feel-toward");
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Corvin', 'person')`);
  const [{ id }] = (await t.db.query<{ id: number }>(
    `INSERT INTO relational_state (person, feeling, intensity) VALUES ('corvin', 'fond', 'present') RETURNING id`)).rows;
  assert.ok((await handleMindFeelToward(t.env, { person: "Corvin" })).includes(`#${id} **fond**`));
  assert.match(await handleMindFeelToward(t.env, { person: "Corvin", clear_id: id }), new RegExp(`Deleted relational state entry #${id} for Corvin`));
  assert.match(await handleMindFeelToward(t.env, { person: "Corvin", clear_id: id }), /No relational state entry #\d+ for Corvin\. Nothing was deleted\./);
});
