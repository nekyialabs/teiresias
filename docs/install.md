# Installing Teiresias on your own computer

Teiresias installs with one command and looks after its own database. On first start it makes a Postgres cluster in your data folder, runs it quietly on `127.0.0.1` (this computer only), and stops it when Teiresias stops. You install no database, no Node and no package manager: the release archive carries a Postgres 18 with pgvector and the Node it runs on. A Postgres of your own is still possible, as an advanced setting (see the end).

*Looking for a newer release, and taking one (`teiresias update`), are built (`docs/updates.md`). Releases are built by `.github/workflows/release.yml`, which makes a draft GitHub release for each tagged version; a person publishes it (`docs/updates.md`, "Cutting a release"). They are at <https://github.com/nekyialabs/teiresias/releases>.*

## Installing

The installer of a release fetches that release's archive for your system by itself:

```sh
# Linux and macOS
curl -fLO https://github.com/nekyialabs/teiresias/releases/latest/download/install.sh
sh install.sh

# Windows (PowerShell)
Invoke-WebRequest -UseBasicParsing https://github.com/nekyialabs/teiresias/releases/latest/download/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

Or give it an archive you already have. The archive and the installer have to come from the same release:

| System | Archive | Installer |
|---|---|---|
| Linux (x64, arm64), macOS (Apple silicon, Intel) | `teiresias-<version>-<os>-<arch>.tar.gz` | `install.sh` |
| Windows (x64) | `teiresias-<version>-windows-x64.zip` | `install.ps1` |

```sh
# Linux and macOS: from a file on this computer, or an https:// address
sh install.sh teiresias-<version>-linux-x64.tar.gz
sh install.sh https://example.org/releases/teiresias-<version>-linux-x64.tar.gz

# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File install.ps1 teiresias-<version>-windows-x64.zip
```

Then `teiresias init --name <what the first mind is called>`, and `teiresias start` (or [start it at login](#starting-at-login-or-at-boot)). `init` prints a [setup code](#the-setup-code); open the address `start` prints, type the code with the password you choose, and the first-run guide takes you through the rest ([below](#the-first-run-guide)). What each command prints is shown in [What the terminal shows](#what-the-terminal-shows).

**The archive is checked before anything is unpacked.** The installer compares the archive's sha256 with a value that does not come from the archive: either the value built into the installer (the installer that belongs to a release is generated with that release's hashes; see `scripts/release/make-installers.mjs`), or `--sha256 <hex>` on the command line, or, for a file on this computer, a `SHA256SUMS` (or `<archive>.sha256`) file sitting beside it. A checksum found *inside* the download is never used: whoever could swap the archive could swap that too. If the archive does not match, nothing is unpacked, nothing is written, and the installer exits with an error. After unpacking, the archive's own `SHA256SUMS` is checked against the files that came out (that catches a damaged copy, not a forged one).

Options (the same on both installers; PowerShell also takes `-Prefix` and `-NoPath`):

| Option | |
|---|---|
| `--prefix <folder>` | where the program goes. Default: Windows `%LOCALAPPDATA%\Programs\Teiresias`; macOS `~/Applications/Teiresias`; Linux `~/.local/lib/teiresias`. It is never inside the data folder (see "Where things live"), because a data folder that holds anything it does not know is refused by `init`. |
| `--no-path` | do not put `teiresias` on the PATH |
| `--bin-dir <folder>` | (`install.sh`) where the link goes; default `~/.local/bin` |
| `--sha256 <hex>` | the archive's sha256, for an archive the installer was not made for |

On the PATH means, on Windows, the folder is added to your own (user) PATH, not the computer's; on Linux and macOS a link `~/.local/bin/teiresias` points at the install, and if that folder is not on your PATH the installer prints the line to add to your shell's startup file. It never edits the startup file. A file called `teiresias` that the installer did not make is left alone. On macOS the installer clears the quarantine attribute on the unpacked folder, so Gatekeeper does not refuse the bundled programs.

Nothing is installed system-wide and no administrator rights are needed.

### The skill

The skill that teaches a mind how to live here is part of the archive (`skills/teiresias`). After `teiresias init`, put it where a Claude Code mind reads it:

```sh
teiresias skill install                    # into ~/.claude/skills/teiresias
teiresias skill install --to <skills folder>   # or into another skills folder, e.g. a project's .claude/skills
teiresias skill pack --out teiresias-skill.zip # a zip, for an app that takes a skill as an upload (Claude Desktop, claude.ai)
```

The house remembers each folder it installed to, and `teiresias update` brings them up to date after taking a version; a file you changed is kept, with the program's new one beside it. `teiresias skill status` and `teiresias doctor` say whether the folders match. An app that takes an upload keeps its own copy: pack and upload again after an update. The commands are under "The commands", below.

### Upgrading

**With the update command:** `teiresias update` (see `docs/updates.md`, "Taking an update") checks the download, pauses the house and backs up, swaps the program, changes each mind's database, asks each mind to answer, and puts the old version back by itself if anything fails. It works on a house that runs as a user service, in the background, or not at all, and not on one that runs in a terminal (stop it there first) or a Linux system service for the whole computer. The rest of this section is the by-hand way, which a system service uses.

Run the installer again with the newer archive. If the house has been set up, it first backs it up with the program that is installed (`teiresias backup`, into the home's `backups/` folder; if that fails nothing is changed, and `--no-backup` skips it for a person with a backup of their own). Then it unpacks beside the old install, checks the new program starts, swaps the folders, and keeps the old program beside the new one as `<prefix>.previous-<version>`, marked as kept, as `teiresias update` does (the one an earlier upgrade kept is removed, so at most one stays). If the new program will not start on this computer, the old one is put back. The installer does not touch your data folder, but the next `teiresias start` changes each mind's database for the new version: the backup is the way back for the data, and the kept folder for the program ("Going back by hand" in `docs/updates.md`). It refuses while Teiresias is running from that folder (`teiresias stop` first; Windows will not replace a program that is running), and says what to do. If Teiresias runs as a service, `teiresias service restart` starts it again afterwards. A folder that is not a Teiresias install is never replaced.

### Uninstalling

1. `teiresias service uninstall`, if you made a service.
2. `teiresias stop`.
3. Delete the program folder (the `--prefix`), and the folder `<prefix>.previous-<version>` beside it if an update or an upgrade left one (the program the last one replaced, kept until the next), and the link `~/.local/bin/teiresias` (Linux, macOS) or the entry in your user PATH (Windows: Settings, search "environment variables").

That leaves your memories: the data folder (below) is separate and stays until *you* delete it. Make a `teiresias backup` first if you are unsure.

## What the archive holds (the layout the command looks for)

```text
teiresias-<version>-<os>-<arch>/        (the one folder in the archive; it becomes <app>)
  teiresias | teiresias.cmd             the launcher: runs runtime/node on dist/cli.mjs
  runtime/node (node.exe)               the official Node, unchanged, pinned by version and sha256 (scripts/release/pins.json)
  dist/cli.mjs                          the program: `node dist/cli.mjs <command>`
  migrations/postgres/                  the schema, applied for you
  dashboard/dist/                       the dashboard's files
  postgres/                             Postgres 18 and pgvector:  bin/  lib/  share/  and their licences
  LICENSE  THIRD-PARTY.txt  THIRD-PARTY-NPM.txt  runtime/LICENSE-node.txt  postgres/LICENSE-*.txt
  release.json                          version, commit, system, the Node, Postgres and pgvector versions
  surface.json                          what this version promises to keep stable for a fork (`teiresias compat`; docs/updates.md)
  skills/teiresias/                     the skill, whole: SKILL.md, references/ (with references/generated/) and hooks/ (`teiresias skill install` copies it)
  SHA256SUMS                            every file above
