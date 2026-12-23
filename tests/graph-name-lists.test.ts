// graph_names (src/tools/graph/name-lists.ts): a mind keeps its own two name lists, the scanner's allow list (name_allow) and the cue
// hint's always-here list (cue_hint_always_here), which were only ever set by hand. Invented names; real words from the common list
// ("Robin", "Hope") for the allow list.
import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { mcpToolHandlers, TOOLS } from "../src/mcp/registry";
import { loadScanThings } from "../src/memory/name-links";
import { buildNameScanner, NAME_ALLOW_MAX } from "../src/memory/name-scan";
import { readAlwaysHere } from "../src/shared/cue-hint";
import { CUE_HINT_ALWAYS_HERE_MAX } from "../src/shared/cue-defaults";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let env: Env;
before(async () => { t = await startTestDb(); env = t.env as unknown as Env; });
after(async () => { await t.stop(); });

let robin = 0; let tamsin = 0; let bryce = 0;
beforeEach(async () => {
  await t.db.exec(`DELETE FROM mind_self; DELETE FROM entity_aliases; DELETE FROM entities;
    DELETE FROM mind_settings WHERE key IN ('name_allow', 'cue_hint_always_here', 'cue_mode')`);
  const e = async (name: string, type: string): Promise<number> => (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))!.id;
  robin = await e("Robin", "person");
  tamsin = await e("Tamsin", "person");
  bryce = await e("Bryce", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [bryce]);
  await t.db.query(`INSERT INTO entity_aliases (entity_id, name, made_by) VALUES ($1, 'Tam', 'test:alias')`, [tamsin]);
});

const call = (params: Record<string, unknown>): Promise<string> => mcpToolHandlers.graph_names(env, params) as Promise<string>;
const stored = async (key: string): Promise<unknown> => {
  const r = await t.db.query<{ v: string }>(`SELECT value::text AS v FROM mind_settings WHERE key = $1`, [key]);
  return r.rows.length ? JSON.parse(r.rows[0].v) : undefined;
};
const put = (key: string, value: unknown): Promise<unknown> =>
  t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);

test("list on an empty mind: both lists empty, the cue mode is memory, nothing is written", async () => {
  const out = await call({ action: "list" });
  assert.match(out, /Allow list: empty/);
  assert.match(out, /Always-here list: empty/);
  assert.match(out, /Cue mode: memory\./);
  assert.equal(await stored("name_allow"), undefined);
  assert.equal(await stored("cue_hint_always_here"), undefined);
});

test("list says the cue mode as it is, and does not change it", async () => {
  await put("cue_mode", "hint");
  assert.match(await call({ action: "list" }), /Cue mode: hint\. .*matters now/);
  assert.equal(await stored("cue_mode"), "hint");
});

test("allow: the default case is capital, and the reply says how to widen it", async () => {
  const out = await call({ action: "allow", name: "  Hope " });
  assert.match(out, /Added 'Hope'.*only where it starts with a capital/);
  assert.match(out, /shape \{action: "name_allow"\} again with case "any"/);
  assert.match(out, /next run/);
  assert.deepEqual(await stored("name_allow"), [{ name: "Hope", case: "capital" }]);
});

test("allow: each case, and a bad case is refused", async () => {
  await call({ action: "allow", name: "Hope", case: "any" });
  await call({ action: "allow", name: "Bridge", case: "capital" });
  assert.deepEqual(await stored("name_allow"), [{ name: "Hope", case: "any" }, { name: "Bridge", case: "capital" }]);
  assert.match(await call({ action: "allow", name: "Wren", case: "loud" }), /case must be .*Nothing changed/);
  assert.equal(((await stored("name_allow")) as unknown[]).length, 2);
});

test("allow: again with another case updates it, with the same case changes nothing, and names dedupe as the scanner compares", async () => {
  await call({ action: "allow", name: "Hope", case: "capital" });
  assert.match(await call({ action: "allow", name: "HOPE", case: "any" }), /was already on your allow list \(only with a capital\); it is now any case/);
  assert.deepEqual(await stored("name_allow"), [{ name: "Hope", case: "any" }], "the mind's own spelling stays");
  assert.match(await call({ action: "allow", name: "hope", case: "any" }), /Nothing changed/);
  assert.equal(((await stored("name_allow")) as unknown[]).length, 1);
});

test("allow: empty names and a missing name are refused", async () => {
  for (const name of [undefined, "", "   ", 5]) assert.match(await call({ action: "allow", name }), /Give a name\. Nothing changed/);
  assert.equal(await stored("name_allow"), undefined);
});

test("allow: the mind's own self is allowed, and the reply says it is still skipped", async () => {
  const out = await call({ action: "allow", name: "bryce" });
  assert.match(out, /name of your own self.*changes nothing/);
  assert.deepEqual(await stored("name_allow"), [{ name: "bryce", case: "capital" }]);
});

