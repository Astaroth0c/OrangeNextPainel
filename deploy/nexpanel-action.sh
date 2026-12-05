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
    # auto-migration (main server only): the panel has sealed the internal key inside the native core and handed it
    # to the local engine over the loopback control channel, so the plaintext NP_INTERNAL_KEY is no longer needed in
    # the shared env file. Remove it, but only once the sealed core key exists. No panel-facing status is written —
    # this is internal, not an admin tool — so the Server tools status keeps showing the last real admin action.
    EF=/etc/nexpanel/nexpanel.env
    if [ -s /var/lib/nexpanel/np_core.sealed ] && grep -q '^NP_INTERNAL_KEY=' "$EF"; then
      tmp=$(mktemp)
      if grep -v '^NP_INTERNAL_KEY=' "$EF" > "$tmp" && cat "$tmp" > "$EF"; then
        logger -t nexpanel "NP_INTERNAL_KEY removed from $EF (held sealed in the native core; the engine receives it over the loopback control channel)" 2>/dev/null || true
      fi
      rm -f "$tmp"
    fi
    ;;
  *) status failed "unknown action" ;;
esac
