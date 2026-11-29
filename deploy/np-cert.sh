#!/usr/bin/env bash
# Let's Encrypt certificate for the NexPanel main domain. Run as root (sudo) by the panel only.
set -uo pipefail
ACT=${1:-}; D=${2:-}; MODE=${3:-}
CFG=/etc/nexpanel/certbot; OUT=/etc/nexpanel/tls
# web root answered on port 80: NexPanel itself (NP_ACME_WEBROOT, installer) or an existing web server (XC_VM nginx)
WEB=$(grep -m1 '^NP_ACME_WEBROOT=' /etc/nexpanel/nexpanel.env 2>/dev/null | cut -d= -f2-)
WEB=${WEB:-/home/xc_vm/certbot-webroot}
C="--config-dir $CFG/config --work-dir $CFG/work --logs-dir $CFG/logs"
mkdir -p $CFG $OUT "$WEB/.well-known/acme-challenge"
chmod 755 "$WEB" "$WEB/.well-known" "$WEB/.well-known/acme-challenge"
install_cert() {
  L=$CFG/config/live/nexpanel
  install -m 644 -o root -g nexpanel "$L/fullchain.pem" $OUT/cert.pem.new && mv -f $OUT/cert.pem.new $OUT/cert.pem
  install -m 640 -o root -g nexpanel "$L/privkey.pem" $OUT/key.pem.new && mv -f $OUT/key.pem.new $OUT/key.pem
  echo "EXPIRES=$(date -u -d "$(openssl x509 -enddate -noout -in $OUT/cert.pem | cut -d= -f2)" +%Y-%m-%dT%H:%M:%SZ)"
}
case "$ACT" in
  issue)
    [[ "$D" =~ ^([a-zA-Z0-9-]{1,63}\.)+[a-zA-Z]{2,63}$ ]] || { echo "invalid domain"; exit 2; }
    if [ "$MODE" = test ]; then
      certbot certonly $C --dry-run --non-interactive --agree-tos --register-unsafely-without-email --webroot -w "$WEB" -d "$D" --cert-name nexpanel-test 2>&1 | tail -4
      exit "${PIPESTATUS[0]}"
    fi
    CUR=$(openssl x509 -noout -subject -in $CFG/config/live/nexpanel/cert.pem 2>/dev/null | sed 's/.*CN *= *//')
    if [ -n "$CUR" ] && [ "$CUR" != "$D" ]; then certbot delete $C --cert-name nexpanel --non-interactive >/dev/null 2>&1; fi
    certbot certonly $C --non-interactive --agree-tos --register-unsafely-without-email --webroot -w "$WEB" -d "$D" --cert-name nexpanel --keep-until-expiring 2>&1 | tail -4
    [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
    install_cert;;
  renew)
    [ -d $CFG/config/live/nexpanel ] || exit 0
    certbot renew $C --non-interactive --cert-name nexpanel -q || exit 1
    install_cert;;
  *) echo "usage: np-cert.sh issue <domain> [test] | renew"; exit 2;;
esac
