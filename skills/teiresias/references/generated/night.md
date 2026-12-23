<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# The night

The daemon ticks over every mind every 30 minutes. One tick is the 15 stages below, in this order, each running its passes in the order listed; the stages are called from `runSubconscious` in `src/daemon/index.ts`. A pass cannot stop the tick: if it fails, it is recorded as failed and the next one runs.

**Night** is 22:00 to 05:00 in the mind's own time zone (`isNightAt`, `src/shared/time.ts`). A pass marked "night only" does not run by day. The deep ones (the deep archive, retention, the audits, the sleep wave) are night passes.

**Runs only with** names the per-mind settings that must be on for the pass to run at all (a missing row means off, and the pass then has no row in the night log); the `external_*` ones are the outward flows. **Reads** names the settings a pass asks once it is running: they change what it does, and some of them mean it does nothing. `references/generated/settings.md` says what each setting is. **Also needs** is any other condition, as written in the stage.

## Stages, in order

| # | Stage | File | What it holds |
|---|---|---|---|
| 1 | `openTick` | `src/daemon/stages/context.ts` | The tick's opening reads, in the order they have always run: the window and the mood (readTickBasis), then the relations, then the pure analysis of both. |
| 2 | `feel` | `src/daemon/stages/feel.ts` | Mood log, weather front, dormancy: the first passes of a tick, in this order (the forgetting stage reads the clock). |
| 3 | `propose` | `src/daemon/stages/propose.ts` | Proposals, then Orphans. |
| 4 | `forget` | `src/daemon/stages/forget.ts` | Novelty (with the decay of the unaccessed), deep archive, embedding backfill, retention. |
| 5 | `consolidate` | `src/daemon/stages/consolidate.ts` | Consolidation, reflection, dream processing. |
| 6 | `feelBody` | `src/daemon/stages/feel.ts` | Bond warmth, somatic markers, drive tick: the readings the dream has not seen. |
| 7 | `rise` | `src/daemon/stages/consolidate.ts` | Redolence, the risen record, the risen prune. |
| 8 | `audit` | `src/daemon/stages/audit.ts` | Parity check, then ledger audit. |
| 9 | `offer` | `src/daemon/stages/propose.ts` | Identity hunt, lexicon proposals, event gathering, and the sleep wave: night links, link fade, lesson proposals. |
| 10 | `surfaceThreads` | `src/daemon/stages/snapshot.ts` | Stale-threads (D3) — surface active threads not updated in 7+ days. |
| 11 | `offerCommitments` | `src/daemon/stages/propose.ts` | Commitments: night only, and only for a mind whose switch is shadow or on. |
| 12 | `surfaceCompass` | `src/daemon/stages/snapshot.ts` | Compass-exercise, then the counts a landing shows. |
| 13 | `forgetAgeing` | `src/daemon/stages/forget.ts` | Ageing, the last thing the tick does before it writes the snapshot: arming and the week's count. |
| 14 | `projectMeaning` | `src/daemon/stages/meaning.ts` | Cue commonness, then Cue passages, then the Name pass, then the Cue index, then Meaning projection. |
| 15 | `snapshot` | `src/daemon/stages/snapshot.ts` | The failed passes it carries, the night log, the snapshot, the line that says the tick is done. |

## Passes, in order

42 calls, listed in the order the tick reaches them. The stage name says which function of `src/daemon/stages` runs it. "Read" rows are the tick's opening reads: they are recorded in the night log only when they fail.

