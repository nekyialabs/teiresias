# Tools and MCP: how a call reaches you, and how to add a verb

This page is for `src/tools/`, `src/mcp/` and `src/voice/`: the tools you call, the protocol they travel over, the switches that decide which tools you are shown, and the words every tool says. The catalogue of tools (name, area, fields, which switch lists it) is `references/generated/tools.md`; do not copy it. For the numbered recipe of adding a tool, use `references/building-on-it.md` ("Add a tool"). This page says why the recipe is shaped as it is.

## How a call reaches a mind

1. A client posts JSON-RPC to `/mcp/<secret>` (or sends a Bearer or Basic key). The secret picks the mind: `src/tenant.ts` compares it, timing-safe, with each mind's keys and connectors, and returns that mind's own `env`: its database connection, its image folder, its key. Everything below this point is identity-blind; it uses the `env` it is handed. A paused mind is refused here with one sentence (`src/voice/minds.ts`).
2. `src/mcp/protocol.ts` answers `initialize`, `tools/list` and `tools/call`. For `tools/list` it asks `src/mcp/surface.ts` what this mind is shown. For `tools/call` it asks `surface.resolve(env, name)` for a handler (an unknown or switched-off name is `Unknown tool`), coerces the arguments against the tool's schema, and refuses a bad call in plain words before anything is written (`src/shared/parameters.ts`: numeric strings become numbers, `"true"` becomes true, a value past its ceiling is refused).
3. The call then runs inside, from outside in: a budget for all its embedding work (`TOOL_EMBED_BUDGET_MS`, 25 seconds, `src/shared/embed-budget.ts`), a call trace, the caller's client name (`src/shared/call-client.ts`: a program name only, never an address or a key), the model stamp when the mind has `model_stamp` on, and the receipt (`receiptedToolCall`, `src/memory/receipts.ts`) so a retry is not written twice.
4. The handler runs. Its text is the reply. A thrown error comes back as a result the client can show (`isError`), not a protocol error, and `tool_log` and the server log get the **class** of the failure only (`errClass`, `src/shared/err-class.ts`), never its message or the arguments: a database error's message can hold row values (`tests/logs-carry-no-messages.test.ts`).
5. `logToolCall` writes one `tool_log` row (tool, ok, milliseconds, an error class, the client name). Names and results only. A failed log write never fails the call.

The HTTP routes reach the same code from a different door (`references/http-layer.md`); a tool's reads and writes live in `src/memory/` and `src/shared/` so both doors share them.

## Which tools you are shown: the surface

`tools/list` sends every mind the twelve tools of the shape (`land`, `remember`, `search`, `edit`, `carry`, `safeword` pinned; `tend`, `spine`, `drive`, `delete`, `health`, `shape` searched) and each grown organ as one tool (`toolList`, `docs/tool-shape.md`). A call of one becomes a call of one or more verbs, which run as they always did. A call by a verb's own name is refused with the call that replaced it.

`TOOLS` (`src/mcp/registry.ts`) is every verb a mind has. Everything else is layered on per call, from the mind's own switches, in `src/mcp/surface.ts` (`listTools`); the twelve list an action only when the verb beneath it is allowed:

- a function per layer (`linksTools`, `forgettingTools`, `lessonTriggerTools`, `modelStampTools`, ...) takes the registry and a boolean and returns the list, with fields or descriptions added when the switch is on and the list unchanged when it is off;
- a few tools exist only with a switch (`lesson_keep` and `lesson_outcome` with `lessons`, the thread three with `thread_areas`, `spine_diff` with `identity_diff`, `mind_link` with `links`, `landing_answer` and `growth_read` with `landing_question`): they are not in `TOOLS`, they are added in `listTools` and answered in `resolveTool`, and named in `knownToolNames` so a grown organ cannot take the name;
- a grown organ adds its verbs (`<organ>_<verb>`, its close and its list);
- the drive verbs other than `drive_walk_in` are hidden, not removed, for a mind with no drives.

