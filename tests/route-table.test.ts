// The route table (src/http/route-table.ts) is kept by hand beside a router that is a run of
// if-statements, and the skill's routes page is made from it. This holds the table to the router: every
// row is sent to the real router (through fetchWith, with stand-in handlers that say who was reached),
// and the router's own source is read for paths no row covers, so a route added to the router without a
// row fails here, with the path it added.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import ts from "typescript";

import { appHandlers, fetchWith } from "../src/index";
import { House, CLIENT_ADDRESS_HEADER } from "../src/house/house";
import { isHouseApiPath } from "../src/http/handlers/session";
import { ROUTE_TABLE, type RouteRow } from "../src/http/route-table";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const MIND_KEY = "mind-key-for-the-route-table";
const ADMIN_KEY = "admin-key-for-the-route-table";
const SECRET = "connector-secret-for-the-route-table";
const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const ROOT = path.join(__dirname, "..");

let dir: string;
let env: Env;
let t: TestDb;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "routes-"));
  // A real (PGlite) database, because a route that creates a row takes a write receipt before its handler is reached.
  t = await startTestDb();
  env = {
    ...t.env,
    MIND_API_KEY: MIND_KEY,
    ADMIN_KEY,
    MCP_CONNECTOR_SECRET: SECRET,
    IMAGES: { get: async () => null },
    HOUSE: new House({ dir, scrypt: FAST }),
  } as unknown as Env;
});

after(async () => {
  await t.stop();
  await rm(dir, { recursive: true, force: true });
});

/** The handler the router reached last. */
let reached: string | null = null;

/** Stand-ins for every handler src/index.ts hands the router: each notes its own name. */
const handlers = Object.fromEntries(
  Object.keys(appHandlers).map((name) => [
    name,
    async () => {
      reached = name;
      // processSubconscious answers { ran }, the others a Response.
      return name === "processSubconscious" ? { ran: true } : new Response(JSON.stringify({ ran: true }), { headers: { "Content-Type": "application/json" } });
    },
  ]),
) as unknown as typeof appHandlers;

const SAMPLE: Record<string, string> = { id: "1", name: "warm", section: "core.x", slug: "wren", view: "telemetry", tenant: "wren", secret: SECRET };

/** A path a request can be made to: each `:name` filled in, and a trailing `*` given something to match. */
function concrete(route: string): string {
  return route.replace(/:([a-z]+)/g, (_, name: string) => SAMPLE[name] ?? "x").replace(/\*$/, "x");
}

async function send(method: string, route: string, headers: Record<string, string> = {}): Promise<{ status: number; handler: string | null; text: string } | "threw"> {
  const request = new Request(`http://localhost${route}`, {
    method,
    headers: { [CLIENT_ADDRESS_HEADER]: "10.0.0.1", ...headers },
    body: method === "GET" || method === "HEAD" ? undefined : "{}",
  });
  const quiet = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = () => {};
  reached = null;
  try {
    const response = await fetchWith(request, env, handlers);
    return { status: response.status, handler: reached, text: await response.text() };
  } catch {
    // A real handler reached without a database: it was reached.
    return "threw";
  } finally {
    Object.assign(console, quiet);
  }
}

/** What the credential of a class looks like on a request. */
function credential(auth: RouteRow["auth"]): Record<string, string> {
  if (auth === "admin") return { Authorization: `Bearer ${ADMIN_KEY}` };
  if (auth === "mind" || auth === "mind-key" || auth === "connector") return { Authorization: `Bearer ${MIND_KEY}` };
  return {};
}

const methodsOf = (row: RouteRow): string[] => (row.methods[0] === "*" ? ["GET", "POST"] : [...row.methods]);

