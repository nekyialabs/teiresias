#!/usr/bin/env node
// The lesson triggers hook for Claude Code: a lesson of the mind's own that holds a tool call it fits (docs/cue.md, "Lesson triggers").
//
// One file, no dependencies, no child processes. Claude Code runs it as a PreToolUse hook with the call on stdin as JSON
// ({ session_id, prompt_id, hook_event_name, tool_name, tool_input, ... }). It matches the call against the mind's triggers with plain regular
// expressions, in code, with no model and no meaning, and when one fits it blocks the call and gives the lesson's words to the model.
//
//   node lesson-triggers.mjs <house-url> [--secret-file <path>] [--secret-env <NAME>]
//
// The house address is an argument. The secret is the mind's connector secret and is never an argument: it is read from the file named by
// --secret-file (its whole content, trimmed), or else from the environment variable named by --secret-env (TEIRESIAS_CUE_SECRET if none is named,
// the cue hook's). A secret on a command line is in every process list.
//
// What it does, in order:
//   1. Asks the house for the mind's triggers (GET /api/lesson-triggers) at most once a minute per session and keeps them in a small file in the
//      operating system's temporary folder, so most tool calls make no network trip. A house that is down or slow is not asked again for thirty
//      seconds, and the last list (kept up to an hour) is used meanwhile. With the switches off the house answers an empty list, and nothing
//      below runs.
//   2. Matches the call: a pattern on the tool's name, a pattern on the JSON text of tool_input (cut to 200,000 characters), and the trigger's
//      conditions: "unless a call matching this was made earlier in this turn" and "unless the text a capture group caught is a known one".
//   3. `remind`: blocks the call once, with the lesson's words as the reason the model reads; the same call run again goes through (the held call
//      is remembered by a hash of it, for two minutes). `stop`: blocks it every time.
//   4. Tells the house a trigger held a call (POST /api/lesson-triggers: the lesson, the trigger, what it did, the session id). Never the tool or
//      its input: the house has no place to keep them and refuses a body of more than a few fields.
//
// THE TURN. Claude Code gives every hook of a prompt's turn the same `prompt_id` ("UUID correlating a user prompt with all subsequent events until
// the next prompt", BaseHookInput in the hook types shipped with it), and a new one at the next prompt. So "earlier in this turn" is "since the
// prompt_id last seen changed": the record of earlier calls (which "unless" conditions were met, as the trigger's number, never the call) is
// emptied when it does. That needs no second hook and does not depend on the cue hook being installed. Where a prompt_id is not given (a Claude
// Code without it, or before the first prompt) a met condition lapses after ten minutes instead, which errs toward reminding, never toward silence.
//
// IT NEVER STANDS IN THE WAY. Any error, any refusal, any slowness (it gives up after one second): it prints nothing and exits 0, and the call
// goes through. The only time it exits non-zero is on purpose, with exit code 2 and the lesson's words on stderr, when a trigger fits.
//
// Assumed contract, from the hook types shipped with Claude Code in this setup and its documented behaviour: the hook gets one JSON object on stdin
// (session_id, transcript_path, cwd, hook_event_name "PreToolUse", tool_name, tool_input, tool_use_id, and prompt_id); for a PreToolUse command hook,
// exit code 2 blocks the call and the text on stderr is shown to the model as the reason; the settings.json "timeout" of a command hook is in seconds.
// The hook types shipped here describe the blocking result of a PreToolUse hook ({ deny: reason }, "the model receives the text as the reason") and
// name exit code 2 as a command hook's block, but do not show the JSON form of a PreToolUse command hook's output (hookSpecificOutput with
// permissionDecision), which they give only for the model-switch event. So this uses exit code 2 and stderr, the long-documented form, not the JSON.
//
// The matching is JavaScript's own regular expressions on both sides (the house checks that every pattern compiles before it keeps it, and this
// file checks again). A pattern that takes very long on a very long input would hold this process: Claude Code's own `timeout` in settings.json is
// the backstop that lets the call through, and the house refuses the commonest slow shape when a pattern is kept.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The whole run, from start to exit. */
export const TIMEOUT_MS = 1000;
/** The most the list of triggers may take to fetch, and the most the report may take. Both are cut to what is left of the whole. */
export const FETCH_BUDGET_MS = 600;
export const REPORT_BUDGET_MS = 300;
/** How long a fetched list is used without asking again; how long a list is used when the house cannot be asked; how long to leave a failed house alone. */
export const CACHE_TTL_MS = 60_000;
export const STALE_MAX_MS = 60 * 60_000;
export const RETRY_AFTER_FAIL_MS = 30_000;
/** How long a call that was held once is let through when it is run again. */
export const REMIND_TTL_MS = 2 * 60_000;
/** Without a prompt_id: how long a met "unless earlier" condition counts. */
export const SATISFIED_TTL_MS = 10 * 60_000;
/** The most characters of a call's input that are matched. */
export const MAX_INPUT_CHARS = 200_000;
/** The most triggers read, and the most a reason says. */
const MAX_TRIGGERS = 100;
const MAX_REASON = 3000;
const MAX_PATTERN = 300;
const MAX_MATCHES = 200;
/** A state file of a session that has been quiet this long is deleted when a new one is made. */
const STATE_KEEP_MS = 3 * 24 * 60 * 60_000;
const STATE_PREFIX = "teiresias-lesson-triggers-";

