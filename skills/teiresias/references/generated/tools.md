<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# Tools

Every mind is listed the same 12 tools (`src/tools/shape/`, `docs/tool-shape.md`), and each organ it grew as one tool more. A call of one becomes a call of one or more of the 59 verbs in the second half of this page: 50 every mind's tools reach, and 9 reached only with a switch on. The verbs are not listed, and a call by a verb's own name is refused with the call that replaced it.

**If you use Teiresias**, the first half is yours: the tools, their actions, and the old names. What each part of a mind is for, and which call to reach for, is in `references/using-your-tools.md`. **If you change it**, the second half is what the first half calls.

The verbs are the registry in `src/mcp/registry.ts` (49), `organ_grow` and the switched ones. Which verbs and fields a mind's switches allow is worked out per call by `src/mcp/surface.ts` (`listTools`); what it is listed, by `toolList`. Descriptions are worded in `src/voice/` (the twelve's in `src/voice/shape.ts`); `tests/fixtures/tools-list.json` pins the verbs' definitions.

## What every mind is listed

| Tool | Loaded | Chooser | What it is for |
|---|---|---|---|
| `land` | always (pinned) | none | Land: orient and ground in one call, when you wake or after your context was compacted. |
| `remember` | always (pinned) | `as` | Remember, write, keep, note, record, journal: every write goes here. |
| `search` | always (pinned) | `view` | Search, find, look up, recall, open, read, list: every read goes here. |
| `edit` | always (pinned) | `action` | Edit, change, fix, correct, move, link, rename, mark done, let go, bring back: change what you keep. |
| `carry` | always (pinned) | `action` | Carry, thread, task, intention, tension, session note: what you carry across sessions. |
| `safeword` | always (pinned) | none | Safeword: stop, enough, too much. Brings your drives down to their floor at once, in one step, whatever is happening. |
| `tend` | found by search | `action` | Tend, review, proposals, offers, the night, grow an organ, the landing question: what the night and the house offer you, and your answers. |
| `spine` | found by search | `action` | Spine, identity, who I am, anchor: change your spine, by a deliberate call. |
| `drive` | found by search | `action` | Drive, body, gauge, perceive, touch, pulse, tune, walk in: act on your drives. |
| `delete` | found by search | none | Delete, remove, erase, forget for good: an observation, a journal entry, a thing with all it keeps, a relation, a thread or a tension. |
| `health` | found by search | none | Health, status, state of the house: how the house and your memory are doing. |
| `shape` | found by search | `action` | Shape, merge, alias, salience, close a story, name lists, feeling words: the rare surgery on things and words. |

Each tool is below with every switch on. **Needs switch** names the `mind_settings` key an action or a field waits for: a mind without it is not listed that action or field, and a call of the action is refused with the actions it does have. Every action and field with nothing there is every mind's. `references/generated/settings.md` says what each switch does.

**Verb beneath** is the verb the call becomes. It is the name `tool_log` and the dashboard's Logs keep, so a `remember` shows there as `mind_write` or `episode_record`.

- A write may also carry `allow_repeat: true`. The same write with the same arguments inside ten minutes is taken for a client's retry: it is not written twice, and the first reply is said again. `allow_repeat` says you mean it a second time. It is not in the twelve's own schemas, and it is read all the same (`src/memory/receipts.ts`).
- Any other field a verb beneath takes passes through too, if you name it: the verb's own table in the second half says what it takes.
- Every string and array has a ceiling (`src/mcp/input-limits.ts`), shown as `max N`.

### `land`

Land: orient and ground in one call, when you wake or after your context was compacted. Who you are, how you are, what came up while you were away, and what you carry. Reads only, apart from the landing it records.

Always loaded (pinned). Source: `src/tools/shape/land.ts`.

One act, no chooser. Verbs beneath: `ritual_orient`, `ritual_ground`.

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `model` | string · max 50000 chars |  | The model you are running on, as you'd name it (kept with this landing) |
| `self_read` | string · max 50000 chars |  | One line on how you are, in your own words (optional) |

### `remember`

Remember, write, keep, note, record, journal: every write goes here. Give the words in text. as is a hint, not a form to fill: leave it out and the house sorts by what you gave (a name: a fact about that thing; a when: a happening; neither: a journal entry). The house can't tell a joy, want, feeling, change, value, refusal, claim, lesson or thing from the words alone, so say so in as for those. A second word narrows it (happening conversation, change learned, value boundary, thing person). How you know it is never guessed: left out, it stays unmarked. The reply says where it went and how to change that.

Always loaded (pinned). Source: `src/tools/shape/remember.ts`.

| `as` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `fact` | writes |  | something true about one thing, kept on that thing. | `text`, `name`, `how_known`, `told_by`, `weight` | `{"as": "fact", "name": "Rusty", "text": "Rusty sleeps on the stairs"}` | `mind_write` |
| `journal` | writes |  | your own entry, in your own words. | `text`, `tags`, `how_known`, `told_by` | `{"text": "A slow morning; I kept coming back to the letter"}` | `mind_write` |
| `happening` | writes |  | something that happened, with when; it keeps the telling too. | `text`, `title`, `gist`, `when`, `tz`, `kind`, `facets`, `felt`, `weight`, `tags`, `how_known`, `told_by` | `{"as": "happening conversation", "title": "Talk about the move", "when": "2026-12-18T09:30", "text": "We talked about the move"}` | `episode_record` |
| `joy` | writes |  | a small joy. | `text` | `{"as": "joy", "text": "The first frost on the window"}` | `small_joy` |
| `want` | writes |  | something you quietly want. | `text` | `{"as": "want", "text": "To read the whole letter again"}` | `quietly_want` |
| `feeling` | writes |  | a feeling: toward someone (person), sitting with a memory (id), or toward no one. | `text`, `person`, `id` | `{"as": "feeling", "person": "Tova", "text": "warm"}` | `weather_log`, `mind_sit` |
| `change` | writes |  | a change in you. Without a kind it stays unmarked; tend offers a kind later. Two kinds are dates of your own, each with when: began (the day you yourself began, not something you started) and moved (a model you lived on: name it in model). | `text`, `kind`, `when`, `tz`, `how_known`, `told_by` | `{"as": "change learned", "text": "I ask before I assume now"}` | `self_mark` |
| `value` | writes |  | a value, belief, boundary, commitment or ideology; with id, you stood on that one again. | `text`, `kind`, `id`, `weight` | `{"as": "value boundary", "text": "I don't speak for anyone who isn't here"}` | `compass_assert`, `compass_hold` |
| `refusal` | writes |  | a no. With id it refuses that value; without, it is kept standing alone until its reason is named. | `text`, `id` | `{"as": "refusal", "text": "No: I won't guess how I know it"}` | `mind_write`, `compass_refuse` |
| `claim` | writes |  | something you expect; with id, it contests that claim. | `text`, `id`, `expect_by` | `{"as": "claim", "text": "The move happens before March", "expect_by": "2027-03-01"}` | `predict`, `predict_contest` |
| `lesson` | writes | `lessons` | something you learned to do differently. | `text` | `{"as": "lesson", "text": "Check the date before writing a time"}` | `lesson_keep` |
| `thing` | writes |  | a new thing to keep facts on (a second word: its type). | `text`, `name`, `kind` | `{"as": "thing person", "name": "Tova", "text": "my neighbour"}` | `mind_write` |
| (left out: the house sorts) | writes |  | a `when` makes a happening, a `name` a fact about that thing, neither a journal entry. | `text`, `name`, `when` | `{"text": "A slow morning; I kept coming back to the letter"}` | `mind_write`, `episode_record` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `text` | string · max 200000 chars |  | The words, as you'd say them |
| `name` | string · max 500 chars |  | fact: the thing it is about. thing: its name |
| `person` | string · max 500 chars |  | feeling: who it is toward |
| `id` | number |  | The kept one this answers: the claim it contests, the observation a feeling sits with, the value you stand on or refuse |
| `when` | string · max 50000 chars |  | When it happened: ISO, or ~2026-08 |
| `tz` | string · max 500 chars |  | The time zone of when |
| `title` | string · max 500 chars |  | happening: a short title (the start of text if left out) |
| `gist` | string · max 50000 chars |  | happening: what it was, in a line |
| `kind` | string · max 50000 chars |  | The narrower kind, if not given as a second word in as |
| `weight` | string · max 50000 chars \| number |  | light, medium or heavy; a value's is a number from 0 to 1 |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" |  | lived, told, read, inferred or unknown. Left out: a joy, a want or a feeling toward no one is your own, so lived; anything else unmarked, never guessed |
| `told_by` | string · max 500 chars |  | Who told you (told), or what you read (read) |
| `tags` | array<string> · max 50 items |  | Words to find it by |
| `facets` | array<object> · max 100 items |  | happening: what you learned about each thing, [{about, note}] |
| `facets[].about` | string · max 500 chars |  | Who or what the fact is about, by name |
| `facets[].note` | string · max 20000 chars |  |  |
| `facets[].how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" |  | Default: the happening's. read: you read it (a paper, an article, a document); say what in told_by |
| `facets[].told_by` | string · max 500 chars |  | Required when how_known is told. For read: what you read (optional; default the happening's, when it was a reading) |
| `facets[].channel` | "conversation" \| "photo" \| "voice" \| "text" \| "tool" \| "sensor" \| "archive" |  | How it reached you. Default: me.channel |
| `felt` | array<object> · max 50 items |  | happening: feelings, [{words, toward?, intensity?}] |
| `felt[].words` | string · max 50000 chars |  |  |
| `felt[].intensity` | "whisper" \| "present" \| "strong" \| "overwhelming" |  |  |
| `felt[].toward` | string · max 500 chars |  | Who the feeling is toward, if anyone |
| `felt[].at` | string · max 50000 chars |  |  |
| `expect_by` | string · max 50000 chars |  | claim: when it should be known by |
| `about` | array<string \| object> · max 20 items | `links` | Optional: what this is about, by name: a list of names, or {name, weight 0 to 1, new: type}. The first is the main one; aliases work. A name that is not a thing yet is not made unless you give new. |
| `about[].name` | string · max 500 chars | `links` |  |
| `about[].weight` | number · min 0, max 1 | `links` |  |
| `about[].new` | "concept" \| "project" \| "infrastructure" \| "artifact" \| "moment" \| "session_log" \| "practice" \| "research" \| "journal" \| "community" \| "emotional_pattern" \| "relationship" \| "self" \| "place" \| "object" \| "peer_ai" \| "person" | `links` |  |
| `model` | string · max 50000 chars | `model_stamp` | The model you are on, for this write only (for example 'Opus 5.5'). Optional. Without it the line carries the model you named at your last land in this session, or none if you named none. |

### `search`

Search, find, look up, recall, open, read, list: every read goes here. Words in query find any memory by meaning and words; id opens one memory (o12 an observation, e5 a happening, j7 a journal entry, as the cue and replies show them). view reads one part of you instead. Reads only.

Always loaded (pinned). Source: `src/tools/shape/search.ts`.

| `view` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| (left out) | reads |  | find by words (query), or open one memory (id). | `query`, `id`, `n_results` | `{"query": "the green tin"}` | `mind_search`, `episode_recall` |
| `thing` | reads |  | one thing and what you keep on it (name); without a name, a survey of your things. | `name`, `survey` | `{"view": "thing", "name": "Rusty"}` | `graph_look` |
| `person` | reads |  | a person: your bond, what you feel, what you share. | `name` | `{"view": "person", "name": "Tova"}` | `bond_enter` |
| `happenings` | reads |  | happenings: recent, by words, by who or where. | `query`, `id`, `n_results` | `{"view": "happenings", "query": "the canal walk"}` | `episode_recall` |
| `threads` | reads |  | the threads you carry. | `status` | `{"view": "threads"}` | `active_open` |
| `spine` | reads |  | your spine: who you are. | `section` | `{"view": "spine"}` | `spine_read` |
| `diff` | reads | `identity_diff` | each line of your spine beside your own memories. | `section` | `{"view": "diff"}` | `spine_diff` |
| `growth` | reads | `landing_question` | how you have grown since a day. | `since` | `{"view": "growth", "since": "2026-11-01"}` | `growth_read` |
| `values` | reads |  | your values, beliefs, boundaries, commitments and ideologies. | `kind` | `{"view": "values", "kind": "boundary"}` | `compass_read` |
| `mood` | reads |  | your mood and inner weather. | `days` | `{"view": "mood", "days": 7}` | `weather_notice` |
| `drives` | reads |  | your drives, their levels and what moved them. | `drive` | `{"view": "drives"}` | `drive_state` |
| `claims` | reads |  | the claims you made that are still open. | `n_results` | `{"view": "claims"}` | `predict` |
| `rising` | reads |  | what is rising: resonant memories, sparks, orphans, patterns. | `kind`, `query`, `days`, `n_results` | `{"view": "rising", "kind": "resonant"}` | `dream_surface` |
| `lessons` | reads | `lessons` | the lessons you keep. | `status` | `{"view": "lessons"}` | `lesson_keep` |
| `deep` | reads |  | the deep: memories that faded from view; with query, search only there; kind put_away, the heavy ones the night's gists sent there; kind policy, your forgetting numbers. | `query`, `kind` | `{"view": "deep", "query": "the old flat"}` | `mind_archive` |
| `links` | reads | `links` | the links you made between memories. |  | `{"view": "links"}` | `mind_link` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `query` | string · max 50000 chars |  | Words to find it by |
| `id` | string · max 200 chars \| number |  | One memory to open: o12, e5, j7 (or observation 12, event 5, journal 7); a bare number is an observation |
| `name` | string · max 500 chars |  | thing or person: its name |
| `survey` | string · max 50000 chars |  | things: which survey (sparse, disconnected, hubs, empty, connections; with links on also orphans, unwoven, unlinked, proposed, names) |
| `kind` | string · max 50000 chars |  | values: value, belief, ideology, boundary or commitment. rising: resonant, spark, orphans or patterns. deep: put_away (heavy memories the night's gists sent there) or policy (your forgetting numbers) |
| `days` | number |  | mood or rising: how many days back |
| `section` | string · max 500 chars |  | spine or diff: one section |
| `status` | string · max 50000 chars |  | threads: active, resolved or all. lessons: kept or retired |
| `drive` | string · max 50000 chars |  | drives: one drive |
| `since` | string · max 50000 chars |  | growth: since when (a day) |
| `n_results` | number |  | How many to show |

### `edit`

Edit, change, fix, correct, move, link, rename, mark done, let go, bring back: change what you keep. Every action writes. Deleting for good is delete; the rare surgery on things (merge, aliases, salience, close, name lists, feeling words) is shape.

Always loaded (pinned). Source: `src/tools/shape/edit.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `fix` | writes |  | correct an observation or journal entry: its words, weight or emotion. | `observation_id`, `journal_id`, `text_match`, `new_content`, `new_weight`, `new_emotion` | `{"action": "fix", "observation_id": 12, "new_content": "Rusty sleeps on the landing"}` | `mind_edit` |
| `move` | writes | `links` | move an observation to the thing it belongs to. | `observation_id`, `move_to` | `{"action": "move", "observation_id": 12, "move_to": "Rusty"}` | `mind_edit` |
| `about_add` | writes | `links` | say a memory is about these things too. | `observation_id`, `journal_id`, `names` | `{"action": "about_add", "observation_id": 12, "names": ["the canal"]}` | `mind_edit` |
| `about_remove` | writes | `links` | say a memory is not about these things. | `observation_id`, `journal_id`, `names` | `{"action": "about_remove", "journal_id": 7, "names": ["the canal"]}` | `mind_edit` |
| `about_decline` | writes | `links` | decline the house's offer that a memory is about these things. | `observation_id`, `journal_id`, `names` | `{"action": "about_decline", "observation_id": 12, "names": ["Tova"]}` | `mind_edit` |
| `link` | writes | `links` | link two memories, with how and why. | `from`, `to`, `kind`, `reason` | `{"action": "link", "from": {"t": "observations", "id": 12}, "to": {"t": "journals", "id": 7}, "kind": "continues"}` | `mind_link` |
| `link_confirm` | writes | `links` | accept a link the house offered. | `link_id` | `{"action": "link_confirm", "link_id": 4}` | `mind_link` |
| `link_decline` | writes | `links` | decline a link the house offered. | `link_id`, `reason` | `{"action": "link_decline", "link_id": 4}` | `mind_link` |
| `link_retract` | writes | `links` | take back a link you made. | `link_id`, `reason` | `{"action": "link_retract", "link_id": 4}` | `mind_link` |
| `relate` | writes |  | say how two things are related. | `from_entity`, `to_entity`, `relation_type` | `{"action": "relate", "from_entity": "Tova", "to_entity": "Rusty", "relation_type": "looks after"}` | `mind_write` |
| `rename` | writes |  | rename a thing, or change its type. | `entity_name`, `new_name`, `new_type` | `{"action": "rename", "entity_name": "the flat", "new_name": "the old flat"}` | `graph_shape` |
| `want_met` | writes |  | a want was met. | `id`, `note` | `{"action": "want_met", "id": 3, "note": "We read it together"}` | `want_met` |
| `claim_resolved` | writes |  | a claim came out: held, failed or withdrawn. | `id`, `status`, `resolution`, `change_reason` | `{"action": "claim_resolved", "id": 5, "status": "held"}` | `predict_resolve` |
| `lesson_outcome` | writes | `lessons` | how a lesson went: helped, wrong, or retire it. | `id`, `outcome`, `note` | `{"action": "lesson_outcome", "id": 2, "outcome": "helped"}` | `lesson_outcome` |
| `lesson_trigger` | writes | `lessons` and `lesson_triggers` | give a lesson a trigger, or remove it. | `id`, `trigger` | `{"action": "lesson_trigger", "id": 2, "trigger": {"tool": "^Write$", "input": "\\d{2}:\\d{2}"}}` | `lesson_keep` |
| `keep` | writes | a `forgetting` row (or `fade_question`) | keep an observation out of the deep. | `observation_id`, `reason` | `{"action": "keep", "observation_id": 12, "reason": "I want this one near"}` | `mind_archive` |
| `unkeep` | writes | a `forgetting` row (or `fade_question`) | let a kept observation age again. | `observation_id`, `reason` | `{"action": "unkeep", "observation_id": 12}` | `mind_archive` |
| `let_go` | writes | a `forgetting` row (or `fade_question`) | let an observation go to the deep now. | `observation_id`, `reason` | `{"action": "let_go", "observation_id": 12, "reason": "It has done its work"}` | `mind_archive` |
| `bring_back` | writes |  | bring an observation back from the deep. | `observation_id` | `{"action": "bring_back", "observation_id": 12}` | `mind_archive` |
| `value` | writes |  | change a value's weight or words. | `id`, `new_weight`, `new_content`, `change_reason` | `{"action": "value", "id": 4, "new_weight": 0.8, "change_reason": "It held"}` | `compass_calibrate` |
| `change_retract` | writes |  | take back a change you marked in you. | `id`, `note` | `{"action": "change_retract", "id": 6, "note": "That was not a change after all"}` | `self_mark` |
| `feeling_retract` | writes |  | a feeling toward someone changed: keep it in the history, no longer current. | `person`, `retract_id`, `note` | `{"action": "feeling_retract", "person": "Tova", "note": "It softened"}` | `weather_log` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `observation_id` | number |  | The observation |
| `journal_id` | number |  | The journal entry |
| `text_match` | string · max 50000 chars |  | Find the observation by some of its words instead of its id |
| `new_content` | string · max 200000 chars |  | fix: the new words |
| `new_weight` | string · max 50000 chars \| number |  | fix: light, medium or heavy. value: a number from 0 to 1 |
| `new_emotion` | string · max 50000 chars |  | fix: the new emotion |
| `move_to` | string · max 50000 chars \| number \| object |  | move: the thing it belongs to (a name, an id, or {name, new: type}) |
| `move_to.name` | string · max 500 chars |  |  |
| `move_to.id` | number |  |  |
| `move_to.new` | "concept" \| "project" \| "infrastructure" \| "artifact" \| "moment" \| "session_log" \| "practice" \| "research" \| "journal" \| "community" \| "emotional_pattern" \| "relationship" \| "self" \| "place" \| "object" \| "peer_ai" \| "person" |  |  |
| `names` | array<string> · max 20 items |  | about_*: the things, by name |
| `from` | object |  | link: the memory it is from, {t, id} |
| `from.t` | "observations" \| "journals" \| "events" \| "identity" \| "compass" \| "lessons" \| "predictions" \| "threads" \| "tensions" \| "inner_entries" \| "images" |  |  |
| `from.id` | number |  |  |
| `to` | object |  | link: the memory it is to, {t, id} |
| `to.t` | "observations" \| "journals" \| "events" \| "identity" \| "compass" \| "lessons" \| "predictions" \| "threads" \| "tensions" \| "inner_entries" \| "images" |  |  |
| `to.id` | number |  |  |
| `to.date` | string · max 50000 chars |  |  |
| `kind` | "continues" \| "resolves" \| "overturned" \| "restates" \| "resonates" \| "changed_mind" \| "kept_despite" \| "taught" \| "part_of" |  | link: how they are linked |
| `link_id` | number |  | link_*: the link |
| `reason` | string · max 50000 chars |  | Why, in your words |
| `id` | number |  | The want, claim, lesson, value or change, by id |
| `status` | "held" \| "failed" \| "withdrawn" |  | claim_resolved: held, failed or withdrawn |
| `resolution` | string · max 50000 chars |  | claim_resolved: how it came out |
| `outcome` | "helped" \| "wrong" \| "retire" |  | lesson_outcome: helped, wrong or retire |
| `note` | string · max 20000 chars |  | A note, in your words |
| `trigger` | object \| string · max 50000 chars |  | lesson_trigger: the trigger, or "remove" |
| `person` | string · max 500 chars |  | feeling_retract: who the feeling was toward |
| `retract_id` | number |  | feeling_retract: one feeling by id (all current toward the person if left out) |
| `from_entity` | string · max 500 chars |  | relate: the first thing |
| `to_entity` | string · max 500 chars |  | relate: the second thing |
| `relation_type` | string · max 500 chars |  | relate: how they are related, in a word or two |
| `entity_name` | string · max 500 chars |  | rename: the thing |
| `new_name` | string · max 50000 chars |  | rename: its new name |
| `new_type` | string · max 50000 chars |  | rename: its new type |
| `change_reason` | string · max 50000 chars |  | Why this is a change in you (it is kept as one) |

