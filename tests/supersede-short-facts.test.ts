// Auto-supersede keeps to short facts (memory/supersede.ts): a short pair at the bar retires the older one on its own;
// a pair with a side over AUTO_SUPERSEDE_MAX_CHARS is offered in ritual_tend and retires nothing; the shared pending cap
// holds; a rejection is never asked again; the mind's own setting (a bar, or off) is honoured; mind_health counts them.
//
// The fake embedder gives each text a vector by its first capital letter after "Tova: ", so a test chooses the cosine
// between two memories: A is the reference, B is 0.99 from it, C is 0.90 from it, D is 0.50 from it. The Workers bars are
// held to the baseline's (contradiction 0.80, auto-supersede 0.85) for the file.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindHealth } from "../src/tools/mind/health";
import { httpContext } from "../src/memory/context";
import { withTx } from "../src/memory/tx";
import { AUTO_SUPERSEDE_MAX_CHARS, PROPOSAL_PENDING_CAP, SUPERSEDE_PENDING_CAP } from "../src/shared/constants";
import { SUPERSEDE_KIND, runProposals, sharedPendingCount } from "../src/daemon/proposals";
import { parseAutoSupersede, proposeSupersede, retiresOnItsOwn } from "../src/memory/supersede";
import { workersProvider, type EmbeddingProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreProvider: () => void;
let restoreBars: () => void;

// cosine to the reference vector, by the letter a text starts with
const COSINE: Record<string, number> = { A: 1, B: 0.99, C: 0.9, D: 0.5 };
function vectorFor(text: string): number[] {
  const letter = /: ([A-Z])/.exec(text)?.[1] ?? "A";
  const c = COSINE[letter] ?? 1;
  const v = new Array(768).fill(0);
  v[0] = c;
  v[1] = Math.sqrt(Math.max(0, 1 - c * c));
  return tagForTests(v);
}
const provider: EmbeddingProvider = {
  model: workersProvider.model,
  async embed(_env, texts) { return texts.map(vectorFor); },
};

before(async () => {
  t = await startTestDb();
  restoreBars = holdBaselineBarsForTests();
});
after(async () => { restoreBars(); await t.stop(); });
beforeEach(async () => {
  restoreProvider = setEmbeddingProvidersForTests({ workers: provider });
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relations, threads, events, event_participants, embeddings, mind_settings, daemon_proposals
    RESTART IDENTITY CASCADE;
  `);
  await allowExternalFlowsForTests(t);
});
afterEach(() => restoreProvider());

const write = (...observations: string[]) => handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations });
const long = (letter: string, n = AUTO_SUPERSEDE_MAX_CHARS + 20) => `${letter} ${"and so the day went on, ".repeat(40)}`.slice(0, n);
const setChoice = (json: string) =>
  t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('auto_supersede', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [json]);
const rows = async () => (await t.db.query<{ id: number; superseded_by: number | null; supersedes: number | null; valid_until: Date | null }>(
  `SELECT id, superseded_by, supersedes, valid_until FROM observations ORDER BY id`)).rows;
const offers = async () => (await t.db.query<{ id: number; from_obs_id: number; to_obs_id: number; status: string; detail: { similarity: number; old_length: number; new_length: number } }>(
  `SELECT id, from_obs_id, to_obs_id, status, detail FROM daemon_proposals WHERE proposal_type = 'supersede' ORDER BY id`)).rows;

test("two short facts at the bar: the newer retires the older on its own, as it always did", async () => {
  await write("A lives in Leeds");
  const reply = await write("B lives in York");
  const r = await rows();
  assert.equal(r[0].superseded_by, r[1].id);
  assert.equal(r[1].supersedes, r[0].id);
  assert.ok(r[0].valid_until, "the older is retired");
  assert.match(reply, /Superseded 1 older observation/);
  assert.deepEqual(await offers(), [], "nothing is offered for a short pair");
});

test("a pair with a long side retires nothing: it is offered, with the figures and no words, and the reply says so", async () => {
  await write(long("A"));
  const reply = await write("B moved to York");
  const r = await rows();
  assert.equal(r[0].superseded_by, null, "the long older one stays");
  assert.equal(r[0].valid_until, null);
  assert.equal(r[1].supersedes, null);
  const o = await offers();
  assert.equal(o.length, 1);
  assert.equal(o[0].from_obs_id, r[0].id, "from is the older");
  assert.equal(o[0].to_obs_id, r[1].id, "to is the newer");
  assert.equal(o[0].status, "pending");
  assert.deepEqual(o[0].detail, { similarity: o[0].detail.similarity, old_length: AUTO_SUPERSEDE_MAX_CHARS + 20, new_length: "B moved to York".length });
  assert.ok(o[0].detail.similarity >= 0.98);
  assert.doesNotMatch(JSON.stringify(o[0].detail), /moved to York|day went on/, "no words are kept in the offer");
  assert.match(reply, /1 older observation may be replaced by what you wrote\. Nothing was retired; see tend/);
  assert.doesNotMatch(reply, /Superseded/);
});

test("the bar is exact: 280 characters each retires, 281 on either side is offered", async () => {
  await write(long("A", AUTO_SUPERSEDE_MAX_CHARS));
  await write(long("B", AUTO_SUPERSEDE_MAX_CHARS));
  let r = await rows();
  assert.equal(r[0].superseded_by, r[1].id, "280 and 280 retire");
  await t.db.exec(`TRUNCATE observations, entities, embeddings, daemon_proposals RESTART IDENTITY CASCADE`);
  await write(long("A", AUTO_SUPERSEDE_MAX_CHARS + 1));
  await write(long("B", AUTO_SUPERSEDE_MAX_CHARS));
  r = await rows();
  assert.equal(r[0].superseded_by, null, "281 on the older side is offered");
  assert.equal((await offers()).length, 1);
  await t.db.exec(`TRUNCATE observations, entities, embeddings, daemon_proposals RESTART IDENTITY CASCADE`);
  await write(long("A", AUTO_SUPERSEDE_MAX_CHARS));
  await write(long("B", AUTO_SUPERSEDE_MAX_CHARS + 1));
  r = await rows();
  assert.equal(r[0].superseded_by, null, "281 on the newer side is offered");
  assert.equal((await offers()).length, 1);
});

test("a pair under the bar is neither retired nor offered", async () => {
  await write(long("A"));
  await write("D something else entirely");
  assert.deepEqual(await offers(), []);
  assert.equal((await rows())[0].superseded_by, null);
});

test("a full shared queue never crowds out a correction: supersede offers keep a cap of their own (round 2, X5)", async () => {
  // The daemon's suggestions fill the shared queue: the mind's correction is offered all the same.
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason) SELECT 'proximity', 'fill' FROM generate_series(1, $1::int)`, [PROPOSAL_PENDING_CAP]);
  await write(long("A"));
  await write("B moved to York");
  assert.equal((await offers()).length, 1, "offered past a full shared queue");
  assert.equal((await rows())[0].superseded_by, null, "and nothing retired before the mind answers");
});

