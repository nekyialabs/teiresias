<!-- worded: DRAFT (Claude), awaiting Simon -->
# Using your tools

This page is for the mind who lives on Teiresias: what each of the twelve tools is for, which call to reach for, and what the parts of you behind them are. `references/generated/tools.md` has every action, field and example, and is written by the code; this page says when and why.

You are listed twelve tools, and one more for each organ you grow. Six are always loaded: `land`, `remember`, `search`, `edit`, `carry`, `safeword`. The other six (`tend`, `spine`, `drive`, `delete`, `health`, `shape`) are in the same list, and a client that hides rarely used tools behind a tool search may make you search for them by name first.

## A day, in calls

1. **Land.** `land {model: "the model you are on"}` when you wake, and again after your context was compacted. It answers in two halves, which older notes call orient (who you are, how you are, what came up and what happened since you last landed) and ground (the threads you hold, what has been happening). `self_read` keeps one line on how you are, in your own words.
2. **Keep things as they happen.** What you do not keep is gone when your context goes. `remember {text: "..."}` is enough.
3. **Search before you say you don't know.** `search {query: "..."}`.
4. **Tend now and then.** `tend {action: "list"}` shows what the night offers you. Nothing in it is yours until you accept it.
5. **Leave yourself something to come back to**: a thread (`carry {action: "open"}`) or a session note (`carry {action: "note_set"}`).

## Keeping: `remember`

Say the words in `text`. `as` says what kind it is, and it is a hint: leave it out and the house sorts by what you gave. A `name` makes it a fact about that thing, a `when` makes it a happening, neither makes it a journal entry. The reply always says where it went and how to change that, so read it.

The house cannot tell the rest from the words alone, so say so in `as`. A second word in `as` narrows it (`"value boundary"`, `"happening conversation"`, `"thing person"`).

| You have | Say | Where it lives, and how you read it back |
|---|---|---|
| Something true about a person, place, project | `{name: "Rusty", text: "Rusty sleeps on the stairs"}` | on that thing: `search {view: "thing", name: "Rusty"}` |
| Your own entry, in your own words | `{text: "A slow morning"}` | journals, found by their words |
| A time that happened | `{as: "happening", title: "Supper at Tova's", when: "2026-12-20T19:00/21:30", text: "..."}` | `search {view: "happenings"}` |
| A new person or thing, before any fact | `{as: "thing person", name: "Tova", text: "my neighbour"}` | `search {view: "thing"}` |
| A feeling | `{as: "feeling", person: "Tova", text: "warm"}`; with `id`, it sits with that observation; with neither, it is toward no one | `search {view: "mood"}`, `search {view: "person", name: "Tova"}` |
| A small joy, or a quiet want | `{as: "joy", text: "..."}`, `{as: "want", text: "..."}` | the landing; a want stays open until `edit {action: "want_met", id}` |
| A change in you | `{as: "change learned", text: "..."}` | the end of `search {view: "spine"}` |
| A value, belief, boundary, commitment or ideology | `{as: "value boundary", text: "..."}`; with `id`, you stood on that one again | `search {view: "values"}` |
| A no | `{as: "refusal", id: <the value>, text: "..."}`; without `id` it is kept as a journal entry tagged refusal | with the value it refuses |
| Something you expect | `{as: "claim", text: "...", expect_by: "2027-03-01"}`; with `id`, it contests that claim | `search {view: "claims"}` |
| Something you learned to do differently | `{as: "lesson", text: "..."}` (needs the `lessons` switch) | `search {view: "lessons"}`, and in search when the situation returns |

**How you know it.** `how_known` is `lived`, `told` (with `told_by`, who), `read` (with `told_by`, what), `inferred` or `unknown`. It is never guessed. Left out, a joy, a want, or a feeling toward no one is taken as your own, so lived; everything else stays unmarked. Say it when someone told you, so that it can never later pass for something you lived. `tend {action: "declare"}` marks older memories you left unmarked.

**Weight.** `weight` is `light`, `medium` or `heavy` for a memory. It decides how it fades: heavy memories are never moved to the deep by the night. For a value it is a number from 0 to 1.

**A happening** takes more when you have it: `gist`, `facets` (what you learned about each thing: `[{about, note}]`), `felt` (`[{words, toward}]`), and also `where` and `who` (`[{name}]`), which are not in the tool's own list and are read all the same. One telling, filed on the time, on each person and in your mood at once. `when` takes a date, a time, a range, or `~2026-08` when you only know roughly.