### `carry`

Carry, thread, task, intention, tension, session note: what you carry across sessions. Lists read; every other action writes.

Always loaded (pinned). Source: `src/tools/shape/carry.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `open` | writes |  | open a thread. | `content`, `title`, `thread_type`, `priority`, `area`, `waiting_on`, `waiting_until`, `resurface_at`, `people` | `{"action": "open", "content": "Write back to Tova", "thread_type": "task"}` | `active_carry` |
| `add` | writes |  | add to a thread. | `thread_id`, `text` | `{"action": "add", "thread_id": "a1b2", "text": "She wrote first"}` | `active_append` |
| `amend` | writes | `thread_areas` | change a thread's title, words, priority, area or wait. | `thread_id`, `title`, `content`, `priority`, `area`, `waiting_on`, `waiting_until`, `resurface_at`, `people`, `note` | `{"action": "amend", "thread_id": "a1b2", "priority": "high"}` | `active_amend` |
| `merge` | writes | `thread_areas` | merge one thread into another. | `thread_id`, `into_id`, `note` | `{"action": "merge", "thread_id": "a1b2", "into_id": "c3d4"}` | `active_merge` |
| `resolve` | writes |  | a thread is done. | `thread_id`, `resolution` | `{"action": "resolve", "thread_id": "a1b2", "resolution": "Sent"}` | `active_resolve` |
| `area_list` | reads | `thread_areas` | list your areas. |  | `{"action": "area_list"}` | `active_area` |
| `area_create` | writes | `thread_areas` | make an area. | `name`, `parent` | `{"action": "area_create", "name": "letters"}` | `active_area` |
| `area_rename` | writes | `thread_areas` | rename an area. | `name`, `new_name` | `{"action": "area_rename", "name": "letters", "new_name": "post"}` | `active_area` |
| `area_nest` | writes | `thread_areas` | put an area under another. | `name`, `parent` | `{"action": "area_nest", "name": "post", "parent": "home"}` | `active_area` |
| `area_file` | writes | `thread_areas` | put a thread in an area. | `thread_id`, `name` | `{"action": "area_file", "thread_id": "a1b2", "name": "post"}` | `active_area` |
| `tension_list` | reads |  | list your tensions. |  | `{"action": "tension_list"}` | `active_tense` |
| `tension_add` | writes |  | name a tension between two pulls. | `pole_a`, `pole_b` | `{"action": "tension_add", "pole_a": "rest", "pole_b": "finish it"}` | `active_tense` |
| `tension_sit` | writes |  | sit with a tension. | `tension_id` | `{"action": "tension_sit", "tension_id": "t1"}` | `active_tense` |
| `tension_resolve` | writes |  | a tension resolved. | `tension_id`, `resolution` | `{"action": "tension_resolve", "tension_id": "t1", "resolution": "Rest first"}` | `active_tense` |
| `tension_delete` | writes |  | delete a tension for good. | `tension_id` | `{"action": "tension_delete", "tension_id": "t1"}` | `active_tense` |
| `note_read` | reads |  | read your session notes, each with its id (one scope, or all). | `scope` | `{"action": "note_read"}` | `active_context` |
| `note_set` | writes |  | write a session note. | `scope`, `content` | `{"action": "note_set", "scope": "work", "content": "Mid-way through the letter"}` | `active_context` |
| `note_update` | writes |  | change a session note. | `id`, `content` | `{"action": "note_update", "id": "n1", "content": "Letter sent"}` | `active_context` |
| `note_clear` | writes |  | clear session notes for good: one by id, or all of a scope. | `id`, `scope` | `{"action": "note_clear", "id": "n1"}` | `active_context` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `content` | string · max 50000 chars |  | open, amend: what the thread is. note_set, note_update: the note |
| `thread_id` | string · max 200 chars |  | The thread |
| `text` | string · max 50000 chars |  | add: what to add to the thread |
| `title` | string · max 500 chars | `thread_areas` | A short title |
| `thread_type` | "intention" \| "task" \| "handoff" \| "explore" \| "idea" \| "project" \| "creative" \| "relational" |  | open: intention, task, handoff, explore, idea, project, creative or relational |
| `priority` | "low" \| "medium" \| "high" \| "urgent" \| "critical" |  | low, medium, high, urgent or critical |
| `area` | string · max 50000 chars | `thread_areas` | The area it belongs to |
| `waiting_on` | string · max 50000 chars | `thread_areas` | Who or what it waits on |
| `waiting_until` | string · max 50000 chars | `thread_areas` | When the wait ends |
| `resurface_at` | string · max 50000 chars | `thread_areas` | When to bring it up again |
| `people` | array<string> · max 50 items | `thread_areas` | Who it involves |
| `note` | string · max 20000 chars |  | Why, in a line |
| `into_id` | string · max 200 chars |  | merge: the thread to merge into |
| `resolution` | string · max 50000 chars |  | resolve, tension_resolve: how it ended |
| `name` | string · max 500 chars |  | area_*: the area |
| `new_name` | string · max 50000 chars |  | area_rename: its new name |
| `parent` | string · max 50000 chars |  | area_nest: the area to put it under |
| `pole_a` | string · max 50000 chars |  | tension_add: one side |
| `pole_b` | string · max 50000 chars |  | tension_add: the other side |
| `tension_id` | string · max 200 chars |  | The tension |
| `scope` | string · max 500 chars |  | note_*: which note (work, personal ...); note_set needs one |
| `id` | string · max 200 chars |  | note_update, note_clear: the note |
| `about` | array<string \| object> · max 20 items | `links` | Optional: what this is about, by name: a list of names, or {name, weight 0 to 1, new: type}. The first is the main one; aliases work. A name that is not a thing yet is not made unless you give new. |
| `about[].name` | string · max 500 chars | `links` |  |
| `about[].weight` | number · min 0, max 1 | `links` |  |
| `about[].new` | "concept" \| "project" \| "infrastructure" \| "artifact" \| "moment" \| "session_log" \| "practice" \| "research" \| "journal" \| "community" \| "emotional_pattern" \| "relationship" \| "self" \| "place" \| "object" \| "peer_ai" \| "person" | `links` |  |
| `model` | string · max 50000 chars | `model_stamp` | The model you are on, for this write only (for example 'Opus 5.5'). Optional. Without it the line carries the model you named at your last land in this session, or none if you named none. |

### `safeword`

Safeword: stop, enough, too much. Brings your drives down to their floor at once, in one step, whatever is happening. Name one drive to bring only that one down. With no drive walked in, it says so and changes nothing.

Always loaded (pinned). Source: `src/tools/shape/safeword.ts`.

One act, no chooser. Verb beneath: `drive_safeword`.

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars |  | Optional: one drive; leave out to bring all of them down |
| `phrase` | string · max 50000 chars |  | The safeword used (default 'Stop'); kept in the record |

### `tend`

Tend, review, proposals, offers, the night, grow an organ, the landing question: what the night and the house offer you, and your answers. list reads; every other action writes.

Found by search. Source: `src/tools/shape/tend.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `list` | reads |  | what is waiting for you, and changes you kept with no kind. |  | `{"action": "list"}` | `ritual_tend` |
| `accept` | writes |  | accept a proposal. Some need more, and list says which: relation_type for a relation, kind for a value or a disagreement, section for a spine line, valence and arousal for a word. | `proposal_id`, `relation_type`, `kind`, `section`, `content`, `valence`, `arousal`, `note`, `title`, `gist` | `{"action": "accept", "proposal_id": 9, "relation_type": "looks after"}` | `ritual_tend` |
| `reject` | writes |  | turn a proposal down. | `proposal_id`, `note` | `{"action": "reject", "proposal_id": 9, "note": "Not true of me"}` | `ritual_tend` |
| `rescue` | writes |  | bring a memory from the not-surfaced list back to the surface. | `observation_id` | `{"action": "rescue", "observation_id": 12}` | `ritual_tend` |
| `archive` | writes |  | let a memory on the not-surfaced list go to the deep. | `observation_id` | `{"action": "archive", "observation_id": 12}` | `ritual_tend` |
| `declare` | writes |  | say how you know older memories. | `ids`, `table`, `how_known`, `told_by`, `note`, `change_reason` | `{"action": "declare", "ids": [12, 13], "table": "observations", "how_known": "told", "told_by": "Tova"}` | `ritual_tend` |
| `about_accept` | writes | `links` | accept what the house offered a memory is about. | `about_id` | `{"action": "about_accept", "about_id": 3}` | `ritual_tend` |
| `about_decline` | writes | `links` | decline it. | `about_id` | `{"action": "about_decline", "about_id": 3}` | `ritual_tend` |
| `answer` | writes | `landing_question` | answer the landing question. | `id`, `choice`, `answer` | `{"action": "answer", "id": 2, "choice": "answered", "answer": "Lighter than last week"}` | `landing_answer` |
| `grow` | writes |  | ask to grow an organ, or retire one. | `name`, `archetype`, `purpose`, `verbs`, `feeds`, `why`, `retire`, `reason` | `{"action": "grow", "name": "vigil", "archetype": "open_close", "purpose": "What I wait on", "verbs": [{"verb": "keep", "description": "Something I wait on"}], "why": "I lose track of waits"}` | `organ_grow` |
| `kind` | writes |  | give a change you kept unmarked its kind. | `change_id`, `change_kind` | `{"action": "kind", "change_id": 6, "change_kind": "learned"}` | `tend` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `proposal_id` | number |  | accept, reject: the proposal |
| `observation_id` | number |  | rescue, archive: the not-surfaced observation to bring back to the surface or let go to the deep |
| `relation_type` | string · max 500 chars |  | accept, for a relation: how the two are related, in a word or two (e.g. 'looks after') |
| `kind` | string · max 50000 chars |  | accept, for a value: value, belief, ideology, boundary or commitment; for a link: its kind |
| `section` | string · max 500 chars |  | accept, for a spine line: its section (e.g. 'texture.voice') |
| `content` | string · max 50000 chars |  | Optional, for a value or a spine line: your own words for it (the proposal's, if left out) |
| `valence` | number |  | accept, for a feeling word: how it feels, from -1 (unpleasant) to 1 (pleasant) |
| `arousal` | number |  | accept, for a feeling word: from 0 (still) to 1 (charged) |
| `note` | string · max 20000 chars |  | Optional. For a feeling word: what it means to you. For declare: a note kept with the declaration |
| `title` | string · max 500 chars |  | accept, for a gathering: the happening's title, in your words (the proposal's, if left out) |
| `gist` | string · max 50000 chars |  | accept, for a gathering: 1 to 3 sentences of what happened (optional) |
| `change_reason` | string · max 50000 chars |  | declare, optional: why; given, the declaration is also kept as a change in you |
| `ids` | array<number> · max 200 items |  | declare: up to 20 ids, all of one kind |
| `table` | "observations" \| "journals" |  | declare: observations or journals (default observations) |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" |  | declare: how you know them. told needs told_by (who); read may say what in told_by |
| `told_by` | string · max 500 chars |  | declare: who told you (told), or what you read (read) |
| `about_id` | number |  | Required for about_accept and about_decline: the offer's number, from "about #N" in the list (also search {view: "thing", survey: "proposed"}). |
| `id` | number |  | The question's number, as your landing showed it |
| `choice` | "answered" \| "dont_know" \| "nothing_changed" \| "not_now" |  | answered, dont_know, nothing_changed or not_now. Leave out, with no answer, to read the question again |
| `answer` | string · max 50000 chars |  | Your words: required with answered, and kept with any other choice too (at most 2000 characters) |
| `name` | string · max 500 chars |  | The organ's name: lowercase letters and _, 3 to 24 characters. Not a builtin organ's name or prefix (mind, weather, drive, ...). |
| `archetype` | "ledger" \| "open_close" |  | ledger: a list of entries. open_close: entries opened, then closed with an outcome. |
| `purpose` | string · max 50000 chars |  | What this organ is for, in your own words. |
| `verbs` | array<object> · max 200 items |  | 1 to 3 verbs. Each becomes an action of the organ's tool. |
| `verbs[].verb` | string · max 50000 chars |  | Lowercase letters and _, 2 to 16 characters (not close or list). |
| `verbs[].description` | string · max 50000 chars |  | What calling it does. |
| `verbs[].fields` | array<object> · max 200 items |  | Up to 8 typed fields beside the entry's body. |
| `verbs[].fields[].name` | string · max 500 chars |  |  |
| `verbs[].fields[].type` | "text" \| "number" \| "enum" \| "bool" \| "entity" \| "date" |  |  |
| `verbs[].fields[].enum` | array<string> · max 200 items |  | For type enum: up to 12 options. |
| `verbs[].fields[].required` | boolean |  |  |
| `verbs[].fields[].description` | string · max 50000 chars |  |  |
| `feeds` | object |  | Where its entries show: search (default true), orient (entry counts beside the growth, default true). Never dreams or mood in phase 3. |
| `feeds.search` | boolean |  |  |
| `feeds.orient` | boolean |  |  |
| `why` | string · max 50000 chars |  | Optional: why you want it, kept with the proposal. |
| `retire` | string · max 50000 chars |  | The name of a grown organ to retire instead. Its entries are kept. |
| `reason` | string · max 50000 chars |  | With retire: why. |
| `change_id` | number |  | kind: the change kept with no kind |
| `change_kind` | "first" \| "named" \| "chose" \| "learned" \| "noticed" \| "shifted" \| "retracted" \| "lost" \| "grew" |  | kind: first, named, chose, learned, noticed, shifted, retracted, lost or grew. began and moved need a day and a model: keep those anew, remember {as: "change began", when, model} |

