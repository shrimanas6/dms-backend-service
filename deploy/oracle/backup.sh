#!/usr/bin/env bash
# Nightly backup of the temple's Supabase database. Supabase Free has no backups.
#
# Needs SUPABASE_DB_URL in deploy/oracle/backup.env, set to the SESSION POOLER
# connection string (Supabase -> Project Settings -> Database -> Connection
# string -> Session pooler). The direct connection string is IPv6-only.
#
# Cron, as the user that owns /srv/temple (03:00 IST = 21:30 UTC):
#   30 21 * * * /srv/temple/deploy/oracle/backup.sh >> /srv/backups/temple/backup.log 2>&1
#
# Dumps contain devotees' names, phone numbers and emails: the directory is
# private to the owner, and dumps older than KEEP_DAYS are deleted.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/srv/backups/temple}"
KEEP_DAYS="${KEEP_DAYS:-14}"
# Must be at least the Supabase server's major version.
PG_IMAGE="${PG_IMAGE:-postgres:17-alpine}"

ENV_FILE="$SCRIPT_DIR/backup.env"
if ! grep -q '^SUPABASE_DB_URL=.' "$ENV_FILE" 2>/dev/null; then
  echo "Set SUPABASE_DB_URL in $ENV_FILE" >&2
  exit 1
fi

umask 077
mkdir -p "$BACKUP_DIR"
target="$BACKUP_DIR/temple-$(date -u +%Y-%m-%d).sql.gz"

# --env-file keeps the connection string (it holds the password) out of the
# host's process list.
docker run --rm --env-file "$ENV_FILE" "$PG_IMAGE" \
  sh -c 'pg_dump "$SUPABASE_DB_URL" --schema=public --no-owner --no-privileges' \
  | gzip > "$target.partial"
mv "$target.partial" "$target"

find "$BACKUP_DIR" -name 'temple-*.sql.gz' -mtime +"$KEEP_DAYS" -delete

echo "$(date -u +%FT%TZ) backup ok: $target ($(du -h "$target" | cut -f1))"
