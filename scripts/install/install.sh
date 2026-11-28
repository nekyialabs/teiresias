#!/bin/sh
# Teiresias installer for Linux and macOS.
#
#   sh install.sh [options] [ARCHIVE]
#
# ARCHIVE is a release archive: a file on this computer (teiresias-<version>-<os>-<arch>.tar.gz) or an https:// address.
# Left out, it is the release this installer was made for.
#
# The archive is checked against a sha256 BEFORE anything is unpacked. The value comes from this script (the release
# it was made for), from --sha256, or from a SHA256SUMS file beside a local archive. It is never taken from the
# download itself, because whoever could swap the archive could swap that too.
#
# Upgrading backs the house up first (with the program that is installed, `teiresias backup`), then replaces the program
# folder and keeps the old one beside it (<prefix>.previous-<version>), as `teiresias update` does. The next start
# changes each mind's database for the new version; the backup and the old program are the way back.

set -eu

# --- pinned by the release: scripts/release/make-installers.mjs fills these in for the release it publishes ---
RELEASE_VERSION=""
RELEASE_BASE_URL=""
PIN_linux_x64=""
PIN_linux_arm64=""
PIN_macos_arm64=""
PIN_macos_x64=""
# --- end of pins ---

say() { printf '%s\n' "$*"; }
fail() { printf 'Teiresias install: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
Usage: sh install.sh [options] [ARCHIVE]

  ARCHIVE         a release archive on this computer, or an https:// address
                  (left out: the release this installer was made for)

Options:
  --prefix DIR    where the program goes
                  (default: ~/.local/lib/teiresias on Linux, ~/Applications/Teiresias on macOS)
  --no-path       do not put "teiresias" on your PATH
  --bin-dir DIR   where the "teiresias" link goes (default: ~/.local/bin)
  --sha256 HEX    the archive's sha256, when it is not the release this installer was made for
  --no-backup     upgrading: do not back the house up first (only if you have a backup of your own)
  -h, --help      this text

Running the installer again upgrades in place. It backs the house up first and keeps
the old program beside the new one, so there is a way back.
USAGE
}

PREFIX=""
BIN_DIR=""
NO_PATH=0
NO_BACKUP=0
SHA_GIVEN=""
SOURCE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) [ $# -ge 2 ] || fail "--prefix needs a folder"; PREFIX="$2"; shift 2 ;;
    --prefix=*) PREFIX="${1#--prefix=}"; shift ;;
    --bin-dir) [ $# -ge 2 ] || fail "--bin-dir needs a folder"; BIN_DIR="$2"; shift 2 ;;
    --bin-dir=*) BIN_DIR="${1#--bin-dir=}"; shift ;;
    --sha256) [ $# -ge 2 ] || fail "--sha256 needs a value"; SHA_GIVEN="$2"; shift 2 ;;
    --sha256=*) SHA_GIVEN="${1#--sha256=}"; shift ;;
    --no-path) NO_PATH=1; shift ;;
    --no-backup) NO_BACKUP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; fail "I do not know the option $1" ;;
    *) [ -z "$SOURCE" ] || fail "only one archive can be given"; SOURCE="$1"; shift ;;
  esac
done

# --- how it looks ---------------------------------------------------------------
# Colour only on a terminal, and not when NO_COLOR or CI is set. The banner's twinkle (1.3 seconds, no longer) only on a
# terminal that is not "dumb", and with colour, since it moves the cursor. Anywhere else the same text is printed with
# no escape sequence in it, all at once. Plain ASCII throughout.
COLOR=0
MOTION=0
if [ -t 1 ] && [ "${TERM:-}" != dumb ]; then
  MOTION=1
  if [ -z "${NO_COLOR:-}" ] && [ -z "${CI:-}" ]; then COLOR=1; fi
fi

