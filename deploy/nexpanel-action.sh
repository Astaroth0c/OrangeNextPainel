#!/usr/bin/env bash
# NexPanel server tools (main server). Started as root by systemd (nexpanel-action.path) when an administrator runs
# Restart services, Reboot server or Reinstall from Servers > Server tools.
set -uo pipefail
REQ=/var/lib/nexpanel/action/request
DIR=/var/lib/nexpanel-action
install -d -m 755 "$DIR"
[ -f "$REQ" ] && [ ! -L "$REQ" ] || { rm -f "$REQ"; exit 0; }
LINE=$(head -c 64 "$REQ" | head -1)
rm -f "$REQ"
read -r JOB ACT <<<"$LINE" || true
[[ "${JOB:-}" =~ ^[0-9]{1,12}$ ]] || exit 0
[[ "${ACT:-}" =~ ^(restart_services|reboot|reinstall|drop_internal_key)$ ]] || ACT=""

status() { printf '{"job":%s,"action":"%s","state":"%s","error":"%s","at":%s}\n' "$JOB" "$ACT" "$1" "${2:-}" "$(date +%s)" > "$DIR/status.tmp" && mv -f "$DIR/status.tmp" "$DIR/status"; }

: > "$DIR/log"
case "$ACT" in
  restart_services)
    status running
    {
      echo "Restarting Valkey, the streaming engine and the panel"
      systemctl restart nexpanel-valkey && systemctl restart nexpanel-stream && systemctl restart nexpanel-panel &&
        sleep 3 && systemctl is-active nexpanel-valkey nexpanel-stream nexpanel-panel
    } >> "$DIR/log" 2>&1
    RC=$?
    if [ "$RC" = 0 ]; then status done; else status failed "a service did not restart (code $RC), see the log"; fi
    ;;
  reboot)
    echo "Rebooting the server in 3 seconds" >> "$DIR/log"
    status done
    sleep 3
    systemctl reboot
    ;;
  reinstall)
    REPO=$(set -a; . /etc/nexpanel/nexpanel.env; echo "${NP_UPDATE_REPO:-}")
    [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { status failed "NP_UPDATE_REPO is missing in /etc/nexpanel/nexpanel.env"; exit 0; }
    CUR=$(cat /opt/nexpanel/VERSION 2>/dev/null || echo "")
    [[ "$CUR" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { status failed "the installed version is unknown"; exit 0; }
    status running
    T=$(mktemp -d)
    trap 'rm -rf "$T"' EXIT
    {
      echo "Reinstalling NexPanel $CUR from github.com/$REPO (data, settings and viewers are kept)"
      curl -fsSL --retry 3 -o "$T/install.sh" "https://github.com/$REPO/releases/download/v$CUR/install.sh" &&
        NEXPANEL_REPO="$REPO" bash "$T/install.sh" --update --version "v$CUR" -y
    } >> "$DIR/log" 2>&1
    RC=$?
    sed -i 's/\x1b\[[0-9;]*m//g' "$DIR/log"
    if [ "$RC" = 0 ]; then status done; else status failed "the installer stopped (code $RC), see the log"; fi
    ;;
  drop_internal_key)
    status running
    {
      ENVF=/etc/nexpanel/nexpanel.env
      if [ ! -s /var/lib/nexpanel/np_core.sealed ]; then
        echo "sealed core store missing — the internal key stays in $ENVF"; exit 3
      fi
      if grep -q '^NP_INTERNAL_KEY=' "$ENVF"; then
        tmp=$(mktemp)
        grep -v '^NP_INTERNAL_KEY=' "$ENVF" > "$tmp"
        chown --reference="$ENVF" "$tmp" 2>/dev/null || chown root:nexpanel "$tmp" 2>/dev/null || true
        chmod --reference="$ENVF" "$tmp" 2>/dev/null || chmod 640 "$tmp"
        mv -f "$tmp" "$ENVF"
        echo "removed NP_INTERNAL_KEY from $ENVF; the core's sealed store is now the only copy on this server"
      else
        echo "NP_INTERNAL_KEY already absent from $ENVF"
      fi
    } >> "$DIR/log" 2>&1
    RC=$?
    if [ "$RC" = 0 ]; then status done; else status failed "could not drop the internal key (code $RC), see the log"; fi
    ;;
  *) status failed "unknown action" ;;
esac
