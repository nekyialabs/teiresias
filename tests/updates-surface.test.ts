// The surface a release promises to keep stable: that the committed surface.json is what the code makes, how it is made
// (tools without their words, routes, settings, what each migration touches), how two are compared, and how a fork's
// layer is checked against the difference. The surfaces in the comparisons are small ones written here.
import assert from "node:assert/strict";
import test from "node:test";

import { buildSurface, sqlTouches, staleness, surfaceFileText, withoutWords } from "../scripts/release/surface";
import { REPO_ROOT } from "../scripts/skill/lib";
import {
  SURFACE_FORMAT, SurfaceError, additionsLine, breakingLines, checkLayer, diffSurfaces, forForksOf, parseLayer, parseSurface, surfaceText, tablesTouched, type Surface,
} from "../src/updates/surface";

// ─── The committed file ─────────────────────────────────────────────────────────

test("surface.json is what the code makes today (run `npm run surface:generate` when it is not)", () => {
  assert.deepEqual(staleness(), [], "a tool, route, setting or migration changed and surface.json was not regenerated");
});

test("the surface is the same twice running, in code-point order, with nothing of this machine in it", () => {
  const first = surfaceFileText();
  assert.equal(first, surfaceFileText());
  assert.ok(first.endsWith("}\n") && !first.includes("\r"));
  assert.ok(!first.includes(REPO_ROOT) && !first.includes(REPO_ROOT.split("\\").join("/")));
  assert.ok(!/generated (on|at) |\b20\d\d-\d\d-\d\dT/.test(first), "no date");
  const surface = buildSurface();
  assert.equal(surface.format, SURFACE_FORMAT);
  assert.deepEqual(Object.keys(surface.tools), [...Object.keys(surface.tools)].sort());
  // The tools a mind is listed (docs/tool-shape.md); the verbs beneath them are not called by name, so not promised.
  assert.deepEqual(Object.keys(surface.tools), ["carry", "delete", "drive", "edit", "health", "land", "remember", "safeword", "search", "shape", "spine", "tend"]);
  assert.ok(!("mind_write" in surface.tools) && !("ritual_orient" in surface.tools), "a verb is not part of the surface");
  assert.ok("about" in (surface.tools.remember.schema as any).properties, "a field a switch allows is part of the surface");
  assert.ok("GET /api/search" in surface.routes && surface.routes["GET /api/admin/updates"].auth === "admin");
  assert.ok(surface.settings.env.includes("MIND_API_KEY") || surface.settings.env.length > 5);
  assert.ok("external_embedding" in surface.settings.switches);
  assert.ok(surface.migrations.length >= 4 && surface.migrations[0].id === "0001_baseline");
  assert.deepEqual(parseSurface(Buffer.from(first)), surface, "and it reads back as itself");
});

test("a tool is its name and its input, not its words", () => {
  const schema = withoutWords({
    type: "object",
    description: "words",
    properties: { query: { type: "string", description: "more words", maxLength: 500 }, description: { type: "string", description: "a parameter that is called that" } },
    required: ["query"],
  }) as { description?: string; properties: Record<string, Record<string, unknown>> };
  assert.equal(schema.description, undefined);
  assert.equal(schema.properties.query.description, undefined);
  assert.equal(schema.properties.query.maxLength, 500, "limits are part of the promise");
  assert.ok("description" in schema.properties, "a parameter named description stays");
  assert.equal(schema.properties.description.description, undefined);
  // So rewording a tool's description does not change the surface: only the pinned tools-list fixture sees it.
  const a = buildSurface();
  const b = buildSurface();
  assert.equal(JSON.stringify(a.tools.remember), JSON.stringify(b.tools.remember));
  assert.ok(!JSON.stringify(a.tools).includes("every write goes here"), "no tool description is in the surface");
});

// ─── What a migration touches ───────────────────────────────────────────────────