// worded: DRAFT (Fable), awaiting Simon
export const REMIND_HEAD = (lessonId) => `Lesson #${lessonId}, from your own memory, is holding this call once:`;
// worded: DRAFT (Fable), awaiting Simon
export const REMIND_TAIL = "If it still stands, run the same call again and it goes through.";
// worded: DRAFT (Fable), awaiting Simon
export const STOP_HEAD = (lessonId) => `Lesson #${lessonId}, from your own memory, says stop, and this call was not made:`;
// worded: DRAFT (Fable), awaiting Simon
export const STOP_TAIL = "This holds every time. If the lesson no longer holds, change its trigger (edit {action: \"lesson_trigger\"} with its id and trigger) or take it away (trigger \"remove\"), or retire the lesson (edit {action: \"lesson_outcome\"}).";

/** Read the arguments: one house address, and the two secret flags. Anything else is ignored; a secret is never taken from here. */
export function parseArgs(argv) {
  const out = { url: null, secretFile: null, secretEnv: "TEIRESIAS_CUE_SECRET" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--secret-file") out.secretFile = argv[++i] ?? null;
    else if (a === "--secret-env") out.secretEnv = argv[++i] ?? out.secretEnv;
    else if (!a.startsWith("--") && out.url === null) out.url = a;
  }
  return out;
}

function secretFrom(args, env) {
  if (args.secretFile) {
    try {
      const fromFile = readFileSync(args.secretFile, "utf8").trim();
      if (fromFile) return fromFile;
    } catch {
      /* unreadable: fall back to the environment */
    }
  }
  const fromEnv = env[args.secretEnv];
  return typeof fromEnv === "string" && fromEnv.trim() ? fromEnv.trim() : null;
}

const sha = (text, length = 32) => createHash("sha256").update(text).digest("hex").slice(0, length);
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------------------
// Matching: pure, no files, no network
// ---------------------------------------------------------------------------

/** One pattern as a regular expression, or null when it is not a short string that compiles. */
function compile(source) {
  if (typeof source !== "string" || !source || source.length > MAX_PATTERN) return null;
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
}

/**
 * The house's list made ready to match: each trigger with its patterns compiled. A trigger that is not well formed, or has a pattern that does
 * not compile, is left out (the others still work). Never throws.
 */
export function compileTriggers(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const t of list.slice(0, MAX_TRIGGERS)) {
    try {
      if (!isObject(t) || !Number.isSafeInteger(t.id) || !Number.isSafeInteger(t.lesson_id)) continue;
      if (t.action !== "remind" && t.action !== "stop") continue;
      const tool = compile(t.tool);
      const input = compile(t.input);
      if (!tool || !input) continue;
      let unlessTool = null;
      let unlessInput = null;
      if (t.unless_earlier != null) {
        unlessTool = compile(t.unless_earlier?.tool);
        unlessInput = compile(t.unless_earlier?.input);
        if (!unlessTool || !unlessInput) continue;
      }
      let known = null;
      if (t.unless_known != null) {
        const group = t.unless_known?.group;
        const values = t.unless_known?.values;
        if (!Number.isInteger(group) || group < 1 || group > 9 || !Array.isArray(values)) continue;
        known = { group, values: values.map(String) };
      }
      out.push({
        id: t.id, lessonId: t.lesson_id, action: t.action, cueText: typeof t.cue_text === "string" ? t.cue_text : "",
        source: t.input, tool, input, unlessTool, unlessInput, known,
      });
    } catch {
      /* one bad trigger is skipped */
    }
  }
  return out;
}

/** Whether `text` has a match of the trigger's input pattern whose capture group is a text that is not a known one. */
function capturesUnknown(c, text) {
  const re = new RegExp(c.source, "g");
  let n = 0;
  for (const m of text.matchAll(re)) {
    if (++n > MAX_MATCHES) break;
    const value = m[c.known.group];
    if (value === undefined) continue;
    if (!c.known.values.includes(value)) return true;
  }
  return false;
}

/** A held call by a hash of the trigger and the call, so the retry is known without the call being kept. */
const remindKey = (triggerId, name, text) => sha(`${triggerId}\u0000${name}\u0000${text}`);

