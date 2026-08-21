# Mitwirken

## Arbeitsweise

1. Für jede Änderung einen eigenen Branch von `main` erstellen.
2. Die Änderung implementieren und mit `npm test` prüfen.
3. Einen Pull Request gegen `main` öffnen.
4. Erst nach erfolgreichem CI-Lauf zusammenführen.

Beispiele für Branchnamen:

- `feature/budget-export`
- `fix/n26-income-match`
- `docs/unraid-installation`

## Versionierung

- Patch (`1.0.1`): Fehlerkorrektur ohne neue Schnittstellen.
- Minor (`1.1.0`): rückwärtskompatible neue Funktion.
- Major (`2.0.0`): nicht rückwärtskompatible Änderung.

Die PostgreSQL-Schema-Version wird unabhängig von der App-Version fortgeführt.

## Commit-Nachrichten

Kurz, eindeutig und im Imperativ, zum Beispiel:

- `Fix N26 salary reconciliation`
- `Add cash income type`
- `Document Unraid restore procedure`

