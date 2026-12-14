# OrangeNextPainel — imagem all-in-one (painel + banco + Valkey + motor em um container)
# Atenção: runtime de conveniência para testes/labs; para produção use o install.sh em Ubuntu 22.04/24.04.
FROM debian:12-slim

ARG VERSION=latest
ARG REPO=Astaroth0c/OrangeNextPainel

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl postgresql postgresql-contrib libssl3 procps psmisc \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -r -d /opt/nexpanel -s /usr/sbin/nologin nexpanel \
    && install -d -m 755 /opt/nexpanel /etc/nexpanel /var/lib/nexpanel /var/lib/nexpanel/acme \
       /var/lib/nexpanel/update /var/lib/nexpanel/action /var/lib/nexpanel-valkey \
       /var/lib/nexpanel-stream /var/lib/nexpanel-update /var/lib/nexpanel-action \
    && chown -R nexpanel:nexpanel /var/lib/nexpanel /var/lib/nexpanel-valkey /var/lib/nexpanel-stream

RUN set -eu; \
    V="$VERSION"; \
    [ "$V" = "latest" ] && V=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -1); \
    [ -n "$V" ] || { echo "no version resolved" >&2; exit 1; }; \
    curl -fsSL "https://github.com/${REPO}/releases/download/v${V}/nexpanel-linux-amd64.tar.gz" -o /tmp/np.tar.gz; \
    tar xzf /tmp/np.tar.gz -C /opt; rm /tmp/np.tar.gz; \
    chown -R nexpanel:nexpanel /opt/nexpanel; \
    chmod 600 /opt/nexpanel/panel/releases/*/vm.args 2>/dev/null || true; \
    "$(ls /opt/nexpanel/panel/erts-*/bin/erl | head -1)" -noshell -eval 'halt(0).' 2>/dev/null || true

COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh

EXPOSE 80 443
VOLUME ["/etc/nexpanel", "/var/lib/postgresql", "/var/lib/nexpanel-valkey", "/var/lib/nexpanel"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=5 \
  CMD curl -fs -o /dev/null http://127.0.0.1:25500/api/info || exit 1

ENTRYPOINT ["/entrypoint.sh"]