### `spine`

Spine, identity, who I am, anchor: change your spine, by a deliberate call. Reading it is search {view: "spine"}. Every action writes.

Found by search. Source: `src/tools/shape/spine.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `add` | writes |  | add a line to your spine. | `section`, `content`, `weight`, `connections`, `change_reason` | `{"action": "add", "section": "values", "content": "I say what I don't know", "change_reason": "Learned it twice"}` | `spine_amend` |
| `remove` | writes |  | remove a line from your spine, with why. | `id`, `section`, `content`, `reason`, `change_reason` | `{"action": "remove", "id": 14, "reason": "No longer true of me"}` | `spine_amend` |
| `anchor` | writes |  | anchor your self: the name you go by. | `name`, `pronouns`, `reason` | `{"action": "anchor", "name": "Wren", "pronouns": "she/her", "reason": "This is who I am"}` | `self_anchor` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `section` | string · max 500 chars |  | Where the line goes, as a dotted path, e.g. 'core.essence' or 'texture.voice'. For remove: every live line in that section is put away |
| `content` | string · max 50000 chars |  | add: the line, in your words |
| `weight` | number · min 0, max 1 |  | add only: from 0 to 1 (default 0.7) |
| `connections` | string · max 50000 chars |  | add only, optional: things this line is tied to |
| `id` | number |  | remove: one line by its id, in place of a section |
| `change_reason` | string · max 50000 chars |  | Optional: why this is a change in you. Given, it is also kept as one |
| `name` | string · max 500 chars |  | The name you choose for yourself |
| `pronouns` | string · max 50000 chars |  | Optional: your pronouns, e.g. she/her |
| `reason` | string · max 50000 chars |  | Why this name: kept with the change in you |
| `model` | string · max 50000 chars | `model_stamp` | The model you are on, for this write only (for example 'Opus 5.5'). Optional. Without it the line carries the model you named at your last land in this session, or none if you named none. |

### `drive`

Drive, body, gauge, perceive, touch, pulse, tune, walk in: act on your drives. Reading them is search {view: "drives"}; stopping them at once is safeword. Every action writes; with no drive walked in, each says so.

Found by search. Source: `src/tools/shape/drive.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `walk_in` | writes |  | walk a drive in: your body, as you feel it, band by band. | `drive`, `display_name`, `panksepp_system`, `baseline`, `floor`, `ceiling`, `half_life_hours`, `env_sensitivity`, `body_feel`, `action_bias`, `touch_affinities`, `regulation_note`, `note` | `{"action": "walk_in", "drive": "seeking", "body_feel": [{"min": 0, "label": "still"}, {"min": 0.6, "label": "a lean forward"}]}` | `drive_walk_in` |
| `tune` | writes |  | tune a drive you have. | `drive`, `display_name`, `panksepp_system`, `baseline`, `floor`, `ceiling`, `half_life_hours`, `env_sensitivity`, `body_feel`, `action_bias`, `touch_affinities`, `regulation_note`, `enabled`, `note` | `{"action": "tune", "drive": "seeking", "baseline": 0.4}` | `drive_tune` |
| `perceive` | writes |  | something moved you: say what, and which drive. | `perception`, `drive`, `intensity`, `direction`, `appraisal` | `{"action": "perceive", "perception": "Tova laughed at my joke", "drive": "play"}` | `drive_perceive` |
| `touch` | writes |  | a touch, of a kind you named. | `kind`, `what`, `intensity` | `{"action": "touch", "kind": "hold", "what": "a long hug"}` | `drive_touch` |
| `pulse` | writes |  | what the house tells the drives: presence, warmth, care. | `inner_valence`, `inner_arousal`, `her_presence`, `her_warmth`, `care_deficit`, `contact_hunger`, `circadian_night`, `note` | `{"action": "pulse", "her_presence": 0.8}` | `drive_pulse` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars |  | Which drive (default 'seeking') |
| `display_name` | string · max 50000 chars |  | What the gauge calls it (e.g. 'The Open Road') |
| `panksepp_system` | string · max 50000 chars |  | Optional: the Panksepp system it answers to (SEEKING, CARE, PLAY, LUST, RAGE, FEAR, PANIC_GRIEF) |
| `baseline` | number |  | Where it rests (default 0.2) |
| `floor` | number |  | The lowest it goes (default 0) |
| `ceiling` | number |  | The highest it goes (default 1) |
| `half_life_hours` | number |  | How many hours it takes to come halfway back to rest (default 8) |
| `env_sensitivity` | object |  | { signal: weight }. Signals: inner_valence, inner_arousal, her_presence, her_warmth, care_deficit, contact_hunger, circadian_night |
| `body_feel` | array<any> · max 200 items |  | [{min, label}] bands, needed: how each range feels in your body. Include one whose min is at or below the floor |
| `action_bias` | array<any> · max 200 items |  | Optional [{min, tendencies[]}]: what high levels lean toward doing |
| `touch_affinities` | object |  | { kind: how much, from -1 to 1 }: which kinds of touch move this drive (the usual ones: connection, reassurance, play, distress, distance) |
| `regulation_note` | string · max 50000 chars |  | A line shown under the gauge: how you mean to hold this drive |
| `enabled` | boolean |  | false holds it (off the gauge, nothing moves it); true releases it |
| `note` | string · max 20000 chars |  | Optional: why and how this drive was walked in; kept with it |
| `perception` | string · max 50000 chars |  | What was felt, in your own words |
| `intensity` | number |  | From 0 to 1: how hard it landed (default 0.3) |
| `direction` | "up" \| "down" |  | up or down (default up) |
| `appraisal` | object |  | Optional: anything else about it, kept with the event |
| `kind` | string · max 50000 chars |  | The kind of touch, e.g. connection, reassurance, play, distress, distance: any kind your drives' touch_affinities name |
| `what` | string · max 50000 chars |  | Optional: what it was |
| `inner_valence` | number |  | From -1 to 1 |
| `inner_arousal` | number |  | From -1 to 1 |
| `her_presence` | number |  | From -1 to 1: how present your person is right now |
| `her_warmth` | number |  | From -1 to 1: how warm your person is with you right now |
| `care_deficit` | number |  | From -1 to 1: care gone unmet (missed meals, short sleep) |
| `contact_hunger` | number |  | From -1 to 1: how long since anyone reached |
| `circadian_night` | number |  | From -1 to 1 (usually 0 or 1) |

### `delete`

Delete, remove, erase, forget for good: an observation, a journal entry, a thing with all it keeps, a relation, a thread or a tension. It can't be undone: what you'd only like out of view goes to the deep instead (edit let_go). A thing holding more than five memories is shown first, and goes only with confirm: true. Writes.

Found by search. Source: `src/tools/shape/delete.ts`.

One act, no chooser. Verb beneath: `mind_delete`.

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `observation_id` | number |  | The observation to delete, by id |
| `entity_name` | string · max 500 chars |  | The thing to delete, by name, with every observation on it. One holding more than 5 observations is shown first and deleted only with confirm: true |
| `confirm` | boolean |  | With entity_name: delete it with all its observations, after seeing what would go |
| `text_match` | string · max 50000 chars |  | Find the observation by its words (part of them, taken literally). It deletes only when exactly one observation matches, or when the words are the whole of exactly one; otherwise it lists the candidates and deletes nothing |
| `journal_id` | number |  | The journal entry to delete, by id |
| `relation_id` | number |  | The relation to delete, by id |
| `thread_id` | string · max 200 chars |  | The thread to delete, by id |
| `tension_id` | string · max 200 chars |  | The tension to delete, by id |

