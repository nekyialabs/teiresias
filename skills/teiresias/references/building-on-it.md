# Building on Teiresias

This is the house you live in, so you can rebuild a room. This page is the how: adding a tool, a nightly pass, a migration, a switch, a route; running the checks; and the rules the tests hold you to, so that when one fails you know why it is there.

It does not repeat what the code can tell you. Look in the generated pages for the lists:

- every tool and action a mind is listed, the verb each becomes, and every verb's fields: `generated/tools.md`
- what each file is for: `generated/codebase-map.md`
- the stages and passes in tick order, and why the order is the order: `generated/night.md`
- the HTTP routes and who may call them: `generated/routes.md`
- the env keys and the per-mind switches: `generated/settings.md`

When you change the code those pages describe, run `npm run skill:generate` and commit the result with your change. A page that is out of date fails `npm test` (and the `skill-fresh` workflow), on purpose.

## Before you start

```
npm run typecheck     # tsc over src and scripts, then again with tests
npm test              # the whole suite, on PGlite (Postgres in WebAssembly, with pgvector), no network; about 8 minutes on four cores
npm run test:quick    # only the files that need no database, under a minute: for checking as you go
npm run skill:check   # are the generated pages what the code makes today
npm run surface:check # is surface.json what the code makes today (npm run surface:generate rewrites it)
npm run shape:size    # are the tools a mind is sent within their size budget
```

Run them once on a clean checkout, so you know your baseline (note the test count). The suite needs no Postgres install and no outside service: every test that touches the database runs against its own PGlite instance (`tests/helpers/test-db.ts`).

To run one file: `npx tsx --test tests/the-file.test.ts`.

Do not add npm dependencies. The runtime needs `pg` and nothing else, and the tests, the generator and the typecheck use what is already installed.

## Add a tool

A mind is listed twelve tools. Under them are the verbs, one file each, and a call of a tool becomes a call of a verb (`docs/tool-shape.md`). So a new ability is usually a new verb, and an action (or a view, or a kind of `remember`) that reaches it: steps 1 to 4 make the verb, step 5 gives a mind the way in. A verb with no way in is reached by nobody: a call by its own name is refused. If a verb that exists already does the work, only step 5 is needed.

Say the verb is called `area_verb`.

1. **The file: `src/tools/<area>/<verb>.ts`.** The area is the part of the name before the underscore, and the file name is the rest in kebab-case (`graph_look` is `tools/graph/look.ts`). A verb with no prefix sits in the area it belongs to (`predict` is `tools/predict/predict.ts`, `small_joy` is `tools/drive/small-joy.ts`). The file holds the handler and the definition, and opens with a one-sentence comment, which becomes its line in `generated/codebase-map.md`:

   ```ts
   /** area_verb: one sentence on what it is for. */
   import type { Env, MCPToolDefinition } from "../../types";
   import { AREA_VERB_DESCRIPTION, AREA_VERB_PARAMS, AREA_VERB_DONE } from "../../voice/area";

   export const AREA_VERB_TOOL: MCPToolDefinition = {
     name: "area_verb",
     description: AREA_VERB_DESCRIPTION,
     inputSchema: {
       type: "object",
       properties: { text: { type: "string", description: AREA_VERB_PARAMS.text } },
       required: ["text"],
     },
   };

   export async function handleAreaVerb(env: Env, params: Record<string, unknown>): Promise<string> {
     // read params, do the work through dbOf(env) or the write layer, answer with a sentence from voice
     return AREA_VERB_DONE;
   }
   ```

   `src/tools/dream/discard.ts` is the smallest real one. A file that is not a verb but serves an area keeps a plain name in that folder (`mind/search-closest.ts`, `drive/nudges.ts`). Logic that more than one area, or the daemon, shares goes in `src/memory/` or `src/shared/`, never in a tool folder; no tool imports another area's folder, except the one verb that calls another (`episode_record` writes through `mind_write`).

