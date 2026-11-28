/**
 * Voice: the command line. What `teiresias` says to a person at a terminal: what it is doing, what it did, what went
 * wrong and what to do about it. Plain sentences, said once; a fix is a thing to do, not a hope.
 *
 * None of them holds a secret, a password or a key. The house's secrets are in one file and these sentences name
 * that file, never what is in it.
 */

// ─── Usage ──────────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const USAGE = `Teiresias keeps a mind's memory on this computer.

Usage: teiresias <command> [options]

Commands:
  init      set this computer up: the database, the settings and the first mind
  start     run Teiresias (Ctrl-C stops it)
  stop      ask a running Teiresias to stop
  status    say whether Teiresias is running, and where
  doctor    check the install and say what to do about anything wrong
  backup    copy every mind and the house's files into a folder
  restore   put a backup back, into a home that is new or stopped
  service   start Teiresias at login or at boot: service install | uninstall | status | restart
  hosts     the other names the dashboard answers to: hosts list | add <name> | remove <name>
  setup-code  show the one-time code that goes with the house password (--new makes a new one)
  update    take the newer version, backed up (update --check only looks)
  compat    what a newer version changes in what upstream keeps stable (compat [version])
  embedder  which embedder each mind uses, and moving a mind to another: embedder status | move
  skill     put the skill where Claude Code reads it, and keep it current: skill install | status | update | pack

