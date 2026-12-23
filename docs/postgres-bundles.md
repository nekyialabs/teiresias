# Postgres bundles

Teiresias ships its own PostgreSQL 18 with the pgvector extension inside the one-command install, so the person installing it needs no database and no extension installed. Two GitHub Actions workflows produce the pieces (five targets in all: Windows x64, and four Unix ones). They build and test and keep the result as workflow artifacts; they publish nothing themselves. A release builds them again in its own run (see "How the release uses them").

| Workflow | Targets | What it makes |
|---|---|---|
| `.github/workflows/pgvector-windows.yml` | Windows x64 | `vector.dll` and its SQL files, built with MSVC against EDB's ready-made Postgres zip. The artifact is **pgvector only**: `lib/`, `share/extension/`, `SHA256SUMS`. |
| `.github/workflows/postgres-unix.yml` | Linux x64, Linux arm64, macOS arm64, macOS x64 | A **complete** Postgres 18.7 with pgvector 0.8.7, built from source. One `postgres-18.7-pgvector-0.8.7-<os>-<arch>.tar.gz` per target. |

Nothing ready-made exists for the Unix targets, so they are built from the official source tarball. The Windows build starts from EDB's binaries because Windows has no equivalent that is both official and small.

## What a Unix bundle holds

The tarball has one top-level folder, named like the file without `.tar.gz`:

```text
postgres-18.7-pgvector-0.8.7-linux-x64/
  bin/            postgres initdb pg_ctl psql pg_dump pg_restore createdb ... (no ecpg)
  lib/            libpq, the server's loadable modules (plpgsql, encoding conversions, vector, ...)
  share/          timezone data, text-search data, extension control and SQL files (extension/vector.control, ...)
  LICENSE-postgresql.txt  LICENSE-pgvector.txt  README.txt
  SHA256SUMS      sha256 of every file and every symbolic link above, LF line endings, verify with `sha256sum -c SHA256SUMS`
```

`SHA256SUMS` lists regular files and symbolic links (for example `lib/libpq.so.5`); for a link the hash is that of the file it points to, so `sha256sum -c` checks the link resolves, too. The workflow fails before writing it if any link is dangling or absolute. Next to the tarball the artifact carries `<name>.tar.gz.sha256`. The Windows artifact is the contents of the same shape of folder, but with only the pgvector files in it; the `lib/` and `share/extension/` paths are the same, so the same copy logic can lay either one over a Postgres tree.

Removed from the install on purpose, since a database does not need them: headers, docs and man pages, static libraries, pkg-config files, `lib/pgxs` (building extensions), and ecpg.

### What is and is not linked

| Choice | Decision | Why |
|---|---|---|
| ICU | off (`--without-icu`) | Teiresias uses only the builtin `C.UTF-8` locale provider. ICU is the largest and the most system-specific dependency. |
| readline | off | psql is driven by scripts, never typed into. |
| OpenSSL | off | Postgres is reached over loopback only; SCRAM-SHA-256 needs no TLS library. |
| zlib | **on** | It is part of every Linux base system and of macOS itself (`libz.so.1`, `/usr/lib/libz.1.dylib`), so it adds no install step, and without it `pg_dump -Fc` writes uncompressed dumps and `pg_restore` cannot read compressed ones that came from elsewhere. The build checks that a dump really is gzip-compressed. |
| contrib modules | none | The only extension Teiresias creates is `vector`. |

The dependency check at the end of each job fails the build if anything but the base system is linked, and is by exact name:

