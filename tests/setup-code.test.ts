// The one-time setup code (slice S8): only the person at the terminal may claim the house.
// The store, the HTTP door that asks for it, and the commands that show it. Everything runs against the real router
// (fetchWith) and the real command (`main`); nothing needs a database.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { main } from "../src/cli";
import { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House } from "../src/house/house";
import {
  CODE_ALPHABET, CODE_BITS, CODE_LENGTH, STALE_TEMP_MS, SetupCodeStore, newCode, normaliseCode, showCode,
} from "../src/house/setup-code";
import { houseFiles, isAllowedBackupPath, readManifest, sha256Text, MANIFEST_FILE } from "../src/install/backup";
import { makeFakeBackup } from "./helpers/fake-backup";
import { SESSION_COOKIE } from "../src/house/session";
import { HouseStore, hashPassword } from "../src/house/store";
import { STATE_FORMAT, writeState } from "../src/install/state";
import type { Env } from "../src/types";
import { PLAIN } from "../src/cli/art";
import * as codeSay from "../src/cli/messages";
import * as say from "../src/voice/house";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const PASSWORD = "correct horse battery staple";
const ADMIN_KEY = "admin-key-for-the-setup-code-tests";
const MIND_KEY = "mind-key-for-the-setup-code-tests";

let dir: string;
let clock: { ms: number };
let house: House;
let env: Env;
let logs: string[];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "setup-code-"));
  clock = { ms: Date.parse("2026-11-01T12:00:00Z") };
  house = new House({ dir, scrypt: FAST, now: () => clock.ms });
  env = { MIND_API_KEY: MIND_KEY, ADMIN_KEY, HOUSE: house } as unknown as Env;
  logs = [];
  for (const name of ["log", "error", "warn", "info"] as const) console[name] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
});

