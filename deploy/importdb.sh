#!/usr/bin/env bash
# Private MariaDB used only to open XC_VM / XUI backups sent to the import page (socket only, started on demand by the panel).
set -euo pipefail
V=11.4.14
SHA=6fa13ea11d07a53ae4795c8c3736dc5aa99c2ef22ece754cff07363dc1faba0d
D=/opt/nexpanel/mariadb
if [ -x "$D/bin/mariadbd" ] && [ "$(cat "$D/VERSION" 2>/dev/null)" = "$V" ]; then exit 0; fi
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
# 360 MB: the fast MariaDB mirrors first (archive.mariadb.org can be very slow: ~20 min), each given up when it crawls;
# the file is checked against its known SHA-256 whatever the mirror
F="mariadb-$V/bintar-linux-systemd-x86_64/mariadb-$V-linux-systemd-x86_64.tar.gz"
ok=0
for u in "https://dlm.mariadb.com/MariaDB/$F" "https://mirror.mariadb.org/$F" "https://archive.mariadb.org/$F"; do
  lim=(--speed-limit 300000 --speed-time 20); [ "$u" = "https://archive.mariadb.org/$F" ] && lim=()
  if curl -sfL --retry 2 --connect-timeout 15 "${lim[@]}" -o "$T/m.tgz" "$u" && echo "$SHA  $T/m.tgz" | sha256sum -c --quiet - 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || { echo "backup reader: MariaDB $V could not be downloaded" >&2; exit 1; }
tar xzf "$T/m.tgz" -C "$T"
S="$T/mariadb-$V-linux-systemd-x86_64"
rm -rf "$D.new" && mkdir -p "$D.new/bin" "$D.new/scripts"
for b in mariadbd mariadb mariadb-admin my_print_defaults resolveip; do [ -e "$S/bin/$b" ] && cp -L "$S/bin/$b" "$D.new/bin/"; done
cp -L "$S/scripts/mariadb-install-db" "$D.new/scripts/"
cp -a "$S/share" "$D.new/"
echo "$V" > "$D.new/VERSION"
chmod -R a+rX "$D.new"
rm -rf "$D" && mv "$D.new" "$D"
echo "backup reader $V installed"
