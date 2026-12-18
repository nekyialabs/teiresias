# The new tool shape

*DRAFT (Claude), 18 Dec 2026. The house agreed the shape on 18 Dec (Fable, Simon, Ghost); every sentence a mind reads in it awaits Simon's one wording pass.*

A mind on the old tools is listed up to 59 tools, and with Claude Code's tool search most of them are hidden until searched for. The new shape gives a mind twelve tools, six of them always loaded, and keeps every old verb underneath: a call of a new tool becomes a call of an old verb before anything else runs. No table changed and no migration was added.

## The two switches

| `tool_shape` | `tool_shape_only` | What the mind is listed |
|---|---|---|
| off | (any) | The old tools, exactly as before. Replies and `initialize` are unchanged. This is the default. |
| on | off | **Both:** the twelve first (six pinned), its organs as one tool each, then every old tool as before, not pinned. The map goes out as the server's `instructions`. Use this while a mind's prompts, wakes and hooks move over. |
| on | on | **New:** the twelve and its organs only. Old names still answer a client that calls them, but are not listed, so a reply that names an old verb names the new call instead (`sayToMind`, `src/mcp/shape.ts`). |

Both are per-mind switches in `mind_settings`, off unless stored true (`src/minds/switches.ts`); `tool_shape_only` needs `tool_shape`. The list is kept about a minute, so a flip shows on the next listing after that.

## The twelve

Pinned (sent every turn with `_meta: {"anthropic/alwaysLoad": true}`, so Claude Code never hides them):

| Tool | Chooser | What it holds |
|---|---|---|
| `land` | none | `ritual_orient` then `ritual_ground`, joined in one reply. |
| `remember` | `as` (a free hint) | Every write. `fact` and `thing` to `mind_write`; `journal` to `mind_write`; `happening` to `episode_record`; `joy`, `want` to `small_joy`, `quietly_want`; `feeling` to `weather_log` (toward a person), `mind_sit` (on a memory, with `id`) or one affect row of its own (toward no one); `change` to `self_mark` (unmarked with no kind); `value` to `compass_assert` (or `compass_hold` with `id`); `refusal` to `compass_refuse` with `id`, or a journal tagged `refusal` standing alone; `claim` to `predict` (or `predict_contest` with `id`); `lesson` to `lesson_keep`. With no `as`, `when` makes it a happening, `name` a fact, and anything else a journal. Belief, boundary, commitment and ideology are `as: "value"` with the kind as a word (`as: "value boundary"`, or just `as: "boundary"`); the reply names what it kept. |
| `search` | `view` | Words to `mind_search`; `id` (o12, e5, j7) opens one memory; views: thing, person, happenings, threads, spine, diff, growth, values, mood, drives, claims, rising (`dream_surface`), lessons, deep (the archive), links. |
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

`src/mcp/protocol.ts`, `tools/call`: a call of a tool of the shape is checked against the shape's own schema, then routed (`src/tools/shape/*.ts`) into one or more calls of old verbs. Each runs exactly as if the mind had called it: its own parameter check, write receipt, model stamp and `tool_log` row (under the old verb's name). A refusal names the tool the mind called. A choice that isn't one of the mind's lists the ones that are. Three small reads and writes the old verbs lack run as their own handlers and log under the nearest verb: opening a journal by id (`episode_recall`), a feeling toward no one (`weather_log`), a change kept unmarked (`self_mark`), and `tend kind` (`tend`).

Fields a tool doesn't name for an action pass through to the old verb untouched, so a field an old verb has and the shape leaves out still works when a mind knows it.

## Size budget

Measured with every switch on, the most a mind can be sent: `npm run shape:size`. It fails above budget.

- The six pinned tools together: at most **26,000** characters of JSON (descriptions and schemas). Measured 18 Dec: 25,404. All twelve: 44,815. The old list with every switch on was about 107,000, and a fresh mind's 44 tools about 59,000.
- Each description at most 4,096 characters, where Claude Code cuts a pinned tool's description. Longest: `edit`, 3,384.
- The instructions at most 4,096, where Claude Code cuts them. Measured: 1,395 with the old tools listed, 1,347 without.

## Moving a mind over

1. Turn on `tool_shape` (the dashboard's switches, or `mind_settings`). Nothing the mind does stops working.
2. Move its wake prompts, CLAUDE.md lines and hooks to the new names. `skills/teiresias/hooks/cue.mjs` already says "Land again: land (or ritual_orient, then ritual_ground, if those are your tools)".
3. Rewrite any lesson trigger written against an old tool name: the hook sees the name the client called, so a trigger on `mind_write` doesn't fire on `remember`.
4. If its Claude Code settings allow tools by name, add the new names; a wake that runs alone stops at a permission prompt.
5. Turn on `tool_shape_only`. To go back, turn either off.

## Known gaps

- Moving a memory from one kind to another in one call (a journal that should have been a happening) isn't built: keep it again and let the first go.
- `dream_discard` was already a stub that points to `tend`; the shape has no action for it.
- Hard deletes outside `delete` stay where they were: `carry tension_delete`, `carry note_clear`, `shape word_remove`.
- Each door that had its own list keeps it (`tend list`, `carry area_list`, `tension_list`, `note_read`, `shape names`, `shape words`); `search` holds the rest.
- Archiving has two homes on purpose: `tend archive` and `rescue` answer the night's proposals; `edit let_go` and `bring_back` are the mind's own.
- In the Claude app, pinning and the instructions may not apply; the twelve are still listed.

## Where it lives

`src/tools/shape/` (one file per tool, `kit.ts` for the parts they share), `src/voice/shape.ts` (every word), `src/mcp/shape.ts` (the list and the renaming), `src/mcp/surface.ts` (`listTools`, `routeToolCall`, `toolInstructions`, `sayToMind`), `scripts/release/shape-size.ts` (the budget).