```

`teiresias` finds `<app>` by walking up from `dist/cli.mjs` to the folder that holds `migrations/postgres`, so a moved folder works. The Postgres folder is `TEIRESIAS_PG_BIN` if that is set (the `bin` folder), else `<app>/postgres/bin`.

How an archive is made: `scripts/release/assemble.mjs` puts the pieces together (its header lists the options); `scripts/release/fetch-node.mjs` gets the pinned Node and refuses a download that does not match its pinned sha256; `scripts/release/windows-postgres.mjs` slims EnterpriseDB's Windows zip and lays pgvector over it; `.github/workflows/release.yml` does all of it for the five systems and runs the install on Linux. The Postgres bundles themselves are described in `postgres-bundles.md`.

From a checkout: `npm run build:server` writes `dist/cli.mjs`; `npm run build` also builds the dashboard; `npm run teiresias -- <command>` runs the same commands from the source with `tsx`. Point `TEIRESIAS_PG_BIN` at a Postgres 18 `bin` folder that has pgvector installed beside it.

## Where things live

| | Windows | macOS | Linux |
|---|---|---|---|
| Data (the home) | `%LOCALAPPDATA%\Teiresias` | `~/Library/Application Support/Teiresias` | `$XDG_DATA_HOME/teiresias` (default `~/.local/share/teiresias`) |
| Config | `<data>\config` | `<data>/config` | `$XDG_CONFIG_HOME/teiresias` (default `~/.config/teiresias`) |

The program is not in the data folder: it is in the `--prefix` folder (see "Installing"). After an update that took, the program it replaced stays beside it as `<prefix>.previous-<old version>` (with a small `kept-after-update.json` inside) until the next update that takes; at most one is kept (`src/updates/apply.ts`, `previousDirOf`; `docs/updates.md`, "Going back by hand"). The update's own files (`updates/`: progress, journal, logs) and its backup (`backups/before-<version>`) are in the data folder.

`TEIRESIAS_HOME`, or `--home <folder>` on any command, is the one override: the home is that folder and the config is its `config/` folder.

Inside the home:

| | |
|---|---|
| `install.json` | whether setup finished, the two ports, the Postgres version. No secrets. |
| `setup-code.json` | the one-time [setup code](#the-setup-code) until the house password is set, then only when it was used. Private. Not in a backup. |
| `setup.json` | where the [first-run guide](#the-first-run-guide) has got to (Cloudflare skipped, the switches looked at, finished). No secrets. Only a house whose password was set through the guide has one. |
| `pg/data/` | the Postgres cluster. `pg/postgres.log` is its log. `pg/superuser.pw` is the database administrator's password (mode 0600). |
| `house.json`, `minds.json`, `audit.log`, `images/` | the house's own files (the dashboard's password, the minds added from the dashboard, the audit log, the minds' pictures) |
| `heartbeat` | written after every half-hourly tick in which every mind got through |
| `instance.lock`, `stop.request` | present while something is using the home; see `stop` |
| `backups/` | where `teiresias backup` puts a backup unless told otherwise |
| `skill-installs.json` | the folders `teiresias skill install` put the skill in, so that an update, `skill status` and `doctor` find them again. Paths only. Not in a backup (installing again, or any `skill install` over a folder it made, records it) |
| `service.log` | (Windows service only) what the supervisor and Teiresias said. Kept to about 5 MB, also in the middle of a run: past that it is set aside as `service.log.1` (the one before it goes) |
| `service.pid`, `service.control` | (Windows service only) who the supervisor is, and a one-word message to it (`restart` or `exit`) from `service restart`, `install` and `uninstall`; each is taken away when it has done its job |

The config folder holds one file, `teiresias.env` (mode 0600): the first mind's short name (`BASE_MIND_SLUG`), its database login, its API key, its connector secret and the dashboard's admin key, all generated at `init`, plus its name, pronouns and time zone. You may add settings to it by hand (`CF_ACCOUNT_ID` and `CF_API_TOKEN` for Workers AI, `MIND_TIMEZONE`, and the others in `config/local.env.example`). The folder, the host (`127.0.0.1`), the two ports and the database administrator's login are worked out each time Teiresias starts, and win over the file.

## What the terminal shows

Everything is plain ASCII, so it reads the same in Windows PowerShell 5.1, over SSH, in a log and to a screen reader, and no `ok` line is wider than 80 columns: a path or an address that would not fit goes on a line of its own under it, indented. The installers print the wordmark and its star field, then the steps as `ok` lines with how long each took, right-aligned:

```text
       .         . *     . .     *
    .. .                                                     . .
            ______     _                _                        .
           /_  __/__  (_)_______  _____(_)___ ______             .
            / / / _ \/ / ___/ _ \/ ___/ / __ `/ ___/            .
           / / /  __/ / /  /  __(__  ) / /_/ (__  )      .
.    *.   /_/  \___/_/_/   \___/____/_/\__,_/____/          .  .

                      a home for an AI mind's memory
             .           .             .               .   .    *

  Downloading
     https://example.org/releases/teiresias-0.2.0-linux-x64.tar.gz
  ok Downloaded teiresias-0.2.0-linux-x64.tar.gz                        2.1s
  ok The archive matches the sha256 from the --sha256 you gave          <0.1s
  ok Unpacked it and checked every file                                 0.4s
  ok Put it in place                                                    0.1s
     /home/ada/.local/lib/teiresias
  ok Linked it on your PATH
     /home/ada/.local/bin/teiresias

Teiresias 0.2.0 is installed at /home/ada/.local/lib/teiresias.
The command is /home/ada/.local/bin/teiresias.

Next:  teiresias init    to set up, then    teiresias start    to run it.
```

