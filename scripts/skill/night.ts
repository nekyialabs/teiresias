/**
 * references/generated/night.md: what the daemon does in a tick, in the order
 * it does it. The stages are read from `runSubconscious` in
 * src/daemon/index.ts, and each stage's passes from the stage functions in
 * src/daemon/stages (the calls to `pass`, `runPass` and `readOrNull`), with
 * the conditions around each call. The ordering dependencies are the numbered
 * list in the comment at the top of index.ts.
 *
 * What a pass does is worded in ./words.ts, for a reader who does not know the
 * daemon; a pass with no words there stops the generator.
 *
 * The generator checks its own reading against tests/tick-order.test.ts,
 * which pins the order a real tick records: if the two disagree it stops, so
 * a stage written in a shape this reader does not understand cannot slip
 * through as a wrong page.
 */

import path from "node:path";
import ts from "typescript";

import {
  calleeName, docNodeOf, findFunction, importsOf, innerCall, numberConst, resolveString, source, unwrap,
} from "./ast";
import { commentsAbove, firstSentence, oneLine, page, posix, readText, table } from "./lib";
import { PASS_WORDS, type PassWords } from "./words";

const PASS_RUNNERS: Record<string, { nameArg: number; kind: "pass" | "read" | "log" }> = {
  pass: { nameArg: 0, kind: "pass" },
  runPass: { nameArg: 1, kind: "pass" },
  readOrNull: { nameArg: 1, kind: "read" },
};

/** The helpers a stage calls that hold passes of their own (the tick's opening reads). */
function isRecursable(file: string | null, root: string): file is string {
  if (!file) return false;
  const rel = posix(root, file);
  return rel.startsWith("src/daemon/stages/") || rel === "src/daemon/tick-reads.ts";
}

interface Condition {
  expr: ts.Expression;
  /** The branch taken when the expression is false. */
  negated: boolean;
}

export interface PassEntry {
  stage: string;
  stageFile: string;
  name: string;
  kind: "pass" | "read" | "log";
  conditions: Condition[];
  /** Mind-settings keys and outward flows the conditions ask. */
  switches: string[];
  /** The file the pass runs: the one its function is in, or the stage's own when it runs a statement there. */
  runs: string;
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

/** True, false, or null when the source cannot tell (the tick's only known fact is whether it is night). */
function evaluate(expr: ts.Expression, night: boolean): boolean | null {
  const e = unwrap(expr);
  if (ts.isIdentifier(e) && e.text === "isNight") return night;
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = evaluate(e.operand, night);
    return inner === null ? null : !inner;
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const l = evaluate(e.left, night);
      const r = evaluate(e.right, night);
      if (l === false || r === false) return false;
      return l === null || r === null ? null : true;
    }
    if (op === ts.SyntaxKind.BarBarToken) {
      const l = evaluate(e.left, night);
      const r = evaluate(e.right, night);
      if (l === true || r === true) return true;
      return l === null || r === null ? null : false;
    }
  }
  return null;
}

/** Whether a pass runs in this scenario: night or day, with every switch on and every read answered. */
function runsIn(entry: PassEntry, night: boolean): boolean {
  return entry.conditions.every((c) => {
    const v = evaluate(c.expr, night);
    if (v === null) return true;
    return c.negated ? !v : v;
  });
}

/** Whether a condition asks only whether it is night: it is then the "night only" column, not an extra. */
function isOnlyNight(expr: ts.Expression): boolean {
  const e = unwrap(expr);
  return ts.isIdentifier(e) && e.text === "isNight";
}

/** The conditions, as written, apart from a bare `isNight`. Each is read from the file it is written in: a helper's condition is not the stage's. */
function extraConditions(entry: PassEntry): string[] {
  const out: string[] = [];
  for (const c of entry.conditions) {
    const sf = c.expr.getSourceFile();
    const text = oneLine(c.expr, sf);
    if (!c.negated && isOnlyNight(c.expr)) continue;
    const parts = !c.negated && ts.isBinaryExpression(unwrap(c.expr)) && (unwrap(c.expr) as ts.BinaryExpression).operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? splitAnd(unwrap(c.expr) as ts.BinaryExpression).filter((p) => !isOnlyNight(p)).map((p) => oneLine(p, sf))
      : [c.negated ? `not (${text})` : text];
    out.push(...parts);
  }
  return out;
}

