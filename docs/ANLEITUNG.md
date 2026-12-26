# MarketApp einrichten

Diese Anleitung führt einmalig durch die Einrichtung. Du brauchst dafür etwa 20 Minuten, einen Computer mit Browser und dein Handy. Programmieren musst du nichts.

Überblick:

1. App veröffentlichen (GitHub Pages einschalten)
2. Push-Meldungen einrichten (ntfy)
3. Ersten Prüflauf starten
4. Zugriffsschlüssel erstellen
5. App öffnen und verbinden
6. Regeln erfassen
7. Chat mit Claude einrichten (optional, für Analyse und Regel-Assistent)
8. Depots aufteilen (optional)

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

Der Prüflauf läuft automatisch Montag bis Freitag um 23:30 Uhr (Winterzeit; im Sommer 00:30 Uhr), nach Börsenschluss in New York. Die Push-Meldung dazu kommt am nächsten Tag um 12:00 Uhr (ein Lauf, den du von Hand startest, meldet sich sofort). Den ersten Lauf startest du von Hand:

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
3. Auf dem Handy musst du nichts abtippen: am Computer unter ⚙︎ **Auf ein anderes Gerät übertragen** → **QR-Code anzeigen**. Auf dem Handy die App öffnen, **QR-Code scannen** tippen, die Kamera auf den Bildschirm richten und den Code eintippen, der unter dem QR-Code steht. Das überträgt auch den Claude-Schlüssel (Schritt 7), falls er am Computer schon eingetragen ist.
4. Tipp: auf dem Handy im Browser «Zum Home-Bildschirm hinzufügen», dann öffnet sich die App wie eine normale App. Mach die Übertragung am besten erst danach und direkt in der Home-Bildschirm-App, weil sie auf dem iPhone ihren eigenen Speicher hat.

**Wie sicher ist die Übertragung?** Der QR-Code enthält die Schlüssel nur verschlüsselt. Entschlüsseln kann sie nur, wer auch den 8-stelligen Code vom Bildschirm kennt. Es läuft nichts über einen fremden Server, der QR-Code verschwindet nach 90 Sekunden und ist nach 5 Minuten ungültig. Trotzdem: kein Bildschirmfoto machen und den Code niemandem schicken.

Der Schlüssel bleibt nur in diesem Browser. Wenn ein Gerät verloren geht: unter <https://github.com/settings/personal-access-tokens> den Schlüssel löschen und einen neuen erstellen.

## 6. Regeln erfassen

Unter **Regeln** legst du deine Strategie fest, zum Beispiel:

- Nachkauf: «Kurs unter Einstand (Stufen)» mit 10, 20 und Tranche 500 CHF
- Verkauf: «Trailing-Stop» 25 %
- Depot: «Maximales Gewicht» 10 % und «Maximale Anzahl Trades» 4 pro Monat

Regeln gelten ab dem nächsten Prüflauf. Jede Änderung steht im Journal.

Hast du mehrere Depots (Schritt 8), kannst du eine Regel auf einzelne Depots beschränken, z.B. einen engeren Stop-Loss nur im spekulativen Depot.

Lieber im Gespräch? Der **Regel-Assistent** im Chat (Schritt 7) fragt nach deiner Strategie und schlägt passende Regeln vor. Gespeichert wird nur, was du mit **Übernehmen** bestätigst.

## 7. Chat mit Claude einrichten

Der Chat hat zwei Arten von Gesprächen:

- **Analyse:** Fragen zu deinem Depot, zu einzelnen Titeln und zu aktuellen Nachrichten. Der Chat sucht bei Bedarf im Web und zeigt seine Quellen.
- **Regel-Assistent:** Du beschreibst in eigenen Worten, wie du handeln willst. Der Assistent fragt nach und schlägt Regeln vor. Jeder Vorschlag erscheint als Karte mit **Übernehmen**, **Anpassen** oder **Verwerfen**.

Der Chat entscheidet nichts und ändert nichts ohne dich. Der tägliche Prüflauf rechnet weiterhin nur mit deinen gespeicherten Regeln.

Dafür brauchst du einen eigenen Schlüssel für die Claude-Schnittstelle von Anthropic. Das ist ein separates Konto, nicht dein Claude-Abo. Abgerechnet wird nach Verbrauch.

**Konto und Guthaben**

1. Öffne <https://platform.claude.com/> und melde dich an oder erstelle ein Konto (mit deiner E-Mail-Adresse).
2. Unter **Settings → Billing** eine Zahlungsmethode hinterlegen und Guthaben kaufen. Für den Anfang reichen 5 bis 10 US-Dollar gut.
3. Empfohlen: unter **Settings → Limits** eine Monatsgrenze setzen, z.B. 20 US-Dollar. Dann kann nie mehr verbraucht werden.

**Schlüssel erstellen**

