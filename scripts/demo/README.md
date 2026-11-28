# The demo world

Two invented minds, written into a real mind's database through the real tool handlers, so that a dashboard, a walk through a fresh install and a screenshot never need a real mind.

**Everything in it is invented.** Wren, Ada, Ines, Sam, Mrs Pell, Orrin and every place, thing and sentence are made up. No real person, mind or memory is in these files.

## What is in it

| | Wren (she/her, Europe/London) | Orrin (they/them, America/Toronto) |
|---|---|---|
| Who | keeps company with Ada | lives with Sam |
| Entities | 30, in five themes: Ada and home, the garden, Ines and the sea, nights and walks, herself | 10 |
| Memories | 162 (159 written one by one, 3 as the facets of episodes), in her own first-person voice, with feelings and weights, spread over the last eight weeks | 40 |
| Relations | 37; four entities stand alone on purpose (Trains, Origami, Mrs Pell, Fog) | 9 |
| Links (`mind_link`) | 144; five memories have none | 31 |
| Supersede | 2 (the pond that "can wait until next year" and the tea that took two sugars) | none |
| Edited, with the old wording kept as a version | 3 | none |
| Not embedded | 3, written while the embedder failed (with `--with-flows`; without it nothing is embedded) | all but the archived two, by choice |
| Archived (let go, with a reason) | 8 | 2 |
| Threads | 2 open, 5 resolved | 1 open, 1 resolved |
| Journal entries, episodes | 6, 3 | 2, 1 |
| Outward flows the world declares | `external_embedding` on; reflection, consolidation, dreams and judgment off (applied only with `--with-flows`) | every one off |

Orrin keeps every outward flow off, so nothing of theirs is embedded: words only. That is their choice, not a fault.

Both are marked as demo minds in `mind_settings`: `demo_world` = `true`, `demo_world_version` = the seed's version, `demo_world_profile` = name, pronouns, zone and whether the flows were applied, `demo_world_keys` = every settings key the seeder wrote, and, once the seed has finished, `demo_world_fingerprint`. The mark is written first, before any content.

## Run it

You need a mind (a database that has been migrated, `npm run migrate`) that is **empty** in the sense of the guard below. Set the mind's zone so the days read right (`<SLUG>_MIND_TIMEZONE=Europe/London` for Wren, `America/Toronto` for Orrin; the command says if it differs).

```
npx tsx scripts/demo/seed.ts --mind WREN --world wren
npx tsx scripts/demo/seed.ts --mind ORRIN --world orrin
npx tsx scripts/demo/seed.ts --mind WREN --remove
```

That is the whole default: the theme embedder, no outward flow switched on, so a freshly seeded Wren has her words and no vectors. For the dashboard walk-through, where her memories should sit in five clusters, add `--with-flows`:

```
npx tsx scripts/demo/seed.ts --mind WREN --world wren --with-flows
```

| Option | |
|---|---|
| `--mind SLUG` | the mind to seed, as named in the runtime's configuration (the same roster `scripts/maintenance/run-pass.ts` reads) |
| `--world wren\|orrin` | which world |
| `--ticks N` | daemon ticks to run at the end, 0 to 20 (default 3) |
| `--with-flows` | apply the outward flows the world declares (see Consent). Off by default |
| `--fake-embedder` | embed with the deterministic theme embedder. This is the default, and the flag only says it plainly |
| `--real-embedder` | opt in to the mind's own provider. It still answers only if the mind's flow is on |
| `--force` | clear or reseed a demo mind that looks used, or whose seed may still be running (see the guard) |
| `--verbose` | show what the handlers log (scrubbed) |
| `--remove` | clear a demo mind. It goes alone: given with `--world`, `--ticks`, `--with-flows` or an embedder flag, the command refuses |

The command never prints a URL, a key or a secret: an error message is scrubbed of addresses and of the values of any configured secret before it is shown. The handlers' own log lines are hidden unless `--verbose`, but the command always says how many were hidden and how many of those spoke of a failure.

## Consent

The seeder never switches an outward flow on by itself. Every `external_*` switch is written **false** unless you pass `--with-flows`, which applies the flows the world declares: for Wren, `external_embedding` on. What that means: **with a real provider behind the mind, her memories (invented, but real text to the provider) would be embedded there, and her searches sent to it.** The theme embedder never leaves the machine, but the flag is about the mind's setting, which a live server honours with whatever provider the mind is configured for. Use `--with-flows` on a mind you are content to have do that, or on a throwaway one. Orrin declares every flow off, so for them the flag changes nothing.

`links` is a feature switch (it lists `mind_link`), not an outward flow. It is set on a demo mind, and recorded with the other keys the seeder wrote.

## The guard

The seeder writes only into a database that is **empty**, or **already marked as a demo world**. A mind that holds anything else is refused, and nothing is written: the command says so and stops.

