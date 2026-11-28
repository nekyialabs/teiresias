// The house's configuration an install makes: generated secrets, the env file they live in, and the settings the server starts from.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { newSecret, parseEnvText, renderEnvText, writePrivateFile } from "../src/install/envfile";
import {
  generateHouseConfig, isExternal, isTimezone, loginsOf, renderHouseConfig, runtimeConfig, runtimeSettings,
} from "../src/install/house-config";
import { layoutAt } from "../src/install/paths";
import { STATE_FORMAT, type InstallState } from "../src/install/state";

const BASE_MIND_SLUG = "WREN";
const options = { baseSlug: BASE_MIND_SLUG, mindName: "Wren", pronouns: "they", timezone: "Europe/London" };
const state: InstallState = {
  format: STATE_FORMAT, createdAt: "2026-10-31T00:00:00.000Z", initialized: true, pgPort: 54411, serverPort: 8801, baseSlug: BASE_MIND_SLUG, pgVersion: "18.6",
};
const layout = layoutAt(path.posix, "/srv/t", "/srv/t/config", true);

test("env file: KEY=VALUE lines, comments and blanks skipped, one pair of quotes taken off", () => {
  const parsed = parseEnvText('# a comment\n\nA=1\nB = two \nC="quoted value"\nD=\n9bad=x\nE=a=b\n');
  assert.deepEqual(parsed, { A: "1", B: "two", C: "quoted value", D: "", E: "a=b" });
});

test("env file: rendering and parsing round-trip, and a value with a line break is refused", () => {
  const entries = { ONE: "1", TWO: "two words" };
  assert.deepEqual(parseEnvText(renderEnvText(entries, ["a header"])), entries);
  assert.match(renderEnvText(entries, ["a header"]), /^# a header\n\nONE=1\n/);
  assert.throws(() => renderEnvText({ BAD: "a\nb" }), /line break/);
});

test("secrets: long, letters and digits only, and different every time", () => {
  const a = newSecret();
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.notEqual(a, newSecret());
});

test("a private file is written whole, replaced in place and (where the OS has modes) readable by its owner only", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "teiresias-priv-"));
  try {
    const file = path.join(dir, "nested", "secret.env");
    writePrivateFile(file, "one\n");
    writePrivateFile(file, "two\n");
    assert.equal(await readFile(file, "utf8"), "two\n");
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a new configuration has a name and a login for the base mind, three distinct keys, and the server accepts it", () => {
  const entries = generateHouseConfig(options);
  const config = parseLocalRuntimeConfig({ ...entries, LOCAL_MIND_DATA_DIR: "/srv/t" });
  assert.deepEqual(config.minds.map((m) => m.slug), [BASE_MIND_SLUG]);
  const secrets = [entries.MIND_API_KEY, entries.MCP_CONNECTOR_SECRET, entries.ADMIN_KEY, entries[`MIND_${BASE_MIND_SLUG}_PASSWORD`]];
  assert.equal(new Set(secrets).size, 4);
  for (const secret of secrets) assert.match(secret, /^[0-9a-f]{48}$/);
  assert.equal(entries.MIND_NAME, "Wren");
  assert.equal(entries.MIND_TIMEZONE, "Europe/London");
  assert.equal(isExternal(entries), false);
});

test("the configuration goes into the file with a header that names no secret, and every secret is in the file once", () => {
  const entries = generateHouseConfig(options);
  const text = renderHouseConfig(entries);
  for (const value of Object.values(entries).filter((v) => /^[0-9a-f]{48}$/.test(v))) assert.equal(text.split(value).length - 1, 1, "each secret appears once");
  assert.doesNotMatch(text.split("\n\n")[0], /[0-9a-f]{40}/);
  assert.deepEqual(parseEnvText(text), entries);
});

test("a person's own Postgres is written into the file and marks it external", () => {
  const entries = generateHouseConfig({ ...options, external: { host: "db.local", port: 5433, user: "admin", password: "pw-for-test" } });
  assert.equal(isExternal(entries), true);
  assert.equal(entries.LOCAL_POSTGRES_HOST, "db.local");
  assert.equal(entries.LOCAL_POSTGRES_PORT, "5433");
});

