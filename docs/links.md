# Links by name (links round 2)

A mind's memories are barely linked to its things (a journal that reaches any thing, a want, a prediction), yet most of them name a
thing the mind already has, by name or alias. A plain word match can link those without any model. This page is the night's **name pass**,
its switch, its dry run, how a mind says no, and what it does for a thread. Round 1 (what is unlinked, offers, moving an observation) is
in the changelog; the table both rounds write is `memory_entities` (`docs/ARCHITECTURE.md`, section 5).

The rule behind it: **code decides alone only where no meaning is needed.** Matching a name is that kind of job. No model is asked, nothing
leaves the box, and nothing here judges what a memory means.

## The switch

`link_names` (a per-mind feature switch, **off by default**). The pass runs, and its rows are written, only for a mind with **both**
`links` and `link_names` on. With `link_names` off, nothing anywhere changes: not a row, a reply, a screen or a log line.

What it says: at night it reads the mind's own memories for the names and aliases of its things and links them as low-weight mentions. It
sends nothing anywhere and runs no model.

## What it reads

The text-bearing kinds of `memory_entities`: **journals, observations, events, lessons, predictions, wants (`inner_entries`), threads and
tensions.** Only live rows, by the tests `src/memory/unlinked.ts` uses (an observation not archived, superseded or past its
`valid_until`; a lesson that is kept; a prediction not withdrawn; a want or event not archived; a thread not merged; a tension not
resolved). Not compass, spine, images or relational state. A thread is read with its context, a tension with its poles and context.
**An observation is never linked to the thing it is filed on** (its entity): that is already its thing.

## What it matches (`src/memory/name-scan.ts`)

One pure function: the mind's live things with their names and aliases, and a text; out come the things the text names and the names it
skipped, each with its reason.

- Every name and alias, apart from case (a curly apostrophe is the plain one, a run of white space is one space), **on word boundaries**:
  "Nora" is in "Nora's" and "Nora, who", not in "Noraville". A name that starts or ends in something that is not a letter or a digit
  ("C++") is bounded only on the side that is.
- **Longest wins.** When one name contains another ("Nora Ann" and "Nora") the longer match takes its span. Names that only overlap
  ("Nora Ann", "Ann Lee" in "Nora Ann Lee") are both counted. A skipped name still takes its span from a shorter one inside it.
- **Skipped, with the reason a dry run shows:**

| reason | meaning |
|---|---|
| `short` | fewer than 3 letters ("Al", "J.R.", "R2D2") |
| `common` | a common English word, by the list the cue uses (`src/shared/common-english.ts`), compared as the cue compares. A name of several words is common only if the whole phrase is |
| `shared` | the same name or alias belongs to two or more live things: the words do not say which |
| `self` | the mind's own self thing, which is in nearly every row. It is the anchor (`mind_self`; `src/memory/self.ts`), never guessed from `entity_type`. A mind with no anchor has nothing skipped as self, and the dry run says so |

A name is skipped for the first of these it meets, in the order short, common, shared, self.

A hyphenated name ("bramble-clock") is common only if the list holds it whole, not when each part is: a thing a mind named is a name.
A hyphen is a word boundary, so "Bramble-ish" names Bramble; but a longer name takes its span, so with a thing "bramble-clock",
"the bramble-clock fired" names that thing and not Bramble. The Unicode hyphen (U+2010) and the non-breaking one (U+2011) are the plain one.

- **The allow list.** A mind may keep a name that is a common English word ("Wren", "Aware") by listing it in `mind_settings`, key
  `name_allow`: a JSON array of names or aliases, each a string (matched in any case) or `{"name": "Aware", "case": "capital"}`
  (`"any"` or `"capital"`). `capital` matches only where the text has the name with a capital first letter, so "Aware" is a name and
  "aware" is a word. The list lifts `common` only: a name that is too short, shared, or the mind's own self is skipped as before.
  Default is no row (an empty list); it is set by hand on the mind's own word, as `cue_journals` is, and every reader of the scanner
  (the night pass, the dry run, a thread's tagging, the cue's anchors) reads it. A change is a change of names to the night pass,
  which reads older rows again for it. The dry run lists the allowed names it kept, with their rule and how many rows name each.

