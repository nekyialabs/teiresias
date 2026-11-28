/**
 * Keeps the skill's hand-written pages true about where things are: every path of the repository written in backticks in
 * skills/teiresias/**.md must exist, so a file that is renamed or removed fails `npm run skill:check` (and `npm test`)
 * instead of leaving a page that points at nothing.
 *
 * What counts as a claim, and what does not:
 *   - Only inline code (`like this`) is read. Fenced blocks hold commands and examples, and are skipped.
 *   - A claim is a token with a "/" in it, no spaces, whose first folder is something the repository has at its top level
 *     (src, tests, docs, migrations, skills and the rest), or that is written from inside the skill (references/..., hooks/...,
 *     generated/...). A name that lives in a house's data folder (house.json, pg/data, backups/...) is not the repository's
 *     and is not checked.
 *   - A path may end in ":12" or "#section", or in a trailing "/" for a folder; those are taken off before it is looked up.
 *   - A pattern (it holds "<area>", "*", "{a,b}" or a run of N's such as NNNN) is checked as far as it is literal: the folder
 *     before the first pattern part must exist.
 *   - Generated pages are checked too (their text is made from the code), so a file that vanishes fails both ways.
 *
 * Pure of the machine: it reads the repository it is given, and says what is wrong in plain lines.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { REPO_ROOT, posix, readText, walkFiles } from "./lib";

/** Where the skill's own pages live, from the repository root. */
export const SKILL_DIR = "skills/teiresias";

export interface PathClaim {
  /** The page, from the repository root. */
  page: string;
  /** The line the claim is on (1-based). */
  line: number;
  /** The token as written, without its backticks. */
  text: string;
}

/** The inline code spans of a Markdown text, outside fenced blocks, with their lines. */
export function inlineCode(markdown: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  let fence: string | null = null;
  markdown.split("\n").forEach((raw, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (marker) {
      if (fence === null) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return;
    }
    if (fence !== null) return;
    for (const match of raw.matchAll(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g)) out.push({ line: index + 1, text: match[2].trim() });
  });
  return out;
}

const PATTERN = /[<>*{}]|N{3,}|0{3}N/;

/**
 * The path a code span claims, cleaned of a line number, an anchor and a trailing slash, or null when the span is not a
 * claim about a file of the repository ("npm run build", "GET /health", "house.json", "~/.claude/skills").
 */
export function claimedPath(span: string, topLevel: ReadonlySet<string>): string | null {
  if (/\s/.test(span) || !span.includes("/")) return null;
  if (/^(https?:|~|\/|\.\.?\/|%|\$)/.test(span)) return null;
  const cleaned = span.replace(/#.*$/, "").replace(/:\d+(-\d+)?$/, "").replace(/\/+$/, "");
  if (!/^[A-Za-z0-9_.\-\/<>*{},]+$/.test(cleaned)) return null;
  const first = cleaned.split("/")[0];
  if (topLevel.has(first) || first === "references" || first === "hooks" || first === "generated") return cleaned;
  return null;
}

/** The top-level names of the repository, for telling its paths from a data folder's. */
export function topLevelNames(root: string): Set<string> {
  const names = new Set<string>();
  for (const name of readdirSync(root)) {
    if (name === "node_modules" || name === "dist" || name === ".git") continue;
    if (name.startsWith(".") && name !== ".github") continue;
    names.add(name);
  }
  return names;
}

/** The literal part of a pattern: the folders before the first segment that holds a pattern mark. */
function literalPrefix(claimed: string): string {
  const kept: string[] = [];
  for (const segment of claimed.split("/")) {
    if (PATTERN.test(segment)) break;
    kept.push(segment);
  }
  return kept.join("/");
}

/** Whether a claim holds in this repository: a path from the root, else one written from inside the skill. */
export function claimHolds(root: string, claimed: string): boolean {
  const wanted = PATTERN.test(claimed) ? literalPrefix(claimed) : claimed;
  if (wanted === "") return false;
  const bases = ["", SKILL_DIR, `${SKILL_DIR}/references`];
  return bases.some((base) => existsSync(path.join(root, ...[...base.split("/"), ...wanted.split("/")].filter(Boolean))));
}

/** Every path claim of every Markdown page under the skill folder. */
export function pathClaims(root: string = REPO_ROOT): PathClaim[] {
  const top = topLevelNames(root);
  const dir = path.join(root, ...SKILL_DIR.split("/"));
  const claims: PathClaim[] = [];
  for (const file of walkFiles(root, dir)) {
    if (!file.endsWith(".md") || !statSync(file).isFile()) continue;
    const page = posix(root, file);
    for (const { line, text } of inlineCode(readText(file))) {
      const claimed = claimedPath(text, top);
      if (claimed) claims.push({ page, line, text: claimed });
    }
  }
  return claims;
}

export interface PathCheck {
  ok: boolean;
  problems: string[];
  /** How many claims were looked at, so a check that reads nothing cannot pass for one that read everything. */
  checked: number;
}

/** Looks up every claim and names the ones that point at nothing. */
export function checkSkillPaths(root: string = REPO_ROOT): PathCheck {
  const claims = pathClaims(root);
  const problems = claims
    .filter((claim) => !claimHolds(root, claim.text))
    .map((claim) => `${claim.page}:${claim.line} names \`${claim.text}\`, which is not in the repository.`);
  return { ok: problems.length === 0, problems, checked: claims.length };
}
