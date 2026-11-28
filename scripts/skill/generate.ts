/**
 * Builds the generated pages of the skill (skills/teiresias/references/generated)
 * from the code, or checks that they are what the code makes today.
 *
 *   npm run skill:generate    write the pages
 *   npm run skill:check       build them in memory; exit 1 with a plain summary
 *                             of what differs if any page on disk is not the same
 *
 * The pages are deterministic: no dates, no machine paths, LF endings, lists in
 * code-point order. They are never edited by hand; change the code (or the
 * generator) and run `npm run skill:generate`. CI and `npm test` run the check.
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { renderCodeMap } from "./codemap";
import { REPO_ROOT, byCodePoint, readText } from "./lib";
import { renderNight } from "./night";
import { checkSkillPaths } from "./paths";
import { renderRoutes } from "./routes";
import { renderSettings } from "./settings";
import { renderTools } from "./tools";

/** Where the pages live, from the repository root. */
export const GENERATED_DIR = "skills/teiresias/references/generated";

/** Every generated page: its path from the repository root, and its text. */
export function buildAll(root: string = REPO_ROOT): Map<string, string> {
  const pages: Array<[string, () => string]> = [
    ["tools.md", () => renderTools(root)],
    ["codebase-map.md", () => renderCodeMap(root)],
    ["night.md", () => renderNight(root)],
    ["routes.md", () => renderRoutes(root)],
    ["settings.md", () => renderSettings(root)],
  ];
  const out = new Map<string, string>();
  for (const [name, render] of pages) out.set(`${GENERATED_DIR}/${name}`, render());
  return out;
}

const shorten = (line: string): string => (line.length > 110 ? `${line.slice(0, 107)}...` : line);

/** What differs between a page as the code makes it and as it is on disk, in a few plain lines. */
function describeDifference(rel: string, wanted: string, found: string): string {
  const want = wanted.split("\n");
  const have = found.split("\n");
  let first = 0;
  while (first < want.length && first < have.length && want[first] === have[first]) first++;
  const count = new Map<string, number>();
  for (const line of want) count.set(line, (count.get(line) ?? 0) + 1);
  let onlyOnDisk = 0;
  for (const line of have) {
    const n = count.get(line) ?? 0;
    if (n > 0) count.set(line, n - 1);
    else onlyOnDisk++;
  }
  const missingFromDisk = [...count.values()].reduce((a, b) => a + b, 0);
  return [
    `${rel} is out of date: ${missingFromDisk} line(s) the code makes are not in it, ${onlyOnDisk} line(s) in it the code no longer makes.`,
    `  first difference at line ${first + 1}:`,
    `    code makes: ${shorten(want[first] ?? "(end of page)")}`,
    `    on disk:    ${shorten(have[first] ?? "(end of page)")}`,
  ].join("\n");
}

export interface CheckResult {
  ok: boolean;
  problems: string[];
}

/** Builds the pages in memory and compares them with the files on disk. */
export function checkGenerated(root: string = REPO_ROOT): CheckResult {
  const problems: string[] = [];
  const pages = buildAll(root);
  for (const [rel, wanted] of pages) {
    const file = path.join(root, ...rel.split("/"));
    if (!existsSync(file)) {
      problems.push(`${rel} is missing.`);
      continue;
    }
    // Line endings are the version control system's business; the page is what it says.
    const found = readText(file);
    if (found !== wanted) problems.push(describeDifference(rel, wanted, found));
  }
  const dir = path.join(root, ...GENERATED_DIR.split("/"));
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).sort(byCodePoint)) {
      if (!pages.has(`${GENERATED_DIR}/${name}`)) problems.push(`${GENERATED_DIR}/${name} is not a page the generator makes: remove it (generated pages are never kept by hand).`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** Writes the pages. Returns the paths written. */
export function writeGenerated(root: string = REPO_ROOT): string[] {
  const pages = buildAll(root);
  const dir = path.join(root, ...GENERATED_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const [rel, text] of pages) {
    writeFileSync(path.join(root, ...rel.split("/")), text, "utf8");
    written.push(rel);
  }
  return written;
}

function main(argv: string[]): number {
  if (argv.includes("--check")) {
    const result = checkGenerated();
    const paths = checkSkillPaths();
    if (result.ok && paths.ok) {
      console.log(`skill: generated pages are up to date, and the ${paths.checked} repository paths its pages name exist`);
      return 0;
    }
    if (!result.ok) {
      console.error(result.problems.join("\n"));
      console.error("\nThe generated pages of the skill are out of date. Run `npm run skill:generate` and commit the result.");
    }
    if (!paths.ok) {
      console.error(paths.problems.join("\n"));
      console.error("\nA page of the skill names a path that is not in the repository. Fix the page (the file was renamed or removed), or the backticks if it was never a path.");
    }
    return 1;
  }
  for (const rel of writeGenerated()) console.log(`wrote ${rel}`);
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
