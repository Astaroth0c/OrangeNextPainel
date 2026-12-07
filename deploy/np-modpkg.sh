#!/usr/bin/env bash
# NexPanel: the system packages a module needs (module.json "requires": {"packages": [...]}), installed after the admin
# accepted them in the module's safety check. Run as root by the panel (sudo, this script only): names from the
# server's own apt sources only; nothing is removed or downgraded; the network, firewall and boot packages are refused;
# the services of the new packages are not started during the install (no new daemon takes a port of the panel or of
# the engine) and the running services are not restarted.
#   np-modpkg.sh install PACKAGE...
set -uo pipefail
[ "${1:-}" = install ] || { echo "usage: np-modpkg.sh install PACKAGE..."; exit 2; }
shift
[ $# -ge 1 ] && [ $# -le 30 ] || { echo "refused: 1 to 30 packages"; exit 2; }
for p in "$@"; do
  [[ "$p" =~ ^[a-z0-9][a-z0-9.+-]{0,98}[a-z0-9+]$ ]] || { echo "refused: not a package name: $p"; exit 2; }
  [[ "$p" =~ ^(firewalld|network-manager|ifupdown2?|resolvconf|openresolv|connman|netplan\.io|cloud-init|grub.*|shim.*|linux-(image|headers|generic|modules).*)$ ]] &&
    { echo "refused: $p would change the network, the firewall or the boot of the server"; exit 2; }
done
command -v apt-get >/dev/null || { echo "apt-get not found: install them by hand: $*"; exit 3; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 NEEDRESTART_MODE=l
LOG=$(mktemp)
PRC=/usr/sbin/policy-rc.d
OWN=""
[ -e "$PRC" ] || { printf '#!/bin/sh\nexit 101\n' > "$PRC" && chmod 755 "$PRC" && OWN=1; }
trap 'rm -f "$LOG"; [ -n "$OWN" ] && rm -f "$PRC"' EXIT
add() {
  apt-get install -y -q --no-install-recommends --no-remove -o DPkg::Lock::Timeout=300 \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@" 2>&1 | tee "$LOG"
  return "${PIPESTATUS[0]}"
}
add "$@"; rc=$?
if [ "$rc" -ne 0 ] && grep -qE "Unable to locate package|has no installation candidate|404 +Not Found|Failed to fetch" "$LOG"; then
  echo "updating the package lists"
  apt-get update -q -o DPkg::Lock::Timeout=300 2>&1 | tail -n 3
  add "$@"; rc=$?
fi
[ "$rc" -eq 0 ] && echo "installed: $*" || echo "failed: $*"
exit "$rc"
