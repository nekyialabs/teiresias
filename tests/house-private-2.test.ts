// Cleanup round 2: the place the weather is read for is the house's setting;
// threads.source has a neutral default (migration 0022).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { buildLocalEnv } from "../src/local/env";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { WEATHER_MOODS, WMO_ATMOSPHERE, atmosphereOfWmo, forgetWeatherPlaces, getCurrentWeather, tempSuffix, weatherLocation, weatherUnits } from "../src/shared/weather-api";
import { previewOrient, previewWeatherKey } from "../src/tools/ritual/orient";
import { handleMindInnerWeather } from "../src/tools/weather/inner-weather";
import type { Env } from "../src/types";
import { pgSkip } from "./helpers/real-pg";
import { startTestDb, type TestDb } from "./helpers/test-db";

// ---------------------------------------------------------------------------
// The weather place
// ---------------------------------------------------------------------------

// Open-Meteo, stubbed: the geocoding host answers `geocode`, the forecast host answers `forecast`. No network.
type Stub = Response | Error | ((url: URL) => Response | Promise<Response>);
function fakeWeather(opts: { geocode?: Stub; forecast?: Stub } = {}) {
  const realFetch = globalThis.fetch;
  const urls: URL[] = [];
  const forecastOk = () => new Response(JSON.stringify({ current: { temperature_2m: 51.2, weather_code: 61 } }), { status: 200 });
  const geocodeOk = () => new Response(JSON.stringify({ results: [{ name: "Testville", latitude: 10.5, longitude: -20.25 }] }), { status: 200 });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    const stub = url.hostname === "geocoding-api.open-meteo.com" ? (opts.geocode ?? geocodeOk) : url.hostname === "api.open-meteo.com" ? (opts.forecast ?? forecastOk) : null;
    if (stub === null) throw new Error(`unexpected host ${url.hostname}`);
    if (stub instanceof Error) throw stub;
    if (stub instanceof Response) return stub.clone();
    // A stub that never answers still ends when the caller's timer aborts it.
    return await new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      Promise.resolve(stub(url)).then(resolve, reject);
    });
  }) as typeof fetch;
  const forecasts = () => urls.filter((u) => u.hostname === "api.open-meteo.com");
  const geocodes = () => urls.filter((u) => u.hostname === "geocoding-api.open-meteo.com");
  return { urls, forecasts, geocodes, restore: () => { globalThis.fetch = realFetch; forgetWeatherPlaces(); } };
}

/** Say nothing on the log while a test makes the code complain; hand back what it said. */
function quietLog(): { said: string[]; restore: () => void } {
  const said: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { said.push(args.join(" ")); };
  return { said, restore: () => { console.error = original; } };
}

test("weather: a latitude,longitude place is used directly: one request, the coordinates, no key", async () => {
  const spy = fakeWeather();
  try {
    const got = await getCurrentWeather({ WEATHER_LOCATION: " 10.5, -20.25 " } as Env);
    assert.equal(spy.geocodes().length, 0, "nothing to look up");
    assert.equal(spy.forecasts().length, 1);
    const asked = spy.forecasts()[0]!;
    assert.equal(asked.searchParams.get("latitude"), "10.5");
    assert.equal(asked.searchParams.get("longitude"), "-20.25");
    assert.equal(asked.searchParams.get("current"), "temperature_2m,weather_code");
    assert.equal(asked.searchParams.get("temperature_unit"), "fahrenheit");
    assert.deepEqual([...asked.searchParams.keys()].sort(), ["current", "latitude", "longitude", "temperature_unit"], "nothing else is in the request");
    assert.deepEqual(got, { atmosphere: "rainy", temp_f: 51, location: "10.5, -20.25", weather_code: 61 });
  } finally {
    spy.restore();
  }
});

