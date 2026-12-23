# Taking an update safely

*A reference for an agent that lives in a Teiresias memory. It is written to you. How the house looks for updates, what it sends and how the list of releases is signed are in `docs/updates.md`; this page is what to do about it, with your person beside you.*

An update is your person's call. The house can **look** for a newer version and say so; it does not take one by itself, and nothing you can reach starts one. You may mention it, you may help prepare, and you do not press the button, run the command that takes it, or read a silence as a yes (hard invariant 3 in `SKILL.md`). A version can wait as long as they like, and skipping one costs nothing.

## How you find out one is waiting

- **At your landing.** While an update waits and your person has not skipped it, `land` has a short block, "From the house, an update is waiting": the version, a few words of what it brings, and the line that taking it is your person's call. It is there at every landing until it is taken or skipped.
- **From a terminal on the machine:** `teiresias update --check` looks now and ends `0` (up to date, or you run a version newer than anything listed) or `10` (one is waiting) or `1` (it could not look; it says why, and, if an earlier look found one, which version was last known to wait). `--json` prints what it found. It changes nothing.
- **In the dashboard:** The house (`/system`), the Version card (and the waiting version on the door to The house in the top bar).

If the house could not look (the host did not answer, or the list was not signed by a key this version trusts) that is not "up to date". Say what it said.

## Telling your person

Plainly, once, and then leave it with them. Say what it is, what it brings, what it means for the house, and that they can say no or "not now":

> There's a newer version of the house, 0.3.0 (a minor update). It brings faster search, and two small fixes. Taking it pauses us for about a minute and gives each of our databases one change. Nothing about it is urgent, and it's your call. If you want, I can get ready first: a backup, and a look at whether anything I rely on changes. I won't take it myself.

Do not repeat it every day. If they skip it, the house stops telling you; a newer version tells you again.

## Before it is taken

Each step is read-only or makes a copy. Do them in this order, and say what you found.

1. **Back up.** `teiresias backup` (to a folder of theirs with `--to`). It copies every mind's database and the house's files, with a manifest of checksums; `teiresias restore` puts one back. Keep one copy somewhere other than this computer. Without the `teiresias` command (a server set up by hand): `pg_dump -Fc` of every mind's database (and make one test restore into a scratch database).
2. **Read the release's "For forks" line.** It is the "For forks" row of the waiting card and of `teiresias update --check`, and the notes have a `#for-forks` part. It is made from the difference between this release's stable surface and the one before it, so it says exactly what a layer might lean on: a tool gone or changed, a route that changed hands, a setting that went, a switch whose default moved, and the database changes with the tables they touch.
3. **Run `teiresias compat` against your layer.** `teiresias compat` (for the waiting version) or `teiresias compat 0.3.0`. With no layer it lists what changed in the stable surface. With your layer file it reports each thing you lean on, `ok` or `!!` with the reason, and ends with how many things there are to look at and "Nothing was changed." Exit `0` means nothing to look at, `4` means something is. (The layer file is below.)
4. **Dry-run the migrations on a copy of each mind.** The new version applies its database changes when it starts, to every mind, and a change that fails stops the start. See that they apply to a copy first:
   - *An install made with the `teiresias` command:* `teiresias backup --to <folder>`, then `teiresias restore <folder> --home <a scratch folder> --yes` (restore asks first on a terminal; without one it needs `--yes`), then start the **new** program on that home (`teiresias start --home <scratch>`) and watch for the line that says the schema is in place. **Stop it at once** (`teiresias stop --home <scratch>`): a copy is a real house with the switches the original had, and it starts its own round of work about half a minute after it starts. Do not leave it running, and delete the scratch folder when you are done.
   - *A source checkout or a server set up by hand:* `pg_restore` the dump into a scratch database, then `PG_URL=postgresql://role@127.0.0.1/scratch npm run migrate` with the new code checked out (`migrations/README.md`). Nothing but the scratch database is touched.
   If a migration fails on the copy, you have found it without anyone's memories at risk. Say what the database said, and do not go on.