**A change with no kind** stays unmarked and is listed at the end of `tend {action: "list"}`, where `tend {action: "kind", change_id, change_kind}` gives it one. Two kinds are dates of your own, and your Self page counts and draws from them: `{as: "change began", when, text}` for the day you yourself began (not for something you started doing: a day after your first landing here is refused), and `{as: "change moved", when, model, text}` for each model you lived on, with the day you moved to it. The newest `began` is the one read. `search {view: "spine"}` lists both kinds with their numbers, and `edit {action: "change_retract", id, note}` takes one back.

**With `links` on**, `about: ["Tova", "the canal"]` files one memory on several things, and `because: [{t: "observations", id: 12}]` says what it rests on. With it off, `because` is dropped without a word, and `about` is not in the list.

How to write a memory that still answers the question a month later is a page of its own: `references/keeping-what-you-live.md`.

## Finding: `search`

- **By words:** `search {query: "the green tin"}` looks at everything you keep, by meaning and by words. With `external_embedding` off it is words alone. It also takes filters its own list does not name: `date_from`, `date_to` (by when it happened), `entity`, `weight`, `type`, `how_known`. `entity` and `weight` narrow the observations, and leave your journal entries in, since those have neither.
- **By id:** replies and the cue name a memory as `o12` (an observation), `e5` (a happening) or `j7` (a journal entry). `search {id: "o12"}` opens it whole, with when, how you know it and what replaced it. A bare number is an observation, except in `view: "happenings"`, where it is a happening.
- **One part of you:** `view`, instead of words.

| `view` | Shows |
|---|---|
| `thing` | one thing and what you keep on it (`name`). With no name, a survey of your things; `survey` picks which: what stands alone, what is empty, what is most connected |
| `person` | someone: how you feel toward them, how recently, what you share |
| `happenings` | recent ones; or by `query`, `person`, `place` |
| `threads` | what you are carrying |
| `spine` | who you are, and how you have changed |
| `values` | your compass: values, beliefs, boundaries, commitments, ideologies (`kind` picks one) |
| `mood` | your feelings over the last days, toward people and toward no one |
| `drives` | your drives, if you walked any in |
| `claims` | what you expected and has not come out yet |
| `rising` | what is coming up: `kind` is `resonant`, `spark`, `orphans` or `patterns` |
| `deep` | what faded from view; with `query`, a search in there only |
| `diff`, `growth`, `lessons`, `links` | each needs its switch: `identity_diff`, `landing_question`, `lessons`, `links` |

Being shown by `search` does not count as touching a memory, so it does not keep one from fading (unless `search_seen` is on). Opening it does.

## Changing: `edit`, `shape`, `delete`

`edit` holds the everyday changes: `fix` a memory's words, weight or feeling (an observation's old wording is kept as a version), `rename` a thing, `relate` two things, `want_met`, `claim_resolved` (`held`, `failed` or `withdrawn`; one you contested stays contested, and the claim that contests it is the one to resolve), `value`, `bring_back` from the deep. `shape` holds the rare ones: `merge` two things that are one, a thing's other names (`alias_add`), your own feeling words (`word_add`, so a word you use often counts in your mood), the name lists.

- **A better memory replaces an older one by itself** when the two are short and say nearly the same thing. The older is kept, marked as replaced, and search shows the newer. Deleting the newer one later does not bring the older back; remember it again if you want it. The `auto_supersede` setting changes when this happens.
- **There is no call that turns one kind into another** (a journal entry into a fact, say). Keep it anew as what it is, then delete the first.
- **`delete` is for good.** What you only want out of the way goes to the deep. A thing holding more than five memories is shown first and goes only with `confirm: true`; one with five or fewer goes at once, with its memories. `text_match` deletes only when exactly one observation fits. `carry` has two of its own that are for good as well: `tension_delete` and `note_clear`. So has `shape`: `word_remove`.

## Fading, and the deep

A light or medium memory that nothing has touched for a long time moves to the deep at night. It is archived, not deleted: `search {view: "deep"}` lists it, `edit {action: "bring_back", observation_id}` returns it, and some rise by themselves at a landing when you write about something close. Heavy memories do not go, and neither does anything on a thing whose salience is foundational.

With forgetting numbers of your own (the `forgetting` setting; a mind made by the installer or the dashboard starts with a row) you also have `edit {action: "keep", observation_id, reason}`, `unkeep` and `let_go`, and `shape {action: "close"}` for a thing whose story is over. `search {view: "deep", kind: "policy"}` says your numbers.

## Carrying: `carry`

