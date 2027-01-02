# AGENTS.md

A map for an agent working in this repository. It says what the repo is and where to read before changing each part. It is deliberately short: the detail lives in the files it points at.

## What this repo is

A long-term memory server for AI minds, in TypeScript on Node. One process serves every mind over the Model Context Protocol (MCP tools at `/mcp/<secret>`) and an HTTP API; a daemon ticks over all minds every 30 minutes (inside the server on an installed house, `src/local/scheduler.ts`; a separate short-lived process on a server set up by hand) (links, forgetting, dreams, readings). Each mind has its own PostgreSQL database with pgvector. Outside models (embeddings, reflection, dreams) are reached only through per-mind switches that start off. A dashboard (`dashboard/`, Vite) is served as static files.

## Commands

| | |
|---|---|
| `npm run typecheck` | `tsc` over `src` and `scripts`, then again with `tests` |
| `npm test` | every `tests/**/*.test.ts`, with `node:test` through `tsx`, against PGlite (Postgres in WebAssembly, with pgvector); no network. About 4,700 tests, about 9 minutes |
| `npm run test:quick` | only the test files that need no database (about 1,400 tests, under a minute): for checking as you go, never instead of `npm test` before a merge |
| `npm run migrate` | apply `migrations/postgres` to a mind's database |
| `npm run local:start` / `npm run local:daemon` | the server / one daemon run |
| `npm run build` | typecheck, bundle the command line (`dist/cli.mjs`), then build the dashboard |
| `npm run build:server` / `npm run teiresias -- <command>` | bundle `src/cli` into `dist/cli.mjs` (runs with plain `node`) / run the `teiresias` command from the source (`docs/install.md`) |
| `npm run skill:generate` / `npm run skill:check` | write the skill's generated pages from the code / fail if any is out of date |
| `npm run surface:generate` / `npm run surface:check` | write `surface.json` (what this version promises a fork: tools, routes, settings, migrations; `docs/updates.md`) / fail if it is stale. Regenerate it after changing any of those |
| `npm run shape:size` | the new tool shape's size budget (`docs/tool-shape.md`): what its tools weigh with every switch on; fails if over |
| `npm run dashboard:preview` / `npm run dashboard:shots` | the built dashboard on the demo world with nothing to set up / screenshots of every page at desktop and phone size (`dashboard/README.md`) |

Typecheck clean and the whole suite green before a commit. Do not add dependencies.

The `test` and `skill-fresh` workflows run on every pull request and every push to main. Before a merge, the pull request's checks are green (`skill-fresh` also runs `npm run skill:check` and `npm run surface:check`); run `npm run typecheck` and the files you touched as you go.

## Layout

```
src/tools/<area>/<verb>.ts   one home per verb: handler and tool definition
src/memory/                  the write layer (observations, links, events, threads, receipts ...)
src/daemon/                  the tick: index.ts, stages/, one module per pass
src/voice/                   every sentence a mind reads, one file per tool area
src/shared/                  what several areas share (settings, thresholds, embedding providers ...)
src/mcp/  src/http/          the tool registry and surface; the HTTP handlers
src/db.ts  src/pool.ts       the query layer (no ORM), the connection pools
src/db/                      the migration runner and the migrate-before-listening step for each mind's database
src/tenant.ts                tenant resolution: the one seam that points a request at its own mind's database and key
src/local/                   the runtime: config, env, server, daemon entry, the in-process scheduler
src/install/  src/cli/      the installed app: home and Postgres manager, backup/restore/doctor; the `teiresias` command
src/house/                   what the house itself keeps apart from any mind: the store (house.json), sessions, the setup code, first-run progress
src/minds/                   the minds added from the dashboard: registry, making and deleting as jobs, Postgres admin, connectors, the audit log
src/service/                 `teiresias service`: the plan per system (systemd, launchd, Task Scheduler), carrying it out, the Windows supervisor
src/updates/                 looking for updates and taking one: the signed list, the check, the updater that swaps and puts back (docs/updates.md)
migrations/postgres/         numbered SQL, with a down file for each
scripts/                     maintenance/ (operations), demo/ (the placeholder world), skill/ (the skill's generator)
skills/teiresias/            the skill: SKILL.md, references/, and references/generated/ (made from the code)
integrations/hermes/         the memory plugin for Hermes Agent, in Python; its tests are in tests/integrations/hermes/
tests/  tests/helpers/       the suite; PGlite test database, doubles, fixtures
dashboard/  docs/  config/
```

## Working in X, read Y

