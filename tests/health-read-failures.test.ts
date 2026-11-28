import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { handleMindHealth } from "../src/tools/mind/health";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { failWhen } from "./helpers/spy-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
function failedQuery(pattern: RegExp, code?: string): Env {
  const error = Object.assign(new Error("simulated read failure"), { code });
  return { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), pattern, () => error, { later: true }) } as unknown as Env;
}

test("a successful empty entity count is a real zero", async () => {
  const out = await handleMindHealth(t.env);
  assert.match(out, /  Entities: +0\n/);
  assert.doesNotMatch(out, /couldn't read/);
});

test("a failed count is unreadable rather than zero and is named as a fault in Overall", async () => {
  for (const code of ["57014", "08006", undefined]) {
    const out = await handleMindHealth(failedQuery(/SELECT COUNT\(\*\) as c FROM entities$/, code));
    assert.match(out, /  Entities: +couldn't read/);
    assert.doesNotMatch(out, /  Entities: +0\n/);
    assert.match(out, /Overall: \S+ \d+ to look at: 1 measurement could not be read/);
  }
});

test("required counts can be reported as unreadable without pretending the mind is empty", async () => {
  const out = await handleMindHealth(failedQuery(/SELECT COUNT\(\*\) as c FROM entities$/));
  assert.match(out, /Entities: +couldn't read/);
  assert.match(out, /Overall: \S+ \d+ to look at: 1 measurement could not be read/);
});

test("failed graph reads do not display made-up zero connectivity or a numeric score", async () => {
  const out = await handleMindHealth(failedQuery(/WITH entity_stats AS/));
  assert.match(out, /Connected: +couldn't read/);
  assert.match(out, /Standing alone: +couldn't read/);
  assert.match(out, /GRAPH +\?/);
});
