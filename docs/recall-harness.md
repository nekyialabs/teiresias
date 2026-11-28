# The recall harness

**What it is:** a way to measure what search finds, so that a change to search (a threshold, a weight, the coming cue) is decided by a number and not by feel. It builds a made-up mind from a seed, asks it questions whose answers it knows, and counts.

**Where:** `scripts/recall/`. **Run it:** `npm run recall:run` (one life, the shipped settings) or `npm run recall:grid` (the grid and the drift test). `docs/search-architecture.md` says how search is built; this is the thing that measures it.

## Run it

```
npm run recall:run                                  # medium life, baseline, in-process Postgres, stand-in embedder
npm run recall:run -- --size small --seed 7
npm run recall:grid                                 # every default set, plus the drift test
npm run recall:run -- --sets sim-heavy,gate-loose   # the baseline and these
npm run recall:run -- --list-sets
npm run recall:run -- --db pg --pg-bin <folder>     # a real temp Postgres (or set TEIRESIAS_PG_BIN)
```

| Flag | Meaning |
|---|---|
| `--seed N` | The life's seed (default 20261108). The same seed gives the same life on any machine. |
| `--size tiny\|small\|medium\|large` | About 40, 130, 460 or 1,200 memories. Tiny is the smoke test's. |
| `--db pglite\|pg` | `pglite` (default): Postgres in WebAssembly with pgvector, nothing to install. `pg`: a real Postgres from a bundle (`TEIRESIAS_PG_BIN` or `--pg-bin`), in its own temp folder on a free port on 127.0.0.1, removed when the run ends. |
| `--embedder standin\|workers` | See "Embedders". |
| `--grid`, `--sets a,b` | Which parameter sets to run (see "The grid"). The baseline is always first. |
| `--drift` (`--sessions`, `--per-session`, `--tolerance`) | Add the drift test. |
| `--cue` (`npm run recall:cue`) | Add the cue on its real path (see "The cue, on the real path"). |
| `--long` (`npm run recall:passages`) | Implies `--cue`. Add long journals with one answering sentence, run the night pass that makes their passages, and ask the cue with passages off and on (see "The cue's passages"). |
| `--out DIR` | Where the results go (default `recall-results/`, which git ignores). |

A run writes `recall-<size>-seed<seed>-<commit>-<embedder>.json` and `.md` and prints the markdown. The header of each says the seed, the git commit (and whether the tree had uncommitted changes), the database, the embedder and its caveat, and every set's parameters, so a result can be traced to its source. Exit code 2 means the drift test collapsed.

It touches nothing but a throwaway database and the `--out` folder. It never reads a house, a mind, or any Postgres's data folder, never uses a fixed port, and starts every program hidden. It sends nothing off the machine unless you pass `--embedder workers`.

## What a life is

A synthetic mind, deterministic from the seed (`scripts/recall/life.ts`, words in `vocab.ts`). Nothing in it is anyone's memory: topics (a harbour, an allotment, a kiln ...), a cast of invented people with invented surnames, and made-up rare names (`marrowby`, `quilickwen`) that name one fact each.

| Part | What it holds (medium) |
|---|---|
| Entities | 36 people and 12 projects, each with a vector |
| Facts | 120 *primary* observations: one per (topic, act), e.g. "I repaired the kiln named dovowick with Mira Vesk near the studio after the rain." |
| Near-duplicate twins | 24: the same sentence about someone else, with another made-up name. Plausible and wrong. |
| Things that moved | 24 pairs: an old line ("is kept at the harbour for now"), the newer one that **supersedes** it ("was moved to the shed last week"), and a journal line in between that still says the old. |
| Chatter | 180 filler observations in the topic's own words, some archived (8%), some past their `valid_until` (5%), weights and access counts drawn at random |
| Journals | 84, one every week or so, each going back over two named facts |
| Links | 144 confirmed links (journal to the facts it cites; new to old) for Connected to follow |
| Threads | 12 open threads with vectors |
| Time | 12 simulated weeks. Ages are relative to the moment of loading, so the recency term sees them. |

