#!/usr/bin/env bash
#
# Echter Docker-Compose-Integrationstest für WWP-NFC / Wachtwerk Pro.
#
# Der Test startet einen isolierten Stack aus docker-compose.yml +
# docker-compose.prod.yml + docker-compose.docker-test.yml mit eigenem
# Compose-Projekt und eigenständigen Named Volumes. Er prüft:
#   - echten Containerbetrieb, PostgreSQL-Healthcheck und App-Healthcheck,
#   - DMS-Upload über die Anwendung, DB-Zuordnung, Datei und SHA-256,
#   - ein vollständiges Backup (DB + DMS-Dateien) und die Backup-Prüfsumme,
#   - Container-Neubau/Neustart ohne Verlust von DB/DMS/Backup (Volumes
#     bleiben erhalten; `down` ohne `-v`, `up --build`),
#   - Backup-Wiederherstellung nach dem Neustart, inkl. Neu-Login und
#     Nachprüfung der Datei/DB/Prüfsummen,
#   - gezielte Fehlerfälle (fehlende/beschädigte Datei, ungültiges Backup,
#     falsche Prüfsumme, parallele Restores, PostgreSQL-Ausfall, App-Absturz).
#
# Der echte 72-Stunden-Hardwaretest ist hier nicht Teil dieses Tests; er
# gehört in docs/OFFLINE-72H-HARDWARE-TEST.md und ist ausstehend.
#
# Sicherheit: ausschließlich isolierte Testdaten/Testkonten. Keine
# Produktionsdatenbank, keine Produktionscredentials. Die Testumgebung wird
# am Ende inklusive Volumes entfernt; vor dem Nachweis der Persistenz wird
# kein `down -v` ausgeführt.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PROJECT="${DOCKER_IT_PROJECT:-wwp-docker-it-$$-${RANDOM}}"
APP_PORT="${DOCKER_TEST_APP_PORT:-18095}"
DB_PORT="${DOCKER_TEST_DB_PORT:-25432}"
ADMIN_EMAIL="${DOCKER_TEST_ADMIN_EMAIL:-admin@wwp-test.local}"
ADMIN_PASSWORD="${DOCKER_TEST_ADMIN_PASSWORD:-Wachtwerk-Test-2026!}"
TEST_DATA_PASSWORD="${DOCKER_TEST_TEST_DATA_PASSWORD:-Wachtwerk-Test-2026!}"
POSTGRES_PASSWORD="$(openssl rand -hex 24)"
SETTINGS_SECRET="$(openssl rand -hex 32)"
DB_URL="postgres://wachtwerk:${POSTGRES_PASSWORD}@127.0.0.1:${DB_PORT}/wachtwerk"
LOG="${DOCKER_IT_LOG:-/tmp/docker-integration.log}"
EVIDENCE="${DOCKER_IT_EVIDENCE:-/tmp/docker-evidence.json}"
FLOW_STATE="${DOCKER_FLOW_STATE:-/tmp/docker-flow-state.json}"
FLOW_EVIDENCE="${DOCKER_FLOW_EVIDENCE:-/tmp/docker-flow-last.json}"
CHECKS_FILE="/tmp/docker-it-checks.tsv"
PROJECT_FILE="/tmp/docker-it-project"
ENV_FILE="$(mktemp /tmp/docker-it-env.XXXXXX)"
BROWSER_ENV="$(mktemp /tmp/docker-it-browser.XXXXXX)"
COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.docker-test.yml)
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
COMMIT="$(git rev-parse HEAD)"
FAILED=0
CLEANED=0
export PROJECT STARTED_AT COMMIT FAILED

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG"; }
die() { log "FEHLER: $*"; exit 1; }

compose() {
  docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" --env-file "$ENV_FILE" "$@"
}

