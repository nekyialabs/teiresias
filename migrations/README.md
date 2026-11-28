# Migrations

The database is built by the SQL files in `postgres/`, applied by one runner, `src/db/migrate.ts`. The tests
(`tests/helpers/test-db.ts`), the CLI (`npm run migrate`), onboarding and the server all call it, so a database is only
ever changed one way. **The server runs it at start**, for every mind's database, before it listens
(`src/local/main.ts`, `src/db/migrate-database.ts`): a new install needs nothing but the server. If a migration fails, or
the database has versions this code does not know, the server prints which mind and why, and does not start. The scheduled
tick (`src/local/daemon-main.ts`) does not migrate; it expects the server, or `npm run migrate`, to have.

```
postgres/
  0001_baseline.sql      the whole schema as it stood at release, and the rows a fresh database starts with
  000N_what_it_does.sql  every change after it
  down/
    000N.down.sql        how to take the change back (one for each file after the baseline)
```

## What the runner does

0. Refuses an empty set of files (the wrong directory) before it touches the database.
1. Takes a Postgres advisory lock, so two runners (two processes starting together) cannot interleave: it asks with
   `pg_try_advisory_lock` every quarter second and, if the lock is still held after two minutes, refuses with a message
   instead of waiting for ever. A runner that waited reads `schema_migrations` only once it has the lock, so it finds
   what the other applied and does nothing.
2. Creates `schema_migrations(version text primary key, applied_at timestamptz, checksum text)` if it is not there.
   `version` is the number in the file name (`0001`); `checksum` is the SHA-256 of the file with line endings
   normalised to `\n`, so a Windows checkout and a Linux one agree. Versions are compared as numbers and kept to at
   least four digits: `0001` and `00001` are the same version, and two files with them are refused.
3. **Refuses** to go on if a file that was already applied has changed on disk (an applied file is history; change
   the schema with a new file), if the database has a version this checkout has no file for (the code is older
   than the database), or if a file not yet applied has a lower version than the highest one applied (out of order:
   it would run after changes it was written to precede; renumber it).
4. Applies, in version order, each file not yet recorded, **each in its own transaction**, and records it (version
   and checksum) in that same transaction. A file is either wholly applied and recorded, or not at all.

It is safe to run on every start and every deploy: with nothing new it takes the lock, reads `schema_migrations` and
returns. From the CLI:

```bash
PG_URL=postgresql://role@127.0.0.1/database npm run migrate     # the password in PGPASSWORD
```

## Adding a migration

1. Take the next number: `0002_add_thing.sql`. The name is `NNNN_` (four or more digits), then lower-case words with
   underscores. Two files may not share a number.
2. Write the change. No file may control a transaction: `BEGIN`, `START TRANSACTION`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`,
   `SAVEPOINT` and `RELEASE` are refused when the file is read, whether or not it is marked no-transaction. (The runner
   wraps an ordinary file in a transaction itself; a `COMMIT` or `ABORT` inside would end it early and let a
   half-applied file be recorded, and a `BEGIN` in a no-transaction file would leave the connection inside one.) Prefer changes that take short locks: add columns nullable or with a constant
   default, add constraints `NOT VALID` and `VALIDATE` them in a later file when the table is big, create indexes in a
   no-transaction file (below).
3. **Write its down file, `down/0002.down.sql`, in the same change.** Every migration after the baseline has one
   with the same version. The down file is not run by the runner (it reads only the top level of `postgres/`); it is
   for the person rolling a deploy back by hand, so make it do exactly the reverse, refuse (with a clear message)
   rather than lose data it cannot restore, and be safe to run twice.
4. Add a test for what the change does (`tests/baseline-*.test.ts` hold the behaviour of the schema as it stands;
   put a new area's tests beside them). The test database applies every file through the runner, so your migration is
   already in it.
5. Never edit a file once it has been applied anywhere. The runner will refuse every database that has it.

### Statements that cannot run in a transaction

`CREATE INDEX CONCURRENTLY` (and `DROP INDEX CONCURRENTLY`, `VACUUM`) refuse to run inside a transaction block. Put them in their own file whose **first line** is exactly:

```sql
-- teiresias: no-transaction
```

The runner then sends the file one statement at a time, with no transaction around it, and records it only when
every statement finished. Such a file must be safe to run again (`IF NOT EXISTS`), because a failure part way leaves
it unrecorded and the part that ran stays. A failed concurrent build leaves an `INVALID` index behind; the runner
checks for one after a no-transaction file and **refuses** (the file stays unrecorded) until you `DROP INDEX
CONCURRENTLY` it and run again. Keep a no-transaction file to the statements that need it.

## The baseline

`0001_baseline.sql` replaces the 66 numbered files, and the 15 older D1 files, that built the schema before release.
It was produced from a real PostgreSQL 18 database that had all of them applied, and checked against the old history
for identical tables, columns, defaults, indexes, triggers, functions and views. It differs from that history in three
ways, all on purpose:

- every constraint is created valid (the old files added most of them `NOT VALID` to take short locks on live
  databases; on an empty one there is nothing to be careful about);
- four tables nothing used are gone: `note_sits`, `session_chunks`, `vault_chunks`, `shadow_diffs`;
- the `mind_settings` rows `reads_v2`, `tools_v2` and `mood_felt_at` (switches that no longer exist) are not seeded.

It is laid out by area (entities, landings and events, memories, links, threads, affect, dreams, drives, predictions
and lessons, identity, organs, daemon, proposals, receipts, settings), tables first in the order their foreign keys
allow, then the functions and triggers, then the seed rows. Every constraint and index keeps the name it always had.

Numbers in code comments before the baseline (`0027`, `0052`, ...) name files that no longer exist; they are in git
history before the commit that added the baseline.

### A database made before the baseline

The runner does not take over a database built by the old files: it has no `schema_migrations`, and applying the
baseline to it would fail at the first `CREATE TABLE`. Bringing one onto the baseline means checking its schema
against the baseline's and then recording `0001` in `schema_migrations` with the checksum of the file. That is a
deliberate step for the person who owns the database, and the runner does not do it for them. (The old phase 3
constraints are still `NOT VALID` on such a database; `scripts/maintenance/tighten.ts` is the tool for them.)
