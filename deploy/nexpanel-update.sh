#!/usr/bin/env bash
# NexPanel one-click update (main server). Started as root by systemd (nexpanel-update.path) when an
# administrator clicks "Update now" in the panel; installs the requested GitHub release with install.sh.
set -uo pipefail
REQ=/var/lib/nexpanel/update/request
DIR=/var/lib/nexpanel-update
install -d -m 755 "$DIR"
[ -f "$REQ" ] && [ ! -L "$REQ" ] || { rm -f "$REQ"; exit 0; }
LINE=$(head -c 64 "$REQ" | head -1)
rm -f "$REQ"
read -r JOB TAG <<<"$LINE" || true
[[ "${JOB:-}" =~ ^[0-9]{1,12}$ ]] || exit 0
[[ "${TAG:-}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || TAG=""

status() { printf '{"job":%s,"version":"%s","state":"%s","error":"%s","at":%s}\n' "$JOB" "$TAG" "$1" "${2:-}" "$(date +%s)" > "$DIR/status.tmp" && mv -f "$DIR/status.tmp" "$DIR/status"; }

[ -n "$TAG" ] || { status failed "invalid version"; exit 0; }
REPO=$(set -a; . /etc/nexpanel/nexpanel.env; echo "${NP_UPDATE_REPO:-}")
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { status failed "NP_UPDATE_REPO is missing in /etc/nexpanel/nexpanel.env"; exit 0; }
CUR=$(cat /opt/nexpanel/VERSION 2>/dev/null || echo 0)
if [ "$(printf '%s\n%s\n' "${TAG#v}" "$CUR" | sort -V | tail -1)" = "$CUR" ]; then status failed "version ${TAG#v} is not newer than the installed $CUR"; exit 0; fi

: > "$DIR/log"
status running
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
{
  echo "Downloading the installer of NexPanel $TAG from github.com/$REPO"
  curl -fsSL --retry 3 -o "$T/install.sh" "https://github.com/$REPO/releases/download/$TAG/install.sh" &&
    NEXPANEL_REPO="$REPO" bash "$T/install.sh" --update --version "$TAG" -y
} >> "$DIR/log" 2>&1
RC=$?
sed -i 's/\x1b\[[0-9;]*m//g' "$DIR/log"
if [ "$RC" = 0 ]; then status "done"; else status failed "the installer stopped (code $RC), see the log below"; fi
