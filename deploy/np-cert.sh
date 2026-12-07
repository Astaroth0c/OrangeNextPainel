#!/usr/bin/env bash
# Let's Encrypt certificates of the NexPanel main server. Run as root (sudo) by the panel only.
#   issue <domain> [test]  the server's certificate (Edit server > SSL certificate)
#   domain <domain>        a certificate of its own for one domain of Edit server > Domains & IPs (served by name)
#   drop <domain>          removes that domain's certificate (the domain left the list)
#   renew                  renews every certificate due (30 days before it expires) and installs them
set -uo pipefail
ACT=${1:-}; D=${2:-}; D=${D,,}; MODE=${3:-}
CFG=/etc/nexpanel/certbot; OUT=/etc/nexpanel/tls
NAME='^([a-z0-9-]{1,63}\.)+[a-z]{2,63}$'
# web root answered on port 80: NexPanel itself (NP_ACME_WEBROOT, installer) or an existing web server (XC_VM nginx)
WEB=$(grep -m1 '^NP_ACME_WEBROOT=' /etc/nexpanel/nexpanel.env 2>/dev/null | cut -d= -f2-)
WEB=${WEB:-/home/xc_vm/certbot-webroot}
C="--config-dir $CFG/config --work-dir $CFG/work --logs-dir $CFG/logs"
mkdir -p $CFG $OUT "$WEB/.well-known/acme-challenge"
chmod 755 "$WEB" "$WEB/.well-known" "$WEB/.well-known/acme-challenge"
expires() { echo "EXPIRES=$(date -u -d "$(openssl x509 -enddate -noout -in "$1" | cut -d= -f2)" +%Y-%m-%dT%H:%M:%SZ)"; }
install_cert() {
  L=$CFG/config/live/nexpanel
  install -m 644 -o root -g nexpanel "$L/fullchain.pem" $OUT/cert.pem.new && mv -f $OUT/cert.pem.new $OUT/cert.pem
  install -m 640 -o root -g nexpanel "$L/privkey.pem" $OUT/key.pem.new && mv -f $OUT/key.pem.new $OUT/key.pem
  expires $OUT/cert.pem
}
# a domain's own certificate: $OUT/domains/<domain>/{cert,key}.pem, the engine picks it by name (SNI); key first, the
# engine reloads when cert.pem changes
install_domain() {
  L=$CFG/config/live/np-$1; O=$OUT/domains/$1
  [ -s "$L/fullchain.pem" ] || return 1
  install -d -m 755 $OUT/domains "$O"
  if ! cmp -s "$L/fullchain.pem" "$O/cert.pem"; then
    install -m 640 -o root -g nexpanel "$L/privkey.pem" "$O/key.pem.new" && mv -f "$O/key.pem.new" "$O/key.pem"
    install -m 644 -o root -g nexpanel "$L/fullchain.pem" "$O/cert.pem.new" && mv -f "$O/cert.pem.new" "$O/cert.pem"
  fi
  expires "$O/cert.pem"
}
case "$ACT" in
  issue)
    [[ "$D" =~ $NAME ]] || { echo "invalid domain"; exit 2; }
    if [ "$MODE" = test ]; then
      certbot certonly $C --dry-run --non-interactive --agree-tos --register-unsafely-without-email --webroot -w "$WEB" -d "$D" --cert-name nexpanel-test 2>&1 | tail -4
      exit "${PIPESTATUS[0]}"
    fi
    CUR=$(openssl x509 -noout -subject -in $CFG/config/live/nexpanel/cert.pem 2>/dev/null | sed 's/.*CN *= *//')
    if [ -n "$CUR" ] && [ "$CUR" != "$D" ]; then certbot delete $C --cert-name nexpanel --non-interactive >/dev/null 2>&1; fi
    certbot certonly $C --non-interactive --agree-tos --register-unsafely-without-email --webroot -w "$WEB" -d "$D" --cert-name nexpanel --keep-until-expiring 2>&1 | tail -4
    [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
    install_cert;;
  domain)
    [[ "$D" =~ $NAME ]] || { echo "invalid domain"; exit 2; }
    certbot certonly $C --non-interactive --agree-tos --register-unsafely-without-email --webroot -w "$WEB" -d "$D" --cert-name "np-$D" --keep-until-expiring 2>&1 | tail -4
    [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
    install_domain "$D";;
  drop)
    [[ "$D" =~ $NAME ]] || { echo "invalid domain"; exit 2; }
    certbot delete $C --cert-name "np-$D" --non-interactive >/dev/null 2>&1
    rm -rf "${OUT:?}/domains/$D"
    echo "DROPPED";;
  renew)
    [ -d $CFG/config/live ] || exit 0
    certbot renew $C --non-interactive -q; RC=$?
    if [ -d $CFG/config/live/nexpanel ] && ! cmp -s $CFG/config/live/nexpanel/fullchain.pem $OUT/cert.pem; then install_cert >/dev/null; fi
    for L in $CFG/config/live/np-*; do [ -d "$L" ] && install_domain "${L##*/np-}" >/dev/null; done
    exit $RC;;
  *) echo "usage: np-cert.sh issue <domain> [test] | domain <domain> | drop <domain> | renew"; exit 2;;
esac
