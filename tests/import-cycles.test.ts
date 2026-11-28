// No runtime import cycles in src/ (Phase 2 D5). Two modules that import each
// other, or a ring of them, load into one another: whichever is loaded first
// reads the other's exports before they exist, and the one thing that works
// around it is a dynamic import placed where the cycle would bite. This walks
// the import graph of src/ with the TypeScript compiler API and fails on a
// cycle of value imports. `import type` (and `export type`, and an import whose
// every name is `type`) is erased at runtime and is not an edge. A dynamic
// import() and a require() are edges: they are the usual way a cycle is hidden.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import ts from "typescript";

const SRC = join(__dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

/** The relative module specifiers a file loads at runtime. */
function runtimeImports(path: string, code: string): string[] {
  const sf = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const allTypeNames = (els: readonly { isTypeOnly: boolean }[]) => els.length > 0 && els.every((e) => e.isTypeOnly);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const erased = !!c && (c.isTypeOnly
        || (!c.name && !!c.namedBindings && ts.isNamedImports(c.namedBindings) && allTypeNames(c.namedBindings.elements)));
      if (!erased) specs.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const erased = n.isTypeOnly
        || (!!n.exportClause && ts.isNamedExports(n.exportClause) && allTypeNames(n.exportClause.elements));
      if (!erased) specs.push(n.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(n) && !n.isTypeOnly
      && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
      specs.push(n.moduleReference.expression.text);
    } else if (ts.isCallExpression(n) && n.arguments.length >= 1 && ts.isStringLiteralLike(n.arguments[0])
      && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      specs.push(n.arguments[0].text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return specs.filter((s) => s.startsWith("."));
}

/** The groups of modules that load into one another (strongly connected, more than one, or one that loads itself). */
function cycles(graph: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  let next = 0;
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1 || graph.get(v)?.has(v)) found.push(group.sort());
    }
  };
  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  return found;
}

function importGraph(files: string[]): Map<string, Set<string>> {
  const known = new Set(files);
  const graph = new Map<string, Set<string>>();
  for (const file of files) {
    const edges = new Set<string>();
    for (const spec of runtimeImports(file, readFileSync(file, "utf8"))) {
      const base = resolve(dirname(file), spec);
      const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((c) => known.has(c) && existsSync(c));
      if (target) edges.add(target);
    }
    graph.set(file, edges);
  }
  return graph;
}

test("the detector: a ring of value imports is a cycle; type imports are not edges", () => {
  const ring = new Map([["a", new Set(["b"])], ["b", new Set(["c"])], ["c", new Set(["a"])], ["d", new Set(["a"])]]);
  assert.deepEqual(cycles(ring), [["a", "b", "c"]]);
  assert.deepEqual(cycles(new Map([["a", new Set(["a"])]])), [["a"]]);
  assert.deepEqual(cycles(new Map([["a", new Set(["b"])], ["b", new Set<string>()]])), []);

  const specs = runtimeImports("x.ts", [
    `import { a } from "./value";`,
    `import type { b } from "./type-only";`,
    `import { type c, type d } from "./all-type-names";`,
    `import { e, type f } from "./mixed";`,
    `import "./side-effect";`,
    `export { g } from "./re-export";`,
    `export type { h } from "./type-re-export";`,
    `const lazy = await import("./dynamic");`,
    `import { z } from "not-relative";`,
  ].join("\n"));
  assert.deepEqual(specs, ["./value", "./mixed", "./side-effect", "./re-export", "./dynamic"]);
});

test("src/ has no runtime import cycle", () => {
  const files = sourceFiles(SRC);
  assert.ok(files.length > 200, `expected the source files, found ${files.length}`);
  const found = cycles(importGraph(files));
  const say = (group: string[]) => group.map((f) => relative(SRC, f).split(sep).join("/")).join(" <-> ");
  assert.deepEqual(found.map(say), [], "modules that load into one another");
});
