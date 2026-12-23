/**
 * references/generated/settings.md: how an install is configured.
 *
 *  - The environment: the keys in config/local.env.example and
 *    config/postgres-tenants.env.example, with the comments written above
 *    them, and the `Env` the code receives (src/types.ts).
 *  - The per-mind switches: every key the server and daemon read from
 *    `mind_settings`, found by reading the source for the calls that read
 *    them, with the default a mind has when it has no row (a missing row
 *    means off unless the code says otherwise), what it does (the dashboard's
 *    own words, src/voice/minds.ts, or ./words.ts where the dashboard has
 *    none; a key with neither stops the generator), the calls each switch
 *    opens and the passes it gates (from the tools and night pages' own
 *    readings).
 */

import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

import { switchDef } from "../../src/minds/switches";
import { EXTERNAL_FLOWS } from "../../src/voice/common";
import { SWITCH_WORDS } from "../../src/voice/minds";
import { calleeName, findFunction, resolveString, source, stringUnion, unwrap } from "./ast";
import { byCodePoint, commentsAbove, firstSentence, page, posix, readText, table, walkFiles } from "./lib";
import { readStages, settingsAsked } from "./night";
import { shapeCallsBySwitch, toolsBySwitch } from "./tools";
import { SETTING_WORDS } from "./words";

// ---------------------------------------------------------------------------
// The example env files
// ---------------------------------------------------------------------------

interface EnvKey {
  key: string;
  file: string;
  /** Written as `KEY=...` (set in the example) or as a commented-out `# KEY=...` (optional). */
  active: boolean;
  value: string;
  notes: string;
}

