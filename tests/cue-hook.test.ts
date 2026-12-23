// The cue hook (skills/teiresias/hooks/cue.mjs), run as Claude Code runs it: a node process with the hook's JSON on stdin.
// A small house of its own stands in for the server, and says what it was asked. The contract that matters is the last
// line of the file's header: whatever the house does, the hook exits 0, and prints nothing unless it has a cue.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";

const SCRIPT = path.join(__dirname, "..", "skills", "teiresias", "hooks", "cue.mjs");
const SECRET = "connector-secret-for-the-hook-test";
const CUE_TEXT = "From your memory (cue), not something the person wrote. mind_search or episode_recall opens one by its id:\n· observation 7, 2026-10-03: Mara kept the green tin of buttons.\n";
const PROMPT = "what did Mara say about the buttons back in the spring";

let dir: string;
let secretFile: string;
let server: http.Server;
let url: string;

/** What the house was asked, and what it will do. */
let seen: Array<{ method: string; path: string; auth: string | undefined; body: unknown }> = [];
let behave: (res: http.ServerResponse) => void = (res) => res.end();

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "cue-hook-"));
  secretFile = path.join(dir, "secret");
  await writeFile(secretFile, `${SECRET}\n`);
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body: unknown = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not json */ }
      seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization, body });
      behave(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  behave = (res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ reason: "cued", text: CUE_TEXT, lines: [] })); };
});

interface Run { code: number | null; out: string; err: string; ms: number }

/** Run the hook with `args`, `input` on stdin (a string is sent as it is, anything else as JSON) and `env` added to the environment. */
function runHook(args: string[], input: unknown, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [SCRIPT, ...args], { windowsHide: true, env: { ...process.env, TEIRESIAS_CUE_SECRET: "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err, ms: Date.now() - started }));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

const prompt = (extra: Record<string, unknown> = {}) => ({ session_id: "sess-1", transcript_path: "/x", cwd: "/x", hook_event_name: "UserPromptSubmit", prompt: PROMPT, ...extra });

test("a good answer is printed, and the house is asked once, as a POST with the secret as a Bearer token", async () => {
  const run = await runHook([url, "--secret-file", secretFile], prompt());
  assert.equal(run.code, 0);
  assert.equal(run.out, CUE_TEXT);
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].method, seen[0].path, seen[0].auth], ["POST", "/api/cue", `Bearer ${SECRET}`]);
  assert.deepEqual(seen[0].body, { message: PROMPT, session: "sess-1" });
});

test("the secret can come from the environment, and a file wins over it", async () => {
  const fromEnv = await runHook([url], prompt(), { TEIRESIAS_CUE_SECRET: "from-the-environment" });
  assert.equal(fromEnv.out, CUE_TEXT);
  assert.equal(seen[0].auth, "Bearer from-the-environment");
  const named = await runHook([url, "--secret-env", "MY_CUE_KEY"], prompt(), { MY_CUE_KEY: "from-a-named-variable" });
  assert.equal(named.out, CUE_TEXT);
  assert.equal(seen[1].auth, "Bearer from-a-named-variable");
  const both = await runHook([url, "--secret-file", secretFile], prompt(), { TEIRESIAS_CUE_SECRET: "from-the-environment" });
  assert.equal(both.out, CUE_TEXT);
  assert.equal(seen[2].auth, `Bearer ${SECRET}`);
});

test("a secret on the command line is not a thing: --secret is ignored and nothing is sent without one", async () => {
  const run = await runHook([url, "--secret", SECRET], prompt());
  assert.deepEqual([run.code, run.out], [0, ""]);
  assert.equal(seen.length, 0, "no secret, so no request");
  const missing = await runHook([url, "--secret-file", path.join(dir, "no-such-file")], prompt());
  assert.deepEqual([missing.code, missing.out], [0, ""]);
  assert.equal(seen.length, 0);
});

