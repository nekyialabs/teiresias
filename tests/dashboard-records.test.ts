import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_Q, ariaSort, askOf, buildRecordsQuery, cellView, databaseLabel, defaultTable, groupTables, nextSort, normalizeRecordsIndex, normalizeRecordsPage,
  rangeLabel, recordsParams, sortWords, stateTone, withoutSort, type ColumnInfo, type RecordsAsk,
} from "../dashboard/src/lib/views/records";

const NOW = Date.parse("2026-10-26T15:34:00Z");
const params = (query: string) => new URLSearchParams(query);

const indexAnswer = {
  view: "records",
  database: { name: "mind_wren", bytes: 43_000_000 },
  limits: { max_size: 100, default_size: 25, max_offset: 1_000_000 },
  tables: [
    { table: "entities", label: "entities", group: "memory", rows: 214, states: ["all", "live", "closed"], columns: ["id", "name", "kind"] },
    { table: "observations", label: "observations", group: "memory", rows: 1284, states: ["all", "live", "archived", "superseded"], columns: ["id", "entity", "memory", "felt", "added", "state"] },
    { table: "identity", label: "spine", group: "self", rows: 9, states: ["all", "live", "archived"], columns: ["id", "section", "line"] },
    { table: "night_log", label: "night passes", group: "night", rows: 900, states: ["all", "ok", "failed"], columns: ["id", "pass"] },
    { table: "odd", label: "odd", group: "elsewhere", rows: 1, columns: ["id"] },
    { label: "no table name" },
  ],
};

const pageAnswer = {
  table: "observations", label: "observations", group: "memory",
  columns: [
    { key: "id", type: "number", sortable: true },
    { key: "entity", type: "text", sortable: true },
    { key: "memory", type: "text", sortable: true, long: true },
    { key: "added", type: "time", sortable: true },
    { key: "state", type: "text", sortable: false },
    { key: "versions", type: "number", sortable: false },
    { key: "weird", type: "hologram", sortable: true },
  ],
  states: ["all", "live", "archived", "superseded"], state: "all", sort: "id", dir: "desc", q: null,
  page: 1, size: 25, total: 1284, pages: 52, long_text_cut_at: 1000,
  rows: [
    { id: 1302, entity: "Ada", memory: "Ada laughed when the kettle whistled.", added: "2026-10-26T15:24:00Z", state: "live", versions: 2, weird: { a: 1 }, extra: "never shown" },
    { id: 1214, entity: null, memory: "x".repeat(1000), added: "2026-10-12T08:00:00Z", state: "superseded", versions: 0 },
  ],
};

test("records: the table list is read as the server gave it, and nothing is invented", () => {
  const index = normalizeRecordsIndex(indexAnswer);
  assert.equal(index.tables.length, 5, "a table with no name is dropped");
  assert.deepEqual(index.tables[1].columns, ["id", "entity", "memory", "felt", "added", "state"]);
  assert.deepEqual(index.tables[4].states, ["all"], "a table that lists no states offers only all");
  assert.equal(index.database.bytes, 43_000_000);
  assert.equal(databaseLabel(index), "mind_wren · 41 MB");
  assert.deepEqual(index.limits, { max_size: 100, default_size: 25, max_offset: 1_000_000 });
  const empty = normalizeRecordsIndex(null);
  assert.deepEqual(empty.tables, []);
  assert.equal(empty.database.name, null);
  assert.equal(databaseLabel(empty), "database · 0 B");
});

test("records: a page keeps only the columns the server named, in the order it named them", () => {
  const page = normalizeRecordsPage(pageAnswer);
  assert.deepEqual(page.columns.map((c) => c.key), ["id", "entity", "memory", "added", "state", "versions", "weird"]);
  assert.equal(page.columns[6].type, "text", "a type we do not know is text");
  assert.equal(page.columns[2].long, true, "the server's long flag is kept");
  assert.equal(page.columns[1].long, undefined, "and a column without it has none");
  assert.deepEqual(Object.keys(page.rows[0]), page.columns.map((c) => c.key), "a field the server did not list as a column is not shown");
  assert.equal(page.rows[0].weird, '{"a":1}', "something that is not a plain value is shown as text, never as markup");
  assert.equal(page.rows[1].entity, null);
  assert.equal(page.total, 1284);
  assert.equal(normalizeRecordsPage(null).rows.length, 0);
  assert.equal(normalizeRecordsPage({ page: 0, size: 0, pages: 0 }).page, 1);
  assert.equal(normalizeRecordsPage({ dir: "sideways" }).dir, "desc");
});

