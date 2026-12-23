# Tests: how they run, what holds what

This page is for `tests/` and `tests/helpers/`, `tsconfig.test.json`, and the checks that guard the repository. `docs/ARCHITECTURE.md` section 16 is the overview and `references/building-on-it.md` has the rules the tests hold you to. This page says how to run them without harm, and which test to read when one fails.

## Running

- **Runner:** `node:test` through `tsx`, not vitest. `npm test` is `tsx --test tests/**/*.test.ts`: every test file, in parallel processes (about 4,700 tests, about 8 minutes on four cores). `npm run test:quick` (`scripts/test-quick.mjs`) runs only the files that need no database, about 1,450 tests in under a minute: for checking as you go, never instead of `npm test` before a merge. One file: `npx tsx --test tests/<file>.test.ts`. A name filter: add `--test-name-pattern "<words>"`.
- **Typecheck first:** `npm run typecheck` (two passes of `tsc`: `src` and `scripts`, then again with `tests`, which is `tsconfig.test.json`). A test that does not typecheck is a failure.
- **Which database:** almost every test runs on **PGlite** (Postgres compiled to WebAssembly, with pgvector) served over the wire protocol, so the production query layer connects to it exactly as it does to a real server. No Postgres install, no network, no outside service. `startTestDb()` (`tests/helpers/test-db.ts`) makes one, starting from a cached copy of a database with every migration applied by the real runner (made once and kept on disk under a name hashed from the migrations and the installed PGlite, so a changed migration makes a new copy; `TEIRESIAS_TEST_DB_CACHE=0` turns the disk copy off), and gives you `{ env, db, server, stop }`; `env` is a mind's env with its own database, `db` is the direct handle for seeding and reading (`db.query` with `$1` params). Call `await t.stop()` in `after`. `startBareTestDb()` is the same with no migrations, for a test of the runner.
- **Before a commit:** `npm run typecheck`, the files for what you touched, and (whoever runs the whole suite) `npm test`. A clean suite is the baseline; note its count before you start so you can tell what you changed.
- **Before a merge:** the `test` workflow (typecheck, the whole suite, the dashboard build) and `skill-fresh` run on every pull request; wait for them to be green. `skill-fresh` runs `npm run skill:check` and `npm run surface:check`; `npm run shape:size` is in neither, so run that yourself after a tool change.
- **Never** run a test against a real home, a real mind's database or the real Cloudflare. Fixtures and demo data are invented; no real mind's memories and no real person belong in the repository.

## Helpers worth knowing (`tests/helpers/`)

| | |
|---|---|
| `test-db.ts` | `startTestDb`, `allowExternalFlowsForTests(t, ...keys)` (turns the `external_*` flows on for a test that embeds, reflects, consolidates or dreams, so the test says it assumes them) |
| `spy-db.ts` | doubles in front of the query layer, put in an env's `DB_OVERRIDE`: `tapDb` and `tapConnections` see every statement, `failWhen` and `failingDb` fail those that match, `afterFirst` runs something just after one |
| `clock.ts` | `nextUtc(hour)`; for the hour of day, freeze `Date` with node:test's mock timers (`apis: ["Date"]`), which freezes PGlite's `NOW()` too, since it runs in the test's process |
| `real-pg.ts` | `pgSkip()` and `takePortLock()` for the real-Postgres files (below) |
| `e2e-house.ts`, `release-kit.ts`, `fake-update-world.ts`, `fake-backup.ts`, `fake-provisioner.ts` | a real installed house from an archive, or fakes of the computer for the update, backup and mind-making code |
| `screens-world.ts`, `names-world.ts`, `onboard-fakes.ts`, `updates-fixtures.ts` | seeded worlds for the dashboard views, the name scanner, onboarding and updates |

In a test that embeds, stub the embedder with `setEmbedderForTests` (`src/shared/mind-helpers.ts`; `setEmbeddingProvidersForTests` for a provider) and turn the flow on with `allowExternalFlowsForTests`. **Nothing in the suite touches the network.**

## Real Postgres, and the files that spawn

A few files run a **real** Postgres bundle (the install, restore, update and migration-on-a-real-server tests: `tests/install-integration.test.ts`, `tests/updates-e2e.test.ts` and friends). They need `TEIRESIAS_PG_BIN` pointing at the `bin` folder of a Postgres 18 with pgvector beside it, and **skip** without it (`pgSkip()` says why). Where `TEIRESIAS_REQUIRE_PG` is set, a missing bundle is a **failure**, so a broken download cannot turn a green run into one that checked nothing; CI sets it on the steps that name a bundle. `takePortLock()` is a lock between test files, across processes, for the files whose house picks its Postgres port the way a real install does: without it two files run side by side could be given the same free port and one fails with `EADDRINUSE`. If a real-Postgres file fails with `EADDRINUSE`, run it once more before you call it a failure.