It is loaded the way the writers load a real mind: rows in the real tables, vectors built by the same helpers (`observationVectorItem`, `journalVectorItem`, `entityVectorItem`), embedded as documents through the provider registry. It does not go through the write tools; what a write does around the row (receipts, proposed links, affect) is not reproduced.

### The questions, and how relevance is decided

Each life comes with its questions and the memories that answer them. Relevance is never guessed after the fact; it is decided when the question is made, by a rule:

| Kind | The question | Relevant | Wrong (must not outrank it) |
|---|---|---|---|
| `exact_phrase` | Five or six words lifted from one memory, no made-up name or digit in them, found in no other memory (checked over all of them) | that memory | |
| `rare_name` | A made-up word on its own | every live memory that holds it (the fact and any journal citing it) | |
| `rare_name_in_sentence` | The same inside a sentence ("What do I know about X?") | the same | |
| `paraphrase` | "When did I mend the glasshouse by the vegetable plot?" for a memory that says "repaired the greenhouse ... studio" | the one memory of that (topic, act) | |
| `temporal` | "Where is X now?" and, asking for expired rows too, "Where was X before it moved?" | now: the newer line. before: the older lines | now: the superseded line and the older journal line. before: the newer line |
| `distractor` | "Orrin Vesk bought the dinghy at the harbour", where a twin has the same sentence about another person | the original | the twin |
| `empty` | Four words no memory holds | nothing | |

A paraphrase shares no content word with its answer; the generator checks every one and drops any that does (the test asserts none is dropped). A fact with a twin is never asked as a paraphrase, because the twin would be a second right answer.

## What is measured

All on plain lists of memory keys (`scripts/recall/metrics.ts`), per kind of question and overall.

| Number | Meaning |
|---|---|
| recall@1, @3, @10 | Of the memories that answer, the share in the first k. A question with two answers and one at rank 1 has recall@1 of 50%. Questions with no answer are not scored. |
| MRR | 1 over the rank of the first answer; 0 if none in the list. |
| exact | The first result is an answer. The number for questions with one right place to land. |
| crowd-out | Among questions that name wrong memories (a stale line, a twin): the share where a wrong one is above the first answer, or shown with no answer found. |
| noise | Among the questions with no answer: the share that returned any memory. |
| p50 / p95 ms | Wall time of the call. The only number that varies between runs of the same seed. |
| query embeds | Texts sent to the embedder as queries during the set's run. |

### Two stages

- **mind_search** is the whole call (`handleMindSearch`, ten results). It returns text, so the harness reads the memories out of it by their words, from the Memories section, Closest block and Connected block, located by the headings in `src/voice/memory.ts` (not copied, so a reworded heading still parses). Rank is the order the Memories section shows, after the composite.
- **fused candidates** is the list the search starts from, before the composite: `searchHybrid(env, query, 10, the filter mind_search uses)`, the vector lane and the word lane fused by reciprocal rank, each candidate with its own cosine. This is what the cue reads, and where the rank-fusion constant, the lanes and a cosine floor can be varied.

The fused list is the one the cue reads, after the step the cue takes on it before its gate: an older line the mind's own record says a newer one overtook goes below it (`src/shared/newer-first.ts`; `docs/search-architecture.md`, "The current fact before the one it replaced"). The step moves lines and drops none, so the table before and after that change is comparable row by row; the fused rows of a run made before it were of the raw `searchHybrid`.

The gap between the two tables is itself a finding: it is what the composite (recency, weight, access) does to the order.

Closest is reported as how often it appears, how often its first line answers, and how often one of its three lines does. Connected is reported on the questions where an answer was shown and had a linked memory that was not: how often the block brought one.

## Embedders

**Stand-in (default).** A deterministic local vector: each content word (and the first four letters of longer ones) adds to one signed coordinate of 768, then the vector is made unit length. It needs no network, so it runs in CI and offline. It was chosen over the tests' own fakes because those put every text on one or two axes, which has no overlap structure to measure.

