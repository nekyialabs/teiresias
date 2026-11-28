#!/usr/bin/env bash
# The install, start to finish, on a real Linux: install.sh from a local file, then init, start, doctor, the headless
# host name check, stop, and an upgrade in place. Everything is under <work>; nothing is put on the PATH.
#
#   install-flow.sh <release folder> <work folder> [linux-x64|linux-arm64|macos-arm64|macos-x64]
#
# <release folder> is what the release workflow uploads: the archives, SHA256SUMS and the generated install.sh.
set -euo pipefail

release="$(realpath "${1:?release folder}")"
mkdir -p "${2:?work folder}"
work="$(cd "$2" && pwd)"
prefix="$work/app"
platform="${3:-linux-x64}"
archive="$(ls "$release"/teiresias-*-"$platform".tar.gz)"
check_sums() { if command -v sha256sum > /dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi; }
export TEIRESIAS_HOME="$work/home"
unset TEIRESIAS_PG_BIN

step() { echo; echo "=== $*"; }
fail() { echo "::error::$*" >&2; exit 1; }

step "the installer refuses a wrong archive (no sha256 it was made for matches)"
cp "$archive" "$work/other.tar.gz"
printf 'tampered' >> "$work/other.tar.gz"
if sh "$release/install.sh" --prefix "$work/should-not-exist" --no-path "$work/other.tar.gz"; then fail "the installer accepted a changed archive"; fi
[ ! -e "$work/should-not-exist" ] || fail "something was written for a refused archive"

step "install.sh, from a local file, hash built into the installer"
sh "$release/install.sh" --prefix "$prefix" --no-path "$archive"
"$prefix/teiresias" --version
"$prefix/runtime/node" --version
(cd "$prefix" && check_sums > /dev/null) && echo "SHA256SUMS of the installed tree: all match"

step "init"
"$prefix/teiresias" init --name Wren

step "start (in the background)"
nohup "$prefix/teiresias" start > "$work/start.log" 2>&1 &
mind=$!
ready=""
for _ in $(seq 1 240); do
  ready="$(grep -o 'http://127.0.0.1:[0-9]*/' "$work/start.log" | head -n 1 || true)"
  [ -n "$ready" ] && break
  kill -0 "$mind" 2>/dev/null || { cat "$work/start.log"; fail "Teiresias stopped while starting"; }
  sleep 0.5
done
[ -n "$ready" ] || { cat "$work/start.log"; fail "Teiresias did not start in two minutes"; }
cat "$work/start.log"
echo "address: $ready"

step "status, health, doctor"
"$prefix/teiresias" status
curl --fail --silent --show-error "${ready}health" | head -c 300; echo
"$prefix/teiresias" doctor

step "headless: an unlisted name cannot sign in; after hosts add, it can, and the cookie is Secure behind an https proxy"
# The house is claimed with the one-time setup code the person at the terminal can read.
setup_code="$("$prefix/teiresias" setup-code | grep -Eo '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}' | head -n 1)"
[ -n "$setup_code" ] || fail "setup-code did not show a code"
body="{\"password\":\"a long enough password for the check 2026\",\"code\":\"$setup_code\"}"
post() { # <host name> [extra header]
  curl --silent --show-error --output "$work/post.body" --dump-header "$work/post.head" --write-out '%{http_code}' \
    -H "Host: $1" -H 'Content-Type: application/json' -H 'X-Teiresias: 1' ${2:+-H "$2"} --data "$body" "${ready}api/setup/password"
}
code="$(post mind.example.ts.net 'X-Forwarded-Proto: https')"
[ "$code" = 403 ] || fail "an unlisted host name got $code, expected 403"
"$prefix/teiresias" hosts add mind.example.ts.net
"$prefix/teiresias" hosts list
"$prefix/teiresias" stop
wait "$mind" 2>/dev/null || true
nohup "$prefix/teiresias" start > "$work/start2.log" 2>&1 &
mind=$!
ready=""
for _ in $(seq 1 240); do
  ready="$(grep -o 'http://127.0.0.1:[0-9]*/' "$work/start2.log" | head -n 1 || true)"
  [ -n "$ready" ] && break
  sleep 0.5
done
[ -n "$ready" ] || { cat "$work/start2.log"; fail "Teiresias did not start again"; }
code="$(post other.example.net 'X-Forwarded-Proto: https')"
[ "$code" = 403 ] || fail "a name that was not added got $code, expected 403"
code="$(post mind.example.ts.net 'X-Forwarded-Proto: https')"
[ "$code" = 201 ] || { cat "$work/post.body"; fail "the added name got $code, expected 201"; }
grep -i '^set-cookie:' "$work/post.head" | grep -qi '; secure' || { cat "$work/post.head"; fail "the session cookie is not Secure behind an https proxy"; }
echo "the cookie is Secure"

step "stop"
"$prefix/teiresias" stop
wait "$mind" 2>/dev/null || true
"$prefix/teiresias" status && fail "status says it is still running" || test $? -eq 3

step "upgrade in place over the same folder: the data stays"
sh "$release/install.sh" --prefix "$prefix" --no-path "$archive"
[ -f "$TEIRESIAS_HOME/install.json" ] || fail "the data was touched by the upgrade"
"$prefix/teiresias" doctor
echo; echo "install flow: all good"
