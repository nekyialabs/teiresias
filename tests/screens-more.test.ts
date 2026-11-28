// The edges of the read API: how deep a page may reach, what a failed call's reason may say, a mind's hue, and
// the weather a preview asks for.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { appHandlers, fetchWith } from "../src/index";
import { MAX_OFFSET } from "../src/http/screens/common";
import { previewOrient, handleMindOrient } from "../src/tools/ritual/orient";
import type { Env } from "../src/types";
import { ADMIN_KEY, startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const mind = (view: string, query = "") => w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${view}${query}`);

test("no page reaches deeper than the cap: logs, ticks and the sky's memory page", async () => {
  for (const bad of [`?calls_page=${MAX_OFFSET}&calls_size=100`, `?ticks_page=${MAX_OFFSET}&ticks_size=50`, `?calls_page=${MAX_OFFSET + 1}`]) {
    const r = await mind("logs", bad);
    assert.equal(r.status, 400, bad);
    assert.match(r.body.error, /too far in|whole number from/);
  }
  const sky = await mind("sky", `?memory_offset=${MAX_OFFSET + 1}`);
  assert.equal(sky.status, 400);
  assert.match(sky.body.error, /whole number from 0 to 1000000/);
  assert.equal((await mind("sky", `?memory_offset=${MAX_OFFSET}`)).status, 200);
  assert.equal((await mind("logs", "?calls_page=2&calls_size=100")).status, 200);
});

test("a failed call's reason is only ever a class: what the database holds that is not one is passed on as 'exception'", async () => {
  await w.base.db.exec(`ALTER TABLE tool_log DROP CONSTRAINT tool_log_err_class_check`);
  try {
    await w.base.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, err) VALUES ('mind_write', false, 1, $1), ('mind_write', true, 1, $1)`, ["Key (content)=(what I only told the garden) already exists"]);
    const rows = (await mind("logs", "?calls_size=5")).body.calls.rows;
    const odd = rows.filter((r: { tool: string; ms: number }) => r.tool === "mind_write" && r.ms === 1);
    assert.equal(odd.length, 2);
    assert.deepEqual(odd.map((r: { reason: string }) => r.reason).sort(), ["exception", "exception"]);
    assert.doesNotMatch(JSON.stringify(rows), /garden/);
  } finally {
    await w.base.db.exec(`DELETE FROM tool_log WHERE err LIKE 'Key (content)%';
      ALTER TABLE tool_log ADD CONSTRAINT tool_log_err_class_check CHECK ((err IS NULL) OR (err ~ '^[A-Za-z0-9_:.-]{1,128}$'))`);
  }
});

test("a mind added from the dashboard shows the hue the house chose; a mind named in the settings has none", async () => {
  const registryEnv = { ...w.env, POSTGRES: w.alpha.env.POSTGRES, MIND_TENANT_SLUG: "ORCHID", MIND_API_KEY: "orchid-key", MIND_NAME: "Orchid", MIND_PRONOUNS: "she/her" } as unknown as Env;
  const MINDS = {
    tenants: () => [{ slug: "ORCHID", env: registryEnv, paused: false, source: "registry" as const }],
    find: (slug: string) => (slug.toUpperCase() === "ORCHID" ? { hue: "sage" } : undefined),
    isEnvPaused: () => false,
    envEpoch: () => 0,
    matchConnector: () => null,
  };
  // As Minds.envFor does: the mind's env is the base env's, with the mind's own parts, so it carries MINDS too.
  (registryEnv as unknown as Record<string, unknown>).MINDS = MINDS;
  const env = { ...w.env, MINDS } as unknown as Env;
  const ask = async (route: string) => {
    const response = await fetchWith(new Request(`http://localhost${route}`, { headers: { Authorization: `Bearer ${ADMIN_KEY}` } }), env, appHandlers);
    assert.equal(response.status, 200, route);
    return response.json() as Promise<any>;
  };
  const home = await ask("/api/admin/pride/home");
  const hueOf = (slug: string) => home.minds.find((m: { slug: string }) => m.slug === slug).mind.hue;
  assert.equal(hueOf("ORCHID"), "sage");
  assert.equal(hueOf("ALPHA"), null, "named in the settings: no hue");
  assert.equal(hueOf(w.slug), null);
  assert.equal((await ask("/api/admin/pride/mind/orchid/room")).mind.hue, "sage");
  assert.equal((await ask("/api/admin/pride/mind/orchid/me")).mind.hue, "sage");
});

test("a preview keeps the weather it asked for for a minute; a real landing asks fresh", async () => {
  const realFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return new Response(JSON.stringify({ current: { temperature_2m: 51.2, weather_code: 61 } }), { status: 200 });
  }) as typeof fetch;
  try {
    // Coordinates, so the one request is the weather itself (a city name would be asked about once first).
    const env = { ...w.env, WEATHER_LOCATION: "10.5,-20.25" } as unknown as Env;
    const first = await previewOrient(env);
    const second = await previewOrient(env);
    assert.equal(asked, 1, "twice previewed, once asked");
    assert.match(first.text, /\*\*Conditions:\*\* rainy \(51F\)/);
    assert.match(second.text, /\*\*Conditions:\*\* rainy \(51F\)/);
    await handleMindOrient(env, {});
    assert.equal(asked, 2, "a landing asks for itself");
    await w.base.db.exec(`DELETE FROM landing_log; DELETE FROM landings`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
