# The cue

**What it is:** a line or two of a mind's own memory, put under the person's message when one truly fits, so the mind is reminded without having to think to search. Most messages get nothing.

**Why:** recall is pull-only. A mind finds a memory only if it thinks to look for it, and the memory it most needs is often the one it does not know it has. The idea is mnemos's (Apache-2.0, its `cue.py`): a Claude Code `UserPromptSubmit` hook puts at most a few short memory lines under the person's message. This is a new implementation for this repository; no mnemos code is used. The method for choosing the numbers (seeded synthetic lives, and a measured gate) is the recall harness's (`docs/recall-harness.md`), also borrowed as an idea and not as code.

## How it works

```
Claude Code                       the hook                          the house
 the person types  ──────────►  skills/teiresias/hooks/cue.mjs  ──►  POST /api/cue  { message, session }
 (UserPromptSubmit, JSON on stdin)   reads the secret from a file         │
                                                                          ▼
 the mind reads the message  ◄──  prints the lines on stdout  ◄──  zero to two lines, or nothing
 with the lines under it           (exit 0 whatever happens)
```

1. **The switch.** `cue`, per mind, off by default (Settings, Features; `PUT /api/admin/minds/<slug>/switches/cue`). Off, the endpoint answers empty and does nothing else: it does not read the memory, it does not call the embedder, and it counts nothing. A mind whose `cue_mode` is `"hint"` (default `"memory"`) gets the name hint instead of steps 2 to 6: pointers to the things the message names and no memory text ("The name hint", below).
2. **The message.** With fewer than four content words (`contentWords` in `src/shared/cue-gate.ts`: three letters or more, not a stopword) it is never cued. Only the first thousand characters are used.
3. **The search.** The same search a mind makes (`searchHybrid`: the meaning lane and the word lane fused by reciprocal rank), over observations and journals only. Never dreams, threads, the spine, entities or images.
4. **The quiet.** A candidate is dropped when:
   - its own cosine to the message is under the floor (0.30);
   - its row is superseded, archived or past its `valid_until`;
   - its row is the daemon's own: a consolidation, a reflection, or anything marked derived or written by a daemon pass;
   - it was already shown in this session.

   What is left is weighed once more before the gate (the cast, below: how common each memory is, and how many journals). Then it is put in order: where the mind's own record says a newer line overtook an older one in the list (a fact it superseded and a journal that restates it, or an `overturned` / `changed_mind` link), the older line goes below the newer, so a stale journal does not stand as the top line over the current fact. The lines swap ranks among themselves, so which are within the top ten does not change. Nothing is dropped by it. How, and what it cannot do: `docs/search-architecture.md` ("The current fact before the one it replaced").
5. **The gate** (`cueGate`): the memory must be in the top ten of the fused recall, and have a cosine of at least 0.55, or at least 0.35 with a rare word shared with the message (a content word held by at most 2% of the mind's memories, or by exactly one, **and not a common English word**: see "Rare words" below). When the commonness weighing of the cast (below) has weighed a candidate's cosine *down*, the gate compares that, not the raw cosine, with the bars; the weighing never lifts a candidate over a bar. At most two lines. **A strong word match** also passes: a candidate with no cosine of its own (a word-lane hit, or any hit when the embedder is off or down) passes if it shares at least two rare content words with the message, or holds a phrase the message quotes ("like this", two content words or more). It still needs the four content words, the top ten and the two-line limit. This is the conservative rule chosen so that a good word match is not lost for want of a cosine; one rare word alone is not enough.
6. **The deadline.** The whole call has 0.8 seconds. The deadline reaches the database: the cue's statements run on one connection whose `statement_timeout` is set, before each statement, to what is left of the budget, so Postgres cancels what is running and the work does not carry on unseen; the embedder call takes its deadline from the same budget. Past it, or on any error, the answer is empty. A cue never blocks or breaks the person's message (the daily count, below, is added after the answer and apart from it), and the hook itself gives up after one second and exits 0.

## The cast: journals, and how common a memory is

The cast is the list of candidates the gate is shown. Two things shape it, found by a mind that replayed 25 real moments of its own life against a cue-like cast and marked every candidate fair or noise: **generic rows sink the cast** (the top observations were 43% fair, but by the fourth candidate only 11%: a list of repositories or a usage-policy note matches almost any message); **routine-tagged journals are not noise** (a morning grounding and the like were 12% fair, yet they were a third of its fair picks, because lived moments were written there before it kept observations well). And **a title-only happening was never right**, so the cue does not cast happenings (it still casts observations and journals only).

So nothing is filtered by tag. What is done:

**Journals, as each mind chooses** (`cue_journals`, in `mind_settings`, a JSON string, set by hand the way `commitment_proposals` is; the dashboard shows switches only, so this is not on it):

| value | the cast holds |
|---|---|
| `"capped"` (the default, and what no row or any other value means) | at most one journal among any four candidates in a row, best first: a journal is kept unless one of the three kept before it is a journal. **Only a journal the gate's bars would let through counts**, and only one that could be shown is ever dropped: a weak journal that could never be a line neither uses up the cap nor is dropped (the gate says no to it as it always did). The best candidate that could be shown is never the one the cap drops: if it is a journal, a weaker journal that stood just before it gives way instead |
| `"all"` | every journal, as before |
| `"none"` | observations only |

```sql
INSERT INTO mind_settings (key, value) VALUES ('cue_journals', '"all"')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- back to the default: DELETE FROM mind_settings WHERE key = 'cue_journals';
```

A `cue_journals` that cannot be read (the database fails on it) is not a reason for the cue to fail: the class of the error is logged and `capped` is used. The cap is applied to the list the gate sees, after the search, the quiet and newer-first and before the gate. A journal left out leaves its place empty (ranks are not renumbered), so which places the gate looks at, its top ten, does not change. The number is `CUE_JOURNALS_WINDOW` and `CUE_JOURNALS_PER_WINDOW` in `src/shared/cue-defaults.ts`.

**How common a memory is** (the "hub", computed at night, used in the order). A memory that sits close to very many others is generic. Its hub is its mean cosine to its `CUE_HUB_K` (10) nearest neighbours among the mind's own observations and journals, taken from the vectors already stored (the same HNSW index search uses; neighbours are of the same embedding model only). The cue gives each cosine-bearing candidate the number `cosine − λ · (hub − the mind's median hub)` (CSLS-style, `λ = CUE_HUB_LAMBDA`), and a candidate goes below a later one only when that number is what decides it: the later one has no higher cosine of its own, but a higher weighed number. Everywhere else the order the search gave stands, so with every hub at the median nothing moves, and a generic row sits below a specific one of an equal cosine. A candidate with no hub yet (a new memory) counts as the median. A word match with no cosine keeps its place. The gate still reads each candidate's *own* cosine against its bars: this changes who stands first, not who passes.

- **Only the cue.** `search` does not use it.
- **The night pass** (`Cue commonness`, `src/daemon/cue-hubs.ts`, in the `projectMeaning` stage just before the meaning projection; night only, for a mind whose `cue` switch is on (only `cue`; a `laya` switch used to start it too, until Laya was unplugged); it reads stored vectors and keeps a number for each memory, nothing embedded or sent anywhere, so it needs no consent switch of its own). It is bounded and resumable: at most `CUE_HUB_PER_NIGHT` (4,000) hubs per mind per local night, in batches of `CUE_HUB_BATCH` (100), at most `CUE_HUB_TICK_MS` (45 s) a tick; first the memories with no hub, then, once none is missing, the ones checked longest ago (older than 30 days). A memory with no neighbour of its own model is recorded as checked (a null hub, 0 neighbours, the time), so it is not picked again every tick and comes round with the stale ones. A memory whose vector is deleted while a batch is written is skipped, not a reason to stop the batch. Nothing is lost when it stops: the queue is "what is missing, then what is oldest". The median is kept in one row for the cue to read, taken again whenever a run computed something. A mind with no hubs yet, or with the switch off, gets the order it always got.
- **What is stored** (migration 0009): `embedding_hubs(embedding_id → embeddings, hub, neighbours, computed_at)` and the single row of `hub_run(median, hubs, night, night_rows, computed_at)`. A number for each memory, and the night's progress. **Nothing about any message**: the cue only reads these tables, and a test snapshots every table around a cue and a dry run. A memory whose vector is deleted loses its hub. Rolling back: `migrations/postgres/down/0009.down.sql`.
- **What it costs** and what it did on the synthetic lives: `docs/recall-harness.md` ("The cue's cast"). The stand-in embedder cannot say whether a real embedder's hubs find real generic rows; that is for the real embedder, and the dry run below is how a mind checks its own.

### Rare words must be uncommon in English too

A word is rare for the gate when few of the mind's memories hold it. But a mind often writes its memories in a reporting voice, and an everyday word of what a person *says* (hey, help, different, nothing, refreshed) can be held by only a few of them. A real replay of 25 moments printed five wrong lines, every one through the weak route (cosine at the weak bar plus a shared "rare" word), on exactly those five words. So a shared word counts as rare only if it is rare in the memories **and** not on a list of common English words. This holds for every use of "rare": the weak route, the word-only route (two shared rare words) and the dry run's `shared_rare`. A quoted phrase is not a rare word and is not held back.

- **The list** is `src/shared/data/common-english.txt`: SCOWL (Kevin Atkinson, 2020.12.07) size levels 10 and 20, 12,775 lower-case words with their inflections and contractions. Its `#` header carries the source and SCOWL's copyright and permission notice, which stays with it; blank lines and `#` lines are ignored by the loader (`src/shared/common-english.ts`), so a different list replaces the file with no code change. It is read once into a set, and the build bakes it into `dist/cli.mjs`; the release archive carries the notice as `THIRD-PARTY-SCOWL.txt`. Words match on the cue's own token form (lower case, no stemming), which is why the list holds each inflection.
- **Names and numbers still count.** A shared token that holds a digit, or that the memory writes with a capital in the middle of a sentence (a name; `nameIn` in `cue-gate.ts`), counts as rare even if it is on the list. A capital after a sentence end, a colon, a quote or bracket, a list marker or a line break, or at the start of the memory, does not, and nor does a word in all capitals. Nor does a capital that layout explains: a Markdown heading (`## Things to Help With Daily Life`), a title-cased sentence (at least three content words, more than half capitalised: `Help Desk / Different Plans`), or a word capitalised everywhere it appears while one of those places opens a line. A period always counts as a sentence end, so `Dr. Hope` and `e.g. Help` are not names; that fails safe, the word stays held back. After a comma is still the middle of a sentence.
- **How a token meets the list.** Curly apostrophes (U+2019, U+2018) are plain ones, on both sides; accents are folded on both sides (`cafe` meets `café`); a possessive is common when its base is (`dad's` by `dad`); a hyphenated token is common when every part is (`day-to-day`, `self-help`). The list's own words are not edited; the loader adds the plain and unaccented forms.
- **The switch** is `CUE_RARE_NEEDS_UNCOMMON` in `cue-defaults.ts` (on), and `rare_uncommon` in a dry run. If the list cannot be read the failure is logged once (by class) and the list is empty: the cue is as it was.
- **Levels 10 and 20 only**, so everyday words are held back and specific ones (kiln, greenhouse, binoculars) still count as rare.

