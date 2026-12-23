# Updates and backups: the code that looks, takes, copies and puts back

This page is for `src/updates/`, `src/install/backup.ts`, `src/install/restore.ts` and `src/install/restore-minds.ts`: how a house finds out a newer version exists, takes it without losing anything, and how a backup is made and read. It is the code under `references/updating-safely.md` (which is for a fork taking upstream's changes) and `docs/updates.md` and `docs/install.md` (which say, for a person, what each command does). Read `docs/updates.md` ("Taking an update") before changing the engine.

## Looking: pull only, and believed only if signed

- A look (`src/updates/updates.ts`, `fetch.ts`, `feed.ts`) is a plain GET of two static files, `releases.json` and `releases.json.sig`, from the release host. Nothing is sent about the house: no query, no version, no cookie, `User-Agent: teiresias` with no number. `tests/updates-fetch.test.ts` captures the request and holds it to that. It happens about once a day (`src/updates/daily.ts`, in the server beside the tick, not part of it), by hand with `teiresias update --check` or the Update page, and never while an update runs or the house is being set up. A switch (default on) turns the daily look off.
- **The list is signed, and the keys that check it are in the running program's source** (`TRUSTED_RELEASE_KEYS` in `src/updates/keys.ts`, Ed25519 over the exact bytes, checked with Node's own `crypto.verify`). A list from the same host as a key proves nothing. An unsigned, wrongly signed, unreadable or too-new list is refused with a sentence and shown as "couldn't look", never as "up to date". A usual list may not go backwards (the house remembers the newest `issued` it accepted), and one issued more than a day ahead of the computer's clock is refused. Rotating a key takes two releases (`docs/updates.md`, "Rotating a key"). With no key built in, a build can believe no list and says so; the host address is `RELEASES_FEED_URL` in the same file, or `TEIRESIAS_RELEASES` set by hand.
- `updates.json` in the home is what the house remembers (last look, newest release, skipped versions, the switch, an in-progress flag, a put-back record). A file that cannot be read is kept aside and looking is turned **off** with a sentence, never silently on.
- **A mind cannot start an update.** The object that can look, skip or start (`Updates`, `src/updates/updates.ts`) is taken off every request that is for a mind (`forMinds` in `src/index.ts`). A mind's landing sees only a read-only notice (`src/updates/notice.ts`): that one waits, which, and a few words.
- `teiresias update --check` exits 0 up to date, 10 an update is waiting, 1 it could not look.

## Taking: one engine, two doors

`src/updates/apply.ts` is the engine; read its header first. The Update page and `teiresias update` (`src/cli/update.ts`) both start it, as **a program of its own** (`src/updates/runner.ts`): the update swaps the program's folder, and on Windows a running program cannot move its own folder. The nine steps:

1. **Check** (the list re-read and re-verified; refusals in `src/updates/refusals.ts` change nothing: the house not healthy, the disk short, another major version, nothing for this computer).
2. **Download** the archive, check its sha256 against the **signed** value before unpacking, unpack beside the install, check it against its own `SHA256SUMS`, and run it once to see that it starts and brings the same Postgres major.
3. **Pause** the house the way it was running (`src/updates/house.ts`), holding the home's lock.
4. **Back up** every mind and the house's files into `backups/before-<version>` and read the backup back. No backup, no update.
5. **Swap**: the old program is renamed `<install>.previous-<version>`, the new one put in place.
6. **Migrate** each mind's database, one at a time.
7. **Start** the house as it was, and ask: the server answers, every mind answers, its migrations are applied.
8. **Wake**: write that it took, record the result, and that each mind is to be told.
9. **Tidy**: the old program stays (marked as kept, `src/updates/guard.ts`) until the next update that takes, so going back by hand is always possible. At most one is kept.

**Failure from step 3 on puts the house back by itself:** stop what runs, return the old folder, restore every mind that may have been touched from the backup (into `<name>_restoring` beside the live database, then swapped), start the old version, ask again. If that fails too, nothing more is touched, `updates/hold.json` is written so the house will not start into a half state, and the words say exactly what to do.

