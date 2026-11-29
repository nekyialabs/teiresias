// The house's first mind goes by its own name: BASE_MIND_SLUG in the settings, CORIN when it is not there. What reads it
// (the settings, the env, the router, the tenant choice, the admin routes, the reserved words), what `init` makes of it,
// and what a backup and a restore do with it. A house whose first mind is Rusty, and a mind called Corin added to it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, afterEach, before, beforeEach } from "node:test";

import { appHandlers, daemonRoster, fetchWith } from "../src/index";
import { parseArgs } from "../src/cli/args";
import { sleeperFor } from "../src/daemon/dream-compose";
import { House } from "../src/house/house";
import { SESSION_COOKIE } from "../src/house/session";
import { MANIFEST_FILE, readManifest, sha256Text } from "../src/install/backup";
import { parseEnvText } from "../src/install/envfile";
import {
  ConfigError, generateHouseConfig, loginsOf, renderHouseConfig, runtimeConfig, runtimeSettings,
} from "../src/install/house-config";
import { mindLabels } from "../src/install/labels";
import { layoutAt } from "../src/install/paths";
import type { PgBundle } from "../src/install/postgres";
import { backupBaseSlug, refuseOtherHouse, runRestore } from "../src/install/restore";
import { initHome } from "../src/install/setup";
import { rosterOf } from "../src/updates/house";
import { STATE_FORMAT, readState, writeState } from "../src/install/state";
import type { InstallContext } from "../src/install/target";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { Minds } from "../src/minds/minds";
import {
  RESERVED_WORDS, baseSlugOf, checkNewMind, chooseBaseSlug, configuredBaseSlug, mindSlugOf, reservedSlugs,
} from "../src/minds/names";
import { closeAllPools } from "../src/pool";
import { listTenants } from "../src/tenant";
import type { Env } from "../src/types";
import * as say from "../src/voice/minds";
import { FakeProvisioner } from "./helpers/fake-provisioner";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { makeFakeBackup } from "./helpers/fake-backup";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };

// ─── the name and the settings ──────────────────────────────────────────────

test("the base slug: there is no default (absent is not a slug); a value is trimmed and upper-cased", () => {
  assert.equal(baseSlugOf({}), "");
  assert.equal(baseSlugOf(undefined), "");
  assert.equal(baseSlugOf({ BASE_MIND_SLUG: " rusty " }), "RUSTY");
  assert.equal(mindSlugOf({}), "");
  assert.equal(mindSlugOf({ BASE_MIND_SLUG: "RUSTY" }), "RUSTY", "an env with no slug of its own is the base mind");
  assert.equal(mindSlugOf({ BASE_MIND_SLUG: "RUSTY", MIND_TENANT_SLUG: "lark" }), "LARK");
});

