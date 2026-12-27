# MarketApp

Eine kleine Web-App für mehr Disziplin beim Handeln: Sie kennt die Positionen im Depot, prüft sie täglich gegen die eigenen Regeln und meldet sich per Push, wenn laut diesen Regeln ein Kauf, Nachkauf oder Verkauf fällig ist. Vor jedem Trade führt sie durch eine kurze Checkliste und hält im Journal fest, ob der Trade einer Regel folgte.

Die App entscheidet nichts und gibt keine Anlageempfehlung. Sie macht nur sichtbar, was die eigene Strategie verlangt.

## Aufbau

| Teil | Ort | Inhalt |
| --- | --- | --- |
| App | dieses Repository (öffentlich, GitHub Pages) | nur Programmcode, keine Daten |
| Daten | privates Daten-Repository | `depot.json`, `watchlist.json`, `rules.json`, `journal.json`, Kurse, Signale, Chats (`chats/`) |
| Täglicher Prüflauf | GitHub Action im Daten-Repository | holt Kurse, prüft Regeln, schickt Push über ntfy |

Die App im Browser liest und schreibt das Daten-Repository mit einem persönlichen Zugriffsschlüssel (fine-grained token), der nur für dieses eine Repository gilt und nur im Browser gespeichert wird.

Einrichtung Schritt für Schritt: [docs/ANLEITUNG.md](docs/ANLEITUNG.md)

Mehrere getrennte Daten-Repositorys: Der Link-Zusatz `?daten=konto/repository&name=Name` bestimmt, welche Daten die App lädt (`js/profile.js`). Schlüssel und Ansicht liegen im Browser pro Repository getrennt. Startvorlage in [`vorlage/market-data`](vorlage/market-data), Einrichtung in [docs/WEITERES-DEPOT.md](docs/WEITERES-DEPOT.md).

## Funktionen (Version 1.2)

- **Startseite:** Kacheln für Signale, Depots, Kaufideen, freies Geld sowie Thesen und Termine; jede führt zur Detailseite. Ansicht wählbar: alle Depots, ein Depot, eine Bank oder ein Zweck.
- **Signale nach Dringlichkeit:** *Dringend* (rot), *Einplanen* (orange), *Beobachten* (blau), *Zurückgestellt* (grau). Zurückstellen bis zu einem Datum, bis das Signal stärker wird oder bis es endet.
- **Mehrere Depots:** jedes Depot hat Name, Bank und Zweck/Strategie; Summen nach Depot, Bank und Zweck. Derselbe Titel kann in mehreren Depots liegen (getrennte Positionen). Regeln lassen sich auf einzelne Depots beschränken.
- **Chat mit Claude:** *Analyse* (Depot, Titel, aktuelle Nachrichten mit Websuche und Quellen) und *Regel-Assistent* (übersetzt die eigene Strategie in Regeln). Der Chat schlägt Regeln nur vor; gespeichert wird erst nach Bestätigung. Der Claude-Schlüssel bleibt im Browser.
- **Watchlist:** Titel mit Kaufgrund und Einstiegsmarke.
- **Regel-Editor:** feste Regeltypen in vier Gruppen (Kauf, Nachkauf, Verkauf, Depot). Änderungen gelten ab dem nächsten Prüflauf und werden im Journal protokolliert.
- **Trade erfassen mit Checkliste:** auslösende Regel, These, Positionsgrösse danach, Ausstieg, Stimmung, Grund. Trades ohne Regel werden als *Regelbruch* markiert. Stückzahl und Einstand werden aus dem Trade nachgeführt.
- **Korrekturen:** für Abspaltungen, Splits, Gratisaktien und den Abgleich mit Bankauszügen.
- **Auswertung:** Regeltreue pro Monat, realisierte Gewinne mit und ohne Regel.

## Regeltypen

