# Direkter Lesezugriff für ChatGPT

Der MCP-Zugang liest nur Budgetdaten und N26-Umsätze. Er kann keine SQL-Abfragen
entgegennehmen und keine Daten ändern. PostgreSQL bleibt privat; der OpenAI Secure
MCP Tunnel baut nur eine ausgehende HTTPS-Verbindung auf.

## 1. Eigenes, lesendes PostgreSQL-Konto erstellen

Auf Unraid die PostgreSQL-Shell des vorhandenen Containers öffnen:

```bash
docker exec -it DEIN_POSTGRES_CONTAINER sh -lc 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Zuerst den Datenbanknamen ausgeben:

```sql
SELECT current_database();
```

Dann ein langes, neues Passwort einsetzen und `DEINE_DATENBANK` durch den eben
angezeigten Namen ersetzen:

```sql
CREATE ROLE haushaltsplan_mcp LOGIN PASSWORD 'HIER_EIN_NEUES_LANGES_PASSWORT';
GRANT CONNECT ON DATABASE DEINE_DATENBANK TO haushaltsplan_mcp;
GRANT USAGE ON SCHEMA public TO haushaltsplan_mcp;
GRANT SELECT ON TABLE
  haushaltsplan_state,
  haushaltsplan_banking_account,
  haushaltsplan_banking_transaction
TO haushaltsplan_mcp;
```

## 2. Zugang nur lokal hinterlegen

In der lokalen `.env` des Dashboards diese Werte ergänzen. Sie werden nicht
ins Repository eingecheckt:

```dotenv
MCP_PGHOST=DEIN_POSTGRES_HOST
MCP_PGPORT=5432
MCP_PGDATABASE=DEINE_DATENBANK
MCP_PGUSER=haushaltsplan_mcp
MCP_PGPASSWORD=DEIN_NEUES_PASSWORT
MCP_PGSSLMODE=disable
```

Danach das normale Update-Skript starten. Es startet zusätzlich den privaten
Container `haushaltsplan-mcp`.

## 3. Secure MCP Tunnel

In den OpenAI Tunnel-Einstellungen einen Tunnel anlegen und den `tunnel_id`
sowie einen Runtime-API-Key erzeugen. Dann auf Unraid den dort bereitgestellten
`tunnel-client` installieren und mit diesem lokalen MCP-Befehl konfigurieren:

```bash
docker exec -i haushaltsplan-mcp node /app/mcp-server.mjs
```

Der `tunnel-client` muss dauerhaft laufen. Vor dem Verbinden prüfen:

```bash
tunnel-client doctor --profile haushaltsplan --explain
```

In ChatGPT unter **Plugins → + → Connection → Tunnel** diesen Tunnel auswählen.

## Verfügbare Werkzeuge

- `budgetplan_erklaeren`: Einnahmen, Ausgaben und die genaue Planrechnung eines Monats
- `n26_umsätze_lesen`: gespeicherte N26-Umsätze eines Monats, maximal 100
- `n26_salden_lesen`: zuletzt synchronisierte N26-Kontosalden

Es gibt absichtlich kein Werkzeug für beliebiges SQL und keine Schreiboperation.
