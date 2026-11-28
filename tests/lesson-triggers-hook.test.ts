// The lesson triggers hook (skills/teiresias/hooks/lesson-triggers.mjs), in two ways. First its matching functions, called directly: what fires and
// what does not, the turn's record, the retry. Then run as Claude Code runs it: a node process with the hook's JSON on stdin, a small stand-in
// house, and its own temporary folder. The contract that matters is the header's: whatever the house does, the hook exits 0 and prints nothing,
// except on purpose, with a trigger that fits: exit code 2 and the lesson's words on stderr, and never anything on stdout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after, before, beforeEach } from "node:test";

const SCRIPT = path.join(__dirname, "..", "skills", "teiresias", "hooks", "lesson-triggers.mjs");
const SECRET = "connector-secret-for-the-lesson-triggers-hook-test";
const MARKER = "ZEBRA-MARKER-5521";

// The triggers as the house hands them to the hook (src/http/handlers/lesson-triggers.ts).
const TIME = {
  id: 1, lesson_id: 11, action: "remind", cue_text: "Writing a time\nRun `date` before I write a clock time.",
  tool: "^(Edit|Write|MultiEdit)$|__(send_message|discord_send_message|mind_write|episode_record|journal_write)$",
  input: "\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b",
  unless_earlier: { tool: "^(Bash|PowerShell)$", input: "\\b(?:date|Get-Date)\\b" }, unless_known: null,
};
const MENTION = {
  id: 2, lesson_id: 12, action: "remind", cue_text: "Look a Discord id up before I write it.",
  tool: "discord_(?:send|edit)_[a-z_]+$", input: "<@!?(\\d+)>", unless_earlier: null,
  unless_known: { group: 1, values: ["111111111111111111", "222222222222222222"] },
};
const STASH = {
  id: 3, lesson_id: 13, action: "stop", cue_text: "Do not git stash in a worktree others share.",
  tool: "^(Bash|PowerShell)$", input: "\\bgit\\s+stash\\b(?!\\s+(?:list|show)\\b)", unless_earlier: null, unless_known: null,
};
const ALL = [TIME, MENTION, STASH];

type Hook = {
  TIMEOUT_MS: number; REMIND_TTL_MS: number; SATISFIED_TTL_MS: number; CACHE_TTL_MS: number; RETRY_AFTER_FAIL_MS: number; STALE_MAX_MS: number;
  parseArgs(argv: string[]): { url: string | null; secretFile: string | null; secretEnv: string };
  compileTriggers(list: unknown): Array<{ id: number }>;
  decide(compiled: unknown, call: { name: string; text: string; promptId: string | null }, state: State, now: number): { block: boolean; reason?: string; fired?: Array<{ lessonId: number; triggerId: number; action: string }> };
  statePathFor(session: string, url: string, dir: string): string;
  lessonTriggersFromHook(input: unknown, args: unknown, env: Record<string, string>, fetchImpl: unknown, deadline: number, dir: string, now?: () => number): Promise<{ block: boolean; reason?: string }>;
};
interface State { promptId: string | null; satisfied: Record<string, number>; reminded: Record<string, number> }

let hook: Hook;
let dir: string;
let stateDir: string;
let secretFile: string;
let server: http.Server;
let url: string;

/** What the house was asked, and what it will do. */
let seen: Array<{ method: string; path: string; auth: string | undefined; body: unknown; raw: string }> = [];
let triggers: unknown[] = ALL;
let behave: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ triggers })); };

before(async () => {
  (globalThis as Record<string, unknown>).__TEIRESIAS_LESSON_TRIGGERS_IMPORTED_BY_A_TEST__ = true;
  hook = (await import(pathToFileURL(SCRIPT).href)) as Hook;
  dir = await mkdtemp(path.join(tmpdir(), "lesson-triggers-hook-"));
  secretFile = path.join(dir, "secret");
  await writeFile(secretFile, `${SECRET}\n`);
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = null;
      try { body = JSON.parse(raw); } catch { /* not json */ }
      seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization, body, raw });
      behave(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  delete (globalThis as Record<string, unknown>).__TEIRESIAS_LESSON_TRIGGERS_IMPORTED_BY_A_TEST__;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  seen = [];
  triggers = ALL;
  behave = (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ triggers })); };
  stateDir = await mkdtemp(path.join(dir, "tmp-"));
});

