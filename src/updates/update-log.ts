/**
 * The log of one update: updates/<time>-<from>-to-<to>.log in the home. Each step, how long it took and, when something
 * failed, what Postgres or the operating system said, as it came.
 *
 * Nothing from inside a mind goes in it. A mind's name or slug is fine; what a mind wrote is not. The one way such words
 * could arrive is in an error: Postgres puts the offending row or value in the DETAIL and CONTEXT of a message, and some
 * messages carry the value itself ("invalid input syntax for type integer: "..."). So an error is cleaned before it is
 * written (scrub below), and a test (tests/updates-log.test.ts) puts words a mind wrote into a database whose change fails
 * and checks they are not in the log. `teiresias update --log` prints the last log; "Copy the details" copies the same text.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { logNames, updatesDirOf } from "./files";

/** The longest an error is kept. */
const MAX_ERROR = 600;

/**
 * Postgres's own words for an error, without what could be a mind's. Keeps the severity-less message and the SQLSTATE; keeps
 * the table, column and constraint names (the schema, not the data); keeps the DETAIL only for the kinds of error whose detail
 * names the schema (syntax and access, resources, the file system, a connection), and leaves it out where it can hold a value.
 */
export interface DatabaseWords {
  message: string;
  code?: string;
  detail?: string;
  hint?: string;
  table?: string;
  column?: string;
  constraint?: string;
  schema?: string;
}

/** SQLSTATE classes whose DETAIL is about the schema or the server and not about a row. */
const DETAIL_IS_SAFE = new Set(["08", "0A", "3D", "3F", "42", "53", "54", "55", "57", "58", "F0", "HV", "P0", "XX"]);

/** A message that quotes the value it could not accept: the part before the colon is the error, what follows is the value. */
const QUOTES_A_VALUE = /^(invalid input (syntax|value)|invalid byte sequence|invalid regular expression|invalid escape|invalid (json|xml|jsonb)|malformed|value too long|integer out of range|numeric field overflow|date\/time field|invalid .*(literal|format)|could not convert|cannot cast|bigint out of range|smallint out of range|division by zero|array value must|missing dimension|extra data after|syntax error in)/i;

export function scrub(words: DatabaseWords): string {
  let message = words.message.replace(/\r/g, "").split("\n")[0];
  const klass = words.code?.slice(0, 2);
  if (klass === "22" || QUOTES_A_VALUE.test(message)) {
    const colon = message.indexOf(": ");
    if (colon > 0) message = `${message.slice(0, colon)} (the value is left out)`;
  }
  const parts = [`ERROR: ${message}`];
  const where = [words.table ? `table ${words.table}` : "", words.column ? `column ${words.column}` : "", words.constraint ? `constraint ${words.constraint}` : ""].filter(Boolean);
  if (where.length) parts.push(`(${where.join(", ")})`);
  if (words.code) parts.push(`[SQLSTATE ${words.code}]`);
  let out = parts.join(" ");
  if (words.detail) {
    if (klass && DETAIL_IS_SAFE.has(klass)) out += `\nDETAIL: ${words.detail.replace(/\r/g, "").split("\n")[0]}`;
    else out += "\nDETAIL: left out (for this kind of error it can quote a row)";
  }
  if (words.hint && klass && DETAIL_IS_SAFE.has(klass)) out += `\nHINT: ${words.hint.replace(/\r/g, "").split("\n")[0]}`;
  return out.length > MAX_ERROR ? `${out.slice(0, MAX_ERROR - 1)}…` : out;
}

/**
 * One line of what a program said (the house's last words when it would not start), cleaned the way a database error is: a message that
 * quotes the value it could not accept loses the value, anything inside quotes is left out (it may be a row, a path or a name a mind
 * wrote), and the line is cut short. What is left is the kind of thing that went wrong.
 */
export function scrubLine(line: string): string {
  let message = line.replace(/\r/g, "").split("\n")[0].trim();
  if (QUOTES_A_VALUE.test(message)) {
    const colon = message.indexOf(": ");
    if (colon > 0) message = `${message.slice(0, colon)} (the value is left out)`;
  }
  message = message.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "(left out)");
  return message.length > 200 ? `${message.slice(0, 199)}…` : message;
}

/**
 * What an error says, as the log may keep it. A database error (it has a SQLSTATE `code` of five characters) is cleaned by
 * `scrub`; an operating system error is its code, call and (when it has one) the name of the file; anything else is its
 * first line, cut. The migration runner wraps a database error's message in its own sentence ("0005_x.sql failed and was rolled
 * back: ..."): that sentence names a migration file, which is the program's and not a mind's, and what follows the colon is the
 * message, which is scrubbed as one.
 */
export function wordsOf(error: unknown): string {
  if (!(error instanceof Error)) return "an error that is not an Error";
  const e = error as Error & Partial<DatabaseWords> & { syscall?: string; path?: string; errno?: number };
  // A database error carries a five-character SQLSTATE; an operating system error a code that begins with E (no SQLSTATE class does).
  if (typeof e.code === "string" && /^[0-9A-DF-Z][0-9A-Z]{4}$/.test(e.code)) {
    return scrub({ message: e.message, code: e.code, detail: e.detail, hint: e.hint, table: e.table, column: e.column, constraint: e.constraint, schema: e.schema });
  }
  if (typeof e.code === "string" && /^E[A-Z0-9]+$/.test(e.code)) {
    // Either separator ends the folder: a Windows path read on another system (a log copied off a house) keeps no folder either.
    const file = e.path ? ` ${path.win32.basename(e.path)}` : "";
    return `${e.code}: ${e.syscall ?? "operation"} failed${file}`;
  }
  // The migration runner's own sentence: "<file> failed and was rolled back: <what Postgres said>".
  const wrapped = /^(\S+\.sql failed(?: and was rolled back)?): ([\s\S]*)$/.exec(e.message);
  if (wrapped) return `${wrapped[1]}: ${scrub({ message: wrapped[2] })}`;
  const first = e.message.replace(/\r/g, "").split("\n")[0];
  return first.length > MAX_ERROR ? `${first.slice(0, MAX_ERROR - 1)}…` : first;
}

export function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** updates/<time>-<from>-to-<to>.log */
export function logFileName(startedMs: number, from: string, to: string): string {
  return `${stamp(startedMs)}-${from}-to-${to}.log`;
}

export class UpdateLog {
  readonly file: string;

  constructor(home: string, startedMs: number, from: string, to: string, private readonly now: () => number = Date.now) {
    mkdirSync(updatesDirOf(home), { recursive: true, mode: 0o700 });
    this.file = path.join(updatesDirOf(home), logFileName(startedMs, from, to));
  }

  /** One line: the time, what it is about, and what happened. */
  line(about: string, text: string): void {
    const when = new Date(this.now()).toISOString();
    const flat = text.replace(/\r/g, "").split("\n");
    for (const [index, part] of flat.entries()) {
      appendFileSync(this.file, `${index === 0 ? when : " ".repeat(when.length)} ${index === 0 ? about.padEnd(10) : " ".repeat(10)} ${part}\n`, { mode: 0o600 });
    }
  }
}

/** The text of the last update's log, or null when there has been none. */
export function lastLog(home: string): { name: string; text: string } | null {
  const names = logNames(home);
  const name = names[names.length - 1];
  if (!name) return null;
  try {
    return { name, text: readFileSync(path.join(updatesDirOf(home), name), "utf8") };
  } catch {
    return null;
  }
}
