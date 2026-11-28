// Records, the read-only database browser: what may be seen is exactly what is on the lists, and a request can
// add nothing to them. Through the real router, on the invented world.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { MAX_OFFSET, MAX_SIZE, TABLES, columnsOf } from "../src/http/screens/records";
import { startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const records = (query = "") => w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/records${query}`);
const table = async (name: string, query = "") => {
  const r = await records(`?table=${name}${query}`);
  assert.equal(r.status, 200, `${name}${query}: ${r.text.slice(0, 300)}`);
  return r.body;
};

test("the list: each table with its label, group, rows, states and columns; the size of the database", async () => {
  const r = await records();
  assert.equal(r.status, 200);
  assert.ok(r.body.database.bytes > 0);
  assert.deepEqual(r.body.limits, { max_size: 100, default_size: 25, max_offset: 1_000_000 });
  assert.deepEqual(r.body.tables.map((t: { table: string }) => t.table), TABLES.map((t) => t.table));
  const obs = r.body.tables.find((t: { table: string }) => t.table === "observations");
  assert.deepEqual({ label: obs.label, group: obs.group, rows: obs.rows, states: obs.states }, {
    label: "observations", group: "memory", rows: 9, states: ["all", "live", "archived", "superseded"],
  });
  assert.equal(r.body.tables.find((t: { table: string }) => t.table === "identity").label, "spine");
  assert.equal(r.body.tables.find((t: { table: string }) => t.table === "events").label, "episodes");
});

test("every table reads; every state; every sortable column, both ways (so every statement the view can build is valid)", async () => {
  for (const def of TABLES) {
    const base = await table(def.table, "&size=5");
    assert.equal(base.table, def.table);
    assert.deepEqual(base.columns.map((c: { key: string }) => c.key), columnsOf(def.table));
    // A column the server cuts for the list says so (`long`), so a reading card knows which text is the memory itself; no other column carries the flag.
    assert.deepEqual(base.columns.filter((c: { long?: boolean }) => c.long).map((c: { key: string }) => c.key), def.cols.filter((c) => c.long).map((c) => c.key), `${def.table}: the long columns are flagged`);
    assert.ok(base.rows.length <= 5);
    for (const row of base.rows) assert.deepEqual(Object.keys(row), columnsOf(def.table), `${def.table}: a row has exactly the listed columns`);
    for (const state of Object.keys(def.states ?? {})) await table(def.table, `&size=5&state=${state}`);
    for (const col of def.cols.filter((c) => c.sort)) {
      for (const dir of ["asc", "desc"]) await table(def.table, `&size=5&sort=${col.key}&dir=${dir}`);
    }
    if (def.search) await table(def.table, "&q=ada&size=5");
  }
});

test("observations: states, search, the shape of a row", async () => {
  const all = await table("observations");
  assert.equal(all.total, 9);
  assert.equal(all.rows[0].id, w.ids.m9, "newest id first by default");
  assert.deepEqual(all.rows.find((r: { id: number }) => r.id === w.ids.m4).state, "superseded");
  const m4 = all.rows.find((r: { id: number }) => r.id === w.ids.m4);
  assert.equal(m4.superseded_by, w.ids.m3);
  assert.equal(all.rows.find((r: { id: number }) => r.id === w.ids.m7).versions, 1);
  assert.equal(all.rows.find((r: { id: number }) => r.id === w.ids.m1).entity, "Ada");

  assert.equal((await table("observations", "&state=live")).total, 7);
  assert.equal((await table("observations", "&state=archived")).total, 1);
  assert.equal((await table("observations", "&state=superseded")).total, 1);
  assert.deepEqual((await table("observations", "&q=courgettes")).rows.map((r: { id: number }) => r.id), [w.ids.m6]);
  assert.deepEqual((await table("observations", "&q=INES&state=live&sort=id&dir=asc")).rows.map((r: { id: number }) => r.id), [w.ids.m5, w.ids.m7]);
  assert.equal((await table("observations", "&q=zzz-nothing-like-this")).total, 0);
});

test("no vector, key, hash or secret is on any list; the tables that hold them are not tables here", async () => {
  const forbidden = /embed|vector|secret|token|password|hash|api_?key|cookie|result/i;
  for (const def of TABLES) {
    for (const c of def.cols) assert.doesNotMatch(c.key, forbidden, `${def.table}.${c.key}`);
    assert.doesNotMatch(def.table, /embed|receipt|migration|settings|subconscious|images|sessions?$/, def.table);
  }
  for (const name of ["embeddings", "embedding_waiting", "write_receipts", "schema_migrations", "mind_settings", "subconscious", "images", "self_reads", "pg_catalog.pg_user", "pg_user"]) {
    const r = await records(`?table=${name}`);
    assert.equal(r.status, 400, name);
    assert.match(r.body.error, /not a table this view shows/);
  }
  // The text of a landing is not in the database view (the Landing view has it).
  assert.ok(!columnsOf("landing_log")!.includes("text"));
  // A vector cannot show up in any answer: the fixture has seven, and none of the bodies carries one.
  const bodies = [(await records()).text, ...(await Promise.all(TABLES.map((d) => records(`?table=${d.table}&size=100`)))).map((r) => r.text)];
  for (const body of bodies) assert.doesNotMatch(body, /0\.1,0\.1,0\.1/, "no vector");
});

test("a request adds no table, column or SQL: what is not on the lists is refused", async () => {
  const refused: Array<[string, RegExp]> = [
    ["?table=observations;DROP TABLE observations", /not a table/],
    ["?table=observations%20t", /not a table/],
    ["?table=OBSERVATIONS", /not a table/],
    ["?table=observations&sort=embedding", /sort must be one of/],
    ["?table=observations&sort=id;DROP%20TABLE%20observations", /sort must be one of/],
    ["?table=observations&sort=memory", /sort must be one of/],
    ["?table=observations&sort=state", /sort must be one of/],
    ["?table=observations&dir=asc;--", /dir must be asc or desc/],
    ["?table=observations&dir=ASC", /dir must be asc or desc/],
    ["?table=observations&state=live'%20OR%20'1'='1", /state must be one of/],
    ["?table=observations&state=archived)%20OR%20(1=1", /state must be one of/],
    ["?table=observations&state=constructor", /state must be one of/],
    ["?table=mood_log&state=live", /state must be one of all/],
    ["?table=mood_log&q=x", /cannot be searched/],
    [`?table=observations&q=${"x".repeat(101)}`, /at most 100 characters/],
  ];
  for (const [query, why] of refused) {
    const r = await records(query);
    assert.equal(r.status, 400, query);
    assert.match(r.body.error, why, query);
    assert.deepEqual(Object.keys(r.body), ["error"]);
  }
  // Columns cannot be asked for at all: the list is the list.
  const asked = await table("observations", "&columns=embedding,content&select=*");
  assert.deepEqual(asked.rows[0] && Object.keys(asked.rows[0]), columnsOf("observations"));
});

test("q is a value, not SQL: quotes and wildcards are literal", async () => {
  await w.base.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2), ($1, $3)`, [w.ids.ada, "It was 100% warm", "It was 100 warm"]);
  const percent = await table("observations", "&q=100%25");
  assert.equal(percent.total, 1, "% is a character, not a wildcard");
  assert.match(percent.rows[0].memory, /100% warm/);
  assert.equal((await table("observations", "&q=%25")).total, 1, "a lone % finds only the % in the data");
  assert.equal((await table("observations", "&q=_")).total, 0, "a lone _ is not 'any character'");
  assert.equal((await table("observations", "&q=%27%20OR%20%271%27%3D%271")).total, 0, "' OR '1'='1 is just text");
  assert.equal((await table("observations", "&q=%5C")).total, 0, "a backslash is a character");
  await w.base.db.query(`DELETE FROM observations WHERE content LIKE 'It was 100%'`);
});