| Gruppe | Regeltyp | Werte |
| --- | --- | --- |
| Kauf | Kurs erreicht Marke | Kursmarke, darüber oder darunter |
| Kauf | Kurs kreuzt gleitenden Durchschnitt | 50 oder 200 Tage, nach oben oder unten |
| Kauf | Rücksetzer vom Hoch | % unter dem 52-Wochen-Hoch |
| Nachkauf | Kurs unter Einstand (Stufen) | Stufen in %, Tranchengrösse |
| Nachkauf | Zukauf im Aufwärtstrend | Band in % unter dem 52-Wochen-Hoch, nur über der 200-Tage-Linie, Tranche CHF |
| Nachkauf | Dividenden-Zukauf (Rendite) | Rendite ≥ Ø 5 Jahre (+ Zuschlag) oder feste Mindestrendite; nicht nach Kürzung; Tranche CHF |
| Nachkauf | Mindestabstand | Tage seit dem letzten Kauf (sperrt Käufe) |
| Verkauf | Stop-Loss | % unter Einstand oder feste Marke |
| Verkauf | Gewinnziel | % über Einstand, Anteil verkaufen |
| Verkauf | Trailing-Stop | % unter dem Höchstkurs seit Kauf |
| Verkauf | Volatilitäts-Stop | Faktor × Monatsschwankung (1 Jahr), Minimum/Maximum, ab Höchstkurs |
| Depot | Maximales Gewicht | % pro Titel (sperrt Nachkäufe; wahlweise Verkaufssignal) |
| Depot | Sektor-Budget | Name, Titel des Sektors, höchstens % des Depots (sperrt Käufe im Sektor) |
| Depot | Reserve an freiem Geld | mindestens % des Depots frei (sperrt Käufe) |
| Überprüfen | Dividende gekürzt | Rückgang der Jahresdividende ab x % oder seit 18 Monaten keine Zahlung |
| Überprüfen | Thesen-Check fällig | alle n Monate ab letztem Check; meldet fehlende These |
| Depot | Maximale Anzahl Trades | pro Monat (sperrt Käufe, Verkäufe bleiben aktiv) |

Ein Signal steht auf *Beobachten*, wenn der Titel höchstens 5 % von einer Auslöseschwelle entfernt ist oder das Kaufsignal gesperrt oder auf der Warteliste ist (`signalLevel`). Die Regeldefinitionen stehen in [`js/engine/rules.js`](js/engine/rules.js); App und Prüflauf verwenden denselben Code.

## Entwicklung

Keine Abhängigkeiten, kein Build-Schritt. Node 20 oder neuer.

```sh
npm test                 # Tests der Regel- und Depotlogik und des Prüflaufs
npm run serve            # App lokal unter http://localhost:8080
node check/run.mjs --data ../marketapp-data --dry-run   # Prüflauf ohne Push
```

Schlüssel aufs Handy übertragen (`js/transfer.js`): QR-Code mit AES-GCM-verschlüsseltem Inhalt, Schlüssel per PBKDF2 (600'000 Runden) aus einem 8-stelligen Code, der nur auf dem Bildschirm steht; Ablauf nach 5 Minuten (mitverschlüsselt); Lesen mit der Kamera in der App (BarcodeDetector oder jsQR). QR-Bibliotheken gebündelt in `js/vendor/qr.js`.

Das Anthropic-SDK liegt gebündelt in `js/vendor/anthropic-sdk.js` (neu erzeugen mit `sh scripts/build-sdk.sh`). Der Chat (`js/chat.js`) nutzt Claude Opus 5.5 mit adaptivem Denken, Websuche (`web_search_20260318`) und dem eigenen Werkzeug `propose_rule`, das Regeln im Format von `rules.json` vorschlägt. Gesprächsverläufe werden nur angehängt, nie umgeschrieben, und Systemtext samt Datenstand wird pro Gespräch eingefroren.

### Datenformat mehrere Depots

`depot.json`: `{ depots: [{ id, name, bank, purpose, note }], positions: [{ ..., depotId }] }`. Ältere Dateien ohne `depots` werden beim Laden ins Depot «Hauptdepot» (`d_haupt`) übernommen (`normalizeDepot`). Regeln: `scope.depotIds` (optional). Höchstkurs für den Trailing-Stop in `state.json` pro `depotId/Titel`.

Zurückgestellte Signale: Journal-Einträge `signal_snooze` mit `mode` (`date`, `stronger`, `end`, `cancel`); der letzte Eintrag pro Signal gilt. Der Prüflauf hält in `state.json` unter `snoozes` fest, welche Kursziele erreicht und welche Signale beendet sind.

Die Kursquelle liegt in `check/sources/`. Jede Quelle exportiert `fetchDaily(symbol)` und `fetchFxToChf(currency)`; gewählt wird sie mit der Umgebungsvariable `PRICE_SOURCE` (Standard `yahoo`).

Kaufsignale werden immer per Push gemeldet, auch wenn eine Sperre (Gewicht, Sektor, Reserve, Abstand, Monatslimit) greift; der Grund steht dann in Klammern, ohne Beträge.
