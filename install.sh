#!/usr/bin/env bash
# Instalador e atualizador do OrangeNextPainel: Ubuntu 22.04 / 24.04, x86_64.
#
#   curl -fsSL https://raw.githubusercontent.com/Astaroth0c/OrangeNextPainel/main/install.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/Astaroth0c/OrangeNextPainel/main/install.sh | sudo bash -s -- --porta-http 8080
#
# Opções:
#   --porta-http N      porta HTTP para viewers, apps e painel (padrão 80)
#   --porta-https N     porta HTTPS, usada quando um certificado SSL é instalado (padrão 443)
#   --admin-user NOME   primeiro administrador (padrão admin; uma senha aleatória é mostrada no final)
#   --versao vX.Y.Z     release a instalar (padrão: mais recente)
#   --file CAMINHO      instala a partir de um nexpanel-linux-amd64.tar.gz já baixado
#   --update            atualiza uma instalação existente (detectado automaticamente)
#   --no-backup-reader  pula o MariaDB privado usado para importar backups XC_VM / XUI
#   -y, --yes           não pede confirmação (modo automático)
#   --auto              o mesmo que -y: instalação sem perguntas, com os valores padrão
# As portas podem ser trocadas depois no painel: Servidores > Editar servidor.
# Atualizações: página Atualizações do painel (um clique), ou rodando este instalador de novo.
# Compatibilidade: as opções antigas --http-port / --https-port / --version continuam aceitas.
set -euo pipefail

REPO="${ORANGENEXT_REPO:-${NEXPANEL_REPO:-Astaroth0c/OrangeNextPainel}}"
HTTP_PORT=80
HTTPS_PORT=443
ADMIN_USER="admin"
VERSION=latest
FILE=""
MODE=install
BACKUP_READER=1
YES=0
ENV_FILE=/etc/nexpanel/nexpanel.env
ROOT=/opt/nexpanel
ASKED_PORTS=0

STEP="starting"
say() { STEP="$*"; printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWarning:\033[0m %s\n' "$*" >&2; }
die() { DIED=1; printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }
# never a silent stop: the installer says where it stopped and what to do
T=""
trap 'rc=$?; [ -n "${DIED:-}" ] || { DIED=1; UNEXPECTED=1; printf "\033[1;31mErro:\033[0m o instalador parou durante \"%s\" (linha %s, exit %s): %s\n" "$STEP" "$LINENO" "$rc" "$BASH_COMMAND" >&2; }' ERR
np_exit() {
  local rc=$?
  [ -n "$T" ] && rm -rf "$T"
  [ "$rc" != 0 ] || return 0
  if [ -z "${DIED:-}" ]; then
    UNEXPECTED=1
    printf '\033[1;31mErro:\033[0m o instalador parou durante "%s" (exit %s).\n' "$STEP" "$rc" >&2
  fi
  [ -z "${UNEXPECTED:-}" ] || printf 'Rode o instalador novamente: ele continua de onde parou e mantém o que já foi feito. Se parar no mesmo lugar,\nenvie as linhas acima ao suporte.\n' >&2
}
trap np_exit EXIT
# seamless engine switch: the running engine (its MainPID wrote the marker) hands its viewers to the new binary
np_can_handover() { local mp; mp=$(systemctl show -p MainPID --value "$1"); [ -n "$mp" ] && [ "$mp" != 0 ] && [ "$(cat "/run/$1/handover.pid" 2>/dev/null)" = "$mp" ]; }
np_handover() {
  local u=$1 old new i
  old=$(systemctl show -p MainPID --value "$u")
  systemctl reload "$u" || return 1
  for i in $(seq 1 90); do
    sleep 1
    new=$(systemctl show -p MainPID --value "$u")
    if [ "$new" != "$old" ] && [ "$new" != 0 ] && [ "$(cat "/run/$u/handover.pid" 2>/dev/null)" = "$new" ]; then
      sleep 5
      [ "$(systemctl show -p MainPID --value "$u")" = "$new" ] && systemctl is-active -q "$u"
      return
    fi
  done
  return 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --porta-http|--http-port) HTTP_PORT="${2:-}"; ASKED_PORTS=1; shift 2 ;;
    --porta-https|--https-port) HTTPS_PORT="${2:-}"; ASKED_PORTS=1; shift 2 ;;
    --admin-user) ADMIN_USER="${2:-}"; shift 2 ;;
    --versao|--version) VERSION="${2:-}"; shift 2 ;;
    --file) FILE="${2:-}"; shift 2 ;;
    --update) MODE=update; shift ;;
    --no-backup-reader) BACKUP_READER=0; shift ;;
    -y|--yes|--auto) YES=1; shift ;;
    -h|--help) sed -n '2,18p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "opção desconhecida: $1 (veja --help)" ;;
  esac
done

# ---- checks ----
[ "$(id -u)" = 0 ] || die "rode o instalador como root (sudo)"
[ "$(uname -m)" = x86_64 ] || die "o OrangeNextPainel precisa de um servidor x86_64 (encontrado $(uname -m))"
command -v systemctl >/dev/null || die "systemd é obrigatório"
# lido em um subshell: /etc/os-release define VERSION, que substituiria --versao
os() { (. /etc/os-release && eval "echo \"\${$1:-}\""); }
case "$(os ID):$(os VERSION_ID)" in
  ubuntu:22.04|ubuntu:24.04) ;;
  debian:12|debian:13)
    warn "Debian $(os VERSION_ID) não é o sistema oficialmente suportado (o oficial é Ubuntu 22.04/24.04): seguindo mesmo assim; se algo falhar, reinstale em Ubuntu" ;;
  *) die "é necessário Ubuntu 22.04/24.04 (ou Debian 12/13, não oficial) — encontrado $(os PRETTY_NAME)" ;;
