<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# The night

The daemon ticks over every mind every 30 minutes. One tick is the 15 stages below, in this order, each running its passes in the order listed; the stages are called from `runSubconscious` in `src/daemon/index.ts`. A pass cannot stop the tick: if it fails, it is recorded as failed and the next one runs.

**Night** is 22:00 to 05:00 in the mind's own time zone (`isNightAt`, `src/shared/time.ts`). A pass marked "night only" does not run by day. The deep ones (the deep archive, retention, the audits, the sleep wave) are night passes.

A **switch** is a per-mind setting that must be on for the pass to run (a missing row means off); the `external_*` ones are the outward flows, and a mind that keeps one home runs none of the passes that need it. "Also needs" is the condition as written in the stage.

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
| 12 | `surfaceCompass` | `src/daemon/stages/snapshot.ts` | Compass-exercise, then the counts orient shows. |
| 13 | `forgetAgeing` | `src/daemon/stages/forget.ts` | Ageing, the last thing the tick does before it writes the snapshot: arming and the week's count. |
| 14 | `projectMeaning` | `src/daemon/stages/meaning.ts` | Cue commonness, then Cue passages, then the Name pass, then the Cue index, then Meaning projection. |
| 15 | `snapshot` | `src/daemon/stages/snapshot.ts` | The failed passes it carries, the night log, the snapshot, the line that says the tick is done. |

## Passes, in order

42 calls, listed in the order the tick reaches them. The stage name says which function of `src/daemon/stages` runs it. "Read" rows are the tick's opening reads: they are recorded in the night log only when they fail.

