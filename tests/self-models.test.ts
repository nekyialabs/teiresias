// One model is one model (cross-system audit X9, writes #1; the house's answer to question 8, 29 Nov 2026): every
// reader compares model names by the family rule (shared/model-name.ts), shows the spelling used most, and never counts
// a landing that named no model as a model. Names are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleSelfMark } from "../src/tools/self/mark";
import { selfView } from "../src/http/screens/self";
import { groupModels, modelKey, sameModel } from "../src/shared/model-name";
import { otherEngine } from "../src/memory/feeling-marks";
import { otherModelsSince } from "../src/memory/written-model";
import { normalizeSelf, heldSentence, voiceOf, allModels, lastLanded, continuity } from "../dashboard/src/lib/views/self";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;
const she = voiceOf(false, "Tova", "she/her");

before(async () => {
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM self_changes; DELETE FROM affect; DELETE FROM mind_self; DELETE FROM landings; DELETE FROM observations; DELETE FROM entities;`);
  const e = await q(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'self') RETURNING id`);
  await q(`INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, 'she/her', 'test')`, [e[0].id]);
});

async function view() {
  return normalizeSelf(await selfView({ env: t.env, url: new URL("http://x/"), slug: "T", now: new Date(), tz: "Europe/London" }));
}

test("the rule: case, spacing, a 'claude-' prefix and a cron note do not make another model; a version does", () => {
  for (const [a, b] of [["Opus 5.5", "opus 5.5"], ["Opus 5.5", " opus  5.5 "], ["Opus 5.5", "claude-opus-5-5"], ["gpt-5.5 / openai-codex cron", "GPT 5.5"]]) {
    assert.ok(sameModel(a, b), `${a} = ${b}`);
    assert.equal(modelKey(a), modelKey(b));
  }
  for (const [a, b] of [["Opus 5.5", "Opus 4.8"], ["Opus 5.5", "Sonnet 5.5"], ["Claude", "Opus 5.5"]]) assert.ok(!sameModel(a, b), `${a} ≠ ${b}`);
  // A name with no family left is still one name, not every such name at once.
  assert.ok(sameModel("Claude", "claude"));
  assert.equal(otherEngine("claude-opus-5-5", "Opus 5.5"), "");
  assert.notEqual(otherEngine("Opus 4.8", "Opus 5.5"), "");
  // Grouped under the spelling with the most behind it, the earliest on a tie, in the order first seen.
  const groups = groupModels([{ m: "opus 5.5", n: 1 }, { m: "Opus 4.8", n: 2 }, { m: "Opus 5.5", n: 3 }, { m: "claude-opus-5-5", n: 1 }], (x) => x.m, (x) => x.n);
  assert.deepEqual(groups.map((g) => [g.model, g.items.length]), [["Opus 5.5", 3], ["Opus 4.8", 1]]);
});

test("Self: one model named three ways, and a landing that named none, is 'on one model'", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES
    ('Opus 5.5', now() - interval '20 days'), ('opus 5.5', now() - interval '10 days'),
    ('claude-opus-5-5', now() - interval '6 days'), ('Opus 5.5', now() - interval '4 days'), (NULL, now() - interval '2 hours')`);
  const v = await view();
  assert.deepEqual(v.held.models.map((m) => [m.model, m.landings]), [["Opus 5.5", 4]]);
  assert.equal(v.held.unnamed, 1);
  assert.equal(v.held.landings, 5);
  assert.match(heldSentence(v.held, she), /on one model\./);
  // The newest landing is still the newest, though it named no model.
  assert.equal(lastLanded(v.held), v.held.last);
  assert.ok(Date.now() - Date.parse(v.held.last!) < 3 * 3_600_000);
});

test("Self: a model she names in a moved mark and lands on in another spelling is one model, written as she landed on it", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('opus 4.8', now() - interval '20 days'), ('Opus 5.5', now() - interval '5 days')`);
  await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4.8", when: "2026-10-01" });
  await handleSelfMark(t.env, { kind: "moved", what: "I moved earlier", model: "claude-sonnet-4", when: "2026-08-01" });
  await handleSelfMark(t.env, { kind: "moved", what: "the same one, written again", model: "Sonnet 4", when: "2026-08-02" });
  const v = await view();
  assert.deepEqual(v.held.remembered.map((r) => r.model), ["claude-sonnet-4", "claude-sonnet-4", "opus 4.8"]);
  assert.deepEqual(allModels(v.held).sort(), ["Opus 5.5", "claude-sonnet-4", "opus 4.8"].sort());
  assert.match(heldSentence(v.held, she), /names one other model she lived on/);
  const line = continuity(v, she, Date.now());
  assert.ok(line);
});

test("the model stamp: lines written under another spelling of the current model are not 'another model'", async () => {
  const e = (await q(`INSERT INTO entities (name, entity_type) VALUES ('Corin', 'person') RETURNING id`))[0].id;
  await q(`INSERT INTO observations (entity_id, content, written_model) VALUES
    ($1, 'one', 'claude-opus-5-5'), ($1, 'two', 'opus 5.5'), ($1, 'three', 'Opus 4.8'), ($1, 'four', 'opus 4.8'), ($1, 'five', 'Opus 4.8')`, [e]);
  const other = await otherModelsSince(t.env, new Date(Date.now() - 3_600_000), "Opus 5.5");
  assert.deepEqual(other, { count: 3, models: [{ model: "Opus 4.8", lines: 3 }] });
});