- **Linux:** `libc.so.6`, `libm.so.6`, `libz.so.1`, the dynamic loader (`ld-linux-*`) and the kernel's vDSO, plus `libpthread.so.0`, `libdl.so.2` and `librt.so.1` should a glibc ask for them, and the bundle's own `libpq.so.5`. Each system library must also resolve into `/lib*/` or `/usr/lib*/`. The job enforces a glibc floor too: it fails if any binary needs a `GLIBC_` symbol newer than 2.34 (Ubuntu 22.04's), so any distribution with glibc 2.34 or newer runs the bundle.
- **macOS:** exactly `/usr/lib/libSystem.B.dylib`, `/usr/lib/libz.1.dylib` and `@rpath/libpq.5.dylib`. Every Mach-O file that has an `@rpath` dependency must carry the `@loader_path/../lib` run path (read back with `otool -l`), and every dylib's own install name must be `@rpath/...`.

### CPU independence

pgvector's Makefile adds `-march=native` by default, which would tie `vector.so` to whatever CPU the CI runner had. The workflow builds with `OPTFLAGS=""`, and fails if any `-march=`, `-mcpu=` or `-mtune=` value shows up in the pgvector build log, the Postgres build log or `pg_config --cflags`, `--cflags_sl` and `--configure`. The only values let through are `-march=armv8-a` with `+crc` and/or `+simd`: the arm64 architecture baseline that Postgres itself uses for its CRC32 and Neon code (the builds log `-march=armv8-a+crc+simd`), not a CPU model.

The bundle is portable, not CPU-agnostic in every instruction: pgvector itself compiles several CPU variants of its hot functions and the loader picks one at run time: `target_clones` (a baseline and an FMA version) in `vector.c`, popcount and AVX-512 variants in `bitutils.c`, and F16C in `halfutils.c`. So the portable build keeps the fast paths where the CPU has them and only gives up whole-program `-march=native` tuning. Because of `-ffp-contract=fast` and those variants, floating-point results (distances, `avg(v)`) can differ in the last digits between CPUs. Treat vector distances as approximate, not bit-for-bit reproducible.

## Smoke tests

One script (written by the workflow's "Helper scripts" step) runs the same checks everywhere: `pg_config --pkglibdir` is inside the tree, `initdb -E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8`, start on port 54329 over loopback, the SQL of the Windows workflow (`extversion` is the pinned one, HNSW nearest neighbours come back as `1|1.0000` then `3|...`, `avg(v)` over no rows is NULL), then `pg_dump -Fc` of a table with a vector column, a check that the dump says `Compression: gzip`, `pg_restore` into a second database, and a row count plus md5 comparison. It runs three times per target:

1. on the build tree after it has been **moved** (proves relocation);
2. Linux: on the final tarball, unpacked inside a bare `ubuntu:22.04` container (the arm64 job runs the arm64 image on the arm runner) as a non-root user created in the container, with nothing installed on top of the image, after `sha256sum -c SHA256SUMS`;
3. macOS: on the final tarball unpacked elsewhere on the runner, after `shasum -a 256 -c SHA256SUMS`.

Postgres refuses to run as root, which is why the container makes a user.

## Relocatability

A bundle works wherever it is unpacked. The workflow proves it by installing into one prefix, **moving** the tree to a different path, deleting the build prefix and the sources, and only then running the smoke test from that new path (then it packs the tree and runs the smoke test again from the unpacked tarball, see "Smoke tests"), with `LD_LIBRARY_PATH` and `LD_RUN_PATH` unset.

- **Compiled-in paths.** Postgres resolves its own `share`, `lib` and so on relative to where `bin/postgres` is found. That works as long as the install prefix contains the word `postgres` or `pgsql`; otherwise Postgres adds a `postgresql` subfolder (`lib/postgresql/`), which would break the layout. The build prefix is `.../build/postgres`. The smoke test checks that `pg_config --pkglibdir` points inside the tree it runs from.
- **Linux.** Postgres is configured with `--disable-rpath` (no absolute run path), and every link is run with `LD_RUN_PATH='$ORIGIN/../lib'`, which GNU ld turns into `RUNPATH $ORIGIN/../lib` on every executable and module. The job reads it back with `readelf -d` and fails if any ELF file lacks it.
- **macOS.** After the install, every Mach-O file gets its install name rewritten to `@rpath/<name>`, references to the bundle's own libraries rewritten the same way, and an `@loader_path/../lib` run path where needed (`install_name_tool`). The files are then re-signed ad hoc (`codesign --force --sign -`), because stripping and editing invalidate the signature and arm64 refuses unsigned code. `MACOSX_DEPLOYMENT_TARGET=12.0` is set for the build and the job fails if any file declares a higher `minos` (or if none declares one). macOS 12 is therefore the declared minimum, checked as a ceiling on what the files claim; the hosted runners are macOS 15 and the bundle has **not** been run on macOS 12.
- **Quarantine.** A tarball downloaded by a browser on macOS gets Gatekeeper's quarantine attribute and the ad-hoc signed binaries will be refused until it is cleared (`xattr -dr com.apple.quarantine <folder>`). An installer that downloads with its own HTTP client is not affected.

## Pins, and how to bump them

All pins sit in the `env:` block at the top of each workflow.

| Pin | Value | Where |
|---|---|---|
| Postgres (Unix) | 18.7, `https://ftp.postgresql.org/pub/source/v18.7/postgresql-18.7.tar.gz` | `postgres-unix.yml` `PG_VERSION`, `PG_TARBALL_URL` |
| Postgres tarball sha256 | `19c2dc7d8520e10532d082b43c36c4d2dcc6cd9e40506c6f598e7338f84bbde7` | `postgres-unix.yml` `PG_TARBALL_SHA256` (from the official `postgresql-18.7.tar.gz.sha256` beside the tarball) |
| Postgres (Windows) | 18.7-1, EDB zip | `pgvector-windows.yml` `PG_VERSION`, `PG_ZIP_URL` |
| EDB zip sha256 | `ead0bbc27fb678fa24dcf86b738981323042abd073c744103bf7f3aed23f9a33` | `pgvector-windows.yml` `PG_ZIP_SHA256` |
| pgvector | 0.8.7 at commit `f37c13f68b57d2c3472b2214fbcff699d6d34876` | both workflows `PGVECTOR_VERSION`, `PGVECTOR_COMMIT` |
| `actions/upload-artifact` | commit `cf430e030ddbb5b0abf93d22962f4752f3646cd9` (v7.0.2) | each workflow's last step |

The only action used is GitHub's own `actions/upload-artifact`, pinned to a commit rather than a tag; no third-party actions. The pgvector source is fetched by commit and the job asserts that `git rev-parse HEAD` equals `PGVECTOR_COMMIT`.

**Bump Postgres.** Within 18.x keep the Windows and Unix minors the same.
1. Download `postgresql-<new>.tar.gz.sha256` from `https://ftp.postgresql.org/pub/source/v<new>/`, and also hash the tarball yourself.
2. In `postgres-unix.yml` change `PG_VERSION`, `PG_TARBALL_URL` and `PG_TARBALL_SHA256` together. The package name follows `PG_VERSION`. The "Postgres source" step fails, printing the actual hash, if the download does not match the pin.
3. In `pgvector-windows.yml` set the matching EDB build and its sha256.
4. Push to a `phase3/**` branch to run the Unix workflow (the Windows one runs on `main` or by hand once it is on `main`); all four Unix jobs must be green, and the Windows workflow too.
A major version (19) needs a look at `configure` flags and at whether pgvector supports it.

**Bump pgvector.** Pick the release tag, resolve it to its commit (`git ls-remote https://github.com/pgvector/pgvector.git refs/tags/v<version>`, use the peeled `^{}` commit if the tag is annotated), and change `PGVECTOR_VERSION` and `PGVECTOR_COMMIT` in both workflows. The jobs check that `vector.control` at that commit declares the same version, and that `extversion` in the smoke test reports it. Then re-read pgvector's Makefile for new default flags (the `-march=native` check is a guard, but a new one would not be caught).

Moving to a different Postgres minor does not change data format; an `initdb`'d data directory from 18.x opens with any other 18.x. A pgvector bump needs `ALTER EXTENSION vector UPDATE` in each database.

## Running the workflows

`postgres-unix.yml` and `pgvector-windows.yml` run by hand (`workflow_dispatch`, which GitHub offers once the file is on the default branch), when `release.yml` calls them, and on a push to `main` that changes the workflow file (`postgres-unix.yml` also on a `phase3/**` branch). Runner images, chosen as the oldest hosted ones:

| Target | Runner |
|---|---|
| Linux x64 | `ubuntu-22.04` |
| Linux arm64 | `ubuntu-22.04-arm` |
| macOS arm64 | `macos-15` |
| macOS x64 | `macos-15-intel` |

Both workflows can also be **called** by another workflow (`workflow_call`): `release.yml` does that for a release, so the bundles are built in the release's own run, at its commit. Their one input is `retention_days`, how long the artifacts are kept (the release asks for 7: it needs them only until its run is over, and a bundle is not published, it is inside the archives; by hand the default is the 90 days they always had). They have no outputs: the artifacts keep the names below and the caller downloads them by name from its own run, with no run id.

On a private repository macOS minutes are billed at 10 times the Linux rate (a public repository is not billed for hosted runners). A full run of the four targets is about 9 Linux and 8 macOS runner-minutes (billed as roughly 9 + 80); the Windows one is a few minutes on a runner billed at twice the Linux rate. A newer push to the same branch cancels a run that is still going (`concurrency`). While iterating on a Linux-only change, temporarily comment out the macOS matrix entries, and put them back before the final run.

## Licences

Both components are under the PostgreSQL License, a permissive BSD-style licence (the pgvector repository's `LICENSE` is that licence, with the PostgreSQL Global Development Group and University of California notices). Each bundle carries the full texts as `LICENSE-postgresql.txt` (the `COPYRIGHT` file of the source tarball) and `LICENSE-pgvector.txt` (the `LICENSE` file of the pinned commit). zlib is not shipped; it is the operating system's. The Windows artifact carries pgvector's files only, so an installer that lays it over EDB's zip must keep EDB's own licence files from that zip and add pgvector's.

## How the release uses them

**A release builds them fresh.** For the push of a tag `v<version>`, `.github/workflows/release.yml` calls both workflows in the same run, at the same commit, and assembles the archives from what they made. So a release never depends on an old run whose artifacts have expired, and what the bundles are built from (the Postgres source, pgvector, the runner images' compilers and base libraries) is as current as the day of the release. The cost is about 90 billed minutes for the four Unix bundles, mostly macOS (a release is rare, and the repository's hosted-runner minutes are free while it is public). The bundles are **not** attached to the GitHub release: they are inside every archive, and nothing in the updater or the installers fetches a bundle apart from its archive (`teiresias update` downloads the archive for the computer and takes `postgres/` from it).

**A development build still takes them from an earlier run**, so that an ordinary run does not rebuild Postgres: `scripts/release/ci/fetch-bundles.sh` downloads the artifacts of the latest successful run of each workflow on `main` (or the runs named in the dispatch inputs), after checking that the run is of that workflow, succeeded, and that the workflow file at the run's commit is the one in the checkout. Those artifacts are kept 90 days: when one has expired, run the workflow again on `main`. A run by hand with `fresh_bundles` on builds them in the run instead, as a release does, which is how that path is tried without a tag.

Either way, `scripts/release/ci/check-bundles.sh` checks what was gathered before anything is assembled: the artifact names are built from the versions in `scripts/release/pins.json`, so a bundle of another Postgres or pgvector is simply not found; each tarball must match its `.sha256`, hold one top folder with the pinned name, and hold `bin/postgres`. That `.sha256` shows only that nothing was damaged on the way: what vouches for a bundle is that this repository's own workflow, at this commit (a release) or at a commit whose workflow file is the same (a development build), built it. The Unix tarball becomes the `postgres/` folder of the Linux and macOS archives as it is. For Windows, `scripts/release/windows-postgres.mjs` takes EDB's zip (checked against the sha256 pinned in `scripts/release/pins.json`, which a test keeps equal to `PG_ZIP_SHA256` here), keeps `bin`, `lib`, `share` and EDB's two licence files, and lays the pgvector artifact over it. When you bump Postgres or pgvector here, change `scripts/release/pins.json` too (the test `release-workflows` fails until you do).
