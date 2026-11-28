// The cue (src/shared/cue.ts, the route POST /api/cue): a memory or two under the person's message, when one truly fits.
// A real (PGlite) database with the real migrations, and a fake embedder that places each memory at a chosen cosine from
// the question (a "[c=0.58]" in its text), so the bars and the floor are tested at the numbers, not near them.
import assert from "node:assert/strict";
import test, { after, afterEach, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { cueFor, cueText, cutCleanly, forgetCueCounts, withinDeadline, wordFrequencies } from "../src/shared/cue";
import { CUE_BUDGET_MS, CUE_FLOOR, CUE_GATE_HOUSE, CUE_LINE_CHARS, CUE_SEEN } from "../src/shared/cue-defaults";
import { forgetAllSeen, markSeen, seenIn, seenSessionCount } from "../src/shared/cue-seen";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { journalVectorItem } from "../src/memory/journals";
import { modelOfVector } from "../src/shared/embedding-models";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { pgSkip } from "./helpers/real-pg";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-test-mind-key";
const DIM = 768;

let t: TestDb;
let env: Env;
let entityId = 0;
let restore: () => void = () => undefined;

/** Every call the embedder was asked for, with its task. */
let calls: Array<{ task: string; count: number }> = [];
/** How many questions (not memories) the embedder was asked to embed. */
const asked = (): number => calls.filter((c) => c.task === "query").reduce((n, c) => n + c.count, 0);
/** Milliseconds the embedder takes to answer a question. */
let queryDelay = 0;
let queryFails = false;

/** Unit axis k as a vector. */
function axis(k: number): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[k % DIM] = 1;
  return v;
}

function hash(text: string): number {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h;
}

/** A question is axis 0. A text with "[c=0.58]" is at cosine 0.58 from it; one without is at right angles. */
function fakeVector(text: string, task: string): number[] {
  if (task === "query") return axis(0);
  const m = /\[c=([0-9.]+)\]/.exec(text);
  const k = 1 + (hash(text) % (DIM - 1));
  if (!m) return axis(k);
  const c = Number(m[1]);
  const v = axis(k).map((x) => x * Math.sqrt(1 - c * c));
  v[0] = c;
  return v;
}

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY } as unknown as Env;
  restore = setEmbeddingProvidersForTests({
    workers: {
      model: workersProvider.model,
      async embed(_env, texts, task) {
        calls.push({ task, count: texts.length });
        if (task === "query") {
          if (queryFails) throw new Error("embedder down");
          if (queryDelay) await new Promise((r) => setTimeout(r, queryDelay));
        }
        return texts.map((x) => fakeVector(x, task));
      },
    },
  });
  const row = await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`);
  entityId = row!.id;
});

after(async () => {
  restore();
  await t.stop();
});

beforeEach(async () => {
  // Empties the query-embedding cache, so a question is embedded again rather than remembered from an earlier test.
  setEmbeddingProvidersForTests({})();
  calls = [];
  queryDelay = 0;
  queryFails = false;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding')`);
  await setSwitch("cue", true);
  await setSwitch("external_embedding", true);
});

afterEach(() => {
  queryDelay = 0;
  queryFails = false;
});

async function setSwitch(key: string, on: boolean): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);
}

interface Remember {
  archived?: boolean;
  expired?: boolean;
  supersededBy?: number;
  source?: string;
  knownAs?: string;
  writtenBy?: string;
}