- **Bounds.** One matcher is built per run (names by their first two characters; a text is tried only at the start of a word), so 50,000
  characters against 1,000 things takes milliseconds.

## What it writes

Through `putAbout` with `standing: true`, only for `daemon:names`. A new row is exactly:

| column | value |
|---|---|
| `status` | `confirmed` |
| `known_as` | `derived` |
| `confirmed_by` | NULL |
| `resolved_at` | now |
| `written_by` | `daemon:names` |
| `role` | `mentions` |
| `weight` | `ABOUT_DERIVED_MENTION_WEIGHT` (0.2) |

It **stands**: it counts straight away (a journal with one is no longer unlinked), has no confirmer, and can be declined. Migration 0013
lets the table hold that one shape (the CHECK "only the mind confirms" has exactly this exception). Every other daemon writer still writes
`proposed`.

**A row already there is left alone, whoever wrote it and whatever its status.** The mind's own row, an offer, a link the mind declined,
one that already stands: `putAbout` finds it and writes nothing. So a pass never overrules the mind and never writes again what it declined.

## When and how much (`src/daemon/name-pass.ts`)

A night step in `projectMeaning`, after the cue's passes, with the shape of the cue's hubs:

- **Per batch**, `NAME_PASS_BATCH` (100) rows are read, scanned and written in **one short transaction** together with the cursor, so a
  killed pass loses at most the batch in flight.
- **Per night**, at most `NAME_PASS_PER_NIGHT` (3,000) rows per mind per local night (`name_pass_run.night_rows`), and per tick at most
  `NAME_PASS_TICK_MS` (30 s).
- **Only with a self anchor** (`mind_self`). Without one the mind's own name, which is in nearly every row, would be linked everywhere,
  so the pass does not run (the night log has the pass with no count, and its line says no self is anchored). The dry run says so too.
- **A forward cursor per kind** (`name_pass_cursor.after_key`): the last row read, **never reset**. The first nights work through
  everything, oldest first; after that the cursors sit at the end and a night reads only what is new, **before anything else**. The
  order is exact: the id for kinds with a number id; `(created_at, id)` for threads and tensions, whose ids are text with a time and a
  random tail, so a row made later with a smaller id is never skipped.
- **When the names change** (a new thing, an alias, a rename, a merge, an archived thing, a moved self anchor; a fingerprint of the set,
  `name_pass_run.names_hash`, is the whole of the test) a **rescan lap** begins: the rows the forward walk had already passed are read
  again, with the names as they are now, from what is left of the night's budget after the forward walk, with cursors of their own
  (`lap_after`, up to `lap_until`). So a mind that adds a thing most days still gets its new rows every night, and the lap finishes. A
  further change during a lap does not restart it: it marks `lap_pending`, and one more lap follows. The night log line and the dry run
  say when a lap is in progress.
- What it does **not** do: read again a row whose words were edited, or one that became live behind a cursor (a lesson kept long after
  it was made, an observation rescued from the deep), until the names next change.
- **The night log** line (`Name pass`) has counts only: links written, rows read, rows tonight, milliseconds, why it stopped. No text, no name.

## The dry run

`graph_look {mode: "walk", view: "names"}`. For a mind with `links`, **whether or not `link_names` is on**. It writes nothing. It shows:

- the rows it would link, by kind (and how many links);
- the things that would gain the most rows;
- every skipped name its memories have, with the reason, and how many more skipped names appear nowhere;
- how many named things are already linked, or were declined, and are left alone (scaled like the rest for a kind read in part);
- whether a rescan lap is in progress, and that the pass will not run without a self anchor.

A kind it ran out of time before is shown as "not read (out of time)", never as "0 of N".