Options:
  --home <folder>     use this folder as the home (the same as setting TEIRESIAS_HOME)
  --to <folder>       backup: where to put the backup (default: the home's backups folder)
  --keep <N>          backup: then keep the N newest backups it made there and remove the older ones
                      skill install: the skills folder to put it in (default: ~/.claude/skills)
                      embedder move: the embedder to move to, e.g. workers-gemma-2 (not a folder)
  --out <file.zip>    skill pack: the zip to write, for an app that takes a skill as an upload
  --mind <SHORT>      embedder move: which mind (its short name, e.g. WREN)
  --apply             embedder move: do it (without it, only count what would move)
  --name <name>       init: what the first mind is called (needed; its short name is made from it)
  --slug <SHORT>      init: the first mind's short name, when the name does not make a usable one (letters and digits)
  --pronouns <words>  init: the first mind's pronouns, e.g. she/her, he/him, they/them (asked for on a terminal; otherwise "they")
  --timezone <zone>   init: the mind's time zone, e.g. Europe/London (default: this computer's)
  --external-postgres init: use a Postgres of your own; its address and login are read from the
                      environment (TEIRESIAS_PG_HOST, TEIRESIAS_PG_PORT, TEIRESIAS_PG_USER, TEIRESIAS_PG_PASSWORD)
  --new               setup-code: make a new code, in place of the old one
  --force             restore: move an existing home aside and restore into its place
                      skill: write over files you changed, into a folder Teiresias did not make, or over a zip
  --base-slug <name>  restore: the first mind's short name, for a backup whose settings name none
  --allowed-host <n>  init: a name the dashboard also answers to, e.g. a Tailscale name (repeat for more)
  --dry-run           service: say what would be written and run, and do none of it
  --user              service install: for you only (the default); starts when you log in
  --system            service install (Linux): for the whole computer; starts at boot, needs sudo
  --run-as <user>     service install --system: the user it runs as (default: the one who ran sudo)
  --check             update: only look (ends 0 up to date, 10 an update waits, 1 could not look)
  --json              update --check: print what was found as JSON
  --yes               update, restore: go ahead without asking (needed with no terminal)
  --log               update: print the log of the last update (no memories are in it)
  --recover           update: finish putting things right after an update that stopped part-way
  --layer <file>      compat: check this layer file (default: teiresias-layer.json in the home)
  --feed <where>      update --check, compat: another list of releases (https:// or a folder)
  --help              say this
  --version           say the version

Exit codes: 0 done, 1 something went wrong, 2 the command was not understood, 3 (status) not running,
  10 (update --check) an update is waiting, 4 (compat) something to look at,
  3 (update) it did not take and the old version was put back,
  5 (update) the updater went away or could not be confirmed started: run update --recover,
  6 (update --recover) nothing was half-done.`;

// worded: DRAFT, awaiting the house
export const UNKNOWN_COMMAND = (name: string): string => `Teiresias does not have a command called "${name}". Run "teiresias --help" to see the ones it has.`;

// worded: DRAFT, awaiting the house
export const UNKNOWN_OPTION = (name: string): string => `Teiresias does not know the option ${name}. Run "teiresias --help" to see the ones it has.`;

// worded: DRAFT, awaiting the house
export const OPTION_NEEDS_VALUE = (name: string): string => `The option ${name} needs a value after it.`;

// worded: DRAFT, awaiting the house
export const RESTORE_NEEDS_FOLDER = 'Say which backup to restore: teiresias restore <backup folder>.';

// worded: DRAFT, awaiting the house
export const NODE_TOO_OLD = (have: string): string => `Teiresias needs Node 22 or later, and this is ${have}.`;

// ─── Setup and settings ─────────────────────────────────────────────────────

export const DEFAULT_MIND_NAME = "Mind";
export const DEFAULT_PRONOUNS = "they";

// worded: DRAFT (Fable), awaiting the house
export const PRONOUNS_QUESTION = (name: string): string =>
  `What pronouns does ${name} use? For example she/her, he/him, they/them. [${DEFAULT_PRONOUNS}] `;

// worded: DRAFT (Fable), awaiting the house
export const PRONOUNS_INPUT_CLOSED = (name: string): string =>
  `The input closed before ${name}'s pronouns were answered, so the default ("${DEFAULT_PRONOUNS}") is used.`;

// worded: DRAFT (Fable), awaiting the house
export const PRONOUNS_FLAG_NOT_APPLIED = (name?: string): string =>
  `--pronouns only applies to a new home, and this one is already set up, so it changed nothing. ` +
  `To change ${name ?? "the first mind"}'s pronouns: the dashboard's setup guide asks until the mind has first landed; after that, change MIND_PRONOUNS in teiresias.env and restart.`;

// worded: DRAFT (Fable), awaiting the house
export const BAD_PRONOUNS = (max: number): string => `Pronouns are one line of up to ${max} letters, with no line breaks or control characters.`;

// worded: DRAFT (Fable), awaiting the house
export const PRONOUNS_DEFAULTED = (name: string): string[] => [
  `Pronouns: ${name} has "${DEFAULT_PRONOUNS}" because none were given. A new home takes --pronouns (she/her, he/him, they/them).`,
  `To change them here: the dashboard's setup guide asks, in its first mind step, until ${name} first lands; after that, change MIND_PRONOUNS in teiresias.env and restart.`,
];

// worded: DRAFT, awaiting the house
export const CONFIG_FILE_HEADER = [
  "Teiresias: this house's settings and secrets. Keep this file private; do not share or commit it.",
  "Generated by `teiresias init`. You may add settings by hand, for example:",
  "  CF_ACCOUNT_ID and CF_API_TOKEN  to let a mind use Cloudflare Workers AI (nothing leaves until a mind switches it on)",
  "BASE_MIND_SLUG is the first mind's short name, made from its name when this house was set up. It is in the mind's address, its",
  "database and the names of its settings below, so it is not changed: change the name the mind is shown by with MIND_NAME or the guide.",
  "The folder, the two ports and the database login are worked out each time Teiresias starts and are not kept here.",
  "To use a Postgres of your own, `teiresias init --external-postgres` writes TEIRESIAS_POSTGRES=external and its address here.",
];

// worded: DRAFT, awaiting the house
export const CONFIG_MISSING = "The settings file is missing. If this is a new install, run \"teiresias init\"; if it was moved, put it back.";

// worded: DRAFT, awaiting the house
export const NOT_SET_UP = 'Teiresias is not set up in this folder yet. Run "teiresias init" first.';

// worded: DRAFT, awaiting the house
export const START_PARTIAL = 'Setting up was started here and did not finish. Run "teiresias init" again to carry on.';

// worded: DRAFT, awaiting the house
export const HOME_NOT_EMPTY =
  "This folder already holds something that is not a Teiresias home, so nothing was changed. Choose another folder with --home, or move what is there.";

// worded: DRAFT, awaiting the house
export const NO_BUNDLE =
  "Teiresias could not find its Postgres. Set TEIRESIAS_PG_BIN to the folder that holds postgres and initdb, or reinstall Teiresias so that its postgres folder is beside it.";

// worded: DRAFT, awaiting the house
export const BAD_TIMEZONE = (zone: string): string => `"${zone}" is not a time zone name. Use one like Europe/London or America/New_York.`;

// worded: DRAFT, awaiting the house
export const BAD_MIND_NAME = (max: number): string => `A mind's name is one line of up to ${max} letters, with no line breaks or control characters.`;

// worded: DRAFT, awaiting the house
export const NO_FREE_PORT = (first: number, last: number): string =>
  `Every port from ${first} to ${last} on this computer is in use, so Teiresias has nowhere to listen. Close something that is using them and try again.`;

// worded: DRAFT, awaiting the house
export const EXTERNAL_NEEDS_LOGIN =
  "To use a Postgres of your own, set TEIRESIAS_PG_USER and TEIRESIAS_PG_PASSWORD (and TEIRESIAS_PG_HOST and TEIRESIAS_PG_PORT if it is not 127.0.0.1 on 5432) in the environment, then run init again. They are read from there and written to the settings file; they are never taken from the command line.";

// ─── init ───────────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const INIT_STARTING = "Setting up Teiresias.";

// worded: DRAFT, awaiting the house
export const INIT_RESUMING = "Setting up was started here before; carrying on from where it stopped.";

// worded: DRAFT, awaiting the house
export const INIT_CONFIG_WRITTEN = "Wrote the settings file, with a new key and password for each thing that needs one.";

// worded: DRAFT, awaiting the house
export const INIT_MAKING_CLUSTER = "Making the database. This can take a little while.";

// worded: DRAFT, awaiting the house
export const INIT_MAKING_MIND = "Making the first mind's database.";

// worded: DRAFT, awaiting the house
export const INIT_SCHEMA = (applied: number, total: number): string =>
  applied === total ? `The schema is in place (${total} steps).` : `The schema is up to date (${applied} of ${total} steps were new).`;

// worded: DRAFT, awaiting the house
export const INIT_DONE = (dataDir: string, configFile: string): string =>
  `Teiresias is set up.\n  Your data is in ${dataDir}\n  Your settings and keys are in ${configFile} (private; not shown here)\nNext: run "teiresias start", then open the address it prints and choose a password for the dashboard.`;

// worded: DRAFT, awaiting the house
export const INIT_ALREADY = (dataDir: string): string => `Teiresias is already set up in ${dataDir}. Nothing was changed.`;

// ─── start and stop ─────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const START_POSTGRES = (port: number): string => `Starting the database on 127.0.0.1:${port} (this computer only).`;

// worded: DRAFT, awaiting the house
export const START_RECLAIMED = "The database from an earlier run had not shut down; it was stopped cleanly first.";

// worded: DRAFT, awaiting the house
export const START_PORT_MOVED = (port: number): string => `The usual port was in use, so Teiresias will listen on ${port} instead.`;

// worded: DRAFT, awaiting the house
export const START_NO_DASHBOARD = "The dashboard files were not found, so only the API will be served. See \"teiresias doctor\".";

// worded: DRAFT, awaiting the house
export const START_READY = (url: string): string => `Teiresias is running. Open ${url}\nPress Ctrl-C to stop it.`;

// worded: DRAFT, awaiting the house
export const STOP_STOPPING = "Stopping: finishing what is running, then the database.";

// worded: DRAFT, awaiting the house
export const STOP_ALREADY = "Already stopping; please wait a moment.";

// worded: DRAFT, awaiting the house
export const STOP_POSTGRES_DIED = "The database stopped by itself, so Teiresias is stopping. Its log has the reason.";

// worded: DRAFT, awaiting the house
export const STOPPED = "Teiresias has stopped.";

// worded: DRAFT, awaiting the house
export const STOP_NOT_RUNNING = "Teiresias is not running.";

// worded: DRAFT, awaiting the house
export const STOP_CLEANED = "Teiresias was not running, but an earlier run had left its database up. It was stopped cleanly.";

// worded: DRAFT, awaiting the house
export const STOP_ASKED = (pid: number): string => `Asked Teiresias (process ${pid}) to stop. Waiting for it.`;

// worded: DRAFT, awaiting the house
export const STOP_TOO_SLOW = (seconds: number): string =>
  `Teiresias had not stopped after ${seconds} seconds. It may still be finishing; run "teiresias status" in a minute.`;

// worded: DRAFT, awaiting the house
export const SCHEMA_LINE = (line: string): string => `Schema: ${line}`;

// worded: DRAFT, awaiting the house
export const CHECK_SKIPPED = (label: string): string => `The regular check for ${label} was skipped: the last one is still running.`;

// worded: DRAFT, awaiting the house
export const CHECK_TIMED_OUT = (label: string, minutes: number): string =>
  `The regular check for ${label} did not finish within ${minutes} minutes and was cancelled.`;

// worded: DRAFT, awaiting the house
export const CHECK_FAILED = (label: string, kind: string): string => `The regular check for ${label} failed (${kind}).`;

// worded: DRAFT, awaiting the house
export const HEARTBEAT_NOT_WRITTEN = (kind: string): string => `The heartbeat file could not be written (${kind}).`;

// worded: DRAFT, awaiting the house
export const CHECK_ROUND = (done: number, skipped: number, failed: number): string =>
  `Regular check: ${done} done, ${skipped} skipped, ${failed} failed.`;

// worded: DRAFT, awaiting the house
export const STOP_BUSY = (by: string, pid: number): string =>
  `Teiresias is busy with "${by}" (process ${pid}), not running. Wait for it to finish; it releases the home when it is done.`;

// worded: DRAFT, awaiting the house
export const ALREADY_RUNNING = (pid: number, by: string): string =>
  `Teiresias is already running here (${by}, process ${pid}). Run "teiresias stop" to stop it first.`;

// ─── status ─────────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const STATUS_NOT_RUNNING = (dataDir: string): string => `Teiresias is not running. Its home is ${dataDir}.`;

// worded: DRAFT, awaiting the house
export const STATUS_RUNNING = (pid: number, url: string): string => `Teiresias is running (process ${pid}) at ${url}`;

// worded: DRAFT, awaiting the house
export const STATUS_DATABASE = (port: number | null, up: boolean): string =>
  port === null ? "Database: one of your own." : `Database: 127.0.0.1:${port}, ${up ? "answering" : "not answering"}.`;

// worded: DRAFT, awaiting the house
export const STATUS_TICK = (state: string, lastOkAt: string | null): string =>
  `The half-hourly check: ${state}${lastOkAt ? `, last fully done at ${lastOkAt}` : ", no round done yet"}.`;

// worded: DRAFT, awaiting the house
export const STATUS_NO_ANSWER = "It is running but did not answer on its address just now.";

// worded: DRAFT, awaiting the house
export const STATUS_NOT_SET_UP = 'Teiresias is not set up in this folder. Run "teiresias init".';

// ─── doctor ─────────────────────────────────────────────────────────────────

/** A label that begins a sentence. */
export const upperFirst = (text: string): string => (text ? text[0].toUpperCase() + text.slice(1) : text);

export const sizeWords = (bytes: number): string =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0, Math.round(bytes / 1024 ** 2))} MB`;

// worded: DRAFT, awaiting the house
export const DOCTOR_HOME_OK = (dir: string): string => `Home: set up in ${dir}.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_HOME_PARTIAL = "Home: setting up was started and did not finish.";
// worded: DRAFT, awaiting the house
export const DOCTOR_HOME_EMPTY = "Home: Teiresias is not set up here.";
// worded: DRAFT, awaiting the house
export const DOCTOR_HOME_FOREIGN = (dir: string): string => `Home: ${dir} holds something that is not a Teiresias home.`;
// worded: DRAFT, awaiting the house
export const FIX_RUN_INIT = 'Run "teiresias init".';
// worded: DRAFT, awaiting the house
export const FIX_HOME_FOREIGN = "Choose another folder with --home, or move what is there.";