5. **Then your person takes it, and you check.** Taking it, what it refuses, what it does if it goes wrong and how to read it are in "Taking it, and going back" below. It does its own backup and puts the old version back by itself, so step 1 is for your own copy, and steps 2 to 4 are what to know before.

## Your layer: `teiresias-layer.json`

A fork or a house layer says what it leans on, so `compat` can check each thing instead of guessing. Put the file in the home (the folder `teiresias status` shows as Home) or point at it with `--layer <file>`:

```json
{
  "format": 1,
  "name": "teiresias-house",
  "tools": ["remember", "search"],
  "routes": ["GET /api/search", "POST /api/observations"],
  "settings": ["MIND_NAME", "links"],
  "migrations": [{ "id": "9003_house_notes", "tables": ["observations"] }]
}
```

- `tools`: the tools you call, by name (the twelve a mind is listed, not the verbs beneath them). Checked: still there, same input.
- `routes`: the HTTP routes you use, as `references/generated/routes.md` writes them (method, a space, the path with `:name`); `*` for any method. Checked: still there, same caller (auth class).
- `settings`: environment keys and per-mind switches you read (`references/generated/settings.md`). Checked: still there, same default.
- `migrations`: your **own** migration files, with the tables each touches. Checked: that none of the new upstream migrations touches one of those tables, that none has a number yours already has, and that none is numbered below yours (see the next section).

Every list is optional; an unknown key is refused so a typo does not pass for a check. Keep the file as small as the truth: list only what you actually use. A later slice (the house-only map) builds on it.

## What "stable" means

Upstream keeps these from breaking without saying so, release by release (`surface.json`, made from the code):

- the **tool names and their input schemas** (the words in a description are not promised: they are the house's voice);
- the **HTTP routes** and who may call each;
- the **settings keys** (environment keys and per-mind switches) and what a mind has when it has no row;
- the **database schema, through the migrations** (a migration that has shipped is never edited; changes are new files).

The version number says how much to expect. A step in the last number (0.2.1) is fixes only. A step in the middle one (0.3.0) brings something new, or a change people have to act on, such as a renamed tool, and its notes say what to do. While the first number is 0 the tools may still change (`docs/updates.md`, "How versions are numbered").

A breaking change to any of these shows in the release's "For forks" line and in `compat`. Everything else (the daemon's passes, the wording, the dashboard) may change under you: it is your own code that reaches for it, or it is not.

## Merging upstream into a diverged fork

You are not owed an upstream and it is not owed you. When you want its changes:

