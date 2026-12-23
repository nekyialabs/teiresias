# Updates: looking, and what a fork needs to know

Teiresias never updates itself. It can **look** for a newer version, say so honestly, and tell a fork what would change. Taking an update is always the person's call: `teiresias update`, or the button on the Update page, backs up, checks what it downloaded, swaps the program, changes each mind's database, asks each mind to answer, and puts the old version back by itself if anything from the pause on fails ("Taking an update", below). It sits on the signed list, its check and the "what's waiting" state described first.

- The dashboard: **The house** (`/system`) has a Version card and an Updates card. While a newer version waits, the door to The house in the top bar carries its number.
- The terminal: `teiresias update --check` and `teiresias compat`.
- A mind: while an update waits (and the person has not skipped it) each mind's landing says so in one line, and says that taking it is its person's call. A mind can mention it. It cannot start it: there is no route or tool that starts an update, and `tests/updates-http.test.ts` says so. A mind's code is handed only `env.UPDATE_NOTICE`, one function that reads what waits; the object that can look, skip or switch (`env.UPDATES`) is taken off every request that is not for the house and off every mind's daily work (`forMinds` in `src/index.ts`).

## What looking does, and what it sends

A look asks the release host for two small static files, `releases.json` (the list of releases) and `releases.json.sig` (its signature), and compares what the list says with the version that is running, **here**. Nothing is sent about the house:

- a plain `GET` of each file: no query string, no version in the address or the headers, no cookie, no login, no body, no telemetry;
- `User-Agent: teiresias`, with no number; `Accept`, `Accept-Encoding: identity`, and what the network layer itself adds (`Host`, `Connection`);
- ten seconds for each file; at most three redirects, each only to `https://`;
- the answers are read up to a size a list should never reach (a megabyte), not further.

`tests/updates-fetch.test.ts` captures the request, both with a stand-in and on the wire, and holds it to exactly this.

### The switch

**Look for updates about once a day** is on by default. It is about once a day: after each look the next is due a day later plus up to two hours at random, so a thousand houses do not ask at the same minute; a house that has never looked is given its first look five to forty-five minutes after it starts. It only pulls. It never runs while the house is being set up (no password yet, or the first-run guide not finished) or while an update is in progress. Turning it off is remembered with when ("off since 2 Nov"); **Check for updates** (and `teiresias update --check`) looks now whether the switch is on or off.

Looking by hand is limited to a few a minute, and only one look runs at a time (a second request joins the first).

### What the house remembers

`updates.json` in the home: when it last looked and how it went (with the reason, if it could not), the newest release it was told of, the highest release (not counting pre-releases) and the newest "issued" time the **usual** list has said (see "Believing the list"), the versions the person skipped, the switch and since when, and, for the update itself, an in-progress flag and a put-back record. No secret is in it. A look writes only what it found: a switch turned off or a version skipped while it was asking is still so when it ends.

If the file **cannot be read**, it is kept aside (renamed `updates.json.unreadable-<time>`), the house starts afresh with looking turned **off**, and the Version card says "Couldn't read what the house remembered about updates; looking is off until you turn it on." until the person turns looking on: a damaged file may have held their choice, and a silent reset to "on" would be the house deciding for them. A **skipped** version stops being "waiting"; a newer one is waiting again; "Show 1.1.0 again" takes the skip back. A skip is forgotten once the running version has passed it.

### States, and what they say

| The card says | When |
|---|---|
| up to date | the last look found nothing newer |
| looking | a look is running now |
| update waiting | a newer version is known and was not skipped (the card shows from and to, the notes, what it means for the minds and for forks, and "Update to X…" and "Skip X") |
| couldn't look | the last look did not work; the card says why, in the words of what happened. It is never shown as "up to date" |
| looking is off | the switch is off (or, with the sentence above, because the file could not be read); "Check for updates" still works |
| ahead | the house runs a version newer than anything the list names (a candidate not listed yet, a checkout ahead of the newest release): a quiet state, not a failure |
| skipped X | the newest known version was skipped |
| put back | an update did not take and the old version was put back (written by the update; it stays until the person says they have seen it) |
| updating | an update is running; the card says so and nothing else about updates can be changed |
| not switched on | this build names no host and none was set by hand (see below): updates are dormant, and the card says so and points to upgrading by hand with the installer; an honest state of its own, not an error |
| not looked yet | the switch is on and no look has been made |

A **source checkout** (not an installed release) can look too, but its card says it runs from source and is updated with git, and no update button is offered. A pre-release (`3.3.0-rc.1`) is offered only to a house that is itself on a pre-release, or one whose release address was set by hand.

## Taking an update

`teiresias update` (and the button on the Update page, which is the same path) takes the waiting version. It asks first, checks what it downloaded, backs up with the house paused, and puts the old version back by itself if anything from the pause on fails. It is the person's call every time: a mind is told that one waits and cannot start it (see "What a mind can and cannot do").