esac
if [ "$MODE" = install ] && [ -f "$ENV_FILE" ]; then
  say "O OrangeNextPainel já está instalado neste servidor: atualizando (portas, dados e senhas são mantidos)"
  MODE=update
fi

port_ok() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
port_busy() { ss -Hltn "sport = :$1" 2>/dev/null | grep -q .; }
port_reserved() { case "$1" in 5432|6390|25500|25501) return 0 ;; esac; return 1; }
# instalação inteligente: sugere a próxima porta livre a partir de uma base conhecida
suggest_port() {
  local p=$1
  while port_reserved "$p" || port_busy "$p"; do p=$((p + 1)); [ "$p" -gt 65535 ] && return 80; done
  echo "$p"
}
ask_port() {
  local label=$1 def=$2 other=$3 v s
  v="$def"
  if port_reserved "$def" || port_busy "$def"; then s=$(suggest_port "$other"); else s="$def"; fi
  printf '%s [%s]: ' "$label" "$s"
  read -r v
  [ -n "$v" ] || v="$s"
  if ! port_ok "$v" || port_reserved "$v" || port_busy "$v"; then
    s=$(suggest_port 25461)
    warn "porta $v indisponível neste servidor: usando $s (troque depois em Servidores > Editar servidor)"
    v="$s"
  fi
  echo "$v"
}
if [ "$MODE" = install ]; then
  [[ "$ADMIN_USER" =~ ^[A-Za-z0-9_.-]{3,32}$ ]] || die "--admin-user: de 3 a 32 letras, dígitos, . _ -"
  # instalação inteligente: com um terminal e sem --yes, pergunta as portas sugerindo alternativas livres
  if [ "$YES" = 0 ] && [ -t 0 ] && [ "$ASKED_PORTS" = 0 ]; then
    say "Instalação inteligente: detectando as portas deste servidor"
    HTTP_PORT=$(ask_port "Porta HTTP para os clientes e o painel" "$HTTP_PORT" 80)
    while [ "$HTTPS_PORT" = "$HTTP_PORT" ]; do HTTPS_PORT=$((HTTP_PORT + 1)); done
    HTTPS_PORT=$(ask_port "Porta HTTPS (com certificado SSL)" "$HTTPS_PORT" 443)
    printf 'Usuário administrador [%s]: ' "$ADMIN_USER"; read -r a
    case "$a" in "") ;; *) ADMIN_USER="$a" ;; esac
  fi
  for p in "$HTTP_PORT" "$HTTPS_PORT"; do
    port_ok "$p" || die "porta inválida: $p"
    port_reserved "$p" && die "a porta $p é usada pelo próprio OrangeNextPainel, escolha outra"
    if port_busy "$p"; then
      die "a porta $p já está em uso neste servidor (XC_VM, nginx, apache...). Libere-a ou escolha outra, ex.: --porta-http $(suggest_port 25461) --porta-https $(suggest_port 25463)"
    fi
  done
  [ "$HTTP_PORT" != "$HTTPS_PORT" ] || die "as portas HTTP e HTTPS devem ser diferentes"
  if [ "$YES" = 0 ] && [ -t 0 ]; then
    printf 'Instalar o OrangeNextPainel (porta HTTP %s, porta HTTPS %s, admin "%s")? [S/n] ' "$HTTP_PORT" "$HTTPS_PORT" "$ADMIN_USER"
    read -r a; case "$a" in n|N|no|NO|nao|não) DIED=1; exit 1 ;; esac
  fi
fi

T=$(mktemp -d)