| Working in | Read first |
|---|---|
| Anything, to begin | `docs/ARCHITECTURE.md` sections 1 (stance) and 2 (overview) |
| Which mind a request reaches, isolation, the admin view | `docs/ARCHITECTURE.md` section 3 |
| The schema, a new migration, the query layer, vectors | `docs/ARCHITECTURE.md` section 4; `migrations/README.md`; `src/db.ts` |
| The regions of a mind, supersede, derive, links, ageing | `docs/ARCHITECTURE.md` section 5 |
| A tool: adding, changing, its inputs, its retry receipts | `docs/ARCHITECTURE.md` section 6 ("Where the code lives"); `src/mcp/registry.ts`; `src/mcp/surface.ts` |
| The tools a mind is listed (twelve over the verbs), adding a verb so a mind can reach it | `docs/tool-shape.md`; `src/tools/shape/kit.ts`; `src/mcp/shape.ts` |
| A sentence a mind reads (a reply, a refusal, a description) | `docs/ARCHITECTURE.md` section 6 ("The words live in `src/voice/`"); `AUTHORSHIP.md`; `tests/fixtures/tools-list.json` |
| The daemon, a pass, the order of passes | `docs/ARCHITECTURE.md` section 7; the comment at the top of `src/daemon/index.ts`; `tests/tick-order.test.ts` |
| Search and ranking | `docs/ARCHITECTURE.md` section 8; `docs/search-architecture.md` |
| Embeddings, providers, thresholds per model | `docs/ARCHITECTURE.md` section 9; `docs/embedders.md`; `src/shared/thresholds.ts` |
| What leaves the box, per-mind switches, the consent loop | `docs/ARCHITECTURE.md` sections 10, 11 and 12; `src/shared/leaves.ts`; `src/shared/mind-settings.ts` |
| Threads, lessons | `docs/ARCHITECTURE.md` sections 13 and 14 |
| Forgetting, the deep archive | `docs/forgetting.md` |
| Running a server set up by hand: the local runtime, onboarding a mind, arriving from another platform | `docs/local-runtime.md`; `docs/ARCHITECTURE.md` section 15; `docs/runbooks/` |
| Installing it on one computer: the `teiresias` command, its own Postgres, backup and restore | `docs/install.md`; `src/voice/cli.ts` (what the command says) |
| Writing a test | `docs/ARCHITECTURE.md` section 16; `tests/helpers/test-db.ts` (PGlite database, `allowExternalFlowsForTests`); `src/shared/mind-helpers.ts` (`setEmbedderForTests`) |
| Demo data, a walk through a fresh install, screenshots, anything that needs a populated mind | `scripts/demo/README.md` |
| Finding your way, adding a tool, a pass or a migration, forking, updating: the skill for an agent that lives here | `skills/teiresias/SKILL.md`. Its `references/generated/` pages are made from the code and are never edited by hand: change the code, then `npm run skill:generate`. A stale page fails `npm run skill:check` and `npm test` (and the `skill-fresh` workflow) |
| The Hermes plugin | `integrations/hermes/README.md`; `python3 -m unittest discover -s tests/integrations/hermes`. The sentences a mind reads from it are in its `words.py`. It leans on `POST /mcp`, the tools' `inputSchema` and `POST /api/cue` as they are |
| Looking for updates: the signed list of releases, the daily look, `teiresias update --check`, `teiresias compat`, the surface a fork can rely on | `docs/updates.md`; `src/updates/`; `skills/teiresias/references/updating-safely.md` |
| Taking an update: the engine, its refusals, the put-back and the recovery, the updater as a program of its own, the Update page's follow through the gap, the log | `docs/updates.md` ("Taking an update"); `src/updates/apply.ts` (the sequence; read its header first), `real-ops.ts`, `runner.ts`, `house.ts`, `guard.ts`; `src/cli/update.ts`; `dashboard/src/pages/Update.tsx`, `dashboard/src/state/UpdateRun.tsx`. Try a change against `tests/updates-apply.test.ts` (a pretend computer, fast) and `tests/updates-e2e.test.ts` (two real archives and a real house; needs `TEIRESIAS_PG_BIN`) |
| The dashboard: its pages (Home, a mind's Self, Now, Rising, The deep and The floor, The house), the kit, the read views it uses | `dashboard/README.md`; `skills/teiresias/references/dashboard.md`; `docs/ARCHITECTURE.md` section 3 ("The dashboard's read API") |
| An HTTP route, who may call it | `src/http/route-table.ts` (the list, held to the router by `tests/route-table.test.ts`); `src/http/router.ts` |

## Rules that hold everywhere

- Every flow that sends a mind's words outside has a per-mind switch that defaults off. A new behaviour ships behind a switch that defaults off, with the output unchanged when it is off. A bug fix is not a new behaviour: it ships switched on.
- A failure is said, not hidden: an outside model that fails writes nothing; a measurement that cannot be read says so, not 0.
- The daemon proposes and the mind decides; anything derived cites its sources.
- Fixtures and demo data are invented. No real mind's memories, and no real person, are in the repository.
- The demo seeder (`scripts/demo`) obeys the same switches: it writes every `external_*` flow false unless `--with-flows` is passed, writes only into an empty mind (no rows and no settings of its own) or a demo it made, and refuses a demo that has been used unless `--force`.
