// One owner for the text normalisers (Phase 2 D1). commitments.ts and
// identity-hunt.ts each had a words-only normaliser; they are one function,
// plainWords. Held here to both originals, kept as copies, over fixed edge
// cases and a seeded run of mixed strings (quotes, case, symbols, spaces).
import test from "node:test";
import assert from "node:assert/strict";
import { lexiconKey, plainWords } from "../src/shared/text";

const straighten = (s: string): string => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
const oldCommitments = (s: string): string => straighten(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
const oldFingerprint = (s: string): string => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const oldLexiconKey = (raw: unknown): string =>
  typeof raw === "string" ? raw.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ") : "";

const fixed = [
  "", " ", "Hello, World!", "I'll do it — tomorrow.", "I’ll do it tomorrow", "“Quoted” ‘single’ ʼmodifier",
  "tab\tand\nnewline  and   spaces", " nbsp  and ﻿bom", "İstanbul ÉCOLE café 思念 тоска 🥺", "a_b-c.d/e", "ABC123 def456", "!!!", "x",
];

let seed = 20261026;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const alphabet = [..."abcXYZ019 \t\n.,;:!?'\"-_/()[]"].concat(["’", "‘", "ʼ", "“", "”", "é", "İ", "ß", "思", "🥺", " ", " ", "﻿", "‍"]);
const mixed: string[] = [];
for (let i = 0; i < 3000; i++) {
  let s = "";
  for (let n = Math.floor(rnd() * 24); n > 0; n--) s += alphabet[Math.floor(rnd() * alphabet.length)];
  mixed.push(s);
}

test("plainWords is both words-only normalisers it replaced", () => {
  for (const s of [...fixed, ...mixed]) {
    assert.equal(plainWords(s), oldCommitments(s), JSON.stringify(s));
    assert.equal(plainWords(s), oldFingerprint(s), JSON.stringify(s));
  }
  assert.equal(plainWords("  It’s  “Fine”, really! "), "it s fine really");
});

test("lexiconKey is the lexicon form it was, and anything but a string is empty", () => {
  for (const s of [...fixed, ...mixed]) assert.equal(lexiconKey(s), oldLexiconKey(s), JSON.stringify(s));
  assert.equal(lexiconKey("  Quiet   Pride "), "quiet pride");
  for (const v of [null, undefined, 3, {}, ["a"]]) assert.equal(lexiconKey(v), "");
});
