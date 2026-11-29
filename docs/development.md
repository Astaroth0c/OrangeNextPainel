# Development, building and releasing

## Requirements

- Erlang/OTP 27 and rebar3
- Go (version in `streamer/go.mod`)
- Node 20 and yarn
- PostgreSQL 15+ and Valkey (or Redis) for a local run

## Build

```bash
# panel
cd panel && rebar3 release            # _build/default/rel/nexpanel

# engine (the servers are x86_64)
cd streamer && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o nexstream .

# web interface
cd web && yarn install && yarn build  # web/dist
```

## Tests

```bash
cd streamer
NP_PANEL_URL=http://127.0.0.1:1 NP_INTERNAL_KEY=test-key-0123456789 NP_ARCHIVE_DIR=/tmp/np-archive go vet ./... && go test ./...
```

## Local run

1. Create a database and apply the schema: `psql -d nexpanel -f db/schema.sql`.
2. Export the variables of `/etc/nexpanel/nexpanel.env` (see `install.sh`: `NP_DB_*`, `NP_KV_*`, `NP_HTTP_PORT`,
   `NP_PANEL_URL`, `NP_EDGE_PORT`, `NP_TLS_PORT`, `NP_CTRL_ADDR`, `NP_CTRL_URL`, `NP_INTERNAL_KEY`, `NP_WEB_DIR`,
   `NP_NODE_ID=1`, `NP_ADMIN_USER`, `NP_ADMIN_PASS`, optional `NP_UPDATE_REPO`).
3. Start the panel (`panel/_build/default/rel/nexpanel/bin/nexpanel foreground`), then the engine (`streamer/nexstream`).
4. Open `http://127.0.0.1:<NP_EDGE_PORT>/`.

## Release

1. Add a `## X.Y.Z` section at the top of `CHANGELOG.md`.
2. Set the version in `panel/src/nexpanel.app.src`, `panel/rebar.config`, `streamer/conns.go` and `web/package.json`
   (the release build also stamps it).
3. Commit, then `git tag vX.Y.Z && git push origin vX.Y.Z`.

`.github/workflows/release.yml` (Ubuntu 22.04 runner, so the embedded Erlang runtime works on 22.04 and 24.04) runs the
engine tests, builds Valkey, runs `deploy/package.sh X.Y.Z` and publishes the GitHub release with:

- `nexpanel-linux-amd64.tar.gz` (panel release, engine, web, Valkey, schema, deploy scripts, `VERSION`)
- `SHA256SUMS`
- `install.sh`

Panels check for it within 6 hours and offer it on their Updates page.
