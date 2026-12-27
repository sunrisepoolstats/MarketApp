# Depotdaten (privat)

Private Daten für [MarketApp](https://github.com/sunrisepoolstats/MarketApp). Dieses Repository muss privat bleiben.

| Datei | Inhalt | Wer schreibt |
| --- | --- | --- |
| `depot.json` | Depots und Positionen | App |
| `watchlist.json` | Titel mit Kaufgrund und Einstiegsmarke | App |
| `rules.json` | Regeln aus dem Regel-Editor | App |
| `journal.json` | Trades, Dividenden, Korrekturen, Regeländerungen | App |
| `prices/latest.json`, `signals.json`, `state.json` | Kurse, Signale und Zustand (entstehen beim ersten Lauf) | Prüflauf |
| `chats/` | Gespräche aus dem Chat (entstehen beim ersten Gespräch) | App |

Der tägliche Prüflauf (`.github/workflows/daily-check.yml`) holt den Code der App aus dem öffentlichen Repository. Für Push-Meldungen braucht er das Secret `NTFY_TOPIC`.

Einrichtung: [Anleitung für ein weiteres Depot](https://github.com/sunrisepoolstats/MarketApp/blob/main/docs/WEITERES-DEPOT.md)