### The path

One engine (`src/updates/apply.ts`), two front doors (`src/cli/update.ts`, and `POST /api/admin/updates/start` through `src/updates/starter.ts`). Each step is timed, logged, and written to `updates/progress.json` as it goes.

1. **Check, before anything changes.** The list is read again and its signature checked again now: the archive's sha256 is taken from this fresh, verified list, never from a remembered copy. Then the update is refused, changing nothing and **writing nothing** (not the progress, not the journal, not the in-progress mark, not the last put-back's note), in the cases below.
2. **Download and check.** The archive for this computer is streamed to disk beside the install, its sha256 compared with the **signed** value before anything is unpacked, unpacked beside the install, and checked against the archive's own `SHA256SUMS` (the rules of `scripts/install/install.sh` and `install.ps1`, kept in `src/updates/archive.ts`: one top folder, a name that would land outside stops it, the layout, this system, this version, every file's hash). The new program is run once (`--version`) to see that it starts on this computer, and it is checked to bring the migrations this install has and the same Postgres major. The house is running all the while and nothing has been changed; a failure here cleans up the download and exits 1.
3. **Pause.** The house is stopped the way `teiresias stop` stops it (a clean stop, which no supervisor restarts), and the updater holds the home's lock so that nothing else can start it into a half-swapped folder.
4. **Back up** every mind and the house's files into `backups/before-<new version>` (a time is added if that name is taken), and read the backup back (`verifyBackup`). It is taken **with the house paused, after the download and not before it**, so that it holds everything the minds wrote up to the moment nothing could write any more: a put-back restores from this backup, and a backup taken before an hour's download would erase what the minds wrote in that hour. The minds are paused for the length of the backup too, and the "paused for" figure counts it. No backup, no update: if it cannot be made the old version is started again, nothing is updated, and the words say so (exit 3, "The backup could not be made, so nothing was updated").
5. **Put the new version in place, keeping the old one beside it.** The install folder is renamed to `<install>.previous-<old version>` and the staged one renamed into its place.
6. **Update each mind's database**, one at a time, timed, with the new version's migrations and the new Postgres.
7. **Restart and ask each mind.** The house is started the way it was running, and asked: the server answers, every mind can be logged in to with every migration applied and none unknown, and the server serves each mind (the admin read the dashboard makes to draw it). Five minutes at most.
8. **Wake.** The nightly work is checked to be running; **then the journal says the update took (`finished`), and only then** is the result recorded: `updates.json` says each mind is to be told once, and the in-progress mark is cleared. A recovery from any point after "finished" goes forward and never undoes an update that took.
9. **Only now, tidy up. The old program is kept.** `<install>.previous-<old version>` stays beside the install until the **next** update that takes, so going back by hand is always possible ("Going back by hand", below). It is marked as kept (a small file, `kept-after-update.json`, inside it) so that nothing takes it for the leftover of an update that stopped part-way, with the journal or without it. The program an earlier update kept is removed, so at most one stays (on Windows, one that is still in use is removed by a program of its own as soon as nothing holds it). The download's folder is removed. The backup stays. The Done page and the terminal name the folder.

### The skill, after an update