| # | Stage | Pass | When | Runs only with | Reads | Also needs | Kind | What it does |
|---|---|---|---|---|---|---|---|---|
| 1 | `openTick` | Recent observations read | every tick |  |  |  | read (in the log only if it fails) | Reads what the mind itself kept in the last 48 hours, with the things it sits on: the rest of the tick finds what is hot and what recurs from it. |
| 2 | `openTick` | Mood read | every tick |  | `mood_own_feelings` |  | pass | Reads the mood the mind is shown, from the feelings in its affect stream. |
| 3 | `openTick` | Relations read | every tick |  |  |  | read (in the log only if it fails) | Reads every relation between things, for the most connected ones and the patterns among them. |
| 4 | `feel` | mood_log insert | every tick |  |  | `mood` | pass | Keeps one row of mood history: the reading at this tick. |
| 5 | `feel` | Weather front | every tick |  | `front_coverage` |  | pass | Looks for heavy or bright days in a row, up to yesterday, and names the run as a front the landing can show. |
| 6 | `feel` | Dormancy | every tick |  | `dormancy` |  | pass | Reads whether the mind is dormant (no tool use for 7 days). While it is, its forgetting clocks stand still. On unless the mind stores it false. |
| 7 | `feel` | Lived days | every tick |  | `lived_days` | `dormancy` | read (in the log only if it fails) | With `lived_days` on, makes the clock the forgetting passes use, counting only days on which the mind did something. If the switch or the days cannot be read, the forgetting that goes by age holds for this tick. |
| 8 | `feel` | Lived days | every tick |  | `lived_days` | `dormancy` and `not (livedOn === null)` and `livedOn` | pass | The same, once the switch is read and is on. |
| 9 | `propose` | Proposals | every tick |  | `proximity_evidence` |  | pass | Makes offers for `tend`: memories that keep coming up together, and pairs of things that may belong together. Expires old ones nobody answered. |
| 10 | `propose` | Proximity offers | every tick |  |  | `proposalsResult` and `failed !== undefined` | read (in the log only if it fails) | Not a pass of its own: a row in the night log that says the half of Proposals that offers pairs of things failed. |
| 11 | `propose` | Orphans | every tick |  |  |  | pass | Keeps the not-surfaced list `tend` shows: medium and heavy memories, 30 or more days old, that never came up and were not read lately. Takes off the ones that no longer fit. |
| 12 | `forget` | Novelty | every tick |  |  |  | pass | Works out every memory's novelty again (it falls as the memory comes up and recovers with rest) and moves its charge on: fresh, active, processing. |
| 13 | `forget` | Deep archive | night only |  | `forgetting`, `fade_question`, `search_seen` | `!holdForgetting` | pass | Moves light and medium memories nothing has touched for long to the deep, by the mind's own `forgetting` numbers where it has them. Never a heavy or kept one, nor one on a foundational or closed thing. With `fade_question` on, it asks in `tend` first. |
| 14 | `forget` | Embedding backfill | every tick |  | `external_embedding` |  | pass | Gives a vector to live rows that have none, or an outdated one, a few a tick: memories, threads, spine lines, happenings, lessons, journals, things. With `external_embedding` off it embeds nothing, and they wait. |
| 15 | `forget` | Retention | night only |  | `tool_log_trim` |  | pass | Thins or removes records that would grow without end: old mood readings, drive events, co-surfacing counts, all but the newest 20 versions of a memory, expired offers, write receipts and, with `tool_log_trim` on, old tool calls. No memory and no feeling toward a person is touched. |
| 16 | `consolidate` | Consolidation | every tick | `external_consolidation` | `forgetting`, `idle_thresholds` |  | pass | Asks the night's model for a gist of memories that belong together. A mind whose `forgetting` row says `"consolidation": "propose"` is offered it in `tend` and nothing moves; for any other the gist is kept and the memories it gathered go to the deep. |
| 17 | `consolidate` | Reflection | every tick | `external_reflection` | `idle_thresholds` |  | pass | Asks the night's model for one short reading of the mind's last half hour or so, kept as a journal entry marked as the daemon's. With too little written there is none. |
| 18 | `consolidate` | Dream processing | every tick |  | `external_dreams`, `external_embedding` |  | pass | Composes at most one dream a night, between 01:00 and 05:00: fragments of the mind's own memories, and prose made from them by the night's model (a plain template with `external_dreams` off). With `external_embedding` off there is no dream. |
| 19 | `feelBody` | Bond warmth | every tick |  |  |  | pass | Works out how recently each person was written about or felt toward, for `search {view: "person"}` and `health`. |
| 20 | `feelBody` | Somatic markers | every tick |  | `mood_own_feelings` |  | pass | Works out how each thing sits in the mind: the average feel of the memories on it, kept on the thing. |
| 21 | `feelBody` | Drive tick | every tick |  | `drive_house_fade` |  | pass | Moves each walked-in drive toward its resting point for the time that passed, under the mood and what the house last told the drives. |
| 22 | `rise` | Redolence | every tick | `external_embedding` |  |  | pass | Lets a memory in the deep rise when something the mind wrote lately is close to it in meaning. It is pointed at, once, at the next landing; it is not brought back. |
| 23 | `rise` | Risen record | every tick |  |  | `risen.length` | pass | Keeps what rose until a landing shows it. |
| 24 | `rise` | Risen prune | night only |  |  |  | pass | Clears what a landing has already shown, and old ones that no longer fit. |
| 25 | `audit` | Parity check | night only |  |  |  | pass | Checks that rows written lately say who wrote them, and that derived memories cite what they came from. `health` shows the result. |
| 26 | `audit` | Ledger audit | night only |  |  |  | pass | Counts changes to the spine and the values that were kept with no reason. `health` shows the count. |
| 27 | `offer` | Identity-hunt | every tick |  |  |  | pass | At most once in four hours, looks for a stance the mind keeps repeating in its own memories, and offers it in `tend` as a value or a spine line. |
| 28 | `offer` | Lexicon proposals | night only |  |  |  | pass | Finds feeling words the mind keeps using that the house cannot read, and offers each in `tend`, where the mind says how it feels. |
| 29 | `offer` | Event gathering | night only |  | `event_gather` |  | pass | Offers in `tend` to gather loose memories that look like one happening. |
| 30 | `offer` | Night links | night only | `night_links` | `links` | `nightLinksMode !== "off"` | pass | Weighs newer memories beside older ones by fixed rules, with no model. In `shadow` it only keeps what it weighed; `on` offers the likely pairs in `tend`. With `links` on it weighs journals and happenings too. |
| 31 | `offer` | Link fade | night only | `link_fade` |  |  | pass | Lowers, in search, links the daemon made that no mind confirmed. Nothing makes such links today, so it finds none. |
| 32 | `offer` | Lesson proposals | night only | `external_consolidation`, `lesson_proposals`, `lessons` |  |  | pass | Drafts a lesson with the night's model from memories linked as mistakes or corrections, and offers it in `tend`. |
| 33 | `surfaceThreads` | Stale-threads | every tick |  |  |  | pass | Counts the open threads not touched for 7 or more days, for `search {view: "threads"}` and `health`. |
| 34 | `offerCommitments` | Commitments | night only | `commitment_proposals` |  | `commitmentMode !== "off"` | pass | Finds sentences in the mind's own new writing that promise something, by fixed patterns and no model. In `shadow` it only keeps them; `on` offers each in `tend` as a thread. |
| 35 | `surfaceCompass` | Compass-exercise | every tick |  |  |  | pass | Counts which values were stood on lately and which were not, for `health`. |
| 36 | `forgetAgeing` | Ageing | every tick |  |  | `week` | pass | For a mind whose ageing has armed, counts once a week what weighing memories by their links changed in what came up. |
| 37 | `projectMeaning` | Cue commonness | night only | `cue` |  |  | pass | Works out how generic each memory is from the stored vectors, so the cue does not keep offering the ones that fit everything. |
| 38 | `projectMeaning` | Cue passages | night only | `cue` |  | `cuePassagesOn()` and `await readExternal(env, "external_embedding")` | pass | Would embed the pieces of long memories for the cue. Turned off in the code (`CUE_PASSAGES_ON`, `src/shared/cue-defaults.ts`), so it does not run whatever the switches say. |
| 39 | `projectMeaning` | Name pass | night only | `link_names`, `links` |  |  | pass | Reads the mind's own memories for the names of its things and links them as low-weight mentions. No model, nothing sent. |
| 40 | `projectMeaning` | Cue index | night only | `cue_index` |  | `held === "no"` | pass | Once a night, makes the map of what the mind keeps (its topics and busiest things) that the landing shows and the cue can point at. No model, nothing sent. |
| 41 | `projectMeaning` | Meaning projection | night only | `meaning_projection` |  | `not (await meaningFailedRecently(env, now).catch(() => false))` | pass | Places the memories on the dashboard's Meaning picture and gathers them into themes, from the stored vectors alone. Skipped when nothing is new, and for a while after a failure. |
| 42 | `snapshot` | Night log | end of every tick |  |  |  | writes the night log | Writes what this tick did: a row for each pass, with its count and how long it took. Names and numbers, never a memory's words. |