const state = (): State => ({ promptId: null, satisfied: {}, reminded: {} });
const call = (name: string, input: unknown, promptId: string | null = "p1") => ({ name, text: JSON.stringify(input), promptId });

// ---------------------------------------------------------------------------
// The matching, called directly
// ---------------------------------------------------------------------------

test("a clock time in a file edit, a message or a memory write fires; with a date run earlier in this turn it does not; a new turn forgets the date", () => {
  const compiled = hook.compileTriggers(ALL);
  const s = state();
  const edit = (text: string) => call("Edit", { file_path: "/x/notes.md", new_string: text });
  assert.equal(hook.decide(compiled, edit("Met Mara at 10:30."), s, 1000).block, true, "a file edit");
  assert.equal(hook.decide(compiled, call("mcp__house__discord_send_message", { content: "see you at 7:45" }), s, 1001).block, true, "a message send");
  assert.equal(hook.decide(compiled, call("mcp__mind__mind_write", { entry: "At 23:59 I stopped." }), s, 1002).block, true, "a memory write");
  assert.equal(hook.decide(compiled, edit("No clock in this one."), s, 1003).block, false, "no time");
  assert.equal(hook.decide(compiled, call("Bash", { command: "echo 10:30" }), s, 1004).block, false, "a tool the trigger does not name");
  assert.equal(hook.decide(compiled, edit("localhost:3000 and C:\\Users and 99:99 and 12:75"), s, 1005).block, false, "ports, drives and not-times are not clock times");
  // The date, then the same kind of edit: excused for the rest of the turn.
  assert.equal(hook.decide(compiled, call("Bash", { command: "date" }), s, 1006).block, false);
  assert.equal(hook.decide(compiled, edit("Met Mara at 11:00."), s, 1007).block, false, "a date was run earlier this turn");
  assert.equal(hook.decide(compiled, call("PowerShell", { command: "Get-Date -Format HH:mm" }), s, 1008).block, false);
  // The next prompt is a new turn: the date no longer counts.
  const next = hook.decide(compiled, call("Edit", { new_string: "At 11:05 again" }, "p2"), s, 1009);
  assert.equal(next.block, true);
  assert.deepEqual(s.satisfied, {}, "the record was emptied");
  assert.deepEqual(next.fired, [{ lessonId: 11, triggerId: 1, action: "remind" }]);
});

test("one call that is both the date and the write counts as having run the date", () => {
  const compiled = hook.compileTriggers([{ ...TIME, tool: "^(Bash|Edit)$" }]);
  assert.equal(hook.decide(compiled, call("Bash", { command: "date > now.txt && echo 10:30" }), state(), 1).block, false);
});

test("without a prompt id a met condition lapses after ten minutes, which errs toward reminding", () => {
  const compiled = hook.compileTriggers(ALL);
  const s = state();
  hook.decide(compiled, call("Bash", { command: "date" }, null), s, 1_000);
  assert.equal(hook.decide(compiled, call("Edit", { new_string: "at 10:30" }, null), s, 1_000 + hook.SATISFIED_TTL_MS - 1).block, false);
  assert.equal(hook.decide(compiled, call("Edit", { new_string: "at 10:31" }, null), s, 1_000 + hook.SATISFIED_TTL_MS + 1).block, true);
});

