// The cue's name hint (src/shared/cue-hint.ts, docs/cue.md "The name hint"): a mode of the cue, chosen per mind, that puts one line of
// pointers under a message that names things the mind keeps (name, kind, how much is kept, when last touched) and no memory text.
// A PGlite database with the real migrations, and for the shown log's migration and the whole path also a real Postgres when
// TEIRESIAS_PG_BIN names a bundle. The names here are invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { CUE_HINT_MAX, CUE_HINT_SHOWN_KEEP_DAYS } from "../src/shared/cue-defaults";
import {
  hintFor, hintLogsSettled, hintText, parseAlwaysHere, parseCueMode, pruneCueHintShown, readCueMode, sessionKey,
} from "../src/shared/cue-hint";
import { forgetAllSeen, seenSessionCount } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { CUE_HINT_HEADER, CUE_HINT_ITEM } from "../src/voice/cue";
import type { Env } from "../src/types";
import { pgSkip } from "./helpers/real-pg";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-hint-key";
const MEMORY_WORDS = "ZEBRA-MARKER-4471 the secret words of a memory";

let t: TestDb;
let env: Env;
let restore: () => void = () => undefined;
let embedCalls = 0;
const id: Record<string, number> = {};

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY, MIND_TIMEZONE: "Europe/London" } as unknown as Env;
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_e, texts) { embedCalls += texts.length; return texts.map(() => new Array<number>(768).fill(0)); } },
  });
});
after(async () => { restore(); await t.stop(); });

beforeEach(async () => {
  embedCalls = 0;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await hintLogsSettled();
  await t.db.exec(`DELETE FROM cue_hint_shown; DELETE FROM cue_days; DELETE FROM mind_self; DELETE FROM memory_entities; DELETE FROM entity_aliases; DELETE FROM observations; DELETE FROM journals;
    DELETE FROM entities; DELETE FROM mind_settings WHERE key IN ('cue', 'cue_mode', 'cue_hint_always_here', 'links', 'external_embedding', 'name_allow')`);
  for (const [name, type] of [["Tamsin", "person"], ["Orrin", "place"], ["Bramble", "project"], ["Thistle", "object"], ["Bryce", "self"]] as const) {
    id[name] = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))!.id;
  }
  await setting("cue", true);
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

/** An observation filed on a thing, made at `added` (and edited at `touched`). */
async function keep(thing: string, added: string, extra: { touched?: string; archived?: boolean; supersededBy?: number; words?: string } = {}): Promise<number> {
  return (await dbOf(env).one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, touched_at, archived_at, superseded_by) VALUES ($1, $2, 'medium', $3, $4, $5, $6) RETURNING id`,
    [id[thing], extra.words ?? MEMORY_WORDS, added, extra.touched ?? null, extra.archived ? new Date() : null, extra.supersededBy ?? null],
  ))!.id;
}

function post(body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), env, appHandlers);
}

async function snapshot(): Promise<string> {
  const tables = (await t.db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.table_name);
  const out: string[] = [];
  for (const name of tables) {
    const rows = (await t.db.query<{ r: string }>(`SELECT t::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((r) => r.r);
    out.push(`${name}\n${rows.join("\n")}`);
  }
  return out.join("\n--\n");
}

const shownRows = async (): Promise<Array<{ thing_id: number; session: string | null; opened_at: unknown }>> =>
  (await t.db.query<{ thing_id: number; session: string | null; opened_at: unknown }>(`SELECT thing_id, session, opened_at FROM cue_hint_shown ORDER BY id`)).rows;

// ---------------------------------------------------------------------------

test("the switch: the mode is memory unless the mind's cue_mode says hint, and a junk value or no row is memory", async () => {
  assert.equal(parseCueMode("hint"), "hint");
  assert.equal(parseCueMode("memory"), "memory");
  for (const junk of [undefined, null, "", "HINT", "hints", 1, true, ["hint"], {}]) assert.equal(parseCueMode(junk), "memory");
  assert.equal(await readCueMode(env), "memory", "no row");
  await setting("cue_mode", "hint");
  assert.equal(await readCueMode(env), "hint");
  await setting("cue_mode", "nonsense");
  assert.equal(await readCueMode(env), "memory", "junk is the default");
});

