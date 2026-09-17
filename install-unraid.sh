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

if [ ! -f .env ]; then
  cp .env.example .env
  echo ".env wurde aus der Vorlage angelegt."
fi

append_env_default() {
  key="$1"
  value="$2"
  if ! grep -q "^${key}=" .env; then
    printf '\n%s=%s\n' "$key" "$value" >> .env
  fi
}

# Ergänzt bestehende Installationen, deren .env noch aus der SQLite-Version stammt.
append_env_default PGHOST 192.168.0.83
append_env_default PGPORT 5432
append_env_default PGDATABASE haushaltsplan
append_env_default PGUSER haushaltsplan
append_env_default PGSSLMODE disable
append_env_default PGPOOL_MAX 5
append_env_default GMAIL_ENABLED false
append_env_default GMAIL_USER ""
append_env_default GMAIL_APP_PASSWORD ""
append_env_default GMAIL_INVOICE_LABEL Haushaltsplan/Rechnungen
append_env_default GMAIL_PROCESSED_LABEL Haushaltsplan/Verarbeitet
append_env_default GMAIL_POLL_MINUTES 5
append_env_default OLLAMA_ENABLED false
append_env_default OLLAMA_BASE_URL http://192.168.0.83:11434
append_env_default OLLAMA_MODEL gemma4:e4b
append_env_default ENABLE_BANKING_ENABLED false
append_env_default ENABLE_BANKING_APPLICATION_ID ""
append_env_default ENABLE_BANKING_REDIRECT_URL https://unraid.tail145be0.ts.net/api/banking/callback
append_env_default ENABLE_BANKING_COUNTRY DE
append_env_default ENABLE_BANKING_SYNC_MINUTES 360
append_env_default ENABLE_BANKING_COOLDOWN_HOURS 6
append_env_default ENABLE_BANKING_OVERLAP_DAYS 2
append_env_default ENABLE_BANKING_ACCOUNT_REFRESH_HOURS 168
append_env_default ENABLE_BANKING_INITIAL_DATE 2000-01-01

# Frühere PostgreSQL-Pakete verwendeten "prefer". node-postgres versucht damit
# TLS, auch wenn das lokale Unraid-PostgreSQL kein TLS anbietet.
if [ "$(sed -n 's/^PGSSLMODE=//p' .env | tail -n 1)" = "prefer" ]; then
  sed -i 's/^PGSSLMODE=prefer$/PGSSLMODE=disable/' .env
  echo "PGSSLMODE wurde für das lokale PostgreSQL auf disable gesetzt."
fi

PGHOST_VALUE="$(sed -n 's/^PGHOST=//p' .env | tail -n 1)"
PGUSER_VALUE="$(sed -n 's/^PGUSER=//p' .env | tail -n 1)"
mkdir -p secrets
chmod 700 secrets 2>/dev/null || true
migrate_env_secret() {
  key="$1"
  file="$2"
  value="$(sed -n "s/^${key}=//p" .env | tail -n 1)"
  if [ ! -s "secrets/$file" ] && [ -n "$value" ] && [ "$value" != "BITTE_AENDERN" ]; then
    (umask 077; printf '%s' "$value" > "secrets/$file")
    echo "$key wurde nach secrets/$file migriert."
  fi
  [ -e "secrets/$file" ] || (umask 077; : > "secrets/$file")
  chmod 600 "secrets/$file" 2>/dev/null || true
}
migrate_env_secret PGPASSWORD pg_password
migrate_env_secret DASHBOARD_PASSWORD dashboard_password
migrate_env_secret GMAIL_APP_PASSWORD gmail_app_password
migrate_env_secret ENABLE_BANKING_APPLICATION_ID enable_banking_application_id

# Nach erfolgreicher Migration bleiben Geheimnisse ausschließlich in secrets/.
for key in PGPASSWORD DASHBOARD_PASSWORD GMAIL_APP_PASSWORD ENABLE_BANKING_APPLICATION_ID; do
  sed -i "/^\${key}=/d" .env
done

if [ -z "$PGHOST_VALUE" ] || [ -z "$PGUSER_VALUE" ] || [ ! -s secrets/pg_password ]; then
  echo "PostgreSQL ist noch nicht vollständig konfiguriert." >&2
  echo "Bitte trage PGHOST und PGUSER in $SCRIPT_DIR/.env ein und lege das PostgreSQL-Passwort in $SCRIPT_DIR/secrets/pg_password ab." >&2
  exit 1
fi

mkdir -p data
PUID="$(sed -n 's/^PUID=//p' .env | tail -n 1)"
PGID="$(sed -n 's/^PGID=//p' .env | tail -n 1)"
PUID="${PUID:-99}"
PGID="${PGID:-100}"

if command -v chown >/dev/null 2>&1; then
  chown -R "$PUID:$PGID" data 2>/dev/null || true
  chown root:"$PGID" secrets 2>/dev/null || true
  chown root:"$PGID" secrets/* 2>/dev/null || true
fi
chmod 750 secrets 2>/dev/null || true
chmod 640 secrets/* 2>/dev/null || true
if [ -f data/enable-banking-private.pem ]; then
  chmod 600 data/enable-banking-private.pem 2>/dev/null || true
fi

echo "Dashboard wird ohne alten Docker-Build-Cache aktualisiert …"
$COMPOSE build --no-cache
$COMPOSE up -d --force-recreate

WEBUI_LABEL="$(docker inspect -f '{{ index .Config.Labels "net.unraid.docker.webui" }}' haushaltsplan-dashboard 2>/dev/null || true)"
ICON_LABEL="$(docker inspect -f '{{ index .Config.Labels "net.unraid.docker.icon" }}' haushaltsplan-dashboard 2>/dev/null || true)"
if [ "$WEBUI_LABEL" = "http://[IP]:[PORT:7777]/" ]; then
  echo "Unraid-WebUI-Link ist im Container hinterlegt."
else
  echo "Warnung: Das Unraid-WebUI-Label konnte nicht bestätigt werden." >&2
fi
if [ "$ICON_LABEL" = "http://[IP]:[PORT:7777]/dashboard/unraid-icon.png" ]   && docker exec haushaltsplan-dashboard test -s /app/public/dashboard/unraid-icon.png 2>/dev/null; then
  echo "Unraid-Containerlogo ist im Container hinterlegt."
else
  echo "Warnung: Das Unraid-Containerlogo konnte nicht bestätigt werden." >&2
fi

echo ""
echo "Haushaltsplan ist gestartet: http://192.168.0.83:7777"
VERSION="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' package.json | head -n 1)"
echo "Version: ${VERSION:-unbekannt}"
echo "PostgreSQL-Datenbank: $(sed -n 's/^PGDATABASE=//p' .env | tail -n 1) auf $PGHOST_VALUE"
echo "Eine vorhandene SQLite-Datenbank wurde beim ersten Start kopiert und bleibt unter $SCRIPT_DIR/data/household.sqlite als Sicherung erhalten."
