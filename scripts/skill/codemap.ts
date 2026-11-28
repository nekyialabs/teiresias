/**
 * references/generated/codebase-map.md: the folders of src/, scripts/,
 * migrations/ and dashboard/src/ down to the file, each file with the first
 * sentence of the comment it opens with. A file with no such comment is
 * marked, and counted, so it is easy to find and fill in; nothing is guessed.
 */

import path from "node:path";

import { byCodePoint, firstSentence, leadingComment, page, posix, readText, table, walkFiles } from "./lib";

/** The folders the map covers. */
export const MAPPED = ["src", "scripts", "migrations", "dashboard/src"] as const;

/** Files that can open with a comment saying what they are for; the rest (json, images) are listed without a purpose. */
const CAN_CARRY_A_COMMENT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".sql", ".md", ".html", ".sh", ".yml", ".yaml"]);

export interface MappedFile {
  path: string;
  dir: string;
  purpose: string | null;
  /** The file could have had a comment. */
  commentable: boolean;
}

/** Every file of the mapped folders, in order. */
export function mappedFiles(root: string): MappedFile[] {
  const out: MappedFile[] = [];
  for (const folder of MAPPED) {
    const base = path.join(root, ...folder.split("/"));
    for (const absolute of walkFiles(root, base)) {
      const rel = posix(root, absolute);
      const ext = path.extname(rel).toLowerCase();
      const commentable = CAN_CARRY_A_COMMENT.has(ext) && !rel.endsWith(".d.ts");
      const purpose = commentable ? firstSentence(leadingComment(rel, readText(absolute))) : null;
      out.push({ path: rel, dir: rel.slice(0, rel.lastIndexOf("/")), purpose, commentable });
    }
  }
  return out.sort((a, b) => byCodePoint(a.path, b.path));
}

export function renderCodeMap(root: string): string {
  const files = mappedFiles(root);
  const commentable = files.filter((f) => f.commentable);
  const missing = commentable.filter((f) => f.purpose === null);

  const dirs = [...new Set(files.map((f) => f.dir))].sort(byCodePoint);
  const tops = MAPPED.map((folder) => {
    const inside = files.filter((f) => f.path.startsWith(`${folder}/`));
    const here = inside.filter((f) => f.commentable);
    return [`\`${folder}/\``, String(inside.length), String(here.filter((f) => f.purpose === null).length)];
  });

  // The tree of folders, with how many files sit directly in each.
  const everyDir = new Set<string>();
  for (const dir of dirs) {
    const top = MAPPED.find((m) => dir === m || dir.startsWith(`${m}/`));
    if (!top) continue;
    for (let current = dir; current.length >= top.length; current = current.slice(0, current.lastIndexOf("/"))) {
      everyDir.add(current);
      if (current === top) break;
    }
  }
  const tree = [...everyDir].sort(byCodePoint).map((dir) => {
    const top = MAPPED.find((m) => dir === m || dir.startsWith(`${m}/`))!;
    const depth = dir.slice(top.length).split("/").filter(Boolean).length;
    const direct = files.filter((f) => f.dir === dir).length;
    return `${"  ".repeat(depth)}${depth === 0 ? dir : dir.slice(dir.lastIndexOf("/") + 1)}/${direct ? `  (${direct})` : ""}`;
  });

  const sections = dirs.map((dir) => {
    const inDir = files.filter((f) => f.dir === dir);
    const rows = inDir.map((f) => {
      const name = f.path.slice(dir.length + 1);
      const purpose = f.purpose ?? (f.commentable ? "_(no doc comment)_" : "");
      return [`\`${name}\``, purpose];
    });
    return [`### \`${dir}/\``, table(["File", "What it is"], rows)].join("\n\n");
  });

  return page(
    "# Codebase map",
    [
      "Every file in `src/`, `scripts/`, `migrations/` and `dashboard/src/`, with the first sentence of the comment the file opens with.",
      `${files.length} files; ${commentable.length} could carry a comment and ${missing.length} do not yet (they say _(no doc comment)_ below). When you write one, this page picks it up the next time you run \`npm run skill:generate\`.`,
      "Folders are listed in path order, so a folder's files come right after the folder.",
    ].join("\n\n"),
    "## Totals",
    table(["Folder", "Files", "Without a doc comment"], tops),
    "## The tree",
    ["The folders, with the number of files directly in each:", "", "```", ...tree, "```"].join("\n"),
    "## Folders",
    sections.join("\n\n"),
  );
}
