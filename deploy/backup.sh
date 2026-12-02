#!/bin/sh
# Dumps one environment's database to /var/backups/riskbound and keeps the
# last 14 dumps. Run nightly from root's crontab, for example:
#   15 3 * * * /opt/riskbound-production/backup.sh /opt/riskbound-production
# Lightsail snapshots cover the whole disk; these dumps let you restore one
# database without rolling back the server. Copy them off the box too.
set -eu

dir="${1:?usage: backup.sh /opt/riskbound-<environment>}"
cd "$dir"
name="$(basename "$dir")"
out=/var/backups/riskbound
mkdir -p "$out"
chmod 700 "$out"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$out/$name-$stamp.sql.gz"
docker compose -f docker-compose.deploy.yml exec -T postgres \
  pg_dump -U riskbound -d riskbound --no-owner | gzip > "$file.tmp"
mv "$file.tmp" "$file"
chmod 600 "$file"

ls -1t "$out/$name-"*.sql.gz | tail -n +15 | xargs -r rm --
echo "wrote $file"
