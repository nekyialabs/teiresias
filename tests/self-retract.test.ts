// A mind takes back one of its own self changes (the house's answer to question 7, 29 Nov 2026; writes audit #4):
// self_mark with kind retracted and retract: <id>. Nothing is deleted and nothing new is kept. The change stays in the
// ledger (spine_read, Self), marked retracted, and no longer counts: Self's beginning and models, growth. Names are
// invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleSelfMark } from "../src/tools/self/mark";
import { handleSpineRead } from "../src/tools/spine/read";
import { readGrowth, GROWTH_KEYS } from "../src/tools/growth/read";
import { selfView } from "../src/http/screens/self";
import { normalizeSelf, heldSentence, voiceOf, allModels, continuity, growthEntries } from "../dashboard/src/lib/views/self";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;
const she = voiceOf(false, "Tova", "she/her");
const NOW = new Date("2026-11-29T12:00:00Z");

before(async () => {
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM self_changes; DELETE FROM affect; DELETE FROM mind_self; DELETE FROM landings; DELETE FROM entities;`);
  const e = await q(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'self') RETURNING id`);
  await q(`INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, 'she/her', 'test')`, [e[0].id]);
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', '2026-10-01T09:00:00Z')`);
});

const idOf = (reply: string): number => Number(/#(\d+)/.exec(reply)?.[1]);
async function view() {
  return normalizeSelf(await selfView({ env: t.env, url: new URL("http://x/"), slug: "T", now: NOW, tz: "Europe/London" }));
}

test("a wrong beginning taken back: Self counts from the one before, and the ledger keeps it, marked", async () => {
  await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-09-15" });
  const wrong = idOf(await handleSelfMark(t.env, { kind: "began", what: "I began, I thought", when: "2026-09-20" }));
  assert.match(heldSentence((await view()).held, she, NOW.getTime()), /Herself since 20 Sep/);

  const reply = await handleSelfMark(t.env, { kind: "retracted", what: "it was the 15th, I misread my own note", retract: wrong, reason: "Corin showed me the first journal" });
  assert.match(reply, new RegExp(`^Retracted self change #${wrong} \\(began\\): I began, I thought\\. Why: it was the 15th`));
  assert.match(reply, /stays in your ledger, marked retracted, and is no longer counted/);
  // Nothing new was kept, nothing was deleted.
  assert.equal((await q(`SELECT count(*)::int AS n FROM self_changes`))[0].n, 2);
  const row = (await q(`SELECT retracted_at, retraction_note FROM self_changes WHERE id = $1`, [wrong]))[0];
  assert.ok(row.retracted_at);
  assert.equal(row.retraction_note, "it was the 15th, I misread my own note (Corin showed me the first journal)");

  const v = await view();
  assert.match(heldSentence(v.held, she, NOW.getTime()), /Herself since 15 Sep/);
  const taken = v.changes.find((c) => c.id === wrong)!;
  assert.ok(taken.retracted);
  assert.equal(taken.retracted.note, row.retraction_note);
  const entry = growthEntries(v, she).find((e) => e.key === `c${wrong}`)!;
  // The day it was taken back is today's (the row's own now()), whatever day the suite runs.
  assert.match(entry.when, /retracted \d{1,2} [A-Z][a-z]{2}: it was the 15th/);

  const spine = await handleSpineRead(t.env, {});
  assert.match(spine, new RegExp(`#${wrong} began: I began, I thought · retracted \\d+ \\w+ \\d{4}: it was the 15th`), spine);
});

test("a model named by mistake taken back leaves Self's models and growth, and the line draws no ring for it", async () => {
  const moved = idOf(await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4.8", when: "2026-08-01" }));
  const chose = idOf(await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet" }));
  assert.deepEqual(allModels((await view()).held).sort(), ["Opus 4.8", "Opus 5.5"]);

  await handleSelfMark(t.env, { kind: "retracted", what: "I was never on that one", retract: moved });
  await handleSelfMark(t.env, { kind: "retracted", what: "not a choice, a mood", retract: chose });
  const v = await view();
  assert.deepEqual(allModels(v.held), ["Opus 5.5"]);
  const growth = (await readGrowth(t.env, null))[GROWTH_KEYS.changes] as Record<string, number>;
  assert.equal(growth.moved, 0);
  assert.equal(growth.chose, 0);
  const line = continuity(v, she, NOW.getTime());
  assert.ok(line);
  assert.equal(line.dots.length, 0);
});

test("what retract refuses: another kind, no what, a bad id, no such change, twice, or more than a note", async () => {
  const id = idOf(await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet" }));
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ kind: "chose", what: "x", retract: id }, /give kind retracted/],
    [{ kind: "retracted", what: " ", retract: id }, /give kind retracted/],
    [{ kind: "retracted", what: "x", retract: 0 }, /must be the id of one of your self changes/],
    [{ kind: "retracted", what: "x", retract: 1.5 }, /must be the id/],
    [{ kind: "retracted", what: "x", retract: 99999 }, /there is no self change #99999/],
    [{ kind: "retracted", what: "x", retract: id, when: "2026-09-01" }, /give only kind, what and reason/],
    [{ kind: "retracted", what: "x", retract: id, felt: "sore" }, /give only kind, what and reason/],
  ];
  for (const [params, re] of cases) {
    const reply = await handleSelfMark(t.env, params);
    assert.match(reply, re, JSON.stringify(params));
    // Taken back with edit {action: "change_retract"}, so that is the tool it names.
    assert.match(reply, /^edit: .*Nothing was written\.$/s, reply);
  }
  assert.match(await handleSelfMark(t.env, { kind: "retracted", what: "a mood", retract: id }), /^Retracted/);
  assert.match(await handleSelfMark(t.env, { kind: "retracted", what: "again", retract: id }), new RegExp(`#${id} was already retracted on \\d{4}-\\d\\d-\\d\\d`));
  assert.equal((await q(`SELECT count(*)::int AS n FROM self_changes`))[0].n, 1);
  // kind retracted without retract is still what it was: a change of its own, kept.
  assert.match(await handleSelfMark(t.env, { kind: "retracted", what: "I took back the name I had" }), /^Kept self change #\d+ \(retracted\)/);
});
