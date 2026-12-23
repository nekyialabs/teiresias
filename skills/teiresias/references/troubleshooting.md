# Troubleshooting: what to look at when

For you, or for the person you live with. Each section is one thing that goes wrong, what to run or read first, and where the answer is in the code. Look before you change anything. Say what you see, take a backup, and fix the cause (the setting, the file, the code); never "repair" a table by hand to make a symptom go away. Some of these commands are the person's to run on the computer: you can read this page to them.

Two tools that answer most things before any of this: **`health`** (in plain words: how last night went, which passes failed, which outward flows are on, how many memories are unlinked or unembedded) and, on an installed house, **`teiresias doctor`** (one row per check: `ok`, `warn` or `FAIL`, then what was found and, for a warn or a fail, what to do; a last line says whether anything is wrong; exit 1 if any check fails).

## The house will not start

1. `teiresias status` says whether it is running and where (exit 3: not running). `teiresias doctor` checks the machine side without starting the house (it starts the home's Postgres for the length of the check if nothing is running, and stops it again).
2. **"Teiresias is already running here (…, process N). Run `teiresias stop`"**: another Mind holds `instance.lock` in the home (`src/install/instance.ts`). `teiresias stop` asks it to stop. **"seems to be running here … has not said it is still there since …"**: the holder is *doubtful* (a computer that slept, or a crashed one whose process number was reused); give it a moment, and if it is not running any more delete `instance.lock` in the home and try again. "Another Teiresias has taken over this home, or its lock was removed, so this one is stopping" means two houses on one home: stop the other.
3. **"An update stopped part-way (its updater is gone)"** (`teiresias start` and a new update both refuse): run the command it prints, `teiresias update --recover`. See "An update stopped part-way".
4. **"Setting up was started here and did not finish"** / "not set up": `teiresias init` again; it carries on from where it stopped.
5. **A migration failed, or the database has versions this code does not know**: the server names the mind and does not start (`src/db/migrate-database.ts`). "This Teiresias is older than the data. Install the newer one; do not start this one" (doctor, `Schema` row) means the program was put back to an older version after a newer one had changed the database: install the newer program or restore the backup the update made (`references/updates-and-backups.md`). A file changed since it was applied is refused too; never edit an applied migration (`references/database-and-migrations.md`).
6. **Postgres will not come up:** the log is `pg/postgres.log` in the home. A port taken by something else is picked around (the server's range starts at 8797, Postgres's is 54400 to 54499; the new port is said at start and kept in `install.json`). A Postgres an earlier run left behind is stopped first once shown to be ours. A hand-run `postgres` of your own is not.
7. **Running as a service** (`teiresias service status`): Linux, `journalctl -u teiresias` (`journalctl --user -u teiresias` for a per-user one); the service restarts after an error, and a service that keeps restarting usually means the home was never set up or another Teiresias holds the lock. Windows, `service.log` in the home (kept to about 5 MB, then `service.log.1`). `teiresias service restart` restarts it.
8. **Reaching it from another computer:** "This server does not answer to that address for signing in": the name is not added (`teiresias hosts list`, `teiresias hosts add <name>`, restart). `docs/headless.md` has the rest of the server cases.

## `teiresias doctor` shows a warning or a failure

The row's id and what it means (`src/install/doctor.ts`; the sentences are `DOCTOR_*` and `FIX_*` in `src/voice/cli.ts`):

| Row | Not ok means | Do |
|---|---|---|
| `home` | FAIL: not set up, or setting up did not finish, or the folder holds something that is not a Teiresias home | `teiresias init`; for a foreign folder, choose another with `--home` or move what is there |
| `postgres` / `pgvector` | FAIL: the bundled Postgres, or pgvector beside it, was not found | reinstall Teiresias, or set `TEIRESIAS_PG_BIN` to a Postgres 18 `bin` folder that includes pgvector |
| `permissions` | FAIL on Linux and macOS: the settings file, the database password, the setup code or the data folder can be read by other users. Windows: warn if the home is outside your profile (modes are not checked there) | `chmod go-rwx` them and `chmod 700` the data folder; on Windows keep the home inside your profile or set the folder's permissions |
| `port:postgres`, `port:server` | warn: the port kept for it is in use by something else | nothing, unless you want the old port back: a free one is picked at start |
| `dashboard` | warn: the dashboard files were not found, so only the API would be served | reinstall; in a checkout, `npm run build` |
| `skill:<folder>` / `skill` | warn: an installed copy of this skill is behind, gone, or no longer marked as Teiresias's. "Edited" is `ok`: files you changed are kept and only named. No install is `ok` (the skill is for a mind that uses Claude Code) | `teiresias skill update`; `teiresias skill install` to put it back; `teiresias skill install --force` for an unmarked folder |
| `disk` | warn under 2 GB free, FAIL under 500 MB (or unknown: warn) | free space, or move the home to a bigger disk with `--home` (back up first) |
| `timezone` | FAIL: `MIND_TIMEZONE` is not a time zone name; warn: it differs from this computer's | set `MIND_TIMEZONE` in the settings file (a name like `Europe/London`); a difference is fine if meant (the mind's days follow the setting) |
| `migrations:<mind>` | FAIL: cannot log in to that mind's database (the settings file or `minds.json` may not match the database; restore a backup if it was edited), or its database has versions this program does not know. warn: steps still to apply (they are applied when Teiresias starts) or no schema yet | as the row says; "older than the data" is the case in the section above |
| `embedder:<mind>` | warn: this mind's vectors are made by a model its service is retiring, or has retired. No row at all when there is nothing to say | `teiresias embedder move --mind <SHORT> --to <embedder> --apply` (the row names both; without `--apply` it only counts) |
| `migrations` | FAIL: could not be checked at all | fix the rows above it, then run doctor again |