The release archive holds the skill whole (`skills/teiresias`), listed in its `SHA256SUMS` like every other file, so step 2 checks it with the rest; the swap in step 5 moves the whole program folder, so the new program brings its own copy and the old one stays with the old program in `<install>.previous-<old version>`. The folders the house put the skill in with `teiresias skill install` (listed in `skill-installs.json` in the home) are copies, outside the program, and nothing in the swap touches them. So **after an update that took**, and only then, they are brought to the new program's copy (`src/install/skill.ts`, `refreshAfterUpdate`): the terminal does it after the updater has ended and says what it did under the summary; an update started from the page does it in the updater, as its last act, and says it in the updater's output file. The rules are those of `teiresias skill update` (`docs/install.md`): a file nobody changed is replaced, a file changed by hand is kept with the new one beside it as `<file>.teiresias-new`, a folder that is gone is forgotten. It reads the new version and files from the install folder, not from the code that runs (which is the old version's, "Which version's code does it", below). It can fail without consequence: the failure is said, the update's exit code and the house are not touched, nothing is put back over it, and `teiresias skill update` tries again. A put-back or a failed update refreshes nothing. An app that takes the skill as an upload (`teiresias skill pack`) keeps its own copy, which the house cannot reach: pack again and upload again. The first update **to** a version that has this is taken by the version before it, which has no record to refresh: install the skill once after that update.

### Which version's code does it

The updater is **the version that runs**, not the one it installs: its put-back is code that has been running. So the first release that has this path can only be taken by hand (the installer, `docs/install.md`, "Upgrading"); from then on a house updates itself with the version it has. A house that is run by something other than systemd, launchd or the Windows task (a container, pm2, supervisord) is "background" to the update, which starts it again as a background program of its own: if that other supervisor would also restart it, update it by hand.

### What it refuses, and why

All of these are said as one plain sentence ending "Nothing was changed.", on the Update page instead of the button and in the terminal as `!!` lines.

| Refused when | Why |
|---|---|
| it is a source checkout | updated with git, not by this program |
| another update runs, or one stopped part-way and its updater is gone, or a hold is there | it must not start on top of a half state; the sentence says what to run |
| one of the update's own files (`update.lock`, `journal.json`, `hold.json`) is **empty or damaged** | an empty or torn file is a fact about an update that cannot now be told about, never "no update". The sentence names the file and says to run `teiresias update --recover` |
| what the new version brings **could not be read** from the release host | there is no telling whether it knows every database change this install holds; that is a refusal, not "nothing extra" |
| the target is another **major** version of Teiresias, or brings another **major** Postgres | a major update comes with its own notes; a different Postgres cannot open the databases as they are. Neither the signed list nor the surface says which Postgres a release brings, so the Postgres check is made on the unpacked program, after the download and before anything is paused or backed up |
| the disk has no room for the download, the unpacked program and the backup (the databases' size, a margin of a fifth and 200 MB) | it would stop half-way |
| the program's folder cannot be written beside | the new one cannot be put next to it |
| **the installed program's `migrations/` folder holds files the target release doesn't know** | an update replaces the folder, so a house layer's own migrations would be lost and the server would refuse to start. The sentence points to `teiresias compat` and the skill. Checked from the target's signed surface before the download and from the unpacked folder after it. The migration runner is not changed |
| the house is not healthy now | a mind that does not answer before cannot be checked after |
| the house is running **in a terminal** | someone is at that terminal; it is not stopped for them ("stop it first (Ctrl-C), then run `teiresias update`") |
| the house runs as a **system service** on Linux (for the whole computer) | starting it again needs administrator rights this program does not take; update it by hand |
| something else is using the house (a backup) | wait |

### How the house was running, and how it is left

The Mind writes how it was started into its lock (`instance.lock`, field `how`): **service** (systemd sets `INVOCATION_ID`, launchd `XPC_SERVICE_NAME`, and the Windows supervisor `TEIRESIAS_SUPERVISED`), **terminal** (stdin or stdout is one) or **background** (a script, nohup, a test). The update leaves it the same way: a service is stopped by the same polite request and started again through the service (`systemctl --user start`, `launchctl kickstart`, `schtasks /Run`); a background house is started again as a background program; a house that was not running is started to be asked and stopped again; a house in a terminal is never touched. The updater's start of a house hands on neither the old program's schema folder nor a service manager's marks.

### Why the updater is a program of its own

The update swaps the program's folder, and the house is stopped for the swap. So both front doors do the same thing: they copy the program they are running (this version's Node and `cli.mjs`) into `updates/runner-<id>/` and start that copy, hidden, with a small plan to read (`src/updates/runner.ts`). It is **not** run from the install folder: on Windows a program's own folder is held while it runs, and the house the updater stops would otherwise take it down. It is this version's code, the code that has been running, and not the new version's, so what puts things back if the new version does not work is code that is known to. It is started **detached** on every system: on Windows libuv ends a child that is not detached when its parent ends, which would kill an updater started by the page with the server it is replacing (and one started in a terminal with a Ctrl-C there). Everything it starts is hidden (`tests/windows-hide.test.ts` holds the update's files to it).

On Windows the terminal's launcher is a batch file in the folder that is swapped; `cmd.exe` reads a batch file a line at a time, by its name, so the launcher ends the file at once (`(goto) 2>nul & …`) and the program's exit code is the command's. The program folder an earlier update kept cannot always be removed at once on Windows (the command that started the update may be running from it); a program of its own removes it as soon as nothing holds it, and the Done page says it is being removed. The old program this update replaced is not removed at all: it is kept.

An update started **from the page** while the house runs under a service must be outside the service's group, or the service manager ends it with the service: it is started through `systemd-run --user` (a unit of its own), `launchctl submit` (a job of its own) or, on Windows, a one-off scheduled task that takes itself away. If that cannot be done the page says so and offers nothing; `teiresias update` in a terminal never needs it. (These three are written and tested against stand-ins for the system's commands; they have not been run against a real service manager.)

### The page, across the gap

The server that answers the page is the one the update replaces: it is stopped for part of the update (steps 4 to 7). The updater writes its steps to `updates/progress.json`; the server serves that file (`GET /api/admin/updates/progress`) whenever it is up, and the page polls it, keeps what it has seen, says "Waiting for the house to answer" with the seconds across the gap, and takes the file as the truth when a server answers. It never shows a step as done that an answer did not say was done, and never shows the update as finished before the new house answered (the updater writes `updated` only after step 7 passed; `tests/updates-e2e.test.ts` follows a real update through the gap and checks both). A second listener on the same port while the house is down was not built: the port is the server's, the new server has to take it, and the updater would need the sessions' secrets to check who asks.