const clip = (s) => (s.length > MAX_REASON ? `${s.slice(0, MAX_REASON)}…` : s);

/**
 * Decide one call. `compiled` is compileTriggers' list, `call` is { name, text, promptId } (text: the JSON of tool_input, already cut), `state`
 * is the session's record ({ promptId, satisfied: { triggerId: time }, reminded: { hash: time } }), changed in place, and `now` a time in ms.
 * Returns { block: false } to let the call through, or { block: true, reason, fired: [{ lessonId, triggerId, action }] }.
 *
 * Order: a new turn empties the record; a call that meets a trigger's "unless earlier" condition is noted (before this call is judged, so a
 * call that is both the date and the write counts as having run the date); then every trigger that fits and is not excused is gathered. Any
 * `stop` blocks, and only the stops are told. Otherwise the reminders not yet given for this exact call are told and remembered; if there are
 * none, the call is a retry, and goes through.
 */
export function decide(compiled, call, state, now) {
  if (typeof call.promptId === "string" && call.promptId) {
    if (state.promptId !== call.promptId) {
      state.promptId = call.promptId;
      state.satisfied = {};
    }
  } else {
    for (const [id, at] of Object.entries(state.satisfied)) if (now - at > SATISFIED_TTL_MS) delete state.satisfied[id];
  }
  for (const [key, at] of Object.entries(state.reminded)) if (now - at > REMIND_TTL_MS) delete state.reminded[key];

  for (const c of compiled) {
    if (c.unlessTool && c.unlessTool.test(call.name) && c.unlessInput.test(call.text)) state.satisfied[c.id] = now;
  }

  const firing = [];
  for (const c of compiled) {
    if (!c.tool.test(call.name) || !c.input.test(call.text)) continue;
    if (c.known && !capturesUnknown(c, call.text)) continue;
    if (c.unlessTool && state.satisfied[c.id] !== undefined) continue;
    firing.push(c);
  }
  if (!firing.length) return { block: false };

  const stops = firing.filter((c) => c.action === "stop");
  if (stops.length) {
    const body = stops.map((c) => `${STOP_HEAD(c.lessonId)}\n${c.cueText}`).join("\n\n");
    return { block: true, reason: clip(`${body}\n${STOP_TAIL}`), fired: stops.map((c) => ({ lessonId: c.lessonId, triggerId: c.id, action: "stop" })) };
  }
  const fresh = firing.filter((c) => state.reminded[remindKey(c.id, call.name, call.text)] === undefined);
  if (!fresh.length) return { block: false };
  for (const c of fresh) state.reminded[remindKey(c.id, call.name, call.text)] = now;
  const body = fresh.map((c) => `${REMIND_HEAD(c.lessonId)}\n${c.cueText}`).join("\n\n");
  return { block: true, reason: clip(`${body}\n${REMIND_TAIL}`), fired: fresh.map((c) => ({ lessonId: c.lessonId, triggerId: c.id, action: "remind" })) };
}

// ---------------------------------------------------------------------------
// The session's file
// ---------------------------------------------------------------------------

const emptyState = () => ({ v: 1, fetchedAt: 0, nextTry: 0, triggers: [], promptId: null, satisfied: {}, reminded: {} });

/** Where a session's record lives: the temporary folder, named by a hash of the session and the house (never the id itself). */
export function statePathFor(sessionId, url, dir = tmpdir()) {
  return join(dir, `${STATE_PREFIX}${sha(`${sessionId}\u0000${url}`)}.json`);
}

function readState(path) {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(v) || v.v !== 1) return null;
    return {
      v: 1,
      fetchedAt: Number.isFinite(v.fetchedAt) ? v.fetchedAt : 0,
      nextTry: Number.isFinite(v.nextTry) ? v.nextTry : 0,
      triggers: Array.isArray(v.triggers) ? v.triggers : [],
      promptId: typeof v.promptId === "string" ? v.promptId : null,
      satisfied: isObject(v.satisfied) ? v.satisfied : {},
      reminded: isObject(v.reminded) ? v.reminded : {},
    };
  } catch {
    return null;
  }
}

function writeState(path, state) {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    try { unlinkSync(tmp); } catch { /* nothing to remove */ }
  }
}

/** When a session's record is first made, the records of sessions long quiet are deleted (at most fifty, and only ours by name). */
function sweepOld(dir, now) {
  try {
    let removed = 0;
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(STATE_PREFIX) || removed >= 50) continue;
      const path = join(dir, name);
      if (now - statSync(path).mtimeMs > STATE_KEEP_MS) {
        unlinkSync(path);
        removed++;
      }
    }
  } catch {
    /* a folder that cannot be read is left as it is */
  }
}

// ---------------------------------------------------------------------------
// The house
// ---------------------------------------------------------------------------

