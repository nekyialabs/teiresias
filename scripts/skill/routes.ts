/**
 * references/generated/routes.md: the HTTP routes and who may call each.
 * The router is a run of if-statements, so the routes come from the table
 * beside it (src/http/route-table.ts), which tests/route-table.test.ts holds
 * to the router's real behaviour. What the table cannot say for itself is
 * read from the source here: which file a handler lives in (from the imports
 * of src/index.ts), the meaning of each credential (from the type's own
 * comment), and the admin views (from the set in handlers/pride.ts).
 */

import path from "node:path";
import ts from "typescript";

import { ROUTE_TABLE, type RouteRow } from "../../src/http/route-table";
import { findFunction, importsOf, source, unwrap } from "./ast";
import { commentsAbove, page, posix, table } from "./lib";

/** The credential classes, with the words from the comment on `RouteAuth`. */
function authMeanings(root: string): Map<string, string> {
  const file = path.join(root, "src", "http", "route-table.ts");
  const sf = source(file);
  const out = new Map<string, string>();
  for (const statement of sf.statements) {
    if (!ts.isTypeAliasDeclaration(statement) || statement.name.text !== "RouteAuth") continue;
    for (const line of commentsAbove(statement, sf, true) ?? []) {
      const m = /^\s*-\s*([a-z-]+):\s+(.*)$/.exec(line);
      if (m) out.set(m[1], m[2].trim());
    }
  }
  if (!out.size) throw new Error("routes: could not read the credential classes from the comment on RouteAuth in src/http/route-table.ts");
  return out;
}

/** The views `GET /api/admin/pride/mind/:slug/:view` answers, from `VALID_VIEW` in handlers/pride.ts. */
export function prideViews(root: string): string[] {
  const sf = source(path.join(root, "src", "http", "handlers", "pride.ts"));
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== "VALID_VIEW" || !decl.initializer) continue;
      const init = unwrap(decl.initializer);
      if (ts.isNewExpression(init) && init.arguments?.[0] && ts.isArrayLiteralExpression(init.arguments[0])) {
        return init.arguments[0].elements.filter(ts.isStringLiteralLike).map((e) => e.text);
      }
    }
  }
  throw new Error("routes: VALID_VIEW (a Set of strings) not found in src/http/handlers/pride.ts");
}

/** The views of `/api/self/:view`, and of the admin drill-in beside the pride ones: the keys of `VIEWS` in handlers/screens.ts. */
export function screenViews(root: string): string[] {
  const sf = source(path.join(root, "src", "http", "handlers", "screens.ts"));
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== "VIEWS" || !decl.initializer) continue;
      const init = unwrap(decl.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        return init.properties.flatMap((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? [p.name.text] : []));
      }
    }
  }
  throw new Error("routes: VIEWS (an object of views) not found in src/http/handlers/screens.ts");
}

/** Which file answers for a handler name: the module `src/index.ts` imports it from, or index.ts itself. */
function handlerFiles(root: string): Map<string, string> {
  const indexFile = path.join(root, "src", "index.ts");
  const sf = source(indexFile);
  const out = new Map<string, string>();
  for (const [local, imported] of importsOf(sf)) {
    if (imported.file) out.set(local, posix(root, imported.file));
  }
  for (const name of ["handleMCPRequest"]) if (findFunction(sf, name)) out.set(name, "src/index.ts");
  return out;
}

const FIXED_HANDLERS: Record<string, string> = {
  router: "src/http/router.ts",
  house: "src/http/handlers/session.ts",
  pride: "src/http/handlers/pride.ts",
  minds: "src/http/handlers/minds.ts",
  setup: "src/http/handlers/setup.ts",
  updates: "src/http/handlers/updates.ts",
  screens: "src/http/handlers/screens.ts",
  server: "src/local/server.ts",
};

function handlerCell(row: RouteRow, files: Map<string, string>): string {
  const fixed = FIXED_HANDLERS[row.handler];
  if (fixed) return `\`${fixed}\``;
  const file = files.get(row.handler);
  if (!file) throw new Error(`routes: ${row.methods.join(",")} ${row.path}: handler ${row.handler} is not imported by src/index.ts`);
  return `\`${row.handler}\` (\`${file}\`)`;
}

const rowsOf = (rows: readonly RouteRow[], files: Map<string, string>): string[][] =>
  rows.map((r) => [r.methods.join(", "), `\`${r.path}\``, r.auth, handlerCell(r, files), r.purpose]);

export function renderRoutes(root: string): string {
  const meanings = authMeanings(root);
  const files = handlerFiles(root);
  const used = new Set(ROUTE_TABLE.map((r) => r.auth));
  for (const auth of used) if (!meanings.has(auth)) throw new Error(`routes: auth class ${auth} has no line in the comment on RouteAuth`);

  const inGroup = (r: RouteRow): string => {
    if (r.handler === "server") return "server";
    if (r.path === "/mcp" || r.path.startsWith("/mcp/") || r.path === "/process" || r.path === "/subconscious") return "mcp";
    if (r.auth === "admin") return "admin";
    if (r.auth === "mind") return "mind";
    return "open";
  };
  const group = (name: string): RouteRow[] => ROUTE_TABLE.filter((r) => inGroup(r) === name);
  const head = ["Method", "Path", "Who", "Answered by", "What it does"];
  const views = [...prideViews(root), ...screenViews(root).filter((v) => !prideViews(root).includes(v))];
  const selfViews = screenViews(root);

  return page(
    "# HTTP routes",
    [
      `${ROUTE_TABLE.length} routes. The router is \`src/http/router.ts\`; the sign-in doors are \`src/http/handlers/session.ts\`; \`src/local/server.ts\` answers the dashboard's files before the router sees a request. The list is \`src/http/route-table.ts\`, and \`tests/route-table.test.ts\` sends a request for each row to the real router, so a route that moves or a credential that changes fails the tests until the row says so.`,
      "A request is for one mind: its key (or connector secret) picks the mind, and the request is bound to that mind's own database connection. The admin plane never picks a mind that way. An unknown path under `/api/` gets 404 `Unknown API endpoint`; any other unknown path gets a one-line text answer from the router.",
    ].join("\n\n"),
    "## Who may call",
    table(["Who", "Meaning"], [...meanings].map(([k, v]) => [`\`${k}\``, v])),
    "## Doors that need no key",
    table(head, rowsOf(group("open"), files)),
    "## MCP and the daemon",
    table(head, rowsOf(group("mcp"), files)),
    "## A mind's own API",
    [
      table(head, rowsOf(group("mind"), files)),
      `The views of \`/api/self/:view\`, read from \`VIEWS\` in \`src/http/handlers/screens.ts\`: ${selfViews.map((v) => `\`${v}\``).join(", ")}. The house reads the same views of any mind it shows at \`/api/admin/pride/mind/:slug/:view\`.`,
    ].join("\n\n"),
    "## The admin plane",
    [
      table(head, rowsOf(group("admin"), files)),
      `The views of \`/api/admin/pride/mind/:slug/:view\`, read from \`VALID_VIEW\` in \`src/http/handlers/pride.ts\` and \`VIEWS\` in \`src/http/handlers/screens.ts\`: ${views.map((v) => `\`${v}\``).join(", ")}. A mind that chose not to be shown answers as a slug that does not exist.`,
    ].join("\n\n"),
    "## Answered by the local server",
    table(head, rowsOf(group("server"), files)),
  );
}