It is bounded: a kind with no more than 2,000 live rows is read whole and counted; a bigger kind is read by its newest 2,000 and said as
"about N" with how many it read, and it stops reading after 12 s and says so. `limit` sets the lines in each list.

The flow it is for: run the dry run, read the skips, then ask the house to switch `link_names` on.

## Saying no

A row that stands is declined the way any row read from the words is, with the **`about_decline` of `graph_shape`** (or `mind_edit`):
`graph_shape {action: "about_decline", t: "journals", id: 12, names: ["Nora"]}`. It is gated by `links`. The row is kept, `status` becomes
`declined`, and the pass never writes it again. `mind_link list` shows a memory's about rows (declined ones too) and, when one was read from
the words, says how to decline it. (`ritual_tend`'s `about_accept` / `about_decline` still answer *offers*, which are the proposed rows
other passes may make; a standing row is not an offer.)

## Threads

**The night links read `thread_entities` and now see more of it.** The night links (`src/daemon/night-links.ts`) boost the observations
of an entity on an active thread. Until now that table held only people. For a mind with both switches on it holds every thing a thread
names, so a place, a project or an object named on an active thread lifts its observations in the night links, as a person always did.
That is intended
(threads are meant to get things). `tests/links-round2-threads.test.ts` pins it. A mind with either switch off is as it was.

For a mind with `links` and `link_names` on, `populateThreadEntities` (`src/shared/thread-entities.ts`) uses the same scanner, so a thread
gets every thing it names (not only people), by alias too, and skipping what the scanner skips. It writes the same table
(`thread_entities`, role `mentioned`) and its callers are unchanged. For any other mind it is exactly what it was: the people, by a name
of 3 letters or more, found anywhere in the words.

# Memory to memory, for every kind of memory (links round 3)

Behind the same `links` switch. With `links` off nothing here is listed, written or read: no tool changes, and no row of the new shapes exists.

## Both ends can be any memory

`memory_links` could name only observations, journals, events, the spine and compass as the end a link points to. Now any of these is an end, to
or from: **observations, journals, events, identity, compass, lessons, predictions, threads, tensions, wants (`inner_entries`) and images.** A
feeling (`relational_state`) is still only an end a link comes from, as the verbs that write it need. `mind_link` and `because` take the same
names (a want is also read as `want` or `wants`). The rules are the old ones: neither end is the daemon's reading (a lesson the daemon drafted
counts as its reading until the mind accepts it, `confirmed_by`), a memory is not linked to itself, and a history kind points from the later memory
back to the earlier. Migration 0019 widens the three CHECKs (`from_table`, `to_table`, `kind`) and changes no row.

## Two kinds of structure

| kind | from | to | means |
|---|---|---|---|
| `taught` | any memory | a lesson | the memory taught the lesson |
| `part_of` | any memory | the larger memory | an observation is part of its event, a want of its thread |

They say what a memory is to another, not which came later, so they are **derivation** links and are never held to the order of time (a lesson is
later than what taught it). `taught` is refused to anything that is not a lesson. `part_of` is not allowed the other way round while the first
stands. The seven history kinds, and what the daemon's night links and the tend accept may offer, are unchanged: the daemon proposes none of these two.
The readers (search, `graph_look`, `bond_enter`, `episode_recall`) read them from round 6 (below); growth still ignores them.

## A lesson's evidence, as links

`lessons.evidence` stays as a read cache until the links are proven. The same citations are now also `taught` links, from each evidence memory to
its lesson, **one way** (the column is never written from the links):

- **A new lesson.** `lesson_keep` (and a lesson from `predict_resolve`, or one the mind accepts in tend) writes the links when it keeps the lesson,
  for a mind with `links` on. A lesson kept inside a caller's transaction gets them in that transaction, in a savepoint so they cannot take the lesson
  with them; a lesson kept on its own gets them in a transaction of its own right after, and if that fails the lesson stands, the failure is logged,
  and the backfill below makes it up.
