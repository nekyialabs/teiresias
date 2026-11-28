/**
 * Shared helpers for the skill generator: reading the repository the same way
 * on every machine, finding the leading comment of a file, and writing the
 * tables the generated pages are made of.
 *
 * Everything here is deterministic: text is read with LF endings, paths use
 * "/", and lists are sorted by code point, never by locale, so Windows and
 * Linux produce the same bytes.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** The repository root: two folders above scripts/skill. */
export const REPO_ROOT = path.resolve(__dirname, "..", "..");

/** Locale-independent order. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A path as the pages write it: relative to `root`, with "/". */
export function posix(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join("/");
}

/** A file's text with LF endings, so a Windows checkout reads as a Linux one. */
export function readText(absolute: string): string {
  return readFileSync(absolute, "utf8").replace(/\r\n?/g, "\n");
}

/** Every file under `dir` (absolute paths), sorted by code point of the relative path. Skips node_modules, dist and dot-folders. */
export function walkFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  const visit = (current: string): void => {
    for (const name of readdirSync(current)) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const absolute = path.join(current, name);
      if (statSync(absolute).isDirectory()) visit(absolute);
      else out.push(absolute);
    }
  };
  visit(dir);
  return out.sort((a, b) => byCodePoint(posix(root, a), posix(root, b)));
}

// ---------------------------------------------------------------------------
// Leading comments
// ---------------------------------------------------------------------------

/** Lines that are decoration, not words: rules of dashes, equals signs and the like. */
const isRule = (line: string): boolean => line.trim() !== "" && !/[A-Za-z0-9]/.test(line);

/** A comment's text with its markers taken off, as lines. */
export function cleanBlock(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*\/?\*+\/?\s?/, "")
        .replace(/\*+\/\s*$/, "")
        .replace(/^\s*(\/\/+|--+|#+)\s?/, "")
        .replace(/^(={2,}|-{3,})\s+/, "")
        .replace(/\s+$/, ""),
    )
    .filter((line) => !isRule(line));
}

/**
 * The comment a file opens with, as lines without markers, or null.
 * TypeScript, JavaScript and CSS open with a block or a run of "//" lines;
 * SQL with "--" lines; HTML with a comment; Markdown with its first paragraph.
 */
