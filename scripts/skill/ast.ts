/**
 * Reading TypeScript sources the way the generator needs: which module an
 * imported name comes from, a function's declaration, a constant's value.
 * Used by the night page (the stages) and the settings page (the readers of
 * mind_settings). It reads the source with the compiler's parser; it never
 * runs it.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

import { parseSource } from "./lib";

const cache = new Map<string, ts.SourceFile>();

/** A source file, parsed once. */
export function source(absolute: string): ts.SourceFile {
  let sf = cache.get(absolute);
  if (!sf) {
    sf = parseSource(absolute);
    cache.set(absolute, sf);
  }
  return sf;
}

/** The file a relative module specifier names, from `fromFile`, or null (a package, or no such file). */
export function resolveModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface ImportedName {
  /** The file it comes from (null for a package). */
  file: string | null;
  /** The name it has there. */
  name: string;
}

/** The names a file imports, by the local name they have in it. */
export function importsOf(sf: ts.SourceFile): Map<string, ImportedName> {
  const out = new Map<string, ImportedName>();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const file = resolveModule(sf.fileName, statement.moduleSpecifier.text);
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) out.set(element.name.text, { file, name: (element.propertyName ?? element.name).text });
    }
  }
  return out;
}

/** A function declared at the top level of a file: `function f`, or `const f = (...) =>`. */
export function findFunction(sf: ts.SourceFile, name: string): ts.FunctionLikeDeclaration | null {
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          return decl.initializer;
        }
      }
    }
  }
  return null;
}

/** The node whose doc comment describes a function found by findFunction (the statement around an arrow function). */
export function docNodeOf(fn: ts.FunctionLikeDeclaration): ts.Node {
  if (ts.isFunctionDeclaration(fn)) return fn;
  // const f = () => {} : the comment sits above the variable statement
  let node: ts.Node = fn;
  while (node.parent && !ts.isVariableStatement(node)) node = node.parent;
  return node;
}

/** The value of a top-level `const NAME = "text"` (or a template with no holes), else null. */
export function stringConst(sf: ts.SourceFile, name: string): string | null {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) {
        const init = unwrap(decl.initializer);
        if (ts.isStringLiteralLike(init)) return init.text;
      }
    }
  }
  return null;
}

/** The value of a top-level `const NAME = 12`, else null. */
export function numberConst(sf: ts.SourceFile, name: string): number | null {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer && ts.isNumericLiteral(decl.initializer)) {
        return Number(decl.initializer.text);
      }
    }
  }
  return null;
}

/** An expression without its parentheses, `as` casts, `satisfies` and non-null marks. */
export function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
    current = current.expression;
  }
  return current;
}

/**
 * The string an expression stands for, following one identifier to a
 * constant in this file or an imported one, or `Object.KEY` to a property of
 * a constant object. Null when it cannot be told from the source.
 */
export function resolveString(sf: ts.SourceFile, expression: ts.Expression | undefined): string | null {
  if (!expression) return null;
  const e = unwrap(expression);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isIdentifier(e)) {
    const here = stringConst(sf, e.text);
    if (here !== null) return here;
    const imported = importsOf(sf).get(e.text);
    if (imported?.file) return stringConst(source(imported.file), imported.name);
    return null;
  }
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
    const holder = e.expression.text;
    const imported = importsOf(sf).get(holder);
    const owner = imported?.file ? source(imported.file) : sf;
    const objectName = imported?.name ?? holder;
    return objectProperty(owner, objectName, e.name.text);
  }
  return null;
}

/** `export const OBJECT = { key: "value" } as const` : the value of `key`. */
function objectProperty(sf: ts.SourceFile, objectName: string, key: string): string | null {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== objectName || !decl.initializer) continue;
      const init = unwrap(decl.initializer);
      if (!ts.isObjectLiteralExpression(init)) continue;
      for (const prop of init.properties) {
        const propName = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) ? prop.name.text : null;
        if (propName === key && ts.isPropertyAssignment(prop)) {
          const v = unwrap(prop.initializer);
          return ts.isStringLiteralLike(v) ? v.text : null;
        }
      }
    }
  }
  return null;
}

/** The string literal members of a top-level `type X = "a" | "b"`. */
export function stringUnion(sf: ts.SourceFile, typeName: string): string[] {
  for (const statement of sf.statements) {
    if (ts.isTypeAliasDeclaration(statement) && statement.name.text === typeName) {
      const out: string[] = [];
      const visit = (node: ts.TypeNode): void => {
        if (ts.isUnionTypeNode(node)) node.types.forEach(visit);
        else if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) out.push(node.literal.text);
      };
      visit(statement.type);
      return out;
    }
  }
  return [];
}

/** The name a call is made to, when it is a plain `f(...)`; the last name of `a.b.f(...)` is `f` with `via` = "a.b". */
export function calleeName(call: ts.CallExpression): { name: string; via: string | null } | null {
  const e = unwrap(call.expression);
  if (ts.isIdentifier(e)) return { name: e.text, via: null };
  if (ts.isPropertyAccessExpression(e)) return { name: e.name.text, via: e.expression.getText() };
  return null;
}

/** The call inside `await f(...)`, `(f(...))` or `f(...)`, or null. */
export function innerCall(node: ts.Expression | undefined): ts.CallExpression | null {
  if (!node) return null;
  let e = unwrap(node);
  while (ts.isAwaitExpression(e)) e = unwrap(e.expression);
  return ts.isCallExpression(e) ? e : null;
}