`teiresias init` shows one line per step as it works (on a terminal, a single line that rewrites itself with a small ASCII spinner, which becomes the `ok` line with its time), then the wordmark with the two dots over its i's, a card with the address and the setup code, and what to run next:

```text
  Setting up was started here before; carrying on from where it stopped.
  ok Made the house                                                     <0.1s
     /home/ada/.local/share/teiresias
  ok Wrote its settings, with new keys for what needs one (private)
     /home/ada/.local/share/teiresias/config/teiresias.env
  ok Made the database                                                  3.5s
  ok Made the first mind's database and laid out the house (41 steps)   2.7s

            ______     _                _
           /_  __/__  (_)_______  _____(_)___ ______
            / / / _ \/ / ___/ _ \/ ___/ / __ `/ ___/
           / / /  __/ / /  /  __(__  ) / /_/ (__  )
          /_/  \___/_/_/   \___/____/_/\__,_/____/

  +--------------------------------------------------------------+
  | The house is ready.                                          |
  |                                                              |
  | Open   http://127.0.0.1:8797/                                |
  | Code   K7QM-2XVA-9BDT                                        |
  |                                                              |
  | The dashboard asks for this code once, so only someone at    |
  | this computer can set the house password.                    |
  +--------------------------------------------------------------+

  teiresias start             run it now
  teiresias service install   start it whenever this computer starts
