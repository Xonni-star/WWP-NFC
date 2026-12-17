#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0
check() { if [ "$2" = "1" ]; then echo "OK   $1"; else echo "FAIL $1"; fail=1; fi; }
info() { echo "INFO $1"; }

[ -f .env ] && check ".env vorhanden" 1 || check ".env vorhanden" 0

envval() { grep -E "^$1=" .env 2>/dev/null | head -1 | cut -d= -f2- || true; }

# Domain und SMTP sind bewusst optional: Sie werden nach dem Start in der App
# unter Einstellungen -> Domain & E-Mail-Versand eingetragen und serverseitig gespeichert.
dbval() {
  docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$1"' sh "$1" 2>/dev/null | tr -d '\r\n' || true
}

grep -q '^SEED_TEST_DATA=false' .env && check "SEED_TEST_DATA=false" 1 || check "SEED_TEST_DATA=false" 0
grep -q '^COOKIE_SECURE=true' .env && check "COOKIE_SECURE=true" 1 || check "COOKIE_SECURE=true" 0
grep -Eq '^ADMIN_PASSWORD=.{16,}' .env && check "ADMIN_PASSWORD stark" 1 || check "ADMIN_PASSWORD stark" 0
grep -Eq '^POSTGRES_PASSWORD=.{20,}' .env && check "POSTGRES_PASSWORD stark" 1 || check "POSTGRES_PASSWORD stark" 0
grep -Eq '^SETTINGS_SECRET=.{32,}' .env && check "SETTINGS_SECRET gesetzt" 1 || check "SETTINGS_SECRET gesetzt" 0
docker compose -f docker-compose.yml -f docker-compose.prod.yml config >/dev/null && check "Compose valide" 1 || check "Compose valide" 0

DB_PUBLIC_URL="$(dbval "SELECT COALESCE(public_url,'') FROM server_settings WHERE id=1")"
DB_SMTP_HOST="$(dbval "SELECT COALESCE(smtp_host,'') FROM server_settings WHERE id=1")"
PUBLIC_URL="${DB_PUBLIC_URL:-$(envval PUBLIC_ORIGIN)}"
DOMAIN="${PUBLIC_URL#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
SMTP_HOST="${DB_SMTP_HOST:-$(envval SMTP_HOST)}"

if [ -n "$PUBLIC_URL" ]; then check "Domain eingetragen ($PUBLIC_URL)" 1; else info "Domain noch nicht eingetragen - später in der App unter Einstellungen möglich"; fi
if [ -n "$SMTP_HOST" ]; then check "SMTP eingetragen ($SMTP_HOST)" 1; else info "SMTP noch nicht eingetragen - später in der App unter Einstellungen möglich"; fi

if [ -n "$DOMAIN" ] && command -v curl >/dev/null; then
  curl -fsS --max-time 10 "https://$DOMAIN/api/health" >/dev/null 2>&1 && check "HTTPS Healthcheck" 1 || check "HTTPS Healthcheck" 0
else
  info "HTTPS Healthcheck übersprungen - noch keine öffentliche Domain"
fi

exit $fail
