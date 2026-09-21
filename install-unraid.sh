#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker wurde nicht gefunden. Bitte Docker in Unraid aktivieren." >&2
  exit 1
fi
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  echo "Docker Compose wurde nicht gefunden." >&2
  exit 1
fi

if docker ps -a --format '{{.Names}}' | grep -qx 'haushaltsplan-mcp'; then
  echo "Veralteter MCP-Container wird entfernt …"
  docker rm -f haushaltsplan-mcp >/dev/null
fi

rm -f \
  "$SCRIPT_DIR/mcp-server.mjs" \
  "$SCRIPT_DIR/home-assistant-events.mjs" \
  "$SCRIPT_DIR/home-assistant-summary.mjs"

mkdir -p config data secrets
chmod 700 secrets 2>/dev/null || true

read_legacy() {
  key="$1"
  default="$2"
  if [ -f .env ]; then
    value="$(sed -n "s/^$key=//p" .env | tail -n 1)"
    if [ -n "$value" ]; then
      printf '%s' "$value"
      return
    fi
  fi
  printf '%s' "$default"
}
json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}
write_setting() {
  key="$1"
  value="$(json_escape "$2")"
  printf '  "%s": "%s"' "$key" "$value"
}

if [ ! -f config/settings.json ]; then
  {
    echo "{"
    write_setting PUID "$(read_legacy PUID 99)"; echo ","
    write_setting PGID "$(read_legacy PGID 100)"; echo ","
    write_setting TZ "$(read_legacy TZ Europe/Berlin)"; echo ","
    write_setting PGHOST "$(read_legacy PGHOST host.docker.internal)"; echo ","
    write_setting PGPORT "$(read_legacy PGPORT 5432)"; echo ","
    write_setting PGDATABASE "$(read_legacy PGDATABASE haushaltsplan)"; echo ","
    write_setting PGUSER "$(read_legacy PGUSER haushaltsplan)"; echo ","
    write_setting PGSSLMODE "$(read_legacy PGSSLMODE disable)"; echo ","
    write_setting PGPOOL_MAX "$(read_legacy PGPOOL_MAX 5)"; echo ","
    write_setting DASHBOARD_USER "$(read_legacy DASHBOARD_USER admin)"; echo ","
    write_setting GMAIL_ENABLED "$(read_legacy GMAIL_ENABLED false)"; echo ","
    write_setting GMAIL_USER "$(read_legacy GMAIL_USER '')"; echo ","
    write_setting GMAIL_INVOICE_LABEL "$(read_legacy GMAIL_INVOICE_LABEL Haushaltsplan/Rechnungen)"; echo ","
    write_setting GMAIL_PROCESSED_LABEL "$(read_legacy GMAIL_PROCESSED_LABEL Haushaltsplan/Verarbeitet)"; echo ","
    write_setting GMAIL_POLL_MINUTES "$(read_legacy GMAIL_POLL_MINUTES 5)"; echo ","
    write_setting AI_PROVIDER "$(read_legacy AI_PROVIDER auto)"; echo ","
    write_setting AI_AUTOMATION_MINUTES "$(read_legacy AI_AUTOMATION_MINUTES 15)"; echo ","
    write_setting OLLAMA_ENABLED "$(read_legacy OLLAMA_ENABLED true)"; echo ","
    write_setting OLLAMA_BASE_URL "$(read_legacy OLLAMA_BASE_URL http://host.docker.internal:11434)"; echo ","
    write_setting OLLAMA_MODEL "$(read_legacy OLLAMA_MODEL gemma4:e4b)"; echo ","
    write_setting OPENAI_ENABLED "$(read_legacy OPENAI_ENABLED false)"; echo ","
    write_setting OPENAI_BASE_URL "$(read_legacy OPENAI_BASE_URL https://api.openai.com/v1)"; echo ","
    write_setting OPENAI_MODEL "$(read_legacy OPENAI_MODEL gpt-5-mini)"; echo ","
    write_setting ENABLE_BANKING_ENABLED "$(read_legacy ENABLE_BANKING_ENABLED false)"; echo ","
    write_setting ENABLE_BANKING_REDIRECT_URL "$(read_legacy ENABLE_BANKING_REDIRECT_URL '')"; echo ","
    write_setting ENABLE_BANKING_COUNTRY "$(read_legacy ENABLE_BANKING_COUNTRY DE)"; echo ","
    write_setting ENABLE_BANKING_SYNC_MINUTES "$(read_legacy ENABLE_BANKING_SYNC_MINUTES 360)"; echo ","
    write_setting ENABLE_BANKING_COOLDOWN_HOURS "$(read_legacy ENABLE_BANKING_COOLDOWN_HOURS 6)"; echo ","
    write_setting ENABLE_BANKING_OVERLAP_DAYS "$(read_legacy ENABLE_BANKING_OVERLAP_DAYS 2)"; echo ","
    write_setting ENABLE_BANKING_ACCOUNT_REFRESH_HOURS "$(read_legacy ENABLE_BANKING_ACCOUNT_REFRESH_HOURS 168)"; echo ","
    write_setting ENABLE_BANKING_INITIAL_DATE "$(read_legacy ENABLE_BANKING_INITIAL_DATE 2000-01-01)"; echo
    echo "}"
  } > config/settings.json
  chmod 640 config/settings.json 2>/dev/null || true
  echo "Nicht geheime Einstellungen wurden nach config/settings.json migriert."
