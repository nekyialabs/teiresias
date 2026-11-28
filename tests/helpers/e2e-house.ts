// A real installed house for the update's end-to-end tests: a release archive unpacked into a temp prefix, `init` run, a second mind
// made through the admin route, some invented data in both, the house started the way a person or a service would. Everything uses
// a temp home and ports chosen free at run time; nothing on the machine outside the temp folders is touched, and `stopAll` ends
// every program this started.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

import { extractZip, extractTarGz } from "../../src/updates/archive";
import { rosterOf } from "../../src/updates/house";
import { parseEnvText } from "../../src/install/envfile";
import { resolveLayout, type Layout } from "../../src/install/paths";
import { openBundle } from "../../src/install/postgres";
import { readState } from "../../src/install/state";
import { withPostgres } from "../../src/install/target";
import type { BuiltArchive } from "./release-kit";

const windows = process.platform === "win32";

export interface Run {
  code: number | null;
  out: string;
}

const children = new Set<ChildProcess>();

export function nodeOf(prefix: string): string {
  return path.join(prefix, "runtime", windows ? "node.exe" : "node");
}
export const cliOf = (prefix: string): string => path.join(prefix, "dist", "cli.mjs");

/** Unpack an archive's one top folder to `prefix`. */
export async function installArchive(built: BuiltArchive, prefix: string): Promise<void> {
  const stage = `${prefix}.unpack`;
  rmSync(stage, { recursive: true, force: true });
  if (built.archive.endsWith(".zip")) extractZip(built.archive, stage);
  else await extractTarGz(built.archive, stage);
  const [top] = readdirSync(stage);
  mkdirSync(path.dirname(prefix), { recursive: true });
  renameSync(path.join(stage, top), prefix);
  rmSync(stage, { recursive: true, force: true });
}

export const envFor = (home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, TEIRESIAS_HOME: home, ...extra };
  // The slim Postgres in the archive is the one to use, not the one the tests were told about.
  delete env.TEIRESIAS_PG_BIN;
  delete env.CI;
  env.NO_COLOR = "1";
  return env;
};

/** Run the command line of `prefix` to its end. */
export function cli(prefix: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 600_000): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(nodeOf(prefix), [cliOf(prefix), ...args], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    children.add(child);
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      children.delete(child);
      resolve({ code, out });
    });
  });
}

export async function waitFor<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export interface RunningHouse {
  child: ChildProcess;
  out: () => string;
  url: string;
  exited: Promise<number | null>;
}

/** `teiresias start` as a background program (output to pipes, no terminal): the house as a script, nohup or a test would run it. */
export async function startHouse(prefix: string, env: NodeJS.ProcessEnv): Promise<RunningHouse> {
  const child = spawn(nodeOf(prefix), [cliOf(prefix), "start"], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  children.add(child);
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => {
      children.delete(child);
      resolve(code);
    }),
  );
  const url = await waitFor(() => /Open (http:\/\/\S+)/.exec(out)?.[1] ?? null, 180_000, "the house to be ready").catch((error: Error) => {
    throw new Error(`${error.message}; it said:\n${out}`);
  });
  return { child, out: () => out, url, exited };
}

export async function stopHouse(prefix: string, env: NodeJS.ProcessEnv, house?: RunningHouse): Promise<void> {
  const r = await cli(prefix, ["stop"], env, 180_000);
  void r;
  if (house) await Promise.race([house.exited, new Promise((resolve) => setTimeout(resolve, 60_000))]);
}

export function layoutOf(home: string): Layout {
  return resolveLayout({ TEIRESIAS_HOME: home });
}

export function adminKeyOf(home: string): string {
  return parseEnvText(readFileSync(layoutOf(home).configFile, "utf8")).ADMIN_KEY;
}

/** Make a second mind through the admin route, as the dashboard does, and wait for it. */
export async function addMind(url: string, adminKey: string, name: string, slug: string): Promise<void> {
  const answer = await fetch(`${url}api/admin/minds`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, slug, pronouns: "they/them", timezone: "Europe/London", hue: "teal" }),
  });
  if (answer.status !== 202) throw new Error(`the mind was not made: ${answer.status} ${await answer.text()}`);
  const job = ((await answer.json()) as { job: { id: string } }).job.id;
  await waitFor(async () => {
    const r = await fetch(`${url}api/admin/minds/jobs/${job}`, { headers: { Authorization: `Bearer ${adminKey}` } });
    const body = (await r.json()) as { job?: { status: string; error: string | null }; status?: string; error?: string | null };
    const status = body.job?.status ?? body.status;
    if (status === "failed") throw new Error(`making the mind failed: ${body.job?.error ?? body.error}`);
    return status === "done";
  }, 120_000, "the new mind to be made");
}