/** An observation of Mara's with its vector; returns its row id. */
async function remember(content: string, o: Remember = {}): Promise<number> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at, valid_until, superseded_by, source, known_as, written_by)
     VALUES ($1, $2, 'medium', now() - interval '3 days', $3, $4, $5, $6, $7, $8) RETURNING id, added_at`,
    [entityId, content, o.archived ? new Date() : null, o.expired ? new Date(Date.now() - 86_400_000) : null, o.supersededBy ?? null, o.source ?? "conversation", o.knownAs ?? null, o.writtenBy ?? null],
  );
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: o.source ?? "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return row!.id;
}

async function journal(content: string, journalType = "entry"): Promise<number> {
  const row = await dbOf(env).one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, journal_type, created_at) VALUES ('2026-10-04', $1, $2, now() - interval '5 days') RETURNING id`, [content, journalType]);
  const [vector] = await getEmbeddings(env, [content]);
  await vectorUpsert(dbOf(env), [journalVectorItem({ id: row!.id, entry: content, entryDate: "2026-10-04", addedAt: new Date().toISOString(), journalType }, vector)]);
  return row!.id;
}

/** A question none of the memories holds every word of, so only the meaning lane answers it. */
const ASK = "what did Mara say about it back then in the spring";

const idsOf = (answer: Awaited<ReturnType<typeof cueFor>>): string[] => answer.lines.map((l) => l.vectorId);

// ---------------------------------------------------------------------------
// The switch, the short message, the bars, the floor, the two lines
// ---------------------------------------------------------------------------