# ---- downloads ----
# GitHub serves NexPanel only over HTTPS (http:// is redirected to https://), so there is no plain HTTP way to it, and
# none would be safe: whoever sits between the server and GitHub could change what runs here as root. When a server
# refuses HTTPS, the usual causes are fixed once (its clock, its trusted certificates), then the download is retried.
# Plain HTTP is only used where what comes is checked anyway: the signed PostgreSQL packages, the public IP shown.
TLS_FIXED=0
tls_fix() {
  [ "$TLS_FIXED" = 0 ] || return 1
  TLS_FIXED=1
  warn "este servidor recusa HTTPS ($1): verificando o relógio e os certificados confiáveis"
  local d web off
  d=$(curl -sI --max-time 10 http://archive.ubuntu.com/ 2>/dev/null | tr -d '\r' | sed -n 's/^[Dd]ate: //p' | head -1 || true)
  if [ -n "$d" ] && web=$(date -d "$d" +%s 2>/dev/null); then
    off=$(( $(date +%s) - web )); off=${off#-}
    if [ "$off" -gt 300 ]; then
      warn "o relógio do servidor está errado em $off s (mostra $(date -u '+%F %T') UTC, a internet $d): ajustando"
      timedatectl set-ntp true >/dev/null 2>&1 || true
      date -s "$d" >/dev/null 2>&1 || warn "não foi possível ajustar o relógio aqui: ajuste-o (timedatectl / painel do provedor) e rode o instalador de novo"
    fi
  fi
  # Ubuntu's own mirrors answer over HTTP (their packages are signed): the certificates can always be put back
  apt-get update -qq >/dev/null 2>&1 || true
  apt-get install -y -qq --reinstall ca-certificates >/dev/null 2>&1 || true
  update-ca-certificates >/dev/null 2>&1 || true
}
# fetch URL FILE: over HTTPS; once more after tls_fix when it is HTTPS itself that failed (handshake, certificate)
fetch() {
  local rc=0 err
  err=$(curl -fsSL --retry 3 -o "$2" "$1" 2>&1) || rc=$?
  [ "$rc" != 0 ] || return 0
  case "$rc" in
    35|51|53|54|58|59|60|64|66|77|80|82|83|90|91)
      if tls_fix "curl error $rc"; then
        err=$(curl -fsSL --retry 3 -o "$2" "$1" 2>&1) && return 0
      fi ;;
  esac
  printf '%s\n' "$err" >&2
  return 1
}
offline_hint() {
  printf 'Sem HTTPS para o GitHub neste servidor: em outro computador baixe nexpanel-linux-amd64.tar.gz e install.sh\nde https://github.com/%s/releases, copie os dois para cá e rode: sudo bash install.sh --file nexpanel-linux-amd64.tar.gz\n' "$REPO" >&2
}

# ---- release ----
if [ -n "$FILE" ]; then
  [ -f "$FILE" ] || die "arquivo não encontrado: $FILE"
  cp "$FILE" "$T/nexpanel.tar.gz"
else
  command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null; }
  if [ "$VERSION" = latest ]; then BASE="https://github.com/$REPO/releases/latest/download"; else BASE="https://github.com/$REPO/releases/download/$VERSION"; fi
  say "Baixando o OrangeNextPainel ($VERSION)"
  fetch "$BASE/nexpanel-linux-amd64.tar.gz" "$T/nexpanel.tar.gz" || { offline_hint; die "falha no download: $BASE/nexpanel-linux-amd64.tar.gz"; }
  if fetch "$BASE/SHA256SUMS" "$T/SHA256SUMS" 2>/dev/null; then
    (cd "$T" && sed 's/nexpanel-linux-amd64.tar.gz/nexpanel.tar.gz/' SHA256SUMS | sha256sum -c --quiet -) || die "checksum não confere, baixe novamente"
  fi
fi
tar xzf "$T/nexpanel.tar.gz" -C "$T"
R="$T/nexpanel"
[ -x "$R/bin/nexstream" ] && [ -d "$R/panel" ] || die "este pacote não é uma release do OrangeNextPainel"
NEW_VERSION=$(cat "$R/VERSION" 2>/dev/null || echo "?")

# ---- system packages ----
say "Verificando os pacotes do sistema (PostgreSQL 17, certbot)"
export DEBIAN_FRONTEND=noninteractive
# only missing packages are installed: nothing already on the server is upgraded or restarted
PKGS=""
for p in curl ca-certificates gnupg sudo openssl iproute2 certbot logrotate; do dpkg -s "$p" >/dev/null 2>&1 || PKGS="$PKGS $p"; done
if [ -n "$PKGS" ]; then
  apt-get update -qq
  # shellcheck disable=SC2086
  apt-get install -y -qq $PKGS >/dev/null
fi
if [ ! -x /usr/lib/postgresql/17/bin/postgres ]; then
  install -d /usr/share/postgresql-common/pgdg
  PGK=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  PGDG=https://apt.postgresql.org/pub/repos/apt
  if ! fetch https://www.postgresql.org/media/keys/ACCC4CF8.asc "$PGK" 2>/dev/null; then
    warn "o site do PostgreSQL recusa HTTPS aqui: o repositório é usado por HTTP (a chave é verificada abaixo, o apt confere cada pacote)"
    PGDG=http://apt.postgresql.org/pub/repos/apt
    curl -fsSL --retry 3 -o "$PGK" "$PGDG/ACCC4CF8.asc" || die "o repositório do PostgreSQL não pode ser alcançado deste servidor"
  fi
  install -d -m 700 "$T/gpg"
  [ "$(gpg --homedir "$T/gpg" --show-keys --with-colons "$PGK" 2>/dev/null | awk -F: '$1 == "fpr" {print $10; exit}')" = B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 ] ||
    die "a chave do repositório do PostgreSQL não é a esperada (B97B0AFC...ACCC4CF8): download interrompido"
  echo "deb [signed-by=$PGK] $PGDG $(os VERSION_CODENAME)-pgdg main" > /etc/apt/sources.list.d/pgdg.list
  apt-get update -qq
  apt-get install -y -qq postgresql-17 >/dev/null
fi

# ---- user, folders ----
id nexpanel >/dev/null 2>&1 || useradd --system --home $ROOT --shell /usr/sbin/nologin nexpanel
install -d -o nexpanel -g nexpanel $ROOT $ROOT/bin $ROOT/web $ROOT/ministra
install -d -m 750 -o nexpanel -g nexpanel /var/lib/nexpanel
# private data (Valkey files, database backups): owner only, also fixed on servers installed before
install -d -m 700 -o nexpanel -g nexpanel /var/lib/nexpanel-valkey /var/backups/nexpanel /var/lib/nexpanel/backups
chmod -R go-rwx /var/lib/nexpanel-valkey /var/backups/nexpanel /var/lib/nexpanel/backups
install -d -m 700 -o nexpanel -g nexpanel /var/lib/nexpanel/ssh
install -d -m 750 -o nexpanel -g nexpanel /var/lib/nexpanel/modules
install -d -m 755 -o nexpanel -g nexpanel /var/lib/nexpanel/logos
install -d -m 755 /var/lib/nexpanel/acme /var/lib/nexpanel/acme/.well-known /var/lib/nexpanel/acme/.well-known/acme-challenge
install -d -m 750 -o root -g nexpanel /etc/nexpanel /etc/nexpanel/tls
install -d -m 750 -o nexpanel -g nexpanel /var/lib/nexpanel/update /var/lib/nexpanel/action
install -d -m 755 /var/lib/nexpanel-update /var/lib/nexpanel-action

