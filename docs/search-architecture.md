# Search architecture

**Status:** partly built. Hybrid search (meaning plus words, fused) is in the code and is what `mind_search`, `/api/search` and the cue use. The query planner, the lexical-first modes, trigram indexes and a separate search service are still only proposed, and are marked as such below.

**Scope:** how a mind's memories are found in the local PostgreSQL/pgvector runtime, and what has not been done.

**Decision:** keep vectors, and keep the cheaper word lane beside them. Vector search does not have to do every retrieval job.

## What exists

One search (`searchHybrid`, `src/shared/mind-helpers.ts`; the same core behind `mind_search`, `/api/search` and the cue) does this:

1. embeds the question as written, with the mind's own model (mood does not change the text; it only reorders results afterwards);
2. runs the vector search (`queryVectors` in `src/shared/mind-helpers.ts`, over `vectorSearch` in `src/vectors.ts`), comparing only against vectors stamped with that model;
3. then, one after the other, runs the word lane (`vectorLexical`, `src/vectors.ts`, mode `any`, described below), which also finds rows still waiting for a vector (`src/shared/unembedded-lexical.ts`);
4. fuses the two ranked lists by Reciprocal Rank Fusion (`fuseRankings`, `src/shared/hybrid-search.ts`, `SEARCH_RRF_K` = 60). Only the order is fused: each memory keeps its own cosine as its score, and a word match with no cosine is marked as a word match.

Also built:

- **Filters before ranking.** `VectorQueryFilter` (`src/vectors.ts`) takes `sourceTypes`, `excludeSourceTypes`, `archivedObservationsOnly` and `createdBefore`, applied in SQL before the top-K cut, so a narrow search (only journals, say) gets its own top-K. Every search leaves out the stored image vectors (`withoutImages`, `src/shared/mind-helpers.ts`).
- **Degraded modes.** If the question cannot be embedded (the embedder is down), or the mind keeps its queries home, the word lane runs alone and the result says so. If the word lane fails, the search falls back to vector only.
- **Retired lines.** A superseded or expired memory is left out of `mind_search` unless asked for, and a journal that restates a replaced fact is placed below the current one (`src/shared/newer-first.ts`, described below).

## What is still proposed

None of the following exists. It is a direction, not a plan with a date.