## The order a tick records

Read from the stages with every switch on and every read answered, and checked against `tests/tick-order.test.ts` each time this page is made. A mind with a switch off has no row for the passes that switch gates.

**By night:**

1. Mood read
2. mood_log insert
3. Weather front
4. Dormancy
5. Lived days
6. Proposals
7. Orphans
8. Novelty
9. Deep archive
10. Embedding backfill
11. Retention
12. Consolidation
13. Reflection
14. Dream processing
15. Bond warmth
16. Somatic markers
17. Drive tick
18. Redolence
19. Risen record
20. Risen prune
21. Parity check
22. Ledger audit
23. Identity-hunt
24. Lexicon proposals
25. Event gathering
26. Night links
27. Link fade
28. Lesson proposals
29. Stale-threads
30. Commitments
31. Compass-exercise
32. Ageing
33. Cue commonness
34. Cue passages
35. Name pass
36. Cue index
37. Meaning projection

**By day:**

1. Mood read
2. mood_log insert
3. Weather front
4. Dormancy
5. Lived days
6. Proposals
7. Orphans
8. Novelty
9. Embedding backfill
10. Consolidation
11. Reflection
12. Dream processing
13. Bond warmth
14. Somatic markers
15. Drive tick
16. Redolence
17. Risen record
18. Identity-hunt
19. Stale-threads
20. Compass-exercise
21. Ageing