test("a Discord mention fires when its id is not in the known list, whichever of several mentions it is, and not when all are known", () => {
  const compiled = hook.compileTriggers(ALL);
  const send = (content: string) => call("mcp__discord__discord_send_message", { channel_id: "1", content });
  assert.equal(hook.decide(compiled, send("hello <@111111111111111111>"), state(), 1).block, false, "known");
  assert.equal(hook.decide(compiled, send("<@!222222222222222222> and <@111111111111111111>"), state(), 1).block, false, "both known, the nickname form too");
  assert.equal(hook.decide(compiled, send("no mention here"), state(), 1).block, false);
  const unknown = hook.decide(compiled, send("hello <@999999999999999999>"), state(), 1);
  assert.deepEqual([unknown.block, unknown.fired], [true, [{ lessonId: 12, triggerId: 2, action: "remind" }]]);
  assert.equal(hook.decide(compiled, send("<@111111111111111111> then <@999999999999999999>"), state(), 1).block, true, "one unknown among known ones is enough");
  assert.equal(hook.decide(compiled, call("Edit", { new_string: "<@999999999999999999>" }), state(), 1).block, false, "another tool");
  assert.equal(hook.decide(compiled, call("mcp__discord__discord_read_messages", { note: "<@999999999999999999>" }), state(), 1).block, false, "a read, not a send");
  // An optional group that took no part is nothing to check.
  const optional = hook.compileTriggers([{ ...MENTION, input: "<@(!)?(?:\\d+)>", unless_known: { group: 1, values: [] } }]);
  assert.equal(hook.decide(optional, send("<@123>"), state(), 1).block, false);
  assert.equal(hook.decide(optional, send("<@!123>"), state(), 1).block, true);
});

test("git stash stops, every time; list and show and other git do not", () => {
  const compiled = hook.compileTriggers(ALL);
  const s = state();
  const bash = (command: string) => call("Bash", { command });
  for (const command of ["git stash", "git stash push -m wip", "git stash pop", "cd x && git  stash drop", "git stash --include-untracked"]) {
    const verdict = hook.decide(compiled, bash(command), s, 5);
    assert.equal(verdict.block, true, command);
    assert.deepEqual(verdict.fired, [{ lessonId: 13, triggerId: 3, action: "stop" }]);
    assert.match(verdict.reason ?? "", /^Lesson #13, from your own memory, says stop, and this call was not made:\nDo not git stash/);
  }
  assert.equal(hook.decide(compiled, bash("git stash"), s, 6).block, true, "a stop is not let through on a retry");
  assert.equal(hook.decide(compiled, bash("git stash"), s, 7).block, true);
  for (const command of ["git stash list", "git stash show -p", "git status", "git stashed-thing", "echo stash", "git commit -m 'git stashes are bad'"]) {
    assert.equal(hook.decide(compiled, bash(command), s, 8).block, false, command);
  }
  assert.equal(hook.decide(compiled, call("PowerShell", { command: "git stash" }), s, 9).block, true);
  assert.deepEqual(s.reminded, {}, "a stop is never recorded as a held-once call");
});

test("a reminder holds the call once, lets the same call through when it is run again, holds a different call, and holds the first again after two minutes", () => {
  const compiled = hook.compileTriggers(ALL);
  const s = state();
  const edit = (text: string) => call("Edit", { new_string: text });
  const first = hook.decide(compiled, edit("at 10:30"), s, 1_000);
  assert.deepEqual([first.block, first.reason], [true, "Lesson #11, from your own memory, is holding this call once:\nWriting a time\nRun `date` before I write a clock time.\nIf it still stands, run the same call again and it goes through."]);
  assert.equal(Object.keys(s.reminded).length, 1);
  assert.ok(!JSON.stringify(s).includes("10:30"), "the record holds a hash, not the call");
  assert.equal(hook.decide(compiled, edit("at 10:30"), s, 1_500).block, false, "the retry goes through");
  assert.equal(hook.decide(compiled, edit("at 10:31"), s, 1_600).block, true, "another call is held");
  assert.equal(hook.decide(compiled, edit("at 10:30"), s, 1_000 + hook.REMIND_TTL_MS + 1).block, true, "and the first one is held again, much later");
});

test("a stop wins over a reminder, and two reminders for one call are told together and passed together", () => {
  const both = hook.compileTriggers([STASH, { ...TIME, id: 4, lesson_id: 14, tool: "Bash", unless_earlier: null, input: "stash" }]);
  const verdict = hook.decide(both, call("Bash", { command: "git stash # 10:30" }), state(), 1);
  assert.deepEqual(verdict.fired, [{ lessonId: 13, triggerId: 3, action: "stop" }], "only the stop is told");
  const twice = hook.compileTriggers([
    { ...TIME, id: 5, lesson_id: 15, tool: "Edit", unless_earlier: null, input: "x1" },
    { ...TIME, id: 6, lesson_id: 16, tool: "Edit", unless_earlier: null, input: "x1" },
  ]);
  const s = state();
  const held = hook.decide(twice, call("Edit", { a: "x1" }), s, 1);
  assert.deepEqual(held.fired?.map((f) => f.lessonId), [15, 16]);
  assert.match(held.reason ?? "", /Lesson #15[\s\S]*Lesson #16[\s\S]*goes through\.$/);
  assert.equal(hook.decide(twice, call("Edit", { a: "x1" }), s, 2).block, false, "both are passed by the retry");
});

test("a trigger that is not well formed, or does not compile, is left out and the others still work", () => {
  const list = [
    TIME, "not a trigger", null, { ...MENTION, id: 7, tool: "(" }, { ...MENTION, id: 8, input: "[" }, { ...MENTION, id: 9, action: "block" },
    { ...MENTION, id: 10, unless_known: { group: 0, values: [] } }, { ...MENTION, id: 11, unless_known: { group: 1, values: "no" } },
    { ...MENTION, id: 12, unless_earlier: { tool: "x" } }, { ...STASH, id: "13" }, { ...STASH, tool: "x".repeat(301), id: 14 }, STASH,
  ];
  assert.deepEqual(hook.compileTriggers(list).map((c) => c.id), [1, 3]);
  assert.deepEqual(hook.compileTriggers("nothing"), []);
  assert.deepEqual(hook.compileTriggers(null), []);
  assert.equal(hook.compileTriggers(Array.from({ length: 500 }, (_, i) => ({ ...STASH, id: i + 1 }))).length, 100, "no more than a hundred are read");
});

// ---------------------------------------------------------------------------
// Run as Claude Code runs it
// ---------------------------------------------------------------------------

interface Run { code: number | null; out: string; err: string; ms: number }

/** Run the hook with `args`, `input` on stdin, the temporary folder pointed at this test's own, and `env` added to the environment. */
function runHook(args: string[], input: unknown, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, TEIRESIAS_CUE_SECRET: "", TEMP: stateDir, TMP: stateDir, TMPDIR: stateDir, ...env },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err, ms: Date.now() - started }));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}
const run = (input: unknown, env: Record<string, string> = {}, base: string = url) => runHook([base, "--secret-file", secretFile], input, env);

