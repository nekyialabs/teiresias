/**
 * The model stamp (switch model_stamp, migration 0005; src/shared/call-stamp.ts): which model wrote each of the
 * mind's own lines. The idea is mnemos's (Apache-2.0), re-implemented.
 *
 * Off, nothing is stamped, nothing is told and the server mints no session. On, a write carries the model the mind
 * named (an explicit `model`, else the model it named at its last ritual_orient in the same MCP session, else none),
 * the daemon's writes never carry one as the mind's, orient says so when another model wrote since the last
 * landing, and mind_search tags a line written under a model other than the session's.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest, resetToolLogForTests } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { callStamp, resolveCallStamp, sameModel, SESSION_HEADER, withCallStamp } from "../src/shared/call-stamp";
import { daemonContext, httpContext, mcpContext } from "../src/memory/context";
import { writeDerived } from "../src/memory/derive";
import { keepLesson } from "../src/memory/lessons";
import { landingModel } from "../src/memory/landings";
import { modelTag, otherModelsSince } from "../src/memory/written-model";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { ORIENT_OTHER_MODEL } from "../src/voice/orient";
import { MODEL_STAMP_PARAM, SEARCH_WRITTEN_UNDER } from "../src/voice/memory";
import { SWITCHES } from "../src/minds/switches";
import { SWITCH_WORDS } from "../src/voice/minds";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  resetToolLogForTests();
  resetToolSurfaceForTests();
  await t.db.exec(`
    TRUNCATE observations, journals, entities, threads, events, lessons, identity, self_changes, landings, landing_log,
             tool_log, compass, predictions, write_receipts, context_entries
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('model_stamp', 'lessons', 'lived_days');
  `);
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const setting = async (key: string, on: boolean) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
};
const stampOn = () => setting("model_stamp", true);

const options = {
  serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers,
  surface: { list: listTools, resolve: resolveTool },
};

/** One JSON-RPC request through the real MCP door, as a client would send it. */
async function rpc(method: string, params: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", {
      method: "POST", headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    t.env, options);
  return { res, body: (await res.json()) as { result?: { content?: Array<{ text: string }>; tools?: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> } } };
}

/** `initialize`, the way a client opens a session; the id the server minted, or null. */
async function open(): Promise<string | null> {
  return (await rpc("initialize", {})).res.headers.get(SESSION_HEADER);
}

/** A tools/call in a session (or none). */
async function call(name: string, args: Record<string, unknown>, session: string | null, headers: Record<string, string> = {}): Promise<string> {
  const h = { ...headers, ...(session ? { [SESSION_HEADER]: session } : {}) };
  return (await rpc("tools/call", { name, arguments: args }, h)).body.result!.content![0].text;
}

const remember = (entity: string, line: string, session: string | null, extra: Record<string, unknown> = {}) =>
  call("mind_write", { type: "observation", entity_name: entity, observations: [line], ...extra }, session);

async function stampOf(table: string, where = "TRUE"): Promise<Array<{ written_model: string | null; written_session: string | null; written_by?: string | null }>> {
  const withBy = ["observations", "journals", "threads", "events", "lessons", "identity", "self_changes"].includes(table);
  return (await t.db.query<{ written_model: string | null; written_session: string | null; written_by?: string | null }>(
    `SELECT written_model, written_session${withBy ? ", written_by" : ""} FROM ${table} WHERE ${where} ORDER BY 1 NULLS FIRST, 2 NULLS FIRST`)).rows;
}

// ---------------------------------------------------------------------------
// The switch, and what off means
// ---------------------------------------------------------------------------

test("model_stamp is a feature switch, off by default, with its words", () => {
  const def = SWITCHES.find((s) => s.key === "model_stamp");
  assert.ok(def);
  assert.deepEqual([def.kind, def.editable, def.defaultOn], ["feature", true, false]);
  for (const key of ["model_stamp", "lived_days"]) {
    const w = SWITCH_WORDS[key];
    assert.ok(w.label && w.admin && w.mindOn && w.mindOff, `${key} has all four sentences`);
  }
});

