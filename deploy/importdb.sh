#!/usr/bin/env bash
# Private MariaDB used only to open XC_VM / XUI backups sent to the import page (socket only, started on demand by the panel).
set -euo pipefail
V=11.4.14
D=/opt/nexpanel/mariadb
if [ -x "$D/bin/mariadbd" ] && [ "$(cat "$D/VERSION" 2>/dev/null)" = "$V" ]; then exit 0; fi
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
curl -sfL -o "$T/m.tgz" "https://archive.mariadb.org/mariadb-$V/bintar-linux-systemd-x86_64/mariadb-$V-linux-systemd-x86_64.tar.gz"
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
