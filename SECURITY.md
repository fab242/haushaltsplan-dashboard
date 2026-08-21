# Sicherheit

## Vertrauliche Dateien

Folgende Dateien dürfen niemals in Git, GitHub-Issues oder Releases gelangen:

- `.env`
- Enable-Banking-Schlüssel und Zertifikate (`*.pem`, `*.key`, `*.crt`)
- PostgreSQL- oder SQLite-Daten
- Gmail-App-Passwörter
- Datenbank- und JSON-Backups

Die `.gitignore` schließt diese Dateien standardmäßig aus. Vor jedem Push sollte
zusätzlich `git status` kontrolliert werden.

## Sicherheitsmeldungen

Da das Repository zunächst privat betrieben wird, bitte Sicherheitsprobleme
direkt über GitHubs private Kommunikation melden und keine Zugangsdaten in ein
Issue schreiben.