const pre = (tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}) => ({
  session_id: "sess-1", prompt_id: "prompt-1", transcript_path: "/x", cwd: "/x", hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: `tu-${Math.random()}`, ...extra,
});
const gets = () => seen.filter((s) => s.method === "GET");
const posts = () => seen.filter((s) => s.method === "POST");

test("a clock time with no date run: exit 2, the lesson's words on stderr, nothing on stdout, one report with no tool input; the same call run again goes through", async () => {
  const edit = pre("Edit", { file_path: "/x/notes.md", new_string: `${MARKER} met Mara at 10:30` });
  const held = await run(edit);
  assert.equal(held.code, 2);
  assert.equal(held.out, "");
  assert.equal(held.err, "Lesson #11, from your own memory, is holding this call once:\nWriting a time\nRun `date` before I write a clock time.\nIf it still stands, run the same call again and it goes through.\n");
  assert.deepEqual(gets().map((g) => [g.path, g.auth]), [["/api/lesson-triggers", `Bearer ${SECRET}`]]);
  assert.equal(posts().length, 1);
  assert.deepEqual([posts()[0]!.path, posts()[0]!.auth], ["/api/lesson-triggers", `Bearer ${SECRET}`]);
  assert.deepEqual(posts()[0]!.body, { lesson_id: 11, trigger_id: 1, action: "remind", session: "sess-1" });
  assert.ok(!posts()[0]!.raw.includes(MARKER) && !posts()[0]!.raw.includes("10:30"), "nothing of the call is reported");
  // The retry, a new tool_use_id and the same call: let through, silently, with no new report and no new trip for the list.
  const retry = await run(pre("Edit", { file_path: "/x/notes.md", new_string: `${MARKER} met Mara at 10:30` }));
  assert.deepEqual([retry.code, retry.out, retry.err], [0, "", ""]);
  assert.equal(posts().length, 1);
  assert.equal(gets().length, 1, "the list is kept, so most calls make no trip");
  // A different call is held.
  assert.equal((await run(pre("Edit", { new_string: "and at 11:45" }))).code, 2);
  assert.equal(posts().length, 2);
});

