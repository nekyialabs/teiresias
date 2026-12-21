// The organs registry, organ_grow through ritual_tend, and tools/list as a
// function of the tenant. tools/list is the contract: the names and
// definitions pinned in tests/fixtures/tools-list.json, with the drive verbs
// hidden only where a mind has no drives, organ_grow added, and each grown
// organ's verbs. A grown organ writes organ_entries and nothing else, shows
// in search and in orient ("Grew: ..."), and never feeds dreams.
//
// To change a definition on purpose: UPDATE_FIXTURES=1 npm test, then read
// the diff of the fixture.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest, isRefusal } from "../src/mcp/protocol";
import { limitInput } from "../src/mcp/input-limits";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import {
  ABOUT_VERBS, aboutTools, BECAUSE_VERBS, DRIVE_VERBS, forgettingTools, gistTools, knownToolNames, linksTools, listTools,
  resetToolSurfaceForTests, resolveTool,
} from "../src/mcp/surface";
import { MIND_LINK_TOOL } from "../src/tools/mind/link";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindSearch } from "../src/tools/mind/search";
import { ORGAN_GROW_TOOL } from "../src/tools/organ/grow";
import { handleGraphSurvey } from "../src/tools/graph/survey";
import { handleGraphWalk } from "../src/tools/graph/walk";
import { handleWeatherTrend } from "../src/tools/weather/trend";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handlePredictOpen } from "../src/tools/predict/open";
import { httpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env, MCPToolDefinition } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { TEND_GISTS_CONTENT, TEND_GISTS_DESCRIPTION } from "../src/voice/tend";

