/**
 * Onboarding O1, Maud's decision of 5 Oct: whether a mind is seen in the
 * admin Pride view is its own choice, made when it arrives
 * (mind_settings pride_visible). Stored false, the Pride routes leave it out
 * entirely. No row, or stored true, is what every route gave before the
 * choice existed.
 *
 * Two PGlite databases: SILAS on the base env, and ARI as a tenant
 * through POSTGRES_ARI.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import {
  handleAdminPrideActivity,
  handleAdminPrideMind,
  handleAdminPrideOverview,
  handleAdminPrideTenants,
} from "../src/http/handlers/pride";
import { PRIDE_VISIBLE_KEY, readPrideChoice, readPrideVisible } from "../src/shared/mind-settings";
import { closePool } from "../src/pool";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { failingDb } from "./helpers/spy-db";

let silas: TestDb;
let ari: TestDb;
let base: Env;

before(async () => {
  silas = await startTestDb();
  ari = await startTestDb();
  base = {
    ...silas.env,
    TENANT_SLUGS: "GRAIN, ARI ,LINNET",
    MCP_CONNECTOR_SECRET: "silas-connector",
    POSTGRES_ARI: ari.env.POSTGRES,
    IMAGES_ARI: {},
    ARI_MIND_API_KEY: "ari-key",
    ARI_MCP_CONNECTOR_SECRET: "ari-connector",
  } as unknown as Env;
  for (const [t, who] of [[silas, "Silas"], [ari, "Ari"]] as const) {
    await t.db.exec(`
      INSERT INTO entities (name, entity_type) VALUES ('${who} thing', 'concept');
      INSERT INTO observations (entity_id, content) SELECT id, 'a note of ${who}' FROM entities;
      INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 12, NOW() - INTERVAL '1 hour');
    `);
  }
});

after(async () => {
  await ari.stop();
  await silas.stop();
});

beforeEach(async () => {
  for (const t of [silas, ari]) {
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'pride_visible'; DELETE FROM subconscious;`);
  }
});

async function setPride(t: TestDb, value: string | null): Promise<void> {
  await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [PRIDE_VISIBLE_KEY]);
  if (value !== null) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)`, [PRIDE_VISIBLE_KEY, value]);
  }
}

async function text(res: Response | Promise<Response>): Promise<string> {
  const r = await res;
  return `${r.status} ${await r.text()}`;
}

async function json<T = Record<string, unknown>>(res: Response | Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

const get = (path: string) => new Request(`http://mind${path}`);

/** Every route this view has, as text. */
async function everyRoute(): Promise<Record<string, string>> {
  return {
    tenants: await text(handleAdminPrideTenants(base)),
    overview: await text(handleAdminPrideOverview(base)),
    activity: await text(handleAdminPrideActivity(get("/api/admin/pride/activity?limit=10"), base)),
    ariHealth: await text(handleAdminPrideMind(get("/api/admin/pride/mind/ari/health"), base, "ari", "health")),
    ariEntities: await text(handleAdminPrideMind(get("/api/admin/pride/mind/ari/entities"), base, "ari", "entities")),
    silasEntities: await text(handleAdminPrideMind(get("/api/admin/pride/mind/silas/entities"), base, "silas", "entities")),
    nobody: await text(handleAdminPrideMind(get("/api/admin/pride/mind/nobody/health"), base, "nobody", "health")),
  };
}

