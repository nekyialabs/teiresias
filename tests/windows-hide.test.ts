// Every program Teiresias starts is started hidden. On Windows a child process that is a console program opens a console
// window of its own unless it is asked not to (windowsHide), and one command here starts dozens of them (tasklist,
// cmd.exe, pg_ctl, initdb, postgres, pg_dump, pg_restore): a screen full of flashing terminals. This is a scan of the
// source, not a run, so that nothing can start a program without the option and nobody has to notice on a screen.
//
// It reads every .ts and .js/.mjs/.cjs file under src, scripts and tests (not a list of folders chosen by hand, which
// is how a test that started node with no option got through), and every .ps1 script in the repository.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const METHODS = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"];
const METHOD = METHODS.join("|");
const MODULE = `["'\`](?:node:)?child_process["'\`]`;

/** The text of the call that begins at `open` (the "(" after its name), to the matching ")". Strings and comments are not skipped: the calls scanned do not hold unbalanced brackets in them. */
function callText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** The text with `pattern`'s matches blanked (newlines kept, so line numbers hold), and what each match captured. */
function take(source: string, pattern: RegExp): { rest: string; groups: string[][] } {
  const groups: string[][] = [];
  const rest = source.replace(pattern, (whole, ...captured) => {
    groups.push(captured.slice(0, -2).map(String));
    return whole.replace(/[^\n]/g, " ");
  });
  return { rest, groups };
}

/** Does the file bring child_process in by any of the ways there are (single or double quotes, with or without node:, import, require, dynamic import)? */
export const startsPrograms = (source: string): boolean => new RegExp(`(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*|=\\s*require\\s*\\(\\s*)${MODULE}`).test(source);

/**
 * Every place in `source` where a program is started without `windowsHide: true`, or in a way the scan cannot read
 * (the function handed on instead of called, as in promisify(execFile)). Also counts the calls it did read.
 */
