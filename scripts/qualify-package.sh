#!/bin/bash
# Installs, upgrades, downgrades and removes the release package on a clean
# machine, and records each result (docs/releases/test-install.md).
#
#   qualify-package.sh --new DIR --old DIR --out DIR STEP...
#   qualify-package.sh --out DIR record ID PASS|FAIL|BLOCKED|NOT-RUN "what was seen"
#   qualify-package.sh --out DIR report
#
# --new and --old are release folders: one .deb and one .rpm with SHA256SUMS.
# STEP is any of: clean install launch upgrade downgrade remove versioned-lldb.
# Run it as the desktop user, in a terminal of the desktop session, with sudo
# that asks for no password.
#
# What only a person can judge is written as NOT RUN with the thing to look at;
# "record" fills it in. Exit code: 0 no failure, 1 a check failed, 2 wrong usage.
set -u

PACKAGE=craidd-studio
SETTINGS="$HOME/.craidd-studio"
DATA="$HOME/.local/share/com.skira21.craidd-studio"
new="" old="" out=""

usage() { sed -n '5,12p' "$0" | cut -c3-; exit 2; }

result() { # ID RESULT DETAIL
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$out/results.tsv"
  printf '%-8s %-22s %s\n' "$2" "$1" "$3"
}
check() { # ID DETAIL COMMAND...
  local id=$1 detail=$2; shift 2
  if "$@" >> "$out/commands.log" 2>&1; then result "$id" PASS "$detail"; else result "$id" FAIL "$detail"; fi
}
look() { result "$1" "NOT RUN" "look: $2"; }

if command -v apt-get > /dev/null; then
  kind=deb
  version_of() { dpkg-deb -f "$1" Version; }
  installed() { dpkg-query -W -f '${db:Status-Status} ${Version}' $PACKAGE 2> /dev/null | sed -n 's/^installed //p'; }
  packages() { dpkg-query -W -f '${db:Status-Status} ${Package} ${Version}\n' | sed -n 's/^installed //p' | sort; }
  owned_files() { dpkg -L $PACKAGE | while read -r f; do [ -d "$f" ] || echo "$f"; done; }
  intact() { [ -z "$(dpkg -V $PACKAGE)" ]; }
  install() { sudo DEBIAN_FRONTEND=noninteractive apt-get install -y "$1"; }
  downgrade() { sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "$1"; }
  remove() { sudo DEBIAN_FRONTEND=noninteractive apt-get remove -y $PACKAGE; }
elif command -v dnf > /dev/null; then
  kind=rpm
  version_of() { rpm -qp --qf '%{VERSION}' "$1" 2> /dev/null; }
  installed() { rpm -q --qf '%{VERSION}' $PACKAGE 2> /dev/null | grep -v 'not installed'; }
  packages() { rpm -qa --qf '%{NAME} %{VERSION}-%{RELEASE}\n' | sort; }
  owned_files() { rpm -ql $PACKAGE | while read -r f; do [ -d "$f" ] || echo "$f"; done; }
  intact() { rpm -V $PACKAGE; }
  install() { sudo dnf install -y "$1"; }
  downgrade() { sudo dnf downgrade -y "$1"; }
  remove() { sudo dnf remove -y $PACKAGE; }
else
  kind=""
fi

running() { pgrep -u "$(id -u)" -x $PACKAGE; }
stop_app() {
  pkill -TERM -u "$(id -u)" -x $PACKAGE
  for _ in $(seq 20); do running > /dev/null || return 0; sleep 0.5; done
  return 1
}

# The one package of a release folder, checked against its SHA256SUMS and copied
# to /tmp so that apt's own user can read it. Prints the copy's path.
package_in() {
  local dir=$1 file name copy
  file=$(find "$dir" -maxdepth 1 -name "*.$kind")
  [ "$(printf '%s\n' "$file" | grep -c .)" = 1 ] || { echo "$dir does not hold exactly one .$kind" >&2; return 1; }
  name=$(basename "$file")
  grep -E " [ *]$name\$" "$dir/SHA256SUMS" | (cd "$dir" && sha256sum --check --strict -) >&2 || return 1
  copy=$(mktemp -d /tmp/qualify.XXXXXX)/$name
  cp "$file" "$copy" && chmod 755 "$(dirname "$copy")" && chmod 644 "$copy" && echo "$copy"
}

start_app() { # ID
  local id=$1
  if running > /dev/null; then result "$id" BLOCKED "Craidd Studio was already running"; return 1; fi
  (setsid gtk-launch $PACKAGE || setsid gio launch /usr/share/applications/$PACKAGE.desktop) > "$out/app-$id.log" 2>&1 < /dev/null &
  sleep 15
  check "$id" "started from its desktop launcher and still running after 15 s" running
}

