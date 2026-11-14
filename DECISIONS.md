# Projektentscheidungen – haushaltsplan-dashboard

| Datum | Entscheidung | Begründung |
| --- | --- | --- |
| 2026-10-24 | Projektspezifische Fakten und Arbeitsstände werden im eigenen Repository dokumentiert | Keine konkurrierenden Kopien im zentralen KI-Verwaltungs-Repository |
| 2026-10-24 | Codeänderungen werden per Branch/Pull Request vorgeschlagen | Nachvollziehbare Prüfung vor Merge nach `main` |
| 2026-11-14 | `main` wurde mit dem Tag `v1.4.20` zusammengeführt; Abhängigkeiten zunächst auf dem laufenden Produktionsstand | Die Produktion läuft auf der Release-Linie (Schema 12); Major-Updates wie `imapflow` 2.x werden getrennt geprüft |
| 2026-11-14 | Bereitstellung künftig als signiertes GHCR-Image per Digest; Paket bleibt privat; Releases nur manuell zweistufig mit externer Freigabe | Reproduzierbare, gebundene Updates über Bridge/Planer/Ausführer; privater Code bleibt privat; der öffentliche Sigstore-Eintrag (Repo-Name, Tag, Commit) wird bewusst in Kauf genommen |

Weitere Entscheidungen nur mit belastbarem Kontext, Datum und Begründung ergänzen.