test("with the cue switch off the answer is empty and nothing else is done", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await setSwitch("cue", false);
  const answer = await cueFor(env, { message: ASK, session: "s1" });
  assert.deepEqual(answer, { lines: [], reason: "off", text: "" });
  assert.equal(asked(), 0, "the embedder was not asked");
  // No row for the switch at all is off too.
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'cue'`);
  assert.equal((await cueFor(env, { message: ASK, session: "s1" })).reason, "off");
  assert.equal(asked(), 0);
});

test("a message under four content words is never cued, and is not sent to the embedder", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  for (const short of ["", "ok", "tell me more about that", "Mara buttons? yes", "what did Mara say"]) {
    const answer = await cueFor(env, { message: short, session: "s" });
    assert.deepEqual([answer.reason, answer.lines.length], ["too-short", 0], short);
  }
  assert.equal(asked(), 0, "no short message reached the embedder");
  assert.equal((await cueFor(env, { message: ASK, session: "s" })).reason, "cued", "four content words are enough");
});

test("strict bars: 0.55 passes alone; 0.35 only with a shared rare word; under the bars nothing helps", async () => {
  // The question below names a zeppelin, a harmonica and a banjo; each is held by exactly one memory.
  const strong = await remember("Mara lined the drawer with green felt [c=0.60]");
  const justUnderStrong = await remember("Mara sold the blue bicycle in June [c=0.54]");
  const weakWithWord = await remember("Mara kept a zeppelin ticket from the fair [c=0.40]");
  const weakAtBar = await remember("Mara lost a harmonica on the ferry [c=0.36]");
  const underWeak = await remember("Mara taught nobody the banjo [c=0.34]");
  const message = "Mara zeppelin harmonica banjo and the drawer";
  const answer = await cueFor(env, { message, session: "bars" });
  const rows = answer.lines.map((l) => l.id);
  assert.equal(answer.lines.length, 2, "at most two");
  // Ranked by closeness: the 0.60 first, then the next that passes. 0.54 has no rare word shared with the message and is under 0.55.
  assert.deepEqual(rows, [strong, weakWithWord]);
  assert.ok(!rows.includes(justUnderStrong) && !rows.includes(underWeak));
  // Take the two best away and see what is left: 0.35 with its rare word passes, 0.34 does not.
  forgetAllSeen();
  await t.db.query(`UPDATE observations SET archived_at = now() WHERE id = ANY($1::int[])`, [[strong, weakWithWord]]);
  const rest = await cueFor(env, { message, session: "bars2" });
  assert.deepEqual(rest.lines.map((l) => l.id), [weakAtBar]);
});

test("the floor: a candidate under 0.30 is dropped before the gate sees it", async () => {
  assert.equal(CUE_FLOOR, 0.3);
  await remember("Mara kept a zeppelin ticket from the fair [c=0.29]");
  const answer = await cueFor(env, { message: "Mara zeppelin ticket fair visit", session: "floor" });
  assert.equal(answer.lines.length, 0);
  assert.equal(answer.reason, "nothing-passed");
});

test("the house's numbers are the owner's: strict bars, two lines", () => {
  assert.equal(CUE_GATE_HOUSE.cosineStrong, 0.55);
  assert.equal(CUE_GATE_HOUSE.cosineWeak, 0.35);
  assert.equal(CUE_GATE_HOUSE.maxLines, 2);
  assert.equal(CUE_GATE_HOUSE.minContentWords, 4);
  assert.equal(CUE_BUDGET_MS, 800);
});

test("at most two lines, in order of closeness", async () => {
  const a = await remember("Mara walked the long path to the quarry [c=0.95]");
  const b = await remember("Mara walked the short path to the mill [c=0.80]");
  await remember("Mara walked the middle path to the farm [c=0.70]");
  const answer = await cueFor(env, { message: ASK, session: "two" });
  assert.deepEqual(answer.lines.map((l) => l.id), [a, b]);
  assert.equal(answer.reason, "cued");
});

test("a line is an id, a day and the memory's words cut cleanly, under a header that says whose they are", async () => {
  const long = `${"Mara explained the whole plan for the garden, bed by bed, and what would go where. ".repeat(6)}The end.`;
  const id = await remember(`${long} [c=0.90]`);
  const answer = await cueFor(env, { message: ASK, session: "line" });
  assert.equal(answer.lines.length, 1);
  const [line] = answer.lines;
  assert.equal(line.id, id);
  assert.equal(line.kind, "observation");
  assert.match(line.day ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(line.text.length <= CUE_LINE_CHARS + 1, `the words are about ${CUE_LINE_CHARS} characters, not ${line.text.length}`);
  assert.match(line.text, /(\.|…)$/);
  assert.match(answer.text, /^From your memory \(cue\), not something the person wrote\./);
  assert.match(answer.text, new RegExp(`· observation ${id}, \\d{4}-\\d{2}-\\d{2}: Mara explained`));
  assert.ok(answer.text.split("\n").every((l) => l.length <= 360), "no line runs on");
});

test("a journal is cued as a journal", async () => {
  const id = await journal("Walked to the quarry with Mara and talked about the garden all afternoon [c=0.90]");
  const answer = await cueFor(env, { message: ASK, session: "j" });
  assert.deepEqual(answer.lines.map((l) => [l.kind, l.id, l.day]), [["journal", id, "2026-10-04"]]);
  assert.match(answer.text, new RegExp(`· journal ${id}, 2026-10-04: `));
});

// ---------------------------------------------------------------------------
// Once per session
// ---------------------------------------------------------------------------

test("the same memory is not cued twice in one session, but is in another, and without a session nothing is remembered", async () => {
  const a = await remember("Mara walked the long path to the quarry [c=0.95]");
  const b = await remember("Mara walked the short path to the mill [c=0.80]");
  const first = await cueFor(env, { message: ASK, session: "one" });
  assert.deepEqual(first.lines.map((l) => l.id), [a, b]);
  const second = await cueFor(env, { message: ASK, session: "one" });
  assert.deepEqual(second.lines, [], "both were shown already");
  await remember("Mara walked the middle path to the farm [c=0.70]");
  const third = await cueFor(env, { message: ASK, session: "one" });
  assert.equal(third.lines.length, 1, "a memory not yet shown still can be");
  assert.notEqual(third.lines[0].id, a);
  assert.notEqual(third.lines[0].id, b);
  const other = await cueFor(env, { message: ASK, session: "two" });
  assert.deepEqual(other.lines.map((l) => l.id), [a, b]);
  assert.equal((await cueFor(env, { message: ASK })).lines.length, 2);
  assert.equal((await cueFor(env, { message: ASK })).lines.length, 2, "no session id: nothing to remember it by");
});

test("the seen set expires, is bounded, and is kept per mind", () => {
  forgetAllSeen();
  markSeen("A", "s", ["x"], 1000);
  assert.ok(seenIn("A", "s", 1000 + CUE_SEEN.ttlMs).has("x"), "kept for the whole ttl");
  assert.equal(seenIn("A", "s", 1000 + CUE_SEEN.ttlMs + 1).size, 0, "forgotten after it");
  assert.equal(seenIn("B", "s", 1000).size, 0, "another mind's session of the same name is another set");
  const longA = `${"x".repeat(400)}A`;
  markSeen("A", longA, ["y"], 1000);
  assert.equal(seenIn("A", `${"x".repeat(400)}B`, 1000).size, 0, "two long ids that differ only at the end are two sessions");
  assert.ok(seenIn("A", longA, 1000).has("y"));
  forgetAllSeen();
  for (let i = 0; i < CUE_SEEN.maxSessions + 20; i++) markSeen("A", `s${i}`, ["x"], 2000 + i);
  assert.equal(seenSessionCount(), CUE_SEEN.maxSessions);
  assert.equal(seenIn("A", "s0", 3000).size, 0, "the least recently used went first");
  assert.ok(seenIn("A", `s${CUE_SEEN.maxSessions + 19}`, 3000).has("x"));
  forgetAllSeen();
  markSeen("A", "s", Array.from({ length: CUE_SEEN.maxPerSession + 5 }, (_, i) => `id${i}`), 5);
  assert.equal(seenIn("A", "s", 5).size, CUE_SEEN.maxPerSession);
  assert.ok(!seenIn("A", "s", 5).has("id0") && seenIn("A", "s", 5).has(`id${CUE_SEEN.maxPerSession + 4}`));
  forgetAllSeen();
});

// ---------------------------------------------------------------------------
// What is never cued
// ---------------------------------------------------------------------------

test("superseded, archived, expired and the daemon's own rows are never cued, and nor is a dream", async () => {
  const replacement = await remember("Mara now keeps the buttons in the blue tin [c=0.58]");
  await remember("Mara kept the buttons in the green tin [c=0.95]", { supersededBy: replacement });
  await remember("Mara kept the buttons in the red tin [c=0.94]", { archived: true });
  await remember("Mara kept the buttons in the tan tin [c=0.93]", { expired: true });
  await remember("Mara kept the buttons in a gist of tins [c=0.92]", { source: "consolidated", knownAs: "derived" });
  await remember("Mara kept the buttons in a night reading of tins [c=0.91]", { knownAs: "derived", writtenBy: "daemon:reflection" });
  await remember("Mara kept the buttons in a daemon note of tins [c=0.90]", { knownAs: "derived", writtenBy: "daemon:note" });
  await journal("A reading of the day: buttons in tins and Mara [c=0.89]", "reflection");
  const [dreamVector] = await getEmbeddings(env, ["A dream of Mara and the buttons in tins [c=0.99]"]);
  await vectorUpsert(dbOf(env), [{ id: "dream-77", values: dreamVector, model: modelOfVector(dreamVector), metadata: { source: "dream", content: "A dream of Mara and the buttons in tins" } }]);
  const answer = await cueFor(env, { message: ASK, session: "never" });
  assert.deepEqual(answer.lines.map((l) => l.id), [replacement], "only the live memory of the mind's own");
});

// ---------------------------------------------------------------------------
// Embedding consent
// ---------------------------------------------------------------------------

test("with external_embedding on, the message goes to the embedder once, as a query", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await cueFor(env, { message: ASK, session: "e" });
  assert.deepEqual(calls.filter((c) => c.task === "query"), [{ task: "query", count: 1 }]);
  assert.equal(asked(), 1);
});

test("with external_embedding off it works by words alone and the embedder is never called", async () => {
  const id = await remember("Mara kept a zeppelin ticket from Lisbon in October");
  await remember("Mara bought plums from the market");
  await setSwitch("external_embedding", false);
  // Four words the memory holds, all of them held by it alone: rare. Two shared rare words are the least that passes.
  const answer = await cueFor(env, { message: "zeppelin ticket Lisbon October", session: "w" });
  assert.deepEqual(answer.lines.map((l) => l.id), [id]);
  assert.equal(answer.lines[0].cosine, null, "a word match has no cosine and shows none");
  assert.equal(asked(), 0, "not one call to the embedder for the question");
  // Words held by two memories are not rare, and a cosine-less candidate cannot pass without them.
  await setSwitch("external_embedding", true);
  await remember("Mara kept a zeppelin ticket from Lisbon in October too");
  await setSwitch("external_embedding", false);
  calls = [];
  forgetAllSeen();
  const common = await cueFor(env, { message: "zeppelin ticket Lisbon October", session: "w2" });
  assert.equal(common.lines.length, 0);
  assert.equal(asked(), 0);
});

test("the embedder down is the same: words alone, and no error", async () => {
  const id = await remember("Mara kept a zeppelin ticket from Lisbon in October [c=0.90]");
  queryFails = true;
  const answer = await cueFor(env, { message: "zeppelin ticket Lisbon October", session: "down" });
  assert.deepEqual(answer.lines.map((l) => l.id), [id]);
});

// ---------------------------------------------------------------------------
// The deadline
// ---------------------------------------------------------------------------

test("a cue that cannot finish in its time answers empty, and marks nothing as shown", async () => {
  const id = await remember("Mara kept the green tin of buttons [c=0.90]");
  queryDelay = 400;
  const started = Date.now();
  const late = await cueFor(env, { message: ASK, session: "slow" }, { budgetMs: 60 });
  assert.equal(late.reason, "timeout");
  assert.deepEqual(late.lines, []);
  assert.ok(Date.now() - started < 300, "it answered at the deadline, not when the embedder did");
  // Let the abandoned work finish; it must not have marked the memory as shown.
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(seenIn("SILAS", "slow").size, 0);
  queryDelay = 0;
  assert.deepEqual((await cueFor(env, { message: ASK, session: "slow" })).lines.map((l) => l.id), [id]);
});

// PGlite (one WebAssembly backend) does not enforce statement_timeout, so that a slow statement really is cancelled is
// shown on a real Postgres, when TEIRESIAS_PG_BIN names a bundle; the rest of the bounding is shown on both.
test("the deadline reaches the database: Postgres cancels a slow statement, and nothing of it is left running", { skip: pgSkip() }, async () => {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const real = await startRealPostgres(process.env.TEIRESIAS_PG_BIN!);
  try {
    const started = Date.now();
    await assert.rejects(
      withinDeadline(real.env, started + 250, 250, async (bounded) => dbOf(bounded).many(`SELECT pg_sleep(8) AS slept /* cue-slow-statement */`)),
      /statement timeout/,
    );
    assert.ok(Date.now() - started < 3000, `it ended at the deadline, not after the sleep (${Date.now() - started} ms)`);
    // Look from another connection: is any backend still sleeping on that statement?
    const rows = await dbOf(real.env).many<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity WHERE query LIKE '%cue-slow-statement%' AND pid <> pg_backend_pid() AND state = 'active'`,
    );
    assert.equal(Number(rows[0].n), 0, "no backend is still running it");
  } finally {
    await real.stop();
  }
});

