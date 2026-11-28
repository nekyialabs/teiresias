// What the terminal shows (slice S8b): the wordmark and its star field, colour only where it is wanted, motion only on
// a terminal and never for long, and the plain text of the end of `init`, `status` and `setup-code` held word for word.
// Nothing here starts a program or touches a real home.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BANNER,
  I_DOTS,
  PLAIN,
  SPINNER,
  Steps,
  WIDTH,
  WORD,
  WORD_LEFT,
  box,
  lookOf,
  TIME_COLUMN,
  okLine,
  okLines,
  paint,
  timeLabel,
  visible,
  wordmark,
  type Look,
} from "../src/cli/art";
import { main } from "../src/cli/index";
import * as m from "../src/cli/messages";
import { APP_VERSION } from "../src/shared/constants";

const ESC = String.fromCharCode(27);
const COLOUR: Look = { tty: true, color: true, motion: true };
const where = { local: "http://127.0.0.1:8797/", hosts: ["mind.example.ts.net"] };

/** Every character is printable ASCII (a line is text; line breaks are the caller's). */
const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

// ─── colour and motion are decided from the terminal and the environment ───────────────────────────────

test("look: colour only on a terminal with neither NO_COLOR nor CI, motion only on a terminal that is not dumb", () => {
  assert.deepEqual(lookOf({}, false), PLAIN, "a pipe gets neither");
  assert.deepEqual(lookOf({ TERM: "xterm-256color" }, false), PLAIN);
  assert.deepEqual(lookOf({}, true), { tty: true, color: true, motion: true });
  assert.deepEqual(lookOf({ NO_COLOR: "1" }, true), { tty: true, color: false, motion: true });
  assert.deepEqual(lookOf({ CI: "true" }, true), { tty: true, color: false, motion: true });
  assert.deepEqual(lookOf({ TERM: "dumb" }, true), { tty: true, color: false, motion: false });
  assert.equal(lookOf({ NO_COLOR: "" }, true).color, true, "an empty NO_COLOR is not set (no-color.org)");
});

// ─── the wordmark ───────────────────────────────────────────────────────────────────────────────────────────

test("wordmark: the rows are the ones Maud picked, in the banner as well, and everything is ASCII within 80 columns", () => {
  assert.equal(WORD.length, 5);
  WORD.forEach((row, i) => assert.equal(BANNER[2 + i].slice(WORD_LEFT).trimEnd().startsWith(row.trimEnd()), true, `row ${i}`));
  assert.equal(BANNER.length, 10);
  assert.equal(BANNER[8].trim(), "a home for an AI mind's memory");
  for (const row of [...WORD, ...BANNER]) {
    assert.equal(isAscii(row), true, row);
    assert.ok(row.length <= 80, row);
  }
  // A "." or a "*" in the banner is a star; the letters never use either, so the motion can tell them apart.
  for (const row of WORD) assert.equal(/[.*]/.test(row), false);
  assert.equal(/[.*]/.test(BANNER[8]), false);
});

test("wordmark: the i-dots are the tittles, and with colour they are the only amber", () => {
  for (const [r, c] of I_DOTS) assert.notEqual(WORD[r][c], " ", `[${r},${c}]`);
  const lit = wordmark(COLOUR, true);
  const amber = lit.join("\n").split(`${ESC}[33m`).length - 1;
  assert.equal(amber, I_DOTS.length, "eight characters are amber");
  assert.equal(lit.join("\n").includes(`${ESC}[33m_${ESC}[0m`), true);
  assert.deepEqual(wordmark(COLOUR, false).filter((l) => l.includes(`${ESC}[33m`)), [], "unlit, nothing is amber");
  assert.deepEqual(wordmark(PLAIN, true), WORD.map((row) => " ".repeat(WORD_LEFT) + row.trimEnd()), "plain: the rows, as they are");
  assert.equal(visible(wordmark(COLOUR, true).join("\n")), wordmark(PLAIN, true).join("\n"), "colour changes nothing but colour");
});

// ─── the working line ───────────────────────────────────────────────────────────────────────────────────────

