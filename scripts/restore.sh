#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:-}"
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then echo "Aufruf: $0 backups/wachtwerk-....sql.gz"; exit 1; fi
printf 'Restore aus %s überschreibt die Datenbank. "JA" eingeben: ' "$FILE"
read -r OK
[ "$OK" = "JA" ] || { echo "Abgebrochen."; exit 1; }
gunzip -c "$FILE" | docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
echo "Restore abgeschlossen."