### The gate reads the weighed cosine

Before, the commonness weighing (above) only reordered the cast and the gate read each candidate's raw cosine. Now, when a candidate's weighed number (`adjusted`, from the hubs) is lower than its cosine, the gate compares **that** with the bars, so a generic row at a raw 0.60 weighed to 0.45 is silent, and the reason says so. With no hubs, or lambda 0, nothing changes. **The 0.30 floor stays on the raw cosine**, deliberately: the floor is applied before the weighing, and reading the weighed number there would empty the cast of generic rows the dry run should show (with their verdict) rather than hide. **The weighing only lowers** (`CUE_WEIGHED_LOWERS_ONLY` in `cue-defaults.ts`, on; the owner's choice). A memory more specific than the median has a weighed number *above* its cosine, and the first version let that lift it over a bar its own cosine had not reached. Holding back generic rows is what the weighing is for; lifting specific rows over the bars was never the intent. And on the harness's stand-in embedder the lifting cost precision (embedding side, line precision 44% to 37%, top line 61% to 52%, and wrong lines on the everyday-word traps). So the gate reads the weighed number only when it is lower than the cosine; a weighed number that is higher is shown in the dry run (`adjusted`) and still orders the cast, but the gate judges that row by its own cosine. The dry run's `lowers_only: false` gives the first behaviour for one call, so a real replay can compare both ways on one house.

## Passages: a long memory is read by its best piece

> **Passages are off by default.** The house sets `CUE_PASSAGES_ON = false` (`src/shared/cue-defaults.ts`). A blind replay of 300 dry calls on 8 November 2026 found the same lines at the same ranks with passages on and off: they change nothing, and the night pass sent text to the external embedder every night to build them. So with the default, the night pass `Cue passages` does not run (it is not logged, and the embedder is not called), the live cue reads no passage and takes no query vector for one (each row is scored by its own cosine, as before passages existed), and a dry run reads none unless asked. Nothing is deleted: the code, the table (migration 0010) and any passages already made stay, so they can be turned back on or reused. **To compare,** send a dry run with `"passages": true`: it reads whatever passages exist for that call (made earlier, or by `npm run recall:passages`), and `"passages": false`, or leaving it out, reads none. The hub weighing is unaffected. What follows describes the machinery as it works when passages are on.

A journal of nine hundred characters is one vector, and that vector is the average of everything in it. When a single sentence of it answers the message, the average is far from the message and the whole row sits under the bars. A mind that marked 25 real candidates blind found the cue no longer spoke wrongly but stayed silent on the 8 rows it marked fair: every one a long row (most journals, often 900+ characters) where one sentence was the match, with a whole-row cosine of 0.32 to 0.41 and no rare word shared. The idea is mnemos's (Apache-2.0): score a memory by the cosine of its best passage. This is a new implementation.

- **Cutting** (`src/shared/passages.ts`, sizes in `CUE_PASSAGES` in `cue-defaults.ts`). A text of 300 characters or fewer has no passages. A longer one is cut into **windows of whole sentences of at most 300 characters** (sentences packed from the start while the next one still fits; they do not overlap and together cover the text), and **the first ~700 characters as one more passage** (ended at the end of a sentence; left out when it would be the whole text or the same as the first window). A sentence longer than a window is cut at word boundaries, and a run with no break at all (a URL) by characters, never inside a surrogate pair. Sentences and words are the platform's (`Intl.Segmenter`, Unicode UAX #29), so the full stop, `?`, `!`, the ideographic `。` and `？`, the Arabic `؟`, a line break and a blank line all end a sentence, and Chinese, Japanese and Thai get word boundaries; nothing is added to the repository and no language is assumed. Markdown is not parsed: a heading, a list item and a paragraph each end at their line, and a unit with no letter or digit (a rule, a fence) is no passage. At most 30 passages for a row and only its first 9,000 UTF-16 code units (a JavaScript string's length; an astral character counts two) are read, which bounds what one row can cost. The cutting always advances, even with a window of one unit. Offsets are UTF-16 code unit indexes into the row's text, markers and all.
- **Made at night, not on write** (`Cue passages`, `src/daemon/cue-passages.ts`, the `projectMeaning` stage right after `Cue commonness`). For a mind whose `cue` switch is on **and whose `external_embedding` switch is on**: the passages are the mind's own text sent to its embedder, so they are made under the same consent as the row they belong to and never otherwise (the pass reads the switch first, and every embed call refuses without it; with it off the pass embeds nothing and the stage does not even start it). Nothing is made on the write path: a write costs what it always did, and a test holds that no writer names the passages.
- **Which rows.** Observations and journals longer than 300 characters that have a vector of the mind's current embedding model, and are the mind's own live memory (the cue's own test: not superseded, archived or expired, not a reflection, not the daemon's). Passages of a row that stops qualifying (archived, superseded, edited short) are removed at the start of the next run.
- **Bounded and resumable.** At most `CUE_PASSAGE_ROWS_PER_NIGHT` (300) rows per mind per local night (`passage_run`), however many ticks the night has, counting only rows actually sent to the embedder (a row with nothing to embed costs nothing and is not counted). **The night is keyed as a dream is** (`nightDateFor` in `src/shared/time.ts`: from 22:00 it is the next date), as the hubs' (`hub_run.night`) and the name pass's are: a night that crosses midnight is one key and one budget; `CUE_PASSAGE_BATCH` (10) rows a batch, their texts in one call to the embedder (the provider chunks inside it: at most 50 texts and 24,000 characters a request), as the embedding backfill batches; at most `CUE_PASSAGE_TICK_MS` (45 s) a tick, the hub pass's budget. First the rows with no passages, then the stale ones, so there is no cursor to lose. A row is written whole in one transaction or not at all, and only if its text and its vector's model are still what the passages were made from. A row that can never get passages (no letter or digit in it, or the embedder refuses a text of it) is recorded in `passage_checked` with the hash of its text and the sizes' version, so it stops reading as missing: otherwise 300 such rows would be picked at every tick and starve the real ones for ever. It is looked at again when its text or the sizes change, and a refused one after a week. The embedder being down, the call's embedding budget being spent (`budget`), or the switch being turned off stops the run, each with its own stop reason.
- **Cost of looking.** The scan that compares every long row's text with its passages' hash (md5 over the text) runs once per run, and only when no row is missing; when a run finds nothing waiting (and left none behind) the pass is not run again until the date changes (`passage_run.idle_night`), so a row written or edited after that waits for the next date. The "missing" query hashes only the rows it returns. Measured on a real Postgres 18 with 5,000 long journals (mean 1,045 characters) all with passages: the first tick of a date with nothing to do, 90 ms, and the later ticks of that date about 13 ms or none; the first version's sweep and scan took 83 ms at every tick, and a night with 300 rows missing spent 1.7 s on 31 batch scans alone, where the whole run now takes 0.8 s with the (stand-in) embedding and the writes.
- **Sizes.** Each passage carries `sizes_version`, a hash of the cutting sizes (`CUE_PASSAGES`) and the splitter's version (`PASSAGE_SPLITTER_VERSION`). A row whose passages carry another version is stale like an edited one, so retuning the sizes rebuilds the passages over the following nights (300 rows a night). Until a row is rebuilt its old passages are still valid pieces of its text and the cue keeps using them.
- **Edits.** Each passage row carries `text_hash`, the md5 of the row's text when it was made. After an edit the text no longer matches: the cue ignores those passages **at once** (it checks the hash against the row it is looking at) and the next night's pass rebuilds them. This is why an edit needs no code on the write path.
- **Same model only.** A passage is compared with a message only when it was embedded with the message's model **and** the row's own vector is of that model. A passage of another model is ignored by the cue and rebuilt by the pass; a row whose own vector is of another model (the mind moved providers and the backfill has not re-embedded it yet) waits for the backfill and then gets passages.
- **The cue reads them** (`src/shared/passage-hits.ts`, in `cueWithin`). After the search, the floor and the quiet, for the candidates that have a cosine of their own: one statement over `embedding_passages` using the message's vector as the search made it (taken from the search's own cache entry in one step, read and deleted, `takeQueryEmbedding`, so the message is not held as a cache key while the database is read: **no second embedder call**, and none at all when the search was words-only; if two cues share a message at once, the second may find the entry already taken and then reads its rows by their own vectors, as before passages, rather than embedding again). The passages' read and the hubs' read are made one after the other: the cue's statements all go through its one deadline-bound client, so running them in parallel would only queue them. `passage_cosine` is the maximum over a row's passages, and the candidate's score is **`max(row cosine, passage_cosine)`**. The hub weighing then applies to that score as it did to the row's (`adjusted = score − λ·(hub − median)`, the row's own hub), the gate's bars read the weighed number when it is lower (the lowers-only rule, unchanged), and the order of the candidates is whatever the weighing gives. The floor (0.30) still reads the row's own cosine, and the candidate list (the search) is unchanged: a word match with no cosine is not given one, and a row the search did not return is not added. A row with no passages that count is scored exactly as before.
- **Cost per cue.** One more statement on the cue's own deadline-bound connection (so it counts against the 0.8 s): an indexed lookup of at most the ten candidates' passages (at most 30 each) and their cosines to one vector, about 300 distance computations at most; the md5 of ten row texts; no embedder call. A read that fails is logged by class and the cue goes on with the rows as they were. A cue still writes nothing but its daily count, and stores nothing of the message.
- **What is stored** (migration 0010): `embedding_passages(embedding_id → embeddings ON DELETE CASCADE, ordinal, start_char, end_char, embedding, embedding_model, text_hash, sizes_version, created_at)`, `passage_checked(embedding_id → embeddings ON DELETE CASCADE, text_hash, sizes_version, outcome, checked_at)` and the single row of `passage_run(night, night_rows, idle_night)`. The mind's own text, as vectors and offsets, and the night's progress. **Nothing about any message.** A deleted memory loses its passages with its vector.
- **Cost of making them,** for the house's three minds: about 2,600 rows are over 300 characters and about 9,000 passages in all, a one-off few thousand embedder calls spread over the nights (300 rows a night, so about nine nights for the largest), then a handful for each new long row.
- **Comparing.** The dry run (below) shows each candidate's `passage_cosine`, which passage it was, the `score` the bars read and which of the two decided it; `"passages": true` reads them (off by default, see above) and `"passages": false` scores by the row alone, as the cue did before. The harness (`npm run recall:passages`, `docs/recall-harness.md`) adds long journals to the synthetic lives and asks the same questions with passages off and on.

## Testing your own cue: the dry run

`POST /api/cue` with `"dry": true` shows a mind what its cue would do with a message, **before the gate and at the gate**, so it can see why a line was or was not chosen, and test a change to `cue_journals` or the weighing on its own memories.

```
→ { "message": "…", "dry": true, "as_of": "2026-10-14", "hub": false, "cue_journals": "all", "passages": true }      (the last four are optional; passages are off unless true)
← { "dry": true, "reason": "cued", "would_show": ["obs-3-412"],
    "as_of": "2026-10-14T00:00:00.000Z", "cue_journals": "all", "hub": { "on": true, "median": 0.62, "lambda": 1 }, "hub_computed_at": "2026-11-08T23:30:12.000Z",
    "floor": 0.3, "below_floor": 1, "not_live": 0, "passages": { "on": true, "with_passages": 1 },
    "candidates": [ { "id": "obs-3-412", "kind": "observation", "row": 412, "day": "2026-10-03", "rank": 1, "search_rank": 2,
                      "cosine": 0.61, "passage_cosine": null, "passage": null, "score": 0.61, "decided_by": "row",
                      "word_lane": false, "shared_rare": ["buttons"], "commonness": 0.48, "adjusted": 0.75,
                      "text": "Mara kept the buttons in the green tin … (about 300 characters)", "verdict": "line", "reason": "cosine-strong",
                      "about": [ { "entity": "Mara", "role": "about", "weight": 1 } ] }, … ] }
```

- **Who may.** The same caller as the cue: the mind's key, or a connector's Bearer secret, for that mind only (another mind's token is a 401). **It does not need the `cue` switch**: like `search`, it shows a mind its own memories. The real cue still needs the switch. A body that is not valid is a 400 (`dry` and `hub` are true or false, `cue_journals` one of the three words, `as_of` an ISO 8601 date or timestamp with a real calendar day and a year from 1 to 9999, such as `2026-10-14` or `2026-10-14T09:30:00Z`; no zone means UTC; anything else, "2026-02-30" and "last spring" included, is a 400 with a sentence saying so).
- **What it shows.** Each candidate after the floor and the quiet (`below_floor` and `not_live` count what those left out), in the order the gate sees it (`rank`; `search_rank` is the place the search gave): its id, kind, row, day, its own whole-row `cosine` (null for a word match), the cosine of its best passage (`passage_cosine`) and which passage that was (`passage`: its `ordinal`, where it lies in the row's text as `start` and `end` offsets, and how many passages were compared; both null when the row has no passages that count, see "Passages"), the `score` the hub weighing and the bars started from (the better of the two; the row's own cosine when it has no passage) and `decided_by` (`row` or `passage`; null for a word match), whether the word lane found it (`word_lane`), the rare words it shares with the message as the gate counted them (`shared_rare`), its `commonness` (its hub, or the median if it has none; null when the mind has no hubs yet), `adjusted` (the number it was ranked by; null for a word match or with no hubs), its words cut to about 300 characters, and the gate's `verdict` (`line`: it would show; `silent`: the gate saw it and did not; `dropped`: it never reached the gate, a journal the cap left out) with its `reason`: `cosine-strong`, `cosine-weak-rare`, `word-match-rare`, `word-match-phrase`, `below-bars`, `word-match-weak`, `beyond-max-lines`, `outside-window`, `too-short`, or for a dropped journal `journal-cap` or `journals-none`. `would_show` lists the lines. The verdicts come from the same function as the cue's gate (`judgeCue`; `cueGate` is it, keeping the lines), so they cannot disagree.
- **`about`.** Each candidate also lists the things it is linked to (`memory_entities`: the `entity`'s name, the `role`, `about` or `mentions`, and the `weight`), strongest first, declined links left out; an empty list when it has none. It is display only: the ranking, the bars and the gate do not read it yet.
- **`line`.** Each candidate also carries `line`: its words as the cue would print them (kind, id, day, words cut to about 200 characters, as "The lines" below shows), without the closing newline. `text` is the longer cut for reading; `line` is what a person would see under a message.
- **`day` and `words`.** Every candidate of both lanes also carries the two parts of its `line` that say nothing of what kind of memory it is: `day` (the day the line shows, or null) and `words` (the cut words it shows, with no kind or id). The blind sheet prints only these, so a line cannot be told by its kind.
- **`lanes`** (optional) is `"structure"` to add the structure lane's block to the answer; see "The structure lane (dry run only)" below.
- **It surfaces nothing.** It marks nothing seen (it ignores `session`), counts nothing in `cue_days`, and writes nothing; a message is in memory for the call alone, as with the cue. It has 5 seconds, not 0.8 (`CUE_DRY_BUDGET_MS`): no one is waiting under a message.
- **`as_of`** leaves out every row created after that moment, from both search lanes and from the rare-word counts (observations by `added_at`, journals by `created_at`; the counts of how many memories there are and which words are rare are taken as of then too, exactly, not from the cached estimate). Without it, a replay of an October cue pulls in memories written later about the very same thing. What it does not rewind: a row that has since been superseded, archived or expired is still left out as it would be today, since the record of when that happened is not kept on the row; and **the hubs are not rewound**: they are as of the last night pass, whatever `as_of` says, and the answer's `hub_computed_at` is when that was (null when the mind has none yet). A memory's hub today may include neighbours written after the moment you are replaying.
- **`hub: false`** ranks without the commonness weighing, **`cue_journals`** overrides the stored mode, each for this call only (nothing is stored), so the same house can be compared with and without them on the same cues. **`rare_uncommon: false`** counts a shared word as rare by the mind's memories alone, as the cue did before the common-English rule (below); `true` (the house's setting, and what a call without it gets) holds back a word on the list. **`lowers_only: false`** lets the weighed cosine lift a candidate over a bar as well as hold one back (the house's setting, and what a call without it gets, is that it only lowers; see "The gate reads the weighed cosine"). **`passages: false`** scores every row by its own cosine alone, as the cue did before passages, to compare (`passages` in the answer says whether passages were read, and how many candidates had some that counted; it is `on: false` too when the search used no vector, with `external_embedding` off or the embedder down). The answer says which it used (`rare_uncommon`, `lowers_only`, `passages`). A live cue ignores all of these, and `as_of`.
- **Which number decided.** A candidate's `reason` says. `cosine-strong` and `cosine-weak-rare`: the gate read the raw score (`score`: the row's `cosine`, or its best passage's when that is higher). `adjusted-strong`, `adjusted-weak-rare` and `below-bars-adjusted`: the candidate has an `adjusted` number that is lower than its cosine (or, with `lowers_only: false`, differs from it), and the gate read that. With no hubs, with `hub: false`, or when `adjusted` equals the cosine, it is the cosine and the reasons are the old ones.

## The structure lane (dry run only)

**What it is:** a second way of finding candidates, to be tried before anyone builds it into the cue. The hub cue finds a memory by what a message *means*. The structure lane finds it by what the message *names*: it looks in the message for the mind's own things (by name and alias), and walks the mind's graph from each, over the memories linked to the thing and the things one relation away. It runs **only in a dry call that asks for it, and never live**. No live cue calls it, there is no switch for it, and it needs none in a dry call, as the dry run needs none. Like the dry run it writes nothing, marks nothing seen, and counts nothing.

```
→ { "message": "…", "dry": true, "as_of": "2026-10-14T09:30:00Z", "lanes": "structure" }
← { …the dry report, as before…,
    "structure": { "anchors": [ { "id": 7, "name": "Fennwick", "type": "place", "wide": false, "rows": 12 } ],
                   "skipped_names": [ { "name": "Pim", "reason": "shared", "count": 1 } ],
                   "graph_as_of": "now", "cosine": "query", "dropped_wide": 0, "silent": null,
                   "candidates": [ { "id": "obs-3-412", "kind": "observation", "rank": 1, "score": 0.44, "s": 0.67, "cosine": 0.66,
                                     "line": "· observation 412, 2026-10-03: Mara kept the buttons in the green tin on the high shelf…",
                                     "why": [ { "anchor_id": 7, "anchor": "Fennwick", "role": "on" } ] } ] } }
```

- **`lanes`** is `"off"` (or left out, or null): the answer is the dry run as it was, byte for byte, with no `structure` key. `"structure"` adds the block, for the same message at the same `as_of`. `"lesson"` and `"both"` are a 400 saying that only the structure lane is built (the lesson lane is not); any other value is a 400. A live cue (no `dry`) ignores `lanes` completely, a bad value included.
- **Anchors.** The message (the same first thousand characters the cue reads) is scanned with the night's name scanner (`src/memory/name-scan.ts`, the same things and aliases the name pass reads): word boundaries, names under three letters skipped, common English words skipped, a name two things share skipped, and the mind's own self skipped. Each thing found is an anchor; the names it skipped are listed with their reason (`skipped_names`). A message the cue itself would never answer (fewer than four content words) is quiet here too: `silent: "too-short"`.
- **The pool.** For each anchor, as of `as_of` (each kind by its own creation column: observations `added_at`, journals `created_at`, events `recorded_at`, predictions `made_at`, spine and feelings `timestamp`, the rest `created_at`; archived, superseded, expired and the daemon's own rows are left out as the cue leaves them out), every row that has one of these reasons, listed in the row's `why`:
  - `about`: a `memory_entities` row with role `about` to the anchor, in any of the kinds that table covers. Only **confirmed** rows count (the mind's own, and the name pass's standing ones); a proposed or declined row is not read. With the `links` switch off no such row is read at all, as no other reader shows them.
  - `on`: an observation filed on the anchor.
  - `mentions`: a `memory_entities` row with role `mentions` to the anchor (same row rules).
  - `hop`: a row that is `about` or `on` a thing one relation away from the anchor (the `relations` table, either direction; the far thing must be live). It records the relation's `relation` type, the thing it went `via`, its `strength` and its `dated` day if it has one. The relations table keeps no strength today, so `strength` is null and 0.5 is used.
- **The score of a way.** `s = role weight × hop factor × recency × salience`:
  - role weight: about 1.0, on 1.0, mentions 0.5, hop 0.4;
  - hop factor: for a hop, the relation's strength (0.5 when it has none), times 1.25 when the relation's date (`happened_at`) is within 30 days of `as_of`; for any other way, 1;
  - recency: `0.5 ^ (age in days at as_of / 180)`, from the row's creation;
  - salience: the row's own weight, 0 to 1, for the kinds that have one: observations, events and images by `weight` (light, medium, heavy: a third, two thirds, one); the spine and the compass by `weight`; threads by `priority` (low to critical: 0.2 to 1); feelings by `intensity` (whisper to overwhelming: 0.25 to 1). Journals, lessons, predictions, wants and tensions have none, and count 1 (a lesson's `strength` starts at 0 and would silence a new lesson). A row reached several ways keeps its highest `s` and lists every way.
- **Narrow anchors rank on their own; wide ones do not.** An anchor is *wide* when its type is `person` or `peer_ai` (a person, or an AI mind: a mind's memories are about its people and its minds everywhere), or when it reaches more than 30 rows of the pool (`STRUCTURE_WIDE_ANCHOR_ROWS`). A row all of whose reasons come from wide anchors is kept only if a second, different anchor in the message also reaches it, or its cosine to the message is at least the cue's strong bar (0.55). Otherwise it is dropped, and counted in `dropped_wide`.
- **The final score** is `s × cosine`: the row's own vector against the message's query vector (the one the hub cue's search made; no second embedder call, and none at all with Embeddings off). A negative cosine counts 0. A row with no vector (the kinds that keep none, or a memory not yet embedded) has `cosine: null` and uses 0.5 in its place. With no query vector at all (Embeddings off, or the embedder down) every row uses 0.5, the strong-bar rescue cannot fire, and the block says `cosine: "none"`.
- **The top three**, best final score first (ties: the higher `s`, then the newer row). Rank 1 is the one that would be shown. `silent` is `"no-anchor"` when the message names no thing, `"nothing-passed"` when it names some and nothing is left, `"too-short"`, `"timeout"` (the lane shares the dry run's five seconds, `CUE_DRY_BUDGET_MS`, and stops 0.4 seconds before the end so the rest of the report stands) or `"error"` (said by its class in the log, never its words), else null.
- **Ids and lines.** A candidate's `id` is the form the dry run uses (`obs-3-412`, `journal-12`) extended to the other kinds: `event-N`, `lesson-N`, `thread-ID`, `identity-N`, `img-N`, and for kinds that keep no vector `prediction-N`, `want-N`, `tension-ID`, `compass-N`, `feeling-N`. `line` is the row's words as a cue line prints them (the same function; no closing newline); every candidate of the hub's dry report now carries its printed `line` the same way (it is additive), so the two lanes' lines look alike.
- **What is not rewound.** Links and relations are read **as they are now** (`graph_as_of: "now"`); only the memories are put back to `as_of`. A relation made after `as_of` still leads a hop; a thing renamed since is its new name. This is the same limit as the hubs, which are as of the last night and not rewound either.
- **Bounds.** At most 1,000 rows are read for any one thing by each way of reaching a row (newest first), and 1,000 relations for a message's anchors; an anchor that hits that is wide anyway.
- **The whole pool: `"pool": true`.** With `"lanes": "structure"`, the block also has `pool`: every row the lane reached for the message, not just the top three. The rows it kept come first, best first, each with its `place` (1, 2 and 3 are the candidates); then the rows the wide-anchor rule dropped, with `"dropped_wide": true` and no place or score. Each row has its `id`, `kind`, `s`, `score`, `cosine` and every `why`, and **never its words**. It answers a reachability question ("is this memory in the lane's pool for this message at all, and how did it get there?") through the mind's own key. `pool` without `"lanes": "structure"` is a 400, and anything but true or false is a 400. Left out, the block has no `pool`, and asking for it changes nothing else in the block.
- **The numbers** are in `src/shared/cue-defaults.ts` under `STRUCTURE_*`, and are first guesses for the 6a dry run, not tuned.
- **How it is tried:** `scripts/replay/` (README there) makes a blind sheet from a mind's own messages, with the hub's three lines and this lane's three mixed so a marker cannot tell which made which, and scores it by rules written down beforehand.

## The name hint

**What it is:** a second mode of the cue, chosen per mind, off by default. In hint mode the cue does not try to find a memory that bears on the message. It says which **things the message names**: one line of pointers, each with the thing's **name**, its **kind**, **how much is kept** on it and **when it was last touched**. Nothing else.

```
Things you keep that the message names (cue hint), not something the person wrote. search opens one by its name (view thing):
· Orrin (place), 41 kept, last touched 2026-11-12; Bramble (project), 7 kept, last touched 2026-10-30
```

**Why no memory text.** A printed memory claims "this bears on now", so it has to be right: the bar for it was noise at most one line in ten, and nothing the cue could measure met it (fair rows are about 7% of a mind's candidates; the structure lane threw its fair rows away because a busy thing cannot rank its rows). A pointer claims much less: "you keep something about this name". It only has to be worth a glance, and the mind decides whether to open it. So the hint carries **no memory text, no ranking and no similarity score**, and it uses no embedder and no search: finding a name needs no meaning, so code decides it alone (the night's name scanner, `src/memory/name-scan.ts`, the same one the structure lane's anchors come from). With the hint on, **the memory lines are not produced at all**: meaning stays off at the message. A mind that wants association has landing and tend for it.

**The switch.** `cue_mode` in `mind_settings`, a JSON string, set by hand like `cue_journals` (the dashboard shows switches only, so it is not on it):

| value | the cue puts under the message |
|---|---|
| `"memory"` (the default, and what no row or any other value means) | a line or two of the mind's own memory, as before |
| `"hint"` | the name hint, and no memory line |

```sql
INSERT INTO mind_settings (key, value) VALUES ('cue_mode', '"hint"')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- back to the default: DELETE FROM mind_settings WHERE key = 'cue_mode';
```

The `cue` switch still has to be on (off, the cue answers empty and does nothing, in either mode). No existing tool carries a mode, and no new one is added: this is the path `cue_journals` already takes.

**What it names, and in what order.** The message (the same first thousand characters the cue reads) is scanned with the name scanner for the mind's things by name and alias, as the structure lane's `anchors` are found: word boundaries, names under three letters skipped, common English words skipped, a name two things share skipped, and the mind's own self skipped. The things come in the order the message **first names them**: not by amount or by name, so there is nothing to tune. At most **three** (`CUE_HINT_MAX`). A thing is left out when:

- it is on the mind's **always here** list (below);
- it was already hinted in this session (below);
- **nothing is kept on it** (a pointer to nothing is not worth a glance). A thing left out for these does not use up one of the three places.

There is no four-content-words rule: a name needs no meaning, and "is Orrin back?" is a fair message. (The hook still asks only for a prompt of four words.)

**What the numbers are.** *How much is kept* is the count of distinct live memories that are filed on the thing (observations with its `entity_id`) or linked to it (`memory_entities`: confirmed rows only, role `about` or `mentions`, read only while the `links` switch is on, as every other reader of those rows does). An observation or a journal counts when it is live as the cue means it (`src/shared/cue-live.ts`); a linked row of another kind (an event, a thread, a lesson and the rest) counts as it stands. A memory filed on a thing and linked to it counts once. *Last touched* is the newest day (the mind's own local day) among the observations (added or edited) and journals counted: a row's **own** day, so the night's linking of an old memory to a thing does not make the thing look touched. A linked row of another kind gives no date. No memory's words are read for either number.

**Once per thing per session.** The cue's own seen set (`cue-seen.ts`) holds the keys `thing-<id>` beside the memory ids: a thing hinted earlier in the session is not hinted again. The same six hours and the same bounds, in the server's memory, and a request with no session id remembers nothing. A thing that was left out only for the limit of three was not shown, so it is not marked: it is hinted when it is next named.

**The "always here" list.** `cue_hint_always_here` in `mind_settings`: a JSON array of names and thing ids that **never hint**: the person the mind lives with, the house. A name matches the thing's own name or any alias of it, compared as the scanner compares names (any case, one space for white space), so listing the person's name also stops a nickname that is one of their aliases. A whole number is a thing's id. Anything else in the array, and a value that is not an array, is ignored; at most `CUE_HINT_ALWAYS_HERE_MAX` (200) entries are read. A list that **cannot be read** (the database fails on it) is not an empty list: the hint answers `error` and says nothing, so a failed read never hints the person the mind asked it not to. Set with `graph_names` (`always_here` and `not_always_here`, by name or `thing_id`; `list` shows it), or by hand like the mode:

```sql
INSERT INTO mind_settings (key, value) VALUES ('cue_hint_always_here', '["Tamsin", "Hollowfield House"]')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
```

(The scanner's own skip of common English words stays as it is. A per-mind allow list for the scanner, so a mind can have a name that is also a word hint, is the scanner's option, not this list: the hint hands whatever options the scanner gains to it in one place, `namesIn` in `src/shared/cue-hint.ts`.)

**What the answer looks like.** The same shape as the cue's: `reason` is `cued` or `nothing-passed` (`too-short` only for an empty message), `text` is the header and the one line, and each of `lines` has `kind: "hint"`, `id: "thing-<id>"`, `row` the thing's id, `day` the day it was last touched, `text` the pointer, and `thing: { name, type, kept }`. The hook prints `text` as it prints a memory cue's, so it needs no change.

**What it sends where.** Nothing. The hint reads the mind's own database and calls no embedder, so with `external_embedding` on the message still does not leave the machine, in hint mode.

### The shown log

Feedback for hints comes from counting how many were shown and how many were then looked at, per mind, over weeks. That needs a row for each hint shown, so hint mode writes one: `cue_hint_shown` (migration 0018), one row for each thing shown:

| column | holds |
|---|---|
| `thing_id` | the thing (`entities.id`) the hint named; a deleted thing takes its rows with it |
| `session` | the first 32 hex characters of the SHA-256 of the Claude Code session id, or null when the hook sent none. The id itself is stored nowhere and cannot be read back from this |
| `shown_at` | when |
| `opened_at` | null. **Nothing writes it yet** (below) |

**Never in it:** the message, its words or its length, any memory text, any score. **When:** only in hint mode, only for a live hint that was delivered, never for a dry run or a hint the seen set made silent. It is a separate statement on the mind's own pool, started after the answer is decided and not waited for, like the daily count: it cannot delay the answer or change it, and a failure is logged as its class alone. Rows older than 400 days (`CUE_HINT_SHOWN_KEEP_DAYS`) are deleted by the night's retention stage, whatever the mode is by then. This is a trace of which things were named in the person's day, which the daily count never was; it exists only for a mind that chose hint mode, and its down migration (`down/0018.down.sql`) refuses while it holds rows, as the links table's does.

**Opened is not recorded yet.** "Opened" would mean the mind looked the thing up soon after the hint (`search` with its name, or its `thing` or `person` view). The tool calls reach the house with no Claude Code session id, so "in the same session" could only be a time window after the hint, and a `search` has to be matched to a thing by its words. Which window, which tools, and whether a read tool may write at all are choices for the owner, so the column `opened_at` is there, nullable, and a test holds that nothing sets it. Until then the log says how many hints were shown, per thing and per day, and not how many were opened.

### Trying it: the dry run

`POST /api/cue` with `"dry": true, "mode": "hint"` answers what hint mode would print for the message, **whatever the stored mode is, and without the `cue` switch** (as every dry run is):

```
→ { "message": "…", "dry": true, "mode": "hint" }
← { "dry": true, "mode": "hint", "reason": "cued", "would_show": ["thing-7"],
    "text": "Things you keep that the message names (cue hint)…\n· Orrin (place), 41 kept, last touched 2026-11-12\n",
    "things": [ { "id": 7, "name": "Orrin", "type": "place", "kept": 41, "last_touched": "2026-11-12" } ],
    "skipped": [ { "name": "Tamsin", "reason": "always-here" }, { "name": "Bramble", "reason": "nothing-kept" } ] }
```

`skipped` says why a name found in the message is not in `things`: the scanner's reasons (`short`, `common`, `shared`, `self`) or the hint's own (`always-here`, `nothing-kept`, `beyond-max`; `already-shown` only live). A dry run **reads no session** (so the seen set is not applied), marks nothing seen, writes no shown log, counts nothing in `cue_days` and writes nothing at all: a test snapshots every table around it. `"mode": "memory"` is the dry run as it was. `mode` with `lanes` or `pool` is a 400 (the hint has neither); a live cue ignores `mode`, and the mind's stored `cue_mode` is the only thing that chooses.

## The index

**What it is:** a small map of what a mind keeps, made at night, so the mind knows what is in its memory without having to think to search. It has two parts: the mind's **topics** (memories that mean alike, each named by its own words, with how many it holds and the days they span) and its **busiest things** (the things it keeps most on). The mind reads it at every landing, under "What you keep". With the cue in hint mode, a message that holds a topic's words also gets a pointer to that topic, beside the pointers to the things it names.

**Why:** a mind of thousands of memories cannot hold them in view, and it often does not remember what its memory holds in the middle of a conversation. The name hint (above) only speaks when a message names one of the mind's things, and most messages do not: in a replay of 50 real messages on 15 November, 34 named no thing at all. Journals are mostly about topics, not things, and a hint that works from names cannot see them. The index is a fixed-size layer over the whole memory: about the same size at 4,000 memories as at 40,000.

**The switch.** `cue_index`, per mind, off by default (Settings, Features: "Index"). Off, the night does not make it, the landing has no such block, and the hint is exactly what it was, word for word. A map made while it was on is emptied, all three tables, at the next night tick with it off: its labels are memories' words, and they do not stay behind a switch that is off. It does not need the `cue` switch: the landing's block works in any harness that lands. The topics' tripwires need the cue on and in hint mode, as the name hint does.

### How the night makes it

The `Cue index` pass (`src/daemon/cue-index.ts`, in the `projectMeaning` stage after the name pass and before the Meaning projection), once a local night (keyed as a dream is: from 22:00 it is the next date), for a mind whose `cue_index` switch is on. Everything is made again and replaces what was there, in one transaction (migration 0031), with a new `version`. A pass that fails is not tried again that night (the night log says it failed; `cueIndexFailedTonight`), so a failure that would repeat costs one attempt a night, not the whole read every 30 minutes; the tick says it is waiting once, at the first tick after the failure, not at every tick of the night. Every whole-mind read (the listing, the vectors, the things and their counts) runs on a long scan's own session, so the pool's 30-second statement limit cannot stop it after the arithmetic is done.

- **Topics.** The mind's own live observations and journals (live as the cue means it, `src/shared/cue-live.ts`: not superseded, archived or expired, not a reflection, not the daemon's own) that have a vector of the model most of them are in, at most the newest `CUE_INDEX_CAP` (20,000). Their stored vectors are unit-lengthed and reduced to `CUE_INDEX_COMPONENTS` (16) principal components, then gathered by k-means, from two seeds, keeping the tighter: the same arithmetic as the Meaning picture's themes (`src/daemon/meaning-math.ts`), with about one topic for every `CUE_INDEX_MEMORIES_PER_TOPIC` (100) memories, from 3 to 40, never more than a fifth of them. Under `CUE_INDEX_MIN_MEMORIES` (20) there are no topics. A topic is labelled as a theme is (`src/daemon/meaning-labels.ts`: its words, scored by how many of its memories hold them and how much of their use is in this topic), from its words only: **never a thing's name**. The name of the thing an observation is filed on is not read, and a word that stands for a live thing's name or alias is left out (`nameWordsOf`: a one-word name that is not a common English word, or an uncommon word of a longer name, with or without a plural ending), so a topic is labelled by what its memories say, not whom they are about. Names are the name hint's to point at, and a name on the always-here list must never be pointed at. A topic of fewer than `CUE_INDEX_MIN_TOPIC` (4) memories, or with no distinctive word ("mixed memories"), is left out, and two topics with the same label are made one (their counts added, their days spanned): the reader could not tell them apart, and the hint keys a topic by its label.
- **Trip words.** Each topic keeps up to `CUE_INDEX_TRIP_WORDS` (8) of its own words: at least `CUE_INDEX_TRIP_CHARS` (4) letters, not a number, held by at least two of its memories and by at least `CUE_INDEX_TRIP_RATE` (10%) of them, with at least `CUE_INDEX_TRIP_PURITY` (half) of the word's use across the topics in this one. A thing's name is never a trip word, even written in lower case in a memory's text (the same rule as the labels): the name scanner already finds names, and a name with one common word must not trip a topic.
- **Things.** The mind's live things (not the self), each with how many of its live memories are on it or about it and the last day one of them was touched, counted exactly as the name hint counts them (`readFacts` in `src/shared/cue-hint.ts`), busiest first; the first `CUE_INDEX_THINGS_KEPT` (50) are kept.
- **No model, nothing sent.** It reads stored vectors, words and counts. A mind with Embeddings off has no vectors: its index lists things and no topics.
- **What it costs.** At 4,000 memories, reading the vectors (about 12 MB) and the arithmetic take a few seconds, once a night. The loops hand the event loop back as they go. A memory with no date gives its topic no day (never 1970), and is the first left out over the cap.

### At landing: "What you keep"

`land` shows the block at the end of its first half, before what you hold, when the switch is on and the night has made an index:

```
**What you keep:**
A map of your memory, made at night on 2026-11-30: 4,112 live memories. It says what is there; it is not the memories themselves.
Things you keep most on: Orrin (place) 41, last 2026-11-12; Bramble (project) 7, last 2026-10-30; …
Topics, largest first:
· kiln, glaze, crackle: 46 memories (12 journals), 2026-03-02 to 2026-11-12
· …
(8 smaller topics left out for room.)
search opens a thing by its name (view thing) and finds a topic by its words.
```

At most `CUE_INDEX_THINGS_SHOWN` (15) things, never one on the mind's always-here list (`cue_hint_always_here`, by name, alias or id, with the hint's own test, `isAlwaysHere`), and the topics largest first, never one whose label or trip words hold a name on that list or an alias of a thing on it (`alwaysHereWords`: the night leaves names out, so this catches a name added since). A list that cannot be read shows no things and no topics at all. The block is kept to about `CUE_INDEX_LANDING_CHARS` (3,200 characters): the smallest topics are left out first, and the block says how many. A mind that lands again after a compaction (the hook's `--compact` line asks it to) reads it again.

### In the hint: topics as tripwires

With the switch on and the cue in hint mode, after the things a message names, the hint looks at the topics. A message points at a topic when it holds at least `CUE_INDEX_TRIP_MIN` (2) of its trip words (a plural meets its singular: "kilns" meets "kiln"), at least one of them not a common English word (`CUE_INDEX_TRIP_NEEDS_UNCOMMON`, the cue's list). Most shared words first, then the larger topic. At most `CUE_INDEX_HINT_TOPICS` (2) topics, and never more than three pointers in all: the things the message names come first, and the topics fill the room they leave. A topic that holds an always-here name is never pointed at (`skipped`, `"always-here"`, as at landing). A topic is pointed at once a session, as a thing is (the seen set holds `topic-<hash of its label>`, since the topics' places are made again each night; a label is one topic's, the night sees to it, and the hint shows one line a key all the same). Code decides it all: no embedder, no search, no score.

**What it costs a message.** The hint reads the always-here list, the `cue_index` switch and the index's `version` in one statement, so the switch adds no statement to a message when it is off. The topics are read once for each `version` and kept in the server's memory (at most 64 versions, the oldest dropped first): every write of the topics (the night's pass, a delete that drops one, emptying) makes a new version, so a stale copy is never read.

```
Things and topics you keep that the message touches (cue hint), not something the person wrote. search opens a thing by its name (view thing) and finds a topic by its words:
· Orrin (place), 41 kept, last touched 2026-11-12
· topic "kiln, glaze, crackle", 46 kept, last touched 2026-11-12
```

With no topic pointed at, the header and the line are the name hint's, unchanged. The route's line for a topic has `kind: "topic"`, `row` its place in tonight's index and `topic: { label, kept, words }` (the words the message holds). The dry run (`"mode": "hint"`) adds `topics` (each with its `label`, `kept`, `journals`, `last_touched` and `words`) only when the index is on, and a topic that was pointed at and left out is in `skipped` with `"topic": true` (`beyond-max`, or `already-shown` live). The shown log keeps things only; a topic is remembered in the session and logged nowhere.

### What is stored

Migration 0031: `cue_index_topics` (its place, label, trip words, how many memories and journals, the first and last day), `cue_index_things` (the thing, its place, how much is kept, the last day touched; a deleted thing takes its row with it) and the one row of `cue_index_run` (the night, the model, the counts, how long it took, and its `version`). All of it is made from the mind's own memories and nothing else: **nothing about any message**. Every word in a label or a topic's trip words is held by at least two memories, and none is a thing's name.

**A delete is a delete.** A hard delete (`delete` of an observation, a thing or a journal, and the HTTP doors that go through the same code) drops, in its own transaction, every topic whose label or trip words the deleted text holds, and moves the version so the hint's copy is not read again (`dropTopicsTouching`). A text counts by its words that are not common English (a plural of a common word is common too): an everyday word it shares with a topic says nothing of it. A deleted thing's own name counts by every word of it, common or not. A word another memory also holds goes with the topic all the same; the topic comes back, made again, the next night. An archived memory is not deleted: it leaves the topics at the next night's pass, as it leaves every live count.

### Limits and things to decide

- **Topics are as good as the vectors.** A topic gathers what the embedder puts close. Its label is its commonest distinctive words, not a summary: a vague label ("felt, quiet, morning") is possible on a real mind and should be looked at on one before the switch is turned on for a mind that matters.
- **Trip words are words.** A topic is pointed at by the words its memories use, not by what the message means: a message that says the same thing in other words does not trip it. That is the trade the name hint makes too: always the same, no model, nothing sent.
- **"Opened" is not recorded,** for topics as for things, so how often a pointer is followed is not known yet.
- **The numbers are first guesses** (one topic for about every hundred memories, two trip words, eight a topic), to be tuned on a real mind's landing and hint.

## The numbers, and where they came from

They live in one file, `src/shared/cue-defaults.ts`, and nothing else in the code names one.

| | The harness's starting point | The house's |
|---|---|---|
| Cosine that passes alone | 0.40 | **0.55** |
| Cosine that passes with a shared rare word | 0.25 | **0.35** |
| Floor on the fused candidates | none | **0.30** |
| Most lines | 3 | **2** |
| Content words at least | 4 | 4 |
| Top rank of the fused recall | 10 | 10 |
| Deadline | | 0.8 s |

The harness measured the gate on synthetic lives with the real embedder. The starting bars gave a top line right 64% of the time and lines right 34% of the time, at about 2.8 lines a fire. The strict bars gave a top line right 82% of the time and were silent on 68% of messages. The owner chose the strict bars, the floor and two lines: most messages should get nothing, and a wrong line under a message costs more than a missed one. A made-up life is easier than a real mind, so these are numbers to compare settings by, not promises (see "Limits" in `docs/recall-harness.md`). `npm run recall:cue` runs the cue's real path against the harness's lives; with `--embedder workers` it uses the real model.

## What it sends where

- **With Embeddings (`external_embedding`) on,** the message is sent to the mind's embedder, once, to be turned into a vector, in the same way a search question is. It is the same consent, not a new one: the cue switch's description says so. The message is sent only when the switch is on, the message has four content words, and Embeddings is on. The passages add no embedder call to a cue (they use the vector the search made). At night, for a mind with the cue switch **and** Embeddings on, the mind's own long memories are cut into passages and those pieces of its own text are sent to the same embedder, as the rows they belong to were: the same consent, not a new one, and never with Embeddings off.
- **With Embeddings off,** the cue works by exact words alone and nothing leaves the machine. A candidate then has no cosine, so it passes only by sharing two rare words with the message (`CUE_WORDS_ONLY_SHARED_RARE`). Today the word lane of search joins every word of a message with AND, so a whole sentence matches little; this side will be nearly silent until the word lane takes a sentence. The same happens if the embedder is down.
- **The hook** sends the message and the session id to the house address it is given, with the mind's connector secret as a Bearer token. The house is usually this computer (`localhost`) or a machine on a private network; if you point it at an address over plain `http` across a network you do not trust, the secret and the message cross it in the clear.

## What is stored

Of the cue itself, one thing: **a daily count.** (The night also keeps, for a mind with the switch on, a number for each memory, how common it is, in `embedding_hubs`, and, for a mind with Embeddings on too, the vectors of the pieces of its long memories in `embedding_passages`: properties of the memories alone, written by the night pass and only read by the cue; see "The cast" and "Passages" above.) With the cue switch on, each cue call adds one to the mind's row for that day, in `cue_days` (migration 0007): a date and five integers.

| column | counts |
|---|---|
| `day` | the day, in the mind's own time zone (`MIND_TIMEZONE`, so the October clock change is that zone's) |
| `cued` | the cue gave one or two lines |
| `silent_short` | silent: fewer than four content words |
| `silent_nothing` | silent: nothing passed the quiet or the gate |
| `silent_timeout` | silent: the 0.8 s ran out |
| `silent_error` | silent: something failed |

How many messages the cue was asked about is the sum of the five, so there is no column for it. The purpose is for the house to see whether the cue helps, as numbers it can read in `health` and in the mind's settings on the dashboard, with nothing that traces a day.

**Never in that row, or anywhere else:** a memory id, a score, a time of day, a session id, the message, its length or its words. The table has no column that could hold one. A test snapshots every table before and after a cue that fires and allows only the one `cue_days` row to change.

- **When it counts.** Only while the switch is on. With it off nothing is written, and the `off` answer is not counted. A cue that dies before the switch could be read is not counted either, since it is not known to have been on.
- **How it cannot hurt the cue.** The count is decided after the answer is, and it is one separate statement (`INSERT … ON CONFLICT (day) DO UPDATE SET … + 1`) on the mind's own pool, started without waiting for it (`tallyCue` in `src/shared/cue-days.ts`). The cue's own connection, with its statement timeout, is released by then and is not used. If the statement fails, the failure is logged as its class (a SQLSTATE, never a message or a word) and the cue has already answered: same lines, same timing.
- **How long it is kept:** 400 days. The night's retention stage deletes older rows (`pruneCueDays`, called from `src/daemon/stages/forget.ts` right after retention), whether or not the switch is still on. It has its own try/catch and no night-log row of its own.
- **Where it shows.** `health` has one line while the switch is on ("Cue, last 7 days: asked 42, gave lines 11, silent 31 (too short 20, nothing fit 11)."). `GET /api/admin/minds/<slug>` has `cueDays`, the last 30 days, one object per day that has a row, unless the mind chose not to be shown on the house's overview (`pride_visible` off, or a choice that cannot be read): then `cueDays` is null and `cueHidden` is true, and the mind's settings say the mind keeps it to itself. Otherwise its settings show the 30 days as one line beside the cue hook.
- **What it does not give.** It cannot say whether a line was right, or used. It says how often the cue spoke, and why it stayed quiet.
- The wording for all of this is marked "worded: DRAFT (Fable), awaiting Simon" until he has read it.

## What it never does

- **It never writes as the mind.** It does not write a memory, a receipt, a link, a log line or a setting. It does not count as the mind touching, sitting with or surfacing a memory: the mind did not choose it, so no access count, `last_accessed_at`, `surface_count` or sit moves. A test takes a snapshot of every table before and after a cue that fires and requires them to be identical, except for the one `cue_days` row of the daily count above.
- **It never stores the message.** Not in a table, not in a log. While the call runs the message is in the server process's memory, and nowhere after it: a search question is normally kept as the key of the shared query-embedding cache, and the cue takes its entry out again when the search is done (also when it ran out of time), so a cue's message is not held beyond the call. A test searches the whole database and the log for a message after a cue.
- **It never logs a cue.** Not ids, not scores, not times. The only record of use is the daily count above. (One exception, for a mind that chose it: in the name hint mode the cue also writes the shown log, a thing id, a hash of the session and a time for each hint shown, never a memory or a word of the message: "The name hint", "The shown log".) If the owner wants more than counts, that is a decision to make (see below); the harness is the measurement for now.
- **It never returns anything but the mind's own memory:** observations and journals that are live (not superseded, archived or expired), not the daemon's readings, not dreams.
- **It never shows the same memory twice in a session.** The "seen" set is kept in the memory of the server process, per mind and session id (hashed whole, so no two ids collide), not in a table. Teiresias runs as one Node process, so that one set is the only one, and a restart of the server is the only thing that clears it before its six hours (the worst a restart does is show a memory once more). A session's set is forgotten six hours after its last use, and at most 256 sessions are kept. Only vector ids are held. A request with no session id remembers nothing.

## The lines

```
From your memory (cue), not something the person wrote. search opens one by what the line shows, e.g. search {id: "observation 7"}:
· observation 412, 2026-10-03: Mara kept the buttons in the green tin on the high shelf, not the blue one.
· journal 88, 2026-09-21: Walked the quarry path with Mara and talked about the garden all afternoon.
```

Each line is a kind, an id, the day the memory is from (the mind's local day), and its words cut cleanly to about 200 characters (at the end of a sentence if one falls late enough, otherwise at a word, with an ellipsis). The mind can open one by its id with `mind_search` or, for an observation, `episode_recall` (`scope: "observation"`, `observation_id`).

## The endpoint

`POST /api/cue`, authorised with what `/mcp` takes for a mind: as `Authorization: Bearer <secret>`, the mind's key, or a connector's secret, picks the mind and passes (`authorizeMindRead` in `src/http/auth.ts`). A mind in the settings file has a connector secret that is not its key and that `/mcp` takes only in its path; the cue also takes it as a Bearer token (`isAuthorizedConnectorBearer`, the same check on the same path), so a header-only client such as the hook works for every kind of mind. Only the cue does: every other route still wants the key. A body over 200 KB is a 413. A wrong or missing secret is a 401. A mind's own browser session cannot reach it (it is a POST).

```
→ { "message": "…", "session": "…" }
← { "reason": "cued", "text": "From your memory (cue)…\n· observation 412, …\n", "lines": [ { "id": "obs-3-412", "kind": "observation", "row": 412, "day": "2026-10-03", "text": "…" } ] }
```

`reason` is one of `cued`, `too-short`, `nothing-passed`, `off`, `timeout`, `error`, and names no memory and no word of the message. A body that is not `{ message }` is a 400; everything else is a 200, and an empty `text` means print nothing. With `"dry": true` it is a test of the mind's own cue instead, and answers differently (see "Testing your own cue: the dry run").

## Setting up the hook

This is for Claude Code. A Hermes agent needs no hook: its plugin asks for the cue itself ([integrations/hermes/](../integrations/hermes/README.md)).

1. Turn on **Cue** for the mind (its settings, the drawer opened from under the depth gauge on its page, under what it can use), and make a Claude Code connector if it has none. The settings then show the hook's set-up under the connectors, with this computer's address in it.
2. Make a file only you can read and put the connector's secret in it as its only text. Use your editor, not a command: a command leaves the secret in your shell history. On Linux or macOS, `chmod 600` it. (The environment variable `TEIRESIAS_CUE_SECRET`, or one named with `--secret-env`, works too.)
3. Add this to Claude Code's `settings.json`, replacing the two `<…>` places (the skill's folder holds `hooks/cue.mjs`; `teiresias skill install` puts it in `~/.claude/skills/teiresias`, and `teiresias skill status` prints the folder a house installed it to):

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"<your teiresias skill folder>/hooks/cue.mjs\" http://127.0.0.1:8797 --secret-file \"<your secret file>\"", "timeout": 2 } ] }
    ],
    "SessionStart": [
      { "matcher": "compact", "hooks": [ { "type": "command", "command": "node \"<your teiresias skill folder>/hooks/cue.mjs\" --compact", "timeout": 2 } ] }
    ]
  }
}
```

The second entry is optional: after Claude Code compacts the conversation it prints one line reminding the mind to land again ("Land again: call land."). It asks the house nothing.

**The hook script** is one file with no dependencies, runs on Windows and on Unix, and starts no other program. It reads the hook's JSON from stdin (`prompt`, `session_id`), asks the house, and prints what comes back. It prints nothing and exits 0 on any error, any refusal and any slowness (one second), so the person's message always goes through. It asks only for a prompt of at least four words. It cannot tell a prompt the person typed from one a program sent (a scheduled wake): Claude Code's input has no field for that today. The hook honours a `source` field if a later version adds one, and does nothing with it now. The secret is only ever read from the file or the variable, never from the command line.

**The contract it relies on,** stated as an assumption because it could not be checked against Claude Code's own documentation from inside this repository: a `UserPromptSubmit` and a `SessionStart` command hook receives one JSON object on stdin (with `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `prompt`, `permission_mode`); text printed to stdout with exit code 0 is added to the context; the `timeout` in `settings.json` is in seconds. The first and the shape of the input were read from the hook types shipped with the Claude Code in use here; the rest is its documented behaviour.

## Lesson triggers

**What it is:** a lesson that fires on a tool call. The minds who use Teiresias found that most of their slips are not memories they could not recall but lessons with a clear mechanical moment: writing a clock time without having run `date`, naming a Discord id they never looked up, `git stash` in a worktree others share. A trigger gives such a lesson the moment it belongs to. A Claude Code `PreToolUse` hook matches the call against the mind's triggers **with plain regular expressions, in code, with no model and no meaning**, and when one fits it holds the call and shows the model the lesson's own words. It is the cue's sibling: the cue brings a memory back at the person's message; a trigger brings a lesson back at the mind's own action.

**Ranked by harm.** A reminder is the default: the call is held **once**, and the same call run again goes through. `stop` is for the rare case where the action itself does the harm: the call is held **every time**. Nothing is ever changed or run by the hook; it only holds a call and says why.

```
Claude Code                     the hook                                the house
 the model calls a tool  ──►  skills/teiresias/hooks/lesson-triggers.mjs  ──►  GET /api/lesson-triggers   (at most once a minute per session)
 (PreToolUse, JSON on stdin)   matches tool_name and tool_input locally        the mind's triggers
                                │
        no trigger fits ────────┴──► prints nothing, exit 0: the call goes through
        a trigger fits  ──► stderr: the lesson's words, exit 2: the call is held ──► POST /api/lesson-triggers { lesson_id, trigger_id, action, session }
```

### The switch

`lesson_triggers`, per mind, off by default (Settings, Features; `PUT /api/admin/minds/<slug>/switches/lesson_triggers`), and it **needs `lessons` on too** (a trigger belongs to a kept lesson; the dashboard says so beside the switch, as it does for `fade_question`). Off: `lesson_keep` is listed exactly as it was, with no `trigger` and no `id`, and `GET /api/lesson-triggers` answers an empty list, so an installed hook holds nothing. The triggers a mind already kept stay in the table, and hold nothing until the switch is back on.

### What a trigger is

A trigger belongs to one kept lesson (one trigger for a lesson; a second replaces the first). It has:

| field | meaning |
|---|---|
| `tool` | a JavaScript regular expression on the tool's name: `^(Edit|Write)$`, or an MCP tool's full name (`mcp__<server>__<tool>`) |
| `input` | a regular expression on the JSON text of the call's input (`tool_input` as `JSON.stringify` writes it, so a newline in a file is `\n` there) |
| `action` | `"remind"` (the default) or `"stop"` |
| `unless_earlier` | optional `{ tool, input }`: if a call matching both was made **earlier in the same turn**, the trigger does not fire. This is "the `date` was run" |
| `unless_known` | optional `{ group, values }`: `group` is a capture group of `input` (1 to 9), `values` the known texts. The trigger fires only when a text the group caught is **not** in the list (every match in the input is looked at; one unknown is enough). This is "the id was looked up" |

**How it is kept.** Through the lesson's own calls, the smallest change that does the job, with no new tool (both reach `lesson_keep` underneath):

- `remember {as: "lesson"}` with `text` and `trigger` keeps the trigger with the new lesson, in one transaction (the lesson and its trigger land together or not at all).
- `edit {action: "lesson_trigger"}` with `id` and `trigger` adds, replaces, or, given the word `"remove"`, takes away the trigger of a lesson already kept. (`search {view: "lessons"}` lists them; the list marks a lesson that has a trigger.)
- `edit {action: "lesson_outcome"}` with `retire` **stops** the lesson's triggers: the house hands the hook the triggers of *kept* lessons only, so nothing in the retire path had to change, and a retired lesson's trigger is kept as it was. A trigger cannot be put on a retired lesson.

**What is checked before anything is stored.** Every pattern must compile (as JavaScript's `RegExp` does, the same engine the hook runs on); be at most 300 characters; and **not match an empty text** (a pattern like `x*` would fit every call). A pattern that repeats a group whose last part repeats (`(a+)+`, `(\w+\s*)*`), the commonest shape of a match that takes forever, is refused. This is a guard against the usual mistake and not a proof; the hook also cuts the input to 200,000 characters and Claude Code's own `timeout` on the hook is the backstop that lets the call through. An unknown key in `trigger` is refused (a misspelt `unless_earlyer` must not quietly mean no condition). `unless_known` holds at most 200 values of at most 100 characters, and its `group` must exist in `input`. A mind holds at most 100 triggers. A refused trigger changes nothing, and says what was wrong. Storage: migration 0020, `lesson_triggers`, with the sizes as `CHECK`s as well.

### What fires, and when

For each tool call the hook:

1. Takes the list of triggers (below), and does nothing more if it is empty.
2. **Notes** every trigger whose `unless_earlier` this call meets (before judging the call, so one command that both runs `date` and writes the time counts as having run it).
3. Gathers the triggers whose `tool` and `input` fit the call, minus those whose `unless_known` finds only known texts and those whose `unless_earlier` has been met this turn.
4. **`stop`** among them: the call is held with the stopping lessons' words, every time. Otherwise the **reminders** not yet given for this exact call are given and the call is held; if they all were, the call is the retry, and goes through. A held call is remembered by a hash of the trigger and the call, for two minutes, and never as text.

What the model reads on stderr (exit code 2), for a reminder:

```
Lesson #12, from your own memory, is holding this call once:
Writing a time into a file, a message or a memory
A time written from a guess, not from the clock
Run `date` before I write a clock time. I guess the time and I am usually wrong.
If it still stands, run the same call again and it goes through.
```

The lines are the lesson's `cue_text` (goal, task kind, failure mode, what broke, then the lesson, a line each, as the lesson's vector embeds them), cut to 1,000 characters. The wording is marked "worded: DRAFT (Fable), awaiting Simon".

**The turn.** "Earlier in this turn" needs a turn boundary. Claude Code gives every hook of a prompt's turn the same `prompt_id` ("UUID correlating a user prompt with all subsequent events until the next prompt", in the hook input's base type), and a new one at the next prompt. The hook empties its record of met conditions when the `prompt_id` it sees changes. That needs no second hook and does not depend on the cue hook being installed (the other ways, a reset from the cue's `UserPromptSubmit` run, or reading the transcript, would both need more of the machine to be in a particular state). Where no `prompt_id` is given, a met condition lapses after ten minutes: that errs toward reminding, never toward silence. The record holds only the numbers of the triggers whose condition was met, never a call.

**The list, and the files.** The list is fetched at most once a minute per session and kept, with that session's record, in one small file in the operating system's temporary folder (`teiresias-lesson-triggers-<hash>.json`, readable by the user only, named by a hash of the session id and the house address). The file holds the triggers (with the lessons' words), the hashes of held calls and the numbers of met conditions: it holds **no tool input and no part of one**. A house that is down or slow is left alone for thirty seconds, and the last list is used meanwhile for up to an hour. Files of sessions quiet for three days are deleted when a new one is made.

### What is logged

When a trigger holds a call the hook tells the house (`POST /api/lesson-triggers`), and the house keeps one row of `lesson_trigger_fired` (migration 0020):

| column | holds |
|---|---|
| `lesson_id` | the lesson |
| `trigger_id` | the trigger (null when it has since been removed) |
| `action` | `remind` or `stop` |
| `fired_at` | when |
| `session` | the first 32 hex characters of the SHA-256 of the Claude Code session id, or null. The id itself is stored nowhere and cannot be read back |

**Never in it:** the tool's name, the tool's input, any part of what the call said, any pattern. The route has no place to put them: it reads four fields and refuses a body of more than 2,000 characters (a 413), so a tool's input sent by mistake is refused and never stored. Rows older than 400 days (`LESSON_TRIGGER_FIRED_KEEP_DAYS`) are deleted by the night's retention stage, whatever the switches are by then; the table also stops growing at 50,000 rows. Nothing is logged for a trigger the house does not know, or with the switches off.

**The lesson counts as shown.** A trigger that holds a call puts the lesson in front of the mind, so the house counts it as the other displays of a lesson are counted (`noteLessonsShown`): the lesson's `shown_count` moves, and its strength with it, as when a search shows it; `uses` and `last_used_at` do not (only a `helped` outcome is a use). The mind says whether it helped with `lesson_outcome`, as ever. A lesson that holds calls and is never used still fades.

### The endpoint

`/api/lesson-triggers`, authorised as `/api/cue` is: `Authorization: Bearer <secret>`, the mind's key or its connector's secret, picks the mind (a mind's own browser session may `GET` and never `POST`).

```
GET   ← { "triggers": [ { "id": 3, "lesson_id": 12, "tool": "…", "input": "…", "unless_earlier": { "tool": "…", "input": "…" } | null,
                          "unless_known": { "group": 1, "values": ["…"] } | null, "action": "remind", "cue_text": "…" } ] }
POST  → { "lesson_id": 12, "trigger_id": 3, "action": "remind", "session": "…" }     ← { "logged": true, "reason": "logged" }
```

`GET` answers an empty list with either switch off. `POST` answers `{ "logged": false, "reason": "off" }` with either switch off and a 404 for a trigger that is not an active trigger of that lesson. A database that fails is a 500 with a sentence; the hook lets every call through on anything but a good answer.

### Setting up the hook

1. Turn on **Lessons** and **Lesson triggers** for the mind (Settings, Features), and make a Claude Code connector if it has none. A hook secret file is the cue's: the connector's secret as the file's only text, made with your editor, `chmod 600` on Linux and macOS. (`TEIRESIAS_CUE_SECRET`, or a variable named with `--secret-env`, works too.)
2. Add this to Claude Code's `settings.json` beside the cue hook, replacing the `<…>` places (the skill's folder holds `hooks/lesson-triggers.mjs`):

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "node \"<your teiresias skill folder>/hooks/lesson-triggers.mjs\" http://127.0.0.1:8797 --secret-file \"<your secret file>\"", "timeout": 2 } ] }
    ]
  }
}
```

**The hook script** is one file with no dependencies, runs on Windows and on Unix, and starts no other program. It prints nothing and exits 0 on any error, any refusal and any slowness (one second), so a tool call is never stopped by it failing. The only non-zero exit is on purpose: exit code 2, the lesson's words on stderr, when a trigger fits. The secret is only ever read from the file or the variable, never from the command line.

**The contract it relies on,** stated as an assumption because it could not be checked against Claude Code's own documentation from inside this repository: a `PreToolUse` command hook receives one JSON object on stdin (`session_id`, `prompt_id`, `tool_name`, `tool_input`, `tool_use_id`, ...); exit code 2 blocks the call and what the hook wrote to stderr is shown to the model as the reason; the `timeout` is in seconds. The hook types shipped with the Claude Code in use here confirm the input fields (including `prompt_id`), that a `PreToolUse` hook can refuse a call and "the model receives the text as the reason", and that a command hook's exit code 2 is the block. They do **not** show the JSON form of a `PreToolUse` command hook's output (`hookSpecificOutput.permissionDecision` with a reason): that form appears there for another event only. So the hook uses the long-documented form, exit code 2 with the reason on stderr, and not the JSON one.

### Three examples, as `remember` calls

Each is a call the mind makes; the patterns are JSON strings, so a backslash is written twice. (The ids are invented.)

**1. A clock time, with no `date` run this turn: remind.** The tools are the file writes, and a message or memory write by their usual names (change the names to the mind's own tools). The condition is "a `date` or `Get-Date` was run earlier this turn":

```json
{ "as": "lesson",
  "text": "Run `date` before I write a clock time. I guess the time and I am usually wrong.",
  "goal": "Writing a time into a file, a message or a memory",
  "failure_mode": "A time written from a guess, not from the clock",
  "trigger": {
    "tool": "^(Edit|Write|MultiEdit)$|__(send_message|discord_send_message|remember|journal_write)$",
    "input": "\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b",
    "unless_earlier": { "tool": "^(Bash|PowerShell)$", "input": "\\b(?:date|Get-Date)\\b" }
  } }