test("weather: a city name is geocoded once, then asked about by its coordinates; the answer is kept for the life of the process", async () => {
  const spy = fakeWeather();
  try {
    const env = { WEATHER_LOCATION: " Testville " } as Env;
    const first = await getCurrentWeather(env);
    const second = await getCurrentWeather(env);
    assert.equal(spy.geocodes().length, 1, "geocoded once");
    const geo = spy.geocodes()[0]!;
    assert.equal(geo.searchParams.get("name"), "Testville", "trimmed, and sent encoded");
    assert.equal(geo.searchParams.get("count"), "1");
    assert.equal(spy.forecasts().length, 2, "the weather itself is asked each time");
    for (const f of spy.forecasts()) {
      assert.equal(f.searchParams.get("latitude"), "10.5");
      assert.equal(f.searchParams.get("longitude"), "-20.25");
      assert.equal(f.searchParams.has("name"), false, "the forecast request does not carry the name");
    }
    assert.deepEqual([first.atmosphere, first.temp_f, first.location], ["rainy", 51, "Testville"]);
    assert.deepEqual(second, first);

    // The setting changed: the new place is asked about afresh.
    await getCurrentWeather({ WEATHER_LOCATION: "Elsewhere" } as Env);
    assert.equal(spy.geocodes().length, 2);
    assert.equal(spy.geocodes()[1]!.searchParams.get("name"), "Elsewhere");
  } finally {
    spy.restore();
  }
});

test("weather: a place the geocoder cannot find is said once in the log, with its class and name only, and nothing more is asked", async () => {
  const spy = fakeWeather({ geocode: new Response(JSON.stringify({ generationtime_ms: 0.4 }), { status: 200 }) });
  const log = quietLog();
  try {
    const env = { WEATHER_LOCATION: "Nowhereville" } as Env;
    const a = await getCurrentWeather(env);
    const b = await getCurrentWeather(env);
    assert.deepEqual([a.atmosphere, a.temp_f, a.location], [null, null, "Nowhereville"]);
    assert.equal(a.error, "place not found");
    assert.deepEqual(b, a);
    assert.equal(spy.forecasts().length, 0, "no place, so no weather is asked");
    assert.equal(spy.geocodes().length, 1, "not found is kept too: asked once");
    assert.equal(log.said.length, 1, "said once");
    assert.match(log.said[0]!, /^\[weather\] no place found/);
    assert.match(log.said[0]!, /Nowhereville/);
  } finally {
    log.restore();
    spy.restore();
  }
});

test("weather: a geocoding request that fails is not kept as 'not found': the next lookup asks again", async () => {
  let turn = 0;
  const spy = fakeWeather({
    geocode: () => (turn++ === 0 ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ results: [{ latitude: 1, longitude: 2 }] }), { status: 200 })),
  });
  const log = quietLog();
  try {
    const env = { WEATHER_LOCATION: "Flaky" } as Env;
    const failed = await getCurrentWeather(env);
    assert.deepEqual([failed.atmosphere, failed.temp_f], [null, null]);
    assert.match(failed.error ?? "", /^Fetch error/);
    assert.equal(spy.forecasts().length, 0);
    assert.deepEqual(log.said, [], "a failed request is not 'no such place'");
    const later = await getCurrentWeather(env);
    assert.equal(later.error, undefined);
    assert.equal(later.atmosphere, "rainy");
    assert.equal(spy.geocodes().length, 2);
  } finally {
    log.restore();
    spy.restore();
  }
});

test("weather: no place set means nothing is asked", async () => {
  const spy = fakeWeather();
  try {
    for (const place of [undefined, "", "   "]) {
      const got = await getCurrentWeather({ WEATHER_LOCATION: place } as Env);
      assert.deepEqual([got.atmosphere, got.temp_f, got.location, got.error], [null, null, null, undefined]);
    }
    assert.deepEqual(await getCurrentWeather({} as Env), { atmosphere: null, temp_f: null, location: null });
    assert.deepEqual(await getCurrentWeather(undefined), { atmosphere: null, temp_f: null, location: null });
    assert.equal(spy.urls.length, 0, "no request went out");
    assert.equal(weatherLocation({ WEATHER_LOCATION: "  " } as Env), null);
  } finally {
    spy.restore();
  }
});