test("a migration's tables, by the statements that touch them, with comments left out", () => {
  const sql = `
    -- CREATE TABLE ignored (a comment)
    /* ALTER TABLE ignored2 ADD x int; */
    CREATE TABLE IF NOT EXISTS public.house_notices (id bigserial);
    CREATE UNIQUE INDEX house_notices_pending_key ON house_notices USING btree (kind);
    ALTER TABLE ONLY "tool_log" ADD COLUMN x text;
    CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_obs ON observations (x);
    CREATE TRIGGER t_check BEFORE INSERT ON observations FOR EACH ROW EXECUTE FUNCTION f();
    INSERT INTO mind_settings (key, value) VALUES ('a', 'true');
    UPDATE landings SET x = 1;
    DELETE FROM context_entries WHERE x;
    DROP TABLE IF EXISTS old_things;
  `;
  assert.deepEqual(sqlTouches(sql), {
    context_entries: ["data"],
    house_notices: ["create-index", "create-table"],
    landings: ["data"],
    mind_settings: ["data"],
    observations: ["create-index", "trigger"],
    old_things: ["drop-table"],
    tool_log: ["alter-table"],
  });
  assert.deepEqual(sqlTouches("SELECT 1;"), {});
});

// ─── Comparing two surfaces ─────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const schemaOf = (props: Record<string, any>, required: string[] = []): Surface["tools"][string] => ({ schema: { type: "object", properties: props, required } });

function surf(version: string, over: Partial<Surface> = {}): Surface {
  return {
    format: 1,
    version,
    tools: { mind_write: schemaOf({ text: { type: "string" }, weight: { type: "number" } }, ["text"]), mind_search: schemaOf({ query: { type: "string" } }, ["query"]) },
    routes: { "GET /api/search": { auth: "mind" }, "POST /api/observations": { auth: "mind" }, "GET /api/admin/minds": { auth: "admin" } },
    settings: { env: ["MIND_NAME", "ADMIN_KEY"], switches: { links: { default: "off" }, lessons: { default: "off" } } },
    migrations: [
      { id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } },
      { id: "0002_notices", sha256: "b", touches: { house_notices: ["create-table"] } },
    ],
    ...over,
  };
}

test("diff: nothing changed is nothing", () => {
  const d = diffSurfaces(surf("3.1.0"), surf("3.2.0"));
  assert.deepEqual(breakingLines(d), []);
  assert.equal(additionsLine(d), "");
  assert.deepEqual(d.migrations.added, []);
  assert.deepEqual(forForksOf(d), { summary: "Nothing a house layer relies on has changed.", items: [] });
});

test("diff: what was only added breaks nothing, and is said", () => {
  const to = surf("3.2.0");
  to.tools.mind_new = schemaOf({});
  to.routes["GET /api/new"] = { auth: "mind" };
  to.settings.switches.fresh = { default: "off" };
  const d = diffSurfaces(surf("3.1.0"), to);
  assert.deepEqual(breakingLines(d), []);
  assert.equal(additionsLine(d), "1 tool, 1 route, 1 setting");
  assert.deepEqual(d.tools.added, ["mind_new"]);
  assert.deepEqual(forForksOf(d), { summary: "Nothing a house layer relies on has changed.", items: ["Added: 1 tool, 1 route, 1 setting"] });
});

test("diff: a tool that went, a tool whose input changed, and how", () => {
  const to = surf("3.2.0");
  delete to.tools.mind_search;
  to.tools.mind_write = schemaOf({ text: { type: "string" }, weight: { type: "string" }, tag: { type: "string" }, kind: { type: "string" } }, ["text", "weight", "kind"]);
  const d = diffSurfaces(surf("3.1.0"), to);
  assert.deepEqual(d.tools.removed, ["mind_search"]);
  assert.deepEqual(d.tools.changed[0].details, [
    'parameter "kind" added (required)',
    'parameter "tag" added (optional)',
    'parameter "weight" changed',
    'parameter "weight" is now required',
  ]);
  const lines = breakingLines(d);
  assert.equal(lines[0], "Tool mind_search is gone");
  assert.match(lines[1], /^Tool mind_write changed: parameter "kind" added \(required\); /);
  const f = forForksOf(d);
  assert.match(f.summary, /^2 things a house layer may rely on changed: Tool mind_search is gone; Tool mind_write changed/);
  assert.equal(f.items.length, 2);
});