test("the settings the server starts from: the file's values, with the folder, the host and the ports the app knows winning over the file", () => {
  const entries = {
    ...generateHouseConfig(options),
    LOCAL_MIND_PORT: "1", LOCAL_MIND_DATA_DIR: "/elsewhere", LOCAL_MIND_HOST: "0.0.0.0", LOCAL_POSTGRES_PORT: "2", CF_ACCOUNT_ID: "acct",
  };
  const settings = runtimeSettings({ layout, state, entries, adminPassword: "admin-pw-for-test", pgBinDir: "/pg/bin", assetsDir: "/app/dashboard/dist" });
  assert.equal(settings.LOCAL_MIND_DATA_DIR, "/srv/t");
  assert.equal(settings.LOCAL_MIND_HOST, "127.0.0.1");
  assert.equal(settings.LOCAL_MIND_PORT, "8801");
  assert.equal(settings.LOCAL_POSTGRES_PORT, "54411");
  assert.equal(settings.LOCAL_POSTGRES_ADMIN_USER, "postgres");
  assert.equal(settings.LOCAL_POSTGRES_ADMIN_PASSWORD, "admin-pw-for-test");
  assert.equal(settings.LOCAL_POSTGRES_BIN_DIR, "/pg/bin");
  assert.equal(settings.LOCAL_MIND_ASSETS_DIR, "/app/dashboard/dist");
  assert.equal(settings.CF_ACCOUNT_ID, "acct", "a setting added by hand is kept");
});

test("with a Postgres of the person's own, the file's address and login are used and not replaced", () => {
  const entries = generateHouseConfig({ ...options, external: { host: "db.local", port: 5433, user: "admin", password: "pw-for-test" } });
  const settings = runtimeSettings({ layout, state, entries, adminPassword: null, pgBinDir: null, assetsDir: null });
  assert.equal(settings.LOCAL_POSTGRES_HOST, "db.local");
  assert.equal(settings.LOCAL_POSTGRES_PORT, "5433");
  assert.equal(settings.LOCAL_POSTGRES_ADMIN_USER, "admin");
});

test("the server's environment is built from the settings: the mind's login, the images folder in the home and the managed admin login", () => {
  const entries = generateHouseConfig(options);
  const settings = runtimeSettings({ layout, state, entries, adminPassword: "admin-pw-for-test", pgBinDir: null, assetsDir: null });
  const config = runtimeConfig(settings);
  assert.equal(config.port, 8801);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.dataDir, "/srv/t");
  const env = buildLocalEnv(config, settings);
  assert.ok(env.MINDS?.provisioner, "the dashboard can make minds: the app owns the Postgres");
  assert.equal(env.MIND_NAME, "Wren");
});

test("a login is taken out of a mind's connection string, decoded", () => {
  const entries = { ...generateHouseConfig(options), [`MIND_${BASE_MIND_SLUG}_PASSWORD`]: "p@ss/w:rd" };
  const settings = runtimeSettings({ layout, state, entries, adminPassword: null, pgBinDir: null, assetsDir: null });
  const [login] = loginsOf(runtimeConfig(settings));
  assert.equal(login.slug, BASE_MIND_SLUG);
  assert.equal(login.host, "127.0.0.1");
  assert.equal(login.port, 54411);
  assert.equal(login.database, `mind_${BASE_MIND_SLUG.toLowerCase()}`);
  assert.equal(login.password, "p@ss/w:rd");
});

test("time zone names: real ones pass, anything else does not", () => {
  assert.equal(isTimezone("Europe/London"), true);
  assert.equal(isTimezone("UTC"), true);
  assert.equal(isTimezone("Mars/Olympus"), false);
  assert.equal(isTimezone(""), false);
});

test("the installed app's delete-with-backup is given a password file; the house's own path (local:start) is built as it always was", () => {
  const entries = generateHouseConfig(options);
  const settings = runtimeSettings({ layout, state, entries, adminPassword: "admin-pw-for-test", pgBinDir: null, assetsDir: null });
  const config = runtimeConfig(settings);
  const optionsOf = (env: ReturnType<typeof buildLocalEnv>) => (env.MINDS!.provisioner as unknown as { options: { passfile?: unknown } }).options;
  const installed = buildLocalEnv(config, settings, { passfile: async (file) => file });
  assert.equal(typeof optionsOf(installed).passfile, "function");
  const house = buildLocalEnv(config, settings);
  assert.equal(optionsOf(house).passfile, undefined, "no option: pg_dump is given the password as it has always been");
});
