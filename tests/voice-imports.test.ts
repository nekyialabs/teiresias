// src/voice holds the Mind's wording and must load before anything else is
// ready: it imports shared/constants, shared/text, shared/time and other voice
// files, and types (erased). A voice file that imported a tool would make the
// two load into each other, and a constant would be read before it exists.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const DIR = join(__dirname, "..", "src", "voice");
const ALLOWED = [/^\.\/[a-z-]+$/, /^\.\.\/shared\/(constants|text|time)$/];

test("a voice file imports only the leaves, never a tool", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length >= 20, `expected the voice files, found ${files.length}`);
  for (const file of files) {
    const text = readFileSync(join(DIR, file), "utf8");
    // import { a } from "x"; import type { a } from "x"; multi-line lists too
    for (const m of text.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gms)) {
      if (m[1]) continue; // a type import is erased
      assert.ok(ALLOWED.some((re) => re.test(m[2])), `${file} imports ${m[2]} (a voice file may import only shared/constants, shared/text, shared/time and other voice files)`);
    }
  }
});

// The leaves a voice file imports must not import the voice back: that is the cycle this rule exists to prevent.
test("the leaves the voice reads import nothing from the voice", () => {
  for (const leaf of ["constants.ts", "text.ts", "time.ts"]) {
    const text = readFileSync(join(__dirname, "..", "src", "shared", leaf), "utf8");
    assert.doesNotMatch(text, /from\s+"\.\.\/voice\//, `src/shared/${leaf} imports the voice`);
  }
});