test("diff: a parameter removed, one no longer required, rules around them", () => {
  const to = surf("3.2.0");
  to.tools.mind_write = { schema: { type: "object", properties: { text: { type: "string" } }, required: [], additionalProperties: false } };
  const d = diffSurfaces(surf("3.1.0"), to);
  assert.deepEqual(d.tools.changed[0].details, ['parameter "text" is no longer required', 'parameter "weight" removed', "the rules around its parameters changed"]);
});

test("diff: routes and settings that went or moved", () => {
  const to = surf("3.2.0");
  delete to.routes["GET /api/search"];
  to.routes["GET /api/admin/minds"] = { auth: "house" };
  to.settings.env = ["MIND_NAME"];
  to.settings.switches.links = { default: "on" };
  const lines = breakingLines(diffSurfaces(surf("3.1.0"), to));
  assert.deepEqual(lines, [
    "Route GET /api/search is gone",
    "Route GET /api/admin/minds is now for house (was admin)",
    "Setting ADMIN_KEY is gone",
    "Switch links now starts on (was off)",
  ]);
});

test("diff: migrations added, and a migration edited after it shipped", () => {
  const to = surf("3.2.0");
  to.migrations.push({ id: "0047_search_index", sha256: "c", touches: { observations: ["create-index"] } });
  to.migrations[1] = { id: "0002_notices", sha256: "CHANGED", touches: {} };
  const d = diffSurfaces(surf("3.1.0"), to);
  assert.deepEqual(d.migrations.added.map((m) => m.id), ["0047_search_index"]);
  assert.deepEqual(d.migrations.editedInPlace, ["0002_notices"]);
  assert.deepEqual(tablesTouched(d.migrations.added), ["observations"]);
  assert.deepEqual(breakingLines(d), ["Migration 0002_notices was edited after it shipped"]);
});

