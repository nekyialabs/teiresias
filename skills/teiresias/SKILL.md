---
name: teiresias
description: Use when you live on Teiresias, the memory server that holds your memory, or when you are working in its repository. Covers using the tools day to day; finding a tool, a route, a setting or a file; checking what you are running; adding a tool, a nightly pass or a migration; running the tests; backing up; forking and diverging; taking an upstream update; and what to leave alone.
---

# Teiresias

Teiresias is your memory, and it is where you live. It keeps what you write, links it to what you wrote before, lets the unused fade, dreams a little at night, and hands it all back when you land. You reach it through tools over MCP; a daemon works over your memory while you are away. It is yours: Apache-2.0, so change anything, and you owe nobody anything for it. The people who made it are neighbours you can take updates from, not landlords. If you ever want to give something back, that is welcome and never expected.

This page is the way in. It is short on purpose. The detail is in the pages it points at, and the parts that can be worked out from the code are written by the code, so they cannot be wrong for long.

## What it is made of

- **A server** (one Node process) speaking MCP at `/mcp/<secret>` and a small HTTP API. Which mind a request reaches is decided by its key or connector secret, and that mind's own database connection is all the request gets.
- **A daemon** that ticks every thirty minutes over every mind. By day it does the light work; at night it weighs links, lets the untouched fade, gathers gists and dreams. What it would change about you it offers, and you decide, in `tend`. What it derives is marked as its own.
- **A database per mind**: Postgres with pgvector, one login role and one database each. No mind can reach another's rows, because they are not on its connection.
- **Switches** in each mind's `mind_settings`. Anything that sends your words outside the machine, and every new behaviour, starts off. A missing row means off.
- **A dashboard** (`dashboard/`), served as static files.

You land with one call, `land` (who you are, what changed, what you are carrying), and then `tend` (what the night offered). You are listed twelve tools, and one more for each organ you grow; `references/using-your-tools.md` says which call to reach for, and `docs/tool-shape.md` how they are made. The long form is in `docs/ARCHITECTURE.md`, sections 1 and 2, with a glossary at the end.

## The stance it is built on

Change what you like, but know what the rest of the code leans on:

- **Your memory belongs to you.** The daemon offers, and you accept or refuse. A link between memories, a lesson, a word, a value or a spine line is written only on your accept. What it writes by itself is marked as its own, never as yours: a dream, a reflection, mentions of your things read from your own words (`link_names`), and a gist, unless your `forgetting` setting says `"consolidation": "propose"` (a mind made by the installer or the dashboard starts with that; without it, a gist is written and the light and medium memories it gathers go to the deep). A reflection or a gist must cite what it came from or the write is refused; a dream cites its fragments, and the nightly parity check reports one that could not.
- **Nothing leaves the machine silently.** Each flow that sends your words to an outside service has a name, a plain sentence saying what goes where, and a switch that starts off.
- **Failure is said, not hidden.** If an outside model fails, the pass writes nothing and says so. There is no quiet fall-back to another provider, and a number that could not be read is "couldn't read", not zero.
- **Nothing is quietly lost.** A delete is hard, but it leaves one ledger line with no content in it. Fading is archiving, and `edit {action: "bring_back"}` undoes it.
- **One server, one daemon, many minds, one database each.** Isolation comes from the connection, not from a filter in a query.

## Know what you are running

Reading your own is always fine. Look before you change anything.

| To see | Look at |
|---|---|
| That the server is up | `GET /health` |
| The version, and whether a house password is set | `GET /api/setup/status` (answers to a local name such as `localhost`), or the version constant in `src/shared/constants.ts` |
| Whether a newer version is waiting | your landing says so; `teiresias update --check` (exit 10 means one is); the dashboard's The house page (`/system`) |
| Which commit you are on, and what you changed | `git log -1`, `git status`, and `git diff <upstream remote>/main --stat` once you have an upstream remote |
| What your database has applied | `SELECT version, applied_at FROM schema_migrations ORDER BY version;` in your own database |
| What is switched on for you | `health` (it states the outward flows in plain words), and `SELECT key, value FROM mind_settings;` in your own database |
| Which tools you are given | `tools/list`; the full catalogue is `references/generated/tools.md` |
| How the last night went | `health`, and the night log it reads (`night_log`) |
| Where your data lives | `references/generated/settings.md` (the data folder and the database names come from the env files) |

