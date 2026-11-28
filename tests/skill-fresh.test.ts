// The skill's generated pages (skills/teiresias/references/generated) are made from the code and are
// never edited by hand. This is the same check CI runs (`npm run skill:check`), in the test run, so a page
// that has gone stale fails here, locally, with the line that differs. Fix it with `npm run skill:generate`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { REPO_ROOT, firstSentence, leadSentences, leadingComment } from "../scripts/skill/lib";
import { GENERATED_DIR, buildAll, checkGenerated } from "../scripts/skill/generate";
import { checkSkillPaths, claimedPath, inlineCode } from "../scripts/skill/paths";
import { KNOWN_LAYER_FUNCTIONS } from "../scripts/skill/tools";
import { TOOLS } from "../src/mcp/registry";

test("the generated pages are what the code makes today", () => {
  const result = checkGenerated();
  assert.ok(result.ok, `${result.problems.join("\n")}\n\nRun \`npm run skill:generate\` and commit the pages.`);
});

test("every repository path the skill's pages write in backticks exists", () => {
  const result = checkSkillPaths();
  assert.ok(result.checked > 200, `only ${result.checked} paths were read: the check is not reading the pages`);
  assert.ok(result.ok, `${result.problems.join("\n")}\n\nFix the page (a file was renamed or removed), or the backticks if it was never a path.`);
});

test("the path check reads inline code outside fences, and knows a repository path from a data folder's", () => {
  const text = ["See `src/db.ts` and `house.json`.", "```", "`tests/not-read.ts` is in a fence", "```", "`npm run build` and `~/.claude/skills/teiresias`", "Two: `docs/a.md` `docs/b.md`"].join("\n");
  assert.deepEqual(inlineCode(text).map((c) => [c.line, c.text]), [[1, "src/db.ts"], [1, "house.json"], [5, "npm run build"], [5, "~/.claude/skills/teiresias"], [6, "docs/a.md"], [6, "docs/b.md"]]);
  const top = new Set(["src", "tests", "docs", "migrations"]);
  assert.equal(claimedPath("src/db.ts", top), "src/db.ts");
  assert.equal(claimedPath("src/memory/", top), "src/memory");
  assert.equal(claimedPath("src/shared/cue.ts:120", top), "src/shared/cue.ts");
  assert.equal(claimedPath("docs/updates.md#the-log", top), "docs/updates.md");
  assert.equal(claimedPath("references/generated/tools.md", top), "references/generated/tools.md");
  assert.equal(claimedPath("backups/before-3.2.0", top), null, "a folder of a house's data is not the repository's");
  assert.equal(claimedPath("house.json", top), null, "no slash, no claim");
  assert.equal(claimedPath("GET /api/cue", top), null);
  assert.equal(claimedPath("~/.claude/skills", top), null);
  assert.equal(claimedPath("https://example.org/src/x", top), null);
});