test("for forks: database changes are told even when the tools, routes and settings are as they were", () => {
  const to = surf("3.2.0");
  to.migrations.push({ id: "0047_search_index", sha256: "c", touches: { observations: ["create-index"] } });
  const f = forForksOf(diffSurfaces(surf("3.1.0"), to));
  assert.match(f.summary, /^Tools, routes and settings are as they were\. 1 database change touches observations; teiresias compat checks a layer's own\.$/);
  assert.deepEqual(f.items, ["1 database change, touching observations"]);
  assert.match(forForksOf(null).summary, /first release in this list/);
  assert.ok(f.summary.length <= 600);
});

// ─── A layer ────────────────────────────────────────────────────────────────────

const LAYER = `{
  "format": 1,
  "name": "teiresias-house",
  "tools": ["mind_write", "mind_search"],
  "routes": ["GET /api/search", "POST /api/observations"],
  "settings": ["MIND_NAME", "links"],
  "migrations": [{ "id": "9003_house_notes", "tables": ["observations"] }]
}`;

function report(layerText: string, change: (to: Surface) => void, from = surf("3.1.0")) {
  const to = surf("3.2.0");
  change(to);
  return checkLayer(parseLayer(layerText), from, to, diffSurfaces(from, to));
}

test("a layer: everything it leans on is where it was", () => {
  const r = report(LAYER, () => undefined);
  assert.equal(r.count, 0);
  assert.deepEqual([r.tools.total, r.routes.total, r.settings.total, r.migrations.total], [2, 2, 2, 1]);
});

test("a layer: its migration touches a table the new version also changes (the design's example)", () => {
  const r = report(LAYER, (to) => to.migrations.push({ id: "0047_search_index", sha256: "c", touches: { observations: ["create-index"] } }));
  assert.equal(r.count, 2);
  assert.ok(r.migrations.problems.some((p) => p.reason === "9003_house_notes touches observations; 3.2.0 adds an index there (0047)"), JSON.stringify(r.migrations.problems));
});

test("a layer: a number below its own, because migrations apply in order", () => {
  const r = report(LAYER, (to) => to.migrations.push({ id: "0047_other", sha256: "c", touches: { elsewhere: ["create-table"] } }));
  assert.equal(r.migrations.problems.length, 1);
  assert.match(r.migrations.problems[0].reason, /0047 is numbered below 9003_house_notes, and migrations apply in order: renumber yours above 0047 before you update/);
  // numbered above the layer's: no trouble
  const above = report(LAYER, (to) => to.migrations.push({ id: "9500_later", sha256: "c", touches: { elsewhere: ["create-table"] } }));
  assert.equal(above.count, 0);
});

test("a layer: a new migration with a number the layer already holds", () => {
  const r = report('{"format":1,"migrations":[{"id":"0003_mine","tables":[]}]}', (to) => to.migrations.push({ id: "0003_theirs", sha256: "c", touches: {} }));
  assert.match(r.migrations.problems[0].reason, /0003_mine has the number of 0003_theirs, which 3\.2\.0 adds/);
});

test("a layer: a tool that went, one whose input changed, one the running version never had", () => {
  const r = report('{"format":1,"tools":["mind_write","mind_search","mind_rusty"]}', (to) => {
    delete to.tools.mind_search;
    to.tools.mind_write = schemaOf({ text: { type: "number" } }, ["text"]);
  });
  assert.equal(r.tools.problems.length, 3);
  const said = r.tools.problems.map((p) => p.reason);
  assert.ok(said.some((s) => /^mind_write changed: /.test(s)));
  assert.ok(said.includes("mind_search is gone in 3.2.0"));
  assert.ok(said.includes("mind_rusty is not a tool of the version you run (3.1.0)"));
});

test("a layer: a route that went or changed hands; a method list; a path that was never there", () => {
  const r = report('{"format":1,"routes":["GET /api/search","POST /api/observations","GET,POST /api/observations","GET /api/nowhere","* /api/admin/minds"]}', (to) => {
    delete to.routes["GET /api/search"];
    to.routes["POST /api/observations"] = { auth: "admin" };
  });
  const said = r.routes.problems.map((p) => p.reason);
  assert.ok(said.includes("GET /api/search is gone in 3.2.0"));
  assert.ok(said.filter((s) => s === "POST /api/observations is now for admin (was mind)").length === 2, "listed twice, said twice");
  assert.ok(said.includes("GET /api/nowhere is not a route of the version you run (3.1.0)"));
  assert.equal(r.routes.problems.length, 4);
});

test("a layer: a setting that went, a switch whose default moved, one that was never there", () => {
  const r = report('{"format":1,"settings":["MIND_NAME","links","lessons","MIND_RUSTY"]}', (to) => {
    to.settings.env = [];
    to.settings.switches.links = { default: "on" };
    delete to.settings.switches.lessons;
  });
  const said = r.settings.problems.map((p) => p.reason);
  assert.deepEqual(said.sort(), ["MIND_RUSTY is not a setting of the version you run (3.1.0)", "MIND_NAME is gone in 3.2.0", "lessons is gone in 3.2.0", "links now starts on (was off)"].sort());
});

test("a layer file: small, strict and said plainly when it is wrong", () => {
  const ok = parseLayer('{"format":1}');
  assert.deepEqual([ok.name, ok.tools, ok.routes, ok.settings, ok.migrations], ["your layer", [], [], [], []]);
  const bad: Array<[string, RegExp]> = [
    ["not json", /not JSON/],
    ["[]", /has to be an object/],
    ['{"format":2}', /"format": 1/],
    ['{"format":1,"tools":"mind_write"}', /"tools" has to be a list of names/],
    ['{"format":1,"routes":["/api/search"]}', /has to be a method and a path/],
    ['{"format":1,"migrations":[{"id":"house_notes"}]}', /needs an "id" like "9003_house_notes"/],
    ['{"format":1,"tool":["x"]}', /"tool", which this version does not read/],
  ];
  for (const [text, message] of bad) assert.throws(() => parseLayer(text), (e: unknown) => e instanceof SurfaceError && message.test(e.message), text);
  assert.throws(() => parseSurface(Buffer.from("{}")), SurfaceError);
  assert.equal(parseLayer('{"format":1,"tools":["a","a"," a "]}').tools.length, 1, "a name listed twice is one");
});

test("the text of a surface is canonical whatever order it was built in", () => {
  const a = surf("3.1.0");
  const b = { migrations: a.migrations, settings: a.settings, routes: a.routes, tools: a.tools, version: a.version, format: a.format } as Surface;
  assert.equal(surfaceText(a), surfaceText(b));
});