test("steps: off a terminal nothing moves, no timer starts, and a step is one ok line with its time", () => {
  const lines: string[] = [];
  let clock = 0;
  let timers = 0;
  const timer = { set: () => { timers += 1; return 1; }, clear: () => undefined };
  // Even if a raw writer were given, a look without motion does not use it.
  const steps = new Steps({ line: (t) => lines.push(t), raw: () => assert.fail("no raw writing"), now: () => clock }, PLAIN, timer);
  steps.begin("Making the database");
  clock = 3200;
  steps.done("Made the database");
  assert.equal(timers, 0, "no timer");
  assert.deepEqual(lines, [okLine(PLAIN, "Made the database", 3200)]);
  assert.match(lines[0], /^ {2}ok Made the database {2,}3\.2s$/);
});

test("steps: on a terminal one line is rewritten with a carriage return (an ASCII spinner), never an escape sequence, and is cleared", () => {
  const raw: string[] = [];
  const lines: string[] = [];
  let ticks: (() => void) | null = null;
  let cleared = 0;
  let clock = 1000;
  const timer = { set: (fn: () => void) => { ticks = fn; return 7; }, clear: (h: unknown) => { assert.equal(h, 7); cleared += 1; } };
  const look = lookOf({ NO_COLOR: "1" }, true);
  const steps = new Steps({ line: (t) => lines.push(t), raw: (t) => raw.push(t), now: () => clock }, look, timer);
  steps.begin("Laying out the house");
  ticks!();
  ticks!();
  clock = 2500;
  steps.done("Laid out the house");
  assert.equal(cleared, 1, "the timer is stopped");
  assert.ok(raw.length >= 4);
  assert.ok(raw[0].startsWith("\r") && raw[0].includes("Laying out the house"));
  for (const t of raw) {
    assert.equal(t.includes(ESC), false, "a rewriting line needs no escape sequence");
    assert.equal(isAscii(t.replace(/\r/g, "")), true);
  }
  assert.ok(SPINNER.every((s) => s.length === 1 && isAscii(s)));
  assert.match(raw[raw.length - 1], /^\r {5,}\r$/, "the working line is wiped before the ok line is written");
  assert.deepEqual(lines, [okLine(look, "Laid out the house", 1500)]);
  // A step that fails is wiped too.
  steps.begin("Again");
  steps.stop();
  assert.equal(cleared, 2);
});

test("lines: a time ends at the same column, whatever the text, and a long text still leaves a gap", () => {
  const a = okLine(PLAIN, "Short", 1200);
  const b = okLine(PLAIN, "A rather longer thing that was done", 40);
  assert.equal(a.length, b.length);
  assert.ok(a.endsWith("1.2s") && b.endsWith("<0.1s"));
  // What does not fit goes under it, indented to the text: the ok line itself is never made longer than the column.
  const [first, second] = okLines(PLAIN, "Made the house", 40, "C:\\Users\\ada\\AppData\\Local\\Teiresias");
  assert.ok(first.length <= TIME_COLUMN);
  assert.equal(second, "     C:\\Users\\ada\\AppData\\Local\\Teiresias");
  assert.deepEqual(okLines(PLAIN, "Linked it", null), ["  ok Linked it"]);
  assert.equal(timeLabel(12_400), "12s");
  assert.equal(timeLabel(950), "1.0s");
});

test("box: ASCII only, every line the same width", () => {
  const lines = box(COLOUR, [paint(COLOUR, "amber", "Code   K7QM-2XVA-9BDT"), "short"], 30);
  assert.equal(new Set(lines.map((l) => visible(l).length)).size, 1);
  assert.equal(isAscii(visible(lines.join("\n")).replace(/\n/g, "")), true);
  assert.match(visible(lines[0]), /^\+-+\+$/);
});

// ─── the plain text, word for word ──────────────────────────────────────────────────────────────────────

const INIT_END = `
            ______     _                _
           /_  __/__  (_)_______  _____(_)___ ______
            / / / _ \\/ / ___/ _ \\/ ___/ / __ \`/ ___/
           / / /  __/ / /  /  __(__  ) / /_/ (__  )
          /_/  \\___/_/_/   \\___/____/_/\\__,_/____/

  +--------------------------------------------------------------+
  | The house is ready.                                          |
  |                                                              |
  | Open   http://127.0.0.1:8797/                                |
  | Also   mind.example.ts.net                                   |
  | Code   K7QM-2XVA-9BDT                                        |
  |                                                              |
  | The dashboard asks for this code once, so only someone at    |
  | this computer can set the house password.                    |
  +--------------------------------------------------------------+

  teiresias start             run it now
  teiresias service install   start it whenever this computer starts`;