4. Öffne <https://platform.claude.com/keys/api-keys> und klicke **Create key**. Falls ein Fenster andere Verbindungsarten anbietet, wähle **Continue with an API key** (oder «Somewhere else»).
5. Name: `MarketApp`. Ablauf (Expires): z.B. ein Jahr. Den Rest so lassen.
6. Den Schlüssel (beginnt mit `sk-ant-`) sofort kopieren. Er wird nur einmal angezeigt.

**In der App eintragen**

7. In der App auf ⚙︎ (Einstellungen) gehen, im Abschnitt **Chat mit Claude** den Schlüssel einfügen und **Verbindung testen** klicken. Der Test kostet nichts.
8. Fürs Handy: am Computer unter ⚙︎ **Auf ein anderes Gerät übertragen** den QR-Code anzeigen und auf dem Handy scannen (siehe Schritt 5). So musst du den Schlüssel nicht abtippen.

Der Schlüssel bleibt nur im Browser des jeweiligen Geräts und geht nur an Anthropic, nie in eines der Repositorys. Geht ein Gerät verloren: auf <https://platform.claude.com/keys/api-keys> den Schlüssel löschen und einen neuen erstellen.

**Was der Chat sieht und was er kostet**

- Beim Start eines Gesprächs bekommt der Chat deine Depots, Positionen, Kurse, Regeln, Watchlist und die letzten Journaleinträge. Diese Daten gehen dafür an Anthropic.
- Eine Frage ohne Websuche kostet meist wenige Rappen, mit Websuche etwa 5 bis 20 Rappen (eine Websuche kostet 1 US-Cent plus das Lesen der Treffer). Jedes Gespräch zeigt oben seine bisherigen Kosten.
- In den Einstellungen wählst du das Modell: **Claude Opus 5.5** (Standard, beste Qualität) oder **Claude Sonnet 5.5** (etwa halb so teuer). Dort legst du auch fest, wie viele Websuchen eine Antwort höchstens machen darf.
- Gespräche werden im privaten Daten-Repository unter `chats/` gespeichert, damit du sie auf allen Geräten siehst.
- Ein Gespräch arbeitet mit dem Datenstand von seinem Start. Nach neuen Trades oder einem neuen Prüflauf lohnt sich ein neues Gespräch.

## 8. Depots aufteilen

Am Anfang liegen alle Positionen im **Hauptdepot**. Unter **Depots** kannst du:

1. Beim Hauptdepot **Bearbeiten** klicken und Bank und Zweck eintragen (z.B. «Swissquote», «Langfristig»).
2. Mit **Neues Depot** weitere anlegen, z.B. «Migros Bank» mit Zweck «Rohstoffe». Der Zweck ist frei wählbar; gleiche Zwecke werden zusammengezählt.
3. Positionen verschieben: unter **Depots** den Titel anklicken, **Korrigieren**, unter **Depot** das neue Depot wählen und als Grund z.B. «Liegt bei der Migros Bank» angeben.

Danach stehen oben auf den Seiten Knöpfe für **Alle** oder ein einzelnes Depot. Unter **Depots → Depots vergleichen und verwalten** siehst du die Summen nach Depot, nach Bank und nach Zweck; ein Klick auf einen Namen filtert danach. Liegt derselbe Titel in zwei Depots, sind es zwei getrennte Positionen mit eigenem Einstand.

### Startkurs oder Einstand

Jede Position hat einen **Startkurs**: den Schlusskurs an einem Stichtag. Für bestehende Positionen setzt die App ihn beim ersten Öffnen automatisch (letzter Schlusskurs), für neue Titel spätestens mit dem nächsten Prüflauf. Den **Einstand** (echter Kaufpreis) und das Kaufdatum trägst du nur ein, wenn du sie kennst.

Pro Depot wählst du unter **Depots → Bearbeiten → Basis für G/V und Regeln**:

- **Startkurs (Neustart, Standard):** Gewinn/Verlust, Nachkauf-Stufen, Stop-Loss und Gewinnziel zählen ab dem Stichtag. Der Trailing-Stop zählt den Höchstkurs ab dem Stichtag.
- **Einstand:** es zählt der Einstand, wo er bekannt ist. Fehlt er, nimmt die App automatisch den Startkurs.

### Barbestand (freier Investitionsbetrag)

Unter **Depots → Bearbeiten** trägst du pro Depot den **Barbestand** in CHF ein, also den Betrag, der frei investierbar ist (leer = nicht erfasst). Erfasste Käufe ziehen ihn ab, Verkäufe und Dividenden zählen ihn dazu. Die Startseite zeigt ihn als «Freies Geld», das Gewicht pro Titel rechnet ihn zum Depotwert, und Kauf- und Nachkaufsignale sagen, ob er für die Tranche reicht. Gleiche ihn ab und zu mit dem Bankauszug ab.

### Dividenden

Kommt eine Dividende, tippst du auf **Dividende erfassen** (unter **Depots**, **Freies Geld**, im Journal oder beim Titel). Du gibst Depot, Titel und den **gutgeschriebenen Betrag in CHF** laut Bankbeleg ein, also nach Quellensteuer. Die Quellensteuer kannst du zusätzlich eintragen, damit du sie für die Steuererklärung beisammen hast.