// worded: DRAFT, awaiting the house
export const DOCTOR_POSTGRES_OK = (version: string, where: string): string => `Postgres ${version} is present (${where}).`;
// worded: DRAFT, awaiting the house
export const DOCTOR_POSTGRES_MISSING = "Postgres was not found.";
// worded: DRAFT, awaiting the house
export const DOCTOR_PGVECTOR_OK = (version: string): string => `pgvector ${version} is present.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_PGVECTOR_MISSING = "pgvector was not found beside Postgres.";
export const FIX_BUNDLE ="Reinstall Teiresias, or set TEIRESIAS_PG_BIN to a Postgres folder that includes pgvector.";

// worded: DRAFT, awaiting the house
export const DOCTOR_PERMISSIONS_OK = "Permissions: the settings file, the database password and the data folder are private to you.";
// worded: DRAFT, awaiting the house
export const DOCTOR_PERMISSIONS_WINDOWS = "Permissions: this folder is in your Windows profile, which other accounts cannot read by default (file modes are not checked on Windows).";
// worded: DRAFT, awaiting the house
export const DOCTOR_PERMISSIONS_WINDOWS_ELSEWHERE =
  "Permissions: this folder is outside your Windows profile, so other accounts on this computer may be able to read it (file modes are not checked on Windows).";
// worded: DRAFT, awaiting the house
export const FIX_PERMISSIONS_WINDOWS = "Keep the home inside your profile, or set the folder's permissions so that only your account can read it.";
// worded: DRAFT, awaiting the house
export const DOCTOR_PERMISSIONS_OPEN = (labels: string[]): string => `Permissions: ${labels.join(", ")} can be read by other users on this computer.`;
// worded: DRAFT, awaiting the house
export const FIX_PERMISSIONS = "Run chmod go-rwx on them (and chmod 700 on the data folder).";

// worded: DRAFT, awaiting the house
export const DOCTOR_PORT_FREE = (what: string, port: number): string => `Port: ${port} is free for ${what}.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_PORT_OURS = (what: string, port: number): string => `Port: ${port} is in use by ${what}, which is running.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_PORT_TAKEN = (what: string, port: number): string => `Port: ${port}, kept for ${what}, is in use by something else.`;
// worded: DRAFT, awaiting the house
export const FIX_PORT = "Teiresias will pick another free port when it starts, so this needs nothing unless you want the old one back.";

// worded: DRAFT, awaiting the house
export const DOCTOR_DISK_OK = (free: string): string => `Disk: ${free} free where the data is kept.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_DISK_LOW = (free: string): string => `Disk: only ${free} free where the data is kept.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_DISK_UNKNOWN = "Disk: could not tell how much space is free.";
// worded: DRAFT, awaiting the house
export const FIX_DISK = "Free some space, or move the home with --home to a bigger disk (back up first).";

// worded: DRAFT, awaiting the house
export const DOCTOR_TIMEZONE_OK = (zone: string): string => `Time zone: ${zone}.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_TIMEZONE_BAD = (zone: string): string => `Time zone: "${zone}" in the settings is not a time zone name.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_TIMEZONE_DIFFERS = (set: string, system: string): string => `Time zone: the mind's days follow ${set}, but this computer is in ${system}.`;
// worded: DRAFT, awaiting the house
export const FIX_TIMEZONE = "Set MIND_TIMEZONE in the settings file to a name like Europe/London.";
// worded: DRAFT, awaiting the house
export const FIX_TIMEZONE_DIFFERS = "That is fine if you meant it; if not, change MIND_TIMEZONE in the settings file.";

// worded: DRAFT, awaiting the house
export const DOCTOR_DASHBOARD_OK = "Dashboard: the files are present.";
// worded: DRAFT, awaiting the house
export const DOCTOR_DASHBOARD_MISSING = "Dashboard: the files were not found, so only the API would be served.";
// worded: DRAFT, awaiting the house
export const FIX_DASHBOARD = "Reinstall Teiresias, or in a checkout run \"npm run build\".";

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_NONE = "Skill: not installed anywhere this house knows of. \"teiresias skill install\" puts it where Claude Code reads it, for a mind that uses Claude Code.";

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_CURRENT = (where: string, version: string): string => `Skill: installed at ${where}, and it is the program's own (${version}).`;

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_EDITED = (where: string, version: string, files: string[]): string =>
  `Skill: installed at ${where} (${version}); ${files.length === 1 ? "this file was changed here and is kept as it is" : "these files were changed here and are kept as they are"}: ${files.join(", ")}.`;

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_BEHIND = (where: string, has: string | null, program: string): string =>
  `Skill: installed at ${where}, ${has ? `from ${has}` : "from an older version"}; the program's is ${program}.`;

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_MISSING = (where: string): string => `Skill: it was installed at ${where}, and that folder is not there any more.`;

// worded: DRAFT (Fable), awaiting the house
export const DOCTOR_SKILL_UNMARKED = (where: string): string => `Skill: ${where} is recorded as an install, but it no longer has the file that says Teiresias put it there.`;

// worded: DRAFT (Fable), awaiting the house
export const FIX_SKILL_UPDATE = 'Run "teiresias skill update" (or "teiresias update", which does it after taking a version).';

// worded: DRAFT (Fable), awaiting the house
export const FIX_SKILL_INSTALL = 'Run "teiresias skill install" to put it back (--to for another skills folder).';

// worded: DRAFT (Fable), awaiting the house
export const FIX_SKILL_UNMARKED = 'Run "teiresias skill install --force" to write it again, or choose another folder with --to.';

// worded: DRAFT, awaiting the house
export const DOCTOR_MIGRATIONS_OK = (label: string, total: number): string => `Schema: ${label} is up to date (${total} steps).`;
// worded: DRAFT, awaiting the house
export const DOCTOR_MIGRATIONS_WAITING = (label: string, n: number): string => `Schema: ${label} has ${n} step${n === 1 ? "" : "s"} still to apply.`;
// worded: DRAFT, awaiting the house
export const FIX_MIGRATIONS_WAITING = 'They are applied when Teiresias starts; run "teiresias start".';
// worded: DRAFT, awaiting the house
export const DOCTOR_MIGRATIONS_NONE = (label: string): string => `Schema: ${label} has no schema yet.`;
// worded: DRAFT, awaiting the house
export const DOCTOR_MIGRATIONS_AHEAD = (label: string, versions: string[]): string =>
  `Schema: ${label}'s database has ${versions.join(", ")} applied and this version of Teiresias does not know ${versions.length === 1 ? "it" : "them"}.`;
// worded: DRAFT, awaiting the house
export const FIX_MIGRATIONS_AHEAD = "This Teiresias is older than the data. Install the newer one; do not start this one.";
// worded: DRAFT (Claude), awaiting the house
export const DOCTOR_EMBEDDER_RETIRING = (label: string, model: string, day: string, retired: boolean): string =>
  retired ? `Embedder: ${label} is still on ${model}, which its service retired on ${day}; new memories get no vector.` : `Embedder: ${label} is on ${model}, which its service retires on ${day}.`;

// worded: DRAFT (Claude), awaiting the house
export const FIX_EMBEDDER_RETIRING = (slug: string, moveTo: string): string =>
  `Move it: teiresias embedder move --mind ${slug} --to ${moveTo} (a dry run; add --apply to do it).`;

// worded: DRAFT, awaiting the house
export const DOCTOR_MIND_NO_LOGIN = (label: string): string => `Schema: could not log in to ${label}'s database.`;
// worded: DRAFT, awaiting the house
export const FIX_MIND_NO_LOGIN = "The settings file (or minds.json) may not match the database; restore a backup if it was edited.";
// worded: DRAFT, awaiting the house
export const DOCTOR_MIGRATIONS_UNCHECKED = (why: string): string => `Schema: could not be checked (${why}).`;
// worded: DRAFT, awaiting the house
export const FIX_MIGRATIONS_UNCHECKED = "Fix the problems above, then run doctor again.";

// worded: DRAFT, awaiting the house
export const DOCTOR_SUMMARY_OK = "Everything checked is fine.";
// worded: DRAFT, awaiting the house
export const DOCTOR_SUMMARY_WARN = "Nothing is broken, but there is something to know about above.";
// worded: DRAFT, awaiting the house
export const DOCTOR_SUMMARY_FAIL = "Something above needs fixing.";

