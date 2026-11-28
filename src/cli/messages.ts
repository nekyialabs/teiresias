/**
 * What `teiresias init`, `status`, `setup-code` and `doctor` print, in one place, so the way it looks can be redone
 * here and nowhere else. Every function returns lines; the command writes them one by one to its output. How things
 * are drawn (colour, the wordmark, the box, the aligned rows) is in art.ts; the words are here.
 *
 * Plain ASCII, never wider than 80 columns. With the plain look (a pipe, a log, NO_COLOR, CI) there is no escape
 * sequence anywhere, and the lines read the same in a file or to a screen reader. The setup code is on a row of its
 * own, after the word "Code", and can be found by eye or by a script (`grep -oE
 * '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}'`). tests/cli-output.test.ts holds the plain output.
 */
import { showCode } from "../house/setup-code";
import { APP_VERSION } from "../shared/constants";
import { WIDTH, box, paint, rows, wordmark, wrap, type Look, type Row } from "./art";

/** Where to open the dashboard: the address on this computer, and any other name the house answers to. */
export interface SetupAddress {
  /** http://127.0.0.1:8797/ . Null for a server started another way, whose address this command cannot know. */
  local: string | null;
  /** The folder the code is for, said when it is not the installed home (a server named by LOCAL_MIND_DATA_DIR). */
  folder?: string;
  /** Names added with `teiresias hosts add` or `init --allowed-host`. */
  hosts?: readonly string[];
}

export interface CodeFacts {
  passwordSet: boolean;
  state: "none" | "ready" | "used" | "damaged";
  code: string | null;
  /** An ISO time. */
  usedAt: string | null;
}

const OTHER_SERVER = "the dashboard of the server that uses this folder";

/** The rows that say where the dashboard is, and then what to do there; the other names it answers to come last. */
function openRows(where: SetupAddress, then: string): Row[] {
  const list: Row[] = [where.local ? { key: "Open", value: where.local, tone: "blue" } : { key: "Open", value: OTHER_SERVER }, { key: "", value: then }];
  if (where.hosts && where.hosts.length > 0) list.push({ key: "Also", value: `${where.hosts.join(", ")} (other names the dashboard answers to)` });
  return list;
}

const TYPE_IT = "and type the code there, once, with the password";

const dateOf = (iso: string): string => iso.slice(0, 10);

/**
 * What the setup code adds to `status` and to the end of `init`: nothing for a house that has a password and never
 * had a code; "done" for one whose code was used; otherwise that the house waits for a password, and the code.
 */
export function setupRows(facts: CodeFacts, where: SetupAddress): Row[] {
  if (facts.passwordSet) {
    return facts.usedAt ? [{ key: "Setup", value: `done; the setup code was used on ${dateOf(facts.usedAt)} and is gone` }] : [];
  }
  const waiting: Row = { key: "Setup", value: "waiting for a password", tone: "amber" };
  if (facts.state === "ready" && facts.code) {
    return [
      waiting,
      { key: "Code", value: showCode(facts.code), tone: "amber" },
      ...openRows(where, TYPE_IT),
    ];
  }
  if (facts.state === "damaged") {
    return [waiting, { key: "Code", value: "the setup code file cannot be read. `teiresias setup-code --new` makes a new one." }];
  }
  return [waiting, { key: "Code", value: "there is no setup code yet. `teiresias setup-code --new` makes one." }];
}

// ─── init ──────────────────────────────────────────────────────────────────────

/** The steps `init` takes, as they are said while working (`doing`) and once done (`done`). */
export const INIT_STEPS = {
  resume: "Setting up was started here before; carrying on from where it stopped.",
  home: { doing: "Making the house", done: "Made the house" },
  settings: "Wrote its settings, with new keys for what needs one (private)",
  cluster: { doing: "Making the database (this can take a minute)", done: "Made the database" },
  mind: {
    doing: "Making the first mind's database and laying out the house",
    done: (applied: number, total: number): string =>
      applied === total ? `Made the first mind's database and laid out the house (${total} steps)` : `Made the first mind's database (${applied} of ${total} steps were new)`,
  },
} as const;

export interface InitEnd {
  /** The setup code, when there is one to show. */
  code: string | null;
  /** The house already has a password (so there is no code). */
  passwordSet: boolean;
  where: SetupAddress;
}