const STATUS_RUNNING = `  Teiresias ${APP_VERSION}  running (process 4242)

  Setup     waiting for a password
  Code      K7QM-2XVA-9BDT
  Open      http://127.0.0.1:8797/
            and type the code there, once, with the password
  Also      mind.example.ts.net (other names the dashboard answers to)

  Listens   127.0.0.1:8797 (this computer only)
  Allowed   mind.example.ts.net
  Database  127.0.0.1:54400, answering
  Check     half-hourly: ok, last fully done at 2026-11-01T11:00:00Z
  Home      /home/u/.local/share/teiresias`;

const SETUP_CODE_NEW = `  ok Made a new code. Any earlier one no longer works.
  Code      K7QM-2XVA-9BDT
  Open      http://127.0.0.1:8797/
            and type the code there, once, with the password
  Also      mind.example.ts.net (other names the dashboard answers to)`;

const status = {
  home: "/home/u/.local/share/teiresias",
  running: { pid: 4242, url: "http://127.0.0.1:8797/" },
  database: { port: 54400, up: true },
  tick: { state: "ok", lastOkAt: "2026-11-01T11:00:00Z" },
  noAnswer: false,
  setup: { passwordSet: false, state: "ready", code: "K7QM2XVA9BDT", usedAt: null },
  houseFileProblem: null,
  where,
} as const;

test("the end of init, plain: the wordmark, the card with the address and the code, the two next steps", () => {
  assert.equal(m.initReady(PLAIN, { code: "K7QM2XVA9BDT", passwordSet: false, where }).join("\n"), INIT_END);
});

test("status, plain: aligned rows, the code on a row of its own", () => {
  assert.equal(m.statusLines(PLAIN, status).join("\n"), STATUS_RUNNING);
});

test("setup-code, plain: what was done, then the code and where to type it", () => {
  assert.equal(m.codeMade(PLAIN, "K7QM2XVA9BDT", where).join("\n"), SETUP_CODE_NEW);
});

test("every line of init's end, status, setup-code and doctor is ASCII and fits in 80 columns, in colour and out of it", () => {
  const checks = [
    { id: "home", status: "ok", line: "Home: set up in /home/u/.local/share/teiresias." },
    { id: "postgres", status: "ok", line: "Postgres 16.4 is present (/opt/teiresias/postgres)." },
    { id: "port", status: "warn", line: "Port: 8797, kept for the server, is in use by something else. Teiresias will pick another free port when it starts, so this needs nothing unless you want the old one back." },
    { id: "tz", status: "fail", line: "Time zone: \"Mars/Olympus\" in the settings is not a time zone name. Set MIND_TIMEZONE in the settings file to a name like Europe/London." },
  ] as const;
  for (const look of [PLAIN, COLOUR]) {
    const all = [
      ...m.initReady(look, { code: "K7QM2XVA9BDT", passwordSet: false, where }),
      ...m.initReady(look, { code: null, passwordSet: false, where: { local: null, folder: "/srv/mind" } }),
      ...m.initReady(look, { code: null, passwordSet: true, where }),
      ...m.initAlready(look, "/home/u/.local/share/teiresias", { passwordSet: false, state: "ready", code: "K7QM2XVA9BDT", usedAt: null }, where),
      ...m.statusLines(look, status),
      ...m.statusLines(look, { ...status, running: null, database: null, tick: null, setup: { passwordSet: true, state: "used", code: null, usedAt: "2026-11-01T11:00:00Z" } }),
      ...m.statusLines(look, { ...status, running: null, setup: null, houseFileProblem: "The file that holds the house password (house.json in the home) cannot be read, so nothing was changed." }),
      ...m.statusLines(look, { ...status, setup: { passwordSet: false, state: "none", code: null, usedAt: null } }),
      ...m.codeMade(look, "K7QM2XVA9BDT", where),
      ...m.codeShown(look, "K7QM2XVA9BDT", { local: null, folder: "/srv/mind" }),
      ...m.doctorLines(look, checks, "Something above needs fixing."),
      ...m.nextSteps(look),
    ];
    for (const line of all) {
      const seen = visible(line);
      assert.equal(isAscii(seen), true, JSON.stringify(seen));
      assert.ok(seen.length <= 80, `${seen.length} columns: ${seen}`);
      assert.ok(seen.length <= WIDTH + 4, seen);
    }
  }
});