test("weather units: unset is fahrenheit as it always was, and the reading carries no unit mark", async () => {
  const spy = fakeWeather();
  try {
    for (const units of [undefined, "", "  ", "fahrenheit", " FAHRENHEIT "]) {
      const got = await getCurrentWeather({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: units } as Env);
      assert.equal(got.unit, undefined);
      assert.equal(got.temp_f, 51);
      assert.equal(tempSuffix(got), "F");
    }
    assert.ok(spy.forecasts().every((f) => f.searchParams.get("temperature_unit") === "fahrenheit"));
    assert.equal(weatherUnits({} as Env), "fahrenheit");
  } finally {
    spy.restore();
  }
});

test("weather units: celsius (any case, trimmed) asks Open-Meteo for celsius and shows C", async () => {
  const spy = fakeWeather({ forecast: new Response(JSON.stringify({ current: { temperature_2m: 10.4, weather_code: 61 } }), { status: 200 }) });
  try {
    const got = await getCurrentWeather({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: " Celsius " } as Env);
    assert.equal(spy.forecasts()[0]!.searchParams.get("temperature_unit"), "celsius");
    assert.deepEqual([got.temp_f, got.unit, tempSuffix(got)], [10, "C", "C"]);
    assert.equal(weatherUnits({ WEATHER_UNITS: "CELSIUS" } as Env), "celsius");
  } finally {
    spy.restore();
  }
});

test("weather units: a value that is neither is said once and falls back to fahrenheit", async () => {
  const spy = fakeWeather();
  const log = quietLog();
  try {
    const env = { WEATHER_LOCATION: "1,2", WEATHER_UNITS: "kelvin" } as Env;
    const got = await getCurrentWeather(env);
    await getCurrentWeather(env);
    assert.equal(spy.forecasts()[0]!.searchParams.get("temperature_unit"), "fahrenheit");
    assert.equal(got.unit, undefined);
    assert.equal(log.said.length, 1, "said once");
    assert.match(log.said[0]!, /^\[weather\] unrecognised value for the setting WEATHER_UNITS: "kelvin"/);
  } finally {
    log.restore();
    spy.restore();
  }
});

test("weather units: the preview cache key differs by unit, so a cached fahrenheit reading is not shown as celsius", () => {
  const f = previewWeatherKey({ WEATHER_LOCATION: "1,2" } as Env);
  const c = previewWeatherKey({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: "celsius" } as Env);
  assert.notEqual(f, c);
  assert.equal(previewWeatherKey({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: "fahrenheit" } as Env), f, "an explicit fahrenheit is the default");
  assert.notEqual(previewWeatherKey({ WEATHER_LOCATION: "3,4", WEATHER_UNITS: "celsius" } as Env), c, "and the place still counts");
});