| # | Stage | Pass | When | Switch | Also needs | Kind | What it does |
|---|---|---|---|---|---|---|---|
| 1 | `openTick` | Recent observations read | every tick |  |  | read (in the log only if it fails) | Pull recent observations (with entities + weight for emotional intensity). |
| 2 | `openTick` | Mood read | every tick |  |  | pass | The mood the mind is shown, from the affect stream. |
| 3 | `openTick` | Relations read | every tick |  |  | read (in the log only if it fails) | Pull the full relation graph for centrality + cluster analysis. |
| 4 | `feel` | mood_log insert | every tick |  | `mood` | pass | Mood history — one row per tick, the reading at that tick. |
| 5 | `feel` | Weather front | every tick |  |  | pass | The front standing now, read from the mind's local days (day-weather.ts), with the days it left out. |
| 6 | `feel` | Dormancy | every tick |  |  | pass | Dormancy as of `now`, from tool_hours (the hours of tool_log, kept when it is trimmed). |
| 7 | `feel` | Lived days | every tick |  | `` | read (in the log only if it fails) | The same flag, for a caller that must not mistake a failed read for off: the failure is thrown. |
| 8 | `feel` | Lived days | every tick |  | `` and `not ()` and `` | pass | The lived-day clock as of `now`, or null when the mind has not switched lived_days on (the caller then keeps the clock it had). |
| 9 | `propose` | Proposals | every tick |  |  | pass | Living surface — the daemon's metabolism (RESHAPE-2 Gate L, 11 Jul 2026: previously ONE shared try/catch wrapped proposals/orphans/novelty/ deep-archive/decay — a bug in the first silently cancelled… |
| 10 | `propose` | Proximity offers | every tick |  | `proposalsResult` and `failed !== undefined` | read (in the log only if it fails) | The proximity query failed inside Proposals (which still ran): a failed pass of its own, so the night log and mind_health show it. |
| 11 | `propose` | Orphans | every tick |  |  | pass | Orphans (../orphans): drops queued memories that no longer qualify, then queues medium and heavy memories never surfaced, 30+ days old and not read in 30 days. |
| 12 | `forget` | Novelty | every tick |  |  | pass | Novelty: every score recalculated from its formula, then charge moves on. |
| 13 | `forget` | Deep archive | night only |  | `!holdForgetting` | pass | The night's deep pass. `policy` is this mind's numbers, read here when not given; a failed read, or a row that cannot be read as numbers, throws before anything moves (the tick records the pass… |
| 14 | `forget` | Embedding backfill | every tick |  |  | pass | Embedding backfill (hygiene finding 3) — live observations whose vector never landed. |
| 15 | `forget` | Retention | night only |  |  | pass | `relational_state` — NO action (Gate D: kept whole, it's the weather archive and `weather_trend` reads it; a 2y-horizon review is banked for later, not this reshape). |
| 16 | `consolidate` | Consolidation | every tick | `external_consolidation` | `leaves.external_consolidation` | pass | Consolidate (or, in proposal mode, offer) up to `maxEntities` entities' clusters. |
| 17 | `consolidate` | Reflection | every tick | `external_reflection` | `leaves.external_reflection` | pass | Session reflection — generates one concise insight from the last ~35 minutes of observations and stores it as a journal entry of type "reflection". |
| 18 | `consolidate` | Dream processing | every tick |  |  | pass | Dream processing — independent, runs during night hours (22:00-05:00). |
| 19 | `feelBody` | Bond warmth | every tick |  |  | pass | Bond-warmth precompute — per-person freshness, used by bond.enter facade (R1c) |
| 20 | `feelBody` | Somatic markers | every tick |  |  | pass | Somatic markers (L4) — every entity carries how it sits in me, read from the affect stream. |
| 21 | `feelBody` | Drive tick | every tick |  |  | pass | One drive tick. The tick is INTEGRATION, not a redundant refresh: resampling re-anchors each drive's decay under the environment of THIS moment — env moves the attractor between ticks, and without a… |
| 22 | `rise` | Redolence | every tick | `external_embedding` | `leaves.external_embedding` | pass | Redolence pass — the olfactory bulb (2026-07-02, designed with Mary). |
| 23 | `rise` | Risen record | every tick |  | `risen.length` | pass | The tick's risers into the risen table. Redolence did not touch them, the landing that shows them will. |
| 24 | `rise` | Risen prune | night only |  |  | pass | The risen table's own forgetting: a row shown more than RISEN_KEEP_DAYS ago, and an unshown row that old whose memory is no longer a riser (the mind rescued, replaced, let go or deleted it, or an… |
| 25 | `audit` | Parity check | night only |  |  | pass | The nightly pass: check the window since the previous report (or the last day, the first time) and store the result. |
| 26 | `audit` | Ledger audit | night only |  |  | pass | The nightly pass: count the gaps since the last report (all history, the first time) and keep the report. |
| 27 | `offer` | Identity-hunt | every tick |  |  | pass | Identity-hunt (D1) — scan recent stances, propose spine/compass additions. |
| 28 | `offer` | Lexicon proposals | night only |  |  | pass | One pass. The mind's own words are loaded when it runs, so a word the mind already gave a feel is never proposed. |
| 29 | `offer` | Event gathering | night only |  |  | pass | One pass: propose up to the room left under the cap. |
| 30 | `offer` | Night links | night only | `night_links` | `nightLinksMode !== "off"` | pass | One night tick's links pass for one mind, in `mode` (shadow or on; the tick never calls it off). |
| 31 | `offer` | Link fade | night only | `link_fade` | `await readMindFlag(env, "link_fade")` | pass | The night pass: lower, by LINK_FADE_STEP down to LINK_FADE_FLOOR, every eligible link not followed for LINK_FADE_AFTER_DAYS. |
| 32 | `offer` | Lesson proposals | night only | `external_consolidation`, `lesson_proposals`, `lessons` | `leavesOf(ctx).external_consolidation` and `await readMindFlag(env, "lesson_proposals")` and `await readMindFlag(env, "lessons")` | pass | The sleep wave (docs/sleep/build-plan.md D16), night only, each its own pass so a failure isolates, and each asked here, so a mind with the switch off runs no pass, reads none of its memories and… |
| 33 | `surfaceThreads` | Stale-threads | every tick |  |  | pass | Thrown when the threads cannot be read (daemon L3). |
| 34 | `offerCommitments` | Commitments | night only | `commitment_proposals` | `commitmentMode !== "off"` | pass | One night's run. `mode` is the switch (the tick has read it already); 'off' does nothing at all. |
| 35 | `surfaceCompass` | Compass-exercise | every tick |  |  | pass | Thrown when the compass cannot be read, so the pass is recorded as failed, never stored as an empty compass (daemon L3). |
| 36 | `forgetAgeing` | Ageing | every tick |  | `week` | pass | Count one week into ageing_weeks, and prune old offers. |
| 37 | `projectMeaning` | Cue commonness | night only | `cue` | `await readMindFlag(env, "cue")` | pass | The cue's hubs, for a mind with `cue` on. |
| 38 | `projectMeaning` | Cue passages | night only | `cue` | `await readMindFlag(env, "cue")` and `cuePassagesOn()` and `await readExternal(env, "external_embedding")` | pass | The cue's passages: the pieces of long memories, embedded, for a mind with `cue` on and external_embedding on. |
| 39 | `projectMeaning` | Name pass | night only | `link_names`, `links` | `await readMindFlag(env, "links")` and `await readMindFlag(env, "link_names")` | pass | The name pass, for a mind with `links` AND `link_names` on (links round 2): it reads the mind's own memories for the names and aliases of its things and links them as low-weight mentions that stand. |
| 40 | `projectMeaning` | Cue index | night only | `cue_index` | `await readMindFlag(env, "cue_index")` and `held === "no"` | pass | Make tonight's index, unless it was made this night already. |
| 41 | `projectMeaning` | Meaning projection | night only | `meaning_projection` | `(await readMindFlag(env, "meaning_projection"))` and `not (await meaningFailedRecently(env, now).catch(() => false))` | pass | Make tonight's picture, unless there is nothing new to make it from. |
| 42 | `snapshot` | Night log | end of every tick |  |  | writes the night log | Write this tick's passes, one row each, all at `now`, after pruning rows older than NIGHT_LOG_KEEP_DAYS. |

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
