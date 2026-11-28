/**
 * The quick check: every test file that needs no database, about 1,350 tests in under a minute.
 *
 *   npm run test:quick
 *
 * For checking as you go. It is not the check before a merge: that is the whole suite (`npm test`), because most of
 * what Teiresias does goes through a database, and those tests are the ones left out here.
 *
 * A file needs a database when it imports PGlite, the test database helper (tests/helpers/test-db.ts), or a helper
 * that does (found here, not listed by hand, so a new helper or test file is sorted without anyone editing this).
 * Extra arguments are passed on to the test runner (e.g. --test-name-pattern).
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tests = path.join(root, "tests");
const helpers = path.join(tests, "helpers");

const usesPglite = (text) => /@electric-sql\/pglite/.test(text);
const importsHelper = (text, names) => names.some((n) => new RegExp(`helpers/${n}["']`).test(text) || new RegExp(`\\./${n}["']`).test(text));

// Helpers that reach a database, directly or through another helper; repeated until nothing new is found.
const helperText = new Map(
  readdirSync(helpers).filter((f) => f.endsWith(".ts")).map((f) => [f.replace(/\.ts$/, ""), readFileSync(path.join(helpers, f), "utf8")]),
);
const dbHelpers = new Set([...helperText].filter(([, text]) => usesPglite(text)).map(([name]) => name));
for (let grew = true; grew; ) {
  grew = false;
  for (const [name, text] of helperText) {
    if (!dbHelpers.has(name) && importsHelper(text, [...dbHelpers])) {
      dbHelpers.add(name);
      grew = true;
    }
  }
}

const files = readdirSync(tests)
  .filter((f) => f.endsWith(".test.ts"))
  .filter((f) => {
    const text = readFileSync(path.join(tests, f), "utf8");
    return !usesPglite(text) && !importsHelper(text, [...dbHelpers]);
  })
  .map((f) => path.join("tests", f));

console.log(`test:quick: ${files.length} test files with no database (the rest need one: run \`npm test\` for all of them)`);
const tsx = createRequire(path.join(root, "package.json")).resolve("tsx/cli");
const run = spawnSync(process.execPath, [tsx, "--test", ...process.argv.slice(2), ...files], { cwd: root, stdio: "inherit", windowsHide: true });
process.exit(run.status ?? 1);