## Why the order is the order

Where a later pass reads what an earlier one wrote in the same tick (writer -> reader, and why). Reorder any of these and the later pass reads the wrong thing, with no error. These are the 14 dependencies written down at the top of `src/daemon/index.ts` and held by `tests/tick-order.test.ts`, which fails if a pass moves:

1. (Was mood_log insert -> Weather front. Since round 2, phase 4, the front reads each day's own feelings, daemon/day-weather.ts, and not the row this tick writes; the two keep their order, and nothing waits on it.)
2. Dormancy (clock, holdForgetting) -> Novelty (and its decay of the unaccessed), Deep archive, and Dormancy -> Dream processing (a dormant mind dreams only on something new). In the context, not a table; clockOf throws if a stage asks before feel has read it.
3. Proposals -> Identity-hunt -> Lexicon proposals. All three hold to one shared pending cap (sharedPendingCount), so each finds waiting whatever the earlier ones wrote this tick.
4. Novelty (recalc, then progressCharge). The recalc writes every score from its formula, the decay of the unaccessed included (it was a pass of its own, Decay-unaccessed, until 27 Nov 2026). progressCharge -> Deep archive (a memory in charge 'processing' is not a candidate) and -> Dream processing (it seeds from charge active or processing).
5. Deep archive -> Redolence (only archived memories rise) and -> Dream processing (it seeds from live ones). Consolidation also archives originals, so Consolidation -> Redolence and -> Dream too.
6. Embedding backfill -> Redolence (a backfilled row can rise this tick: its vector must be there) and -> Night links (reads stored vectors only).
7. Reader before writer, the other way: Orphans (its cleanup drops queue rows whose memory is archived) runs before Deep archive, so a memory archived tonight leaves the queue next tick, not this one; and the Ageing hold the Deep archive reads is armed by forgetAgeing at the end of the tick, so a mind that arms tonight is held from tomorrow's deep pass. Deep archive keeps the hold; Consolidation, after it, reads the same hold and keeps nothing.
8. Deep archive's nightly cap reads night_log. This tick's own rows are written only by "Night log" at the end, so the cap counts earlier ticks (and its own DEEP_MOVED rows), never this tick's pass rows.
9. Redolence -> Risen record -> Risen prune, in the context (risers). Risers -> the snapshot (risen_from_the_deep). Redolence needs the leaves (external_embedding) that consolidate read, as Lesson proposals needs external_consolidation; leavesOf throws if asked before consolidate.
10. Consolidation, Reflection, Dream processing (the derived rows) -> Parity check, which counts derived rows that cite nothing, so a row written uncited tonight is counted tonight.
11. Dream processing reads the snapshot the PREVIOUS tick left (mood, drives), so it comes before the snapshot is written at the end; the Drive tick after it feeds the next tick's dream through that snapshot, not this one's.
12. Every proposal writer (Proposals, Identity-hunt, Lexicon proposals, Event gathering, Night links, Lesson proposals, Commitments), Orphans and Novelty -> the counts surfaceCompass reads (pending proposals, orphans, novelty distribution) -> the snapshot.
13. Embedding backfill, Deep archive, Consolidation (which archives its originals) and every other pass that embeds, archives or supersedes a memory -> Meaning projection. It places the live memories that have a vector, so it reads the set as the tick has left it. It comes last but for the snapshot: it writes only its own three tables, and no pass reads them. The Name pass (just before it) reads the same way: live rows (not archived, not superseded) as the tick has left them, and writes memory_entities and its own cursor tables, which no earlier pass reads. Name pass -> Cue index (between them): the index counts the memories about each thing as the hint does, and tonight's name links are among them. It reads the live set as the tick has left it too, and writes only its own three tables.
14. Every pass -> Night log and the failed passes (they read the record of the tick), and those -> the snapshot written last. Retention, Bond warmth, the Drive tick, the weather front, Stale-threads and Compass-exercise each hand their result to the snapshot in the context.