Every step is written down **before** it is done (`src/updates/files.ts`: `updates/journal.json`, `progress.json`, the updater's lock) so an updater that dies leaves enough to finish: `teiresias update --recover` goes forward from where the work really was and never undoes an update that took. A dead updater is told from a live one by its process (`src/updates/probe.ts`), not by how old its file is. `teiresias start` and a new update refuse to go on while a journal has not ended.

**The log** is `updates/<time>-<from>-to-<to>.log` in the home; `teiresias update --log` prints the last. It holds each step and, on failure, what Postgres or the operating system said, **with nothing from inside a mind** (`src/updates/update-log.ts` cleans an error: a class 22 value is removed, the DETAIL of a class 23 error is left out; `tests/updates-parts.test.ts` holds that a database's words keep the message, the SQLSTATE and the schema's names, never a value a mind wrote).

Exit codes of `teiresias update`: 0 updated, 1 refused or failed before anything changed, 3 it did not take and the old version was put back, 5 the updater went away and the house may be half-way (run `--recover`), 6 `--recover` found nothing half-done.

### Changing the engine

Everything that touches the computer goes through `Ops` (`apply.ts`), made real in `src/updates/real-ops.ts`. Change sequencing, the journal and the put-back against the fake first: `tests/updates-apply.test.ts` (a pretend computer, fast; a throw of `SimulatedCrash` from a hook is the updater dying at that point). Then try it on two real archives and a real house: `tests/updates-e2e.test.ts`, which needs `TEIRESIAS_PG_BIN` (`references/tests.md`). A change to a sentence the person reads is in `src/updates/words.ts` and `refusals.ts`.

## Compat and the surface

`src/updates/surface.ts` makes `surface.json` (tool names and input schemas, HTTP routes and who may call them, the environment keys and each mind's switches with defaults, the schema as the migrations make it). Words are not in it. `npm run surface:check` fails when it is not what the code makes; `npm run surface:generate` writes it. `teiresias compat [version]` compares the running surface with a listed version's (and a fork's layer file, `src/updates/compat.ts`) and exits 4 when something needs a look. Changing a tool's name or schema, a route, a switch or a migration changes the surface on purpose: run `surface:generate` in the same commit and say so in the changelog entry.

## Backups

`teiresias backup` (`src/install/backup.ts`) writes a folder `teiresias-<timestamp>/` (private, 0700; files 0600):

| | |
|---|---|
| `manifest.json`, `SHA256SUMS` | every file with its size and SHA-256; the same sums for `sha256sum -c` |
| `db/<database>.dump` | `pg_dump -Fc` of each mind's database, read back with `pg_restore --list` (a dump that cannot be read back is "not a backup") |
| `data/` | the house's files: `house.json`, `minds.json`, `audit.log`, `images/` |
| `config/` | the house's secrets, `teiresias.env` |

`--to <folder>` chooses where it goes. `--keep N` then keeps the N newest backups it made there and removes the older ones; without it nothing is ever removed.

It can be taken while the house runs (`pg_dump` is consistent; the house's files are written whole); with nothing running Postgres is started for it. **A backup holds secrets and every mind's memories**: anyone who can read it can read every mind in it and sign in as the house. Keep it where only the person can.

`teiresias restore <folder>` (`src/install/restore.ts`) checks the manifest and every file's SHA-256 **before** touching anything, and again as each file is copied. Only what the manifest lists is written, only to the places a backup can hold; a file the manifest does not list stops the restore. A backup from a newer Postgres than the one installed is refused. A home that already holds a Teiresias is refused unless `--force`, and then it is not deleted: the whole folder is renamed beside itself (`…before-restore-<time>`). `--force` never applies to a folder that holds something else, to the person's own home folder, or to the top of a drive. A backup whose first mind is not the existing home's is refused even with `--force`. A restore that fails after the old home was moved puts it back. A restored home gets a new Postgres cluster and a new superuser password; each mind's login is made again from the restored files, and the database is migrated forward if the code is newer than the backup (`src/install/restore-minds.ts`).

A server set up by hand takes its own `pg_dump` of each database and keeps the settings files minus secrets off the machine (`docs/local-runtime.md`, "Backups"). On a real install **back up before anything you cannot undo**, and prove a backup by restoring it into a scratch home, not by trusting that it exists.
