// The maintenance programs an installed house runs with plain node: `npm run bundle:maintenance` makes one .mjs of each under
// dist/maintenance/, and --home reads an installed home's settings the way `teiresias backup` does.
//
// The first test needs no Postgres. The second needs the Postgres bundle (TEIRESIAS_PG_BIN, as tests/install-integration.test.ts
// does) and skips without it: it makes a real home in a temp folder with ports chosen free, reads it with both programs, and stops
// it. No network: the programs are asked for what needs none (a refusal that comes from reading the mind's own switch, and a dry run).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { PG_BIN, pgSkip, takePortLock } from "./helpers/real-pg";

const skip = pgSkip();
const ROOT = path.resolve(".");
const OUT = path.join(ROOT, "dist", "maintenance");
const PROGRAMS = ["calibrate-embedder", "reembed-mind"] as const;

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.once("exit", (code) => resolve({ code, out, err }));
  });
}

const build = (): string => execFileSync(process.execPath, [path.join(ROOT, "scripts", "bundle-maintenance.mjs")], { stdio: "pipe", windowsHide: true, encoding: "utf8" });

test("npm run bundle:maintenance makes one .mjs of each program, and each runs with plain node", async () => {
  const said = build();
  for (const name of PROGRAMS) {
    assert.ok(existsSync(path.join(OUT, `${name}.mjs`)), `${name}.mjs`);
    assert.match(said, new RegExp(`dist/maintenance/${name}\\.mjs`));
    // Run bare: it starts (so the bundle loads whole, no tsx, no repository needed) and says what is missing, and exits 1.
    const bare = await run([path.join(OUT, `${name}.mjs`)], { ...process.env });
    assert.equal(bare.code, 1, name);
    assert.match(bare.err, /no --mind/, name);
  }
});

let releasePortLock: (() => void) | undefined;
before(async () => { if (!skip) releasePortLock = await takePortLock(); });
const roots: string[] = [];
after(() => {
  releasePortLock?.();
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test("--home reads an installed home: the mind is found, its switch read from its own database, and a dry run counts", { skip, timeout: 600_000 }, async () => {
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-server.mjs")], { stdio: "pipe", windowsHide: true });
  build();
  const root = mkdtempSync(path.join(tmpdir(), "teiresias-maint-"));
  roots.push(root);
  const home = path.join(root, "home");
  const env: NodeJS.ProcessEnv = { ...process.env, TEIRESIAS_HOME: home, TEIRESIAS_PG_BIN: PG_BIN, NO_COLOR: "1" };
  const cli = path.join(ROOT, "dist", "cli.mjs");
  try {
    const init = await run([cli, "init", "--name", "Wren", "--pronouns", "they/them"], env);
    assert.equal(init.code, 0, init.out + init.err);

    // Not from the environment: --home alone says where the house is.
    const bare: NodeJS.ProcessEnv = { ...process.env, TEIRESIAS_PG_BIN: PG_BIN };
    delete bare.TEIRESIAS_HOME;

    // The mind is found by its short name, its own database is read (the switch), and it is refused: external_embedding is off
    // for a mind that has said nothing, so its words are not sent anywhere. Nothing is read, nothing is asked of a model.
    const calibrate = await run([path.join(OUT, "calibrate-embedder.mjs"), "--home", home, "--mind", "wren"], bare);
    assert.equal(calibrate.code, 1, calibrate.out + calibrate.err);
    assert.match(calibrate.err, /WREN's external_embedding switch is off/);
    assert.equal(calibrate.out, "", "numbers only, and none before the refusal");

    // An unknown mind is said, with the ones there are.
    const unknown = await run([path.join(OUT, "calibrate-embedder.mjs"), "--home", home, "--mind", "nobody"], bare);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /no mind NOBODY is in this house \(WREN\)/);

    // The re-embed program's dry run: the setting is absent, so the mind is on the default and a run into it is not refused.
    const dry = await run([path.join(OUT, "reembed-mind.mjs"), "--home", home, "--mind", "WREN"], bare);
    assert.equal(dry.code, 0, dry.out + dry.err);
    assert.match(dry.out, /== WREN ==\nDRY RUN: vectors not of @cf\/google\/embeddinggemma-2: 0/);

    // No secret is printed by either.
    for (const result of [calibrate, unknown, dry]) assert.doesNotMatch(result.out + result.err, /MIND_API_KEY|ADMIN_KEY|postgres:\/\/|password/i);
  } finally {
    await run([cli, "stop"], env).catch(() => undefined);
  }
});
