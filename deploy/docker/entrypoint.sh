#!/usr/bin/env bash
# Entrypoint da imagem all-in-one OrangeNextPainel: PostgreSQL + Valkey + painel (Erlang) + motor (Go).
set -euo pipefail

ENV_FILE=/etc/nexpanel/nexpanel.env
ROOT=/opt/nexpanel

gen() { head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
edge_port() { echo "${NP_EDGE_PORT:-${PORT:-80}}"; }

if [ ! -f "$ENV_FILE" ]; then
  IP=$(curl -4fs --max-time 5 https://api.ipify.org || curl -4fs --max-time 5 http://api.ipify.org || hostname -I | awk '{print $1}')
  cat > "$ENV_FILE" <<EOF
NP_DB_HOST=127.0.0.1
NP_DB_PORT=5432
NP_DB_NAME=nexpanel
NP_DB_USER=nexpanel
NP_DB_PASS=$(gen 32)
NP_KV_HOST=127.0.0.1
NP_KV_PORT=6390
NP_KV_PASS=$(gen 32)
NP_HTTP_PORT=25500
NP_PANEL_URL=http://127.0.0.1:25500
NP_EDGE_PORT=$(edge_port)
NP_TLS_PORT=${NP_TLS_PORT:-443}
NP_CTRL_ADDR=127.0.0.1:25501
NP_CTRL_URL=http://127.0.0.1:25501
NP_INTERNAL_KEY=$(gen 40)
NP_WEB_DIR=$ROOT/web
NP_PUBLIC_IP=$IP
NP_NODE_ID=1
NP_ACME_WEBROOT=/var/lib/nexpanel/acme
NP_ADMIN_USER=${NP_ADMIN_USER:-admin}
NP_ADMIN_PASS=$(gen 16)
NP_MEMLIMIT_MB=auto
NP_UPDATE_REPO=${NP_UPDATE_REPO:-Astaroth0c/OrangeNextPainel}
HOME=$ROOT
EOF
  chgrp nexpanel "$ENV_FILE"; chmod 640 "$ENV_FILE"
  echo "==> OrangeNextPainel: nova instalação"
  echo "   Login: $NP_ADMIN_USER"
  echo "   Senha: $NP_ADMIN_PASS   (troque em Minha conta; também em $ENV_FILE)"
fi
set -a; . "$ENV_FILE"; set +a

COOKIE_FILE=/etc/nexpanel/cookie
[ -s "$COOKIE_FILE" ] || { gen 40 > "$COOKIE_FILE"; chgrp nexpanel "$COOKIE_FILE"; chmod 640 "$COOKIE_FILE"; }

# ---- PostgreSQL ----
PGV=$(ls /etc/postgresql | sort -n | tail -1)
pg_ctlcluster "$PGV" main start 2>/dev/null || true
for _ in $(seq 1 30); do pg_isready -q && break; sleep 1; done
psql -qtAX -c "SELECT 1 FROM pg_roles WHERE rolname='nexpanel'" | grep -q 1 \
  || psql -c "CREATE ROLE nexpanel LOGIN PASSWORD '$NP_DB_PASS'"
psql -qtAX -c "SELECT 1 FROM pg_database WHERE datname='nexpanel'" | grep -q 1 \
  || psql -c "CREATE DATABASE nexpanel OWNER nexpanel"
FRESH_DB=0
if [ "$(PGPASSWORD=$NP_DB_PASS psql -qtAX -h 127.0.0.1 -U nexpanel -d nexpanel -c "SELECT to_regclass('public.servers') IS NULL")" = t ]; then
  FRESH_DB=1
  PGPASSWORD=$NP_DB_PASS psql -q -h 127.0.0.1 -U nexpanel -d nexpanel -v ON_ERROR_STOP=1 -f "$ROOT/db/schema.sql"
  PGPASSWORD=$NP_DB_PASS psql -q -h 127.0.0.1 -U nexpanel -d nexpanel -c \
    "INSERT INTO settings(key, value) VALUES ('edge_port', '$(edge_port)'::jsonb), ('https_port', '${NP_TLS_PORT:-443}'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
  echo "==> Banco de dados criado"
fi

# ---- Valkey ----
KV_CONF=/etc/nexpanel/valkey.conf
if [ ! -f "$KV_CONF" ]; then
  cat > "$KV_CONF" <<EOF
bind 127.0.0.1
port $NP_KV_PORT
protected-mode yes
requirepass $NP_KV_PASS
dir /var/lib/nexpanel-valkey
appendonly yes
appendfsync everysec
maxmemory 256mb
maxmemory-policy volatile-lru
daemonize no
save 300 100
EOF
  chgrp nexpanel "$KV_CONF"; chmod 640 "$KV_CONF"
fi

# ---- supervisor mínimo: cada processo reinicia se cair ----
PIDS=()
running=1
term() { running=0; kill "${PIDS[@]}" 2>/dev/null || true; }
trap term TERM INT

supervise() {
  local name=$1; shift
  while [ "$running" = 1 ]; do
    "$@" || echo "==> $name caiu (exit $?); reiniciando em 2 s" >&2
    sleep 2
  done &
  PIDS+=($!)
}

supervise "valkey"    su -s /bin/bash nexpanel -c "$ROOT/bin/valkey-server $KV_CONF"
supervise "painel"    su -s /bin/bash nexpanel -c "cd $ROOT && ERL_EPMD_ADDRESS=127.0.0.1 $ROOT/panel/bin/nexpanel foreground"
supervise "motor"     su -s /bin/bash nexpanel -c "$ROOT/bin/nexstream"

echo "==> OrangeNextPainel no ar: http://$(hostname -I 2>/dev/null | awk '{print $1}')/ (porta $(edge_port))"

wait -n "${PIDS[@]}"
term
wait "${PIDS[@]}" 2>/dev/null || true