test("a date run earlier in the turn excuses the write; the next prompt is a new turn", async () => {
  assert.equal((await run(pre("Bash", { command: "date" }))).code, 0);
  assert.equal((await run(pre("Write", { file_path: "/x/a.md", content: "at 10:30" }))).code, 0, "same prompt: the date counts");
  const next = await run(pre("Write", { file_path: "/x/a.md", content: "at 10:30" }, { prompt_id: "prompt-2" }));
  assert.equal(next.code, 2, "a new prompt: it does not");
  assert.equal(posts().length, 1);
  // Another session has its own record.
  const other = await run(pre("Write", { file_path: "/x/a.md", content: "at 10:30" }, { session_id: "sess-2" }));
  assert.equal(other.code, 2);
});

test("a Discord mention whose id is not known is held, and a known one is not", async () => {
  const send = (content: string) => pre("mcp__discord__discord_send_message", { channel_id: "5", content });
  const known = await run(send("hello <@111111111111111111>"));
  assert.deepEqual([known.code, known.out, known.err], [0, "", ""]);
  assert.equal(posts().length, 0);
  const unknown = await run(send("hello <@999999999999999999>"));
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /^Lesson #12, from your own memory, is holding this call once:\nLook a Discord id up before I write it\.\n/);
  assert.deepEqual(posts()[0]!.body, { lesson_id: 12, trigger_id: 2, action: "remind", session: "sess-1" });
});

test("git stash stops, every time, and is reported every time; git stash list goes through", async () => {
  const stash = pre("Bash", { command: "git stash push -m wip" });
  for (let i = 0; i < 3; i++) {
    const r = await run(stash);
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /^Lesson #13, from your own memory, says stop, and this call was not made:\nDo not git stash in a worktree others share\.\nThis holds every time\./);
  }
  assert.equal(posts().length, 3);
  assert.deepEqual(posts()[0]!.body, { lesson_id: 13, trigger_id: 3, action: "stop", session: "sess-1" });
  const list = await run(pre("Bash", { command: "git stash list" }));
  assert.deepEqual([list.code, list.out, list.err], [0, "", ""]);
  assert.equal(gets().length, 1);
});

test("with the switches off the house hands an empty list and the hook holds nothing, and asks again only once a minute", async () => {
  triggers = [];
  for (const command of ["git stash", "echo hi"]) {
    const r = await run(pre("Bash", { command }));
    assert.deepEqual([r.code, r.out, r.err], [0, "", ""]);
  }
  assert.equal(gets().length, 1);
  assert.equal(posts().length, 0);
});

test("a house that is down, slow, refusing or talking nonsense lets the call through with nothing printed, and is left alone for a while", async () => {
  const cases: Array<[string, (req: http.IncomingMessage, res: http.ServerResponse) => void]> = [
    ["refused", (_q, res) => { res.statusCode = 401; res.end(JSON.stringify({ error: "Unauthorized" })); }],
    ["server error", (_q, res) => { res.statusCode = 500; res.end("boom"); }],
    ["not json", (_q, res) => { res.end("<html>nope</html>"); }],
    ["no list", (_q, res) => { res.end(JSON.stringify({ triggers: "many" })); }],
    ["hung up", (_q, res) => { res.destroy(); }],
  ];
  for (const [name, how] of cases) {
    behave = how;
    seen = [];
    const session = `down-${name}`;
    const r = await run(pre("Bash", { command: "git stash" }, { session_id: session }));
    assert.deepEqual([name, r.code, r.out, r.err], [name, 0, "", ""]);
    const again = await run(pre("Bash", { command: "git stash" }, { session_id: session }));
    assert.deepEqual([name, again.code, again.out], [name, 0, ""]);
    assert.equal(gets().length, 1, `${name}: not asked again within thirty seconds`);
  }
  // Nothing is listening.
  const gone = await runHook(["http://127.0.0.1:9", "--secret-file", secretFile], pre("Bash", { command: "git stash" }));
  assert.deepEqual([gone.code, gone.out, gone.err], [0, "", ""]);
  assert.ok(gone.ms < 2500, `it took ${gone.ms} ms`);
});