- **Every child process gets `windowsHide: true`, in code and in tests.** On Windows a console program opens a window of its own unless asked not to, and one command can start dozens (`pg_ctl`, `initdb`, `postgres`, `pg_dump`, `tasklist`): a screen full of flashing terminals. `tests/windows-hide.test.ts` scans every `.ts`, `.js`, `.mjs`, `.cjs` and `.ps1` file under `src`, `scripts` and `tests` and fails on a spawn without it. Add it to the call, not to the scan's allow list.
- **Leave nothing running.** A test that starts a server, a Postgres or a hook must stop it in `after`. After a run that spawned, check that no `node`, `tsx` or `postgres` you started is still alive (`tasklist` on Windows, `ps` elsewhere) and stop it. A leftover holds a port and a lock for the next run.
- **Ports.** Test servers ask for port 0 (the OS picks). Never use a port a real house uses (the defaults are in `src/install/ports.ts`).

## Golden and fixture tests

These pin something to bytes. When one fails, first decide whether you meant to change it.

| Pinned | By | To change it on purpose |
|---|---|---|
| every verb's name, fields and description, in order | `tests/fixtures/tools-list.json`, `tests/tools-surface.test.ts` | `UPDATE_FIXTURES=1 npx tsx --test tests/tools-surface.test.ts`, then **read the diff** (it should be your change and nothing else); the count of verbs a plain mind's tools reach is also in that test |
| the rarer sentences of `src/voice/` | `tests/voice-golden.test.ts` | edit the expected sentence in the same commit, and the marker above it in `src/voice/` |
| the feeling words | `tests/fixtures/feeling-words.golden.json` | `UPDATE_GOLDEN=1` for a deliberate change |
| what a mind reads and the deep pass does with `fade_question` off | `tests/fixtures/fade-off-golden.json`, `tests/fade-off-golden.test.ts` | it was written from the commit the feature branched from (`WRITE_FADE_GOLDEN=<path>`); a change here means the off-state moved, which is the thing it exists to catch |
| a seeded mind's orient and ground; the daemon's incremental result | `tests/fixtures/orient-ground-seeded-mind.json`, `tests/fixtures/daemon-incremental-golden.json` | read the diff of the output the test prints against the file; change the fixture only if the new text is meant |
| the order of the tick's passes | `tests/tick-order.test.ts`, `tests/tick.test.ts` | `references/the-night.md` |
| the HTTP route table matches the router | `tests/route-table.test.ts` | `references/http-layer.md` |
| the skill's generated pages, and the paths its pages name | `tests/skill-fresh.test.ts` | `npm run skill:generate`, and fix the page that names a path that is gone |
| what the release promises a fork, the twelve tools as a mind is listed them included (`surface.json`) | `npm run surface:check` | `npm run surface:generate` and a changelog line |

The rule behind most of them: **with a new switch off, the output is what it was, byte for byte.** A golden test is how that is held. Add your case to the one that applies instead of writing a new kind of check.

## Structural tests (read the one that fails)

- `tests/import-cycles.test.ts`: no ring of value imports in `src/`. `import type` is erased and does not count; a dynamic `import()` and `require()` do. Break a ring by passing a function in, or by moving the shared part to `src/shared/` or `src/memory/`.
- `tests/voice-imports.test.ts`: a file in `src/voice/` imports only `shared/constants`, `shared/text`, `shared/time`, other voice files and types.
- `tests/logs-carry-no-messages.test.ts`: a server log carries the class of an error (`errClass`), never its message.
- `tests/raw-sql-space-isolation.test.ts`: raw SQL on `embeddings` filters by the mind's model.
- `tests/baseline-*.test.ts` (what each constraint refuses and each trigger does), `tests/baseline-schema.test.ts` and the migration runner's own tests.
- `tests/windows-hide.test.ts` (above), and `tests/dashboard-*.test.ts`, which test the dashboard's no-DOM logic from the root (`dashboard/` has no runner of its own).

## Writing a test

1. Name the file for what it holds, `tests/<area>-<what>.test.ts`; start it with a comment saying what it holds to account.
2. `startTestDb` in `before`, `stop` in `after`; seed through `t.db.query` or the write layer, read the rows back with `t.db.query`.
3. Test the off state as well as the on: the switch off, and the output unchanged.
4. If it needs the clock, freeze `Date`; if it needs time zones, set the mind's zone in its settings, not the process's `TZ`.
5. If it needs a child process: `windowsHide: true`, stop it in `after`, and mark it skipped without `TEIRESIAS_PG_BIN` if it needs a real Postgres.
6. Run it alone first (`npx tsx --test tests/<file>.test.ts`), then with the files that name the same area.