```

(The first line appears only when a half-finished set-up is carried on. A name added with `--allowed-host` gets an `Also` row on the card.)

**Colour and motion are only for a person looking at a terminal.** Colour (the code and the dots over the i's in amber, the address in blue, keys and times dim) is used only when output goes to a terminal and neither `NO_COLOR` nor `CI` is set (and `TERM` is not `dumb`). Motion needs a terminal that is not `dumb`. In `install.sh` it is the banner's stars twinkling and a sheen passing over the letters for a second and a bit (never longer than about a second and a half), and because it moves the cursor it is also off whenever colour is, and when `awk` is not there the banner is skipped; `install.ps1` holds still. In `teiresias init` it is the one working line, rewritten with a carriage return only (an ASCII spinner), so it works in every terminal that has motion. When output goes to a file or a pipe (or `NO_COLOR` or `CI` is set) the same text is printed all at once with no escape sequence in it, and nothing waits. A script can find the code with `grep -oE '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}'`; it is always on a row that starts with `Code`.

## The commands

Exit codes: `0` done, `1` something went wrong, `2` the command was not understood, `3` (`status` only) not running. Every message is plain language; nothing secret is ever printed, and no command takes a secret as an option.

### `teiresias init --name <name> [--slug <SHORT NAME>] [--timezone <zone>] [--allowed-host <name>] [--home <folder>]`

Sets the computer up. In order: the folders; `install.json` with a free port each for Postgres (from 54400) and the server (8797, else the next free); `teiresias.env` with new secrets; the cluster; the first mind's login and database (pgvector, closed to other logins, every migration applied, its starting settings with every outward flow off). Then Postgres is stopped.

- The cluster is made with `initdb -E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8`, so text sorts the same on every OS; `scram-sha-256` passwords; `listen_addresses = '127.0.0.1'`; no unix socket.
- It can be run again. A home that is set up is left exactly as it is (`already set up`, exit 0). A home that stopped half-way (a power cut, Ctrl-C) carries on from where it stopped: the settings file is written before anything is made in Postgres, so the password of a half-made login is on file. A folder that holds something else is refused before anything is put in it.
- `--name` is what the first mind is called; it is needed. It is the name in the mind's dream-work prompts and on its card, and the mind's **short name** is made from it: its letters and digits, accents taken off, upper case (`Wren` makes `WREN`, `Zoë Lin-2` makes `ZOELIN2`). The short name is the house's `BASE_MIND_SLUG`, written to `teiresias.env` (and copied to `baseSlug` in `install.json`); it is in the mind's address (`/minds/wren`), its database (`mind_wren`, login `mind_wren_app`) and the names of its settings (`MIND_WREN_DATABASE`, `_USER`, `_PASSWORD`), and **it cannot be changed afterwards**. The guide lets the person change the mind's *name*, with the pronouns, zone and colour, until the mind has first landed; that never changes the short name.
- `--pronouns <words>` gives the first mind's pronouns (`she/her`, `he/him`, `they/them`, or your own words, one line of up to 40 characters). Without it, on a terminal, `init` asks, with the default (`they`) shown, and Enter takes it. With no terminal to ask in, the default is kept and `init` says so on lines of their own, with how to change it: the dashboard's setup guide asks in its first-mind step until the mind has first landed; after that, change `MIND_PRONOUNS` in `teiresias.env` and restart. A home that is set up already keeps what it has.
- `--slug <SHORT NAME>` gives the short name yourself, for a name that does not make a usable one. It is 2 to 24 letters and digits, a letter first. `init` refuses, in a plain sentence and before it writes anything, when there is no `--name`; when the name makes no usable short name (no letters, one letter, a digit first, more than 24); and when the short name is one the server keeps for its own addresses (`ADMIN`, `API`, `AUDIT`, `DEFAULT`, `HEALTH`, `HOUSE`, `IMG`, `JOBS`, `LEFTOVERS`, `MCP`, `MIND`, `MINDS`, `NEW`, `PRIDE`, `SESSION`, `SETUP`). So `--name Mind` is refused, and `--name Mind --slug WREN` is not. Nothing is guessed: the old default name `Mind` is no longer a default, because its short name would have been one of those words.
- A home that stopped half-way is carried on with the short name it already has: the settings file says it once written, and `install.json` before that unless this run names the mind again. `init` run on a home that is set up changes nothing.
- At the end it prints the wordmark and a card with the dashboard's address and a **setup code**, three groups of four (`K7QM-2XVA-9BDT`), and the two commands to run next. A home that is set up already says so and, while it has a code and no password, shows the same code again (`Setup`, `Code` and `Open` rows, as `status` does); a home with a password has no code to show. See [The setup code](#the-setup-code).
- `--allowed-host <name>` (repeatable) adds a name the dashboard answers to, for a computer reached over a tailnet or a LAN; see `hosts`. On a home that is already set up it adds the name and changes nothing else.

### `teiresias start`

Runs Teiresias in the foreground until it is stopped. It takes the home's lock (a second `start` on the same home is refused and says which process has it; see "The lock" below), starts the Postgres it owns (with a cache of an eighth of the machine's memory and a sixteenth for building indexes, each between Postgres's own default and 1 GB, unless you set them yourself in `postgresql.conf` or with `ALTER SYSTEM`: `src/install/pg-memory.ts`), brings every mind's schema up to date **before** it listens (a mind in the settings that cannot be migrated stops the start; a mind added from the dashboard that cannot is left out and said), then serves the API, the dashboard and the connector doors on `127.0.0.1` and prints the address.

One process does everything: the server and the half-hourly tick. The tick runs on the half hour (UTC-aligned, so `:00` and `:30` in every time zone with a whole or half hour offset), one tick per mind, at most 4 minds at once (the rest wait their turn in the same round), never two for the same mind at once, and a round in which every mind got through writes `heartbeat`. If the heartbeat is older than a round at start (the computer was off), the first round is 30 seconds after start, not at the next half hour. `/health` carries the scheduler's state (`starting`, `ok`, `late` if nothing has got through for an hour, `failing`), when the last clean round was and when the next one is. It names no mind and shows no error text, because `/health` is public.

It stops on Ctrl-C, on `SIGTERM`, on the terminal or console window closing (`SIGHUP`, on Windows too), on Ctrl-Break (Windows), on `teiresias stop`, or if Postgres dies under it. Then, in order: the tick stops (a tick in flight gets up to 30 s), the server drains, the database connections close, Postgres is stopped with a fast shutdown, the lock is let go. A second Ctrl-C while that happens is told so and ignored.

A tick that hangs does not freeze the rest. Each mind's tick has 20 minutes; after that it is cancelled (its signal is aborted, and the daemon's own cancellation, the one that fences a tick that has lost its lock, stops its next statement and drops its session), that mind is marked failed for the round (so no heartbeat, and `/health` says `failing`), and the round finishes without it. A cancelled tick stops at its next database statement, but a model call it is in the middle of runs on to its own deadline; the tick is not reported as over, and the mind's mutex and its database lock are not let go of, until that work has finished or two minutes after the cancel have passed (said in the log if it had not), so a new tick for the mind is not started on top of it. The next round is armed when a round begins, not when it ends. `/health` says `"service": "teiresias"`.

If the Mind is killed outright (Task Manager's End task, `kill -9`, a crash), what becomes of its Postgres depends on the system. **On Windows** it goes down with the Mind (Node keeps its children in a job that ends with it), abruptly, so the next start recovers it from its log, as after a power cut; nothing is left to clean up but a pid file whose process is gone. **Elsewhere** Postgres is left running. In that case the next `start` (or `stop`) finds it by `postmaster.pid` and **checks that it really is ours before touching it**: the process must be there, be called `postgres`, and answer to our password on the port the file names (`tasklist` on Windows, `ps` elsewhere). Then it is stopped cleanly and the start goes on. A `postmaster.pid` whose process is gone, or whose number now belongs to another program, is removed and nothing is stopped; one that is called postgres but does not answer is given ten seconds and then refused with a plain message, not guessed at. The leftover is dealt with before a port is chosen, so the port it held counts as free; and if a port that was free when chosen is taken by the time Postgres or the server listens on it, one more is tried.

### The lock

`instance.lock` says whose it is, which program it is (its file name, `node` for instance) and when its holder last said it was still there. It is made by writing the whole file to a temporary name and linking it to the lock's name, so it is never seen half written and two takers cannot both get it. A file system that cannot make links (FAT, exFAT, some network shares) is refused in plain words: a home on such a drive cannot be locked safely.

A holder refreshes the lock every ten seconds. What a newcomer makes of a lock: the holder's process is gone, so it is a **leftover**; it was refreshed within the last minute, so it is **live**; it is alive but has not been refreshed for a minute, which is either a Mind that was suspended (the computer slept) or a crashed one whose process number now belongs to another program. It is a leftover only if the process is now a different program from the one the lock recorded; otherwise it is **doubtful** and treated as live: the newcomer is refused, in words that say so, and `stop` can still ask it to stop. **The limit:** a different program with the same file name (another `node`) that was given a crashed Mind's number cannot be told from a Mind that slept; the message says to delete `instance.lock` if nothing is running. A leftover is cleared under a short-lived guard file (`instance.lock.guard`, itself a leftover after ten seconds) and the lock is read again inside it, so two newcomers cannot both clear it and a lock that has just been taken is never thrown away; `stop` clears a leftover the same way and never removes a live or doubtful one.

If a running Mind finds, at one of its refreshes, that the lock is another process's (it slept, and another took over), it says so and stops cleanly, Postgres first, rather than go on serving without the lock. If the file has merely gone and the name is free, it puts it back. Every command that starts a Postgres of its own (`init`, `backup`, `restore`, `doctor`) holds the lock and stops that Postgres if it is interrupted (Ctrl-C, the console closing, a polite kill), so none is left running.

### `teiresias stop`

Asks a running Teiresias to stop by writing `stop.request` in the home and waits (up to 90 s) for the lock to go. This works the same on every OS; a signal would not (on Windows, stopping by process id is a kill). The running Teiresias takes the request file away as soon as it has heard it; if it is still there after ten seconds nothing is listening, and `stop` says the lock looks stale (its process may no longer be Teiresias) and what file to delete, rather than waiting. If nothing is running it says so and exits 0, after putting away a stale lock and any Postgres a crashed run left up.

### `teiresias status`

Whether it is running, its process id, address, whether the database answers and the tick's state, as aligned rows. Exit 3 when not running. While the house has no password it also shows the [setup code](#the-setup-code) (running or not: it reads the home's files), and once the password is set it says when the code was used.

```text
  Teiresias 0.2.0  running (process 4242)

  Setup     waiting for a password
  Code      K7QM-2XVA-9BDT
  Open      http://127.0.0.1:8797/
            and type the code there, once, with the password
  Also      mind.example.ts.net (other names the dashboard answers to)

  Listens   127.0.0.1:8797 (this computer only)
  Allowed   mind.example.ts.net
  Database  127.0.0.1:54400, answering
  Check     half-hourly: ok, last fully done at 2026-11-01T11:00:00Z
  Home      /home/ada/.local/share/teiresias