/** ritual_tend as tools/call reaches it: the surface hands it what accepting an organ's growth needs (mcp/surface.ts resolveTool). */
async function tendViaSurface(params: Record<string, unknown>): Promise<string> {
  return (await resolveTool(t.env, "ritual_tend"))!(t.env, params);
}

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM organ_entries; DELETE FROM organs WHERE origin = 'grown';
    DELETE FROM daemon_proposals; DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM drives;
    DELETE FROM compass_provenance; DELETE FROM compass; DELETE FROM predictions; DELETE FROM observations;
    DELETE FROM events; DELETE FROM affect; DELETE FROM entities;
    DELETE FROM mind_settings WHERE key IN ('tool_aliases', 'links', 'forgetting', 'lessons', 'thread_areas');
  `);
  resetToolSurfaceForTests();
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function count(table: string): Promise<number> {
  return (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
    t.env,
    { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } }
  );
  return res.json();
}

/** What a mind with no drives walked in is listed for `registry`: the drive verbs hidden, organ_grow after mind_health. */
function served(registry: MCPToolDefinition[]): MCPToolDefinition[] {
  const out: MCPToolDefinition[] = [];
  for (const x of registry) {
    if ((DRIVE_VERBS as readonly string[]).includes(x.name)) continue;
    out.push(x);
    if (x.name === "mind_health") out.push(ORGAN_GROW_TOOL);
  }
  return out;
}

const param = (tools: MCPToolDefinition[], tool: string, p: string) =>
  (tools.find((x) => x.name === tool)!.inputSchema as any).properties[p];

const setting = async (key: string, value: unknown) => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
  resetToolSurfaceForTests();
};

const TIDE = {
  name: "tide_log",
  archetype: "ledger",
  purpose: "Keeping the tides I notice at the shore.",
  verbs: [{
    verb: "note",
    description: "Note a tide.",
    fields: [
      { name: "level", type: "enum", enum: ["high", "low"], required: true },
      { name: "place", type: "entity" },
      { name: "height", type: "number" },
    ],
  }],
};

async function grow(spec: Record<string, unknown> = TIDE): Promise<number> {
  const reply = await call("organ_grow", spec);
  const id = Number(/proposal #(\d+)/.exec(reply)?.[1]);
  assert.ok(id, reply);
  return id;
}

// ---------------------------------------------------------------------------

const FIXTURE = join(__dirname, "fixtures", "tools-list.json");

test("tools/list is the contract: the definitions pinned in tests/fixtures/tools-list.json, in that order", async () => {
  const listed = JSON.parse(JSON.stringify(await listTools(t.env))) as MCPToolDefinition[];
  if (process.env.UPDATE_FIXTURES) writeFileSync(FIXTURE, JSON.stringify(listed, null, 1) + "\n");
  const pinned = JSON.parse(readFileSync(FIXTURE, "utf8")) as MCPToolDefinition[];
  assert.deepEqual(listed.map((x) => x.name), pinned.map((x) => x.name));
  assert.deepEqual(listed, pinned);
  assert.equal(listed.length, 44, "42, the want and joy verbs listed without drives (27 Nov 2026), less mind_store_image (removed 27 Nov 2026)");
  assert.equal(new Set(listed.map((x) => x.name)).size, listed.length);
  for (const x of listed) {
    assert.ok(x.description.length > 0, x.name);
    assert.equal(x.inputSchema.type, "object", x.name);
  }
  // The same through the protocol.
  assert.deepEqual((await rpc("tools/list")).result.tools, pinned);
});

test("the verbs that absorbed others list their modes and parameters, and say so", async () => {
  const tools = await listTools(t.env);
  const look = tools.find((x) => x.name === "graph_look")!;
  assert.deepEqual(param(tools, "graph_look", "mode").enum, ["look", "walk", "survey"]);
  assert.deepEqual(param(tools, "graph_look", "view").enum, ["sparse", "disconnected", "hubs", "empty", "connections"]);
  assert.ok(param(tools, "graph_look", "entity_type") && param(tools, "graph_look", "limit"));
  assert.deepEqual((look.inputSchema as any).required, []);
  assert.match(look.description, /mode look \(default\).*mode walk:.*mode survey:/);

  for (const p of ["event_id", "person", "place", "query", "start_date", "end_date", "n_results"]) {
    assert.ok(param(tools, "episode_recall", p), p);
  }
  assert.match(tools.find((x) => x.name === "episode_recall")!.description, /With query, trace a theme through time/);

  assert.ok(param(tools, "weather_notice", "days"));
  assert.match(tools.find((x) => x.name === "weather_notice")!.description, /With days, the trend over those days instead/);

  assert.deepEqual(param(tools, "compass_assert", "kind").enum, ["value", "belief", "ideology", "boundary", "commitment"]);
  assert.ok(param(tools, "compass_assert", "weight"));
  assert.deepEqual((tools.find((x) => x.name === "compass_assert")!.inputSchema as any).required, []);
  assert.match(tools.find((x) => x.name === "compass_assert")!.description, /With no compass_id, but content and kind, and no row with that content \(in any case\)/);

  assert.ok(param(tools, "predict", "limit"));
  assert.deepEqual((tools.find((x) => x.name === "predict")!.inputSchema as any).required, []);
  assert.match(tools.find((x) => x.name === "predict")!.description, /Called with no claim, lists the open predictions/);

  // The parameters only the current readers act on.
  assert.deepEqual(param(tools, "mind_search", "how_known").enum, ["lived", "told", "read", "inferred", "derived", "unknown"]);
  assert.match(param(tools, "mind_search", "date_from").description, /never date_from/);

  // ritual_tend carries the two kinds only the mind disposes of.
  assert.match(tools.find((x) => x.name === "ritual_tend")!.description, /organ_growth.*event_gather/);
  assert.ok(param(tools, "ritual_tend", "title") && param(tools, "ritual_tend", "gist"));

  // No description points at a name that can no longer be called.
  assert.doesNotMatch(JSON.stringify(tools), /\(was |episode_thread_back|graph_walk|graph_survey|weather_trend|compass_create|predict_open/);

  // The image tool is removed until images are rebuilt (27 Nov 2026), and no tool offers an image door.
  assert.equal(tools.find((x) => x.name === "mind_store_image"), undefined);
  assert.doesNotMatch(JSON.stringify(tools), /image_id|mind_store_image/);
});

test("the six retired names are gone: unlisted, unknown to tools/call, nothing recorded for them", async () => {
  const RETIRED = ["graph_walk", "graph_survey", "episode_thread_back", "weather_trend", "compass_create", "predict_open"];
  const names = (await listTools(t.env)).map((x) => x.name);
  for (const name of RETIRED) {
    assert.ok(!names.includes(name), name);
    assert.ok(!TOOLS.some((x) => x.name === name), name);
    assert.equal(name in mcpToolHandlers, false, name);
    assert.equal(await resolveTool(t.env, name), undefined, name);
    assert.ok(!(await knownToolNames(t.env)).has(name), name);
    assert.match((await rpc("tools/call", { name, arguments: {} })).error.message, new RegExp(`Unknown tool: ${name}`));
  }
  assert.equal(await count(`mind_settings WHERE key = 'tool_aliases'`), 0);
});

test("a mind with no switches and no drives: TOOLS with the drive verbs but drive_walk_in hidden, organ_grow after mind_health", async () => {
  const listed = await listTools(t.env);
  assert.deepEqual(listed, served(TOOLS));
  const names = listed.map((x) => x.name);
  for (const verb of DRIVE_VERBS) assert.ok(!names.includes(verb), verb);
  assert.ok(names.includes("drive_walk_in") && names.includes("organ_grow") && names.includes("self_mark"));
  assert.equal(names[names.indexOf("mind_health") + 1], "organ_grow");
  assert.equal(names.length, TOOLS.length + 1 - 6);
  // A want and a joy are the mind's own ledger, drives or not (audit 27 Nov 2026): listed before any drive is walked in.
  for (const verb of ["quietly_want", "want_met", "small_joy"]) assert.ok(names.includes(verb), verb);
  // Hidden, not removed: still callable.
  // ritual_tend is the registry's handler given the surface its organ_growth accept needs, so it is not the same function.
  for (const tool of TOOLS) if (tool.name !== "ritual_tend") assert.equal(await resolveTool(t.env, tool.name), mcpToolHandlers[tool.name], tool.name);
  const tendResolved = await resolveTool(t.env, "ritual_tend");
  assert.equal(typeof tendResolved, "function");
  assert.notEqual(tendResolved, mcpToolHandlers.ritual_tend, "the surface hands ritual_tend what its organ_growth accept needs");
  assert.equal(typeof (await resolveTool(t.env, "organ_grow")), "function");

  // A drive walked in: the six gauge verbs are listed too.
  await t.db.query(`INSERT INTO drives (drive, panksepp_system) VALUES ('seeking', 'SEEKING')`);
  resetToolSurfaceForTests();
  const withDrives = (await listTools(t.env)).map((x) => x.name);
  assert.equal(withDrives.length, TOOLS.length + 1);
  for (const verb of DRIVE_VERBS) assert.ok(withDrives.includes(verb), verb);
});

test("forgetting (F2): mind_archive and graph_shape list their new actions only for a mind with its own forgetting row", async () => {
  const forgetting = (on: boolean) => on
    ? t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{"medium":{"age":180,"untouched":90}}'::jsonb)`)
    : t.db.query(`DELETE FROM mind_settings WHERE key = 'forgetting'`);
  try {
    // No row: the registry itself, and tools/call exactly as before.
    assert.deepEqual(await listTools(t.env), served(TOOLS));
    assert.deepEqual((await rpc("tools/list")).result.tools, JSON.parse(JSON.stringify(served(TOOLS))));
    assert.equal(param(TOOLS, "mind_archive", "reason"), undefined);
    assert.equal(param(TOOLS, "graph_shape", "reason"), undefined);
    assert.deepEqual(param(TOOLS, "mind_archive", "action").enum, ["list", "rescue", "explore", "put_away"]);
    assert.deepEqual(param(TOOLS, "graph_shape", "action").enum, ["set_salience", "edit", "merge", "archive_old", "alias_add", "alias_remove", "relation_date"]);

    await forgetting(true);
    resetToolSurfaceForTests();
    const on = await listTools(t.env);
    assert.deepEqual(on, served(forgettingTools(TOOLS, true)));
    assert.deepEqual(on.map((x) => x.name), served(TOOLS).map((x) => x.name));
    for (const tool of served(TOOLS)) {
      if (tool.name !== "mind_archive" && tool.name !== "graph_shape") assert.equal(on.find((x) => x.name === tool.name), tool, tool.name);
    }
    assert.deepEqual(param(on, "mind_archive", "action").enum, ["list", "rescue", "explore", "put_away", "keep", "unkeep", "let_go", "policy"]);
    assert.match(param(on, "mind_archive", "reason").description, /keep \(required\)/);
    assert.deepEqual(param(on, "graph_shape", "action").enum, ["set_salience", "edit", "merge", "archive_old", "alias_add", "alias_remove", "relation_date", "close", "reopen"]);
    assert.match(param(on, "graph_shape", "reason").description, /close \(required\)/);
    assert.deepEqual((on.find((x) => x.name === "graph_shape")!.inputSchema as any).required, ["action"]);
    // The handlers are the same ones: only the listing waits on the row.
    for (const tool of TOOLS) if (tool.name !== "ritual_tend") assert.equal(await resolveTool(t.env, tool.name), mcpToolHandlers[tool.name], tool.name);
    assert.notEqual(await resolveTool(t.env, "ritual_tend"), mcpToolHandlers.ritual_tend);
    assert.equal(typeof (await resolveTool(t.env, "ritual_tend")), "function");
    assert.ok(TOOLS.find((x) => x.name === "mind_archive")!.description.length
      < on.find((x) => x.name === "mind_archive")!.description.length);
    // It sits beside the readers' own parameters.
    assert.ok(param(on, "mind_search", "how_known"));

    // A row that holds JSON null, or cannot be read as numbers, is still the
    // mind's row: the verbs stay listed, so policy can say what is wrong.
    for (const value of ["null", `{"touch":"edit"}`]) {
      await t.db.query(`UPDATE mind_settings SET value = $1::jsonb WHERE key = 'forgetting'`, [value]);
      resetToolSurfaceForTests();
      assert.deepEqual(await listTools(t.env), served(forgettingTools(TOOLS, true)), value);
    }

    // The row deleted: back to the registry once the cache is forgotten.
    await forgetting(false);
    resetToolSurfaceForTests();
    assert.deepEqual(await listTools(t.env), served(TOOLS));
  } finally {
    await forgetting(false);
    resetToolSurfaceForTests();
  }
});