test("default off: a message that names things gets no hint, writes no shown log, and sends nothing to the embedder", async () => {
  await keep("Tamsin", "2026-11-10T12:00:00Z");
  for (const mode of [null, "memory", "nonsense"]) {
    if (mode) await setting("cue_mode", mode);
    const answer = await cueFor(env, { message: "Is Tamsin coming to Orrin on Friday evening?", session: "s-default" });
    assert.ok(answer.lines.every((l) => l.kind !== "hint"), `no hint (mode ${mode})`);
    assert.ok(!answer.text.includes("(cue hint)"));
  }
  await hintLogsSettled();
  assert.deepEqual(await shownRows(), []);
});

test("hint mode: one line of pointers with name, kind, count and last touched; no memory text, no score, no embedder, no search", async () => {
  await setting("cue_mode", "hint");
  await setting("external_embedding", true);
  await keep("Tamsin", "2026-11-03T09:00:00Z");
  await keep("Tamsin", "2026-11-10T12:00:00Z");
  await keep("Tamsin", "2026-11-01T08:00:00Z");
  await keep("Orrin", "2026-10-02T23:30:00Z"); // 00:30 on the 3rd in London
  const answer = await cueFor(env, { message: "Is Tamsin coming to Orrin on Friday evening?", session: "s1" });
  assert.equal(answer.reason, "cued");
  assert.deepEqual(answer.lines.map((l) => [l.kind, l.thing?.name, l.thing?.type, l.thing?.kept, l.day, l.cosine]), [
    ["hint", "Tamsin", "person", 3, "2026-11-10", null],
    ["hint", "Orrin", "place", 1, "2026-10-03", null],
  ]);
  assert.equal(answer.text, `${CUE_HINT_HEADER}· ${CUE_HINT_ITEM("Tamsin", "person", 3, "2026-11-10")}; ${CUE_HINT_ITEM("Orrin", "place", 1, "2026-10-03")}\n`);
  assert.equal(answer.text.trimEnd().split("\n").length, 2, "the header and one line of pointers");
  assert.ok(!answer.text.includes("ZEBRA") && !JSON.stringify(answer).includes("ZEBRA"), "no memory text anywhere in the answer");
  assert.equal(embedCalls, 0, "nothing was sent to the embedder");
});

test("the route answers a hint's lines in the cue's shape (id, kind, row, day, text) with the thing beside", async () => {
  await setting("cue_mode", "hint");
  await keep("Tamsin", "2026-11-10T12:00:00Z");
  const body = await (await post({ message: "what is Tamsin doing today", session: "s-route" })).json() as { reason: string; text: string; lines: Array<Record<string, unknown>> };
  assert.equal(body.reason, "cued");
  assert.ok(body.text.startsWith(CUE_HINT_HEADER));
  assert.deepEqual(body.lines, [{ id: `thing-${id.Tamsin}`, kind: "hint", row: id.Tamsin, day: "2026-11-10", text: CUE_HINT_ITEM("Tamsin", "person", 1, "2026-11-10"), thing: { name: "Tamsin", type: "person", kept: 1 } }]);
});

test("the count is what is live, filed or linked, each memory once; last touched is the newest of those memories' own days", async () => {
  await setting("cue_mode", "hint");
  await setting("links", true);
  const first = await keep("Tamsin", "2026-09-01T10:00:00Z");
  await keep("Tamsin", "2026-09-02T10:00:00Z", { touched: "2026-11-12T09:00:00Z" }); // edited on the 12th
  await keep("Tamsin", "2026-11-14T10:00:00Z", { archived: true });                   // not live
  await keep("Tamsin", "2026-11-14T10:00:00Z", { supersededBy: first });              // not live
  // A journal about Tamsin, and the first observation linked as well as filed: counted once.
  const j = (await dbOf(env).one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-11-05', $1, '2026-11-05T18:00:00Z') RETURNING id`, [MEMORY_WORDS]))!.id;
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, written_by) VALUES ('journals', $1, $2, 'about', 'confirmed', 'self'), ('observations', $3, $2, 'mentions', 'confirmed', 'self'), ('journals', $1, $4, 'about', 'proposed', 'self')`, [String(j), id.Tamsin, String(first), id.Orrin]);
  // A linked row of another kind counts, and gives no date.
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, written_by) VALUES ('threads', 'thread-abc', $1, 'about', 'confirmed', 'self')`, [id.Tamsin]);
  const { things } = await hintFor(env, { message: "Tamsin" });
  assert.deepEqual(things.map((x) => [x.name, x.kept, x.lastTouched]), [["Tamsin", 4, "2026-11-12"]]);
  // With links off, only what is filed on the thing counts.
  await setting("links", false);
  assert.deepEqual((await hintFor(env, { message: "Tamsin" })).things.map((x) => x.kept), [2]);
});