export function scanSource(source: string): { problems: string[]; calls: number } {
  const problems: string[] = [];
  let calls = 0;
  const lineOf = (text: string, index: number): number => text.slice(0, index).split("\n").length;
  const check = (text: string, index: number, open: number, what: string): void => {
    calls += 1;
    if (!/windowsHide:\s*true/.test(callText(text, open))) problems.push(`line ${lineOf(text, index)}: ${what}(…) has no windowsHide: true`);
  };

  let text = source;
  const namespaces = new Set<string>();
  const named = new Map<string, string>(); // local name -> method
  const parseNames = (list: string, separator: RegExp): void => {
    for (const item of list.split(",")) {
      const [from, to] = item.trim().split(separator).map((s) => s.trim());
      if (from && METHODS.includes(from)) named.set(to || from, from);
    }
  };

  let t = take(text, new RegExp(`import\\s+\\*\\s+as\\s+(\\w+)\\s+from\\s*${MODULE}\\s*;?`, "g"));
  t.groups.forEach(([ns]) => namespaces.add(ns));
  text = t.rest;
  t = take(text, new RegExp(`import\\s+(?!type\\b)(\\w+)\\s*(?:,\\s*\\{([^}]*)\\})?\\s*from\\s*${MODULE}\\s*;?`, "g"));
  t.groups.forEach(([ns, list]) => {
    namespaces.add(ns);
    if (list) parseNames(list, /\s+as\s+/);
  });
  text = t.rest;
  t = take(text, new RegExp(`import\\s+(?!type\\b)\\{([^}]*)\\}\\s*from\\s*${MODULE}\\s*;?`, "g"));
  t.groups.forEach(([list]) => parseNames(list, /\s+as\s+/));
  text = t.rest;
  t = take(text, new RegExp(`import\\s+(\\w+)\\s*=\\s*require\\s*\\(\\s*${MODULE}\\s*\\)\\s*;?`, "g"));
  t.groups.forEach(([ns]) => namespaces.add(ns));
  text = t.rest;
  t = take(text, new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*(?:await\\s+)?(?:require|import)\\s*\\(\\s*${MODULE}\\s*\\)\\s*;?`, "g"));
  t.groups.forEach(([ns]) => namespaces.add(ns));
  text = t.rest;
  t = take(text, new RegExp(`(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*(?:await\\s+)?(?:require|import)\\s*\\(\\s*${MODULE}\\s*\\)\\s*;?`, "g"));
  t.groups.forEach(([list]) => parseNames(list, /\s*:\s*/));
  text = t.rest;

  // require("child_process").spawn( … ): no name in between
  for (const m of text.matchAll(new RegExp(`(?:require|import)\\s*\\(\\s*${MODULE}\\s*\\)\\)?\\s*\\.(${METHOD})\\s*\\(`, "g"))) {
    check(text, m.index!, m.index! + m[0].length - 1, m[1]);
  }
  for (const ns of namespaces) {
    for (const m of text.matchAll(new RegExp(`(?<![\\w$.])${ns}\\.(${METHOD})(?![\\w$])(\\s*\\()?`, "g"))) {
      if (m[2]) check(text, m.index!, m.index! + m[0].length - 1, `${ns}.${m[1]}`);
      else problems.push(`line ${lineOf(text, m.index!)}: ${ns}.${m[1]} is used without being called here, so the scan cannot see its options`);
    }
  }
  for (const [local, method] of named) {
    for (const m of text.matchAll(new RegExp(`(?<![\\w$.])${local}(?![\\w$])(\\s*\\()?`, "g"))) {
      const before = text.slice(Math.max(0, m.index! - 1), m.index!);
      if (before === "." || /^\s*:/.test(text.slice(m.index! + local.length))) continue; // a property of some object
      if (m[1]) check(text, m.index!, m.index! + m[0].length - 1, method);
      else problems.push(`line ${lineOf(text, m.index!)}: ${method} (as ${local}) is used without being called here, so the scan cannot see its options`);
    }
  }
  return { problems, calls };
}

/** Every Start-Process in a PowerShell script that is not hidden (or run in this window). */
export function scanPowerShell(source: string): string[] {
  const problems: string[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i]) || !/\bStart-Process\b/i.test(lines[i].replace(/\s#.*$/, ""))) continue;
    let statement = lines[i];
    for (let j = i; /`\s*$/.test(lines[j] ?? "") && j + 1 < lines.length; j++) statement += ` ${lines[j + 1]}`;
    if (!/-WindowStyle\s+Hidden\b|-NoNewWindow\b/i.test(statement)) problems.push(`line ${i + 1}: Start-Process without -WindowStyle Hidden (or -NoNewWindow)`);
  }
  return problems;
}

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".git", ".pgproof"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

const SELF = path.resolve("tests/windows-hide.test.ts");
const SOURCES = [
  ...walk("src", (f) => /\.(ts|mts|cts|js|mjs|cjs)$/.test(f)),
  ...walk("scripts", (f) => /\.(ts|mts|cts|js|mjs|cjs)$/.test(f)),
  ...walk("tests", (f) => /\.(ts|mts|cts|js|mjs|cjs)$/.test(f)),
  ...walk("skills", (f) => /\.(ts|mts|cts|js|mjs|cjs)$/.test(f)),
].filter((f) => path.resolve(f) !== SELF);

test("windowsHide: every program started anywhere in src, scripts and tests is started hidden", () => {
  const problems: string[] = [];
  let calls = 0;
  let files = 0;
  for (const file of SOURCES) {
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    if (!startsPrograms(source)) continue;
    files += 1;
    const result = scanSource(source);
    calls += result.calls;
    for (const p of result.problems) problems.push(`${file}: ${p}`);
  }
  assert.deepEqual(problems, []);
  assert.ok(files >= 15 && calls >= 25, `the scan found the files and calls it should (${files} files, ${calls} calls)`);
});

test("windowsHide: every Start-Process in a PowerShell script of the repository is hidden", () => {
  const scripts = walk(".", (f) => f.endsWith(".ps1"));
  assert.ok(scripts.length >= 3, "the scan found the scripts");
  const problems: string[] = [];
  for (const file of scripts) for (const p of scanPowerShell(readFileSync(file, "utf8").replace(/\r\n/g, "\n"))) problems.push(`${file}: ${p}`);
  // These scripts run on a CI machine (or are the installer, which a person runs in their own window); the rule is applied to them all
  // anyway, since a script that is hidden there costs nothing and one that is not is the kind that floods a screen when run by hand.
  assert.deepEqual(problems, []);
});

test("windowsHide: Postgres is not 'detached' on Windows, which would leave it no console and open one window for each process it starts", () => {
  const source = readFileSync("src/install/postgres.ts", "utf8");
  for (const match of source.matchAll(/detached:\s*([^,\n]+)/g)) {
    assert.match(match[1], /process\.platform !== "win32"/, `detached must be off on Windows, and is: ${match[0]}`);
  }
  assert.ok(/detached:/.test(source), "the scan found it");
});

// The update (src/updates) is the one thing that has to be detached on Windows: its updater outlives the program that starts it, and so does
// the house it starts again, and libuv ends a child that is not detached when its parent ends. They are not Postgres, and everything they
// run in turn is started hidden (the scan above holds them to it).
const MUST_OUTLIVE_ITS_PARENT = new Set(["src/updates/runner.ts", "src/updates/house.ts", "src/updates/real-ops.ts"]);

test("windowsHide: nothing in the repository is started 'detached' without the same Windows guard", () => {
  const offenders: string[] = [];
  for (const file of SOURCES) {
    const source = readFileSync(file, "utf8");
    if (!startsPrograms(source)) continue;
    const allowed = MUST_OUTLIVE_ITS_PARENT.has(file.split(path.sep).join("/"));
    for (const match of source.matchAll(/detached:\s*([^,\n}]+)/g)) {
      if (allowed && /^true\b/.test(match[1])) continue;
      if (!/win32/.test(match[1]) && !/false/.test(match[1])) offenders.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("windowsHide: what is allowed to be detached starts everything hidden, and is the update's own", () => {
  for (const file of MUST_OUTLIVE_ITS_PARENT) {
    const source = readFileSync(file, "utf8");
    assert.ok(/detached: true/.test(source), file);
    const { problems } = scanSource(source);
    assert.deepEqual(problems, [], file);
  }
});

test("windowsHide: the scan knows an unhidden call when it sees one, however the module was brought in", () => {
  const bad: Record<string, string> = {
    "double quotes, node:": `import { spawn } from "node:child_process";\nspawn("tasklist", ["/FI", "x"], { stdio: "ignore" });`,
    "single quotes": `import { spawn } from 'child_process';\nspawn('tasklist', [], {});`,
    "no node: prefix": `import { execFileSync } from "child_process";\nexecFileSync("x", [], { stdio: "ignore" });`,
    "an alias": `import { execFile as run } from "node:child_process";\nrun("x", [], {});`,
    "a namespace import": `import * as cp from "node:child_process";\ncp.spawn("x", [], {});`,
    "a default import": `import cp from "node:child_process";\ncp.execFileSync("x");`,
    "require, namespace": `const cp = require("node:child_process");\ncp.spawnSync("x", [], {});`,
    "require, destructured": `const { spawn } = require('child_process');\nspawn("x");`,
    "require, destructured and renamed": `const { execSync: sh } = require("child_process");\nsh("x");`,
    "require inline": `require("node:child_process").execSync("x");`,
    "dynamic import": `const cp = await import("node:child_process");\ncp.fork("x.js");`,
    "TypeScript import =": `import cp = require("child_process");\ncp.exec("x");`,
    "template-literal quote": "const { spawn } = require(`node:child_process`);\nspawn('x');",
    "handed on, not called": `import { execFile } from "node:child_process";\nimport { promisify } from "node:util";\nconst run = promisify(execFile);`,
    "namespace member handed on": `import * as cp from "node:child_process";\nconst run = cp.spawn;`,
    "multi-line options without it": `import { spawn } from "node:child_process";\nspawn(\n  "x",\n  ["a"],\n  {\n    stdio: "ignore",\n  },\n);`,
  };
  for (const [what, source] of Object.entries(bad)) {
    assert.ok(startsPrograms(source), `${what}: seen as a file that starts programs`);
    assert.notEqual(scanSource(source).problems.length, 0, `${what}: should be caught`);
  }
  const good: Record<string, string> = {
    "named": `import { spawn } from "node:child_process";\nspawn("x", [], { stdio: "ignore", windowsHide: true });`,
    "namespace": `import * as cp from 'child_process';\ncp.execFileSync("x", [], { windowsHide: true });`,
    "alias": `import { execFile as run } from "node:child_process";\nrun("x", [], { windowsHide: true });`,
    "inline require": `require("child_process").execSync("x", { windowsHide: true });`,
    "a regular expression's exec is not a program": `import { spawn } from "node:child_process";\nconst m = /a/.exec("a");\nspawn("x", [], { windowsHide: true });`,
    "a property named like a method": `import { spawn } from "node:child_process";\nconst o = { spawn: 1 };\no.spawn;\nspawn("x", [], { windowsHide: true });`,
    "does not start programs": `const exec = (x: string) => x;\nexec("a");`,
  };
  for (const [what, source] of Object.entries(good)) {
    const { problems } = scanSource(source);
    assert.deepEqual(problems, [], `${what}: should pass`);
  }
  assert.equal(startsPrograms(good["does not start programs"]), false);
});

test("windowsHide: the PowerShell scan knows a visible Start-Process when it sees one", () => {
  assert.equal(scanPowerShell("Start-Process -FilePath node -WindowStyle Hidden").length, 0);
  assert.equal(scanPowerShell("Start-Process node -NoNewWindow -Wait").length, 0);
  assert.equal(scanPowerShell("$p = Start-Process -FilePath node -ArgumentList x -PassThru").length, 1);
  assert.equal(scanPowerShell("Start-Process powershell.exe `\n  -ArgumentList x `\n  -WindowStyle Hidden").length, 0);
  assert.equal(scanPowerShell("# Start-Process is mentioned here\nWrite-Host hi").length, 0);
});