test("records: the query is built only from what the server offered", () => {
  const index = normalizeRecordsIndex(indexAnswer);
  const offered = { tables: index.tables.map((t) => t.table), states: index.tables[1].states, columns: index.tables[1].columns, limits: index.limits };
  const ask = (over: Partial<RecordsAsk>): RecordsAsk => ({ table: "observations", page: 1, size: null, sort: null, dir: null, state: null, q: "", ...over });

  assert.deepEqual(buildRecordsQuery(ask({}), offered), { table: "observations" });
  assert.deepEqual(buildRecordsQuery(ask({ table: "mind_settings" }), offered), {}, "a table that was not listed is not asked for");
  assert.deepEqual(buildRecordsQuery(ask({ table: null }), offered), {});
  assert.deepEqual(buildRecordsQuery(ask({ state: "superseded" }), offered), { table: "observations", state: "superseded" });
  assert.deepEqual(buildRecordsQuery(ask({ state: "closed" }), offered), { table: "observations" }, "a state this table does not have is dropped");
  assert.deepEqual(buildRecordsQuery(ask({ state: "all" }), offered), { table: "observations" });
  assert.deepEqual(buildRecordsQuery(ask({ sort: "added", dir: "asc" }), offered), { table: "observations", sort: "added", dir: "asc" });
  assert.deepEqual(buildRecordsQuery(ask({ sort: "password_hash", dir: "asc" }), offered), { table: "observations" }, "a column that was not listed is never sorted by");
  assert.deepEqual(buildRecordsQuery(ask({ sort: "state" }), { ...offered, sortable: ["id", "added"] }), { table: "observations" }, "nor one the page said cannot be sorted");
  assert.deepEqual(buildRecordsQuery(ask({ sort: "added", dir: "desc" }), { ...offered, sortable: ["id", "added"] }), { table: "observations", sort: "added", dir: "desc" });
  assert.deepEqual(buildRecordsQuery(ask({ sort: "id" }), { tables: offered.tables }), { table: "observations" }, "with no list of columns, no sort is sent");
  assert.deepEqual(buildRecordsQuery(ask({ page: 3, size: 50 }), offered), { table: "observations", page: 3, size: 50 });
  assert.deepEqual(buildRecordsQuery(ask({ size: 5000 }), offered), { table: "observations", size: 100 }, "a size is held to the server's limit");
  assert.deepEqual(buildRecordsQuery(ask({ size: 0 }), offered), { table: "observations", size: 1 });
  assert.deepEqual(buildRecordsQuery(ask({ page: 999_999, size: 100 }), offered), { table: "observations", page: 10_001, size: 100 }, "a page is held to the deepest row the server reaches");
  assert.deepEqual(buildRecordsQuery(ask({ q: "  kettle  " }), offered), { table: "observations", q: "kettle" });
  assert.equal((buildRecordsQuery(ask({ q: "x".repeat(500) }), offered).q as string).length, MAX_Q);
  assert.deepEqual(buildRecordsQuery(ask({ q: "   " }), offered), { table: "observations" });
});

test("records: a bookmarked sort the server refuses is dropped, so the table opens in its own order", () => {
  const ask: RecordsAsk = { table: "observations", page: 3, size: 50, sort: "state", dir: "asc", state: "live", q: "kettle" };
  assert.deepEqual(withoutSort(ask), { ...ask, sort: null, dir: null }, "everything else the person asked for is kept");
  assert.equal(withoutSort({ ...ask, sort: null, dir: null }), null, "with no sort there is nothing to drop, so no loop");
  assert.deepEqual(recordsParams(withoutSort(ask)!), { table: "observations", page: "3", size: "50", state: "live", q: "kettle" });
});

test("records: the address holds a request and reads back as the same one", () => {
  const sample: RecordsAsk[] = [
    { table: "observations", page: 1, size: null, sort: null, dir: null, state: null, q: "" },
    { table: "observations", page: 4, size: 50, sort: "added", dir: "asc", state: "live", q: "kettle" },
  ];
  for (const ask of sample) assert.deepEqual(askOf(new URLSearchParams(recordsParams(ask))), ask);
  assert.deepEqual(recordsParams(sample[0]), { table: "observations" }, "defaults are left out of the address");
  const odd = askOf(params("table=observations&page=-3&size=abc&dir=sideways&q=%20hi%20&sort=id"));
  assert.equal(odd.page, 1);
  assert.equal(odd.size, null);
  assert.equal(odd.dir, null);
  assert.equal(odd.q, "hi");
  assert.equal(askOf(params("")).table, null);
  assert.equal(askOf(params(`q=${"y".repeat(300)}`)).q.length, MAX_Q);
});

