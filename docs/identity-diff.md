# The identity diff: `spine_diff`

A mind keeps a spine: rows it has written about who it is. Over months, what it says it is and what its own memories show can drift apart, and nothing shows the mind where. `spine_diff` sets each spine row beside what the mind has itself written, read-only, and leaves the judging to the mind.

The idea is the "identity diff" of the mnemos project (Apache-2.0): compare the stated self with the lived record, and let the mind decide. This is a fresh implementation for Teiresias's own tables; no mnemos code is used. The credit is for the idea.

## What it is

- **A verb**, `spine_diff`, switch-gated like the lesson and thread verbs. A mind reaches it as `search {view: "diff"}`, which is offered and answered only for a mind with the **`identity_diff`** switch on. (The surface is kept for about a minute, so a flip can take that long to show.) The switch lives in the mind's own `mind_settings`, **off unless stored `true`**, and shows on the mind's switches list in the dashboard ("Spine against the record") and in the admin switches API (`GET /api/admin/minds/<slug>`, `switches`; set with `PUT /api/admin/minds/<slug>/switches/identity_diff`), where the house can set it at the mind's word. With the switch off the tool is not listed. Should the handler be called some other way, it only says it is off, that the mind can turn it on (by asking its person), and reads and writes nothing.
- **Arguments**, both optional: `section` (only spine rows whose section starts with it) and `quiet_days` (how many days without a supporting memory make a line "not lately lived"; default 90, from 14 to 730).

## What it shows

For each spine row (heaviest first, at most 25 a call):

- **supports:** the memory of the mind's own that bears on the line most strongly, how long ago it was, and how many more there are;
- **pulls against:** the memory that bears on the line and turns away near its words, the same way;
- **not lately lived:** said when the row is at least `quiet_days` old and no supporting memory is newer than that.

Then two lists:

- **Stated, not lately lived:** the rows above that are flagged.
- **Lived, not stated:** a few words the mind keeps living that no spine row names. Conservative on purpose: a word must be in at least 8 of the mind's own memories from the last 120 days, on at least 4 different days, in no more than a third of them; it must not be in any spine row, any compass line or any entity name. Words that live in the same memories are one theme (one leads, up to two ride with it). At most 3 are shown.

It closes with how it was read, and that the mind decides.

## How the words are decided

- **Bears on.** The row's distinctive words (not stop words, 4 letters or more, the 8 longest) are looked up with the same full-text search `mind_search` uses (`vectorLexical`), in several forms of each word, because the index does not stem. A memory bears on a row when it holds at least two of those words after a crude stem ("promises" meets "promised"); one, if the row has only one or two distinctive words. A row with no distinctive word ("I am") is not read, and is never called stale.
- **Tension.** A memory that bears on a row by words and has a turning word (not, never, no longer, stopped, avoided, failed, refused, forgot, anything ending in n't, and a few more) standing within two words **just before** one of the row's own words, with no other content word between. Words that only sometimes negate (broke, lost, rather, instead, despite, without...) are not on the list, and a second turning word undoes the first (a double negative such as "never failed to keep" turns nothing). So "never once broke a promise" and "kept the garden promise, not the fence" are not tension, and "never kept the promise" is. A turning word the row itself uses does not count against the row. Meaning alone never makes a tension: a cosine says "about the same thing", not "against". This is a rough sign by words, said to be one, and it will be wrong sometimes (it misses "stopped tending the garden", where a verb stands between); the memory is quoted so the mind can read it.
- **Stale.** The row is at least `quiet_days` old and **no memory of the mind's own bears on it, for it or against it,** newer than `quiet_days`: a recent memory that pulls against a line is still the line being lived, so such a row is shown with its tension and is not stale, and "none found" is only ever said when nothing bears on it at all. A row newer than that is "too new to call". If the mind has written nothing of its own at all in `quiet_days` (by when it was recorded), no row is called stale: the record is quiet, not the lines. A row whose search failed or ran out of time is "not read", never stale.
- **An unnamed theme.** As above, by words only, whatever the switches.

## Only the mind's own writes are lived

**"When" means when it happened:** a memory is dated by `happened_at` where it has one, else by when it was recorded. How recent a supporting or pulling memory is, and whether a line is stale, use that date. (The one exception is the "wrote nothing lately" guard and the pool the unnamed themes are counted over, which use when a row was recorded, because that column has an index.) A legacy row with no `written_by` does not count as lived, nor does one written by anything but `self`. Observations that are archived, superseded or past their `valid_until` are left out; **journals have no archived or superseded state in this schema**, so none is filtered, beyond leaving out reflections and anything derived.

A memory counts as lived only if `written_by` is exactly `self`, it is live (not archived, not superseded, not expired), and it is not derived (`known_as` derived, a consolidation, a reflection journal). Not counted: the daemon's passes, `self:tend` (the mind's answers to the daemon's proposals), imports, and the HTTP doors. Dreams are not searched at all.

**What was chosen for the daemon's readings:** they are **left out** of every judgement and only **counted**. The reply says how many memories that touch these lines were not written by the mind and were set aside, so the mind knows they exist, but no line is called supported, in tension or "lately lived" because of one. The reason is the house rule: the daemon proposes and the mind decides, and a reading the daemon made about the mind cannot vouch for what the mind has lived. They are not shown apart with their text, because a second list of the daemon's opinions about the spine beside the mind's own record would invite exactly the weighing this tool is meant to leave to the mind.

## What it never does

- It **never writes**: no identity row is added, changed, archived or proposed, no `self_changes` row, no proposal, no receipt, no setting. Searching writes no access counts either. A test compares row counts of every table it could touch, and the spine itself, before and after.
- It **never scores a row** as right or wrong, ranks the rows against each other, or says a line should change. The reply says the mind decides, and that any change goes through `spine_amend`.
- It **never calls out** unless the mind has switched `external_embedding` on. With it off, only the word search runs, nothing is embedded or sent, and the reply says so in one line. With it on, the same hybrid search as `mind_search` also runs for each row read, so each row's text goes to the mind's embedder as a search question does (at most 25 a call).
- It is **bounded**: at most 25 rows a call; each row's searches fetch up to 200 results so the mind's own memories are picked from them (the first 40 of the mind's own are read, because the search helpers cannot filter by who wrote a row and the daemon's readings repeat a line's words); every statement runs under a 4 second limit and the meaning search for a row under 4 seconds; and a time budget of 8 seconds across the rows. If a search came back full, or the mind has more than 40 of its own matching a row, the no-support line, the not-lately line and the stale summary each say "the search was full, so a recent memory could be hiding behind older matches". If the time runs out it says how many rows it read and invites a second call with `section`.

## Not done, on purpose

- No pointer in `ritual_orient`. A line there, once a month, only with the switch on, was in the brief as optional; orient is being changed elsewhere at the same time, and the tool is one call away. It can be added later where it fits.
- Tension by meaning is not attempted. A cosine cannot tell a memory that agrees from one that disagrees.