test("gists (round 5): ritual_tend's description and content say what a gist is only for a mind whose row has gists proposed; every other list is byte for byte", async () => {
  const tend = (tools: MCPToolDefinition[]) => tools.find((x) => x.name === "ritual_tend")!;
  const row = (value: string | null) => value === null
    ? t.db.query(`DELETE FROM mind_settings WHERE key = 'forgetting'`)
    : t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [value]);
  try {
    // A row without propose (Rusty's shape), or none: what each was listed before.
    await row(`{"touch":["edit","link"]}`);
    resetToolSurfaceForTests();
    assert.deepEqual(await listTools(t.env), served(forgettingTools(TOOLS, true)));
    await row(null);
    resetToolSurfaceForTests();
    assert.deepEqual(await listTools(t.env), served(TOOLS));

    // Propose: ritual_tend alone changes, in place.
    await row(`{"medium":{"age":180,"untouched":90},"consolidation":"propose"}`);
    resetToolSurfaceForTests();
    const on = await listTools(t.env);
    const base = served(forgettingTools(TOOLS, true));
    assert.deepEqual(on, gistTools(base, true));
    assert.deepEqual(on.map((x) => x.name), base.map((x) => x.name));
    for (const [i, tool] of base.entries()) if (tool.name !== "ritual_tend") assert.equal(on[i], tool, tool.name);
    assert.equal(tend(on).description, `${tend(TOOLS).description} ${TEND_GISTS_DESCRIPTION}`);
    assert.equal((tend(on).inputSchema as any).properties.content.description,
      `${(tend(TOOLS).inputSchema as any).properties.content.description}. ${TEND_GISTS_CONTENT}`);
    assert.deepEqual(Object.keys((tend(on).inputSchema as any).properties), Object.keys((tend(TOOLS).inputSchema as any).properties));
    assert.equal(typeof (await resolveTool(t.env, "ritual_tend")), "function");
    assert.ok(tend(on).description.includes("event_gather"));
    assert.ok((tend(on).inputSchema as any).properties.gist, "the other parameters stay");

    await row(null);
    resetToolSurfaceForTests();
    assert.ok(!tend(await listTools(t.env)).description.includes(TEND_GISTS_DESCRIPTION));

    // Keyed on the field alone: another field that cannot be read leaves it said; a misspelt mode does not.
    await row(`{"touch":"edit","consolidation":"propose"}`);
    resetToolSurfaceForTests();
    assert.ok(tend(await listTools(t.env)).description.endsWith(TEND_GISTS_DESCRIPTION));
    await row(`{"consolidation":"Propose"}`);
    resetToolSurfaceForTests();
    assert.deepEqual(await listTools(t.env), served(forgettingTools(TOOLS, true)));
  } finally {
    await row(null);
    resetToolSurfaceForTests();
  }
});