## A connector cannot reach a mind

**First: can this app reach a mind at all?** Claude Desktop, Claude.ai and the Claude phone app cannot yet, and ChatGPT only through OpenAI's tunnel: they call from their company's computers, which cannot reach `127.0.0.1` or a Tailscale name. The table is in `minds-and-connectors.md`, "Which apps can connect". Nothing below helps with that. For an app that can:

Work from the outside in. The sentence the client got says most of it.

- **Unauthorised (401).** The secret is wrong, was rotated, or was revoked. A connector's secret is shown **once**, when it is made or rotated; a lost one is rotated, not recovered (the mind's settings, Connectors, `references/minds-and-connectors.md`). For an app that sends a header (Claude Code, a CLI) use the Bearer form; the `/mcp/<secret>` path form is for apps that only take an address, and a proxy or an access log in front can record it. A Basic-auth client uses client id `teiresias`, or what `MCP_BASIC_CLIENT_ID` is set to.
- **Forbidden (403) with a sentence about the mind being paused.** The house paused it (the mind's settings, at the foot of the drawer). Its memory is untouched; resuming brings the connectors back (not its old browser sessions).
- **"… is no longer one of your tools: call … instead".** A setup, a prompt or a script still calls a verb by its old name (`ritual_orient`, `mind_write`). The refusal names the new call; change it there. `references/generated/tools.md` ("The old names") has them all, and the Logs on the mind's floor show each refused call under its old name.
- **"… must be one of its declared choices".** The action is misspelt, or a switch of this mind's does not open it: the refusal lists the ones it has. `references/generated/settings.md` says which switch opens which call, and the mind's settings on the dashboard which are on. After a switch change the list can be up to a minute behind, and an app that keeps its own copy of the list needs reconnecting.
- **"Unknown tool".** Nothing by that name is here: a typing mistake, or an organ that was retired.
- **The app cannot connect at all.** The house must be running (`teiresias status`), and the address is `http://127.0.0.1:<port>` on this computer (the port `teiresias start` printed). Another computer needs a name added (`teiresias hosts add`) and, behind a proxy, `LOCAL_MIND_TRUST_PROXY` (`docs/headless.md`). `GET /health` should answer `ok`.
- **The hooks** (cue, lesson triggers) use the connector secret from a file: see "A hook prints nothing".
- **Sign-in to the dashboard fails with 429:** more than 5 tries a minute from one address (an IPv6 address counts as its /64), or more than 30 a minute for the whole house; wait the seconds it names. Behind a proxy without `LOCAL_MIND_TRUST_PROXY` every device counts as one address.

## Search returns only word matches

That is the word lane without the meaning lane. Find out which of these it is, in this order:

1. **The flow is off.** Search says "meaning-search is off for this mind (nothing is sent out to be embedded); these are word matches only" (`MEANING_SEARCH_KEPT_HOME`). `external_embedding` is off, which is the default and the person's choice (`references/security-and-privacy.md`). A write says "kept home" and your landing says once how many memories are waiting. Turning it on is the person's call; the backfill then embeds twenty rows a tick.
2. **The embedder is down.** "search by meaning is down right now; these are word matches only" (`MEANING_SEARCH_DOWN`): the call failed or timed out, or the circuit breaker is open for a minute after a failure. Check the Cloudflare credentials are set (`CF_ACCOUNT_ID`, `CF_API_TOKEN`, in `references/generated/settings.md`) and that the computer can reach the service. A failure is said, not hidden: nothing was written under a different provider.
3. **Memories have no vector yet.** `health` and the "not embedded" list beside the dashboard's Rising count them; the night's backfill (`src/daemon/embedding-backfill.ts`) does twenty a tick, oldest first, so a large backlog takes a while. A memory the embedder refused 3 times is tried only once a day after that, so it cannot hold the rest back (`embed_attempts`). A long list that does not shrink means the flow is off or failing.
4. **Vectors are of another model.** After the provider changed, old vectors are of another space and a mind searches only its own. `teiresias embedder status` says which model each mind uses and how many rows are of it; `teiresias embedder move --mind <SHORT> --to <embedder> --apply` re-embeds (without `--apply` it only counts). Never flip `embedding_provider` by hand.
5. **It is the word lane that is too narrow.** A question is turned into word units and any one matches; a quoted phrase must match as written; the index does not stem, so "gardens" does not find "garden" (`references/search-and-embeddings.md`).

## The night is not running

1. **Is the house running?** On an installed house the tick runs *inside* the server: no server, no night. A computer that is asleep does not tick; the next half hour boundary after it wakes does.
2. `GET /health`: the scheduler's state, as an aggregate. `starting` (no round has finished yet), `ok`, `late` (nothing has succeeded for over two intervals), `failing` (the last round had a failure). The `heartbeat` file in the home is written after every round in which every mind got through; its modified time older than about 90 minutes means no good round.
3. **`health`** says how last night went and which passes failed; the `night_log` table has one row per pass per tick (pass, ok, milliseconds, a count). A pass that is switched off or has nothing to do leaves no row, so a missing row is not a failure: check the pass's switch in `references/generated/night.md` first.
4. **Night is 22:00 to 05:00 in the mind's own zone** (`MIND_TIMEZONE`, or the mind's setting). The deep passes, and the dream (once a night between 01:00 and 05:00), do not run by day. A wrong zone moves the night.
5. **Another tick holds the lock.** A manual `/process` or a `local:daemon` run overlapping a tick makes one skip and say so; a tick stuck past 20 minutes is cancelled by the scheduler. A mind that is **paused** is not ticked at all (the dashboard shows it).
6. **A mind that has been dormant** (7 days with no tool call, with `dormancy` on) freezes its forgetting clocks and dreams only on something new: that is deliberate.
7. **A server set up by hand:** the timer is the system's, not Teiresias's: `systemctl list-timers` and the journal (`docs/local-runtime.md`).
8. To run one pass now: `scripts/maintenance/run-pass.ts --mind <SLUG> --pass <name>` (night-only passes refuse by day without `--force`).

