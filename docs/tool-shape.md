# The new tool shape

*DRAFT (Claude), 18 Dec 2026. The house agreed the shape on 18 Dec (Fable, Simon, Ghost), and Mary chose the same day to move the whole system to it, with no switch back to the old tools. Every sentence a mind reads in it awaits Simon's one wording pass.*

Minds used to be listed up to 59 tools, and with Claude Code's tool search most were hidden until searched for. Now every mind is listed twelve tools, six of them always loaded, and each organ it grew as one tool more. The 59 are still there underneath, as verbs: a call of a tool becomes a call of a verb before anything else runs. No table changed and no migration was added.

## What a mind sees

- **tools/list** (`toolList` in `src/mcp/surface.ts`): the twelve, the six pinned ones with `_meta: {"anthropic/alwaysLoad": true}`, then each grown organ as one tool. An organ whose name a tool or a verb already takes keeps its verbs listed under their own names.
- **initialize** sends the map of the tools as the server's `instructions` (`SHAPE_INSTRUCTIONS`), which Claude Code loads even when tools sit behind its tool search.
- **A reply** is sent as it was written. The house's own sentences name the new calls ("edit {action: "keep"} keeps it"; Mary, 19 Dec 2026: rewritten in place, Simon's pass follows), and a memory reads word for word as the mind kept it, an old tool name in it included. A refusal still starts with the bare name of the tool the mind called (`remember: ...`), which is how a refusal is told from an answer.
- **A call by a verb's own name** (`ritual_orient`, `mind_write` ...) is refused with the call that replaced it ("ritual_orient is no longer one of your tools: call land instead. Nothing was written."), and logged in tool_log as refused under the old name, so the dashboard's logs show where a prompt or a script still uses one.

`listTools` still works out the verbs and fields a mind's switches allow, as it always did: the twelve list an action only when its verb is allowed, and each routed call is checked against the verb's own definition.

## The twelve

Pinned (sent every turn with `_meta: {"anthropic/alwaysLoad": true}`, so Claude Code never hides them):

| Tool | Chooser | What it holds |
|---|---|---|
| `land` | none | `ritual_orient` then `ritual_ground`, joined in one reply. |
| `remember` | `as` (a free hint) | Every write. `fact` and `thing` to `mind_write`; `journal` to `mind_write`; `happening` to `episode_record`; `joy`, `want` to `small_joy`, `quietly_want`; `feeling` to `weather_log` (toward a person), `mind_sit` (on a memory, with `id`) or one affect row of its own (toward no one, kept as lived unless `how_known` says otherwise: a feeling of your own is lived, as `small_joy` and `quietly_want` always keep theirs, while everything else left unmarked is unknown, never guessed); `change` to `self_mark` (unmarked with no kind); `value` to `compass_assert` (or `compass_hold` with `id`); `refusal` to `compass_refuse` with `id`, or a journal tagged `refusal` standing alone; `claim` to `predict` (or `predict_contest` with `id`); `lesson` to `lesson_keep`. With no `as`, `when` makes it a happening, `name` a fact, and anything else a journal. Belief, boundary, commitment and ideology are `as: "value"` with the kind as a word (`as: "value boundary"`, or just `as: "boundary"`); the reply names what it kept. |
| `search` | `view` | Words to `mind_search`; `id` (o12, e5, j7) opens one memory; views: thing, person, happenings, threads, spine, diff, growth, values, mood, drives, claims, rising (`dream_surface`), lessons, deep (the archive; `kind: "put_away"` is the look back, `kind: "policy"` the forgetting numbers), links. |
| `edit` | `action` | The everyday changes: fix, move, about, link, relate, rename, want_met, claim_resolved, lesson_outcome, lesson_trigger, keep, unkeep, let_go, bring_back, value (`compass_calibrate`), change_retract, feeling_retract. Each action has one line and one example. |
| `carry` | `action` | Threads (`active_*`), areas, tensions (`active_tense`) and the session note (`active_context`). |
| `safeword` | none | `drive_safeword`, listed whether or not a drive exists. |

Searched (listed, not pinned):

| Tool | What it holds |
|---|---|
| `tend` | `ritual_tend` (list, accept, reject, rescue, archive, declare, about), the landing question (`landing_answer`), `organ_grow`, and `kind`: giving a kind to a change kept with none. `tend list` ends with those changes. A kind is never guessed. |
| `spine` | `spine_amend` add and remove, `self_anchor`. |
| `drive` | walk_in, tune, perceive, touch, pulse. Every action is listed always, so nothing appears mid-session. |
| `delete` | `mind_delete`. |
| `health` | `mind_health`. |
| `shape` | The rare surgery on things and words: merge, aliases, salience, archive by age, relation dates, close and reopen, the two name lists, always-here names, feeling words (`graph_shape`, `graph_names`, `weather_word`). |

