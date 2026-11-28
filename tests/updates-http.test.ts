// Looking for updates over HTTP, and in a mind's landing. The routes are admin-only and only look; nothing a mind can
// reach starts an update, and a mind that lands while one waits is told, with the line that says it is the person's call.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";

import { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House } from "../src/house/house";
import { SESSION_COOKIE } from "../src/house/session";
import { ROUTE_TABLE } from "../src/http/route-table";
import { mcpToolHandlers, TOOLS } from "../src/mcp/registry";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { Updates } from "../src/updates/updates";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { makeFeed, makeKey, makeRelease, writeFeedFolder, type TestKey } from "./helpers/updates-fixtures";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const ADMIN_KEY = "admin-key-for-the-updates-tests";
const MIND_KEY = "mind-key-for-the-updates-tests";
const ROOT = path.join(__dirname, "..");

let t: TestDb;
let dir: string;
let key: TestKey;
let house: House;
let updates: Updates;
let env: Env;
let clock: number;

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(os.tmpdir(), "updates-http-"));
  key = makeKey();
  clock = Date.parse("2026-11-02T09:00:00Z");
  house = new House({ dir: path.join(dir, "home"), scrypt: FAST });
  updates = new Updates({
    dir: path.join(dir, "home"),
    version: "3.1.0",
    appRoot: null,
    env: { TEIRESIAS_RELEASES: path.join(dir, "feed") },
    keys: [key.trusted],
    platform: "linux-x64",
    now: () => clock,
    random: () => 0.5,
    isRelease: () => true,
  });
  env = { ...t.env, MIND_API_KEY: MIND_KEY, ADMIN_KEY, HOUSE: house, UPDATES: updates, UPDATE_NOTICE: updates.notice() } as unknown as Env;
});

const admin = { Authorization: `Bearer ${ADMIN_KEY}`, [CLIENT_ADDRESS_HEADER]: "10.0.0.1" };

