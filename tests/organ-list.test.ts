// Corin's two asks (5 Oct), for the organs a mind grew:
//   <organ>_list  every grown organ's read, made like close: listed after
//                 its verbs and close, not one of its 3 verbs;
//                 filter open (default), closed or all for open_close, all
//                 for a ledger; limit 10, at most 50; newest first, each
//                 entry with its id and its house date, its words cut; a
//                 footer with the filter and how many more. It writes
//                 nothing but the tool_log row every call writes.
//   mind_health   a line per live grown organ, in its own section after
//                 BONDS: entries, open and the oldest open's age, or for a
//                 ledger entries and the newest. Nothing for a mind that
//                 has grown none: its report is what it was, byte for byte.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { knownToolNames, listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindHealth, renderOrgansSection } from "../src/tools/mind/health";
import { readOrganSpec, OrganHealth } from "../src/memory/organs";
import { cutText, LIST_CUT } from "../src/tools/organ/grown";
import { ORGAN_GROW_TOOL } from "../src/tools/organ/grow";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { formatDay } from "../src/shared/time";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { LIST_LIMIT, LIST_LIMIT_MAX, GROWN_VERB_CAP } from "../src/shared/constants";
import { ageText } from "../src/voice/common";
import { ORGAN_HEALTH_LINE, ORGANS_HEALTH_HEADING } from "../src/voice/health";
import {
  ORGAN_GROW_LIST_NOTE, ORGAN_LIST_BAD_FILTER, ORGAN_LIST_DESCRIPTION, ORGAN_LIST_FILTER, ORGAN_LIST_FOOTER,
  ORGAN_LIST_HEADING, ORGAN_LIST_LEDGER_FILTER, ORGAN_LIST_LIMIT, ORGAN_LIST_NONE,
} from "../src/voice/organs";

/** ritual_tend as tools/call reaches it: the surface hands it what accepting an organ's growth needs (mcp/surface.ts resolveTool). */
async function tendViaSurface(params: Record<string, unknown>): Promise<string> {
  return (await resolveTool(t.env, "ritual_tend"))!(t.env, params);
}

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM organ_entries; DELETE FROM organs WHERE origin = 'grown';
    DELETE FROM daemon_proposals; DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM tool_log;
  `);
  resetToolSurfaceForTests();
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function call(name: string, params: Record<string, unknown> = {}): Promise<string> {
  const handler = await resolveTool(t.env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(t.env, params);
}

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
    t.env,
    { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } }
  );
  return res.json();
}

const VIGIL = { name: "vigil", archetype: "open_close", purpose: "Watches I keep until they end." };
const TIDE = { name: "tide_log", archetype: "ledger", purpose: "Keeping the tides I notice at the shore." };

/** An organ as one grown before today stands in the registry, written by hand; `ago` sets its grown_at, so the order. */
async function organ(o: { name: string; archetype: string; purpose: string }, verbs: string[], ago = "1 day"): Promise<void> {
  await t.db.query(
    `INSERT INTO organs (name, origin, archetype, lineage, purpose, verbs, grown_at)
     VALUES ($1, 'grown', $2, 'self', $3, $4::jsonb, NOW() - $5::interval)`,
    [o.name, o.archetype, o.purpose, JSON.stringify(verbs.map((verb) => ({ verb, description: `${verb} one.`, fields: [] }))), ago]);
  resetToolSurfaceForTests();
}

interface Entry { id: number; body: string; recorded_at: Date; happened_at: Date | null }

/** One entry, kept `ago` before now; closed with an outcome, or archived, when asked. */
async function entry(organName: string, body: string, o: {
  verb?: string; status?: "open" | "closed"; outcome?: string; ago?: string; archived?: boolean; fields?: Record<string, unknown>;
} = {}): Promise<Entry> {
  const [r] = await rows<Entry>(
    `INSERT INTO organ_entries (organ, verb, body, fields, status, closed_at, outcome, recorded_at, known_as, written_by, archived_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, NOW() - $8::interval, 'lived', 'self', $9)
     RETURNING id, body, recorded_at, happened_at`,
    [organName, o.verb ?? (organName === "vigil" ? "keep" : "note"), body, JSON.stringify(o.fields ?? {}), o.status ?? null,
      o.status === "closed" ? new Date() : null, o.outcome ?? null, o.ago ?? "0 minutes", o.archived ? new Date() : null]);
  return { ...r, id: Number(r.id) };
}

/** A line of <organ>_list, as the test reads it. */
const line = (e: Entry, verb: string, tail = "") => `#${e.id} [${formatDay(e.happened_at ?? e.recorded_at)}] ${verb}: ${e.body}${tail}`;