test("at most three, in the order the message first names them (not by name or by amount)", async () => {
  await setting("cue_mode", "hint");
  await keep("Thistle", "2026-11-01T10:00:00Z");
  await keep("Orrin", "2026-11-01T10:00:00Z");
  for (let i = 0; i < 5; i++) await keep("Tamsin", "2026-11-01T10:00:00Z");
  await keep("Bramble", "2026-11-01T10:00:00Z");
  assert.equal(CUE_HINT_MAX, 3);
  const message = "Thistle was by Orrin, then Bramble met Tamsin, then Orrin again";
  const answer = await cueFor(env, { message, session: "s-max" });
  assert.deepEqual(answer.lines.map((l) => l.thing?.name), ["Thistle", "Orrin", "Bramble"]);
  const dry = await hintFor(env, { message });
  assert.deepEqual(dry.skipped.filter((s) => s.reason === "beyond-max").map((s) => s.name), ["Tamsin"]);
});

test("once a thing per session: a thing hinted earlier in the session is not hinted again; another session, and no session, are separate", async () => {
  await setting("cue_mode", "hint");
  for (const name of ["Tamsin", "Orrin", "Bramble", "Thistle"]) await keep(name, "2026-11-01T10:00:00Z");
  const names = async (message: string, session?: string): Promise<Array<string | undefined>> => (await cueFor(env, { message, ...(session ? { session } : {}) })).lines.map((l) => l.thing?.name);
  assert.deepEqual(await names("Tamsin and Orrin", "A"), ["Tamsin", "Orrin"]);
  assert.deepEqual(await names("Orrin and Bramble and Tamsin", "A"), ["Bramble"], "Tamsin and Orrin were hinted; Bramble is new");
  assert.deepEqual(await names("Tamsin again, Thistle too", "A"), ["Thistle"]);
  assert.deepEqual(await names("Tamsin, Orrin, Bramble, Thistle", "A"), [], "all four have been hinted");
  assert.deepEqual(await names("Tamsin and Orrin", "B"), ["Tamsin", "Orrin"], "another session starts again");
  assert.deepEqual(await names("Tamsin", ""), ["Tamsin"]);
  assert.deepEqual(await names("Tamsin"), ["Tamsin"], "a request with no session id remembers nothing");
  // A thing beyond the limit was not shown, so it is not marked: it is hinted when it is next named.
  forgetAllSeen();
  assert.deepEqual(await names("Tamsin Orrin Bramble Thistle", "C"), ["Tamsin", "Orrin", "Bramble"]);
  assert.deepEqual(await names("Thistle and Tamsin", "C"), ["Thistle"]);
});