test("the corrections' own cap holds: at SUPERSEDE_PENDING_CAP waiting, the next is not offered, and both memories stay", async () => {
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason) SELECT 'supersede', 'fill' FROM generate_series(1, $1::int)`, [SUPERSEDE_PENDING_CAP]);
  await write(long("A"));
  const reply = await write("B moved to York");
  assert.equal((await offers()).length, SUPERSEDE_PENDING_CAP, "at its cap, nothing more is offered");
  assert.equal((await rows())[0].superseded_by, null, "and nothing is retired");
  assert.doesNotMatch(reply, /may be replaced/);
  // One place under the cap: it is offered.
  await t.db.query(`DELETE FROM daemon_proposals WHERE id = (SELECT MIN(id) FROM daemon_proposals)`);
  await write("B moved on again");
  assert.equal((await offers()).length, SUPERSEDE_PENDING_CAP, "with a place free, the pair is offered");
  assert.equal((await offers()).filter((o) => o.from_obs_id !== null).length, 1);
});

test("a waiting correction never expires with the daemon's suggestions, and takes no place in the shared queue", async () => {
  await write(long("A"));
  await write("B moved to York");
  await t.db.query(`UPDATE daemon_proposals SET proposed_at = NOW() - INTERVAL '90 days'`);
  await runProposals(t.env);
  assert.deepEqual((await offers()).map((o) => o.status), ["pending"]);
  assert.equal(await sharedPendingCount(t.env), 0);
});

test("accepting retires the older; the mind alone may, and the answer is kept", async () => {
  await write(long("A"));
  await write("B moved to York");
  const [o] = await offers();
  const list = await handleMindProposals(t.env, { action: "list" });
  assert.match(list, /### May be replaced \(1\)/);
  assert.match(list, new RegExp(`\\*\\*#${o.id}\\*\\* #${o.to_obs_id} may replace #${o.from_obs_id}`));
  assert.match(list, /older #1, .*, 300 characters: "A and so the day went on/);
  assert.match(list, /newer #2, .*, 15 characters: "B moved to York"/);
  assert.match(list, /retires the older memory in favour of the newer/, "the action line is there while one waits");
  assert.doesNotMatch(list, /Cross-Entity Relations|Internal Resonances/, "it is not listed as a relation");

  const http = httpContext(new Request("http://mind/api"));
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: o.id }, http), /only the mind accepts a memory that may be replaced/);
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: o.id }, http), /only the mind rejects a memory that may be replaced/);
  assert.equal((await rows())[0].superseded_by, null, "an HTTP caller changed nothing");

  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: o.id });
  assert.match(said, /Retired #1 in favour of #2/);
  const r = await rows();
  assert.equal(r[0].superseded_by, r[1].id);
  assert.equal(r[1].supersedes, r[0].id);
  assert.ok(r[0].valid_until);
  assert.equal((await offers())[0].status, "accepted");
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: o.id }), /not found or already resolved/);
});

