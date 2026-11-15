# Projektstatus – Haushaltsplan-Dashboard

**Stand: 2026-11-14**

## Bestätigt (GitHub, `main`)
- Das Projekt-Repository ist `fab242/haushaltsplan-dashboard`.
- **Release-Linie zusammengeführt:** PR #84 (Merge-Commit `edeeb93`) hat den Tag `v1.4.20` in `main` gemergt. `package.json` steht auf 1.4.20; die Abhängigkeiten entsprechen dem laufenden Stand (`imapflow` 1.0.195, `mailparser` 3.9.3, `pg` 8.23.0). Die Actions-Updates in `ci.yml`/`release.yml` und die KI-Dokumente blieben erhalten. Tests: 91/91 lokal, CI auf `main` grün.
- `CHANGELOG.md` ist mit dem Tag-Stand auf 1.4.20 aktuell.
- Datensicherung der Produktion vom 2026-11-14 liegt nur auf Unraid; Wiederherstellungsprobe in eine Wegwerf-Datenbank bestanden.
- Die Produktion (Unraid, Docker Compose, lokal gebautes Image, PostgreSQL) lief bei der letzten Prüfung am 2026-11-14 auf Version 1.4.20, Schema 12. An der Produktion wurde bei der Zusammenführung nichts verändert.

## Noch offen
- `mailparser` 3.14.3 (PR #83) und `imapflow` 2.11.0 (PR #82) sind auf `main`, CI grün; in der Produktion erst mit dem nächsten Image. Der Gmail-Rechnungsimport ist nicht durch Tests abgedeckt und muss nach dem ersten neuen Image geprüft werden.
- Zielart der Bereitstellung festlegen (GHCR-Image mit festem Digest statt lokalem Build).
- Signierter Release-Ablauf (Kandidat, externe Ed25519-Freigabe, Sigstore) ist auf `main` (PR #86). Tag-Verfahren T1 eingerichtet: Deploy-Key nur auf Unraid, Ruleset `release-tags` (`v*`, Ausnahme nur Deploy-Key), Ruleset `main-protection` (PR-Pflicht, Pflicht-Check `test`).
- Version 1.4.21 ist der erste signierte Release und läuft seit dem 15.11.2026 produktiv (Compose-Datei mit festgenageltem Image-Digest). Version 1.4.22 ist als reiner Wartungsrelease für den Live-Test des Unraid-Ausführers vorbereitet; Tag, Kandidat und Signatur stehen noch aus.
- Schreibfähigkeit von ChatGPT/Codex für dieses Repository testen.

## Arbeitsweise
Nur bestätigte Änderungen und überprüfte Commits/PRs als erledigt markieren. Diese Datei ist keine automatisch erzeugte Live-Statusanzeige. Keine Konten, Belege, Umsätze, Zugangsdaten oder sonstigen privaten Haushaltsdaten in GitHub ablegen.