test("the always here list: names (any case, or an alias) and ids never hint; a junk list is no list", async () => {
  await setting("cue_mode", "hint");
  for (const name of ["Tamsin", "Orrin", "Bramble"]) await keep(name, "2026-11-01T10:00:00Z");
  await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Orrie', $1, 'self')`, [id.Orrin]);
  const message = "Tamsin went to Orrie with Bramble";
  const shown = async (): Promise<string[]> => (await hintFor(env, { message })).things.map((x) => x.name);
  assert.deepEqual(await shown(), ["Tamsin", "Orrin", "Bramble"], "no list");
  await setting("cue_hint_always_here", ["tAMSIN"]);
  assert.deepEqual(await shown(), ["Orrin", "Bramble"], "a name, in any case");
  await setting("cue_hint_always_here", ["Orrin's other name is Orrie", "orrie"]);
  assert.deepEqual(await shown(), ["Tamsin", "Bramble"], "an alias of the thing is the thing");
  await setting("cue_hint_always_here", [id.Bramble, 0, -3, 1.5, null, {}]);
  assert.deepEqual(await shown(), ["Tamsin", "Orrin"], "a thing id");
  await setting("cue_hint_always_here", ["Tamsin", "Orrin", "Bramble"]);
  const answer = await cueFor(env, { message, session: "s-always" });
  assert.equal(answer.reason, "nothing-passed");
  assert.equal(answer.text, "");
  assert.deepEqual((await hintFor(env, { message })).skipped.filter((s) => s.reason === "always-here").map((s) => s.name), ["Tamsin", "Orrie", "Bramble"]);
  for (const junk of ["Tamsin", 7, { Tamsin: true }, true]) {
    await setting("cue_hint_always_here", junk);
    assert.deepEqual(await shown(), ["Tamsin", "Orrin", "Bramble"], `junk ${JSON.stringify(junk)}`);
  }
  assert.deepEqual([...parseAlwaysHere(["Tova Ann", "  tova   ann ", 4, "x"]).names].sort(), ["tova ann", "x"]);
  assert.deepEqual([...parseAlwaysHere(["a", 4, 4.5, -1]).ids], [4]);
});

test("the mind's own self is never hinted, whatever it keeps", async () => {
  await setting("cue_mode", "hint");
  await keep("Bryce", "2026-11-01T10:00:00Z");
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'self')`, [id.Bryce]);
  const result = await hintFor(env, { message: "Bryce told Tamsin about it" });
  assert.deepEqual(result.things.map((x) => x.name), ["Tamsin"]);
  assert.ok(result.skipped.some((s) => s.name === "Bryce" && s.reason === "self"));
});

test("the mind's allow list (name_allow) reaches the hint: a common word it allowed is hinted, by its case rule", async () => {
  await setting("cue_mode", "hint");
  const wren = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Wren', 'person') RETURNING id`))!.id;
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', '2026-11-01T10:00:00Z')`, [wren, MEMORY_WORDS]);
  const before = await hintFor(env, { message: "Wren said hello" });
  assert.deepEqual(before.things.map((x) => x.name), [], "a common word is skipped with no allow list");
  await setting("name_allow", [{ name: "Wren", case: "capital" }]);
  assert.deepEqual((await hintFor(env, { message: "Wren said hello" })).things.map((x) => x.name), ["Wren"]);
  assert.deepEqual((await hintFor(env, { message: "a wren sang" })).things.map((x) => x.name), [], "capital only");
});

test("a thing with nothing kept on it, a message with no names, and an empty message give nothing, and nothing is marked", async () => {
  await setting("cue_mode", "hint");
  await keep("Orrin", "2026-11-01T10:00:00Z", { archived: true });
  assert.equal((await cueFor(env, { message: "Is Thistle at Orrin", session: "s-none" })).reason, "nothing-passed");
  assert.deepEqual((await hintFor(env, { message: "Thistle at Orrin" })).skipped.map((s) => s.reason), ["nothing-kept", "nothing-kept"]);
  assert.equal((await cueFor(env, { message: "nobody here by that name at all today", session: "s-none" })).reason, "nothing-passed");
  assert.equal((await cueFor(env, { message: "   ", session: "s-none" })).reason, "too-short");
  assert.equal(seenSessionCount(), 0);
  await hintLogsSettled();
  assert.deepEqual(await shownRows(), []);
});

test("the cue switch still has to be on: with it off the hint mode answers off and does nothing", async () => {
  await setting("cue_mode", "hint");
  await setting("cue", false);
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  const answer = await cueFor(env, { message: "Tamsin", session: "s-off" });
  assert.equal(answer.reason, "off");
  await hintLogsSettled();
  assert.deepEqual(await shownRows(), []);
});

