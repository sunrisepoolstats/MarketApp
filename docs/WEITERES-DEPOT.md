# Weiteres Depot mit eigenem Daten-Repository

Für ein Depot, das getrennt vom privaten geführt wird, zum Beispiel das einer Firma. Beide benutzen dieselbe App. Der Link bestimmt, welche Daten geladen werden:

| Depot | Link |
| --- | --- |
| Privat | `https://sunrisepoolstats.github.io/MarketApp/` |
| Weiteres | `https://sunrisepoolstats.github.io/MarketApp/?daten=KONTO/REPOSITORY&name=NAME` |

- `KONTO/REPOSITORY` ist das private Daten-Repository auf GitHub, z.B. `meine-firma/market-data`.
- `NAME` erscheint oben in der App, z.B. `Firma`. Ohne Angabe steht dort der Kontoname.

Jeden Link als eigenes Lesezeichen speichern. Schlüssel und gewählte Ansicht merkt sich der Browser pro Depot getrennt. Oben steht immer, welches Depot offen ist; ein weiteres Depot hat zusätzlich einen orangen Balken.

Der Link enthält keinen Schlüssel. Wer ihn ohne Schlüssel öffnet, sieht keine Daten.

## 1. Startvorlage ins Daten-Repository legen

Die Vorlage liegt in [`vorlage/market-data`](../vorlage/market-data): leeres Depot, täglicher Prüflauf, Beschreibung.

**Mit Claude:** Im Projekt, das mit dem Daten-Repository verbunden ist, schreiben:

> Übernimm die Startvorlage aus dem Ordner vorlage/market-data von https://github.com/sunrisepoolstats/MarketApp unverändert ins Hauptverzeichnis unseres Daten-Repositorys, auf den Branch main. Auch die versteckten Dateien (.github, .gitignore).

**Von Hand:** im Konto des Daten-Repositorys anmelden, dort **Add file → Create new file** wählen und drei Dateien anlegen:

1. `README.md` mit dem Inhalt aus der Vorlage.
2. `.github/workflows/daily-check.yml` mit dem Inhalt aus der [Vorlage](../vorlage/market-data/.github/workflows/daily-check.yml).
3. `depot.json` mit dem Inhalt aus der [Vorlage](../vorlage/market-data/depot.json). Die übrigen Dateien legt die App selbst an.

Der Branch muss `main` heissen und das Repository **privat** sein.

## 2. Zugriffsschlüssel erstellen

Im GitHub-Konto anmelden, **dem das Daten-Repository gehört**. Dann wie in der [Anleitung, Schritt 4](ANLEITUNG.md#4-zugriffsschlüssel-erstellen), aber dieses Daten-Repository auswählen.

Für jede Person einen eigenen Schlüssel erstellen, mit dem Namen der Person als **Token name**. So lässt sich später ein einzelner Zugang löschen, ohne die anderen zu stören. Alle Schlüssel haben dieselben Rechte: lesen und ändern. GitHub zeigt die Änderungen aller Personen unter demselben Konto an.

Schlüssel nie zusammen mit dem Link verschicken, am besten nur persönlich oder über einen Passwort-Manager weitergeben.

## 3. App öffnen und verbinden

1. Den Link mit `?daten=…` öffnen. Oben muss der Name des Depots stehen.
2. **Verbindung einrichten** wählen, den Schlüssel einfügen, **Speichern und verbinden**. Konto und Repository stehen schon da.
3. Als Lesezeichen speichern.

Auf dem Handy zuerst denselben Link öffnen (und bei Bedarf zum Home-Bildschirm hinzufügen), dann dort den QR-Code scannen. Ein QR-Code vom falschen Depot wird abgelehnt.

Der Schlüssel für den Chat mit Claude gilt ebenfalls nur für dieses Depot und wird bei Bedarf separat eingetragen.

## 4. Push-Meldungen und Prüflauf

1. Einen **neuen** Kanalnamen für ntfy wählen: eine lange Zufallsfolge, nicht die des privaten Depots. Sonst landen die Meldungen beider Depots bei allen Empfängern.
2. Im Daten-Repository unter **Settings → Secrets and variables → Actions** das Secret `NTFY_TOPIC` mit diesem Namen anlegen.
3. In der ntfy-App den Kanal abonnieren und ihm einen eigenen Anzeigenamen geben, damit die Meldungen unterscheidbar sind.
4. Unter **Actions → Täglicher Prüflauf → Run workflow** den ersten Lauf starten.

Danach läuft er Montag bis Freitag nach Börsenschluss in New York. GitHub lässt geplante Läufe manchmal aus oder startet sie verspätet. Zuverlässiger ist eine geplante Aufgabe im Claude-Projekt, die den Workflow `daily-check.yml` Montag bis Freitag um 23:15 Uhr (Zürich) mit `sofort=false` startet. Doppelte Läufe verhindert der Workflow selbst.
