# The installed app: the `teiresias` command, the home and the service

This page is for `src/install/`, `src/cli/`, `src/service/`, `src/local/` and `scripts/install/`: the code that turns a downloaded archive into a house on one computer, and runs it. It is the code under `references/setup-guide.md` (which says how to help your person install) and `docs/install.md` (every command, option and file, for a person). Read those for what the commands do for a person; read this for where the code is and the rules it keeps.

## The command

`teiresias <command>` is `src/cli/bin.ts` calling `main` in `src/cli/index.ts`. Each command is a thin reading of the arguments around work in `src/install/`; everything it says comes from `src/voice/cli.ts` (the usage text is `USAGE` there). Output goes to an `io` it is given and the result is an exit code, so a test runs a whole command with fakes. The commands (`COMMANDS` in `src/cli/args.ts`): `init`, `start`, `stop`, `status`, `doctor`, `backup`, `restore`, `service`, `hosts`, `setup-code`, `update`, `compat`, `embedder`, `skill`. Exit codes: 0 done, 1 something went wrong, 2 not understood, 3 `status`: not running; `update` has its own (`references/updates-and-backups.md`).

From a checkout, `npm run teiresias -- <command>` runs the same program with `tsx`; `npm run build:server` bundles `dist/cli.mjs`, which runs on plain `node` (the archive carries its own Node and its own Postgres 18 with pgvector, so a person installs nothing else). `src/cli/app-root.ts` finds the program's folder by walking up from `dist/cli.mjs` to the folder that holds `migrations/postgres`.

## The home

`src/install/paths.ts` (`resolveLayout`) is the one place that knows where things are, per system: the **data folder** (the home: the Postgres cluster, `house.json`, `minds.json`, `audit.log`, `images/`, `heartbeat`, `backups/`, `updates/`) and the **config folder** with one file of the house's secrets, `teiresias.env` (mode 0600). `TEIRESIAS_HOME` or `--home` is the one override. The table of places on each system is in `docs/install.md` ("Where things live"). The program is never inside the home: a home that holds anything it does not know is refused by `init`.