test("paging: size and page are bounded, pages cover the table once, and the order is stable", async () => {
  for (const bad of ["&size=0", `&size=${MAX_SIZE + 1}`, "&size=ten", "&size=-1", "&page=0", "&page=x", `&page=${MAX_OFFSET + 1}`]) {
    const r = await records(`?table=observations${bad}`);
    assert.equal(r.status, 400, bad);
    assert.match(r.body.error, /whole number from/);
  }
  const deep = await records(`?table=observations&size=100&page=${MAX_OFFSET}`);
  assert.equal(deep.status, 400);
  assert.match(deep.body.error, /too far in/);

  const max = await table("observations", `&size=${MAX_SIZE}`);
  assert.equal(max.size, 100);
  assert.equal(max.rows.length, 9);
  assert.equal(max.pages, 1);

  // Many rows with the same weight: pages must still tile the table exactly.
  const seen: number[] = [];
  for (let page = 1; page <= 4; page++) {
    const p = await table("observations", `&size=3&page=${page}&sort=weight&dir=asc`);
    assert.equal(p.page, page);
    assert.equal(p.pages, 3);
    seen.push(...p.rows.map((r: { id: number }) => r.id));
  }
  assert.equal(seen.length, 9, "the fourth page is empty");
  assert.equal(new Set(seen).size, 9, "no row twice");
  const again: number[] = [];
  for (let page = 1; page <= 3; page++) again.push(...(await table("observations", `&size=3&page=${page}&sort=weight&dir=asc`)).rows.map((r: { id: number }) => r.id));
  assert.deepEqual(again, seen, "the same order every time");

  const beyond = await table("observations", "&size=5&page=99");
  assert.deepEqual({ rows: beyond.rows.length, total: beyond.total }, { rows: 0, total: 9 });
});

test("long text is cut in the list", async () => {
  const id = Number((await w.base.db.query<{ id: string }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [w.ids.ada, "w".repeat(5000)])).rows[0].id);
  try {
    const r = await table("observations", "&size=1");
    assert.equal(r.rows[0].id, id);
    assert.equal(r.rows[0].memory.length, 1000);
    assert.equal(r.long_text_cut_at, 1000);
  } finally {
    await w.base.db.query(`DELETE FROM observations WHERE id = $1`, [id]);
  }
});

test("the memory links table never shows a quote or a judgment (the words of a memory)", async () => {
  const columns = columnsOf("memory_links")!;
  for (const name of ["quote", "judgment", "reason", "resolution_note"]) assert.ok(!columns.includes(name), name);
  const confirmed = await table("memory_links", "&state=confirmed");
  assert.equal(confirmed.total, 2);
  assert.equal((await table("memory_links", "&state=proposed")).total, 1);
});
