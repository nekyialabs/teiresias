# The HTTP layer: the server, the router, who may call what

This page is for `src/local/server.ts`, `src/index.ts`, `src/http/` and the doors in `src/house/`: how a request becomes an answer, which credential each kind of route takes, and how to add a route. The list of every route (method, path, who may call it, what answers it, one line on what it does) is `references/generated/routes.md`, made from `src/http/route-table.ts`; do not copy it.

## The path of a request

1. **The server** (`src/local/server.ts`, a plain `node:http` server, bound to `127.0.0.1`). It answers the dashboard's static files itself, before the router: any address that is not a file and not one of its own paths (`/api`, `/mcp`, `/health`, `/img`, `/process`, `/subconscious`, `/.well-known`, `/register`) gets `index.html` so a deep link works; a missing file is a plain 404, never the app in its place. It never serves `house.json`, `minds.json`, `audit.log`, the `backups` folder or any dot-named file. The caller's address is the socket's; a client's own forwarding headers are ignored unless `LOCAL_MIND_TRUST_PROXY` is set and the connection is from this same computer (`references/security-and-privacy.md`).
2. **The entry** (`src/index.ts`, `fetchWith`). It decides whose request this is. A path under `/api/admin/` or the house's sign-in doors (`isHouseApiPath`: `/api/session*`, `/api/setup/*`) keeps the base env and picks no mind from a key. Anything else goes through `resolveTenantEnv` (`src/tenant.ts`), which compares the presented secret with each mind's keys and connectors and returns **that mind's own env**: its database connection, its image folder, its key. From here the code is identity-blind; it uses the env it is handed. No match falls back to the base mind.
3. **The router** (`src/http/router.ts`, `routeRequest`): a run of `if` statements, in this order of concerns: OAuth discovery paths answer a plain 404 on purpose (this server has no OAuth); `/health`; a paused mind is refused with one sentence (403, a JSON-RPC error on the MCP paths); the admin plane (`/api/admin/minds`, setup, updates, then `/api/admin/pride`); the `/api/*` routes (the house's sign-in doors first, then the routes of one mind); `/process`; `/subconscious`; MCP; anything unknown is a 404.
4. **The handler** (`src/http/handlers/<name>.ts`): a function of the request and the env, answering with `jsonResponse`. Handlers import from `src/tools/` and `src/memory/` for what the tools also read and write, so the two doors never disagree.
5. **The headers** (`src/http/response.ts`): `nosniff`, a same-origin referrer and resource policy on every answer, and CORS only for the same origin or `DASHBOARD_ALLOWED_ORIGIN`.

`/health` is public, so it says only that the server is up (and the scheduler's aggregate state, `references/the-night.md`): no mind named, no error text.

## Who may call: the planes

`RouteAuth` in `src/http/route-table.ts` names them, and `src/http/auth.ts` decides each:

| Plane | Credential | What it reaches |
|---|---|---|
| `public` | none (a door may still refuse: first run only, a wrong password, a Host it does not answer to) | `/health`, the sign-in and setup doors |
| `mind-key` and `mind` | that mind's own key (Bearer or Basic); for GET and HEAD a session for that mind works too | the `/api/*` routes of one mind, `/process`, `/subconscious` |
| `connector` | the connector secret in the path (`/mcp/<secret>`), or the mind's key | MCP |
| `admin` | the admin key, or a signed-in house session | `/api/admin/*`: the house's reads across minds and its audited controls |
| `house` | a house session only | changing the password, signing out everywhere |

Two routes also take the connector secret as a Bearer token, so a header-only client such as a Claude Code hook can use them: `POST /api/cue` and `GET`/`POST /api/lesson-triggers`. A request that carries an `Authorization` header is judged by that header alone; a cookie is never a second chance for a wrong key. A change made with a cookie must also carry `X-Teiresias: 1` (`CSRF_HEADER`). The reasons, and the limits on sign-in tries, are in `references/security-and-privacy.md`. The dashboard's views and who may read which are in `references/dashboard-read-api.md`.

## The admin plane

`/api/admin/*` is not tied to a mind by a secret: a mind's key, connector or session gets `401` there. It holds the house's reads (`handlers/pride.ts`, the views in `src/http/screens/`), the controls over minds (`handlers/minds.ts`: make, connect, switch, pause, delete, the audit log; the work is in `src/minds/`, `references/minds-and-connectors.md`), first-run setup (`handlers/setup.ts`) and looking for updates (`handlers/updates.ts`). Every write there is audited (`src/minds/audit.ts`).

## Receipts and bodies

A route that **creates** a row takes a write receipt like a tool does (`src/http/receipts.ts`: the method and path, and the canonical body; `X-Allow-Repeat: true` writes again; the reply says `already_written`). Updates, deletes and resolves are by id and take none. Request bodies are read with a cap (`src/http/read-capped.ts` gives up as soon as the limit is passed, so a huge body is never all in memory), and a route that takes less says so (the cue takes 200 KB).

## Adding a route

1. The handler in `src/http/handlers/<name>.ts`. Add it to `appHandlers` in `src/index.ts` and to the `AppRouteHandlers` interface in `src/http/router.ts`.
2. The branch in `routeApiRequest` (or beside the admin or house doors for those planes). Pick the plane deliberately: a route that reads or writes a mind's memory takes the mind's key; a route for the house takes the admin plane. If it creates a row, add it to `ROUTES` in `src/http/receipts.ts`.
3. Its row in `ROUTE_TABLE` in `src/http/route-table.ts`: methods, path (`:name` for a variable segment), plane, handler, one line of purpose. `tests/route-table.test.ts` sends a request for every row to the real router, checks the right handler is reached and the credential is asked for, and reads the router's source for a path no row covers.
4. `npm run skill:generate` (the routes page), then `npm run skill:check`.
5. A route that writes is also a thing the dashboard must not do to a memory: the dashboard has no route that edits a memory, and a new one should not make it possible.

## The doors in `src/house/`

`src/house/store.ts` holds the house password (scrypt hash, its own salt, a signing secret, an epoch) in `house.json`; `session.ts` signs and reads the cookie and holds the try limiter; `setup-code.ts` the one-time code `teiresias init` prints; `setup-progress.ts` where the first-run guide has got to; `house.ts` bundles them for the router (the env's `HOUSE`). The handlers are `src/http/handlers/session.ts` and `setup.ts`. Never log a password, hash, secret or key: no response and no log line carries one.
