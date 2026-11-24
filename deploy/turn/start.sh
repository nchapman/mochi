set -eu
: "${TURN_SECRET:?TURN secret missing}"
case "$TURN_SECRET" in *[!a-fA-F0-9]*) exit 1 ;; esac
[ "${#TURN_SECRET}" = 64 ] || exit 1
umask 077
conf=/dev/shm/mochi-turn.conf
cp /mochi-turn.conf "$conf"
chmod 600 "$conf"
printf '\nstatic-auth-secret=%s\n' "$TURN_SECRET" >> "$conf"
unset TURN_SECRET
exec turnserver -c "$conf"