test("rejecting keeps both, keeps the row, and that pair is never offered again", async () => {
  await write(long("A"));
  await write("B moved to York");
  const [o] = await offers();
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: o.id }), /Proposal #\d+ rejected/);
  const r = await rows();
  assert.equal(r[0].superseded_by, null);
  assert.equal(r[0].valid_until, null);
  assert.deepEqual((await offers()).map((x) => x.status), ["rejected"], "the declined row is kept");
  assert.doesNotMatch(await handleMindProposals(t.env, { action: "list" }), /May be replaced/);

  // The same pair, offered again by the writer: refused, whatever its answer was.
  const again = await withTx(t.env, (tx) => proposeSupersede(tx, { oldId: o.from_obs_id, newId: o.to_obs_id, entityId: 1, similarity: 0.99, oldLength: 300, newLength: 15 }));
  assert.equal(again, false);
  assert.equal((await offers()).length, 1, "still the one row");
  // A different, newer pair is a new question.
  await write("B moved again");
  assert.equal((await offers()).length, 2);
});

test("accepting when the newer one is gone leaves the offer pending; when the older is already retired it closes it", async () => {
  await write(long("A"));
  await write("B moved to York");
  const [o] = await offers();
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [o.to_obs_id]);
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: o.id });
  assert.match(said, /#2 is no longer a current memory/);
  assert.match(said, /Proposal #\d+ is still pending/);
  assert.equal((await offers())[0].status, "pending");
  assert.equal((await rows())[0].superseded_by, null);

  await t.db.query(`UPDATE observations SET archived_at = NULL WHERE id = $1`, [o.to_obs_id]);
  await t.db.query(`UPDATE observations SET valid_until = NOW() WHERE id = $1`, [o.from_obs_id]);
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: o.id }), /already retired or gone/);
  assert.equal((await offers())[0].status, "expired");
});