function splitAnd(e: ts.BinaryExpression): ts.Expression[] {
  const flat = (n: ts.Expression): ts.Expression[] => {
    const u = unwrap(n);
    return ts.isBinaryExpression(u) && u.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? [...flat(u.left), ...flat(u.right)] : [u];
  };
  return flat(e);
}

/** Whether the conditions say night: any `isNight` required with nothing to the contrary. */
function nightOnly(entry: PassEntry): boolean {
  return !runsIn(entry, false) && runsIn(entry, true);
}

// ---------------------------------------------------------------------------
// Switches
// ---------------------------------------------------------------------------

const SETTING_READERS = new Set(["readMindFlag", "readMindSwitch", "readMindSwitchStrict", "readMindSettingJson"]);

/** The mind_settings keys a function reads, found in the calls it makes to the settings readers. */
function settingKeysOf(fn: ts.Node, sf: ts.SourceFile): string[] {
  const keys = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = calleeName(n);
      if (callee && SETTING_READERS.has(callee.name)) {
        const key = resolveString(sf, n.arguments[1]);
        if (key) keys.add(key);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return [...keys].sort();
}

/** Switches asked by one condition. `locals` maps a variable of the stage to the function whose answer it holds. */
function switchesIn(expr: ts.Expression, sf: ts.SourceFile, locals: Map<string, string>): string[] {
  const found = new Set<string>();
  const imports = importsOf(sf);
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = calleeName(n);
      if (callee && SETTING_READERS.has(callee.name)) {
        const key = resolveString(sf, n.arguments[1]);
        if (key) found.add(key);
      }
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text.startsWith("external_")) found.add(n.name.text);
    if (ts.isIdentifier(n) && locals.has(n.text)) {
      const imported = imports.get(locals.get(n.text)!);
      if (imported?.file) {
        const target = source(imported.file);
        const fn = findFunction(target, imported.name);
        if (fn) for (const key of settingKeysOf(fn, target)) found.add(key);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(expr);
  return [...found].sort();
}

// ---------------------------------------------------------------------------
// Walking the stages
// ---------------------------------------------------------------------------

interface Walk {
  root: string;
  stage: string;
  stageFile: string;
  entries: PassEntry[];
  visiting: Set<string>;
}

/** The one call a pass's callback is, looking through a wrapper that is given a callback of its own (`withLongScan(env, (e) => run(e))`, `x.then((h) => run(h))`). */
function primaryCall(callback: ts.Expression | undefined): ts.CallExpression | null {
  if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return null;
  let body: ts.Node = callback.body;
  if (ts.isBlock(body)) {
    if (body.statements.length !== 1) return null;
    const only = body.statements[0];
    if (ts.isReturnStatement(only) && only.expression) body = only.expression;
    else if (ts.isExpressionStatement(only)) body = only.expression;
    else return null;
  }
  const call = innerCall(body as ts.Expression);
  if (!call) return null;
  for (const arg of call.arguments) {
    const deeper = primaryCall(arg);
    if (deeper) return deeper;
  }
  return call;
}

/** The file of the function a pass runs, or the file the pass is written in. */
function fileRun(callback: ts.Expression | undefined, sf: ts.SourceFile): string {
  const call = primaryCall(callback);
  const callee = call ? calleeName(call) : null;
  if (!callee) return sf.fileName;
  // `lessonGlue.runLessonProposals(...)`: the object's own file stands for the function's.
  return importsOf(sf).get(callee.via ?? callee.name)?.file ?? sf.fileName;
}

/** A condition, with a negation of `!x` read as `x` (so `if (!isNight) return;` says the rest needs night). */
function condition(expr: ts.Expression, negated: boolean): Condition {
  const e = unwrap(expr);
  if (negated && ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return { expr: e.operand, negated: false };
  return { expr, negated };
}

/** Whether a statement ends by returning (a `return`, or a block whose last statement is one). */
function endsInReturn(statement: ts.Statement): boolean {
  if (ts.isReturnStatement(statement)) return true;
  return ts.isBlock(statement) && statement.statements.length > 0 && endsInReturn(statement.statements[statement.statements.length - 1]);
}

function walkNode(node: ts.Node, sf: ts.SourceFile, w: Walk, conds: Condition[], locals: Map<string, string>, statement: ts.Node | null): void {
  if (ts.isFunctionLike(node) && !ts.isSourceFile(node)) return;
  const here = ts.isStatement(node) ? node : statement;

  // A block: a guard that returns (`if (!isNight) return;`) holds for every statement after it.
  if (ts.isBlock(node)) {
    let held = conds;
    for (const statement of node.statements) {
      walkNode(statement, sf, w, held, locals, statement);
      if (ts.isIfStatement(statement) && !statement.elseStatement && endsInReturn(statement.thenStatement)) {
        held = [...held, condition(statement.expression, true)];
      }
    }
    return;
  }
  if (ts.isIfStatement(node)) {
    walkNode(node.expression, sf, w, conds, locals, here);
    walkNode(node.thenStatement, sf, w, [...conds, condition(node.expression, false)], locals, here);
    if (node.elseStatement) walkNode(node.elseStatement, sf, w, [...conds, condition(node.expression, true)], locals, here);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    walkNode(node.condition, sf, w, conds, locals, here);
    walkNode(node.whenTrue, sf, w, [...conds, { expr: node.condition, negated: false }], locals, here);
    walkNode(node.whenFalse, sf, w, [...conds, { expr: node.condition, negated: true }], locals, here);
    return;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    walkNode(node.left, sf, w, conds, locals, here);
    walkNode(node.right, sf, w, [...conds, { expr: node.left, negated: false }], locals, here);
    return;
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    const call = innerCall(node.initializer);
    const callee = call ? calleeName(call) : null;
    if (callee && !callee.via) locals.set(node.name.text, callee.name);
  }
  if (ts.isCallExpression(node)) {
    const callee = calleeName(node);
    const runner = callee && !callee.via ? PASS_RUNNERS[callee.name] : undefined;
    if (runner) {
      const name = resolveString(sf, node.arguments[runner.nameArg]);
      if (name === null) throw new Error(`night: ${posix(w.root, sf.fileName)}: a pass is named by something other than a string or a constant (${oneLine(node, sf).slice(0, 80)})`);
      const callback = node.arguments[runner.nameArg + 1];
      const switches = [...new Set(conds.flatMap((c) => switchesIn(c.expr, sf, locals)))].sort();
      w.entries.push({
        stage: w.stage,
        stageFile: posix(w.root, w.stageFile),
        name,
        kind: name === "Night log" ? "log" : runner.kind,
        conditions: conds,
        switches,
        runs: fileRun(callback, sf),
      });
      return;
    }
    if (callee && !callee.via) {
      const imported = importsOf(sf).get(callee.name);
      const local = imported?.file ?? sf.fileName;
      const target = source(local);
      const fn = findFunction(target, imported?.name ?? callee.name);
      const wanted = imported ? isRecursable(imported.file, w.root) : isRecursable(sf.fileName, w.root);
      if (fn && wanted && fn.body && !w.visiting.has(`${local}#${callee.name}`)) {
        w.visiting.add(`${local}#${callee.name}`);
        walkNode(fn.body, target, w, conds, new Map(), null);
        w.visiting.delete(`${local}#${callee.name}`);
        return;
      }
    }
  }
  ts.forEachChild(node, (child) => walkNode(child, sf, w, conds, locals, here));
}

export interface Stage {
  /** The function in src/daemon/stages. */
  fn: string;
  file: string;
  description: string | null;
  passes: PassEntry[];
}

/** The stages `runSubconscious` calls, in order, with the passes each runs. */
export function readStages(root: string): { stages: Stage[]; entries: PassEntry[] } {
  const indexFile = path.join(root, "src", "daemon", "index.ts");
  const index = source(indexFile);
  const run = findFunction(index, "runSubconscious");
  if (!run?.body) throw new Error("night: runSubconscious not found in src/daemon/index.ts");
  const imports = importsOf(index);

  const stages: Stage[] = [];
  const entries: PassEntry[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = calleeName(n);
      const imported = callee && !callee.via ? imports.get(callee.name) : undefined;
      if (imported?.file && posix(root, imported.file).startsWith("src/daemon/stages/")) {
        const target = source(imported.file);
        const fn = findFunction(target, imported.name);
        if (!fn?.body) throw new Error(`night: stage ${imported.name} not found in ${posix(root, imported.file)}`);
        const w: Walk = { root, stage: imported.name, stageFile: imported.file, entries: [], visiting: new Set([`${imported.file}#${imported.name}`]) };
        walkNode(fn.body, target, w, [], new Map(), null);
        stages.push({
          fn: imported.name,
          file: posix(root, imported.file),
          description: firstSentence(commentsAbove(docNodeOf(fn), target, true)),
          passes: w.entries,
        });
        entries.push(...w.entries);
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(run.body);
  if (!stages.length) throw new Error("night: no stages found in runSubconscious");
  return { stages, entries };
}

// ---------------------------------------------------------------------------
// The order the tick test pins
// ---------------------------------------------------------------------------

/** The arrays of pass names in tests/tick-order.test.ts, evaluated: NIGHT_EVERYTHING and DAY_EVERYTHING. */
export function pinnedOrders(root: string): { night: string[]; day: string[] } {
  const sf = source(path.join(root, "tests", "tick-order.test.ts"));
  const arrays = new Map<string, ts.ArrayLiteralExpression>();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer && ts.isArrayLiteralExpression(unwrap(decl.initializer))) {
        arrays.set(decl.name.text, unwrap(decl.initializer) as ts.ArrayLiteralExpression);
      }
    }
  }
  const evaluate_ = (name: string): string[] => {
    const arr = arrays.get(name);
    if (!arr) throw new Error(`night: tests/tick-order.test.ts has no list called ${name}`);
    const out: string[] = [];
    for (const el of arr.elements) {
      if (ts.isSpreadElement(el) && ts.isIdentifier(el.expression)) out.push(...evaluate_(el.expression.text));
      else if (ts.isStringLiteralLike(el)) out.push(el.text);
      else throw new Error(`night: tests/tick-order.test.ts: ${name} has an element this reader does not understand`);
    }
    return out;
  };
  return { night: evaluate_("NIGHT_EVERYTHING"), day: evaluate_("DAY_EVERYTHING") };
}

/** The passes a real tick records, in order, in a scenario. A read that is only recorded when it fails, and the log's own write, are not passes of the record. */
export function recordedOrder(entries: PassEntry[], night: boolean): string[] {
  return entries.filter((e) => e.kind === "pass" && runsIn(e, night)).map((e) => e.name);
}

// ---------------------------------------------------------------------------
// The ordering dependencies: the numbered list in the comment at the top of index.ts
// ---------------------------------------------------------------------------

function orderingNotes(root: string): { intro: string; items: string[] } {
  const text = readText(path.join(root, "src", "daemon", "index.ts"));
  const comment = text.slice(0, text.indexOf("*/"));
  const lines = comment.split("\n").map((l) => l.replace(/^\s*\/?\*+\s?/, "").replace(/\s+$/, ""));
  const start = lines.findIndex((l) => /^Where a later pass reads what an earlier one wrote/.test(l));
  if (start < 0) throw new Error("night: the ordering list is not in the comment at the top of src/daemon/index.ts");
  const intro: string[] = [];
  let i = start;
  for (; i < lines.length && lines[i].trim() !== ""; i++) intro.push(lines[i].trim());
  const items: string[] = [];
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^-{5,}/.test(line.trim())) break;
    const m = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    if (m) items.push(m[2].trim());
    else if (items.length && line.trim() !== "") items[items.length - 1] += ` ${line.trim()}`;
  }
  if (items.length < 5) throw new Error("night: could not read the numbered ordering list from src/daemon/index.ts");
  return { intro: intro.join(" "), items };
}