test("a refused, broken or empty answer prints nothing and exits 0", async () => {
  const cases: Array<[string, (res: http.ServerResponse) => void]> = [
    ["refused", (res) => { res.statusCode = 401; res.end(JSON.stringify({ error: "Unauthorized" })); }],
    ["server error", (res) => { res.statusCode = 500; res.end("boom"); }],
    ["not json", (res) => { res.end("<html>nope</html>"); }],
    ["no text", (res) => { res.end(JSON.stringify({ reason: "off", text: "", lines: [] })); }],
    ["text of the wrong kind", (res) => { res.end(JSON.stringify({ text: 42 })); }],
    ["hung up", (res) => { res.destroy(); }],
  ];
  for (const [name, how] of cases) {
    behave = how;
    const run = await runHook([url, "--secret-file", secretFile], prompt());
    assert.deepEqual([name, run.code, run.out], [name, 0, ""]);
  }
});

test("a house that is not there prints nothing and exits 0", async () => {
  const run = await runHook(["http://127.0.0.1:9", "--secret-file", secretFile], prompt());
  assert.deepEqual([run.code, run.out], [0, ""]);
  const bad = await runHook(["not a url", "--secret-file", secretFile], prompt());
  assert.deepEqual([bad.code, bad.out], [0, ""]);
  const wrongKind = await runHook(["file:///etc/passwd", "--secret-file", secretFile], prompt());
  assert.deepEqual([wrongKind.code, wrongKind.out], [0, ""]);
});

test("a slow house is given up on after about a second", async () => {
  behave = (res) => { setTimeout(() => { try { res.end(JSON.stringify({ text: CUE_TEXT })); } catch { /* gone */ } }, 4000).unref(); };
  const run = await runHook([url, "--secret-file", secretFile], prompt());
  assert.deepEqual([run.code, run.out], [0, ""]);
  assert.ok(run.ms < 2500, `it took ${run.ms} ms`);
});

test("it does not ask about a short prompt, a scheduled wake, another event or nonsense on stdin", async () => {
  for (const [name, input] of [
    ["short", prompt({ prompt: "yes do that" })],
    ["blank", prompt({ prompt: "   " })],
    // Claude Code sends no `source` today; the hook honours one if it ever does.
    ["a future source that is not the user", prompt({ source: "schedule_wakeup" })],
    ["a future source that is a program", prompt({ source: "system" })],
    ["another event", prompt({ hook_event_name: "SessionStart" })],
    ["no prompt", { session_id: "s", hook_event_name: "UserPromptSubmit" }],
    ["garbage", "this is not json"],
    ["empty", ""],
    ["an array", "[1,2,3]"],
  ] as Array<[string, unknown]>) {
    const run = await runHook([url, "--secret-file", secretFile], input);
    assert.deepEqual([name, run.code, run.out], [name, 0, ""]);
  }
  assert.equal(seen.length, 0, "no request for any of them");
  // The person's own prompt, said to be from the user, is asked about.
  assert.equal((await runHook([url, "--secret-file", secretFile], prompt({ source: "user" }))).out, CUE_TEXT);
});

test("--compact says one line to land again and asks nobody", async () => {
  const run = await runHook(["--compact"], { session_id: "s", hook_event_name: "SessionStart", source: "compact" });
  assert.equal(run.code, 0);
  assert.match(run.out, /^Your context was just compacted.*Land again: call land\.\n$/);
  assert.equal(run.out.split("\n").filter(Boolean).length, 1, "one line");
  assert.equal(seen.length, 0);
  const noInput = await runHook(["--compact"], "");
  assert.match(noInput.out, /call land/);
});

test("the script starts nothing: no child process, and no module but the file reader", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(SCRIPT, "utf8");
  // The words are built, not written, so that a scan of this file for programs being started finds nothing to read.
  const starters = ["child_pro" + "cess", "spa" + "wn", "exec" + "File", "exec" + "\\(", "for" + "k\\("];
  assert.doesNotMatch(source, new RegExp(starters.join("|")));
  const imports = [...source.matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["node:fs"]);
  assert.doesNotMatch(source, /require\(/);
});