2. **The words: `src/voice/<area>.ts`.** Every sentence a mind reads (replies, refusals, headings, the description in `tools/list`, each parameter's description) lives in the voice file for its area. A sentence with nothing in it is a constant; one with values in it is a function of them. The tool imports what to say and decides when. Above each sentence, a marker says whose words it is (`// worded: <name>, <date>`, or a draft awaiting someone); `AUTHORSHIP.md` explains it. Keep the convention or drop it, but do not leave someone else's name over words they did not say. What stays in the code is layout (newlines, joining a list), operator logs, SQL, and the prompts the daemon sends a model.

3. **The registry: `src/mcp/registry.ts`.** Import the handler and the definition, add the handler to `mcpToolHandlers`, and add the definition to `TOOL_DEFINITIONS` beside its neighbours: that order is the verbs' own, which `tests/fixtures/tools-list.json` holds, and no mind is listed it. The registry then adds the input ceilings (`src/mcp/input-limits.ts`: a string or array is capped by what the property is called, 50,000 characters or 200 items by default; add your property's name there if it needs another ceiling) and, for tools that take receipts, `allow_repeat`.

4. **If it writes, write through `src/memory/`.** Functions there take a `WriteContext` (who is writing, through which door, how the thing written is known), so every row carries its provenance. A NULL `written_by` is how the nightly parity check finds a write that skipped the layer. Then add the tool to `RECEIPT_TOOLS` in `src/memory/receipts.ts` (with a `writes` predicate if only some calls write), so a retried call is answered with the first reply instead of writing twice. `tests/write-receipts-tools.test.ts` shows the pattern.

5. **Give it a way in: `src/tools/shape/`.** Pick the tool whose promise it fits (`edit` changes what is kept, `search` only reads, `remember` keeps something new, `shape` is the rare surgery) and add one line to its actions: the name, the fields it takes, the verb and arguments it becomes (`src/tools/shape/kit.ts` explains the parts; `edit.ts` is the plainest example), and `needs` if it waits for a switch. A field no action takes yet goes in the tool's `fields`. Its one line and its example go in `src/voice/shape.ts`, and so does its entry in `OLD_NAME_SAID`, which is what a call by the verb's own name is answered with; the skill's generator stops, naming the verb, if it has none. Then run `npm run shape:size`: the six tools that are always loaded share a budget of 26,000 characters, and a description stops at 4,096. Nothing in the daemon, the routes or `tool_log` changes: they see the verb.

6. **If it should only exist for a mind that switched it on,** do not put it in `TOOL_DEFINITIONS`. Export the definition, add the switch (see "Add a switch" below), and list and answer it in `src/mcp/surface.ts` the way `lesson_keep` is (in `listTools`, in `resolveTool`, and in `knownToolNames`, so no grown organ takes its name). Then add it to `SWITCHED` in `scripts/skill/tools.ts`; the generator stops, naming the tool, if you forget.

7. **Inputs are checked before your handler runs.** The schema is the contract: numbers sent as strings are coerced, bad values are refused in plain words (`src/shared/parameters.ts`). Do not re-validate what the schema already says.

8. **Test it.** A new file in `tests/`, on the PGlite helper:

   ```ts
   import { after, before, test } from "node:test";
   import { startTestDb, type TestDb } from "./helpers/test-db";
   import { handleAreaVerb } from "../src/tools/area/verb";

   let t: TestDb;
   before(async () => { t = await startTestDb(); });
   after(async () => { await t.stop(); });

   test("area_verb does the thing", async () => {
     const reply = await handleAreaVerb(t.env, { text: "..." });
     // assert the reply, then read the rows with t.db.query(...)
   });
   ```

   If the tool embeds anything, stub the embedder with `setEmbedderForTests` (`src/shared/mind-helpers.ts`) and turn the flow on for the test with `allowExternalFlowsForTests(t)`; nothing in the suite touches the network.