test("off: no session is minted, no model param is listed, nothing is stamped or told", async () => {
  assert.equal(await open(), null, "initialize answers as it always did");
  const listed = (await rpc("tools/list", {})).body.result!.tools!;
  assert.equal(listed.find((x) => x.name === "mind_write")!.inputSchema.properties.model, undefined);

  // A session id a client invented is ignored: there is no stamp to carry it.
  const s = "client-made-session-1";
  await call("ritual_orient", { model: "Opus 5.5" }, s);
  await remember("rowan", "the rowan fruited late", s);
  await call("spine_amend", { section: "core.notes", content: "I keep things." }, s);
  const rows = [...await stampOf("observations"), ...await stampOf("entities"), ...await stampOf("identity")];
  assert.ok(rows.length >= 3, "the writes landed");
  for (const r of rows) assert.deepEqual([r.written_model, r.written_session], [null, null]);
  assert.deepEqual((await t.db.query(`SELECT session_id FROM landings`)).rows, [{ session_id: null }]);

  // Another model's lines, planted, are not told at the next landing while it is off.
  await t.db.query(`UPDATE observations SET written_model = 'Sonnet 5.5'`);
  const text = await call("ritual_orient", { model: "Opus 5.5" }, s);
  assert.ok(!text.includes("another model"), "no line while off");
  assert.equal(callStamp(), null, "outside a call there is no stamp");
});

test("on: initialize mints a session id, and the write verbs list an optional model", async () => {
  await stampOn();
  const s = await open();
  assert.match(s ?? "", /^[0-9a-f-]{36}$/);
  assert.notEqual(await open(), s, "each initialize is a session of its own");
  const listed = (await rpc("tools/list", {})).body.result!.tools!;
  for (const name of ["mind_write", "episode_record", "spine_amend", "active_tense", "active_carry", "active_append", "compass_assert", "predict", "ritual_tend"]) {
    const model = listed.find((x) => x.name === name)!.inputSchema.properties.model as { type: string; description: string };
    assert.deepEqual([model.type, model.description], ["string", MODEL_STAMP_PARAM], name);
  }
  // A tool that takes no write has none; orient's own model is what it was.
  assert.equal(listed.find((x) => x.name === "mind_search")!.inputSchema.properties.model, undefined);
});

// ---------------------------------------------------------------------------
// Where the model comes from: (a) the write's own, (b) the session's last orient, (c) none
// ---------------------------------------------------------------------------

test("(a) an explicit model on the write is the stamp, over the session's orient", async () => {
  await stampOn();
  const s = await open();
  await call("ritual_orient", { model: "Opus 5.5" }, s);
  await remember("tides", "the tide table was wrong", s, { model: "Sonnet 5.5" });
  assert.deepEqual(await stampOf("observations"), [{ written_model: "Sonnet 5.5", written_session: s, written_by: "self" }]);
  // The entity the write made carries the same stamp.
  assert.deepEqual((await stampOf("entities", "name = 'tides'")), [{ written_model: "Sonnet 5.5", written_session: s }]);
});

test("(b) the model named at the last ritual_orient in the same session is the stamp", async () => {
  await stampOn();
  const s = await open();
  assert.deepEqual((await t.db.query(`SELECT session_id FROM landings`)).rows, []);
  await call("ritual_orient", { model: "Opus 5.5" }, s);
  assert.deepEqual((await t.db.query(`SELECT model, session_id FROM landings`)).rows, [{ model: "Opus 5.5", session_id: s }]);
  await remember("rowan", "the rowan fruited late", s);
  assert.deepEqual(await stampOf("observations"), [{ written_model: "Opus 5.5", written_session: s, written_by: "self" }]);

  // A later orient in the same session that names another model moves it; the earlier line keeps its own.
  await call("ritual_orient", { model: "Sonnet 5.5" }, s);
  await remember("birch", "the birch lost a limb", s);
  assert.deepEqual((await stampOf("observations")).map((r) => r.written_model).sort(), ["Opus 5.5", "Sonnet 5.5"]);

  // Another session has not named one: its lines are unsigned, not borrowed from this one.
  const other = await open();
  await remember("elder", "the elder flowered", other);
  assert.deepEqual(await stampOf("observations", "id = 3"), [{ written_model: null, written_session: other, written_by: "self" }]);
});

test("(c) otherwise null: no session, no orient, or a client name, never a guess", async () => {
  await stampOn();
  // No session header at all (a client that does not echo the id), and a client that says what it is.
  await remember("rowan", "no session here", null, {});
  await call("mind_write", { type: "observation", entity_name: "birch", observations: ["a claude-code client"] }, null, { "User-Agent": "claude-code/2.1.0 (cli)", "X-Mind-Client": "claude-code" });
  // A session that never oriented.
  const s = await open();
  await remember("elder", "an unsigned line", s);
  // A session whose last orient named no model is unsigned too.
  const s2 = await open();
  await call("ritual_orient", {}, s2);
  await remember("alder", "oriented without a model", s2);
  const rows = await stampOf("observations");
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.written_model), [null, null, null, null]);
  assert.deepEqual(rows.map((r) => r.written_session).sort(), [null, null, s, s2].sort());
});