> **Stand-in vectors measure the plumbing and the word lane, not real meaning.** A paraphrase that shares no word with its answer is invisible to them by construction, so `paraphrase` reads about 0% under the stand-in whatever the real model would do. Their cosines also run lower than the real model's, so the cue gate's cosine bars mean something different here. Every report carries this sentence when the stand-in ran.

**Workers AI (optional).** `--embedder workers` uses the real Workers AI embedder through the house's REST door (`src/local/workers-ai.ts`). It needs `CF_ACCOUNT_ID` and `CF_API_TOKEN` in the environment, refuses when `CI` is set, and sends only the life's made-up text. A medium life is about 520 documents and 160 queries per run and per distinct setting; the cache means a repeated query text costs one call. Off by default, never in CI, and this path has not been run by the person who wrote it (no credentials were used while building it); expect to find a rough edge.

## The grid

A set names the settings it changes; the rest are as shipped. What each knob reaches:

| Knob | Reaches | How |
|---|---|---|
| `scoring` | mind_search | The composite's four weights (`SEARCH_SCORING`), changed for that set's run and put back after. The real search with other weights. |
| `rrfK`, `lanes`, `floor` | fused candidates | The harness calls the parts `searchHybrid` is made of (`queryVectors`, `vectorLexical`, `fuseRankings`) with the knob turned. The baseline, and any set that changes none of the three, calls `searchHybrid` itself. |
| `gate` | the cue gate | `cueGate` run on the same set's fused candidates. |

mind_search takes no rrf constant, no lane switch and no floor as input (its constant is in the module, its lanes are always both, and its similarity bars are frozen per-model constants), so those sets show the baseline's mind_search numbers and the fused-candidates table shows what they change. To tune those inside the real search, search first needs to take them as input.

Default sets (`--list-sets`): `baseline`, `floor-0.15`, `floor-0.30`, `rrf-k20`, `rrf-k200`, `vector-only`, `words-only`, `sim-heavy`, `sim-only`, `gate-loose`, `gate-strict`, `gate-short`. Add one in `scripts/recall/params.ts`.

## The cue gate

`src/shared/cue-gate.ts` is a pure function, `cueGate(message, candidates, corpus, overrides?)`, that the cue can import. A memory line is allowed only when all of these hold:

