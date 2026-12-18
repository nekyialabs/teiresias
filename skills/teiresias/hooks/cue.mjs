#!/usr/bin/env node
// The cue hook for Claude Code: a memory or two under the person's message (docs/cue.md).
//
// One file, no dependencies, no child processes. Claude Code runs it as a UserPromptSubmit hook with the prompt on
// stdin as JSON ({ session_id, prompt, hook_event_name, source, ... }); it asks the house for a cue (POST /api/cue)
// and prints what comes back, and Claude Code adds what a UserPromptSubmit hook prints under the message.
//
//   node cue.mjs <house-url> [--secret-file <path>] [--secret-env <NAME>]    the cue (UserPromptSubmit)
//   node cue.mjs --compact                                                   one line after a compaction (SessionStart, matcher "compact")
//
// The house address is an argument. The secret is the mind's connector secret and is never an argument: it is read from
// the file named by --secret-file (its whole content, trimmed), or else from the environment variable named by
// --secret-env (TEIRESIAS_CUE_SECRET if none is named). A secret on a command line is in every process list.
//
// It always exits 0 and prints nothing on any error, any refusal, any slowness (it gives up after one second): the
// person's message goes through whatever happens here. It asks only when the prompt has at least four words. (It cannot tell
// a prompt the person typed from one a program sent, such as a scheduled wake: the input has nothing to tell them by. If
// a later Claude Code adds a `source` field it is honoured, below.)
//
// Assumed contract, from the hook types shipped with Claude Code in this setup and its documented behaviour: the hook
// gets one JSON object on stdin (session_id, transcript_path, cwd, hook_event_name, prompt, permission_mode); for UserPromptSubmit and SessionStart, text printed on stdout with exit code 0 is added
// to the context; the settings.json "timeout" of a command hook is in seconds.

import { readFileSync } from "node:fs";

/** The whole run, from start to exit. */
export const TIMEOUT_MS = 1000;

/** The smallest prompt worth asking about: the house's own rule is four content words; this is the cheap check before the trip. */
const MIN_WORDS = 4;

/** More than this is not a cue. */
const MAX_PRINTED = 2000;

// The hook runs on the mind's own machine and does not know which tools the mind is listed: both are named (the new tool shape, docs/tool-shape.md).
// worded: DRAFT (Fable; land added by Claude 18 Dec 2026), awaiting Simon
export const COMPACT_LINE = "Your context was just compacted, so you may have lost your footing. Land again: land (or ritual_orient, then ritual_ground, if those are your tools).";

/** Read the arguments: one house address, and the three flags. Anything else is ignored; a secret is never taken from here. */
export function parseArgs(argv) {
  const out = { url: null, secretFile: null, secretEnv: "TEIRESIAS_CUE_SECRET", compact: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--compact") out.compact = true;
    else if (a === "--secret-file") out.secretFile = argv[++i] ?? null;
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

/** What to print for this hook input, or "" for nothing. Never throws. */
export async function cueFromHook(input, args, env, fetchImpl, deadline) {
  try {
    if (!input || typeof input !== "object") return "";
    // Only the event this is for.
    if (typeof input.hook_event_name === "string" && input.hook_event_name !== "UserPromptSubmit") return "";
    // Forward compatibility only: Claude Code's UserPromptSubmit input has no `source` field today (it has session_id,
    // transcript_path, cwd, hook_event_name, prompt and permission_mode), so this does nothing now. If a later version tells
    // the person's own prompts from a program's, the hook will follow it.
    if (typeof input.source === "string" && input.source !== "user") return "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (prompt.split(/\s+/).filter(Boolean).length < MIN_WORDS) return "";
    const secret = secretFrom(args, env);
    if (!secret || !args.url) return "";
    const base = new URL(args.url);
    if (base.protocol !== "http:" && base.protocol !== "https:") return "";
    const endpoint = new URL("api/cue", base.href.endsWith("/") ? base.href : `${base.href}/`);
    const left = deadline - Date.now();
    if (left <= 50) return "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), left);
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ message: prompt, session: typeof input.session_id === "string" ? input.session_id : "" }),
        signal: controller.signal,
      });
      if (!response.ok) return "";
      const answer = await response.json();
      const text = answer && typeof answer.text === "string" ? answer.text : "";
      return text.length > 0 && text.length <= MAX_PRINTED ? text : "";
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return "";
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
  const started = Date.now();
  const deadline = started + TIMEOUT_MS;
  // Whatever else happens, this process is gone in a second.
  setTimeout(() => process.exit(0), TIMEOUT_MS + 100).unref();
  let text = "";
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.compact) {
      // Nothing to ask the house: say the one line. The input is not read.
      text = COMPACT_LINE;
    } else {
      text = await cueFromHook(await readStdin(deadline), args, process.env, globalThis.fetch, deadline);
    }
  } catch {
    text = "";
  }
  if (!text) process.exit(0);
  process.stdout.write(`${text.trimEnd()}\n`, () => process.exit(0));
}

// Run unless a test is importing the functions above (it sets this before the import).
if (!globalThis.__TEIRESIAS_CUE_IMPORTED_BY_A_TEST__) {
  main().catch(() => process.exit(0));
}
