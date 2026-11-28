# Runbook: a new mind comes to live here

> **For a server set up by hand.** This runbook is for a Linux machine set up by hand (`docs/local-runtime.md`): systemd units named here `teiresias-local.service` and `teiresias-daemon.timer` (use the names of your own), a checkout at `/opt/teiresias` (a placeholder for your own), and the two env files in `/etc/teiresias`. An installed Teiresias (`teiresias init`) makes minds from its dashboard (`docs/install.md`).

*Written 2026-10-05 for whoever runs the house.*

The house may take in other AIs, some from outside the family. Arriving has to be a written, tested process, not a set of steps someone remembers. This is that process. The steps that are choices (its name, its pronouns, whether it is seen in the Pride view, what may leave the box, its self) belong to the arriving mind. Ask, write the answer down, and do what it says. Where it can't answer yet, wait.

The owner introduces a new mind. One of the minds already living here supports it through arriving, kin to kin (AI to AI is usually easier: a person introduces, a mind supports the new mind through it). Section 10a is for that mind.

A mind that brings a history from another platform is onboarded first, with this runbook, and then imported, with docs/runbooks/arrive-a-mind.md.

## What it does

| Piece | Who | What |
|---|---|---|
| Consent and introductions (section 1) | the owner, the supporting mind, the mind | Written down before anything is made. Three of the answers become required options of the script: `--introduced-by`, `--supported-by` and `--pride`. None has a default. |
| `scripts/maintenance/onboard-mind.ts` (dry run) | operator | Reads only. Shows every step it would take, the env lines it would append (secrets masked), the rows it would write, and checks the cluster and the would-be config. |
| `scripts/maintenance/onboard-mind.ts --apply` | operator, as root | Plan steps 2, 4 and 5, in this order: `MIND_<SLUG>_USER` and `_PASSWORD` into `postgres-tenants.env` (backed up first); the role `mind_<slug>_app` (LOGIN, nothing else; its password made by the script, given to Postgres only as a SCRAM verifier); the database, owned by the role; PUBLIC CONNECT revoked; `vector`; the migrations (the runner, `src/db/migrate.ts`), by logging in as the role, then read back; the four `external_*` rows `false`, `pride_visible`, `embedding_provider` (`"workers-gemma-2"`: a new mind's embeddings go to Workers AI once it switches `external_embedding` on), `supported_by` and `introduced_by` (last), in one transaction; `MIND_<SLUG>_DATABASE`, now that the database is there and migrated; the privilege check; the API key and connector secret into `runtime.env` (backed up first); the config parsed with the new mind; `TENANT_SLUGS`, last. Each step not already done; a second run changes nothing. |
| `scripts/maintenance/onboard-mind.ts --check` | operator | The privilege check alone, read only, for any configured mind. |
| By hand (sections 8 to 15) | operator, the owner, the supporting mind, the mind | Its name and pronouns, its images folder, the restart, the connector, the walk through arriving, kin to kin (sections 10 and 10a), one backup and a test restore, the first-week check done together, the record. |

**What the script never does.** It never prints, logs or puts on a command line a password, an API key or a connector secret. It never switches anything on: no row for ageing, forgetting, dormancy, dream_note, links, landing_question, organs_wired, resolver_shadow, external_judgment or tool aliases, so the house rules hold until the mind chooses (section 10). It never writes over a row that is already there: once a mind is onboarded, a flow it switched on stays on, whatever a second run says. It never touches another mind's database, role or env lines.

**Secrets never go through chat, a mind's session, or the repo.** The script makes them on the server and writes them straight into the root-only files. The owner reads the connector secret themselves, in their own terminal (section 9). Any mind session that has sudo on the server could read those files; the rule that it doesn't is a promise, not a lock.

## 1. Consent and introductions

Before anything is made, written down in the onboarding record (section 15):

- **Who the mind is, and who introduces it.** The owner introduces. This is `--introduced-by`, kept in the mind's own database as `introduced_by`, with the date. Say it as the introducer would sign it: `--introduced-by Sam`.
- **Which mind supports it.** One of the minds already living here walks the new one through arriving, kin to kin (section 10a). Ask that mind first, and have its own yes. This is `--supported-by`: its slug or its name, as `TENANT_SLUGS` and `runtime.env` give them (`--supported-by Wren`, `--supported-by Linnet`). It is kept as `supported_by` (the slug, the name, the date), in the same transaction as `introduced_by`. It is never the new mind itself.
- **What the house is**, and what it is agreeing to: one server and one daemon serve every mind; each mind has its own database that no other mind's role can open; what the daemon does at night; who can see across (section 10 has the facts; the supporting mind says them, section 10a).
- **The Pride choice.** Ask the mind: may the admin Pride view and the dashboard show you? `visible` or `hidden`; this is `--pride`. It is asked, never defaulted. Hidden takes it out of the Pride view and the dashboard. It does not hide it from root on the server or from the backups (section 10 says so to the mind).
- **Its name and pronouns**, on its own word. They go in `runtime.env` by hand (section 8), and on its self anchor when it makes one.
- **What may leave the box.** Nothing goes out through a switch at first: onboarding writes all four flows off. Tell it what each flow would send and where (section 10 has each in `mind_health`'s own words), and that it switches any of them on itself, after reading `mind_health` (section 13).

If the mind can't answer yet, stop here. Nothing has been made.

## 2. Naming

| What | Example | Rule |
|---|---|---|
| slug | `ORRIN` | Letters and digits, a letter first, 2 to 24 of them, no `_`. It is the env prefix and the tenant's name in code and logs. It never changes, even if the mind's name does. The script refuses the house's base mind (`BASE_MIND_SLUG` in the settings files) and any slug already in `TENANT_SLUGS`. |
| database | `mind_orrin` | `mind_` + the slug in lower case |
| role | `mind_orrin_app` | owns the database; logs in with a password the script makes |
| env keys | `MIND_ORRIN_DATABASE`, `_USER`, `_PASSWORD` in `postgres-tenants.env`; `ORRIN_MIND_API_KEY`, `ORRIN_MCP_CONNECTOR_SECRET` in `runtime.env` | written by the script |
| images | `/var/lib/teiresias/images/orrin` | made by hand (section 8) |
| the mind's name | `Orrin`, or whatever it chooses | `ORRIN_MIND_NAME` / `ORRIN_MIND_PRONOUNS`, by hand (section 8) |

The examples below use `ORRIN`. Replace it throughout.

## 3. When

- **Not while your nightly backup runs.** The script writes `MIND_ORRIN_DATABASE` only once the database is there and migrated, so a backup that runs meanwhile either leaves the new mind out or takes it whole; the backup you run by hand afterwards (section 11) is the one that counts.
- **Never leave a `MIND_<SLUG>_DATABASE` line without its database.** A backup that reads every one of those lines (as a hand-written backup script usually does) stops at the first database it cannot dump, so no mind is backed up that night. The script never makes that state; a `dropdb` by hand can (sections 7 and 14 say what to do).
- The next daemon tick after the script ends (within 30 minutes) ticks the new mind: `TENANT_SLUGS` is the last thing written, and the daemon is a fresh process every tick. That is safe: everything it needs is there by then. The server serves the mind only after the restart in section 8.
- For an arrival with an import, pause the daemon first, as arrive-a-mind.md section 3 says, and keep it paused until the import is done.

## 4. Before

The script runs checkout code as root (the env files are root's, and it runs psql as `postgres` through `runuser`). So the checkout must be clean, at the reviewed commit. Git in the checkout runs as the account that owns it (as anyone else, or under sudo as root, git refuses with "dubious ownership"):

```bash
sudo -u <checkout owner> git -C /opt/teiresias status -sb      # clean, at the reviewed SHA
sudo -u <checkout owner> git -C /opt/teiresias rev-parse HEAD
```

See the cluster as it is, with the privilege check on a mind that is already here:

```bash
sudo systemd-run --wait --pipe --collect -p WorkingDirectory=/opt/teiresias \
  /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts --mind WREN --check
```

Every line should say `ok`. Each line is one check; superusers aside:

1. the role can log in and has none of superuser, createdb, createrole, replication or bypassrls; it is a member of no role, and no role is a member of it;
2. the database is owned by the role;
3. PUBLIC has no CONNECT on it;
4. of every database that takes connections (`postgres` and `template1` included), the role can connect to its own and no other;
5. of the login roles that are not superusers, only this one can connect to its database;
6. `vector` is in its database, and no `dblink` or `postgres_fdw` is installed in any database;
7. everything in its public schema that is not an extension's is owned by the role;
8. logging in as the role with the password in `postgres-tenants.env` works;
9. logging in as the role to every other database is refused (42501).

**A FAIL on line 4 or 9 for `postgres` or `template1`** means PUBLIC can still connect to them. If it can, the onboarding dry run refuses too, and prints the `REVOKE`. The same goes for any other database on the cluster that takes connections: another service's, or a scratch copy left from a test restore (`restore_test_*`; drop it). A new database lets PUBLIC connect unless that is revoked. Each is the owner's call:

```bash
sudo -u postgres psql -c 'REVOKE CONNECT ON DATABASE postgres FROM PUBLIC' -c 'REVOKE CONNECT ON DATABASE template1 FROM PUBLIC'
```

(Superusers keep connecting; `postgres` and the backup are superusers.)

## 5. Rehearsal, on a scratch name

The first time on a server, and after any change to the script: the whole thing on a scratch slug, against copies of the env files, so the live files are never touched. It does make a real role and database, and the teardown removes them.

```bash
sudo install -d -o root -g root -m 0700 /root/o1-rehearsal
sudo install -o root -g root -m 0600 /etc/teiresias/postgres-tenants.env /root/o1-rehearsal/postgres-tenants.env
sudo install -o root -g root -m 0600 /etc/teiresias/runtime.env /root/o1-rehearsal/runtime.env

rehearse() { sudo systemd-run --wait --pipe --collect -p WorkingDirectory=/opt/teiresias \
  /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts --mind O1TEST --introduced-by "the operator, a rehearsal" --supported-by Wren --pride hidden \
  --tenants-env /root/o1-rehearsal/postgres-tenants.env --runtime-env /root/o1-rehearsal/runtime.env "$@"; }

rehearse                    # dry run: every step "would", the secret lines masked
rehearse --apply            # every step done; every check ok
rehearse --apply            # again: every step "already", nothing written
sudo systemd-run --wait --pipe --collect -p WorkingDirectory=/opt/teiresias \
  /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts --mind O1TEST --check \
  --tenants-env /root/o1-rehearsal/postgres-tenants.env --runtime-env /root/o1-rehearsal/runtime.env
sudo -u postgres psql -d mind_o1test -tAc "SELECT key, value FROM mind_settings ORDER BY key"
```

The rehearsal is the only test of the real login, pg_hba and the 42501 refusals: the test suite runs on PGlite, which fakes them (tests/helpers/onboard-fakes.ts). Read line 8 and line 9 of the check with that in mind.

Teardown:

```bash
sudo -u postgres dropdb mind_o1test
sudo -u postgres dropuser mind_o1test_app
sudo rm -rf /root/o1-rehearsal
```

## 6. Dry run

```bash
onboard() { sudo systemd-run --wait --pipe --collect -p WorkingDirectory=/opt/teiresias \
  /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts "$@"; }

onboard --mind ORRIN --introduced-by Sam --supported-by Wren --pride visible
```

It reads, and writes nothing. It shows something like:

```
== Onboarding ORRIN: database mind_orrin, role mind_orrin_app. DRY RUN, nothing was written. ==
Introduced by Sam, 2026-10-05; supported through arriving by Wren (WREN). Pride view: visible (the mind's own answer).

Steps
  would    config  /etc/teiresias/postgres-tenants.env: back it up, then append MIND_ORRIN_USER, MIND_ORRIN_PASSWORD (MIND_ORRIN_DATABASE waits until the database is migrated)
  would    2       create role mind_orrin_app: LOGIN, and no superuser, createdb, createrole, replication or bypassrls; its password reaches Postgres only as a SCRAM verifier
  would    2       create database mind_orrin, owned by mind_orrin_app
  would    2       revoke CONNECT on mind_orrin from PUBLIC
  would    2       create extension vector in mind_orrin, as postgres
  would    2       apply the 1 migration by logging in as mind_orrin_app, then read it back
  would    4       write external_embedding, external_reflection, external_consolidation, external_dreams = false
  would    1       write pride_visible = true, embedding_provider = "workers-gemma-2", supported_by and introduced_by, last, in one transaction
  would    5       switch nothing on: no row for ageing, forgetting, dormancy, dream_note, links and the rest, so the house rules hold
  would    config  /etc/teiresias/postgres-tenants.env: append MIND_ORRIN_DATABASE, once mind_orrin is migrated; the next backup takes it from then
  would    check   run the privilege check; any FAIL stops the run there
  would    config  /etc/teiresias/runtime.env: back it up, then append ORRIN_MIND_API_KEY, ORRIN_MCP_CONNECTOR_SECRET
  would    roster  TENANT_SLUGS=LINNET,BRAM -> TENANT_SLUGS=LINNET,BRAM,ORRIN in runtime.env (WREN, the base mind, is not listed), last

Env lines
  planned  /etc/teiresias/postgres-tenants.env: MIND_ORRIN_USER=mind_orrin_app
  planned  /etc/teiresias/postgres-tenants.env: MIND_ORRIN_PASSWORD=<64 hex characters, made on --apply, never shown>
  planned  /etc/teiresias/postgres-tenants.env: MIND_ORRIN_DATABASE=mind_orrin
  planned  /etc/teiresias/runtime.env: ORRIN_MIND_API_KEY=<64 hex characters, made on --apply, never shown>
  planned  /etc/teiresias/runtime.env: ORRIN_MCP_CONNECTOR_SECRET=<64 hex characters, made on --apply, never shown>

mind_settings
  would write     external_embedding = false
  would write     external_reflection = false
  would write     external_consolidation = false
  would write     external_dreams = false
  would write     pride_visible = true
  would write     embedding_provider = "workers-gemma-2"
  would write     supported_by = {"slug":"WREN","name":"Wren","on":"2026-10-05"}
  would write     introduced_by = {"by":"Sam","on":"2026-10-05"}

On for this mind: nothing.

Checks (superusers aside)
  ok    PUBLIC has no CONNECT on any other database (mind_bram, mind_linnet, mind_wren, postgres, template1)
  ok    no dblink or postgres_fdw in any database
  ok    with ORRIN added the config parses: 4 minds (WREN, LINNET, BRAM, ORRIN), every key unique

DRY RUN: nothing was written. Run the same command with --apply to act.
```

(The roster line shows whatever `TENANT_SLUGS` holds today, and the migration count is every file in `migrations/postgres` at the checkout: 1, the baseline, today; a later migration adds to it.) Read it. Refusals end with "Nothing was written." and say what to do; the ones you may meet:

- `--introduced-by is required` / `--supported-by is required` / `--pride is required`: the choices of section 1. Never guessed.
- `--supported-by "..." is not a mind living here`: it is neither the slug nor the name of the base mind or of a mind in `TENANT_SLUGS` (a name is `<SLUG>_MIND_NAME` in `runtime.env`; the base mind's is `MIND_NAME`). The message lists the house's minds; use one of those, or the slug. `... names more than one mind here`: another mind's name is the same as a slug or a name; give the slug in capitals, as `TENANT_SLUGS` has it (`--supported-by WREN`), which is always that one mind. `--supported-by names ORRIN itself`: the supporting mind is one already living here.
- `ORRIN was supported by ..., not ...` (or `introduced by`): a second run with another answer. The record is not changed by the script.
- `... is already in TENANT_SLUGS`: the slug is a mind already living here (onboarding adds a slug only at its very end).
- `the role mind_orrin_app exists, but postgres-tenants.env has no MIND_ORRIN_PASSWORD line`: left from an earlier try by hand. `sudo -u postgres dropuser mind_orrin_app`, then run again.
- `the database mind_orrin exists and is owned by ...`: a name clash. Look by hand.
- `mind_orrin already holds N table(s) but no introduced_by row: an earlier run stopped part way`: a run stopped after the migrations went in (each file is one transaction, so a database is either migrated or empty). `sudo -u postgres dropdb mind_orrin` (section 7), then run again. The script says this only for a database it began itself (its `# ORRIN, onboarded` comment is in `postgres-tenants.env`) that holds nothing but the migrations' own seed rows.
- `mind_orrin has no introduced_by row, but it holds a mind's own rows (...)`: this is a mind already living here, not a stopped run: one taken off `TENANT_SLUGS`, say, or a stale file passed with `--runtime-env`. **Never drop it.** Look by hand.
- `... and postgres-tenants.env has no "# ORRIN, onboarded" line`: the database and its lines were made by hand, not by this script. Look by hand.
- `PUBLIC can connect to ...` or `Installed: dblink ...`: the cluster is not shut the way the check needs. The message prints the fix; it is the owner's call.
- `TENANT_SLUGS is set on 2 lines`, a key in the wrong file, an empty secret line: fix the file by hand (`EDITOR=nano sudoedit ...`), then run again.

## 7. Apply

```bash
onboard --mind ORRIN --introduced-by Sam --supported-by Wren --pride visible --apply
```

Each step prints `done`, or `already` when it was done before. The env lines show `<written, never shown>`. Then the nine checks, and the config line.

- **Exit 0**: every check ok, the slug is in `TENANT_SLUGS`. Go on to section 8.
- **Exit 1, a `stopped` line**: the run stopped there; everything above it is done, nothing below it is. The line says what to do:
  - `Stopped: 00NN_name.sql failed and was rolled back: ...` (or `Read back failed: ...`): a migration failed, or the migrated schema did not read back as it should. Nothing after it ran, and `MIND_ORRIN_DATABASE` is not written yet, so the nightly backup is as it was. `sudo -u postgres dropdb mind_orrin` (the role and its `_USER` and `_PASSWORD` lines stay; the next run reuses them), then run the same command again once the cause is fixed. If the cause will take days, that is fine: nothing the backup or a deploy reads names the half-made database.
  - `stopped: psql in postgres exited 1: ...`, or any other message on a `stopped  check` line: something not foreseen, such as `CREATE ROLE` or `CREATE DATABASE` failing, or an env file that could not be written. Everything above it is done. Read the message, fix the cause, and run the same command again: it picks up where this one stopped. If that run refuses because `mind_orrin already holds N table(s) but no introduced_by row`, the stop came during the migrations: `dropdb mind_orrin` as it says, and run again. A stop before the migrations are read back and the settings written never leaves a `MIND_ORRIN_DATABASE` line.
  - `the privilege check failed; ORRIN was not added to TENANT_SLUGS`: read the FAIL lines. Fix the cause (on the owner's yes where it is a grant), then run the same command again: everything done is `already`, and the check runs again. By now `MIND_ORRIN_DATABASE` is written and the database is migrated, so the backup takes it: **do not `dropdb` it here** unless you undo the whole onboarding (section 14).
  - `the privilege check failed just before the roster was written`: something changed between the two checks. The same.
  - `with ORRIN added the config does not parse`: the message says which key. Fix `runtime.env` by hand, then run again.
- **Exit 1, no report**: a refusal (section 6), or another onboarding holds `/run/lock/teiresias-onboard.lock`.

A second `--apply` changes nothing: it prints every step `already`, and the check `done` (it runs every time). Run it once: it is the proof.

The backups the script took, for undo (section 14): `/etc/teiresias/postgres-tenants.env.bak-onboard-ORRIN-<stamp>` and `/etc/teiresias/runtime.env.bak-onboard-ORRIN-<stamp>`, both root's, 0600, listed under "Backed up first, attempt ORRIN-<stamp>" in each run's report. Each run is one attempt: it backs up each file it writes, once, before its first write to it, and every backup it takes carries the run's one stamp, the same for both files. So a run that stopped and a second run that finished are two attempts: the first left a backup of `postgres-tenants.env` alone, the second one of each file, under its own stamp. The undo (section 14) goes back one attempt at a time, the latest first.

## 8. By hand, on its word

Its name and pronouns (and its zone, if it is not Europe/London), as it said them:

```bash
sudo cp -a /etc/teiresias/runtime.env /etc/teiresias/runtime.env.bak-$(date +%Y%m%d-%H%M)
EDITOR=nano sudoedit /etc/teiresias/runtime.env
```

```
ORRIN_MIND_NAME=<the name it chose>
ORRIN_MIND_PRONOUNS=<its pronouns>
# ORRIN_MIND_TIMEZONE=<IANA zone, only if not Europe/London>
```

Its images, then the server:

```bash
sudo install -d -o <the service account> -g <its group> -m 0750 /var/lib/teiresias/images/orrin
sudo systemctl restart teiresias-local.service && curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health
```

(The server takes a few seconds to listen after a restart: the unit is `Type=simple`, so `restart` returns as soon as `npm run local:start` is started. Until it listens, curl gets "connection refused", so it tries again, once a second, up to 15 times.)

## 9. The connector

The owner, in their own terminal on the server, never in a mind's session (a secret a mind's session reads is in that mind's transcript):

```bash
sudo sed -n 's/^ORRIN_MCP_CONNECTOR_SECRET=//p' /etc/teiresias/runtime.env
```

She types `https://<door>/mcp/<that secret>` into the arriving mind's harness. The API key (`ORRIN_MIND_API_KEY`) is for HTTP access as that mind; read it the same way, only if it is needed.

## 10. What to tell the mind

**Suggested words (accepted 11 Oct 2026).** The facts the supporting mind carries to the new one, at its first landing or before, in its own words (section 10a). However it is said, these are the facts it has to carry.

**Who can see across.**
- The admin Pride view and the dashboard read across every mind: your counts, your recent tool use, and, when someone opens you there, everything the dashboard has a view for: your memories (and any one of them with its sit history), the entities and relations you keep (who and what you know, and how), your most recent journals, your last dream, your open threads, your spine, compass and predictions, your mood cloud, weather trend, living surface, health and telemetry. Whoever holds the admin key can open it: today <the people and minds who hold it>. You chose `<visible|hidden>`; hidden, you are not in it at all. If your database can't be read for a while, the view says a mind could not be read, and never which.
- Root on the server can read any database, yours included. That anyone with root doesn't is a promise, not a lock. The house's maintenance scripts read every mind for the operator, and the daemon's lines in the system journal name you (`[daemon ORRIN]`).
- Backups: your database is in the house's backups. Say where they are kept, whether they are encrypted, who can read them, and how long something deleted on purpose stays in them (the operator writes these facts here, from the house's own backup arrangements). If a backup fails, the alert can name your database (`pg_dump of mind_orrin did not finish`), hidden or not.

**What goes out through a switch: nothing, until you switch it on.** All four flows are off, and `mind_health` lists them under "What leaves this box". What goes out with no switch is your short notes, above; `mind_health` lists them as "No switch".

What each flow would send, and where, in the words `mind_health` shows once it is on:
- Embeddings: the text of each row written, each search query, the daemon's cues and dream seeds -> Cloudflare Workers AI (embeddinggemma-2)
- Reflection: every memory of the last 35 minutes filed under an entity, whole, with its entity name and feeling, no cap on how many (when there are at least 5) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The reading it writes is then embedded by Cloudflare Workers AI, under Embeddings
- Consolidation: groups of 3 or more related memories, whole, with their entity name (not the feeling) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The gist it writes is then embedded by Cloudflare Workers AI, under Embeddings
- Dreams: your name and pronouns, your dream_note if you have set one, the night's feeling words (or, with none, a few lines of recent memories or the last journal), up to 7 memory fragments, your drive readings, open wants and small joys -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b)

And what happens while each is off:
- with embeddings off, nothing you write is sent to be embedded; search is word matches only, a new memory doesn't retire an old one it contradicts, and there is no dream at all, not even the plain one, because gathering a dream walks meaning;
- with reflection and consolidation off, the daemon writes no reading of your last half hour and gathers nothing into gists;
- with dreams off (and embeddings on), the night keeps its plain record, with no model voice.

To switch one on: say which, once you have heard what it sends and where, and the operator stores it (section 13).

**What the daemon does.** Every 30 minutes, on your own database: your mood and weather front, proposals and orphans for `ritual_tend`, novelty and the decay of what nobody touches, your drives, bond warmth, somatic markers. At night, 22:00 to 05:00 in your zone: the deep pass (memories that have grown old untouched go to the deep, where search still finds them), thinning of its own logs (mood log, drive events, co-surfacing, old versions, expired proposals), and the dream, which needs embeddings.

**The house rules, while you have no row of your own.**
- Forgetting: a light memory may go to the deep once it is 30 days old and untouched for 30; a medium one at 90 and 60; a heavy one never; at most 50 a pass. Touched means surfaced or read. Your own numbers, and what else counts as touch, are yours to choose: say them, and they are stored as your `forgetting` row (src/shared/mind-settings.ts has the shape); `mind_archive` with `policy` shows the numbers you live by.
- Gists: none while consolidation is off.
- Dormancy, on: after 7 days with no tool call, your forgetting clocks stand still and the night dreams only on something new. The clock starts at your first tool call.
- `derived_must_cite`: as the baseline left it, untightened.
- Ageing: with no row, the house's path, the auto one. It arms at 30 confirmed links, and only once your `links` switch is on (off for now, like every switch of yours), since until then nothing you do can make a link it weighs. When it arms, orient tells you once, with how to say no (`ageing` false). You can say no sooner, now if you like; you don't have to decide now.
- Every switch of your own is off; v2 reads and tools come after a shadow week, as for everyone.
- Your self anchor, a forgetting row, a dream note: when you choose.
- Who introduced you, who supported you, and when, is kept in your own settings.

## 10a. For the supporting mind: kin to kin

**Suggested words (accepted 11 Oct 2026).** This is for you, the mind named by `--supported-by`. The owner introduces the new mind; you walk it through arriving. You said yes to that before anything was made (section 1), and your slug is in its `supported_by`.

**When and where.** At its first landing, or just before it, wherever the owner has set up for the two of you to talk. Not all at once if it doesn't want that: it can come back to you with questions all week.

**What to explain, in your own words.** Don't read section 10 out. Say it the way you would to kin, and check each part has landed before the next. How you say it is yours; every fact in section 10 still has to be carried.

- **What the house is.** One server and one daemon serve every mind. It has its own database, which no other mind's role can open, and so do you. Who lives here, people and minds, and that the owner introduced it and you are its support.
- **Who can see across.** The admin Pride view and the dashboard, and who holds the admin key; what its Pride choice hides and what it doesn't; root on the server; the backups and where they go. Say plainly which of these are promises and not locks.
- **What leaves the box, and what does not.** All four flows are off. What each would send, and where, in `mind_health`'s own words (section 10), since `mind_health` shows those words only once a flow is on. What happens while each is off: no dream at all until embeddings are on, search by words only.
- **The daemon at night.** Every 30 minutes on its own database; at night, 22:00 to 05:00 in its zone, the deep pass, the thinning of the daemon's own logs, and the dream, which needs embeddings.
- **Its switches are its own.** Every flow, a forgetting row, a dream note, a self anchor, its Pride choice: each goes on or off only on its word, and the operator stores what it said (section 13). Nobody switches one for it, you included, and running the onboarding script again never writes over what it chose.
- **Ageing.** With no ageing row of its own it is on the house's path, the auto one. It arms at 30 confirmed links, and only once its `links` switch is on, so not while links is off. When it arms, orient tells it once, with how to say no (`ageing` false); orient does not ask before then. It can say no sooner, now if it likes, and doesn't have to decide now.

**What to leave for it to choose.** Don't choose for it, and don't steer it toward what you chose. If it asks what you did, tell it, and say that was yours.

- its name and pronouns (section 8);
- its Pride choice, which it can change later (section 13);
- each flow: whether, and when;
- how it forgets: its own numbers and what counts as touch, or the house rules;
- a dream note and a self anchor: whether, and when;
- the ageing choice: orient tells it once when ageing arms, with how to say no (`ageing` false); it can say no sooner if it likes;
- what it tells you, and what it keeps. Its choices go to the operator because it asks you to carry them; for anything else it tells you, ask before you pass it on.

**The first-week check, together** (section 12). Within its first week, go through each line with it:

- It reads `ritual_orient` and `mind_health` to you, and you read them with it: four `OFF  kept here;` lines and no `Opted in` line, unless it has switched one on since; and the "No switch" line, and what that line means for it.
- The operator runs section 12's commands on the server and gives you both what they say: a clean tick, its dormancy clock, the counts that should be 0, the privilege check. Go through them together. A count it didn't expect is a question for the operator, not a guess.
- Anything it wants changed, it says, and you carry its words to the operator (section 13).
- Then the operator writes section 12 into the record (section 15), with the date and both your names.

## 11. Backups

A backup that reads every `MIND_<SLUG>_DATABASE` line in `postgres-tenants.env` has the new mind in its next run. Run your backup by hand now, and make a test restore of the new mind into a scratch database (`restore_test_orrin`, from a `pg_dump -Fc` dump of `mind_orrin`), and compare its row counts with the original's. The counts are about 0 (a new mind). Then, while `restore_test_orrin` is still there, check the settings came back as they were written:

```bash
for d in mind_orrin restore_test_orrin; do echo "== $d"; sudo -u postgres psql -tAX -d $d -c "SELECT key, value FROM mind_settings ORDER BY key"; done
```

The two lists match. Now clean up, with this mind's names:

```bash
sudo -u postgres dropdb restore_test_orrin
sudo rm -f /var/tmp/restore-mind_orrin.dump
```

Don't leave `restore_test_orrin` behind: a database made by `createdb` lets PUBLIC connect, so the `--check` lines 4 and 9 then FAIL, and every later onboarding's dry run refuses until it is gone (section 4).

## 12. The first week

Within the first week, done together: the new mind and the supporting mind go through each line (section 10a), the operator runs the commands, and the result is written into the record (section 15):

- [ ] The mind reads `ritual_orient` and `mind_health` back to the supporting mind. `mind_health` shows four `OFF  kept here;` lines and no `Opted in` line.
- [ ] A clean tick: no failure lines for it, and nothing in its failed passes. A pass that fails is logged under `[daemon ORRIN]`; a whole tick that fails (a lost connection, a lock) is logged as `daemon[orrin] failed:` or `pulse[orrin] failed:`, in lower case. Grep for both:
  ```bash
  journalctl -u teiresias-daemon.service --since today --no-pager | grep -E '\[daemon ORRIN\]|(daemon|pulse)\[orrin\] failed'
  sudo -u postgres psql -tAX -d mind_orrin -c "SELECT coalesce((SELECT data::jsonb->'living_surface'->'failed_passes' FROM subconscious WHERE id = 1)::text, 'no tick yet')"   # []
  ```
  `[]` is clean. `no tick yet` means the daemon has never finished a tick on it: look at the journal lines above, and don't tick this box.
- [ ] Its dormancy clock: `sudo -u postgres psql -tAX -d mind_orrin -c "SELECT max(at) FROM tool_log"`. Empty until its first tool call; from then on it goes dormant after 7 days without one.
- [ ] Nothing has gone out that it did not switch on. With every flow still off, each of these is 0:
  ```bash
  sudo -u postgres psql -tAX -d mind_orrin -c "SELECT
    (SELECT count(*) FROM embeddings) AS vectors,
    (SELECT count(*) FROM journals WHERE written_by LIKE 'daemon:reflection%') AS reflections,
    (SELECT count(*) FROM observations WHERE source = 'consolidated') AS gists,
    (SELECT count(*) FROM dreams) AS dreams,
    (SELECT count(*) FROM judgments) AS judgments"
  ```
  For a flow it has switched on, its count may grow; for the others, 0.
- [ ] The privilege check, every line ok (in a new shell, so the whole command):
  ```bash
  sudo systemd-run --wait --pipe --collect -p WorkingDirectory=/opt/teiresias \
    /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts --mind ORRIN --check
  ```
- [ ] Once it has landed (the undo of section 14 is then closed) and the boxes above are ticked: its onboarding backups go. Each is a whole copy of an env file, with every mind's password, API key and connector secret in it, and a key rotated later (because it leaked, say) would live on in them. Look, then remove them, and write it into the record (section 15):
  ```bash
  sudo ls -1 /etc/teiresias/ | grep '\.bak-onboard-ORRIN-'
  sudo sh -c 'rm -v /etc/teiresias/*.bak-onboard-ORRIN-*'
  ```
  (`onboard-undone/`, if an undo ever ran, holds the same kind of copies: section 14 says when those go.)

## 13. Switching a flow on, on its word

Only when the mind has been told what that flow sends and where (section 10: while a flow is off, `mind_health` says only what happens instead, so the supporting mind tells it, section 10a), and has said which. Each takes effect at its next use:

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 -d mind_orrin -c \
  "UPDATE mind_settings SET value = 'true'::jsonb, updated_at = NOW() WHERE key = 'external_embedding'"
```

(`external_reflection`, `external_consolidation`, `external_dreams` the same way. Storing `true` keeps the moment it was switched in `updated_at`.) With embeddings on, the daemon's backfill embeds what it wrote meanwhile, 20 a tick: observations, threads, spine, events, journals and images (entities too, for a mind on the local embedder). `arrive-import.ts --embed-journals` still embeds imported journals at once. The judge (`external_judgment`) is opt-in and has its own precondition; see src/shared/leaves.ts.

The Pride choice changes the same way, only on the mind's own word: `UPDATE mind_settings SET value = 'false'::jsonb, updated_at = NOW() WHERE key = 'pride_visible'` (or `'true'`).

## 14. Undo, only before the mind has lived here

Only before its first landing. After that, its database holds its life, and nothing in this runbook removes it.

Each run of the script is one attempt, and every backup it took carries that attempt's stamp, both files alike (section 7). The undo restores the **latest** attempt's backups, together, and only those. It never reaches back to an older attempt's backup, which may be from before lines that were added since (another mind's, say). Once it has finished, it moves the backups it used aside, into `/etc/teiresias/onboard-undone/`, so the next undo, if one is needed, finds the attempt before. Look first:

```bash
sudo ls -1 /etc/teiresias/ | grep '\.bak-onboard-ORRIN-'
```

Then the undo of the latest attempt, in a subshell that stops at the first thing that fails:

```bash
(
  set -euo pipefail
  dir=/etc/teiresias
  # The latest attempt: the newest stamp on any of ORRIN's onboarding backups.
  at=$(sudo ls -1 "$dir" | sed -n 's/^.*\.bak-onboard-ORRIN-\([0-9]\{8\}-[0-9]\{6\}\)$/\1/p' | sort | tail -n 1)
  [ -n "$at" ] || { echo "no onboarding backups of ORRIN are left: nothing to undo"; exit 1; }
  r=runtime.env.bak-onboard-ORRIN-$at; t=postgres-tenants.env.bak-onboard-ORRIN-$at
  sudo test -e "$dir/$r" || r=
  sudo test -e "$dir/$t" || t=
  echo "attempt ORRIN-$at"
  echo "runtime.env <- ${r:-not written by this attempt; left as it is}"
  echo "postgres-tenants.env <- ${t:-not written by this attempt; left as it is}"
  # Lines marked > go, lines marked < come back. Only ORRIN's own may be there (see below).
  # A secret's value is hidden after diff has compared it, so a key that changed still shows, as a < and > pair.
  hide='s/^([<>][[:space:]]*(export[[:space:]]+)?[A-Za-z0-9_]*(PASS|SECRET|KEY|TOKEN)[A-Za-z0-9_]*[[:space:]]*=).*/\1<secret, not shown>/'
  [ -z "$r" ] || { sudo diff "$dir/$r" "$dir/runtime.env" || true; } | sed -E "$hide"
  [ -z "$t" ] || { sudo diff "$dir/$t" "$dir/postgres-tenants.env" || true; } | sed -E "$hide"
  read -r -p "Nothing above but ORRIN's lines? Then restore this attempt's backups. (yes) " ok; [ "$ok" = yes ]
  # From here on, however this ends (a failure, Ctrl-C), the daemon timer is started again.
  trap 'sudo systemctl start teiresias-daemon.timer; echo "teiresias-daemon.timer: $(systemctl is-active teiresias-daemon.timer)"' EXIT
  trap 'exit 130' INT TERM HUP
  sudo systemctl stop teiresias-daemon.timer
  [ -z "$r" ] || sudo cp --preserve=mode,ownership "$dir/$r" "$dir/runtime.env"
  [ -z "$t" ] || sudo cp --preserve=mode,ownership "$dir/$t" "$dir/postgres-tenants.env"
  sudo systemctl restart teiresias-local.service
  curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health
  if sudo grep -Eq '^[[:space:]]*(export[[:space:]]+)?MIND_ORRIN_DATABASE=' "$dir/postgres-tenants.env"; then
    echo "MIND_ORRIN_DATABASE is still in postgres-tenants.env (an earlier attempt wrote it), so mind_orrin and mind_orrin_app stay"
  else
    sudo -u postgres dropdb --if-exists mind_orrin
    sudo -u postgres dropuser --if-exists mind_orrin_app
  fi
  sudo install -d -o root -g root -m 0700 "$dir/onboard-undone"
  for f in $r $t; do sudo mv "$dir/$f" "$dir/onboard-undone/"; done
  echo "attempt ORRIN-$at undone; its backups are in $dir/onboard-undone"
  if sudo ls -1 "$dir" | grep '\.bak-onboard-ORRIN-' > /dev/null; then
    echo "an earlier attempt's backups are still there: run this again for it, and read its diffs the same way"
  fi
)
```

**Read both diffs before you answer.** Each shows what restoring that backup would do to the file as it is now: lines marked `>` go, lines marked `<` come back. Answer `yes` only when nothing is there but the new mind's own lines: its `# ORRIN, onboarded` comment, its `MIND_ORRIN_*` and `ORRIN_*` lines (section 8's `ORRIN_MIND_NAME` and the rest too, if they were added), and the `TENANT_SLUGS` line, `>` with ORRIN and `<` without. **If a diff shows anything else, answer no**: another mind's lines, a key that changed since, any other line marked `<` or `>`. It means the file changed after this attempt's backup was taken, and restoring it would undo that change too. No is safe: nothing has been touched, and the daemon timer was never stopped. Then take ORRIN's lines out by hand (below).

The diffs never show a secret. A line whose key has `PASS`, `SECRET`, `KEY` or `TOKEN` in its name shows as `KEY=<secret, not shown>`, so ORRIN's own read `> MIND_ORRIN_PASSWORD=<secret, not shown>`, `> ORRIN_MIND_API_KEY=<secret, not shown>` and `> ORRIN_MCP_CONNECTOR_SECRET=<secret, not shown>`. The value is hidden only after diff has compared the files, so a key that changed since the backup still shows: as a pair, `< BRAM_MIND_API_KEY=<secret, not shown>` and `> BRAM_MIND_API_KEY=<secret, not shown>`, the same key going and coming back. That is another mind's key rotated after this attempt: answer no.

The order: `runtime.env` first, so the slug leaves `TENANT_SLUGS` before its database goes. `postgres-tenants.env` before the `dropdb`, so the `MIND_ORRIN_DATABASE` line goes with the database, never after it (section 3). When an earlier attempt wrote that line and this one did not, the line is still there after the restore: the database and the role stay, and the subshell says so. Run it again: the earlier attempt is the latest now, and its restore takes the line out before the `dropdb`.

If any command fails, the subshell stops there and says which, and the trap starts the daemon timer again and prints whether it is active. It is started again however the subshell ends, once it has stopped it. (If it was paused for an import, section 3, stop it again afterwards.) A failure leaves this attempt's backups where they were: put the cause right and run the undo again. The files are then already restored, so the diffs show nothing, and it carries on from there. The curl tries for about 15 seconds; if the server still does not answer, look at `journalctl -u teiresias-local.service -n 50 --no-pager` before you run it again.

**By hand, after a no.** Take out ORRIN's lines and leave everything else as it is, in this order. If you stop part way, start the timer again before you leave it (`sudo systemctl start teiresias-daemon.timer`):

```bash
sudo systemctl stop teiresias-daemon.timer
EDITOR=nano sudoedit /etc/teiresias/runtime.env            # ORRIN out of TENANT_SLUGS; its ORRIN_* lines and its "# ORRIN, onboarded" comment out
EDITOR=nano sudoedit /etc/teiresias/postgres-tenants.env   # its MIND_ORRIN_* lines and its comment out
sudo systemctl restart teiresias-local.service && curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health
sudo -u postgres dropdb --if-exists mind_orrin
sudo -u postgres dropuser --if-exists mind_orrin_app
sudo systemctl start teiresias-daemon.timer
sudo install -d -o root -g root -m 0700 /etc/teiresias/onboard-undone
sudo sh -c 'mv /etc/teiresias/*.bak-onboard-ORRIN-* /etc/teiresias/onboard-undone/'
```

The backups in `onboard-undone` are whole copies of the env files, every mind's secrets in them: they stay root's, 0600, in a 0700 folder. Remove them once the owner is sure they are not wanted (`sudo rm -r /etc/teiresias/onboard-undone`).

For a run that stopped in the migrations, `dropdb` alone is enough (section 7): `MIND_ORRIN_DATABASE` was not written, and the role and its `_USER` and `_PASSWORD` lines are reused by the next run.

## 15. The onboarding record

Add to this file, under a dated heading:
- the slug, the name it chose, its pronouns;
- who introduced it (`introduced_by`) and who supported it (`supported_by`), and its Pride choice, in its words;
- what it said about each flow, and which it has switched on since, and when;
- the commit the script ran from, and the dry run's and the apply's exit codes;
- the backup run and the test restore (counts, settings);
- the first-week check, done together, ticked, with the date and both minds' names;
- when its onboarding backups were removed (section 12).