fi

migrate_legacy_secret() {
  key="$1"
  file="$2"
  value="$(read_legacy "$key" '')"
  if [ ! -s "secrets/$file" ] && [ -n "$value" ] && [ "$value" != "BITTE_AENDERN" ]; then
    (umask 077; printf '%s' "$value" > "secrets/$file")
    echo "$key wurde nach secrets/$file migriert."
  fi
  [ -e "secrets/$file" ] || (umask 077; : > "secrets/$file")
}
migrate_legacy_secret PGPASSWORD pg_password
migrate_legacy_secret DASHBOARD_PASSWORD dashboard_password
migrate_legacy_secret GMAIL_APP_PASSWORD gmail_app_password
migrate_legacy_secret ENABLE_BANKING_APPLICATION_ID enable_banking_application_id
migrate_legacy_secret OPENAI_API_KEY openai_api_key

if [ ! -s secrets/pg_password ]; then
  echo "PostgreSQL-Passwort fehlt: $SCRIPT_DIR/secrets/pg_password" >&2
  exit 1
fi

if command -v chown >/dev/null 2>&1; then
  chown -R 99:100 data 2>/dev/null || true
  chown root:100 secrets secrets/* config config/settings.json 2>/dev/null || true
fi
chmod 770 secrets 2>/dev/null || true
chmod 770 config 2>/dev/null || true
chmod 660 secrets/* 2>/dev/null || true
chmod 660 config/settings.json 2>/dev/null || true
[ ! -f data/enable-banking-private.pem ] || chmod 600 data/enable-banking-private.pem 2>/dev/null || true

echo "Dashboard wird ohne alten Docker-Build-Cache aktualisiert …"
$COMPOSE build --no-cache
$COMPOSE up -d --force-recreate --remove-orphans

sleep 3
if ! docker inspect -f '{{.State.Running}}' haushaltsplan-dashboard 2>/dev/null | grep -qx true; then
  echo "Der neue Container läuft nicht. .env bleibt unverändert erhalten." >&2
  docker logs --tail 120 haushaltsplan-dashboard 2>&1 || true
  exit 1
fi

if [ -f .env ]; then
  rm -f .env
  echo ".env wurde nach erfolgreichem Containerstart entfernt."
fi

echo ""
echo "Haushaltsplan ist gestartet: http://DEINE-UNRAID-IP:7777"
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' package.json | head -n 1)"
echo "Version: $VERSION"
echo "Konfiguration: $SCRIPT_DIR/config/settings.json"
echo "Geheimnisse: $SCRIPT_DIR/secrets/"
echo "Eine vorhandene SQLite-Datenbank bleibt unter $SCRIPT_DIR/data/household.sqlite als Sicherung erhalten."