// ---------------------------------------------------------------------------
// What each pass does
// ---------------------------------------------------------------------------

/** A function's text, with the functions of the same file it calls: what a small reader of a setting names, through its own helpers. */
function textWithHelpers(sf: ts.SourceFile, name: string, seen = new Set<string>()): string {
  const fn = findFunction(sf, name);
  if (!fn || seen.has(name)) return "";
  seen.add(name);
  let out = fn.getText(sf);
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) out += textWithHelpers(sf, n.expression.text, seen);
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return out;
}

/** Whether the code a file runs names a setting's key: in its own words, in a file it imports, or in the reader it takes from mind-settings.ts. */
function namesKey(file: string, key: string): boolean {
  const quoted = new RegExp(`["']${key}["']`);
  if (quoted.test(readText(file))) return true;
  return [...importsOf(source(file))].some(([name, imported]) => {
    if (imported.file === null) return false;
    // mind-settings.ts names every setting: only the reader that is imported says which one is asked.
    if (path.basename(imported.file) === "mind-settings.ts") return quoted.test(textWithHelpers(source(imported.file), name));
    return quoted.test(readText(imported.file));
  });
}

/** The words of every pass, checked: each pass has some, none are left over, and each setting they say a pass asks is one its code names. */
function passWords(root: string, entries: PassEntry[]): Map<string, PassWords> {
  const names = new Set(entries.map((e) => e.name));
  const missing = [...names].filter((name) => !Object.hasOwn(PASS_WORDS, name));
  if (missing.length) throw new Error(`night: ${missing.join(", ")} has no words in scripts/skill/words.ts (PASS_WORDS): say there what the pass does`);
  const gone = Object.keys(PASS_WORDS).filter((name) => !names.has(name));
  if (gone.length) throw new Error(`night: scripts/skill/words.ts (PASS_WORDS) words ${gone.join(", ")}, which is no pass of the tick`);
  for (const name of names) {
    const files = [...new Set(entries.filter((e) => e.name === name).map((e) => e.runs))];
    for (const key of PASS_WORDS[name].asks ?? []) {
      if (!files.some((file) => namesKey(file, key))) {
        throw new Error(`night: scripts/skill/words.ts says ${name} asks ${key}, but ${files.map((f) => posix(root, f)).join(" and ")} and what it imports never names it`);
      }
    }
  }
  return new Map([...names].map((name) => [name, PASS_WORDS[name]]));
}

