# Changelog

Alle wichtigen Änderungen dieses Projekts werden in dieser Datei dokumentiert.
Das Projekt verwendet [Semantic Versioning](https://semver.org/lang/de/).

## [Unreleased]

## [1.4.22] - 2026-11-15

### Geändert

- Wartungsrelease ohne Funktions-, Schema- oder Abhängigkeitsänderung. Er dient dem Live-Test des Unraid-Ausführers für Compose-Dienste (Installation, Rückweg, erneute Installation) mit einem zweiten signierten Release. Das Datenbankschema bleibt unverändert, damit der Rückweg automatisch möglich ist.

## [1.4.21] - 2026-11-14

### Geändert

- Erster signierter Release: Releases entstehen nur noch manuell in zwei Stufen (Kandidat mit Tests gegen eine leere Wegwerf-Datenbank, danach externe Freigabe und Sigstore-Signatur). Ein Tag oder Branch veröffentlicht nichts mehr, es gibt kein `latest` mehr. Ablauf in `docs/RELEASE.md`.
- Das Docker-Image wird als privates GHCR-Paket per Digest bereitgestellt.
- Abhängigkeiten aktualisiert: `imapflow` 2.11.0 (Hauptversion, Gmail-Rechnungsimport) und `mailparser` 3.14.3.

## [1.4.20] - 2026-10-01

### Hinzugefügt

- Die aktuell gefilterten Bankumsätze können direkt als echte Excel-Datei (`.xlsx`) heruntergeladen werden.
- Der Export übernimmt ausschließlich sichtbare Filterergebnisse und enthält Datum, Buchungsart, Konto, Bank, Gegenpartei, Verwendungszweck und Betrag.
- Datums- und Betragswerte werden in Excel typisiert, formatiert und bleiben sortier- sowie berechenbar.

## [1.4.19] - 2026-10-01

### Hinzugefügt

- „Neueste Umsätze“ bietet eine kombinierbare Freitextsuche über Gegenpartei, Verwendungszweck, Konto, Datum und Betrag.
- Umsätze lassen sich nach Geldeingängen, Geldausgängen oder allen Buchungen filtern.
- Der Zeitraum kann frei über Von- und Bis-Datum gewählt und mit einem Klick zurückgesetzt werden.

## [1.4.18] - 2026-10-01

### Behoben

- Ein eindeutiger Gehaltseingang zum Monatsende wird auch bei einem höheren, vom Plan abweichenden Betrag anhand der tatsächlichen N26-Buchung übernommen.
- Ein bereits als einmalige Einnahme importierter Gehaltseingang wird automatisch dem regelmäßigen Gehalt des Folgemonats zugeordnet und nicht zusätzlich als erwartete Einnahme berechnet.
- Kleine oder unplausible Gutschriften werden durch die neue Gehaltserkennung nicht als Gehalt eingestuft.

## [1.4.17] - 2026-09-23

### Geändert

- Die N26-Monatsendprognose berücksichtigt ausschließlich Einnahmen und noch offene Ausgaben des ausgewählten Budgetmonats.
- Ein dem Folgemonat zugeordnetes kommendes Gehalt wird im aktuellen Monat weder als Einnahme noch als erwarteter Kontoeingang berücksichtigt.
- Bereits gebuchte Kosten bleiben ausschließlich im aktuellen N26-Stand enthalten; abgezogen werden nur noch offene Fixkosten, Kreditraten und weitere Ausgaben des Monats.

## [1.4.16] - 2026-09-23

### Behoben

- Ein bevorstehendes Monatsendgehalt erhöht nur den erwarteten N26-Kontostand und nicht mehr die Einnahmensumme des ausgewählten Budgetmonats.
- Die Prognose weist den bevorstehenden Gehaltseingang separat aus und erklärt, dass er als Einnahme zum Folgemonat gehört.

## [1.4.15] - 2026-09-23

### Behoben

- Die N26-Monatsendprognose berücksichtigt ein noch im laufenden Monat erwartetes Gehalt, das laut Stammdaten dem Folgemonat zur Verfügung steht.
- Bereits gebuchte Einmaleinnahmen reduzieren ein noch erwartetes Monatsendgehalt nicht mehr.
- „Einnahmen prognostiziert“ basiert nun auf bereits erfassten Einnahmen plus tatsächlich noch erwarteten Zahlungseingängen.

## [1.4.14] - 2026-09-23

### Behoben

- Regelmäßige Einnahmen und N26-Gutschriften priorisieren nun konsequent den in der Bankkonto-Konfiguration enthaltenen eigenen Namen „Hauptkonto“. Alte Plankontowerte und fehlerhafte Space-Zuordnungen werden ignoriert.

## [1.4.13] - 2026-09-22

### Behoben

- Regelmäßige Einnahmen behalten das in den Stammdaten hinterlegte Konto; eine fehlerhafte N26-Space-Zuordnung überschreibt es nicht mehr.
- Einmalige externe N26-Gutschriften verwenden das unter „Bankkonten“ konfigurierte Hauptkonto statt eines fälschlich gelieferten Spaces.

## [1.4.12] - 2026-09-22

### Behoben

- Noch offene regelmäßige Einnahmen zeigen wieder das in den Stammdaten geplante Konto. Der eigene Bankkontoname wird erst nach einem tatsächlich zugeordneten Zahlungseingang verwendet.

## [1.4.11] - 2026-09-22

### Geändert

- Die Kontospalte der Einnahmen verwendet den unter „Bankkonten“ gepflegten eigenen Kontonamen und aktualisiert ihn nach einer Umbenennung unmittelbar.

## [1.4.10] - 2026-09-22

### Geändert

- Automatisch übernommene N26-Einnahmen zeigen ihren Betrag schreibgeschützt; nur manuell hinzugefügte Einnahmen und Bargeldeinnahmen bleiben editierbar.

## [1.4.9] - 2026-09-22

### Hinzugefügt

- Manuelle Kategorieänderungen an N26-Ausgaben werden als dauerhafte Händlerregel gelernt und bei künftigen Buchungen vorrangig wiederverwendet.

### Geändert

- Das Konto in der Einnahmenkachel ist schreibgeschützt und zeigt bei Bankbuchungen das tatsächliche Empfängerkonto.
- Das Buchungsdatum in „Weitere Ausgaben“ ist schreibgeschützt.

## [1.4.8] - 2026-09-22

### Behoben

- Eindeutige N26-Buchungstexte werden vor älteren unklaren KI-Fällen verarbeitet; ein Rückstau kann aktuelle Kategorisierungen nicht mehr blockieren.
- Die festen Buchungstextregeln erkennen zusätzlich Tankstellen, Spieleplattformen, Tierbedarf und Friseure und ordnen sie ausschließlich passenden vorhandenen Stammdatenkategorien zu.
- Die erste automatische Klassifizierung beginnt bereits drei Sekunden nach dem Serverstart.

### Geändert

- Die Monatskacheln verwenden „Betrag“ statt „Ist“ und zeigen an bearbeitbaren Geldfeldern dauerhaft das Eurozeichen.
- Buchungsbeschreibungen in „Einnahmen“ und „Weitere Ausgaben“ sind schreibgeschützt.
- Die Spalte „Eingang“ wurde aus der Kachel „Einnahmen“ entfernt.

## [1.4.7] - 2026-09-22

### Behoben

- KI-Kategorisierungen und automatische Fixkosten-/Kreditzuteilungen werden innerhalb von 15 Sekunden in eine bereits geöffnete Monatsansicht übernommen.
- Versionsgeprüftes Speichern verhindert, dass ein veralteter Browserstand zwischenzeitliche KI-Änderungen wieder mit „Sonstiges“ überschreibt.
- Manuell über „Quittung“ oder „+ Ausgabe“ erfasste Ausgaben werden weder kategorisiert noch als Fixkosten oder Kreditraten verschoben.

### Entfernt

- Die destruktive Funktion „Durch N26 ersetzen“ wurde vollständig aus Oberfläche, API und Datenbankschicht entfernt. N26-Umsätze werden ausschließlich über den automatischen Hintergrundabgleich ergänzt.

## [1.4.6] - 2026-09-21

### Geändert

- Die manuelle Kachel „Noch nicht zugeordnete N26-Buchungen“ einschließlich Einzel- und Sammelzuordnung wurde vollständig entfernt.
- Der bisherige Button zum Anzeigen beziehungsweise Anpassen offener N26-Buchungen wurde entfernt.
- Neue N26-Buchungen werden ausschließlich automatisch verarbeitet: Stammdatenabgleich, Fixkosten-/Krediterkennung und anschließende Kategorisierung durch ChatGPT oder Ollama.
- Der Prognosebereich zeigt nur noch den automatischen Status der N26-KI-Zuordnung und bietet keine manuelle Nachbearbeitung mehr an.
- Alte manuell gelernte N26-Händlerregeln werden aus den gespeicherten Einstellungen entfernt.

## [1.4.5] - 2026-09-21

### Geändert

- Die Monatskacheln „Einnahmen“ und „Weitere Ausgaben“ zeigen keine Plan-Spalte mehr und führen diese Einträge ausschließlich als Ist-Werte.
- Die doppelte Plan-/Ist-Gesamtdarstellung wurde in beiden Kacheln durch jeweils einen eindeutigen Ist-Gesamtwert ersetzt.
- „Zum Plan addieren“ und „Plan als Ist übernehmen“ wurden für diese Buchungen entfernt.
- Vorhandene Werte aus den bisherigen Planfeldern werden verlustfrei in Ist-Werte migriert und die veralteten Felder anschließend bereinigt.

## [1.4.4] - 2026-09-21

### Geändert

- Das Unraid-Update entfernt zusätzlich eventuell noch vorhandene MCP- und Home-Assistant-Dateien aus älteren, per ZIP überschriebenen Installationen.

## [1.4.3] - 2026-09-21

### Entfernt

- Der frühere MCP-Dienst einschließlich Serverdatei und Altcontainer wurde vollständig entfernt.
- Die Home-Assistant-Anbindung einschließlich Ereignisstream, Zusammenfassung, Einbettungsfreigabe und Admin-Einstellung wurde vollständig entfernt.

### Geändert

- Das Unraid-Installationsskript entfernt den veralteten Container `haushaltsplan-mcp` gezielt und bereinigt weitere Compose-Waisen mit `--remove-orphans`.

## [1.4.2] - 2026-09-21

### Hinzugefügt

- Monatliche Kreditraten besitzen in den Stammdaten eine optionale SEPA-Mandatsreferenz.
- Von N26/Enable Banking gelieferte Mandatsreferenzen werden gespeichert und bei der Kreditzuordnung mit höchster Priorität verwendet.

### Behoben

- Die N26-Monatsendprognose reduziert den statistisch erwarteten Rest weiterer Ausgaben nun zeitanteilig anhand der verbleibenden Kalendertage.
- Bereits gebuchte Ausgaben, offene konkrete Planposten sowie offene Fixkosten und Kreditraten bleiben vollständig berücksichtigt.
- Variable Kreditraten können anhand der Mandatsreferenz auch bei einem vom Planbetrag abweichenden Abbuchungsbetrag eindeutig zugeordnet werden.

## [1.4.1] - 2026-09-21

### Behoben

- Eindeutige N26-Buchungstexte werden vor dem KI-Fallback verbindlich anhand vorhandener Stammdatenkategorien eingeordnet, unter anderem Parkhäuser als „Auto/Parken“, Drogerien und Supermärkte als „Einkauf“ sowie OpenAI/ChatGPT als „IT“.
- Bereits falsch kategorisierte Buchungen werden von den Buchungstextregeln erneut geprüft und korrigiert.
- Bereits als „Familie“, „Bank“ oder anderweitig kategorisierte Fixkosten-Duplikate werden erneut mit allen fälligen Stammdaten-Fixkosten abgeglichen und aus „Weitere Ausgaben“ entfernt.
- Der Fixkostenabgleich läuft vor der Kategoriezuordnung und ist nicht mehr von einem erreichbaren KI-Anbieter abhängig.

## [1.4.0] - 2026-09-21

### Behoben

- Bereits bezahlte Fixkosten entfernen ihre zusätzlich importierten N26-Duplikate zuverlässig aus „Weitere Ausgaben“.
- Gültige KI-Kategorien aus den Stammdaten werden auch bei geringer Modellkonfidenz gespeichert, statt unbemerkt verworfen zu werden.
- Unvollständige oder ungültige Klassifizierungen lösen den nächsten konfigurierten KI-Anbieter aus.

### Geändert

- Der originale N26-Buchungstext wird als eigenes Feld an die KI übergeben und hat bei der Kategorieentscheidung Vorrang vor Empfänger und Kurzbezeichnung.
- Alle nicht als Fixkosten oder Kreditraten erkannten Buchungen müssen einer in den Stammdaten hinterlegten Kategorie ungleich „Sonstiges“ zugeordnet werden.

## [1.3.99] - 2026-09-21

### Behoben

- Datierte Positionen aus „Weitere Ausgaben“ werden vollständig in „Ausgaben geplant“ und die geplante Monatsveränderung eingerechnet.
- Alte Ausschlusskennzeichen bereits importierter N26-Ausgaben werden bei der Monatsberechnung automatisch aufgehoben.
- Neue N26-Ausgaben werden nicht mehr fälschlich als reine Istwerte aus dem Budgetplan ausgeschlossen.

## [1.3.98] - 2026-09-21

### Behoben

- Laufende Fixkosten werden bei eindeutigem Betrag auch dann anhand der Stammdaten erkannt, wenn Empfänger und Buchungstext abweichen, und aus „Weitere Ausgaben“ entfernt.
- Unvollständige oder ungültige KI-Kategorisierungen lösen automatisch den nächsten konfigurierten KI-Anbieter aus; jede übermittelte Ausgabe muss eine gültige Zuordnung erhalten.
- Kategorien aus den Stammdaten werden ohne Beachtung der Groß-/Kleinschreibung übernommen.
- „Schließen“ blendet die KI-Analyse für den gewählten Monat tatsächlich aus.

### Geändert

- Die KI-Analyse liefert ein strukturiertes Kurzfazit, einzelne Auffälligkeiten mit Buchungsbezug sowie nächste Schritte.
- Kurzfazit und Auffälligkeiten können getrennt bearbeitet, ergänzt, entfernt und als offen, erledigt oder ignoriert markiert werden.

## [1.3.97] - 2026-09-20

### Behoben

- Bezahlte Positionen unter „Weitere Ausgaben“ werden auch ohne vollständige N26-Metadaten automatisch verarbeitet.
- Der Stammdatenabgleich erkennt Fixkosten und Kreditraten vor dem KI-Lauf und verschiebt eindeutige Treffer als bezahlt in den richtigen Bereich.
- Mehrere Fixkosten mit gleichem Empfänger werden zusätzlich anhand ihres Betrags eindeutig unterschieden.
- Alle verbleibenden Positionen der Kategorie „Sonstiges“ werden der KI erneut zur Kategorisierung anhand der Stammdatenkategorien vorgelegt; ein alter interner Quellenstatus blockiert die Prüfung nicht mehr.
- JSON-Antworten von ChatGPT und Ollama werden auch mit zusätzlichem Antworttext robust ausgewertet.

## [1.3.96] - 2026-09-20

### Hinzugefügt

- ChatGPT/OpenAI steht neben Ollama als zweiter KI-Anbieter für Monatsanalysen und die automatische Zuordnung von Ausgaben, Fixkosten und Kreditraten bereit.
- Im Modus „Automatisch“ wird ChatGPT bevorzugt und bei Nichterreichbarkeit auf Ollama zurückgefallen.
- Der OpenAI-API-Schlüssel kann maskiert im Adminpanel hinterlegt und die Verbindung dort gezielt getestet werden.
- Sämtliche nicht geheimen System-, PostgreSQL-, Gmail-, Banking- und Automatik-Einstellungen sind im Adminpanel editierbar.

### Sicherheit

- Der OpenAI-API-Schlüssel liegt ausschließlich in einer separaten Secret-Datei und wird weder an den Browser noch in Backups übertragen.
- ChatGPT-Anfragen verwenden ausschließlich die offizielle HTTPS-API und deaktivieren die serverseitige Speicherung der Antworten.

## [1.3.95] - 2026-09-20

### Behoben

- „Weitere Ausgaben“ zeigt Plan- und Ist-Gesamtsumme wieder in den korrekten Tabellenspalten.
- Bereits importierte Fixkosten und Kreditraten werden unabhängig von einem neuen Bankabruf regelmäßig aus „Weitere Ausgaben“ verschoben.
- Die KI-Kategorisierung wird nach dem Start sowie alle 15 Minuten erneut versucht und wartet nicht mehr bis zum nächsten Banking-Intervall.
- Der Adminbereich zeigt Laufstatus und Fehler der KI-Automatik; eine sofortige Prüfung kann dort manuell gestartet werden.

## [1.3.94] - 2026-09-20

### Geändert

- Die KI-Automatik läuft nach dem Containerstart und bei jedem Enable-Banking-Abgleich vollständig im Hintergrund und verarbeitet offene Buchungen stapelweise.
- Eindeutig erkannte Fixkosten und Kreditraten werden aus „Weitere Ausgaben“ verschoben und mit tatsächlichem Betrag sowie Buchungsdatum als bezahlt markiert.
- Übrige Ausgaben werden ausschließlich Kategorien aus den Stammdaten zugeordnet.
- Der Adminbereich enthält eine monatsbezogene Kachel mit allen automatischen Änderungen, Zeitstempel, Betrag, Quelle und Konfidenz.
- Die N26-Monatsendprognose verwendet nur KI-bereinigte sonstige Ausgaben; Fixkosten, Kreditraten und noch ungeklärte Buchungen erhöhen den historischen Durchschnitt nicht mehr doppelt.

### Sicherheit

- Fixkosten und Kredite werden nur bei eindeutiger Stammdaten-ID und mindestens 80 Prozent Konfidenz automatisch geschlossen. Ähnliche Beträge allein reichen nicht aus.

## [1.3.93] - 2026-09-20

### Sicherheit

- Personenbezogene Empfängernamen wurden aus den neuen Regressionstests entfernt und durch vollständig synthetische Beispieldaten ersetzt.

## [1.3.92] - 2026-09-20

### Geändert

- Neue und bereits vorhandene nicht zugeordnete N26-Ausgaben werden lokal durch Ollama zuerst gegen die im betreffenden Monat offenen Fixkosten aus den Stammdaten geprüft.
- Eindeutige Fixkostentreffer werden mit tatsächlichem Betrag und Buchungsdatum als bezahlt markiert und aus „Weitere Ausgaben“ entfernt.
- Übrige Ausgaben werden ausschließlich Kategorien zugeordnet, die in den Stammdaten hinterlegt sind.
- Die Monatsanalyse erhält den Zahlungsstatus der Fixkosten und dokumentiert bestätigte Zahlungen nicht mehr als Auffälligkeit; nur offene Fixkosten und noch unklare Ausgaben werden genannt.

### Sicherheit

- Eine Fixkostenzuordnung benötigt mindestens 80 Prozent KI-Konfidenz und eine eindeutige Stammdaten-ID. Ein ähnlicher Betrag allein genügt nicht; unklare Zuordnungen bleiben zur Kontrolle bestehen.

## [1.3.90] - 2026-09-20

### Geändert

- Die Monatsanalyse erhält den geprüften Zahlungsstatus jeder Kreditrate und nennt bereits eingezogene Raten nicht mehr als Unklarheit.
- Erstellte Analysen lassen sich direkt in der Analyse-Kachel bearbeiten, speichern und nach einem Neuladen erneut öffnen.

### Behoben

- Amazon-Visa-Monatsabrechnungen über `Riverty Bank S.A.` werden anhand des Verwendungszwecks `Amazon Monatsabrechnung` auch bei variablem Betrag als bezahlt erkannt.

## [1.3.89] - 2026-09-19

### Geändert

- Easybank- und Amazon-Visa-Abbuchungen werden auch bei variablen Monatsbeträgen zuverlässig als bezahlte Kreditraten erkannt.
- Neue N26-Ausgaben werden nach dem Bankabgleich automatisch und ohne Doppelbuchungen übernommen; bekannte Händlerregeln werden sofort angewendet und unbekannte Ausgaben lokal durch Ollama kategorisiert.
- Regelmäßige Einnahmen werden weiterhin anhand des Buchungstexts trotz schwankender Beträge erkannt; Einnahmen mit Verfügbarkeit im Folgemonat werden dem folgenden Budgetmonat zugeordnet.
- Die lokale KI-Analyse rendert Überschriften, Listen und Hervorhebungen kontrastreich statt Markdown-Steuerzeichen anzuzeigen.

### Behoben

- Gültige variable Kreditkartenabrechnungen werden bei späteren Abgleichen nicht mehr fälschlich wieder auf „offen“ gesetzt.
- Gewöhnliche Teilzahlungen an Amazon Visa werden nicht mit der monatlichen Kartenabrechnung verwechselt.

## [1.3.13] - 2026-08-26

### Geändert

- Kacheln lassen sich über die Überschrift ein- und ausklappen.

### Entfernt

- Die Home-Assistant-Anbindung einschließlich API, Einbettungsfreigabe und Konfiguration.

## [1.3.12] - 2026-08-26

### Behoben

- Der Layout-Test erwartet nun die variable Breite der festen Navigation.

## [1.3.11] - 2026-08-26

### Behoben

- Die Prüfungen decken die feste Desktop-Navigation und die variable Seitenleistenbreite ab.

## [1.3.10] - 2026-08-26

### Behoben

- Der Release-Test prüft die feste Desktop-Navigation korrekt.

## [1.3.9] - 2026-08-26

### Behoben

- Die Desktop-Navigation ist nun fest positioniert und bleibt beim Scrollen sichtbar.

## [1.3.8] - 2026-08-26

### Geändert

- Die linke Menüleiste bleibt auf Desktop-Bildschirmen beim Scrollen dauerhaft sichtbar.
- Ist der Bildschirm niedriger als das Menü, lässt sich die Menüleiste unabhängig vertikal scrollen.
- Auf Mobilgeräten bleibt die Navigation weiterhin Teil des normalen Seitenflusses.

## [1.3.7] - 2026-08-24

### Geändert

- Der tatsächliche Monatsabschluss entspricht jetzt dem rekonstruierten N26-Monatsendstand.
- Eine eigene Zeile weist noch nicht zugeordnete Bankbewegungen aus.
- Die N26-Kachel listet alle Konten und Unterkonten mit einem Saldo ungleich 0 Euro einzeln auf.

### Behoben

- Der manuelle Startmonat wird wieder korrekt erkannt.

## [1.3.6] - 2026-08-22

### Geändert

- Der Haushaltsübertrag startet ab August 2026 mit dem manuell bestätigten Wert von -249,50 €.
- Das Ende Juli eingegangene Gehalt wird weiterhin als Einnahme des Folgemonats behandelt und nicht vom manuellen Startwert abgezogen.
- Startmonat und Startübertrag lassen sich in den Stammdaten anpassen.

## [1.3.5] - 2026-08-22

### Behoben

- Der Monatsübertrag verwendet wieder ausschließlich das tatsächliche Haushaltsergebnis des unmittelbar vorherigen Monats.
- Frühere Monate werden nicht zusätzlich kumuliert; interne N26-Umbuchungen bleiben weiterhin aus Einnahmen und Ausgaben ausgeschlossen.

## [1.3.4] - 2026-08-22

### Behoben

- Der Monatsübertrag ist nun ein fortgeschriebener Saldo: Er enthält alle tatsächlichen Monatsergebnisse bis einschließlich des Vormonats.
- Ein positiver Einzelmonat überschreibt dadurch keinen bereits vorhandenen negativen Übertrag aus früheren Monaten mehr.

## [1.3.3] - 2026-08-22

### Behoben

- Der Übertrag eines Monats verwendet nun das tatsächliche Haushaltsergebnis des Vormonats statt eines rekonstruierten N26-Kontostands.
- Der historische N26-Anfangssaldo wird ausschließlich in der Bank-Kachel dargestellt und nicht mehr mit dem Haushaltsübertrag vermischt.

## [1.3.2] - 2026-08-22

### Behoben

- Gleich hohe N26-Ein- und Auszahlungen werden ohne eindeutigen Transferhinweis nicht mehr irrtümlich als interne Umbuchung behandelt.
- Eine eindeutig passende manuelle Einnahme wird mit der N26-Gutschrift verknüpft, statt als zweite Einnahme importiert zu werden.
- Bereits doppelt gespeicherte PayPal-/manuelle Einnahmen werden beim nächsten Abgleich zusammengeführt.

## [1.3.1] - 2026-08-22

### Behoben

- Der Monatsabruf der N26-Salden verwendet die korrekte URL-Variable und liefert keine HTTP-500-Antwort mehr.
- Falls die Monatsrekonstruktion fehlschlägt, bleiben die aktuellen N26-Kontostände als Rückfall sichtbar.

## [1.3.0] - 2026-08-22

### Hinzugefügt

- Der N26-Anfangssaldo des Monats wird als Übertrag aus dem Vormonat in Plan und Ist berücksichtigt.
- Die Monatsübersicht zeigt N26-Startsaldo, Bankbewegungen und rekonstruierten Monatsendstand getrennt an.

### Behoben

- Gleich benannte Bankumsätze mit unterschiedlichen Buchungs-IDs bleiben vollständig in der Umsatzliste sichtbar.

## [1.2.3] - 2026-08-22

### Behoben

- Fixierte Tabellenüberschriften sind beim Scrollen blickdicht und überlagern keine Zeilentexte mehr.
- Vertikale sowie horizontale Listenpositionen bleiben beim Bearbeiten und Neurendern erhalten.

## [1.2.2] - 2026-08-22

### Geändert

- Das Typ-Dropdown für einmalige Einnahmen verwendet nun dasselbe Soft-UI-Design wie die übrigen Eingabefelder.

## [1.2.1] - 2026-08-22

### Geändert

- Das Dashboard nutzt die gesamte Monitorbreite und passt Seitenleiste, Kachelspalten und Hauptbereiche anhand der tatsächlich verfügbaren Inhaltsbreite dynamisch an.

## [1.2.0] - 2026-08-22

### Geändert

- Die Monatsübersicht ist nun in die drei leicht verständlichen Bereiche „Plan“, „Tatsächlich“ und „Bank“ gegliedert. Einmaleinnahmen und alle Ausgabenarten werden direkt aufgeschlüsselt.

## [1.1.0] - 2026-08-22

### Hinzugefügt

- Aufklappbare KPI-Aufschlüsselungen für Einnahmen, Ausgaben, Planüberschuss, N26-Kontostand und Monatsergebnis.
- Option „Im Plan“ für einzelne einmalige Einnahmen.

### Geändert

- Die Monatsansicht unterscheidet verständlich zwischen Planüberschuss, tatsächlichem Monatsergebnis und aktuellem N26-Kontostand.
- Einmalige Einnahmen zählen standardmäßig nur im Ist; Bargeld und interne Umbuchungen bleiben aus den Summen ausgeschlossen.
- Bereits importierte interne N26-Umbuchungen werden beim Abgleich rückwirkend entfernt.

## [1.0.0] - 2026-08-21

### Hinzugefügt

- Monats- und Jahresplanung mit Plan-/Ist-Werten.
- PostgreSQL-Speicherung mit SQLite-Rückfallsicherung.
- N26-, Commerzbank- und PayPal-Abruf über Enable Banking.
- Automatischer Abgleich von Einnahmen, Fixkosten und Kreditraten.
- Ausschluss interner N26-Umbuchungen und Aufrundungsregeln.
- Gmail-Rechnungsimport und lokale Quittungserkennung.
- Responsive Oberfläche für Desktop und iOS.
- Home-Assistant-Integration und native Dashboard-Karte.
- Manuelle Bargeldeinnahmen ohne Einfluss auf Budgetberechnungen.

[Unreleased]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.17...HEAD
[1.4.17]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.16...v1.4.17
[1.4.16]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.15...v1.4.16
[1.4.15]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.14...v1.4.15
[1.4.14]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.13...v1.4.14
[1.4.13]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.12...v1.4.13
[1.4.12]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.11...v1.4.12
[1.4.11]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.10...v1.4.11
[1.4.10]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.9...v1.4.10
[1.4.9]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.8...v1.4.9
[1.4.8]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.7...v1.4.8
[1.4.7]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.4.6...v1.4.7
[1.3.8]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.7...v1.3.8
[1.3.7]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.6...v1.3.7
[1.3.6]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.5...v1.3.6
[1.3.5]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.4...v1.3.5
[1.3.4]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.2.3...v1.3.0
[1.2.3]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/fab242/haushaltsplan-dashboard/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/fab242/haushaltsplan-dashboard/releases/tag/v1.0.0