const endpoint = (base) => new URL("api/lesson-triggers", base.href.endsWith("/") ? base.href : `${base.href}/`);

/** The house's list, or null on any failure. */
async function fetchTriggers(base, secret, fetchImpl, budgetMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const response = await fetchImpl(endpoint(base), { method: "GET", headers: { Authorization: `Bearer ${secret}` }, signal: controller.signal });
    if (!response.ok) return null;
    const answer = await response.json();
    return answer && Array.isArray(answer.triggers) ? answer.triggers : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Tell the house which triggers held the call. Best effort: the answer is not read, and a failure changes nothing. */
async function report(base, secret, fetchImpl, fired, session, budgetMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    await Promise.allSettled(fired.map(async (f) => {
      const response = await fetchImpl(endpoint(base), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ lesson_id: f.lessonId, trigger_id: f.triggerId, action: f.action, session }),
        signal: controller.signal,
      });
      await response.arrayBuffer();
    }));
  } catch {
    /* not reported */
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/**
 * One hook input in, what to do out: { block: false } or { block: true, reason }. Never throws. `dir` is where the session's file lives
 * (the temporary folder; a test names its own), `now` is Date.now.
 */
export async function lessonTriggersFromHook(input, args, env, fetchImpl, deadline, dir = tmpdir(), now = Date.now) {
  try {
    if (!isObject(input)) return { block: false };
    if (typeof input.hook_event_name === "string" && input.hook_event_name !== "PreToolUse") return { block: false };
    if (typeof input.tool_name !== "string" || !input.tool_name) return { block: false };
    const secret = secretFrom(args, env);
    if (!secret || !args.url) return { block: false };
    const base = new URL(args.url);
    if (base.protocol !== "http:" && base.protocol !== "https:") return { block: false };

    const session = typeof input.session_id === "string" ? input.session_id : "";
    const path = statePathFor(session, base.href, dir);
    let state = readState(path);
    const fresh = state === null;
    state ??= emptyState();
    const before = JSON.stringify(state);

    // The list: the file's while it is fresh, else the house's, else the last good one for up to an hour.
    const t0 = now();
    if (t0 - state.fetchedAt > CACHE_TTL_MS && t0 >= state.nextTry) {
      const budget = Math.min(FETCH_BUDGET_MS, deadline - Date.now() - 150);
      const got = budget > 50 ? await fetchTriggers(base, secret, fetchImpl, budget) : null;
      if (got) {
        state.triggers = got;
        state.fetchedAt = now();
        state.nextTry = 0;
      } else {
        state.nextTry = now() + RETRY_AFTER_FAIL_MS;
      }
    }
    const usable = state.fetchedAt && now() - state.fetchedAt <= STALE_MAX_MS ? state.triggers : [];
    const compiled = compileTriggers(usable);

    let result = { block: false };
    if (compiled.length) {
      let text;
      try {
        text = (JSON.stringify(input.tool_input ?? null) ?? "null").slice(0, MAX_INPUT_CHARS);
      } catch {
        text = "";
      }
      const promptId = typeof input.prompt_id === "string" ? input.prompt_id : null;
      result = decide(compiled, { name: input.tool_name, text, promptId }, state, now());
    }

    if (JSON.stringify(state) !== before) {
      if (fresh) sweepOld(dir, now());
      writeState(path, state);
    }
    if (result.block && result.fired?.length) {
      const left = Math.min(REPORT_BUDGET_MS, deadline - Date.now() - 50);
      if (left > 30) await report(base, secret, fetchImpl, result.fired, session, left);
    }
    return result.block ? { block: true, reason: result.reason } : { block: false };
  } catch {
    return { block: false };
  }
}

async function readStdin(deadline) {
  const chunks = [];
  const reading = (async () => {
    for await (const chunk of process.stdin) chunks.push(chunk);
  })();
  const gaveUp = new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())).unref());
  await Promise.race([reading, gaveUp]);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const deadline = Date.now() + TIMEOUT_MS;
  // Whatever else happens, this process is gone in a second, and the call goes through.
  setTimeout(() => process.exit(0), TIMEOUT_MS + 100).unref();
  let verdict = { block: false };
  try {
    verdict = await lessonTriggersFromHook(await readStdin(deadline), parseArgs(process.argv.slice(2)), process.env, globalThis.fetch, deadline);
  } catch {
    verdict = { block: false };
  }
  if (!verdict.block) process.exit(0);
  process.stderr.write(`${verdict.reason.trimEnd()}\n`, () => process.exit(2));
}

// Run unless a test is importing the functions above (it sets this before the import).
if (!globalThis.__TEIRESIAS_LESSON_TRIGGERS_IMPORTED_BY_A_TEST__) {
  main().catch(() => process.exit(0));
}
