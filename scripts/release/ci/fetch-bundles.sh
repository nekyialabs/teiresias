#!/usr/bin/env bash
# Get the Postgres pieces for a DEVELOPMENT build from earlier runs of the workflows that built them, and check where they came from.
#
#   fetch-bundles.sh <out folder> <all|linux-and-windows> [postgres-unix run id] [pgvector-windows run id]
#
# A real release does not use this: release.yml builds the bundles again in its own run (it calls postgres-unix.yml and
# pgvector-windows.yml) so they never expire and what they are built from is current, and check-bundles.sh checks them.
# A development build runs often, and building the four Unix bundles costs about ninety billed minutes (macOS is billed at
# ten times), so it takes the bundles an earlier run already built. Before it trusts a run it checks that
#   - the run is one of that workflow, on main, and succeeded;
#   - the workflow file at the run's commit is byte for byte the one in this checkout (so the bundles were made by
#     exactly the build the repository describes now);
#   - the tarball matches the .sha256 that came in the same artifact, and is the pinned version (check-bundles.sh). That
#     only shows the artifact was not damaged on the way down: whoever could change the tarball could change that file
#     too. What vouches for the bundle is the first two points, and the fact that the artifact was uploaded by a run of
#     this repository's own workflow.
# With no run id given, the latest successful run on main is used. Artifacts are kept 90 days: when one has expired this
# says so, and the answer is to run that workflow again.
#
# Needs: gh (GH_TOKEN with actions: read), GITHUB_REPOSITORY, a checkout of the repository as the current folder.
# Writes: <out>/<artifact name>/..., and postgres_run_id / pgvector_run_id to $GITHUB_OUTPUT when that is set.
set -euo pipefail

out="${1:?usage: fetch-bundles.sh <out folder> <all|linux-and-windows> [run id] [run id]}"
which="${2:?say all or linux-and-windows}"
pg_run="${3:-}"
vec_run="${4:-}"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}"
export GH_REPO="$repo"

fail() { echo "::error::$*" >&2; exit 1; }

read -r pg_version pgvector_version edb_version < <(node -e '
  const p = require("./scripts/release/pins.json").postgres;
  console.log(p.version, p.pgvector, p.windowsEdbVersion);
')

verify_run() { # <run id> <workflow file name>
  local id="$1" file="$2" path conclusion branch sha then now
  read -r path conclusion branch sha < <(gh api "repos/$repo/actions/runs/$id" --jq '[.path, .conclusion, .head_branch, .head_sha] | @tsv')
  [ "$path" = ".github/workflows/$file" ] || fail "run $id is of $path, not $file"
  [ "$conclusion" = success ] || fail "run $id of $file did not succeed ($conclusion)"
  [ "$branch" = main ] || fail "run $id of $file was on $branch, not main"
  then="$(gh api "repos/$repo/contents/.github/workflows/$file?ref=$sha" --jq .sha)"
  now="$(git rev-parse "HEAD:.github/workflows/$file")"
  [ "$then" = "$now" ] || fail "$file has changed since run $id (commit $sha): run it again on main and use that run"
  echo "run $id of $file: on main at ${sha:0:12}, succeeded, and the workflow file is the one in this checkout"
}

latest() { # <workflow file name>
  local id
  id="$(gh run list --workflow "$1" --branch main --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')"
  [ -n "$id" ] || fail "no successful run of $1 on main was found: run it first"
  echo "$id"
}

download() { # <run id> <artifact name>
  gh run download "$1" -n "$2" -D "$out/$2" || fail "artifact $2 of run $1 could not be downloaded (it may have expired; run the workflow again)"
}

mkdir -p "$out"

[ -n "$pg_run" ] || pg_run="$(latest postgres-unix.yml)"
verify_run "$pg_run" postgres-unix.yml
targets=(linux-x64 linux-arm64)
[ "$which" = all ] && targets+=(macos-arm64 macos-x64)
for t in "${targets[@]}"; do
  name="postgres-$pg_version-pgvector-$pgvector_version-$t"
  download "$pg_run" "$name"
done

[ -n "$vec_run" ] || vec_run="$(latest pgvector-windows.yml)"
verify_run "$vec_run" pgvector-windows.yml
download "$vec_run" "pgvector-$pgvector_version-pg$edb_version-windows-x64"

bash "$(dirname "$0")/check-bundles.sh" "$out" "$which"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  { echo "postgres_run_id=$pg_run"; echo "pgvector_run_id=$vec_run"; } >> "$GITHUB_OUTPUT"
fi
ls -l "$out"/*