// ─── backup and restore ─────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const BACKUP_DUMPING = (label: string): string => `Copying ${label}'s database.`;
// worded: DRAFT, awaiting the house
export const BACKUP_COPYING = "Copying the house's files and settings.";
// worded: DRAFT, awaiting the house
export const BACKUP_EXISTS = "A backup with that name is already there. Nothing was changed; try again in a second.";
// worded: DRAFT, awaiting the house
export const NO_PG_DUMP = "pg_dump could not be run, so no backup was made. Reinstall Teiresias, or set TEIRESIAS_PG_BIN.";
// worded: DRAFT, awaiting the house
export const BACKUP_DUMP_UNREADABLE = (label: string): string => `The copy of ${label}'s database was made but cannot be read back, so this is not a backup.`;
// worded: DRAFT, awaiting the house
// worded: DRAFT (Fable), awaiting Simon
export const BACKUP_KEEP_BAD = "--keep needs a whole number of backups to keep, 1 or more.";

// worded: DRAFT (Fable), awaiting Simon
export const BACKUP_PRUNED = (removed: string[], kept: number): string =>
  removed.length === 0
    ? `Nothing older to remove: ${kept === 1 ? "this is the only backup" : `there are ${kept} or fewer backups`} made by teiresias backup in that folder.`
    : `Removed ${removed.length} older backup${removed.length === 1 ? "" : "s"} (${removed.join(", ")}), keeping the newest ${kept}. Backups an update made (before-<version>) and anything else in the folder are not touched.`;

// worded: DRAFT (Fable), awaiting Simon
export const BACKUP_PRUNE_LEFT = (name: string): string => `${name} could not be removed; it is left as it is.`;

export const BACKUP_DONE = (dir: string, minds: number, files: number): string =>
  `Backed up ${minds} mind${minds === 1 ? "" : "s"} and ${files} file${files === 1 ? "" : "s"} to ${dir}\nThe backup holds your settings and keys and every memory. Keep it where only you can read it.`;

// worded: DRAFT, awaiting the house
export const BACKUP_NO_MANIFEST = "That folder is not a Teiresias backup: it has no manifest.json.";
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_BAD = (why: string): string => `The backup's manifest.json cannot be used: ${why}.`;
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_ENTRY = (what: "minds" | "files"): string =>
  `the list of ${what} has an entry that is not in the shape this version writes`;
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_UNREADABLE = "it cannot be read";
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_FORMAT = (found: string, wanted: number): string => `its format is ${found}, and this version reads ${wanted}`;
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_NO_LISTS = "it is missing its lists";
// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_BASE = "the short name it gives the first mind is not a usable one";

// worded: DRAFT, awaiting the house
export const BACKUP_MANIFEST_DUPLICATE = (label: string): string => `it lists ${label} more than once`;
// worded: DRAFT, awaiting the house
export const BACKUP_DUPLICATE_MIND = (label: string): string =>
  `${upperFirst(label)} is in the house twice (in the settings and among the minds added from the dashboard), so it would be backed up twice. Nothing was backed up; remove one of them first.`;
// worded: DRAFT, awaiting the house
export const BACKUP_SYMLINK = (p: string): string => `${p} is a link, which a Teiresias backup never holds`;
// worded: DRAFT, awaiting the house
export const BACKUP_FILE_MISSING = (p: string): string => `${p} is missing`;
// worded: DRAFT, awaiting the house
export const BACKUP_FILE_NOT_THE_SAME = (p: string): string => `${p} is not the file that was backed up`;

// worded: DRAFT, awaiting the house
export const BACKUP_VERIFY_FAILED = (problems: string[]): string =>
  `The backup does not match its manifest, so nothing was restored: ${problems.slice(0, 4).join("; ")}${problems.length > 4 ? `; and ${problems.length - 4} more` : ""}.`;

// worded: DRAFT, awaiting the house
export const RESTORE_CHECKING = "Checking the backup against its manifest.";
// worded: DRAFT, awaiting the house
export const RESTORE_RUNNING = 'Teiresias is running here. Run "teiresias stop" first.';
// worded: DRAFT, awaiting the house
export const RESTORE_HOME_NOT_EMPTY =
  "This home already holds a Teiresias, so nothing was changed. Restore into a new folder with --home, or add --force to move this home aside (it is renamed, not deleted) and restore in its place.";
// A backup of one house is never put over another: the first mind is what a house is. Both short names are said, because that is what tells them apart.
// worded: DRAFT, awaiting the house
export const RESTORE_OTHER_HOUSE = (backup: string, home: string): string =>
  `This backup is of a different house: its first mind is ${backup}, and the first mind of the home it would replace is ${home}. Nothing was changed. Restore it into a new folder with --home.`;

// worded: DRAFT, awaiting the house
export const RESTORE_HOME_SETTINGS_UNREADABLE =
  "The settings file of the home this backup would replace cannot be read, or does not name a usable first mind, so there is no telling whether the backup is of the same house. Nothing was changed. Restore into a new folder with --home, or put the settings file right first.";

// worded: DRAFT, awaiting the house
export const RESTORE_BASE_DISAGREES = (manifest: string, settings: string): string =>
  `This backup does not agree with itself about its first mind (its list says ${manifest}, its settings file says ${settings}), so nothing was restored.`;

// worded: DRAFT, awaiting the house
export const RESTORE_BASE_MISSING =
  "This backup's settings file does not name the first mind, so nothing was restored. Say its short name with --base-slug <SHORT NAME> (teiresias restore <backup folder> --base-slug <SHORT NAME>) and restore again; the backup itself is not changed.";

// worded: DRAFT, awaiting the house
export const RESTORE_BASE_FLAG_UNUSABLE = "The short name given with --base-slug must be letters and digits, a letter first, 2 to 24 of them, and not a word the server keeps for itself, so nothing was restored.";

// worded: DRAFT, awaiting the house
export const RESTORE_BASE_FLAG_DIFFERS = (settings: string, asked: string): string =>
  `This backup's settings file already names ${settings} as the first mind, and --base-slug says ${asked}, so nothing was restored. Leave --base-slug out, or give the same short name.`;

// worded: DRAFT, awaiting the house
export const RESTORE_BASE_UNUSABLE ="This backup's settings file gives the first mind a short name that cannot be used, so nothing was restored.";

// worded: DRAFT, awaiting the house
export const RESTORE_MOVED_ASIDE = "Moved the existing home aside.";
// worded: DRAFT, awaiting the house
export const RESTORE_FILES = "Putting the house's files and settings back.";
// worded: DRAFT, awaiting the house
export const RESTORE_MIND = (label: string): string => `Restoring ${label}'s database.`;
// worded: DRAFT, awaiting the house
export const RESTORE_MIGRATED = (label: string, n: number): string => `${upperFirst(label)}'s schema was older than this version; ${n} step${n === 1 ? "" : "s"} applied.`;
// worded: DRAFT, awaiting the house
export const RESTORE_MIND_NOT_IN_FILES = (label: string): string => `The backup lists ${label} but its login is not in the restored files, so nothing more was restored.`;
// worded: DRAFT, awaiting the house
export const RESTORE_DATABASE_EXISTS = (label: string): string => `${upperFirst(label)}'s database already exists in this Postgres, so it was not overwritten. Restore into a Postgres that does not have it.`;
// worded: DRAFT, awaiting the house
export const RESTORE_DUMP_FAILED = (label: string, why: string): string => `Restoring ${label}'s database failed${why ? `: ${why}` : ""}.`;
// worded: DRAFT, awaiting the house
export const RESTORE_DONE = (minds: number, movedTo: string | null): string =>
  `Restored ${minds} mind${minds === 1 ? "" : "s"}.${movedTo ? `\nThe home that was here before is in ${movedTo}.` : ""}\nRun "teiresias doctor" to check it, then "teiresias start".`;

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_TRUST = (folder: string): string =>
  `About to restore the backup in ${folder}.\n` +
  "Restoring runs the backup's database dumps with full rights over the database.\n" +
  "The checksums in the backup only catch damage; they do not show that someone changed the backup on purpose.\n" +
  "Only restore a backup that you or this house made, and that nobody else could have changed.";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_QUESTION = "Restore this backup?";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_NEEDS_YES = "There is no terminal to ask in, so this needs --yes (teiresias restore <backup folder> --yes). Nothing was changed.";

// worded: DRAFT (Fable), awaiting Simon
export const RESTORE_DECLINED = "Not restored. Nothing was changed.";

// ─── Who a mind is called in a sentence ─────────────────────────────────────

