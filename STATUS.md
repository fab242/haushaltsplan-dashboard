# Projektstatus – Haushaltsplan-Dashboard

**Stand: 2026-11-14**

## Bestätigt (GitHub, `main`)
- Das Projekt-Repository ist `fab242/haushaltsplan-dashboard`.
- **Release-Linie zusammengeführt:** PR #84 (Merge-Commit `edeeb93`) hat den Tag `v1.4.20` in `main` gemergt. `package.json` steht auf 1.4.20; die Abhängigkeiten entsprechen dem laufenden Stand (`imapflow` 1.0.195, `mailparser` 3.9.3, `pg` 8.23.0). Die Actions-Updates in `ci.yml`/`release.yml` und die KI-Dokumente blieben erhalten. Tests: 91/91 lokal, CI auf `main` grün.
- `CHANGELOG.md` ist mit dem Tag-Stand auf 1.4.20 aktuell.
- Die Produktion (Unraid, Docker Compose, lokal gebautes Image, PostgreSQL) lief bei der letzten Prüfung am 2026-11-14 auf Version 1.4.20, Schema 12. An der Produktion wurde bei der Zusammenführung nichts verändert.

## Noch offen
- Dependabot-Bumps (u. a. `imapflow` 2.x, `mailparser`, `pg`) einzeln mit Tests prüfen; `imapflow` 2.x betrifft den Rechnungsimport und braucht gesonderte Beobachtung.
- Zielart der Bereitstellung festlegen (GHCR-Image mit festem Digest statt lokalem Build).
- `release.yml` ist ein unsigniertes Altverfahren (Trigger auch bei Branches `release-v*`); Umstellung auf das signierte Release-Muster ist noch nicht geplant freigegeben.
- Eine Wiederherstellungsprobe der Datensicherung steht aus.
- Schreibfähigkeit von ChatGPT/Codex für dieses Repository testen.

## Arbeitsweise
Nur bestätigte Änderungen und überprüfte Commits/PRs als erledigt markieren. Diese Datei ist keine automatisch erzeugte Live-Statusanzeige. Keine Konten, Belege, Umsätze, Zugangsdaten oder sonstigen privaten Haushaltsdaten in GitHub ablegen.