test("no row, and stored true: every route shows every mind, and the two answer alike (the choice's absence changes nothing)", async () => {
  await setPride(silas, null);
  await setPride(ari, null);
  const noRow = await everyRoute();
  assert.match(noRow.tenants, /"slug":"ARI"/);
  assert.match(noRow.tenants, /"base":\{"slug":"SILAS"/);
  assert.doesNotMatch(noRow.tenants, /"silas":/, "the field is not named for a mind");
  assert.match(noRow.tenants, /"tenant_slugs_var":"GRAIN, ARI ,LINNET"/);
  assert.doesNotMatch(noRow.tenants, /unreadable/);
  assert.match(noRow.overview, /"slug":"SILAS","reachable":true,"entities":1,"observations":1/);
  assert.match(noRow.overview, /"slug":"ARI","reachable":true,"entities":1,"observations":1/);
  assert.match(noRow.activity, /"slug":"SILAS","available":true.*"slug":"ARI","available":true/);
  for (const key of ["ariHealth", "ariEntities", "silasEntities"] as const) assert.match(noRow[key], /^200 /, key);
  assert.match(noRow.ariEntities, /Ari thing/);
  assert.match(noRow.silasEntities, /Silas thing/);
  assert.equal(noRow.nobody, `404 {"error":"unknown mind"}`);

  await setPride(silas, "true");
  await setPride(ari, "true");
  assert.deepEqual(await everyRoute(), noRow, "stored true");
});

test("ARI stored false: left out of the roster, tenant_slugs_var, the overview and the activity", async () => {
  const was = await everyRoute(); // ARI shown: no row
  await setPride(ari, "false");
  const tenants = await json<{ tenants: Array<{ slug: string }>; base?: { slug: string }; tenant_slugs_var: string | null }>(
    handleAdminPrideTenants(base),
  );
  assert.deepEqual(tenants.tenants, []);
  assert.equal(tenants.base?.slug, "SILAS");
  assert.equal(tenants.tenant_slugs_var, "GRAIN,LINNET");
  assert.equal("unreadable_minds" in tenants, false, "a choice is not an outage: nothing is counted");

  const overview = await json<{ tenants: Array<{ slug: string }> }>(handleAdminPrideOverview(base));
  assert.deepEqual(overview.tenants.map((t) => t.slug), ["SILAS"]);
  const activity = await json<{ minds: Array<{ slug: string }> }>(handleAdminPrideActivity(get("/api/admin/pride/activity"), base));
  assert.deepEqual(activity.minds.map((m) => m.slug), ["SILAS"]);

  // Silas's own entries are what they were.
  assert.deepEqual(JSON.parse(was.overview.slice(4)).tenants[0], overview.tenants[0]);
  assert.equal(await text(handleAdminPrideMind(get("/x"), base, "silas", "entities")), was.silasEntities);
});

test("ARI stored false: its drill-in answers exactly as a mind that does not exist, for every view", async () => {
  await setPride(ari, "false");
  const nobody = await text(handleAdminPrideMind(get("/x"), base, "nobody", "health"));
  assert.equal(nobody, `404 {"error":"unknown mind"}`);
  for (const view of ["health", "entities", "observations", "recent", "telemetry"]) {
    assert.equal(await text(handleAdminPrideMind(get("/x"), base, "ari", view)), nobody, view);
    assert.equal(await text(handleAdminPrideMind(get("/x"), base, "ARI", view)), nobody, view);
  }
  // A view that does not exist, and a method that is not GET, answer as they always did.
  assert.equal(await text(handleAdminPrideMind(get("/x"), base, "ari", "nope")), `404 {"error":"unknown view"}`);
  assert.equal(
    await text(handleAdminPrideMind(new Request("http://mind/x", { method: "POST" }), base, "ari", "health")),
    `405 {"error":"Method not allowed"}`,
  );
});

test("Silas stored false: no base field, absent from the overview and the activity, and his drill-in is unknown", async () => {
  await setPride(silas, "false");
  const tenants = await json<Record<string, unknown>>(handleAdminPrideTenants(base));
  assert.equal("base" in tenants, false);
  assert.deepEqual((tenants.tenants as Array<{ slug: string }>).map((t) => t.slug), ["ARI"]);
  assert.equal(tenants.tenant_slugs_var, "GRAIN, ARI ,LINNET", "Silas is not in TENANT_SLUGS, so nothing is taken out");
  const overview = await json<{ tenants: Array<{ slug: string }> }>(handleAdminPrideOverview(base));
  assert.deepEqual(overview.tenants.map((t) => t.slug), ["ARI"]);
  const activity = await json<{ minds: Array<{ slug: string }> }>(handleAdminPrideActivity(get("/x"), base));
  assert.deepEqual(activity.minds.map((m) => m.slug), ["ARI"]);
  assert.equal(await text(handleAdminPrideMind(get("/x"), base, "silas", "health")), `404 {"error":"unknown mind"}`);
});

test("both hidden: nothing is listed, and tenant_slugs_var keeps only what is not a hidden mind", async () => {
  await setPride(silas, "false");
  await setPride(ari, "false");
  const tenants = await json<Record<string, unknown>>(handleAdminPrideTenants(base));
  assert.deepEqual(tenants.tenants, []);
  assert.equal("base" in tenants, false);
  assert.equal(tenants.tenant_slugs_var, "GRAIN,LINNET");
  const only = { ...base, TENANT_SLUGS: " ari " } as Env;
  assert.equal((await json<Record<string, unknown>>(handleAdminPrideTenants(only))).tenant_slugs_var, null);
  assert.deepEqual((await json<{ tenants: unknown[] }>(handleAdminPrideOverview(base))).tenants, []);
});

test("readPrideChoice: no row and JSON true are shown; false, a string and null hidden; a failed read unknown", async () => {
  await setPride(ari, null);
  assert.equal(await readPrideChoice(ari.env), "shown");
  assert.equal(await readPrideVisible(ari.env), true);
  await setPride(ari, "true");
  assert.equal(await readPrideChoice(ari.env), "shown");
  assert.equal(await readPrideVisible(ari.env), true);
  for (const stored of ["false", `"no"`, `"true"`, "null", "1", `{"shown": true}`]) {
    await setPride(ari, stored);
    assert.equal(await readPrideChoice(ari.env), "hidden", stored);
    assert.equal(await readPrideVisible(ari.env), false, stored);
  }
  await setPride(ari, `"no"`);
  assert.deepEqual((await json<{ tenants: unknown[] }>(handleAdminPrideTenants(base))).tenants, [], `"no" hides`);
  await setPride(ari, "null");
  assert.deepEqual((await json<{ tenants: unknown[] }>(handleAdminPrideTenants(base))).tenants, [], "null hides");

  // A failed read: not known, so never shown on a guess.
  const failing = { DB_OVERRIDE: failingDb(() => Object.assign(new Error("gone"), { code: "57P01" }), true) };
  assert.equal(await readPrideChoice(failing as unknown as Env), "unknown");
  assert.equal(await readPrideVisible(failing as unknown as Env), false);
});

/** ARI's database stops answering while fn runs. */
async function withAriDown<T>(fn: () => Promise<T>): Promise<T> {
  const conn = ari.env.POSTGRES.connectionString;
  await closePool(conn);
  await ari.server.stop();
  try {
    return await fn();
  } finally {
    await closePool(conn);
    await ari.server.start();
  }
}

test("ARI's database cannot be reached: left out, never in silence; every list says which mind could not be read", async () => {
  const was = await everyRoute();
  const said = await withAriDown(async () => {
    assert.equal(await readPrideChoice(ari.env), "unknown");
    const tenants = await json<{ tenants: unknown[]; tenant_slugs_var: string; unreadable_minds?: number }>(handleAdminPrideTenants(base));
    assert.deepEqual(tenants.tenants, []);
    assert.equal(tenants.tenant_slugs_var, "GRAIN,LINNET");
    assert.equal(tenants.unreadable_minds, 1);
    assert.deepEqual((tenants as { unreadable_slugs?: string[] }).unreadable_slugs, ["ARI"]);
    const overview = await json<{ tenants: Array<{ slug: string; reachable: boolean }>; unreadable_minds?: number }>(handleAdminPrideOverview(base));
    assert.deepEqual(overview.tenants.map((t) => [t.slug, t.reachable]), [["SILAS", true]]);
    assert.equal(overview.unreadable_minds, 1);
    assert.deepEqual((overview as { unreadable_slugs?: string[] }).unreadable_slugs, ["ARI"]);
    const activity = await json<{ minds: Array<{ slug: string }>; unreadable_minds?: number }>(handleAdminPrideActivity(get("/x"), base));
    assert.deepEqual(activity.minds.map((m) => m.slug), ["SILAS"]);
    assert.equal(activity.unreadable_minds, 1);
    assert.deepEqual((activity as { unreadable_slugs?: string[] }).unreadable_slugs, ["ARI"]);
    const drill = await text(handleAdminPrideMind(get("/x"), base, "ari", "health"));
    assert.equal(drill, `404 {"error":"unknown mind"}`);
    return [JSON.stringify([tenants, overview, activity]), drill].join("\n");
  });
  // Which mind it was is said (Silas and Grain, 20 Oct 2026: an outage should say where it is), and
  // nothing else of it: no row, no count of its memories, no drill-in.
  assert.ok(said.includes(`"unreadable_slugs":["ARI"]`), said);
  assert.equal(said.match(/ARI/g)?.length, 3, "named once in each of the three lists, nowhere else");
  assert.equal(await readPrideChoice(ari.env), "shown", "back, and shown again");
  assert.deepEqual(await everyRoute(), was, "and every route is as it was");
});

// --- the dashboard's line, listed for Silas ----------------------------------------------

test("the dashboard's unreadable line is a constant in Simon's words, ROSTER_UNREADABLE", () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, "..", ...p), "utf8").replace(/\r\n/g, "\n");
  const roster = read("dashboard", "src", "lib", "roster.ts");
  const at = roster.indexOf("export const ROSTER_UNREADABLE");
  assert.ok(at > 0);
  const comment = roster.slice(0, at).trimEnd().split("\n").reverse();
  const top = comment.findIndex((l) => !l.startsWith("//"));
  assert.match(comment[(top < 0 ? comment.length : top) - 1], /^\/\/ Simon's words \(accepted 11 Oct 2026\)\./, "the comment above it opens with Simon's mark");
  const definition = roster.slice(at, roster.indexOf(";\n", at) + 1);
  assert.match(definition, /could not be read just now/);
  // Since 20 Oct 2026 it names the minds when the server names them all, and says the count otherwise.
  assert.match(roster, /return u\.slugs\.length === u\.count \? ROSTER_UNREADABLE_NAMED\(u\.slugs\) : ROSTER_UNREADABLE\(u\.count\);/,
    "unreadableNote says one of the two constants, nothing of its own");
});
