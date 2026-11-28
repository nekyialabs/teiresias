// The list of common English words and how a cue token is matched against it (src/shared/common-english.ts): apostrophes, accents,
// possessives, hyphenated words, and the program built with the list inlined so that it needs no data file at run time.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { commonEnglish, isCommonWord, parseWordList, plainToken, unaccented } from "../src/shared/common-english";

const ROOT = path.resolve(__dirname, "..");
const LIST = path.join(ROOT, "src", "shared", "data", "common-english.txt");

test("curly apostrophes are plain ones, in the loader and in the lookup", () => {
  assert.equal(plainToken("Don’t"), "don't");
  assert.equal(plainToken("‘tis"), "'tis");
  const list = parseWordList("Don’t\ncan‘t\n");
  assert.deepEqual([...list].sort(), ["can't", "don't"]);
  assert.equal(isCommonWord("don’t", list), true, "a curly token is found by a plain entry");
  assert.equal(isCommonWord("don't", parseWordList("don’t")), true, "and a plain token by a curly entry");
  assert.equal(isCommonWord("don’t", commonEnglish()), true, "in the real list too");
});

test("a possessive is common when its base is", () => {
  const list = parseWordList("dad\nmum\n");
  assert.equal(isCommonWord("dad's", list), true);
  assert.equal(isCommonWord("dad’s", list), true);
  assert.equal(isCommonWord("marrowby's", list), false);
  assert.equal(isCommonWord("'s", list), false);
});

test("a hyphenated token is common when every part is", () => {
  const list = parseWordList("day\nto\nself\nhelp\n");
  assert.equal(isCommonWord("day-to-day", list), true);
  assert.equal(isCommonWord("self-help", list), true);
  assert.equal(isCommonWord("self-marrowby", list), false, "one uncommon part keeps it rare");
  const real = commonEnglish();
  assert.equal(isCommonWord("day-to-day", real), true);
  assert.equal(isCommonWord("self-help", real), true);
  assert.equal(isCommonWord("quilickwen-help", real), false);
});

test("accents are folded on both sides", () => {
  assert.equal(unaccented("café"), "cafe");
  assert.equal(isCommonWord("cafe", parseWordList("café")), true, "a plain token, an accented entry");
  assert.equal(isCommonWord("café", parseWordList("cafe")), true, "an accented token, a plain entry");
  assert.equal(isCommonWord("CAFÉ", parseWordList("cafe")), true);
  assert.equal(isCommonWord("cafe", commonEnglish()), true, "the real list holds café");
  assert.equal(isCommonWord("café", commonEnglish()), true);
  assert.equal(isCommonWord("zeppelin", commonEnglish()), false);
});

test("the list's header says accented letters occur, and they do", () => {
  const text = readFileSync(LIST, "utf8");
  const header = text.split(/\r?\n/).slice(0, 8).join("\n");
  assert.doesNotMatch(header, /letters and apostrophes only/);
  assert.match(header, /accented letters/);
  assert.ok(/[à-ÿ]/.test(text.split(/\r?\n/).filter((l) => !l.startsWith("#")).join("\n")));
});

// ---------------------------------------------------------------------------
// The built program
// ---------------------------------------------------------------------------

test("the built program has the list inlined: it works with no data file beside it, and without the inlining it reads none", async () => {
  const esbuild = createRequire(createRequire(path.join(ROOT, "package.json")).resolve("tsx/package.json"))("esbuild") as {
    build(options: Record<string, unknown>): Promise<unknown>;
  };
  const dir = mkdtempSync(path.join(tmpdir(), "common-english-bundle-"));
  try {
    const entry = path.join(dir, "entry.ts");
    writeFileSync(entry, `import { commonEnglish, isCommonWord } from ${JSON.stringify(path.join(ROOT, "src", "shared", "common-english.ts").replace(/\\/g, "/"))};\n` +
      `const words = commonEnglish();\nconsole.log(JSON.stringify({ size: words.size, help: isCommonWord("help", words), kiln: isCommonWord("kiln", words) }));\n`);
    const build = async (out: string, inlined: boolean): Promise<string> => {
      const file = path.join(dir, out, "cli.cjs");
      mkdirSync(path.dirname(file), { recursive: true });
      await esbuild.build({
        entryPoints: [entry], outfile: file, bundle: true, platform: "node", format: "cjs", target: "node20", logLevel: "silent",
        ...(inlined ? { define: { __COMMON_ENGLISH__: JSON.stringify(readFileSync(LIST, "utf8")) } } : {}),
      });
      return file;
    };
    // The bundle sits in a folder that has no data/ beside it; the cwd is another empty folder.
    const run = (file: string): { size: number; help: boolean; kiln: boolean } =>
      JSON.parse(execFileSync(process.execPath, [file], { cwd: dir, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    const withList = run(await build("inlined", true));
    assert.ok(withList.size > 10_000, `${withList.size} words`);
    assert.deepEqual([withList.help, withList.kiln], [true, false]);
    // The control: the same bundle without the inlining finds no file beside it, says so, and holds back nothing.
    const without = run(await build("plain", false));
    assert.equal(without.size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
