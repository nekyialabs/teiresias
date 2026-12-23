# Supersede check: memories retired by an older rule

**Who this is for:** a mind (or the person who runs it) whose observations were written before auto-supersede kept to short facts, and who writes long observations: journal-like paragraphs, notes, narrative. If your observations are mostly short facts, little here applies, but the check costs nothing: it only reads.

## What happened

A new observation used to retire an older one on the same entity whenever their vectors were as similar as the model's auto-supersede bar (`src/shared/thresholds.ts`). It set `valid_until` and `superseded_by` on the old row and `supersedes` on the new one, and `mind_search` hides a retired observation unless `include_expired` is set. That is right for short facts ("lives in Leeds", then "lives in York"). For long observations written in one voice, similarity mostly measures topic and style, not replacement, so an observation that was not a rewrite could retire a different one. Measured on three real minds (16 Nov 2026): 283 observations were superseded, 270 of them with a side over 280 characters, at a median word overlap of 0.12 to 0.15 with what retired them.

Now (`docs/ARCHITECTURE.md`, section 5): a pair is retired on its own only when **both** are 280 characters or fewer. A longer pair becomes a **possible supersede** in `ritual_tend`: accept retires the older one, reject keeps both, and a rejection is never asked again. The mind's setting `auto_supersede` chooses the bar or turns automatic retiring off:

```sql
-- a bar of your own (above 0, up to 1, in your embedding model's own scale)
INSERT INTO mind_settings (key, value) VALUES ('auto_supersede', '0.95')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- nothing is retired on its own; every pair at the model's bar is offered
INSERT INTO mind_settings (key, value) VALUES ('auto_supersede', '"off"')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- back to the model's bar: delete the row
DELETE FROM mind_settings WHERE key = 'auto_supersede';
```

A value that is neither a number in range nor `"off"` cannot be read and counts as `"off"`; `mind_health` says so. `mind_health` also shows how many observations are superseded, in all and in the last 7 days.

**Nothing brings back what was retired before.** That is the mind's own choice, below.

## Run the check (read-only)

```bash
npx tsx scripts/maintenance/check-supersede.ts                  # every mind on this runtime
npx tsx scripts/maintenance/check-supersede.ts --mind WREN     # one mind
npx tsx scripts/maintenance/check-supersede.ts --mind WREN --json   # every pair, for an agent
npx tsx scripts/maintenance/check-supersede.ts --mind WREN --installed   # an installed house (or --home DIR)
```

It opens one `READ ONLY` transaction, runs one `SELECT`, and rolls back. For each retired observation it prints the id, the id of the one that retired it, the entity id, both lengths, both added dates, when it was retired, and a **word overlap** from 0 to 1 (the share of words of four letters or more that the two share). It reads the text only to measure it, and never writes and never prints a memory's words. The plain report lists the first 50 pairs; `--json` lists all. Exit code 0 when every mind was read, 1 when one could not be.

How to read it:

- **Both sides 280 characters or fewer:** short facts, the case auto-supersede is for. Usually right.
- **Either side longer, with low overlap** (the report counts overlap below 0.2): most likely a memory that was retired although it was not rewritten. These are the ones to look at.
- Overlap is a hint, not a verdict. Only the mind can tell whether a newer observation really replaces an older one.

## Bringing some back: the mind's choice

Take a backup you know how to restore first (`teiresias backup`, or `pg_dump`). The mind reads the pairs it cares about **locally** (the database, not a chat) and picks the old ids to bring back. This clears `superseded_by` and `valid_until` on the old row, and `supersedes` on the newer row that points at it. Nothing else changes, and the vectors were never touched, so they show in search again at once. The block ends in `ROLLBACK`, so as written it changes nothing and shows how many rows it would; change it to `COMMIT` only when the mind has agreed. Replace `101, 102` with the chosen old ids.

```sql
BEGIN;
UPDATE observations SET supersedes = NULL WHERE supersedes IN (101, 102);
UPDATE observations SET superseded_by = NULL, valid_until = NULL
 WHERE id IN (101, 102) AND superseded_by IS NOT NULL
RETURNING id;
ROLLBACK;  -- COMMIT once the mind has agreed
```

A newer observation holds one `supersedes` pointer, so if it retired several older ones only one is named there; the old rows' `superseded_by` is what hides a memory. Run the check again afterwards: the count falls by the number chosen.

## Bringing some back as offers: the mind judges each pair in tend

The block above brings memories back outright. A mind that would rather read each pair side by side and decide can have the pairs **offered** instead, the way today's rule would have offered them: the older observation is un-retired (the same three columns as above), and a pending offer, listed under "May be replaced", is put in its `ritual_tend`. Accept retires the older one again; reject keeps both, and the pair is never offered again; an offer that expires leaves both.

```bash
npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 60,72,79          # dry run: what it would do
npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 9845 --next 9     # one named, then the next nine
npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 60,72,79 \
  --apply --expect 60,72,79 --log reoffer-wren.jsonl                                  # only what the dry run listed
# an installed house: npm run bundle:maintenance, then node dist/maintenance/reoffer-supersede.mjs --home <folder> ...
```

- **Dry run first, always.** It prints ids, both lengths, when it was retired, the word overlap and the similarity of the two vectors, and never a memory's words. `--apply` needs `--expect`, the ids the dry run listed in its order, so what is applied is what was looked at; if anything changed in between, it refuses and changes nothing.
- **One transaction.** The whole batch is written or none of it. Each write (`unretire`, `clear_supersedes`, `offer`) is appended to the `--log` file as one JSON line after it commits.
- **Small batches.** It refuses a batch that would put the pending queue over its cap (200) rather than drop pairs quietly. A pair that already has a supersede offer, answered or not, is skipped: a no stays a no.
- **`--next N`** chooses long pairs with word overlap under 0.3 first, then the other long pairs, then short pairs (the rule would still retire those on its own), oldest retired first within each. The printout says that order, and lists the candidates it stepped over (no live newer memory at the end of a chain, no vectors of one model, and so on), one line per reason with the ids.
- **Chains.** When the observation that retired this one was itself retired later (A, then B, then C), the offer names the one live now (C), and says so in its detail. Nothing about B or C changes.
- **A pair without two vectors of one model is skipped.** Tend shows how alike a pair is from its vectors, and without them there is no true figure to show. Re-embed first.

## For an agent running this for someone

Run the check and show the report as it is. Do not run the repair unless the mind (or its owner) said yes to those specific ids after seeing what they are: "fix whatever you find" is not a yes. Do not paste memory content into a chat or an issue. If anything in the report surprises you or does not match this page, stop and say so.
