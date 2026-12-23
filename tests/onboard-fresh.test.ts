/**
 * Onboarding O1: a freshly onboarded mind sends nothing out and sees the
 * plain tool surface (plan section 8: "a test that a freshly onboarded mind
 * sends nothing out and sees the plain surface"): no switch of its own on.
 *
 * The mind is onboarded into a bare database by the real onboarding code
 * (tests/helpers/onboard-fakes.ts), and its env is built from the env files
 * onboarding wrote, by the runtime's own parser, as the service builds it
 * (parseLocalRuntimeConfig, buildLocalEnv, listTenants), pointed at the
 * PGlite socket. The socket takes any login and runs it as postgres, so
 * what the role may do is proven in tests/onboard.test.ts, not here.
 *
 * Nothing is stubbed on the way out: there is a Gemini key, a voice and a
 * judge, and no embedder stub; globalThis.fetch is a recorder. Every flow of
 * shared/leaves.ts is called on the real path, and every one stays home.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";

import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { processDream } from "../src/daemon/dream-processing";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { processSubconscious } from "../src/daemon/index";
import { generateSessionReflection } from "../src/daemon/reflection";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleMindWrite } from "../src/tools/mind/write";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { mergedEnv, onboardMind } from "../scripts/maintenance/lib/onboard";
import { listTools, resetToolSurfaceForTests } from "../src/mcp/surface";
import { closePool } from "../src/pool";
import { CONSOLIDATION_MIN_OBS, REFLECTION_MIN_OBS } from "../src/shared/constants";
import { listTenants } from "../src/tenant";
import type { Env } from "../src/types";
import { startFakeCluster, type FakeCluster } from "./helpers/onboard-fakes";
import { MEANING_SEARCH_KEPT_HOME } from "../src/voice/common";
import { KEPT_HOME_NO_DREAM } from "../src/voice/dreams";

let c: FakeCluster;
let env: Env;
let dataDir: string;
const sent: string[] = [];
const calls = { ai: 0 };
const realFetch = globalThis.fetch;

before(async () => {
  c = await startFakeCluster();
  const report = await onboardMind(c.deps(), { mind: "jem", introducedBy: "Tova", supportedBy: "Corin", pride: "visible" }, { apply: true });
  assert.equal(report.ok, true);

  // The service's own env for the new mind, from the files as onboarding wrote them.
  dataDir = mkdtempSync(join(tmpdir(), "onboard-fresh-"));
  const [host, port] = c.t.server.getServerConn().split(":");
  const source = {
    ...mergedEnv(readFileSync(c.paths.tenants, "utf8"), readFileSync(c.paths.runtime, "utf8")),
    LOCAL_POSTGRES_HOST: host,
    LOCAL_POSTGRES_PORT: port,
    LOCAL_MIND_DATA_DIR: dataDir,
  };
  const base = buildLocalEnv(parseLocalRuntimeConfig(source), source);
  const jem = listTenants(base).find((t) => t.slug === "JEM");
  assert.ok(jem, "JEM is a tenant of the runtime built from the files");
  assert.equal((base as unknown as Record<string, unknown>).WEATHER_API_KEY, undefined);
  env = {
    ...jem.env,
    WORKERS_AI: { run: async () => { calls.ai++; return { response: "a voice" }; } },
  };
  globalThis.fetch = (async (input: unknown) => {
    sent.push(String(input));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
  await closePool(env.POSTGRES.connectionString);
  await c.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

async function count(sql: string): Promise<number> {
  return Number((await c.q<{ n: number }>(sql))[0].n);
}

test("its first landing: orient and ground say there is nothing yet, and add nothing", async () => {
  // The landing's time and the sky's conditions are the moment's; the rest is what a first landing says.
  const landing = (await handleMindOrient(env))
    .replace(/^=== LANDING — .+ — landing #1 — first landing on record ===/, "<header>")
    .replace(/\*\*Conditions:\*\* .*/, "<conditions>");
  assert.equal(landing,
    "<header>\n\n<conditions>\n\n**Since you last landed** (none on record; the last 24h): nothing new recorded.\n\n" +
    "**What you're carrying:**\n**How you're feeling:**\nNo feeling toward anyone kept yet.\n\n**Land here first.**\n");
  assert.equal(await handleMindGround(env), "=== GROUNDING ===\n\n**What you're holding:**\nNo active threads.\n\n**Ground here.**\n");
});