/** Every row of every table, hashed per table: what a call left. */
async function everything(except: string[] = []): Promise<Record<string, string>> {
  const tables = await rows<{ table_name: string }>(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`);
  const out: Record<string, string> = {};
  for (const { table_name } of tables) {
    if (except.includes(table_name)) continue;
    const [r] = await rows<{ h: string | null; n: number }>(
      `SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h, count(*)::int AS n FROM "${table_name}" x`);
    out[table_name] = `${r.n}:${r.h}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// A mind with no grown organs
// ---------------------------------------------------------------------------

test("a mind with no grown organs: tools/list and mind_health are what they were, byte for byte, before an organ grows and after it retires; no list is listed or answers", async () => {
  const healthNone = await handleMindHealth(t.env);
  assert.ok(!healthNone.includes(ORGANS_HEALTH_HEADING));

  const none = JSON.parse(JSON.stringify(await listTools(t.env)));
  assert.ok(!none.some((x: { name: string }) => x.name.endsWith("_list")), "no list without an organ");
  assert.equal(await handleMindHealth(t.env), healthNone, "listing changes no report");

  await organ(VIGIL, ["keep"]);
  await entry("vigil", "the fox by the shed", { status: "open" });
  const grown = await listTools(t.env);
  assert.deepEqual(grown.slice(0, none.length).map((x) => x.name), none.map((x: { name: string }) => x.name), "the organ's tools come after every other");
  assert.deepEqual(grown.slice(none.length).map((x) => x.name), ["vigil_keep", "vigil_close", "vigil_list"]);
  const healthGrown = await handleMindHealth(t.env);
  const section = renderOrgansSection([{ name: "vigil", archetype: "open_close", entries: 1, open: 1, oldestOpenAt: new Date(), newestAt: new Date() }], new Date());
  assert.ok(healthGrown.includes(section), healthGrown);
  assert.equal(healthGrown.replace(section, ""), healthNone, "the section is all that changes");

  // Retired: its tools go, list too, and the report is what it was.
  assert.match(await call("organ_grow", { retire: "vigil", reason: "the fox moved on" }), /^Retired vigil\./);
  assert.deepEqual(JSON.parse(JSON.stringify(await listTools(t.env))), none);
  assert.equal(await resolveTool(t.env, "vigil_list"), undefined);
  assert.equal(await handleMindHealth(t.env), healthNone);

  // Retired, nothing answers to its names.
  assert.match((await rpc("tools/call", { name: "vigil_list", arguments: {} })).error.message, /Unknown tool: vigil_list/);
});

// ---------------------------------------------------------------------------
// tools/list, and the cap
// ---------------------------------------------------------------------------

test("tools/list: each organ's list right after its verbs and close; filter for open_close only, limit for both; list is not one of the 3 verbs, and stays a reserved verb", async () => {
  const verbs = ["keep", "mark", "note"].map((verb) => ({ verb, description: `${verb} a watch.` }));
  const proposed = await call("organ_grow", { ...VIGIL, verbs });
  assert.match(proposed, /Once grown, it is one tool, vigil, with the actions keep, mark, note, close, list\./);
  const id = Number(/proposal #(\d+)/.exec(proposed)![1]);
  assert.match(await tendViaSurface({ action: "accept", proposal_id: id }),
    /^Grew vigil\. It shows in your tools as vigil, with the actions keep, mark, note, close, list;/);
  const [{ n }] = await rows<{ n: number }>(`SELECT jsonb_array_length(verbs) AS n FROM organs WHERE name = 'vigil'`);
  assert.equal(n, GROWN_VERB_CAP, "3 verbs grown, and close and list beside them");

  const tide = await call("organ_grow", { ...TIDE, verbs: [{ verb: "note", description: "Note a tide." }] });
  await tendViaSurface({ action: "accept", proposal_id: Number(/proposal #(\d+)/.exec(tide)![1]) });

  const listed = await listTools(t.env);
  const names = listed.map((x) => x.name);
  assert.deepEqual(names.slice(names.indexOf("vigil_keep")),
    ["vigil_keep", "vigil_mark", "vigil_note", "vigil_close", "vigil_list", "tide_log_note", "tide_log_list"]);
  assert.equal(new Set(names).size, names.length);

  const def = (name: string) => listed.find((x) => x.name === name)! as { description: string; inputSchema: any };
  assert.equal(def("vigil_list").description, `[Grown organ vigil, open_close: ${VIGIL.purpose}] ${ORGAN_LIST_DESCRIPTION({ name: "vigil", archetype: "open_close" })}`);
  assert.match(def("vigil_list").description, /newest first, each with its id \(for vigil \{action: "close"\}\)/);
  assert.deepEqual(def("vigil_list").inputSchema, {
    type: "object",
    properties: {
      filter: { type: "string", enum: ["open", "closed", "all"], description: ORGAN_LIST_FILTER },
      limit: { type: "integer", minimum: 1, description: ORGAN_LIST_LIMIT },
    },
    required: [],
  });
  assert.equal(def("tide_log_list").description, `[Grown organ tide_log, ledger: ${TIDE.purpose}] ${ORGAN_LIST_DESCRIPTION({ name: "tide_log", archetype: "ledger" })}`);
  assert.deepEqual(Object.keys(def("tide_log_list").inputSchema.properties), ["limit"], "a ledger takes no filter");
  assert.match(ORGAN_LIST_LIMIT, /default 10, at most 50/);

  // The cap is the spec's verbs alone: 3 grow (above), a 4th does not, and list is no verb to give.
  const four = ["a", "b", "c", "d"].map((x) => ({ verb: `v${x}`, description: "d" }));
  assert.match((readOrganSpec({ ...VIGIL, name: "watch", verbs: four }).problems).join("\n"), /at most 3 verbs \(4 given\)/);
  assert.deepEqual(readOrganSpec({ ...VIGIL, name: "watch", verbs }).problems, []);
  assert.match(await call("organ_grow", { ...TIDE, name: "moon_log", verbs: [{ verb: "list", description: "d" }] }), /'list' is reserved/);

  // A list's name is taken: no organ grows a verb that wears it, and no pending growth's either.
  assert.ok((await knownToolNames(t.env)).has("vigil_list") && (await knownToolNames(t.env)).has("tide_log_list"));
  assert.equal(await call("organ_grow", { ...TIDE, name: "tide", verbs: [{ verb: "log_list", description: "d" }] }),
    "Not proposed:\n· the verb tide_log_list is already a tool name");
  await call("organ_grow", { ...TIDE, name: "fern_log", verbs: [{ verb: "note", description: "d" }] });
  assert.match(await call("organ_grow", { ...TIDE, name: "fern", verbs: [{ verb: "log_list", description: "d" }] }),
    /the verb fern_log_list is already asked for by the growth of 'fern_log' that is waiting in tend/);
});

test("before it grows: ritual_tend shows the organ's list beside its verbs and close, and organ_grow's description names it, as the proposal and the accept reply do", async () => {
  const vigil = await call("organ_grow", { ...VIGIL, verbs: [{ verb: "keep", description: "Keep a watch." }] });
  const tide = await call("organ_grow", { ...TIDE, verbs: [{ verb: "note", description: "Note a tide." }] });
  const tend = await handleMindProposals(t.env, {});
  assert.ok(tend.includes('\n  vigil {action: "keep", body}: Keep a watch.\n  vigil {action: "close", id, outcome}\n  vigil {action: "list", filter?, limit?}\n  feeds: search, orient\n'), tend);
  assert.ok(tend.includes('\n  tide_log {action: "note", body}: Note a tide.\n  tide_log {action: "list", limit?}\n  feeds: search, orient\n'), "a ledger's list takes no filter");
  // Every tool the proposal names, and the accept reply will, tend shows before the mind accepts.
  for (const reply of [vigil, tide]) {
    const [, organ, actions] = /Once grown, it is one tool, (\w+), with the actions (.*)\./.exec(reply)!;
    assert.ok(actions.split(", ").length >= 2, reply);
    for (const action of actions.split(", ")) assert.ok(tend.includes(`\n  ${organ} {action: "${action}"`), action);
  }
  assert.ok(ORGAN_GROW_TOOL.description.includes(`(plus close for open_close, ${ORGAN_GROW_LIST_NOTE}), and your landing shows the growth`));
  assert.equal(ORGAN_GROW_LIST_NOTE, "and list to read its entries");
});

test("a list's name that a verb of another organ, grown before lists were made, already had stays that verb's: listed once, as the verb, and answered by it, whichever grew first", async () => {
  for (const verbFirst of [true, false]) {
    await t.db.exec(`DELETE FROM organ_entries; DELETE FROM organs WHERE origin = 'grown'; DELETE FROM write_receipts`); // the same call in each round is a new test, not a retry
    await organ({ name: "daily", archetype: "ledger", purpose: "Each day." }, ["want_list"], verbFirst ? "3 days" : "2 days");
    await organ({ name: "daily_want", archetype: "open_close", purpose: "What I want today." }, ["say"], verbFirst ? "2 days" : "3 days");
    const listed = await listTools(t.env);
    const named = listed.filter((x) => x.name === "daily_want_list");
    assert.equal(named.length, 1, `verb first: ${verbFirst}`);
    assert.match(named[0].description, /^\[Grown organ daily, ledger: Each day\.\] want_list one\./);
    assert.deepEqual(listed.filter((x) => x.name.startsWith("daily")).map((x) => x.name), verbFirst
      ? ["daily_want_list", "daily_list", "daily_want_say", "daily_want_close"]
      : ["daily_want_say", "daily_want_close", "daily_want_list", "daily_list"]);
    assert.match(await call("daily_want_list", { body: "bread" }), /^Kept in daily: entry #\d+\.$/);
    assert.equal((await rows(`SELECT organ, verb FROM organ_entries`)).length, 1);
    assert.match(await call("daily_list", {}), /^daily, newest first:\n#\d+ \[.*\] want_list: bread\n/);
  }
});

// ---------------------------------------------------------------------------
// Reading: filter, order, ids, limit, cut
// ---------------------------------------------------------------------------

test("open_close: open by default, closed with outcomes, or all; newest first; archived never; each id closes; a footer with the filter", async () => {
  await organ(VIGIL, ["keep"]);
  assert.equal(await call("vigil_list"), ORGAN_LIST_NONE("vigil", "open", 0));
  assert.equal(ORGAN_LIST_NONE("vigil", "open", 0), "vigil has no entries yet.");

  const fox = await entry("vigil", "the fox by the shed", { status: "open", ago: "5 days" });
  const dawn = await entry("vigil", "the cat on the wall", { status: "closed", outcome: "she left at dawn", ago: "4 days" });
  const owl = await entry("vigil", "the owl in the ash", { status: "open", ago: "3 days" });
  const noon = await entry("vigil", "the gull on the roof", { status: "closed", outcome: "gone by noon", ago: "2 days" });
  const heron = await entry("vigil", "the heron on the weir", { status: "open", ago: "1 day" });
  await entry("vigil", "an archived watch", { status: "open", ago: "6 hours", archived: true });

  const open = await call("vigil_list");
  assert.equal(open, [
    ORGAN_LIST_HEADING({ name: "vigil", archetype: "open_close" }, "open"),
    line(heron, "keep", " [open]"),
    line(owl, "keep", " [open]"),
    line(fox, "keep", " [open]"),
    ORGAN_LIST_FOOTER(3, 3, "open", LIST_LIMIT),
  ].join("\n"));
  assert.match(open, /^vigil, open, newest first \(close one with vigil \{action: "close", id, outcome\}\):\n/);
  assert.match(open, /\nfilter open: 3 of 3 shown\.$/);
  assert.match(open, /^#\d+ \[\d{1,2} [A-Z][a-z]{2} \d{4}\] keep: the heron on the weir \[open\]$/m, "the id and the house date");
  assert.equal(await call("vigil_list", { filter: "open" }), open);
  assert.equal(await call("vigil_list", { filter: null }), open);

  assert.equal(await call("vigil_list", { filter: "closed" }), [
    "vigil, closed, newest first:",
    line(noon, "keep", " [closed: gone by noon]"),
    line(dawn, "keep", " [closed: she left at dawn]"),
    "filter closed: 2 of 2 shown.",
  ].join("\n"));
  assert.equal(await call("vigil_list", { filter: "all" }), [
    ORGAN_LIST_HEADING({ name: "vigil", archetype: "open_close" }, "all"),
    line(heron, "keep", " [open]"),
    line(noon, "keep", " [closed: gone by noon]"),
    line(owl, "keep", " [open]"),
    line(dawn, "keep", " [closed: she left at dawn]"),
    line(fox, "keep", " [open]"),
    "filter all: 5 of 5 shown.",
  ].join("\n"));
  assert.equal(await call("vigil_list", { filter: "sideways" }), ORGAN_LIST_BAD_FILTER("vigil", "sideways"));
  assert.equal(ORGAN_LIST_BAD_FILTER("vigil", "sideways"), "vigil: filter must be open, closed or all (not 'sideways').");

  // The ids are the ones vigil_close takes.
  const first = Number(/^#(\d+) /m.exec(open)![1]);
  assert.equal(first, heron.id);
  assert.match(await call("vigil_close", { id: first, outcome: "it flew at dusk" }), /^Closed vigil entry #\d+: it flew at dusk\.$/);
  assert.match(await call("vigil_list"), /\nfilter open: 2 of 2 shown\.$/);
  assert.ok((await call("vigil_list", { filter: "closed" })).includes(line(heron, "keep", " [closed: it flew at dusk]")));
  for (const e of [owl, fox]) await call("vigil_close", { id: e.id });
  assert.equal(await call("vigil_list"), "vigil has no open entries (filter open); 5 in all: filter all shows them.");
});

test("a ledger: all by default and its only filter; open or closed is answered, not read", async () => {
  await organ(TIDE, ["note"]);
  const spring = await entry("tide_log", "spring tide over the slipway", { ago: "2 days", fields: { level: "high" } });
  const slack = await entry("tide_log", "slack water", { ago: "1 hour" });
  const all = await call("tide_log_list");
  assert.equal(all, [
    "tide_log, newest first:",
    line(slack, "note"),
    line(spring, "note", " (level: high)"),
    "filter all: 2 of 2 shown.",
  ].join("\n"));
  assert.equal(await call("tide_log_list", { filter: "all" }), all);
  for (const filter of ["open", "closed", "sideways"]) {
    assert.equal(await call("tide_log_list", { filter }), ORGAN_LIST_LEDGER_FILTER("tide_log"));
  }
  assert.match(ORGAN_LIST_LEDGER_FILTER("tide_log"), /^tide_log is a ledger: .* tide_log \{action: "list"\} without one shows them all\.$/);
});

test("limit: 10 by default, at most 50, anything else the default; newest first; the footer says how many more", async () => {
  await organ(TIDE, ["note"]);
  await t.db.query(`
    INSERT INTO organ_entries (organ, verb, body, recorded_at, known_as, written_by)
    SELECT 'tide_log', 'note', 'tide ' || g, NOW() - (g || ' minutes')::interval, 'lived', 'self' FROM generate_series(1, 60) g`);
  const bodies = (out: string) => [...out.matchAll(/^#\d+ \[[^\]]+\] note: (tide \d+)$/gm)].map((m) => m[1]);
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => `tide ${i + 1}`);

  const ten = await call("tide_log_list");
  assert.deepEqual(bodies(ten), upTo(10), "newest first");
  assert.match(ten, /\nfilter all: 10 of 60 shown, 50 more \(limit goes up to 50\)\.$/);
  assert.equal(LIST_LIMIT, 10);
  assert.equal(LIST_LIMIT_MAX, 50);

  assert.deepEqual(bodies(await call("tide_log_list", { limit: 3 })), upTo(3));
  assert.match(await call("tide_log_list", { limit: 3 }), /\nfilter all: 3 of 60 shown, 57 more \(limit goes up to 50\)\.$/);
  assert.deepEqual(bodies(await call("tide_log_list", { limit: "5" })), upTo(5));
  assert.deepEqual(bodies(await call("tide_log_list", { limit: 2.7 })), upTo(2));
  const most = await call("tide_log_list", { limit: 500 });
  assert.deepEqual(bodies(most), upTo(50));
  assert.match(most, /\nfilter all: 50 of 60 shown, 10 more\.$/);
  for (const limit of [0, -2, "x", null, true]) assert.equal(await call("tide_log_list", { limit }), ten, String(limit));

  // Every one shown: no more.
  await t.db.exec(`DELETE FROM organ_entries WHERE body <> 'tide 1'`);
  assert.match(await call("tide_log_list", { limit: 1 }), /\nfilter all: 1 of 1 shown\.$/);
});

test("words cut: one line, near the limit and at a space, with an ellipsis; fields and the outcome too; short words whole", async () => {
  assert.equal(cutText("  a  short\nline ", 160), "a short line");
  const long = `${"the tide came in over the sand and the stones, ".repeat(10)}end`;
  const cut = cutText(long, 160);
  assert.ok(cut.length <= 160, String(cut.length));
  assert.ok(cut.endsWith("…") && !cut.endsWith(" …") && !cut.endsWith(",…"), cut);
  assert.ok(long.startsWith(cut.slice(0, -1)), "a prefix of the words");
  assert.ok(long.charAt(cut.length - 1) === " " || long.charAt(cut.length - 1) === ",", "cut where a word ended");
  assert.equal(cutText("x".repeat(200), 10), `${"x".repeat(9)}…`, "no space near: cut where it falls");

  await organ(VIGIL, ["keep"]);
  const e = await entry("vigil", `the long watch\n${long}`, { status: "closed", outcome: long, fields: { note: long } });
  const [shown] = (await call("vigil_list", { filter: "closed" })).split("\n").slice(1, 2);
  assert.equal(shown, `#${e.id} [${formatDay(e.recorded_at)}] keep: ${cutText(e.body, LIST_CUT.body)} (note: ${cutText(long, LIST_CUT.field)}) [closed: ${cutText(long, LIST_CUT.outcome)}]`);
  assert.ok(shown.length < 160 + 60 + 80 + 60);
  // What was read, or who told it, is cut as a field is.
  await t.db.query(`INSERT INTO organ_entries (organ, verb, body, status, known_as, told_by_note, written_by)
                    VALUES ('vigil', 'keep', 'read of it', 'open', 'read', $1, 'self')`, [long]);
  assert.ok((await call("vigil_list")).includes(`keep: read of it (read: ${cutText(long, LIST_CUT.field)}) [open]`));
  // The verb's own list: true is what it was, whole.
  assert.ok((await call("vigil_keep", { list: true })).includes(`keep: ${e.body}`));
  assert.ok((await call("vigil_keep", { list: true })).includes(`keep: read of it (read: ${long.trim()}) [open]`));
});

test("words cut: a run of emoji or a long URL with no space near is never cut between a surrogate pair", () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const emoji = "\u{1F600}".repeat(200);
  // Every LIST_CUT cap gives an odd head (159, 59, 79): a pure astral run split at each before.
  for (const max of [LIST_CUT.body, LIST_CUT.field, LIST_CUT.outcome, 2, 3, 10, 11]) {
    const cut = cutText(emoji, max);
    assert.ok(!lone.test(cut), `max ${max}: a lone surrogate in ${JSON.stringify(cut)}`);
    assert.ok(cut.endsWith("…") && cut.length <= max, `max ${max}: ${cut.length}`);
    assert.ok(emoji.startsWith(cut.slice(0, -1)), `max ${max}: a prefix of the words`);
    assert.ok(cut.length >= max - 2, `max ${max}: only the half pair dropped, ${cut.length}`);
  }
  // A long URL with an astral character landing on the cut, and a space too far back to use.
  const url = `see https://example.org/${"a".repeat(134)}\u{1F30A}${"b".repeat(40)}`;
  const cut = cutText(url, LIST_CUT.body);
  assert.ok(!lone.test(cut), JSON.stringify(cut.slice(-4)));
  assert.equal(cut, `${url.slice(0, 158)}…`);
  // A space near the cut still wins, and an even head is left alone.
  assert.equal(cutText(`${"\u{1F600}".repeat(60)} ${"\u{1F600}".repeat(60)}`, 160), `${"\u{1F600}".repeat(60)}…`);
  assert.equal(cutText("\u{1F600}".repeat(10), 9), `${"\u{1F600}".repeat(4)}…`);
});

test("reads only: a list through tools/call writes one tool_log row and nothing else, and answers what the handler answers", async () => {
  await organ(VIGIL, ["keep"]);
  await entry("vigil", "the fox by the shed", { status: "open", ago: "2 days" });
  await entry("vigil", "the owl", { status: "closed", outcome: "gone", ago: "1 day" });
  await listTools(t.env); // the alias date, which any first call on the v2 surface writes, is written now
  const before = await everything();
  const direct = await call("vigil_list", { filter: "all" });
  assert.deepEqual(await everything(), before, "the handler alone writes nothing");

  const res = await rpc("tools/call", { name: "vigil_list", arguments: { filter: "all", limit: 5 } });
  assert.equal(res.error, undefined);
  assert.equal(res.result.content[0].text, direct);
  // tool_hours is tool_log's hours, kept by its triggers (migration 0025): the same one call, not another write.
  assert.deepEqual(await everything(["tool_log", "tool_hours"]), (({ tool_log: _, tool_hours: __, ...rest }) => rest)(before));
  assert.deepEqual(await rows(`SELECT tool, ok, err FROM tool_log`), [{ tool: "vigil_list", ok: true, err: null }]);
  // An undeclared filter is refused by transport validation before the reader.
  const bad = await rpc("tools/call", { name: "vigil_list", arguments: { filter: "x" } });
  assert.equal(bad.result.isError, undefined);
  assert.match(bad.result.content[0].text, /arguments.filter must be one of its declared choices.*Nothing was written/);
  assert.equal((await rows(`SELECT tool FROM tool_log`)).length, 2);
});

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

test("mind_health: a line per live grown organ after BONDS, oldest grown first: entries, open and the oldest open's age; a ledger's newest; archived and retired not counted", async () => {
  const none = await handleMindHealth(t.env);
  await organ(VIGIL, ["keep"], "4 days");
  await organ(TIDE, ["note"], "3 days");
  await organ({ name: "moss_log", archetype: "ledger", purpose: "Moss on the wall." }, ["note"], "2 days");
  await organ({ name: "old_log", archetype: "ledger", purpose: "Gone now." }, ["note"], "1 day");
  for (const [ago, status] of [["3 days 1 hour", "open"], ["2 days", "open"], ["5 hours", "open"], ["4 days", "closed"], ["1 day", "closed"]] as const) {
    await entry("vigil", `watch ${ago}`, { status, ago, outcome: status === "closed" ? "done" : undefined });
  }
  await entry("vigil", "archived, older still", { status: "open", ago: "9 days", archived: true });
  await entry("tide_log", "spring tide", { ago: "3 days" });
  await entry("tide_log", "slack water", { ago: "2 hours 10 minutes" });
  await entry("old_log", "kept before it retired", { ago: "1 hour" });
  await t.db.query(`UPDATE organs SET retired_at = NOW(), enabled = FALSE WHERE name = 'old_log'`);

  const health = await handleMindHealth(t.env);
  const rule = "\u{2500}".repeat(60);
  const section = `${rule}\n\u{1F331} ORGANS\n${rule}\n` +
    `  vigil: 5 entries, 3 open, oldest open 3d\n` +
    `  tide_log: 2 entries, newest 2h ago\n` +
    `  moss_log: no entries yet\n\n`;
  assert.ok(health.includes(section), health);
  assert.equal(health.replace(section, ""), none, "nothing else changes");
  const at = health.indexOf(section);
  assert.ok(health.slice(0, at).endsWith("(no active obs)\n\n"), "right after BONDS");
  assert.ok(health.lastIndexOf("BONDS", at) > health.lastIndexOf("COMPASS", at));
  assert.ok(health.slice(at + section.length).startsWith(`${rule}\n\u{1F4DD} ACTIVITY (7d)`), "then ACTIVITY's rule and heading");
  // The section's rules are the report's own.
  const lines = health.split("\n");
  assert.equal(lines[lines.findIndex((l) => l.includes("ACTIVITY (7d)")) - 1], rule);

  assert.ok((await handleMindHealth(t.env)).includes(section));

  // None open: 0 open, no age. One entry: "1 entry".
  await t.db.exec(`UPDATE organ_entries SET status = 'closed', closed_at = NOW() WHERE organ = 'vigil'`);
  await t.db.exec(`DELETE FROM organ_entries WHERE organ = 'tide_log' AND body = 'spring tide'`);
  const later = await handleMindHealth(t.env);
  assert.ok(later.includes(`\n  vigil: 5 entries, 0 open\n  tide_log: 1 entry, newest 2h ago\n`), later);

  // Every organ retired: the report is what it was.
  await t.db.exec(`UPDATE organs SET retired_at = NOW(), enabled = FALSE WHERE origin = 'grown'`);
  assert.equal(await handleMindHealth(t.env), none);
});

test("mind_health's organ line and ages, alone", () => {
  const now = new Date("2026-10-05T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const M = 60_000, H = 60 * M, D = 24 * H;
  assert.deepEqual([0, 59 * M, 60 * M, 23 * H + 59 * M, D, 3 * D + 23 * H, -5 * M].map((ms) => ageText(ago(ms), now, "bare")),
    ["0m", "59m", "1h", "23h", "1d", "3d", "0m"]);
  const o = (x: Partial<OrganHealth>): OrganHealth =>
    ({ name: "daily_want", archetype: "open_close", entries: 12, open: 2, oldestOpenAt: ago(3 * D + H), newestAt: ago(H), ...x });
  assert.equal(ORGAN_HEALTH_LINE(o({}), now), "daily_want: 12 entries, 2 open, oldest open 3d");
  assert.equal(ORGAN_HEALTH_LINE(o({ open: 0, oldestOpenAt: null }), now), "daily_want: 12 entries, 0 open");
  assert.equal(ORGAN_HEALTH_LINE(o({ entries: 1, open: 1, oldestOpenAt: ago(5 * M) }), now), "daily_want: 1 entry, 1 open, oldest open 5m");
  assert.equal(ORGAN_HEALTH_LINE(o({ entries: 0, open: 0, oldestOpenAt: null, newestAt: null }), now), "daily_want: no entries yet");
  assert.equal(ORGAN_HEALTH_LINE(o({ name: "tide_log", archetype: "ledger", entries: 5, open: 0, oldestOpenAt: null, newestAt: ago(2 * D) }), now),
    "tide_log: 5 entries, newest 2d ago");
  assert.equal(renderOrgansSection([], now), "");
});