test("unallow removes a name, says when it was not there, and removing the last leaves []", async () => {
  await call({ action: "allow", name: "Hope" });
  await call({ action: "allow", name: "Bridge" });
  assert.match(await call({ action: "unallow", name: "nothing" }), /not on your allow list\. Nothing changed/);
  assert.match(await call({ action: "unallow", name: "hope" }), /Removed 'Hope'/);
  assert.deepEqual(await stored("name_allow"), [{ name: "Bridge", case: "capital" }]);
  await call({ action: "unallow", name: "Bridge" });
  assert.deepEqual(await stored("name_allow"), [], "the row stays, empty");
  assert.match(await call({ action: "list" }), /Allow list: empty/);
});

test("allow keeps what was stored by hand as strings and objects, and rewrites it in the one shape", async () => {
  await put("name_allow", ["Hope", { name: "Wren" }, { name: "Hush", case: "capital" }]);
  await call({ action: "allow", name: "Bridge" });
  assert.deepEqual(await stored("name_allow"), [
    { name: "Hope", case: "any" }, { name: "Wren", case: "any" }, { name: "Hush", case: "capital" }, { name: "Bridge", case: "capital" },
  ]);
});

test("allow: a full list refuses a new name but still updates one it has", async () => {
  await put("name_allow", Array.from({ length: NAME_ALLOW_MAX }, (_, i) => ({ name: `word${i}`, case: "any" })));
  assert.match(await call({ action: "allow", name: "extra" }), /already holds 500 entries.*Nothing changed/);
  assert.match(await call({ action: "allow", name: "word3", case: "capital" }), /it is now only with a capital/);
});