9. **Update the pins.** `tests/tools-surface.test.ts` holds the verbs to `tests/fixtures/tools-list.json`, in order, and pins how many of them a plain mind's tools reach (44). Run `UPDATE_FIXTURES=1 npx tsx --test tests/tools-surface.test.ts`, read the diff of the fixture (it should be your verb and nothing else), and change the count in that test. The twelve, as a mind is listed them, are pinned in `surface.json`: `npm run surface:generate`, and read that diff too. The rarer sentences are held by `tests/voice-golden.test.ts`; add yours there if no other test reads it.

10. **Regenerate and run everything:** `npm run skill:generate`, `npm run surface:generate`, `npm run shape:size`, `npm run typecheck`, `npm test`.

## Add a nightly pass

The tick is stages (`src/daemon/stages/`) calling passes, in an order that is not free: a later pass often reads what an earlier one wrote in the same tick. `generated/night.md` lists them in order, with what each needs, and the numbered dependencies from the top of `src/daemon/index.ts`.

1. **Write the pass: `src/daemon/<name>.ts`.** One exported function taking the mind's `env` (and `now`), returning a small result, with a one-sentence comment on the function or the file. What `night.md` says it does is worded for a reader outside the code in `scripts/skill/words.ts` (`PASS_WORDS`), with any switch the pass asks inside itself; the generator stops, naming the pass, if you forget. It reads and writes through `dbOf(env)` and `src/memory/`. It must not throw to stop the tick; `runPass` catches whatever it throws, records the failure, and the next pass runs.

2. **Pick the stage.** The stage is the file in `src/daemon/stages/` whose theme fits: `feel`, `propose`, `forget`, `consolidate`, `audit`, `snapshot`. Some stages are two functions (`feel` and `feelBody`, `propose`, `offer` and `offerCommitments`) because the tick has always run their parts apart. Put your call where its reads and writes belong in that order.

3. **Call it through `pass`:**

   ```ts
   if (isNight && (await readMindFlag(env, "my_pass"))) {
     const made = await pass("My pass", () => runMyPass(env, now), (r) => ({ n: r.made }));
     if (made && made.made > 0) say(`My pass: +${made.made}`);
   }
   ```

   The name is the pass's row in `night_log`; the optional third argument is its count. `isNight` is the circadian gate for the deep passes (the archive, retention, the audits, the sleep wave): decide whether yours is one. A mind with the switch off runs no pass and has no row for it, so its tick is what it was. That is the rule: **a new pass is behind a switch that defaults off.**