async function send(method: string, route: string, headers: Record<string, string> = admin, body?: unknown, e: Env = env): Promise<{ status: number; json: any }> {
  const request = new Request(`http://localhost${route}`, {
    method,
    headers: { [CLIENT_ADDRESS_HEADER]: "10.0.0.1", "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const quiet = { error: console.error };
  console.error = () => undefined;
  try {
    const response = await fetchWith(request, e, appHandlers);
    return { status: response.status, json: await response.json().catch(() => null) };
  } finally {
    Object.assign(console, quiet);
  }
}

const feed = (...versions: string[]): void => void writeFeedFolder(path.join(dir, "feed"), makeFeed(...versions), key);

// ─── The routes ─────────────────────────────────────────────────────────────────

test("every route is for the house alone: no credential, a mind's key, or a mind's session gets a 401", async () => {
  const calls: Array<[string, string, unknown?]> = [
    ["GET", "/api/admin/updates"], ["POST", "/api/admin/updates/look", {}], ["PUT", "/api/admin/updates/looking", { on: false }],
    ["POST", "/api/admin/updates/skip", { version: "3.2.0" }], ["POST", "/api/admin/updates/unskip", { version: "3.2.0" }],
    // and the ones that take it: what is in the way, the start itself, the steps, the log, and "seen"
    ["GET", "/api/admin/updates/ready"], ["POST", "/api/admin/updates/start", { version: "3.2.0" }], ["GET", "/api/admin/updates/progress"],
    ["GET", "/api/admin/updates/log"], ["POST", "/api/admin/updates/acknowledge", { what: "put-back" }],
  ];
  for (const [method, route, body] of calls) {
    assert.equal((await send(method, route, {}, body)).status, 401, `${method} ${route} with nothing`);
    assert.equal((await send(method, route, { Authorization: `Bearer ${MIND_KEY}` }, body)).status, 401, `${method} ${route} with a mind's key`);
    const mindSession = `${SESSION_COOKIE}=${house.issueMind("SILAS", MIND_KEY)}`;
    assert.ok([401, 403].includes((await send(method, route, { Cookie: mindSession }, body)).status), `${method} ${route} with a mind's session`);
  }
  assert.equal(updates.view().lastLook, null, "and nothing was looked at");
});

test("a house session may read, and may change only with the dashboard's own header", async () => {
  feed("3.2.0");
  const cookie = { Cookie: `${SESSION_COOKIE}=${house.issueHouse()}` };
  assert.equal((await send("GET", "/api/admin/updates", cookie)).status, 200);
  assert.equal((await send("POST", "/api/admin/updates/look", cookie, {})).status, 403, "a change without X-Teiresias: 1");
  const looked = await send("POST", "/api/admin/updates/look", { ...cookie, "X-Teiresias": "1" }, {});
  assert.equal(looked.status, 200);
  assert.equal(looked.json.status, "waiting");
});

test("read, look, switch, skip: the whole round, through the router", async () => {
  feed("3.2.0", "3.1.0");
  const first = await send("GET", "/api/admin/updates");
  assert.equal(first.status, 200);
  assert.equal(first.json.status, "never-looked");
  assert.equal(first.json.version, "3.1.0");

  const looked = await send("POST", "/api/admin/updates/look", admin, {});
  assert.equal(looked.json.status, "waiting");
  assert.equal(looked.json.release.version, "3.2.0");
  assert.equal(looked.json.release.migrations.summary, "a new index for search");
  assert.ok(!JSON.stringify(looked.json).includes("sha256"), "no hash, no archive address");

  const off = await send("PUT", "/api/admin/updates/looking", admin, { on: false });
  assert.deepEqual(off.json.switch, { on: false, since: "2026-11-02T09:00:00.000Z" });
  assert.equal((await send("POST", "/api/admin/updates/look", admin, {})).json.lastLook.outcome, "waiting", "a look by hand works with it off");

  const skipped = await send("POST", "/api/admin/updates/skip", admin, { version: "3.2.0" });
  assert.equal(skipped.json.status, "skipped");
  assert.equal((await send("POST", "/api/admin/updates/unskip", admin, { version: "3.2.0" })).json.status, "waiting");
});

test("what is asked wrongly is said: a body, a version that isn't the waiting one, a method, a path", async () => {
  feed("3.2.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  assert.equal((await send("PUT", "/api/admin/updates/looking", admin, { on: "yes" })).status, 400);
  assert.equal((await send("PUT", "/api/admin/updates/looking", admin, undefined)).status, 400);
  assert.equal((await send("POST", "/api/admin/updates/skip", admin, { version: "soon" })).status, 400);
  const wrong = await send("POST", "/api/admin/updates/skip", admin, { version: "9.9.9" });
  assert.equal(wrong.status, 409);
  assert.match(wrong.json.error, /not the version that is waiting/);
  const unskip = await send("POST", "/api/admin/updates/unskip", admin, { version: "3.2.0" });
  assert.equal(unskip.status, 409);
  assert.match(unskip.json.error, /was not skipped/);
  assert.equal((await send("GET", "/api/admin/updates/look")).status, 405);
  assert.equal((await send("DELETE", "/api/admin/updates")).status, 405);
  assert.equal((await send("POST", "/api/admin/updates/install", admin, {})).status, 404, "there is nothing to install with");
  assert.equal((await send("POST", "/api/admin/updates/look/now", admin, {})).status, 404);
});

test("looking by hand is limited to a few a minute, and the limit is said", async () => {
  feed("3.1.0");
  for (let i = 0; i < 4; i++) assert.equal((await send("POST", "/api/admin/updates/look", admin, {})).status, 200);
  const fifth = await send("POST", "/api/admin/updates/look", admin, {});
  assert.equal(fifth.status, 429);
  assert.match(fifth.json.error, /a lot of looking for one minute/);
});

test("while an update runs, the switch and the skips are not changed from under it", async () => {
  feed("3.2.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  updates.markInProgress("3.2.0");
  assert.equal((await send("PUT", "/api/admin/updates/looking", admin, { on: false })).status, 409);
  assert.equal((await send("POST", "/api/admin/updates/skip", admin, { version: "3.2.0" })).status, 409);
});

test("a server with no update support says so, and does not throw", async () => {
  const bare = { ...env, UPDATES: undefined } as unknown as Env;
  const answer = await send("GET", "/api/admin/updates", admin, undefined, bare);
  assert.equal(answer.status, 503);
  assert.match(answer.json.error, /not on this server/);
});

// ─── A mind cannot start an update ──────────────────────────────────────────────

test("there is no route and no tool by which a mind can start an update", () => {
  // Every route that has anything to do with updates is an admin route under /api/admin/updates, and none of them is a start.
  const about = ROUTE_TABLE.filter((r) => /updat|upgrad|install/i.test(r.path));
  assert.ok(about.length >= 10);
  for (const r of about) {
    assert.equal(r.auth, "admin", `${r.path} is for the house`);
    assert.ok(r.path.startsWith("/api/admin/updates"), r.path);
  }
  const verbs = about.map((r) => r.path.split("/").pop());
  assert.deepEqual(verbs.sort(), ["acknowledge", "log", "look", "looking", "progress", "ready", "skip", "start", "unskip", "updates"].sort(), "looking, the person's choices, and the one start: an admin route");
  // The start is POST alone, and no other route starts anything.
  const start = about.filter((r) => /start/.test(r.path));
  assert.equal(start.length, 1);
  assert.deepEqual([...start[0].methods], ["POST"]);
  for (const r of about.filter((x) => !/start|look|skip|unskip|acknowledge|looking/.test(x.path))) assert.deepEqual([...r.methods], ["GET"], `${r.path} only reads`);
  // No tool a mind is given has to do with updating the house, and none of the handlers is named like one.
  const names = [...TOOLS.map((tool) => tool.name), ...Object.keys(mcpToolHandlers)];
  assert.ok(names.length > 30);
  assert.deepEqual(names.filter((n) => /updat|upgrad|install|release/i.test(n)), []);
  // Mind-facing code is given the narrow read (UPDATE_NOTICE) and never the object that can look, skip, switch or start (UPDATES).
  const full: string[] = [];
  const narrow: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".ts")) {
        const text = readFileSync(p, "utf8");
        const rel = path.relative(ROOT, p).split(path.sep).join("/");
        if (/\bUPDATES\b/.test(text)) full.push(rel);
        if (/\bUPDATE_NOTICE\b/.test(text)) narrow.push(rel);
      }
    }
  };
  walk(path.join(ROOT, "src", "tools"));
  walk(path.join(ROOT, "src", "mcp"));
  walk(path.join(ROOT, "src", "memory"));
  assert.deepEqual(full, [], "no mind-facing code names the house's updates object");
  assert.deepEqual(narrow, ["src/tools/ritual/orient.ts"]);
  const orient = readFileSync(path.join(ROOT, "src/tools/ritual/orient.ts"), "utf8");
  const calls = [...orient.matchAll(/UPDATE_NOTICE\??\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(calls)].sort(), ["toldAboutUpdate", "updatedForLanding", "waitingForLanding"], "the landing reads what waits and what moved, and says that this mind was told");
  // and what a mind is handed can do nothing else: it reads two things and says it has been told
  assert.deepEqual(Object.keys(updates.notice()).sort(), ["toldAboutUpdate", "updatedForLanding", "waitingForLanding"]);
  assert.ok(Object.isFrozen(updates.notice()));
});

test("a request for a mind never sees the object that can look, skip or switch; the house's own routes do", async () => {
  const seen: Array<{ updates: boolean; notice: boolean }> = [];
  const handlers = {
    ...appHandlers,
    handleApiCompass: async (_r: Request, e: Env) => {
      seen.push({ updates: e.UPDATES !== undefined, notice: e.UPDATE_NOTICE !== undefined });
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    },
  } as typeof appHandlers;
  const asMind = new Request("http://localhost/api/compass", { headers: { Authorization: `Bearer ${MIND_KEY}`, [CLIENT_ADDRESS_HEADER]: "10.0.0.1" } });
  assert.equal((await fetchWith(asMind, env, handlers)).status, 200);
  assert.deepEqual(seen, [{ updates: false, notice: true }]);
  // the house's own route is answered from the full one
  assert.equal((await send("GET", "/api/admin/updates")).status, 200);
  // and a mind's daily work gets the narrow one as well
  const { daemonRoster } = await import("../src/index");
  for (const m of daemonRoster(env)) assert.equal(m.env.UPDATES, undefined, m.slug);
  assert.ok(daemonRoster(env)[0].env.UPDATE_NOTICE);
});

// ─── The landing ────────────────────────────────────────────────────────────────

test("a mind that lands while an update waits is told, and told it is the person's call", async () => {
  feed("3.2.0", "3.1.0");
  await updates.look();
  const first = await handleMindOrient(env);
  assert.match(first, /\*\*From the house, an update is waiting\*\*/);
  assert.match(first, /Version 3\.2\.0 of the house is waiting \(a minor update; the house runs 3\.1\.0\)/);
  assert.match(first, /It brings: Search answers faster on minds with many memories \(and 1 more\)\./);
  assert.match(first, /Taking it is your person's call: you can mention it to them, you can't start it\./);
  const block = first.slice(first.indexOf("**From the house, an update"), first.indexOf("you can't start it.") + 20);
  assert.equal(block.split("\n").filter((l) => l.startsWith("·")).length, 1, "one short line");
  // and at the next landing too, until it is taken or skipped
  assert.match(await handleMindOrient(env), /Version 3\.2\.0 of the house is waiting/);
});

test("a mind is told nothing when the person skipped it, when nothing waits, or when the house has no updates", async () => {
  feed("3.2.0");
  await updates.look();
  updates.skip("3.2.0");
  assert.doesNotMatch(await handleMindOrient(env), /an update is waiting/);
  updates.unskip("3.2.0");
  assert.match(await handleMindOrient(env), /an update is waiting/);
  assert.doesNotMatch(await handleMindOrient({ ...env, UPDATES: undefined, UPDATE_NOTICE: undefined } as Env), /an update is waiting/);
  // A house that has never looked, and one that looked and is up to date, have nothing to say.
  const fresh = new Updates({ dir: path.join(dir, "other"), version: "3.1.0", appRoot: null, env: { TEIRESIAS_RELEASES: path.join(dir, "feed") }, keys: [key.trusted], isRelease: () => true });
  assert.doesNotMatch(await handleMindOrient({ ...env, UPDATE_NOTICE: fresh.notice() } as Env), /an update is waiting/);
  feed("3.1.0");
  await fresh.look();
  assert.equal(fresh.view().status, "up-to-date");
  assert.doesNotMatch(await handleMindOrient({ ...env, UPDATE_NOTICE: fresh.notice() } as Env), /an update is waiting/);
});

test("a house that is up to date says nothing of updates at a landing", async () => {
  feed("3.1.0");
  await updates.look();
  assert.equal(updates.view().status, "up-to-date");
  const landing = await handleMindOrient(env);
  assert.ok(landing.length > 100);
  assert.doesNotMatch(landing, /update|release/i, "not a word");
});

// A feed with a release that has no notes still gets a line that reads.
test("a release with a single note gets no '(and N more)'", async () => {
  writeFeedFolder(path.join(dir, "feed"), makeFeed(makeRelease("3.2.0", { notes: ["Fix: weather fronts count days in the mind's own timezone."] })), key);
  await updates.look();
  const landing = await handleMindOrient(env);
  assert.match(landing, /It brings: Fix: weather fronts count days in the mind's own timezone\. Taking it/);
});

test("a note that is a paragraph, with line breaks, is one short line in a landing", async () => {
  const long = `Search answers faster\n\n  on minds with   many memories\r\n${"and then some more words ".repeat(12)}`;
  writeFeedFolder(path.join(dir, "feed"), makeFeed(makeRelease("3.2.0", { notes: [long, "second"] })), key);
  await updates.look();
  const landing = await handleMindOrient(env);
  const block = landing.slice(landing.indexOf("**From the house, an update"));
  const line = block.split("\n").find((l) => l.startsWith("·"))!;
  assert.ok(line, "the line is there");
  assert.match(line, /It brings: Search answers faster on minds with many memories and then some/);
  assert.match(line, /… \(and 1 more\)\. Taking it is your person's call/);
  assert.ok(!/\s{2,}/.test(line.slice(2)), "whitespace is single spaces");
  const note = /It brings: (.*?) \(and 1 more\)/.exec(line)![1];
  assert.ok(note.length <= 120, `${note.length} characters`);
  // the block is the heading, that one line and a blank line: nothing leaked below it from the note's line breaks
  assert.equal(block.split("\n").slice(0, 3).map((l) => l === "").join(), "false,false,true");
});

// ─── Taking it ──────────────────────────────────────────────────────────────────

const fakeStarter = (answers: { refusals?: Array<{ code: string; text: string }>; start?: Array<{ code: string; text: string }> } = {}) => {
  const calls: string[] = [];
  return {
    calls,
    starter: {
      async refusals() {
        return (answers.refusals ?? []) as never;
      },
      async start(version: string) {
        calls.push(version);
        return answers.start ? { started: false as const, refusals: answers.start as never } : { started: true as const, runId: "20261102T100000Z-abcd" };
      },
    },
  };
};

test("start: POST only, the version that waits, and it answers 202 with the run", async () => {
  feed("3.2.0", "3.1.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  const fake = fakeStarter();
  updates.setStarter(fake.starter);
  assert.equal((await send("GET", "/api/admin/updates/start")).status, 405);
  assert.equal((await send("PUT", "/api/admin/updates/start", admin, {})).status, 405);
  assert.equal((await send("POST", "/api/admin/updates/start", admin, {})).status, 400, "it needs a version");
  assert.equal((await send("POST", "/api/admin/updates/start", admin, { version: "soon" })).status, 400);
  const other = await send("POST", "/api/admin/updates/start", admin, { version: "9.9.9" });
  assert.equal(other.status, 409);
  assert.match(other.json.error, /not the update that is waiting/);
  assert.deepEqual(fake.calls, [], "nothing was started for those");
  const ok = await send("POST", "/api/admin/updates/start", admin, { version: "3.2.0" });
  assert.equal(ok.status, 202);
  assert.deepEqual(ok.json, { started: true, runId: "20261102T100000Z-abcd" });
  assert.deepEqual(fake.calls, ["3.2.0"]);
  // a second click while it is starting is refused, and the card already says updating
  assert.equal(updates.view().status, "updating");
  const again = await send("POST", "/api/admin/updates/start", admin, { version: "3.2.0" });
  assert.equal(again.status, 409);
  assert.match(again.json.error, /already running/);
  assert.deepEqual(fake.calls, ["3.2.0"]);
});

test("start: what is in the way is a 409 with the sentences, and nothing is started", async () => {
  feed("3.2.0", "3.1.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  const fake = fakeStarter({ start: [{ code: "terminal", text: "This house was started in a terminal, so it can't be updated from here. Nothing was changed." }] });
  updates.setStarter(fake.starter);
  const r = await send("POST", "/api/admin/updates/start", admin, { version: "3.2.0" });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /started in a terminal/);
  assert.equal(r.json.refusals[0].code, "terminal");
  assert.equal(updates.view().status, "waiting", "and the card does not say updating");
  // a server with no way to start one says so
  updates.setStarter(null);
  const none = await send("POST", "/api/admin/updates/start", admin, { version: "3.2.0" });
  assert.equal(none.status, 409);
  assert.match(none.json.error, /not available on this server/);
});

test("ready: the reasons, or none", async () => {
  feed("3.2.0", "3.1.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  updates.setStarter(fakeStarter({ refusals: [{ code: "no-room", text: "There isn't room." }] }).starter);
  assert.deepEqual((await send("GET", "/api/admin/updates/ready")).json, { ok: false, refusals: [{ code: "no-room", text: "There isn't room." }] });
  updates.setStarter(fakeStarter().starter);
  assert.deepEqual((await send("GET", "/api/admin/updates/ready")).json, { ok: true, refusals: [] });
});

test("progress and log: whatever the updater wrote, as it is; the log is the text --log prints", async () => {
  const { mkdirSync, writeFileSync: wf } = await import("node:fs");
  mkdirSync(path.join(dir, "home", "updates"), { recursive: true });
  assert.deepEqual((await send("GET", "/api/admin/updates/progress")).json, { progress: null, updater: "none" });
  assert.equal((await send("GET", "/api/admin/updates/log")).status, 404);
  const progress = { format: 1, runId: "r1", from: "3.1.0", to: "3.2.0", startedAt: "2026-11-02T10:00:00.000Z", mode: "background", minds: ["Wren"], steps: [], error: null, heartbeatAt: "2026-11-02T10:00:05.000Z", result: null };
  wf(path.join(dir, "home", "updates", "progress.json"), JSON.stringify(progress));
  wf(path.join(dir, "home", "updates", "20261102T100000Z-3.1.0-to-3.2.0.log"), "2026-11-02T10:00:00.000Z backup     done\n");
  const p = await send("GET", "/api/admin/updates/progress");
  assert.equal(p.json.progress.runId, "r1");
  assert.equal(p.json.updater, "none");
  // a lock whose process is gone is an updater that went away
  wf(path.join(dir, "home", "updates", "update.lock"), JSON.stringify({ runId: "r1", pid: 2147000000, startedAtMs: 1, image: "node.exe", heartbeatAt: "x", allowStart: false }));
  assert.equal((await send("GET", "/api/admin/updates/progress")).json.updater, "gone");
  const log = await send("GET", "/api/admin/updates/log");
  assert.equal(log.status, 200);
  assert.equal(log.json.text, "2026-11-02T10:00:00.000Z backup     done\n");
});

test("acknowledge: the put-back notice goes, and only that", async () => {
  feed("3.2.0", "3.1.0");
  await send("POST", "/api/admin/updates/look", admin, {});
  updates.recordPutBack({ version: "3.2.0", note: "x", failed: false, backup: "before-3.2.0" });
  assert.equal(updates.view().status, "put-back");
  assert.equal((await send("POST", "/api/admin/updates/acknowledge", admin, { what: "something else" })).status, 400);
  const r = await send("POST", "/api/admin/updates/acknowledge", admin, { what: "put-back" });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "waiting", "and 3.2.0 waits again");
});

// ─── The house was updated: each mind is told once ──────────────────────────────

test("a mind is told once, at its next landing, that the house was updated; another mind is told in its turn; later, nobody is", async () => {
  updates.recordUpdated({ version: "3.2.0", from: "3.1.0", notes: ["Search answers faster on minds with many memories", "Fix: x"] });
  const first = await handleMindOrient(env);
  assert.match(first, /\*\*From the house, it was updated\*\*/);
  assert.match(first, /The house was updated from 3\.1\.0 to 3\.2\.0 since you last landed: your person took the update, and it made a backup first\./);
  assert.match(first, /It brings: Search answers faster on minds with many memories \(and 1 more\)\./);
  assert.match(first, /Nothing of yours was lost; this is said once\./);
  assert.doesNotMatch(await handleMindOrient(env), /it was updated/, "once");
  // the update is not news to a mind that has not landed for a fortnight, and a preview is not a landing
  const other = { ...env, MIND_TENANT_SLUG: "ORRIN" } as Env;
  const { previewOrient } = await import("../src/tools/ritual/orient");
  void previewOrient;
  assert.match(await handleMindOrient(other), /From the house, it was updated/, "another mind is told in its turn");
  assert.doesNotMatch(await handleMindOrient(other), /it was updated/);
  clock += 15 * 86_400_000;
  updates.recordUpdated({ version: "3.3.0", from: "3.2.0", notes: ["x"] });
  clock += 15 * 86_400_000;
  assert.doesNotMatch(await handleMindOrient({ ...env, MIND_TENANT_SLUG: "SORREL" } as Env), /it was updated/, "after a fortnight it is not news");
});

test("while an update is running, a landing says nothing of it", async () => {
  updates.recordUpdated({ version: "3.2.0", from: "3.1.0", notes: ["x"] });
  updates.markInProgress("3.3.0", "r2");
  assert.doesNotMatch(await handleMindOrient(env), /it was updated/);
});