test("weather: with no place set, or a failed lookup, neither the landing nor the mood palette says the sky is clear", async () => {
  const t = await startTestDb({ MIND_API_KEY: "test-key" });
  const spy = fakeWeather({ forecast: new Response("{}", { status: 500 }) });
  try {
    for (const extra of [{}, { WEATHER_LOCATION: "10.5,-20.25" }] as Array<Partial<Env>>) {
      const env = { ...t.env, WEATHER_LOCATION: undefined, ...extra } as Env;
      const read = JSON.parse(await handleMindInnerWeather(env));
      assert.equal(read.conditions.weather, null);
      assert.equal(read.weather_energy, null);
      for (const texture of WEATHER_MOODS.clear!.textures) assert.ok(!read.mood_palette.includes(texture), `${texture} is not in the palette`);
      assert.ok(read.mood_palette.length > 0, "the time of day still gives the palette something");
      // The line keeps the time of day alone: "**Conditions:** afternoon - sustained".
      assert.match((await previewOrient(env)).text, /^\*\*Conditions:\*\* [a-z -]+ - [a-z -]+$/m);
      assert.doesNotMatch((await previewOrient(env)).text, /Conditions:.*(clear|null|undefined)/);
    }
    spy.restore();
    const rain = fakeWeather();
    try {
      const read = JSON.parse(await handleMindInnerWeather({ ...t.env, WEATHER_LOCATION: "1,2" } as Env));
      assert.equal(read.weather_energy, "inward", "a sky that was read still lends its energy and textures");
      assert.ok(read.mood_palette.includes("reflective"));
    } finally {
      rain.restore();
    }
  } finally {
    spy.restore();
    await t.stop();
  }
});

test("weather units: the landing and the inner-weather reading show C for celsius", async () => {
  const t = await startTestDb({ MIND_API_KEY: "test-key" });
  const spy = fakeWeather();
  try {
    const read = async (extra: Partial<Env>): Promise<Record<string, any>> =>
      JSON.parse(await handleMindInnerWeather({ ...t.env, ...extra } as Env));
    assert.match((await read({ WEATHER_LOCATION: "1,2" })).conditions.weather, /^rainy \(51F\)$/);
    assert.match((await read({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: "celsius" })).conditions.weather, /^rainy \(51C\)$/);
  } finally {
    spy.restore();
    await t.stop();
  }
});

test("weather units: a reading of 0 is shown as 0F and 0C, not dropped", async () => {
  const t = await startTestDb({ MIND_API_KEY: "test-key" });
  const spy = fakeWeather({ forecast: new Response(JSON.stringify({ current: { temperature_2m: 0.2, weather_code: 61 } }), { status: 200 }) });
  try {
    const read = async (extra: Partial<Env>): Promise<Record<string, any>> =>
      JSON.parse(await handleMindInnerWeather({ ...t.env, ...extra } as Env));
    assert.equal((await read({ WEATHER_LOCATION: "1,2" })).conditions.weather, "rainy (0F)");
    assert.equal((await read({ WEATHER_LOCATION: "1,2", WEATHER_UNITS: "celsius" })).conditions.weather, "rainy (0C)");
    const landing = await previewOrient({ ...t.env, WEATHER_LOCATION: "1,2", WEATHER_UNITS: "celsius" } as Env);
    assert.match(landing.text, /\*\*Conditions:\*\* rainy \(0C\)/);
    const landingF = await previewOrient({ ...t.env, WEATHER_LOCATION: "3,4" } as Env);
    assert.match(landingF.text, /\*\*Conditions:\*\* rainy \(0F\)/);
  } finally {
    spy.restore();
    await t.stop();
  }
});

test("weather: a failed or slow request is no weather this time, with nothing invented", async () => {
  const noWeather = { atmosphere: null, temp_f: null, location: "10.5,-20.25" };
  const env = { WEATHER_LOCATION: "10.5,-20.25" } as Env;
  const cases: Array<[string, Stub, RegExp]> = [
    ["the service refuses", new Response("{}", { status: 500 }), /^API status 500$/],
    ["the network fails", new TypeError("fetch failed"), /^Fetch error: TypeError$/],
    ["the answer is not JSON", new Response("<html>oops", { status: 200 }), /^Fetch error: SyntaxError$/],
    ["the answer has no weather in it", new Response(JSON.stringify({ current: { temperature_2m: 70 } }), { status: 200 }), /^Unreadable answer/],
    ["the answer has a code Open-Meteo does not document", new Response(JSON.stringify({ current: { temperature_2m: 70, weather_code: 42 } }), { status: 200 }), /^Unreadable answer/],
  ];
  for (const [what, forecast, error] of cases) {
    const spy = fakeWeather({ forecast });
    try {
      const got = await getCurrentWeather(env);
      assert.deepEqual({ atmosphere: got.atmosphere, temp_f: got.temp_f, location: got.location }, noWeather, what);
      assert.match(got.error ?? "", error, what);
      assert.equal(got.weather_code, undefined, what);
      assert.equal(spy.urls.length, 1, `${what}: no other provider was tried`);
    } finally {
      spy.restore();
    }
  }

  // Slow: a request that never answers is cut at the timeout (3 s), not waited for.
  const spy = fakeWeather({ forecast: () => new Promise<Response>(() => {}) });
  try {
    const started = Date.now();
    const got = await getCurrentWeather(env);
    assert.ok(Date.now() - started < 6000, "it did not wait for ever");
    assert.deepEqual({ atmosphere: got.atmosphere, temp_f: got.temp_f }, { atmosphere: null, temp_f: null });
    assert.equal(got.error, "Fetch error: AbortError");
  } finally {
    spy.restore();
  }
});