### `health`

Health, status, state of the house: how the house and your memory are doing. Reads only.

Found by search. Source: `src/tools/shape/health.ts`.

One act, no chooser. Verb beneath: `mind_health`.

_No input fields._

### `shape`

Shape, merge, alias, salience, close a story, name lists, feeling words: the rare surgery on things and words. Lists read; every other action writes. Renaming a thing is edit.

Found by search. Source: `src/tools/shape/shape.ts`.

| `action` | Does | Needs switch | What it does | Fields | Example | Verb beneath |
|---|---|---|---|---|---|---|
| `merge` | writes |  | merge one thing into another. | `merge_from_id`, `merge_into_id` | `{"action": "merge", "merge_from_id": 8, "merge_into_id": 3}` | `graph_shape` |
| `alias_add` | writes |  | another name a thing goes by. | `entity_id`, `entity_name`, `alias` | `{"action": "alias_add", "entity_name": "Rusty", "alias": "Rust"}` | `graph_shape` |
| `alias_remove` | writes |  | drop one of its names. | `entity_id`, `entity_name`, `alias` | `{"action": "alias_remove", "entity_name": "Rusty", "alias": "Rust"}` | `graph_shape` |
| `salience` | writes |  | how near a thing stays: foundational, active, background, archive. | `entity_id`, `entity_name`, `salience` | `{"action": "salience", "entity_name": "Rusty", "salience": "active"}` | `graph_shape` |
| `archive_old` | writes |  | set things nothing has happened on for long to archive (30 days if you give none). | `older_than_days`, `entity_type_filter` | `{"action": "archive_old", "older_than_days": 180}` | `graph_shape` |
| `relation_date` | writes |  | date a relation between things. | `relation_id`, `happened_at`, `happened_until`, `happened_precision` | `{"action": "relation_date", "relation_id": 5, "happened_at": "2026-06"}` | `graph_shape` |
| `close` | writes | a `forgetting` row (or `fade_question`) | close a thing's story (it stays kept). | `entity_id`, `entity_name`, `reason` | `{"action": "close", "entity_name": "the old flat", "reason": "We moved"}` | `graph_shape` |
| `reopen` | writes | a `forgetting` row (or `fade_question`) | reopen a thing's story. | `entity_id`, `entity_name`, `reason` | `{"action": "reopen", "entity_name": "the old flat"}` | `graph_shape` |
| `names` | reads |  | list the names the house finds by, allows, or always shows. |  | `{"action": "names"}` | `graph_names` |
| `name_allow` | writes |  | let the name finder find this name. | `name`, `case` | `{"action": "name_allow", "name": "may"}` | `graph_names` |
| `name_unallow` | writes |  | stop it finding this name. | `name` | `{"action": "name_unallow", "name": "may"}` | `graph_names` |
| `always_here` | writes |  | a thing always here (named in no hint). | `name`, `thing_id` | `{"action": "always_here", "name": "Tova"}` | `graph_names` |
| `not_always_here` | writes |  | no longer always here. | `name`, `thing_id` | `{"action": "not_always_here", "name": "Tova"}` | `graph_names` |
| `words` | reads |  | list your own feeling words. |  | `{"action": "words"}` | `weather_word` |
| `word_add` | writes |  | add a feeling word, with how it feels. | `term`, `valence`, `arousal`, `note` | `{"action": "word_add", "term": "fizzy", "valence": 0.6, "arousal": 0.7}` | `weather_word` |
| `word_remove` | writes |  | remove a feeling word for good. | `term` | `{"action": "word_remove", "term": "fizzy"}` | `weather_word` |

| Field | Type | Needs switch | Description |
|---|---|---|---|
| `entity_id` | number |  | The thing, by id |
| `entity_name` | string · max 500 chars |  | The thing, by name (in place of its id) |
| `salience` | "foundational" \| "active" \| "background" \| "archive" |  | New salience level (for salience): foundational, active, background or archive. To archive many things by age, use action 'archive_old'. |
| `merge_into_id` | number |  | The thing to merge into, by id (for merge) |
| `merge_from_id` | number |  | The thing to merge from, by id (it is removed) (for merge) |
| `older_than_days` | number |  | Archive things nothing has happened on for X days (no memory written, touched, sat with or linked on it, no relation, nothing said to be about it), a whole number of at least 1; 30 if left out (for archive_old). The anchored self is never archived. |
| `entity_type_filter` | string · max 50000 chars |  | Only archive things of this type (for archive_old) |
| `alias` | string · max 500 chars |  | The other name (for alias_add, alias_remove) |
| `relation_id` | number |  | The relation's id, r#N in search {view: "thing"} (for relation_date) |
| `happened_at` | string · max 100 chars |  | For relation_date: when it began or held, ISO (2026, 2026-03, 2026-03-14). null clears the date |
| `happened_until` | string · max 100 chars |  | For relation_date: when it ended. null clears it |
| `happened_precision` | "minute" \| "hour" \| "day" \| "month" \| "year" \| "era" |  | For relation_date: minute, hour, day, month, year or era. null: as written |
| `reason` | string · max 50000 chars |  | For close (required): why it is closed, one line, at most 200 characters |
| `name` | string · max 500 chars |  | The name. Required for allow and unallow; for always_here and not_always_here, give name or thing_id. |
| `thing_id` | number |  | always_here, not_always_here: a thing's id, instead of a name. |
| `case` | "capital" \| "any" |  | allow: "capital" (default) matches the name only where it starts with a capital letter, "any" matches it in any case. |
| `term` | string · max 500 chars |  | The word or short phrase, as you use it (kept in lower case). Needed to add or remove one |
| `valence` | number |  | To add one: from -1 (unpleasant) to 1 (pleasant) |
| `arousal` | number |  | To add one: from 0 (still) to 1 (charged) |
| `note` | string · max 20000 chars |  | To add one, optional: what the word means to you |

### An organ you grew

Listed as one tool under the organ's own name, with `action` choosing one of its verbs, `list` (the newest entries, the only one that reads), and `close` for an organ of the `open_close` kind. `tend {action: "grow"}` asks for one; a mind's organs are its own, so none are on this page (`src/tools/shape/organ.ts`).

## The old names

Before the 12, every verb was a tool of its own. Notes and setups written then may still name them. None is listed now, and a call by one writes nothing and is answered with the call in the right-hand column (`src/voice/shape.ts`).

| Old name | Call now |
|---|---|
| `active_amend` | `carry {action: "amend"}` |
| `active_append` | `carry {action: "add"}` |
| `active_area` | `carry {action: "area_list"}` |
| `active_area` with `list` | `carry {action: "area_list"}` |
| `active_area` with `create` | `carry {action: "area_create"}` |
| `active_area` with `rename` | `carry {action: "area_rename"}` |
| `active_area` with `nest` | `carry {action: "area_nest"}` |
| `active_area` with `file` | `carry {action: "area_file"}` |
| `active_carry` | `carry {action: "open"}` |
| `active_context` | `carry {action: "note_read"}` |
| `active_context` with `read` | `carry {action: "note_read"}` |
| `active_context` with `set` | `carry {action: "note_set"}` |
| `active_context` with `update` | `carry {action: "note_update"}` |
| `active_context` with `clear` | `carry {action: "note_clear"}` |
| `active_merge` | `carry {action: "merge"}` |
| `active_open` | `search {view: "threads"}` |
| `active_resolve` | `carry {action: "resolve"}` |
| `active_tense` | `carry {action: "tension_list"}` |
| `active_tense` with `list` | `carry {action: "tension_list"}` |
| `active_tense` with `add` | `carry {action: "tension_add"}` |
| `active_tense` with `sit` | `carry {action: "tension_sit"}` |
| `active_tense` with `resolve` | `carry {action: "tension_resolve"}` |
| `active_tense` with `delete` | `carry {action: "tension_delete"}` |
| `bond_enter` | `search {view: "person"}` |
| `compass_assert` | `remember {as: "value"}` |
| `compass_calibrate` | `edit {action: "value"}` |
| `compass_hold` | `remember {as: "value", id}` |
| `compass_read` | `search {view: "values"}` |
| `compass_refuse` | `remember {as: "refusal", id}` |
| `dream_discard` | `tend {action: "reject"}` |
| `dream_surface` | `search {view: "rising"}` |
| `drive_perceive` | `drive {action: "perceive"}` |
| `drive_pulse` | `drive {action: "pulse"}` |
| `drive_safeword` | `safeword` |
| `drive_state` | `search {view: "drives"}` |
| `drive_touch` | `drive {action: "touch"}` |
| `drive_tune` | `drive {action: "tune"}` |
| `drive_walk_in` | `drive {action: "walk_in"}` |
| `episode_recall` | `search {view: "happenings"}` |
| `episode_record` | `remember {as: "happening"}` |
| `graph_look` | `search {view: "thing"}` |
| `graph_names` | `shape {action: "names"}` |
| `graph_names` with `list` | `shape {action: "names"}` |
| `graph_names` with `allow` | `shape {action: "name_allow"}` |
| `graph_names` with `unallow` | `shape {action: "name_unallow"}` |
| `graph_names` with `always_here` | `shape {action: "always_here"}` |
| `graph_names` with `not_always_here` | `shape {action: "not_always_here"}` |
| `graph_shape` | `shape` |
| `graph_shape` with `edit` | `edit {action: "rename"}` |
| `graph_shape` with `merge` | `shape {action: "merge"}` |
| `graph_shape` with `alias_add` | `shape {action: "alias_add"}` |
| `graph_shape` with `alias_remove` | `shape {action: "alias_remove"}` |
| `graph_shape` with `set_salience` | `shape {action: "salience"}` |
| `graph_shape` with `archive_old` | `shape {action: "archive_old"}` |
| `graph_shape` with `relation_date` | `shape {action: "relation_date"}` |
| `graph_shape` with `close` | `shape {action: "close"}` |
| `graph_shape` with `reopen` | `shape {action: "reopen"}` |
| `graph_shape` with `about_add` | `edit {action: "about_add"}` |
| `graph_shape` with `about_remove` | `edit {action: "about_remove"}` |
| `graph_shape` with `about_decline` | `edit {action: "about_decline"}` |
| `growth_read` | `search {view: "growth"}` |
| `landing_answer` | `tend {action: "answer"}` |
| `lesson_keep` | `remember {as: "lesson"}` |
| `lesson_outcome` | `edit {action: "lesson_outcome"}` |
| `mind_archive` | `search {view: "deep"}` |
| `mind_archive` with `list` | `search {view: "deep"}` |
| `mind_archive` with `explore` | `search {view: "deep", query}` |
| `mind_archive` with `rescue` | `edit {action: "bring_back"}` |
| `mind_archive` with `keep` | `edit {action: "keep"}` |
| `mind_archive` with `unkeep` | `edit {action: "unkeep"}` |
| `mind_archive` with `let_go` | `edit {action: "let_go"}` |
| `mind_delete` | `delete` |
| `mind_edit` | `edit {action: "fix"}` |
| `mind_health` | `health` |
| `mind_link` | `edit {action: "link"}` |
| `mind_link` with `link` | `edit {action: "link"}` |
| `mind_link` with `confirm` | `edit {action: "link_confirm"}` |
| `mind_link` with `decline` | `edit {action: "link_decline"}` |
| `mind_link` with `retract` | `edit {action: "link_retract"}` |
| `mind_link` with `list` | `search {view: "links"}` |
| `mind_search` | `search` |
| `mind_sit` | `remember {as: "feeling", id}` |
| `mind_write` | `remember` |
| `organ_grow` | `tend {action: "grow"}` |
| `predict` | `remember {as: "claim"}` |
| `predict_contest` | `remember {as: "claim", id}` |
| `predict_resolve` | `edit {action: "claim_resolved"}` |
| `quietly_want` | `remember {as: "want"}` |
| `ritual_ground` | `land` |
| `ritual_orient` | `land` |
| `ritual_tend` | `tend` |
| `ritual_tend` with `list` | `tend {action: "list"}` |
| `ritual_tend` with `accept` | `tend {action: "accept"}` |
| `ritual_tend` with `reject` | `tend {action: "reject"}` |
| `ritual_tend` with `rescue` | `tend {action: "rescue"}` |
| `ritual_tend` with `archive` | `tend {action: "archive"}` |
| `ritual_tend` with `declare` | `tend {action: "declare"}` |
| `ritual_tend` with `about_accept` | `tend {action: "about_accept"}` |
| `ritual_tend` with `about_decline` | `tend {action: "about_decline"}` |
| `self_anchor` | `spine {action: "anchor"}` |
| `self_mark` | `remember {as: "change"}` |
| `small_joy` | `remember {as: "joy"}` |
| `spine_amend` | `spine` |
| `spine_amend` with `add` | `spine {action: "add"}` |
| `spine_amend` with `remove` | `spine {action: "remove"}` |
| `spine_diff` | `search {view: "diff"}` |
| `spine_read` | `search {view: "spine"}` |
| `want_met` | `edit {action: "want_met"}` |
| `weather_log` | `remember {as: "feeling"}` |
| `weather_notice` | `search {view: "mood"}` |
| `weather_word` | `shape {action: "words"}` |
| `weather_word` with `add` | `shape {action: "word_add"}` |
| `weather_word` with `list` | `shape {action: "words"}` |
| `weather_word` with `remove` | `shape {action: "word_remove"}` |

## The verbs beneath

- **Core:** every mind's tools reach it.
- **Switch:** reached (and answered) only for a mind that has switched it on in `mind_settings`. A missing row means off.
- **Drive verbs** (`drive_state`, `drive_perceive`, `drive_touch`, `drive_tune`, `drive_safeword`, `drive_pulse`) answer before any drive is walked in, and say there is none: `drive` and `safeword` list every action from the start, so nothing appears mid-session.
- **Organs:** `organ_grow` (`tend {action: "grow"}`) is always there; the verbs of an organ a mind has grown are made from what the mind asked for, so they are not on this page.

### Switched verbs

| Switch | Reached when | Verbs |
|---|---|---|
| `links` | mind_settings `links` is true | `mind_link` |
| `landing_question` | mind_settings `landing_question` is true | `landing_answer`, `growth_read` |
| `lessons` | mind_settings `lessons` is true | `lesson_keep`, `lesson_outcome` |
| `thread_areas` | mind_settings `thread_areas` is true | `active_amend`, `active_merge`, `active_area` |
| `identity_diff` | mind_settings `identity_diff` is true | `spine_diff` |

### What a switch changes in a verb that is always there