test("records: tables are grouped in the order a person finds them", () => {
  const { tables } = normalizeRecordsIndex(indexAnswer);
  assert.deepEqual(groupTables(tables).map((g) => g.group), ["memory", "self", "night", "elsewhere"]);
  assert.deepEqual(groupTables(tables)[0].tables.map((t) => t.table), ["entities", "observations"]);
  assert.equal(defaultTable(tables), "observations");
  assert.equal(defaultTable(tables.filter((t) => t.table !== "observations")), "entities");
  assert.equal(defaultTable([]), null);
});

test("records: sorting flips on the same column, and starts sensibly on another", () => {
  const num: ColumnInfo = { key: "id", type: "number", sortable: true };
  const text: ColumnInfo = { key: "entity", type: "text", sortable: true };
  const fixed: ColumnInfo = { key: "state", type: "text", sortable: false };
  assert.deepEqual(nextSort({ sort: "id", dir: "desc" }, num), { sort: "id", dir: "asc" });
  assert.deepEqual(nextSort({ sort: "id", dir: "asc" }, num), { sort: "id", dir: "desc" });
  assert.deepEqual(nextSort({ sort: "id", dir: "desc" }, text), { sort: "entity", dir: "asc" });
  assert.deepEqual(nextSort({ sort: "entity", dir: "asc" }, num), { sort: "id", dir: "desc" });
  assert.deepEqual(nextSort({ sort: "id", dir: "desc" }, fixed), { sort: "id", dir: "desc" }, "a column that cannot be sorted does nothing");
  assert.equal(ariaSort({ sort: "id", dir: "asc" }, num), "ascending");
  assert.equal(ariaSort({ sort: "id", dir: "desc" }, num), "descending");
  assert.equal(ariaSort({ sort: "id", dir: "desc" }, text), "none");
});

test("records: paging and sort in words", () => {
  const page = normalizeRecordsPage(pageAnswer);
  assert.equal(rangeLabel(page), "1–2 of 1,284");
  assert.equal(rangeLabel({ ...page, page: 3, size: 25 }), "51–52 of 1,284");
  assert.equal(rangeLabel({ ...page, total: 0, rows: [] }), "no rows");
  assert.equal(rangeLabel({ ...page, page: 9, rows: [] }), "no rows on page 9");
  assert.equal(sortWords(page), "sorted by id, largest first");
  assert.equal(sortWords({ ...page, sort: "added", dir: "desc" }), "sorted by added, newest first");
  assert.equal(sortWords({ ...page, sort: "entity", dir: "asc" }), "sorted by entity, a to z");
  assert.equal(sortWords({ ...page, sort: "added", dir: "asc" }), "sorted by added, oldest first");
});

test("records: a cell is text, whatever it holds", () => {
  const page = normalizeRecordsPage(pageAnswer);
  const col = (key: string): ColumnInfo => page.columns.find((c) => c.key === key)!;
  const view = (value: Parameters<typeof cellView>[0], key: string) => cellView(value, col(key), NOW, "UTC", 1000);
  assert.deepEqual(view(null, "entity"), { text: "—", kind: "empty", cut: false });
  assert.deepEqual(view(1302, "id"), { text: "1302", kind: "mono", cut: false }, "an id is shown as it is");
  assert.deepEqual(view(1284, "versions"), { text: "1,284", kind: "mono", cut: false });
  assert.deepEqual(view(0.12345, "versions"), { text: "0.123", kind: "mono", cut: false });
  assert.deepEqual(view("2026-10-26T15:24:00Z", "added"), { text: "today 15:24", kind: "mono", cut: false });
  assert.deepEqual(view("2026-10-12T08:00:00Z", "added"), { text: "12 Oct", kind: "mono", cut: false });
  assert.equal(view(true, "id").text, "yes");
  assert.deepEqual(view("live", "state"), { text: "live", kind: "state", cut: false });
  assert.deepEqual(view("Ada", "entity"), { text: "Ada", kind: "plain", cut: false });
  assert.equal(view("a".repeat(100), "memory").kind, "long");
  assert.equal(view("a".repeat(1000), "memory").cut, true, "a text at the server's limit says it was cut");
  assert.equal(view("a".repeat(999), "memory").cut, false);
  assert.equal(view("<img src=x onerror=alert(1)>", "entity").text, "<img src=x onerror=alert(1)>", "markup is shown as the characters it is");
  assert.equal(stateTone("live"), "blue");
  assert.equal(stateTone("superseded"), "amber");
  assert.equal(stateTone("archived"), "plain");
  assert.equal(stateTone("failed"), "red");
});