const CODE_SENTENCE = "The dashboard asks for this code once, so only someone at this computer can set the house password.";
const NO_CODE_SENTENCE = "The house password is already set, so there is no setup code.";
const NEEDS_CODE_SENTENCE = "This house has no password and no setup code yet. `teiresias setup-code --new` makes one.";

/** The two lines that say what to do next. */
export function nextSteps(look: Look): string[] {
  const line = (command: string, what: string): string => `  ${paint(look, "bright", command.padEnd(28))}${paint(look, "dim", what)}`;
  return [line("teiresias start", "run it now"), line("teiresias service install", "start it whenever this computer starts")];
}

/** The end of a fresh `init`: the wordmark with its i-dots lit, the card, and the two next steps. */
export function initReady(look: Look, end: InitEnd): string[] {
  const inner = 60;
  const body: string[] = [paint(look, "bright", "The house is ready."), ""];
  const open = end.where.local ? paint(look, "blue", end.where.local) : OTHER_SERVER;
  body.push(`${paint(look, "dim", "Open".padEnd(7))}${open}`);
  if (end.where.hosts && end.where.hosts.length > 0) body.push(`${paint(look, "dim", "Also".padEnd(7))}${end.where.hosts.join(", ")}`);
  if (end.code) body.push(`${paint(look, "dim", "Code".padEnd(7))}${paint(look, "amber", showCode(end.code))}`);
  body.push("");
  const sentence = end.code ? CODE_SENTENCE : end.passwordSet ? NO_CODE_SENTENCE : NEEDS_CODE_SENTENCE;
  body.push(...wrap(sentence, inner).map((l) => paint(look, "dim", l)));
  return ["", ...wordmark(look, true), "", ...box(look, body, inner).map((l) => `  ${l}`), "", ...nextSteps(look)];
}

/** `init` on a home that was set up already: nothing was changed; the code is shown again if it is still waiting. */
export function initAlready(look: Look, dataDir: string, facts: CodeFacts | null, where: SetupAddress): string[] {
  const out = wrap(`Teiresias is already set up in ${dataDir}. Nothing was changed.`, WIDTH);
  const list = facts ? setupRows(facts, where) : [];
  if (list.length > 0) out.push("", ...rows(look, list));
  return out;
}

export const NO_CODE_NEEDED_AFTER_INIT = NO_CODE_SENTENCE;

// ─── status ────────────────────────────────────────────────────────────────────

export interface StatusFacts {
  home: string;
  running: { pid: number; url: string } | null;
  /** The database: its port and whether it answered, "own" for one the person runs, or null when it was not asked. */
  database: { port: number; up: boolean } | "own" | null;
  tick: { state: string; lastOkAt: string | null } | null;
  /** It is running but did not answer on its address. */
  noAnswer: boolean;
  /** The setup facts, or null for a house that is not set up in a way that has any. */
  setup: CodeFacts | null;
  /** house.json cannot be read: said in place of the setup rows. */
  houseFileProblem: string | null;
  where: SetupAddress;
}

/** `status`: a header, then what needs doing, then the facts, as aligned rows. */
export function statusLines(look: Look, f: StatusFacts): string[] {
  const state = f.running ? paint(look, "green", `running (process ${f.running.pid})`) : paint(look, "dim", "not running");
  const out = [`  ${paint(look, "bright", `Teiresias ${APP_VERSION}`)}  ${state}`, ""];
  const setup = f.houseFileProblem ? [{ key: "Setup", value: f.houseFileProblem, tone: "amber" as const }] : f.setup ? setupRows(f.setup, f.where) : [];
  if (setup.length > 0) out.push(...rows(look, setup), "");
  const facts: Row[] = [];
  if (f.running) {
    const host = f.running.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
    facts.push({ key: "Listens", value: `${host} (this computer only)` });
    if (f.where.hosts && f.where.hosts.length > 0) facts.push({ key: "Allowed", value: f.where.hosts.join(", ") });
    if (f.database === "own") facts.push({ key: "Database", value: "one of your own" });
    else if (f.database) facts.push({ key: "Database", value: `127.0.0.1:${f.database.port}, ${f.database.up ? "answering" : "not answering"}`, tone: f.database.up ? undefined : "red" });
    if (f.tick) facts.push({ key: "Check", value: `half-hourly: ${f.tick.state}${f.tick.lastOkAt ? `, last fully done at ${f.tick.lastOkAt}` : ", no round done yet"}` });
    if (f.noAnswer) facts.push({ key: "Check", value: "it is running but did not answer on its address just now" });
  }
  facts.push({ key: "Home", value: f.home });
  out.push(...rows(look, facts));
  return out;
}

