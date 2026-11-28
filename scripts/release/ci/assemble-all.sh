#!/usr/bin/env bash
# Assemble every release archive from the built program and the Postgres pieces, and write the combined SHA256SUMS.
#
#   assemble-all.sh <build folder> <bundles folder> <out folder> <version> <commit> <all|linux-and-windows> [download address]
#
# <build folder> holds dist/cli.mjs, dist/THIRD-PARTY-SCOWL.txt, migrations/postgres, dashboard/dist, skills/teiresias and LICENSE (the build job's output);
# <bundles folder> is what check-bundles.sh checked (fetched by fetch-bundles.sh, or built in the same run). The download address,
# given for a release, is the folder the archives will be published at: it is written into the installers, which check what they
# download against the hashes written beside it. Without it the installers have no default address and take an archive's path.
# Every download here is hash-checked against a value pinned in
# scripts/release/pins.json: the Node runtimes by fetch-node.mjs, the EnterpriseDB zip by windows-postgres.mjs.
set -euo pipefail

build="$(realpath "${1:?build folder}")"
bundles="$(realpath "${2:?bundles folder}")"
out="${3:?out folder}"
version="${4:?version}"
commit="${5:?commit}"
which="${6:?all or linux-and-windows}"
base_url="${7:-}"

here="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$out"
out="$(realpath "$out")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

read -r pg_version pgvector_version edb_version edb_url < <(node -e '
  const p = require("'"$here"'/pins.json").postgres;
  console.log(p.version, p.pgvector, p.windowsEdbVersion, p.windowsZip.url);
')

targets=(windows-x64 linux-x64 linux-arm64)
[ "$which" = all ] && targets+=(macos-arm64 macos-x64)

for t in "${targets[@]}"; do
  echo "::group::$t"
  node "$here/fetch-node.mjs" --target "$t" --out "$work/node-$t"
  if [ "$t" = windows-x64 ]; then
    # EnterpriseDB's zip, slimmed, with pgvector laid over it. The licence of pgvector is the one the Linux bundle carries
    # (the same repository at the same commit).
    curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --output "$work/edb.zip" "$edb_url"
    linux="$bundles/postgres-$pg_version-pgvector-$pgvector_version-linux-x64/postgres-$pg_version-pgvector-$pgvector_version-linux-x64.tar.gz"
    mkdir -p "$work/lic"
    tar -xzf "$linux" -C "$work/lic" --strip-components=1 --wildcards '*/LICENSE-pgvector.txt'
    node "$here/windows-postgres.mjs" --edb-zip "$work/edb.zip" \
      --pgvector "$bundles/pgvector-$pgvector_version-pg$edb_version-windows-x64" \
      --pgvector-license "$work/lic/LICENSE-pgvector.txt" --out "$work/pg-windows-x64"
    rm -f "$work/edb.zip"
    pg="$work/pg-windows-x64"
  else
    pg="$bundles/postgres-$pg_version-pgvector-$pgvector_version-$t/postgres-$pg_version-pgvector-$pgvector_version-$t.tar.gz"
  fi
  node "$here/assemble.mjs" --target "$t" --version "$version" --commit "$commit" --build "$build" --node "$work/node-$t" --postgres "$pg" --out "$out"
  echo "::endgroup::"
done

# One list for the whole release, in the form `sha256sum -c` reads. The per-file .sha256 files are left out of it.
(cd "$out" && sha256sum teiresias-*.tar.gz teiresias-*.zip > SHA256SUMS && cat SHA256SUMS)

# Installers for this release, with the hashes above written into them.
address=()
[ -z "$base_url" ] || address=(--base-url "$base_url")
node "$here/make-installers.mjs" --sums "$out/SHA256SUMS" --version "$version" "${address[@]}" --out "$out"
ls -l "$out"
