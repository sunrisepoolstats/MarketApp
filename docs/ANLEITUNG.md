# MarketApp einrichten

Diese Anleitung führt einmalig durch die Einrichtung. Du brauchst dafür etwa 20 Minuten, einen Computer mit Browser und dein Handy. Programmieren musst du nichts.

Überblick:

1. App veröffentlichen (GitHub Pages einschalten)
2. Push-Meldungen einrichten (ntfy)
3. Ersten Prüflauf starten
4. Zugriffsschlüssel erstellen
5. App öffnen und verbinden
6. Regeln erfassen

---

## 1. App veröffentlichen

1. Öffne <https://github.com/sunrisepoolstats/MarketApp/settings/pages>.
2. Unter **Build and deployment** bei **Source** «Deploy from a branch» wählen.
3. Bei **Branch** «main» und daneben «/ (root)» wählen, dann **Save**.
4. Nach ein bis zwei Minuten ist die App erreichbar unter <https://sunrisepoolstats.github.io/MarketApp/>.

Die Seite ist öffentlich, enthält aber keine Daten. Ohne deinen Schlüssel zeigt sie nur die Begrüssung.

## 2. Push-Meldungen einrichten (ntfy)

1. Installiere auf dem Handy die App **ntfy** (App Store oder Google Play, gratis, ohne Konto).
2. In ntfy auf **+** tippen und den Kanalnamen eingeben, den du von Claude erhalten hast (eine lange Zufallsfolge). Server: «ntfy.sh» lassen. **Subscribe** tippen.
3. Öffne am Computer <https://github.com/sunrisepoolstats/marketapp-data/settings/secrets/actions>.
4. **New repository secret** klicken.
   - Name: `NTFY_TOPIC`
   - Secret: derselbe Kanalname wie im Handy
5. **Add secret** klicken.

Wer den Kanalnamen kennt, könnte die Meldungen mitlesen. Deshalb ist er lang und zufällig, und die Meldungen enthalten nur Titel und Regel, keine Beträge. Gib ihn nicht weiter.

## 3. Ersten Prüflauf starten

Der Prüflauf läuft automatisch Montag bis Freitag um 23:30 Uhr (Winterzeit; im Sommer 00:30 Uhr), nach Börsenschluss in New York. Den ersten Lauf startest du von Hand:

1. Öffne <https://github.com/sunrisepoolstats/marketapp-data/actions>.
2. Links **Täglicher Prüflauf** wählen, rechts **Run workflow** und nochmals **Run workflow** klicken.
3. Nach ein bis zwei Minuten erscheint ein grüner Haken. Ein Klick auf den Lauf und dann auf **check** zeigt das Protokoll. Zeilen mit «Hinweis:» nennen Titel, deren Kurs nicht geladen werden konnte oder deren Börsenkürzel nicht passt. Diese Kürzel korrigierst du später in der App (Titel anklicken, **Korrigieren**, Feld «Kürzel bei Yahoo Finance»).

Falls GitHub fragt, ob Workflows aktiviert werden sollen, bestätige das.

## 4. Zugriffsschlüssel erstellen

Der Schlüssel erlaubt der App, deine Daten im privaten Repository zu lesen und zu ändern, und sonst nichts.

1. Öffne <https://github.com/settings/personal-access-tokens/new>.
2. **Token name:** `MarketApp`
3. **Expiration:** «Custom» und ein Datum in einem Jahr (danach einfach einen neuen erstellen).
4. **Repository access:** «Only select repositories» und **marketapp-data** auswählen.
5. **Permissions** → **Repository permissions** → **Contents** auf «Read and write» stellen. Alles andere so lassen.
6. Ganz unten **Generate token** klicken und den Schlüssel (beginnt mit `github_pat_`) kopieren. GitHub zeigt ihn nur einmal.

## 5. App öffnen und verbinden

1. Öffne <https://sunrisepoolstats.github.io/MarketApp/> und klicke **Verbindung einrichten**.
2. Konto `sunrisepoolstats` und Repository `marketapp-data` sind schon eingetragen. Füge den Schlüssel ein und klicke **Speichern und verbinden**.
3. Auf dem Handy dasselbe. Tipp: im Browser «Zum Home-Bildschirm hinzufügen», dann öffnet sich die App wie eine normale App.

Der Schlüssel bleibt nur in diesem Browser. Wenn ein Gerät verloren geht: unter <https://github.com/settings/personal-access-tokens> den Schlüssel löschen und einen neuen erstellen.

## 6. Regeln erfassen

Unter **Regeln** legst du deine Strategie fest, zum Beispiel:

- Nachkauf: «Kurs unter Einstand (Stufen)» mit 10, 20 und Tranche 500 CHF
- Verkauf: «Trailing-Stop» 25 %
- Depot: «Maximales Gewicht» 10 % und «Maximale Anzahl Trades» 4 pro Monat

Regeln gelten ab dem nächsten Prüflauf. Jede Änderung steht im Journal.

## Im Alltag

- **Push kommt:** App öffnen, Signal ansehen, entscheiden. Wenn du handelst: zuerst bei der Bank ausführen, dann in der App **Trade erfassen** und die Checkliste ausfüllen. Stückzahl und Einstand werden automatisch nachgeführt.
- **Spontane Idee:** Trade trotzdem erfassen, «Keine Regel» wählen. Er wird als Regelbruch markiert und zählt in der Auswertung.
- **Abspaltung, Split, Gratisaktien:** Titel anklicken, **Korrigieren**, Grund angeben.
- **Etwa vierteljährlich:** Depot in der App mit den Auszügen von Swissquote und Migros Bank vergleichen.

## Wenn etwas nicht geht

| Problem | Lösung |
| --- | --- |
| «Der Zugriffsschlüssel ist ungültig oder abgelaufen» | Neuen Schlüssel erstellen (Schritt 4) und unter ⚙︎ eingeben |
| «Daten-Repository nicht gefunden» | Beim Schlüssel prüfen, ob **marketapp-data** ausgewählt und Contents auf «Read and write» steht |
| Titel zeigt «kein Kurs» | Börsenkürzel prüfen: auf <https://finance.yahoo.com> den Titel suchen und das Kürzel mit Endung übernehmen (z.B. `.AX` Australien, `.TO` Toronto, `.L` London) |
| Keine Push-Meldung | In ntfy denselben Kanalnamen wie im Secret `NTFY_TOPIC`? Push kommt nur, wenn eine Regel **neu** auslöst |
| Prüflauf rot | Im Daten-Repository unter **Actions** den Lauf öffnen und Claude die Fehlermeldung zeigen |