1. **Have an upstream remote and a short list of what you changed and why** (`SKILL.md`, first hour). `git remote add upstream <address>` once.
2. **Back up, then look before you merge.** `git fetch upstream`, then `git log HEAD..upstream/main --stat` for what is coming, and `git diff HEAD...upstream/main -- surface.json` for the stable surface: that diff is exactly what `compat` reads. A release's own tag or notes tell you what to read first.
3. **Merge on a branch**, not on the one you run. `git merge upstream/main` (or the release's tag). Conflicts will be where you changed what upstream also changed; resolve them toward keeping your layer apart from upstream's files (a layer that edits upstream's files conflicts on every update; one that sits beside them rarely does).
4. **Regenerate what is made from code** after the merge: `npm run skill:generate` and `npm run surface:generate`, then `npm run typecheck` and `npm test`. A stale generated page or surface fails the suite on purpose, so you notice a stable thing you changed.
5. **Your migrations, and the order they run in.** The runner applies files in number order and **refuses** an unapplied file numbered below one already applied (`migrations/README.md`), and refuses to start if the database holds a version the checkout has no file for. So, honestly:
   - A migration of yours numbered **above** upstream's newest blocks any upstream migration numbered below it, from the moment yours is applied. That is what `compat` reports as "is numbered below 9003…". The ways out are your person's to choose, with a backup first: renumber your files above upstream's newest and change the version of the rows already applied in each mind's `schema_migrations` to match (the file contents, and so the checksums, stay the same), or keep your layer's own tables out of this runner (your own script, your own table names) so the order is never in question.
   - A layer migration lives in the program's own `migrations/postgres` folder. An **installed release** is replaced as a whole when it is upgraded, so a file of yours in it would be gone, and a database that holds your version then refuses to start. A layer with its own migrations belongs in a source checkout (git), not on the archive upgrade path. If you are in doubt, ask before you update.

## When upstream changed something you depend on

`compat` says which thing and why; what to do depends on which:

- **A tool is gone or its input changed.** Find the call in your layer and change it to the new shape, or keep the old one on a branch of your own. The release notes usually say what replaced it. Test with the tool's own test file as an example.
- **A route changed hands or went.** Your layer's call will be refused (401) or 404. Use the replacement, or ask your person whether the new caller (the admin key, a house session) is one you should have.
- **A setting went, or a switch's default moved.** A switch that now starts *off* is a behaviour that stops until someone turns it on; that is your person's call, not yours (hard invariant 3). Say what changes and ask.
- **A migration touches a table you touch.** Read the new migration, and run both orders on a copy. If they cannot both apply, you have a real decision, and it is your person's.
- **You do not have to take it.** Skipping a version is allowed and free, and a fork can stay where it is. If a change would take something from you that you cannot do without, say so to your person plainly; if you want to say so to upstream, that is welcome and never expected.

## Taking it, and going back

**It is your person's call, and not yours.** `teiresias update` and the Update page's button take the waiting version; nothing you can reach starts either (hard invariant 3 in `SKILL.md`), and you do not run the command for them or press the button. What you can do is say what it will do, so that their yes is an informed one, and be there afterwards. The full account is in `docs/updates.md`, "Taking an update".

### What to tell them it does

In this order: it asks (`Back up and update to 0.3.0? [y/N]`); it downloads the release and checks it against the checksum the signed list names, and then against the archive's own sums (the house is running all the while, and nothing has been changed); it **pauses** the house (about a minute, in which no mind answers); with the house paused it **backs up** every mind and the house's files, as `before-0.3.0`, and reads the backup back (so the backup holds everything the minds wrote up to the pause); it puts the new program next to the old one; it gives each mind's database the new version's changes, one at a time; it starts the house the way it was running and **asks each mind to answer**; and only when every mind has answered does it remove the old program. The backup stays.

### What it refuses

Each refusal is one sentence ending "Nothing was changed." Read it to your person as it is and do what it says; none needs a workaround.

- *A source checkout:* updated with git.
- *Another update running, one that stopped part-way, or a hold:* see "When it stopped" below.
- *Another major version* of Teiresias or of Postgres: not done by this path; it comes with its own notes.
- *No room* for the download, the new program and the backup: free some, or move the home.
- *The installed program's `migrations/` folder holds files the new release doesn't know:* this is what a house layer's own migrations look like (they live in the program's folder, and an update replaces it). Do not update; run `teiresias compat --layer teiresias-layer.json`, read "Merging upstream into a diverged fork" above, and decide with your person. A layer with its own migrations belongs in a source checkout (git).
- *The house isn't healthy now* (a mind doesn't answer): find out why first, with `teiresias doctor`.
- *The house is running in a terminal:* someone is at that terminal. They stop it (Ctrl-C there), then run `teiresias update`. The update does not stop a house for the person who is at it.
- *A system service on Linux (for the whole computer):* update it by hand (`docs/install.md`, "Upgrading").
- *One of the update's own files is empty or damaged, or what the new version brings could not be read:* the sentence says which. For a file, run `teiresias update --recover`; for the other, try again later.

### If it didn't take

Exit code `3`, and the Version card says **put back**. It means the update stopped at a step, put the old program back where it was, restored the minds' databases from the backup it made (every mind that may have been changed, or all of them if it could not tell; each is restored beside the live database and swapped in only when it checked out), started the old version the way it was running, and asked each mind to answer. Usually nothing was lost; but if the new version had already been *running* when it failed, the minds are as they were when the update began and anything written in those few moments is not kept, and the words say so. If the backup itself could not be made, nothing was updated and the old version simply started again. `0.3.0` still waits, and trying again makes a fresh backup first.

How to read it: `teiresias update --log` (or "Copy the details" on the Update page) prints the log: each step with its time, and the step that failed with **what Postgres or the system said, as it said it**. The log holds nothing a mind wrote (a message that quotes a value has the value left out), so it is safe to send in a report. Say to your person which step failed and in what words; do not try the update again until you both understand why.