- Der Betrag zählt zum Barbestand des Depots (falls erfasst).
- Er landet zusätzlich bei **Dividenden zum Reinvestieren**. Der nächste Kauf im selben Depot baut diesen Betrag ab, das Journal zeigt beim Kauf «davon Dividenden reinvestiert». Den Wert kannst du unter **Depots → Bearbeiten** von Hand korrigieren.
- Die Seite **Freies Geld** zeigt die Dividenden des laufenden Jahres, die Depot-Seite die Summe pro Depot, Bank und Zweck. Kauf- und Nachkaufsignale nennen den Betrag, der noch zum Reinvestieren bereitliegt.

Mit **Neustart ab heute** setzt du den Startkurs neu: für eine Position im Fenster **Korrigieren**, für ein ganzes Depot unter **Depots → Bearbeiten**. Einstand und Kaufdatum bleiben dabei gespeichert.

## 9. Rangliste und wöchentliche Websuche

Unter **Rangliste** ordnet die App alle Kaufkandidaten und Positionen nach Punkten (0 bis 100): Platz im Depot, Kurs-Situation, Analysten und News, These. Mit den Reglern stellst du ein, wie stark jeder Faktor zählt; «Speichern» hält die Änderung im Journal fest.

Den Faktor «Analysten und News» liefert eine Websuche mit Claude, einmal pro Woche am Sonntagabend. Sie läuft als geplante Aufgabe im Claude-Projekt «Market» über dein Claude-Abo. Ein API-Schlüssel ist dafür nicht nötig, die Suche zählt aber zum Nutzungslimit des Abos. Das Ergebnis speichert der Workflow **Analysten und News speichern** im Daten-Repository.

Durchsucht werden nicht jede Woche alle Titel, sondern nur die obersten 6 der Kauf- und der Verkaufsliste, Titel mit einem Signal und Titel, deren letzte Suche 4 Wochen oder älter ist. So hat jeder Titel spätestens nach 4 Wochen frische Daten. Anpassbar in `rules.json` unter `research` (`top`, `refreshDays`).

Fällt die Suche länger als 5 Wochen aus, ist der Faktor neutral. Das Datum der letzten Suche steht unten auf der Seite Rangliste.

## 10. Startseite und Signale

Die **Startseite** zeigt fünf Kacheln: Signale, Depots, Kaufideen, Freies Geld, Thesen und Termine. Ein Tipp auf die Kachel öffnet die Detailseite. Regeln, Journal, Auswertung, Chat und Einstellungen liegen unter **Mehr**.

| Farbe | Bedeutung | Beispiele |
| --- | --- | --- |
| Rot, **Dringend** | heute oder morgen handeln | Stop erreicht, Dividende gekürzt |
| Orange, **Einplanen** | in den nächsten Tagen entscheiden | Kaufsignal im Budget, Gewinnziel erreicht, Titel zu gross, Thesen-Check fällig |
| Blau, **Beobachten** | nichts zu tun | nahe an einer Regel, auf der Warteliste, gesperrt |
| Grau, **Zurückgestellt** | gelesen, später | siehe unten |

Watchlist-Titel erscheinen auch dann, wenn nur ihr Ziel-Depot gewählt ist.

Mit **Zurückstellen** wählst du, wann sich ein Signal wieder meldet:

- **Wenn es stärker wird** (nur Kaufsignale): sobald der Kurs nochmals um den gewählten Prozentsatz gefallen ist und die Kaufregel dann noch gilt, spätestens nach 60 Tagen.
- **Am Datum:** Dringende Signale ruhen höchstens 7 Tage.
- **Nicht umsetzen:** still, bis das Signal endet und später neu entsteht. In der Nähe der Schwelle gilt es noch nicht als beendet.

**Wieder anzeigen** hebt das Zurückstellen auf. Alles steht im Journal.

## Im Alltag

- **Push kommt:** App öffnen, Signal ansehen, entscheiden. Wenn du handelst: zuerst bei der Bank ausführen, dann in der App **Trade erfassen** und die Checkliste ausfüllen. Stückzahl und Einstand werden automatisch nachgeführt.
- **Dividende gutgeschrieben:** **Dividende erfassen**, Betrag laut Bankbeleg.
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
| Chat: «Schlüssel ungültig» | Schlüssel auf platform.claude.com prüfen oder neu erstellen (Schritt 7) |
| Chat: «Guthaben aufgebraucht» | Auf platform.claude.com unter Settings → Billing Guthaben aufladen |
| Chat: «Websuche ausgeschaltet» | Auf platform.claude.com unter Settings → Capabilities die Websuche (Web search) einschalten, oder in den Einstellungen der App «Websuchen pro Antwort» auf 0 setzen |
| Prüflauf rot | Im Daten-Repository unter **Actions** den Lauf öffnen und Claude die Fehlermeldung zeigen |
