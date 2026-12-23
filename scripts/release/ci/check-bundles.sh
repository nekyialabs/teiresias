#!/usr/bin/env bash
# Check the Postgres pieces of a release, whichever way they got here, before anything is assembled from them.
#
#   check-bundles.sh <bundles folder> <all|linux-and-windows>
#
# <bundles folder> holds one folder per artifact, named as the artifact: what the download steps of release.yml write (with a
# pattern, actions/download-artifact makes those folders only when it matches more than one), and what fetch-bundles.sh writes. The names come from the versions pinned in scripts/release/pins.json, so a bundle
# of another Postgres or pgvector than the pinned one is not found and the check fails (a test keeps those pins equal to the
# ones in postgres-unix.yml and pgvector-windows.yml). For each bundle it checks
#   - the folder is there and holds the tarball and its .sha256 (Windows: the files and SHA256SUMS);
#   - the tarball matches its .sha256. That shows only that nothing was damaged on the way down: whoever could change the
#     tarball could change that file too. What vouches for a bundle is where it came from: for a release, the same run and the
#     same commit built it (release.yml calls postgres-unix.yml and pgvector-windows.yml); for a development build,
#     fetch-bundles.sh checks the run and the workflow file;
#   - the tarball's one top folder is the pinned name and holds bin/postgres.
set -euo pipefail

out="${1:?usage: check-bundles.sh <bundles folder> <all|linux-and-windows>}"
which="${2:?say all or linux-and-windows}"

fail() { echo "::error::$*" >&2; exit 1; }

read -r pg_version pgvector_version edb_version < <(node -e '
  const p = require("./scripts/release/pins.json").postgres;
  console.log(p.version, p.pgvector, p.windowsEdbVersion);
')

targets=(linux-x64 linux-arm64)
[ "$which" = all ] && targets+=(macos-arm64 macos-x64)
for t in "${targets[@]}"; do
  name="postgres-$pg_version-pgvector-$pgvector_version-$t"
  [ -f "$out/$name/$name.tar.gz" ] || fail "the Postgres bundle $name is missing from $out (the pinned versions are Postgres $pg_version and pgvector $pgvector_version)"
  (cd "$out/$name" && sha256sum -c "$name.tar.gz.sha256") || fail "$name does not match its .sha256"
  top="$(tar -tzf "$out/$name/$name.tar.gz" | sed -n 1p)"
  [ "${top%/}" = "$name" ] || fail "$name.tar.gz does not hold the folder $name (its first entry is $top)"
  tar -tzf "$out/$name/$name.tar.gz" | grep -Fx "$name/bin/postgres" > /dev/null || fail "$name.tar.gz has no bin/postgres"
  echo "$name: checked"
done

win="pgvector-$pgvector_version-pg$edb_version-windows-x64"
[ -f "$out/$win/SHA256SUMS" ] || fail "the pgvector bundle $win is missing from $out"
(cd "$out/$win" && sha256sum -c SHA256SUMS) || fail "$win does not match its SHA256SUMS"
echo "$win: checked"