test("a path that is gone is named, with its page and line; a pattern holds when its folder does", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "skill-paths-"));
  try {
    for (const dir of ["src/tools", "skills/teiresias/references", "migrations/postgres"]) mkdirSync(path.join(root, ...dir.split("/")), { recursive: true });
    writeFileSync(path.join(root, "src", "tools", "here.ts"), "export {};\n");
    writeFileSync(path.join(root, "skills", "teiresias", "references", "other.md"), "# other\n");
    writeFileSync(
      path.join(root, "skills", "teiresias", "SKILL.md"),
      ["# page", "Here: `src/tools/here.ts`, `src/tools/<area>/<verb>.ts`, `migrations/postgres/NNNN_name.sql`, `references/other.md`.", "Gone: `src/tools/gone.ts` and `src/nowhere/<x>.ts`."].join("\n"),
    );
    const result = checkSkillPaths(root);
    assert.equal(result.checked, 6);
    assert.deepEqual(result.problems, [
      "skills/teiresias/SKILL.md:3 names `src/tools/gone.ts`, which is not in the repository.",
      "skills/teiresias/SKILL.md:3 names `src/nowhere/<x>.ts`, which is not in the repository.",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the pages are the same twice running, with LF endings and nothing that depends on the machine", () => {
  const first = buildAll();
  const second = buildAll();
  assert.deepEqual([...first.keys()], [...second.keys()]);
  const root = REPO_ROOT.split(path.sep).join("/");
  for (const [file, text] of first) {
    assert.equal(text, second.get(file), `${file} differs between two builds`);
    assert.ok(!text.includes("\r"), `${file} has a carriage return`);
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${file} should end in exactly one newline`);
    assert.ok(!text.includes(root) && !text.includes(REPO_ROOT), `${file} names this machine's path`);
    assert.ok(!/generated (on|at) /i.test(text), `${file} says when it was made`);
    assert.ok(text.startsWith("<!-- GENERATED"), `${file} does not open with the generated banner`);
    assert.ok(file.startsWith(`${GENERATED_DIR}/`));
  }
});

test("every tool of the registry is on the tools page, once", () => {
  const text = buildAll().get(`${GENERATED_DIR}/tools.md`)!;
  for (const tool of TOOLS) {
    const headings = text.split("\n").filter((line) => line === `#### \`${tool.name}\``);
    assert.equal(headings.length, 1, `${tool.name} should have exactly one section on the tools page`);
  }
});

test("surface.ts applies no layer of switches that the tools page does not know about", () => {
  const surface = readFileSync(path.join(REPO_ROOT, "src/mcp/surface.ts"), "utf8");
  const listTools = surface.slice(surface.indexOf("export async function listTools"), surface.indexOf("export async function knownToolNames"));
  const applied = [...listTools.matchAll(/\b(\w+Tools)\((?:registry|tools), /g)].map((m) => m[1]).filter((name) => name !== "listTools");
  assert.ok(applied.length >= 5, "expected listTools to apply several layers");
  const unknown = applied.filter((name) => !KNOWN_LAYER_FUNCTIONS.includes(name));
  assert.deepEqual(unknown, [], "src/mcp/surface.ts listTools applies a layer scripts/skill/tools.ts (LAYERS) does not know: add it, then `npm run skill:generate`");
});

test("a one-line purpose is the first sentence of a comment", () => {
  assert.equal(firstSentence(["Subconscious orchestrator. Runs on cron schedule.", "", "More."]), "Subconscious orchestrator.");
  assert.equal(firstSentence(["Reads the thing, e.g. the other thing, and stops. Then more."]), "Reads the thing, e.g. the other thing, and stops.");
  assert.equal(firstSentence(["Spread over", "two lines and ending here. Next."]), "Spread over two lines and ending here.");
  assert.equal(firstSentence(["src/db.ts is the layer. The rest."]), "src/db.ts is the layer.");
  assert.equal(firstSentence([]), null);
  assert.equal(firstSentence(null), null);
  assert.equal(leadSentences(["Record an episode. Texture for the day, who was there and what changed."]), "Record an episode. Texture for the day, who was there and what changed.");
  assert.ok((firstSentence(["x".repeat(500)]) ?? "").length <= 200);
});

test("a file's purpose is the comment it opens with, and none when it opens with code", () => {
  assert.deepEqual(leadingComment("a.ts", "/**\n * Does the thing.\n *\n * More.\n */\nimport x from \"y\";\n"), ["", "Does the thing.", "", "More.", ""]);
  assert.deepEqual(leadingComment("a.ts", "// Does the thing.\n// More.\n\nimport x from \"y\";\n"), ["Does the thing.", "More."]);
  assert.equal(leadingComment("a.ts", "import x from \"y\";\n/** Not the file's. */\nexport const a = 1;\n"), null);
  assert.deepEqual(leadingComment("a.sql", "-- teiresias: no-transaction\n-- Adds the index.\nCREATE INDEX a ON b (c);\n"), ["Adds the index."]);
});