test("a long name is cut, so a line stays well inside what the hook prints", async () => {
  await t.db.query(`UPDATE entities SET name = $2 WHERE id = $1`, [id.Tamsin, `Tamsin ${"Longname ".repeat(40)}`.trim()]);
  await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Tamsin', $1, 'self')`, [id.Tamsin]);
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  const { things } = await hintFor(env, { message: "Is Tamsin about" });
  assert.ok(things.length === 1 && things[0].name.length <= 80, `cut to 80, was ${things[0]?.name.length}`);
  assert.ok(hintText(things).length < 500);
});

test("the dry run (mode: hint) shows what would print, and why things were left out, and writes and marks nothing", async () => {
  await keep("Tamsin", "2026-11-10T12:00:00Z");
  await keep("Orrin", "2026-11-01T10:00:00Z");
  await keep("Thistle", "2026-11-01T10:00:00Z");
  await setting("cue_hint_always_here", ["Orrin"]);
  // No cue switch and no stored mode are needed: like the dry run, it shows a mind its own memory.
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'cue'`);
  const before = await snapshot();
  const response = await post({ message: "Tamsin, Orrin, Thistle and Bramble", session: "dry-session", dry: true, mode: "hint" });
  assert.equal(response.status, 200);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(body.dry, true);
  assert.equal(body.mode, "hint");
  assert.equal(body.reason, "cued");
  assert.deepEqual(body.would_show, [`thing-${id.Tamsin}`, `thing-${id.Thistle}`]);
  assert.deepEqual(body.things, [
    { id: id.Tamsin, name: "Tamsin", type: "person", kept: 1, last_touched: "2026-11-10" },
    { id: id.Thistle, name: "Thistle", type: "object", kept: 1, last_touched: "2026-11-01" },
  ]);
  assert.deepEqual(body.skipped, [{ name: "Orrin", reason: "always-here" }, { name: "Bramble", reason: "nothing-kept" }]);
  assert.equal(body.text, `${CUE_HINT_HEADER}· ${CUE_HINT_ITEM("Tamsin", "person", 1, "2026-11-10")}; ${CUE_HINT_ITEM("Thistle", "object", 1, "2026-11-01")}\n`);
  assert.ok(!JSON.stringify(body).includes("ZEBRA"));
  await hintLogsSettled();
  await cueTalliesSettled();
  assert.equal(await snapshot(), before, "no table changed by a byte: no shown log, no daily count");
  assert.equal(seenSessionCount(), 0, "no session's seen set was touched");
  // And asked twice, it says the same: it marked nothing seen.
  assert.deepEqual(await (await post({ message: "Tamsin, Orrin, Thistle and Bramble", session: "dry-session", dry: true, mode: "hint" })).json(), body);
});

test("the dry run's mode: memory is the dry run as it was; a bad mode, or the hint with a lane or a pool, is a 400 with a sentence", async () => {
  const memory = await (await post({ message: "Tamsin went to Orrin on Friday evening", dry: true, mode: "memory" })).json() as Record<string, unknown>;
  assert.ok(Array.isArray(memory.candidates) && !("mode" in memory), "the memory dry report");
  const plain = await (await post({ message: "Tamsin went to Orrin on Friday evening", dry: true })).json();
  assert.deepEqual(memory, plain);
  for (const bad of [{ mode: "both" }, { mode: 3 }, { mode: "hint", lanes: "structure" }, { mode: "hint", pool: false }]) {
    const response = await post({ message: "Tamsin", dry: true, ...bad });
    assert.equal(response.status, 400, JSON.stringify(bad));
    assert.match(((await response.json()) as { error: string }).error, /mode|lanes/);
  }
  // A live cue ignores `mode` in the body: the mind's stored mode is the only thing that chooses.
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  const live = await (await post({ message: "Tamsin went to Orrin on Friday evening", mode: "hint" })).json() as { lines: unknown[] };
  assert.deepEqual(live.lines, []);
});

test("the shown log: a row for each hint shown (thing, a hash of the session, time), opened_at empty, and the session id itself is kept nowhere", async () => {
  await setting("cue_mode", "hint");
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  await keep("Orrin", "2026-11-01T10:00:00Z");
  const session = "claude-session-0f3a-visible-id";
  const started = Date.now();
  await cueFor(env, { message: "Tamsin and Orrin", session }, { now: started });
  await cueFor(env, { message: "Tamsin and Orrin again", session }, { now: started + 1000 }); // all seen: no hint, no row
  await cueFor(env, { message: "Tamsin alone", session: "another" }, { now: started + 2000 });
  await cueFor(env, { message: "Tamsin with no session" }, { now: started + 3000 });
  await hintLogsSettled();
  await cueTalliesSettled();
  const rows = await shownRows();
  assert.deepEqual(rows.map((r) => [r.thing_id, r.session]), [
    [id.Tamsin, sessionKey(session)], [id.Orrin, sessionKey(session)], [id.Tamsin, sessionKey("another")], [id.Tamsin, null],
  ]);
  assert.ok(rows.every((r) => r.opened_at === null), "nothing writes opened_at yet");
  assert.match(sessionKey(session)!, /^[0-9a-f]{32}$/);
  assert.equal(sessionKey(""), null);
  const everything = await snapshot();
  assert.ok(!everything.includes(session) && !everything.includes("another"), "no session id is stored");
  assert.ok(!everything.includes("Tamsin and Orrin"), "no message is stored");
  const times = (await t.db.query<{ shown_at: Date }>(`SELECT shown_at FROM cue_hint_shown ORDER BY id`)).rows.map((r) => new Date(r.shown_at).getTime());
  assert.deepEqual(times, [started, started, started + 2000, started + 3000]);
  // A cue that counts is counted as cued as before.
  assert.equal(Number((await t.db.query<{ cued: number }>(`SELECT sum(cued) AS cued FROM cue_days`)).rows[0].cued), 3);
});

test("a shown log that cannot be written changes nothing the person sees", async () => {
  await setting("cue_mode", "hint");
  await keep("Tamsin", "2026-11-01T10:00:00Z");
  await t.db.exec(`ALTER TABLE cue_hint_shown RENAME TO cue_hint_shown_away`);
  const errors: string[] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
  try {
    const answer = await cueFor(env, { message: "Tamsin", session: "s-broken" });
    assert.equal(answer.reason, "cued");
    assert.equal(answer.lines.length, 1);
    await hintLogsSettled();
  } finally {
    console.error = log;
    await t.db.exec(`ALTER TABLE cue_hint_shown_away RENAME TO cue_hint_shown`);
  }
  assert.ok(errors.some((e) => e.includes("hint not logged")), "said by its class");
  assert.ok(errors.every((e) => !e.includes("Tamsin")), "no word in the log");
});

test("the shown log keeps 400 days: older rows are deleted by the night's retention", async () => {
  const now = Date.parse("2026-11-16T10:00:00Z");
  const day = 86_400_000;
  await t.db.query(`INSERT INTO cue_hint_shown (thing_id, shown_at) VALUES ($1, $2), ($1, $3), ($1, $4)`, [id.Tamsin,
    new Date(now - (CUE_HINT_SHOWN_KEEP_DAYS + 1) * day).toISOString(), new Date(now - (CUE_HINT_SHOWN_KEEP_DAYS - 1) * day).toISOString(), new Date(now).toISOString()]);
  assert.equal(await pruneCueHintShown(env, now), 1);
  assert.equal((await shownRows()).length, 2);
});

test("a deleted thing takes its shown rows with it", async () => {
  await t.db.query(`INSERT INTO cue_hint_shown (thing_id) VALUES ($1)`, [id.Thistle]);
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [id.Thistle]);
  assert.deepEqual(await shownRows(), []);
});

test("migration 0018: up, down (refuses while the log has rows), then up again", async () => {
  const up = readFileSync("migrations/postgres/0018_cue_hint_shown.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0018.down.sql", "utf8");
  const had = (await t.db.query<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0018'`)).rows[0];
  assert.ok(had, "applied through the runner");
  const present = async (): Promise<boolean> => (await t.db.query<{ r: unknown }>(`SELECT to_regclass('cue_hint_shown') AS r`)).rows[0].r !== null;
  try {
    assert.ok(await present());
    await t.db.query(`INSERT INTO cue_hint_shown (thing_id, session) VALUES ($1, $2)`, [id.Tamsin, sessionKey("x")]);
    await assert.rejects(t.db.exec(down), /refusing to drop/, "a log with rows is not thrown away by a rollback");
    assert.ok(await present());
    await t.db.exec(`DELETE FROM cue_hint_shown`);
    await t.db.exec(down);
    assert.ok(!(await present()), "down takes the table back");
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0018'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.ok(await present(), "up again");
    await assert.rejects(t.db.query(`INSERT INTO cue_hint_shown (thing_id, session) VALUES ($1, 'not a hash')`, [id.Tamsin]), /check/i);
    await assert.rejects(t.db.query(`INSERT INTO cue_hint_shown (thing_id, shown_at, opened_at) VALUES ($1, now(), now() - interval '1 day')`, [id.Tamsin]), /check/i, "a look cannot come before the showing");
    await assert.rejects(t.db.query(`INSERT INTO cue_hint_shown (thing_id) VALUES (999999)`), /foreign key|violates/i);
  } finally {
    await t.db.exec(`DELETE FROM cue_hint_shown`);
    await t.db.query(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});