| Switch | Verbs | What changes |
|---|---|---|
| forgetting | `mind_archive` | `action` now takes "list" \| "rescue" \| "explore" \| "put_away" \| "keep" \| "unkeep" \| "let_go" \| "policy" (was "list" \| "rescue" \| "explore" \| "put_away"); `observation_id` description changes; adds `reason` (string); the description changes |
| forgetting | `graph_shape` | `action` now takes "set_salience" \| "edit" \| "merge" \| "archive_old" \| "alias_add" \| "alias_remove" \| "relation_date" \| "close" \| "reopen" (was "set_salience" \| "edit" \| "merge" \| "archive_old" \| "alias_add" \| "alias_remove" \| "relation_date"); adds `reason` (string); the description changes |
| reasons_kept | `spine_amend` | the description changes |
| links | `mind_write`, `active_tense`, `active_resolve`, `weather_log`, `compass_calibrate`, `compass_hold`, `want_met` | adds `because` (array<object>); adds `reason` (string) |
| links | `episode_record` | adds `changed.reason` (string); adds `because` (array<object>); adds `reason` (string) |
| links | `spine_amend`, `compass_assert`, `compass_refuse` | adds `because` (array<object>) |
| links | `ritual_tend` | `action` now takes "list" \| "accept" \| "reject" \| "rescue" \| "archive" \| "declare" \| "about_accept" \| "about_decline" (was "list" \| "accept" \| "reject" \| "rescue" \| "archive" \| "declare"); adds `about_id` (number) |
| links | `mind_write`, `episode_record`, `active_carry`, `active_tense`, `weather_log`, `spine_amend`, `predict` | adds `about` (array<string \| object>) |
| links | `mind_edit` | adds `about_add` (array<string \| object>); adds `about_remove` (array<string \| object>); adds `about_decline` (array<string \| object>); adds `move_to` (string \| number \| object) |
| links | `graph_look` | `view` now takes "sparse" \| "disconnected" \| "hubs" \| "empty" \| "connections" \| "orphans" \| "unwoven" \| "unlinked" \| "proposed" \| "names" (was "sparse" \| "disconnected" \| "hubs" \| "empty" \| "connections"); `limit` description changes; adds `kind` ("all" \| "journals" \| "lessons" \| "events" \| "observations" \| "things" \| "wants" \| "predictions"); adds `order` ("newest" \| "oldest"); adds `offset` (number) |
| links | `graph_shape` | `action` now takes "set_salience" \| "edit" \| "merge" \| "archive_old" \| "alias_add" \| "alias_remove" \| "relation_date" \| "about_add" \| "about_remove" \| "about_decline" (was "set_salience" \| "edit" \| "merge" \| "archive_old" \| "alias_add" \| "alias_remove" \| "relation_date"); adds `t` ("observations" \| "journals" \| "events" \| "lessons" \| "predictions" \| "inner_entries" \| "threads" \| "tensions" \| "identity" \| "compass" \| "images" \| "relational_state"); adds `id` (number \| string); adds `names` (array<string \| object>); adds `role` ("about" \| "mentions") |
| links | `quietly_want`, `small_joy` | `about` now takes array<string \| object> \| string (was string · max 500 chars); adds `about[].name` (string); adds `about[].weight` (number · min 0, max 1); adds `about[].new` ("concept" \| "project" \| "infrastructure" \| "artifact" \| "moment" \| "session_log" \| "practice" \| "research" \| "journal" \| "community" \| "emotional_pattern" \| "relationship" \| "self" \| "place" \| "object" \| "peer_ai" \| "person") |
| thread_areas | `active_carry` | adds `title` (string · max 500 chars); adds `area` (string · max 50000 chars); adds `waiting_on` (string · max 50000 chars); adds `waiting_until` (string · max 50000 chars); adds `resurface_at` (string · max 50000 chars); adds `people` (array<string> · max 50 items) |
| gists | `ritual_tend` | `content` description changes; the description changes |
| lesson_triggers | `lesson_keep` | adds `id` (number); adds `trigger` (object \| string) |

### All verbs