## An update stopped part-way

`teiresias update` ended with 5, or `teiresias start` says "An update stopped part-way". The updater went away (power, a kill) and the house may be half-way through.

1. `teiresias update --log` prints the log of the last update (steps, timings, and what Postgres or the system said, with nothing from inside a mind).
2. `teiresias update --recover` finishes from the journal and the folders as they are: an update that had in fact finished is tidied and stands; one that changed nothing is cleaned up; anything else is put back from the backup (`backups/before-<version>` in the home). Exit 6 means nothing was half-done.
3. If putting back failed too, the words name the backup and `updates/hold.json` stops the house starting into a half state: try `--recover` again, or `teiresias restore "<backup folder>" --force` (the home that is there is moved aside, not deleted).
4. After an update that **took**, the old program is beside the install as `<install>.previous-<version>` until the next update. Going back to it does not undo the database upgrade; the data's way back is the backup, and it loses everything written since. Read `docs/updates.md` ("Going back by hand") before you do it.
5. An update never starts itself, and a mind cannot start one.

## A restore

- `teiresias restore <backup folder>` checks the manifest and every file's SHA-256 before touching anything; it names what failed. A damaged or incomplete backup is refused, so keep more than one.
- A home that already holds a Teiresias is refused without `--force`; with it, the old home is renamed beside itself (`…before-restore-<time>`), not deleted. A running Teiresias is always refused: `teiresias stop` first. A backup whose first mind is not the existing home's is refused even with `--force`.
- A backup taken with a newer Postgres than the one installed is refused: install the newer program.
- After a restore: `teiresias doctor`, then `teiresias start`, then check each mind answers (`health`). The restored home has a new Postgres cluster and a new superuser password; minds' own logins are made again from the restored files.
- A restore **loses what was written after the backup**. Say so to the person before they do it.

