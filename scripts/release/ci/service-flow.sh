#!/usr/bin/env bash
# `teiresias service install | status | uninstall` against the real systemd of this computer.
#
#   service-flow.sh <installed folder> <work folder> <user|system>
#
# user:   a per-user unit. Needs a user systemd (loginctl enable-linger gives one on a server); when there is none
#         this says so and stops without failing, because that is the runner, not Teiresias.
# system: /etc/systemd/system/teiresias.service, through sudo, running as the user who ran sudo.
set -euo pipefail

prefix="$(realpath "${1:?installed folder}")"
work="$(realpath "${2:?work folder}")"
mode="${3:?user or system}"
home="$work/home-service-$mode"
tea="$prefix/teiresias"
fail() { echo "::error::$*" >&2; exit 1; }
step() { echo; echo "=== $*"; }

if [ "$mode" = user ]; then
  sudo loginctl enable-linger "$(id -un)" || true
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  for _ in $(seq 1 30); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  if ! systemctl --user show-environment > /dev/null 2>&1; then
    echo "::notice::this runner has no user systemd, so the per-user service was not registered here"
    exit 0
  fi
  run() { "$tea" "$@"; }
  sctl() { systemctl --user "$@"; }
  flag=(--user)
else
  run() { sudo "$tea" "$@"; }
  sctl() { sudo systemctl "$@"; }
  flag=(--system)
fi

step "init a home for the service"
TEIRESIAS_HOME="$home" "$tea" init --name Wren

step "service install --dry-run says what it would do and changes nothing"
run service install "${flag[@]}" --home "$home" --dry-run
run service status "${flag[@]}" --home "$home" && fail "status says installed after a dry run" || test $? -eq 3

step "service install"
run service install "${flag[@]}" --home "$home"

step "it starts on its own"
up=""
for _ in $(seq 1 240); do
  if "$tea" status --home "$home" > /dev/null 2>&1; then up=yes; break; fi
  sleep 0.5
done
[ -n "$up" ] || { sctl status teiresias.service --no-pager || true; fail "the service did not start Teiresias"; }
"$tea" status --home "$home"
status_text="$(run service status "${flag[@]}" --home "$home")"
echo "$status_text"
grep -q 'active (running)' <<< "$status_text" || fail "service status does not say active (running)"

step "a stop on purpose stays stopped (Restart=on-failure)"
"$tea" stop --home "$home"
sleep 15
"$tea" status --home "$home" && fail "the service started it again after a clean stop" || test $? -eq 3
sctl start teiresias.service

step "a crash is restarted"
up=""
for _ in $(seq 1 240); do "$tea" status --home "$home" > /dev/null 2>&1 && { up=yes; break; }; sleep 0.5; done
[ -n "$up" ] || fail "it did not come back up after the manual start"
pid="$(sctl show teiresias.service --property=MainPID --value)"
echo "killing process $pid"
sudo kill -9 "$pid"
back=""
for _ in $(seq 1 240); do
  if "$tea" status --home "$home" > /dev/null 2>&1; then
    new="$(sctl show teiresias.service --property=MainPID --value)"
    [ "$new" != "$pid" ] && { back=yes; break; }
  fi
  sleep 0.5
done
[ -n "$back" ] || fail "it was not restarted after being killed"
echo "restarted as process $new"

step "service uninstall"
run service uninstall "${flag[@]}" --home "$home"
for _ in $(seq 1 120); do "$tea" status --home "$home" > /dev/null 2>&1 || break; sleep 0.5; done
"$tea" status --home "$home" && fail "Teiresias is still running after uninstall" || test $? -eq 3
run service status "${flag[@]}" --home "$home" && fail "status says installed after uninstall" || test $? -eq 3
if [ "$mode" = system ]; then [ ! -e /etc/systemd/system/teiresias.service ] || fail "the unit file is still there"
else [ ! -e "$HOME/.config/systemd/user/teiresias.service" ] || fail "the unit file is still there"; fi
echo; echo "service flow ($mode): all good"