### If it fails

- **Before the pause** (steps 1 and 2): nothing is changed and no backup has been made. The download and the staging are cleaned up, exit 1.
- **From the pause on** (3 to 8): whatever runs is stopped; the old folder is put back where it was (what is in each folder is looked at, not where the code believes it was); every mind whose database was touched, or **all of them** if that cannot be told (the new house migrates every mind again when it starts), is restored from `before-<version>` (the backup is read back first, every file's hash); the old version is started the way it was running; the same health check is made. A mind is restored **beside** its live database, not over it: the dump is restored into `<name>_restoring` (a failure leaves the live database exactly as it was), the door is closed to other logins, the new one is asked with the mind's own login, and only then do the names change places (the live one becomes `<name>_replaced`, kept until the old version has answered, then dropped). The journal says `restored` before the old version is started, so a recovery never restores again over what the old version has written since. If the new version had been **running** when it failed (from step 7), what it was given to write in those moments is not kept, and the words say that instead of "Nothing was lost"; the house's own files (`house.json`, `minds.json`, `teiresias.env`, which holds the first mind's short name `BASE_MIND_SLUG`: an update reads it, whichever mind is first, and never writes it) are not rewritten by a start in this version (they change only on requests: a first session, a mind made or deleted, a connector used), and `tests/updates-e2e.test.ts` checks that they are byte for byte what they were after a put-back. `updates.json` gets `putBack` (`version`, `at`, a one-line `note`), the in-progress mark goes, exit **3**. The Version card says "put back" until the person says they have seen it.
- **If putting it back fails too:** nothing more is touched: neither program folder, nor the backup. `updates/hold.json` is written so the house does not start into a half state, `putBack` is recorded with `failed: true`, and the words say exactly what to do: the backup's path, `teiresias update --recover` to try again, or `teiresias restore "<backup>" --force`. Exit 3 still, said louder (`!!`, red).
- **A put-back that failed leaves its journal**, so a house does not start and no update begins even if the hold could not be written (`teiresias start` and `update` read the journal that did not end, with or without a lock or a hold). **A restore that was part-way** is written down mind by mind before each swap, so the words and a recovery know what was moved; a `<name>_replaced` copy an earlier try left is **never dropped to make room**: it is renamed with the time (`<name>_replaced_<time>`), kept, and named in the words, since it may be the only copy of what a failed run wrote. "Nothing was deleted" stays true.
- **An updater that dies** (power, a kill): the folders, the lock and `updates/journal.json` (written before each step: where the swap is, which minds' databases were begun) are what it leaves. `teiresias start` refuses to start into that ("An update stopped part-way (its updater is gone)... run `<the command>`"), and so does a new update. A dead updater is told from a live one by its process (number, program name, and when it began), not by how old its file is. `teiresias update --recover` finishes the job from the journal and the folders as they are: an update that had in fact finished is tidied and stands; one that had changed nothing is cleaned up; anything else is put back as above. When the new program is already in the install folder the command is the **old** program's own launcher (the sentence names it), which is where the way back is. `tests/updates-apply.test.ts` kills the updater at every point of the sequence and recovers; `tests/updates-e2e.test.ts` does it once for real.

### The log

`updates/<time>-<from>-to-<to>.log`: each step, how long it took and, on a failure, what Postgres or the operating system said, **as it said it**, with nothing from inside a mind. A mind's name or slug is fine. What is cleaned (`src/updates/update-log.ts`): a database's message that quotes the value it could not accept (class 22 errors, "invalid input syntax for type integer: ...") loses the value; the DETAIL of an error whose detail can quote a row (class 23, and the rest outside the schema/server classes) is left out, with a line saying so; the table, column and constraint names stay; the migration runner's "<file> failed and was rolled back" sentence keeps the file's name. An operating system error is its code, the call and the file's name without its folder. `teiresias update --log` prints the last one, "Copy the details" on the Update page copies the same text, and `tests/updates-e2e.test.ts` puts invented words into a mind whose change then fails with Postgres quoting them, and checks they are in neither the log, the progress file nor the terminal. (The runner's wrapper hides Postgres's SQLSTATE for a change that failed inside a migration file; the runner is not changed.)

### Exit codes of `teiresias update`

| Code | Meaning |
|---|---|
| 0 | updated (and "nothing is waiting" when there is nothing to take) |
| 1 | refused, or failed before anything changed (also: no terminal to ask in and no `--yes`; answered no) |
| 3 | it did not take and the old version was put back (or could not be, said louder; also: the backup could not be made, so nothing was updated) |
| 5 | **stopped part way**: the updater went away, or could not be confirmed started, and the house may be half-way through. Not 1, which a script reads as "nothing was changed". Run `teiresias update --recover`. Also `--recover` when the update's journal cannot be read and folders of an update are beside the program: it will not guess, and says what to do by hand |
| 6 | `--recover` found **nothing half-done**: it updated nothing, which 0 would say |

`--check` keeps its own codes (below). `--recover` ends as the finished update would (0, 1 or 3), or 6 when nothing was left half-done, or 5; and 1 (refused, nothing changed) while an updater is still running.

**A batch file** that runs `teiresias update` must `call teiresias.cmd update` (without `call`, a batch file ends when the batch it started ends, and the codes above are never read); the launcher ends its own batch file at once so that swapping its folder cannot break it, and the exit code is the program's.

### By hand, when it says so

When putting it back fails the words name the backup. `teiresias update --recover` tries again; if the backup itself is damaged, or you would rather, `teiresias restore "<backup folder>" --force` makes a whole new home from it (the home that is there is moved aside, not deleted), and the program folder beside the install (`<install>.previous-<version>`) is the old program, still whole, if the new one is what is wrong (an update that took keeps that folder too, until the next one: "Going back by hand", below): install it again with the installer for that version (`docs/install.md`, "Upgrading").

### Going back by hand

There is no "go back" button. After an update that **took**, the old program is still beside the install as `<install>.previous-<old version>`, until the next update that takes. To go back to it: stop the house (`teiresias stop`), then either run the installer of the old version (`docs/install.md`, "Upgrading"), or swap the folders by hand (the install folder aside, the previous one into its place). The data stays as the update left it: the minds' databases are not touched by going back.

That is the catch. **Going back after a successful update does not undo the database upgrade.** The new version's migrations have been applied, and the old program may not run on them. The way back for the data is the backup the update made, `backups/before-<new version>`, with `teiresias restore "<that backup>" --force`: it makes a whole new home from the backup, and it **loses everything written since** that backup was taken. Restore it, and go back to the old program, together, and only if you accept that.

This is different from the put-back, which an update does by itself when it fails (above) and which restores the databases from the same backup before it starts the old version.

### What a mind can and cannot do

A mind is told, at its landing, that an update waits (and that taking it is its person's call), and, once, after one was taken, that the house moved (to which version, in one line: `updatedForLanding`/`toldAboutUpdate` on the narrow `UPDATE_NOTICE`). It cannot start one: every route under `/api/admin/updates` is for the house (the admin key, or a signed-in house session that carries `X-Teiresias: 1`), the start is POST only and refuses while one runs, the object that can start it (`env.UPDATES`) is taken off every request that is for a mind and off every mind's daily work, and `tests/updates-http.test.ts` checks the routes, the tools and the code.

## Where the list is

One setting names it: an `https://` address, **or a folder on this computer** holding `releases.json` and `releases.json.sig` (an owner's release candidate goes to a server as a copied folder, because the repository is private).

| Where | How |
|---|---|
| the environment of the process | `TEIRESIAS_RELEASES=https://releases.example.org/teiresias/` |
| the house's settings file (`teiresias.env`) | the same line, `TEIRESIAS_RELEASES=...`; it is read at every look, so no restart is needed |
| one command | `teiresias update --check --feed <address or folder>` and `teiresias compat --feed ...` |
| built into the program | `RELEASES_FEED_URL` in `src/updates/keys.ts`. It is `https://github.com/nekyialabs/teiresias/releases/latest/download/releases.json` from 0.2.0 on. A build with it empty (a fork that has not named its own host) and nothing else set says "No release host is set for this build." |

**For the GitHub release the list is published to, the address is `https://github.com/<owner>/<repository>/releases/latest/download/releases.json`** (for this repository, `https://github.com/nekyialabs/teiresias/releases/latest/download/releases.json`). A look takes the list from that file and its signature from `releases.json.sig` beside it; GitHub's `releases/latest/download/<name>` answers with a redirect to the file of the newest **published** release that is not a pre-release, which a look follows (one hop, to `https://`). A draft, and a release candidate (a version with a suffix, published as a pre-release), are never "latest", so the people on the list are offered neither. The list names each archive by the address of its own release (`releases/download/<tag>/...`), so a list that has several releases in it keeps working as newer ones come. The repository has to be public for a house to fetch these files without a login.

The first one found wins. An address that carries a login, a query or a fragment is refused (looking sends nothing but the request for the file), and so is plain `http://`. Setting it by hand is also what lets a house be offered a release candidate.

## The signature, and why it is what makes the list believable

The same rule as the installers (`scripts/install/install.sh`): a checksum that comes from the same place as the download proves nothing, because whoever could swap the file could swap the checksum with it. So **the list is signed, and the keys that check it are in the running program's own source**, not fetched from the host.

- `releases.json.sig` is an Ed25519 signature over the exact bytes of `releases.json` (base64, one line), made with the release key and checked with Node's own `crypto.verify`. No dependency.
- The keys are `TRUSTED_RELEASE_KEYS` in `src/updates/keys.ts`: a short list of public keys (the base64 of the 32 raw bytes). A list is believed when **any one** of them made the signature.
- The list is read as a list only after the signature has checked. An unsigned list, a wrongly signed one, one signed by a key this version does not trust, one that is not JSON, an empty one, and a list in a format newer than this version reads are all **refused with a sentence**, shown as "couldn't look", and never taken for "up to date"; a newest release with no build for this computer is said as that. A failed look is told as failed everywhere (the card, `update --check` ends 1) even when an earlier look found something waiting; what was last known to wait is then said as "last known", not as news.

### Believing the list: old copies, and a clock

A signature proves who made a list, not when. So a list carries `issued` (an ISO time, signed with the rest), and:

- the **usual** list (the built-in host, not one named by hand) may not go backwards: the house remembers the newest `issued` it accepted and the highest release it saw, and refuses a list issued earlier, or whose newest release is lower, as "couldn't look" ("made on 2026-10-25, earlier than one already seen"). That is a replayed old list;
- a list issued more than a day ahead of this computer's clock is refused, usual or not ("Check the date and time on this computer");
- a list **named by hand** (a release candidate, a copied folder) neither raises that floor nor is held to it, so trying one does not stop a house going back to its usual list.

A newest release lower than the running version is not an error: it is the "ahead" state.
- With no key built in, a build cannot believe any list, and says so. (From 0.2.0 the source ships one key, `2026-a`.)

### Rotating a key

Two releases, in this order, so no installed house is stranded:

1. Release N is built with **both** keys in `TRUSTED_RELEASE_KEYS` (old and new), and its list is still signed with the **old** key. Every house that takes N now trusts both.
2. Once the houses have taken N, sign lists with the **new** key. Release N+1 (or later) drops the old key.

A house that skipped N has only the old key and stops believing lists signed with the new one; it must be updated by hand once (an installer run again, which has its own pin). That is the point of the order.

## The list (`releases.json`)

```json
{ "format": 1,
  "releases": [
    { "version": "1.1.0", "date": "2026-11-01", "kind": "minor",
      "notes": ["Search answers faster on minds with many memories"],
      "notesUrl": "notes/1.1.0.html",
      "forForks": { "summary": "Nothing a house layer relies on has changed.", "items": [] },
      "migrations": { "count": 1, "summary": "a new index for search" },
      "surface": { "url": "surface-1.1.0.json", "sha256": "…", "bytes": 12345 },
      "archives": { "linux-x64": { "name": "teiresias-1.1.0-linux-x64.tar.gz", "url": "…", "sha256": "…", "bytes": 41000000 } } } ] }
```

Newest first. `notes` are the short lines the dashboard and the terminal show. Every address is an `https://` address or a path beside the list. The hashes are the ones the build gave the files (`scripts/release/assemble.mjs`), never taken from a download. The update takes its archive from here, which is why the signature has to be sound first.

### Making and signing it (the release tooling)

- `node scripts/release/keygen.mjs --out <a folder outside the repository>` makes a key pair; it refuses a folder inside the repository, prints the line to paste into `TRUSTED_RELEASE_KEYS`, and never prints the private key.
- `npx tsx scripts/release/make-feed.ts --version 1.1.0 --archives <folder with the archives and their SHA256SUMS> --surface surface.json --notes <file> --notes-url <address> --out <folder>` builds the list from the release's own data (`--previous-feed` and `--previous-surface` carry the earlier releases and make "for forks"; `--base-url` makes the addresses absolute). It reads the list back before it writes it.
- `TEIRESIAS_RELEASE_SIGNING_KEY=<base64 seed> node scripts/release/sign-feed.mjs <releases.json>` signs it. The key is read **only** from that environment variable (never an argument, never a file in the repository); with none it stops with "no signing key".
- `npx tsx scripts/release/verify-feed.ts <folder>` checks a list the way a running Teiresias does, with the keys this source ships.
- `npx tsx scripts/release/previous.ts --from <https address> --out <folder>` fetches the list published before, checks its signature with the shipped keys and its surface against the hash it names.
- `.github/workflows/release.yml` has a `feed` job that does all of it. It fetches the earlier list from the repository variable `TEIRESIAS_RELEASES_URL` (so the new list carries the earlier releases and "For forks" is the difference from the one before; with the variable unset the log says the list has this release alone and "For forks" says it is the first; with it set and the list unobtainable or unbelievable the job fails). It signs when the repository secret `TEIRESIAS_RELEASE_SIGNING_KEY` is present, then **checks the signed list with the shipped keys**, so a signing key that is not one the program trusts fails the release instead of publishing a list every house refuses. Without a key, a development build says so and leaves the list unsigned (which every installed Teiresias refuses), and a real release (a version without `-dev.`) **fails** with "no signing key". It publishes nothing itself: the list is a workflow artifact, and for a release the `publish` job puts it in a draft GitHub release ("Cutting a release", below). For a release it also needs `release-notes.txt` (no file, no release) and writes every address in the list as `https://github.com/<owner>/<repository>/releases/download/<tag>/<file>`, the folder of that release's own draft once it is published, so an older release's archives stay where its own entry says they are; its notes address is that release's page.

## What a fork needs to know: the surface, and `teiresias compat`

What upstream promises to keep stable for a fork or a house layer is the **surface**: the tool names and their input schemas (the words are not part of it), the HTTP routes and who may call them, the settings (the environment keys and each mind's switches, with their defaults) and the database schema through its migrations. `scripts/release/surface.ts` makes it from the source of truth (the tool registry, `route-table.ts`, the settings, `migrations/`) as `surface.json`; it is committed, `npm run surface:generate` writes it, and `npm run surface:check` and `tests/updates-surface.test.ts` fail when it is stale. Each release archive carries its own `surface.json`, and the list gives each release's with its sha256 (a copy that is not the file the signed list names is refused).

```
teiresias compat [version] [--layer <file>] [--feed <address or folder>]
```

It compares the running version's surface with the target's (the waiting version, or the one named) and prints what changed. It never changes anything.

- **No layer file**: what changed in what upstream keeps stable, row by row (tools, routes, settings, database): a tool or route or setting that is gone, a tool whose input changed (which parameter, and how), a route that changed hands, a switch whose default moved, a migration edited after it shipped. What was only added is counted, not a worry. The "For forks" line in the list and in the dashboard is made from the same difference.
- **With a layer file** (`teiresias-layer.json` in the home, or `--layer <file>`): the same, for what the layer leans on, per item as `ok` or `!!` with the reason.

```json
{ "format": 1, "name": "teiresias-house",
  "tools": ["remember", "search"],
  "routes": ["GET /api/search", "POST /api/observations"],
  "settings": ["MIND_NAME", "links"],
  "migrations": [{ "id": "9003_house_notes", "tables": ["observations"] }] }
```

Every list is optional. A route is written as the route table writes it (method, a space, the path with `:name`). A setting is an environment key or a mind's switch. A migration is the layer's **own**, with the tables it touches. What it checks for a migration: that the target's new migrations do not touch a table the layer's migration touches ("9003_house_notes touches observations; 1.1.0 adds an index there (0047)"), that none has a number the layer already holds, and that none is numbered **below** the layer's own, because the migration runner applies files in order and refuses a file numbered below one already applied (`migrations/README.md`).

It ends with how many things there are to look at, then "Nothing was changed.", and the address of the release notes for forks. (`teiresias update` refuses when the installed program's `migrations/` folder holds a file the target does not know: `compat` with a layer file is how to find that out first.)

## `teiresias update --check`

Looks now and says what it found, in the terminal's own style (ASCII, 80 columns, `ok` lines; colour only on a terminal without `NO_COLOR` or `CI`). It writes what it found to `updates.json` (so the dashboard sees it) when the home is set up. `--json` prints the state for a script.

`teiresias update` without `--check` takes the update (see "Taking an update"); `--yes` goes ahead without asking, `--log` prints the last log, `--recover` finishes an update that stopped part-way.

### Exit codes

| Command | Code | Meaning |
|---|---|---|
| `update --check` | 0 | up to date (also: the waiting version was skipped by the person; or the house is ahead of the list) |
| | 10 | an update is waiting (also: **it was put back** and still waits: `1.1.0 didn't take on 2 Nov and was put back; it still waits`, with its note and `teiresias update --log`; until the person has seen it on the Update page) |
| | 1 | it could not look (no host, no list, a list that could not be believed, an update is running) |
| | 2 | the command was not understood (this includes `update` with no `--check`) |
| `compat` | 0 | nothing to look at (also: nothing newer is waiting to compare) |
| | 4 | something to look at |
| | 1 | the target's surface, or this install's own, could not be had; the version is not in the list |
| | 2 | the command or the layer file was not understood |

`teiresias update` (without `--check`) has its own: 0 updated, 1 refused or failed before anything changed, 3 put back, 5 stopped part way, 6 (`--recover`) nothing to recover (table above). Every state of the house has its own lines in `--check`, and none is told as "the newest there is" unless it is (`tests/updates-cli.test.ts` goes through all of them). A list read from a folder names its notes by a path beside it, which is not an address, so the "All the notes" line is left out for it.

## What is the owner's to do

None of this was done by the build, because each is a decision or a secret. Steps 1 to 3 were done for 0.2.0 (23 Dec 2026: key `2026-a`); the variable in step 3 and the notes in step 4 are still to do at each release.

1. **Make the real key pair** (`scripts/release/keygen.mjs`), keep the private half safe, and paste the public half into `TRUSTED_RELEASE_KEYS`.
2. **Add the repository secret** `TEIRESIAS_RELEASE_SIGNING_KEY` (the private half). Until then a real release fails, on purpose, at the `feed` job.
3. **Name the release host. This step is the owner's and is not done in the source.** Set `RELEASES_FEED_URL` in `src/updates/keys.ts` to `https://github.com/<owner>/<repository>/releases/latest/download/releases.json` (this repository: `https://github.com/nekyialabs/teiresias/releases/latest/download/releases.json`), in the same change that pastes the public key into `TRUSTED_RELEASE_KEYS`, so that the first release is built with both. Set the repository variable `TEIRESIAS_RELEASES_URL` to the **same address**, but only **after the first release is published** (there is no earlier list before it; the `feed` job says so and carries the one release). From the second release on the variable has to be set: a release that finds published releases and no variable fails, so that the new list cannot forget the old ones.
4. Add `release-notes.txt` (one short note a line) at the root of the commit that is tagged, for each release; a release without it fails, and a development build says "Development build."

## How versions are numbered

Three numbers, `major.minor.patch`. The first release is 0.2.0.

- **The last number** (0.2.1): fixes only. Safe to take without changing anything.
- **The middle number** (0.3.0): new features, or a change people have to act on, such as a renamed tool. Its release notes say what to do.
- **The first number** stays 0 while the tools may still change. 1.0.0 is the promise that nothing breaks without warning. It waits until the tools have gone a couple of months without a rename, and people outside the house have installed and updated without trouble.

What the updater does with each: a step in the last or the middle number is taken in place, by `teiresias update` or the Update page, and the list calls it a patch or a minor update. A step in the first number is a major update, which this path refuses ("a different major version ... not done by this path yet"). So the move from 0.x to 1.0.0 is a major step: before it, either that path is built, or the release says how to take it by hand.

## Cutting a release

A release is a tag. The workflow builds everything again from the tagged commit, including the Postgres bundles (`postgres-bundles.md`), tests it on every system, signs the list and makes a **draft** GitHub release. A draft is seen only by people who can write to the repository, and nothing reaches a house until a person presses **Publish release** on GitHub. In order:

1. **Once, before the first release:** the owner's steps above are done: the real key pair, the repository secret `TEIRESIAS_RELEASE_SIGNING_KEY`, the public key in `TRUSTED_RELEASE_KEYS` and `RELEASES_FEED_URL` set as step 3 says (in the source that is tagged). The repository variable `TEIRESIAS_RELEASES_URL` is set after the first release is published, to the same address as `RELEASES_FEED_URL`.
2. **Write `release-notes.txt`** at the root: one short note a line, in the words a person on the Update page reads. It is committed with the version, on `main`. Check that the version the program reports (`node dist/cli.mjs --version`) is the version to release: the tag has to be `v` and that version (`v1.1.0`; a candidate may add a suffix, `v1.1.0-rc.1`, and is then published as a pre-release that nobody is offered).
3. **If anything about the release workflow or the Postgres bundles has changed since the last release, try it first:** run `release` by hand on `main` with `fresh_bundles` on (Actions, release, Run workflow). It builds the Postgres pieces in the run and takes the path a release takes, up to the draft, which only a tag makes. An ordinary run by hand takes its bundles from earlier runs, so it does not try that path.
   **Then tag and push.** `git tag v1.1.0` on that commit, `git push origin v1.1.0`. The workflow's `release` run starts by itself (it never makes or moves a tag).
4. **Wait for green.** All of it: the build, the two Postgres builds, the archives, the list (signed and checked with the shipped keys), the install test on Linux, Windows and both kinds of Mac, then `publish`. It takes a while, because the Postgres bundles are built fresh. If a step fails, fix it on `main`, delete the tag (`git push origin :refs/tags/v1.1.0`, then `git tag -d v1.1.0`) and tag the new commit; a release that has not been published can be redone like that.
5. **Check the draft** (GitHub, Releases, "Draft"): the five archives with their `.sha256`, `SHA256SUMS`, `install.sh`, `install.ps1`, `releases.json`, `releases.json.sig` and `surface-<version>.json`; the notes read as they should; download one archive and `sha256sum -c SHA256SUMS`. If the draft is wrong, delete the draft (not the tag if the tag is right) and run the `publish` job again, or re-tag.
6. **Publish.** Press **Publish release**. From then on the files are at their public addresses (`releases/download/v1.1.0/...`, and `releases/latest/download/releases.json` is the new list), and a house's next look sees the release. Then, after the first release only, set `TEIRESIAS_RELEASES_URL` (step 1).

Development builds (a run by hand, a push to a `phase3/**` branch) make no draft and publish nothing, and the list they make is unsigned unless the key is set.