test("a slow house is given up on inside a second and the call goes through", async () => {
  behave = (_q, res) => { setTimeout(() => { try { res.end(JSON.stringify({ triggers })); } catch { /* gone */ } }, 4000).unref(); };
  const r = await run(pre("Bash", { command: "git stash" }));
  assert.deepEqual([r.code, r.out, r.err], [0, "", ""]);
  assert.ok(r.ms < 2500, `it took ${r.ms} ms`);
});

test("the last list is used when the house cannot be asked, for up to an hour, and a record that is too old is not", async () => {
  const stash = pre("Bash", { command: "git stash" });
  assert.equal((await run(stash)).code, 2);
  const file = path.join(stateDir, (await readdir(stateDir)).find((f) => f.startsWith("teiresias-lesson-triggers-"))!);
  const aged = async (ms: number) => {
    const s = JSON.parse(await readFile(file, "utf8"));
    s.fetchedAt = Date.now() - ms;
    s.nextTry = 0;
    await writeFile(file, JSON.stringify(s));
  };
  behave = (_q, res) => { res.statusCode = 500; res.end("boom"); };
  await aged(5 * 60_000);
  seen = [];
  const stale = await run(stash);
  assert.equal(gets().length, 1, "it asked, since the list was old");
  assert.equal(stale.code, 2, "and used the last list when the house failed");
  await aged(2 * 60 * 60_000);
  const tooOld = await run(stash);
  assert.deepEqual([tooOld.code, tooOld.err], [0, ""], "a list more than an hour old is not used");
});

test("what is kept in the temporary folder holds no secret and no tool input, only for the user, and old records are cleared when a new one is made", async () => {
  await run(pre("Edit", { new_string: `${MARKER} at 10:30` }));
  const files = (await readdir(stateDir)).filter((f) => f.startsWith("teiresias-lesson-triggers-"));
  assert.equal(files.length, 1);
  assert.ok(!files[0]!.includes("sess-1"), "named by a hash, not the session id");
  const text = await readFile(path.join(stateDir, files[0]!), "utf8");
  for (const never of [SECRET, MARKER, "10:30", "sess-1"]) assert.ok(!text.includes(never), `the file holds no ${never}`);
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed).sort(), ["fetchedAt", "nextTry", "promptId", "reminded", "satisfied", "triggers", "v"]);
  // An old record of another session goes when a new one is made; a recent one stays.
  const old = path.join(stateDir, "teiresias-lesson-triggers-old.json");
  const recent = path.join(stateDir, "teiresias-lesson-triggers-recent.json");
  const other = path.join(stateDir, "somebody-elses-file.json");
  for (const f of [old, recent, other]) await writeFile(f, "{}");
  const long = new Date(Date.now() - 4 * 24 * 60 * 60_000);
  await utimes(old, long, long);
  await utimes(other, long, long);
  await run(pre("Edit", { new_string: "x" }, { session_id: "a-new-session" }));
  const left = await readdir(stateDir);
  assert.ok(!left.includes("teiresias-lesson-triggers-old.json"), "the old one is cleared");
  assert.ok(left.includes("teiresias-lesson-triggers-recent.json") && left.includes("somebody-elses-file.json"), "a recent one, and a file that is not ours, are left");
  if (process.platform !== "win32") {
    const { statSync } = await import("node:fs");
    assert.equal(statSync(path.join(stateDir, files[0]!)).mode & 0o077, 0, "readable by the user only");
  }
});