```

Once the password is set the `Setup` row says `done; the setup code was used on 2026-11-01 and is gone` and the `Code` and `Open` rows are not there; a house that never had a code says nothing about one.

### `teiresias setup-code [--new]`

Shows the setup code, with the address to type it at (`Code`, `Open` rows, as in `status`). `--new` makes a new one, and the earlier code stops working (`ok Made a new code. Any earlier one no longer works.` comes first). It refuses once the house password is set (there is then nothing to claim), and it exits 1 if there is no code to show. This is also how a home made before the code existed gets one: its dashboard says so and names this command.

It looks in the folder the server looks in. With `--home` (or `TEIRESIAS_HOME`) that is the installed home, and only an installed home. Otherwise, if `LOCAL_MIND_DATA_DIR` is set it is that folder (what a server started with `npm run local:start` reads, so a house that was not made by `init` can have a code too; the output then has a `House` row naming the folder and says "the dashboard of the server that uses this folder" in place of an address, which it cannot know), else the installed home at its usual place, else `/var/lib/teiresias` if that exists. A folder that is not there is said and not made.

### `teiresias doctor`

One row per check: the verdict (`ok`, `warn` or `FAIL`), the thing checked, then what was found and, on the last two, what to do. Exit 1 if any check fails.

```text
  ok    Home         set up in /home/ada/.local/share/teiresias.
  ok    Postgres     18.7 is present (/home/ada/.local/lib/teiresias/postgres/bin).
  warn  Dashboard    the files were not found, so only the API would be served.
                     Reinstall Teiresias, or in a checkout run "npm run build".

  Nothing is broken, but there is something to know about above.