// worded: DRAFT, awaiting the house
export const FIRST_MIND = "the first mind";

// ─── Failures that have no better words of their own ────────────────────────

// worded: DRAFT, awaiting the house
export const HOUSE_FILE_UNREADABLE = "The file that holds the house password (house.json in the home) cannot be read, so nothing was changed. Restore it from a backup, or ask whoever set this up.";

// worded: DRAFT, awaiting the house
export const GENERIC_FAILURE = (firstLine: string): string => `Something went wrong: ${firstLine}`;

// worded: DRAFT, awaiting the house
export const STOPPED_UNEXPECTEDLY = (firstLine: string): string => `Teiresias stopped unexpectedly: ${firstLine}`;

// worded: DRAFT, awaiting the house
export const MIGRATIONS_NOT_FOUND =
  "Teiresias could not find its schema files (the migrations folder) beside the program, so it cannot set up or check a database. Reinstall Teiresias, or set TEIRESIAS_MIGRATIONS_DIR to the folder.";

// worded: DRAFT, awaiting the house
export const INTERRUPTED = "Interrupted: putting the database away before stopping.";

// worded: DRAFT, awaiting the house
export const ALREADY_RUNNING_DOUBTFUL = (pid: number, by: string, since: string): string =>
  `Teiresias seems to be running here (${by}, process ${pid}) but has not said it is still there since ${since}. If the computer was asleep, give it a moment. If it is not running any more, delete instance.lock in the home and try again.`;

// worded: DRAFT, awaiting the house
export const LOCK_LOST =
  "Another Teiresias has taken over this home, or its lock was removed, so this one is stopping rather than carry on without it.";

// worded: DRAFT, awaiting the house
export const LOCK_FS_UNSUPPORTED =
  "This folder is on a file system that cannot make the links Teiresias uses to lock a home safely (some network shares, FAT and exFAT drives). Choose a home on a local disk with --home.";

// worded: DRAFT, awaiting the house
export const LOCK_NOT_TAKEN = "Teiresias could not take hold of this home; try again in a moment.";

// worded: DRAFT, awaiting the house
export const STATE_UNREADABLE = "install.json cannot be read.";

// worded: DRAFT, awaiting the house
export const STATE_NOT_UNDERSTOOD = "install.json is not in a shape this version understands.";

// worded: DRAFT, awaiting the house
export const STOP_NO_ANSWER = (pid: number, lockFile: string, since: string): string =>
  `Teiresias did not answer within a few seconds. The home's lock names process ${pid} (last refreshed ${since}), which may no longer be Teiresias. If it is not, delete ${lockFile} and run the command again.`;

// ─── Postgres ───────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const PG_FOLDER_INCOMPLETE = (binDir: string, missing: readonly string[]): string =>
  `The Postgres folder ${binDir} is missing ${missing.join(", ")}.`;

// worded: DRAFT, awaiting the house
export const PG_NO_VERSION = (binDir: string): string => `The postgres program in ${binDir} did not say which version it is.`;

// worded: DRAFT, awaiting the house
export const PG_COULD_NOT_RUN = (program: string, code: string): string => `${program} could not be run (${code}).`;

// worded: DRAFT, awaiting the house
export const PG_TOO_SLOW = (program: string): string => `${program} took too long and was stopped.`;

// worded: DRAFT, awaiting the house
export const PG_INITDB_FAILED = (why: string): string => `Making the database failed: ${why}`;

// worded: DRAFT, awaiting the house
export const PG_CLUSTER_EXISTS = "A database is already made here.";

// worded: DRAFT, awaiting the house
export const PG_NO_CLUSTER = "There is no database here yet.";

// worded: DRAFT, awaiting the house
export const PG_ALREADY_RUNNING_HERE = "The database is already running here.";

// worded: DRAFT, awaiting the house
export const PG_MAJOR_MISMATCH = (cluster: number, bundle: number): string =>
  `This home's data was made by Postgres ${cluster} and the Postgres that came with Teiresias is ${bundle}. A different major version needs the data moved across first, so nothing was started.`;

// worded: DRAFT, awaiting the house
export const PG_LEFTOVER_STUCK = (pid: number): string =>
  `A database from an earlier run (process ${pid}) still holds this home and would not stop. Stop it, then try again.`;

// worded: DRAFT, awaiting the house
export const PG_LEFTOVER_UNSURE = (pid: number): string =>
  `Something called postgres (process ${pid}) is recorded as using this home but does not answer, so Teiresias will not guess. If it is stuck, stop it yourself, then try again.`;

// worded: DRAFT, awaiting the house
export const PG_PORT_TAKEN = (port: number): string => `The database could not listen on port ${port}: something else is using it.`;

// worded: DRAFT, awaiting the house
export const PG_NOT_AS_ADMIN =
  'Postgres will not run in a program that has administrator rights, and this one was started "as administrator". Open an ordinary terminal (not "Run as administrator") and run the command again.';

// worded: DRAFT, awaiting the house
export const PG_STOPPED_WHILE_STARTING = (log: string, tail: string): string =>
  `The database stopped while starting. The end of its log (${log}):\n${tail}`;

// worded: DRAFT, awaiting the house
export const PG_NOT_READY = (seconds: number, log: string, tail: string): string =>
  `The database was not ready after ${seconds} seconds. The end of its log (${log}):\n${tail}`;

// worded: DRAFT, awaiting the house
export const PG_PATH_NOT_PLAIN = (dir: string): string =>
  `The folder ${dir} has letters in its name that Postgres cannot read on this version of Windows, and this drive keeps no short names to use instead. Choose a home with --home whose path uses only plain letters and digits.`;

// worded: DRAFT, awaiting the house
export const PG_PASSWORD_REFUSED = "The database refused the generated password, so the password file does not belong to this database.";

// ─── Restore, further ───────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const RESTORE_HOME_FOREIGN =
  "This folder holds something that is not a Teiresias home, so --force does not apply and nothing was changed. Restore into an empty folder with --home.";

// worded: DRAFT, awaiting the house
export const HOME_UNSAFE = (dir: string): string =>
  `${dir} is your own home folder, or holds it, or is the top of a drive. Teiresias keeps its home in a folder of its own; choose one with --home.`;

// worded: DRAFT, awaiting the house
export const RESTORE_LEFTOVER_DATABASE =
  "A database from this home is still running and could not be stopped cleanly, so the home was not moved. Stop it, then try again.";

// worded: DRAFT, awaiting the house
export const RESTORE_NEWER_POSTGRES = (backup: string, have: string): string =>
  `This backup was taken with Postgres ${backup}, and the Postgres that came with Teiresias is ${have}. A database cannot be restored into an older Postgres, so nothing was changed. Use a newer Teiresias.`;

// worded: DRAFT (Claude, fix plan 27 Nov 2026), awaiting Simon
export const RESTORE_NEWER_MIGRATIONS = (backup: string, have: string): string =>
  `This backup was taken by a newer Teiresias (its database is at migration ${backup}; this one knows up to ${have}). Nothing was changed. Restore it with that version or newer.`;

// worded: DRAFT, awaiting the house
export const BACKUP_EXTRA_FILE = (p: string): string =>
  `The backup holds a file its manifest does not list (${p}), so nothing was restored.`;

// worded: DRAFT, awaiting the house
export const BACKUP_UNKNOWN_PATH = (p: string): string =>
  `The backup's manifest lists ${p}, which a Teiresias backup does not hold, so nothing was restored.`;

// worded: DRAFT, awaiting the house
export const BACKUP_FILE_CHANGED = (p: string): string => `${p} changed while it was being restored, so the restore was stopped.`;

// worded: DRAFT, awaiting the house
export const BACKUP_MIND_REMOVED = (label: string): string =>
  `${upperFirst(label)} was removed while the backup was running, so the backup is not complete. Run it again.`;

// worded: DRAFT, awaiting the house
export const RESTORE_FAILED_PUT_BACK = (restoredAt: string): string =>
  `The home that was here before has been put back exactly as it was. What the restore had made is in ${restoredAt}; it can be deleted.`;

// worded: DRAFT, awaiting the house
export const RESTORE_FAILED_PUT_BACK_ONLY = "The home that was here before has been put back exactly as it was. The restore had not made anything yet.";

// worded: DRAFT, awaiting the house
export const RESTORE_INTERRUPTED = "Interrupted: putting things right before stopping.";