test("always_here: by name and by thing id, in the list as the hint reads it", async () => {
  const a = await call({ action: "always_here", name: " Tamsin " });
  assert.match(a, /Added 'Tamsin' to your always-here list/);
  assert.match(a, /next message's hint/);
  assert.doesNotMatch(a, /No live thing/);
  const b = await call({ action: "always_here", thing_id: robin });
  assert.match(b, new RegExp(`Added thing #${robin}`));
  assert.deepEqual(await stored("cue_hint_always_here"), ["Tamsin", robin]);
  const list = await call({ action: "list" });
  assert.match(list, /· Tamsin \(matches a thing or alias of yours now\)/);
  assert.match(list, new RegExp(`· thing #${robin} \\(Robin\\)`));
});

test("always_here: a name or id that matches nothing is kept and the reply says it points at nothing yet; an alias matches", async () => {
  assert.match(await call({ action: "always_here", name: "Nobody" }), /No live thing or alias has that name now/);
  assert.match(await call({ action: "always_here", thing_id: 99999 }), /No live thing has that id now/);
  assert.doesNotMatch(await call({ action: "always_here", name: "tam" }), /No live thing/, "an alias counts");
  const list = await call({ action: "list" });
  assert.match(list, /· Nobody \(no live thing or alias has this name now\)/);
  assert.match(list, /· thing #99999 \(no live thing has this id now\)/);
  assert.match(list, /· tam \(matches a thing or alias of yours now\)/);
});

test("always_here: dedupes by name as the hint compares and by id, and needs one of name or thing_id", async () => {
  await call({ action: "always_here", name: "Tamsin" });
  assert.match(await call({ action: "always_here", name: "TAMSIN" }), /already on your always-here list\. Nothing changed/);
  await call({ action: "always_here", thing_id: robin });
  assert.match(await call({ action: "always_here", thing_id: robin }), /Nothing changed/);
  assert.deepEqual(await stored("cue_hint_always_here"), ["Tamsin", robin]);
  assert.match(await call({ action: "always_here" }), /name or a thing_id/);
  assert.match(await call({ action: "always_here", name: "Tamsin", thing_id: 1 }), /name or a thing_id/);
  for (const thing_id of [0, -3, 1.5, "7"]) assert.match(await call({ action: "always_here", thing_id }), /whole number above 0/);
  assert.deepEqual(await stored("cue_hint_always_here"), ["Tamsin", robin]);
});

test("not_always_here removes by name or id, says when absent, and the last removal leaves []", async () => {
  await call({ action: "always_here", name: "Tamsin" });
  await call({ action: "always_here", thing_id: robin });
  assert.match(await call({ action: "not_always_here", name: "Orrin" }), /not on your always-here list\. Nothing changed/);
  assert.match(await call({ action: "not_always_here", thing_id: 4242 }), /not on your always-here list/);
  assert.match(await call({ action: "not_always_here", name: "tamsin" }), /Removed 'Tamsin'/);
  assert.deepEqual(await stored("cue_hint_always_here"), [robin]);
  assert.match(await call({ action: "not_always_here", thing_id: robin }), new RegExp(`Removed thing #${robin}`));
  assert.deepEqual(await stored("cue_hint_always_here"), []);
});

test("always_here: a full list refuses a new entry", async () => {
  await put("cue_hint_always_here", Array.from({ length: CUE_HINT_ALWAYS_HERE_MAX }, (_, i) => `name${i}`));
  assert.match(await call({ action: "always_here", name: "extra" }), /already holds 200 entries.*Nothing changed/);
  assert.match(await call({ action: "always_here", name: "NAME3" }), /Nothing changed/);
});

test("an unreadable stored value refuses every write to that list, changes nothing, and list says so", async () => {
  const bad: Array<[string, unknown]> = [
    ["name_allow", { name: "Hope" }], ["name_allow", "Hope"], ["name_allow", null], ["name_allow", ["Hope", 5]],
    ["name_allow", [{ name: "Hope", case: "loud" }]], ["name_allow", ["  "]],
    ["cue_hint_always_here", "Tamsin"], ["cue_hint_always_here", null], ["cue_hint_always_here", ["Tamsin", -1]],
    ["cue_hint_always_here", ["Tamsin", { id: 3 }]], ["cue_hint_always_here", [1.5]],
  ];
  for (const [key, value] of bad) {
    await put(key, value);
    const before = await stored(key);
    const calls = key === "name_allow"
      ? [{ action: "allow", name: "Wren" }, { action: "unallow", name: "Wren" }]
      : [{ action: "always_here", name: "Wren" }, { action: "not_always_here", name: "Wren" }, { action: "always_here", thing_id: robin }];
    for (const c of calls) assert.match(await call(c), /cannot read, so nothing was written.*Nothing changed/, `${key} ${JSON.stringify(value)} ${JSON.stringify(c)}`);
    assert.deepEqual(await stored(key), before, `${key} unchanged`);
    assert.match(await call({ action: "list" }), key === "name_allow" ? /Your allow list is stored in a form this cannot read/ : /Your always-here list is stored in a form this cannot read/);
  }
});

test("an unreadable always-here list does not stop the allow list, and the other way round", async () => {
  await put("cue_hint_always_here", "junk");
  await call({ action: "allow", name: "Hope" });
  assert.deepEqual(await stored("name_allow"), [{ name: "Hope", case: "capital" }]);
  await put("cue_hint_always_here", []);
  await put("name_allow", "junk");
  await call({ action: "always_here", name: "Tamsin" });
  assert.deepEqual(await stored("cue_hint_always_here"), ["Tamsin"]);
});

test("an unknown action is said, and writes nothing", async () => {
  assert.match(await call({ action: "forget" }), /Unknown action 'forget'.*Nothing changed/);
  assert.match(await call({}), /Unknown action ''/);
  assert.equal(await stored("name_allow"), undefined);
});

test("end to end: a name added with allow is read by loadScanThings and then matched by the scanner, and removing it stops that", async () => {
  const hope = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Hope', 'concept') RETURNING id`))!.id;
  const scanWith = async (text: string) => {
    const { things, allow } = await loadScanThings(dbOf(env));
    return buildNameScanner(things, { allow }).scan(text).things.map((h) => h.id);
  };
  assert.deepEqual(await scanWith("Hope came in"), [], "a common word is skipped before it is allowed");
  await call({ action: "allow", name: "Hope" });
  assert.deepEqual((await loadScanThings(dbOf(env))).allow, [{ name: "Hope", case: "capital" }]);
  assert.deepEqual(await scanWith("Hope came in"), [hope]);
  assert.deepEqual(await scanWith("she had hope of it"), [], "capital: not in lower case");
  await call({ action: "allow", name: "Hope", case: "any" });
  assert.deepEqual(await scanWith("she had hope of it"), [hope]);
  await call({ action: "unallow", name: "Hope" });
  assert.deepEqual(await scanWith("Hope came in"), []);
});

test("end to end: a name or id added with always_here is read by readAlwaysHere as the hint reads it", async () => {
  await call({ action: "always_here", name: "Tamsin" });
  await call({ action: "always_here", thing_id: robin });
  const read = await readAlwaysHere(env);
  assert.deepEqual([...read.names], ["tamsin"]);
  assert.deepEqual([...read.ids], [robin]);
  await call({ action: "not_always_here", name: "Tamsin" });
  const after = await readAlwaysHere(env);
  assert.equal(after.names.size, 0);
  assert.deepEqual([...after.ids], [robin]);
});

test("the tool is listed with its ceilings: name is capped, thing_id is a number, case is an enum", () => {
  const tool = TOOLS.find((x) => x.name === "graph_names")!;
  assert.ok(tool);
  const props = tool.inputSchema.properties as Record<string, { type: string; maxLength?: number; enum?: string[] }>;
  assert.equal(props.name.maxLength, 500);
  assert.equal(props.thing_id.type, "number");
  assert.deepEqual(props.case.enum, ["capital", "any"]);
  assert.deepEqual(props.action.enum, ["list", "allow", "unallow", "always_here", "not_always_here"]);
  assert.equal(TOOLS.findIndex((x) => x.name === "graph_names"), TOOLS.findIndex((x) => x.name === "graph_shape") + 1);
  // It repeats safely (it sets a list), so it takes no receipt and no allow_repeat.
  assert.equal("allow_repeat" in props, false);
});