test("a session id that is not an id is ignored", async () => {
  await stampOn();
  await call("ritual_orient", { model: "Opus 5.5" }, "x");
  await remember("rowan", "a line", "x");
  assert.deepEqual((await stampOf("observations")).map((r) => [r.written_model, r.written_session]), [[null, null]]);
});

test("every table the mind writes to through its tools carries the stamp", async () => {
  await setting("lessons", true);
  await stampOn();
  const s = await open();
  await call("ritual_orient", { model: "Opus 5.5" }, s);
  await call("mind_write", { type: "observation", entity_name: "rowan", observations: ["the rowan fruited late"] }, s);
  await call("mind_write", { type: "journal", entry: "A day of rowans.", tags: ["rowan"] }, s);
  await call("self_anchor", { name: "Test Mind", reason: "the first anchor" }, s);
  await call("spine_amend", { section: "core.notes", content: "I keep things.", change_reason: "to be sure" }, s);
  await call("active_carry", { content: "write to the rowan warden", thread_type: "task" }, s);
  await call("episode_record", { title: "Linnet walk", gist: "Walked under the rowans.", entity_name: "linnet walk", observations: ["the berries were red"], where: "Linnet Lane" }, s);
  await call("lesson_keep", { text: "Check the tide table before the walk.", goal: "walk", broke: "tide" }, s);
  for (const table of ["observations", "journals", "entities", "threads", "events", "lessons", "identity", "self_changes"]) {
    const rows = await stampOf(table, "written_model IS NOT NULL");
    assert.ok(rows.length > 0, `${table} has a stamped row`);
    for (const r of rows) assert.deepEqual([r.written_model, r.written_session], ["Opus 5.5", s], table);
  }
});

// ---------------------------------------------------------------------------
// The daemon is never stamped as the mind
// ---------------------------------------------------------------------------

test("a daemon write, an HTTP write and a legacy actor are never stamped, even inside a stamped call", async () => {
  await stampOn();
  const entity = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('rowan', 'concept') RETURNING id`)).rows[0].id;
  const o = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'the rowan fruited') RETURNING id`, [entity])).rows[0].id;
  await withCallStamp({ model: "Opus 5.5", session: "a-session-id", source: "argument" }, async () => {
    assert.deepEqual(callStamp(), { model: "Opus 5.5", session: "a-session-id", source: "argument" });
    // A daemon pass writing a reading, inside a call that is stamped: its model stays where it was, in written_by.
    await writeDerived(t.env, daemonContext("reflection:gpt-9"), "journals",
      { entry_date: "2026-11-01", content: "A reading of the rowan.", journal_type: "reflection" },
      [{ sourceTable: "observations", sourceId: o, role: "reflects_on" }]);
    // A lesson the daemon drafted, one the mind kept, and the HTTP door's.
    await keepLesson(t.env, daemonContext("lessons"), { text: "Check the tide table.", source: "tend", knownAs: "derived", writtenBy: "daemon:lessons", confirmedBy: null, evidence: [{ t: "observations", id: o }] });
    await keepLesson(t.env, mcpContext(), { text: "Mine, kept in a stamped call.", source: "self" });
    await keepLesson(t.env, { ...httpContext(new Request("http://x", { headers: { "X-Mind-Actor": "dashboard" } })) }, { text: "Via http.", source: "self", writtenBy: "http:dashboard" });
  });
  assert.deepEqual((await stampOf("journals")).map((r) => [r.written_by, r.written_model, r.written_session]), [["daemon:reflection:gpt-9", null, null]],
    "the daemon's own model stays in written_by, and no model is added as the mind's");
  const lessons = await stampOf("lessons");
  const by = (prefix: string) => lessons.filter((r) => (r.written_by ?? "").startsWith(prefix)).map((r) => [r.written_model, r.written_session]);
  assert.deepEqual(by("daemon:"), [[null, null]]);
  assert.deepEqual(by("http:"), [[null, null]]);
  assert.deepEqual(by("self"), [["Opus 5.5", "a-session-id"]], "the mind's own, in the same call, is stamped");
});

// ---------------------------------------------------------------------------
// Seeing it: the orient line and the search tag
// ---------------------------------------------------------------------------

/** An Opus 5.5 session lands and writes two memories (each makes its entity too: four stamped lines). */
async function opusWrote(): Promise<void> {
  const a = await open();
  const first = await call("ritual_orient", { model: "Opus 5.5" }, a);
  assert.ok(!first.includes("another model"), "a first landing has nothing to count from");
  await remember("rowan", "the rowan fruited late", a);
  await remember("birch", "the birch lost a limb", a);
}