gen() { head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
if [ ! -f "$ENV_FILE" ]; then
  IP=$(curl -4fs --max-time 5 https://api.ipify.org || curl -4fs --max-time 5 http://api.ipify.org || true)
  [ -n "$IP" ] || IP=$(hostname -I | awk '{print $1}')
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
NP_EDGE_PORT=$HTTP_PORT
NP_TLS_PORT=$HTTPS_PORT
NP_CTRL_ADDR=127.0.0.1:25501
NP_CTRL_URL=http://127.0.0.1:25501
NP_INTERNAL_KEY=$(gen 40)
NP_WEB_DIR=$ROOT/web
NP_PUBLIC_IP=$IP
NP_NODE_ID=1
NP_ACME_WEBROOT=/var/lib/nexpanel/acme
NP_ADMIN_USER=$ADMIN_USER
NP_ADMIN_PASS=$(gen 16)
NP_MEMLIMIT_MB=auto
NP_UPDATE_REPO=$REPO
HOME=$ROOT
EOF
  chgrp nexpanel "$ENV_FILE"; chmod 640 "$ENV_FILE"
fi
grep -q '^NP_UPDATE_REPO=' "$ENV_FILE" || echo "NP_UPDATE_REPO=$REPO" >> "$ENV_FILE"
set -a
# shellcheck source=/dev/null
. "$ENV_FILE"
set +a
COOKIE_FILE=/etc/nexpanel/cookie
[ -s $COOKIE_FILE ] || { gen 40 > $COOKIE_FILE; chgrp nexpanel $COOKIE_FILE; chmod 640 $COOKIE_FILE; }

# ---- PostgreSQL ----
say "Preparando o banco de dados"
systemctl enable --now postgresql >/dev/null
PGV=$(ls /etc/postgresql | sort -n | tail -1)
CONF=/etc/postgresql/$PGV/main/conf.d/nexpanel.conf
MEM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if [ ! -f "$CONF" ]; then
  SB=$(( MEM_MB / 4 )); [ $SB -gt 8192 ] && SB=8192; [ $SB -lt 128 ] && SB=128
  cat > "$CONF" <<EOF
listen_addresses = 'localhost'
max_connections = 200
shared_buffers = ${SB}MB
effective_cache_size = $(( MEM_MB * 3 / 4 ))MB
work_mem = 16MB
maintenance_work_mem = 512MB
wal_compression = on
random_page_cost = 1.1
jit = off
effective_io_concurrency = 200
max_wal_size = 4GB
min_wal_size = 512MB
idle_in_transaction_session_timeout = 60s
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = top
EOF
  systemctl restart postgresql
  sleep 2
fi
psql_admin() { sudo -u postgres psql -qtAX "$@"; }
psql_admin -c "SELECT 1 FROM pg_roles WHERE rolname='nexpanel'" | grep -q 1 || psql_admin -c "CREATE ROLE nexpanel LOGIN PASSWORD '$NP_DB_PASS'"
psql_admin -c "SELECT 1 FROM pg_database WHERE datname='nexpanel'" | grep -q 1 || psql_admin -c "CREATE DATABASE nexpanel OWNER nexpanel"
psql_admin -d nexpanel -c "CREATE EXTENSION IF NOT EXISTS pg_trgm" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
FRESH_DB=0
[ "$(PGPASSWORD=$NP_DB_PASS psql -qtAX -h 127.0.0.1 -U nexpanel -d nexpanel -c "SELECT to_regclass('public.servers') IS NULL")" = t ] && FRESH_DB=1
if ! OUT=$(PGPASSWORD=$NP_DB_PASS psql -q -h 127.0.0.1 -U nexpanel -d nexpanel -v ON_ERROR_STOP=1 -f "$R/db/schema.sql" 2>&1); then
  echo "$OUT" | grep -vi notice | tail -5
  die "não foi possível aplicar o esquema do banco de dados"
fi
# kept: a backup of an older version restored from the Backups page gets the tables of this one
install -D -m 644 "$R/db/schema.sql" $ROOT/db/schema.sql
if [ "$FRESH_DB" = 1 ]; then
  # the main server row is created at first start from these settings
  PGPASSWORD=$NP_DB_PASS psql -q -h 127.0.0.1 -U nexpanel -d nexpanel -c \
    "INSERT INTO settings(key, value) VALUES ('edge_port', '$NP_EDGE_PORT'::jsonb), ('https_port', '$NP_TLS_PORT'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
fi

# ---- Valkey (sessions, live connections, cache) ----
KV_NEW=0
KV_BIN=$ROOT/bin/valkey-server
kv_ver() { { "$1" --version 2>/dev/null || true; } | sed -n 's/.* v=\([0-9.]*\).*/\1/p'; }
CUR_KV=$( (systemctl cat nexpanel-valkey 2>/dev/null || true) | sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' | head -1)
CUR_KV_V=""; [ -n "$CUR_KV" ] && [ -x "$CUR_KV" ] && CUR_KV_V=$(kv_ver "$CUR_KV")
if [ -n "$CUR_KV_V" ] && [ "$(printf '%s\n%s\n' "$CUR_KV_V" "$(kv_ver "$R/bin/valkey-server")" | sort -V | tail -1)" = "$CUR_KV_V" ]; then
  # keep the Valkey in use when it is the same or newer: its data files may not open in an older version
  KV_BIN=$CUR_KV
elif ! cmp -s "$R/bin/valkey-server" $ROOT/bin/valkey-server; then
  install -m 755 "$R/bin/valkey-server" $ROOT/bin/valkey-server.new && mv -f $ROOT/bin/valkey-server.new $ROOT/bin/valkey-server
  KV_NEW=1
fi
KV_MEM=$(( MEM_MB / 8 )); [ $KV_MEM -gt 2048 ] && KV_MEM=2048; [ $KV_MEM -lt 256 ] && KV_MEM=256
cat > "$T/valkey.conf" <<EOF
bind 127.0.0.1
port $NP_KV_PORT
protected-mode yes
requirepass $NP_KV_PASS
dir /var/lib/nexpanel-valkey
appendonly yes
appendfsync everysec
maxmemory ${KV_MEM}mb
maxmemory-policy volatile-lru
supervised systemd
save 300 100
EOF
KV_RESTART=0
# an existing configuration is kept on update (your own tuning stays)
[ -f /etc/nexpanel/valkey.conf ] || { install -m 640 -o root -g nexpanel "$T/valkey.conf" /etc/nexpanel/valkey.conf; KV_RESTART=1; }
chown nexpanel:nexpanel /var/lib/nexpanel-valkey

# ---- services ----
cat > /etc/systemd/system/nexpanel-valkey.service <<EOF
[Unit]
Description=NexPanel Valkey (in-memory store)
After=network.target
[Service]
Type=simple
User=nexpanel
Group=nexpanel
UMask=0077
ExecStart=$KV_BIN /etc/nexpanel/valkey.conf
Restart=always
LimitNOFILE=65536
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/nexpanel-panel.service <<EOF
[Unit]
Description=NexPanel control plane (Erlang/OTP)
After=network.target postgresql.service nexpanel-valkey.service
Wants=postgresql.service nexpanel-valkey.service
[Service]
User=nexpanel
Group=nexpanel
EnvironmentFile=$ENV_FILE
Environment=ERL_EPMD_ADDRESS=127.0.0.1
ExecStart=$ROOT/panel/bin/nexpanel foreground
Restart=always
RestartSec=2
LimitNOFILE=200000
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/nexpanel-stream.service <<EOF
[Unit]
Description=NexPanel streaming engine (Go)
After=network.target nexpanel-panel.service
[Service]
User=nexpanel
Group=nexpanel
EnvironmentFile=$ENV_FILE
ExecStart=$ROOT/bin/nexstream
Restart=always
RestartSec=1
NotifyAccess=all
ExecReload=/bin/kill -USR2 \$MAINPID
RuntimeDirectory=nexpanel-stream
LimitNOFILE=500000
AmbientCapabilities=CAP_NET_BIND_SERVICE
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/nexpanel-cert.service <<'EOF'
[Unit]
Description=NexPanel certificate renewal
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/np-cert.sh renew
EOF
cat > /etc/systemd/system/nexpanel-cert.timer <<'EOF'
[Unit]
Description=NexPanel certificate renewal (daily)
[Timer]
OnCalendar=*-*-* 04:17:00
RandomizedDelaySec=1800
Persistent=true
[Install]
WantedBy=timers.target
EOF
install -m 755 -o root -g root "$R/deploy/np-cert.sh" /usr/local/sbin/np-cert.sh
# the system packages a module needs (accepted by the admin in its safety check)
install -m 755 -o root -g root "$R/deploy/np-modpkg.sh" /usr/local/sbin/np-modpkg.sh
# one-click updates: the panel drops a request file, systemd starts the updater as root
install -m 755 -o root -g root "$R/deploy/nexpanel-update.sh" /usr/local/sbin/nexpanel-update
cat > /etc/systemd/system/nexpanel-update.path <<'EOF'
[Unit]
Description=NexPanel update requests from the panel
[Path]
PathExists=/var/lib/nexpanel/update/request
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/nexpanel-update.service <<'EOF'
[Unit]
Description=NexPanel update
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/nexpanel-update
TimeoutStartSec=45min
EOF
# server tools (Restart services / Reboot / Reinstall in Servers): same request-file mechanism
install -m 755 -o root -g root "$R/deploy/nexpanel-action.sh" /usr/local/sbin/nexpanel-action
cat > /etc/systemd/system/nexpanel-action.path <<'EOF'
[Unit]
Description=NexPanel server tool requests from the panel
[Path]
PathExists=/var/lib/nexpanel/action/request
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/nexpanel-action.service <<'EOF'
[Unit]
Description=NexPanel server tool
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/nexpanel-action
TimeoutStartSec=45min
EOF
echo 'nexpanel ALL=(root) NOPASSWD: /usr/local/sbin/np-cert.sh, /usr/local/sbin/np-modpkg.sh' > /etc/sudoers.d/nexpanel
chmod 440 /etc/sudoers.d/nexpanel
visudo -cf /etc/sudoers.d/nexpanel >/dev/null || die "a verificação do sudoers falhou"
# network limits: only raised, never lowered (a server shared with XC_VM keeps its own tuning)
SYSCTL=""
for kv in "net.core.somaxconn=65535" "net.core.rmem_max=16777216" "net.core.wmem_max=16777216" \
          "net.ipv4.tcp_rmem=4096 87380 16777216" "net.ipv4.tcp_wmem=4096 65536 16777216" "fs.file-max=2097152"; do
  k=${kv%%=*}; v=${kv#*=}
  cur=$( { sysctl -n "$k" 2>/dev/null || true; } | awk '{print $NF}')
  if [ -z "$cur" ] || [ "$cur" -le "${v##* }" ]; then
    SYSCTL+="$k=$v"$'\n'
    sysctl -qw "$k=$v" >/dev/null 2>&1 || true
  fi
done
printf '%s' "$SYSCTL" > /etc/sysctl.d/90-nexpanel.conf

# ---- NexPanel files ----
say "Instalando o OrangeNextPainel $NEW_VERSION"
rm -rf $ROOT/panel.new && cp -a "$R/panel" $ROOT/panel.new
VMARGS=$( { ls $ROOT/panel.new/releases/*/vm.args 2>/dev/null || true; } | head -1)
if [ -n "$VMARGS" ]; then
  sed -i "s/^-setcookie .*/-setcookie $(cat $COOKIE_FILE)/" "$VMARGS"
  grep -q inet_dist_use_interface "$VMARGS" || echo '-kernel inet_dist_use_interface {127,0,0,1}' >> "$VMARGS"
fi
chown -R nexpanel:nexpanel $ROOT/panel.new
# vm.args holds the node cookie (it opens the panel's Erlang node): owner only
chmod 600 $ROOT/panel.new/releases/*/vm.args $ROOT/panel/releases/*/vm.args 2>/dev/null || true
# ---- NexPanel closed core (np_core): checked on this system BEFORE the switch, the way the panel runs it
# (embedded mode, no ~/.erlang): a broken core aborts the update and the running panel keeps serving ----
CORE_ERL=$( { ls "$ROOT"/panel.new/erts-*/bin/erl 2>/dev/null || true; } | head -1)
CORE_EBIN=$( { ls -d "$ROOT"/panel.new/lib/nexpanel-*/ebin 2>/dev/null || true; } | head -1)
CORE_CRYPTO=$( { ls -d "$ROOT"/panel.new/lib/crypto-*/ebin 2>/dev/null || true; } | head -1)
[ -n "$CORE_ERL" ] && [ -n "$CORE_EBIN" ] && [ -n "$CORE_CRYPTO" ] && [ -f "$CORE_EBIN/np_core.beam" ] \
  || die "a release do painel está incompleta (núcleo ausente) — atualização abortada, nada foi alterado"
CORE_RUN=("$CORE_ERL" -noshell -boot no_dot_erlang -mode embedded -pa "$CORE_EBIN" -pa "$CORE_CRYPTO" -eval)
# a core build of 1.2.153-1.2.155 could take NP_INTERNAL_KEY out of the env: read it back (same key) from the sealed store
if ! grep -q '^NP_INTERNAL_KEY=' "$ENV_FILE" && [ -s /var/lib/nexpanel/np_core.sealed ]; then
  K=$(env -u NP_INTERNAL_KEY "${CORE_RUN[@]}" 'try {module,np_core}=code:load_file(np_core), ok=np_core:boot(), K=np_core:reveal(), true=is_binary(K), io:put_chars(K), halt(0) catch _:_ -> halt(3) end' 2>/dev/null) || K=""
  [[ "$K" =~ ^[A-Za-z0-9]{32,128}$ ]] || die "NP_INTERNAL_KEY está ausente em $ENV_FILE e não pôde ser lido do cofre — atualização abortada, o painel em execução continua no ar e nada foi alterado"
  printf '\nNP_INTERNAL_KEY=%s\n' "$K" >> "$ENV_FILE"; unset K
  say "NP_INTERNAL_KEY restaurado em $ENV_FILE"
fi
CORE_KEY=$(sed -n 's/^NP_INTERNAL_KEY=//p' "$ENV_FILE" | tail -1 | tr -d "\"'")
# loads, signs stream tokens byte-identical to the engines (HMAC-SHA256 with the internal key) and stamps the pages
if ! env NP_INTERNAL_KEY="$CORE_KEY" NP_CORE_SEALED="$T/core.sealed" "${CORE_RUN[@]}" 'try
    {module,np_core}=code:load_file(np_core), {module,crypto}=code:load_file(crypto), ok=np_core:boot(),
    K=list_to_binary(os:getenv("NP_INTERNAL_KEY")), M= <<"relay:1:2">>, H=binary:encode_hex(crypto:mac(hmac,sha256,K,M),lowercase),
    H=np_core:mac_hex(<<>>,M), true=binary:part(H,0,32)=:=np_core:mac_hex32(<<>>,M),
    true=np_core:mac_hex(<<"k">>,M)=:=binary:encode_hex(crypto:mac(hmac,sha256,<<"k">>,M),lowercase),
    P=np_core:stamp(<<"<html><head></head><body></body></html>">>,<<"C">>),
    true=binary:match(P,<<"np-powered-by">>)=/=nomatch, true=binary:match(P,<<"window.NP_CODE">>)=/=nomatch, halt(0)
  catch C:R:S -> io:format("~p:~p ~p~n",[C,R,S]), halt(3) end' > "$T/core-selftest.log" 2>&1; then
  die "o autoteste do núcleo falhou neste sistema: $(head -c 300 "$T/core-selftest.log" | tr '\n' ' ') — atualização abortada, o painel em execução continua no ar e nada foi alterado"
fi
unset CORE_KEY

PREV_VERSION=$(cat $ROOT/VERSION 2>/dev/null || echo "?")
rm -rf $ROOT/panel.old
[ -d $ROOT/panel ] && mv $ROOT/panel $ROOT/panel.old
mv $ROOT/panel.new $ROOT/panel
# the engine is replaced only when its code changed (build id = hash of its sources): else it keeps running and its
# channels stay connected to their sources
STREAM_CHANGED=1
if [ -f $ROOT/bin/nexstream ] && cmp -s "$R/bin/nexstream" $ROOT/bin/nexstream; then STREAM_CHANGED=0; fi
if [ -f $ROOT/bin/nexstream ] && [ -s "$R/bin/nexstream.build" ] && cmp -s "$R/bin/nexstream.build" $ROOT/bin/nexstream.build; then STREAM_CHANGED=0; fi
if [ "$STREAM_CHANGED" = 1 ] && [ -f $ROOT/bin/nexstream ]; then
  cp -p $ROOT/bin/nexstream $ROOT/bin/nexstream.prev
  if [ -f $ROOT/bin/nexstream.build ]; then cp -p $ROOT/bin/nexstream.build $ROOT/bin/nexstream.build.prev; else rm -f $ROOT/bin/nexstream.build.prev; fi
fi
if [ "$STREAM_CHANGED" = 1 ]; then install -o nexpanel -g nexpanel -m 755 "$R/bin/nexstream" $ROOT/bin/nexstream.new && mv -f $ROOT/bin/nexstream.new $ROOT/bin/nexstream; fi
if [ -s "$R/bin/nexstream.build" ] && { [ "$STREAM_CHANGED" = 1 ] || cmp -s "$R/bin/nexstream" $ROOT/bin/nexstream; }; then install -o nexpanel -g nexpanel -m 644 "$R/bin/nexstream.build" $ROOT/bin/nexstream.build; fi
# GPU transcoder (beta), used by the engine only after its own test on a server with a GPU
if [ -f "$R/bin/nexstream-gpu" ]; then install -o nexpanel -g nexpanel -m 755 "$R/bin/nexstream-gpu" $ROOT/bin/nexstream-gpu.new && mv -f $ROOT/bin/nexstream-gpu.new $ROOT/bin/nexstream-gpu; fi
for g in render video; do getent group $g >/dev/null 2>&1 && { usermod -aG $g nexpanel 2>/dev/null || warn "não foi possível adicionar nexpanel ao grupo $g (apenas transcodificação GPU)"; }; done
rm -rf $ROOT/web.new && cp -a "$R/web" $ROOT/web.new && chown -R nexpanel:nexpanel $ROOT/web.new
rm -rf $ROOT/web.old && mv $ROOT/web $ROOT/web.old && mv $ROOT/web.new $ROOT/web && rm -rf $ROOT/web.old
for f in profile lang; do
  [ -f $ROOT/ministra/$f.json ] || install -o nexpanel -g nexpanel -m 644 "$R/deploy/ministra_$f.json" $ROOT/ministra/$f.json
done
install -d $ROOT/src/deploy && install -m 755 "$R/deploy/importdb.sh" $ROOT/src/deploy/importdb.sh
echo "$NEW_VERSION" > $ROOT/VERSION

if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q 'Status: active'; then
  ufw allow "$NP_EDGE_PORT"/tcp >/dev/null; ufw allow "${NP_TLS_PORT:-443}"/tcp >/dev/null
  say "Firewall: portas $NP_EDGE_PORT e ${NP_TLS_PORT:-443} liberadas"
fi

# ---- start ----
systemctl daemon-reload
OUT=$(systemctl enable nexpanel-valkey nexpanel-panel nexpanel-stream nexpanel-cert.timer nexpanel-update.path nexpanel-action.path 2>&1) \
  || die "não foi possível habilitar os serviços do OrangeNextPainel: $(printf '%s' "$OUT" | tail -3 | tr '\n' ' ')"
if [ "$KV_NEW" = 1 ] || [ "$KV_RESTART" = 1 ] || ! systemctl is-active -q nexpanel-valkey; then systemctl restart nexpanel-valkey; fi
systemctl start nexpanel-cert.timer nexpanel-update.path nexpanel-action.path
T0=$(date +%s)
systemctl restart nexpanel-panel
for _ in $(seq 1 60); do curl -fs -o /dev/null "http://127.0.0.1:$NP_HTTP_PORT/api/info" && break; sleep 1; done
sleep 2
# a real page (index served through the core, with the "Powered by NexPanel" line), not only /api/info
np_page_ok() {
  local c
  c=$(sudo -u postgres psql -qtAX -d nexpanel -c "SELECT code FROM access_codes WHERE enabled ORDER BY id LIMIT 1" 2>/dev/null | head -1)
  curl -fs -m 15 "http://127.0.0.1:$NP_HTTP_PORT/${c:+$c/}" 2>/dev/null | grep -q 'np-powered-by'
}
if ! curl -fs -o /dev/null "http://127.0.0.1:$NP_HTTP_PORT/api/info" || ! np_page_ok \
   || journalctl -u nexpanel-panel --since "@$T0" --no-pager 2>/dev/null | grep -q 'np_core unavailable\|np_core: internal key not loaded'; then
  if [ -d $ROOT/panel.old ]; then
    warn "o painel não subiu corretamente — restaurando a versão anterior para o servidor continuar no ar"
    rm -rf $ROOT/panel.broken; mv $ROOT/panel $ROOT/panel.broken 2>/dev/null || true; mv $ROOT/panel.old $ROOT/panel
    echo "$PREV_VERSION" > $ROOT/VERSION
    systemctl restart nexpanel-panel
    for _ in $(seq 1 60); do curl -fs -o /dev/null "http://127.0.0.1:$NP_HTTP_PORT/api/info" && break; sleep 1; done
    curl -fs -o /dev/null "http://127.0.0.1:$NP_HTTP_PORT/api/info" \
      && die "a atualização para $NEW_VERSION falhou; a versão anterior $PREV_VERSION foi restaurada e o painel está no ar de novo (journalctl -u nexpanel-panel -n 50)"
  fi
  die "o painel não iniciou: journalctl -u nexpanel-panel -n 50"
fi
if [ "$STREAM_CHANGED" = 1 ] && systemctl is-active -q nexpanel-stream && np_can_handover nexpanel-stream; then
  say "Motor de streaming: troca sem interrupção (os viewers continuam conectados; o motor anterior mantém os demais por até 1 h)"
  if ! np_handover nexpanel-stream; then
    [ -f $ROOT/bin/nexstream.prev ] && cp -p $ROOT/bin/nexstream.prev $ROOT/bin/nexstream.new && mv -f $ROOT/bin/nexstream.new $ROOT/bin/nexstream
    if [ -f $ROOT/bin/nexstream.build.prev ]; then cp -p $ROOT/bin/nexstream.build.prev $ROOT/bin/nexstream.build; else rm -f $ROOT/bin/nexstream.build; fi
    die "o novo motor de streaming não assumiu: o anterior continua servindo todos os viewers (nada foi cortado). journalctl -u nexpanel-stream -n 80"
  fi
elif [ "$STREAM_CHANGED" = 1 ] || ! systemctl is-active -q nexpanel-stream; then
  [ "$STREAM_CHANGED" = 1 ] && say "Motor de streaming: reiniciado (as próximas atualizações o trocam sem cortar os viewers)"
  systemctl restart nexpanel-stream
else
  say "Motor de streaming: inalterado nesta versão, seguiu rodando (os canais continuam conectados às fontes)"
fi

# ---- SSH guard (Security center): a root copy of the engine that reads the SSH logins and blocks brute force
# in its own firewall table (fail2ban, ufw and the other tables are left alone); stopping it removes the table ----
cmp -s $ROOT/bin/nexstream $ROOT/bin/nexguard || { install -m 755 $ROOT/bin/nexstream $ROOT/bin/nexguard.new && mv -f $ROOT/bin/nexguard.new $ROOT/bin/nexguard; }
cat > /etc/systemd/system/nexpanel-sshguard.service <<EOF
[Unit]
Description=NexPanel SSH guard (Security center: SSH brute force)
After=network-online.target nexpanel-stream.service
[Service]
EnvironmentFile=$ENV_FILE
ExecStart=$ROOT/bin/nexguard
Restart=always
RestartSec=5
ExecStopPost=-/usr/sbin/nft delete table inet nexpanel_guard
NoNewPrivileges=yes
ProtectHome=read-only
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable nexpanel-sshguard >/dev/null 2>&1 || warn "SSH guard não habilitado no boot: systemctl enable nexpanel-sshguard"
if systemctl restart nexpanel-sshguard; then say "SSH guard: rodando (força bruta em SSH bloqueada no servidor; veja a Central de Segurança)"; else warn "o SSH guard não iniciou: journalctl -u nexpanel-sshguard -n 30"; fi
sleep 2
systemctl is-active -q nexpanel-stream || die "o motor de streaming não iniciou: journalctl -u nexpanel-stream -n 50"

if [ "$BACKUP_READER" = 1 ]; then
  say "Instalando o leitor de backups (importação de arquivos XC_VM / XUI)"
  bash $ROOT/src/deploy/importdb.sh >/dev/null 2>&1 || warn "leitor de backups não instalado: importar arquivo de backup fica indisponível (a importação por SSH funciona)"
fi

PORT_SUFFIX=":$NP_EDGE_PORT"; [ "$NP_EDGE_PORT" = 80 ] && PORT_SUFFIX=""
# the login is shown until someone signs in (also when an installation that stopped is run again)
NOBODY_IN=$(PGPASSWORD=$NP_DB_PASS psql -qtAX -h 127.0.0.1 -U nexpanel -d nexpanel -c "SELECT count(*) = 0 FROM users WHERE last_login IS NOT NULL" 2>/dev/null || echo f)
LAN_IP=$( { hostname -I 2>/dev/null || true; } | awk '{print $1}')
echo
say "OrangeNextPainel $NEW_VERSION está no ar"
echo "   Painel:    http://${NP_PUBLIC_IP:-<ip-do-servidor>}$PORT_SUFFIX/"
# a VM or a server behind a router: its own address on the local network
[ -n "$LAN_IP" ] && [ "$LAN_IP" != "${NP_PUBLIC_IP:-}" ] && echo "              http://$LAN_IP$PORT_SUFFIX/   (da rede local)"
if [ "$MODE" = install ] || [ "$NOBODY_IN" = t ]; then
  echo "   Login:     ${NP_ADMIN_USER:-admin}"
  echo "   Senha:     ${NP_ADMIN_PASS:-veja NP_ADMIN_PASS em $ENV_FILE}   (troque em Minha conta; também em $ENV_FILE)"
fi
echo "   Portas:    HTTP $NP_EDGE_PORT, HTTPS ${NP_TLS_PORT:-443} (troque em Servidores > Editar servidor)"
echo "   Atualiz.:  página Atualizações do painel (ou rode este instalador de novo)"
echo "   Loja:      configure sua vitrine pública em Loja no menu do painel"