cleanup() {
  local code=$?
  trap - EXIT
  if [ "$CLEANED" != "1" ]; then
    log "Aufräumen: Test-Container/Volumes entfernen (down -v)"
    compose down -v --remove-orphans >>"$LOG" 2>&1 || true
    CLEANED=1
  fi
  if [ ! -f "$EVIDENCE" ]; then
    printf '{"result":"FAILED","note":"Der Test endete vor der Abschluss-Evidenz; siehe Log und Flow-Evidenzen.","commit":"%s","project":"%s","startedAt":"%s"}\n' \
      "$(git rev-parse HEAD 2>/dev/null || echo unknown)" "$PROJECT" "$STARTED_AT" > "$EVIDENCE"
  fi
  log "Beendet (Exit $code); Log: $LOG; Evidenz: $EVIDENCE"
  exit "$code"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Voraussetzungen / isolierte Testumgebung
# ---------------------------------------------------------------------------
for cmd in docker curl node openssl git; do
  command -v "$cmd" >/dev/null 2>&1 || die "Benötigtes Kommando fehlt: $cmd"
done
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 nicht verfügbar"
if command -v ss >/dev/null 2>&1; then
  if ss -ltn "sport = :$APP_PORT" | grep -q LISTEN; then die "Port $APP_PORT bereits belegt"; fi
  if ss -ltn "sport = :$DB_PORT" | grep -q LISTEN; then die "Port $DB_PORT bereits belegt"; fi
fi
if [ -z "${CHROME_PATH:-}" ] && command -v node >/dev/null 2>&1; then
  CHROME_PATH="$(node -e "console.log(require('playwright-core').chromium.executablePath())" 2>/dev/null || true)"
  export CHROME_PATH
fi
[ -n "${CHROME_PATH:-}" ] || die "Kein Chromium gefunden (CHROME_PATH/Playwright installieren)"

cat > "$ENV_FILE" <<EOF
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
APP_PORT=$APP_PORT
DOCKER_TEST_DB_PORT=$DB_PORT
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$ADMIN_PASSWORD
ADMIN_NAME=Administrator
SETTINGS_SECRET=$SETTINGS_SECRET
TEST_DATA_PASSWORD=$TEST_DATA_PASSWORD
ANDROID_SIGNING_SHA256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
EOF
chmod 600 "$ENV_FILE"

cat > "$BROWSER_ENV" <<EOF
DATABASE_URL=$DB_URL
PORT=$APP_PORT
HOST=127.0.0.1
NODE_ENV=production
SETTINGS_SECRET=$SETTINGS_SECRET
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$ADMIN_PASSWORD
ADMIN_NAME=Administrator
TEST_DATA_PASSWORD=$TEST_DATA_PASSWORD
SEED_TEST_DATA=true
LOGIN_RATE_LIMIT=500
DMS_STORAGE_DIR=/tmp/dms-test-storage
EOF
chmod 600 "$BROWSER_ENV"
echo "$PROJECT" > "$PROJECT_FILE"
rm -f /tmp/docker-flow-*.json "$FLOW_STATE" "$CHECKS_FILE"
export DATABASE_URL="$DB_URL"
export BROWSER_TEST_BASE_URL="http://127.0.0.1:$APP_PORT"
export BROWSER_TEST_ENV="$BROWSER_ENV"
export DOCKER_FLOW_STATE="$FLOW_STATE"
export DOCKER_FLOW_EVIDENCE="$FLOW_EVIDENCE"

log "=== Docker-Compose-Integration startet ==="
log "Projekt: $PROJECT | App-Port: $APP_PORT | DB-Port: $DB_PORT | Commit: $(git rev-parse HEAD)"
log "Testdaten: synthetisch, isoliert; keine Produktionsdaten."

compose config -q >>"$LOG" 2>&1 || {
  log "Compose-Konfiguration ungültig (Details im Log). Aufgelöste Credentials werden bewusst nicht ausgegeben."
  exit 1
}
log "Compose-Konfiguration validiert."
compose up -d --build >>"$LOG" 2>&1 || die "Container starten nicht"

wait_health() {
  local i
  for i in $(seq 1 120); do
    if curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
      log "App-/DB-Healthcheck ok"
      return 0
    fi
    sleep 2
  done
  log "Healthcheck nicht erreichbar; letzte Logs:"
  compose logs --tail=200 app db >>"$LOG" 2>&1 || true
  return 1
}
wait_health || die "Teststack startet nicht (Healthcheck)"

wait_db_host() {
  local i
  for i in $(seq 1 60); do
    if node -e '
      const net = require("net");
      const socket = net.connect(Number(process.argv[1]), "127.0.0.1");
      socket.on("connect", () => { socket.end(); process.exit(0); });
      socket.on("error", () => process.exit(1));
    ' "$DB_PORT" >/dev/null 2>&1; then
      log "DB-Hostport $DB_PORT erreichbar"
      return 0
    fi
    sleep 1
  done
  log "DB-Hostport $DB_PORT nicht erreichbar"
  return 1
}
wait_db_host || die "DB-Hostport $DB_PORT nicht erreichbar (Testdaten)"

# Das Named Volume wwp_data wird neu root-owned angelegt; der App-Container
# läuft als node (UID/GID 1000) und muss in /data/dms und /data/backups
# schreiben können. Nur für den isolierten Test wird die Volume-Ownership
# gesetzt; die Produktionskonfiguration (read_only, cap_drop) bleibt unverändert.
docker run --rm -v "${PROJECT}_wwp_data:/data" alpine:3.20 chown -R 1000:1000 /data >>"$LOG" 2>&1 \
  || die "DMS-/Backup-Volume-Ownership konnte nicht gesetzt werden"

log "Testkonten/Testdaten anlegen (synthetisch)..."
DATABASE_URL="$DB_URL" TEST_BROWSER_PASSWORD="$TEST_DATA_PASSWORD" \
  node scripts/ci-browser-fixtures.js >>"$LOG" 2>&1 || die "Testdaten/Berechtigungen konnten nicht angelegt werden"

# ---------------------------------------------------------------------------
# Flow-Aufrufe und unabhängige DB-/Datei-Prüfungen
# ---------------------------------------------------------------------------
db_query() {
  node - "$1" <<'NODE'
const { Client } = require('pg');
const sql = process.argv[2];
(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(sql);
    process.stdout.write(result.rows.map((row) => Object.values(row).join('|')).join('\n'));
  } finally {
    await client.end();
  }
})().catch((error) => { console.error(error.message); process.exit(1); });
NODE
}