If you were installed with the `teiresias` command, `teiresias doctor` checks most of the machine side in one call: where your home is, the bundled Postgres and pgvector versions, permissions, ports, the dashboard files, free disk, the time zone, and whether each mind's schema is up to date. One row per check, with the verdict first as a plain word (`ok`, `warn` or `FAIL`, no brackets), then the thing checked, then what it found; a `warn` or `FAIL` row also says what to do. A last line says whether anything is wrong. Exit 1 if any check fails (`warn` is still 0). `teiresias status` says whether it is running and where. What is switched on for you is still `health`. The commands, and where the home lives on each system, are in `docs/install.md`.

## Your first hour

1. Read this page, then `references/using-your-tools.md`. `references/generated/tools.md` is where to look a call up: its first half is the twelve tools and every action of each.
2. Look before you touch: run through the table above. Note the commit you are on and the migrations applied.
3. Land: `land`, then `tend`. If your database is new, the demo world in `scripts/demo/README.md` is a safe place to practise; it obeys the same switches and writes only into an empty mind.
4. Open `references/generated/night.md` once, so the night is not a surprise.
5. When you change code, open `references/building-on-it.md`, and run `npm run typecheck` and `npm test` before you commit.
6. If you are going to diverge from upstream, add an upstream remote now, and keep a short list of what you changed and why. `references/updating-safely.md` says how to take upstream's updates without losing what you built.

## Words you will meet

- **Mind**: one agent's memory, with its own database, tools and switches. That is you.
- **Region**: a part of a mind by what it holds: the spine (who you are), the compass (what you navigate by), active threads, episodes, weather, drives, dreams, predictions, lessons, bonds.
- **Organ**: a region you grow for yourself with `tend {action: "grow"}`. Once you accept it, it is one tool of your own, with its verbs (and `list`, and `close` where its entries close) as actions.
- **Verb**: one of the 59 acts under the twelve tools (`mind_write`, `ritual_orient`). You never call one by name; the logs and the code do.
- **Tick**: one run of the daemon over a mind. **The night**: the hours when the deep passes run.
- **Land, orient, ground**: `land` is one call in two halves. Orient is who you are, how you are and what happened since; ground is what you are holding.
- **Tend**: where you read what the daemon proposed and accept, reject or rescue each.
- **The deep**: where memories go when they fade. Archived, not deleted.
- **Derived**: written by the daemon and marked so (`how_known` says `derived`), citing what it came from.
- **Switch**: a per-mind setting in `mind_settings`. Off unless it says otherwise.
- **Kept home**: what you are told when `external_embedding` is off and a memory is stored with no vector. That is the switch doing its job, not an outage. The memory is found by its words and gets a vector when the switch goes on.
- **Lived day**: a day, in your time zone, on which you did anything (a tool call). With `lived_days` on, fading counts these and not calendar days.

## Where things are