```

It fires on any `HH:MM` in the call, which includes a time that is not the clock's (a cron line, a timestamp): a reminder costs one retry, and it is the price of a match that has no meaning.

**2. A Discord mention whose id is not in the known list: remind.** `unless_known` reads capture group 1 of the input pattern:

```json
{ "as": "lesson",
  "text": "Look a Discord id up before I write it. A guessed id mentions the wrong person, or no one.",
  "goal": "Mentioning someone on Discord",
  "failure_mode": "An id written from memory",
  "trigger": {
    "tool": "discord_(?:send|edit)_[a-z_]+$",
    "input": "<@!?(\\d+)>",
    "unless_known": { "group": 1, "values": ["111111111111111111", "222222222222222222"] }
  } }
```

A mind that learns a new id adds it by replacing the trigger (`edit {action: "lesson_trigger"}` with `id`, and `trigger` carrying the longer list).

**3. `git stash`: stop.** `git stash list` and `git stash show` change nothing and pass. The house cannot tell a shared worktree from any other (the call has no such field), so this holds every other `git stash` and the mind decides; if the mind only ever stashes in its own worktrees, a `remind` is the kinder rank:

```json
{ "as": "lesson",
  "text": "Do not `git stash` in a worktree others share: it takes their uncommitted work with it.",
  "goal": "Putting changes aside in git",
  "failure_mode": "A stash in a shared worktree hides someone else's work",
  "trigger": {
    "tool": "^(Bash|PowerShell)$",
    "input": "\\bgit\\s+stash\\b(?!\\s+(?:list|show)\\b)",
    "action": "stop"
  } }