export function leadingComment(file: string, text: string): string[] | null {
  const ext = path.extname(file).toLowerCase();
  let body = text.replace(/^﻿/, "").replace(/^#!.*\n/, "");
  if ([".ts", ".tsx", ".js", ".mjs", ".cjs", ".css"].includes(ext)) {
    // A pragma line ("// @ts-nocheck") is not a description.
    body = body.replace(/^(\s*\/\/\s*(@ts-|eslint|prettier|istanbul)[^\n]*\n)+/, "");
    body = body.replace(/^\s*(["'])use (strict|client)\1;?\s*\n/, "");
    const trimmed = body.replace(/^\s+/, "");
    if (trimmed.startsWith("/*")) {
      const end = trimmed.indexOf("*/");
      return end < 0 ? null : cleanBlock(trimmed.slice(0, end + 2));
    }
    if (trimmed.startsWith("//")) {
      const lines: string[] = [];
      for (const line of trimmed.split("\n")) {
        if (!line.startsWith("//")) break;
        lines.push(line);
      }
      return cleanBlock(lines.join("\n"));
    }
    if (ext === ".ts" || ext === ".tsx") return headerAfterImports(file, text);
    return null;
  }
  if (ext === ".sql") {
    const lines: string[] = [];
    for (const line of body.replace(/^\s+/, "").split("\n")) {
      if (!line.startsWith("--")) break;
      if (/^--\s*teiresias:/.test(line)) continue;
      lines.push(line);
    }
    return lines.length ? cleanBlock(lines.join("\n")) : null;
  }
  if ([".sh", ".yml", ".yaml"].includes(ext)) {
    const lines: string[] = [];
    for (const line of body.replace(/^\s+/, "").split("\n")) {
      if (!line.startsWith("#")) break;
      lines.push(line);
    }
    return lines.length ? cleanBlock(lines.join("\n")) : null;
  }
  if (ext === ".html") {
    const trimmed = body.replace(/^\s*<!doctype[^>]*>\s*/i, "").replace(/^\s+/, "");
    if (!trimmed.startsWith("<!--")) return null;
    const end = trimmed.indexOf("-->");
    return end < 0 ? null : cleanBlock(trimmed.slice(4, end));
  }
  if (ext === ".md") {
    const out: string[] = [];
    for (const line of body.split("\n")) {
      if (/^#+\s/.test(line) && out.length === 0) continue; // the title is the file's name, not its purpose
      if (line.trim() === "") {
        if (out.length) break;
        continue;
      }
      out.push(line.trim());
    }
    return out.length ? out : null;
  }
  return null;
}

/**
 * A file whose imports come first and whose description follows them: the first comment after the
 * import block that is set apart from the code under it by a blank line. A comment stuck to the
 * declaration under it belongs to that declaration, not to the file.
 */
function headerAfterImports(file: string, text: string): string[] | null {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let start = 0;
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement)) start = statement.end;
    else break;
  }
  const ranges = ts.getLeadingCommentRanges(text, start) ?? [];
  const groups: Array<{ end: number; start: number; text: string }> = [];
  for (const range of ranges) {
    const piece = text.slice(range.pos, range.end);
    const last = groups[groups.length - 1];
    // consecutive "//" lines are one comment
    const joins = last && piece.startsWith("//") && last.text.startsWith("//") && !/\n[ \t]*\n/.test(text.slice(last.end, range.pos));
    if (joins) {
      last.end = range.end;
      last.text = `${last.text}\n${piece}`;
    } else {
      groups.push({ start: range.pos, end: range.end, text: piece });
    }
  }
  for (let i = 0; i < groups.length; i++) {
    const rest = text.slice(groups[i].end, i + 1 < groups.length ? groups[i + 1].start : undefined);
    // Set apart: a blank line between the comment and whatever comes next (another comment, or the code).
    const gap = i + 1 < groups.length ? rest : rest.split(/\S/)[0];
    const banner = /^\/\/\s*-{2,}/.test(groups[i].text);
    if (/\n[ \t]*\n/.test(gap) && !banner) {
      const lines = cleanBlock(groups[i].text);
      return lines.some((l) => l.trim() !== "") ? lines : null;
    }
  }
  return null;
}

/** Words that end in a period without ending a sentence. */
const NOT_THE_END = /(?:\b(?:e\.g|i\.e|etc|vs|cf|no|st|dr|mr|mrs|ms|approx)|\b[A-Za-z])$/i;

/** The most a one-line purpose says. */
const MAX_PURPOSE = 200;

/** The sentences of the first paragraph of some prose, each on one line. */
export function sentencesOf(lines: string[] | string | null): string[] {
  if (lines === null) return [];
  const text = Array.isArray(lines) ? lines.join("\n") : lines;
  const paragraph = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p !== "");
  if (!paragraph) return [];
  const flat = paragraph.replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  const out: string[] = [];
  let start = 0;
  const boundary = /[.!?](?=\s+\S|\s*$)/g;
  for (let m = boundary.exec(flat); m; m = boundary.exec(flat)) {
    if (m[0] === "." && NOT_THE_END.test(flat.slice(start, m.index))) continue;
    out.push(flat.slice(start, m.index + 1).trim());
    start = m.index + 1;
  }
  if (flat.slice(start).trim() !== "") out.push(flat.slice(start).trim());
  return out;
}

/** A sentence kept to one line's worth. */
function capped(sentence: string): string {
  if (sentence.length <= MAX_PURPOSE) return sentence;
  const cut = sentence.slice(0, MAX_PURPOSE - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).replace(/[\s,;:(—-]+$/, "")}…`;
}

/** The first sentence of some prose, on one line, or null when there is no prose. */
export function firstSentence(lines: string[] | string | null): string | null {
  const first = sentencesOf(lines)[0];
  return first ? capped(first) : null;
}

/** The first sentences of some prose, until they say at least `minChars` (a bare "Record an episode." says little). */
export function leadSentences(lines: string[] | string | null, minChars = 60): string | null {
  const all = sentencesOf(lines);
  if (!all.length) return null;
  let text = all[0];
  for (let i = 1; i < all.length && text.length < minChars && i < 3; i++) text = `${text} ${all[i]}`;
  return capped(text);
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/** The line every generated page opens with. */
export const BANNER =
  "<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->";

/** One cell of a table: one line, with the bar escaped. */
export function cell(text: string | null | undefined): string {
  return (text ?? "").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();
}

/** A markdown table. */
export function table(head: string[], rows: string[][]): string {
  const lines = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const row of rows) lines.push(`| ${row.map(cell).join(" | ")} |`);
  return lines.join("\n");
}

/** A page: the banner, then the parts, ending in one newline. */
export function page(...parts: string[]): string {
  return `${[BANNER, ...parts].join("\n\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------
// TypeScript sources
// ---------------------------------------------------------------------------

/** A parsed source file. */
export function parseSource(absolute: string): ts.SourceFile {
  return ts.createSourceFile(absolute, readText(absolute), ts.ScriptTarget.Latest, true, absolute.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** The text of a node as written, on one line. */
export function oneLine(node: ts.Node, sf: ts.SourceFile): string {
  return node.getText(sf).replace(/\s+/g, " ").trim();
}

/** The string a node stands for, when it is a string literal (or a template with no holes), else null. */
export function stringOf(node: ts.Node | undefined): string | null {
  if (!node) return null;
  return ts.isStringLiteralLike(node) ? node.text : null;
}

/** The comments directly above a node, as lines without markers, or null. With `docOnly`, only the last block doc comment counts. */
export function commentsAbove(node: ts.Node, sf: ts.SourceFile, docOnly: boolean): string[] | null {
  const text = sf.getFullText();
  const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
  const wanted = docOnly
    ? ranges.filter((r) => text.slice(r.pos, r.pos + 3) === "/**").slice(-1)
    : // the "//" lines above the node, without banner lines like "// --- Section ---"
      ranges.filter((r) => r.kind === ts.SyntaxKind.SingleLineCommentTrivia && !/^\/\/\s*-{2,}.*-{2,}\s*$/.test(text.slice(r.pos, r.end)));
  if (!wanted.length) return null;
  const lines = cleanBlock(wanted.map((r) => text.slice(r.pos, r.end)).join("\n"));
  return lines.length ? lines : null;
}