// ─── setup-code ────────────────────────────────────────────────────────────────

const houseRow = (where: SetupAddress): Row[] => (where.folder ? [{ key: "House", value: where.folder }] : []);

/** `setup-code` without --new. */
export function codeShown(look: Look, code: string, where: SetupAddress): string[] {
  return rows(look, [
    ...houseRow(where),
    { key: "Code", value: showCode(code), tone: "amber" },
    ...openRows(where, TYPE_IT),
  ]);
}

/** `setup-code --new`. */
export function codeMade(look: Look, code: string, where: SetupAddress): string[] {
  return [`  ${paint(look, "dim", "ok")} Made a new code. Any earlier one no longer works.`, ...codeShown(look, code, where)];
}

export const CODE_NONE = "There is no setup code. `teiresias setup-code --new` makes one.";
/** The password is set, and the code was used (on this date, if the file says). */
export const CODE_USED = (usedAt: string | null): string =>
  `The setup code was used${usedAt ? ` on ${dateOf(usedAt)}` : ""}, and the house password is set, so there is nothing to show.`;
/** The password is set and there never was a code: a house set up before the code existed. */
export const CODE_NEVER_HAD_ONE = "This house has a password and never had a setup code (it was set up before there was one), so there is nothing to show.";
/** The password is set, and the code file cannot be read: it is of no use to anyone now, but it is said. */
export const CODE_FILE_UNREADABLE_BUT_SET = "The house password is set, so no setup code is needed. (The setup code file cannot be read; it can be deleted.)";
export const CODE_NO_FOLDER = (dir: string): string => `There is no folder ${dir} (LOCAL_MIND_DATA_DIR). Use the folder the server keeps the house in.`;
export const CODE_REFUSED_PASSWORD_SET = "The house password is already set, so no setup code can be made. To change the password, sign in to the dashboard and change it there.";
export const CODE_DAMAGED = "The setup code file cannot be read. `teiresias setup-code --new` replaces it.";
export const CODE_NOT_SET_UP =
  'Teiresias is not set up in this folder. Run "teiresias init" first. For a server started another way (npm run local:start), run this with LOCAL_MIND_DATA_DIR set to the folder the server uses.';

// ─── doctor ────────────────────────────────────────────────────────────────────

export interface DoctorLine {
  id: string;
  status: "ok" | "warn" | "fail";
  line: string;
}

const DOCTOR_KEYS: Record<string, string> = { postgres: "Postgres", pgvector: "pgvector" };

/** A check's line, split into the thing checked ("Home") and what was found. Most lines begin "Thing: what"; two do not. */
export function splitCheck(check: DoctorLine): { key: string; value: string } {
  const prefixed = /^([A-Z][A-Za-z ]{1,14}): (.+)$/s.exec(check.line);
  if (prefixed) return { key: prefixed[1], value: prefixed[2] };
  const key = DOCTOR_KEYS[check.id];
  if (key && check.line.startsWith(key)) return { key, value: check.line.slice(key.length).trim() };
  return { key: DOCTOR_KEYS[check.id] ?? "Check", value: check.line };
}

/** `doctor`: one row a check, the verdict first (ok, warn, FAIL), then the thing, then what was found and what to do. */
export function doctorLines(look: Look, checks: readonly DoctorLine[], summary: string): string[] {
  const out: string[] = [];
  const tag = { ok: paint(look, "green", "ok  "), warn: paint(look, "amber", "warn"), fail: paint(look, "red", "FAIL") } as const;
  const keyWidth = 12;
  const valueWidth = WIDTH - 2 - 4 - 2 - keyWidth;
  for (const check of checks) {
    const { key, value } = splitCheck(check);
    wrap(value, valueWidth).forEach((text, index) => {
      out.push(`  ${index === 0 ? tag[check.status] : "    "}  ${paint(look, "dim", (index === 0 ? key : "").padEnd(keyWidth))}${text}`);
    });
  }
  out.push("", `  ${summary}`);
  return out;
}
