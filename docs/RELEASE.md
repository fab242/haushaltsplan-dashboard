# Signierte Releases – Haushaltsplan-Dashboard

Ziel: Der MCP-Update-Planer (Repo `fab242/MCP`) bekommt einen signierten Kandidaten nach
Release Contract v1 (`target = unraid_container`, `artifact.type = oci_image`). Das Image wird
nur über seinen Registry-Digest gebunden. Muster: `fab242/flex-lyrics-aligner` (U5f), angepasst
an ein **privates** GHCR-Paket und an PostgreSQL.

## Grundsätze
- Das alte `release.yml` (Tag- **und** Branch-Auslöser `release-v*`, `latest`, ZIP-Release) ist
  ersetzt. **Ein Tag oder Branch veröffentlicht nichts mehr.** `ci.yml` testet und baut nur lokal.
- Veröffentlicht wird nur `ghcr.io/fab242/haushaltsplan-dashboard:<version>` durch
  `release-candidate.yml`; kein `latest`, kein anderes bewegliches Tag.
- Das GHCR-Paket ist **privat** (Entscheidung 14.11.2026, MCP U7j-0: das Image enthält den privaten
  Anwendungscode, aber keine Daten). Alle Registry-Prüfungen in CI lesen mit dem kurzlebigen
  Job-Token (`packages: read`); `release_tools/registry.py` schickt es nur an `https://ghcr.io/token`.
  Unraid braucht für das Pull einen eigenen Lesezugang (Classic PAT `read:packages`, eigene Freigabe).
- Version: `package.json` `version`; `package-lock.json` muss übereinstimmen. Tag `v<version>`.
- Freigabeschlüssel: gemeinsamer Ed25519-Freigabeschlüssel des Eigentümers für alle Projekte
  (Entscheidung 13.11.2026, MCP U7c). Fingerprint gepinnt in `release_tools/lib.py`
  (`TRUSTED_APPROVER_ED25519_PUBLIC_KEY_SHA256`). Freigaben bleiben repo-gebunden über
  `HAUSHALTSPLAN-DASHBOARD-RELEASE-EXTERNAL-APPROVAL-V1` plus Repo, Workflow, Tag, Commit, Image und
  Digest; eine Freigabe für ein anderes Projekt ist hier ungültig.
- **Öffentlicher Sigstore-Eintrag:** Die Signatur erzeugt einen öffentlichen, unumkehrbaren
  Rekor-Eintrag. Er enthält **Repo-Name, Workflow, Tag, Commit-SHA** und den Hash des Manifests,
  aber keinen Code und keine Daten. Bei einem privaten Repo wird damit dessen Existenz öffentlich
  sichtbar. Darum verlangt `release.yml` die ausdrückliche Eingabe `I_AUTHORIZE_PUBLIC_SIGSTORE_LOG`.
- Basisimage (`node:24-bookworm-slim`) und `apt`-Pakete sind **nicht** gepinnt; die Integrität des
  Ergebnisses kommt über den signierten Digest (Härtung als eigener Auftrag).

## Ablauf (jeder Schritt mit eigener Freigabe)
1. Tag-Ruleset `refs/tags/v*` aktiv (Verfahren T1: nur Deploy-Key darf Tags anlegen, MCP U7b).
2. Leichtgewichtiges Tag `v<VERSION>` auf den freigegebenen Commit von `main`.
3. **`release-candidate.yml`** auf dem Tag starten, Eingabe
   `push_ack = AUTHORIZE_DASHBOARD_CANDIDATE_<voller Tag-Commit-SHA>`. Jobs: `logic` (Tag/Version,
   Tag-Typ per API, `npm test`) → `push` (einziger Job mit `packages: write`, kein Fremdcode auf dem
   Runner; Labels `revision`/`version`, Quelle aus dem Dockerfile; nur `:<version>`) → `e2e`
   (`packages: read`; genau dieser Digest gegen ein Wegwerf-PostgreSQL 16 mit synthetischen
   Zugangsdaten; `/api/health` muss Version, `postgresql` und eine Schema-Version melden) →
   `report` (Version zeigt noch auf den getesteten Digest). Keine Signatur.
4. Freigabe lokal erzeugen und signieren (nie im Chat, nie in CI), z. B. mit dem Freigabe-Helfer auf
   Unraid (MCP U7a):
   ```
   python3 -m release_tools.cli approval-payload --tag v<VERSION> --commit <SHA> \
     --digest sha256:<…> --output approval.json --sign-input approval-to-sign.bin
   openssl pkeyutl -sign -inkey <approver.pem> -rawin -in approval-to-sign.bin -out approval.sig
   ```
   Höchstens 15 Minuten gültig. Payload, Signatur und öffentlicher Schlüssel gehen als base64url
   (ohne `=`) in die Workflow-Eingaben.
5. **`release.yml`** auf dem Tag starten (`image_digest`, `public_log_ack =
   I_AUTHORIZE_PUBLIC_SIGSTORE_LOG`, Freigabe-Felder): `authorize` (ohne OIDC) → `sign` (einziger
   Job mit `id-token: write`, wiederholt alle Prüfungen inkl. Registry) → `verify` (ohne OIDC).
6. GitHub-Release auf dem Tag anlegen, `release-manifest.json` und `release-manifest.sigstore.json`
   aus dem Artefakt `dashboard-release-signed-verified` anhängen, veröffentlichen.
7. MCP-seitig: Bridge-Policy, Planer-Eintrag und Unraid-Ausführer `compose_service`
   (eigene Aufträge in `fab242/MCP`, MCP U7j-3/U7j-4).

## Manifest (erster signierter Release)
`rollback.supported = false` (keine signierte Vorversion), `requires_backup = true`
(PostgreSQL-Dump und `data`/`config`/`secrets` vor jedem Update), `restart_required = true`,
`min_unraid_version = 7.3.0`.

## Datenschutz
Keine Konten, Belege, Umsätze, Zugangsdaten oder Haushaltsdaten in Workflows, Artefakten,
Protokollen oder Releases. Der Ende-zu-Ende-Test nutzt eine leere Wegwerf-Datenbank.

## Tests
`python3 -m unittest discover -s tests_release -t .` (offline; Signaturtests brauchen die Wheels
aus `requirements-release-signing.lock`, siehe `release-checks.yml`) und `npm test`.
