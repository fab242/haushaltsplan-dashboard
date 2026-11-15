# Nächste Schritte – haushaltsplan-dashboard

- [x] Onboarding der KI-Projektdokumentation gemergt.
- [x] Release-Linie `v1.4.20` in `main` zusammengeführt (PR #84).
- [x] Eine Änderung von Claude/Claude Code über Branch/PR verifiziert (PR #84).
- [x] Dependabot-Bumps `mailparser` (#83) und `imapflow` 2.x (#82) gemergt.
- [ ] Gmail-Rechnungsimport nach dem ersten neuen Image prüfen (Verbindungstest und ein Abruf).
- [ ] Zielart der Bereitstellung festlegen: GHCR-Image mit festem Digest statt lokalem Build.
- [x] Signierten Release-Ablauf gemergt (PR #86), Tag-Ruleset (T1) und `main`-Schutz eingerichtet, Dependabot-PR #77 geschlossen.
- [x] Versionsentscheidung: erster signierter Release 1.4.21 (`CHANGELOG.md`).
- [x] Tag `v1.4.21`, Kandidatenlauf, externe Freigabe, Signatur und GitHub-Release; Produktion läuft darauf.
- [ ] Tag `v1.4.22` per Deploy-Key, Kandidatenlauf, externe Freigabe, Signatur, GitHub-Release (Wartungsrelease für den Ausführer-Pilot).
- [ ] Pull-Zugang auf Unraid (PAT `read:packages`) und einmaliger Umbau `docker-compose.yml` auf `image@sha256:…`.
- [x] Datensicherung und Wiederherstellungsprobe (2026-11-14).
- [ ] Reale fachliche Ziele und Rahmenbedingungen in `PROJECT.md` ergänzen.
- [ ] Eine kleine Änderung von ChatGPT/Codex über Branch/PR verifizieren.