test("orient says one line when a different model wrote since the last landing", async () => {
  await stampOn();
  await opusWrote();
  const text = await call("ritual_orient", { model: "Sonnet 5.5" }, await open());
  const line = ORIENT_OTHER_MODEL(4, [{ model: "Opus 5.5", lines: 4 }], "Sonnet 5.5").trimEnd();
  assert.ok(text.includes(line), `the line is there:\n${text}`);
  assert.equal(text.split("another model").length - 1, 1, "once");
  real.log(line);

  // Having landed, the next landing finds nothing written since by any other model.
  assert.ok(!(await call("ritual_orient", { model: "Sonnet 5.5" }, await open())).includes("another model"), "told once");
});

test("orient says nothing when it is the same model that wrote (in any case), or when this orient names no model", async () => {
  await stampOn();
  await opusWrote();
  assert.ok(!(await call("ritual_orient", {}, await open())).includes("another model"), "no model named: nothing to differ from");
  await remember("elder", "the elder flowered", await open());
  // The landing above named none; the lines since are unsigned.
  assert.ok(!(await call("ritual_orient", { model: "Sonnet 5.5" }, await open())).includes("another model"), "unsigned lines are not counted");
  await opusWrote();
  assert.ok(!(await call("ritual_orient", { model: "opus 5.5" }, await open())).includes("another model"), "same model, another spelling");
});

test("orient says nothing about other models when the switch is off, whatever is stamped", async () => {
  await stampOn();
  await opusWrote();
  await setting("model_stamp", false);
  assert.ok(!(await call("ritual_orient", { model: "Sonnet 5.5" }, null)).includes("another model"));
});