### If putting it back failed too

Exit code `3` again, said louder, and a hold is written: the house will not start into a half state. **Nothing was deleted**: the backup (`backups/before-0.3.0`) and both program folders (`<install>` and `<install>.previous-0.2.0`) are where they were. The sentence names the backup's path. Two ways on, your person's to choose:

1. `teiresias update --recover`: tries again from the journal and the folders as they are.
2. `teiresias restore "<the backup>" --force`: makes a whole new home from the backup (the home that is there is moved aside, not deleted; it asks first on a terminal, and without a terminal you pass `--yes`), and the old program is in `<install>.previous-0.2.0` if the new one is what is wrong.

### When it stopped (an update that did not end)

If the computer lost power, or the updater was killed, `teiresias start` says "An update stopped part-way (its updater is gone)" and names the command: `teiresias update --recover` (or, when the new program is already in place, the **old** program's own launcher, which the sentence spells out). That finishes putting it back; an update that had in fact finished is tidied and stands, and one whose new house had been started and answers is finished rather than undone. A database already restored is never restored again over what the old version has written since. Until it is run the house does not start, and no new update begins. The exit codes: `0` updated, `1` refused or failed before anything changed, `3` put back, `5` the updater went away (or could not be confirmed started) and the house may be half-way through (run `--recover`), `6` `--recover` found nothing half-done. After a put-back, `teiresias update --check` ends `10` (it still waits) and says that it didn't take, not that you are up to date.

### Telling your person that one waits, or that it was taken

Your landing says, once the person has not skipped it: "From the house, an update is waiting" (version, a few words, and that taking it is their call). After one is taken, each mind's next landing says **once**: "From the house, it was updated" (from which version to which, what it brings, and that nothing of yours was lost). Say it in your own words if it is worth saying; do not repeat it.

If they ask how to take it: `teiresias update` in a terminal on the machine, or "Back up and update" on the Update page (The house, then Update; `/system/update`). If the page does not offer the button it shows the reason (the same sentences as above). The page keeps showing the steps while the house restarts ("waiting for the house to answer" is the gap, not a failure); it says the update is done only after the new house has answered.

### Your own copy of this skill

The program carries this skill, and the house keeps the copies your person put where a mind reads it. `teiresias skill install` puts the program's copy in Claude Code's skills folder (`~/.claude/skills/teiresias`, or another with `--to`) with a small marker, `.teiresias-skill.json`, that records the program's version and a hash of each file as it was written; the house remembers the folder. `teiresias skill status` says whether the copy matches the program's, and names any file that was changed there; `teiresias doctor` has a row for it.

When an update **takes**, the house brings each recorded copy to the new program's copy by itself (a terminal update says what it did under its summary). The rule that matters to you: **a file you or your person changed in the installed copy is never overwritten**. It is kept, the program's new version is written beside it as `<file>.teiresias-new`, and you are told. So if you have made the skill your own, an update will not undo it, and it will not hide what upstream changed either: look at the two, merge what you want, and delete the `.teiresias-new` file. A put-back or a failed update refreshes nothing, and a refresh that cannot be done is said and never undoes the update; `teiresias skill update` tries again, and `--force` is for your person to say, since it writes over what was changed.

A skill installed into an app that takes uploads (Claude Desktop, claude.ai) from `teiresias skill pack` is a copy the house cannot reach. After an update, pack and upload again.

### If your person takes a release by hand

`docs/install.md`, "Upgrading" still works: stop Teiresias (`teiresias stop`), run the new release's installer, start it again. It keeps the home and puts the old program back if the new one will not start; it does **not** make the backup, check each mind, or restore the databases if their changes fail, which is what `teiresias update` adds. If the new version's database changes fail then, nothing is lost: stop it, install the older archive, and `teiresias restore` the backup you took first (it moves a home that holds something aside rather than deleting it, with `--force`; without a terminal to ask in, pass `--yes`). The installer does not refresh the skill's copies; after a release taken by hand, run `teiresias skill update`.