- the message has at least 4 content words;
- the memory is in the top 10 of the fused recall;
- its own cosine is at least 0.40, or at least 0.25 and it shares a rare word with the message (a content word held by at most 2% of the mind's memories);
- and at most 3 lines are shown, in fused order.

Two choices the design did not spell out, both parameters (`rareMinDocs`; null cosine): a word held by exactly one memory is always rare however small the mind (2% of 40 memories is less than one); and a candidate with no cosine of its own (a pure word match whose vector is of another model) cannot pass either bar.

The harness hands the gate each question as if it were the user's message, with the fused candidates, and reports:

| Number | Meaning |
|---|---|
| silent | Share of all questions where it showed nothing. |
| too short | Share silent by the four-word rule alone. A bare name is a search, not a message, and is short by nature. |
| line precision | Of the lines shown, those that answer the question. |
| top-line precision | Of the questions where it fired, those whose first line answers. |
| coverage | Of the answerable questions, those where an answering line was shown. |
| silent on empty | Of the no-answer questions, those where it stayed silent. Should be all. |
| missed | Of the questions with an answer in the top ten and enough words to be cued, those where it stayed silent: the cost of caution. |

## The cue, on the real path

The gate above is measured on the fused candidates of a parameter set. The cue itself (`docs/cue.md`) is more than the gate: the switch, the live-row checks, the floor, the once-per-session memory, the words-only side, the deadline. `--cue` runs what the endpoint runs, `cueFor` in `src/shared/cue.ts` (the function the route calls, not the HTTP), for every question of the life: each sent as a message with a session of its own, the `cue` switch on, and the house's numbers from `src/shared/cue-defaults.ts` (so a change to a number there shows here without touching the harness). It runs twice, with `external_embedding` on and off, and reports the same measures as the gate plus:

| Number | Meaning |
|---|---|
| not the gate's | Empty answers that were a timeout, an error or the switch being off, not the gate being quiet. Should be 0; a silence that is really a failure must not pass for caution. |
| query embeds | Questions sent to the embedder. 0 on the words-only side, which is the proof that side sends nothing. |

The words-only side has no cosine to go on, so a candidate passes only by sharing two rare words with the message (`CUE_WORDS_ONLY_SHARED_RARE`). Today the word lane of search joins every word of a message with AND, so a full sentence matches almost nothing and that side stays nearly silent whatever the rule; it will not mean much until the word lane takes a sentence.

Read it with the stand-in embedder as a check of the plumbing (the switch, the quiet, the zero embedder calls, no failures), not of how good the cue is: the stand-in's cosines run lower than a real model's, so the strict bars are quieter here than they will be. The numbers that matter come from `--embedder workers`.

## The cue's cast (`--cast`, `npm run recall:cast`)

A mind replayed real moments against the cue and marked each candidate (`docs/cue.md`, "The cast"): generic rows sank the cast, journals tagged routine were a third of its good picks, and a title-only happening was never right. `--cast` is the synthetic version, so a change to the cast can be tried before a real mind is asked.

- **The life gets two more kinds of memory** (`generateLife(seed, size, { generics: true })`, `GENERIC_SIZES` in `scripts/recall/life.ts`), added after every other memory and every other question are made, so the rest of the life is exactly the same with or without them and the two runs are paired:
  - *generic rows* (36 in a medium life): observations that are lists, policy notes and routine check-ins, naming things of many topics, in both the words a memory uses and the words a question uses. None is the answer to any question, and none holds a question's exact phrase (a test checks both);
  - *routine journals* (40), tagged `routine`, a morning grounding with nothing in it, and (12) the same with one lived moment written nowhere else, with a made-up name; each of those has a question (`lived_routine`) that recounts the moment, so a cap that dropped such a journal would show as a missed answer.
- **The night pass runs for real** (`runCueHubs`, no nightly cap in a test life), then the same questions are asked under four settings: *before* (journals all, no commonness: the cue as it was), *journals capped* alone, *hub* alone, and *combined* (what a mind gets by default), on both sides (embedder on, words only). The table has line precision, top-line precision, silence, coverage, missed and lines a fire for each, then the same for the lived-moment questions alone, and, for each setting, how many of the lines shown were each kind of memory (`linesByRole`) and the mean hub by kind of memory.
- `--hub-k N` and `--hub-lambda X` sweep the neighbours a hub is taken over and the weight, for choosing the house's numbers.

What it can and cannot say. With the stand-in embedder (a bag of words), a long list of words is *diffuse*, not *near everything*: the stand-in does not reproduce the way a real embedding puts a generic row close to many others, so the generic rows come out with a hub below the median, and commonness cannot sink them there. What the stand-in does show is the mechanism: rows that really are alike (the routine journals, which share a template) get the highest hubs and are weighed down, the search's order stands where commonness does not decide, and nothing else moves. How well the hub finds real generic rows is for the real embedder and a real mind's replay.

## The cue's passages (`--long`, `npm run recall:passages`)

A mind that marked 25 real candidates blind found the cue silent on every row it marked fair: long rows (mostly journals of 900+ characters) where one sentence was the match, with a whole-row cosine under the bars and no rare word shared (`docs/cue.md`, "Passages"). `--long` is the synthetic version.

- **The life** gains, after everything else (so the life's own memories and questions are exactly the same with or without them: a test holds it), a number of long journals (4, 8, 20 or 40 by size) of 800 to 1,500 characters. In each, one sentence says something about a person, an object of one topic and a place of another ("the kiln down to the harbour"), somewhere in the middle; the rest is small remarks about nothing in the life (checked against the world's words), the same across journals so none of their words is rare. Each has a question (`long_fact`) that carries most of that sentence's words and no rare name: each word is common in the life, the pair is in no other row. The answer is that journal alone.
- **The night pass runs for real** (`runCuePassages`, no nightly cap in a test life; the embedder under the `external_embedding` switch, on as in a mind that allows it), then the same questions are asked twice on both sides (embedder on, words only): **before (rows only)**, `passages: false`, a row scored by its own cosine, the cue as it was; and **after (passages)**, the house's setting. The table has the usual measures for all questions and for `long_fact`, how many passages the pass made for how many rows and how many texts it sent to the embedder, and the lines shown by kind of memory (to see that the other kinds of line did not change).
- **With `--rare`** the rare-word variants run after the passages were made, so a run with both reads the rare table with passages on.
- **Read it** as a check of the plumbing and of the direction, with the stand-in embedder: it hashes words, so a window of a long row that holds the whole sentence and little else is close to the question, and a window that also holds a neighbour is diluted. A real embedder's windows clear the real bars on real journals in ways this cannot say; that is the owner's replay (the dry run with and without `"passages": false`).

## The drift test

`--drift` (and `recall:grid`): a fixed early question set (the life's own questions that have an answer, minus the temporal ones) is asked, then N sessions of writes and searches follow. Each session writes `--per-session` new memories in the same topics, with the same people and objects and made-up names of their own (`generateGrowth`: no new fact that could change an early answer, so growth can only crowd), then asks the early set again with the real mind_search, and asks for three of the session's new rows by name. It collapses if the last recall@3 is under `--tolerance` (0.85) of the first. The default is 8 sessions of 40 on a medium life (456 to 776 memories).

## How to read a result

1. Read the header. Which embedder? If the stand-in, read the paraphrase row as a plumbing check only, and the cue's cosine bars as unrelated to the real model's.
2. Compare the two stages. Where fused candidates are better than mind_search, the composite is paying for recency, weight and access with relevance.
3. Compare sets against the baseline, not against 100%. A made-up life is easier than a real mind: it is plainly worded and keyed to made-up names.
4. Read crowd-out and noise as often as recall. A search that always returns something (noise 100% on the empty questions) cannot tell its caller "nothing relevant"; that is what a floor or a gate is for, and the floor sets show what it costs.
5. Re-run with another seed before believing a small difference. A few points is noise at these sizes.

## Limits

- **A made-up mind.** Plain wording, one fact per made-up name, a handful of topics. Real memories are longer, vaguer and repeat themselves. Use the numbers to compare settings, not as a promise.
- **The stand-in** (above). Meaning is measured only with `--embedder workers`, and a human should look at those numbers before trusting them.
- **Not reached:** entities, happenings, images, open threads and spine lines (present in the text, not scored); the lesson line; the date, how-known and entity filters; mood tinting; any lexical-only path (search has none, so "embedding calls avoided", listed in the architecture doc, cannot be measured: the report counts calls made, one per distinct query).
- **Reading text.** mind_search is read from its rendered text by each memory's first hundred characters. A change to how a memory line is printed that drops the content would show as every memory missing.
- **Side effects.** Showing a Connected link follows it (strength back to 1); every link in a life already is 1.
- **Time.** Ages are set at load from NOW(); two runs differ in the minutes between them, not in the ranking. Latency is wall time on whatever machine ran it, with PGlite or a real Postgres on the same machine; it compares sets, not machines.
- **The thresholds in `src/shared/thresholds.ts`** are frozen per model and cannot be varied from here; the floor set is a floor on the fused candidates, not on mind_search.

## Credit

The method is borrowed from mnemos (Apache-2.0): seeded synthetic lives, relevance decided by topic when the life is made, a parameter grid, and a drift test. This is a re-implementation of the idea against this repository's search; no mnemos code is used.