```
 It can run while Teiresias runs (it uses the running database) or not (it starts Postgres for the length of the check).

| Check | Fails when | Warns when |
|---|---|---|
| Home | not set up, half set up, or a foreign folder | |
| Postgres | the bundle is not found or its programs are missing | |
| pgvector | no `vector.control` beside the bundle | |
| Permissions | (POSIX) the settings file, the database password or the data folder is readable by others | (Windows) the home is outside your profile |
| Ports | | the recorded port is in use by something else (a free one is picked at start) |
| Dashboard | | `dashboard/dist/index.html` is not found (only the API is served) |
| Skill | | a folder the house installed the skill in is behind the program's copy, is gone, or has lost the file that says Teiresias put it there. No install at all is `ok` (it says how to make one), and files you changed there are only named |
| Disk | under 500 MB free where the data is | under 2 GB |
| Time zone | `MIND_TIMEZONE` is not a zone name | it differs from the computer's |
| Schema, per mind | cannot log in, or the database has a migration this version does not know (the program is older than the data) | steps still to apply (they apply at start) |

### `teiresias backup [--to <folder>] [--keep <N>]`

For every mind (the one in the settings and any added from the dashboard): `pg_dump -Fc`, read back with `pg_restore --list` so a dump that cannot be read is not kept; and copies of the house's files and `teiresias.env`. Into `<to>/teiresias-<UTC time>/`:

```text
manifest.json    format, time, Postgres and pgvector versions, newest migration, every file with its size and SHA-256
SHA256SUMS       the same sums, for `sha256sum -c`
db/<database>.dump
data/            house.json, minds.json, audit.log, images/
config/teiresias.env
```

Each mind is named by what it is called (`label`, beside its short name) in the manifest. The house's files and settings are copied **first**, and the minds dumped are exactly the ones that copy of the registry lists, so a mind added or removed while the backup runs cannot leave it half one thing and half another (a mind removed in between is said, and the backup is not kept). It can be taken while Teiresias runs. The folder is private (0700, files 0600) and **holds your keys and every memory**: keep it where only you can read it, and off the computer as well as on it. A backup is a copy; keep at least one somewhere else.

`--keep <N>` then keeps the N newest backups that `teiresias backup` made in that folder (folders named `teiresias-<UTC time>` whose manifest reads, the one just made among them) and removes the older ones, after the new one is made and read back. An update's `before-<version>` backups, a deleted mind's dump, and anything else in the folder are never touched. Without `--keep` nothing is removed: backups pile up until you clear them, so a scheduled backup should carry it.

### `teiresias restore <backup folder> [--force] [--yes] [--base-slug <SHORT NAME>]`

`--base-slug` is for a backup whose settings name no first mind (no `BASE_MIND_SLUG` line, which a backup made before the line existed can lack). Without it such a backup is refused. With it, the short name is checked like any other (letters and digits, a letter first, 2 to 24, not a word the server keeps), and the line is written into the **restored** settings after the backup has verified; the backup's own files are never changed (editing them would fail their checksums). A backup that already names a first mind ignores an equal `--base-slug` and is refused if it differs.

Before anything is touched it says what it trusts: a restore runs the backup's database dumps with full rights over the database, and the checksums only catch damage, not a deliberate change (whoever can edit a dump can edit its checksum too). So restore only a backup that you or this house made and that nobody else could have changed. On a terminal it then asks `[y/N]` (anything but yes stops, nothing changed). `--yes` skips the question but still prints the warning; with no terminal to ask in and no `--yes`, it refuses (exit 1, nothing changed). A script or a restore drill passes `--yes`.

Then it checks the manifest and every file's SHA-256 first; a backup that was changed, or is missing a file, restores nothing. Then it needs a home that is new or stopped:

- a running Teiresias is always refused;
- a home that already holds something is refused unless `--force`, and then it is **moved aside**, not deleted: the whole folder is renamed `<home>.before-restore-<time>`, so you still have it;
- `--force` applies only to a home that is set up, or was started and not finished. A folder that holds something else is refused (nothing is moved), and so is the person's own home folder, any folder that holds it, and the top of a drive (a folder is judged by its real path: a short Windows name such as `C:\Users\NAME~1`, a link or a junction to the profile is the profile). A database an earlier run left up in the old home is stopped first (once shown to be ours), or nothing is moved;
- a backup taken with a newer Postgres than the installed one is refused (`pg_restore` cannot go to an older Postgres);
- only what the manifest lists is written, and only in the places a backup holds (a dump under `db/`, `config/teiresias.env`, and `house.json`, `minds.json`, `audit.log` and `images/` under `data/`); a file in the backup that the manifest does not list stops the restore; each file is hashed again as it is copied and each dump just before it is read;
- the files are put back; a new cluster is made (new administrator password); each mind's login is made again with the password the restored files hold, its empty database is restored from the dump as the administrator (so objects keep their owners), closed to other logins, and migrated forward if this program is newer than the backup.

If a restore fails after `--force` moved the old home aside, the old home is put back exactly where it was, the half-made one is left beside it as `<home>.failed-restore-<time>` (delete it when you like), and the message says so; if the old home cannot be put back, the message says where it is and that it is untouched. A restore into a folder that was empty and fails leaves what it made, marked as not finished, and says to delete that folder or restore into another one.

### `teiresias service install | uninstall | status | restart`

Starts Teiresias by itself, with no window, and starts it again if it stops with an error. A stop on purpose (`teiresias stop`, `systemctl stop`) stays stopped. It uses the installed program and the Node that came with it by absolute path, so it needs an installed Teiresias (from the archive), not a source checkout. `init` must have been run. It is refused while Teiresias is already running (stop it first; the service starts it for you). Your memories are never touched by any of these.

| | Options |
|---|---|
| `--dry-run` | print exactly what would be written and run, and do none of it |
| `--user` / `--system` | Linux: for you (default) or for the whole computer. `--system` needs sudo |
| `--run-as <user>` | `--system`: the user the service runs as (default: the one who ran `sudo`; never root, because Postgres refuses to run as root) |
| `--home <folder>` | the service uses this home (the same as for any command) |

| System | What `install` does |
|---|---|
| Linux, `--user` | writes `~/.config/systemd/user/teiresias.service`; `systemctl --user daemon-reload`, `enable`, `start`. It runs while you are logged in. On a server nobody logs in to, also run `sudo loginctl enable-linger $USER`, so it starts at boot and survives logout. |
| Linux, `--system` | writes `/etc/systemd/system/teiresias.service` (with `User=` set), `daemon-reload`, `enable`, `start`. Run it as `sudo "$(command -v teiresias)" service install --system`. |
| macOS | writes `~/Library/LaunchAgents/org.teiresias.server.plist` and loads it with `launchctl bootstrap gui/<uid>`. It starts at login and restarts after an error (`KeepAlive` on a non-zero exit only). Output goes to `~/Library/Logs/Teiresias/teiresias.log`. |
| Windows | registers a Task Scheduler task `Teiresias` for you (no administrator needed): at logon, run through `conhost.exe --headless` so that no console window opens, running `teiresias service run`. That is a small supervisor that starts `teiresias start` and starts it again after an error, waiting 10 s, 20 s, up to 5 minutes between tries (conhost does not pass its program's exit code to Task Scheduler, so Task Scheduler alone could not tell a crash from a clean stop; the task's own restart setting covers the supervisor itself). Its output goes to `service.log` in the data folder. Needs Windows 10 version 2004 or later. |

`status` says whether the service is registered, what state the system reports and whether Teiresias is running (exit 0 registered, 3 not). `restart` restarts Teiresias: systemd and launchd restart it; on Windows the task is set not to start a second copy of itself, so starting it does nothing while its supervisor is alive. A live supervisor (whether it is running Teiresias or waiting after an error) is therefore told through `service.control` to stop Teiresias and start it again, and the command says it has been told, or that the supervisor did not answer; with no supervisor the task is started and the command waits to see one appear before it says so. A Teiresias that was started by hand (`teiresias start`) is not the service's to restart and is refused. `install` over a task whose supervisor is alive but waiting ends that supervisor first, and is refused while Teiresias itself is running. `uninstall` stops it starting and removes the file or task; on every system it also stops a running Teiresias (systemd and launchd do it, on Windows the supervisor is told to end), because it would otherwise start it again, and it waits for that.

The Windows task is registered with `schtasks /Create /XML` and nothing else; `service uninstall` is `schtasks /Delete`. The `--dry-run` output shows the whole task definition.

### `teiresias update [--yes] [--feed <address or folder>]`

Takes the waiting version. It shows what is coming and asks `Back up and update to <version>? [y/N]`; with no terminal to ask in it needs `--yes`, and otherwise changes nothing and ends 1. Then it downloads and checks the archive, pauses the house, backs up every mind (into `backups/before-<version>`), swaps the program, changes each mind's database, starts the house the way it was running and asks each mind to answer. If anything from the pause on fails, it puts the old version back by itself and restores the databases from that backup. The program it replaced is kept beside the install as `<install>.previous-<old version>` until the next update that takes. It refuses (and changes nothing) for a source checkout, for a house running in a terminal, and for a Linux system service.

| | |
|---|---|
| `--yes` | go ahead without asking |
| `--check` | only look; see below |
| `--log` | print the log of the last update (it holds no memories) |
| `--recover` | finish putting things right after an update whose updater died part-way |
| `--feed <address or folder>` | look at this list of releases instead of the usual one |

It ends 0 updated (or nothing waiting), 1 refused or failed before anything changed, 3 it did not take and the old version was put back (or could not be, said louder), 5 the updater went away part-way (run `update --recover`), 6 `--recover` found nothing half-done. The whole path, what it refuses and why, and going back by hand are in `docs/updates.md`, "Taking an update".

### `teiresias update --check` and `teiresias compat [version]`

The two halves of updating that only look; both change nothing. `update --check` looks for a newer release now and ends 0 (up to date), 10 (one is waiting) or 1 (it could not look); `compat` says what a newer version changes in what upstream keeps stable, for a fork or a house layer, and ends 0 or 4. How they work, what a look sends, how the list is signed and the exit codes are in `docs/updates.md`.

### `teiresias embedder [status]` and `teiresias embedder move --mind <SHORT NAME> --to <embedder> [--apply]`

`embedder` (or `embedder status`) says, for each mind, which embedder its settings name (or that nothing is set, so it is on the default, `workers-gemma-2`, EmbeddingGemma 2) and how many vectors it holds of each model: counts only, never a memory's words. `embedder move` moves one mind to another embedder, for example from `workers` (the EmbeddingGemma 300m model Cloudflare retires on 20 Nov 2026) to `workers-gemma-2`. Without `--apply` it is a dry run: it counts what would be re-embedded and changes nothing. With `--apply` it asks the new embedder one fixed sentence first (a house whose Workers AI does not answer is left as it was), then sets the mind's embedding provider and re-embeds every vector that is not of the new model, with the same logic as `scripts/maintenance/reembed-mind.ts`. It prints how many are done as it goes; if it is stopped, run the same command again and it carries on. It refuses an embedder Teiresias does not have, a mind the house does not have, and a mind whose `external_embedding` switch is off (moving would send its words to Cloudflare, which it has not allowed). Like `backup`, it uses the database of a running Mind, or starts the home's own for the duration. No mind is ever moved by anything but this command or its script, run by a person: see [embedders.md](embedders.md), "Switching".

### `teiresias skill install | status | update | pack`

The skill (`skills/teiresias`: `SKILL.md`, its references and the cue hook) comes in every release archive, under the archive's `SHA256SUMS`, and `teiresias skill` puts it where a mind reads it and keeps it current. Nothing here reaches the network, and none of it needs the database.

| | |
|---|---|
| `skill install [--to <skills folder>] [--force]` | copies the program's skill into `<skills folder>/teiresias`. The default skills folder is Claude Code's user folder, `~/.claude/skills` (the OS home); `--to` takes another, such as a project's `.claude/skills`. It writes `.teiresias-skill.json` beside the skill (the program's version, and a sha256 for each file as written) and records the folder in the home (`skill-installs.json`; a computer that is not set up yet has no home to record in, and it says so). A folder that has files in it and no such marker is refused unless `--force`; even then nothing in it that is not a skill file is touched. Installing again over a folder it made is an update of that folder |
| `skill status` | each recorded folder: its version, whether it matches the program's copy, the files that differ because the program has moved on, the files that differ because they were changed there (named), and any new version waiting beside a kept file |
| `skill update [--force]` | refreshes every recorded folder from the program's copy. A file whose hash is the marker's is nobody's but the program's, and is replaced. A file that differs from the marker was changed by hand: it is **kept**, the program's new one is written beside it as `<file>.teiresias-new`, and it says so; `--force` writes the program's over it. A file the program no longer has goes if nobody changed it, and stays if they did. A recorded folder that is gone is forgotten (and said) |
| `skill pack --out <file.zip> [--force]` | a zip of the skill, with a `teiresias` folder in it, for an app that takes a skill as an upload (Claude Desktop, claude.ai). Such an app keeps its own copy: after an update, pack again and upload again. It refuses a name that does not end in `.zip`, and a file that is there unless `--force` |

Exit `0` done, `1` it could not be done (no copy of the skill in the program, a folder that is not its own, an install that could not be refreshed), `2` the command was not understood. `~/.claude/skills/<name>/SKILL.md` is where Claude Code reads a user's skills from; this is Claude Code's own convention, not something this repository sets, so check it against Claude Code's current documentation if your version differs, and use `--to` for any other place.

An update refreshes the recorded folders itself: `teiresias update` does it after the version is in and says what it did under the summary, and an update taken from the dashboard does it too (its words go to the updater's output file). A refresh that fails is said and never fails or undoes the update; `teiresias skill update` tries again.

### `teiresias hosts list | add <name> | remove <name>`

The dashboard answers to this computer (`localhost`, `127.0.0.1`) and nothing else, so that a web page cannot trick your browser into talking to it under a name of its own (DNS rebinding). When you reach it from another computer, through a Tailscale name or a LAN name, the name has to be added: `teiresias hosts add mind.tailnet-name.ts.net`. The names are kept in `teiresias.env` as `LOCAL_MIND_ALLOWED_HOSTS` (only that line is changed), and `teiresias init --allowed-host <name>` (repeatable) adds them at set-up. A name is a host name or an IPv4 address, with a `:port` if the proxy is not on a standard port; not a URL. They count from the next start. See [headless.md](headless.md) for the whole recipe.

Adding a name also makes Teiresias believe the `X-Forwarded-Proto` and `X-Forwarded-For` headers of a proxy running on this same computer (so the session cookie is `Secure` behind `tailscale serve`'s HTTPS, and sign-in tries are counted per real client). Headers on a connection from anywhere else are never believed.

## The setup code

Only the person at the terminal may claim a house and choose its password. That matters most for a server nobody sits at, reached over a tailnet ([headless.md](headless.md)): before the password is set, whoever reached the address first could otherwise set it. So `init` makes a one-time code and prints it; the dashboard asks for it together with the password, and the server refuses the password without it.

- **The code.** Twelve characters from an alphabet of 32 that leaves out `0`, `1`, `I` and `O`, shown as three groups of four. That is 60 bits, drawn from the operating system's random source. Typing it is forgiving about case, spaces and dashes.
- **Where it is.** `setup-code.json` in the home, written whole through a temp file and a rename. On Linux and macOS it is mode 0600 (readable by you only). On Windows there are no modes: it relies on the home's own access list, which for the default home (`%LOCALAPPDATA%\Teiresias`, inside your profile) is your account, SYSTEM and administrators, the same protection `house.json`, `minds.json` and the settings file have. `doctor` already warns on Windows when the home is outside your profile. It is not copied into a backup: a restored home with no password gets a new code with `teiresias setup-code --new`.
- **What the server does with it.** It reads the file only to check a try, compares in constant time, keeps no copy in memory, and never puts the code in a response, a log line or `/health`. `GET /api/setup/status` says whether a code is needed (`codeNeeded`) and whether one has been made (`codeIssued`), never the code.
- **Tries are limited.** A wrong code is a 403, and tries are counted per client by the same limiter as sign-in (5 a minute; the client is the socket's address, or, behind `tailscale serve`, the right-most `X-Forwarded-For` entry from a proxy on this computer). A right code gives the tries back, so a short password costs nothing.
- **It is used up.** When the password is set the code leaves the file, and the file keeps only when it was used. A second claim is told the password is already set.
- **A house with no code.** One made before the code existed, with no password: the dashboard says so, and `teiresias setup-code --new` (run by the person at that computer) makes one. A house that already has a password is not affected. A damaged `setup-code.json` means "no usable code", never "no code needed". A temp file a write that died left behind (it would hold a code) is swept when the server starts and by `setup-code` and `init`; the file is made new and private (0600) in one step, never made private afterwards.

## The first-run guide

After the password the dashboard goes on (`/setup`, seven steps): welcome, password, **database** (read-only checks: Postgres answers, pgvector is on, the layout is current, the house's files read; each failure says what to run), **Cloudflare** (optional: an account ID and a token, a Test button that makes one real, cheap call, and a skip; the token is saved in the settings file and never shown again, and the running server uses it from the next call, so no restart), **your first mind** (the mind `init` made is given its name, who it is with, pronouns, time zone and colour; this cannot be done from outside once the mind has landed), **what it may send** (its four outward switches, all off to begin with; the mind is told at its next landing) and **connect your AI** (a connector for the app you pick, its secret shown once, with the ready snippet; the first mind has connectors like any other, kept beside the keys in the settings file, which keep working).

**How it looks.** The house speaks in the serif, a sentence at a time, and the secondary clause is grey; what you answer are blanks inside the sentences (an underlined input, each with a real label for a screen reader) and words you click (the pronouns are buttons that say whether they are the one chosen). Detail sits under the sentences as flat rows, a key in mono capitals and then the value, never cards. Lines rise in one after another (off with `prefers-reduced-motion`, along with the waiting border's sweep). The counter at the top right says how far along it is (`4 of 7`). The sentences are about 40px (about 30px on a phone, where the rows stack), and follow the mind's pronouns ("She'll be with ..., and her days follow ...").

Work the house does shows as one quiet line that rewrites itself (what it is doing now, in a status region, with a dot in the mind's colour), then the steps with how long each took; the raw log is behind "Show what it is doing". In the first-run guide the first mind already exists, so there is no "making a place" screen: saving the details and each switch is the quiet line, under the buttons, while the call runs. **Add a mind** does make a place, and follows its job the same way. Connect has a tab for each app and a note for each; once a connector is made the page waits under a border tinted with the mind's colour, and when the first call comes it says "*Name* is here." with a glow in that colour (it also says so when the page is opened after the first call).

It resumes from the server's state, not from the browser: reload, close the tab or open it on another device and it opens on the right step. `/setup` is public only before the password; afterwards it is for a signed-in house whose guide is not finished, and `/` takes that house to it. "Leave the rest for later" (and "Finish") ends the guide; Home is Home from then on, and a mind can still be connected from its Settings. A house whose password was set before there was a guide has none. **Add a mind** (`/minds/new`) is the same details form, then the database being made as steps you can follow (with a plain failure and a clean-up of what was left), then the switches and the connector steps.

## Secrets

Generated with the OS's random source at `init`, 192 bits each, letters and digits only (the setup code is the exception: 60 bits, made to be typed, good for one use and a few tries a minute). They live in `teiresias.env`, `pg/superuser.pw` and `minds.json` (the logins of minds added from the dashboard), all mode 0600 where the OS has modes. They are never on a command line, never printed, never logged. The database administrator's password reaches the programs it is given to through a file, never an argument: `initdb --pwfile`, and for `pg_dump` and `pg_restore` a private temporary password file (`PGPASSFILE`, mode 0600, in the temp folder, deleted when the program is done). Postgres's own server process is given no password at all.

## Your own Postgres (advanced)

Set `TEIRESIAS_PG_USER` and `TEIRESIAS_PG_PASSWORD` (and `TEIRESIAS_PG_HOST`, `TEIRESIAS_PG_PORT` if it is not `127.0.0.1:5432`) in the environment and run `teiresias init --external-postgres`. The login must be able to create roles and databases and the `vector` extension. The values are written to `teiresias.env` (`TEIRESIAS_POSTGRES=external` and the `LOCAL_POSTGRES_*` settings) and Teiresias then starts no Postgres of its own. `pg_dump` and `pg_restore` are taken from the bundle if there is one, else from the `PATH`. Backups, restores and `doctor` work the same way.

## Where the first mind's short name still is

Every sentence a person reads calls a mind by its name (the first mind's `MIND_NAME`, or "the first mind" while it still has the default name; another mind by its own name). The short name, the house's `BASE_MIND_SLUG` (the first mind's name makes it at `init`), is kept for machines and is on disk in these places:

- the database `mind_<slug>` and its login `mind_<slug>_app` (so also `db/mind_<slug>.dump` in a backup, and the names in a dump);
- the settings key `BASE_MIND_SLUG` and the keys `MIND_<SLUG>_DATABASE`, `_USER`, `_PASSWORD` in `teiresias.env`. `teiresias.env` is the source of truth: it is what the server reads, and what a house with no `install.json` (a server run with `npm run local:start`, the demo) has. `baseSlug` in `install.json` is a copy of it, kept to match and read by nothing that decides. There is no default: when the line is absent, or present but blank, the server refuses to start with a plain sentence that says what to do (and `init` and `restore` refuse the same way). A house made by `init` always has the line; for a server started another way, add `BASE_MIND_SLUG=<the first mind's short name>` to its settings. Nothing stands in for a missing slug, because a guessed one would pair the first mind's unprefixed keys with another mind's database. `MIND_API_KEY` and `MCP_CONNECTOR_SECRET` stay the first mind's unprefixed keys, whatever it is called;
- `baseSlug` in `install.json`, and in a backup's `manifest.json` (with `slug` on each mind there). A restore into a new home takes the first mind from the backup; a backup whose first mind is not that of the home it would replace is refused (even with `--force`), because it is another house's. The manifest's `baseSlug` and the backup's own settings file must agree. A backup made before `baseSlug` was in the manifest is read from its settings file, and a backup whose settings file names no `BASE_MIND_SLUG` is refused, with a sentence that says to add the line;
- the images folder `images/<slug>/` (lower case), and the slug in the shared daemon code's own log lines (`subconscious tick skipped for …`).

## Not here yet

- A published release: the workflow makes a draft GitHub release for a `v<version>` tag and a person publishes it. The address a house looks at (`RELEASES_FEED_URL`) and the trusted key are set in the source from 0.2.0 (`docs/updates.md`, "What is the owner's to do"), but until the first release is published a look there finds nothing.
- The package-manager switch.
- Moving a cluster across a Postgres major version (`start` refuses a bundle whose major version differs from the cluster's, and says so).
- Connector addresses are not printed by `init`: the last step of the first-run guide makes the first mind's connector and shows its secret once. (The older keys in `teiresias.env` are still there, and nothing prints them.)