/** Invented data in a mind: an entity and some observations. `words` is what the observations say. */
export async function seedMind(home: string, slug: string, words: string[]): Promise<void> {
  const layout = layoutOf(home);
  const state = readState(layout.stateFile)!;
  const roster = rosterOf(layout, { host: "127.0.0.1", port: state.pgPort }).find((m) => m.slug === slug);
  if (!roster) throw new Error(`no mind ${slug}`);
  const client = new Client({ ...roster.login, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const id = (await client.query<{ id: number }>("INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id", [`Sentinel entity of ${slug}`])).rows[0].id;
    for (const w of words) await client.query("INSERT INTO observations (entity_id, content) VALUES ($1, $2)", [id, w]);
  } finally {
    await client.end();
  }
}

/** A connection to one mind's database as the mind's own login (the house has to be running, or Postgres up). */
export async function connectMind(home: string, slug: string): Promise<Client> {
  const layout = layoutOf(home);
  const state = readState(layout.stateFile)!;
  const roster = rosterOf(layout, { host: "127.0.0.1", port: state.pgPort }).find((m) => m.slug === slug);
  if (!roster) throw new Error(`no mind ${slug}`);
  const client = new Client({ ...roster.login, connectionTimeoutMillis: 10_000 });
  // (the house is stopped while an update runs, and takes the connection with it)
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

/** The sha256 of some of the house's own files: "house.json", "minds.json" (in the home) and "config/teiresias.env" (the settings file). */
export function filesHash(layout: Layout, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const file = name === "config/teiresias.env" ? layout.configFile : path.join(layout.dataDir, name);
    out[name] = existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "(absent)";
  }
  return out;
}

/** Every table of every mind: its rows counted and hashed. Postgres has to be up (the house is running, or `whileStopped` is used). */
export async function fingerprint(home: string): Promise<Record<string, Record<string, string>>> {
  const layout = layoutOf(home);
  const state = readState(layout.stateFile)!;
  const out: Record<string, Record<string, string>> = {};
  for (const mind of rosterOf(layout, { host: "127.0.0.1", port: state.pgPort })) {
    const client = new Client({ ...mind.login, connectionTimeoutMillis: 10_000 });
    await client.connect();
    try {
      const tables = (await client.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).rows;
      const prints: Record<string, string> = {};
      for (const { table_name } of tables) {
        const r = await client.query<{ n: string; h: string }>(`SELECT count(*)::text AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "${table_name}" t`);
        prints[table_name] = `${r.rows[0].n}:${r.rows[0].h}`;
      }
      out[mind.slug] = prints;
    } finally {
      await client.end();
    }
  }
  return out;
}

/** The same, with the house stopped: Postgres is started for the length of it, under the home's lock. */
export async function fingerprintStopped(prefix: string, home: string): Promise<Record<string, Record<string, string>>> {
  const layout = layoutOf(home);
  const bundle = await openBundle(path.join(prefix, "postgres", "bin"));
  return withPostgres({ layout, bundle, appRoot: prefix, log: () => undefined }, "fingerprint", async () => fingerprint(home));
}

/** The names of the databases in the cluster, with the house stopped: Postgres is started for the length of it, under the home's lock. */
export async function databaseNamesStopped(prefix: string, home: string): Promise<string[]> {
  const layout = layoutOf(home);
  const bundle = await openBundle(path.join(prefix, "postgres", "bin"));
  return withPostgres({ layout, bundle, appRoot: prefix, log: () => undefined }, "names", async (target) => {
    const client = new Client({ host: target.host, port: target.port, user: target.user, password: target.password, database: "postgres", connectionTimeoutMillis: 10_000 });
    client.on("error", () => undefined);
    await client.connect();
    try {
      return (await client.query<{ datname: string }>("SELECT datname FROM pg_database ORDER BY 1")).rows.map((r) => r.datname);
    } finally {
      await client.end();
    }
  });
}

/** End every program that runs from under `root` (the house, its Postgres, an updater): the last resort of a test that failed. */
export function killUnder(root: string): void {
  try {
    if (windows) {
      spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${root.replace(/'/g, "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 60_000 });
    } else {
      spawnSync("pkill", ["-f", root], { windowsHide: true, timeout: 20_000 });
    }
  } catch {
    /* nothing to end */
  }
}

export function stopAll(): void {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* gone */
    }
  }
  children.clear();
}

/** Run a launcher (teiresias or teiresias.cmd) as the line a person would type it, as the message that names it gives it. */
export function runLauncher(launcher: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 600_000): Promise<Run> {
  return new Promise((resolve) => {
    const child = windows
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"${launcher}" ${args.join(" ")}`], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: true })
      : spawn(launcher, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    children.add(child);
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      children.delete(child);
      resolve({ code, out });
    });
  });
}

export const exists = existsSync;
