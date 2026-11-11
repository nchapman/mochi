#!/bin/sh
set -eu

: "${TURN_DOMAIN:?Set TURN_DOMAIN}"
: "${TURN_PUBLIC_IP:?Set TURN_PUBLIC_IP}"
: "${TURN_SECRET:?Set TURN_SECRET}"
TURN_RELAY_IP=${TURN_RELAY_IP:-$TURN_PUBLIC_IP}

# These values become configuration lines. Reject whitespace/newlines and syntax
# that could inject additional coturn settings; never print the secret on error.
case "$TURN_DOMAIN" in
  *[!A-Za-z0-9.-]* | .* | *..* | *.) echo 'TURN_DOMAIN must be a DNS hostname' >&2; exit 1 ;;
esac
for ip in "$TURN_PUBLIC_IP" "$TURN_RELAY_IP"; do
  case "$ip" in
    *[!0-9.]*) echo 'TURN IPs must be IPv4 addresses' >&2; exit 1 ;;
  esac
  if ! printf '%s\n' "$ip" | awk -F. 'NF != 4 {exit 1} {for (i=1; i<=4; i++) if ($i !~ /^[0-9]+$/ || length($i)>3 || $i>255) exit 1}'; then
    echo 'TURN IPs must be IPv4 addresses' >&2
    exit 1
  fi
done
case "$TURN_SECRET" in
  *[!0-9a-fA-F]*) echo 'TURN_SECRET must be 64 hex characters (openssl rand -hex 32)' >&2; exit 1 ;;
esac
if [ "${#TURN_SECRET}" -ne 64 ]; then
  echo 'TURN_SECRET must be 64 hex characters (openssl rand -hex 32)' >&2
  exit 1
fi

umask 077
# Keep the secret out of the process arguments and read-only image. /tmp is tmpfs.
cp /etc/mochi/turnserver.conf /tmp/turnserver.conf
printf '\nlistening-ip=%s\nrelay-ip=%s\nrealm=%s\nexternal-ip=%s/%s\nstatic-auth-secret=%s\n' \
  "$TURN_RELAY_IP" "$TURN_RELAY_IP" "$TURN_DOMAIN" "$TURN_PUBLIC_IP" "$TURN_RELAY_IP" "$TURN_SECRET" >> /tmp/turnserver.conf
unset TURN_SECRET
exec turnserver -c /tmp/turnserver.conf "$@"