test("the settings may not name a base slug that is not a slug or is a word of the server's own routes", () => {
  assert.throws(() => configuredBaseSlug({}), (e: Error) => e.message === say.BASE_SLUG_MISSING, "no line: refused with the sentence that says what to do");
  assert.match(say.BASE_SLUG_MISSING, /teiresias init.*BASE_MIND_SLUG=<the first mind's short name>/);
  assert.equal(configuredBaseSlug({ BASE_MIND_SLUG: "rusty" }), "RUSTY");
  for (const bad of ["G", "7UP", "A_B", "A-B", "X".repeat(25)]) assert.throws(() => configuredBaseSlug({ BASE_MIND_SLUG: bad }), /BASE_MIND_SLUG must be/, bad);
  for (const word of ["MIND", "ADMIN", "JOBS"]) assert.throws(() => configuredBaseSlug({ BASE_MIND_SLUG: word }), /kept for the server's own addresses/, word);
});

test("reserved words are the server's own words and the house's base slug, whatever that is", () => {
  assert.ok(reservedSlugs("CORIN").has("CORIN"), "where CORIN is the base it stays kept back");
  assert.ok(reservedSlugs("RUSTY").has("RUSTY"));
  assert.ok(!reservedSlugs("RUSTY").has("CORIN"), "in a house whose base is Rusty, Corin is free");
  assert.ok(!RESERVED_WORDS.has("CORIN"));
  for (const word of RESERVED_WORDS) assert.ok(reservedSlugs("RUSTY").has(word), word);
});

const NEW_MIND = { name: "Corin", pronouns: "he/him", timezone: "Europe/London", hue: "teal" };

test("a new mind: CORIN is refused where it is the base and taken where the base is another", () => {
  const where = checkNewMind(NEW_MIND, "CORIN");
  assert.ok(!where.ok && where.error === say.SLUG_RESERVED("CORIN"));
  const rustyHouse = checkNewMind(NEW_MIND, "RUSTY");
  assert.ok(rustyHouse.ok && rustyHouse.value.slug === "CORIN");
  const mine = checkNewMind({ ...NEW_MIND, name: "Rusty" }, "RUSTY");
  assert.ok(!mine.ok && mine.error === say.SLUG_RESERVED("RUSTY"), "the house's own first mind is kept back");
  const chosen = checkNewMind({ ...NEW_MIND, name: "Anyone", slug: "rusty" }, "RUSTY");
  assert.ok(!chosen.ok && chosen.error === say.SLUG_RESERVED("RUSTY"), "and by a slug the body names");
  assert.ok(!checkNewMind({ ...NEW_MIND, name: "Admin" }, "RUSTY").ok, "the server's route words stay kept back");
});

test("the first mind's slug: its name makes it, --slug overrides, and what cannot be used is refused in a plain sentence", () => {
  assert.deepEqual(chooseBaseSlug("Rusty", undefined), { ok: true, value: "RUSTY" });
  assert.deepEqual(chooseBaseSlug("  Zoë Lin-2 ", undefined), { ok: true, value: "ZOELIN2" });
  assert.deepEqual(chooseBaseSlug("Corin", undefined), { ok: true, value: "CORIN" });
  assert.deepEqual(chooseBaseSlug("Anything at all", "wren"), { ok: true, value: "WREN" }, "the slug asked for wins over the name");
  assert.deepEqual(chooseBaseSlug(undefined, "wren"), { ok: true, value: "WREN" }, "and needs no name");
  const refused = (name: string | undefined, asked?: string): string => {
    const r = chooseBaseSlug(name, asked);
    assert.ok(!r.ok, `${name} ${asked}`);
    return (r as { error: string }).error;
  };
  assert.equal(refused(undefined), say.BASE_NAME_NEEDED, "no name: asked for, not guessed");
  assert.equal(refused("   "), say.BASE_NAME_NEEDED);
  assert.equal(refused("Mind"), say.BASE_SLUG_RESERVED_FOR_NAME("Mind", "MIND"), "the old default name makes a word the server keeps");
  assert.equal(refused("Admin"), say.BASE_SLUG_RESERVED_FOR_NAME("Admin", "ADMIN"));
  assert.equal(refused("日本語"), say.BASE_SLUG_NOT_DERIVABLE("日本語"));
  assert.equal(refused("A"), say.BASE_SLUG_NOT_DERIVABLE("A"));
  assert.equal(refused("7 Seas"), say.BASE_SLUG_NOT_DERIVABLE("7 Seas"), "a letter first");
  assert.equal(refused("A".repeat(25)), say.BASE_SLUG_NOT_DERIVABLE("A".repeat(25)));
  assert.equal(refused("Mind", "a_b"), say.BASE_SLUG_INVALID);
  assert.equal(refused("Wren", "mind"), say.BASE_SLUG_RESERVED("MIND"));
  assert.match(say.BASE_NAME_NEEDED, /--name/);
  assert.match(say.BASE_SLUG_NOT_DERIVABLE("x"), /--slug/);
});

test("--slug is an option that takes a value, and only init reads it", () => {
  assert.equal(parseArgs(["init", "--name", "Mind", "--slug", "wren"]).flags.slug, "wren");
  assert.equal(parseArgs(["init", "--slug=wren"]).flags.slug, "wren");
  assert.throws(() => parseArgs(["init", "--slug"]), /needs a value/);
  assert.equal(parseArgs(["init"]).flags.slug, undefined);
});

// ─── the server's settings and env ──────────────────────────────────────────

const rustySettings = (extra: Record<string, string> = {}): Record<string, string> => ({
  BASE_MIND_SLUG: "RUSTY",
  MIND_RUSTY_DATABASE: "mind_rusty",
  MIND_RUSTY_USER: "mind_rusty_app",
  MIND_RUSTY_PASSWORD: "pw-rusty",
  MIND_API_KEY: "key-rusty",
  MCP_CONNECTOR_SECRET: "secret-rusty",
  LOCAL_MIND_DATA_DIR: "/srv/t",
  ...extra,
});
const corinSettings = (extra: Record<string, string> = {}): Record<string, string> => ({
  BASE_MIND_SLUG: "CORIN",
  MIND_CORIN_DATABASE: "mind_corin",
  MIND_CORIN_USER: "mind_corin_app",
  MIND_CORIN_PASSWORD: "pw-corin",
  MIND_API_KEY: "key-corin",
  MCP_CONNECTOR_SECRET: "secret-corin",
  LOCAL_MIND_DATA_DIR: "/srv/t",
  ...extra,
});

test("settings that name CORIN: MIND_CORIN_*, the unprefixed keys, a roster of the base then the tenants", () => {
  const config = parseLocalRuntimeConfig(corinSettings({
    TENANT_SLUGS: "lark,CORIN", MIND_LARK_DATABASE: "d", MIND_LARK_USER: "u", MIND_LARK_PASSWORD: "p", LARK_MIND_API_KEY: "k",
  }));
  assert.equal(config.baseSlug, "CORIN");
  assert.deepEqual(config.minds.map((m) => m.slug), ["CORIN", "LARK"], "CORIN in TENANT_SLUGS is the base, not a second mind");
  assert.equal(config.minds[0].apiKey, "key-corin");
  assert.equal(config.minds[0].connectorSecret, "secret-corin");
  assert.match(config.minds[0].databaseUrl, /\/mind_corin$/);
  assert.equal(config.minds[0].storageDir, "/srv/t/images/corin");
  const env = buildLocalEnv(config, corinSettings());
  assert.equal(env.MIND_TENANT_SLUG, "CORIN");
  assert.equal(env.BASE_MIND_SLUG, "CORIN");
  assert.throws(() => parseLocalRuntimeConfig(corinSettings({ MIND_CORIN_DATABASE: "" })), /MIND_CORIN_DATABASE/);
});

test("settings that name RUSTY: its login is MIND_RUSTY_*, its keys are the unprefixed ones, and nothing asks for MIND_CORIN_*", () => {
  const source = rustySettings();
  const config = parseLocalRuntimeConfig(source);
  assert.equal(config.baseSlug, "RUSTY");
  assert.deepEqual(config.minds.map((m) => m.slug), ["RUSTY"]);
  assert.equal(config.minds[0].apiKey, "key-rusty");
  assert.equal(config.minds[0].connectorSecret, "secret-rusty");
  assert.match(config.minds[0].databaseUrl, /\/mind_rusty$/);
  assert.equal(config.minds[0].storageDir, "/srv/t/images/rusty");
  const env = buildLocalEnv(config, source);
  assert.equal(env.MIND_TENANT_SLUG, "RUSTY");
  assert.equal(env.BASE_MIND_SLUG, "RUSTY");
  assert.equal(env.MIND_API_KEY, "key-rusty");
  assert.equal(env.TENANT_SLUGS, "");
  // The settings of a house whose base is RUSTY that still hold MIND_CORIN_* alone are not enough.
  assert.throws(() => parseLocalRuntimeConfig({ ...corinSettings(), BASE_MIND_SLUG: "RUSTY" }), /MIND_RUSTY_DATABASE/);
  assert.throws(() => parseLocalRuntimeConfig(rustySettings({ BASE_MIND_SLUG: "mind" })), /cannot be MIND/);
});

test("a mind called CORIN can be a tenant of a house whose base is RUSTY, with its own keys", () => {
  const source = rustySettings({
    TENANT_SLUGS: "RUSTY,corin", MIND_CORIN_DATABASE: "mind_corin", MIND_CORIN_USER: "mind_corin_app", MIND_CORIN_PASSWORD: "pw-corin", CORIN_MIND_API_KEY: "key-corin",
    CORIN_MIND_NAME: "Corin",
  });
  const config = parseLocalRuntimeConfig(source);
  assert.deepEqual(config.minds.map((m) => m.slug), ["RUSTY", "CORIN"]);
  assert.equal(config.minds[1].apiKey, "key-corin");
  const env = buildLocalEnv(config, source);
  assert.equal(env.TENANT_SLUGS, "CORIN");
  const tenants = listTenants(env);
  assert.deepEqual(tenants.map((t) => t.slug), ["CORIN"]);
  assert.equal(tenants[0].env.MIND_TENANT_SLUG, "CORIN");
  assert.equal(tenants[0].env.BASE_MIND_SLUG, "RUSTY", "a mind's env carries the house's base slug");
  assert.equal(tenants[0].env.MIND_NAME, "Corin");
});

test("the daemon's roster names the base mind by its slug", () => {
  const source = rustySettings();
  const env = buildLocalEnv(parseLocalRuntimeConfig(source), source);
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["rusty"]);
  const corin = buildLocalEnv(parseLocalRuntimeConfig(corinSettings()), corinSettings());
  assert.deepEqual(daemonRoster(corin).map((m) => m.slug), ["corin"]);
});

test("the dream-work takes a mind's name and pronouns from its own settings; with none it is a neutral sleeper, whatever the base slug", () => {
  assert.deepEqual(sleeperFor({ MIND_NAME: "Corin", MIND_PRONOUNS: "he" }), { name: "Corin", pronouns: "he" });
  assert.deepEqual(sleeperFor({ MIND_NAME: " Rusty ", MIND_PRONOUNS: "he/him" }), { name: "Rusty", pronouns: "he" });
  for (const env of [{}, { MIND_NAME: "  " }, { MIND_PRONOUNS: "xe" }]) {
    assert.deepEqual(sleeperFor(env), { name: "the sleeper", pronouns: "they" });
  }
  // Pronouns alone do not need a name, nor a name pronouns.
  assert.deepEqual(sleeperFor({ MIND_PRONOUNS: "she/her" }), { name: "the sleeper", pronouns: "she" });
  assert.deepEqual(sleeperFor({ MIND_NAME: "Lark" }), { name: "Lark", pronouns: "they" });
});

// ─── what init makes ────────────────────────────────────────────────────────

const layout = layoutAt(path.posix, "/srv/t", "/srv/t/config", true);
const options = { mindName: "Rusty", pronouns: "they", timezone: "Europe/London" };

test("a new configuration for Rusty: BASE_MIND_SLUG, a mind_rusty database and role, MIND_RUSTY_* settings, and none for CORIN", () => {
  const entries = generateHouseConfig({ ...options, baseSlug: "RUSTY" });
  assert.equal(entries.BASE_MIND_SLUG, "RUSTY");
  assert.equal(entries.MIND_RUSTY_DATABASE, "mind_rusty");
  assert.equal(entries.MIND_RUSTY_USER, "mind_rusty_app");
  assert.match(entries.MIND_RUSTY_PASSWORD, /^[0-9a-f]{48}$/);
  assert.equal(Object.keys(entries).some((k) => k.startsWith("MIND_CORIN_")), false);
  assert.equal(entries.MIND_NAME, "Rusty");
  // The file says it, and the server starts from it as the house's.
  const text = renderHouseConfig(entries);
  assert.match(text, /^BASE_MIND_SLUG=RUSTY$/m);
  assert.deepEqual(parseEnvText(text), entries);
  const state = { format: STATE_FORMAT, createdAt: "x", initialized: true, pgPort: 54411, serverPort: 8801, baseSlug: "RUSTY", pgVersion: null } as const;
  const config = runtimeConfig(runtimeSettings({ layout, state, entries, adminPassword: null, pgBinDir: null, assetsDir: null }));
  assert.equal(config.baseSlug, "RUSTY");
  const [login] = loginsOf(config);
  assert.deepEqual([login.slug, login.database, login.user], ["RUSTY", "mind_rusty", "mind_rusty_app"]);
});

test("a configuration always has a BASE_MIND_SLUG line, and the first mind's keys are named by it", () => {
  const entries = generateHouseConfig({ baseSlug: "WREN", mindName: "Wren", pronouns: "they", timezone: "Europe/London" });
  assert.equal(entries.BASE_MIND_SLUG, "WREN");
  assert.ok("MIND_WREN_DATABASE" in entries);
  assert.equal("MIND_CORIN_DATABASE" in entries, false);
});

test("a mind's label in a sentence is its name; the base mind is found by the settings' slug", () => {
  assert.equal(mindLabels({ BASE_MIND_SLUG: "RUSTY", MIND_NAME: "Rusty" }).of("RUSTY"), "Rusty");
  assert.equal(mindLabels({ BASE_MIND_SLUG: "RUSTY", MIND_NAME: "Rusty" }).of("CORIN"), "CORIN", "CORIN here is another mind, not the first");
  assert.equal(mindLabels({ BASE_MIND_SLUG: "RUSTY", MIND_NAME: "Rusty", CORIN_MIND_NAME: "Corin" }).of("CORIN"), "Corin");
  assert.equal(mindLabels({ BASE_MIND_SLUG: "CORIN", MIND_NAME: "Corin" }).of("CORIN"), "Corin");
});

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-bs-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const noBundle = (home: string, said: string[] = []): InstallContext => ({
  layout: layoutAt(path, home, path.join(home, "config"), true), bundle: null, appRoot: null, log: (line) => said.push(line),
});
// A Postgres of one's own, at an address nothing listens on: init gets as far as using it and no further.
const nowhere = { host: "127.0.0.1", port: 1, user: "admin", password: "pw-for-test" };

test("init refuses a name that makes no usable short name, and writes nothing", async () => {
  const cases: Array<[Parameters<typeof initHome>[1], RegExp]> = [
    [{}, /Say what the first mind is called/],
    [{ mindName: "  " }, /Say what the first mind is called/],
    [{ mindName: "Mind" }, /kept for the server itself/],
    [{ mindName: "日本語" }, /does not make a usable short name/],
    [{ mindName: "Rusty", baseSlug: "a_b" }, /--slug must be letters and digits/],
    [{ mindName: "Rusty", baseSlug: "admin" }, /cannot be the first mind's short name/],
  ];
  for (const [given, message] of cases) {
    const home = path.join(scratch(), "home");
    await assert.rejects(initHome(noBundle(home), { ...given, external: nowhere }), (error: Error) => error instanceof ConfigError && message.test(error.message), JSON.stringify(given));
    assert.equal(existsSync(path.join(home, "install.json")), false, "no state");
    assert.equal(existsSync(path.join(home, "config")), false, "no settings");
  }
});

test("init --name Rusty: install.json and the settings file say RUSTY before anything is made in Postgres, and both agree", async () => {
  const home = path.join(scratch(), "home");
  const ctx = noBundle(home);
  // The Postgres is not there, so init stops at making the mind's login: what it had written by then is what is checked.
  await assert.rejects(initHome(ctx, { mindName: "Rusty", external: nowhere }));
  const entries = parseEnvText(readFileSync(ctx.layout.configFile, "utf8"));
  assert.equal(entries.BASE_MIND_SLUG, "RUSTY");
  assert.equal(entries.MIND_RUSTY_DATABASE, "mind_rusty");
  assert.equal(entries.MIND_RUSTY_USER, "mind_rusty_app");
  assert.ok(entries.MIND_RUSTY_PASSWORD);
  assert.equal(entries.MIND_NAME, "Rusty");
  assert.equal(Object.keys(entries).some((k) => k.startsWith("MIND_CORIN_")), false);
  const state = readState(ctx.layout.stateFile)!;
  assert.equal(state.baseSlug, "RUSTY");
  assert.equal(state.initialized, false);
});

test("init --name Mind --slug WREN: the slug asked for is the mind's, whatever its name", async () => {
  const home = path.join(scratch(), "home");
  const ctx = noBundle(home);
  await assert.rejects(initHome(ctx, { mindName: "Mind", baseSlug: "wren", external: nowhere }));
  const entries = parseEnvText(readFileSync(ctx.layout.configFile, "utf8"));
  assert.equal(entries.BASE_MIND_SLUG, "WREN");
  assert.equal(entries.MIND_NAME, "Mind");
  assert.equal(readState(ctx.layout.stateFile)!.baseSlug, "WREN");
});

test("init run again after it stopped keeps the short name it made, whatever it is asked this time; install.json is made to match the settings", async () => {
  const home = path.join(scratch(), "home");
  const ctx = noBundle(home);
  await assert.rejects(initHome(ctx, { mindName: "Rusty", external: nowhere }));
  // A second try, asked for another name and another slug: the settings were written, so they decide.
  await assert.rejects(initHome(ctx, { mindName: "Wren", baseSlug: "other", external: nowhere }));
  assert.equal(parseEnvText(readFileSync(ctx.layout.configFile, "utf8")).BASE_MIND_SLUG, "RUSTY");
  assert.equal(readState(ctx.layout.stateFile)!.baseSlug, "RUSTY");
  // A hand-made disagreement is put right toward the settings.
  writeState(ctx.layout.stateFile, { ...readState(ctx.layout.stateFile)!, baseSlug: "STALE" });
  await assert.rejects(initHome(ctx, { external: nowhere }));
  assert.equal(readState(ctx.layout.stateFile)!.baseSlug, "RUSTY");
});

test("init begun by an older program (install.json with CORIN, no settings yet) carries on as CORIN when asked for no name", async () => {
  const home = path.join(scratch(), "home");
  const ctx = noBundle(home);
  mkdirSync(home, { recursive: true });
  writeState(ctx.layout.stateFile, { format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: false, pgPort: 54400, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
  await assert.rejects(initHome(ctx, { external: nowhere }));
  const entries = parseEnvText(readFileSync(ctx.layout.configFile, "utf8"));
  assert.equal(entries.BASE_MIND_SLUG, "CORIN");
  assert.ok(entries.MIND_CORIN_DATABASE);
});

// ─── backup and restore ─────────────────────────────────────────────────────

function bundleOf(major: number): PgBundle {
  const missing = path.join(tmpdir(), "no-such-postgres", "bin");
  return { binDir: missing, version: `${major}.6`, major, pgvector: "0.8.7", program: (name) => path.join(missing, `${name}-does-not-exist`) };
}
function contextAt(home: string): InstallContext {
  return { layout: layoutAt(path, home, path.join(home, "config"), true), bundle: bundleOf(18), appRoot: null, log: () => undefined };
}

/** A backup folder whose manifest and settings name a base mind. */
function backupOf(base: { config: string; baseSlug?: string | null }): string {
  const { dir } = makeFakeBackup(roots);
  const configText = base.config;
  writeFileSync(path.join(dir, "config", "teiresias.env"), configText);
  const manifest = JSON.parse(readFileSync(path.join(dir, MANIFEST_FILE), "utf8"));
  manifest.files = manifest.files.map((f: { path: string }) => (f.path === "config/teiresias.env" ? { path: f.path, bytes: Buffer.byteLength(configText), sha256: sha256Text(configText) } : f));
  if (base.baseSlug) manifest.baseSlug = base.baseSlug;
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
  return dir;
}

/** A home that is set up as a house whose first mind is `base`. */
function homeOf(base: string | null, name = "Wren"): string {
  const home = scratch();
  mkdirSync(path.join(home, "config"), { recursive: true });
  writeFileSync(path.join(home, "config", "teiresias.env"), `${base ? `BASE_MIND_SLUG=${base}\n` : ""}MIND_NAME=${name}\n`);
  writeFileSync(path.join(home, "house.json"), '{"old":true}\n');
  writeState(path.join(home, "install.json"), { format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: base ?? "CORIN", pgVersion: "18.6" });
  return home;
}

test("a manifest names the base slug when it has one, and an old one without is still read", () => {
  const dir = backupOf({ config: "BASE_MIND_SLUG=RUSTY\n", baseSlug: "RUSTY" });
  assert.equal(readManifest(dir).baseSlug, "RUSTY");
  const old = makeFakeBackup(roots).dir;
  assert.equal(readManifest(old).baseSlug, undefined);
  const bad = backupOf({ config: "A=1\n", baseSlug: "no good" });
  assert.throws(() => readManifest(bad), /short name it gives the first mind is not a usable one/);
});

test("the first mind of a backup is what its settings say, a backup whose settings say nothing is refused, and the manifest must agree", () => {
  const manifestOf = (baseSlug?: string) => ({ ...readManifest(makeFakeBackup(roots).dir), ...(baseSlug ? { baseSlug } : {}) });
  const adds = /does not name the first mind.*--base-slug <SHORT NAME>.*the backup itself is not changed/;
  assert.throws(() => backupBaseSlug(manifestOf(), { A: "1" }), adds, "no manifest slug and no settings line");
  assert.throws(() => backupBaseSlug(manifestOf("CORIN"), { A: "1" }), adds, "the manifest alone does not stand in for the settings");
  assert.equal(backupBaseSlug(manifestOf("CORIN"), { BASE_MIND_SLUG: "CORIN" }), "CORIN");
  assert.equal(backupBaseSlug(manifestOf(), { BASE_MIND_SLUG: "rusty" }), "RUSTY", "an old backup's manifest has none; its settings say");
  assert.equal(backupBaseSlug(manifestOf("RUSTY"), { BASE_MIND_SLUG: "rusty" }), "RUSTY");
  assert.throws(() => backupBaseSlug(manifestOf("RUSTY"), { A: "1" }), adds);
  assert.throws(() => backupBaseSlug(manifestOf("CORIN"), { BASE_MIND_SLUG: "RUSTY" }), /does not agree with itself/);
  assert.throws(() => backupBaseSlug(manifestOf(), { BASE_MIND_SLUG: "MIND" }), /cannot be used/);
});

test("a backup of one house is not put over another: refused with a plain sentence, even with --force, before anything is moved", async () => {
  const rustyBackup = backupOf({ config: "BASE_MIND_SLUG=RUSTY\nMIND_NAME=Rusty\n", baseSlug: "RUSTY" });
  const home = homeOf("CORIN", "Corin");
  const before = readFileSync(path.join(home, "house.json"), "utf8");
  await assert.rejects(runRestore(contextAt(home), rustyBackup, { force: true }), (error: Error) =>
    /different house/.test(error.message) && /Rusty \(RUSTY\)/.test(error.message) && /Corin \(CORIN\)/.test(error.message) && /new folder with --home/.test(error.message));
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), before, "the old home is where it was");
  assert.equal(existsSync(path.join(path.dirname(home), path.basename(home) + ".before-restore")), false);
  // The other way round: a CORIN house's backup over a house whose first mind is Rusty.
  const corinBackup = backupOf({ config: "BASE_MIND_SLUG=CORIN\nMIND_NAME=Corin\n" });
  await assert.rejects(runRestore(contextAt(homeOf("RUSTY", "Rusty")), corinBackup, { force: true }), /different house/);
  // Without --force the older refusal still comes first.
  await assert.rejects(runRestore(contextAt(homeOf("RUSTY", "Rusty")), corinBackup, {}), /already holds a Teiresias/);
});

test("the same house's backup is not refused for its first mind; a home whose settings cannot be read or used is refused, not guessed at", () => {
  refuseOtherHouse(contextAt(homeOf("RUSTY")).layout, "RUSTY", { BASE_MIND_SLUG: "RUSTY" });
  refuseOtherHouse(contextAt(homeOf("CORIN")).layout, "CORIN", { BASE_MIND_SLUG: "CORIN" });
  assert.throws(() => refuseOtherHouse(contextAt(homeOf(null)).layout, "CORIN", {}), /does not name a usable first mind/, "a home whose settings name no first mind is not guessed at");
  assert.throws(() => refuseOtherHouse(contextAt(homeOf("RUSTY")).layout, "CORIN", {}), /different house/, "another first mind is refused");
  // A home with no settings file is told by install.json.
  const stateOnly = scratch();
  writeState(path.join(stateOnly, "install.json"), { format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: false, pgPort: 54400, serverPort: 8797, baseSlug: "RUSTY", pgVersion: null });
  refuseOtherHouse(contextAt(stateOnly).layout, "RUSTY", {});
  assert.throws(() => refuseOtherHouse(contextAt(stateOnly).layout, "CORIN", {}), /different house/);
  // A settings file that names an unusable first mind, or cannot be read, is not a reason to let another house in.
  for (const [text, why] of [["BASE_MIND_SLUG=not valid\n", "not a slug"], ["BASE_MIND_SLUG=ADMIN\n", "a route word"], ["BASE_MIND_SLUG=\n", "blank"]] as const) {
    const broken = scratch();
    mkdirSync(path.join(broken, "config"), { recursive: true });
    writeFileSync(path.join(broken, "config", "teiresias.env"), text);
    assert.throws(() => refuseOtherHouse(contextAt(broken).layout, "RUSTY", { BASE_MIND_SLUG: "RUSTY" }), /cannot be read, or does not name a usable first mind/, why);
  }
  const unreadable = scratch();
  mkdirSync(path.join(unreadable, "config", "teiresias.env"), { recursive: true }); // a folder where the file should be
  assert.throws(() => refuseOtherHouse(contextAt(unreadable).layout, "RUSTY", {}), /cannot be read/);
  // A home with nothing to tell is not refused.
  refuseOtherHouse(contextAt(scratch()).layout, "RUSTY", {});
});

test("--base-slug: parsed; supplies the slug of a backup whose settings name none; an equal one is ignored, a different one refused", () => {
  assert.equal(parseArgs(["restore", "x", "--base-slug", "wren"]).flags.baseSlug, "wren");
  assert.throws(() => parseArgs(["restore", "x", "--base-slug"]), /--base-slug/);
  const manifestOf = (baseSlug?: string) => ({ ...readManifest(makeFakeBackup(roots).dir), ...(baseSlug ? { baseSlug } : {}) });
  assert.equal(backupBaseSlug(manifestOf(), { A: "1" }, " wren "), "WREN", "validated and upper-cased");
  assert.equal(backupBaseSlug(manifestOf("WREN"), { A: "1" }, "WREN"), "WREN");
  assert.throws(() => backupBaseSlug(manifestOf("RUSTY"), { A: "1" }, "WREN"), /does not agree with itself/);
  assert.throws(() => backupBaseSlug(manifestOf(), { A: "1" }), /--base-slug/, "the refusal says to use the flag");
  for (const bad of ["x", "7UP", "A B", "ADMIN"]) assert.throws(() => backupBaseSlug(manifestOf(), { A: "1" }, bad), /--base-slug must be letters and digits/, bad);
  assert.equal(backupBaseSlug(manifestOf(), { BASE_MIND_SLUG: "rusty" }, "RUSTY"), "RUSTY", "equal flag ignored");
  assert.throws(() => backupBaseSlug(manifestOf(), { BASE_MIND_SLUG: "rusty" }, "WREN"), /already names RUSTY as the first mind, and --base-slug says WREN/);
});

test("restore --base-slug writes the line into the restored settings after the backup verifies, and never touches the backup", async () => {
  const backup = backupOf({ config: "A=1\n" });
  const before = readFileSync(path.join(backup, "config", "teiresias.env"), "utf8");
  const manifestBefore = readFileSync(path.join(backup, MANIFEST_FILE), "utf8");
  await assert.rejects(runRestore(contextAt(path.join(scratch(), "none")), backup, {}), /does not name the first mind.*--base-slug/);
  const home = path.join(scratch(), "home");
  // The fake bundle has no Postgres, so the restore stops after the files are put back; the settings are what is looked at.
  await assert.rejects(runRestore(contextAt(home), backup, { baseSlug: "wren" }));
  assert.equal(readFileSync(path.join(home, "config", "teiresias.env"), "utf8"), "A=1\nBASE_MIND_SLUG=WREN\n");
  assert.equal(readFileSync(path.join(backup, "config", "teiresias.env"), "utf8"), before, "the backup's settings are as they were");
  assert.equal(readFileSync(path.join(backup, MANIFEST_FILE), "utf8"), manifestBefore, "so is its manifest");
  // A different slug than the one the backup names is refused before anything is written.
  const named = backupOf({ config: "BASE_MIND_SLUG=RUSTY\n" });
  const other = path.join(scratch(), "home");
  await assert.rejects(runRestore(contextAt(other), named, { baseSlug: "WREN" }), /already names RUSTY/);
  assert.equal(existsSync(other), false, "nothing was made");
});

test("restore --force over a home whose settings are broken is refused before anything is moved", async () => {
  const home = homeOf("RUSTY");
  writeFileSync(path.join(home, "config", "teiresias.env"), "BASE_MIND_SLUG=A B\n");
  const backup = backupOf({ config: "BASE_MIND_SLUG=RUSTY\n", baseSlug: "RUSTY" });
  await assert.rejects(runRestore(contextAt(home), backup, { force: true }), /settings file of the home this backup would replace/);
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n');
});

test("a BASE_MIND_SLUG line that is there but blank is refused, never turned into CORIN; a line that is not there is refused too", () => {
  assert.equal(baseSlugOf({}), "");
  assert.equal(baseSlugOf({ BASE_MIND_SLUG: "" }), "", "present and blank stays blank");
  assert.equal(baseSlugOf({ BASE_MIND_SLUG: "  " }), "");
  for (const blank of ["", "   "]) assert.throws(() => configuredBaseSlug({ BASE_MIND_SLUG: blank }), /in the settings but blank/);
  // The house that would have been silently re-pointed: Rusty's keys with a CORIN tenant of its own, the base line blanked.
  const source = rustySettings({
    TENANT_SLUGS: "CORIN", MIND_CORIN_DATABASE: "mind_corin", MIND_CORIN_USER: "mind_corin_app", MIND_CORIN_PASSWORD: "pw-corin", CORIN_MIND_API_KEY: "key-corin",
  });
  assert.equal(parseLocalRuntimeConfig(source).baseSlug, "RUSTY");
  assert.throws(() => parseLocalRuntimeConfig({ ...source, BASE_MIND_SLUG: "" }), /in the settings but blank/);
  assert.throws(() => parseLocalRuntimeConfig({ ...source, BASE_MIND_SLUG: " " }), /in the settings but blank/);
  const { BASE_MIND_SLUG: _gone, ...without } = source;
  assert.throws(() => parseLocalRuntimeConfig(without), /do not name the first mind.*BASE_MIND_SLUG=/, "a line that is not there is refused, not read as CORIN");
});

test("init refuses a hand-edited BASE_MIND_SLUG the way start does, before anything is written", async () => {
  for (const [value, message] of [["ADMIN", /cannot be ADMIN/], ["A B", /must be letters and digits/], ["", /in the settings but blank/]] as const) {
    const home = path.join(scratch(), "home");
    const ctx = noBundle(home);
    mkdirSync(path.join(home, "config"), { recursive: true });
    writeState(ctx.layout.stateFile, { format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: false, pgPort: 54400, serverPort: 8797, baseSlug: "RUSTY", pgVersion: null });
    const settings = `BASE_MIND_SLUG=${value}
MIND_NAME=Rusty\n`;
    writeFileSync(ctx.layout.configFile, settings);
    const stateBefore = readFileSync(ctx.layout.stateFile, "utf8");
    await assert.rejects(initHome(ctx, { external: nowhere }), (error: Error) => error instanceof ConfigError && message.test(error.message), value);
    assert.equal(readFileSync(ctx.layout.configFile, "utf8"), settings, "the settings are as they were");
    assert.equal(readFileSync(ctx.layout.stateFile, "utf8"), stateBefore, "so is install.json");
    assert.equal(existsSync(path.join(home, "pg")), false, "nothing was made");
  }
});

// ─── the server's routes, against a real (PGlite) database ──────────────────

const BASE_KEY = "rusty-key-for-the-base-slug-tests";
const LARK_KEY = "lark-key-for-the-base-slug-tests";
const ADMIN_KEY = "admin-key-for-the-base-slug-tests";
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const asMind = async (_request: Request, env: Env): Promise<Response> => json({ reached: mindSlugOf(env) });
const handlers = { ...appHandlers, handleApiCompass: asMind, handleMCPRequest: asMind, processSubconscious: async () => ({ ran: true }) } as typeof appHandlers;

let t: TestDb;
let dir: string;
let house: House;
let fake: FakeProvisioner;
let minds: Minds;

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await closeAllPools();
  await t.stop();
});
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "base-slug-"));
  house = new House({ dir, scrypt: FAST });
  house.setupCode.issue();
  fake = new FakeProvisioner();
  const [host, port] = t.server.getServerConn().split(":");
  minds = new Minds({ dir, host, port: Number(port), provisioner: fake, baseSlug: "RUSTY", migrationTotal: () => fake.migrateTotal, bucket: () => ({}) as R2Bucket });
});
afterEach(async () => {
  await minds.jobs.idle();
  await rm(dir, { recursive: true, force: true });
});