banner_rows() {
  cat <<'BANNER'
       .         . *     . .     *
    .. .                                                     . .
            ______     _                _                        .
           /_  __/__  (_)_______  _____(_)___ ______             .
            / / / _ \/ / ___/ _ \/ ___/ / __ `/ ___/            .
           / / /  __/ / /  /  __(__  ) / /_/ (__  )      .
.    *.   /_/  \___/_/_/   \___/____/_/\__,_/____/          .  .

                      a home for an AI mind's memory
             .           .             .               .   .    *
BANNER
}

# One drawing of the banner: $1 is the frame of the motion, or -1 for the still banner. A "." or a "*" is a star (a "*"
# twinkles); everything else is the wordmark and its line, and a short band of the letters is bright as the sheen passes.
paint_banner() {
  banner_rows | awk -v f="$1" -v color="$COLOR" '
    BEGIN { esc = sprintf("%c", 27); tw = ".+*+." }
    function paint(code, s) { return color ? esc "[" code "m" s esc "[0m" : s }
    {
      r = NR - 1; out = ""
      for (c = 0; c < length($0); c++) {
        ch = substr($0, c + 1, 1)
        if (ch == " ") { out = out ch; continue }
        if (ch == "." || ch == "*") {
          shown = ch
          if (ch == "*" && f >= 0) shown = substr(tw, (f + c + r * 3) % 5 + 1, 1)
          out = out paint(ch == "*" ? "37" : "90", shown)
        } else if (r == 8) {
          out = out paint("90", ch)
        } else {
          d = c - (8 + f * 4); if (d < 0) d = -d
          out = out paint(f >= 0 && d <= 2 ? "1;97" : "37", ch)
        }
      }
      print out
    }'
}

show_banner() {
  # The banner is only a picture: without awk to colour it there is none, and the install goes on.
  command -v awk >/dev/null 2>&1 || return 0
  if [ "$COLOR" = 1 ] && [ "$MOTION" = 1 ]; then
    f=0
    began="$(now_ms)"
    paint_banner 0
    # At most 1.3 seconds, however slow the computer is: the frames stop when the time is up.
    while [ "$f" -lt 12 ] && [ $(( $(now_ms) - began )) -lt 1000 ]; do
      sleep 0.1 2>/dev/null || break
      f=$((f + 1))
      printf '\033[10A\r'
      paint_banner "$f"
    done
    sleep 0.1 2>/dev/null || true
    printf '\033[10A\r'
  fi
  paint_banner -1
}

now_ms() {
  n="$(date +%s%N 2>/dev/null || echo x)"
  case "$n" in
    *[!0-9]*) echo $(( $(date +%s) * 1000 )) ;;
    *) echo $(( n / 1000000 )) ;;
  esac
}

time_label() {
  if [ "$1" -lt 100 ]; then printf '<0.1s'
  elif [ "$1" -lt 10000 ]; then t=$(( ($1 + 50) / 100 )); printf '%d.%ds' $(( t / 10 )) $(( t % 10 ))
  else printf '%ds' $(( ($1 + 500) / 1000 )); fi
}

# A path or an address that does not fit on an ok line goes on a line of its own under it, indented to the text.
detail() { printf '     %s\n' "$1"; }

# "  ok <what>", and, when it is given how long it took, that right-aligned in a column.
ok() {
  if [ "$COLOR" = 1 ]; then printf '  \033[90mok\033[0m %s' "$1"; else printf '  ok %s' "$1"; fi
  if [ $# -ge 2 ]; then
    label="$(time_label "$2")"
    pad=$(( 76 - 5 - ${#1} - ${#label} ))
    [ "$pad" -ge 2 ] || pad=2
    while [ "$pad" -gt 0 ]; do printf ' '; pad=$((pad - 1)); done
    if [ "$COLOR" = 1 ]; then printf '\033[90m%s\033[0m' "$label"; else printf '%s' "$label"; fi
  fi
  printf '
'
}

# --- which system this is ---------------------------------------------------
# The house's home, as the program finds it (src/install/paths.ts): TEIRESIAS_HOME, else the usual place for this system.
house_home() {
  if [ -n "${TEIRESIAS_HOME:-}" ]; then printf '%s' "$TEIRESIAS_HOME"; return; fi
  if [ "$OS" = macos ]; then printf '%s' "$HOME/Library/Application Support/Teiresias"; return; fi
  case "${XDG_DATA_HOME:-}" in
    /*) printf '%s' "$XDG_DATA_HOME/teiresias" ;;
    *) printf '%s' "$HOME/.local/share/teiresias" ;;
  esac
}

case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=macos ;;
  *) fail "this installer is for Linux and macOS. On Windows use install.ps1." ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) fail "Teiresias has no build for the processor $(uname -m)." ;;
esac
# A shell running under Rosetta reports x86_64 on an Apple-silicon Mac: install the native build.
if [ "$OS" = macos ] && [ "$ARCH" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then ARCH=arm64; fi
PLATFORM="$OS-$ARCH"
case "$PLATFORM" in
  linux-x64|linux-arm64|macos-arm64|macos-x64) ;;
  *) fail "Teiresias has no build for $PLATFORM." ;;
esac
PIN_NAME="PIN_$(printf '%s' "$PLATFORM" | tr '-' '_')"
eval "PINNED=\${$PIN_NAME}"

if [ -z "$PREFIX" ]; then
  if [ "$OS" = macos ]; then PREFIX="$HOME/Applications/Teiresias"; else PREFIX="$HOME/.local/lib/teiresias"; fi
fi
case "$PREFIX" in /*) ;; *) PREFIX="$(pwd)/$PREFIX" ;; esac
PREFIX="${PREFIX%/}"
[ -n "$BIN_DIR" ] || BIN_DIR="$HOME/.local/bin"
case "$BIN_DIR" in /*) ;; *) BIN_DIR="$(pwd)/$BIN_DIR" ;; esac

# --- the tools it needs -------------------------------------------------------
command -v tar >/dev/null 2>&1 || fail "tar is needed and was not found."
if command -v sha256sum >/dev/null 2>&1; then
  hash_of() { sha256sum "$1" | cut -d ' ' -f 1; }
  check_sums() { sha256sum -c SHA256SUMS; }
elif command -v shasum >/dev/null 2>&1; then
  hash_of() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
  check_sums() { shasum -a 256 -c SHA256SUMS; }
else
  fail "neither sha256sum nor shasum was found, so the download cannot be checked."
fi

# --- the banner -----------------------------------------------------------------
say ""
show_banner
say ""

# --- where the archive comes from ---------------------------------------------
if [ -z "$SOURCE" ]; then
  if [ -n "$RELEASE_BASE_URL" ] && [ -n "$RELEASE_VERSION" ]; then
    SOURCE="${RELEASE_BASE_URL%/}/teiresias-$RELEASE_VERSION-$PLATFORM.tar.gz"
  else
    usage >&2
    fail "say which archive to install: a file on this computer or an https:// address."
  fi
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/teiresias-install.XXXXXX")"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

case "$SOURCE" in
  https://*)
    ARCHIVE="$WORK/$(basename "$SOURCE")"
    say "  Downloading"
    detail "$SOURCE"
    STEP=$(now_ms)
    if command -v curl >/dev/null 2>&1; then
      curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --tlsv1.2 --output "$ARCHIVE" "$SOURCE" || fail "the download failed."
    elif command -v wget >/dev/null 2>&1; then
      wget --quiet --https-only --output-document="$ARCHIVE" "$SOURCE" || fail "the download failed."
    else
      fail "curl or wget is needed to download, and neither was found. Download the archive yourself and give its path."
    fi
    ok "Downloaded $(basename "$SOURCE")" $(( $(now_ms) - STEP ))
    LOCAL=0
    ;;
  http://*) fail "plain http:// is not accepted for a download. Use https://, or download the archive yourself and give its path." ;;
  *)
    [ -f "$SOURCE" ] || fail "there is no file at $SOURCE."
    ARCHIVE="$SOURCE"
    LOCAL=1
    ;;
esac
ARCHIVE_NAME="$(basename "$ARCHIVE")"

# --- what it must hash to -------------------------------------------------------
WANT=""
WHERE=""
WHERE_OK=""
if [ -n "$SHA_GIVEN" ]; then
  WANT="$SHA_GIVEN"; WHERE="the --sha256 you gave"; WHERE_OK="$WHERE"
elif [ -n "$PINNED" ]; then
  WANT="$PINNED"; WHERE="the value built into this installer for $PLATFORM"; WHERE_OK=""
elif [ "$LOCAL" = 1 ]; then
  DIR="$(cd "$(dirname "$ARCHIVE")" && pwd)"
  # the file name is compared as text (awk ==), not used as a pattern: it may hold dots and other characters a pattern reads
  FOUND=""
  if [ -f "$DIR/SHA256SUMS" ]; then
    FOUND="$(awk -v n="$ARCHIVE_NAME" '{ name = $2; sub(/^\*/, "", name); if (name == n && length($1) == 64) { print $1; exit } }' "$DIR/SHA256SUMS")"
  fi
  if [ -n "$FOUND" ]; then
    WANT="$FOUND"; WHERE="$DIR/SHA256SUMS"; WHERE_OK="SHA256SUMS beside the archive"
  elif [ -f "$ARCHIVE.sha256" ]; then
    WANT="$(cut -c 1-64 "$ARCHIVE.sha256" | head -n 1)"; WHERE="$ARCHIVE.sha256"; WHERE_OK="the .sha256 file beside it"
  fi
fi
[ -n "$WANT" ] || fail "I have no sha256 to check $ARCHIVE_NAME against. Give one with --sha256 <hex>, or put a SHA256SUMS file beside the archive. (A checksum that came inside the same download proves nothing, so none is looked for there.)"
WANT="$(printf '%s' "$WANT" | tr 'A-F' 'a-f' | tr -d ' \r\n')"
case "$WANT" in
  *[!0-9a-f]*) fail "the sha256 from $WHERE is not 64 hexadecimal characters." ;;
esac
[ "${#WANT}" -eq 64 ] || fail "the sha256 from $WHERE is not 64 hexadecimal characters."

STEP=$(now_ms)
GOT="$(hash_of "$ARCHIVE")"
if [ "$GOT" != "$WANT" ]; then
  fail "the archive does not match its sha256, so nothing was installed.
  expected $WANT (from $WHERE)
  found    $GOT
If you meant to install a different release than the one this installer was made for, give its sha256 with --sha256."
fi
if [ -n "$WHERE_OK" ]; then
  ok "The archive matches the sha256 from $WHERE_OK" $(( $(now_ms) - STEP ))
else
  # (the one that does not fit on a line: the value built into this installer)
  ok "The archive matches its sha256" $(( $(now_ms) - STEP ))
  detail "from $WHERE"
fi

# --- unpack beside the destination, then check what came out --------------------
STEP=$(now_ms)
PARENT="$(dirname "$PREFIX")"
mkdir -p "$PARENT" || fail "cannot make $PARENT."
STAGE="$(mktemp -d "$PARENT/.teiresias-unpack.XXXXXX")" || fail "cannot write in $PARENT."
trap 'rm -rf "$WORK" "$STAGE"' EXIT
tar -xzf "$ARCHIVE" -C "$STAGE" || fail "the archive could not be unpacked."
TOP=""
for entry in "$STAGE"/*; do
  [ -d "$entry" ] || fail "the archive does not have the layout of a Teiresias release."
  [ -z "$TOP" ] || fail "the archive does not have the layout of a Teiresias release (more than one top folder)."
  TOP="$entry"
done
[ -n "$TOP" ] && [ -f "$TOP/release.json" ] && [ -f "$TOP/dist/cli.mjs" ] && [ -x "$TOP/runtime/node" ] && [ -x "$TOP/teiresias" ] ||
  fail "the archive does not have the layout of a Teiresias release."
if ! grep -q "\"os\": \"$OS\"" "$TOP/release.json" || ! grep -q "\"arch\": \"$ARCH\"" "$TOP/release.json"; then
  fail "this archive is for another system than this one ($PLATFORM)."
fi
( cd "$TOP" && check_sums ) >/dev/null 2>&1 || fail "the unpacked files do not match the archive's own SHA256SUMS: the archive is damaged. Nothing was installed."
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' "$TOP/release.json" | head -n 1)"
ok "Unpacked it and checked every file" $(( $(now_ms) - STEP ))

if [ "$OS" = macos ] && command -v xattr >/dev/null 2>&1; then
  # A file that came through a browser is "quarantined" and macOS refuses to run its programs until it is cleared.
  xattr -dr com.apple.quarantine "$TOP" 2>/dev/null || true
fi

# --- put it in place; an earlier install is replaced, not merged ------------------
STEP=$(now_ms)
UPGRADING=0
PREVIOUS=""
if [ -e "$PREFIX" ]; then
  [ -d "$PREFIX" ] && [ -f "$PREFIX/release.json" ] || fail "$PREFIX exists and is not a Teiresias install, so I will not replace it. Choose another place with --prefix."
  if [ -x "$PREFIX/teiresias" ] && "$PREFIX/teiresias" status >/dev/null 2>&1; then
    fail "Teiresias is running from $PREFIX. Stop it first (teiresias stop), then run this again. (If it runs as a service, \"teiresias service restart\" starts it again afterwards.)"
  fi
  UPGRADING=1
  OLD_VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' "$PREFIX/release.json" | head -n 1)"
  # The house is backed up first, by the program that made it, while nothing has been changed: the next start changes each
  # mind's database for the new version, and this backup is the way back for the data (teiresias restore).
  HOUSE="$(house_home)"
  if [ "$NO_BACKUP" = 0 ] && [ -n "$HOUSE" ] && grep -q '"initialized": true' "$HOUSE/install.json" 2>/dev/null; then
    BSTEP=$(now_ms)
    if ! BACKUP_SAID="$("$PREFIX/teiresias" backup 2>&1)"; then
      printf '%s\n' "$BACKUP_SAID" >&2
      fail "the house could not be backed up before the upgrade, so nothing was changed. Fix what it says above and run this again (or, if you have a backup of your own, run it with --no-backup)."
    fi
    ok "Backed up the house first" $(( $(now_ms) - BSTEP ))
    BACKUP_LINE="$(printf '%s\n' "$BACKUP_SAID" | grep -m 1 '/backups/' || true)"
    [ -z "$BACKUP_LINE" ] || detail "$(printf '%s' "$BACKUP_LINE" | sed 's/^ *//')"
  fi
  # The old program is kept beside the new one (as `teiresias update` keeps it), so going back by hand is possible.
  case "$OLD_VERSION" in
    [0-9]*.[0-9]*.[0-9]*)
      PREVIOUS="$PREFIX.previous-$OLD_VERSION"
      n=2
      while [ -e "$PREVIOUS" ]; do PREVIOUS="$PREFIX.previous-$OLD_VERSION-$n"; n=$((n + 1)); done
      KEEP=1 ;;
    *) PREVIOUS="$PARENT/.teiresias-previous.$$"; KEEP=0 ;;
  esac
  rm -f "$PREFIX/kept-after-update.json"
  mv "$PREFIX" "$PREVIOUS" || fail "cannot move the old install out of the way."
fi
if ! mv "$TOP" "$PREFIX"; then
  [ -z "$PREVIOUS" ] || mv "$PREVIOUS" "$PREFIX"
  fail "cannot put the new files at $PREFIX."
fi
if ! "$PREFIX/teiresias" --version >/dev/null 2>&1; then
  rm -rf "$PREFIX"
  [ -z "$PREVIOUS" ] || mv "$PREVIOUS" "$PREFIX"
  fail "the new program would not start on this computer${PREVIOUS:+, so the old one was put back}. Nothing was changed."
fi
KEPT=""
if [ -n "$PREVIOUS" ]; then
  if [ "$KEEP" = 1 ]; then
    # Marked as kept (src/updates/guard.ts), so that `teiresias start` and `update` do not take it for the leftover of an update that
    # stopped part-way. The one an earlier upgrade kept goes, so at most one stays (only one that is marked as kept under its own name).
    KEPT_NAME="$(basename "$PREVIOUS")"
    printf '{\n  "format": 1,\n  "kept": "%s",\n  "from": "%s",\n  "to": "%s",\n  "at": "%s"\n}\n' "$KEPT_NAME" "$OLD_VERSION" "$VERSION" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$PREVIOUS/kept-after-update.json" || true
    for older in "$PREFIX".previous-*; do
      [ -d "$older" ] && [ "$older" != "$PREVIOUS" ] || continue
      grep -q "\"kept\": \"$(basename "$older")\"" "$older/kept-after-update.json" 2>/dev/null && rm -rf "$older"
    done
    KEPT="$PREVIOUS"
  else
    rm -rf "$PREVIOUS"
  fi
fi
if [ "$UPGRADING" = 1 ]; then ok "Replaced the program" $(( $(now_ms) - STEP )); else ok "Put it in place" $(( $(now_ms) - STEP )); fi
detail "$PREFIX"

# --- on the PATH ----------------------------------------------------------------
LINKED=0
if [ "$NO_PATH" = 0 ]; then
  mkdir -p "$BIN_DIR" || fail "cannot make $BIN_DIR."
  if [ -e "$BIN_DIR/teiresias" ] && [ ! -h "$BIN_DIR/teiresias" ]; then
    say "Note: $BIN_DIR/teiresias is a file I did not make, so I left it alone."
  else
    ln -sfn "$PREFIX/teiresias" "$BIN_DIR/teiresias"
    LINKED=1
    ok "Linked it on your PATH"
    detail "$BIN_DIR/teiresias"
  fi
fi

say ""
if [ "$UPGRADING" = 1 ]; then
  say "Teiresias is upgraded to $VERSION at $PREFIX. The next start changes each mind's database for $VERSION."
  [ -z "$KEPT" ] || say "The old program is kept beside it, at $KEPT, until the next upgrade."
else say "Teiresias $VERSION is installed at $PREFIX."; fi
if [ "$LINKED" = 1 ]; then
  say "The command is $BIN_DIR/teiresias."
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) say "$BIN_DIR is not on your PATH yet. Add this line to your shell's startup file (for example ~/.profile or ~/.zshrc), then open a new terminal:"
       say "  export PATH=\"$BIN_DIR:\$PATH\"" ;;
  esac
  CMD=teiresias
else
  CMD="$PREFIX/teiresias"
fi
say ""
if [ "$UPGRADING" = 1 ]; then
  say "Start it again with: $CMD start    (or, if it runs as a service: $CMD service restart)"
else
  say "Next:  $CMD init    to set up, then    $CMD start    to run it."
fi