test("weather: a reading with no temperature still has its condition, and the temperature is null, not invented", async () => {
  const spy = fakeWeather({ forecast: new Response(JSON.stringify({ current: { weather_code: 71 } }), { status: 200 }) });
  try {
    const got = await getCurrentWeather({ WEATHER_LOCATION: "1,2" } as Env);
    assert.deepEqual([got.atmosphere, got.temp_f, got.error], ["snowy", null, undefined]);
  } finally {
    spy.restore();
  }
});

test("weather: every WMO code Open-Meteo documents is one of the six atmospheres", () => {
  const expected: Record<string, number[]> = {
    clear: [0, 1],
    cloudy: [2, 3],
    foggy: [45, 48],
    rainy: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82],
    snowy: [71, 73, 75, 77, 85, 86],
    stormy: [95, 96, 99],
  };
  const documented = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99];
  assert.deepEqual(Object.values(expected).flat().sort((a, b) => a - b), documented, "the table below covers each documented code once");
  for (const [atmosphere, codes] of Object.entries(expected)) {
    assert.ok(atmosphere in WEATHER_MOODS, `${atmosphere} is an atmosphere the code uses`);
    for (const code of codes) assert.equal(atmosphereOfWmo(code), atmosphere, `code ${code}`);
  }
  assert.deepEqual(Object.keys(WMO_ATMOSPHERE).map(Number).sort((a, b) => a - b), documented, "the table has no code that is not documented");
  for (const code of [4, 10, 42, 60, 100, -1, 3.5, NaN]) assert.equal(atmosphereOfWmo(code), null, `code ${code} is not guessed at`);
  for (const code of ["61", null, undefined, {}]) assert.equal(atmosphereOfWmo(code), null);
});

test("weather: an old settings file that still has WEATHER_API_KEY starts, and the key is not carried", () => {
  const settings = {
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin", MIND_CORIN_USER: "mind_corin_app", MIND_CORIN_PASSWORD: "corin-password",
    MIND_API_KEY: "example-api-key-for-test",
    WEATHER_LOCATION: "Testville",
  };
  const withOld = { ...settings, WEATHER_API_KEY: "an-old-weatherapi-key" };
  const log = quietLog();
  let env;
  try {
    env = buildLocalEnv(parseLocalRuntimeConfig(withOld), withOld);
  } finally {
    log.restore();
  }
  assert.equal("WEATHER_API_KEY" in (env as object), false, "read and ignored");
  assert.equal(env.WEATHER_LOCATION, "Testville", "the place is still carried");
  assert.deepEqual(log.said, [], "and nothing is said about the old key at start");
});