// The count and the log on a real Postgres: the SQL of readFacts (a CASE-guarded cast, a UNION of kinds) and the migration, as they run in a house.
test("on a real Postgres: the migration, the pointers' counts and the shown log", { skip: pgSkip() }, async () => {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const real = await startRealPostgres(process.env.TEIRESIAS_PG_BIN!);
  const realEnv = { ...real.env, MIND_API_KEY: "real-key", MIND_TIMEZONE: "Europe/London" } as unknown as Env;
  const q = dbOf(realEnv);
  try {
    assert.equal((await q.one<{ r: unknown }>(`SELECT to_regclass('cue_hint_shown') AS r`))!.r !== null, true, "the migration ran");
    const wren = (await q.one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tamsin', 'person') RETURNING id`))!.id;
    const orrin = (await q.one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Orrin', 'place') RETURNING id`))!.id;
    const obs = (await q.one<{ id: number }>(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, '2026-11-10T12:00:00Z') RETURNING id`, [wren, MEMORY_WORDS]))!.id;
    await q.exec(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, '2026-11-02T12:00:00Z')`, [wren, MEMORY_WORDS]);
    const journal = (await q.one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-11-12', $1, '2026-11-12T12:00:00Z') RETURNING id`, [MEMORY_WORDS]))!.id;
    await q.exec(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb), ('cue', 'true'::jsonb), ('cue_mode', '"hint"'::jsonb)`);
    await q.exec(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, written_by) VALUES
      ('observations', $1, $2, 'mentions', 'confirmed', 'self'), ('journals', $3, $2, 'about', 'confirmed', 'self'), ('threads', 'thread-9x', $2, 'about', 'confirmed', 'self'), ('journals', $3, $4, 'about', 'confirmed', 'self')`,
      [String(obs), wren, String(journal), orrin]);
    const answer = await cueFor(realEnv, { message: "Tamsin, and Orrin too", session: "real-session" });
    assert.deepEqual(answer.lines.map((l) => [l.thing?.name, l.thing?.kept, l.day]), [["Tamsin", 4, "2026-11-12"], ["Orrin", 1, "2026-11-12"]]);
    assert.ok(!answer.text.includes("ZEBRA"));
    await hintLogsSettled();
    assert.equal(Number((await q.one<{ n: string }>(`SELECT count(*) AS n FROM cue_hint_shown`))!.n), 2);
    // The migration's down refuses while the log has rows, and takes the table back when it is empty.
    const down = readFileSync("migrations/postgres/down/0018.down.sql", "utf8");
    await assert.rejects(q.exec(down), /refusing to drop/);
    await q.exec(`DELETE FROM cue_hint_shown`);
    await q.exec(down);
    assert.equal((await q.one<{ r: unknown }>(`SELECT to_regclass('cue_hint_shown') AS r`))!.r, null);
    await q.exec(down);
  } finally {
    await real.stop();
  }
});