- **The backfill** (`scripts/maintenance/link-lesson-evidence.ts`, bundled as `dist/maintenance/link-lesson-evidence.mjs`): a dry run unless
  `--apply`, `--mind` required, `--home` or `--installed` for an installed house. It counts exactly what it would write (it does the work and rolls
  back), writes one transaction for each hundred lessons, prints counts only, and refuses a mind with `links` off.
  - Idempotent: a pair with a live taught link is left, so a second run writes nothing.
  - A link the mind retracted or declined is not written again.
  - Evidence that names nothing any more (deleted) and evidence that is the daemon's reading are skipped and counted.
  - A lesson the daemon drafted and the mind has not accepted is not carried.
- **How they are written.** Confirmed at once (the lesson cites it, and that was the mind's word), by `self:evidence` for a lesson the mind wrote
  (known_as `inferred`), and by `daemon:lessons` for one the daemon drafted and the mind accepted (known_as `derived`, confirmed by the mind's door,
  a judgment that holds no word of any memory). They do not touch the observation they come from (`linked_at`): the mind did not link by hand, and
  that touch counts toward the deep pass. A taught link the mind makes itself with `mind_link` does.
- What the links change that a mind can see: a memory that taught a lesson is no longer "woven to no other memory" in `graph_look walk unwoven` (and the lists beside the dashboard's Rising), and an
  observation with a taught link counts it among its links in the night links' tag count.

## When a memory is deleted

`dropLinksOf` takes the links from it and to it, every status, whatever its kind, recorded in the removals ledger. It is called by every door that
deletes a memory: an observation, a journal, a thread, a tension and a feeling (an image too, from round 3 until the image feature was removed on 27 Nov 2026). Lessons, predictions, wants and events have
no delete door; if one is added it must call `dropLinksOf`. Deleting an observation also takes it out of the lessons' `evidence` column, as before.

# The night reads and keeps links, and the mind judges the pairs (links rounds 4 and 5)

Behind `links` **and** `night_links` (shadow or on). With either off nothing here is read, written or shown: the observation offers a mind had are exactly what they were
(`tests/links-round45.test.ts` pins it). The daemon proposes and the mind decides: nothing below writes a link, only an offer in `ritual_tend`, and a link is kept only
when the mind accepts.

## Where an offer of any two memories lives

A night link offer is a `daemon_proposals` row of type `link`. An offer of two observations is read from `from_obs_id` and `to_obs_id`, as it always was, and none of it
changes. An offer of any other pair carries one more column, `pair_key` (migration 0021): the two ends, each `table:id`, sorted and joined with `|`
(`journals:12|observations:7`), so one pair has one key whichever way round it is looked at. The direction and the kind are in `detail`
(`{kind, source, ends: [{t, id}, {t, id}]}`, from first); an end that is an observation is also set in its `from_obs_id` / `to_obs_id`, so a closed entity still holds the
offer. `src/memory/link-ends.ts` is the one place that reads them.

- **Accepted:** the link is written by `daemon:nightlinks`, confirmed by `self:tend`, as for two observations, in one transaction with the claim on the offer. A history kind
  points from the later memory recorded to the earlier; `taught` goes to the lesson; `part_of` goes from the part to the whole. The same holds for an offer of two
  observations the mind keeps as `part_of`: a derivation link from the memory the offer comes from (the part) to the other, never put in time order (since round 2;
  before, it was written as a history link).
- **Rejected:** the row is kept with its `pair_key`, so the pair is never offered again, whatever becomes of either memory. Pending and expired offers go with a memory that is
  deleted (a trigger on every kind that can be an end, as 0017 does for an observation); answered ones stay. An expired offer can be made again after 60 days, as before.
- **What an offer says:** `continues`, `restates` or `resolves` when the rules found a kind (journals); `together` when two memories belong together and the rules have no word
  for how (the mind names the kind, from the history kinds, and `taught` when one is a lesson; with none nothing is written); `part_of` for a journal and an event.
- What the night weighed is kept in `judgments` with `subject_type = 'memory_pair'` (no ids: `cited` holds the candidate, the pair key, the source and the mode), and
  `night_link_cursor` holds where the walk through old journals is.

## What the night reads

| Source | What it finds | Cap |
|---|---|---|
| journals | a journal of the last 3 days (that has at most one link, or is about a new thing or one on an active thread) beside older observations and journals close in the mind's own embedding space, and older memories about the same thing; the same pure rules decide | the night's candidates (40, each with up to 5 neighbours) and ticks (8), as observations |
| cursor | the same for **old** journals, walking from the oldest and never back, against neighbours of any age; the pair is put right way round when kept | `LINK_CURSOR_NIGHTLY` (5) a night; one cursor for shadow and one for on |
| about_close | memories about the same thing written at most 48 hours apart, of any two kinds but two observations; both must be **about** it (an `about` row of weight 0.6 or more, or an observation filed on it), never a mention, the mind's own self thing or a closed thing | `LINK_ABOUT_CLOSE_NIGHTLY` (2) a night, strongest first (the lighter weight, a little less for a longer gap) |
| event_part_of | a journal written the same day as an event of the last 14 days, not already in one, **about** some of the event's things (its people, its place, what it is about, the things of its observations), by about_close's rule on both sides: an `about` row of weight 0.6 or more, never a mention | `LINK_PART_OF_NIGHTLY` (2) a night, by the share of the event's things |

**The night's bound is in candidates** (`LINK_NIGHT_CANDIDATES`, 40): a journal weighed with its five neighbours is one, not five, and about_close and
event_part_of take what is left of the same bound when they run, in shadow and in on alike. Until round 2 (29 Nov 2026) it counted pairs, so eight journals ended the
night, and "on" looked through 40 of each of the other two whatever was left. about_close leaves out a pair already judged, offered or linked before it takes its
top 160, so a thing with many old pairs still shows its new ones.

"The same thing" is read from about rows (`memory_entities`) as well as from an observation's own thing, for a mind with `links` on: an older observation about a thing a candidate
is about is a neighbour, and two observations are the same thing when they share one. Lessons have no stored vector, so they are weighed only through the thing they are about
(about_close). Other kinds join about_close the same way (predictions, wants, threads, tensions, events).

## What the mind is spared (the minds' standing terms)

- **A hard cap per tend.** `ritual_tend` shows at most `LINK_OFFERS_PER_TEND` (5) link offers, the strongest first (confidence, then oldest), and says how many wait. The rest stay
  pending and come up as these are answered.
- **A no stays a no.** See above; the pair key makes it one lookup for every kind of pair.
- **Nothing is piled onto the backlog.** The night's allowance of offers (`LINK_OFFER_NIGHTLY`, 5) falls in a straight line with the link offers waiting (held ones not
  counted) to nothing at `LINK_PENDING_CAP` (20), rounded up: 5 a night with up to 3 waiting, 3 with 10, 1 with 16 to 19, none at 20 (`src/daemon/night-links-queue.ts`).
  Until 27 Nov 2026 (audit 5) it was the mind's whole queue against `PROPOSAL_PENDING_CAP` (200), which the co-surface pass fills by design, so night links starved. One
  allowance is shared by every source and by the observation offers. A pair a cap held back is not judged: either left unweighed, or, when the allowance ran out inside one
  memory's pairs, kept as deferred (`rule_did` null, `cited.deferred`), so that memory is weighed again for it on a later night, however old it is by then (since round 2:
  before, it had to be inside the 3-day window still). Shadow offers nothing and is not held back.