test("weather: the inner-weather reading names no place the house did not set", async () => {
  const t = await startTestDb({ MIND_API_KEY: "test-key" });
  try {
    const asKey = async (extra: Partial<Env>): Promise<Record<string, any>> =>
      JSON.parse(await handleMindInnerWeather({ ...t.env, ...extra } as Env));
    assert.equal((await asKey({})).conditions.location, null);
    const spy = fakeWeather();
    try {
      const withPlace = await asKey({ WEATHER_LOCATION: "Testville" });
      assert.equal(withPlace.conditions.location, "Testville");
      assert.match(withPlace.conditions.weather, /^rainy/);
    } finally {
      spy.restore();
    }
  } finally {
    await t.stop();
  }
});

// ---------------------------------------------------------------------------
// Shared database for the tests below
// ---------------------------------------------------------------------------

let t: TestDb;
before(async () => { t = await startTestDb({ MIND_API_KEY: "test-key" }); });
after(async () => { await t.stop(); });

// ---------------------------------------------------------------------------
// Migration 0022
// ---------------------------------------------------------------------------

const defaultOf = async (db: { query<T>(sql: string): Promise<{ rows: T[] }> }): Promise<string | null> =>
  (await db.query<{ d: string | null }>(`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'threads' AND column_name = 'source'`)).rows[0]!.d;

test("migration 0022: a fresh database has the neutral default and a thread opened without a source takes it", async () => {
  assert.equal(await defaultOf(t.db), "'mind'::text");
  await t.db.query(`INSERT INTO threads (id, thread_type, content) VALUES ('t-new', 'intention', 'c')`);
  assert.equal((await t.db.query<{ source: string }>(`SELECT source FROM threads WHERE id = 't-new'`)).rows[0]!.source, "mind");
  await t.db.query(`DELETE FROM threads WHERE id = 't-new'`);
});

test("migration 0022: down drops the default, up sets it, rows written before keep their value", async () => {
  const up = readFileSync("migrations/postgres/0022_threads_source_default.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0022.down.sql", "utf8");
  const had = (await t.db.query<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0022'`)).rows[0];
  assert.ok(had, "applied through the runner");
  try {
    await t.db.query(`INSERT INTO threads (id, thread_type, content, source) VALUES ('t-old', 'intention', 'c', 'an-old-source')`);
    await t.db.exec(down);
    assert.equal(await defaultOf(t.db), null);
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0022'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    await t.db.exec(up);
    assert.equal(await defaultOf(t.db), "'mind'::text");
    assert.equal((await t.db.query<{ source: string }>(`SELECT source FROM threads WHERE id = 't-old'`)).rows[0]!.source, "an-old-source", "no row was changed");
  } finally {
    await t.db.query(`DELETE FROM threads WHERE id = 't-old'`);
    await t.db.query(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});

test("on a real Postgres: migration 0022 up and down, and the default", { skip: pgSkip() }, async () => {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const { dbOf } = await import("../src/db");
  const real = await startRealPostgres(process.env.TEIRESIAS_PG_BIN!);
  const q = dbOf({ ...real.env, MIND_API_KEY: "real-key" } as unknown as Env);
  try {
    const def = async (): Promise<string | null> =>
      (await q.one<{ d: string | null }>(`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'threads' AND column_name = 'source'`))!.d;
    assert.equal(await def(), "'mind'::text", "the migration ran");
    await q.exec(`INSERT INTO threads (id, thread_type, content) VALUES ('t-real', 'intention', 'c')`);
    assert.equal((await q.one<{ source: string }>(`SELECT source FROM threads WHERE id = 't-real'`))!.source, "mind");
    const down = readFileSync("migrations/postgres/down/0022.down.sql", "utf8");
    await q.exec(down);
    assert.equal(await def(), null);
    await q.exec(down);
    assert.equal((await q.one<{ source: string }>(`SELECT source FROM threads WHERE id = 't-real'`))!.source, "mind", "the row is as it was");
    await q.exec(readFileSync("migrations/postgres/0022_threads_source_default.sql", "utf8"));
    assert.equal(await def(), "'mind'::text");
  } finally {
    await real.stop();
  }
});