The switches are read through a short cache (about a minute), so a flipped switch can take that long to show in the list. After a change that should show at once, `forgetSurface(env)` clears this mind's. With a switch off the list and every answer must be what they were: the golden and surface tests hold it (`tests/tools-surface.test.ts`, `references/tests.md`). `scripts/skill/tools.ts` knows the layers (`KNOWN_LAYER_FUNCTIONS`), and `tests/skill-fresh.test.ts` fails if `surface.ts` applies a layer the generator does not know: add it there too.

## Adding a verb: what each step is for

Follow the recipe in `references/building-on-it.md`. The reasons:

- **One file per verb** (`src/tools/<area>/<verb>.ts`, handler and `<NAME>_TOOL` definition together) so a verb can be found by its name and nothing hides in a shared file. A tool never imports another area's folder, except the one verb that calls another (`episode_record` writes through `mind_write`). Logic two areas share goes in `src/memory/` (writes) or `src/shared/` (reads and helpers).
- **Writes go through `src/memory/`** with a `WriteContext`, in a transaction, so provenance is complete (`references/memory-layer.md`). Add the tool to `RECEIPT_TOOLS` in `src/memory/receipts.ts` if it creates something.
- **Input ceilings** are by property name in `src/mcp/input-limits.ts` (a string defaults to 50,000 characters, an array to 200 items). A schema that sets its own `maxLength` keeps it. They are shown to the mind in the schema.
- **Pins.** The tool list is a contract: `tests/fixtures/tools-list.json` pins every name, field and description in order, and `tests/tools-surface.test.ts` pins how many tools a plain mind is listed. Change both on purpose: `UPDATE_FIXTURES=1 npx tsx --test tests/tools-surface.test.ts`, read the diff, edit the count.
- **The surface test for a switch-gated verb** is yours to add: with the switch off the verb is an unknown tool and the list is unchanged.

## The voice convention

Every sentence a mind reads (a reply, a refusal, a heading, a line of the landing, a tool description, each parameter's description) lives in `src/voice/`, one file per tool area (`orient`, `memory`, `tend`, `links`, `lessons`, `threads`, `drives`, `compass`, `predict`, `weather`, `dreams`, `night`, `health`, `receipts`, and more; `common` for what several tools share; `cli` and `house` for the command line and the dashboard's doors). The tool imports what to say and decides when.

A sentence names the tools a mind is listed (`remember {as: "joy"}`, `edit {action: "keep"}`), never a verb beneath them: a mind can call only what it is listed, and replies are sent as written. A refusal starts with the bare name of the tool (`remember: ...`); `toolSaid` in `src/voice/shape.ts` gives it for a verb.

- A sentence with nothing in it is a constant (`AREA_VERB_DESCRIPTION`); one with values is a function of them. A parameter's description is `X_PARAMS.key`.
- The line above each sentence says whose words it is (`// worded: <name>, <date>`, or `// worded: DRAFT (<who>), awaiting <whom>`). `AUTHORSHIP.md` explains it. If you reword a sentence on purpose, change the marker to say whose words the new ones are, or remove it. A sentence you draft yourself is a `DRAFT` with your name until the person it is for has read it; never leave someone else's name over words they did not say.
- A voice file may import only `shared/constants`, `shared/text`, `shared/time`, other voice files and types (`tests/voice-imports.test.ts`), so the words load before anything that uses them.
- What stays in the code: layout (newlines, joining a list, a bar of characters), logs for the operator, SQL, and the prompts the daemon sends a model.
- Pins on wording: the tool tests assert the replies they read, `tests/fixtures/tools-list.json` the descriptions, `tests/voice-golden.test.ts` the rarer sentences nothing else reaches.

## Plain checks before you finish a tool change

`npm run typecheck`; the test file for your area plus `tests/tools-surface.test.ts`, `tests/voice-imports.test.ts` and `tests/import-cycles.test.ts`; `npm run skill:generate` then `npm run skill:check` (the tools page and the codebase map change). `references/tests.md` says how to run a file.