test("links (batch L): because, reason and changed.reason, and mind_link after mind_write, only for a mind with the links flag; mind_link answers only there", async () => {
  const links = async (value: string | null) => {
    if (value === null) await t.db.query(`DELETE FROM mind_settings WHERE key = 'links'`);
    else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [value]);
    resetToolSurfaceForTests();
  };
  try {
    // No flag, or stored false, or anything but true: the registry itself, and no mind_link.
    for (const value of [null, "false", `"true"`]) {
      await links(value);
      assert.deepEqual(await listTools(t.env), served(TOOLS), String(value));
      assert.equal(await resolveTool(t.env, "mind_link"), undefined, String(value));
      assert.match((await rpc("tools/call", { name: "mind_link", arguments: {} })).error.message, /Unknown tool: mind_link/);
    }
    for (const verb of BECAUSE_VERBS) assert.equal(param(TOOLS, verb, "because"), undefined, verb);

    await links("true");
    const on = await listTools(t.env);
    assert.deepEqual(on, served(aboutTools(linksTools(TOOLS, true), true).map(limitInput)));
    assert.deepEqual(on.map((x) => x.name), served(TOOLS).map((x) => x.name).flatMap((n) => (n === "mind_write" ? [n, "mind_link"] : [n])));
    assert.equal(on[on.findIndex((x) => x.name === "mind_write") + 1], MIND_LINK_TOOL);
    for (const tool of served(TOOLS)) {
      if (!(BECAUSE_VERBS as readonly string[]).includes(tool.name) && !(ABOUT_VERBS as readonly string[]).includes(tool.name) && !["mind_edit", "graph_shape", "graph_look", "ritual_tend"].includes(tool.name)) assert.equal(on.find((x) => x.name === tool.name), tool, tool.name);
    }
    for (const verb of BECAUSE_VERBS) {
      const before = (TOOLS.find((x) => x.name === verb)!.inputSchema as any).properties;
      // want_met is a drive verb, hidden where no drive is walked in: read it from the full list.
      const after = (linksTools(TOOLS, true).find((x) => x.name === verb)!.inputSchema as any).properties;
      assert.deepEqual(after.because.items.properties.t.enum, ["observations", "journals", "events", "identity", "compass", "lessons", "predictions", "threads", "tensions", "inner_entries", "images"], verb);
      assert.deepEqual(after.because.items.required, ["t", "id"]);
      // reason is added only where a verb had none; one it had keeps its own words.
      assert.equal(after.reason, before.reason ?? after.reason, verb);
      assert.ok(after.reason, verb);
      const added = Object.keys(after).filter((k) => !(k in before));
      assert.deepEqual(added, before.reason ? ["because"] : ["because", "reason"], verb);
      for (const k of Object.keys(before)) if (!(verb === "episode_record" && k === "changed")) assert.equal(after[k], before[k], `${verb}.${k}`);
    }
    assert.ok(param(on, "episode_record", "changed").properties.reason);
    assert.equal(param(TOOLS, "episode_record", "changed").properties.reason, undefined);
    assert.equal(await resolveTool(t.env, "mind_link"), mcpToolHandlers.mind_link);
    assert.match(await call("mind_link", { action: "list" }), /no links yet/);

    // With the forgetting row too: every layer, and compass_assert carries because beside the weight it names a row by.
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{}'::jsonb)`);
    resetToolSurfaceForTests();
    const all = await listTools(t.env);
    assert.ok(param(all, "mind_search", "how_known") && param(all, "mind_archive", "reason") && param(all, "spine_amend", "because"));
    assert.ok(param(all, "compass_assert", "because") && param(all, "compass_assert", "weight"));
    assert.ok(all.some((x) => x.name === "mind_link"));
    assert.equal(await resolveTool(t.env, "mind_link"), mcpToolHandlers.mind_link);
    // A grown organ may never take the name.
    assert.ok((await knownToolNames(t.env)).has("mind_link"));
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key IN ('links', 'forgetting')`);
    resetToolSurfaceForTests();
  }
});

test("the surface is cached for 60 s: a flip is seen once the cache is forgotten", async () => {
  assert.ok(!(await listTools(t.env)).some((x) => x.name === "mind_link"));
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  assert.ok(!(await listTools(t.env)).some((x) => x.name === "mind_link"), "still the cached surface");
  resetToolSurfaceForTests();
  assert.ok((await listTools(t.env)).some((x) => x.name === "mind_link"));
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'links'`);
  assert.ok((await listTools(t.env)).some((x) => x.name === "mind_link"), "still the cached surface");
  resetToolSurfaceForTests();
  assert.deepEqual(await listTools(t.env), served(TOOLS));
});

