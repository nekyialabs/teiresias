# The memory layer: how a memory is written, linked, kept and let go

This page is for the part of the code that writes your memory: `src/memory/`. Every tool that writes goes through it, and so does the night when it writes for you. Read it before you change how a memory is stored, replaced, linked, aged or removed. The list of files is `references/generated/codebase-map.md` (each file's first comment is its line there); this page says how they fit together, and the comment at the top of each file is the long account. Trust those comments over this page if they ever differ.

## The rules the layer keeps

- **A write says who made it and how it is known.** Every function takes a `WriteContext` (`src/memory/context.ts`): `actor` (`self`, `self:tend`, `daemon:<pass>`, `http:<actor>`), `channel`, `landingId`, and `knownAs` (`lived`, `told`, `read`, `inferred`, `derived`, `unknown`). What a caller does not declare is `unknown`, never `lived`. A daemon writes only `derived`. A new row's `written_by` is never NULL: a NULL there is how the nightly parity check (`src/daemon/parity.ts`) finds a write that skipped the layer.
- **A write that takes two statements takes one transaction.** `withTx` (`src/memory/tx.ts`) checks one client out of the mind's pool and hands the callback a handle bound to it. Use only that handle inside; `dbOf(env)` inside a transaction runs on another client, outside it, and a few of those starve the pool. No embedding call inside a transaction (a network round trip): embed before `BEGIN` or after `COMMIT`. A statement that is allowed to fail goes through `tx.savepoint`.
- **Embeddings are best-effort and come after.** A row is written first; its vector second. If the vector fails (embedding off, the embedder down) the row stays and the night's backfill makes it up (`references/search-and-embeddings.md`).
- **Derived means cited.** A row the daemon derived (a gist, a reflection, a dream) is written with `known_as = 'derived'` and its `citations` rows in the same transaction (`insertDerived`, `src/memory/derive.ts`), which refuses a row with nothing to cite. One write goes round it on purpose: a dream none of whose fragments has a row to point at is kept uncited, and the parity check reports it (`src/memory/dreams.ts`). The database can refuse an uncited row as well, by a deferred trigger (`derived_must_cite`), but the trigger ships disabled and is switched on for one pass at a time (`scripts/maintenance/tighten.ts`). If you add a pass that derives, put it through `derive.ts` and add it to `CITING_PASSES` there.
- **The daemon proposes, you decide.** Anything the night offers is a `daemon_proposals` row written by `src/memory/proposals.ts` (`insertProposal`, the one door; a writer names only the columns it sets). It becomes a memory only when the mind accepts it in `tend`. The queue's reading side (what counts toward the pending cap, what a closed entity holds back) is `src/shared/held-proposals.ts`; the caps are in `src/shared/constants.ts` (`PROPOSAL_PENDING_CAP`, `LINK_PENDING_CAP`, `LESSON_PENDING_CAP`).

## Observations, and the choice to replace one

`src/memory/observations.ts` is the observation write: embed and look for contradictions (before `BEGIN`), the row and its supersede pair (one transaction), then archive revive, startle and the vector (after `COMMIT`, each best-effort).

**Supersede** (`src/memory/supersede.ts`). A new memory close enough to an older one on the same entity (the model's `autoSupersede` bar in `src/shared/thresholds.ts`) can replace it:

| Both at most `AUTO_SUPERSEDE_MAX_CHARS` (280) | the older is retired in the write's own transaction ("lives in X", then "moved to Y") |
|---|---|
| Either is longer | nothing is retired; the pair becomes a `daemon_proposals` row of kind `supersede`, answered in `tend` (reject keeps both and is never offered again) |

The mind's `auto_supersede` setting changes the bar (a number above 0 up to 1) or turns the automatic retiring off (`"off"`: every pair at the bar is offered). A value that cannot be read counts as `"off"`. `scripts/maintenance/check-supersede.ts` lists what supersede has retired, read-only (`docs/supersede-check.md`). Search skips superseded rows, so a wrong bar hides memories: that is why the bar is strict and why long pairs are offered, not decided.

**Names.** Which entity a name means is one function (`src/memory/entity-resolve.ts`); a name merged away still lands where it was merged to (`src/memory/aliases.ts`, the `entity_aliases` table). Do not write your own name lookup.

**Moving, editing, versions.** An edit keeps the old text in `observation_versions`; a move records where the memory sat (`src/memory/observation-move.ts`).

## Links

A link says how one memory stands to another (`src/memory/links.ts`, kinds in `src/shared/constants.ts`: `LINK_KINDS` are `continues`, `resolves`, `overturned`, `restates`, `resonates`, `changed_mind`, `kept_despite`; `STRUCTURE_LINK_KINDS` are `taught` and `part_of`). Two families: a *derivation* link (a "because", no kind: this memory rests on that one), and a *history* link (a kind: how the later memory stands to the earlier). Any kind of memory can be an end (`LINK_TABLES`). Behind the `links` switch: with it off a because is ignored and the `edit` actions that link are not listed.

- `kept_despite` ("I overturned this and I still keep it, for this reason") is never written without a reason; `becauseOf` refuses it before the verb writes anything.
- A night offer becomes a link only when the mind accepts it: `src/memory/link-proposals.ts` (`acceptLinkProposal` claims the proposal first, in one transaction; a contradiction needs the mind's kind). A reject is permanent for that pair.
- **Link fade** (`src/memory/link-fade.ts`, switch `link_fade`): only a link the daemon made that no mind confirmed loses ranking weight, never below `LINK_FADE_FLOOR`; nothing is hidden or deleted, following a link restores it, every change is in `link_fade_log`. No writer makes such a link today, so the switch does nothing and the dashboard does not offer it.
- **About** (`memory_entities`, `src/memory/memory-entities.ts`, `name-scan.ts`, `name-links.ts`): which things a memory is about. The two gaps are defined once in `src/memory/unlinked.ts`: *on no thing* (orphans: a row about nothing; observations never, since each sits on a thing) and *woven to no other memory* (unwoven: no confirmed memory link at either end). They are the definitions behind `search {view: "thing", survey: "orphans"}` and `"unwoven"` (`unlinked` is the older name for `orphans`), the dashboard Sky, `health` and the landing. `docs/links.md` is the account of the night's name pass.

## Ageing

`src/memory/ageing.ts` (the only reader of the rules). A mind arms once it has made or confirmed `AGEING_ARM_AT` (30) links, only while `links` is on; arming is sticky. Armed, it changes only what is offered unprompted (Rising, the dream, `search {view: "rising"}` with no query): a lesson confirmed again on later days weighs more, a belief the mind overturned is quieter unless it was kept despite the overturn. An echo (a memory shown to the mind and then linked at once) is never evidence. Setting `ageing`: no row is auto, `true` arms at the count, `false` never arms. `src/daemon/ageing.ts` writes the arming; `health` says what a mind that is waiting waits for.

## Receipts: a retried call is not written twice

`src/memory/receipts.ts`. A call that writes leaves a receipt (`write_receipts`: the tool and a hash of the arguments, never the arguments), under the verb the call became. The same call inside ten minutes writes nothing and gets the first reply back with one line saying so; older is a deliberate repeat; `allow_repeat: true` is never swallowed.

- The seam is three functions. `withReceipt` is the dispatcher (the MCP protocol for a tool, `src/http/receipts.ts` for a route). `takeReceipt` is the first statement of the transaction that writes, so a write that rolls back takes its claim with it and a duplicate that races the first waits for it. `receiptedWrite` wraps a one-statement write.
- A tool joins by name in `RECEIPT_TOOLS` (with a `writes` predicate if only some calls write). A call that turned out to be no write calls `releaseReceipt`. A `mind_write` of several observations notes the ids it kept on the receipt as it goes, so a retry after a part-way failure is told exactly what was kept; a corrected resend leaves out what the first call kept.
- Not covered on purpose: reads; edits, archives and deletes (they are by id); the safeword. Receipts older than a day go in the night's retention pass.

## Removals: a delete leaves a content-free line

`src/memory/removals.ts`. Delete stays hard. Every delete path writes one `removals` row (table, row id or NULL for a batch, who, how many) in the same statement or transaction, never a word of what went. Use `deleteRecorded` (one data-modifying `WITH`, atomic even on autocommit); `scrubFragments` blanks a deleted row's words out of the dream record; `readRemovedSince` and `readDeletedBy` are how the landing and `tend` say what was deleted. Anything that quotes a deleted row must go too: landings that cite it are purged in the same transaction (`purgeLandingsCiting`, `src/memory/landing-log.ts`; `references/dashboard-read-api.md`). Deleting by hand-written SQL skips all of this: do not.

## Lessons and triggers

A lesson is a sentence the mind kept with the cue that should bring it back (goal, task kind, failure mode, the expectation that broke), the rows it rests on, and a strength that grows when it helps and shrinks when it is wrong. `src/memory/lessons.ts`: `keepLesson` (the row first, its vector after, best-effort), `recordOutcome` (`helped`, `wrong`, with `broke` a child lesson, `retire`). Status is only `kept` or `retired`; a night draft waits in `daemon_proposals` (`src/memory/lesson-proposals.ts`, accepted one transaction at a time, the proposal claimed first), so "search shows only what the mind kept" is true by construction. Kept lessons are embedded by their cues, so a search that sounds like the situation brings them back.

A **trigger** (`src/memory/lesson-triggers.ts`, switch `lesson_triggers`, needs `lessons`) is a pattern on a tool call, matched by Claude Code's `PreToolUse` hook with plain regular expressions and no model (`references/cue-name-hint-and-hooks.md`). The file checks and keeps a trigger (a pattern that cannot compile is never stored), hands the hook the active ones (kept lessons only), and logs that one held a call (the session as a hash, never the tool or its input).

## Smaller pieces you will meet

- Threads: `src/memory/threads.ts`, `thread-areas.ts`, `thread-dedupe.ts` (an open near-duplicate asks first), `thread-history.ts` (every amend keeps the old words in `thread_versions`; nothing reads them back yet).
- Landings: `src/memory/landings.ts` (one row per `land`; the model is the mind's own word, stored as given), `landing-log.ts` (the last 50 landings' text), `landing-question.ts`.
- `src/memory/house-notices.ts`: what the house changed in a mind's switches, kept until the mind's next landing reads it.
- Provenance read-back: `src/memory/written-model.ts` (`model_stamp`), `src/memory/marks.ts` (the badges a read shows), `src/memory/declare.ts` (`tend {action: "declare"}`: how the mind knows rows it already holds, undoable).

## To change something here

1. Read the header comment of the file; it records decisions and who made them.
2. Keep the rules above: a context, a transaction, citations, a switch that defaults off, output unchanged with the switch off.
3. A new write verb also needs a receipt (`references/tools-and-mcp.md`). A new table needs a migration (`references/database-and-migrations.md`).
4. Run the tests that name your area (`tests/write-receipts-*.test.ts`, `tests/baseline-*.test.ts`, and any whose name holds the file's name), then `npm run typecheck`. `references/tests.md` says how.
