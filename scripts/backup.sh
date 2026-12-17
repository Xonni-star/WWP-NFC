#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
STAMP=$(date +%Y%m%d-%H%M%S)
OUT="backups/wachtwerk-${STAMP}.sql.gz"
docker compose exec -T db sh -c 'pg_dump --clean --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$OUT"
chmod 600 "$OUT"
echo "Backup: $OUT"
find backups -name 'wachtwerk-*.sql.gz' -mtime +14 -delete