test("the merged verbs route: graph_look modes, episode_recall {query}, weather_notice {days}, compass_assert creates, predict with no claim lists", async () => {
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'concept')`);
  assert.equal(await call("graph_look", { mode: "survey" }), await handleGraphSurvey(t.env, {}));
  assert.equal(await call("graph_look", { mode: "walk", view: "hubs" }), await handleGraphWalk(t.env, { mode: "walk", view: "hubs" }));
  assert.match(await call("graph_look", { mode: "sideways" }), /mode must be look, walk or survey/);
  assert.equal(await call("weather_notice", { days: 3 }), await handleWeatherTrend(t.env, { days: 3 }));
  assert.equal(await call("weather_notice", { days: 0 }), await handleWeatherTrend(t.env, { days: 7 }), "7 when given as 0 or less");
  assert.match(await call("weather_notice", {}), /^\{/);
  assert.equal(await call("episode_recall", { query: "rowan" }), await handleEpisodeRecall(t.env, { query: "rowan" }));

  const created = await call("compass_assert", { content: "tend what grows", kind: "value" });
  assert.match(created, /Compass row created/);
  assert.equal(await count("compass"), 1);
  // The re-assert names the row it hit and its count, as the create names the id.
  const id = /id=(\d+)/.exec(created)![1];
  assert.equal(await call("compass_assert", { content: "tend what grows", kind: "value" }), `Asserted — id=${id}, asserted 2x: tend what grows`);
  assert.equal(await count("compass"), 1);
  assert.equal((await rows<{ n: number }>(`SELECT asserted_count AS n FROM compass`))[0].n, 2);
  assert.match(await call("compass_assert", { content: "nothing like it" }), /No compass row matched/);

  // One case-insensitive lookup for the dispatch, the assert and the create:
  // a row that exists in any case is asserted, never "already exists" in a loop.
  assert.equal(await call("compass_assert", { content: "Tend What Grows", kind: "value" }), `Asserted — id=${id}, asserted 3x: tend what grows`);
  assert.equal(await call("compass_assert", { content: "  tend what grows  ", kind: "belief" }), `Asserted — id=${id}, asserted 4x: tend what grows`);
  assert.equal(await call("compass_assert", { content: "TEND WHAT GROWS" }), `Asserted — id=${id}, asserted 5x: tend what grows`);
  assert.equal(await count("compass"), 1);
  // A new row needs a kind, and says compass_assert, not a verb that is gone.
  assert.match(await call("compass_assert", { content: "something new", kind: "" }), /^remember \{as: "value"\} needs `kind` to name a new row/);
  assert.equal(await count("compass"), 1);
  // A because that cannot be kept refuses the create under the tool's own name.
  await setting("links", true);
  assert.match(await call("compass_assert", { content: "a brand new row", kind: "value", because: "nope" }), /^remember: because .*Nothing was written\.$/);
  assert.equal(await count("compass"), 1);

  assert.match(await call("predict", {}), /No open predictions/);
  assert.match(await call("predict", { claim: "the rowan fruits by October", expect_by: "2026-10-31" }), /^Claimed/);
  assert.match(await call("predict", { limit: 5 }), /OPEN PREDICTIONS .*\n.*the rowan fruits/);
  // A date with no claim is refused, not read as a request to list; nothing is written.
  const refused = await call("predict", { expect_by: "2026-12-01" });
  assert.match(refused, /^remember: expect_by is the date a claim should resolve by, and there is no claim here\. .*Nothing was written\.$/);
  assert.ok(isRefusal(refused));
  assert.equal(await call("predict", { claim: "   ", expect_by: "2026-12-01" }), refused);
  assert.match(await call("predict", { expect_by: "" }), /OPEN PREDICTIONS/, "an empty date is no date");
  assert.equal(await count("predictions"), 1);
  assert.equal(await call("predict", { limit: 5 }), await handlePredictOpen(t.env, { limit: 5 }));
});

test("organ_grow validates at grow time: reserved prefixes, drives, types, caps, and never dreams", async () => {
  await t.db.query(`INSERT INTO drives (drive) VALUES ('seeking')`);
  const refused = async (spec: Record<string, unknown>, why: RegExp) => {
    const reply = await call("organ_grow", spec);
    assert.match(reply, /^Not proposed:/, reply);
    assert.match(reply, why);
  };
  await refused({ ...TIDE, name: "weather_log" }, /reserved prefix 'weather'/);
  await refused({ ...TIDE, name: "drive" }, /reserved prefix 'drive'/);
  await refused({ ...TIDE, name: "seeking" }, /already exists \(a drive\)/);
  await refused({ ...TIDE, name: "network" }, /reserved prefix 'network'/);
  await refused({ ...TIDE, name: "Tide Log" }, /lowercase letters/);
  await refused({ ...TIDE, archetype: "ring" }, /archetype must be one of ledger, open_close/);
  await refused({ ...TIDE, feeds: { dreams: true } }, /does not feed dreams/);
  await refused({ ...TIDE, feeds: { mood: true } }, /does not feed mood/);
  await refused({ ...TIDE, verbs: [1, 2, 3, 4].map((i) => ({ verb: `v${"x".repeat(i)}`, description: "d" })) }, /at most 3 verbs/);
  await refused({ ...TIDE, verbs: [{ verb: "close", description: "d" }] }, /'close' is reserved/);
  await refused({ ...TIDE, verbs: [{ verb: "note", description: "d", fields: [{ name: "x", type: "json" }] }] }, /type must be one of/);
  await refused({ ...TIDE, verbs: [{ verb: "note", description: "d", fields: [{ name: "body", type: "text" }] }] }, /a parameter every verb has/);
  await refused({ ...TIDE, verbs: [{ verb: "note", description: "d", fields: [{ name: "mood", type: "enum", enum: [] }] }] }, /an enum needs a list/);
  assert.equal(await count("daemon_proposals"), 0);

  // 4 at most, counting growths still waiting in ritual_tend.
  for (const name of ["tide_log", "moon_log", "fox_log", "rain_log"]) await grow({ ...TIDE, name });
  await refused({ ...TIDE, name: "star_log" }, /at most 4 organs at once \(0 grown, 4 waiting/);
  await refused({ ...TIDE, name: "tide_log" }, /already waiting in tend/);
});

test("a growth waits in ritual_tend; only the mind accepts it; then the verbs appear, write organ_entries only, and show in search and orient", async () => {
  const selfId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Corin', 'self') RETURNING id`))[0].id;
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [selfId]);
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Aberdyfi', 'place')`);

  const id = await grow();
  assert.equal(await count(`organs WHERE origin = 'grown'`), 0, "nothing grows before the mind accepts");
  assert.ok(!(await listTools(t.env)).some((x) => x.name === "tide_log_note"));

  const tend = await handleMindProposals(t.env, {});
  assert.match(tend, /### Organ Growth \(1\)\n/);
  assert.match(tend, new RegExp(`\\*\\*#${id}\\*\\* tide_log \\(ledger\\): Keeping the tides`));
  assert.match(tend, /tide_log \{action: "note", body, level: enum \[high\|low\], place: entity\?, height: number\?\}: Note a tide\./);
  assert.match(tend, /\{action:'accept', proposal_id\} → grows the organ \(organ_growth\)/);
  assert.doesNotMatch(tend, /Cross-Entity Relations/);

  // Not a person's to accept, or to reject.
  const http = httpContext(new Request("http://mind/api", { headers: { "X-Mind-Actor": "dashboard" } }));
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id }, http), /only the mind accepts an organ's growth/);
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: id }, http), /only the mind rejects an organ's growth/);
  assert.equal(await count(`organs WHERE origin = 'grown'`), 0);

  const accepted = await tendViaSurface({ action: "accept", proposal_id: id });
  assert.match(accepted, /^Grew tide_log\. It shows in your tools as tide_log, with the actions note, list;/);
  const [organ] = await rows<{ lineage: string; self_change_id: number; proposal_id: number; feeds: any }>(
    `SELECT lineage, self_change_id, proposal_id, feeds FROM organs WHERE name = 'tide_log'`);
  assert.equal(organ.lineage, "self");
  assert.equal(organ.proposal_id, id);
  assert.equal(organ.feeds.dreams, false);
  const [change] = await rows<{ kind: string; what: string; written_by: string; known_as: string }>(
    `SELECT kind, what, written_by, known_as FROM self_changes WHERE id = $1`, [organ.self_change_id]);
  assert.deepEqual(change, { kind: "grew", what: "grew an organ, tide_log: Keeping the tides I notice at the shore.", written_by: "self:tend", known_as: "lived" });
  assert.equal((await rows<{ status: string }>(`SELECT status FROM daemon_proposals WHERE id = $1`, [id]))[0].status, "accepted");

  // The verb is listed at once in this process, and writes only organ_entries.
  const def = (await listTools(t.env)).find((x) => x.name === "tide_log_note")!;
  assert.deepEqual((def.inputSchema as any).properties.level.enum, ["high", "low"]);
  const before = await Promise.all(["observations", "entities", "affect", "identity", "compass", "events", "journals"].map(count));
  assert.match(await call("tide_log_note", { body: "spring tide over the slipway", level: "high", place: "Aberdyfi", height: 5.2 }), /^Kept in tide_log: entry #\d+\.$/);
  assert.match(await call("tide_log_note", { body: "slack water", level: "low", place: "Borth", how_known: "told", told_by: "Tova" }),
    /Kept in tide_log: entry #\d+, told\.\n\(No entity named 'Borth': kept as a name only\.\)/);
  assert.deepEqual(await Promise.all(["observations", "entities", "affect", "identity", "compass", "events", "journals"].map(count)), before);
  const entries = await rows<{ known_as: string; written_by: string; entity_id: number | null; fields: any; told_by_note: string | null }>(
    `SELECT known_as, written_by, entity_id, fields, told_by_note FROM organ_entries ORDER BY id`);
  assert.equal(entries[0].known_as, "unknown");
  assert.equal(entries[0].written_by, "self");
  assert.ok(entries[0].entity_id);
  assert.deepEqual(entries[0].fields, { level: "high", place: "Aberdyfi", height: 5.2 });
  assert.equal(entries[1].entity_id, null);
  assert.equal(entries[1].told_by_note, "Tova");

  assert.match(await call("tide_log_note", { level: "sideways", body: "x" }), /level must be one of high, low.*Nothing was written/);
  assert.match(await call("tide_log_note", { body: "x" }), /level is required/);
  assert.match(await call("tide_log_note", { body: "x", level: "high", colour: "grey" }), /colour is not a field of tide_log \{action: "note"\}/);
  assert.match(await call("tide_log_note", { body: "x", level: "high", when: "2999-01-01" }), /in the future/);
  assert.match(await call("tide_log_note", { list: true }), /tide_log, newest first:\n#\d+ \[.*\] note: slack water \(level: low, place: Borth\) \(told by Tova\)/);

  // Search finds the entries; orient shows the growth, for Tova.
  const found = await handleMindSearch(t.env, { query: "spring tide slipway" });
  assert.match(found, /### From your grown organs\n· \[tide_log #\d+, \d+ \w+ \d{4}\] spring tide over the slipway \(level: high, place: Aberdyfi, height: 5\.2\)/);
  assert.doesNotMatch(await handleMindSearch(t.env, { query: "spring tide", entity: "Aberdyfi" }), /grown organs/);
  const orient = await handleMindOrient(t.env);
  assert.match(orient, /\nGrew: tide_log \(\d+ \w+ \d{4}\), 2 entries\n/);
});

test("open_close organs open and close; a retired organ leaves the tools, keeps its entries, and takes no more", async () => {
  const id = await grow({
    name: "vigil", archetype: "open_close", purpose: "Watches I keep until they end.",
    verbs: [{ verb: "keep", description: "Begin a watch." }], feeds: { orient: false },
  });
  assert.match(await tendViaSurface({ action: "accept", proposal_id: id }), /with the actions keep, close, list;/);
  assert.match(await tendViaSurface({ action: "accept", proposal_id: id }), /not found or already resolved/);
  const opened = await call("vigil_keep", { body: "the fox by the shed" });
  const entry = Number(/entry #(\d+)/.exec(opened)![1]);
  assert.match(opened, new RegExp(`Open until vigil \\{action: "close", id: ${entry}\\}`));
  assert.match(await call("vigil_close", { id: entry, outcome: "she left at dawn" }), /Closed vigil entry #\d+: she left at dawn/);
  assert.match(await call("vigil_close", { id: entry }), /no open entry/);
  assert.match(await handleMindOrient(t.env), /\nGrew: vigil \(\d+ \w+ \d{4}\)\n/, "feeds.orient false: no counts, the growth still shown");

  assert.match(await call("organ_grow", { retire: "vigil", reason: "the fox moved on" }), /Retired vigil\. .* its 1 entries are kept/);
  assert.ok(!(await listTools(t.env)).some((x) => x.name.startsWith("vigil_")));
  assert.equal(await resolveTool(t.env, "vigil_keep"), undefined);
  assert.equal(await count("organ_entries"), 1);
  await assert.rejects(
    t.db.query(`INSERT INTO organ_entries (organ, verb, body, known_as, written_by) VALUES ('vigil', 'keep', 'x', 'lived', 'self')`), /retired/);
  assert.match(await handleMindOrient(t.env), /\nGrew: vigil \(\d+ \w+ \d{4}\), retired \d+ \w+ \d{4}\n/);
  assert.match(await handleMindSearch(t.env, { query: "fox shed" }), /\[vigil, retired #\d+/);
  // Retired, it no longer counts toward the cap.
  assert.equal(await count(`organs WHERE origin = 'grown' AND retired_at IS NULL`), 0);
});

test("an accept that no longer fits is refused and stays pending", async () => {
  const id = await grow();
  // Grown by hand in the meantime under the same name.
  await t.db.query(`INSERT INTO organs (name, origin, archetype, purpose, verbs) VALUES ('tide_log', 'grown', 'ledger', 'x', '[{"verb":"x"}]')`);
  const reply = await tendViaSurface({ action: "accept", proposal_id: id });
  assert.match(reply, /tide_log cannot grow now:\n· an organ named 'tide_log' already exists/);
  assert.match(reply, /still pending/);
  assert.equal((await rows<{ status: string }>(`SELECT status FROM daemon_proposals WHERE id = $1`, [id]))[0].status, "pending");
});

// Sleep wave: five tools, each listed only with its own switch.
test("sleep wave: the five tools are absent from tools/list and unknown to tools/call until their switch is on", async () => {
  const five = ["lesson_keep", "lesson_outcome", "active_amend", "active_merge", "active_area"];
  const flag = async (key: string, on: boolean) => {
    await setting(key, on);
  };
  const listed = async () => (await rpc("tools/list")).result.tools.map((x: { name: string }) => x.name);
  try {
    // Switches off: the list carries none of them, and they are unknown.
    const bare = await listed();
    for (const name of five) assert.ok(!bare.includes(name), name);
    for (const name of five) assert.match((await rpc("tools/call", { name, arguments: {} })).error.message, new RegExp(`Unknown tool: ${name}`));

    // lessons on: lesson_keep answers through tools/call, and the thread three are still unknown.
    await flag("lessons", true);
    assert.deepEqual((await listed()).filter((n: string) => five.includes(n)), ["lesson_keep", "lesson_outcome"]);
    const listing = await rpc("tools/call", { name: "lesson_keep", arguments: {} });
    assert.match(JSON.stringify(listing.result), /You keep no lessons yet\./);
    assert.match((await rpc("tools/call", { name: "active_amend", arguments: {} })).error.message, /Unknown tool: active_amend/);

    // thread_areas on as well: the thread three sit after active_append, and the lesson pair after predict_resolve.
    await flag("thread_areas", true);
    const both = await listed();
    assert.deepEqual(both.filter((n: string) => five.includes(n)), ["active_amend", "active_merge", "active_area", "lesson_keep", "lesson_outcome"]);
    assert.equal(both[both.indexOf("active_append") + 1], "active_amend");
    assert.equal(both[both.indexOf("predict_resolve") + 1], "lesson_keep");
    await flag("lessons", false);
    assert.deepEqual((await listed()).filter((n: string) => five.includes(n)), ["active_amend", "active_merge", "active_area"]);
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key IN ('lessons', 'thread_areas')`);
    resetToolSurfaceForTests();
  }
});