afterEach(async () => {
  Object.assign(console, realConsole);
  await rm(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, options: { body?: unknown; client?: string; host?: string } = {}) {
  const headers: Record<string, string> = { "X-Teiresias": "1", [CLIENT_ADDRESS_HEADER]: options.client ?? "10.0.0.1" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetchWith(
    new Request(`http://${options.host ?? "localhost"}${route}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }),
    env,
    appHandlers,
  );
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not json */
  }
  const token = response.headers.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1] || undefined;
  return { status: response.status, body, text, token, headers: response.headers };
}

const setPassword = (body: Record<string, unknown>, client?: string) => call("POST", "/api/setup/password", { body, client });

// ─── the code ───────────────────────────────────────────────────────────────

test("a code is twelve characters from an alphabet with nothing easily mistaken, with at least 60 bits in it", () => {
  assert.equal(CODE_ALPHABET.length, 32);
  assert.equal(new Set(CODE_ALPHABET).size, 32);
  for (const confusable of ["0", "1", "I", "O"]) assert.equal(CODE_ALPHABET.includes(confusable), false, `${confusable} is left out`);
  assert.equal(CODE_LENGTH, 12);
  assert.ok(CODE_BITS >= 60, `${CODE_BITS} bits`);
  const seen = new Set<string>();
  for (let i = 0; i < 500; i += 1) {
    const code = newCode();
    assert.match(code, new RegExp(`^[${CODE_ALPHABET}]{12}$`));
    seen.add(code);
  }
  assert.equal(seen.size, 500, "no two alike");
  // Every byte value maps to the alphabet with no bias: 256 is a multiple of 32.
  assert.equal(newCode(() => Buffer.alloc(12, 255)), CODE_ALPHABET[31].repeat(12));
  assert.equal(newCode(() => Buffer.alloc(12, 0)), CODE_ALPHABET[0].repeat(12));
});

test("a code is shown as three groups of four, and typing it is forgiving about case, spaces and dashes", () => {
  assert.equal(showCode("K7QM2XVA9BDT"), "K7QM-2XVA-9BDT");
  for (const typed of ["K7QM-2XVA-9BDT", "k7qm-2xva-9bdt", " K7QM 2XVA 9BDT ", "k7qm2xva9bdt", "K7QM–2XVA–9BDT"]) {
    assert.equal(normaliseCode(typed), "K7QM2XVA9BDT", typed);
  }
});

test("the store: made, shown, checked, used up; the code leaves the file when it is used", () => {
  const store = new SetupCodeStore(dir);
  assert.equal(store.state(), "none");
  assert.equal(store.reveal(), null);
  assert.equal(store.check("AAAA-AAAA-AAAA"), false, "nothing to be right about");
  const { code, createdAt } = store.issue(new Date("2026-11-01T10:00:00Z"));
  assert.equal(createdAt, "2026-11-01T10:00:00.000Z");
  assert.equal(store.state(), "ready");
  assert.equal(store.reveal()?.code, code);
  assert.equal(store.check(showCode(code)), true);
  assert.equal(store.check(showCode(code).toLowerCase()), true);
  assert.equal(store.check(showCode(code).replace(/.$/, code.endsWith("2") ? "3" : "2")), false);
  assert.equal(store.check(""), false);
  assert.equal(store.check(`${code}${code}`), false, "a longer string is not the code");
  assert.equal(store.check("x".repeat(100_000)), false);

  store.markUsed(new Date("2026-11-01T11:00:00Z"));
  assert.equal(store.state(), "used");
  assert.equal(store.reveal(), null);
  assert.equal(store.usedAt(), "2026-11-01T11:00:00.000Z");
  assert.equal(store.check(code), false, "a used code is no code");
  assert.equal(readFileSync(path.join(dir, "setup-code.json"), "utf8").includes(code), false, "the code is not left in the file");

  const next = store.issue();
  assert.notEqual(next.code, code, "a new code replaces the used one");
  assert.equal(store.state(), "ready");
  assert.equal(store.check(code), false);
  assert.equal(store.check(next.code), true);
  assert.deepEqual(readdirSync(dir).sort(), ["setup-code.json"], "no temp file is left behind");
});

test("the code's file is readable by its owner only, where the OS has modes", { skip: process.platform === "win32" && "Windows has no modes: the home's access list protects the file (see setup-code.ts)" }, () => {
  const store = new SetupCodeStore(dir);
  store.issue();
  assert.equal(statSync(path.join(dir, "setup-code.json")).mode & 0o777, 0o600);
  store.markUsed();
  assert.equal(statSync(path.join(dir, "setup-code.json")).mode & 0o777, 0o600);
});

test("a code file that cannot be read is 'damaged', never 'no code': nothing is checked against it and nothing is claimed", async () => {
  writeFileSync(path.join(dir, "setup-code.json"), "{ not json");
  const store = new SetupCodeStore(dir);
  assert.equal(store.state(), "damaged");
  assert.equal(store.check("AAAA-AAAA-AAAA"), false);
  const status = await call("GET", "/api/setup/status");
  assert.equal(status.body.codeIssued, false);
  const tried = await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" });
  assert.equal(tried.status, 409);
  assert.equal(tried.body.error, say.SETUP_CODE_MISSING);
  assert.equal(house.store.passwordSet(), false);
  // The person at the terminal replaces it.
  const fresh = store.issue();
  assert.equal(store.state(), "ready");
  assert.equal((await setPassword({ password: PASSWORD, code: fresh.code })).status, 201);
});

// ─── the door ───────────────────────────────────────────────────────────────

test("setup status says whether a code is needed and whether one has been made, and never the code", async () => {
  const none = await call("GET", "/api/setup/status");
  assert.deepEqual([none.body.codeNeeded, none.body.codeIssued], [true, false]);
  const { code } = house.setupCode.issue();
  const made = await call("GET", "/api/setup/status");
  assert.deepEqual([made.body.codeNeeded, made.body.codeIssued], [true, true]);
  assert.equal(made.text.includes(code), false);
  assert.equal(made.text.toUpperCase().includes(showCode(code)), false);
  assert.deepEqual(Object.keys(made.body).sort(), ["codeIssued", "codeNeeded", "minds", "passwordSet", "version"]);
  assert.equal((await setPassword({ password: PASSWORD, code })).status, 201);
  const after = await call("GET", "/api/setup/status");
  assert.deepEqual([after.body.passwordSet, after.body.codeNeeded, after.body.codeIssued], [true, false, false]);
});

test("a wrong code is refused with its own sentence and sets nothing; the right one sets the password and signs you in", async () => {
  const { code } = house.setupCode.issue();
  const wrong = await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, say.SETUP_CODE_WRONG);
  assert.equal(wrong.body.code, "wrong_setup_code");
  assert.equal(wrong.token, undefined);
  assert.equal(house.store.passwordSet(), false);
  assert.equal(house.setupCode.state(), "ready", "a wrong try does not use the code up");

  const none = await setPassword({ password: PASSWORD });
  assert.equal(none.status, 400);
  assert.equal(none.body.error, say.SETUP_CODE_REQUIRED);
  assert.equal(house.store.passwordSet(), false);

  const right = await setPassword({ password: PASSWORD, code: showCode(code).toLowerCase() });
  assert.equal(right.status, 201, right.text);
  assert.ok(right.token, "setup signs you in");
  assert.equal(house.store.passwordSet(), true);
  assert.equal(house.setupCode.state(), "used");
  assert.equal(house.progress.isOpen(), true, "the first-run guide has begun");
});

test("a code is used up with the password: it cannot be used again, and a second claim is told the password is set", async () => {
  const { code } = house.setupCode.issue();
  assert.equal((await setPassword({ password: PASSWORD, code })).status, 201);
  const again = await setPassword({ password: "some other long password", code });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, say.SETUP_ALREADY_DONE);
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200, "the first password stands");
  // Even a code made after the password is set does not open the door again.
  house.setupCode.issue();
  assert.equal((await setPassword({ password: "yet another long password", code: house.setupCode.reveal()!.code })).status, 409);
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
});

test("a house with no password and no code cannot be claimed over HTTP, and says who can fix that; a code made at the terminal fixes it", async () => {
  const blind = await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" });
  assert.equal(blind.status, 409);
  assert.equal(blind.body.error, say.SETUP_CODE_MISSING);
  assert.match(blind.body.error, /teiresias setup-code --new/);
  assert.equal(house.store.passwordSet(), false);
  // Trying costs nothing: it is not a guess at a code.
  for (let i = 0; i < 8; i += 1) assert.equal((await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" })).status, 409);
  const { code } = house.setupCode.issue();
  assert.equal((await setPassword({ password: PASSWORD, code })).status, 201);
});

test("a short password with the right code is told so and costs no more tries; the code is still good", async () => {
  const { code } = house.setupCode.issue();
  for (let i = 0; i < 8; i += 1) {
    const short = await setPassword({ password: "elevenchars", code });
    assert.equal(short.status, 400);
  }
  assert.equal(house.setupCode.state(), "ready");
  assert.equal((await setPassword({ password: PASSWORD, code })).status, 201);
});

test("wrong codes are limited per client by the sign-in limiter: five in a minute, then 429 with when to try again, and a minute later it opens", async () => {
  const { code } = house.setupCode.issue();
  for (let i = 0; i < 5; i += 1) assert.equal((await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" }, "10.0.0.7")).status, 403);
  const blocked = await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" }, "10.0.0.7");
  assert.equal(blocked.status, 429);
  assert.ok(blocked.body.retry_after_seconds >= 1);
  assert.equal(blocked.headers.get("retry-after"), String(blocked.body.retry_after_seconds));
  // Even the right code is not looked at while the client is over its tries.
  assert.equal((await setPassword({ password: PASSWORD, code }, "10.0.0.7")).status, 429);
  assert.equal(house.store.passwordSet(), false);
  // Another client is not held back by it.
  assert.equal((await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" }, "10.0.0.8")).status, 403);
  // A minute on, the first client may try again, and the right code works.
  clock.ms += 61_000;
  assert.equal((await setPassword({ password: PASSWORD, code }, "10.0.0.7")).status, 201);
});

test("the tries are shared with sign-in's limiter, and a burst of simultaneous wrong codes cannot get past it", async () => {
  house.setupCode.issue();
  const results = await Promise.all(Array.from({ length: 20 }, () => setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" }, "10.0.0.9")));
  const counts = results.reduce<Record<number, number>>((all, r) => ({ ...all, [r.status]: (all[r.status] ?? 0) + 1 }), {});
  assert.ok((counts[403] ?? 0) <= 5, JSON.stringify(counts));
  assert.ok((counts[429] ?? 0) >= 15, JSON.stringify(counts));
  assert.equal(house.store.passwordSet(), false);
});

test("the setup call still has to carry the dashboard's header, and a refusal for lack of it costs no try", async () => {
  const { code } = house.setupCode.issue();
  for (let i = 0; i < 8; i += 1) {
    const response = await fetchWith(
      new Request("http://localhost/api/setup/password", {
        method: "POST", headers: { "Content-Type": "application/json", [CLIENT_ADDRESS_HEADER]: "10.0.0.5" }, body: JSON.stringify({ password: PASSWORD, code }),
      }),
      env,
      appHandlers,
    );
    assert.equal(response.status, 403);
  }
  assert.equal((await setPassword({ password: PASSWORD, code }, "10.0.0.5")).status, 201);
});

test("a house that already has a password is as it was: no code is asked, and sign-in is unchanged", async () => {
  house.store.setPasswordIfNone(await hashPassword(PASSWORD, FAST));
  const status = await call("GET", "/api/setup/status");
  assert.deepEqual([status.body.passwordSet, status.body.codeNeeded, status.body.codeIssued], [true, false, false]);
  assert.equal((await setPassword({ password: "x".repeat(20), code: "AAAA-AAAA-AAAA" })).status, 409);
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
  assert.equal(house.progress.isOpen(), false, "no first-run guide for a house that was set up before there was one");
});

test("the code is in no response, no log line and not /health; only the file in the home holds it", async () => {
  const { code } = house.setupCode.issue();
  const grouped = showCode(code);
  const seen: string[] = [];
  seen.push((await call("GET", "/api/setup/status")).text);
  seen.push((await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" })).text);
  seen.push((await setPassword({ password: PASSWORD })).text);
  seen.push((await setPassword({ password: "short", code })).text);
  const wrongDoor = await call("GET", "/api/setup/password");
  seen.push(wrongDoor.text);
  const claimed = await setPassword({ password: PASSWORD, code });
  seen.push(claimed.text, JSON.stringify([...claimed.headers.entries()]));
  seen.push((await fetchWith(new Request("http://localhost/health"), env, appHandlers).then((r) => r.text())));
  seen.push((await call("GET", "/api/setup/status")).text);
  for (const text of seen) {
    assert.equal(text.includes(code), false, text);
    assert.equal(text.includes(grouped), false, text);
  }
  for (const line of logs) {
    assert.equal(line.includes(code), false, line);
    assert.equal(line.includes(grouped), false, line);
  }
  // And once it is used, not even the file holds it.
  assert.equal(readFileSync(path.join(dir, "setup-code.json"), "utf8").includes(code), false);
  assert.equal(readFileSync(path.join(dir, "house.json"), "utf8").includes(code), false);
});

test("a try with a code that is not text, or a body that is not an object, is a plain refusal", async () => {
  house.setupCode.issue();
  for (const body of [{ password: PASSWORD, code: 123 }, { password: PASSWORD, code: ["A"] }, { password: PASSWORD, code: "   " }]) {
    assert.equal((await setPassword(body as Record<string, unknown>)).status, 400);
  }
  const text = await fetchWith(
    new Request("http://localhost/api/setup/password", { method: "POST", headers: { "X-Teiresias": "1", [CLIENT_ADDRESS_HEADER]: "10.0.0.3" }, body: "[1]" }),
    env,
    appHandlers,
  );
  assert.equal(text.status, 400);
  assert.equal(house.store.passwordSet(), false);
});

// ─── a write that dies, and a claim that half fails ──────────────────────────

test("a temp file a dead write left behind is swept: when the house starts, when a code is made, and by the command; a fresh one is left", () => {
  const stale = (name: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, '{"code":"AAAAAAAAAAAA"}');
    const old = new Date(Date.now() - 2 * STALE_TEMP_MS);
    utimesSync(file, old, old);
    return file;
  };
  const fresh = path.join(dir, "setup-code.json.ffffff.tmp");
  writeFileSync(fresh, "{}");
  const unrelated = path.join(dir, "house.json.abc123.tmp");
  writeFileSync(unrelated, "{}");
  const a = stale("setup-code.json.aaaaaa.tmp");
  new House({ dir, scrypt: FAST });
  assert.equal(readdirSync(dir).includes("setup-code.json.aaaaaa.tmp"), false, "the house's start sweeps it");
  const b = stale("setup-code.json.bbbbbb.tmp");
  new SetupCodeStore(dir).issue();
  assert.equal(readdirSync(dir).includes("setup-code.json.bbbbbb.tmp"), false, "making a code sweeps it");
  assert.ok(readdirSync(dir).includes("setup-code.json.ffffff.tmp"), "a write that may be in progress is left");
  assert.ok(readdirSync(dir).includes("house.json.abc123.tmp"), "only the code's own temp files are touched");
  assert.equal(new SetupCodeStore(dir).sweepTemps(), 0);
  void a;
  void b;
});

test("the code's temp file is made new (exclusive) and private in one step, before anything is written into it", () => {
  const writes: Array<{ file: string; options: unknown; modeAfter: number | null }> = [];
  const store = new SetupCodeStore(dir, {
    writeFileSync: ((file: string, data: string, options: { mode: number; flag: string }) => {
      writeFileSync(file, data, options as never);
      writes.push({ file, options, modeAfter: process.platform === "win32" ? null : statSync(file).mode & 0o777 });
    }) as typeof writeFileSync,
    chmodSync: (() => {
      throw new Error("chmod must not be what makes it private");
    }) as typeof chmodSync,
    renameSync,
  });
  const previous = process.platform === "win32" ? null : process.umask(0);
  try {
    store.issue();
  } finally {
    if (previous !== null) process.umask(previous);
  }
  assert.equal(writes.length, 1);
  assert.match(path.basename(writes[0].file), /^setup-code\.json\.[0-9a-f]+\.tmp$/);
  assert.deepEqual(writes[0].options, { mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") assert.equal(writes[0].modeAfter, 0o600, "private from the moment it exists, even with no umask");
  assert.equal(store.state(), "ready");
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
});

test("claiming the house: a code that cannot be marked used is removed, and the guide still begins", async () => {
  const { code } = house.setupCode.issue();
  house.setupCode.markUsed = () => {
    throw new Error("disk full " + code);
  };
  const made = await setPassword({ password: PASSWORD, code });
  assert.equal(made.status, 201, "a password that is set is not failed over this");
  assert.equal(house.store.passwordSet(), true);
  assert.equal(house.progress.isOpen(), true, "the guide began");
  assert.equal(readdirSync(dir).includes("setup-code.json"), false, "the code is not left on disk");
  assert.ok(logs.some((l) => /could not be marked used/.test(l)));
  for (const line of logs) assert.equal(line.includes(code), false, "no log line carries the code");
});

test("claiming the house: a guide that cannot begin does not stop the code being used up", async () => {
  const { code } = house.setupCode.issue();
  house.progress.start = () => {
    throw new Error("disk full");
  };
  const made = await setPassword({ password: PASSWORD, code });
  assert.equal(made.status, 201);
  assert.equal(house.setupCode.state(), "used");
  assert.equal(readFileSync(path.join(dir, "setup-code.json"), "utf8").includes(code), false);
  assert.ok(logs.some((l) => /guide could not be started/.test(l)));
});

test("claiming the house: if the code file can be neither marked nor removed, that is said loudly, without the code", async () => {
  const { code } = house.setupCode.issue();
  house.setupCode.markUsed = () => {
    throw new Error("nope");
  };
  house.setupCode.discard = () => {
    throw new Error("nope");
  };
  const made = await setPassword({ password: PASSWORD, code });
  assert.equal(made.status, 201);
  assert.ok(logs.some((l) => /COULD NOT BE REMOVED/.test(l)), logs.join("|"));
  assert.equal(house.progress.isOpen(), true);
  for (const line of logs) assert.equal(line.includes(code), false);
});

// ─── the commands ───────────────────────────────────────────────────────────

function homeAt(root: string, options: { password?: boolean } = {}): string {
  const home = path.join(root, "home");
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), {
    format: STATE_FORMAT, createdAt: "2026-11-01T00:00:00.000Z", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: "SILAS", pgVersion: null,
  });
  if (options.password) new HouseStore(home, FAST).setPasswordIfNone({ algorithm: "scrypt", ...FAST, salt: "AA==", hash: "AA==", setAt: "2026-11-01T00:00:00.000Z" });
  return home;
}

async function run(argv: string[], home: string | null, extraEnv: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { ...(home === null ? {} : { TEIRESIAS_HOME: home }), ...extraEnv },
    scriptPath: path.resolve("src/cli/bin.ts"),
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("setup-code shows the code, --new replaces it, and the dashboard's address is beside it", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const home = homeAt(root);
    const none = await run(["setup-code"], home);
    assert.equal(none.code, 1);
    assert.match(none.err, /setup-code --new/);

    const made = await run(["setup-code", "--new"], home);
    assert.equal(made.code, 0, made.err);
    const first = made.out.match(/^  Code +([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})$/m)?.[1];
    assert.ok(first, made.out);
    assert.match(made.out, /http:\/\/127\.0\.0\.1:8797\//);
    assert.equal(new SetupCodeStore(home).check(first), true);

    const shown = await run(["setup-code"], home);
    assert.equal(shown.code, 0);
    assert.match(shown.out, new RegExp(`^  Code +${first}$`, "m"));

    const replaced = await run(["setup-code", "--new"], home);
    const second = replaced.out.match(/^  Code +([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})$/m)?.[1];
    assert.ok(second && second !== first);
    assert.equal(new SetupCodeStore(home).check(first), false, "the earlier code no longer works");
    assert.equal(new SetupCodeStore(home).check(second), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup-code refuses once a password exists, and --new is a refusal, not a way round it", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const home = homeAt(root, { password: true });
    const fresh = await run(["setup-code", "--new"], home);
    assert.equal(fresh.code, 1);
    assert.match(fresh.err, /already set/);
    assert.equal(new SetupCodeStore(home).state(), "none", "no code was made");
    const plain = await run(["setup-code"], home);
    assert.equal(plain.code, 0);
    assert.match(plain.out, /nothing to show/);
    const notThere = await run(["setup-code"], path.join(root, "nowhere"));
    assert.equal(notThere.code, 1);
    assert.match(notThere.err, /not set up/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("status shows the code while the house has no password, says when it was used, and says nothing of it for an old house", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const home = homeAt(root);
    const before = await run(["status"], home);
    assert.equal(before.code, 3, "not running");
    assert.match(before.out, /no setup code/);
    assert.match(before.out, /setup-code --new/);

    const { code } = new SetupCodeStore(home).issue();
    const ready = await run(["status"], home);
    assert.equal(ready.code, 3);
    assert.match(ready.out, new RegExp(`^  Code +${showCode(code)}$`, "m"));

    // The password is set the way the dashboard sets it: the code is used up, and status says when.
    const store = new HouseStore(home, FAST);
    store.setPasswordIfNone(await hashPassword(PASSWORD, FAST));
    new SetupCodeStore(home).markUsed(new Date("2026-11-01T11:00:00Z"));
    const used = await run(["status"], home);
    assert.match(used.out, /^  Setup +done; the setup code was used on 2026-11-01/m);
    assert.equal(used.out.includes(showCode(code)), false);

    const old = homeAt(path.join(root, "old"), { password: true });
    const quiet = await run(["status"], old);
    assert.equal(quiet.out.includes("Setup code"), false);
    assert.equal(quiet.out.includes("setup code"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a damaged house file does not make status fail: it says so, and carries on", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const home = homeAt(root);
    writeFileSync(path.join(home, "house.json"), "{ not json");
    const status = await run(["status"], home);
    assert.equal(status.code, 3, status.err);
    assert.match(status.out, /house.json/);
    const shown = await run(["setup-code"], home);
    assert.equal(shown.code, 1, "no code is shown or made for a house whose state is not known");
    assert.match(shown.err, /house.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup-code works wherever the server looks: LOCAL_MIND_DATA_DIR for a server started without init, and --home for an installed home", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    // A house that was never made by the installer: just a folder the server is given.
    const folder = path.join(root, "server-data");
    mkdirSync(folder);
    const made = await run(["setup-code", "--new"], null, { LOCAL_MIND_DATA_DIR: folder });
    assert.equal(made.code, 0, made.err);
    const code = made.out.match(/^  Code +([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})$/m)?.[1];
    assert.ok(code);
    assert.match(made.out, /^  House +\S/m);
    assert.equal(made.out.includes("127.0.0.1"), false, "an address it cannot know is not made up");
    assert.match(made.out, /the dashboard of the server that uses this folder/);
    // It is the code the server checks: a House on that folder accepts it, over the real door.
    const served = new House({ dir: folder, scrypt: FAST });
    const door = await fetchWith(
      new Request("http://localhost/api/setup/password", { method: "POST", headers: { "Content-Type": "application/json", "X-Teiresias": "1", [CLIENT_ADDRESS_HEADER]: "10.0.0.2" }, body: JSON.stringify({ password: PASSWORD, code }) }),
      { MIND_API_KEY: MIND_KEY, ADMIN_KEY, HOUSE: served } as unknown as Env,
      appHandlers,
    );
    assert.equal(door.status, 201);
    const after = await run(["setup-code"], null, { LOCAL_MIND_DATA_DIR: folder });
    assert.equal(after.code, 0);
    assert.match(after.out, /nothing to show/);
    assert.equal((await run(["setup-code", "--new"], null, { LOCAL_MIND_DATA_DIR: folder })).code, 1, "fails closed once there is a password");

    // A folder that is not there is said, not made.
    const missing = await run(["setup-code", "--new"], null, { LOCAL_MIND_DATA_DIR: path.join(root, "nowhere") });
    assert.equal(missing.code, 1);
    assert.match(missing.err, /LOCAL_MIND_DATA_DIR/);
    assert.equal(readdirSync(root).includes("nowhere"), false);

    // --home and TEIRESIAS_HOME name an installed home, and win over LOCAL_MIND_DATA_DIR.
    const home = homeAt(root);
    const viaFlag = await run(["setup-code", "--new", "--home", home], null, { LOCAL_MIND_DATA_DIR: folder });
    assert.equal(viaFlag.code, 0, viaFlag.err);
    assert.match(viaFlag.out, /http:\/\/127\.0\.0\.1:8797\//);
    assert.equal(/^  House /m.test(viaFlag.out), false);
    assert.equal(new SetupCodeStore(home).state(), "ready");
    const notInstalled = await run(["setup-code", "--new", "--home", path.join(root, "empty")], null, { LOCAL_MIND_DATA_DIR: folder });
    assert.equal(notInstalled.code, 1, "a home that is not set up is not guessed at");
    assert.match(notInstalled.err, /not set up/);
    assert.match(notInstalled.err, /LOCAL_MIND_DATA_DIR/, "and says what to do for a server started another way");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the 409 for a house with no code says what to run, wherever the server is: setup-code --new, with LOCAL_MIND_DATA_DIR or --home", async () => {
  const blind = await setPassword({ password: PASSWORD, code: "AAAA-AAAA-AAAA" });
  assert.equal(blind.status, 409);
  assert.match(blind.body.error, /teiresias setup-code --new/);
  assert.match(blind.body.error, /LOCAL_MIND_DATA_DIR/);
  assert.match(blind.body.error, /--home/);
  assert.equal(house.store.passwordSet(), false, "and nothing is claimed");
});

test("setup-code says the true thing about a house with a password: it was used (and when), or it never had a code", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const never = homeAt(root, { password: true });
    const a = await run(["setup-code"], never);
    assert.equal(a.code, 0);
    assert.match(a.out, /never had a setup code/);
    assert.equal(/was used/.test(a.out), false, "it does not say a code was used that never existed");

    const home = homeAt(path.join(root, "second"));
    new SetupCodeStore(home).issue();
    new HouseStore(home, FAST).setPasswordIfNone({ algorithm: "scrypt", ...FAST, salt: "AA==", hash: "AA==", setAt: "2026-11-01T00:00:00.000Z" });
    new SetupCodeStore(home).markUsed(new Date("2026-11-01T11:00:00Z"));
    const b = await run(["setup-code"], home);
    assert.match(b.out, /The setup code was used on 2026-11-01/);

    const damaged = homeAt(path.join(root, "third"), { password: true });
    writeFileSync(path.join(damaged, "setup-code.json"), "{ not json");
    const c = await run(["setup-code"], damaged);
    assert.equal(c.code, 0);
    assert.match(c.out, /cannot be read/);
    assert.equal(/was used/.test(c.out), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup-code sweeps a dead write's temp file", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-cli-"));
  try {
    const home = homeAt(root);
    const file = path.join(home, "setup-code.json.abcdef.tmp");
    writeFileSync(file, '{"code":"AAAAAAAAAAAA"}');
    const old = new Date(Date.now() - 2 * STALE_TEMP_MS);
    utimesSync(file, old, old);
    await run(["setup-code", "--new"], home);
    assert.equal(readdirSync(home).some((n) => n.endsWith(".tmp")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("what the commands print about the code is plain text: no colour, no control characters, the code on a row of its own", () => {
  const where = { local: "http://127.0.0.1:8797/", hosts: ["mind.example.ts.net"] };
  const ready = { passwordSet: false, state: "ready", code: "K7QM2XVA9BDT", usedAt: null } as const;
  const status = { home: "/h", running: null, database: null, tick: null, noAnswer: false, houseFileProblem: null, where };
  const all = [
    ...codeSay.initReady(PLAIN, { code: "K7QM2XVA9BDT", passwordSet: false, where }), ...codeSay.codeShown(PLAIN, "K7QM2XVA9BDT", where), ...codeSay.codeMade(PLAIN, "K7QM2XVA9BDT", where),
    ...codeSay.statusLines(PLAIN, { ...status, setup: ready }),
    ...codeSay.statusLines(PLAIN, { ...status, setup: { passwordSet: true, state: "used", code: null, usedAt: "2026-11-01T11:00:00.000Z" } }),
    codeSay.NO_CODE_NEEDED_AFTER_INIT,
    ...codeSay.codeShown(PLAIN, "K7QM2XVA9BDT", { local: null, folder: "/srv/mind" }), codeSay.CODE_NEVER_HAD_ONE, codeSay.CODE_FILE_UNREADABLE_BUT_SET, codeSay.CODE_NO_FOLDER("/x"),
    codeSay.CODE_NONE, codeSay.CODE_USED(null), codeSay.CODE_REFUSED_PASSWORD_SET, codeSay.CODE_DAMAGED, codeSay.CODE_NOT_SET_UP,
  ];
  for (const line of all) assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f]/.test(line), false, JSON.stringify(line));
  assert.ok(codeSay.codeShown(PLAIN, "K7QM2XVA9BDT", where).includes("  Code      K7QM-2XVA-9BDT"));
  assert.ok(codeSay.codeShown(PLAIN, "K7QM2XVA9BDT", where).some((l) => l.includes("mind.example.ts.net")));
  assert.deepEqual(codeSay.setupRows({ passwordSet: true, state: "none", code: null, usedAt: null }, where), []);
});

test("the setup code is not in a backup: the files a backup takes from a home are the allowlist's, and a manifest that names the code file is refused", () => {
  const root = mkdtempSync(path.join(tmpdir(), "setup-code-backup-"));
  try {
    const home = path.join(root, "home");
    mkdirSync(path.join(home, "images", "silas"), { recursive: true });
    for (const name of ["house.json", "minds.json", "audit.log", "setup-code.json", "setup.json", "install.json", "instance.lock", "heartbeat"]) writeFileSync(path.join(home, name), "x");
    writeFileSync(path.join(home, "setup-code.json.0a1b2c.tmp"), "x");
    writeFileSync(path.join(home, "images", "silas", "a.png"), "x");
    const taken = houseFiles(home).map(([, inBackup]) => inBackup).sort();
    assert.deepEqual(taken, ["data/audit.log", "data/house.json", "data/images/silas/a.png", "data/minds.json"]);
    for (const name of taken) assert.equal(isAllowedBackupPath(name, "file"), true, name);
    for (const name of ["data/setup-code.json", "data/setup.json", "data/install.json", "setup-code.json", "data/setup-code.json.0a1b2c.tmp", "config/setup-code.json"]) {
      assert.equal(isAllowedBackupPath(name, "file"), false, name);
    }
    // A backup that has the code file in it anyway (hand-made, or from a program that did) is not accepted by a restore.
    const { dir, manifest } = makeFakeBackup([root]);
    writeFileSync(path.join(dir, "data", "setup-code.json"), "{}");
    manifest.files.push({ path: "data/setup-code.json", bytes: 2, sha256: sha256Text("{}") });
    writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
    assert.throws(() => readManifest(dir), /setup-code\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