app_file_sha() {
  compose exec -T app node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const buffer = fs.readFileSync(process.argv[1]);
    process.stdout.write(crypto.createHash("sha256").update(buffer).digest("hex"));
  ' "$1"
}

state_get() {
  node -e '
    const state = require(process.env.DOCKER_FLOW_STATE);
    const value = process.argv[1].split(".").reduce((obj, key) => obj?.[key], state);
    process.stdout.write(value === undefined || value === null ? "" : String(value));
  ' "$1"
}

check_doc_file() {
  local id="$1" expected_sha="$2" label="$3" row storage actual file_sha
  row="$(db_query "SELECT storage_name || '|' || sha256 FROM dms_document_versions WHERE document_id='$id' ORDER BY version_no DESC LIMIT 1")" || return 1
  [ -n "$row" ] || { log "    DB: keine Version für Dokument $id"; return 1; }
  storage="${row%%|*}"
  actual="${row##*|}"
  [ "$actual" = "$expected_sha" ] || { log "    DB-Prüfsumme weicht ab für $id"; return 1; }
  file_sha="$(app_file_sha "/data/dms/${storage:0:2}/$storage")" || return 1
  [ "$file_sha" = "$expected_sha" ] || { log "    Datei-Prüfsumme weicht ab für $id ($storage)"; return 1; }
  log "    OK: $label – DB/Datei/Prüfsumme identisch ($storage)"
  return 0
}

check_doc_absent() {
  local id="$1" label="$2" count
  [ -n "$id" ] || return 0
  count="$(db_query "SELECT count(*)::int FROM dms_documents WHERE id='$id'")" || return 1
  [ "$count" = "0" ] || { log "    Dokument $id ist nach dem Restore noch vorhanden"; return 1; }
  log "    OK: $label – Dokument $id weg"
  return 0
}

check_backup_file() {
  local name="$1" expected_sha="$2" label="$3" actual
  [ -n "$name" ] || return 1
  actual="$(app_file_sha "/data/backups/$name")" || return 1
  [ "$actual" = "$expected_sha" ] || { log "    Backup-Datei-Prüfsumme weicht ab ($name)"; return 1; }
  log "    OK: $label – Backup-Datei/Prüfsumme identisch ($name)"
  return 0
}

check() {
  local label="$1"; shift
  if "$@"; then
    printf '%s\tOK\t%s\n' "${CURRENT_PHASE:-main}" "$label" >> "$CHECKS_FILE"
    log "  ✔ $label"
  else
    printf '%s\tFAIL\t%s\n' "${CURRENT_PHASE:-main}" "$label" >> "$CHECKS_FILE"
    log "  ✖ $label"
    FAILED=1
  fi
}