- **A planner** (`planSearch`, a deterministic choice among exact, associative and deep recall, with its reason in diagnostics). Today every search is the hybrid one above, and an exact lookup still costs an embedding call.
- **Lexical-first exact recall** that skips the embedding unless word evidence is weak.
- **`pg_trgm` and further full-text indexes** (partial names, fragments) beyond the generated `content_tsv` column the word lane uses.
- **A shared service boundary** (`SearchRequest` -> candidates -> fuse -> hydrate) that every caller goes through. Callers today use `searchHybrid` directly and fetch what they need for the rows they show.
- **Running the two lanes concurrently.** They run one after the other on purpose (the word lane is a quick GIN lookup, and keeping it out of the vector query's transaction suits backends that share one session, such as PGlite in tests).
- **A model-assisted router** for ambiguous queries. If it is ever added it must sit behind a provider-neutral interface and must not be required for exact recall.
- **A tenant-local evaluation set** beyond what the recall harness measures (`docs/recall-harness.md`): exact phrases, rare names, paraphrases with no shared words, supersession questions, image-only queries, empty results and provider failure.

Things that hold for any change: a search stays inside the mind's own database; similarity is evidence, never proof a memory is true; an empty result stays distinct from a failed search; removing pgvector or adding a second search database are not goals.

## The word lane: strict and any

What is built today is the word lane over `embeddings.content_tsv` (generated with the `simple` configuration: no stemming, no stopwords), in `src/vectors.ts` (`vectorLexical`). It has two modes.

- **`strict` (the default).** `websearch_to_tsquery('simple', text)` on the text as given: every word required, quoted phrases, `or` and `-word` honoured, ranked by `ts_rank_cd`. For a caller that asks whether an exact thing is there. Its SQL does not change.
- **`any` (for a question).** `src/shared/word-query.ts` reads the question. Quoted runs stay phrases (adjacent words, never taken apart). Every other word that is not on the stopword list is a unit of its own, and the units are joined with `or`, so a memory matches if it holds any of them. `searchHybrid`, the words-only path (a mind that keeps its queries home, or an embedder that is down) and the recall harness use this mode.

**Stopwords.** A short house list of English function words and question words (`WORD_LANE_STOPWORDS`), not Postgres' `english` list. The index is `simple` and minds write in several languages, so a list cannot be complete; a word that is everywhere in a mind is held back by its weight instead, and a word held by 2,000 rows or more is left out when the question has something more specific to go on. Words of other scripts and languages are not filtered by the list. There is no stemming: it would mean a different index configuration on every mind's largest table, and the harness has no question that would show a gain.

**Weights.** A row's score is the sum of the weights of the units it holds, plus `ts_rank_cd(content_tsv, q, 32)` (squeezed into 0 to 1) so that, between rows with the same units, the one whose words sit closer together comes first.

| Unit | Weight |
|---|---|
| a word | `ln(1 + 2001 / df)`; df is the number of rows holding it, counted through the GIN index and cut off at 2,000 (about 7.6 for one row, 3.1 for a hundred, 0.69 for 2,000 or more; a word no row holds counts as one row) |
| a quoted phrase | the sum of its words' weights, times 1.5 |
| the whole question as one phrase | scored, never required: when an unquoted question of three to sixteen words is found in a row as written, in order, it adds the sum of all the other weights again, so an exact sentence ranks first |

**Ties.** Rows with the same score come back newest first by their own source id, numerically (the unembedded branch exposes the same column, so the merge orders alike), and by the id as text only after that: as text, `obs-1-10` would sort before `obs-1-9`. In rank fusion, word matches that tie on score share the rank of the first of them, so the order the lane gives them for display does not outvote the vector lane's judgement of which equally-worded memory is closer (`src/shared/hybrid-search.ts`).

**Bounds.** At most 32 distinct words and phrases are read from a question, in the order written, before anything is counted or sent. At most 12 units go into a query as matches, plus one more that only scores (the whole question as a phrase; a row earns it only if it also holds the function words that were dropped, in order). A word that no row holds (a typo) weighs what a rare word weighs and is the first unit to fall out when the cap bites. If every word is an everyday one (2,000 rows or more) there is nothing to anchor on, so at most 3 are kept and a row must hold all of them (AND, not OR); a word nobody holds is then an alternative (`a b or typo`). The counts behind the weights cover the embedded rows only: counting the rows still waiting for a vector would mean building a tsvector over each on every search, for a weight that only needs the right order of magnitude. Each count reads the word's whole posting list from the GIN index (the `LIMIT` only stops the heap fetches early), so the cost is the posting-list read, once per word. Words are letters, digits and their combining marks and joiners (so Devanagari, Thai, Arabic with diacritics and Persian with ZWNJ stay whole), and the stopword rule holds inside quotes: a quoted run of function words only is dropped. `LIMIT $2`, and the pool's statement timeout. The query reaches the GIN index when it is selective and reads the table when most rows match, as the strict query does. In the recall harness (stand-in embedder) the word lane alone went from 51% to 79% recall@10; `docs/recall-harness.md` says how to repeat it.

## The current fact before the one it replaced

**What was measured.** The recall harness asks "where is X now" about a fact the mind has since changed (`docs/recall-harness.md`, the `temporal` kind). The current observation is the answer; the observation it superseded, and an older journal line that says the old fact, are wrong. With the real embedder (medium life, seed 20261108) a wrong line came first in `mind_search` on 38% of those questions and in the cue's top line on 89%.

**What it was.** Three different things, told apart in the order below (counts in the changelog).

1. *A superseded or expired observation leaks.* `mind_search` drops those after the search, in one filter on the candidates, unless `include_expired`. Two roads around that filter were found and closed: the Connected block (the other end of a link was shown whatever its state) and the plain-text fallback (the ILIKE search that runs when neither lane found anything). Every other road was checked and has a test: the meaning lane, the word lane (`any`), rows still waiting for a vector, a words-only search, Closest, the named entity's pull, and the cue (`tests/mind-search-retired.test.ts`). The word lane's strict mode is not a road into `mind_search` (only `identity-diff` asks for it). The harness itself never showed a superseded line in a result: this was latent, not what the 38% was.
2. *A journal restates the old fact.* This is what the 38% was. A journal has no supersession, and "Left the kiln at the harbour, as before" is a true record of its day; it is also nearer the words of the question than "The kiln was moved to the shed last week". Nothing is wrong with the journal. It should not stand above the current fact for a present-tense question.
3. *An older observation the mind never superseded.* Not present in the harness life (it supersedes all 24 pairs it makes, and loads rows directly, so the write path's own check, `detectContradictions` in `src/memory/observations.ts` at `contradictionSimilarity`, which supersedes at `autoSupersede` and needs the embedder up, never runs in it). Not handled here either: see below.

**The rule** (`src/shared/newer-first.ts`). Where two lines are both in the results and one is newer and says the fact changed, the older goes just below it. "Says the fact changed" is only what the mind recorded, never a reading of the question:

- *Supersession.* A live observation N replaced a fact P (`superseded_by` / `supersedes`, followed back `CHAIN_DEPTH` = 6 replacements). A **journal** that restates P goes below N when it was recorded or happened before N (`happened_at` first, else `added_at` / `created_at`), is as near to P as the house's `contradictionSimilarity` (the bar that flags a supersede at write time, measured on real supersede pairs for the Workers model) and nearer to P than to N. A journal has no entity, so none is compared: a journal that sounds as near to a replaced fact as the bar says is treated as restating it, whichever entity the replacement belongs to (by design; tested). P itself, when it is in the list, goes below N too, but only where the caller asks (`replaced`): a search and the cue leave a superseded row out before they rank, so there the branch can never fire. Only the recall harness, whose fused list is the raw `searchHybrid`, asks.
- *The mind's own words, read as ageing reads them* (`src/memory/ageing.ts`, one helper, `standingOverturns`, shared by both). Only the mind's own links count: confirmed, not shadow, written by the mind or confirmed by it in its words. An `overturned` link from a newer line to an older puts the older below, unless an own `kept_despite` link to it is later than its latest overturn (then the mind keeps it). A `changed_mind` link does the same with no exemption: it is the mind saying it changed its mind, so the newer line is its present word, although ageing does not quiet a memory on it.

It only moves a line down, among the lines already there, to just below the newer one. It adds none and removes none; the older line keeps its place in the results, its date, its tag. It is applied to the lines that will be shown, so which lines are shown never changes, only their order: in `mind_search` to the Memories already chosen, and to the (at most three) lines Closest prints; in the cue only inside the gate's window (its top ten), where the lines swap ranks among themselves, so a current line at rank 11 never enters the window and pushes a line out. A search with `include_expired` is left as ranked: it asked for the history. A read that fails is logged by its error class only and the order stands as ranked (in the cue, on its own bounded connection and under its statement timeout).

**Connected and the empty answer.** A superseded predecessor that the mind itself linked to a live memory it is shown beside is history the mind chose to keep: Connected shows it, said to be "(replaced by obs #N)", and it is never an answer (the block is not ranked, and the row is not in Memories or Closest). A superseded row reached any other way stays out, and so does a line that merely ran out. When nothing current matches but retired lines would, the answer says so in one line ("Nothing current matches; N older lines do: include_expired shows them.") instead of an empty list.

**Cost.** Read-only and sequential. Up to four statements per search or cue: the dates and states of the lines (one), the mind's own links (one), the chain of replacements (only if a live observation in the list has a predecessor and a journal is in the list), and the vector comparison (only if there is a journal-and-replacement pair, at most `MAX_TRIPLES` = 240, the best-ranked first; when the cap trims, one line is logged with counts). A search where nothing is retired reads two (it read four before), one with a supersession and a journal four (five before). None for fewer than two memories.

**What it does not do, on purpose.**

- It does not read the question. No "now", no "currently", no words of any language, so there is nothing that works in English and not elsewhere. The cost: "where was it before" asked *without* `include_expired` meets the same order (the older line is still there, below).
- It does not move an older **observation** because it sounds like a replaced fact. The harness measured that: with a vector bar alone, many unrelated observations of the same person sound alike (they share a template), and the rule moved questions that were not about a change. The journal is the case the rule is for, because nothing else says its claim was overtaken. An older observation is moved only when it was itself superseded or when the mind linked it as overturned or changed.
- It does not detect a change the mind never recorded (case 3). The write path catches those when it can; a read-time version would be a guess about every pair of same-entity lines, and the harness cannot show it is safe. If the owner wants one, the shape is the write path's own `autoSupersede` bar, applied at read time to same-entity observations, and it should be decided with that cost in view.
- It adds no switch. It changes the order of results the mind already gets and sends nothing anywhere.

**Measured** (stand-in embedder, seed 20261108; the real embedder is run by the owner): numbers in the changelog's entry and `docs/recall-harness.md`.