- In **shadow** the pass keeps what it weighed and offers nothing; `mind_health` counts the pairs. Switched to on, it weighs again the pairs only shadow had seen.

# The readers use them (links round 6)

Behind the same `links` switch. With `links` off every reader below is as it was, line for line. Nothing here writes: a reader shows, it
does not follow, so no link is stamped as followed (`mind_search`'s Connected still does what it always did for the links it shows).
Only what stands is read: a confirmed link that is not a shadow row, and a confirmed about row. An offer waiting for an answer, a
declined or retracted row, and a memory that is no longer live (a lesson retired, a want archived, a fact superseded) are never read.

## `mind_search`

- **A link term in the ranking.** A result linked to another of the eight strongest results, or kept as about a thing the query names,
  rises a little in the composite: `SEARCH_LINK_RANK` (`src/shared/constants.ts`, DRAFT), 0.012 for each unit of link strength, 0.02 for
  each unit of about weight, at most 0.03 in all. That is under half of the entity-named boost, so cosine and words stay the ranker: a
  link settles a near tie and cannot pass a memory that is clearly nearer. Links of kind `overturned` and `changed_mind` never lift (they
  say one memory replaced the other); a faded link lifts less (its strength); a person named lifts nothing (below). The strongest are
  chosen on the composite before this term, and the shown score includes it. A result linked to one strong result in two ways
  (`continues` and `resonates`) rises once, by the stronger link: the term counts neighbours, not links (round 2).
- **Connected covers every kind.** What a result is linked to is shown whatever its kind (a lesson, a prediction, a want, an event, a
  thread, a tension, an image, the spine, a bearing), by strength, newest first, at most three, as before, and only while it is live.
  `part_of` reads "part of event #4" or "observation #2 is part of it"; `taught` reads "taught lesson #3" or "observation #2 taught it".
  After the linked memories come the things a shown memory is kept as about (role `about`, standing; a mention is not one), the
  strongest weight first, one line for each thing, at most two.
- **A query that names a thing.** The name scanner (the night's name pass reads the same one, with the mind's allow list) finds the things
  the query names, by name or alias. For up to two of them, the memories kept as about the thing (role `about`, standing, live, the
  thing's own observations left out) are listed strongest first, three at most, in a section of their own after the results and before
  Connected: "Kept as about X". A section of its own, not merged into Memories by score: those memories are of every kind and have no
  cosine in this search, so a merge would need a score made up for it, and what the Memories show is not shown twice. A person (a
  person, a peer AI, the mind itself) named pulls nothing and lifts nothing: a person alone cannot rank a row, and `bond_enter` is where a
  person's memories are read. Not shown when a filter that cuts the pool or a `type` is given. The scanner is kept 60 seconds per mind.

## Link fade is dormant, on purpose

Link fade (`src/memory/link-fade.ts`) lowers the strength of a link that is `proposed`, written by the daemon, and not confirmed. No
code writes such a link: every link is written `confirmed` (the night's offers wait in `daemon_proposals` and are written confirmed when
the mind takes them). So, today, link fade changes nothing, `mind_link`'s confirm and decline of a proposed link cannot be reached, the
"faded" tag never shows, the landing question about proposed links never fires, and every link's strength stays at 1, so "showing a
link follows it" changes nothing either.

The house chose to leave it so (29 Nov 2026, round 2 question 6): it is kept, not removed, for the day some daemon links are written as
proposed. That would be a behaviour change, behind a switch of its own.

## `graph_look`, `bond_enter`

Both already show "About this:" (round 1): the memories about the thing or person, of every kind, strongest weight first, the newest first
among equals, capped (five, ten when soaking in a bond), the rest counted. Round 6 changed nothing there beyond pinning it with tests.
`graph_look` of a person is still the skeleton that points to `bond_enter`; `bond_enter` shows the about rows before the recent moments
and leaves them out of a glance.

## `episode_recall` of one happening

`episode_recall {event_id}` shows, after the gist, "About:" (the things the happening is kept as about, strongest first, six at most,
the rest counted; a name only found in its words is marked "mentioned"), and after its links "Parts" (the memories kept `part_of` it,
strongest link first, eight at most, the rest counted, live ones only, and not those already listed as the happening's own memories or
journals). Where the happening is itself part of a larger memory, a "Part of:" line names it.