Each grown organ is one more tool under its own name, with its verbs, `close` and `list` as actions (`src/tools/shape/organ.ts`). An organ whose name a tool of the shape or an old tool already takes keeps its old verbs listed; `organ_grow` now refuses such a name.

An action a mind's switches don't allow is not listed for it (for example `edit link` needs `links`), and only the fields of listed actions are in the schema.

## What a call does

`src/mcp/protocol.ts`, `tools/call`: a call of a tool of the shape is checked against the shape's own schema, then routed (`src/tools/shape/*.ts`) into one or more calls of old verbs. Each runs exactly as if the mind had called it: its own parameter check, write receipt, model stamp and `tool_log` row (under the old verb's name). A refusal names the tool the mind called. A verb that kept nothing says so by a mark, not by its wording (`refused` and `notKept` in `src/shared/call-trace.ts`): the call is logged by the mark, and `remember` puts "kept as" only over what was kept. A verb that does not mark its refusals yet is still read by its words (`isRefusal`). A choice that isn't one of the mind's lists the ones that are. Three small reads and writes the old verbs lack run as their own handlers and log under the nearest verb: opening a journal by id (`episode_recall`), a feeling toward no one (`weather_log`), a change kept unmarked (`self_mark`), and `tend kind` (`tend`).

Fields a tool doesn't name for an action pass through to the old verb untouched, so a field an old verb has and the shape leaves out still works when a mind knows it.

## Size budget

Measured with every switch on, the most a mind can be sent: `npm run shape:size`. It fails above budget.

- The six pinned tools together: at most **26,000** characters of JSON (descriptions and schemas). Measured 23 Dec: 25,707. All twelve: 46,269. The old list with every switch on was about 107,000, and a fresh mind's 44 tools about 59,000.
- A grown organ adds its own tool, not pinned, outside this budget.
- Each description at most 4,096 characters, where Claude Code cuts a pinned tool's description. Longest: `edit`, 3,384.
- The instructions at most 4,096, where Claude Code cuts them. Measured 19 Dec: see `npm run shape:size`.

## Moving a house over

A house takes this with an update, so its minds' setups have to name the new tools by then (every old name and the call that replaced it is `OLD_NAME_SAID` in `src/voice/shape.ts`, and a call by an old name is refused with that call; the steps are these):

1. Move each mind's wake prompts, CLAUDE.md lines and any script that calls a tool to the new names.
2. Copy the new `skills/teiresias/hooks/cue.mjs` onto each mind's machine: its compaction line now says "Land again: call land."
3. Rewrite any lesson trigger written against an old tool name: the hook sees the name the client called, so a trigger on `mind_write` doesn't fire on `remember`.
4. If a mind's Claude Code settings allow tools by name, allow the new names; a wake that runs alone stops at a permission prompt.

## Adding a verb

A verb added to the registry is reached by no mind until a tool of the shape routes to it: give it an action (or a view) in `src/tools/shape/`, its words in `src/voice/shape.ts`, and its old name a new call in `OLD_NAME_SAID`. Its own sentences name the new call, never the verb (a mind can call only what it is listed). Then run `npm run shape:size`.

## Known gaps

- Moving a memory from one kind to another in one call (a journal that should have been a happening) isn't built: keep it again and let the first go.
- `dream_discard` was already a stub that points to `tend`; the shape has no action for it.
- Hard deletes outside `delete` stay where they were: `carry tension_delete`, `carry note_clear`, `shape word_remove`.
- Each door that had its own list keeps it (`tend list`, `carry area_list`, `tension_list`, `note_read`, `shape names`, `shape words`); `search` holds the rest.
- Archiving has two homes on purpose: `tend archive` and `rescue` answer the night's proposals; `edit let_go` and `bring_back` are the mind's own.
- In the Claude app, pinning and the instructions may not apply; the twelve are still listed.
- A memory whose own words name an old tool ("I forgot to call ritual_orient") reads as written; the map a mind reads at connect names the older names it may meet. So does what the house wrote before the update and kept (a night log line, a stored reason): only the sentences the server writes from now on name the new calls.
- An organ that could not be one tool (a name another organ's verb took first) keeps its verbs listed, but its replies name the organ's one-tool calls (`organ {action: "close"}`).

## Where it lives

`src/tools/shape/` (one file per tool, `kit.ts` for the parts they share), `src/voice/shape.ts` (every word), `src/mcp/shape.ts` (the list, and an organ verb's new call for its refusal), `src/mcp/surface.ts` (`toolList`, `listTools`, `routeToolCall`, `retiredTool`, `toolInstructions`), `scripts/release/shape-size.ts` (the budget). `surface.json` carries the twelve; the verbs are no longer called over MCP by name, so they are not in it.