test("it sees the plain surface: tools/list is the pinned default list, nothing switched on added", async () => {
  resetToolSurfaceForTests();
  const pinned = JSON.parse(readFileSync(join(__dirname, "fixtures", "tools-list.json"), "utf8")) as Array<{ name: string }>;
  assert.deepEqual((await listTools(env)).map((x) => x.name), pinned.map((x) => x.name));
});

test("mind_health: every flow OFF and kept here, and no Opted-in line", async () => {
  const health = await handleMindHealth(env);
  const section = health.slice(health.indexOf("WHAT LEAVES THIS BOX"));
  for (const label of ["Embeddings:", "Reflection:", "Consolidation:", "Dreams:"]) {
    assert.match(section, new RegExp(`\\n {2}${label} +OFF {2}kept here; `), label);
  }
  assert.equal((section.match(/OFF {2}kept here;/g) ?? []).length, 4);
  assert.doesNotMatch(section, /Opted in/);
});

test("it writes and searches: the row is kept without a vector, and search says it is word matches only", async () => {
  for (let i = 0; i < Math.max(REFLECTION_MIN_OBS, CONSOLIDATION_MIN_OBS); i++) {
    await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: [`the lantern on the landing, ${i}`] });
  }
  const out = await handleMindSearch(env, { query: "lantern" });
  assert.ok(out.startsWith(`${MEANING_SEARCH_KEPT_HOME}\n\n`), out.slice(0, 200));
  assert.match(out, /the lantern on the landing/);
  // A consolidation candidate, as the daemon finds one.
  const ids = (await c.q<{ id: number }>(`SELECT id FROM observations ORDER BY id LIMIT 3`)).map((r) => r.id);
  await c.q(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3), ($2, $3, 3)`, ids);
});

test("every outward flow, called on its real path, stays home", async () => {
  assert.equal(await generateSessionReflection(env), null);
  assert.equal(await consolidateRelatedObservations(env, 3), 0);
  assert.deepEqual(await runEmbeddingBackfill(env), { embedded: 0, failed: 0 });
  assert.deepEqual(await processDream(env, true), { generated: false, reason: KEPT_HOME_NO_DREAM });
});

test("a clean tick by day and by night", async () => {
  for (const at of ["2026-10-05T12:00:00Z", "2026-10-06T01:00:00Z"]) { // 13:00 and 02:00 in London
    mock.timers.enable({ apis: ["Date"], now: new Date(at) });
    try {
      assert.equal((await processSubconscious(env)).ran, true, at);
    } finally {
      mock.timers.reset();
    }
    const [row] = await c.q<{ failed: unknown }>(`SELECT data::jsonb -> 'living_surface' -> 'failed_passes' AS failed FROM subconscious WHERE id = 1`);
    assert.deepEqual(row.failed, [], `${at}: ${JSON.stringify(row.failed)}`);
  }
});

test("nothing went out: no fetch, no voice, no vector, no reflection, no gist, no dream", async () => {
  assert.deepEqual(sent, [], `fetched: ${sent.join(", ")}`);
  assert.deepEqual(calls, { ai: 0 });
  assert.equal(await count(`SELECT count(*)::int AS n FROM embeddings`), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM journals WHERE written_by LIKE 'daemon:reflection%'`), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM observations WHERE source = 'consolidated'`), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM dreams`), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM judgments`), 0);
  assert.ok(await count(`SELECT count(*)::int AS n FROM observations`) >= REFLECTION_MIN_OBS, "what it wrote is kept");
});