// worded: DRAFT, awaiting the house
export const RESTORE_FAILED_MOVED = (oldAt: string, halfAt: string | null): string =>
  `The home that was here before is untouched in ${oldAt}.${halfAt ? ` What the restore had made is in ${halfAt}.` : ""} Nothing was deleted. To go back, rename ${oldAt} to the home's name.`;

// worded: DRAFT, awaiting the house
export const RESTORE_FAILED_FRESH =
  "There was no home here before. What the restore had made is left in place, marked as not finished; delete that folder, or restore into another one with --home.";

// ─── Hosts: the other names the dashboard answers to ────────────────────────

// worded: DRAFT, awaiting the house
export const HOST_EMPTY = "A name is needed, for example mind.example.ts.net.";

// worded: DRAFT, awaiting the house
export const HOST_NOT_A_NAME = (input: string): string =>
  `"${input.slice(0, 80)}" is not a host name. Give just the name, such as mind.example.ts.net (or name:port), with no http://, no path and no spaces.`;

// worded: DRAFT, awaiting the house
export const HOST_ALWAYS_ALLOWED = (host: string): string => `${host} is always allowed, so it does not need adding.`;

// worded: DRAFT, awaiting the house
export const HOSTS_NEEDS_ACTION = "Say what to do: teiresias hosts list, teiresias hosts add <name>, or teiresias hosts remove <name>.";

// worded: DRAFT, awaiting the house
export const HOSTS_UNKNOWN_ACTION = (action: string): string => `"hosts ${action}" is not something Teiresias does. Use list, add or remove.`;

// worded: DRAFT, awaiting the house
export const HOSTS_NEEDS_NAME = (action: string): string => `Say which name to ${action}: teiresias hosts ${action} <name>.`;

// worded: DRAFT, awaiting the house
export const HOSTS_NONE = "The dashboard answers only to this computer (localhost, 127.0.0.1). No other names are added.";

// worded: DRAFT, awaiting the house
export const HOSTS_LIST = (hosts: string[]): string => `The dashboard also answers to:\n${hosts.map((h) => `  ${h}`).join("\n")}`;

// worded: DRAFT, awaiting the house
export const HOSTS_ADDED = (name: string): string => `Added ${name}.`;

// worded: DRAFT, awaiting the house
export const HOSTS_ALREADY = (name: string): string => `${name} was already there.`;

// worded: DRAFT, awaiting the house
export const HOSTS_REMOVED = (name: string): string => `Removed ${name}.`;

// worded: DRAFT, awaiting the house
export const HOSTS_NOT_THERE = (name: string): string => `${name} was not in the list.`;

// worded: DRAFT, awaiting the house
export const HOSTS_RESTART_NEEDED =
  "Teiresias is running, and reads this list only when it starts. Restart it for the change to count: teiresias stop, then teiresias start (or teiresias service restart).";

// worded: DRAFT, awaiting the house
export const HOSTS_TAKES_EFFECT_AT_START = "The change counts the next time Teiresias starts.";

// worded: DRAFT, awaiting the house
export const INIT_HOSTS = (hosts: string[]): string => `The dashboard also answers to: ${hosts.join(", ")}.`;

// ─── Service: starting at login or at boot ──────────────────────────────────

// worded: DRAFT, awaiting the house
export const SERVICE_NEEDS_ACTION = "Say what to do: teiresias service install, uninstall, status or restart.";

// worded: DRAFT, awaiting the house
export const SERVICE_UNKNOWN_ACTION = (action: string): string => `"service ${action}" is not something Teiresias does. Use install, uninstall, status or restart.`;

// worded: DRAFT, awaiting the house
export const SERVICE_NOT_ON_THIS_SYSTEM = (platform: string): string => `Teiresias does not know how to start itself at login on ${platform}. It runs with "teiresias start".`;

// worded: DRAFT, awaiting the house
export const SERVICE_USER_OR_SYSTEM = "Choose one: --user (for you) or --system (for the whole computer).";

// worded: DRAFT, awaiting the house
export const SERVICE_SYSTEM_IS_LINUX = "--system is for Linux. On macOS and Windows the service belongs to you and starts when you sign in.";

// worded: DRAFT, awaiting the house
export const SERVICE_FROM_CHECKOUT =
  'The service runs the installed program (dist/cli.mjs with the Node that came with it), and this is being run from a source checkout. Install Teiresias from a release archive, or build it with "npm run build:server" and run "node dist/cli.mjs service install".';

// worded: DRAFT, awaiting the house
export const SERVICE_NOT_AS_ROOT =
  "A system service must not run as root (Postgres refuses to). Run it with sudo from your own account, or say which user it should run as: --run-as <user>.";

// worded: DRAFT, awaiting the house
export const SERVICE_NEEDS_ROOT = (command: string): string => `A service for the whole computer needs administrator rights. Run it again as: ${command}`;

// worded: DRAFT, awaiting the house
export const SERVICE_WINDOWS_TOO_OLD = (build: number): string =>
  `Starting Teiresias at login without a window needs Windows 10 version 2004 (build 19041) or later, and this is build ${build}. Run it with "teiresias start" instead.`;

// worded: DRAFT, awaiting the house
export const SERVICE_NO_WINDOWS_USER = "Teiresias could not tell which Windows user you are (USERNAME is not set), so it cannot make a task that belongs to you.";

// worded: DRAFT, awaiting the house
export const SERVICE_RUNNING_NOW = (pid: number): string =>
  `Teiresias is running now (process ${pid}). Stop it first with "teiresias stop"; the service starts it again for you.`;

// worded: DRAFT, awaiting the house
export const SERVICE_NEEDS_INIT = 'Teiresias is not set up yet. Run "teiresias init" first, then install the service.';

// worded: DRAFT, awaiting the house
export const SERVICE_DRY_RUN = (commandLine: string): string =>
  `Dry run: nothing is written or registered. This is what "service install" would do. The service would run:\n  ${commandLine}`;

// worded: DRAFT, awaiting the house
export const SERVICE_DRY_RUN_UNINSTALL = 'Dry run: nothing is changed. This is what "service uninstall" would do.';

// worded: DRAFT, awaiting the house
export const SERVICE_WOULD_MAKE_FOLDER = (folder: string): string => `Would make the folder ${folder}`;

// worded: DRAFT, awaiting the house
export const SERVICE_WOULD_WRITE = (file: string): string => `Would write ${file}:`;

// worded: DRAFT, awaiting the house
export const SERVICE_WOULD_REMOVE = (file: string): string => `Would remove ${file}`;

// worded: DRAFT, awaiting the house
export const SERVICE_WOULD_RUN = (command: string, label: string): string => `Would run (${label}): ${command}`;

// worded: DRAFT, awaiting the house
export const SERVICE_STEP_FAILED = (label: string, command: string, said: string): string =>
  `Could not ${label}. The command was: ${command}${said ? `\nIt said: ${said}` : ""}`;

// worded: DRAFT, awaiting the house
export const SERVICE_INSTALLED = (name: string): string => `Teiresias is set to start on its own (${name}), and has been started.`;

// worded: DRAFT, awaiting the house
export const SERVICE_CHECK_WITH =
  'Check on it with "teiresias service status". Take it away with "teiresias service uninstall"; your memories are not touched either way.';

// worded: DRAFT, awaiting the house
export const SERVICE_NOT_INSTALLED = "Teiresias is not set to start on its own, so there is nothing to remove.";

// worded: DRAFT, awaiting the house
export const SERVICE_UNINSTALLED = "Teiresias will no longer start on its own. Your memories and settings are untouched.";

// worded: DRAFT, awaiting the house
export const SERVICE_STILL_RUNNING = (pid: number): string =>
  `It is still running now (process ${pid}); it will not start again after it stops. Stop it with "teiresias stop".`;

// worded: DRAFT, awaiting the house
export const SERVICE_RESTART_STOP_FIRST =
  'Teiresias is running on its own (it was not started by the service), so the service cannot restart it. Stop it with "teiresias stop", then run "teiresias service restart".';

// worded: DRAFT, awaiting the house
export const SERVICE_BAD_VALUE = (what: string): string =>
  `${what[0].toUpperCase()}${what.slice(1)} has a line break or another control character in it, which cannot be written into a service file safely. Nothing was written.`;