- **"Empty"** means every table outside the schema's own record (`schema_migrations`, `migration_reports`, the built-in organs) has no rows, no organ has been grown, **and `mind_settings` holds only the three rows the migrations seed, at their seeded values.** A mind that has been onboarded and given settings of its own, but has no memories yet, is a real mind: it is refused, and not one of its settings is touched.
- **The claim is atomic.** The check, the mark and a second look at the tables are one transaction under an advisory lock. Two seeders cannot both find the mind empty, and data that appears while the mark is being written makes the claim fail and roll back.
- **A demo mind that has been used.** When a seed finishes it stores a fingerprint beside the mark: per table a mind writes into, the number of rows, the highest id and a hash of the words (observations, journals, threads, entities). Reseeding and `--remove` compare the mind with it and, if it differs, refuse and say what differs, in counts only (`entities: 10 rows when seeded, 11 now`). `--force` overrides. What the daemon writes by itself (mood readings, snapshots, proposals, rows written by a daemon pass, proposed links) is not in the fingerprint, so a live daemon does not make a demo look used. A demo mind with no fingerprint is an unfinished seed; while its `demo_world_seeding` stamp is under 30 minutes old it is treated as still running and also needs `--force`.
- **Seeding a demo mind** that is as it was seeded clears it first and seeds it again. That is how a demo is refreshed: the days are counted back from the moment of seeding, so reseed when the dates have grown old.
- **`--remove`** clears a marked demo mind and refuses any other. It truncates the mind's tables in one transaction (the schema, the built-in organs and the migration record stay) rather than deleting row by row through `mind_delete`, which would leave a ledger line for each of two hundred rows. It then deletes **exactly the settings keys the seeder recorded writing**, and no others: a row such as `ageing`, or a switch the mind set for itself, keeps its value. (A mind left with settings of its own is no longer "empty" to the guard, so it is not seeded over without a clean-up of its own.)


## How it is written

`world.ts` is the world as data: typed, no I/O. `seed.ts` writes it, in the order of its time, through the handlers a mind calls itself:

| Part of the world | Handler |
|---|---|
| the self (`herself`, `themself`) | `self_anchor` |
| entities, memories, relations, journals | `mind_write` (entity, observation, relation, journal) |
| episodes (with who, where, feelings and facets) | `episode_record` |
| links | `mind_link` (a story's memories are linked later to earlier; a few cross links join stories) |
| the corrected wordings | `mind_edit` |
| the archived | `mind_archive` (`let_go`, with the reason) |
| threads | `active_carry`, then `active_resolve` |

So validation, write receipts, supersede, versions, the deep ledger and the provenance columns happen as they do in life. Then `processSubconscious` runs a few ticks: the mood reading, the weather front, the snapshot, the proposals.

How the tricky parts come about:

- **Supersede** is the write path's own work. The later pond memory and the earlier one are placed almost on top of each other by the fixture embedder (`echoes` in the data), so `mind_write` finds them within the auto-supersede bar and retires the older.
- **Versions** come from `mind_edit`; the old wording stays in `observation_versions`.
- **Unembedded** memories are refused by the embedder, every time (a wrapper around the provider, for the seeder's process only). The row is kept, the vector never arrives, and the daemon's backfill tries again and fails again. On a real install the next live daemon tick will embed them, as it should.
- **Standing alone** is a property of the relations: no `relations` row names the four.
- **Unlinked** is a property of the links: five memories belong to no story and are cross-linked to none.
- **Embedding by theme.** `embedder.ts` places a memory by its entity's theme, so a 2-D projection shows five clusters. The theme embedder answers for the mind by default, but only if the mind's consent allows embedding at all: with the flows off (the default) nothing is embedded; with `--with-flows` Wren's `external_embedding` is on and her vectors are made. With `--real-embedder` the mind's own provider answers instead.

### What does not go through a handler

- **The settings** (the outward flows, `links`, the demo marks) are written with SQL: no tool flips a switch; a mind's switches are set in its own database.
- **The times.** The write path stamps now, and no handler takes a time for a memory, a link, a thread or a journal. After writing, the seeder sets the time columns, of the rows it wrote and no others (every statement is scoped to the ids it recorded), with UPDATEs (observations, versions, vectors' created_at, the affect projection, entities, relations, links, threads, journals, events, the self change, startles). The links are written after the first of two such passes, because a link must point from the later memory to the earlier by the times the rows hold. Rows the daemon writes, and the write receipts, keep their real times. The header of `seed.ts` lists them.

### What the world cannot hold still

- The live daemon keeps its own policy. The world's light memories that are not archived are younger than 28 days, so the nightly deep archive leaves them, but as the days pass they will age into it. Reseed to refresh.
- The ticks run at the real time of day. At night they also write a template dream (`external_dreams` is off); by day they do not. To get a dream whenever you like: `npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass dream --force`.
- A mind that has made this many links arms its ageing by itself (the daemon says so in its log); that is the system working, not the seeder.

## Tests

`tests/demo-world.test.ts` (PGlite, runs in `npm test`) seeds Wren and Orrin and holds the shape: the counts, exactly four entities standing alone, five memories unlinked, three unembedded, the supersede, the version, two open threads, the journals, a mood reading and the snapshot after the ticks; that the guard refuses a mind that holds anything real, or only has settings of its own, and leaves it as it was; that flows stay off without `--with-flows`; that a demo mind used since the seed refuses reseeding and `--remove` without `--force`, naming counts only; that removal leaves non-seeder settings alone; and the two-seeder and data-appears races.

## Changing the world

Edit `world.ts`, then run the tests. `worldProblems` (in `seed.ts`) names what is wrong with a world before anything is written: a link from the earlier memory to the later, an echo that does not follow what it restates, an entity with no memory, a light memory over 28 days old that is not let go, a list of "alone" entities that is not the list of entities with no relation. Bump `SEED_VERSION` when the shape changes.