for (const row of ROUTE_TABLE) {
  if (row.handler === "server") continue; // answered by src/local/server.ts before the router (tests/local-server.test.ts)
  for (const method of methodsOf(row)) {
    test(`${method} ${row.path}: ${row.handler}, ${row.auth}`, async () => {
      const route = concrete(row.path);
      const withCredential = await send(method, route, credential(row.auth));

      // Reached: a stand-in handler says its name; the rest must not fall through to "unknown".
      if (row.handler in handlers) {
        assert.ok(withCredential !== "threw", "the router threw before reaching the handler");
        assert.equal(withCredential.handler, row.handler, `the router answered ${method} ${route} with ${withCredential.handler ?? `status ${withCredential.status}`}, not ${row.handler}`);
      } else if (withCredential !== "threw") {
        assert.doesNotMatch(withCredential.text, /Unknown (API|admin) endpoint/, `${method} ${route} is not a route of the router`);
      }

      // Who may call it.
      if (row.auth === "mind" || row.auth === "mind-key" || row.auth === "admin" || row.auth === "house") {
        const without = await send(method, route);
        assert.ok(without !== "threw" && without.status === 401, `${method} ${route} with no credential should be 401, got ${without === "threw" ? "a throw" : without.status}`);
      }
      if (row.auth === "mind-key" || row.auth === "connector") {
        // A Basic-auth or path-secret credential is judged by the same key; a wrong key is refused.
        const wrong = await send(method, route, { Authorization: "Bearer not-the-key" });
        if (row.auth === "mind-key") assert.ok(wrong !== "threw" && wrong.status === 401, `${method} ${route} with a wrong key should be 401`);
        else assert.ok(wrong === "threw" || wrong.handler !== row.handler || route.includes(SECRET), "a wrong key reached a connector route");
      }
      if (row.auth === "connector" && row.path.includes(":secret")) {
        const wrongPath = await send(method, route.replace(SECRET, "not-the-secret"));
        assert.ok(wrongPath === "threw" || wrongPath.handler !== row.handler, `${method} ${route} answered to a path that carries the wrong secret`);
      }
      if (row.auth === "public" && row.handler !== "house") {
        const open = await send(method, route);
        assert.ok(open !== "threw" && open.status !== 401, `${method} ${route} is public but asked for a credential`);
      }
      if (row.handler === "house") assert.ok(isHouseApiPath(route), `${route} is not a path the sign-in door answers`);
    });
  }
}

// ---------------------------------------------------------------------------
// The table covers everything the router names
// ---------------------------------------------------------------------------

function literalsOf(file: string): { paths: string[]; segments: string[] } {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8").replace(/\r\n?/g, "\n"), ts.ScriptTarget.Latest, true);
  const paths: string[] = [];
  const segments: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) && /^\/[A-Za-z.]/.test(n.text) && !/\s/.test(n.text)) paths.push(n.text);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isStringLiteralLike(n.right)) {
      const left = n.left;
      const watched =
        (ts.isIdentifier(left) && ["r1", "r2", "sub"].includes(left.text)) ||
        (ts.isElementAccessExpression(left) && ts.isIdentifier(left.expression) && ["pathParts", "adminParts"].includes(left.expression.text));
      if (watched) segments.push(n.right.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { paths, segments };
}

const rowPaths = ROUTE_TABLE.map((r) => r.path);
const rowSegments = new Set(rowPaths.flatMap((p) => p.split("/").filter(Boolean)));

test("every path the router, the sign-in door and the local server name has a row in the table", () => {
  const missing: string[] = [];
  const covered = (literal: string): boolean => {
    const bare = literal.replace(/\/$/, "");
    return rowPaths.some((p) => p === bare || p.startsWith(bare === "/api" ? "/api/" : bare));
  };
  for (const file of ["src/http/router.ts", "src/http/handlers/session.ts", "src/local/server.ts"]) {
    const { paths } = literalsOf(path.join(ROOT, file));
    for (const literal of paths) {
      // "/api/" alone is the router's own test for "an API request"; a path with a dot is a file (".ts" imports are not strings starting with "/").
      if (literal === "/" || literal === "/api/" || literal === "/api") continue;
      // server.ts holds paths of its own for the static server: its own stand-ins ("/r2"), and the prefixes it hands on.
      if (!covered(literal)) missing.push(`${file}: ${literal}`);
    }
  }
  assert.deepEqual(missing, [], "these paths are named in the code but no row of src/http/route-table.ts covers them: add a row, then run `npm run skill:generate`");
});

test("every route segment the router tests for is a segment of some row", () => {
  const { segments } = literalsOf(path.join(ROOT, "src/http/router.ts"));
  const missing = [...new Set(segments)].filter((s) => !rowSegments.has(s));
  assert.deepEqual(missing, [], "the router tests for these path segments but no row of src/http/route-table.ts has them: add a row, then run `npm run skill:generate`");
});

test("every handler a row names is one the router is given, or one of the router's own", () => {
  const known = new Set([...Object.keys(appHandlers), "router", "house", "pride", "minds", "setup", "updates", "screens", "server"]);
  for (const row of ROUTE_TABLE) assert.ok(known.has(row.handler), `${row.methods.join(",")} ${row.path}: unknown handler ${row.handler}`);
});

test("no two rows are the same route", () => {
  const seen = new Set<string>();
  for (const row of ROUTE_TABLE) {
    for (const method of row.methods) {
      const key = `${method} ${row.path}`;
      assert.ok(!seen.has(key), `${key} is listed twice`);
      seen.add(key);
    }
  }
});