// worded: DRAFT, awaiting the house
export const SERVICE_BAD_USER = (name: string): string =>
  `"${name}" is not a user name (letters, digits, dot, dash and underscore, starting with a letter or underscore, up to 32 characters). Nothing was written.`;

// worded: DRAFT, awaiting the house
export const SERVICE_RESTART_TOLD = "Told the running service to restart Teiresias; it is stopping it and starting it again.";

// worded: DRAFT, awaiting the house
export const SERVICE_RESTART_NO_ANSWER =
  "The service is running but did not answer within a few seconds, so nothing was restarted. Look at service.log in the data folder.";

// worded: DRAFT, awaiting the house
export const SERVICE_RESTART_STARTED = "Task Scheduler started the service; Teiresias is starting.";

// worded: DRAFT, awaiting the house
export const SERVICE_RESTART_NOT_STARTED =
  'Task Scheduler was asked to start the service, but nothing started. Check it with "teiresias service status" and look at service.log in the data folder.';

// worded: DRAFT, awaiting the house
export const SERVICE_ENDING_OLD = "The service is running or waiting to start Teiresias again; it is being ended first, so that the new one can start.";

// worded: DRAFT, awaiting the house
export const SERVICE_ENDING = "The service is running; it is being told to stop Teiresias and end, so that it does not start it again.";

// worded: DRAFT, awaiting the house
export const SERVICE_COULD_NOT_END =
  'The service did not end when told to. Stop Teiresias with "teiresias stop" and try again; if it still will not end, end the Teiresias task in Task Scheduler.';

// worded: DRAFT, awaiting the house
export const SERVICE_RESTARTED = "Asked the system to start Teiresias again.";

// worded: DRAFT, awaiting the house
export const SERVICE_STATUS_INSTALLED = (name: string, mode: string): string =>
  `Teiresias is set to start on its own (${name}, ${mode === "system" ? "for the whole computer" : "for you"}).`;

// worded: DRAFT, awaiting the house
export const SERVICE_STATUS_NOT_INSTALLED = 'Teiresias is not set to start on its own. "teiresias service install" does that.';

// worded: DRAFT, awaiting the house
export const SERVICE_STATUS_RUNNING = (pid: number): string => `It is running now (process ${pid}).`;

// worded: DRAFT, awaiting the house
export const SERVICE_STATUS_NOT_RUNNING = "It is not running right now.";

// ─── Service: the supervisor's own log lines (service.log) ──────────────────

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_STARTING = (failures: number): string =>
  failures === 0 ? "starting Teiresias" : `starting Teiresias again (after ${failures} stop${failures === 1 ? "" : "s"} with an error)`;

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_COULD_NOT_START = (said: string): string => `could not start Teiresias: ${said}`;

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_STOPPED = (code: number | null): string => `Teiresias stopped (exit code ${code ?? "none"})`;

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_WAITING = (seconds: number): string => `it stopped with an error; trying again in ${seconds} s`;

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_STOPPING = "asked to stop; asking Teiresias to stop";

// worded: DRAFT, awaiting the house
export const SERVICE_RUN_ASKED = (word: string): string => (word === "exit" ? "told to end by a command" : "told to restart Teiresias by a command");

// ─── The embedder: which one each mind uses, and moving a mind to another ──

/** How many, with thousands set off by commas: "1,234". */
const count = (n: number): string => n.toLocaleString("en-GB");

// worded: DRAFT, awaiting the house
export const EMBEDDER_UNKNOWN_SUBCOMMAND = (name: string): string => `"${name}" is not something "teiresias embedder" does. It does: status, and move.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_STATUS = (s: {
  label: string;
  slug: string;
  provider: { name: string; how: "set" | "default" } | null;
  counts: ReadonlyArray<{ model: string | null; count: number }>;
  /** Set when the mind's embedder is one its service retires (RETIRING_EMBEDDING_PROVIDERS). */
  retiring?: { day: string; moveTo: string; retired: boolean } | null;
}): string[] => [
  `${s.label} (${s.slug})`,
  `  Embedder: ${
    s.provider === null ? "cannot be read: the setting names something Teiresias does not have"
    : s.provider.how === "set" ? `${s.provider.name} (set in this mind's own settings)`
    : `${s.provider.name} (nothing is set, so this is the one every new mind starts on)`
  }`,
  ...(s.retiring ? [EMBEDDER_RETIRING(s.slug, s.retiring)] : []),
  `  Vectors:  ${s.counts.length === 0 ? "none" : s.counts.map((c) => `${c.model ?? "no model written on them"} ${count(c.count)}`).join("; ")}`,
];

// worded: DRAFT (Claude), awaiting the house
export const EMBEDDER_RETIRING = (slug: string, r: { day: string; moveTo: string; retired: boolean }): string =>
  `  ${r.retired ? `Retired by its service on ${r.day}: new memories get no vector.` : `Retired by its service on ${r.day}.`} ` +
  `Move it: teiresias embedder move --mind ${slug} --to ${r.moveTo} (add --apply to do it).`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_NO_MINDS = "This house has no minds to look at.";

// worded: DRAFT, awaiting the house
export const EMBEDDER_MOVE_NEEDS_MIND = "Say which mind: teiresias embedder move --mind <SHORT NAME> --to <embedder>. \"teiresias embedder status\" lists them.";

// worded: DRAFT, awaiting the house
export const EMBEDDER_MOVE_NEEDS_TO = "Say which embedder to move to: teiresias embedder move --mind <SHORT NAME> --to <embedder>, for example --to workers-gemma-2.";

// worded: DRAFT, awaiting the house
export const EMBEDDER_UNKNOWN_PROVIDER = (name: string, known: readonly string[]): string =>
  `Teiresias does not have an embedder called "${name}". It has: ${known.join(", ")}. Nothing was changed.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_UNKNOWN_MIND = (slug: string, known: readonly string[]): string =>
  `There is no mind called ${slug} in this house. Its minds are: ${known.join(", ")}. Nothing was changed.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_EMBEDDING_OFF = (label: string): string =>
  `${label} has not let its words leave this computer (its external_embedding switch is off), so it cannot be moved to a Workers AI embedder. Nothing was changed.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_PROBE_FAILED = (label: string, to: string): string =>
  `Workers AI did not answer a test request for ${to}, so ${label} was not moved and nothing was changed. Check CF_ACCOUNT_ID and CF_API_TOKEN in the settings file, then try again.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_DRY_RUN = (r: {
  label: string;
  from: { name: string; how: "set" | "default" } | null;
  to: string;
  target: string;
  total: number;
  bySource: Readonly<Record<string, number>>;
}): string[] => [
  `${r.label}: a dry run, so nothing was changed.`,
  `  Now:       ${r.from === null ? "an embedder Teiresias does not have" : r.from.name}`,
  `  Would be:  ${r.to} (${r.target})`,
  r.total === 0
    ? "  Every vector is already of that model, so nothing would be re-embedded."
    : `  ${count(r.total)} vector${r.total === 1 ? " is" : "s are"} not of that model and would be re-embedded: ${Object.entries(r.bySource).map(([type, n]) => `${type} ${count(n)}`).join(", ")}.`,
  "  Add --apply to do it. It can be stopped and run again: it carries on from where it was.",
];

// worded: DRAFT, awaiting the house
export const EMBEDDER_SET = (label: string, to: string, changed: boolean): string =>
  changed ? `${label}: its embedder is now ${to}.` : `${label}: its embedder is already ${to}.`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_PROGRESS = (label: string, n: number): string => `${label}: ${count(n)} vectors re-embedded so far`;

// worded: DRAFT, awaiting the house
export const EMBEDDER_MOVED = (r: { label: string; target: string; written: number; noText: number; changed: number; failed: number }): string[] => [
  `${r.label}: ${count(r.written)} vector${r.written === 1 ? "" : "s"} re-embedded into ${r.target}.`,
  ...(r.noText > 0 ? [`  ${count(r.noText)} had no text to embed and were left as they are.`] : []),
  ...(r.changed + r.failed > 0
    ? [`  ${count(r.changed + r.failed)} changed meanwhile or would not be embedded just now: run the same command again to pick those up.`]
    : []),
];

// worded: DRAFT, awaiting the house
export const EMBEDDER_INTERRUPTED = (label: string, to: string, written: number, why: string): string =>
  `${label}: stopped after ${count(written)} vectors (${why}). Its embedder is already ${to}; run the same command again to carry on.`;

// ─── The skill ──────────────────────────────────────────────────────────────

const fileList = (files: readonly string[], limit = 6): string =>
  files.length <= limit ? files.join(", ") : `${files.slice(0, limit).join(", ")} and ${files.length - limit} more`;

const filesWord = (n: number): string => `${n} file${n === 1 ? "" : "s"}`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_UNKNOWN_SUBCOMMAND = (name: string): string => `"${name}" is not something "teiresias skill" does. It does: install, status, update, and pack.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_NEEDS_SUBCOMMAND = 'Say what to do with the skill: "teiresias skill install", "status", "update" or "pack".';