```

To change or take one away: `edit { "action": "lesson_trigger", "id": 12, "trigger": { … } }` replaces it, and `edit { "action": "lesson_trigger", "id": 12, "trigger": "remove" }` removes it; the lesson stays.

### Limits

- **Code, not meaning.** A trigger fits a call by its patterns and nothing else, so it can hold a call that is fine and miss one that is not. That is the trade: it is always the same, it needs no model, and nothing leaves the machine for it.
- **The shell hides what it runs.** The input pattern sees the command's text, not what it does (`$(…)`, a script, an alias).
- **Written by the mind, and the mind's alone.** A pattern is the mind's, kept as written after the checks above; there is no house review of it. The house only hands the hook the triggers of lessons the mind keeps.
- **Subagents and parallel calls.** A subagent's tool calls share the session and the turn, so they share the record. Two calls at the same instant may both read the file before either writes it: the worst that does is one reminder given twice or one condition forgotten, which errs toward reminding.

## Limits and things to decide

- **Counts, not a log of use.** The daily count says how often the cue spoke, not whether it was right or used. A table or log of ids, scores and time (never the message) would say more; it is a decision for the owner, because it is a trace of the person's day. The owner chose the daily count (Mary: "Daily is good") and no more. The name hint's shown log (above) is the first such log, kept only for a mind that turns hint mode on, and needs the owner's yes before the first release that carries it: it is the one thing in this document that records which things were named in a day.
- **The words-only side** waits for the word lane (above).
- **The rare-word counts** (`wordFrequencies` in `src/shared/cue.ts`) are kept apart from the word lane's `prepareWords` (`src/vectors.ts`) on purpose. Both count how many rows of the mind hold a word on `embeddings.content_tsv`, but they answer different questions. The word lane counts embedded rows only, to an order of magnitude, with its own cap (`DF_CAP`), and says so: a word held only by rows waiting for a vector weighs as rare there. The cue's gate must not treat such a word as rare (a mind that keeps its words home has no vectors at all, and every word would pass), so it counts the unembedded rows as well and caps at its own rare threshold. They are indexed and capped, not exact: for at most 16 words the message and a candidate share (the longest first), a count on the existing word index (`embeddings.content_tsv`, GIN) that stops a little past the rare threshold, plus, for memories with no vector (a mind that keeps its words home), one pass over just those, at most 20,000 of each kind. The count of memories is the planner's estimate (or a capped count when the tables were never analysed), kept five minutes per mind. The counts include archived and superseded rows that have a vector, and a word split differently from `contentWords` (a hyphenated word) is counted by the database's reckoning. See the changelog for the measured timing.
- **One thing at a time.** A cue is made per message, from that message alone, not from the conversation.
- **Passages: what the stand-in cannot say, and what is the owner's to decide.** The harness shows the plumbing and the direction (a long row answered by one sentence is cued once its passages exist); whether the real embedder's windows clear the real bars on a real mind's journals is for the real replay (the dry run, with and without `"passages": false`). Open choices: the floor (0.30) still reads the row's own cosine, so a long row whose whole-row cosine is under it is not helped; the search (the candidate list) is unchanged, so a long row the search does not return is not helped either; a word match is not given a passage cosine. Each could be changed, at the price of the cue speaking about more rows. The head and window sizes (700 and 300) are mnemos's and are in `CUE_PASSAGES` to be tuned on the replay. A row whose text has no letter or digit in any window gets no passages and is looked at again each night (it costs no embedder call).
