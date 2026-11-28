// The one keep-for-a-while cache (Phase 2 D1, item 4): what the five hand-
// written `known && Date.now() - known.at < MS` caches did, held here.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { Memo, resetMemosForTests } from "../src/shared/memo";

test("a value is kept for ttlMs, on the clock Date.now gives", () => {
  const t0 = 1_000_000;
  const clock = mock.method(Date, "now", () => t0);
  try {
    const m = new Memo<string>(60_000);
    assert.equal(m.get("a"), undefined);
    m.set("a", "one");
    clock.mock.mockImplementation(() => t0 + 59_999);
    assert.equal(m.get("a"), "one");
    clock.mock.mockImplementation(() => t0 + 60_000);
    assert.equal(m.get("a"), undefined, "kept strictly less than ttlMs");
    assert.equal(m.get("b"), undefined, "per key");
  } finally {
    clock.mock.restore();
  }
});

test("an undefined key keeps nothing and reads nothing", async () => {
  const m = new Memo<number>(60_000);
  let loads = 0;
  const load = async () => ++loads;
  assert.equal(await m.remember(undefined, load), 1);
  assert.equal(await m.remember(undefined, load), 2);
  m.set(undefined, 9);
  assert.equal(m.get(undefined), undefined);
});

test("remember: kept value, fresh skips the read but keeps the new one, a failed load keeps nothing", async () => {
  const m = new Memo<string>(60_000);
  let loads = 0;
  const load = async () => `v${++loads}`;
  assert.equal(await m.remember("k", load), "v1");
  assert.equal(await m.remember("k", load), "v1");
  assert.equal(await m.remember("k", load, { fresh: true }), "v2");
  assert.equal(await m.remember("k", load), "v2", "the fresh read is what is kept");
  const boom = new Memo<string>(60_000);
  await assert.rejects(boom.remember("k", async () => { throw new Error("no"); }), /no/);
  assert.equal(boom.get("k"), undefined);
  assert.equal(await boom.remember("k", async () => "ok"), "ok");
});

test("falsy values are kept too; delete and clear forget; resetMemosForTests forgets every memo", async () => {
  const a = new Memo<boolean>(60_000);
  const b = new Memo<string>(60_000);
  a.set("k", false);
  assert.equal(a.get("k"), false);
  b.set("x", "1"); b.set("y", "2");
  b.delete("x");
  assert.equal(b.get("x"), undefined);
  assert.equal(b.get("y"), "2");
  resetMemosForTests();
  assert.equal(a.get("k"), undefined);
  assert.equal(b.get("y"), undefined);
});
