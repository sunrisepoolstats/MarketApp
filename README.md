# MarketApp

Eine kleine Web-App für mehr Disziplin beim Handeln: Sie kennt die Positionen im Depot, prüft sie täglich gegen die eigenen Regeln und meldet sich per Push, wenn laut diesen Regeln ein Kauf, Nachkauf oder Verkauf fällig ist. Vor jedem Trade führt sie durch eine kurze Checkliste und hält im Journal fest, ob der Trade einer Regel folgte.

Die App entscheidet nichts und gibt keine Anlageempfehlung. Sie macht nur sichtbar, was die eigene Strategie verlangt.

## Aufbau

| Teil | Ort | Inhalt |
| --- | --- | --- |
| App | dieses Repository (öffentlich, GitHub Pages) | nur Programmcode, keine Daten |
| Daten | privates Daten-Repository | `depot.json`, `watchlist.json`, `rules.json`, `journal.json`, Kurse, Signale |
| Täglicher Prüflauf | GitHub Action im Daten-Repository | holt Kurse, prüft Regeln, schickt Push über ntfy |

Die App im Browser liest und schreibt das Daten-Repository mit einem persönlichen Zugriffsschlüssel (fine-grained token), der nur für dieses eine Repository gilt und nur im Browser gespeichert wird.

Einrichtung Schritt für Schritt: [docs/ANLEITUNG.md](docs/ANLEITUNG.md)

## Funktionen (Version 1)

- **Übersicht:** Depotwert in CHF, Gewinn/Verlust in Originalwährung und CHF, Gewicht pro Titel, Status pro Titel (*nichts tun*, *beobachten*, *Regel ausgelöst*).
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
| Nachkauf | Mindestabstand | Tage seit dem letzten Kauf (sperrt Käufe) |
| Verkauf | Stop-Loss | % unter Einstand oder feste Marke |
| Verkauf | Gewinnziel | % über Einstand, Anteil verkaufen |
| Verkauf | Trailing-Stop | % unter dem Höchstkurs seit Kauf |
| Depot | Maximales Gewicht | % pro Titel (Verkaufssignal, sperrt Nachkäufe) |
| Depot | Maximale Anzahl Trades | pro Monat (sperrt Käufe, Verkäufe bleiben aktiv) |

Ein Titel steht auf *beobachten*, wenn er höchstens 5 % von einer Auslöseschwelle entfernt ist oder ein Kaufsignal gesperrt ist. Die Regeldefinitionen stehen in [`js/engine/rules.js`](js/engine/rules.js); App und Prüflauf verwenden denselben Code.

## Entwicklung

Keine Abhängigkeiten, kein Build-Schritt. Node 20 oder neuer.

```sh
npm test                 # Tests der Regel- und Depotlogik und des Prüflaufs
npm run serve            # App lokal unter http://localhost:8080
node check/run.mjs --data ../marketapp-data --dry-run   # Prüflauf ohne Push
```

Die Kursquelle liegt in `check/sources/`. Jede Quelle exportiert `fetchDaily(symbol)` und `fetchFxToChf(currency)`; gewählt wird sie mit der Umgebungsvariable `PRICE_SOURCE` (Standard `yahoo`).