test("with nothing left of the budget the next statement is not sent at all", async () => {
  let sent = 0;
  await assert.rejects(
    withinDeadline(env, Date.now() - 1, 100, async (bounded) => { sent++; return dbOf(bounded).many(`SELECT 1`); }),
    /no time left/,
  );
  assert.equal(sent, 1, "the work was started, its statement was refused");
});

test("a cue that runs out of time inside the database answers empty at the deadline", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const started = Date.now();
  // A budget so small the first statements cannot all be sent.
  const late = await cueFor(env, { message: ASK, session: "tiny" }, { budgetMs: 1 });
  // (A read of the switch that cannot finish reads as off, as every failed read of a switch does.)
  assert.ok(["timeout", "off"].includes(late.reason) && late.lines.length === 0, late.reason);
  assert.ok(Date.now() - started < 1000);
});

test("the message is not left in the shared query cache: asking again embeds it again", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await cueFor(env, { message: ASK, session: "c1" });
  await cueFor(env, { message: ASK, session: "c2" });
  assert.equal(asked(), 2, "the second cue could not find the first one's question in a cache");
  // And a cue that ran out of time inside the embedder does not leave it behind either.
  calls = [];
  queryDelay = 150;
  await cueFor(env, { message: `${ASK} again`, session: "c3" }, { budgetMs: 60 });
  await new Promise((r) => setTimeout(r, 400));
  queryDelay = 0;
  calls = [];
  await cueFor(env, { message: `${ASK} again`, session: "c4" });
  assert.equal(asked(), 1, "embedded afresh");
});