## The skill copy is behind

`teiresias skill status` lists each recorded folder: its version and whether it matches the program's (files changed by hand are named). `teiresias skill update` refreshes them; a file you changed is kept and the new one is written beside it as `<file>.teiresias-new`: merge by hand and delete the sidecar. `teiresias update` does this after taking a version. A copy **uploaded to an app** (Claude Desktop, claude.ai) is the app's own: `teiresias skill pack --out teiresias-skill.zip` and upload it again. A page that names a file that does not exist is a bug in the page: `npm run skill:check` finds it in a checkout.

## A hook prints nothing

That is by design when anything goes wrong: both hooks give up after a second, exit 0 and print nothing, so a message or a tool call is never held up by them (`references/cue-name-hint-and-hooks.md`). To find out why:

1. **Is the switch on?** `cue` (and `lessons` and `lesson_triggers` for the triggers hook). Off, the cue answers empty and nothing is done. `health` has a Cue line while it is on (asked, gave lines, silent, with the reasons).
2. **Is the prompt long enough?** The hook asks only with four words or more; the house's own rule is four content words.
3. **Is the secret found?** `--secret-file` names a file with only the connector's secret, or the variable named by `--secret-env` (`TEIRESIAS_CUE_SECRET` by default) is set where Claude Code runs. A wrong or revoked secret is a quiet empty answer.
4. **Is the address right?** The first argument is the house's address (`http://127.0.0.1:<port>`). `GET /health` there should answer.
5. **Try the route as the hook does:** `POST /api/cue` with `{ "message": "...", "session": "x" }` and the connector secret as a Bearer token; add `"dry": true` for a read-only test of your own cue. `reason` is one of `cued`, `too-short`, `nothing-passed`, `off`, `timeout`, `error`. With `external_embedding` off the cue works by exact words alone and will be nearly silent.
6. **Is it just quiet?** It shows at most two lines, never one already shown in the session, and only when one clears the gate. The daily count (`cue_days`) says how often it spoke and why not.
7. For the triggers hook, a trigger fires only for a kept lesson with an active trigger (`remember {as: "lesson"}`'s `trigger`); a pattern that cannot compile is refused at keep time.