step_clean() {
  { date -Is; grep PRETTY_NAME /etc/os-release; uname -r; ldd --version | head -1
    echo "session ${XDG_SESSION_TYPE:-?}, desktop ${XDG_CURRENT_DESKTOP:-?}"; } | tee "$out/machine.txt"
  packages > "$out/packages-clean.txt"
  check clean.package "Craidd Studio is not installed" test -z "$(installed)"
  check clean.settings "no settings or data of Craidd Studio" test ! -e "$SETTINGS" -a ! -e "$DATA"
  local tools
  tools=$(for t in rustc cargo rust-analyzer node dotnet clangd lldb; do command -v $t; done; compgen -c lldb-dap | sort -u)
  check clean.tools "no developer tools beyond the system's own${tools:+: found $tools}" test -z "$tools"
}

step_install() {
  local file; file=$(package_in "$new") || { result install.checksum FAIL "package missing or checksum wrong"; return; }
  result install.checksum PASS "$(sha256sum "$file" | cut -d' ' -f1)  $(basename "$file")"
  packages > "$out/packages-before-install.txt"
  check install.run "the package manager installs it without an error" install "$file"
  packages > "$out/packages-after-install.txt"
  local added; added=$(comm -13 "$out/packages-before-install.txt" "$out/packages-after-install.txt" | cut -d' ' -f1 | grep -vx $PACKAGE | tr '\n' ' ')
  if printf '%s' "$added" | tr ' ' '\n' | grep -qE -- '-(dev|devel|dbg|debuginfo)$|^(rust|cargo|nodejs|dotnet|clang|lldb)'; then
    result install.dependencies FAIL "developer packages came in: $added"
  else
    result install.dependencies PASS "other packages added or changed: ${added:-none}"
  fi
  check install.version "installed version is $(version_of "$file")" test "$(installed)" = "$(version_of "$file")"
  owned_files > "$out/files.txt"
  check install.intact "every installed file is as packaged" intact
  local visible="" f
  while read -r f; do case $f in *.desktop) grep -qi '^NoDisplay=true' "$f" || visible="$visible$f ";; esac; done < "$out/files.txt"
  check install.launcher "one visible launcher: $visible" test "$(echo "$visible" | wc -w)" = 1
  check install.icons "icons are installed" grep -q "/icons/hicolor/.*/$PACKAGE.png" "$out/files.txt"
  check install.licences "licence and third-party notices are installed" grep -q THIRD-PARTY-NOTICES "$out/files.txt"
  ldd "/usr/bin/$PACKAGE" > "$out/ldd.txt" 2>&1
  check install.libraries "no library is missing" sh -c "! grep -E 'not found|not a dynamic' '$out/ldd.txt'"
}

step_launch() {
  start_app launch.start || return
  look launch.identity "one Craidd Studio in the menu, with its icon; the window has the same icon"
  look launch.editor "open a source file: colours, line numbers and layout are right"
  look launch.terminal "the built-in terminal opens and runs a command"
  look launch.tools "building and debugging say which tool is missing, and nothing gets installed"
}

# Checks that a change of version keeps what the user had.
change_version() { # NAME FOLDER COMMAND
  local name=$1 file before="$out/settings-before-$1"
  file=$(package_in "$2") || { result "$name.checksum" FAIL "package missing or checksum wrong"; return; }
  result "$name.checksum" PASS "$(sha256sum "$file" | cut -d' ' -f1)  $(basename "$file")"
  running > /dev/null && check "$name.stop" "the running app ends when asked to" stop_app
  rm -rf "$before"
  if [ -s "$SETTINGS/user_preferences.toml" ] && grep -q '^\[\[recentSolutions\]\]' "$SETTINGS/recent.toml" 2> /dev/null; then
    cp -a "$SETTINGS" "$before"
  else
    result "$name.settings" BLOCKED "first change a preference and open a project in version $(installed), so there is something to keep"
  fi
  local from; from=$(installed)
  check "$name.run" "the package manager goes from $from to $(version_of "$file")" "$3" "$file"
  check "$name.version" "installed version is $(version_of "$file")" test "$(installed)" = "$(version_of "$file")"
  check "$name.intact" "every installed file is as packaged" intact
  start_app "$name.start"
  if [ -d "$before" ]; then
    check "$name.settings" "preferences are unchanged after starting it" diff "$before/user_preferences.toml" "$SETTINGS/user_preferences.toml"
    check "$name.recent" "recent projects are still listed" sh -c \
      "sed -n '/^\[\[recentSolutions\]\]/,/^\[\[lastSession\]\]/s/^path = //p' '$before/recent.toml' | while read -r p; do grep -qF -- \"\$p\" '$SETTINGS/recent.toml' || exit 1; done"
  fi
  look "$name.about" "Help, About shows $(version_of "$file"); the preference and the recent project are still there"
}