test("rare words are counted on the word index with a cap, and for memories with no vector by a capped pass", async () => {
  await remember("Mara kept a zeppelin ticket from the fair");
  await remember("Mara sold a blue bicycle in June");
  await setSwitch("external_embedding", false);
  await t.db.query(`INSERT INTO observations (entity_id, content, weight) VALUES ($1, 'Mara also kept a zeppelin model on the shelf', 'medium')`, [entityId]);
  const corpus = await wordFrequencies(env, ["zeppelin", "bicycle", "nonexistentword", "mara"]);
  assert.equal(corpus.docFreq.get("zeppelin"), 2, "one memory with a vector and one without");
  assert.equal(corpus.docFreq.get("bicycle"), 1);
  assert.equal(corpus.docFreq.get("nonexistentword"), 0);
  assert.ok((corpus.docFreq.get("mara") ?? 0) >= 3);
  assert.equal(corpus.total, 3);
  // No more than the longest sixteen words are looked up.
  const many = await wordFrequencies(env, Array.from({ length: 40 }, (_, i) => `word${String(i).padStart(2, "0")}${"x".repeat(i % 5)}`));
  assert.ok(many.docFreq.size <= 16);
});

test("any error answers empty, never an exception", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const broken = { ...env, POSTGRES: { connectionString: "postgresql://nobody@127.0.0.1:1/none" } } as unknown as Env;
  const answer = await cueFor(broken, { message: ASK, session: "x" });
  assert.deepEqual([answer.lines.length, answer.reason === "error" || answer.reason === "off"], [0, true]);
});