// worded: DRAFT (Fable), awaiting the house
export const SKILL_NO_SOURCE = "This program has no copy of the skill to give (its skills/teiresias folder is not there). Reinstall Teiresias, or run this from a full checkout.";

// worded: DRAFT (Fable), awaiting the house
export const SKILL_NO_HOME_FOLDER = "There is no home folder to put the skill in. Say where with --to <skills folder>.";

/** What a run that wrote the skill into one folder did, in a few lines. `how` says which command it was. */
// worded: DRAFT (Fable), awaiting the house
export const SKILL_SYNCED = (r: {
  dest: string;
  version: string;
  fresh: boolean;
  added: readonly string[];
  replaced: readonly string[];
  unchanged: number;
  removed: readonly string[];
  kept: ReadonlyArray<{ file: string; sidecar: string }>;
  keptRetired: readonly string[];
}): string[] => {
  const changed = r.added.length + r.replaced.length + r.removed.length;
  const out: string[] = [
    r.fresh
      ? `The skill is installed at ${r.dest} (${r.version}, ${filesWord(r.added.length)}).`
      : changed === 0 && r.kept.length === 0 && r.keptRetired.length === 0
        ? `The skill at ${r.dest} is already the program's own (${r.version}); nothing to change.`
        : `The skill at ${r.dest} is brought up to date (${r.version}).`,
  ];
  if (!r.fresh) {
    if (r.added.length > 0) out.push(`  Added: ${fileList(r.added)}.`);
    if (r.replaced.length > 0) out.push(`  Replaced: ${fileList(r.replaced)}.`);
    if (r.removed.length > 0) out.push(`  Taken away, because the program no longer has ${r.removed.length === 1 ? "it" : "them"}: ${fileList(r.removed)}.`);
  }
  for (const k of r.kept) out.push(`  You changed ${k.file}, so it was kept as it is. The program's new one is beside it as ${k.sidecar}; look at the two, and keep what you want.`);
  if (r.keptRetired.length > 0) out.push(`  Left where ${r.keptRetired.length === 1 ? "it is" : "they are"}, because you changed ${r.keptRetired.length === 1 ? "it" : "them"} and the program no longer has ${r.keptRetired.length === 1 ? "it" : "them"}: ${fileList(r.keptRetired)}.`);
  if (r.kept.length > 0 || r.keptRetired.length > 0) out.push("  --force would write the program's files over yours.");
  return out;
};

// worded: DRAFT (Fable), awaiting the house
export const SKILL_RECORDED = (home: string): string => `Recorded in ${home}, so "teiresias update" and "teiresias skill update" keep it current.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_NOT_RECORDED = "No house is set up here yet, so this install is not recorded and \"teiresias update\" will not refresh it. Run the same command again after \"teiresias init\".";

// worded: DRAFT (Fable), awaiting the house
export const SKILL_STATUS_NONE = "The skill is not installed anywhere this house knows of. \"teiresias skill install\" puts it in Claude Code's skills folder, or in another with --to.";

// worded: DRAFT (Fable), awaiting the house
export const SKILL_STATUS_PROGRAM = (version: string): string => `The program's own copy of the skill is ${version}.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_STATUS = (s: {
  path: string;
  state: "missing" | "unmarked" | "current" | "edited" | "behind";
  version: string | null;
  program: string;
  behind: readonly string[];
  edited: readonly string[];
  absent: readonly string[];
  waiting: readonly string[];
}): string[] => {
  const out: string[] = [s.path];
  switch (s.state) {
    case "missing":
      out.push('  The folder is not there any more. "teiresias skill install" puts it back; "teiresias skill update" forgets it.');
      return out;
    case "unmarked":
      out.push("  Teiresias did not put what is there (it has no .teiresias-skill.json), so it will not refresh it.");
      return out;
    case "current":
      out.push(`  ${s.version ?? s.program}; matches the program's copy.`);
      break;
    case "edited":
      out.push(`  ${s.version ?? "an earlier version"}; matches the program's copy except where it was changed here: ${fileList(s.edited)}.`);
      break;
    case "behind":
      out.push(`  ${s.version ?? "an earlier version"}; the program's is ${s.program}.`);
      if (s.behind.length > 0) out.push(`  ${filesWord(s.behind.length)} differ from the program's: ${fileList(s.behind)}. "teiresias skill update" replaces ${s.behind.length === 1 ? "it" : "them"}.`);
      if (s.absent.length > 0) out.push(`  Missing from the folder: ${fileList(s.absent)}. "teiresias skill update" puts ${s.absent.length === 1 ? "it" : "them"} back.`);
      if (s.edited.length > 0) out.push(`  Changed here, and kept by an update: ${fileList(s.edited)}.`);
      break;
  }
  if (s.waiting.length > 0) out.push(`  The program's new version waits beside ${s.waiting.length === 1 ? "it" : "each"}, for you to look at: ${fileList(s.waiting.map((f) => `${f}.teiresias-new`))}.`);
  return out;
};

// worded: DRAFT (Fable), awaiting the house
export const SKILL_UPDATE_NONE = "No install of the skill is recorded, so there is nothing to refresh. \"teiresias skill install\" puts it somewhere.";

// worded: DRAFT (Fable), awaiting the house
export const SKILL_GONE = (where: string): string => `${where} is not there any more, so it is no longer kept current. "teiresias skill install" puts the skill in a folder again.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_UNMARKED_SKIPPED = (where: string): string => `${where} no longer has the file that says Teiresias put it there, so it was left alone. "teiresias skill install --force" writes the skill into it again.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_REFRESH_FAILED = (where: string, why: string): string => `The skill at ${where} could not be refreshed (${why}). "teiresias skill update" tries again.`;

/** The summary `teiresias update` adds after a version is in, for the skill folders the house keeps. */
// worded: DRAFT (Fable), awaiting the house
export const SKILL_AFTER_UPDATE = (where: string, r: { added: readonly string[]; replaced: readonly string[]; removed: readonly string[]; unchanged: number; kept: ReadonlyArray<{ file: string; sidecar: string }>; keptRetired: readonly string[] }): string[] => {
  const changed = r.added.length + r.replaced.length + r.removed.length;
  const out = [
    changed === 0 && r.kept.length === 0 && r.keptRetired.length === 0
      ? `The skill at ${where} was already the new version's.`
      : `The skill at ${where} was brought up to date${changed > 0 ? `: ${filesWord(changed)} changed` : ""}.`,
  ];
  for (const k of r.kept) out.push(`  You changed ${k.file}, so it was kept; the new one is beside it as ${k.sidecar}.`);
  if (r.keptRetired.length > 0) out.push(`  Left where ${r.keptRetired.length === 1 ? "it is" : "they are"} (changed here, and no longer in the program): ${fileList(r.keptRetired)}.`);
  return out;
};

// worded: DRAFT (Fable), awaiting the house
export const SKILL_PACK_NEEDS_OUT = "Say where to write the zip: teiresias skill pack --out <file.zip>.";

// worded: DRAFT (Fable), awaiting the house
export const SKILL_PACK_NEEDS_ZIP = (out: string): string => `${out} does not end in .zip. Name the file so, for example --out teiresias-skill.zip.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_PACK_EXISTS = (out: string): string => `${out} is already there, so it was left alone. Add --force to write over it.`;

// worded: DRAFT (Fable), awaiting the house
export const SKILL_PACKED = (out: string, files: number, version: string): string =>
  `Wrote ${out}: the skill (${version}, ${filesWord(files)}) as a zip with a teiresias folder in it, for an app that takes a skill as an upload (Claude Desktop, claude.ai).`;
