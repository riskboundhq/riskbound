#!/bin/sh
# Dumps one environment's database to /var/backups/riskbound and keeps the
# last 14 dumps. Run nightly from root's crontab, for example:
#   15 3 * * * /opt/riskbound-production/backup.sh /opt/riskbound-production
# Lightsail snapshots cover the whole disk; these dumps let you restore one
# database without rolling back the server.
#
# A dump on the same disk does not survive losing the disk. When
# /etc/riskbound-backup.env exists, the dump is also copied to S3. That file
# is root-only and holds:
#   BACKUP_S3_BUCKET, BACKUP_S3_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
# The key should be able to put objects in that bucket and nothing else.
# Check a dump restores with restore-test.sh.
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
# An empty or cut-short dump must not replace a good night's backup.
gzip -t "$file.tmp"
[ "$(gzip -dc "$file.tmp" | tail -c 200 | grep -c 'PostgreSQL database dump complete')" -eq 1 ] || {
  echo "the dump did not finish; nothing kept" >&2
  rm -f "$file.tmp"
  exit 1
}
mv "$file.tmp" "$file"
chmod 600 "$file"

ls -1t "$out/$name-"*.sql.gz | tail -n +15 | xargs -r rm --
echo "wrote $file"

env_file=/etc/riskbound-backup.env
if [ -f "$env_file" ]; then
  # shellcheck disable=SC1090
  . "$env_file"
  url="https://$BACKUP_S3_BUCKET.s3.$BACKUP_S3_REGION.amazonaws.com/$name/$(basename "$file")"
  # The key goes to curl through its config on stdin, not the command line,
  # so it never shows in the process list.
  printf 'user = "%s:%s"\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" |
    curl --silent --show-error --fail --config - \
      --aws-sigv4 "aws:amz:$BACKUP_S3_REGION:s3" \
      --header "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
      --upload-file "$file" "$url"
  echo "copied to s3://$BACKUP_S3_BUCKET/$name/$(basename "$file")"
fi
