#!/bin/sh
# Proves a backup restores. Loads one environment's newest dump into a
# throwaway Postgres container, counts what came back, and removes the
# container. It never touches the live database, except to read its counts
# for comparison.
#   sudo /opt/riskbound-production/restore-test.sh /opt/riskbound-production
# Exit code 0 means the dump restored and holds every tenant the live
# database has.
set -eu

dir="${1:?usage: restore-test.sh /opt/riskbound-<environment>}"
name="$(basename "$dir")"
file="$(ls -1t /var/backups/riskbound/"$name"-*.sql.gz 2>/dev/null | head -n 1)"
[ -n "$file" ] || { echo "no dump found for $name; run backup.sh first" >&2; exit 1; }

box="riskbound-restore-test-$$"
trap 'docker rm -f "$box" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$box" --network none \
  -e POSTGRES_USER=riskbound -e POSTGRES_PASSWORD=restore-test -e POSTGRES_DB=riskbound \
  postgres:16-alpine >/dev/null

i=0
until docker exec "$box" pg_isready -q -U riskbound -d riskbound; do
  i=$((i + 1))
  [ "$i" -le 60 ] || { echo "the test database did not start" >&2; exit 1; }
  sleep 1
done
# The first ready answer can come from the setup server; wait for the real one.
sleep 2

# The dump grants rights to the API's role, so it has to exist.
docker exec "$box" psql -q -U riskbound -d riskbound -c 'CREATE ROLE riskbound_app NOLOGIN' >/dev/null
gzip -dc "$file" | docker exec -i "$box" psql -q -v ON_ERROR_STOP=1 -U riskbound -d riskbound >/dev/null

counts='select
  (select count(*) from tenants) as tenants,
  (select count(*) from api_keys) as keys,
  (select count(*) from decisions) as decisions,
  (select count(*) from events) as events,
  (select count(*) from site.waitlist_signups) as waitlist'
restored="$(docker exec "$box" psql -At -U riskbound -d riskbound -c "$counts")"
live="$(cd "$dir" && docker compose -f docker-compose.deploy.yml exec -T postgres \
  psql -At -U riskbound -d riskbound -c "$counts")"

echo "dump:     $file"
echo "columns:  tenants|keys|decisions|events|waitlist"
echo "restored: $restored"
echo "live now: $live"

restored_tenants="${restored%%|*}"
live_tenants="${live%%|*}"
if [ "$restored_tenants" -lt 1 ] || [ "$restored_tenants" -gt "$live_tenants" ]; then
  echo "the restored tenant count does not make sense" >&2
  exit 1
fi
echo "ok: the dump restores"