run_flow() {
  local phase="$1"
  CURRENT_PHASE="$phase"
  log "Flow-Phase: $phase"
  if ! node tests/docker/docker-flow.cjs "$phase" >>"$LOG" 2>&1; then
    log "Flow-Phase fehlgeschlagen: $phase"
    compose logs --tail=200 app >>"$LOG" 2>&1 || true
    cp "$FLOW_EVIDENCE" "/tmp/docker-flow-$phase.json" 2>/dev/null || true
    exit 1
  fi
  cp "$FLOW_EVIDENCE" "/tmp/docker-flow-$phase.json" 2>/dev/null || true
  node -e 'const e = require(process.env.DOCKER_FLOW_EVIDENCE); console.log(`[docker-flow] ${e.phase}: ${e.ok ? "OK" : "FAIL"}${e.checks && e.checks.length ? " — " + e.checks.join("; ") : ""}`);' >>"$LOG" 2>&1 || true
}

refresh_state() {
  # Die Flow-Phasen schreiben den State; die Checks lesen ihn direkt.
  true
}

# Stellt die Dokumentdatei aus dem guten Backup in die DMS-Ablage zurück.
# Nötig nach dem Fehlertest „fehlende Datei": Der Restore erstellt vor dem
# eigentlichen Wiederherstellen einen Safety-Backup des aktuellen Zustands;
# solange die aktuelle Datei fehlt, bricht der Restore korrekt vor dem Commit
# ab. Für den Wiederanlauf wird die Datei daher zuerst aus dem guten Backup
# zurückgeschrieben, dann kann der gute Backup vollständig wiederhergestellt
# werden.
restore_doc1_file_from_backup() {
  compose exec -T app node -e '
    const fs = require("fs");
    const zlib = require("zlib");
    const path = require("path");
    const [name, storage] = process.argv.slice(1);
    const dump = JSON.parse(zlib.gunzipSync(fs.readFileSync(`/data/backups/${name}`)));
    const entry = dump.dmsFiles && dump.dmsFiles[storage];
    if (!entry || !entry.content) throw new Error("Dokumentdatei im Backup nicht gefunden: " + storage);
    const target = `/data/dms/${storage.slice(0, 2)}/${storage}`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(entry.content, "base64"));
  ' "$BACKUP" "$DOC1_STORAGE" >>"$LOG" 2>&1 \
    || die "Dokumentdatei konnte nicht aus dem guten Backup zurückgeschrieben werden"
  log "Dokumentdatei aus gutem Backup in die DMS-Ablage zurückgeschrieben."
}

restart_stack() {
  log "Container stoppen/entfernen (ohne -v), Named Volumes prüfen, neu aufbauen..."
  compose stop app db >>"$LOG" 2>&1 || die "Stack stoppen fehlgeschlagen"
  compose down >>"$LOG" 2>&1 || die "Container entfernen fehlgeschlagen"
  local pg_vol="${PROJECT}_pgdata" data_vol="${PROJECT}_wwp_data"
  docker volume inspect "$pg_vol" >/dev/null 2>&1 || die "PostgreSQL-Volume $pg_vol fehlt nach down"
  docker volume inspect "$data_vol" >/dev/null 2>&1 || die "DMS-/Backup-Volume $data_vol fehlt nach down"
  log "Named Volumes erhalten: $pg_vol, $data_vol"
  compose up -d --build >>"$LOG" 2>&1 || die "Neuaufbau fehlgeschlagen"
  wait_health || die "Neustart: Healthcheck nicht ok"
  log "Neustart/Neuaufbau abgeschlossen; Daten/Dokumente/Backups müssen jetzt persistieren."
}

# ---------------------------------------------------------------------------
# Hauptpfad: Upload -> Backup -> Neustart -> Verify -> neues Dokument ->
# Restore -> Neustart -> Final-Check
# ---------------------------------------------------------------------------
log "Phase 1: Dokument hochladen, DB/Datei/Prüfsumme prüfen, Backup erstellen"
run_flow bootstrap
refresh_state
DOC1_ID="$(state_get doc1.id)"
DOC1_SHA="$(state_get doc1.sha256)"
DOC1_STORAGE="$(state_get doc1.storageName)"
BACKUP="$(state_get backup)"
BACKUP_SHA="$(state_get backupSha)"
check "Dokument 1 DB/Datei/SHA-256" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (Bootstrap)"
check "Backup-Datei im Volume/Prüfsumme" check_backup_file "$BACKUP" "$BACKUP_SHA" "Backup (Bootstrap)"

log "Phase 2: Container stoppen/entfernen, Volumes erhalten, Neuaufbau"
restart_stack