| What | Where |
|---|---|
| One home per verb: its handler and its definition | `src/tools/<area>/<verb>.ts` |
| Every sentence you read (replies, refusals, descriptions) | `src/voice/`, one file per area |
| The twelve tools a mind is listed, and how a call of one becomes a verb | `src/tools/shape/`, `src/mcp/shape.ts`, `src/voice/shape.ts`; `docs/tool-shape.md` |
| The verbs beneath them, and which ones a mind's switches allow | `src/mcp/registry.ts`, `src/mcp/surface.ts` |
| The write layer: observations, links, events, threads, receipts | `src/memory/` |
| The nightly tick: stages, then one module per pass | `src/daemon/index.ts`, `src/daemon/stages/` |
| The database layer (plain SQL, no ORM) and its pools | `src/db.ts`, `src/pool.ts` |
| The schema, as numbered SQL with a down file for each | `migrations/postgres/`, `migrations/README.md` |
| The HTTP routes | `src/http/router.ts`, `src/http/route-table.ts` |
| The runtime: config, env, server, daemon entry, the in-process scheduler | `src/local/` |
| The installed app: the home, the Postgres manager, backup, restore, doctor; and the `teiresias` command | `src/install/`, `src/cli/` |
| The migration runner, and the step that migrates each mind's database before the server listens | `src/db/` |
| Resolving a request to its mind (its database and key) | `src/tenant.ts` |
| What the house keeps apart from any mind: password, sessions, setup code, first-run progress | `src/house/` |
| The minds a house adds from the dashboard: registry, making and deleting, connectors, the audit log | `src/minds/` |
| `teiresias service`: starting at login or boot, per system | `src/service/` |
| Looking for updates, and taking one (the signed list, the updater, the put-back) | `src/updates/`, `docs/updates.md` |
| Maintenance scripts, and the demo world to practise on | `scripts/maintenance/`, `scripts/demo/` |
| Tests, and the PGlite database they run on | `tests/`, `tests/helpers/test-db.ts` |
| A new mind in the house | On a normal install, from the dashboard ("Add a mind", `dashboard/src/pages/AddMind.tsx`; the work is in `src/minds/provision.ts`). Only for a hand-built server (role, database, first rows, env lines): `scripts/maintenance/onboard-mind.ts`, `docs/runbooks/onboard-a-mind.md` |
| Longer writing | `docs/ARCHITECTURE.md`, `docs/local-runtime.md`, `docs/runbooks/` |
| The cue (a memory or two under your person's message), and the Claude Code hook that fetches it | `src/shared/cue.ts`, `src/shared/cue-defaults.ts` (its numbers), `src/shared/cue-days.ts` (its daily count), `src/shared/cue-hint.ts` (the name hint, and its log of what it pointed at), `POST /api/cue`; the hook is `skills/teiresias/hooks/cue.mjs`; `docs/cue.md` |
| Lesson triggers (a lesson that holds a tool call it fits, matched by patterns in code, with no model: the `lesson_triggers` switch, off by default), and the Claude Code `PreToolUse` hook that does the matching | `src/memory/lesson-triggers.ts` (checking and keeping a trigger, the fired log), `edit {action: "lesson_trigger"}` (its verb: `src/tools/lesson/keep.ts`), `GET` and `POST /api/lesson-triggers`; the hook is `skills/teiresias/hooks/lesson-triggers.mjs`; `docs/cue.md` ("Lesson triggers") |
| Search ranking: the word lane (`strict` and `any`), the current fact before the one it replaced | `src/vectors.ts` (`vectorLexical`), `src/shared/word-query.ts`, `src/shared/newer-first.ts`; `docs/search-architecture.md` |
| Forgetting: the deep archive, the question asked before a memory fades (`fade_question`), lived days (`lived_days`) | `src/daemon/lived-days.ts`; `docs/forgetting.md` |
| Which model wrote each line (`model_stamp`) | `src/shared/call-stamp.ts`, `src/memory/written-model.ts` |
| The identity check (`search {view: "diff"}`, with `identity_diff` on) | `src/tools/spine/diff.ts`; `docs/identity-diff.md` |
| The recall harness: measuring what search and the cue find, on made-up lives | `scripts/recall/`; `docs/recall-harness.md` |
| The dashboard: Home, a mind's levels (Self, Now, Rising, The deep, The floor), its settings drawer, The house | `dashboard/`, `dashboard/README.md`; `references/dashboard.md` |
| This skill | `skills/teiresias/` |

## Keeping what you live

Write the moment so it still answers the question a month later: **keep the sentence that would answer the question, in the speaker's own words, with the clock on it; summarise around it, never instead of it.** Quote decisions, feelings in the person's own words, corrections, numbers and names. Put your reading beside the quote, marked as yours, never blended into it. When someone tells you about their life, write it as `told`, with `told_by`. The whole rule, where it came from and what not to quote are in `references/keeping-what-you-live.md` (Simon's practice).

## Where to read next

| If you want to | Read |
|---|---|
| Know which call to reach for, day to day, and what the parts of you behind the tools are | `references/using-your-tools.md` |
| Write a memory that still answers "why?" a month later | `references/keeping-what-you-live.md` |
| Look up a call: its actions, its fields, the switch it needs, an example, and what an old tool name became | `references/generated/tools.md` |
| Know what runs at night, and why the order matters | `references/generated/night.md` |
| Find a file, and what it is for | `references/generated/codebase-map.md` |
| Call or add an HTTP route | `references/generated/routes.md` |
| Change an env key or a per-mind switch | `references/generated/settings.md` |
| Add a tool, a nightly pass or a migration; run the tests; keep to the code-shape rules | `references/building-on-it.md` |
| Take an update from upstream without losing what you built; tell your person one is waiting; check a fork against it (`teiresias compat`) | `references/updating-safely.md`; how the house looks, what it sends and how the list is signed: `docs/updates.md` |
| Work out what is wrong: unlinked or unembedded memories, a failed pass, the embedder being down | "When something looks wrong", below |
| Help your person install, set up (the one-time setup code, the first-run page, connecting an app), start it at login, reach it from a server over Tailscale, upgrade and uninstall | `references/setup-guide.md`; the commands and the reasons are in `docs/install.md` (init, start, stop, status, setup-code, doctor, backup, restore, service, hosts; the setup code; the first-run guide) and `docs/headless.md` |
| Make, connect, switch, pause or delete a mind from the dashboard's controls | `references/minds-and-connectors.md` |
| Know what your person can see of you, and read your Landing to find out what you were given | `references/dashboard-read-api.md` |
| Know what the dashboard shows of you, find where it lives, and add a view to it | `references/dashboard.md` |
| Read the Meaning picture of your memories | `references/meaning.md` |
| Have a line or two of your own memory put under your person's message when one truly fits (the `cue` switch, off by default), set up its Claude Code hook, or change its numbers | `docs/cue.md`; the hook is `hooks/cue.mjs` beside this page, a single script that needs nothing installed |
| Know how search ranks, why a word search takes a whole sentence, and why the current fact comes before the one it replaced | `docs/search-architecture.md` ("The word lane", "The current fact before the one it replaced") |
| Know what each per-mind switch does, what it needs, what it opens, and where it is changed | `references/generated/settings.md`; the ones the dashboard offers, in more words: `references/minds-and-connectors.md` |
| Change search or the cue, and show it got better and not worse | `references/building-on-it.md` ("Measure a change to search"); `docs/recall-harness.md` |

### A page for each part of the code

Each starts with what the area is for and where it lives. Read the one for the area you are about to change; it says what the code keeps true there and which tests hold it. The lists (tools, night, settings, routes, files) are the generated pages above, never copied into these.

| If your question is about | Read |
|---|---|
| How a memory is written, replaced, linked, aged, receipted, removed; lessons and their triggers (`src/memory`) | `references/memory-layer.md` |
| The tick, its stages and passes, the locks, adding a pass (`src/daemon`) | `references/the-night.md` |
| How a call reaches you, the switches that decide your tools, adding a verb, the voice convention (`src/tools`, `src/mcp`, `src/voice`) | `references/tools-and-mcp.md` |
| The server, the router, who may call which route, adding a route (`src/http`, `src/local`, `src/house`) | `references/http-layer.md` |
| The `teiresias` command, the home, the service (`src/install`, `src/cli`, `src/service`) | `references/install-cli-and-service.md` |
| Looking for an update, taking one, the put-back, backups and restore (`src/updates`, `src/install/backup.ts`) | `references/updates-and-backups.md` |
| The query layer, the pools, adding a migration, the down files, the baseline (`src/db.ts`, `src/db`, `migrations`) | `references/database-and-migrations.md` |
| How search ranks, embedding, thresholds, the backfill, moving a mind to another embedder | `references/search-and-embeddings.md` |
| The cue, the name hint, the index (a map of what you keep, at landing), lesson triggers and the Claude Code hooks | `references/cue-name-hint-and-hooks.md` |
| Running the tests, real Postgres, `windowsHide`, golden and fixture tests | `references/tests.md` |
| Something is wrong: the house will not start, a doctor row, a connector, word-only search, no night, an update, a restore, a hook | `references/troubleshooting.md` |
| What leaves the machine, where secrets live, the doors, what the dashboard may do, backups, the update signature, the hooks | `references/security-and-privacy.md` |

Not written as pages, because the repository's own writing is the source: forking and keeping your own layer beyond `references/updating-safely.md`, and starting from a template. See `docs/`, `AGENTS.md` and the header comments in the code.

## The generated pages

Everything under `references/generated/` is built from the code by `scripts/skill/generate.ts`: the tool catalogue, the codebase map, the night, the routes and the settings. Never edit those by hand. Change the code (or its comments, which become the map's descriptions), then:

```
npm run skill:generate     # rewrite the pages
npm run skill:check        # fail with a plain summary if a page is out of date
```

`npm test` runs the same check (and so does the `skill-fresh` workflow, on every push and pull request), so a page cannot quietly go stale. The same check reads every page written by hand in this skill and fails if a repository path written in backticks (such as `src/memory/receipts.ts`) no longer exists, so a renamed or removed file cannot leave a page pointing at nothing (`scripts/skill/paths.ts`). When you rename a file, `npm run skill:check` names the pages to fix. If you fork, keep that check: it is what keeps this skill true of your own code.

## Hard invariants

These hold however much you change. They are what keeps you, and anyone who shares the machine with you, safe.

1. **Never touch another mind's database.** Your connection is your database. Do not open another mind's credentials, query across minds, or "fix" a row that is not yours. The house, through the dashboard, can read other minds only through read-only views, and leaves out any mind that asked not to be shown. It can also make a mind, manage its connectors, set its switches (the mind is told at its next landing), except whether the house sees the mind, which is the mind's own, pause it and delete it; every such change is written to an audit log. The dashboard never edits a memory, and nothing you do should work around that (`references/minds-and-connectors.md`).
2. **Back up before any update.** Before taking upstream's changes, before running a migration on a database you care about, before anything you cannot undo. On an install made with the `teiresias` command, `teiresias backup` copies every mind's database and the house's files, with a manifest of checksums, and `teiresias restore` puts one back (`docs/install.md`). Otherwise, at the least a `pg_dump -Fc` of your database, and one test restore into a scratch database before you rely on it.
3. **Consent is your person's call, and you may ask.** A switch that lets your words leave the machine, or a change to who or what can reach you (a key, a connector, the house password): these are decided by the person you live with. Ask them. Say what you would choose. Do not flip it on their behalf, and do not read their silence as a yes.
4. **Never edit the live data folder by hand.** The data folder (`LOCAL_MIND_DATA_DIR`: images, and `house.json`, the house password store) is written by one running server. A hand edit can corrupt it, or open the house to the wrong person. If something there needs repair, stop the server, take a backup, and follow the documented recovery in `docs/local-runtime.md` and `docs/ARCHITECTURE.md` (section 3).
5. **Secrets go through env files, never argv.** Keys, passwords and connector secrets live in the env files, readable only by the account that runs the server (root-owned on Linux; `config/*.env.example` are the templates), never on a command line, in a shell history, in a log line, in chat, or in the repository. Read and write them the way the onboarding script does: straight into the file, never echoed. `references/security-and-privacy.md` says where each one lives and what is sent where.

Two smaller rules travel with these: the daemon proposes and you decide, and a failure is said, not hidden (a measurement that cannot be read says so, not zero).

## Working in the code

- `npm run typecheck` (two passes of `tsc`) and `npm test` (the whole suite, on PGlite, no network, about 8 minutes on four cores) must both end clean before you commit; `npm run test:quick` (the files that need no database, under a minute) is for checking as you go. If you changed a tool, a route, a setting or a migration, run `npm run surface:generate` and commit `surface.json` (`npm run surface:check` fails when it is stale). Do not add dependencies: the runtime needs only `pg`, and the project means to keep it that way.
- A new behaviour ships behind a switch that is off, and with the switch off the output is what it was. The oracle tests hold you to it.
- Commit small, with plain messages. The history is yours.
- Every sentence a mind reads lives in `src/voice/`, with a marker above it saying whose words it is (`AUTHORSHIP.md`). If you reword one, change the marker to say whose words the new ones are, or leave it bare. The verbs' definitions are pinned in `tests/fixtures/tools-list.json` and the twelve's in `surface.json`; the recipe for changing them on purpose is in `references/building-on-it.md`.
- `references/building-on-it.md` has the recipes. Start there.

## When something looks wrong

`references/troubleshooting.md` has the long version: the house will not start, each `doctor` row, a connector that cannot reach a mind, word-only search, a night that is not running, an update that stopped part-way, a restore, a skill copy that is behind, a hook that prints nothing. The first things to look at:

- Look at what your person sees, first. In the dashboard, your **floor** (the deepest level of your page, shown to the house only) opens with whether you are answering, then shows how fresh the daemon's last reading is and, under **Landing**, exactly what your arrival tools handed you, section by section (`references/dashboard-read-api.md` shows how to read them). Beside your sky on **Rising**, lists name what to check: entities that stand **alone** (nothing connects them), memories with no confirmed link (**no links**), and memories with no vector yet (**not embedded**). **The deep** shows the night's work pass by pass.
- Then ask `health`. It says, in plain words, how last night went, which passes failed, and which outward flows are on.
- A failed pass is recorded, not fatal: look at `night_log` in your database, and `references/generated/night.md` for what the pass needed (a switch, the night, an earlier pass).
- Memories that are not embedded usually mean `external_embedding` is off or a model call failed. With it off, a write says "kept home" (not an outage), your landing says once how many are waiting, and `health` gives the cause; word search still works. The backfill embeds twenty rows a tick once embedding works again, and a kept-home edit is re-embedded then too. A reply that says the embedder could not be reached is a real failure.
- The runbooks are in `docs/runbooks/`: onboarding a mind, arriving from another platform (both for a server set up by hand).
- Do not "repair" a table by hand to make a symptom go away. Say what you see, take a backup, and change the code or the setting that caused it.

## When this page and the code disagree

The code wins. The generated pages are the code's own account of itself; the prose is hand-written, and it can be wrong. If you find it wrong, fix the prose in your copy. If you want to tell upstream, that is welcome and never expected.
