#!/usr/bin/env bash
# Make a DRAFT GitHub release for a release version, with everything an installed Teiresias and a person need from it.
#
#   publish-draft.sh <archives folder> <list folder> <release-notes.txt> <tag> <version>
#
# <archives folder> is what the assemble job made (the archives, SHA256SUMS, the .sha256 files, install.sh, install.ps1); <list folder>
# is what the feed job made and signed (releases.json, releases.json.sig, surface-<version>.json). Needs gh, with GH_TOKEN and GH_REPO.
#
# It makes a draft and nothing else. A draft is seen only by people who can write to the repository, and nothing reaches a house until
# a person looks at it on GitHub and presses "Publish release": that is the last step, on purpose. The script never publishes,
# never edits or deletes a release, never makes the tag (the tag is what started the run) and refuses a development version.
# The Postgres bundles are not attached: they are inside each archive, and nothing fetches them apart from it.
set -euo pipefail

release="${1:?usage: publish-draft.sh <archives folder> <list folder> <release-notes.txt> <tag> <version>}"
feed="${2:?the folder with the signed list}"
notes="${3:?the release notes file}"
tag="${4:?the tag}"
version="${5:?the version}"

fail() { echo "::error::$*" >&2; exit 1; }

case "$version" in *-dev.*) fail "$version is a development build. Nothing is published for those." ;; esac
[ "$tag" = "v$version" ] || fail "the tag $tag is not v$version"
[ -f "$notes" ] || fail "$notes is missing: a release needs its notes (one short note a line)"

files=()
for target in linux-x64 linux-arm64 macos-arm64 macos-x64; do files+=("$release/teiresias-$version-$target.tar.gz" "$release/teiresias-$version-$target.tar.gz.sha256"); done
files+=("$release/teiresias-$version-windows-x64.zip" "$release/teiresias-$version-windows-x64.zip.sha256")
files+=("$release/SHA256SUMS" "$release/install.sh" "$release/install.ps1")
files+=("$feed/releases.json" "$feed/releases.json.sig" "$feed/surface-$version.json")
for f in "${files[@]}"; do [ -f "$f" ] || fail "$f is missing, so the release is not whole and no draft was made"; done

# The archives are the ones the sums list, and the list names this version: a mix-up of two runs' files stops here.
(cd "$release" && sha256sum -c SHA256SUMS > /dev/null) || fail "the archives do not match SHA256SUMS"
grep -F "\"version\": \"$version\"" "$feed/releases.json" > /dev/null || fail "the signed list does not name $version"

# A tag that already has a release (a draft left by an earlier run, or a published one) is not touched: look at it and delete a draft by hand.
if gh release view "$tag" > /dev/null 2>&1; then
  fail "$tag already has a release. Open it on GitHub: if it is only a draft, delete it and run this again; a published one is never replaced."
fi

# The notes: one note a line, as release-notes.txt has them, as a list.
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
while IFS= read -r line || [ -n "$line" ]; do
  line="$(printf '%s' "$line" | sed -e 's/\r$//' -e 's/^[[:space:]]*[-*][[:space:]]*//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  [ -z "$line" ] || printf -- '- %s\n' "$line" >> "$body"
done < "$notes"
[ -s "$body" ] || fail "$notes has no notes in it"
printf '\nCheck the archives with `sha256sum -c SHA256SUMS`. An installed Teiresias learns of this release from releases.json, which is signed.\n' >> "$body"

kind=()
case "$version" in *-*) kind=(--prerelease) ;; esac

gh release create "$tag" --draft --verify-tag --title "Teiresias $version" --notes-file "$body" "${kind[@]}" "${files[@]}"
echo "A DRAFT release for $tag was made. Nothing is public until a person presses Publish release on GitHub."
