#!/usr/bin/env bash
# `teiresias service install | status | restart | uninstall` against the real launchd of a Mac.
#
#   service-flow-macos.sh <installed folder> <work folder>
#
# The agent is loaded into the user's graphical session (gui/<uid>). When this computer has none (a build runner
# that nobody is logged in to), this says so and stops without failing: that is the runner, not Teiresias.
set -euo pipefail

prefix="$(cd "${1:?installed folder}" && pwd)"
work="$(cd "${2:?work folder}" && pwd)"
home="$work/home-service"
tea="$prefix/teiresias"
fail() { echo "::error::$*" >&2; exit 1; }
step() { echo; echo "=== $*"; }

if ! launchctl print "gui/$(id -u)" > /dev/null 2>&1; then
  echo "::notice::this runner has no graphical session for launchd (gui/$(id -u)), so the launch agent was not registered here"
  step "service install --dry-run still works"
  TEIRESIAS_HOME="$home" "$tea" init --name Wren
  "$tea" service install --dry-run --home "$home"
  exit 0
fi

step "init a home for the service"
TEIRESIAS_HOME="$home" "$tea" init --name Wren

step "service install"
"$tea" service install --home "$home"
plist="$HOME/Library/LaunchAgents/org.teiresias.server.plist"
[ -f "$plist" ] || fail "the agent file was not written"
plutil -lint "$plist"

step "it starts on its own"
up=""
for _ in $(seq 1 240); do "$tea" status --home "$home" > /dev/null 2>&1 && { up=yes; break; }; sleep 0.5; done
[ -n "$up" ] || { launchctl print "gui/$(id -u)/org.teiresias.server" || true; tail -n 40 "$HOME/Library/Logs/Teiresias/teiresias.log" || true; fail "the agent did not start Teiresias"; }
"$tea" status --home "$home"
status_text="$("$tea" service status --home "$home")"
echo "$status_text"

step "a crash is restarted"
pid="$(launchctl print "gui/$(id -u)/org.teiresias.server" | sed -n 's/^[[:space:]]*pid = \([0-9]*\).*/\1/p' | head -n 1)"
[ -n "$pid" ] || fail "launchd does not say which process it started"
echo "killing process $pid"
kill -9 "$pid"
back=""
for _ in $(seq 1 240); do
  if "$tea" status --home "$home" > /dev/null 2>&1; then
    new="$(launchctl print "gui/$(id -u)/org.teiresias.server" | sed -n 's/^[[:space:]]*pid = \([0-9]*\).*/\1/p' | head -n 1)"
    [ -n "$new" ] && [ "$new" != "$pid" ] && { back=yes; break; }
  fi
  sleep 0.5
done
[ -n "$back" ] || fail "it was not restarted after being killed"
echo "restarted as process $new"

step "service uninstall"
"$tea" service uninstall --home "$home"
"$tea" stop --home "$home" || true
[ ! -e "$plist" ] || fail "the agent file is still there"
"$tea" service status --home "$home" && fail "status says installed after uninstall" || test $? -eq 3
echo; echo "service flow (macOS): all good"