- `init` (`src/install/setup.ts`) makes the folders, the Postgres cluster, the settings with generated secrets, and the first mind's login, database and schema. It can be run again: a finished home is left alone, a half-made one is carried on from where it stopped (the settings are written before anything is made in Postgres, so the password a half-made login has is known).
- `start` (`src/install/runtime.ts`) is the Mind as one foreground process. In order: take the home's lock, start the Postgres it owns, migrate every mind's schema, serve the API and the dashboard on `127.0.0.1`, run the tick in process (`src/local/run.ts`, `src/local/scheduler.ts`, `references/the-night.md`). It stops, in order, the tick, the server, the connections, then Postgres with a fast shutdown, then the lock.
- **One Mind per home** (`src/install/instance.ts`): `instance.lock` says whose it is, which program and when its holder last said it was there. A leftover (the process is gone) is taken over under a guard file; a holder alive but silent for a minute is **doubtful** and treated as live, with words that say so. `stop` writes `stop.request`; the running Mind sees it and stops. The lock needs a file system that can hard-link (a FAT or network share is refused in plain words).
- **Postgres** (`src/install/postgres.ts`, `pid.ts`, `ports.ts`): a cluster made in the home, on `127.0.0.1` only, no unix socket, scram passwords, the superuser's password in a 0600 file passed by `--pwfile`. A Postgres an earlier run left behind is stopped first, but only once shown to be ours (called postgres, answering to our password on the port its file names). Ports are chosen by asking the OS (`choosePort`: the last one if free, else the first free in a range) and recorded in `install.json`. No password is ever on a command line or printed.
- **Doctor** (`src/install/doctor.ts`) is each check as a small function from facts to one line (so it is tested without a machine); `runDoctor` gathers the facts. `references/troubleshooting.md` lists each row. Doctor repairs nothing and prints no secret; the only thing it may write is a new port in `install.json`.
- **Hosts** (`src/install/hosts.ts`): the extra names the dashboard answers to, kept in the settings as `LOCAL_MIND_ALLOWED_HOSTS` (the sign-in's Host check reads it, `src/house/house.ts` `hostAllowed`). Adding the first name also turns on `LOCAL_MIND_TRUST_PROXY`, so a proxy on this computer (such as `tailscale serve`) is believed about the caller.
- **setup-code** (`src/house/setup-code.ts`; `src/cli/messages.ts` is what `init` says as it goes): the one-time code, 0600, that goes with choosing the house password.
- **embedder** (`src/cli/embedder.ts`, `src/install/embedder.ts`): which embedder each mind uses; `move --apply` re-embeds a mind into another (`references/search-and-embeddings.md`).
- **skill** (`src/cli/skill.ts`, `src/install/skill.ts`): puts the program's copy of this skill where Claude Code reads it, records the folder in `skill-installs.json`, and keeps it current. A file you changed in an installed copy is never overwritten: the new one is written beside it as `<file>.teiresias-new`. `skill pack --out file.zip` makes a zip for an app that takes a skill as an upload; `teiresias update` refreshes the recorded folders after taking a version.

## The service

`teiresias service install | uninstall | status | restart` (`src/cli/service.ts`) starts the house at login or boot. `src/service/plan.ts` works out, as plain data, the files to write and commands to run per system; `--dry-run` prints the plan, tests check it, `src/service/run.ts` carries it out. Nothing in `plan.ts` touches the computer.

| System | What it makes |
|---|---|
| Linux | a systemd unit (`teiresias.service`), per user or, with `--system`, for the whole computer |
| macOS | a launchd LaunchAgent (`org.teiresias.server`) |
| Windows | a Task Scheduler task `Teiresias` at logon, started through `conhost.exe --headless` so no console window opens, running `teiresias service run` |

On Windows `src/service/supervisor.ts` is a small program that starts `teiresias start` and starts it again if it stops with an error (10 s, 20 s, up to 5 minutes between tries; a clean stop ends it too). `src/service/control.ts` is how `service restart` speaks to a live one (`service.control`). Its log is `service.log` in the home, set aside at 5 MB as `service.log.1`. Every program the plan names is the node that came with the install and the `dist/cli.mjs` beside it, by absolute path.

## Rules the code keeps

- **Every child process is started hidden.** `windowsHide: true` on every spawn, in code and in tests. `tests/windows-hide.test.ts` scans every `.ts`, `.js`, `.mjs`, `.cjs` and `.ps1` file under `src`, `scripts` and `tests` and fails on a spawn without it.
- **Secrets are never on a command line, in a log, or in a message.** They are in `teiresias.env` and the 0600 files; the commands name those files, never what is in them (`src/voice/cli.ts` header).
- **A change to the home is done in a temp file and a rename**, one writer at a time (`src/install/settings-file.ts`, `src/house/store.ts`).
- **The program is never inside the data folder, and the data folder is never edited by hand while the house runs.**
- **Say, don't hide.** A command that cannot do what was asked changes nothing and says what to do. Sentences are in `src/voice/cli.ts`, marked `worded: DRAFT, awaiting the house` until read.

## Adding or changing a command

1. Add the name to `COMMANDS` in `src/cli/args.ts` and a branch in `src/cli/index.ts` (or a file beside it, as `skill.ts` and `update.ts` are). Keep the work in `src/install/`; the command only reads arguments.
2. Put every sentence in `src/voice/cli.ts` and add the command to `USAGE`.
3. Test it with fakes first (`tests/cli-front-door.test.ts` shows the shape; `tests/install-*.test.ts` the install code), and with a real Postgres only in the files that already need one (`references/tests.md`). Never run a test, or try a command, against a real home: use a temp one (`--home`, `TEIRESIAS_HOME`).
4. `docs/install.md` is the person's page for it: change it in the same commit.