/** The env of a house whose first mind is Rusty (and a tenant, Lark, named in the settings). */
function rustyHouse(extra: Record<string, unknown> = {}): Env {
  return {
    ...t.env,
    BASE_MIND_SLUG: "RUSTY",
    MIND_TENANT_SLUG: "RUSTY",
    MIND_API_KEY: BASE_KEY,
    IMAGES: { get: async () => null },
    ADMIN_KEY,
    TENANT_SLUGS: "LARK",
    POSTGRES_LARK: { connectionString: "postgresql://nobody@127.0.0.1:1/lark" },
    IMAGES_LARK: {},
    LARK_MIND_API_KEY: LARK_KEY,
    HOUSE: house,
    MINDS: minds,
    ...extra,
  } as unknown as Env;
}

async function call(env: Env, method: string, route: string, options: { body?: unknown; bearer?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
  if (options.cookie) headers.Cookie = `${SESSION_COOKIE}=${options.cookie}`;
  const request = new Request(`http://localhost${route}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const response = await fetchWith(request, env, handlers);
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: response.status, body, text };
}

test("the router answers the base mind by its slug, and another mind by its own", async () => {
  const env = rustyHouse();
  assert.equal((await call(env, "GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "RUSTY");
  assert.equal((await call(env, "GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
  assert.deepEqual(listTenants(env).map((m) => m.slug), ["LARK"], "the base mind is not among its own tenants");
});

test("the admin routes list and read the base mind by its slug", async () => {
  const env = rustyHouse();
  const list = await call(env, "GET", "/api/admin/minds", { bearer: ADMIN_KEY });
  assert.equal(list.status, 200, list.text);
  const slugs = list.body.minds.map((m: any) => m.slug);
  assert.deepEqual(slugs, ["RUSTY", "LARK"]);
  assert.equal(list.body.minds[0].base, true);
  const one = await call(env, "GET", "/api/admin/minds/rusty", { bearer: ADMIN_KEY });
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.mind.slug, "RUSTY");
  assert.equal(one.body.mind.base, true);
  assert.equal((await call(env, "GET", "/api/admin/minds/CORIN", { bearer: ADMIN_KEY })).status, 404, "nothing here is called CORIN yet");
  assert.equal((await call(env, "POST", "/api/admin/minds/rusty/pause", { bearer: ADMIN_KEY, body: {} })).status, 409, "the first mind cannot be paused, whatever it is called");
  const pride = await call(env, "GET", "/api/admin/pride/tenants", { bearer: ADMIN_KEY });
  assert.equal(pride.status, 200, pride.text);
  assert.equal(pride.body.base.slug, "RUSTY", "the base mind's entry says who it is");
  const view = await call(env, "GET", "/api/admin/pride/mind/rusty/health", { bearer: ADMIN_KEY });
  assert.notEqual(view.status, 404, "the drill-in takes the base mind's slug");
});

test("Add a mind: a mind called Corin can be added to a house whose first mind is Rusty, and is its own mind", async () => {
  const env = rustyHouse();
  const made = await call(env, "POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { name: "Corin", pronouns: "he/him", timezone: "Europe/London", hue: "teal" } });
  assert.equal(made.status, 202, made.text);
  assert.equal(made.body.slug, "CORIN");
  await minds.jobs.idle();
  const job = (await call(env, "GET", `/api/admin/minds/jobs/${made.body.job.id}`, { bearer: ADMIN_KEY })).body.job;
  assert.equal(job.status, "done", JSON.stringify(job));
  assert.deepEqual([...fake.databases], ["mind_corin"]);
  assert.deepEqual([...fake.roles], ["mind_corin_app"]);
  const list = await call(env, "GET", "/api/admin/minds", { bearer: ADMIN_KEY });
  assert.deepEqual(list.body.minds.map((m: any) => [m.slug, m.base]), [["RUSTY", true], ["LARK", false], ["CORIN", false]]);
  assert.deepEqual(listTenants(env).map((m) => m.slug), ["LARK", "CORIN"]);
  // It can be given a connector, and the connector reaches CORIN, not the first mind.
  const connector = await call(env, "POST", "/api/admin/minds/CORIN/connectors", { bearer: ADMIN_KEY, body: { app: "claude-code" } });
  assert.equal(connector.status, 201, connector.text);
  assert.equal((await call(env, "GET", "/api/compass", { bearer: connector.body.secret })).body.reached, "CORIN");
  assert.equal((await call(env, "GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "RUSTY");
  // And a second one called Rusty is refused: that is the first mind.
  const again = await call(env, "POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { name: "Rusty", pronouns: "he/him", timezone: "Europe/London", hue: "teal" } });
  assert.equal(again.status, 400);
  assert.equal(again.body.error ?? again.text, say.SLUG_RESERVED("RUSTY"));
  assert.equal(fake.databases.size, 1, "no second database");
});

test("in a house whose first mind is CORIN, adding a mind called Corin is refused: the base slug is kept back", async () => {
  const env = rustyHouse({ BASE_MIND_SLUG: "CORIN", MIND_TENANT_SLUG: "CORIN" });
  const [host, port] = t.server.getServerConn().split(":");
  const plain = { ...env, MINDS: new Minds({ dir, host, port: Number(port), provisioner: fake, baseSlug: "CORIN", migrationTotal: () => 1, bucket: () => ({}) as R2Bucket }) } as Env;
  const refused = await call(plain, "POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { name: "Corin", pronouns: "he/him", timezone: "Europe/London", hue: "teal" } });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.body.error ?? refused.text, say.SLUG_RESERVED("CORIN"));
  assert.equal((await call(plain, "GET", "/api/admin/minds/CORIN", { bearer: ADMIN_KEY })).body.mind.base, true);
  assert.equal((await call(plain, "GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "CORIN");
  // And the same dashboard ask in the same shape of house still takes Rusty.
  assert.equal((await call(plain, "POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { name: "Rusty", pronouns: "he/him", timezone: "Europe/London", hue: "teal" } })).status, 202);
  await plain.MINDS!.jobs.idle();
});

test("the first-run guide renames the first mind and never its short name: RUSTY stays RUSTY in the settings, the address and the guide's own state", async () => {
  await t.db.exec(`DELETE FROM landings`);
  const file = path.join(dir, "teiresias.env");
  writeFileSync(file, "BASE_MIND_SLUG=RUSTY\nMIND_RUSTY_DATABASE=mind_rusty\nMIND_NAME=Rusty\nMIND_PRONOUNS=they\nMIND_TIMEZONE=Europe/London\n");
  const env = rustyHouse({ LOCAL_MIND_SETTINGS_FILE: file, MIND_NAME: "Rusty", MIND_PRONOUNS: "they", MIND_TIMEZONE: "Europe/London" });
  const before = await call(env, "GET", "/api/admin/setup", { bearer: ADMIN_KEY });
  assert.equal(before.status, 200, before.text);
  assert.equal(before.body.mind.slug, "RUSTY", "the guide is told the first mind's own short name, not CORIN");
  const renamed = await call(env, "PUT", "/api/admin/minds/RUSTY/details", {
    bearer: ADMIN_KEY, body: { name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", with: "Ada", slug: "WREN" },
  });
  assert.equal(renamed.status, 200, renamed.text);
  const settings = parseEnvText(readFileSync(file, "utf8"));
  assert.equal(settings.MIND_NAME, "Wren", "the name shown changes");
  assert.equal(settings.BASE_MIND_SLUG, "RUSTY", "the short name does not, whatever the body says");
  assert.equal(settings.MIND_RUSTY_DATABASE, "mind_rusty");
  const after = await call(env, "GET", "/api/admin/setup", { bearer: ADMIN_KEY });
  assert.equal(after.body.mind.slug, "RUSTY");
  assert.equal(after.body.mind.name, "Wren");
  assert.equal(baseSlugOf(env), "RUSTY");
  // The room's address is still the first mind's own, by its name nowhere.
  const list = await call(env, "GET", "/api/admin/minds", { bearer: ADMIN_KEY });
  assert.equal(list.body.minds[0].slug, "RUSTY");
  assert.equal(list.body.minds[0].name, "Wren");
  assert.equal((await call(env, "PUT", "/api/admin/minds/WREN/details", { bearer: ADMIN_KEY, body: {} })).status, 404, "there is no mind called WREN");
});

test("an update looks at a house by the first mind its settings name: the roster has RUSTY, with mind_rusty, and the settings are only read", () => {
  const home = homeOf("RUSTY", "Rusty");
  writeFileSync(path.join(home, "config", "teiresias.env"), readFileSync(path.join(home, "config", "teiresias.env"), "utf8") + ["MIND_RUSTY_DATABASE=mind_rusty", "MIND_RUSTY_USER=mind_rusty_app", "MIND_RUSTY_PASSWORD=pw", "MIND_API_KEY=k", ""].join("\n"));
  const settingsBefore = readFileSync(path.join(home, "config", "teiresias.env"), "utf8");
  const roster = rosterOf(contextAt(home).layout, { host: "127.0.0.1", port: 54400 });
  assert.deepEqual(roster.map((m) => [m.slug, m.label, m.login.database]), [["RUSTY", "Rusty", "mind_rusty"]]);
  assert.equal(readFileSync(path.join(home, "config", "teiresias.env"), "utf8"), settingsBefore);
});
