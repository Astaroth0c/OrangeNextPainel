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
# the example module for developers (Modules page: install it or download its .zip)
mkdir -p "$OUT/panel/priv/examples" && cp -a examples/modules/notes "$OUT/panel/priv/examples/notes"
# the module market list shipped with the panel (used when the online list cannot be read)
cp -a market/modules.json "$OUT/panel/priv/market.json"
[ -f "$OUT/panel/priv/examples/notes/migrations/001_init.sql" ] && [ -f "$OUT/panel/priv/examples/notes/uninstall.sql" ] || { echo "example module: SQL files missing" >&2; exit 1; }
(cd "$OUT/panel" && rebar3 as default release)
cp -a "$OUT/panel/_build/default/rel/nexpanel" "$S/panel"

# OrangeNext core: our own np_core (Erlang puro, panel/src/np_core.erl + np_ed25519.erl). rebar3 already
# compiled it into the release ebin; nothing proprietary is shipped. Fail loudly if the beam is missing.
APP="$S/panel/lib/nexpanel-$V"
[ -f "$APP/ebin/np_core.beam" ] && [ -f "$APP/ebin/np_ed25519.beam" ] || { echo "own core missing: np_core.beam + np_ed25519.beam" >&2; exit 1; }

# the engine keeps its own version (streamer/conns.go) and a build id = hash of its sources: an update whose engine
# sources did not change leaves the running engine alone (channels stay connected to their sources)
EV=$(sed -n 's/^var engineVersion = "\([0-9.]*\)"$/\1/p' streamer/conns.go)
[ -n "$EV" ] || { echo "engineVersion not found in streamer/conns.go" >&2; exit 1; }
EB=$(cd streamer && cat go.mod go.sum $(ls *.go | grep -v '_test\.go$' | LC_ALL=C sort) | sha256sum | cut -c1-16)
echo "==> streaming engine $EV (build $EB)"
(cd streamer && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags go264_nohwaccel -trimpath -buildvcs=false -ldflags "-s -w -X main.engineBuild=$EB" -o "$S/bin/nexstream" .)
echo "$EB" > "$S/bin/nexstream.build"
# the GPU transcoder (beta): the same engine allowed to load the NVIDIA / Intel driver libraries (dynamic, glibc);
# only its transcode worker is used, on servers with a GPU
(cd streamer && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags npgpu -trimpath -buildvcs=false -ldflags "-s -w -X main.engineBuild=$EB" -o "$S/bin/nexstream-gpu" .)

echo "==> web"
(cd web && yarn install --frozen-lockfile && yarn build)
cp -a web/dist "$S/web"

install -m 755 "$VALKEY_BIN" "$S/bin/valkey-server"
cp db/schema.sql "$S/db/"
cp deploy/np-cert.sh deploy/np-modpkg.sh deploy/importdb.sh deploy/nexpanel-update.sh deploy/nexpanel-action.sh deploy/ministra_profile.json deploy/ministra_lang.json "$S/deploy/"
chmod 755 "$S/deploy/"*.sh
echo "$V" > "$S/VERSION"
# licence and attribution terms, with the licences of the third-party code compiled into the engine
cp LICENSE NOTICE "$S/" 2>/dev/null || cp NOTICE "$S/"

tar czf "$OUT/nexpanel-linux-amd64.tar.gz" -C "$OUT/stage" nexpanel
install -m 755 install.sh "$OUT/install.sh"
(cd "$OUT" && sha256sum nexpanel-linux-amd64.tar.gz > SHA256SUMS)
rm -rf "$OUT/stage" "$OUT/panel"
ls -l "$OUT"