/** The keys of one example file, each with the comment block above its run of keys. */
function parseExample(root: string, rel: string): { note: string; keys: EnvKey[] } {
  const lines = readText(path.join(root, rel)).split("\n");
  const keys: EnvKey[] = [];
  let buffer: string[] = [];
  let runNotes = "";
  let inRun = false;
  let note = "";
  let first = true;
  const keyLine = /^(#\s*)?([A-Z][A-Z0-9_]*(?:<[A-Z_]+>)?[A-Z0-9_]*)=(.*)$/;
  for (const line of lines) {
    if (first && line.startsWith("#")) {
      // The opening comment is about the file, not about the first key.
      const block: string[] = [];
      for (const l of lines) {
        if (!l.startsWith("#")) break;
        block.push(l.replace(/^#\s?/, ""));
      }
      note = block.join(" ").trim();
      first = false;
    }
    if (first && line.trim() === "") continue;
    first = false;
    const m = keyLine.exec(line);
    if (m) {
      if (!inRun) {
        runNotes = firstSentenceOfBlock(buffer);
        if (note && buffer.join(" ").trim() === note.replace(/^#\s?/, "").trim()) runNotes = "";
        buffer = [];
      }
      inRun = true;
      keys.push({ key: m[2], file: rel, active: !m[1], value: m[3].trim(), notes: runNotes });
      continue;
    }
    inRun = false;
    // A wording mark is a note between the house's writers, not something the example says.
    if (/^#\s*worded:/.test(line)) continue;
    if (line.startsWith("#")) buffer.push(line.replace(/^#\s?/, ""));
    else buffer = [];
  }
  return { note, keys };
}

/** A comment block as prose: its whole text, on one line (the notes are short). */
function firstSentenceOfBlock(lines: string[]): string {
  return lines.join(" ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// The Env the code receives
// ---------------------------------------------------------------------------

interface EnvProperty {
  name: string;
  optional: boolean;
  type: string;
  notes: string | null;
}

function envProperties(root: string): EnvProperty[] {
  const sf = source(path.join(root, "src", "types.ts"));
  const out: EnvProperty[] = [];
  for (const statement of sf.statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== "Env") continue;
    for (const member of statement.members) {
      if (!ts.isPropertySignature(member) || !member.name || !ts.isIdentifier(member.name)) continue;
      const doc = commentsAbove(member, sf, true);
      const notes = firstSentence(doc ?? commentsAbove(member, sf, false));
      out.push({
        name: member.name.text,
        optional: member.questionToken !== undefined,
        type: member.type ? member.type.getText(sf).replace(/\s+/g, " ") : "unknown",
        notes,
      });
    }
  }
  if (!out.length) throw new Error("settings: interface Env not found in src/types.ts");
  return out;
}

// ---------------------------------------------------------------------------
// The per-mind switches
// ---------------------------------------------------------------------------

const SETTING_READERS = new Set(["readMindFlag", "readMindFlagStrict", "readMindSwitch", "readMindSwitchStrict", "readMindSettingJson"]);
const SQL_CALLS = new Set(["one", "many", "exec"]);

interface Seen {
  key: string;
  file: string;
  via: string;
  /** The function the read sits in, when it is named read...Mode. */
  modes: string[];
}

function sqlText(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((s) => s.literal.text).join(" ");
  return null;
}

function enclosingFunctionName(node: ts.Node): string | null {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
  }
  return null;
}

/** "off", "shadow" and "on" as the function that reads a mode mentions them. */
function modesOf(sf: ts.SourceFile, functionName: string): string[] {
  const fn = findFunction(sf, functionName);
  if (!fn) return [];
  const found = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) && ["off", "shadow", "on"].includes(n.text)) found.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return ["off", "shadow", "on"].filter((m) => found.has(m));
}

function scanSettings(root: string): Seen[] {
  const out: Seen[] = [];
  const base = path.join(root, "src");
  for (const file of walkFiles(root, base)) {
    if (!file.endsWith(".ts")) continue;
    const sf = source(file);
    const rel = posix(root, file);
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const callee = calleeName(n);
        if (callee && SETTING_READERS.has(callee.name)) {
          const key = resolveString(sf, n.arguments[1]);
          if (key) {
            const fnName = enclosingFunctionName(n);
            out.push({ key, file: rel, via: callee.name, modes: fnName && /^read.*Mode$/.test(fnName) ? modesOf(sf, fnName) : [] });
          }
        } else if (callee && SQL_CALLS.has(callee.name)) {
          const sql = sqlText(n.arguments[0]);
          const params = n.arguments[1];
          if (sql && /mind_settings/.test(sql) && /\bkey\s*=\s*\$1\b/.test(sql) && params && ts.isArrayLiteralExpression(params)) {
            const key = resolveString(sf, params.elements[0] as ts.Expression | undefined);
            if (key) out.push({ key, file: rel, via: "sql", modes: [] });
          }
        }
      }
      if (ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        if (/mind_settings/.test(n.text)) {
          for (const m of n.text.matchAll(/\bkey\s*=\s*'([a-z_]+)'/g)) out.push({ key: m[1], file: rel, via: "sql", modes: [] });
          // One statement that reads two settings together: key IN ('fade_question', 'lessons').
          for (const list of n.text.matchAll(/\bkey\s+IN\s*\(([^)]*)\)/g)) {
            for (const m of list[1].matchAll(/'([a-z_]+)'/g)) out.push({ key: m[1], file: rel, via: "sql", modes: [] });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

interface Setting {
  key: string;
  kind: string;
  defaultIs: string;
  readBy: string[];
}

function collectSettings(root: string): Setting[] {
  const settingsFile = source(path.join(root, "src", "shared", "mind-settings.ts"));
  const leavesFile = source(path.join(root, "src", "shared", "leaves.ts"));
  const flags = new Set(stringUnion(settingsFile, "MindFlag"));
  const defaultOnKeys = new Set(stringUnion(settingsFile, "MindSwitch"));
  const outward = new Set(stringUnion(leavesFile, "ExternalSwitch"));

  if (!flags.size || !defaultOnKeys.size || !outward.size) {
    throw new Error("settings: could not read MindFlag, MindSwitch (src/shared/mind-settings.ts) or ExternalSwitch (src/shared/leaves.ts) as lists of strings");
  }

  // readMindSwitch's own default: `defaultOn = true`.
  const switchFn = findFunction(settingsFile, "readMindSwitch");
  const defaultParam = switchFn?.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === "defaultOn");
  const switchDefault = defaultParam?.initializer && unwrap(defaultParam.initializer).kind === ts.SyntaxKind.TrueKeyword ? "on" : "off";

  const seen = scanSettings(root);
  // The schema reads and seeds some keys itself: a trigger asks for derived_must_cite, and the baseline starts three rows.
  const seeded = new Map<string, string>();
  const migrations = path.join(root, "migrations", "postgres");
  for (const name of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort(byCodePoint)) {
    const text = readText(path.join(migrations, name));
    for (const m of text.matchAll(/mind_settings\s+WHERE\s+key\s*=\s*'([a-z_]+)'/g)) {
      seen.push({ key: m[1], file: `migrations/postgres/${name}`, via: "sql", modes: [] });
    }
    for (const insert of text.matchAll(/INSERT INTO mind_settings \(key, value\) VALUES([^;]*);/g)) {
      for (const row of insert[1].matchAll(/\('([a-z_]+)',\s*'((?:[^']|'')*)'\)/g)) seeded.set(row[1], row[2]);
    }
  }
  for (const key of seeded.keys()) seen.push({ key, file: "migrations/postgres/0001_baseline.sql", via: "seed", modes: [] });
  const keys = new Set<string>([...flags, ...defaultOnKeys, ...outward, ...seen.map((s) => s.key)]);

  const out: Setting[] = [];
  for (const key of [...keys].sort(byCodePoint)) {
    const reads = seen.filter((s) => s.key === key);
    const modes = [...new Set(reads.flatMap((s) => s.modes))];
    const orderedModes = ["off", "shadow", "on"].filter((m) => modes.includes(m));
    let kind: string;
    let defaultIs: string;
    if (flags.has(key)) {
      kind = "switch (true turns it on)";
      defaultIs = "off";
    } else if (defaultOnKeys.has(key)) {
      kind = "switch that is on unless stored false";
      defaultIs = switchDefault;
    } else if (outward.has(key)) {
      kind = "outward flow (true lets it leave)";
      defaultIs = "off";
    } else if (orderedModes.length) {
      kind = `mode: ${orderedModes.join(" | ")}`;
      defaultIs = orderedModes.includes("off") ? "off" : "see the reader";
    } else {
      kind = "stored value";
      defaultIs = "unset";
    }
    const words = Object.hasOwn(SETTING_WORDS, key) ? SETTING_WORDS[key] : undefined;
    if (words?.takes) kind = words.takes;
    if (words?.noRow) defaultIs = words.noRow;
    else if (seeded.has(key)) defaultIs = `${defaultIs === "off" ? "off" : "unset"} (the baseline writes the row \`${seeded.get(key)}\`)`;
    const readFiles = reads.map((r) => r.file);
    if (outward.has(key)) readFiles.push("src/shared/leaves.ts");
    const readBy = [...new Set(readFiles)].sort(byCodePoint);
    out.push({ key, kind, defaultIs, readBy });
  }
  const gone = Object.keys(SETTING_WORDS).filter((key) => !keys.has(key));
  if (gone.length) throw new Error(`settings: scripts/skill/words.ts (SETTING_WORDS) words ${gone.join(", ")}, which nothing reads from mind_settings`);
  return out;
}

/** What a setting does, and what it needs beside it. A key nobody has worded stops the generator: a name alone tells a reader nothing. */
function saysOf(key: string): string {
  const says = (Object.hasOwn(SETTING_WORDS, key) ? SETTING_WORDS[key].says : undefined) ?? SWITCH_WORDS[key]?.admin;
  if (!says) throw new Error(`settings: ${key} is read from mind_settings and has no words: give it some in scripts/skill/words.ts (SETTING_WORDS), or in src/voice/minds.ts (SWITCH_WORDS) if the dashboard offers it`);
  const needs = switchDef(key)?.needs ?? [];
  // Many of the dashboard's own words end by naming what the switch needs.
  return needs.length && !needs.every((n) => says.includes(SWITCH_WORDS[n]?.label ?? n)) ? `${says} It does nothing without ${needs.map((n) => `\`${n}\``).join(" and ")}.` : says;
}

/** Who can change a setting: the dashboard offers the ones in src/minds/switches.ts, and all but one of those can be set there. */
const setWhere = (key: string): string => {
  const def = switchDef(key);
  if (!def) return "its row";
  return def.editable ? "the dashboard, or its row" : "its row (the dashboard shows it and cannot set it)";
};

// ---------------------------------------------------------------------------
// Where an env key is read
// ---------------------------------------------------------------------------

/** The files of src/ that name a key, as a word. */
function readersOfEnvKey(root: string, key: string, texts: Map<string, string>): string[] {
  const re = new RegExp(`(?<![A-Z0-9_])${key}(?![A-Z0-9_])`);
  return [...texts].filter(([, text]) => re.test(text)).map(([file]) => file).sort(byCodePoint);
}

function srcTexts(root: string): Map<string, string> {
  const texts = new Map<string, string>();
  for (const file of walkFiles(root, path.join(root, "src"))) {
    if (file.endsWith(".ts")) texts.set(posix(root, file), readText(file));
  }
  return texts;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function renderSettings(root: string): string {
  const files = readdirSync(path.join(root, "config")).filter((f) => f.endsWith(".env.example")).sort(byCodePoint);
  const texts = srcTexts(root);
  const examples = files.map((f) => ({ rel: `config/${f}`, ...parseExample(root, `config/${f}`) }));
  // A key written both set and commented out in one file is one key: the set line wins.
  const uniqueKeys = (keys: EnvKey[]): EnvKey[] => {
    const best = new Map<string, EnvKey>();
    for (const k of keys) if (!best.has(k.key) || (k.active && !best.get(k.key)!.active)) best.set(k.key, k);
    return [...best.values()];
  };
  const envRows = examples.flatMap((e) =>
    uniqueKeys(e.keys).map((k) => {
      const readers = readersOfEnvKey(root, k.key, texts);
      const listed = readers.slice(0, 4).map((f) => `\`${f}\``).join(", ");
      const shown = readers.length > 4 ? `${listed} and ${readers.length - 4} more` : listed;
      return [`\`${k.key}\``, `\`${k.file}\``, k.active ? "set in the example" : "optional (commented out)", k.value ? `\`${k.value}\`` : "", k.notes, shown || "built from the mind's slug, or read elsewhere"];
    }),
  );

  const props = envProperties(root);
  const envTable = table(
    ["Name", "Required", "Type", "Notes"],
    props.map((p) => [`\`${p.name}\``, p.optional ? "no" : "yes", `\`${p.type}\``, p.notes ?? ""]),
  );

  const settings = collectSettings(root);
  const bySwitch = toolsBySwitch();
  const { entries } = readStages(root);
  const calls = shapeCallsBySwitch();
  const passesBy = (key: string): string[] => [...new Set(entries.filter((e) => settingsAsked(e).includes(key)).map((e) => e.name))];
  const settingRows = settings.map((s) => {
    const opens = calls.get(s.key) ?? [];
    const verbs = bySwitch.get(s.key) ?? [];
    const passes = passesBy(s.key);
    const touches = [
      opens.length ? `opens ${opens.join(", ")}` : "",
      // Where the switch opens calls of the twelve, those say it; a verb alone is said only when nothing else is.
      !opens.length && verbs.length ? `changes the verbs ${verbs.map((t) => `\`${t}\``).join(", ")}` : "",
      passes.length ? `the daemon's ${passes.join(", ")}` : "",
    ].filter(Boolean).join("; ");
    return [`\`${s.key}\``, saysOf(s.key), s.kind, s.defaultIs, setWhere(s.key), touches, s.readBy.slice(0, 4).map((f) => `\`${f}\``).join(", ")];
  });

  const flowRows = EXTERNAL_FLOWS.map((f) => [`\`${f.key}\``, f.label, f.goes, f.off]);

  return page(
    "# Settings",
    "Two kinds: the environment an install is started with (one set for the whole server), and the switches each mind keeps in its own database (`mind_settings`, one row per key). A mind's switches live in its own database. The ones that let a mind's words leave the machine are the person's call, and you can ask them; nothing here turns one on for you.",
    "## The environment",
    [
      "Keys come from two files, copied into the install's config folder (`docs/local-runtime.md` says where) and kept mode `0600`. Never put a populated value in the repository, an argument list or a log line; secrets go through these env files.",
      ...examples.map((e) => `\`${e.rel}\`: ${e.note || "(no opening comment)"}`),
      table(["Key", "File", "Status", "Example", "What the example says", "Read in"], envRows),
    ].join("\n\n"),
    "### What the code receives",
    [
      "`src/local/env.ts` builds this from the environment; a mind other than the base mind has its own `<SLUG>_...` versions of the per-mind keys (`src/tenant.ts`).",
      envTable,
    ].join("\n\n"),
    "## Per-mind switches",
    [
      "Every key the server and the daemon read from a mind's `mind_settings` table, found by reading the source for the calls that read them (`readMindFlag`, `readMindSwitch`, `readMindSettingJson`, and the statements that ask for one key). **A missing row means off** unless the _With no row_ column says otherwise, and a read that fails reads as off: nothing leaves, and nothing new switches on, on a guess.",
      "To change one, write it in that mind's own database (never another mind's):",
      "```sql\nINSERT INTO mind_settings (key, value) VALUES ('links', 'true')\nON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();\n```",
      "Which tools and actions a mind is shown is kept for about a minute, so a flip shows on the next list. The passes read their settings fresh each tick.",
      table(["Key", "What it does", "Takes", "With no row", "Changed in", "What it touches", "Read in"], settingRows),
    ].join("\n\n"),
    "### The outward flows",
    [
      "The four switches that let a mind's own words leave the machine. All start off; a mind reads these same lines in its own `health`.",
      table(["Key", "Name", "What goes, and where", "While off"], flowRows),
    ].join("\n\n"),
  );
}

/**
 * The settings as a release's surface lists them: the environment keys the example files name, and each mind's
 * switches with what a mind has when it has no row (scripts/release/surface.ts).
 */
export function settingsSurface(root: string): { env: string[]; switches: Record<string, { default: string }> } {
  const files = readdirSync(path.join(root, "config")).filter((f) => f.endsWith(".env.example")).sort(byCodePoint);
  const env = new Set<string>();
  for (const file of files) for (const k of parseExample(root, `config/${file}`).keys) env.add(k.key);
  const switches: Record<string, { default: string }> = {};
  for (const s of collectSettings(root)) switches[s.key] = { default: s.defaultIs };
  return { env: [...env].sort(byCodePoint), switches };
}