// ---------------------------------------------------------------------------
// What a cue writes
// ---------------------------------------------------------------------------

/** Every table's rows as text, for a before and after. The cue's daily count (cue_days) is the one table a cue may change, so it is left out here and checked on its own (tests/cue-days.test.ts). */
async function snapshot(): Promise<string> {
  const tables = (await t.db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'cue_days' ORDER BY table_name`)).rows.map((r) => r.table_name);
  const out: string[] = [];
  for (const name of tables) {
    const rows = (await t.db.query<{ r: string }>(`SELECT t::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((r) => r.r);
    out.push(`${name}\n${rows.join("\n")}`);
  }
  return out.join("\n--\n");
}

test("a cue that fires writes nothing: no touch, no surfacing, no receipt, no log, and the message is not stored", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const message = "quixotic marmalade vexillology expedition with Mara";
  const before = await snapshot();
  const spoken: string[] = [];
  const was = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  console.log = console.error = console.warn = console.info = (...a: unknown[]) => { spoken.push(a.map(String).join(" ")); };
  let answer: Awaited<ReturnType<typeof cueFor>>;
  try {
    answer = await cueFor(env, { message, session: "quiet" });
    await cueTalliesSettled();
  } finally {
    Object.assign(console, was);
  }
  assert.equal(answer.reason, "cued", "the cue did fire");
  assert.equal(await snapshot(), before, "no table changed by a single byte");
  assert.ok(!(await snapshot()).toLowerCase().includes("marmalade"), "the message is nowhere in the database");
  assert.ok(!spoken.join("\n").toLowerCase().includes("marmalade"), "and nowhere in the log");
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), env, appHandlers);
}