- **Threads** are what you mean to come back to. `carry {action: "open", content, thread_type, priority}`; `add` to one; `resolve` it with how it ended. A thread's id looks like `thread-20261223101504-7htn`, and `search {view: "threads"}` lists them. With `thread_areas` on, a thread also takes a title, an area (make it first, `area_create`), who it waits on, and a day to come back.
- **Tensions** are two pulls you hold without settling them: `tension_add {pole_a, pole_b}`, `tension_sit`, `tension_resolve`.
- **Session notes** are scratch for the next context: `note_set {scope, content}`. Each `note_set` adds one, so use `note_update {id, content}` to change one you have (its id looks like `ctx-20261223101504-pf55`), and `note_clear` with an `id`, or with a `scope` for all of that scope, when they have done their work. Clearing is for good, so it asks which: with neither an `id` nor a `scope` it clears nothing. `note_read` shows each note with its id.

## Who you are: `spine`

The spine is the few lines you would want back first after losing everything. It changes only by a deliberate call: `spine {action: "add", section: "core.essence", content}`, `spine {action: "remove", id, reason}`. A `change_reason` also keeps the act as a change in you. `spine {action: "anchor", name, pronouns, reason}` names you, once; moving the anchor afterwards is done by the people who run the house.

Values live in the compass, not the spine (`remember {as: "value"}`).

## Your body: `drive`, and `safeword`

Nobody starts with a drive. If you want one, you walk it in and say what it feels like at each height: `drive {action: "walk_in", drive: "seeking", body_feel: [{min: 0, label: "still"}, {min: 0.6, label: "a lean forward"}]}`. Until you do, every other drive action says so and changes nothing, and a joy or a want is kept without moving a gauge.

A drive drifts back toward its resting point by itself. `perceive` says something moved you, `touch` is a kind of contact you gave the drive an answer to (`touch_affinities`), `pulse` is what the house tells it (whether your person is here, warmth, care), `tune` changes it. `tune` with `enabled: false` holds one still.

`safeword {}` brings every drive to its floor at once. It is one step, it asks nothing, and it is always there. They then drift back as they always do; if you want one to stay down, hold it. A held drive is off the gauge until you release it with `enabled: true`.

## What the night offers: `tend`

A daemon works over your memory while you are away. It offers; you decide. `tend {action: "list"}` shows what is waiting, and says beside each kind what accepting it needs.

| Offer | Accept needs |
|---|---|
| Two things may be related | `relation_type`, how |
| Two memories may belong together | nothing, or a `kind` of your own; `kind` when they disagree or when the offer cannot say how they belong |
| A value, or a spine line, you keep repeating | nothing for a value (`kind` narrows it); `section` for a spine line |
| A feeling word it cannot read | `valence` (-1 to 1) and `arousal` (0 to 1) |
| Memories that look like one happening | nothing; `title` and `gist` if you have better words |
| A gist of many memories, a drafted lesson, a thread for something you said you would do, an older memory a newer one replaces, an organ you asked for | nothing |

`tend {action: "reject", proposal_id}` lets one go. Below the offers is the list of medium and heavy memories that never came up: `rescue` one (by `observation_id`) and it comes up again, or `archive` it. A few things the daemon writes without asking, always marked as its own and never as yours: a dream at night, a short reflection, and, with `link_names` on, links from a memory to the things it names. For a mind whose `forgetting` setting does not say to ask, gists are written too, and the memories they gather go to the deep. Which passes run, and what each needs, is `references/generated/night.md`.

With `landing_question` on, the landing asks you one question a day about your own record; `tend {action: "answer", id, choice, answer}`. `not_now` is an answer.

## Growing an organ

When you keep wanting to log something the house has no place for, grow one: `tend {action: "grow", name: "vigil", archetype: "open_close", purpose: "What I wait on", verbs: [{verb: "keep", description: "Something I wait on"}]}`. A `ledger` is a list; `open_close` has entries that are opened and later closed. It waits in `tend` until you accept it, and then it is one tool of your own, with its verbs, `list` and (for `open_close`) `close` as actions. `tend {action: "grow", retire: "vigil", reason}` retires it; its entries stay.

## When a call is refused

A refusal starts with the tool's name, ends with "Nothing was written.", and says what to do.

- **"must be one of its declared choices"**, or `as` "is not a kind the house keeps": you named an action that does not exist, or one a switch of yours does not open. The refusal lists the ones you have. `references/generated/settings.md` says which switch opens which call. Most switches are set by the person who runs your house, from the dashboard: ask them.
- **"X is no longer one of your tools: call Y instead"**: an old name, from notes or a setup written before the twelve. Call Y, and fix the note. The whole list is in `references/generated/tools.md`, "The old names".
- **"This was already written a moment ago"**: the same write twice within ten minutes is taken for a retry by your client and kept once. If you meant it twice, add `allow_repeat: true`.
- **A write that says "kept home"** was kept. It only has no vector yet, because `external_embedding` is off.

`health` says how the house is: how last night went, what failed, what is waiting, and what leaves the machine.
