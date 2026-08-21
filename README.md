# Haushaltsplan Dashboard für Unraid

[![CI](https://github.com/fab242/haushaltsplan-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/fab242/haushaltsplan-dashboard/actions/workflows/ci.yml)

Aktuelle stabile Version: **1.0.0**

Ein editierbares Haushalts-Dashboard auf Basis der bereitgestellten Excel-Datei. Die Oberfläche enthält eine Jahresübersicht, zwölf Monatsansichten, Plan-/Ist-Werte, Stammdaten, Notizen, Mehrfachbearbeitung, modular sortierbare Monatskacheln, eine PostgreSQL-Datenbank, JSON-Backups und eine lokale Quittungserkennung. Einmalige Ein- und Ausgaben werden direkt im jeweiligen Monat gepflegt.

## Entwicklung und Releases

Das Projekt verwendet Semantic Versioning. `main` enthält den stabilen Stand;
neue Funktionen und Fehlerkorrekturen werden über eigene Branches und Pull
Requests eingebracht. Ein Tag wie `v1.0.1` startet automatisch die Tests, baut
ein Docker-Image unter `ghcr.io/fab242/haushaltsplan-dashboard` und erstellt ein
GitHub Release mit einem installierbaren Unraid-ZIP.

Lokale Entwicklung:

```sh
npm ci
npm test
npm start
```

Konfiguration, Schlüssel und Laufzeitdaten gehören nicht in Git. Die Datei
`.gitignore` schützt insbesondere `.env`, `data/`, Datenbanken, Backups und
Enable-Banking-Schlüssel. Details stehen in [SECURITY.md](SECURITY.md) und
[CONTRIBUTING.md](CONTRIBUTING.md).

Vorhandene Einmalposten aus älteren Versionen werden automatisch und ohne Datenverlust in die passenden Monatsansichten übernommen. Posten ohne Datum erscheinen zunächst im Januar und fließen erst nach einer Datumszuordnung in die Summen ein.

In **Stammdaten bearbeiten** merkt sich das Dashboard für Kategorien, Konten, Einnahmen, Fixkosten und Kreditraten, welche Bereiche auf- oder zugeklappt sind. Ein Speichervorgang öffnet geschlossene Bereiche nicht mehr erneut; die Einstellung bleibt auf dem jeweiligen Gerät auch nach einem Neuladen erhalten.

In einer Monatsansicht stehen Einnahmen, laufende Fixkosten und Monatsnotizen gleich breit in der linken Hauptspalte. Die Monatsnotizen befinden sich direkt unter den Fixkosten. Kreditraten, weitere Ausgaben und Kategorieauswertung sind rechts kompakt gestapelt und lassen sich dort am Griff oder mit den Pfeilen sortieren. Auf dem Smartphone wird **Weitere Ausgaben** automatisch als erste Kachel angezeigt.

Die Oberfläche verwendet ein Soft-UI-Design mit weichen hellen und dunklen Schatten sowie eingedrückten Zuständen für aktive Schaltflächen und Eingabefelder. In **Weitere Ausgaben** sind ungefähr vier Einträge direkt sichtbar; zusätzliche Einträge werden innerhalb der Kachel vertikal gescrollt, während die Gesamtsumme am unteren Rand sichtbar bleibt. Die Ausgaben sind nach Datum absteigend sortiert, sodass die neuesten Einträge oben stehen. Bei gleichem Datum erscheint der zuletzt hinzugefügte Eintrag zuerst.

Über **Durch N26 ersetzen** kann der Inhalt von **Weitere Ausgaben** gezielt für den geöffneten Monat ersetzt werden. Nach einer ausdrücklichen Sicherheitsabfrage aktualisiert das Dashboard zuerst N26. Nur wenn dieser Abruf erfolgreich war, werden die bisherigen Monatsausgaben gelöscht und alle gebuchten N26-Abgänge als bezahlte Ausgaben mit echtem Betrag und Buchungsdatum übernommen. N26-Umsätze, die bereits laufenden Fixkosten zugeordnet sind, werden nicht doppelt importiert. Interne Umbuchungen zwischen zwei eigenen N26-Konten oder Spaces erkennt das Dashboard anhand der betragsgleichen Gegenbuchung auf dem anderen Konto und lässt sie ebenfalls aus **Weitere Ausgaben** heraus. Die automatisch übernommenen Ausgaben starten in der Kategorie **Sonstiges** und können anschließend wie gewohnt bearbeitet werden.

In der mobilen Ansicht stehen Datum, Beschreibung und Kategorie einer weiteren Ausgabe platzsparend in einer Zeile. Feldüberschriften wie Plan, Ist und Status sind mittig über den zugehörigen Eingaben ausgerichtet.

Bei manuell hinzugefügten Einnahmen befindet sich **Eintrag löschen …** direkt im Status-Dropdown – genauso wie bei **Weitere Ausgaben**. Vor dem Entfernen fragt das Dashboard zur Sicherheit noch einmal nach. Regelmäßige Einnahmen werden weiterhin zentral in den Stammdaten gelöscht.

Auf iOS sind alle Eingabefelder auf eine kollisionsfreie Breite begrenzt. Die Schriftgröße der Formulare verhindert das automatische Safari-Hineinzoomen; längere Felder in Einnahmen und Fixkosten werden auf schmalen Displays untereinander dargestellt.

Nach der Installation erreichst du das Dashboard unter:

**http://192.168.0.83:7777**

Beim Öffnen startet das Dashboard automatisch in der Monatsansicht des aktuellen Monats und stellt das Planjahr auf das aktuelle Kalenderjahr.

Unten links zeigt die Seitenleiste den aktiven Datenbankstatus und die aktuell installierte Dashboard-Version an.

Im Monatsmenü ist der aktuelle Kalendermonat im aktuellen Planjahr dauerhaft grün hervorgehoben. Der gerade geöffnete Monat behält zusätzlich seinen eingedrückten Soft-UI-Zustand.

Die Kachel **Kosten nach Kategorie** fasst laufende Fixkosten und die Einträge aus **Weitere Ausgaben** des geöffneten Monats zusammen. Sie zeigt alle Kategorien, deren aufsummierter Monatsbetrag nicht null ist; eine Begrenzung der Anzahl gibt es nicht.

Regelmäßige Einnahmen sind standardmäßig im Folgemonat für das Budget verfügbar. Eine Auszahlung Ende September wird damit dem Oktober-Budget zugerechnet; Quartalseinnahmen werden einschließlich Jahreswechsel entsprechend verschoben. In den Stammdaten lässt sich je Einnahme zwischen **Folgemonat** und **Derselbe Monat** wählen.

Für Gehalts- oder Bonusänderungen besitzt jede regelmäßige Einnahme eine **Betragsentwicklung**. Der Grundbetrag gilt bis zur ersten Änderung. Über **+ Betrag ab Monat** können beliebig viele neue Beträge mit einem Budgetmonat hinterlegt werden. Frühere Monate behalten ihren bisherigen Betrag, ab dem gewählten Monat wird automatisch der zuletzt gültige Betrag verwendet.

Laufende Fixkosten können in den Stammdaten als **monatlich**, **quartalsweise**, **halbjährlich** oder **jährlich** geführt werden. Bei nicht-monatlichen Posten werden der echte **Betrag je Abbuchung** und der Monat der **ersten Abbuchung** hinterlegt. Das Dashboard berechnet daraus alle folgenden Fälligkeitsmonate – auch über Jahresgrenzen hinweg – und zählt den Betrag nur in diesen Monaten als Ausgabe. Die früheren Stammdatenspalten **Tag/Hinweis** und **Rücklage/Monat** werden nicht mehr angezeigt.

Ältere Posten, die als Jahresbeitrag pro Monat umgelegt waren (zum Beispiel Einträge mit „p.a.“), werden automatisch auf den tatsächlichen Jahresbetrag und eine getrennte Monatsrücklage umgestellt. Da der echte Abbuchungsmonat aus den alten Daten nicht hervorgeht, muss anschließend einmal die **Erste Abbuchung** ergänzt werden. Nicht-monatliche Posten ohne dieses Datum werden sichtbar gewarnt und bis zur Ergänzung keiner Monatsausgabe zugerechnet.

## Kostenlose Bankanbindung mit Enable Banking

Unter **Bankkonten** besitzt das Dashboard eine ausschließlich lesende Anbindung an Enable Banking. Sie ruft Konten, Salden und Umsätze ab, speichert sie in PostgreSQL und kann den Abruf regelmäßig wiederholen. Zahlungsaufträge sind weder in der Oberfläche noch im Server implementiert.

Jedes geladene Konto und Unterkonto kann in der Kontokachel einen eigenen Anzeigenamen erhalten. Die ursprüngliche Bankbezeichnung bleibt sichtbar. Der eigene Name wird getrennt in PostgreSQL gespeichert und bei späteren Synchronisierungen nicht überschrieben; ein leeres Namensfeld stellt die Bankbezeichnung wieder her.

Gebuchte N26-Abgänge werden nach jeder Banksynchronisierung automatisch mit den laufenden Fixkosten des jeweiligen Monats abgeglichen. Bei einer eindeutigen Übereinstimmung setzt das Dashboard den Posten auf **Bezahlt**, übernimmt den tatsächlichen Betrag als **Ist** und zeigt das Buchungsdatum direkt unter dem Status an. Der Abgleich verwendet Betrag, Posten-/Buchungstext und – sofern passend benannt – den eigenen N26-Kontonamen. Quartals-, Halbjahres- und Jahresposten werden ausschließlich in ihren errechneten Fälligkeitsmonaten abgeglichen. Bereits manuell auf **Bezahlt** gesetzte Einträge, deren Ist-Wert genau dem Planbetrag entspricht, werden nachträglich mit dem echten N26-Umsatz und Buchungsdatum verknüpft. Abweichende manuelle Ist-Werte, vorgemerkte und mehrdeutige Umsätze bleiben unberührt.

Der Posten **Rundfunk ARD, ZDF, DRadio** erkennt automatisch die typischen Buchungstexte **ARD ZDF**, **Deutschlandradio** und **Beitragsservice**. Ist der Buchungstext eindeutig, wird auch ein vom Plan abweichender tatsächlicher Abbuchungsbetrag übernommen. Direkt vor **Durch N26 ersetzen** wird der Fixkostenabgleich erneut ausgeführt, damit erkannte Rundfunk- und andere Fixkosten nicht unter **Weitere Ausgaben** landen.

Beim Start bereinigt das Dashboard außerdem ältere N26-Importe, die bereits gleichzeitig als Fixkosten und unter **Weitere Ausgaben** gespeichert wurden. Eindeutige Duplikate werden aus **Weitere Ausgaben** entfernt; Betrag, Bezahlt-Status und Buchungsdatum werden am passenden Fixkostenposten erhalten.

Die gleiche Bereinigung läuft zusätzlich vor jedem Speichern. Dadurch kann ein während eines Containerupdates noch geöffnetes Browserfenster ein bereits entferntes Duplikat nicht wieder in PostgreSQL eintragen. Antwortet Enable Banking beim manuellen Import vorübergehend mit **Too many requests**, verwendet das Dashboard nach ausdrücklicher Bestätigung die zuletzt erfolgreich in PostgreSQL gespeicherten N26-Umsätze, statt die lokale Bereinigung abzubrechen.

Kreditraten werden ebenso behandelt: Eine über Buchungstext oder einen innerhalb der Kreditliste eindeutigen Betrag erkannte N26-Abbuchung erscheint nicht unter **Weitere Ausgaben**. Stattdessen erhält die passende Kreditrate den tatsächlichen Betrag, den Status **Bezahlt** und das N26-Buchungsdatum. Bereits früher importierte Kreditratenduplikate werden beim Start und vor jedem Speichern rückwirkend bereinigt.

In **Stammdaten → Monatliche Kreditraten** gibt es ein eigenes Feld **N26-Buchungstext**. Frühere Buchungstexte aus dem Hinweisfeld werden einmalig dorthin verschoben. Mehrere stabile Textfragmente oder Alternativen können mit Semikolon getrennt werden. In der Monatskachel **Kreditraten** gibt es keine manuelle Statusauswahl mehr: Nach dem N26-Abgleich werden tatsächlicher Betrag und **Bezahlt am TT.MM.JJJJ** automatisch angezeigt; ohne eindeutige Buchung bleibt die Rate **Noch offen**.

Regelmäßige Einnahmen besitzen ebenfalls ein separates Feld **N26-Buchungstext**. Ein dort hinterlegter Arbeitgebertext – beispielsweise **COMPUTACENTER AG** – hat beim Abgleich Vorrang vor dem Betrag. Dadurch wird auch ein schwankendes Gehalt sicher erkannt; der echte Zahlungseingang wird als Ist-Wert übernommen, während Grundbetrag und **Betragsentwicklung** unverändert die Planung bestimmen. Der Verfügbarkeitsversatz bleibt erhalten: Ein Ende Juli gebuchtes Gehalt mit Einstellung **Folgemonat** wird in der Augustansicht als **Erhalten am TT.MM.JJJJ** geführt. Regelmäßige Zeilen haben kein manuelles Statusfeld mehr.

Freie Einnahmen können weiterhin über **+ Einnahme** ergänzt, bearbeitet und über die Löschoption ihres Status-Dropdowns entfernt werden. Das Eingangsdatum wird nicht mehr frei editiert: Beim manuellen Umschalten auf **Erhalten** setzt das Dashboard es automatisch. Nicht anderweitig zugeordnete N26-Gutschriften werden als einmalige Einnahme mit echtem Buchungsdatum übernommen; interne Umbuchungen zwischen eigenen N26-Konten und Spaces bleiben ausgeschlossen.

In **Stammdaten → Konten** werden die verbundenen Bankkonten nach jedem Abruf ergänzt und mit Anbieter, Bankbezeichnung, maskierter IBAN, Kontotyp, Saldo und letztem Stand aktualisiert. Eigene Kontonamen und Verwendungsangaben bleiben erhalten. Tabellen und Listen sind auf ungefähr zehn direkt sichtbare Zeilen begrenzt und danach vertikal scrollbar.

Die Monatskachel **Restbudget · Ist** zeigt die Summe der aktuellen Salden aller verbundenen N26-Konten und N26-Unterkonten. Salden anderer Anbieter werden dabei nicht eingerechnet. Der Wert wird beim Öffnen des Dashboards und nach einem Banksync neu geladen.

Unter **Bankkonten → Neueste Umsätze** werden alle in PostgreSQL gespeicherten Buchungen geladen und nach Jahr sowie Monat gefiltert. Die Auswahlwerte entstehen direkt aus den vorhandenen Buchungsdaten: Neue Monate und Jahre wie 2027 erscheinen nach dem ersten zugehörigen Bankumsatz automatisch.

Zusätzlich steht direkt in der Monatskachel **Laufende Fixkosten** die Schaltfläche **N26 abgleichen** bereit. Sie aktualisiert die Bankumsätze und zeigt anschließend, wie viele Fixkosten des geöffneten Monats neu zugeordnet wurden.

Private PayPal-Konten werden ebenfalls über den Enable-Banking-Connector **PayPal** angebunden. Dazu unter **Bankkonten → Bank hinzufügen** in der ersten Auswahl **Deutschland (inkl. PayPal)** oder **Luxemburg / PayPal** wählen, anschließend im Anbieterfeld **PayPal** auswählen und **Konto verbinden** drücken. Das Dashboard speichert weder PayPal-Passwort noch Zwei-Faktor-Codes. Eine separate PayPal-REST-App ist nicht erforderlich.

Easybank Deutschland ist derzeit nicht in der deutschen Enable-Banking-Anbieterliste verfügbar. Die österreichischen Anbieter **easybank** und **BAWAG** gehören zu einem anderen Bankzugang und werden deshalb im Dashboard nicht angeboten.

Enable Banking erlaubt unter seinen öffentlichen Bedingungen die kostenlose Production-Nutzung für eigene private, im Control Panel verknüpfte Konten. Die Anzahl kann vom Anbieter begrenzt werden. Die Bank entscheidet, wie lange eine Einwilligung gilt und wann erneut eine Anmeldung oder TAN-Freigabe erforderlich ist.

### 1. Tailscale-Adresse prüfen

Die Rückleitung der Bankanmeldung verwendet:

```text
https://unraid.tail145be0.ts.net/api/banking/callback
```

Auf Unraid prüfen:

```sh
tailscale serve status
```

Erwartet wird eine Weiterleitung von `https://unraid.tail145be0.ts.net` auf `http://127.0.0.1:7777`. Öffne anschließend im Browser:

```text
https://unraid.tail145be0.ts.net/privacy
https://unraid.tail145be0.ts.net/terms
```

### 2. Anwendungsschlüssel auf Unraid erzeugen

```sh
cd /mnt/user/appdata/haushaltsplan-dashboard
mkdir -p data
openssl genrsa -out data/enable-banking-private.pem 4096
openssl req -new -x509 -sha256 -days 3650 \
  -key data/enable-banking-private.pem \
  -out data/enable-banking-public.crt \
  -subj "/C=DE/O=Haushaltsplan/CN=unraid.tail145be0.ts.net"
chmod 600 data/enable-banking-private.pem
chown 99:100 data/enable-banking-private.pem data/enable-banking-public.crt
```

`enable-banking-private.pem` bleibt auf Unraid und darf weder hochgeladen noch verschickt werden. Im Enable-Banking-Control-Panel wird nur `enable-banking-public.crt` verwendet.

### 3. Private Production-Anwendung registrieren

1. Unter `https://enablebanking.com/sign-in/` anmelden.
2. Im Control Panel eine neue API Application anlegen.
3. Umgebung **Production** auswählen.
4. Den öffentlichen Schlüssel `data/enable-banking-public.crt` hochladen.
5. Name: `Haushaltsplan Unraid`.
6. Beschreibung: `Private, ausschließlich lesende Haushalts- und Kontenübersicht`.
7. Redirect URL exakt: `https://unraid.tail145be0.ts.net/api/banking/callback`.
8. Privacy URL: `https://unraid.tail145be0.ts.net/privacy`.
9. Terms URL: `https://unraid.tail145be0.ts.net/terms`.
10. Die eigene E-Mail-Adresse als Datenschutzkontakt hinterlegen.
11. Anwendung im **Restricted Mode / Account Linking** aktivieren und ausschließlich die eigenen privaten Konten verknüpfen.
12. Die angezeigte Application ID kopieren. Sie ist eine UUID und kein Bankpasswort.

### 4. Dashboard konfigurieren

In `/mnt/user/appdata/haushaltsplan-dashboard/.env` eintragen:

```env
ENABLE_BANKING_ENABLED=true
ENABLE_BANKING_APPLICATION_ID=HIER_DIE_APPLICATION_ID
ENABLE_BANKING_REDIRECT_URL=https://unraid.tail145be0.ts.net/api/banking/callback
ENABLE_BANKING_COUNTRY=DE
ENABLE_BANKING_SYNC_MINUTES=360
ENABLE_BANKING_COOLDOWN_HOURS=6
ENABLE_BANKING_OVERLAP_DAYS=2
ENABLE_BANKING_ACCOUNT_REFRESH_HOURS=168
ENABLE_BANKING_INITIAL_DATE=2000-01-01
```

Danach aktualisieren:

```sh
cd /mnt/user/appdata/haushaltsplan-dashboard
./install-unraid.sh
```

### 5. Verbindung prüfen und Banken hinzufügen

1. Dashboard öffnen und links **Bankkonten** wählen.
2. **Verbindung testen** drücken.
3. In **Bank hinzufügen** eine Bank auswählen.
4. **Bank verbinden** drücken und die Anmeldung bei der Bank abschließen.
5. Nach der Rückleitung zeigt das Dashboard Konten, Salden und die neuesten Umsätze.
6. Mit **Jetzt aktualisieren** lässt sich ein sofortiger Abruf testen.
7. Eindeutig erkannte N26-Fixkosten erscheinen anschließend in der Monatsansicht als **Bezahlt** mit dem N26-Buchungsdatum.

Beim erstmaligen Verbinden fordert das Dashboard den gesamten von der Bank bereitgestellten Umsatzverlauf an. Spätere Abrufe beginnen zwei Tage vor der zuletzt gespeicherten Buchung, damit nachträglich gebuchte Umsätze nicht verloren gehen. Pro Bank gilt mindestens eine sechs-stündige Sperrzeit. Bei HTTP 429 verlängert sich diese Wartezeit automatisch stufenweise bis maximal 72 Stunden. Währenddessen bleiben Salden und Umsätze aus PostgreSQL vollständig nutzbar. Kontodetails werden höchstens einmal pro Woche neu angefordert; die Kontosalden werden bei einem echten Sync weiterhin aktualisiert.

PIN, Passwort und TAN werden nur im Anmeldefluss der Bank eingegeben und nicht im Haushaltsplan gespeichert. Lokal gespeichert werden Enable-Banking-Sitzungs-ID, maskierte Kontokennung, Salden und Umsätze. Beim Trennen einer Bank werden Sitzung, Konten und zugehörige lokale Umsätze entfernt.

### Fehlerdiagnose

```sh
docker logs --tail 100 haushaltsplan-dashboard
curl -s http://127.0.0.1:7777/api/health
ls -l /mnt/user/appdata/haushaltsplan-dashboard/data/enable-banking-private.pem \
      /mnt/user/appdata/haushaltsplan-dashboard/data/enable-banking-public.crt
```

Wenn **Rückleitungs-URL nicht erlaubt** erscheint, muss die Redirect URL im Control Panel und in `.env` Zeichen für Zeichen identisch sein. Bei **Schlüsseldatei fehlt** müssen Dateiname, Eigentümer `99:100` und die Einbindung `./data:/app/data` geprüft werden.

## Schnellinstallation auf Unraid

1. Den entpackten Ordner nach `/mnt/user/appdata/haushaltsplan-dashboard` kopieren.
2. In Unraid **Terminal** öffnen und ausführen:

   ```sh
   cd /mnt/user/appdata/haushaltsplan-dashboard
   chmod +x install-unraid.sh
   ./install-unraid.sh
   ```

3. Im Browser `http://192.168.0.83:7777` öffnen.

Der Container heißt `haushaltsplan-dashboard` und startet nach einem Unraid-Neustart automatisch wieder.

## Aktualisierung einer vorhandenen Installation

Den Inhalt des neuen Pakets über den vorhandenen Programmordner kopieren. Die vorhandenen Dateien `.env` und der Ordner `data` müssen erhalten bleiben. Danach erneut ausführen:

```sh
cd /mnt/user/appdata/haushaltsplan-dashboard
chmod +x install-unraid.sh
./install-unraid.sh
```

Der Installer erstellt das Docker-Image ohne alten Build-Cache und ersetzt den laufenden Container. Dashboard-Dateien werden mit deaktiviertem Browser-Cache ausgeliefert, damit Änderungen nach dem Neustart sofort sichtbar sind.

## PostgreSQL-Datenbank

Alle Änderungen werden automatisch und transaktional in PostgreSQL gespeichert. Beim ersten Start ohne vorhandenen PostgreSQL-Datensatz kopiert das Dashboard die bisherige `data/household.sqlite` vollständig nach PostgreSQL. Die SQLite-Datei wird nicht gelöscht oder verändert und bleibt als Rückfallsicherung erhalten. Nach erfolgreicher Migration liest und schreibt das Dashboard ausschließlich PostgreSQL.

Vor dem ersten PostgreSQL-Start müssen in `.env` diese Werte gesetzt werden:

```env
PGHOST=192.168.0.83
PGPORT=5432
PGDATABASE=haushaltsplan
PGUSER=haushaltsplan
PGPASSWORD=DEIN_SICHERES_PASSWORT
PGSSLMODE=disable
```

Die Datenbank und der Benutzer müssen auf dem vorhandenen PostgreSQL-Server bereits existieren. Der Benutzer benötigt für die Datenbank die Rechte, Tabellen anzulegen sowie Daten zu lesen und zu schreiben. Das Dashboard legt dort zusätzlich zu den Haushalts- und Rechnungstabellen eigene Tabellen für Bank-Sitzungen, Konten und Umsätze an. Zugangsdaten gehören nur in `.env`; diese Datei wird nicht in das Docker-Image kopiert.

Für ein lokales PostgreSQL auf demselben Unraid-Server ist `PGSSLMODE=disable` vorgesehen. TLS sollte nur aktiviert werden, wenn es im PostgreSQL-Container tatsächlich konfiguriert ist. Der Docker-Container erhält außerdem das Unraid-WebUI-Label für `http://[IP]:[PORT:7777]/`.

Der vollständige, validierte Haushaltsplan wird als transaktionaler JSONB-Datensatz gespeichert. PostgreSQL prüft dabei das JSON-Format; zukünftige Auswertungen können die nativen JSONB-Funktionen und Indizes verwenden. Metadaten wie Migrationsquelle und Schema-Version werden getrennt gespeichert.

### Automatische Übernahme der bisherigen Daten

Beim ersten Start prüft das Dashboard in dieser Reihenfolge: bestehende PostgreSQL-Daten, `data/household.sqlite`, `data/household.json`, Startdaten. Nur wenn PostgreSQL noch leer ist, wird die erste verfügbare Quelle importiert. Quelldateien bleiben als Sicherung erhalten.

Zusätzlich gibt es im Dashboard:

- **Backup** zum Herunterladen einer JSON-Sicherung
- **Import** zum Wiederherstellen einer JSON-Sicherung
- **Startdaten wiederherstellen** in den Stammdaten

Unter **Stammdaten → Kategorien** werden die Kategorien zentral gepflegt. Bereits verwendete Kategorien werden automatisch übernommen und stehen bei weiteren Monatsausgaben als Dropdown zur Auswahl. Beim Umbenennen werden bestehende Zuordnungen aktualisiert; verwendete Kategorien können erst gelöscht werden, wenn sie keinem Eintrag mehr zugeordnet sind.

Vor einem größeren Update empfiehlt sich weiterhin ein JSON-Backup. Es lässt sich unabhängig von PostgreSQL wieder importieren.

## Quittungen fotografieren

Unter **Weitere Ausgaben** öffnet **📷 Quittung** auf iOS die Auswahl für Kamera, Fotomediathek oder Dateien. Die lokale Texterkennung übernimmt Händler, Datum und Gesamtbetrag in einen kurzen Prüfdialog. Nach der Bestätigung wird beispielsweise ein bezahlter Eintrag **Einkauf bei Kaufland** angelegt. Der Händler bleibt vor dem Speichern editierbar und wird zusätzlich in der Notiz festgehalten.

- Unterstützte Bildformate: JPG, PNG, WebP, HEIC und HEIF
- Maximale Bildgröße: 30 MB
- iPhone-Fotos werden automatisch gedreht, verkleinert und für die Erkennung aufbereitet
- Erkennung vollständig lokal im Dashboard-Container
- Das Foto wird nach der Erkennung sofort gelöscht und nicht in der Datenbank gespeichert
- Vor dem Speichern können Datum und Betrag korrigiert werden; nicht erkannte Werte lassen sich manuell ergänzen
- Nach der Bestätigung wird der neue Eintrag sofort in PostgreSQL gespeichert

Beim ersten Update auf diese Version dauert der Docker-Build etwas länger, weil die deutsche Texterkennung installiert wird.

## Gmail-Rechnungsimport

Der Rechnungs-Posteingang liest PDF- und Bildrechnungen aus einem eigenen Gmail-Label. Er übernimmt Rechnungssteller, Rechnungsdatum, Fälligkeit, Betrag und Rechnungsnummer als prüfbaren Entwurf. Erst nach **Übernehmen** wird daraus eine offene Ausgabe im passenden Monat.

Rechnungsdateien werden nur in einem temporären Systemordner verarbeitet und danach gelöscht. PostgreSQL speichert ausschließlich Buchungsdaten, Gmail-Nachrichten-ID und einen SHA-256-Hash zur Dublettenprüfung. Das Original bleibt in Gmail beziehungsweise im vorhandenen DMS.

### Gmail vorbereiten

1. Im Google-Konto die Zwei-Faktor-Anmeldung aktivieren und ein App-Passwort für das Dashboard erstellen.
2. In Gmail die Labels `Haushaltsplan/Rechnungen` und `Haushaltsplan/Verarbeitet` anlegen.
3. Optional einen Gmail-Filter erstellen, der Rechnungen automatisch mit `Haushaltsplan/Rechnungen` kennzeichnet.
4. In `.env` eintragen:

   ```env
   GMAIL_ENABLED=true
   GMAIL_USER=dein.name@gmail.com
   GMAIL_APP_PASSWORD=DEIN_16_STELLIGES_APP_PASSWORT
   GMAIL_INVOICE_LABEL=Haushaltsplan/Rechnungen
   GMAIL_PROCESSED_LABEL=Haushaltsplan/Verarbeitet
   GMAIL_POLL_MINUTES=5
   ```

Das App-Passwort niemals im Chat oder in Screenshots teilen. Nach dem Neustart erscheint der Status unter **Rechnungen**. Mit **Verbindung testen** wird ausschließlich die Anmeldung und der Zugriff auf das Rechnungs-Label geprüft; Nachrichten und Anhänge werden dabei weder verarbeitet noch verschoben. Verarbeitete Nachrichten werden erst beim eigentlichen Abruf in das zweite Gmail-Label verschoben; sie werden weder aus Gmail gelöscht noch als bezahlt gebucht.

Unterstützt werden PDF, JPG, PNG, WebP, HEIC und HEIF bis 30 MB. Text-PDFs werden direkt gelesen; bei gescannten PDFs wird die erste Seite lokal per OCR erkannt.

## Optionaler Passwortschutz

Der Installer erzeugt beim ersten Start eine Datei `.env`. Für einen einfachen Passwortschutz beide Werte eintragen:

```env
DASHBOARD_USER=meinname
DASHBOARD_PASSWORD=ein-langes-sicheres-passwort
```

Danach den Container neu starten:

```sh
docker compose up -d
```

Ohne gesetzte Zugangsdaten ist das Dashboard für alle Geräte im lokalen Netzwerk erreichbar. Für Zugriff aus dem Internet sollte es nicht direkt per Portfreigabe veröffentlicht werden; dafür besser VPN oder einen abgesicherten Reverse Proxy verwenden.

## Einbindung in Home Assistant

Das Dashboard erlaubt die Einbettung aus dem in `.env` konfigurierten Home-Assistant-Ursprung:

```env
HOME_ASSISTANT_ORIGIN=http://192.168.0.127:8123
```

Es wird weiterhin verhindert, dass beliebige andere Webseiten das Dashboard in einem iFrame öffnen. In Home Assistant auf dem Dashboard **Home** die Ansicht **Haushaltsplan** bearbeiten, als Ansichtstyp **Panel** wählen und genau eine **Webseite**-Karte hinzufügen. Als URL verwenden:

```text
http://192.168.0.83:7777/
```

Wenn Home Assistant später über HTTPS aufgerufen wird, muss auch das Haushaltsplan-Dashboard über HTTPS bereitgestellt werden; Browser blockieren sonst die HTTP-Einbettung als gemischten Inhalt.

### Native Home-Assistant-Integration

Ab Version `2026.08.18.13` stellt das Dashboard zusätzlich eine lokale, nur mit der vorhandenen Dashboard-Anmeldung erreichbare Zusammenfassung bereit:

```text
GET /api/home-assistant/summary
```

Die separat mitgelieferte Home-Assistant-Integration verwendet diesen Endpunkt für native Plan-/Ist-Sensoren, Kategorie-Sensoren, offene Rechnungen, Gmail-Status und Aktionsschaltflächen. Rechnungsdateien oder Zugangsdaten werden nicht an Home Assistant übertragen.

Ab Version `2026.08.18.14` meldet das Dashboard Änderungen sofort über `GET /api/home-assistant/events` an die native Integration. Das eingestellte Aktualisierungsintervall dient nur noch als Rückfallsicherung, falls die lokale Echtzeitverbindung vorübergehend getrennt wird.


## Verwaltung

```sh
# Status anzeigen
docker compose ps

# Protokoll ansehen
docker compose logs -f

# Neustarten
docker compose restart

# Stoppen
docker compose down

# Neu bauen und aktualisieren (ohne alten Build-Cache)
docker compose build --no-cache
docker compose up -d --force-recreate
```

## Manuelle Docker-Installation

Falls Docker Compose nicht verfügbar ist:

```sh
docker build -t haushaltsplan-dashboard .
mkdir -p data
docker run -d \
  --name haushaltsplan-dashboard \
  --restart unless-stopped \
  -p 7777:7777 \
  --env-file .env \
  -v "$(pwd)/data:/app/data" \
  haushaltsplan-dashboard
```

## Technische Details

- Port im Container und auf dem Host: `7777`
- Persistente Datenbank: PostgreSQL über `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` und `PGPASSWORD`
- SQLite-Rückfallsicherung nach Migration: `/app/data/household.sqlite`
- Automatische Migration: SQLite/JSON → PostgreSQL beim ersten Start
- Datenbankmodus: PostgreSQL-Verbindungspool und transaktionale Schreibvorgänge
- Healthcheck: `/api/health`
- Datenbankstatus: `/api/database/status` (mit aktivierter Anmeldung geschützt)
- Lokale Belegerkennung: Tesseract OCR mit deutscher und englischer Sprache
- Haushaltsdaten, erkannte Rechnungswerte und abgerufene Bankumsätze bleiben in PostgreSQL auf deinem Unraid-Server
- Enable Banking: ausschließlich Account Information Service (AIS), keine Zahlungsendpunkte