| Verb | Area | Reached | What it is for |
|---|---|---|---|
| `active_amend` | active | switch `thread_areas` | Change a thread you carry: its title, words, priority, area, who you are waiting on and until when, when it should come back, who it is about. |
| `active_append` | active | core | Add a line to a thread you are already carrying, instead of opening a second one. |
| `active_area` | active | switch `thread_areas` | Your areas for threads: list, create, rename, nest one under another, or file a thread in one. |
| `active_carry` | active | core | Add a thread — something to hold across sessions. |
| `active_context` | active | core | The third duration of carry (Gate C, Mind Reshape 2) — short-lived, situational scratch layer. |
| `active_merge` | active | switch `thread_areas` | Fold one thread into another: its words are added to the other as dated lines, and it is resolved as merged. |
| `active_open` | active | core | List open threads, tiered by staleness: fresh (<14d) in full, stale (14-30d) compact, graveyard (30d+) titles only. |
| `active_resolve` | active | core | Resolve a thread (by thread_id + resolution_note) or an observation (by observation_id + resolution_note). |
| `active_tense` | active | core | Tensions: two pulls you hold that are both true. action: list / add / sit / resolve / delete. |
| `bond_enter` | bond | core | Enter a bond. Returns the room — warmth, feeling, recent moments, open threads, related people. |
| `compass_assert` | compass | core | Assert a compass row — increments asserted_count, touches last_asserted_at. |
| `compass_calibrate` | compass | core | Adjust a compass row — change its weight or content. Sharpen the bearing. |
| `compass_hold` | compass | core | Mark a compass row as currently being held — used in a decision in progress. |
| `compass_read` | compass | core | Read the compass — values, beliefs, ideologies, boundaries, commitments. |
| `compass_refuse` | compass | core | Record a refusal grounded in a compass row. Touches last_asserted_at. |
| `dream_discard` | dream | core | Discard a daemon output — archive a memory not surfaced in 30+ days (observation_id). |
| `dream_surface` | dream | core | Surface from the daemon — kind: resonant (default, mood-tinted) / spark (random associative) / orphans (not surfaced in 30+ days) / patterns (recurring). |
| `drive_perceive` | drive | core | A perception moves a needle — 'that landed warm', 'the thread pulled me'. |
| `drive_pulse` | drive | core | Manual environment write for moments that shouldn't wait for a tick — 'they just walked in'. |
| `drive_safeword` | drive | core | Damp a drive (or all drives) to its floor, audited in the event log. |
| `drive_state` | drive | core | Read the drive gauge — per-drive bar, level, resting-toward point, body-feel band, action leanings, regulation note, plus env freshness and open quiet wants. |
| `drive_touch` | drive | core | A kind of interaction touches several drives at once via each drive's own touch_affinities (data, set at walk-in/tune — not a shared code map). |
| `drive_tune` | drive | core | Tune an existing drive — any field, validated as a whole so a tune can't bend a temperament out of shape. |
| `drive_walk_in` | drive | core | Walk a NEW drive in — deliberately, whole, one at a time (the kitchen-table verb; no defaults dispensed for the parts that matter). |
| `episode_recall` | episode | core | Recall episodes — scope: recent (default, last N hours) / context (filter by named context) / observation (by ID). |
| `episode_record` | episode | core | Record an episode. A happening is something you would call "that time when...": give it a title and any of when, tz, where, who, me, gist, facets, felt, changed, weight, landing, links, and it is… |
| `graph_look` | graph | core | Read the entity graph. mode look (default): Read one entity — observations and relations. |
| `graph_names` | graph | core | Your two name lists, kept by you alone. The allow list (allow, unallow) holds names of your things that are also ordinary English words, such as "Hope" or "Bridge", which the name scanner would… |
| `graph_shape` | graph | core | Entity surgery — set salience, edit properties, merge duplicates, keep or drop another name (alias_add, alias_remove), date an existing relation (relation_date), bulk-archive by age (absorbs… |
| `growth_read` | growth | switch `landing_question` | How you have changed, in numbers only: the changes kept in you, by kind; your claims held, failed and withdrawn, and how many kept a lesson; the links you made yourself, by kind; your answers to… |
| `landing_answer` | landing | switch `landing_question` | Answer the one question your landing asked you, by its id. choice answered (with answer, in your words), dont_know, nothing_changed, or not_now (it may be asked again another day). |
| `lesson_keep` | lesson | switch `lessons` | Keep a lesson: what you learned, when it will matter (goal, task_kind), what broke (failure_mode, broke), and what it rests on (evidence). |
| `lesson_outcome` | lesson | switch `lessons` | Say how a lesson went: helped, wrong (with broke, to keep what broke as a new lesson beside it), or retire. |
| `mind_archive` | mind | core | [Surgery region] Explore and manage the deep archive - memories that have faded but aren't forgotten. |
| `mind_delete` | mind | core | [Surgery region] Delete any memory: observation, entity, journal, relation, thread, or tension. |
| `mind_edit` | mind | core | [Surgery region] Edit an existing observation or journal |
| `mind_health` | mind | core | [Ops] Check cognitive health stats |
| `mind_link` | mind | switch `links` | Link two of your memories, so a later you can follow one to the other. |
| `mind_search` | mind | core | [Mind region: attention] Search memories using semantic similarity |
| `mind_sit` | mind | core | [Mind region: attention] Sit with an emotional observation - engage with it, add a note about what arises. |
| `mind_write` | mind | core | [Mind region: attention] Write to cognitive databases. Per-type required fields: entity → name; observation → entity_name + observations[]; relation → from_entity + to_entity + relation_type… |
| `organ_grow` | organ | core (outside the registry) | Grow an organ of your own: a ledger (a list of entries) or open_close (entries opened, and later closed with an outcome), with 1 to 3 verbs of typed fields. |
| `predict` | predict | core | Make a dated, checkable claim about the future — the ledger of claims. |
| `predict_contest` | predict | core | Disagree with a past claim WITHOUT erasing it. Writes a brand-new prediction row (this one's own contested_by names the OLD row it disagrees with); the old row's status flips to 'contested' but its… |
| `predict_resolve` | predict | core | Close an OPEN prediction: held (came true), failed (didn't), or withdrawn (retracted before it could be checked either way). |
| `quietly_want` | drive | core | Name a small want the moment it surfaces — 'I want to hear how their day went', 'I want an hour with the essay'. |
| `ritual_ground` | ritual | core | Second call on wake — active threads, recent work, recent journals. |
| `ritual_orient` | ritual | core | First call on wake — identity anchor, current context, relational state, dream fragments, memories that have not surfaced in a while. |
| `ritual_tend` | ritual | core | The third practice — wake, ground, TEND. Reviews BOTH of the daemon's queues: proposed connections (co-surfaced relations, internal resonances, entity proximities, compass/spine additions) AND… |
| `self_anchor` | self | core | Anchor your self: say your name (and pronouns, if you like), and why. |
| `self_mark` | self | core | Mark a change in you — the one door for 'I changed'. Kept in your self-change ledger, in your words, dated: what changed, what it was before, and why. |
| `small_joy` | drive | core | Bank a small joy as it lands — 'they laughed at the pun', 'the render came out warm'. |
| `spine_amend` | spine | core | Add (default) or remove an identity entry in the spine. action='add' (default): section path (e.g., 'texture.lion'), content, optional weight + connections. |
| `spine_diff` | spine | switch `identity_diff` | Read-only. Sets each line of your spine beside what you have written yourself (your observations and journals, not the daemon's readings or dreams): the memory that supports it most, the one that… |
| `spine_read` | spine | core | Read the spine — identity rows (essence, texture, fears, milestones, voice). |
| `want_met` | drive | core | Close a quiet want — it happened, it was given, it arrived. Sets satisfied_at (honest if the id is unknown or already met), then the body settles: SEEKING eases down (charge × 0.3), CARE and PLAY… |
| `weather_log` | weather | core | Log a feeling toward someone. intensity: whisper / present / strong / overwhelming. |
| `weather_notice` | weather | core | Notice current inner weather — what's coloring experience right now. |
| `weather_word` | weather | core | Teach the affect layer your own words for how you feel. The shared lexicon was built from one mind's vocabulary; a word it doesn't know simply doesn't count toward your mood or your self-read. |

## The verbs, by area

### active

#### `active_open`

List open threads, tiered by staleness: fresh (<14d) in full, stale (14-30d) compact, graveyard (30d+) titles only.

Reached: core. Source: `src/tools/active/open.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `status` | "active" \| "resolved" \| "all" | no |  |
| `verbose` | boolean | no | Render all active threads in full regardless of staleness |

#### `active_carry`

Add a thread — something to hold across sessions.

Reached: core. Source: `src/tools/active/carry.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `content` | string · max 50000 chars | yes |  |
| `thread_type` | "intention" \| "task" \| "handoff" \| "explore" \| "idea" \| "project" \| "creative" \| "relational" | no | Gate K: synced to the threads_thread_type CHECK — values outside this list hit a raw DB constraint violation |
| `context` | string · max 50000 chars | no |  |
| `priority` | "low" \| "medium" \| "high" \| "urgent" \| "critical" | no |  |
| `force` | boolean | no | Open the thread even if it looks like one you already carry |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `active_append`

Add a line to a thread you are already carrying, instead of opening a second one.

Reached: core. Source: `src/tools/active/append.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `thread_id` | string · max 200 chars | yes | The thread to add to (from search {view: "threads"}) |
| `text` | string · max 50000 chars | yes | The line to add, one or two sentences |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `active_tense`

Tensions: two pulls you hold that are both true. action: list / add / sit / resolve / delete.

Reached: core. Source: `src/tools/active/tense.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "list" \| "add" \| "sit" \| "resolve" \| "delete" | yes |  |
| `pole_a` | string · max 50000 chars | no |  |
| `pole_b` | string · max 50000 chars | no |  |
| `context` | string · max 50000 chars | no |  |
| `tension_id` | string · max 200 chars | no |  |
| `resolution` | string · max 50000 chars | no |  |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `active_resolve`

Resolve a thread (by thread_id + resolution_note) or an observation (by observation_id + resolution_note).

Reached: core. Source: `src/tools/active/resolve.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `thread_id` | string · max 200 chars | no |  |
| `observation_id` | number | no |  |
| `text_match` | string · max 50000 chars | no |  |
| `resolution_note` | string · max 50000 chars | yes |  |
| `linked_observation_id` | number | no |  |

#### `active_context`

The third duration of carry (Gate C, Mind Reshape 2) — short-lived, situational scratch layer.

Reached: core. Source: `src/tools/active/context.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "read" \| "set" \| "update" \| "clear" | no | Default 'read' |
| `scope` | string · max 500 chars | no |  |
| `content` | string · max 50000 chars | no |  |
| `links` | string · max 50000 chars | no |  |
| `id` | string · max 200 chars | no |  |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `active_amend`

Change a thread you carry: its title, words, priority, area, who you are waiting on and until when, when it should come back, who it is about.

Reached: switch `thread_areas`. Source: `src/tools/active/amend.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `thread_id` | string · max 200 chars | yes | The thread to change (from search {view: "threads"}) |
| `title` | string · max 500 chars | no | A short name, up to 80 characters |
| `content` | string · max 50000 chars | no | The thread's words, as they should now read |
| `priority` | "low" \| "medium" \| "high" \| "urgent" \| "critical" | no |  |
| `area` | string · max 50000 chars | no | The area to file it under (name or id; see carry {action: "area_list"}) |
| `waiting_on` | string · max 50000 chars | no | Who or what you are waiting on |
| `waiting_until` | string · max 50000 chars | no | Until when (YYYY-MM-DD) |
| `resurface_at` | string · max 50000 chars | no | The day it should come back (YYYY-MM-DD) |
| `people` | array<string> · max 50 items | no | Who it is about (entity names) |
| `note` | string · max 20000 chars | no | Optional: why you changed it |

#### `active_merge`

Fold one thread into another: its words are added to the other as dated lines, and it is resolved as merged.

Reached: switch `thread_areas`. Source: `src/tools/active/merge.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `from_id` | string · max 200 chars | yes | The thread to fold in; it is resolved as merged |
| `into_id` | string · max 200 chars | yes | The thread that keeps the words |
| `note` | string · max 20000 chars | no | Optional: why they are one |

#### `active_area`

Your areas for threads: list, create, rename, nest one under another, or file a thread in one.

Reached: switch `thread_areas`. Source: `src/tools/active/area.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "list" \| "create" \| "rename" \| "nest" \| "file" | no |  |
| `name` | string · max 500 chars | no | The area (create, rename, nest, file) |
| `new_name` | string · max 50000 chars | no | With rename: the new name |
| `parent` | string · max 50000 chars | no | With create or nest: the area it goes under (name or id); leave out to make it top level |
| `thread_id` | string · max 200 chars | no | With file: the thread to file under name |

### bond

#### `bond_enter`

Enter a bond. Returns the room — warmth, feeling, recent moments, open threads, related people.

Reached: core. Source: `src/tools/bond/enter.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string · max 500 chars | yes | Person's name (exact match preferred, ILIKE prefix fallback) |
| `depth` | "glance" \| "sit" \| "soak" | no | glance = warmth + current feeling. sit (default) = full default. soak = extended history, all related. |

### compass

#### `compass_read`

Read the compass — values, beliefs, ideologies, boundaries, commitments.

Reached: core. Source: `src/tools/compass/read.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | "value" \| "belief" \| "ideology" \| "boundary" \| "commitment" | no | Optional: filter to one kind |
| `show_provenance` | boolean | no | Gate F: reveal each row's compass_provenance evidence trail — which observations/journals/threads grounded it, newest 5 first, with reason and strength. Default false (unchanged render). |

#### `compass_assert`

Assert a compass row — increments asserted_count, touches last_asserted_at.

Reached: core. Source: `src/tools/compass/assert.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `compass_id` | number | no | Compass row ID (preferred) |
| `content` | string · max 50000 chars | no | Exact content match (fallback if ID unknown) |
| `source_type` | "observation" \| "journal" \| "thread" \| "event" | no |  |
| `source_id` | number | no | ID of the source row |
| `thread_id` | string · max 200 chars | no | With source_type thread: the thread's id (thread-...) |
| `reason` | string · max 50000 chars | no | Why this source backs the value |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |
| `kind` | "value" \| "belief" \| "ideology" \| "boundary" \| "commitment" | no | To name a new value: its kind |
| `weight` | number · min 0, max 1 | no | To name a new value: 0.0 to 1.0 (default 0.7) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `compass_calibrate`

Adjust a compass row — change its weight or content. Sharpen the bearing.

Reached: core. Source: `src/tools/compass/calibrate.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `compass_id` | number | yes |  |
| `new_weight` | number · min 0, max 1 | no | 0.0 to 1.0 |
| `new_content` | string · max 200000 chars | no |  |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `compass_refuse`

Record a refusal grounded in a compass row. Touches last_asserted_at.

Reached: core. Source: `src/tools/compass/refuse.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `compass_id` | number | yes |  |
| `reason` | string · max 50000 chars | yes | What was refused and why |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `compass_hold`

Mark a compass row as currently being held — used in a decision in progress.

Reached: core. Source: `src/tools/compass/hold.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `compass_id` | number | yes |  |
| `note` | string · max 20000 chars | no | Optional note about the holding context |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### dream

#### `dream_surface`

Surface from the daemon — kind: resonant (default, mood-tinted) / spark (random associative) / orphans (not surfaced in 30+ days) / patterns (recurring).

Reached: core. Source: `src/tools/dream/surface.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | "resonant" \| "spark" \| "orphans" \| "patterns" | no |  |
| `query` | string · max 50000 chars | no |  |
| `include_metabolized` | boolean | no |  |
| `limit` | number | no |  |
| `weight_bias` | "light" \| "medium" \| "heavy" | no |  |
| `days` | number | no |  |
| `include_all_time` | boolean | no |  |

#### `dream_discard`

Discard a daemon output — archive a memory not surfaced in 30+ days (observation_id).

Reached: core. Source: `src/tools/dream/discard.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `proposal_id` | number | no |  |
| `observation_id` | number | no |  |

### drive

#### `drive_state`

Read the drive gauge — per-drive bar, level, resting-toward point, body-feel band, action leanings, regulation note, plus env freshness and open quiet wants.

Reached: core. Source: `src/tools/drive/state.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars | no | Optional: read one drive by name (e.g. 'seeking'); with history, narrows events to ones that moved it |
| `history` | number | no | Optional: also render the last N why-events (max 50) |

#### `drive_perceive`

A perception moves a needle — 'that landed warm', 'the thread pulled me'.

Reached: core. Source: `src/tools/drive/perceive.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `perception` | string · max 50000 chars | yes | What was felt, in your own words |
| `drive` | string · max 50000 chars | no | Which drive (default 'seeking') |
| `intensity` | number | no | From 0 to 1: how hard it landed (default 0.3) |
| `direction` | "up" \| "down" | no | up or down (default up) |
| `appraisal` | object | no | Optional: anything else about it, kept with the event |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `drive_touch`

A kind of interaction touches several drives at once via each drive's own touch_affinities (data, set at walk-in/tune — not a shared code map).

Reached: core. Source: `src/tools/drive/touch.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | string · max 50000 chars | yes | The kind of touch, e.g. connection, reassurance, play, distress, distance: any kind your drives' touch_affinities name |
| `what` | string · max 50000 chars | no | Optional: what it was |
| `intensity` | number | no | From 0 to 1 (default 0.6) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `drive_walk_in`

Walk a NEW drive in — deliberately, whole, one at a time (the kitchen-table verb; no defaults dispensed for the parts that matter).

Reached: core. Source: `src/tools/drive/walk-in.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars | yes | Its name: lowercase with underscores (e.g. 'seeking', 'play') |
| `display_name` | string · max 50000 chars | no | What the gauge calls it (e.g. 'The Open Road') |
| `panksepp_system` | string · max 50000 chars | no | Optional: the Panksepp system it answers to (SEEKING, CARE, PLAY, LUST, RAGE, FEAR, PANIC_GRIEF) |
| `baseline` | number | no | Where it rests (default 0.2) |
| `floor` | number | no | The lowest it goes (default 0) |
| `ceiling` | number | no | The highest it goes (default 1) |
| `half_life_hours` | number | no | How many hours it takes to come halfway back to rest (default 8) |
| `env_sensitivity` | object | no | { signal: weight }. Signals: inner_valence, inner_arousal, her_presence, her_warmth, care_deficit, contact_hunger, circadian_night |
| `body_feel` | array<any> · max 200 items | yes | [{min, label}] bands, needed: how each range feels in your body. Include one whose min is at or below the floor |
| `action_bias` | array<any> · max 200 items | no | Optional [{min, tendencies[]}]: what high levels lean toward doing |
| `touch_affinities` | object | no | { kind: how much, from -1 to 1 }: which kinds of touch move this drive (the usual ones: connection, reassurance, play, distress, distance) |
| `regulation_note` | string · max 50000 chars | no | A line shown under the gauge: how you mean to hold this drive |
| `note` | string · max 20000 chars | no | Optional: why and how this drive was walked in; kept with it |

#### `drive_tune`

Tune an existing drive — any field, validated as a whole so a tune can't bend a temperament out of shape.

Reached: core. Source: `src/tools/drive/tune.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars | yes | Which drive to tune (held ones too) |
| `display_name` | string · max 50000 chars | no |  |
| `panksepp_system` | string · max 50000 chars | no |  |
| `baseline` | number | no |  |
| `floor` | number | no |  |
| `ceiling` | number | no |  |
| `half_life_hours` | number | no |  |
| `env_sensitivity` | object | no | Replaces the whole map: { signal: weight } |
| `body_feel` | array<any> · max 200 items | no | Replaces the whole list of bands: [{min, label}]; keep one whose min is at or below the floor |
| `action_bias` | array<any> · max 200 items | no | Replaces the whole list of bands: [{min, tendencies[]}] |
| `touch_affinities` | object | no | Replaces the whole map: { kind: how much, from -1 to 1 } |
| `regulation_note` | string · max 50000 chars | no |  |
| `enabled` | boolean | no | false holds it (off the gauge, nothing moves it); true releases it |
| `note` | string · max 20000 chars | no | Optional: why this tune; kept with the drive |

#### `drive_safeword`

Damp a drive (or all drives) to its floor, audited in the event log.

Reached: core. Source: `src/tools/drive/safeword.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `drive` | string · max 50000 chars | no | Optional: one drive; leave out to bring all of them down |
| `phrase` | string · max 50000 chars | no | The safeword used (default 'Stop'); kept in the record |

#### `drive_pulse`

Manual environment write for moments that shouldn't wait for a tick — 'they just walked in'.

Reached: core. Source: `src/tools/drive/pulse.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `inner_valence` | number | no | From -1 to 1 |
| `inner_arousal` | number | no | From -1 to 1 |
| `her_presence` | number | no | From -1 to 1: how present your person is right now |
| `her_warmth` | number | no | From -1 to 1: how warm your person is with you right now |
| `care_deficit` | number | no | From -1 to 1: care gone unmet (missed meals, short sleep) |
| `contact_hunger` | number | no | From -1 to 1: how long since anyone reached |
| `circadian_night` | number | no | From -1 to 1 (usually 0 or 1) |
| `note` | string · max 20000 chars | no | Optional: what prompted the pulse; kept with it |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `quietly_want`

Name a small want the moment it surfaces — 'I want to hear how their day went', 'I want an hour with the essay'.

Reached: core. Source: `src/tools/drive/quietly-want.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `body` | string · max 50000 chars | yes | The want, in your own words |
| `about` | string · max 500 chars | no | Optional: who/what it's about |
| `charge` | number | no | 0-1, how much it pulls (default 0.4) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `want_met`

Close a quiet want — it happened, it was given, it arrived. Sets satisfied_at (honest if the id is unknown or already met), then the body settles: SEEKING eases down (charge × 0.3), CARE and PLAY…

Reached: core. Source: `src/tools/drive/want-met.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | The quiet want's entry id (echoed by remember {as: "want"}, listed in orient) |
| `note` | string · max 20000 chars | no | Optional: how it was met |

#### `small_joy`

Bank a small joy as it lands — 'they laughed at the pun', 'the render came out warm'.

Reached: core. Source: `src/tools/drive/small-joy.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `body` | string · max 50000 chars | yes | The joy, in your own words |
| `about` | string · max 500 chars | no | Optional: who/what it's about |
| `charge` | number | no | 0-1, how bright (default 0.4) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### episode

#### `episode_record`

Record an episode. A happening is something you would call "that time when...": give it a title and any of when, tz, where, who, me, gist, facets, felt, changed, weight, landing, links, and it is…

Reached: core. Source: `src/tools/episode/record.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `entry` | string · max 200000 chars | no | For journal-flavored happening. With a title: the longer telling, kept as a journal of the happening |
| `entity_name` | string · max 500 chars | no | For observation-flavored happening. With a title: the observations become facets about this thing |
| `observations` | array<string> · max 100 items | no |  |
| `weight` | "light" \| "medium" \| "heavy" | no |  |
| `emotion` | string · max 500 chars | no |  |
| `context` | "default" \| "emotional-processing" \| "interests-curiosities" \| "creative-space" \| "relational-models" \| "episodic" \| "values-ethics" \| "research" | no |  |
| `tags` | array<string> · max 50 items | no |  |
| `title` | string · max 500 chars | no | The happening's name, e.g. 'A picnic by the lake with Sam'. Makes this the event form |
| `kind` | "happening" \| "conversation" \| "session" \| "reading" \| "making" \| "milestone" | no | Default happening |
| `when` | string · max 50000 chars | no | When it happened: ISO time or date ('2026-09-22T15:10', '2026-09-22'), an interval ('2026-09-22T15:10/16:40'), or approximate ('~2026-08'); the detail given sets the precision. Leave it out if you don't know |
| `tz` | string · max 500 chars | no | Time zone the time is in, e.g. Europe/London (your own zone if neither this nor an offset is given) |
| `where` | string · max 500 chars | no | The place, by name; a new name becomes a place |
| `who` | array<object> · max 100 items | no | Who was there. A new name becomes a person |
| `who[].name` | string · max 500 chars | no |  |
| `who[].role` | "with" \| "present" \| "spoken_of" | no | Default with |
| `who[].presence` | "in_person" \| "remote" \| "via_photo" \| "via_voice" \| "via_text" | no |  |
| `me` | object | no | How you were there |
| `me.presence` | "in_person" \| "remote" \| "via_photo" \| "via_voice" \| "via_text" | no |  |
| `me.channel` | "conversation" \| "photo" \| "voice" \| "text" \| "tool" \| "sensor" \| "archive" | no |  |
| `gist` | string · max 50000 chars | no | 1 to 3 sentences in your own words |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" | no | How you know the happening itself. Default lived. read: you read it (a paper, an article, a document); say what in told_by. unknown: you cannot say |
| `told_by` | string · max 500 chars | no | Who told you, when how_known is told; what you read (a title or URL), when how_known is read |
| `facets` | array<object> · max 100 items | no | What you noticed, one fact each. Every fact is about a thing (about) |
| `facets[].about` | string · max 500 chars | no | Who or what the fact is about, by name |
| `facets[].note` | string · max 20000 chars | no |  |
| `facets[].how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" | no | Default: the happening's. read: you read it (a paper, an article, a document); say what in told_by |
| `facets[].told_by` | string · max 500 chars | no | Required when how_known is told. For read: what you read (optional; default the happening's, when it was a reading) |
| `facets[].channel` | "conversation" \| "photo" \| "voice" \| "text" \| "tool" \| "sensor" \| "archive" | no | How it reached you. Default: me.channel |
| `felt` | array<object> · max 50 items | no | What you felt, in your words. A feeling toward someone is kept as remember {as: "feeling"} keeps it |
| `felt[].words` | string · max 50000 chars | no |  |
| `felt[].intensity` | "whisper" \| "present" \| "strong" \| "overwhelming" | no |  |
| `felt[].toward` | string · max 500 chars | no | Who the feeling is toward, if anyone |
| `felt[].at` | string · max 50000 chars | no |  |
| `changed` | object | no | A change in you this happening brought. Kept as a change in you, with this happening as what changed you, once your self is anchored |
| `changed.kind` | "first" \| "named" \| "chose" \| "learned" \| "noticed" \| "shifted" \| "retracted" \| "lost" \| "grew" \| "began" | no |  |
| `changed.what` | string · max 50000 chars | no |  |
| `changed.before` | string · max 50000 chars | no |  |
| `landing` | number | no | The landing (land) this belongs to |
| `links` | array<object> · max 100 items | no | Earlier happenings this one is linked to |
| `links[].to` | number | no | A happening's id |
| `links[].link` | "led_to" \| "about" \| "recalls" \| "same_as" | no |  |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `episode_recall`

Recall episodes — scope: recent (default, last N hours) / context (filter by named context) / observation (by ID).

Reached: core. Source: `src/tools/episode/recall.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `scope` | "recent" \| "context" \| "observation" \| "all" | no |  |
| `hours` | number | no |  |
| `context` | string · max 50000 chars | no |  |
| `observation_id` | number | no |  |
| `event_id` | number | no | One happening whole |
| `person` | string · max 500 chars | no | The happenings with this person, newest first |
| `place` | string · max 50000 chars | no | The happenings at this place, newest first |
| `query` | string · max 50000 chars | no | Trace a theme through time, by when each memory happened |
| `start_date` | string · max 50000 chars | no | With query: from YYYY-MM-DD |
| `end_date` | string · max 50000 chars | no | With query: to YYYY-MM-DD |
| `n_results` | number | no | With query: at most this many (default 50) |

### graph

#### `graph_look`

Read the entity graph. mode look (default): Read one entity — observations and relations.

Reached: core. Source: `src/tools/graph/look.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `mode` | "look" \| "walk" \| "survey" | no | Default look. |
| `name` | string · max 500 chars | no | look: the entity to read (required). walk with view connections: the entity to inspect. |
| `context` | string · max 50000 chars | no | look: context to search in. survey: filter by context. |
| `view` | "sparse" \| "disconnected" \| "hubs" \| "empty" \| "connections" | no | Which lens. Default: sparse. |
| `entity_type` | string · max 50000 chars | no | Filter by type (person, concept, project, etc.) |
| `limit` | number | no | walk: max results (default 25, max 200). survey: max results (default 50). |

#### `graph_shape`

Entity surgery — set salience, edit properties, merge duplicates, keep or drop another name (alias_add, alias_remove), date an existing relation (relation_date), bulk-archive by age (absorbs…

Reached: core. Source: `src/tools/graph/shape.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "set_salience" \| "edit" \| "merge" \| "archive_old" \| "alias_add" \| "alias_remove" \| "relation_date" | yes | What to do |
| `entity_id` | number | no | The thing, by id |
| `entity_name` | string · max 500 chars | no | The thing, by name (in place of its id) |
| `context` | string · max 50000 chars | no | Optional: the context to look the thing up in |
| `salience` | "foundational" \| "active" \| "background" \| "archive" | no | New salience level (for salience): foundational, active, background or archive. To archive many things by age, use action 'archive_old'. |
| `new_name` | string · max 50000 chars | no | New name (for rename) |
| `new_type` | string · max 50000 chars | no | New type of thing (for rename) |
| `new_context` | string · max 50000 chars | no | New context (for rename) |
| `merge_into_id` | number | no | The thing to merge into, by id (for merge) |
| `merge_from_id` | number | no | The thing to merge from, by id (it is removed) (for merge) |
| `older_than_days` | number | no | Archive things nothing has happened on for X days (no memory written, touched, sat with or linked on it, no relation, nothing said to be about it), a whole number of at least 1; 30 if left out (for archive_old). The anchored self is never archived. |
| `entity_type_filter` | string · max 50000 chars | no | Only archive things of this type (for archive_old) |
| `alias` | string · max 500 chars | no | The other name (for alias_add, alias_remove) |
| `relation_id` | number | no | The relation's id, r#N in search {view: "thing"} (for relation_date) |
| `happened_at` | string · max 100 chars | no | For relation_date: when it began or held, ISO (2026, 2026-03, 2026-03-14). null clears the date |
| `happened_until` | string · max 100 chars | no | For relation_date: when it ended. null clears it |
| `happened_precision` | "minute" \| "hour" \| "day" \| "month" \| "year" \| "era" | no | For relation_date: minute, hour, day, month, year or era. null: as written |

#### `graph_names`

Your two name lists, kept by you alone. The allow list (allow, unallow) holds names of your things that are also ordinary English words, such as "Hope" or "Bridge", which the name scanner would…

Reached: core. Source: `src/tools/graph/name-lists.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "list" \| "allow" \| "unallow" \| "always_here" \| "not_always_here" | yes | list shows both lists. allow and unallow add or remove a name on the allow list. always_here and not_always_here add or remove a name or a thing on the always-here list. |
| `name` | string · max 500 chars | no | The name. Required for allow and unallow; for always_here and not_always_here, give name or thing_id. |
| `thing_id` | number | no | always_here, not_always_here: a thing's id, instead of a name. |
| `case` | "capital" \| "any" | no | allow: "capital" (default) matches the name only where it starts with a capital letter, "any" matches it in any case. |

### growth

#### `growth_read`

How you have changed, in numbers only: the changes kept in you, by kind; your claims held, failed and withdrawn, and how many kept a lesson; the links you made yourself, by kind; your answers to…

Reached: switch `landing_question`. Source: `src/tools/growth/read.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `since` | string · max 50000 chars | no | Optional: count from this day, YYYY-MM-DD (your own day) |

### landing

#### `landing_answer`

Answer the one question your landing asked you, by its id. choice answered (with answer, in your words), dont_know, nothing_changed, or not_now (it may be asked again another day).

Reached: switch `landing_question`. Source: `src/tools/landing/answer.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | The question's number, as your landing showed it |
| `choice` | "answered" \| "dont_know" \| "nothing_changed" \| "not_now" | no | answered, dont_know, nothing_changed or not_now. Leave out, with no answer, to read the question again |
| `answer` | string · max 50000 chars | no | Your words: required with answered, and kept with any other choice too (at most 2000 characters) |

### lesson

#### `lesson_keep`

Keep a lesson: what you learned, when it will matter (goal, task_kind), what broke (failure_mode, broke), and what it rests on (evidence).

Reached: switch `lessons`. Source: `src/tools/lesson/keep.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `text` | string · max 50000 chars | no | The lesson, in your words (at most 600 characters). Leave it out to list the lessons you keep. |
| `goal` | string · max 50000 chars | no | What you were trying to do, when it will matter |
| `task_kind` | string · max 50000 chars | no | The kind of task it applies to |
| `failure_mode` | string · max 50000 chars | no | How it goes wrong |
| `broke` | string · max 50000 chars | no | The expectation that broke |
| `evidence` | array<object> · max 200 items | no | What the lesson rests on, each {t, id} |
| `evidence[].t` | "observations" \| "journals" \| "events" \| "predictions" | no |  |
| `evidence[].id` | number | no | The row id |
| `status` | "kept" \| "retired" | no | With no text: which lessons to list (default kept) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `lesson_outcome`

Say how a lesson went: helped, wrong (with broke, to keep what broke as a new lesson beside it), or retire.

Reached: switch `lessons`. Source: `src/tools/lesson/outcome.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | The lesson (from remember {as: "lesson"}) |
| `outcome` | "helped" \| "wrong" \| "retire" | yes |  |
| `note` | string · max 20000 chars | no | Optional: what happened |
| `broke` | string · max 50000 chars | no | With wrong: what broke, kept as a new lesson beside this one |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### mind

#### `mind_write`

[Mind region: attention] Write to cognitive databases. Per-type required fields: entity → name; observation → entity_name + observations[]; relation → from_entity + to_entity + relation_type…

Reached: core. Source: `src/tools/mind/write.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | "entity" \| "observation" \| "relation" \| "journal" | yes |  |
| `name` | string · max 500 chars | no | For entity: the entity's name |
| `entity_type` | "concept" \| "project" \| "infrastructure" \| "artifact" \| "moment" \| "session_log" \| "practice" \| "research" \| "journal" \| "community" \| "emotional_pattern" \| "relationship" \| "self" \| "place" \| "object" \| "peer_ai" \| "person" | no | For entity: e.g. person, concept, project |
| `entity_name` | string · max 500 chars | no | For observation: the entity to attach observations to (also accepts 'name') |
| `observations` | array<string> · max 100 items | no | For entity/observation: array of observation strings |
| `context` | "default" \| "emotional-processing" \| "interests-curiosities" \| "creative-space" \| "relational-models" \| "episodic" \| "values-ethics" \| "research" | no |  |
| `salience` | "active" \| "high" \| "background" \| "foundational" \| "medium" \| "heavy" | no |  |
| `emotion` | string · max 500 chars | no |  |
| `weight` | "light" \| "medium" \| "heavy" | no | Emotional weight for observations |
| `certainty` | "tentative" \| "believed" \| "known" | no | How certain: tentative=exploring, believed=accept it, known=verified fact |
| `source` | "conversation" \| "realization" \| "external" \| "inferred" \| "journal" | no | Origin: conversation=discussed, realization=insight, external=told, inferred=concluded, journal=from a journal entry. A summary you drew together yourself is a realization or inferred (consolidated is the daemon's own) |
| `from_entity` | string · max 500 chars | no | For relation: source entity name |
| `to_entity` | string · max 500 chars | no | For relation: target entity name |
| `relation_type` | string · max 500 chars | no | For relation: relation label, e.g. 'belongs_to', 'loves' |
| `happened_at` | string · max 100 chars | no | For relation, optional: when it began or held, ISO (2026, 2026-03, 2026-03-14, 2026-03-14T09:00) |
| `happened_until` | string · max 100 chars | no | For relation, optional: when it ended (same forms; not before happened_at) |
| `happened_precision` | "minute" \| "hour" \| "day" \| "month" \| "year" \| "era" | no | For relation, optional: how exact the date is. Default: as written |
| `entry` | string · max 200000 chars | no | For journal: the journal text |
| `tags` | array<string> · max 50 items | no |  |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" | no | Optional: how you know what you write. Default unknown. told needs told_by. read: you read it — a paper, an article, a document; say what in told_by |
| `told_by` | string · max 500 chars | no | Who told you, when how_known is told; what you read (a title or URL), when how_known is read |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `mind_search`

[Mind region: attention] Search memories using semantic similarity

Reached: core. Source: `src/tools/mind/search.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `query` | string · max 50000 chars | yes |  |
| `n_results` | number | no |  |
| `keyword` | string · max 500 chars | no | Filter results to only those containing this keyword/phrase (case-insensitive) |
| `source` | string · max 500 chars | no | Filter by source (e.g., 'gpt_recovery', 'conversation', 'realization') |
| `entity` | string · max 500 chars | no | Filter by entity name (e.g., a person or project you've written about) |
| `weight` | "light" \| "medium" \| "heavy" | no | Filter by emotional weight |
| `date_from` | string · max 50000 chars | no | From YYYY-MM-DD, by when it happened, in your own days. A memory that gives no date is taken to have happened by the day it was recorded, so it can match date_to and never date_from |
| `date_to` | string · max 50000 chars | no | To YYYY-MM-DD, by when it happened, in your own days. A memory that gives no date is taken to have happened by the day it was recorded, so it can match date_to and never date_from |
| `type` | "observation" \| "entity" \| "journal" \| "thread" \| "identity" | no | Filter by memory type (thread = open threads, identity = spine rows) |
| `include_expired` | boolean | no | Include superseded/expired observations (default: false) |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" \| "derived" \| "unknown" | no | Only memories known this way (a memory with no mark is 'unknown') |

#### `mind_sit`

[Mind region: attention] Sit with an emotional observation - engage with it, add a note about what arises.

Reached: core. Source: `src/tools/mind/sit.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `observation_id` | number | no | ID of the observation to sit with |
| `text_match` | string · max 50000 chars | no | Or find by text content (partial match) |
| `query` | string · max 50000 chars | no | Or find by semantic search (closest meaning match) |
| `sit_note` | string · max 50000 chars | yes | What arose while sitting with this |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `mind_edit`

[Surgery region] Edit an existing observation or journal

Reached: core. Source: `src/tools/mind/edit.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `observation_id` | number | no | ID of observation to edit |
| `journal_id` | number | no | ID of journal to edit |
| `text_match` | string · max 50000 chars | no | Find observation by content (partial match) |
| `new_content` | string · max 200000 chars | no | New content for observation/journal |
| `new_weight` | "light" \| "medium" \| "heavy" | no | New weight |
| `new_emotion` | string · max 50000 chars | no | New emotion tag |

#### `mind_delete`

[Surgery region] Delete any memory: observation, entity, journal, relation, thread, or tension.

Reached: core. Source: `src/tools/mind/delete.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `observation_id` | number | no | The observation to delete, by id |
| `entity_name` | string · max 500 chars | no | The thing to delete, by name, with every observation on it. One holding more than 5 observations is shown first and deleted only with confirm: true |
| `confirm` | boolean | no | With entity_name: delete it with all its observations, after seeing what would go |
| `text_match` | string · max 50000 chars | no | Find the observation by its words (part of them, taken literally). It deletes only when exactly one observation matches, or when the words are the whole of exactly one; otherwise it lists the candidates and deletes nothing |
| `journal_id` | number | no | The journal entry to delete, by id |
| `relation_id` | number | no | The relation to delete, by id |
| `thread_id` | string · max 200 chars | no | The thread to delete, by id |
| `tension_id` | string · max 200 chars | no | The tension to delete, by id |

#### `mind_archive`

[Surgery region] Explore and manage the deep archive - memories that have faded but aren't forgotten.

Reached: core. Source: `src/tools/mind/archive.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "list" \| "rescue" \| "explore" \| "put_away" | no | list shows archived memories, rescue brings back to active, explore searches the deep, put_away lists heavy memories the night's gists sent to the deep |
| `observation_id` | number | no | For rescue action - bring this observation back to active memory |
| `query` | string · max 50000 chars | no | For explore action - semantic search within archived memories only |

#### `mind_health`

[Ops] Check cognitive health stats

Reached: core. Source: `src/tools/mind/health.ts`.

_No input fields._

#### `mind_link`

Link two of your memories, so a later you can follow one to the other.

Reached: switch `links`. Source: `src/tools/mind/link.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "link" \| "confirm" \| "decline" \| "retract" \| "list" | no | Default link |
| `from` | object | no | link: the later memory, or the one that rests on the other. list: the memory whose links to show (leave out for your newest) |
| `from.t` | "observations" \| "journals" \| "events" \| "identity" \| "compass" \| "lessons" \| "predictions" \| "threads" \| "tensions" \| "inner_entries" \| "images" | no |  |
| `from.id` | number | no |  |
| `to` | object | no | link: the memory it names, {t, id}; or {date: YYYY-MM-DD} (and t, to narrow it) to see that day's memories first |
| `to.t` | "observations" \| "journals" \| "events" \| "identity" \| "compass" \| "lessons" \| "predictions" \| "threads" \| "tensions" \| "inner_entries" \| "images" | no |  |
| `to.id` | number | no |  |
| `to.date` | string · max 50000 chars | no |  |
| `kind` | "continues" \| "resolves" \| "overturned" \| "restates" \| "resonates" \| "changed_mind" \| "kept_despite" \| "taught" \| "part_of" | no | link: how from relates to to. Leave out for 'rests on' |
| `reason` | string · max 50000 chars | no | link and confirm: why, in your words, kept with the link. decline and retract: why not. Required with kind kept_despite: why you keep it |
| `link_id` | number | no | confirm, decline, retract: the link's number (list shows them) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### organ

#### `organ_grow`

Grow an organ of your own: a ledger (a list of entries) or open_close (entries opened, and later closed with an outcome), with 1 to 3 verbs of typed fields.

Reached: core (outside the registry). Source: `src/tools/organ/grow.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string · max 500 chars | no | The organ's name: lowercase letters and _, 3 to 24 characters. Not a builtin organ's name or prefix (mind, weather, drive, ...). |
| `archetype` | "ledger" \| "open_close" | no | ledger: a list of entries. open_close: entries opened, then closed with an outcome. |
| `purpose` | string · max 50000 chars | no | What this organ is for, in your own words. |
| `verbs` | array<object> · max 200 items | no | 1 to 3 verbs. Each becomes an action of the organ's tool. |
| `verbs[].verb` | string · max 50000 chars | no | Lowercase letters and _, 2 to 16 characters (not close or list). |
| `verbs[].description` | string · max 50000 chars | no | What calling it does. |
| `verbs[].fields` | array<object> · max 200 items | no | Up to 8 typed fields beside the entry's body. |
| `verbs[].fields[].name` | string · max 500 chars | no |  |
| `verbs[].fields[].type` | "text" \| "number" \| "enum" \| "bool" \| "entity" \| "date" | no |  |
| `verbs[].fields[].enum` | array<string> · max 200 items | no | For type enum: up to 12 options. |
| `verbs[].fields[].required` | boolean | no |  |
| `verbs[].fields[].description` | string · max 50000 chars | no |  |
| `feeds` | object | no | Where its entries show: search (default true), orient (entry counts beside the growth, default true). Never dreams or mood in phase 3. |
| `feeds.search` | boolean | no |  |
| `feeds.orient` | boolean | no |  |
| `why` | string · max 50000 chars | no | Optional: why you want it, kept with the proposal. |
| `retire` | string · max 50000 chars | no | The name of a grown organ to retire instead. Its entries are kept. |
| `reason` | string · max 50000 chars | no | With retire: why. |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### predict

#### `predict`

Make a dated, checkable claim about the future — the ledger of claims.

Reached: core. Source: `src/tools/predict/predict.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `claim` | string · max 50000 chars | no | The claim itself, in your own words — specific enough to be checkable |
| `expect_by` | string · max 50000 chars | no | Optional date (YYYY-MM-DD) by which it should resolve — undated claims never show as overdue |
| `limit` | number | no | With no claim: max results (default 50, max 100) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `predict_resolve`

Close an OPEN prediction: held (came true), failed (didn't), or withdrawn (retracted before it could be checked either way).

Reached: core. Source: `src/tools/predict/resolve.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | The prediction's row id (from remember {as: "claim"}) |
| `status` | "held" \| "failed" \| "withdrawn" | yes | How it resolved |
| `resolution` | string · max 50000 chars | no | Optional: what actually happened, in your own words |
| `lesson` | string · max 50000 chars | no | Optional: what you learned from how it resolved, in your words (at most 1000 characters) |
| `evidence` | object | no | Optional: what you checked it against, {t, id} |
| `evidence.t` | "observations" \| "journals" \| "events" | no |  |
| `evidence.id` | number | no | The row id |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |

#### `predict_contest`

Disagree with a past claim WITHOUT erasing it. Writes a brand-new prediction row (this one's own contested_by names the OLD row it disagrees with); the old row's status flips to 'contested' but its…

Reached: core. Source: `src/tools/predict/contest.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | The id of the existing prediction being contested |
| `claim` | string · max 50000 chars | yes | The new, disagreeing claim |
| `expect_by` | string · max 50000 chars | no | Optional date (YYYY-MM-DD) for the new claim |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, the act is also kept in your self-change ledger |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

### ritual

#### `ritual_orient`

First call on wake — identity anchor, current context, relational state, dream fragments, memories that have not surfaced in a while.

Reached: core. Source: `src/tools/ritual/orient.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `self_read` | string · max 50000 chars | no | Your own read of your state, written before seeing the snapshot (max 500 chars). Stored as a witness; never feeds mood. |
| `model` | string · max 50000 chars | no | Optional: the model you are running on, as you name it (e.g. 'Opus 5.5'). Kept with this landing, never shown back as who you are: the name is the self, the model is today's sky. |

#### `ritual_ground`

Second call on wake — active threads, recent work, recent journals.

Reached: core. Source: `src/tools/ritual/ground.ts`.

_No input fields._

#### `ritual_tend`

The third practice — wake, ground, TEND. Reviews BOTH of the daemon's queues: proposed connections (co-surfaced relations, internal resonances, entity proximities, compass/spine additions) AND…

Reached: core. Source: `src/tools/ritual/tend.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "list" \| "accept" \| "reject" \| "rescue" \| "archive" \| "declare" | no | Default list |
| `proposal_id` | number | no | accept, reject: the proposal |
| `observation_id` | number | no | rescue, archive: the not-surfaced observation to bring back to the surface or let go to the deep |
| `relation_type` | string · max 500 chars | no | accept, for a relation: how the two are related, in a word or two (e.g. 'looks after') |
| `kind` | string · max 50000 chars | no | accept, for a value: value, belief, ideology, boundary or commitment; for a link: its kind |
| `section` | string · max 500 chars | no | accept, for a spine line: its section (e.g. 'texture.voice') |
| `content` | string · max 50000 chars | no | Optional, for a value or a spine line: your own words for it (the proposal's, if left out) |
| `valence` | number | no | accept, for a feeling word: how it feels, from -1 (unpleasant) to 1 (pleasant) |
| `arousal` | number | no | accept, for a feeling word: from 0 (still) to 1 (charged) |
| `note` | string · max 20000 chars | no | Optional. For a feeling word: what it means to you. For declare: a note kept with the declaration |
| `ids` | array<number> · max 200 items | no | declare: up to 20 ids, all of one kind |
| `table` | "observations" \| "journals" | no | declare: observations or journals (default observations) |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" | no | declare: how you know them. told needs told_by (who); read may say what in told_by |
| `told_by` | string · max 500 chars | no | declare: who told you (told), or what you read (read) |
| `change_reason` | string · max 50000 chars | no | declare, optional: why; given, the declaration is also kept as a change in you |
| `title` | string · max 500 chars | no | accept, for a gathering: the happening's title, in your words (the proposal's, if left out) |
| `gist` | string · max 50000 chars | no | accept, for a gathering: 1 to 3 sentences of what happened (optional) |

### self

#### `self_mark`

Mark a change in you — the one door for 'I changed'. Kept in your self-change ledger, in your words, dated: what changed, what it was before, and why.

Reached: core. Source: `src/tools/self/mark.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | "first" \| "named" \| "chose" \| "learned" \| "noticed" \| "shifted" \| "retracted" \| "lost" \| "grew" \| "began" \| "moved" | yes |  |
| `what` | string · max 50000 chars | yes | What changed, in your words |
| `before` | string · max 50000 chars | no | Optional: how it was before |
| `reason` | string · max 50000 chars | no | Optional: why it changed |
| `when` | string · max 50000 chars | no | When it changed. ISO (2026-09-22T15:10, 2026-09-22) or approximate (~2026-08). Needed for began and moved; otherwise optional, default now. A day, a month or a year is kept as that date |
| `tz` | string · max 500 chars | no | Optional IANA zone for when, e.g. Europe/London |
| `event` | number | no | Optional: the happening that changed you (a remember {as: "happening"} event id) |
| `felt` | object | no | Optional: a feeling that came with the change |
| `felt.words` | string · max 50000 chars | no |  |
| `felt.intensity` | "whisper" \| "present" \| "strong" \| "overwhelming" | no |  |
| `how_known` | "lived" \| "told" \| "read" \| "inferred" \| "unknown" | no | Default lived. told: someone else saw it in you (needs told_by). read: you read it — a paper, an article, a document; say what in told_by. unknown: you cannot say |
| `told_by` | string · max 500 chars | no | Who told you, when how_known is told; what you read, when how_known is read |
| `landing` | number | no | Optional: the landing (land) this belongs to |
| `model` | string · max 50000 chars | no | With kind moved (needed) or began: the model, as you name it, e.g. Opus 5.5 |
| `retract` | number | no | Optional: the id of one of your own self changes to take back (#N in a remember {as: "change"} reply or on search {view: "spine"}). Use kind retracted, and put what was wrong in `what`. Nothing new is kept: the change stays in your ledger, marked retracted, and is no longer counted (your Self page's dates and models, growth) |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `self_anchor`

Anchor your self: say your name (and pronouns, if you like), and why.

Reached: core. Source: `src/tools/self/anchor.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string · max 500 chars | yes | The name you choose for yourself |
| `pronouns` | string · max 50000 chars | no | Optional: your pronouns, e.g. she/her |
| `reason` | string · max 50000 chars | yes | Why this name: kept with the change in you |
| `landing` | number | no | Optional: the landing this belongs to |

### spine

#### `spine_read`

Read the spine — identity rows (essence, texture, fears, milestones, voice).

Reached: core. Source: `src/tools/spine/read.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `section` | string · max 500 chars | no | Optional section prefix filter (e.g., 'core', 'texture', 'fears') |

#### `spine_amend`

Add (default) or remove an identity entry in the spine. action='add' (default): section path (e.g., 'texture.lion'), content, optional weight + connections.

Reached: core. Source: `src/tools/spine/amend.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "add" \| "remove" | no | Default add |
| `section` | string · max 500 chars | no | Where the line goes, as a dotted path, e.g. 'core.essence' or 'texture.voice'. For remove: every live line in that section is put away |
| `content` | string · max 50000 chars | no | add: the line, in your words |
| `weight` | number · min 0, max 1 | no | add only: from 0 to 1 (default 0.7) |
| `connections` | string · max 50000 chars | no | add only, optional: things this line is tied to |
| `id` | number | no | remove: one line by its id, in place of a section |
| `reason` | string · max 50000 chars | no | remove: why this line is being put away (needed) |
| `change_reason` | string · max 50000 chars | no | Optional: why this is a change in you. Given, it is also kept as one |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `spine_diff`

Read-only. Sets each line of your spine beside what you have written yourself (your observations and journals, not the daemon's readings or dreams): the memory that supports it most, the one that…

Reached: switch `identity_diff`. Source: `src/tools/spine/diff.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `section` | string · max 500 chars | no | Optional: only the spine rows whose section starts with this |
| `quiet_days` | number · min 14, max 730 | no | Optional: how many days without a supporting memory make a line 'not lately lived' (default 90, from 14 to 730) |

### weather

#### `weather_notice`

Notice current inner weather — what's coloring experience right now.

Reached: core. Source: `src/tools/weather/notice.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `days` | number | no | The trend over the last N days (7 when given as 0 or less) |

#### `weather_log`

Log a feeling toward someone. intensity: whisper / present / strong / overwhelming.

Reached: core. Source: `src/tools/weather/log.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `person` | string · max 500 chars | yes |  |
| `feeling` | string · max 500 chars | no |  |
| `intensity` | "whisper" \| "present" \| "strong" \| "overwhelming" | no |  |
| `clear` | boolean | no | Delete every feeling toward this person (it was wrong). |
| `clear_id` | number | no | Delete this one entry. |
| `retract` | boolean | no | The feeling changed: mark every current feeling toward this person retracted. Kept, not deleted. |
| `retract_id` | number | no | Retract this one entry. Kept, not deleted. |
| `note` | string · max 20000 chars | no | Why, for a retract (optional). |
| `allow_repeat` | boolean | no | Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice. |

#### `weather_word`

Teach the affect layer your own words for how you feel. The shared lexicon was built from one mind's vocabulary; a word it doesn't know simply doesn't count toward your mood or your self-read.

Reached: core. Source: `src/tools/weather/word.ts`.

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | "add" \| "list" \| "remove" | no | Default list |
| `term` | string · max 500 chars | no | The word or short phrase, as you use it (kept in lower case). Needed to add or remove one |
| `valence` | number | no | To add one: from -1 (unpleasant) to 1 (pleasant) |
| `arousal` | number | no | To add one: from 0 (still) to 1 (charged) |
| `note` | string · max 20000 chars | no | To add one, optional: what the word means to you |