test("the route: a wrong or missing key is refused, and nothing is cued for it", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  assert.equal((await post({ message: ASK, session: "r" })).status, 401);
  assert.equal((await post({ message: ASK, session: "r" }, { Authorization: "Bearer not-the-key" })).status, 401);
  assert.equal((await post({ message: ASK, session: "r" }, { Authorization: "Basic " + Buffer.from("x:not-the-key").toString("base64") })).status, 401);
  assert.equal(asked(), 0);
  assert.equal(seenIn("SILAS", "r").size, 0);
});

test("the route: the mind's key gets zero to two lines in the answer's shape", async () => {
  const id = await remember("Mara kept the green tin of buttons [c=0.90]");
  const response = await post({ message: ASK, session: "r" }, { Authorization: `Bearer ${KEY}` });
  assert.equal(response.status, 200);
  const body = await response.json() as { reason: string; text: string; lines: Array<{ id: string; kind: string; row: number; day: string; text: string }> };
  assert.equal(body.reason, "cued");
  assert.equal(body.lines.length, 1);
  assert.equal(body.lines[0].row, id);
  assert.equal(body.lines[0].kind, "observation");
  assert.match(body.lines[0].id, /^obs-\d+-\d+$/);
  assert.match(body.text, /^From your memory \(cue\)/);
  // Nothing to say is an ordinary answer, not an error.
  const quiet = await post({ message: "hello there", session: "r" }, { Authorization: `Bearer ${KEY}` });
  assert.equal(quiet.status, 200);
  assert.deepEqual(await quiet.json(), { reason: "too-short", text: "", lines: [] });
});

test("the route: with the switch off the answer is empty", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await setSwitch("cue", false);
  const response = await post({ message: ASK, session: "r" }, { Authorization: `Bearer ${KEY}` });
  assert.deepEqual(await response.json(), { reason: "off", text: "", lines: [] });
});

test("the route: a body that is not { message } is a 400, and a GET is not a cue", async () => {
  const auth = { Authorization: `Bearer ${KEY}` };
  assert.equal((await post("not json", auth)).status, 400);
  assert.equal((await post({ session: "x" }, auth)).status, 400);
  assert.equal((await post([1, 2], auth)).status, 400);
  const huge = JSON.stringify({ message: "word ".repeat(60_000), session: "s" });
  assert.equal((await post(huge, auth)).status, 413, "a body past the cap is refused without being read whole");
  assert.equal((await post(huge, { ...auth, "Content-Length": String(huge.length) })).status, 413, "and by its declared length");
  const get = await fetchWith(new Request("http://localhost/api/cue", { headers: auth }), env, appHandlers);
  assert.notEqual(get.status, 200);
});

// ---------------------------------------------------------------------------
// Cutting
// ---------------------------------------------------------------------------

test("words are cut at the end of a sentence if one falls late enough, else at a word, never inside one", () => {
  assert.equal(cutCleanly("Short and sweet."), "Short and sweet.");
  assert.equal(cutCleanly("  Spaces \n and\tbreaks   collapse. "), "Spaces and breaks collapse.");
  const sentences = `${"First sentence goes here. ".repeat(3)}Second sentence runs on and on past the line and keeps going until it cannot.`;
  const cut = cutCleanly(sentences, 80);
  assert.match(cut, /sentence goes here\.$/);
  const noStops = "word ".repeat(80).trim();
  const words = cutCleanly(noStops, 50);
  assert.ok(words.endsWith("…") && words.length <= 51);
  assert.ok(!/ wor…$/.test(words), "no word cut in two");
  assert.equal(cutCleanly("x".repeat(300), 50), `${"x".repeat(50)}…`, "a word longer than the line is cut where it must be");
  assert.equal(cueText([]), "");
});
