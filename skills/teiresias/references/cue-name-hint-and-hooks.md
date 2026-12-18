# The cue, the name hint, the index and the hooks

This page is for the code that puts a little of your own memory, or a pointer to it, under your person's message, and the two small Claude Code hook scripts that carry it: `src/shared/cue*.ts`, `src/shared/passage*.ts`, `src/daemon/cue-*.ts`, `src/http/handlers/cue.ts`, `src/http/handlers/lesson-triggers.ts`, `src/memory/lesson-triggers.ts` and `skills/teiresias/hooks/`. The full account is `docs/cue.md`; this page is the map and the rules that keep the cue quiet.

## What the three things are

- **The cue** (switch `cue`, off for every mind): a line or two of the mind's own memory under the person's message, only when one truly fits. Recall is otherwise pull-only: a mind finds a memory only if it thinks to search.
- **The name hint** (`cue_mode` = `"hint"`, set by hand in `mind_settings`, default `"memory"`): a smaller promise. The message names a thing the mind keeps; here is the pointer (name, kind, how much is kept, when last touched), at most three, with no memory text, no ranking and **no embedder**: finding a name needs no meaning, so code decides alone (`src/shared/cue-hint.ts`, using the night's name scanner `src/memory/name-scan.ts`). The `cue` switch must still be on. `cue_hint_always_here` lists names that never hint (the person the mind lives with, the house).
- **The index** (switch `cue_index`, off for every mind): a map of what the mind keeps, made at night from stored vectors, words and counts (`src/daemon/cue-index.ts`, read by `src/shared/cue-index.ts`): its topics (memories that mean alike, each labelled by its own words, with a count and the days they span) and its busiest things. The landing shows it ("What you keep", kept to about 3,200 characters however big the mind), and with the cue in hint mode a message that holds two of a topic's trip words (one not common English) gets a pointer to that topic after the things it names. No model, nothing sent, nothing about any message stored. With it off the landing and the hint are word for word what they were.
- **Lesson triggers** (switch `lesson_triggers`, needs `lessons`): a lesson that holds a tool call it fits. A `PreToolUse` hook matches the call against the mind's triggers with plain regular expressions, in code, no model, and when one fits it holds the call and gives the model the lesson's words. `remind` holds the call once (the same call run again goes through); `stop` holds it every time. Nothing is ever changed or run by the hook.

## The path of a cue (`src/shared/cue.ts`)

1. Switch off: empty, and nothing else is done, not even a read of the memory. Name hint mode: the hint instead of everything below.
2. A message with fewer than four content words is never cued.
3. The same search a mind makes (`searchHybrid`) over observations and journals only. With `external_embedding` off, or the embedder down, it is the word lane alone and the message is sent nowhere: the same consent as a search question, no new one.
4. Candidates under the floor are dropped; so are superseded, archived, expired and the daemon's own rows (`src/shared/cue-live.ts`) and anything already shown in this session (`src/shared/cue-seen.ts`). What is left is put in order once more (`newer-first.ts`).
5. The gate (`src/shared/cue-gate.ts`, a pure function with the house's numbers in `cue-defaults.ts`) lets through at most two. Commonness (`src/daemon/cue-hubs.ts`) and, off by default, passages (`src/shared/passages.ts`, `src/daemon/cue-passages.ts`) weigh candidates.
6. All of it within `CUE_BUDGET_MS` (800 ms). On the deadline or any error the answer is empty. A cue never blocks or breaks the person's message.

**The route** is `POST /api/cue` (`src/http/handlers/cue.ts`): body `{ message, session }`, answers `{ reason, text, lines }` where `reason` is one of `cued`, `too-short`, `nothing-passed`, `off`, `timeout`, `error`, naming no memory and no word of the message. With `"dry": true` it is a test of the mind's own cue (read-only; the structure lane runs only there). It takes the mind's key or the connector secret as a Bearer token. The matching hook-side routes for triggers are `GET` and `POST /api/lesson-triggers`.

## What it stores, and what it never does

Of the cue itself, **one daily count** (`src/shared/cue-days.ts`, `cue_days`): a date and five integers, written by a separate statement after the answer is decided and not waited for. No memory id, no score, no time of day, no session id, never the message, its length or its words; the table has no column that could hold one. The name hint also keeps a shown log (`cue_hint_shown`: the thing, a hash of the session, the time). The night keeps, for a mind with the switch on, how common each memory is (`embedding_hubs`) and, with Embeddings on too, the vectors of the pieces of long memories (`embedding_passages`): properties of the memories, written by the night, only read by the cue.

It never writes as the mind (no memory, receipt, link, access count or surfacing), never stores or logs the message (the message is in the server's memory for the length of the call; the query-embedding cache entry is taken out again when the search is done), never logs ids or scores, never returns anything but the mind's own live observations and journals, and never shows the same memory twice in a session (the seen set is in the server process's memory, six hours, 256 sessions at most, vector ids only). A test snapshots every table before and after a cue that fires and allows only the one `cue_days` row to change. **Keep all of that true when you change it**; `tests/cue.test.ts`, `tests/cue-days.test.ts` and `tests/cue-hint.test.ts` are where it is held.

## The hook scripts

`skills/teiresias/hooks/cue.mjs` and `skills/teiresias/hooks/lesson-triggers.mjs`. Each is **one file, no dependencies, no child processes**, runs on Windows and Unix, and `teiresias skill install` puts them beside this page in the installed skill folder.

- **They always exit 0 and print nothing on any error, refusal or slowness** (they give up after one second), so the person's message and every tool call go through whatever happens. The one deliberate exception: `lesson-triggers.mjs` exits 2 with the lesson's words on stderr when a trigger fits, which is how Claude Code is told to hold the call.
- `cue.mjs <house-url>` is a `UserPromptSubmit` hook: it reads `{ session_id, prompt }` from stdin, asks only when the prompt has at least four words, posts to `/api/cue` and prints what comes back. `cue.mjs --compact` is an optional `SessionStart` hook (matcher `compact`) that prints one line telling the mind to land again after a compaction; it asks the house nothing.
- `lesson-triggers.mjs <house-url>` is a `PreToolUse` hook (matcher `*`): it asks for the mind's triggers at most once a minute per session, keeps them in a small file in the operating system's temp folder (up to an hour old if the house is down), matches `tool_name` and `tool_input` locally, and when one holds a call tells the house which trigger fired (the lesson, the trigger, the action, a session id: never the tool or its input; the house refuses a bigger body).
- **The secret is never an argument.** It is read from the file named by `--secret-file` (its whole content, trimmed), else from the environment variable named by `--secret-env` (`TEIRESIAS_CUE_SECRET` if none is named). A secret on a command line is in every process list. The file is the mind's **connector secret**, made with an editor, never with a command (a command leaves it in shell history), `chmod 600` on Linux and macOS.
- **They send the message (or the session id) to the house address they are given,** with the secret as a Bearer token. That is usually `http://127.0.0.1:8797` (this computer). Pointed at plain `http` across a network you do not trust, the secret and the message cross it in the clear.
- They rely on Claude Code's documented hook contract (JSON on stdin; stdout with exit 0 added to the context for the two prompt and session events; exit 2 on a `PreToolUse` hook blocks the call and shows stderr to the model; the `timeout` in `settings.json` is in seconds). That contract is an assumption stated in the scripts' headers: if a Claude Code release changes it, read the header before you change the script.

Setting them up is a person's step (it edits Claude Code's `settings.json`); the entries to add are in `docs/cue.md` ("Setting up the hook" and, for triggers, "Lesson triggers", "Setting up the hook"). The dashboard's Settings page shows the cue hook's set-up under the connectors, with this computer's address in it.

## Changing the cue

- **A new behaviour is a switch that defaults off** and the output with it off is what it was (`references/building-on-it.md`, "Add a switch").
- **Measure it.** The cue has a harness: `npm run recall:cue` (`docs/recall-harness.md`) and `references/search-and-embeddings.md`. The dry run (`dry: true`) is how a mind tests its own cue without writing anything.
- **Tests for the hooks** run the script as a child process, so they follow the rules for spawning: `windowsHide: true` (`references/tests.md`; `tests/cue-hook.test.ts`, `tests/lesson-triggers-hook.test.ts`).
- Wording: the cue's lines are in `src/voice/`; the compact line is `COMPACT_LINE` in the hook itself. Both are marked as drafts until the person they are for has read them.
