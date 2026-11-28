import assert from "node:assert/strict";
import { test } from "node:test";
import { FLOOR_NAV, dbWhere } from "../dashboard/src/lib/views/floor";

test("floor nav: the five sections, in page order, each named once", () => {
  assert.deepEqual(FLOOR_NAV.map((s) => s.id), ["answering", "landing", "records", "database", "logs"]);
  assert.equal(new Set(FLOOR_NAV.map((s) => s.label)).size, FLOOR_NAV.length);
});

test("floor nav: where the database browser is, said from the database down", () => {
  assert.deepEqual(dbWhere("memory", "observations"), ["Database", "memory", "observations"]);
  assert.deepEqual(dbWhere("", "identity"), ["Database", "identity"]);
  assert.deepEqual(dbWhere(null, "identity"), ["Database", "identity"]);
});