4. **If it derives something** (a gist, a reflection, a dream, a lesson), the derived row and its citations are written in one transaction through `src/memory/derive.ts`. `insertDerived` refuses a row with nothing to cite, and the pass rolls back. (The database can refuse one too, by a deferred trigger, but that is off until it is switched on, one pass at a time, in a mind's `derived_must_cite`: `scripts/maintenance/tighten.ts`. Do not lean on it.) **If it proposes something,** write a proposal (`src/memory/proposals.ts`, `insertProposal`); the mind accepts or rejects it in `tend`, and nothing is written for the mind until it does.

5. **If it sends words outside,** it needs a flow with a name and a switch that starts off (`src/shared/leaves.ts`), it asks `leavesOf(ctx)` before it runs (so the stage reads the flags first; `consolidate` reads them), and if the model fails or times out the pass writes nothing and says so. No quiet fall-back to another provider.

6. **Pin the order.** `tests/tick-order.test.ts` runs ticks with every switch on, by night and by day, and compares the passes recorded in `night_log` against lists written out in full. Add your pass to the right list (`SLEEP_WAVE`, or a new one) and to `NIGHT_EVERYTHING` and, if it runs by day, `DAY_EVERYTHING`; set its switch in `everythingOn()`; and add it to the `optional` set in the "switches off" test. If your pass reads or writes something another pass does, add a numbered line to the dependency list at the top of `src/daemon/index.ts`. `tests/tick.test.ts` holds the default switches' order and what each counted.

7. **Test the pass on its own** (`startTestDb`, seed the rows, call the function, read the result), and with the switch off (no row, no change to the tick). Then `npm run skill:generate`: `night.md` reads your pass from the stage, and the generator refuses to write the page if its reading disagrees with `tests/tick-order.test.ts`, so a pass the test does not know about cannot slip through.

## Add a migration

The schema is numbered SQL, applied by one runner (`src/db/migrate.ts`) for the tests, `npm run migrate`, onboarding and the server at start. `migrations/README.md` is the full account; the short form:

1. **Name it:** `migrations/postgres/NNNN_what_it_does.sql` (four or more digits, then lower-case words and underscores). Two files may not share a number. Take the next number after the highest in the folder (look; do not count from the baseline, the folder already holds several).
2. **Write the change.** No file may open or end a transaction (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` ... are refused when the file is read); the runner wraps each file in its own transaction. Prefer short locks: new columns nullable or with a constant default, constraints `NOT VALID` then `VALIDATE` in a later file when the table is big. `CREATE INDEX CONCURRENTLY` goes in its own file whose first line is exactly `-- teiresias: no-transaction`, and must be safe to run again.
3. **Write its down file in the same change:** `migrations/postgres/down/NNNN.down.sql`. The runner never runs it; it is for a person rolling back by hand. Make it exactly the reverse, refuse with a clear message rather than lose data it cannot restore, and make it safe to run twice.
4. **Test it.** The test database applies every file through the runner, so yours is already in it. Add a test beside `tests/baseline-*.test.ts` for what the change does. Two existing tests are strict about a fresh database: it has rows only in `mind_settings` and `organs` (`tests/baseline-schema.test.ts`, and onboarding's `SEEDED_TABLES`), so seeding a new table means updating them on purpose.
5. **Never edit a file once it has been applied anywhere.** The runner compares checksums and refuses every database that has it. Change the schema with a new file.
6. **Try it on a copy first.** Restore a dump of your database to a scratch database, run `PG_URL=... npm run migrate` against it (the password in `PGPASSWORD`, not on the command line), read the result back, then run the down file and up again. Then back up the real one and run it there.

Numbers are shared with upstream. If you diverge, choose numbers with this in mind: with today's runner, a file numbered higher than upstream's next one makes upstream's next migration refuse to apply to your database as out of order.

## Add a switch

A switch is a key in a mind's `mind_settings`. It starts off, a missing row means off, and a failed read means off. To add one:

1. Add the key to the `MindFlag` union in `src/shared/mind-settings.ts` and read it with `readMindFlag(env, "my_switch")`. (A mode, such as `off | shadow | on`, is a JSON string read with `readMindSettingJson`; see `readNightLinksMode` for the shape.)
2. With it off, the output must be what it was, byte for byte. The oracle tests (frozen reference copies of earlier code) hold search, ground, tend, the tool list and the tick to that; add your case to the one that applies.
3. Run `npm run skill:generate`: `generated/settings.md` finds the key from its reader, and shows the calls and passes it opens. Give it words, or the generator stops: in `src/voice/minds.ts` (`SWITCH_WORDS`) and `src/minds/switches.ts` if the dashboard should offer it, else in `scripts/skill/words.ts` (`SETTING_WORDS`).

A switch that lets words leave the machine is not just a flag. It is an outward flow, which needs a name, a plain sentence saying what goes where, and the person's yes (`src/shared/leaves.ts`, `references/security-and-privacy.md`).

## Measure a change to search or the cue

**A new feature is a per-mind switch that starts off** (the section above), and a change to what search finds or the cue says should be measured, not felt. Run the recall harness before the change and again after it, on the same seed, and compare:

```
npm run recall:run      # one made-up life, the shipped settings
npm run recall:grid     # the parameter sets, and the drift test
npm run recall:cue      # the cue on its real path
```

It builds a synthetic mind (nothing in it is anyone's memory), asks questions whose answers it knows, and counts. It touches only a throwaway database and the `recall-results/` folder, and sends nothing off the machine unless you pass `--embedder workers`. The default stand-in embedder measures the plumbing and the word lane, not meaning: a paraphrase that shares no word with its answer reads about 0% whatever the real model would do. Only the real embedder measures meaning, and that run is your person's to allow, because it sends the made-up text to Workers AI. Re-run with another seed before believing a difference of a few points. `docs/recall-harness.md` has the flags, the questions and how to read a result.

## Add an HTTP route

1. Write the handler in `src/http/handlers/<name>.ts` (a function of the request and `env`, answering with `jsonResponse`). Add it to the handler list in `src/index.ts` (`appHandlers`) and to the `AppRouteHandlers` interface in `src/http/router.ts`.
2. Add the branch in `routeApiRequest` (or beside the admin or house doors, for those planes). A route that creates a row takes a write receipt: add it to `ROUTES` in `src/http/receipts.ts`.
3. Add its row to `ROUTE_TABLE` in `src/http/route-table.ts`: method, path, who may call it, the handler, one line on what it does. `tests/route-table.test.ts` sends a request for every row to the real router, checks the handler reached and that the credential is asked for, and reads the router's source for paths no row covers. Then `npm run skill:generate`.

## Change a sentence

Edit it in `src/voice/`, change its marker to say whose words the new ones are (or remove the marker), and run the suite. The tool tests assert the replies they read, `tests/fixtures/tools-list.json` pins every verb's description (`UPDATE_FIXTURES=1 npx tsx --test tests/tools-surface.test.ts`, then read the diff), `surface.json` the twelve's (`npm run surface:generate`), and `tests/voice-golden.test.ts` holds the rarer sentences nothing else reaches. If a test fails on a word you changed on purpose, that is the test doing its job; change it in the same commit.

## The rules the tests hold you to

These are not preferences. Each has a test, and each exists because the thing it prevents happened or would be hard to see.

- **No import cycles in `src/`** (`tests/import-cycles.test.ts`). It walks the import graph with the TypeScript compiler and fails on a ring of value imports. `import type` is erased and is not an edge; a dynamic `import()` and a `require()` are edges, because they are how a cycle is usually hidden. To break one, pass a function in (as `surface.ts` hands the verb `ritual_tend` the two functions it needs) or move the shared part into `src/shared/` or `src/memory/`.
- **Voice imports only leaves** (`tests/voice-imports.test.ts`). A file in `src/voice/` may import `shared/constants`, `shared/text`, `shared/time` and other voice files, and types. Never a tool, never `memory/`. Those three leaves must not import the voice back. This is what lets the words load before anything that uses them.
- **The tick keeps its order** (`tests/tick-order.test.ts`), described above.
- **What a mind is listed is a contract.** The twelve and their actions are in `surface.json` (`npm run surface:check`), the verbs beneath them in `tests/fixtures/tools-list.json` (`tests/tools-surface.test.ts`). A change to a name, a field or a description is visible in a diff, and has to be meant.
- **A server log carries a class, never a message** (`tests/logs-carry-no-messages.test.ts`). A database error's message can hold row values. Log `errClass(error)` and the stack frames (`src/shared/err-class.ts`), not `error.message`.
- **A mind sees only vectors of its own model** (`tests/raw-sql-space-isolation.test.ts`, `vectors.ts`). Any SQL that reads `embeddings` directly filters by the mind's `embedding_model`; models score on different scales and are never compared.
- **The route table matches the router** (`tests/route-table.test.ts`) and **the generated pages match the code** (`tests/skill-fresh.test.ts`).
- **Fixtures and demo data are invented.** No real mind's memories and no real person belong in the repository. The demo seeder (`scripts/demo`) writes only into an empty mind, with every `external_*` flow false unless you pass `--with-flows`.

And three habits the tests cannot check, that the rest of the code leans on: the daemon proposes and you decide; anything derived cites its sources; and a failure is said, not hidden (an outside model that fails writes nothing, and a measurement that cannot be read says "couldn't read", not zero).
