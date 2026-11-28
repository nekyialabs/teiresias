/**
 * The class of a thrown error, for tool_log.err, the server log and the
 * reader fallback rows: never its message, which can carry what the mind
 * wrote. A database error is its SQLSTATE, and the constraint it hit when
 * there is one (a schema name, not content).
 */

import { isEmbedFailure } from "./mind-helpers";
import { isKeptHome } from "./leaves";

export function errClass(e: unknown): string {
  // The mind's own switch (external_embedding off) is not an outage: the two are logged apart.
  if (isKeptHome(e)) return "kept_home";
  if (isEmbedFailure(e)) return "embed_unavailable";
  const err = e as { code?: unknown; constraint?: unknown } | null;
  if (typeof err?.code === "string" && /^[0-9A-Z]{5}$/.test(err.code)) {
    const constraint = typeof err.constraint === "string" && /^[A-Za-z0-9_]{1,63}$/.test(err.constraint)
      ? `:${err.constraint}`
      : "";
    return `${err.code}${constraint}`;
  }
  return "exception";
}

/** What a V8 stack frame line looks like: "at fn (file:1:2)", "at file:1:2", "at async fn (file:1:2)", "at <anonymous>". */
const FRAME = /^at (?:async )?(?:new )?(?:[^\n]*? \()?(?:[^\s()]+:\d+:\d+|<anonymous>)\)?$/;

/**
 * The first `max` stack frames of a thrown error, joined with " | ", for the server log: never any of its message.
 * A stack opens with the message, which may span lines (an API error carrying its JSON body, a database error with
 * a row in it) and so may hold a line that starts with "at ". Only the frames after the message count: the lines at
 * the end of the stack that are shaped as frames, and none that is a line of the message itself.
 */
export function stackFrames(e: unknown, max = 3): string {
  if (!(e instanceof Error) || !e.stack) return "";
  const lines = e.stack.split("\n").map((l) => l.trim());
  let start = lines.length;
  while (start > 0 && FRAME.test(lines[start - 1])) start--;
  const message = e.message.split("\n").map((l) => l.trim());
  return lines.slice(start).filter((l) => !message.includes(l)).slice(0, max).join(" | ");
}