test("init's step lines fit in 80 columns, with a Windows path under the line that names it, in colour and out of it", () => {
  const home = "C:\\Users\\ada\\AppData\\Local\\Teiresias";
  const config = `${home}\\config\\teiresias.env`;
  const steps = [
    ["resume", m.INIT_STEPS.resume],
    [m.INIT_STEPS.home.done, home], [m.INIT_STEPS.settings, config], [m.INIT_STEPS.cluster.done, undefined],
    [m.INIT_STEPS.mind.done(41, 41), undefined], [m.INIT_STEPS.mind.done(2, 41), undefined],
    [m.INIT_STEPS.home.doing, undefined], [m.INIT_STEPS.cluster.doing, undefined], [m.INIT_STEPS.mind.doing, undefined],
  ] as const;
  for (const look of [PLAIN, COLOUR]) {
    for (const [what, detail] of steps) {
      if (what === "resume") {
        assert.ok(`  ${detail}`.length <= 80, String(detail));
        continue;
      }
      const [line, under] = okLines(look, what, 12_345, detail);
      assert.ok(visible(line).length <= 80, `${visible(line).length} columns: ${visible(line)}`);
      if (under) assert.equal(visible(under), `     ${detail}`);
      // The working line, as it is drawn while a step goes on, fits too (a spinner and two spaces).
      assert.ok(`  | ${what}`.length <= 80, what);
    }
  }
});

test("colour changes nothing but colour: stripped, it is the plain text; and the code is amber", () => {
  assert.equal(visible(m.initReady(COLOUR, { code: "K7QM2XVA9BDT", passwordSet: false, where }).join("\n")), INIT_END);
  assert.equal(visible(m.statusLines(COLOUR, status).join("\n")), STATUS_RUNNING);
  assert.equal(visible(m.codeMade(COLOUR, "K7QM2XVA9BDT", where).join("\n")), SETUP_CODE_NEW);
  for (const lines of [m.statusLines(COLOUR, status), m.codeMade(COLOUR, "K7QM2XVA9BDT", where), m.initReady(COLOUR, { code: "K7QM2XVA9BDT", passwordSet: false, where })]) {
    assert.ok(lines.join("\n").includes(`${ESC}[33mK7QM-2XVA-9BDT${ESC}[0m`), "the code is amber");
  }
});

test("without colour there is no escape sequence anywhere in what the commands print", () => {
  const plain = [
    ...m.initReady(PLAIN, { code: "K7QM2XVA9BDT", passwordSet: false, where }), ...m.statusLines(PLAIN, status), ...m.codeMade(PLAIN, "K7QM2XVA9BDT", where),
    ...m.doctorLines(PLAIN, [{ id: "home", status: "ok", line: "Home: fine." }], "Fine."), ...m.nextSteps(PLAIN),
    ...BANNER, ...wordmark(PLAIN, true),
  ];
  for (const line of plain) assert.equal(line.includes(ESC), false, JSON.stringify(line));
});

// ─── through the command ────────────────────────────────────────────────────────────────────────────────────

async function setupCodeWith(env: Record<string, string>, tty: boolean): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), "cli-output-"));
  try {
    const folder = path.join(root, "server-data");
    mkdirSync(folder);
    const out: string[] = [];
    const code = await main(["setup-code", "--new"], {
      env: { LOCAL_MIND_DATA_DIR: folder, ...env },
      scriptPath: path.resolve("src/cli/bin.ts"),
      io: { out: (line) => out.push(line), err: (line) => out.push(line), tty },
    });
    assert.equal(code, 0, out.join("\n"));
    return out.join("\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the command writes colour only to a terminal that wants it: a pipe, NO_COLOR and CI get the plain text", async () => {
  assert.equal((await setupCodeWith({}, false)).includes(ESC), false, "not a terminal");
  assert.equal((await setupCodeWith({ NO_COLOR: "1" }, true)).includes(ESC), false, "NO_COLOR");
  assert.equal((await setupCodeWith({ CI: "true" }, true)).includes(ESC), false, "CI");
  assert.equal((await setupCodeWith({ TERM: "dumb" }, true)).includes(ESC), false, "TERM=dumb");
  const coloured = await setupCodeWith({}, true);
  assert.ok(coloured.includes(`${ESC}[33m`), "a terminal gets the amber code");
  assert.match(visible(coloured), /^ {2}Code {6}[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/m);
});