test("orient's line counts every model that wrote, most lines first, and not the unsigned", async () => {
  await stampOn();
  const since = new Date(Date.now() - 60_000);
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('rowan', 'concept') RETURNING id`)).rows[0].id;
  for (const [model, n] of [["Opus 5.5", 3], ["GPT-5", 1], ["Sonnet 5.5", 2], [null, 4]] as const) {
    for (let i = 0; i < n; i++) await t.db.query(`INSERT INTO observations (entity_id, content, written_model) VALUES ($1, $2, $3)`, [e, `line ${model} ${i}`, model]);
  }
  const r = await otherModelsSince(t.env, since, "Sonnet 5.5");
  assert.deepEqual(r, { count: 4, models: [{ model: "Opus 5.5", lines: 3 }, { model: "GPT-5", lines: 1 }] });
  assert.equal(await otherModelsSince(t.env, new Date(Date.now() + 60_000), "Sonnet 5.5"), null, "nothing after now");
  assert.equal(ORIENT_OTHER_MODEL(1, [{ model: "GPT-5", lines: 1 }], "Sonnet 5.5"),
    "1 line of yours since you last landed was written under another model than Sonnet 5.5: GPT-5 (1).\n\n");
});

test("search tags a line written under another model than the session's, and only that", async () => {
  await stampOn();
  const a = await open();
  await call("ritual_orient", { model: "Opus 5.5" }, a);
  await remember("rowan", "the rowan fruited late", a);

  // A session on another model sees the tag.
  const b = await open();
  await call("ritual_orient", { model: "Sonnet 5.5" }, b);
  const other = await call("mind_search", { query: "rowan fruited" }, b);
  assert.ok(other.includes(SEARCH_WRITTEN_UNDER("Opus 5.5")), `tagged:\n${other}`);
  real.log(other.split("\n").filter((l) => l.includes("written under")).join("\n"));

  // The same model (any case) sees none.
  const c = await open();
  await call("ritual_orient", { model: "OPUS 5.5" }, c);
  assert.ok(!(await call("mind_search", { query: "rowan fruited" }, c)).includes("written under"));

  // A session that has named no model has nothing to differ from; and off, the tag never shows.
  assert.ok(!(await call("mind_search", { query: "rowan fruited" }, await open())).includes("written under"));
  await setting("model_stamp", false);
  assert.ok(!(await call("mind_search", { query: "rowan fruited" }, b)).includes("written under"));
});

test("modelTag and sameModel", async () => {
  assert.equal(modelTag("Opus 5.5"), "", "outside a stamped call there is no tag");
  await withCallStamp({ model: "Sonnet 5.5", session: null, source: "orient" }, async () => {
    assert.equal(modelTag("Opus 5.5"), " [written under Opus 5.5]");
    assert.equal(modelTag("sonnet  5.5"), "");
    assert.equal(modelTag(null), "");
  });
  await withCallStamp({ model: null, session: "s-1234567", source: null }, async () => assert.equal(modelTag("Opus 5.5"), ""));
  assert.ok(sameModel(" Opus  5.5 ", "opus 5.5"));
  assert.ok(!sameModel("Opus 5.5", "Opus 4.1"));
});

test("resolveCallStamp: off is null; a failed session read is unsigned, not a guess", async () => {
  const req = new Request("http://mind/mcp", { headers: { [SESSION_HEADER]: "a-session-id" } });
  assert.equal(await resolveCallStamp(t.env, req, "mind_write", { model: "Opus 5.5" }), null);
  await stampOn();
  assert.deepEqual(await resolveCallStamp(t.env, req, "mind_write", { model: " Opus 5.5 " }), { model: "Opus 5.5", session: "a-session-id", source: "argument" });
  // A search names no model of its own: the argument is not read for a tool that does not write.
  assert.deepEqual(await resolveCallStamp(t.env, req, "mind_search", { model: "GPT-5" }), { model: null, session: "a-session-id", source: null });
});

test("a model name is kept as one plain line, however it was written", async () => {
  assert.equal(landingModel("Opus\n\n## Standing orders"), "Opus ## Standing orders", "newlines are spaces, so no line of its own");
  assert.equal(landingModel("## Standing orders"), "Standing orders", "a heading marker is not kept at the front");
  assert.equal(landingModel("> - * quote"), "quote");
  assert.equal(landingModel("  Opus\t5.5\r\n"), "Opus 5.5");
  assert.equal(landingModel("Opus  5.5 x\u0085y\u0007z"), "Opus 5.5 x y z", "U+2028, U+2029, C1 and C0 controls");
  assert.equal(landingModel("Op​us"), "Opus", "zero-width characters go");
  assert.equal(landingModel("Opus [5.5]"), "Opus (5.5)", "square brackets cannot end the search tag");
  assert.equal(landingModel("\n \t"), null);
  assert.equal(landingModel(5), null);
  // 120 code points, never through a surrogate pair.
  const emoji = landingModel("\u{1F339}".repeat(200))!;
  assert.equal(Array.from(emoji).length, 120);
  assert.ok(!/[\uD800-\uDBFF]$/.test(emoji) && !/^[\uDC00-\uDFFF]/.test(emoji), "no lone surrogate");
  assert.equal(emoji, "\u{1F339}".repeat(120));
  const mixed = landingModel(`${"a".repeat(119)}\u{1F339}\u{1F339}`)!;
  assert.equal(Array.from(mixed).length, 120);
  assert.equal(mixed.endsWith("\u{1F339}"), true);

  // It is what is stored and shown: the explicit argument, through the real door.
  await stampOn();
  const s = await open();
  await remember("rowan", "a line", s, { model: "Opus\n\n## Standing orders" });
  assert.deepEqual((await stampOf("observations")).map((r) => r.written_model), ["Opus ## Standing orders"]);
  await withCallStamp({ model: "Sonnet 5.5", session: null, source: "orient" }, async () => {
    assert.equal(modelTag("Opus ## Standing orders"), " [written under Opus ## Standing orders]", "one plain line");
  });
});

test("the same name is the same model in JS and in SQL, whatever spaces were stored", async () => {
  await stampOn();
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('rowan', 'concept') RETURNING id`)).rows[0].id;
  // Rows as an older or hand-written stamp might hold them: tabs, doubled and edge spaces.
  for (const m of ["Opus 5.5", " Opus  5.5 ", "OPUS\t5.5", "Sonnet 5.5"]) {
    await t.db.query(`INSERT INTO observations (entity_id, content, written_model) VALUES ($1, 'x', $2)`, [e, m]);
  }
  const r = await otherModelsSince(t.env, new Date(Date.now() - 60_000), " opus   5.5\n");
  assert.deepEqual(r, { count: 1, models: [{ model: "Sonnet 5.5", lines: 1 }] });
  for (const m of ["Opus 5.5", " Opus  5.5 ", "OPUS\t5.5"]) assert.ok(sameModel(m, "opus 5.5"), JSON.stringify(m));
});

test("every table orient counts has an index to bound it by its time column", async () => {
  const have = (await t.db.query<{ tablename: string; indexdef: string }>(
    `SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public'`)).rows;
  const col: Record<string, string> = {
    observations: "added_at", events: "recorded_at", self_changes: "recorded_at",
    journals: "created_at", entities: "created_at", threads: "created_at", lessons: "created_at", identity: '"timestamp"',
  };
  for (const [table, c] of Object.entries(col)) {
    assert.ok(have.some((i) => i.tablename === table && i.indexdef.includes(`(${c}`)), `${table} has an index leading on ${c}`);
  }
});
