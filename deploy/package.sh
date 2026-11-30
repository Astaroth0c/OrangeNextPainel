#!/usr/bin/env bash
# Build the release files installed by install.sh and by the Updates page:
#   dist/nexpanel-linux-amd64.tar.gz, dist/SHA256SUMS, dist/install.sh
# Usage: VALKEY_BIN=/path/to/valkey-server deploy/package.sh 1.2.78
# Needs Erlang/OTP 27 + rebar3, Go (go.mod version), Node 20 + yarn. Build on Ubuntu 22.04 x86_64
# (the archive embeds the Erlang runtime, so it must be built on the oldest supported system).
set -euo pipefail
V="${1:?usage: deploy/package.sh X.Y.Z}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "the version must look like 1.2.78" >&2; exit 1; }
: "${VALKEY_BIN:?set VALKEY_BIN to a valkey-server binary}"
cd "$(dirname "$0")/.."
OUT=$PWD/dist
S=$OUT/stage/nexpanel
rm -rf "$OUT"
mkdir -p "$S/bin" "$S/db" "$S/deploy" "$OUT/panel"

echo "==> panel $V"
cp -a panel/rebar.config panel/rebar.lock panel/src panel/config "$OUT/panel/"
[ -d panel/include ] && cp -a panel/include "$OUT/panel/"
sed -i "s/{vsn, \"[^\"]*\"}/{vsn, \"$V\"}/" "$OUT/panel/src/nexpanel.app.src"
sed -i "s/{release, {nexpanel, \"[^\"]*\"}/{release, {nexpanel, \"$V\"}/" "$OUT/panel/rebar.config"
(cd "$OUT/panel" && rebar3 as default release)
cp -a "$OUT/panel/_build/default/rel/nexpanel" "$S/panel"

echo "==> streaming engine $V"
(cd streamer && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w -X main.engineVersion=$V" -o "$S/bin/nexstream" .)

echo "==> web"
(cd web && yarn install --frozen-lockfile && yarn build)
cp -a web/dist "$S/web"

install -m 755 "$VALKEY_BIN" "$S/bin/valkey-server"
cp db/schema.sql "$S/db/"
cp deploy/np-cert.sh deploy/importdb.sh deploy/nexpanel-update.sh deploy/nexpanel-action.sh deploy/ministra_profile.json deploy/ministra_lang.json "$S/deploy/"
chmod 755 "$S/deploy/"*.sh
echo "$V" > "$S/VERSION"

tar czf "$OUT/nexpanel-linux-amd64.tar.gz" -C "$OUT/stage" nexpanel
install -m 755 install.sh "$OUT/install.sh"
(cd "$OUT" && sha256sum nexpanel-linux-amd64.tar.gz > SHA256SUMS)
rm -rf "$OUT/stage" "$OUT/panel"
ls -l "$OUT"