test("the secret is read from a file or the environment and never the command line; without one nothing is asked", async () => {
  const fromEnv = await runHook([url], pre("Bash", { command: "git stash" }), { TEIRESIAS_CUE_SECRET: "from-the-environment" });
  assert.equal(fromEnv.code, 2);
  assert.equal(seen[0]!.auth, "Bearer from-the-environment");
  const named = await runHook([url, "--secret-env", "MY_KEY"], pre("Bash", { command: "git stash" }, { session_id: "named" }), { MY_KEY: "from-a-named-variable" });
  assert.equal(named.code, 2);
  assert.equal(seen.at(-2)!.auth, "Bearer from-a-named-variable");
  const both = await runHook([url, "--secret-file", secretFile], pre("Bash", { command: "git stash" }, { session_id: "both" }), { TEIRESIAS_CUE_SECRET: "from-the-environment" });
  assert.equal(both.code, 2);
  assert.equal(seen.filter((s) => s.method === "GET").at(-1)!.auth, `Bearer ${SECRET}`, "a file wins");
  seen = [];
  const argv = await runHook([url, "--secret", SECRET], pre("Bash", { command: "git stash" }, { session_id: "argv" }));
  assert.deepEqual([argv.code, argv.out, argv.err], [0, "", ""]);
  const missing = await runHook([url, "--secret-file", path.join(dir, "no-such-file")], pre("Bash", { command: "git stash" }, { session_id: "missing" }));
  assert.deepEqual([missing.code, missing.out, missing.err], [0, "", ""]);
  assert.equal(seen.length, 0, "no secret, so no request");
});

test("it ignores another event, a bad address, a missing tool and nonsense on stdin: exit 0, nothing printed, nothing asked", async () => {
  for (const [name, input] of [
    ["another event", pre("Bash", { command: "git stash" }, { hook_event_name: "UserPromptSubmit" })],
    ["no tool", { session_id: "s", hook_event_name: "PreToolUse" }],
    ["not an object", "[1,2,3]"],
    ["not json", "this is not json"],
    ["empty", ""],
  ] as Array<[string, unknown]>) {
    const r = await run(input);
    assert.deepEqual([name, r.code, r.out, r.err], [name, 0, "", ""]);
  }
  assert.equal(seen.length, 0);
  for (const base of ["not a url", "file:///etc/passwd"]) {
    const r = await runHook([base, "--secret-file", secretFile], pre("Bash", { command: "git stash" }));
    assert.deepEqual([base, r.code, r.out, r.err], [base, 0, "", ""]);
  }
});

test("a tool call with no tool_input at all, or one that is not an object, is matched as it is and does not break the hook", async () => {
  triggers = [{ ...STASH, input: "null" }, { ...STASH, id: 4, lesson_id: 14, input: "stash" }];
  const none = await run({ session_id: "s", prompt_id: "p", hook_event_name: "PreToolUse", tool_name: "Bash" });
  assert.equal(none.code, 2, "a missing input is the text null");
  const text = await run(pre("Bash", "git stash", { session_id: "s2" }));
  assert.equal(text.code, 2);
});

test("the whole run is over inside about a second even when the input never ends", async () => {
  const started = Date.now();
  const r = await new Promise<Run>((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, url, "--secret-file", secretFile], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, TEMP: stateDir, TMP: stateDir, TMPDIR: stateDir } });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out: "", err, ms: Date.now() - started }));
    child.stdin.write("{ \"tool_name\": ");
  });
  assert.deepEqual([r.code, r.err], [0, ""]);
  assert.ok(r.ms < 2500, `it took ${r.ms} ms`);
  assert.equal(seen.length, 0);
});

test("parseArgs takes one address and the two secret flags, and a secret on the command line is not a thing", () => {
  assert.deepEqual(hook.parseArgs(["http://h:1", "--secret-file", "/f"]), { url: "http://h:1", secretFile: "/f", secretEnv: "TEIRESIAS_CUE_SECRET" });
  assert.deepEqual(hook.parseArgs(["--secret-env", "K", "http://h", "--secret", "s3cr3t", "http://other"]), { url: "http://h", secretFile: null, secretEnv: "K" });
  assert.equal(hook.statePathFor("s", "http://h/", "/d").startsWith(path.join("/d", "teiresias-lesson-triggers-")), true);
  assert.notEqual(hook.statePathFor("s1", "http://h/", "/d"), hook.statePathFor("s2", "http://h/", "/d"));
});
