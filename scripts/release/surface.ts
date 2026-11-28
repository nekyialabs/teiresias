/**
 * Makes surface.json: what this version promises to keep stable for a fork or a house layer, read from the source of
 * truth. The tool registry (names and input schemas, with the words left out), the route table (method, path, who may
 * call it), the settings (environment keys, and each mind's switches with their defaults) and the migrations (what
 * each touches). See src/updates/surface.ts for what it is used for and how two are compared.
 *
 *   npx tsx scripts/release/surface.ts                    write surface.json at the repository root
 *   npx tsx scripts/release/surface.ts --check            fail if the committed surface.json is not what the code makes
 *   npx tsx scripts/release/surface.ts --out <file>       write it somewhere else (the release build does)
 *   npm run surface:generate / npm run surface:check      the same, as scripts
 *
 * The file is committed, and tests/updates-surface.test.ts holds it to the code the way the skill's generated pages are
 * held: a change to a tool, a route, a setting or a migration that leaves it stale fails there, with what differs.
 * It is deterministic: no dates, no machine paths, keys in code-point order, LF endings.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ROUTE_TABLE } from "../../src/http/route-table";
import { APP_VERSION } from "../../src/shared/constants";
import { SURFACE_FORMAT, canonical, diffSurfaces, breakingLines, parseSurface, surfaceText, type Surface } from "../../src/updates/surface";
import { REPO_ROOT, byCodePoint } from "../skill/lib";
import { settingsSurface } from "../skill/settings";
import { allToolDefinitions } from "../skill/tools";

export const SURFACE_FILE = "surface.json";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * A schema with its words taken out: `description` and `title` are left, wherever a schema carries them. (A parameter that
 * is itself called "description" is a name, not a description, and stays.)
 */
export function withoutWords(node: unknown, inPropertiesMap = false): Json {
  if (Array.isArray(node)) return node.map((x) => withoutWords(x));
  if (node !== null && typeof node === "object") {
    const out: Record<string, Json> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (!inPropertiesMap && (key === "description" || key === "title")) continue;
      out[key] = withoutWords(value, !inPropertiesMap && key === "properties");
    }
    return out;
  }
  return node as Json;
}

// ─── What a migration touches ───────────────────────────────────────────────────

const NAME = String.raw`(?:"?[A-Za-z_]\w*"?\.)?"?([A-Za-z_]\w*)"?`;
const PATTERNS: Array<[RegExp, string]> = [
  [new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, "gi"), "create-table"],
  [new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}`, "gi"), "alter-table"],
  [new RegExp(String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${NAME}`, "gi"), "drop-table"],
  [new RegExp(String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?\w+"?\s+ON\s+(?:ONLY\s+)?${NAME}`, "gi"), "create-index"],
  [new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+"?\w+"?[^;]*?\sON\s+${NAME}`, "gi"), "trigger"],
  [new RegExp(String.raw`\bINSERT\s+INTO\s+${NAME}`, "gi"), "data"],
  [new RegExp(String.raw`\bUPDATE\s+(?:ONLY\s+)?${NAME}\s+SET\b`, "gi"), "data"],
  [new RegExp(String.raw`\bDELETE\s+FROM\s+(?:ONLY\s+)?${NAME}`, "gi"), "data"],
];

/** The tables a migration's SQL touches, each with the kinds of change made to it (sorted). Comments are not read. */
export function sqlTouches(sql: string): Record<string, string[]> {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
  const found = new Map<string, Set<string>>();
  for (const [pattern, kind] of PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const table = m[1].toLowerCase();
      if (!found.has(table)) found.set(table, new Set());
      found.get(table)!.add(kind);
    }
  }
  return Object.fromEntries([...found].sort(([a], [b]) => byCodePoint(a, b)).map(([table, kinds]) => [table, [...kinds].sort(byCodePoint)]));
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

// ─── The surface ────────────────────────────────────────────────────────────────

export function buildSurface(root: string = REPO_ROOT, version: string = APP_VERSION): Surface {
  const tools: Surface["tools"] = {};
  for (const tool of allToolDefinitions()) tools[tool.name] = { schema: withoutWords(tool.inputSchema) };

  const routes: Surface["routes"] = {};
  for (const row of ROUTE_TABLE) for (const method of row.methods) routes[`${method} ${row.path}`] = { auth: row.auth };

  const dir = path.join(root, "migrations", "postgres");
  const migrations: Surface["migrations"] = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort(byCodePoint)
    .map((file) => {
      // The same checksum the migration runner keeps: the file with LF endings.
      const sql = readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n");
      return { id: file.replace(/\.sql$/, ""), sha256: sha256(sql), touches: sqlTouches(sql) };
    });

  return canonical({ format: SURFACE_FORMAT, version, tools, routes, settings: settingsSurface(root), migrations }) as unknown as Surface;
}

/** The surface as the committed file holds it. */
export const surfaceFileText = (root: string = REPO_ROOT, version: string = APP_VERSION): string => surfaceText(buildSurface(root, version));

/** What differs between the committed file and what the code makes, in a few lines; [] when they are the same. */
export function staleness(root: string = REPO_ROOT): string[] {
  const file = path.join(root, SURFACE_FILE);
  const wanted = surfaceFileText(root);
  if (!existsSync(file)) return [`${SURFACE_FILE} is missing.`];
  const found = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (found === wanted) return [];
  const lines = ["surface.json is out of date: it is not what the code makes today."];
  try {
    const diff = diffSurfaces(parseSurface(Buffer.from(found)), parseSurface(Buffer.from(wanted)));
    const changes = breakingLines(diff);
    const more = [
      diff.tools.added.length ? `tools added: ${diff.tools.added.join(", ")}` : "",
      diff.routes.added.length ? `routes added: ${diff.routes.added.join(", ")}` : "",
      diff.settings.added.length ? `settings added: ${diff.settings.added.join(", ")}` : "",
      diff.migrations.added.length ? `migrations added: ${diff.migrations.added.map((m) => m.id).join(", ")}` : "",
    ].filter(Boolean);
    for (const line of [...changes, ...more].slice(0, 12)) lines.push(`  ${line}`);
    if (changes.length + more.length === 0) lines.push("  (the version, or something that is not a tool, route, setting or migration, differs)");
  } catch {
    lines.push("  (the committed file cannot be read)");
  }
  return lines;
}

function main(argv: string[]): number {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  if (argv.includes("--check")) {
    const problems = staleness();
    if (problems.length === 0) {
      console.log("surface: surface.json is up to date");
      return 0;
    }
    console.error(problems.join("\n"));
    console.error("\nRun `npm run surface:generate` and commit the result.");
    return 1;
  }
  const out = path.resolve(value("out") ?? path.join(REPO_ROOT, SURFACE_FILE));
  writeFileSync(out, surfaceFileText());
  console.log(`wrote ${out}`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