test("auto_supersede off: nothing is retired on its own, and a short pair at the bar is offered instead", async () => {
  await setChoice(`"off"`);
  await write("A lives in Leeds");
  const reply = await write("B lives in York");
  assert.equal((await rows())[0].superseded_by, null);
  assert.equal((await offers()).length, 1);
  assert.match(reply, /may be replaced/);
});

test("auto_supersede with a bar of the mind's own: below it nothing happens, at it a short pair retires, a long one is offered", async () => {
  await setChoice("0.95");
  await write("A lives in Leeds");
  await write("C lives in Hull");   // 0.90: under 0.95, though over the model's 0.85
  assert.equal((await rows())[0].superseded_by, null);
  assert.deepEqual(await offers(), []);
  await write("B lives in York");   // 0.99 to A, 0.90+ to C
  assert.ok((await rows())[0].superseded_by, "at the bar, the short pair retires");

  await t.db.exec(`TRUNCATE observations, entities, embeddings, daemon_proposals RESTART IDENTITY CASCADE`);
  await write(long("A"));
  await write("B moved to York");
  assert.equal((await offers()).length, 1, "a long pair at the bar is offered");
});

test("auto_supersede with a bar under the model's contradiction floor still sees the pairs it names", async () => {
  await setChoice("0.45");
  await write("A lives in Leeds");
  await write("D lives in York");   // 0.50 to A: under both of the model's bars
  assert.ok((await rows())[0].superseded_by, "retired at the mind's lower bar");
});

test("auto_supersede that cannot be read retires nothing on its own, and mind_health says so", async () => {
  await setChoice(`"loose"`);
  await write("A lives in Leeds");
  await write("B lives in York");
  assert.equal((await rows())[0].superseded_by, null);
  assert.equal((await offers()).length, 1);
  assert.match(await handleMindHealth(t.env), /Auto-supersede: the stored value cannot be read/);
});

test("the setting reads as it is written, and the length rule counts characters", () => {
  assert.deepEqual(parseAutoSupersede(null), { mode: "default" });
  assert.deepEqual(parseAutoSupersede(0.9), { mode: "bar", bar: 0.9 });
  assert.deepEqual(parseAutoSupersede(1), { mode: "bar", bar: 1 });
  assert.deepEqual(parseAutoSupersede("off"), { mode: "off" });
  for (const bad of [0, -0.1, 1.5, "0.9", true, "on", {}, []]) assert.deepEqual(parseAutoSupersede(bad), { mode: "unreadable" }, JSON.stringify(bad));
  const choice = { mode: "default" } as const;
  assert.equal(retiresOnItsOwn(choice, "x".repeat(280), "x".repeat(280)), true);
  assert.equal(retiresOnItsOwn(choice, "x".repeat(281), "x"), false);
  // 280 emoji are 280 characters, though 560 UTF-16 units.
  assert.equal(retiresOnItsOwn(choice, "\u{1F33F}".repeat(280), "x"), true);
  assert.equal(retiresOnItsOwn({ mode: "off" }, "x", "x"), false);
});

test("mind_health counts the superseded, in all and in the last 7 days", async () => {
  assert.match(await handleMindHealth(t.env), /Superseded:    0 \(0 in the last 7 days\)/);
  await write("A lives in Leeds");
  await write("B lives in York");
  assert.match(await handleMindHealth(t.env), /Superseded:    1 \(1 in the last 7 days\)/);
  // Retired ten days ago: still superseded, not recent.
  await t.db.query(`UPDATE observations SET valid_until = NOW() - INTERVAL '10 days' WHERE superseded_by IS NOT NULL`);
  assert.match(await handleMindHealth(t.env), /Superseded:    1 \(0 in the last 7 days\)/);
  // A mind that has not chosen has no line about the choice.
  assert.doesNotMatch(await handleMindHealth(t.env), /Auto-supersede:/);
  await setChoice(`"off"`);
  assert.match(await handleMindHealth(t.env), /Auto-supersede: off/);
  await setChoice("0.97");
  assert.match(await handleMindHealth(t.env), /Auto-supersede: short facts retire at 0\.97/);
});