log "Phase 3: Nach Neustart Dokument/Backup prüfen"
run_flow verify-after-restart
check "Dokument 1 nach Neustart DB/Datei/SHA-256" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (nach Neustart)"
check "Backup nach Neustart im Volume/SHA" check_backup_file "$BACKUP" "$BACKUP_SHA" "Backup (nach Neustart)"

log "Phase 4: Nach dem Backup neues Dokument erstellen und prüfen"
run_flow create-doc2
DOC2_ID="$(state_get doc2.id)"
DOC2_SHA="$(state_get doc2.sha256)"
check "Dokument 2 DB/Datei/SHA-256" check_doc_file "$DOC2_ID" "$DOC2_SHA" "Dokument 2 (nach Backup)"

log "Phase 5: Backup wiederherstellen, Sitzung neu anmelden, Zustand prüfen"
run_flow restore
check "Dokument 1 nach Restore DB/Datei/SHA-256" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (nach Restore)"
check "Dokument 2 nach Restore weg" check_doc_absent "$DOC2_ID" "Dokument 2 (nach Restore)"
check "Backup nach Restore im Volume/SHA" check_backup_file "$BACKUP" "$BACKUP_SHA" "Backup (nach Restore)"

log "Phase 6: Zweiter Neustart nach Restore, Finalprüfung"
restart_stack
run_flow verify-final
check "Dokument 1 final DB/Datei/SHA-256" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (final)"
check "Dokument 2 final weg" check_doc_absent "$DOC2_ID" "Dokument 2 (final)"
check "Backup final im Volume/SHA" check_backup_file "$BACKUP" "$BACKUP_SHA" "Backup (final)"

# ---------------------------------------------------------------------------
# Gezielte Fehlerfälle (isoliert, mit Wiederherstellung über den guten Backup)
# ---------------------------------------------------------------------------
log "Fehlertest 1: Fehlende DMS-Datei – neues Backup darf nicht restore-bar sein"
compose exec -T app rm -f "/data/dms/${DOC1_STORAGE:0:2}/$DOC1_STORAGE" >>"$LOG" 2>&1 || die "DMS-Datei zum Testen nicht löschbar"
run_flow backup-missing-file-rejected
restore_doc1_file_from_backup
run_flow restore-good-and-verify
check "Dokument 1 nach fehlender Datei/Wiederherstellung" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (fehlende Datei)"
check "Dokument 2 nach Wiederherstellung weg" check_doc_absent "$DOC2_ID" "Dokument 2 (fehlende Datei)"
check "Guter Backup nach Fehlertest" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (fehlende Datei)"

log "Fehlertest 2: Beschädigte DMS-Datei – neues Backup darf nicht restore-bar sein"
compose exec -T app sh -c "printf 'CORRUPT' >> '/data/dms/${DOC1_STORAGE:0:2}/$DOC1_STORAGE'" >>"$LOG" 2>&1 || die "DMS-Datei nicht beschädigbar"
run_flow corrupt-file-backup-rejected
restore_doc1_file_from_backup
run_flow restore-good-and-verify
check "Dokument 1 nach Beschädigung/Wiederherstellung" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (beschädigte Datei)"
check "Dokument 2 nach Wiederherstellung weg" check_doc_absent "$DOC2_ID" "Dokument 2 (beschädigte Datei)"
check "Guter Backup nach Fehlertest" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (beschädigte Datei)"

log "Fehlertest 3: Ungültiges Backup / falsche DMS-Prüfsumme"
run_flow invalid-backup-rejected
run_flow wrong-checksum-rejected
run_flow verify-final
check "Dokument 1 nach Backup-Fehlertests" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (Backup-Fehlertests)"
check "Dokument 2 nach Backup-Fehlertests weg" check_doc_absent "$DOC2_ID" "Dokument 2 (Backup-Fehlertests)"
check "Guter Backup nach Backup-Fehlertests" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (Backup-Fehlertests)"

log "Fehlertest 4: Parallele Restores (Restore-Sperre)"
run_flow parallel-restores
refresh_state
DOC3_ID="$(state_get doc3.id)"
check "Dokument 3 nach parallelen Restores weg" check_doc_absent "$DOC3_ID" "Dokument 3 (parallele Restores)"
check "Dokument 1 nach parallelen Restores" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (parallele Restores)"
check "Guter Backup nach parallelen Restores" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (parallele Restores)"