step_upgrade() {
  local file; file=$(package_in "$old") || { result upgrade.previous FAIL "package missing or checksum wrong"; return; }
  if [ "$(installed)" != "$(version_of "$file")" ]; then
    # Start from the previous version, as someone updating would.
    running > /dev/null && stop_app
    [ -z "$(installed)" ] || remove >> "$out/commands.log" 2>&1
    check upgrade.previous "previous version $(version_of "$file") installs" install "$file"
    start_app upgrade.previous-start
    echo "Now change a preference and open a project in it, then run the upgrade step again."
    return
  fi
  change_version upgrade "$new" install
}
step_downgrade() { change_version downgrade "$old" downgrade; }

step_remove() {
  running > /dev/null && check remove.stop "the running app ends when asked to" stop_app
  owned_files > "$out/files.txt"
  check remove.run "the package manager removes it" remove
  check remove.package "it is no longer installed" test -z "$(installed)"
  local left="" f
  while read -r f; do [ -e "$f" ] && left="$left$f "; done < "$out/files.txt"
  check remove.files "no program file is left${left:+: $left}" test -s "$out/files.txt" -a -z "$left"
  local folders
  folders=$(sed 's:/[^/]*$::' "$out/files.txt" | grep "/$PACKAGE\$" | sort -u | while read -r f; do [ -d "$f" ] && echo "$f"; done)
  check remove.folders "no folder of its own is left${folders:+: $folders}" test -z "$folders"
  check remove.processes "no process is left" sh -c "! pgrep -x $PACKAGE"
  check remove.settings "settings stay, as the release notes say" test -d "$SETTINGS"
  { find "$SETTINGS" "$DATA" -maxdepth 1 2> /dev/null; } > "$out/left-behind.txt"
}

# Debian and Ubuntu name the debugger lldb-dap-N, with no plain lldb-dap.
step_versioned_lldb() {
  if [ $kind != deb ]; then result lldb.versioned "NOT RUN" "this distribution's lldb-dap has no version in its name"; return; fi
  check lldb.install "the distribution's lldb installs" sudo DEBIAN_FRONTEND=noninteractive apt-get install -y lldb
  local found; found=$(compgen -c lldb-dap | sort -u | paste -sd " ")
  if [[ " $found " == *" lldb-dap "* ]]; then result lldb.versioned BLOCKED "a plain lldb-dap is on PATH: $found"
  elif [[ $found == lldb-dap-* ]]; then result lldb.versioned PASS "only versioned names on PATH: $found"
  else result lldb.versioned FAIL "no lldb-dap-N on PATH after installing lldb"; return; fi
  look lldb.discovered "Preferences, Toolchain: the debugger found is $found with its version"
  look lldb.session "a C++ or Rust project stops at a breakpoint with it"
}

report() {
  echo "| Check | Result | Detail |"; echo "| --- | --- | --- |"
  # The last result of a check counts.
  awk -F'\t' '!($1 in last) { order[++n] = $1 } { last[$1] = "| `" $1 "` | " $2 " | " $3 " |" } END { for (i = 1; i <= n; i++) print last[order[i]] }' "$out/results.tsv"
}

while [ $# -gt 0 ]; do
  case $1 in
    --new) new=$(realpath "${2:?}"); shift 2 ;;
    --old) old=$(realpath "${2:?}"); shift 2 ;;
    --out) mkdir -p "${2:?}" && out=$(realpath "$2"); shift 2 ;;
    *) break ;;
  esac
done
[ -n "$out" ] && [ $# -gt 0 ] || usage

case $1 in
  report) report; exit ;;
  record)
    [ $# = 4 ] || usage
    case $3 in PASS|FAIL|BLOCKED|NOT-RUN) result "$2" "${3/-/ }" "$4"; exit ;; *) usage ;; esac ;;
esac
for step in "$@"; do
  case $step in
    clean|install|launch|upgrade|downgrade|remove|versioned-lldb) ;;
    *) usage ;;
  esac
done
[ -d "$new" ] && [ -d "$old" ] || usage
[ -n "$kind" ] || { echo "neither apt-get nor dnf is here" >&2; exit 2; }

first=$(($(wc -l 2> /dev/null < "$out/results.tsv" || echo 0) + 1))
for step in "$@"; do "step_${step//-/_}"; done
! tail -n "+$first" "$out/results.tsv" | cut -f2 | grep -qx FAIL