/** The settings a pass asks: in its stage's condition, and inside itself. */
export const settingsAsked = (e: PassEntry): string[] => [...new Set([...e.switches, ...(PASS_WORDS[e.name]?.asks ?? [])])];

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function renderNight(root: string): string {
  const { stages, entries } = readStages(root);

  // The reading is checked against what the tick test pins.
  const pinned = pinnedOrders(root);
  for (const [label, night] of [["night", true], ["day", false]] as const) {
    const got = recordedOrder(entries, night);
    const want = label === "night" ? pinned.night : pinned.day;
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(
        `night: the passes read from src/daemon/stages (${label}, every switch on) are\n  ${got.join(" > ")}\nbut tests/tick-order.test.ts pins\n  ${want.join(" > ")}\n` +
          "One of them is out of date, or a stage is written in a shape scripts/skill/night.ts does not read.",
      );
    }
  }

  const timeFile = source(path.join(root, "src", "shared", "time.ts"));
  const start = numberConst(timeFile, "NIGHT_START_HOUR");
  const end = numberConst(timeFile, "NIGHT_END_HOUR");
  const hh = (h: number | null): string => (h === null ? "?" : `${String(h).padStart(2, "0")}:00`);

  const stageTable = table(
    ["#", "Stage", "File", "What it holds"],
    stages.map((s, i) => [String(i + 1), `\`${s.fn}\``, `\`${s.file}\``, s.description ?? "_(no doc comment)_"]),
  );

  const words = passWords(root, entries);
  const said = new Set<string>();
  let n = 0;
  const passRows = entries.map((e) => {
    n += 1;
    const when = e.kind === "log" ? "end of every tick" : nightOnly(e) ? "night only" : "every tick";
    // A condition that only asks a switch is in the Needs column already.
    const extra = extraConditions(e).filter((c) => !e.switches.some((key) => new RegExp(`^\\(?(?:await )?(?:readMindFlag|readExternal)\\(env, "${key}"\\)\\)?$|^\\w+(?:\\(ctx\\))?\\.${key}$`).test(c)));
    const { says, asks } = words.get(e.name)!;
    const what = said.has(e.name) ? "The same, once the switch is read and is on." : says;
    said.add(e.name);
    const kind = e.kind === "read" ? "read (in the log only if it fails)" : e.kind === "log" ? "writes the night log" : "pass";
    return [
      String(n),
      `\`${e.stage}\``,
      e.name,
      when,
      e.switches.map((s) => `\`${s}\``).join(", "),
      (asks ?? []).map((s) => `\`${s}\``).join(", "),
      extra.length ? extra.map((c) => `\`${c}\``).join(" and ") : "",
      kind,
      what,
    ];
  });

  const notes = orderingNotes(root);
  const dependencies = notes.items.map((item, i) => `${i + 1}. ${item}`).join("\n");

  const sequence = (names: string[]): string => names.map((name, i) => `${i + 1}. ${name}`).join("\n");

  return page(
    "# The night",
    [
      `The daemon ticks over every mind every 30 minutes. One tick is the ${stages.length} stages below, in this order, each running its passes in the order listed; the stages are called from \`runSubconscious\` in \`src/daemon/index.ts\`. A pass cannot stop the tick: if it fails, it is recorded as failed and the next one runs.`,
      `**Night** is ${hh(start)} to ${hh(end)} in the mind's own time zone (\`isNightAt\`, \`src/shared/time.ts\`). A pass marked "night only" does not run by day. The deep ones (the deep archive, retention, the audits, the sleep wave) are night passes.`,
      "**Runs only with** names the per-mind settings that must be on for the pass to run at all (a missing row means off, and the pass then has no row in the night log); the `external_*` ones are the outward flows. **Reads** names the settings a pass asks once it is running: they change what it does, and some of them mean it does nothing. `references/generated/settings.md` says what each setting is. **Also needs** is any other condition, as written in the stage.",
    ].join("\n\n"),
    "## Stages, in order",
    stageTable,
    "## Passes, in order",
    [
      `${entries.length} calls, listed in the order the tick reaches them. The stage name says which function of \`src/daemon/stages\` runs it. "Read" rows are the tick's opening reads: they are recorded in the night log only when they fail.`,
      table(["#", "Stage", "Pass", "When", "Runs only with", "Reads", "Also needs", "Kind", "What it does"], passRows),
    ].join("\n\n"),
    "## The order a tick records",
    [
      "Read from the stages with every switch on and every read answered, and checked against `tests/tick-order.test.ts` each time this page is made. A mind with a switch off has no row for the passes that switch gates.",
      "**By night:**",
      sequence(recordedOrder(entries, true)),
      "**By day:**",
      sequence(recordedOrder(entries, false)),
    ].join("\n\n"),
    "## Why the order is the order",
    [
      `${notes.intro.replace(/:$/, ".")} These are the ${notes.items.length} dependencies written down at the top of \`src/daemon/index.ts\` and held by \`tests/tick-order.test.ts\`, which fails if a pass moves:`,
      dependencies,
    ].join("\n\n"),
  );
}