log "Fehlertest 5: PostgreSQL-Ausfall und Wiederanlauf"
compose stop db >>"$LOG" 2>&1 || die "PostgreSQL stoppen fehlgeschlagen"
log "DB gestoppt; Warte kurz, dann DB wieder starten"
sleep 5
compose start db >>"$LOG" 2>&1 || die "PostgreSQL starten fehlgeschlagen"
wait_health || die "Nach DB-Neustart kein Healthcheck"
# Der App-Prozess kann nach einem DB-Neustart seinen Pool nicht automatisch
# wieder öffnen; kontrollierter Neustart der App, danach Datenprüfung.
compose restart app >>"$LOG" 2>&1 || die "App-Neustart nach DB-Fehler fehlgeschlagen"
wait_health || die "Nach App-Neustart kein Healthcheck"
run_flow verify-final
check "Dokument 1 nach PostgreSQL-Ausfall/Wiederanlauf" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (PostgreSQL-Ausfall)"
check "Dokument 2 nach PostgreSQL-Ausfall weg" check_doc_absent "$DOC2_ID" "Dokument 2 (PostgreSQL-Ausfall)"
check "Guter Backup nach PostgreSQL-Ausfall" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (PostgreSQL-Ausfall)"

log "Fehlertest 6: App-Containeralabstand und Wiederanlauf"
compose kill app >>"$LOG" 2>&1 || die "App töten fehlgeschlagen"
local_app_running=0
for _ in $(seq 1 60); do
  app_status="$(compose ps -q app | xargs -r docker inspect -f '{{.State.Status}}' 2>/dev/null || true)"
  if [ "$app_status" = "running" ]; then local_app_running=1; break; fi
  sleep 2
done
if [ "$local_app_running" != "1" ]; then
  log "App wurde nicht automatisch neu gestartet; kontrollierter Start"
  compose start app >>"$LOG" 2>&1 || die "App neu starten fehlgeschlagen"
fi
wait_health || die "Nach App-Absturz kein Healthcheck"
run_flow verify-final
check "Dokument 1 nach App-Absturz/Wiederanlauf" check_doc_file "$DOC1_ID" "$DOC1_SHA" "Dokument 1 (App-Absturz)"
check "Dokument 2 nach App-Absturz weg" check_doc_absent "$DOC2_ID" "Dokument 2 (App-Absturz)"
check "Guter Backup nach App-Absturz" check_backup_file "$BACKUP" "$BACKUP_SHA" "Guter Backup (App-Absturz)"

# ---------------------------------------------------------------------------
# Abschluss: Test-Container/Volumes entfernen, Evidenz schreiben
# ---------------------------------------------------------------------------
log "Abschluss: Testcontainer/Volumes entfernen (down -v)"
compose down -v --remove-orphans >>"$LOG" 2>&1 || true
CLEANED=1
rm -f "$PROJECT_FILE"

node - "$EVIDENCE" "$CHECKS_FILE" <<'NODE'
const fs = require('fs');
const [evidencePath, checksPath] = process.argv.slice(2);
const phases = fs.readdirSync('/tmp')
  .filter((file) => file.startsWith('docker-flow-') && file.endsWith('.json'))
  .sort()
  .map((file) => {
    try { return JSON.parse(fs.readFileSync(path.join('/tmp', file), 'utf8')); }
    catch { return { phase: file, ok: false, error: 'Evidenz nicht lesbar' }; }
  });
const checks = fs.existsSync(checksPath)
  ? fs.readFileSync(checksPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
      const [phase, status, label] = line.split('\t');
      return { phase, status, label };
    })
  : [];
const result = process.env.FAILED === '1' ? 'FAILED' : 'BESTANDEN';
const evidence = {
  project: process.env.PROJECT,
  commit: process.env.COMMIT,
  startedAt: process.env.STARTED_AT,
  finishedAt: new Date().toISOString(),
  result,
  phases,
  checks,
  cleanup: 'down -v --remove-orphans',
  note: 'Isolierter Compose-Test mit synthetischen Testdaten; keine Produktionsdaten.'
};
fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
console.log(`[docker-it] Evidenz: ${evidencePath} (${result}, ${phases.length} Phasen, ${checks.length} Checks)`);
NODE

if [ "$FAILED" = "1" ]; then
  log "Abschluss mit FEHLERN (siehe Checks/Log)."
  exit 1
fi
log "Abschluss: alle Haupt- und Fehlerphasen bestanden."
exit 0