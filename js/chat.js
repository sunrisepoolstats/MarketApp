// Chat mit Claude: Analyse und Regel-Assistent.
//
// - Der Claude-Schlüssel bleibt nur in diesem Browser (localStorage) und geht nur an api.anthropic.com.
// - Gespräche liegen im privaten Daten-Repository unter chats/ (pro Gespräch eine Datei).
// - Der Chat entscheidet nichts und ändert nichts selbst: Regeln schlägt er nur vor
//   (Werkzeug propose_rule im Format von rules.json); gespeichert wird erst, wenn du
//   den Vorschlag übernimmst. Der tägliche Prüflauf bleibt rein regelbasiert.
//
// Gesprächsformat (chats/<id>.json):
// {
//   id, mode: 'analyse' | 'regeln', context: { kind: 'general' } (später auch
//   { kind: 'position', symbol, depotId } oder { kind: 'watch', symbol }),
//   title, model, system (beim Start eingefroren: Datenstand + Anleitung),
//   messages: [...]  (Nachrichten genau so, wie sie an die API gingen; nur anhängen, nie ändern),
//   proposals: { <tool_use_id>: { kind: 'rule'|'position', status: 'open'|'accepted'|'rejected', ... , reported } },
//   toolsVersion: 1 (nur propose_rule) | 2 (zusätzlich propose_position); bleibt pro Gespräch gleich,
//   usage: { input, output, cacheRead, cacheWrite, searches, usd }, createdAt, updatedAt
// }

import { storageKey } from './profile.js';
import Anthropic from './vendor/anthropic-sdk.js';
import { store, newId, readExtra, writeExtra, todayIso } from './store.js';
import { esc, toast, formData, dateTime, chf, num, date } from './ui.js';
import { valuate, posKey, fxRate, dividendStats } from './engine/portfolio.js';
import { RULE_TYPES, GROUPS, STATUS_LABELS, ACTION_LABELS, describeRule, validateRule, parseSteps } from './engine/rules.js';

const SETTINGS_KEY = storageKey('marketapp.claude');
const INDEX = 'chats/index.json';

export const MODELS = {
  'claude-opus-5-5': { label: 'Claude Opus 5.5 (beste Qualität)', in: 4, out: 20 },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5 (etwa halb so teuer)', in: 2, out: 10 },
};
const DEFAULT_MODEL = 'claude-opus-5-5';
const SEARCH_USD = 0.01; // 10 USD pro 1000 Websuchen

export const MODES = {
  analyse: {
    label: 'Analyse',
    intro: 'Frag nach deinem Depot, einzelnen Titeln, Risiken oder aktuellen Nachrichten. Der Chat sucht bei Bedarf im Web und nennt seine Quellen.',
    starters: ['Wie ist mein Depot aufgestellt? Wo liegen Klumpenrisiken (Titel, Branche, Währung)?', 'Gibt es aktuelle Nachrichten zu meinen fünf grössten Positionen?', 'Welche Positionen liegen deutlich im Minus, und was ist der aktuelle Stand bei diesen Firmen?'],
  },
  regeln: {
    label: 'Regel-Assistent',
    intro: 'Beschreibe in eigenen Worten, wie du kaufen, nachkaufen und verkaufen willst. Der Assistent fragt nach und schlägt passende Regeln vor. Gespeichert wird nur, was du übernimmst.',
    starters: ['Hilf mir, eine Strategie für mein Depot festzulegen. Stell mir dazu ein paar Fragen.', 'Ich will Verluste früher begrenzen. Welche Regeln passen dazu?', 'Ich kaufe oft spontan nach. Wie kann ich das mit Regeln bremsen?'],
  },
};

/** Urteile beim Thesen-Check. */
export const THESIS_VERDICTS = { on_track: 'auf Kurs (halten)', delayed: 'verzögert (halten, kein Zukauf)', failed: 'gescheitert (verkaufen)' };

/** Vorbereiteter Auftrag für einen Thesen-Check (wird ins Eingabefeld gelegt, nicht automatisch gesendet). */
export function thesisCheckPrompt(pos) {
  return `Mach bitte den Thesen-Check für ${pos.symbol}${pos.name ? ` (${pos.name})` : ''}. Such im Web nach den neuesten Quartals- und Jahresberichten und Meldungen der Firma und prüf diese sechs Punkte, je mit Quelle und Datum:
1. Geld: Reicht die Liquidität für mehr als 12 Monate?
2. Verwässerung: Ist die Aktienanzahl im letzten Jahr um mehr als 20 % gestiegen?
3. Fortschritt: Welche Meilensteine wurden erreicht oder verpasst (Studien, Bewilligungen, Finanzierung, Abnahmeverträge, Produktion)?
4. Markt: Wie hat sich der Preis des wichtigsten Rohstoffs bzw. der Markt entwickelt?
5. Insider: Hat das Management Aktien gekauft oder verkauft?
6. Analysten: Haben sich Empfehlungen und Kursziele in den letzten 3 bis 6 Monaten klar verschoben?
Meine These: ${pos.thesis ? pos.thesis : '(noch keine erfasst, bitte hilf mir, eine in einem Satz mit 3 bis 4 messbaren Meilensteinen zu formulieren)'}
Schlag zum Schluss ein Urteil vor: auf Kurs, verzögert oder gescheitert. Der Horizont ist lang: Ein Quartal ohne Fortschritt heisst höchstens verzögert, gescheitert nur, wenn ein Ausstiegsgrund der These eingetreten ist. Ich entscheide selbst.`;
}

/** Startet ein Analyse-Gespräch zu einer Position, mit vorbereitetem Text im Eingabefeld. */
export function startPositionChat(pos, draft = '') {
  const n = newConversation('analyse', { kind: 'position', symbol: pos.symbol, depotId: pos.depotId });
  n.title = `Thesen-Check ${pos.symbol}`;
  n.draft = draft;
  conversations.set(n.id, n);
  location.hash = `#/chat/${n.id}`;
}

// ---------- Einstellungen ----------

export function loadClaudeSettings() {
  try {
    return { apiKey: '', model: DEFAULT_MODEL, maxSearches: 5, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { apiKey: '', model: DEFAULT_MODEL, maxSearches: 5 };
  }
}

export function saveClaudeSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

function client(apiKey) {
  // Direkter Aufruf aus dem Browser: der Schlüssel liegt nur hier und wird nur an Anthropic geschickt.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

/** Einstellungsbereich für den Claude-Schlüssel (in den Einstellungen eingebettet). */
export function viewChatSettings(el) {
  const s = loadClaudeSettings();
  el.innerHTML = `
    <h2>Chat mit Claude</h2>
    <p class="muted">Für den Chat brauchst du einen eigenen Schlüssel für die Claude-Schnittstelle (beginnt mit <code>sk-ant-</code>). Er wird nur in diesem Browser gespeichert und nur an Anthropic geschickt, nie ins Repository. Wie du ihn erstellst, steht in der <a href="https://github.com/sunrisepoolstats/MarketApp/blob/main/docs/ANLEITUNG.md#7-chat-mit-claude-einrichten" target="_blank" rel="noopener">Anleitung, Schritt 7</a>.</p>
    <form class="form" id="cf">
      <label>Claude-Schlüssel<input name="apiKey" type="password" autocomplete="off" placeholder="${s.apiKey ? 'gespeichert, zum Ändern neu eingeben' : 'sk-ant-…'}"></label>
      <div class="grid2">
        <label>Modell für neue Gespräche<select name="model">${Object.entries(MODELS).map(([k, m]) => `<option value="${k}" ${s.model === k ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>
        <label>Websuchen pro Antwort (höchstens)<input name="maxSearches" type="number" min="0" max="20" step="1" value="${esc(s.maxSearches)}"></label>
      </div>
      <p class="muted small">Kosten (Richtwerte): eine Frage ohne Websuche kostet meist wenige Rappen, mit Websuche etwa 5 bis 20 Rappen. Jedes Gespräch zeigt seine bisherigen Kosten. Im Claude-Konto kannst du eine Monatsgrenze setzen.</p>
      <p class="row-between"><button type="button" class="btn danger" id="cforget">Schlüssel vergessen</button><span><button type="button" class="btn" id="ctest">Verbindung testen</button> <button class="btn primary">Speichern</button></span></p>
    </form>`;
  const form = el.querySelector('#cf');
  const read = () => {
    const f = formData(form);
    return { ...s, apiKey: f.apiKey || s.apiKey, model: f.model, maxSearches: Math.max(0, Math.min(20, Number(f.maxSearches) || 0)) };
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    saveClaudeSettings(read());
    toast('Chat-Einstellungen gespeichert');
    viewChatSettings(el);
  };
  el.querySelector('#ctest').onclick = async (e) => {
    const next = read();
    if (!next.apiKey) return toast('Bitte zuerst den Schlüssel eingeben.', 'err');
    e.target.disabled = true;
    try {
      // Kostet nichts: fragt nur die Modellangaben ab.
      await client(next.apiKey).models.retrieve(next.model);
      saveClaudeSettings(next);
      toast('Verbindung zu Claude funktioniert. Schlüssel gespeichert.');
      viewChatSettings(el);
    } catch (err) {
      toast(apiErrorText(err), 'err');
    } finally {
      e.target.disabled = false;
    }
  };
  el.querySelector('#cforget').onclick = () => {
    saveClaudeSettings({ ...s, apiKey: '' });
    toast('Claude-Schlüssel aus diesem Browser gelöscht');
    viewChatSettings(el);
  };
}

function apiErrorText(err) {
  const msg = String(err?.error?.error?.message || err?.message || err);
  if (err instanceof Anthropic.AuthenticationError) return 'Der Claude-Schlüssel ist ungültig oder gelöscht. Bitte in den Einstellungen prüfen.';
  if (err instanceof Anthropic.PermissionDeniedError) return `Claude verweigert den Zugriff: ${msg}`;
  if (err instanceof Anthropic.RateLimitError) return 'Zu viele Anfragen in kurzer Zeit. Bitte eine Minute warten und nochmals senden.';
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(msg)) return 'Das Guthaben im Claude-Konto ist aufgebraucht. Unter platform.claude.com → Billing Guthaben aufladen.';
  if (err instanceof Anthropic.BadRequestError && /web search/i.test(msg)) return `Die Websuche ist im Claude-Konto ausgeschaltet (platform.claude.com → Settings → Capabilities). Details: ${msg}`;
  if (err instanceof Anthropic.InternalServerError || err?.status === 529) return 'Claude ist gerade überlastet. Bitte gleich nochmals versuchen.';
  if (err instanceof Anthropic.APIConnectionError) return 'Keine Verbindung zu Claude. Internetverbindung prüfen.';
  if (err instanceof Anthropic.APIError) return `Claude meldet einen Fehler (${err.status ?? '–'}): ${msg}`;
  return msg;
}

// ---------- Datenstand für den Systemtext ----------

function rnd(x, d = 2) {
  return x == null || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
}

/** Regeltypen als kompakte Beschreibung für Claude (aus RULE_TYPES erzeugt). */
function ruleCatalog() {
  return Object.entries(RULE_TYPES)
    .map(([key, t]) => {
      const params = t.params
        .map((p) => {
          let spec = p.type === 'select' ? `eins von ${p.options.map(([k, l]) => `"${k}" (${l})`).join(', ')}` : p.type === 'steps' ? 'Liste positiver Zahlen, z.B. [10, 20]' : p.type === 'text' ? 'Text' : 'Zahl';
          if (p.min != null) spec += `, min ${p.min}`;
          if (p.max != null) spec += `, max ${p.max}`;
          if (p.default != null) spec += `, Standard ${JSON.stringify(p.default)}`;
          return `    - ${p.key}: ${p.label}; ${spec}${p.required ? '; Pflicht' : ''}`;
        })
        .join('\n');
      return `- ${key} (Gruppe ${GROUPS[t.group]}): ${t.label}. ${t.help}${t.needsSymbols ? ' Braucht ausgewählte Titel (scope_all=false).' : ''}\n${params}`;
    })
    .join('\n');
}

function dataSnapshot(context) {
  const d = store.data;
  const { quotes = {}, fx = {} } = d.prices || {};
  const v = valuate(d.depot.positions, quotes, fx, d.depot.depots);
  const sig = d.signals?.items || [];
  const depotNames = new Map(d.depot.depots.map((x) => [x.id, x.name]));
  const inDepot = new Map();
  for (const dp of d.depot.depots) inDepot.set(dp.id, valuate(d.depot.positions.filter((p) => p.depotId === dp.id), quotes, fx, d.depot.depots));
  const weightInDepot = (r) => inDepot.get(r.depotId)?.rows.find((x) => x.symbol === r.symbol)?.weightPct;
  const signalText = (symbol, depotId) => {
    const it = sig.find((i) => i.symbol === symbol && (!depotId || !i.depotId || i.depotId === depotId));
    if (!it) return 'kein Signal';
    const parts = it.signals.map((s) => `${ACTION_LABELS[s.action] || s.action}: ${s.text}${s.state === 'near' ? ' (in der Nähe)' : ''}${s.blockedBy ? ` (gesperrt: ${s.blockedBy})` : ''}`);
    return `${STATUS_LABELS[it.status]}${parts.length ? ` – ${parts.join('; ')}` : ''}`;
  };
  const divOf = (id) => dividendStats(d.journal, { depotId: id, today: new Date().toISOString().slice(0, 10) });
  const depots = d.depot.depots.map((dp) => {
    const dv = inDepot.get(dp.id);
    return { id: dp.id, name: dp.name, bank: dp.bank || null, zweck: dp.purpose || null, notiz: dp.note || null, basis: dp.basis === 'cost' ? 'Einstand (wo bekannt)' : 'Startkurs (Neustart)', barbestandChf: dp.cashChf ?? 'nicht erfasst', dividendenZumReinvestierenChf: rnd(dp.dividendPoolChf || 0, 0), dividendenDiesesJahrChf: rnd(divOf(dp.id).yearChf, 0), dividenden12MonateChf: rnd(divOf(dp.id).last12mChf, 0), dividendenTotalChf: rnd(divOf(dp.id).totalChf, 0), wertChf: rnd(dv.totalChf, 0), basisChf: rnd(dv.costTotalChf, 0) };
  });
  const positions = v.rows.map((r) => {
    const q = quotes[r.symbol] || {};
    return {
      titel: r.symbol,
      name: r.name || null,
      typ: r.type || null,
      depot: depotNames.get(r.depotId),
      boersenkuerzel: r.yahoo,
      waehrung: r.currency,
      anzahl: r.shares,
      kurs: r.price,
      kursdatum: q.date || null,
      einstandskurs: r.costPrice ?? 'unbekannt',
      einstandChf: r.costChf ?? null,
      startkurs: r.startPrice ?? null,
      stichtag: r.startDate ?? null,
      basis: r.basisKind === 'cost' ? 'Einstand' : r.basisKind === 'start' ? 'Startkurs' : null,
      basiskurs: r.basisPrice ?? null,
      wertChf: rnd(r.valueChf, 0),
      gvProzentLokal: rnd(r.pnlPct, 1),
      gvProzentChf: rnd(r.pnlPctChf, 1),
      gewichtImDepotProzent: rnd(weightInDepot(r), 1),
      gewichtGesamtProzent: rnd(r.weightPct, 1),
      gd50: rnd(q.sma50, 4),
      gd200: rnd(q.sma200, 4),
      hoch52w: rnd(q.high52w, 4),
      gekauftAb: r.openedAt || null,
      ...(r.incomplete?.length ? { fehlt: r.incomplete } : {}),
      notiz: r.note || null,
      these: r.thesis || null,
      letzterThesenCheck: r.thesisCheckedAt || null,
      status: signalText(r.symbol, r.depotId),
    };
  });
  const watch = (d.watchlist.items || []).map((w) => ({ titel: w.symbol, name: w.name, waehrung: w.currency, kurs: quotes[w.symbol]?.close ?? null, einstiegsmarke: w.entryPrice ?? null, kaufgrund: w.reason || null, status: signalText(w.symbol, null) }));
  const rules = d.rules.rules.map((r) => ({ id: r.id, aktiv: r.enabled, beschreibung: describeRule(r, d.depot.depots), regel: { type: r.type, scope: r.scope, params: r.params }, begruendung: r.note || null }));
  const journal = [...d.journal.entries]
    .sort((a, b) => (b.at || b.date).localeCompare(a.at || a.date))
    .slice(0, 20)
    .map((e) =>
      e.kind === 'trade'
        ? `${e.date} Trade ${e.side === 'buy' ? 'Kauf' : 'Verkauf'} ${e.shares} ${e.symbol}${e.depotId ? ` (${depotNames.get(e.depotId) || e.depotId})` : ''} zu ${e.price} ${e.currency}; ${e.ruleBreak ? 'REGELBRUCH (ohne Regel)' : `Regel: ${e.ruleText}`}; Stimmung: ${e.checklist?.mood}; Grund: ${e.checklist?.reason}`
        : e.kind === 'rule_change'
          ? `${e.date} Regel ${e.action}: ${e.summary}`
          : e.kind === 'thesis_check'
          ? `${e.date} Thesen-Check ${e.symbol}${e.depotId ? ` (${depotNames.get(e.depotId) || e.depotId})` : ''}: ${THESIS_VERDICTS[e.verdict] || e.verdict}${e.note ? ` – ${e.note}` : ''}`
          : `${e.date} ${e.kind}: ${e.reason || e.summary || e.text || ''}`,
    );

  let focus = '';
  if (context?.kind === 'position') focus = `\nDieses Gespräch dreht sich um die Position ${context.symbol} im Depot «${depotNames.get(context.depotId) || context.depotId}». Bleib bei diesem Titel, ausser du wirst nach anderem gefragt.\n`;
  if (context?.kind === 'watch') focus = `\nDieses Gespräch dreht sich um ${context.symbol} (Watchlist oder neues Themenfeld). Bleib bei diesem Thema, ausser du wirst nach anderem gefragt.\n`;

  return `${focus}
<datenstand datum="${todayIso()}" letzter_prueflauf="${d.signals?.runAt || 'noch keiner'}" kurse_vom="${d.prices?.asOf || 'unbekannt'}">
Beträge in CHF sind mit den Wechselkursen des letzten Prüflaufs umgerechnet. Kurse sind Tagesschlusskurse in Originalwährung.
Depotwert total CHF ${chf(v.totalChf)}, Basis total CHF ${chf(v.costTotalChf)} (Startkurs bzw. Einstand je nach Depot).

<depots>
${JSON.stringify(depots, null, 1)}
</depots>

<positionen>
${JSON.stringify(positions, null, 1)}
</positionen>

<watchlist>
${JSON.stringify(watch, null, 1)}
</watchlist>

<regeln>
${rules.length ? JSON.stringify(rules, null, 1) : 'Noch keine Regeln erfasst.'}
</regeln>

<journal_letzte_eintraege>
${journal.join('\n') || 'Noch keine Einträge.'}
</journal_letzte_eintraege>
</datenstand>`;
}

function systemPrompt(mode, context) {
  const common = `Du bist der Chat-Assistent in MarketApp, einer privaten App für ein eigenes Aktiendepot. Die App kennt die Positionen und prüft sie jeden Abend gegen Regeln, die der Nutzer selbst festgelegt hat. Ziel der App ist Disziplin: Der Nutzer fühlt sich beim Kaufen und Verkaufen undiszipliniert und will sich an eine klare Strategie halten. Kernfragen sind der richtige Zeitpunkt für Kauf, Nachkauf und Verkauf.

So arbeitest du:
- Schreib auf Deutsch in Schweizer Rechtschreibung (ss statt ß), per du, klar und ohne Fachjargon. Erkläre Fachbegriffe kurz, wenn du sie brauchst.
- Antworte knapp und strukturiert. Kurze Absätze, Listen nur wo sie helfen.
- Stütze dich auf den Datenstand unten. Für aktuelle Nachrichten, Geschäftszahlen oder Ereignisse nach dem Datenstand nutze die Websuche und nenne die Quellen. Trenne Fakten, Einschätzungen und Unsicherheit klar. Erfinde keine Zahlen.
- Du entscheidest nichts und änderst nichts selbst. Die App führt keine Trades aus. Der tägliche Prüflauf rechnet nur mit den gespeicherten Regeln, nicht mit dir.
- Regeln kannst du nur vorschlagen, mit dem Werkzeug propose_rule. Der Nutzer sieht jeden Vorschlag als Karte und entscheidet selbst, ob er ihn übernimmt, anpasst oder verwirft. Sag nie, eine Regel sei gespeichert, bevor eine Notiz der App das bestätigt. Notizen der App stehen in Nachrichten, die mit [Notiz der App] beginnen.
- Positionen erfassen oder korrigieren (z.B. Bestandestitel, die noch fehlen, oder fehlende Einstandswerte) kannst du nur vorschlagen, mit dem Werkzeug propose_position. Auch das bestätigt der Nutzer selbst; es wird als Korrektur im Journal festgehalten, nicht als Trade. Fehlen Angaben, hilf beim Ermitteln: Börsenkürzel bei Yahoo Finance (mit Endung wie .SW, .AX, .TO, .L), Währung, historischer Schlusskurs und Wechselkurs zum Kaufdatum per Websuche. Frag nach, was nur der Nutzer wissen kann (Anzahl, Kaufdatum, Bank/Depot). Schreib im Feld assumptions offen, welche Werte geschätzt sind und woher sie stammen. Fehlt etwas, das niemand weiss, darfst du die Position trotzdem ohne diesen Wert vorschlagen: die App markiert sie als «unvollständig» und lässt fehlende Werte aus Summen und Regeln weg. Nur Kürzel, Depot und Währung sind Pflicht. Jede Position hat einen Startkurs (Schlusskurs am Stichtag, «Neustart») und, falls bekannt, einen Einstand. Pro Depot ist eingestellt, welcher davon die Basis für G/V und die Regeln (Stufen, Stop-Loss, Gewinnziel) ist; ohne bekannten Einstand gilt immer der Startkurs. Ein unbekannter Einstand ist kein Fehler, dräng nicht darauf. Pro Depot kann ein Barbestand (frei investierbarer Betrag, CHF) erfasst sein; Käufe ziehen ihn ab, Verkäufe und Dividenden zählen dazu. Berücksichtige ihn bei Kauf- und Nachkauffragen. Dividenden erfasst der Nutzer selbst im Journal (netto in CHF); pro Depot siehst du die Summen und den Betrag «Dividenden zum Reinvestieren» (erhaltene, noch nicht wieder angelegte Dividenden, ein Kauf im Depot baut ihn ab).
- Pro Aufruf von propose_rule genau eine Regel. Nutze nur die Regeltypen aus dem Katalog. Wenn ein Wunsch damit nicht abbildbar ist, sag das offen und schlag die nächstbeste Regel vor.
- Wer Geld anlegt, trägt das Risiko selbst. Du darfst klar Stellung nehmen und Schwächen der Strategie oder einzelner Positionen benennen, aber stelle Einschätzungen nicht als sichere Prognosen dar.

Regelformat (rules.json): { type, enabled, scope, params, note }. scope ist { all: true } oder { symbols: [Titelkürzel] }, optional mit depotIds: [Depot-Ids] (dann gilt die Regel nur für Positionen in diesen Depots, nicht für die Watchlist). Ein Titel steht auf «beobachten», wenn er höchstens 5 % von einer Auslöseschwelle entfernt ist oder ein Kaufsignal gesperrt ist. «Maximales Gewicht» rechnet mit dem Anteil am eigenen Depot.

Regelkatalog:
${ruleCatalog()}`;

  const modeText =
    mode === 'regeln'
      ? `Modus: Regel-Assistent. Hilf, die eigene Strategie festzulegen und in Regeln zu übersetzen.
- Kläre zuerst Ziel, Anlagehorizont, Umgang mit Verlusten und wie die Depots gedacht sind (Zweck je Depot). Stell pro Nachricht höchstens zwei Fragen.
- Fasse die Strategie in eigenen Worten zusammen, bevor du Regeln vorschlägst, und lass sie bestätigen.
- Schlag dann Regeln einzeln mit propose_rule vor, jeweils mit einer kurzen Begründung in der Sprache des Nutzers im Feld note. Achte auf Widersprüche (z.B. Nachkauf-Stufen unterhalb eines Stop-Loss) und weise darauf hin.
- Bestehende Regeln änderst du, indem du mit replaces_rule_id einen Ersatz vorschlägst.`
      : `Modus: Analyse. Hilf, das Depot und einzelne Titel zu verstehen: Aufstellung, Klumpenrisiken (Titel, Branche, Land, Währung), Entwicklung, Nachrichten, Bewertung, und was die eigenen Regeln dazu sagen.
- Wenn sich aus der Analyse eine sinnvolle Regel ergibt, darfst du sie mit propose_rule vorschlagen; für eine ganze Strategie empfiehl den Regel-Assistenten.`;

  return `${common}\n\n${modeText}`;
}

// ---------- Werkzeuge ----------

const POSITION_TOOL = {
  name: 'propose_position',
  description:
    'Schlägt dem Nutzer vor, eine Position zu erfassen (action add, z.B. Bestandestitel) oder eine bestehende zu korrigieren (action update). Die App zeigt den Vorschlag als Karte; der Nutzer übernimmt, passt an oder verwirft ihn. Gespeichert wird nur nach Bestätigung, als Korrektur im Journal (kein Trade). Genau eine Position pro Aufruf. Bei update nur die Felder angeben, die sich ändern.',
  eager_input_streaming: true,
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'update'], description: 'add = neue Position, update = bestehende Position im selben Depot korrigieren' },
      depot_id: { type: 'string', description: 'Depot-Id aus dem Datenstand' },
      symbol: { type: 'string', description: 'Titelkürzel wie in der App, z.B. NESN' },
      yahoo: { type: 'string', description: 'Börsenkürzel bei Yahoo Finance, z.B. NESN.SW' },
      name: { type: 'string' },
      type: { type: 'string', enum: ['Aktie', 'ETF', 'Fonds', 'Andere'] },
      currency: { type: 'string', description: 'Handelswährung, 3 Buchstaben, z.B. CHF' },
      shares: { type: 'number', description: 'Anzahl Stück' },
      cost_price: { type: 'number', description: 'Einstandskurs pro Stück in Handelswährung' },
      cost_chf: { type: 'number', description: 'Einstand total in CHF (mit Wechselkurs zum Kaufzeitpunkt), falls bekannt oder geschätzt' },
      opened_at: { type: 'string', description: 'Kaufdatum YYYY-MM-DD, falls bekannt' },
      note: { type: 'string', description: 'Notiz zur Position' },
      reason: { type: 'string', description: 'Grund fürs Journal, z.B. «Bestand Swissquote erfasst»' },
      assumptions: { type: 'string', description: 'Welche Werte geschätzt sind und woher sie stammen' },
    },
    required: ['action', 'depot_id', 'symbol', 'reason'],
  },
};

function tools(maxSearches, version = 1) {
  const list = [
    {
      name: 'propose_rule',
      description:
        'Schlägt dem Nutzer eine Regel für den Regel-Editor vor. Die App zeigt den Vorschlag als Karte; der Nutzer übernimmt, passt an oder verwirft ihn. Nichts wird ohne seine Bestätigung gespeichert. Genau eine Regel pro Aufruf.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: Object.keys(RULE_TYPES), description: 'Regeltyp aus dem Katalog' },
          scope_all: { type: 'boolean', description: 'true = gilt für alle Titel; false = nur für symbols' },
          symbols: { type: 'array', items: { type: 'string' }, description: 'Titelkürzel wie in der App (z.B. NVDA), wenn scope_all false ist' },
          depot_ids: { type: 'array', items: { type: 'string' }, description: 'Optional: nur in diesen Depots (Depot-Ids aus dem Datenstand)' },
          params: { type: 'object', description: 'Werte gemäss Regelkatalog, z.B. {"pct": 20}' },
          note: { type: 'string', description: 'Begründung der Regel in einem oder zwei Sätzen, aus Sicht des Nutzers' },
          replaces_rule_id: { type: 'string', description: 'Optional: Id einer bestehenden Regel, die ersetzt werden soll' },
        },
        required: ['type', 'scope_all', 'params', 'note'],
      },
    },
  ];
  if (version >= 2) list.push(POSITION_TOOL);
  if (maxSearches > 0) list.push({ type: 'web_search_20260318', name: 'web_search', max_uses: maxSearches, user_location: { type: 'approximate', country: 'CH', timezone: 'Europe/Zurich' } });
  return list;
}

/** Wandelt die Eingabe von propose_rule in eine Regel um und prüft sie. */
export function ruleFromProposal(input, depotList = []) {
  const errors = [];
  if (!input || typeof input !== 'object') return { errors: ['Leere Eingabe.'] };
  const def = RULE_TYPES[input.type];
  if (!def) return { errors: [`Unbekannter Regeltyp «${input.type}».`] };
  const params = {};
  const raw = input.params && typeof input.params === 'object' ? input.params : {};
  for (const p of def.params) {
    let v = raw[p.key] ?? p.default ?? null;
    if (p.type === 'number') v = v == null || v === '' ? null : Number(v);
    else if (p.type === 'steps') v = parseSteps(v);
    else if (p.type === 'text') v = v == null ? '' : String(v);
    else if (p.type === 'select') {
      v = v == null ? null : String(v);
      if (v != null && !p.options.some(([k]) => k === v)) errors.push(`${p.label}: «${v}» ist keine erlaubte Auswahl (${p.options.map(([k]) => k).join(', ')}).`);
    }
    params[p.key] = v;
  }
  const unknown = Object.keys(raw).filter((k) => !def.params.some((p) => p.key === k));
  if (unknown.length) errors.push(`Unbekannte Werte für ${input.type}: ${unknown.join(', ')}.`);
  const scope = input.scope_all ? { all: true } : { symbols: (input.symbols || []).map((s) => String(s).toUpperCase()) };
  if (Array.isArray(input.depot_ids) && input.depot_ids.length) {
    const bad = input.depot_ids.filter((id) => !depotList.some((x) => x.id === id));
    if (bad.length) errors.push(`Unbekannte Depot-Ids: ${bad.join(', ')}.`);
    scope.depotIds = input.depot_ids;
  }
  const rule = { type: input.type, enabled: true, scope, params, note: String(input.note || '') };
  errors.push(...validateRule(rule));
  return { rule, errors, replaces: input.replaces_rule_id || null };
}

const POS_FIELDS = { yahoo: 'yahoo', name: 'name', type: 'type', currency: 'currency', shares: 'shares', cost_price: 'costPrice', cost_chf: 'costChf', opened_at: 'openedAt', note: 'note' };

/**
 * Wandelt die Eingabe von propose_position in eine Position um und prüft sie.
 * Rückgabe: { key (bestehende Position oder null), after, before, errors, reason, assumptions, estimatedChf }
 */
export function positionFromProposal(input, depot, fx = {}) {
  const errors = [];
  if (!input || typeof input !== 'object') return { errors: ['Leere Eingabe.'] };
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const dp = depot.depots.find((x) => x.id === input.depot_id);
  if (!dp) errors.push(`Unbekannte Depot-Id «${input.depot_id}». Verfügbar: ${depot.depots.map((x) => `${x.id} (${x.name})`).join(', ')}.`);
  if (!symbol) errors.push('Kürzel fehlt.');
  if (!String(input.reason || '').trim()) errors.push('Grund fürs Journal fehlt.');
  const existing = depot.positions.find((p) => p.symbol === symbol && p.depotId === input.depot_id) || null;
  if (input.action === 'add' && existing) errors.push(`${symbol} ist in diesem Depot schon vorhanden; verwende action update.`);
  if (input.action === 'update' && !existing) errors.push(`${symbol} gibt es in diesem Depot nicht; verwende action add.`);
  if (!['add', 'update'].includes(input.action)) errors.push('action muss add oder update sein.');
  const changes = {};
  for (const [k, f] of Object.entries(POS_FIELDS)) if (input[k] !== undefined && input[k] !== null && input[k] !== '') changes[f] = input[k];
  for (const f of ['shares', 'costPrice', 'costChf']) {
    if (changes[f] === undefined) continue;
    changes[f] = Number(changes[f]);
    if (!Number.isFinite(changes[f]) || changes[f] < 0) errors.push(`${f} muss eine Zahl ab 0 sein.`);
  }
  if (changes.currency) {
    changes.currency = String(changes.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(changes.currency)) errors.push('Währung muss aus drei Buchstaben bestehen.');
  }
  if (changes.openedAt && !/^\d{4}-\d{2}-\d{2}$/.test(changes.openedAt)) errors.push('opened_at muss YYYY-MM-DD sein.');
  if (changes.type && !['Aktie', 'ETF', 'Fonds', 'Andere'].includes(changes.type)) errors.push('type muss Aktie, ETF, Fonds oder Andere sein.');
  const base = existing || { symbol, depotId: input.depot_id, yahoo: '', name: '', type: 'Aktie', currency: '', shares: null, costPrice: null, costChf: null, openedAt: null, note: '' };
  const after = { ...base, ...changes, symbol, depotId: input.depot_id };
  // Unvollständige Positionen sind erlaubt (in der App als «unvollständig» markiert); nur die Währung muss stimmen.
  if (input.action === 'add') {
    if (!after.yahoo) after.yahoo = symbol;
    if (!after.currency) errors.push('Währung fehlt.');
  }
  if (input.action === 'update' && Object.keys(changes).length === 0) errors.push('Keine Änderung angegeben.');
  let estimatedChf = false;
  // Einstand in CHF fehlt, aber Anzahl oder Einstandskurs ändern sich: mit heutigem Kurs schätzen (auf der Karte markiert).
  if (changes.costChf === undefined && (input.action === 'add' || changes.shares !== undefined || changes.costPrice !== undefined)) {
    const rate = fxRate(fx, after.currency);
    if (rate && after.shares != null && after.costPrice != null) {
      after.costChf = Math.round(after.shares * after.costPrice * rate * 100) / 100;
      estimatedChf = true;
    }
  }
  return { key: existing ? posKey(existing) : null, before: existing, after, errors, reason: String(input.reason || ''), assumptions: String(input.assumptions || ''), estimatedChf };
}

// ---------- Gespräche speichern ----------

let index = null; // { chats: [...] }

async function loadIndex(force = false) {
  if (!index || force) index = await readExtra(INDEX, { chats: [] });
  return index;
}

const conversations = new Map(); // id -> Gespräch (Zwischenspeicher)

async function loadConversation(id) {
  if (conversations.has(id)) return conversations.get(id);
  const c = await readExtra(`chats/${id}.json`, null);
  if (c) conversations.set(id, c);
  return c;
}

function indexEntry(c) {
  return { id: c.id, title: c.title, mode: c.mode, context: c.context, model: c.model, createdAt: c.createdAt, updatedAt: c.updatedAt, usd: rnd(c.usage?.usd, 4) };
}

async function saveConversation(c, message) {
  c.updatedAt = new Date().toISOString();
  await writeExtra(async () => {
    const idx = await readExtra(INDEX, { chats: [] });
    idx.chats = [indexEntry(c), ...idx.chats.filter((x) => x.id !== c.id)];
    index = idx;
    return { [`chats/${c.id}.json`]: c, [INDEX]: idx };
  }, message);
}

async function deleteConversation(id) {
  // Die Datei bleibt in der Versionsgeschichte; aus der Liste verschwindet das Gespräch.
  await writeExtra(async () => {
    const idx = await readExtra(INDEX, { chats: [] });
    idx.chats = idx.chats.filter((x) => x.id !== id);
    index = idx;
    return { [INDEX]: idx };
  }, 'Chat aus der Liste entfernt');
  conversations.delete(id);
}

function newConversation(mode, context = { kind: 'general' }) {
  const s = loadClaudeSettings();
  const now = new Date().toISOString();
  return {
    id: newId('c'),
    mode,
    context,
    title: MODES[mode].label,
    model: MODELS[s.model] ? s.model : DEFAULT_MODEL,
    maxSearches: s.maxSearches,
    toolsVersion: 2,
    // Systemtext und Datenstand werden beim Start eingefroren: Das hält das Gespräch
    // in sich stimmig und günstig (Zwischenspeicher bei Anthropic).
    system: `${systemPrompt(mode, context)}\n${dataSnapshot(context)}`,
    dataAsOf: store.data.prices?.asOf || null,
    messages: [],
    proposals: {},
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0, usd: 0 },
    createdAt: now,
    updatedAt: now,
  };
}

// ---------- Senden ----------

function addUsage(c, u, model) {
  if (!u) return;
  const m = MODELS[model] || MODELS[DEFAULT_MODEL];
  const input = u.input_tokens || 0;
  const output = u.output_tokens || 0;
  const cacheRead = u.cache_read_input_tokens || 0;
  const cacheWrite = u.cache_creation_input_tokens || 0;
  const searches = u.server_tool_use?.web_search_requests || 0;
  c.usage.input += input;
  c.usage.output += output;
  c.usage.cacheRead += cacheRead;
  c.usage.cacheWrite += cacheWrite;
  c.usage.searches += searches;
  c.usage.usd += (input * m.in + cacheWrite * m.in * 1.25 + cacheRead * m.in * 0.05 + output * m.out) / 1e6 + searches * SEARCH_USD;
}

function pendingNotes(c) {
  const notes = [];
  for (const [id, p] of Object.entries(c.proposals)) {
    if (p.reported || p.status === 'open') continue;
    if (p.kind === 'position') {
      const what = `${p.after.symbol} im Depot ${p.after.depotId}`;
      notes.push(p.status === 'accepted' ? `Positionsvorschlag ${what} wurde übernommen und gespeichert${p.adjusted ? ' (vom Nutzer angepasst)' : ''}.` : `Positionsvorschlag ${what} wurde verworfen.`);
      p.reported = true;
      continue;
    }
    const what = describeRule(p.rule, store.data.depot.depots);
    notes.push(p.status === 'accepted' ? `Vorschlag «${what}» wurde übernommen und gespeichert${p.adjusted ? ' (vom Nutzer angepasst)' : ''} (Regel-Id ${p.ruleId}).` : `Vorschlag «${what}» wurde verworfen.`);
    p.reported = true;
  }
  return notes.length ? `[Notiz der App] ${notes.join(' ')}` : null;
}

/**
 * Schickt eine Nachricht und führt die Antwort zu Ende (inklusive Websuchen und Regelvorschlägen).
 * ui: { onText(textSoFar), onStatus(text), onBlocks() }
 */
async function send(c, text, ui) {
  const s = loadClaudeSettings();
  if (!s.apiKey) throw new Error('Bitte zuerst unter Einstellungen den Claude-Schlüssel eintragen.');
  const api = client(s.apiKey);
  const startLen = c.messages.length;
  const proposalsBefore = JSON.stringify(c.proposals);
  const containerBefore = c.container;
  const content = [];
  const note = pendingNotes(c);
  if (note) content.push({ type: 'text', text: note });
  content.push({ type: 'text', text });
  c.messages.push({ role: 'user', content });

  let useFallback = true;
  try {
    for (let step = 0; step < 12; step++) {
      const params = {
        model: c.model,
        max_tokens: 32000,
        system: c.system,
        tools: tools(c.maxSearches ?? s.maxSearches, c.toolsVersion || 1),
        messages: c.messages,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        // Automatischer Zwischenspeicher: Systemtext und bisheriger Verlauf werden günstiger.
        cache_control: { type: 'ephemeral' },
      };
      if (c.container) params.container = c.container; // Websuche mit Filterung läuft in einem Container weiter
      if (useFallback) Object.assign(params, { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });

      let final;
      try {
        final = await streamOnce(api, params, ui);
      } catch (err) {
        // Falls die Ausweich-Option (bei Ablehnung ein anderes Modell) nicht verfügbar ist: ohne sie nochmals.
        if (useFallback && err instanceof Anthropic.BadRequestError && /fallback/i.test(String(err.message))) {
          useFallback = false;
          step--;
          continue;
        }
        throw err;
      }
      addUsage(c, final.usage, c.model);
      if (final.container?.id) c.container = final.container.id;
      c.messages.push({ role: 'assistant', content: final.content });
      ui.onBlocks?.();

      if (final.stop_reason === 'pause_turn') continue; // Websuche läuft weiter
      if (final.stop_reason === 'refusal') {
        ui.onStatus?.('Claude hat diese Anfrage abgelehnt. Formuliere sie bitte anders.');
        break;
      }
      const uses = final.content.filter((b) => b.type === 'tool_use');
      if (final.stop_reason === 'max_tokens' && uses.length) throw new Error('Die Antwort wurde abgeschnitten. Bitte nochmals senden.');
      if (final.stop_reason !== 'tool_use' || !uses.length) break;

      const results = uses.map((b) => toolResult(c, b));
      c.messages.push({ role: 'user', content: results });
    }
  } catch (err) {
    // Halbe Antworten nicht speichern: Gespräch auf den Stand vor dem Senden zurücksetzen.
    c.messages.length = startLen;
    c.proposals = JSON.parse(proposalsBefore);
    c.container = containerBefore;
    throw err;
  }
  if (c.title === MODES[c.mode].label) c.title = text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

async function streamOnce(api, params, ui) {
  const stream = api.beta.messages.stream(params);
  let text = '';
  for await (const ev of stream) {
    if (ev.type === 'content_block_start') {
      const b = ev.content_block;
      if (b.type === 'server_tool_use' && b.name === 'web_search') ui.onStatus?.('Sucht im Web …');
      else if (b.type === 'web_search_tool_result') ui.onStatus?.('Liest Suchergebnisse …');
      else if (b.type === 'tool_use') ui.onStatus?.('Formuliert einen Regelvorschlag …');
      else if (b.type === 'thinking') ui.onStatus?.('Denkt nach …');
      else if (b.type === 'text') text += text ? '\n\n' : '';
    } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
      text += ev.delta.text;
      ui.onText?.(text);
    }
  }
  return stream.finalMessage();
}

function toolResult(c, block) {
  if (block.name === 'propose_position') {
    const r = positionFromProposal(block.input, store.data.depot, store.data.prices?.fx || {});
    if (r.errors.length) return { type: 'tool_result', tool_use_id: block.id, content: `Vorschlag ungültig, nicht angezeigt: ${r.errors.join(' ')} Bitte korrigiert nochmals vorschlagen oder fehlende Angaben erfragen.`, is_error: true };
    c.proposals[block.id] = { kind: 'position', status: 'open', key: r.key, before: r.before, after: r.after, reason: r.reason, assumptions: r.assumptions, estimatedChf: r.estimatedChf, reported: false };
    return { type: 'tool_result', tool_use_id: block.id, content: `Vorschlag wird als Karte angezeigt (${r.key ? 'Korrektur' : 'neue Position'} ${r.after.symbol}${r.estimatedChf ? `, Einstand CHF mit heutigem Wechselkurs berechnet: ${r.after.costChf}` : ''}). Der Nutzer entscheidet selbst; bis dahin ist nichts gespeichert.` };
  }
  if (block.name !== 'propose_rule') return { type: 'tool_result', tool_use_id: block.id, content: `Unbekanntes Werkzeug ${block.name}.`, is_error: true };
  const { rule, errors, replaces } = ruleFromProposal(block.input, store.data.depot.depots);
  if (errors.length) return { type: 'tool_result', tool_use_id: block.id, content: `Vorschlag ungültig, nicht angezeigt: ${errors.join(' ')} Bitte korrigiert nochmals vorschlagen.`, is_error: true };
  if (replaces && !store.data.rules.rules.some((r) => r.id === replaces)) return { type: 'tool_result', tool_use_id: block.id, content: `Es gibt keine Regel mit der Id ${replaces}.`, is_error: true };
  const known = new Set([...store.data.depot.positions.map((p) => p.symbol), ...(store.data.watchlist.items || []).map((w) => w.symbol)]);
  const unknown = (rule.scope.symbols || []).filter((sym) => !known.has(sym));
  c.proposals[block.id] = { status: 'open', rule, replaces, reported: false };
  return {
    type: 'tool_result',
    tool_use_id: block.id,
    content: `Vorschlag wird als Karte angezeigt: «${describeRule(rule, store.data.depot.depots)}». Der Nutzer entscheidet selbst; bis dahin ist nichts gespeichert.${unknown.length ? ` Hinweis: ${unknown.join(', ')} ist weder im Depot noch auf der Watchlist.` : ''}`,
  };
}

// ---------- Darstellung ----------

/** Sehr kleines Markdown: Absätze, Listen, Überschriften, fett, kursiv, Code, Links. */
export function md(src) {
  const inline = (t) =>
    esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = null;
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of String(src).split('\n')) {
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) {
      closeList();
      out.push(`<h4>${inline(h[2])}</h4>`);
    } else if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join('');
}

/** Teilt die API-Nachrichten in Runden: eine Frage und alle Antwortteile bis zur nächsten Frage. */
function turns(c) {
  const out = [];
  for (const m of c.messages) {
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }];
    if (m.role === 'user') {
      const texts = blocks.filter((b) => b.type === 'text' && !b.text.startsWith('[Notiz der App]'));
      if (texts.length) out.push({ user: texts.map((b) => b.text).join('\n\n'), parts: [] });
    } else if (out.length) out.at(-1).parts.push(...blocks);
  }
  return out;
}

function renderAnswer(c, parts) {
  const html = [];
  const cited = new Map();
  const searched = new Map();
  let text = '';
  const flush = () => {
    if (text.trim()) html.push(`<div class="md">${md(text)}</div>`);
    text = '';
  };
  for (const b of parts) {
    if (b.type === 'text') {
      let t = b.text;
      for (const ci of b.citations || []) {
        if (!ci.url) continue;
        if (!cited.has(ci.url)) cited.set(ci.url, { n: cited.size + 1, title: ci.title || ci.url });
      }
      const nums = [...new Set((b.citations || []).filter((ci) => ci.url).map((ci) => cited.get(ci.url).n))];
      if (nums.length) t += ` ${nums.map((n) => `[${n}]`).join('')}`;
      text += t;
    } else if (b.type === 'server_tool_use' && b.name === 'web_search') {
      flush();
      html.push(`<p class="tooluse">🔎 Websuche: ${esc(b.input?.query || '')}</p>`);
    } else if (b.type === 'web_search_tool_result') {
      if (Array.isArray(b.content)) {
        for (const r of b.content) if (r.url && !searched.has(r.url)) searched.set(r.url, r.title || r.url);
      } else if (b.content?.error_code) {
        html.push(`<p class="tooluse warn">Websuche fehlgeschlagen (${esc(b.content.error_code)})</p>`);
      }
    } else if (b.type === 'tool_use' && b.name === 'propose_rule') {
      flush();
      html.push(proposalCard(c, b));
    } else if (b.type === 'tool_use' && b.name === 'propose_position') {
      flush();
      html.push(positionCard(c, b));
    }
  }
  flush();
  // Zitierte Stellen als Fussnoten verlinken
  let body = html.join('').replace(/\[(\d+)\]/g, (m, n) => {
    const entry = [...cited.entries()].find(([, v]) => String(v.n) === n);
    return entry ? `<sup><a href="${esc(entry[0])}" target="_blank" rel="noopener" title="${esc(entry[1].title)}">[${n}]</a></sup>` : m;
  });
  if (cited.size) body += `<div class="sources"><strong>Quellen</strong><ol>${[...cited.entries()].map(([url, v]) => `<li><a href="${esc(url)}" target="_blank" rel="noopener">${esc(v.title)}</a> <small class="muted">${esc(hostOf(url))}</small></li>`).join('')}</ol></div>`;
  const extra = [...searched.entries()].filter(([u]) => !cited.has(u));
  if (extra.length) body += `<details class="sources"><summary>Durchsuchte Seiten (${extra.length})</summary><ul>${extra.map(([url, t]) => `<li><a href="${esc(url)}" target="_blank" rel="noopener">${esc(t)}</a> <small class="muted">${esc(hostOf(url))}</small></li>`).join('')}</ul></details>`;
  return body;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function proposalCard(c, block) {
  const p = c.proposals[block.id];
  if (!p) return ''; // ungültiger Vorschlag: Claude hat ihn korrigiert nochmals gemacht
  const def = RULE_TYPES[p.rule.type];
  const replaced = p.replaces ? store.data.rules.rules.find((r) => r.id === p.replaces) : null;
  const status =
    p.status === 'accepted'
      ? `<span class="chip st-none">übernommen${p.adjusted ? ' (angepasst)' : ''}</span>`
      : p.status === 'rejected'
        ? '<span class="chip">verworfen</span>'
        : `<span class="proposal-actions"><button class="btn small primary" data-accept="${esc(block.id)}">Übernehmen</button> <button class="btn small" data-adjust="${esc(block.id)}">Anpassen …</button> <button class="btn small" data-reject="${esc(block.id)}">Verwerfen</button></span>`;
  return `<div class="proposal ${esc(p.status)}">
    <div class="row-between"><strong>Regelvorschlag · ${esc(GROUPS[def.group])}: ${esc(def.label)}</strong>${status}</div>
    <p>${esc(describeRule(p.rule, store.data.depot.depots))}</p>
    ${replaced ? `<p class="muted small">Ersetzt: ${esc(describeRule(replaced, store.data.depot.depots))}</p>` : ''}
    ${p.rule.note ? `<p class="muted small">Begründung: ${esc(p.rule.note)}</p>` : ''}
  </div>`;
}

const POS_LABELS = [
  ['depotId', 'Depot'],
  ['yahoo', 'Kürzel Yahoo'],
  ['name', 'Name'],
  ['type', 'Typ'],
  ['currency', 'Währung'],
  ['shares', 'Anzahl'],
  ['costPrice', 'Einstandskurs'],
  ['costChf', 'Einstand total CHF'],
  ['openedAt', 'Gekauft ab'],
  ['note', 'Notiz'],
];

function fmtPos(k, v) {
  if (v == null || v === '') return '–';
  if (k === 'depotId') return store.data.depot.depots.find((x) => x.id === v)?.name || v;
  if (k === 'openedAt') return date(v);
  if (k === 'shares') return num(v, v % 1 ? 4 : 0);
  if (k === 'costPrice') return num(v);
  if (k === 'costChf') return chf(v, 2);
  return String(v);
}

function positionCard(c, block) {
  const p = c.proposals[block.id];
  if (!p) return '';
  const status =
    p.status === 'accepted'
      ? `<span class="chip st-none">übernommen${p.adjusted ? ' (angepasst)' : ''}</span>`
      : p.status === 'rejected'
        ? '<span class="chip">verworfen</span>'
        : `<span class="proposal-actions"><button class="btn small primary" data-paccept="${esc(block.id)}">Übernehmen</button> <button class="btn small" data-padjust="${esc(block.id)}">Anpassen …</button> <button class="btn small" data-reject="${esc(block.id)}">Verwerfen</button></span>`;
  const rows = POS_LABELS.filter(([k]) => !p.before || String(p.before[k] ?? '') !== String(p.after[k] ?? '') || k === 'depotId')
    .map(([k, l]) => `<tr><th>${esc(l)}</th>${p.before ? `<td class="muted">${esc(fmtPos(k, p.before[k]))}</td><td>→</td>` : ''}<td><strong>${esc(fmtPos(k, p.after[k]))}</strong>${k === 'costChf' && p.estimatedChf ? ' <small class="muted">(mit heutigem Wechselkurs berechnet)</small>' : ''}</td></tr>`)
    .join('');
  return `<div class="proposal ${esc(p.status)}">
    <div class="row-between"><strong>${p.before ? 'Korrektur' : 'Neue Position'} · ${esc(p.after.symbol)}${p.after.name ? ` <span class="muted">${esc(p.after.name)}</span>` : ''}</strong>${status}</div>
    <table class="kv">${rows}</table>
    <p class="muted small">Journal: ${esc(p.reason)}</p>
    ${p.assumptions ? `<p class="muted small">Annahmen und Quellen: ${esc(p.assumptions)}</p>` : ''}
  </div>`;
}

function costText(c) {
  const u = c.usage || {};
  return `Bisherige Kosten ca. USD ${num(u.usd || 0, 2)} · ${u.searches || 0} Websuchen`;
}

// ---------- Ansicht ----------

let busyId = null; // Gespräch, das gerade auf Antwort wartet

/**
 * Chat-Seite. ctx: { openRule, logRuleChange, render } aus app.js.
 * Adresse: #/chat (Liste) oder #/chat/<id>
 */
export async function viewChat(main, ctx) {
  const id = location.hash.replace(/^#\/?/, '').split('/')[1] || null;
  const s = loadClaudeSettings();
  main.innerHTML = `<div class="chat">
    <aside class="chatlist card">
      <div class="newchat">
        <button class="btn primary small" data-new="analyse">Neue Analyse</button>
        <button class="btn small" data-new="regeln">Regel-Assistent</button>
      </div>
      <div class="list"><p class="muted small">Lade Gespräche …</p></div>
    </aside>
    <section class="chatmain card"></section>
  </div>`;
  const listEl = main.querySelector('.list');
  const pane = main.querySelector('.chatmain');
  main.querySelectorAll('[data-new]').forEach((b) => (b.onclick = () => startNew(b.dataset.new)));

  const draw = async () => {
    try {
      await loadIndex();
    } catch (e) {
      listEl.innerHTML = `<p class="neg small">${esc(e.message)}</p>`;
      return;
    }
    listEl.innerHTML = index.chats.length
      ? `<ul>${index.chats
          .map((x) => `<li class="${x.id === id ? 'active' : ''}"><a href="#/chat/${esc(x.id)}">${esc(x.title)}</a><small class="muted">${esc(MODES[x.mode]?.label || x.mode)} · ${dateTime(x.updatedAt)}</small></li>`)
          .join('')}</ul>`
      : '<p class="muted small">Noch keine Gespräche.</p>';
  };
  draw();

  if (!s.apiKey) {
    pane.innerHTML = `<h2>Chat mit Claude einrichten</h2>
      <p>Für den Chat brauchst du einen eigenen Schlüssel für die Claude-Schnittstelle. Das dauert etwa 10 Minuten und kostet nur, was du tatsächlich nutzt.</p>
      <ol>
        <li>Schlüssel erstellen: Anleitung <a href="https://github.com/sunrisepoolstats/MarketApp/blob/main/docs/ANLEITUNG.md#7-chat-mit-claude-einrichten" target="_blank" rel="noopener">Schritt 7</a>.</li>
        <li>Unter <a href="#/einstellungen">Einstellungen</a> im Abschnitt «Chat mit Claude» einfügen und «Verbindung testen» klicken.</li>
      </ol>
      <div class="modecard"><h3>Schlüssel schon auf dem Computer eingetragen?</h3>
        <p>Dann musst du hier nichts abtippen. Am Computer unter ⚙︎ «Auf ein anderes Gerät übertragen» den QR-Code anzeigen und hier scannen. Die Kamera öffnet sich direkt in der App.</p>
        <button class="btn primary" data-scan>QR-Code scannen</button></div>`;
    pane.querySelector('[data-scan]').onclick = () => ctx.scan();
    return;
  }

  if (!id) {
    pane.innerHTML = `<h2>Chat</h2>
      <p class="muted">Zwei Arten von Gesprächen:</p>
      ${Object.entries(MODES)
        .map(([k, m]) => `<div class="modecard"><h3>${esc(m.label)}</h3><p>${esc(m.intro)}</p><button class="btn small ${k === 'analyse' ? 'primary' : ''}" data-new2="${k}">${k === 'analyse' ? 'Neue Analyse' : 'Regel-Assistent starten'}</button></div>`)
        .join('')}
      <p class="muted small">Der Chat sieht deine Depots, Positionen, Kurse, Regeln und die letzten Journaleinträge, so wie sie beim Start des Gesprächs sind. Diese Daten gehen dafür an Anthropic. Er entscheidet nichts und speichert nichts ohne dich.</p>`;
    pane.querySelectorAll('[data-new2]').forEach((b) => (b.onclick = () => startNew(b.dataset.new2)));
    return;
  }

  let c = conversations.get(id);
  if (!c) {
    pane.innerHTML = '<p class="muted">Lade Gespräch …</p>';
    try {
      c = await loadConversation(id);
    } catch (e) {
      pane.innerHTML = `<p class="neg">${esc(e.message)}</p>`;
      return;
    }
  }
  if (!c) {
    pane.innerHTML = '<p class="muted">Dieses Gespräch gibt es nicht mehr.</p>';
    return;
  }
  drawConversation(pane, c, ctx, draw);

  function startNew(mode) {
    const n = newConversation(mode);
    conversations.set(n.id, n);
    location.hash = `#/chat/${n.id}`;
  }
}

function drawConversation(pane, c, ctx, redrawList) {
  const mode = MODES[c.mode];
  const ts = turns(c);
  const isBusy = busyId === c.id;
  pane.innerHTML = `
    <div class="row-between chathead">
      <div><h2>${esc(c.title)}</h2><small class="muted">${esc(mode.label)} · ${esc(MODELS[c.model]?.label?.split(' (')[0] || c.model)} · Datenstand ${c.dataAsOf ? dateTime(c.dataAsOf) : 'ohne Kurse'} · <span class="cost">${esc(costText(c))}</span></small></div>
      ${c.messages.length ? '<button class="btn small danger" data-del>Aus Liste entfernen</button>' : ''}
    </div>
    <div class="messages">
      ${ts.length ? '' : `<p class="muted">${esc(mode.intro)}</p><div class="starters">${mode.starters.map((t) => `<button class="btn small starter">${esc(t)}</button>`).join('')}</div>`}
      ${ts.map((t) => `<div class="msg user">${md(t.user)}</div><div class="msg assistant">${renderAnswer(c, t.parts)}</div>`).join('')}
      <div class="msg assistant live" hidden><p class="status muted"></p><div class="md livetext"></div></div>
    </div>
    <form class="composer">
      <textarea name="text" rows="${c.draft && !c.messages.length ? 10 : 3}" placeholder="${c.mode === 'regeln' ? 'Beschreibe, wie du handeln willst …' : 'Deine Frage …'}" ${isBusy ? 'disabled' : ''}>${!c.messages.length && c.draft ? esc(c.draft) : ''}</textarea>
      <button class="btn primary" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Wartet …' : 'Senden'}</button>
    </form>
    <p class="muted small">Enter sendet, Shift+Enter macht eine neue Zeile. Antworten können Fehler enthalten; prüfe wichtige Angaben in den Quellen.</p>`;

  const msgs = pane.querySelector('.messages');
  msgs.scrollTop = msgs.scrollHeight;
  const form = pane.querySelector('.composer');
  const ta = form.elements.text;
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  pane.querySelectorAll('.starter').forEach((b) => (b.onclick = () => submit(b.textContent)));
  form.onsubmit = (e) => {
    e.preventDefault();
    const t = ta.value.trim();
    if (t) submit(t);
  };

  const del = pane.querySelector('[data-del]');
  if (del)
    del.onclick = async () => {
      if (!confirm('Gespräch aus der Liste entfernen? (Es bleibt in der Versionsgeschichte des Daten-Repositorys.)')) return;
      try {
        await deleteConversation(c.id);
        location.hash = '#/chat';
      } catch (err) {
        toast(err.message, 'err');
      }
    };

  // Regelvorschläge
  const setStatus = async (blockId, status, extra = {}) => {
    Object.assign(c.proposals[blockId], { status, reported: false, ...extra });
    try {
      await saveConversation(c, `Chat: Vorschlag ${status === 'accepted' ? 'übernommen' : 'verworfen'}`);
    } catch (err) {
      toast(`Gespräch nicht gespeichert: ${err.message}`, 'err');
    }
    if (pane.isConnected) drawConversation(pane, c, ctx, redrawList);
  };
  pane.querySelectorAll('[data-accept]').forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.accept;
        const p = c.proposals[id];
        const errs = validateRule(p.rule);
        if (errs.length) return toast(errs.join(' '), 'err');
        b.disabled = true;
        const now = new Date().toISOString();
        const existing = p.replaces ? store.data.rules.rules.find((r) => r.id === p.replaces) : null;
        const rule = { ...p.rule, id: existing?.id || newId('r'), enabled: existing ? existing.enabled : true, origin: 'chat', createdAt: existing?.createdAt || now, updatedAt: now };
        try {
          await store.mutate((data) => {
            const i = data.rules.rules.findIndex((x) => x.id === rule.id);
            const before = i >= 0 ? data.rules.rules[i] : null;
            if (i >= 0) data.rules.rules[i] = rule;
            else data.rules.rules.push(rule);
            ctx.logRuleChange(data, `${before ? 'geändert' : 'neu'} (Vorschlag aus dem Chat)`, before, rule);
          }, `Regel aus Chat-Vorschlag: ${RULE_TYPES[rule.type].label}`);
          toast('Regel gespeichert. Sie gilt ab dem nächsten Prüflauf.');
          await setStatus(id, 'accepted', { ruleId: rule.id });
        } catch (err) {
          b.disabled = false;
          toast(err.message, 'err');
        }
      }),
  );
  pane.querySelectorAll('[data-adjust]').forEach(
    (b) =>
      (b.onclick = () => {
        const id = b.dataset.adjust;
        const p = c.proposals[id];
        ctx.openRule(p.replaces, {
          preset: p.rule,
          source: 'Vorschlag aus dem Chat. Prüfe und passe ihn an; gespeichert wird erst mit «Speichern».',
          onSaved: (rule) => setStatus(id, 'accepted', { ruleId: rule.id, adjusted: true, rule }),
        });
      }),
  );
  pane.querySelectorAll('[data-reject]').forEach((b) => (b.onclick = () => setStatus(b.dataset.reject, 'rejected')));
  pane.querySelectorAll('[data-paccept]').forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.paccept;
        const p = c.proposals[id];
        b.disabled = true;
        try {
          await ctx.saveCorrection(p.key, p.after, `${p.reason} (Vorschlag aus dem Chat)`);
          toast('Position gespeichert und im Journal festgehalten.');
          await setStatus(id, 'accepted');
        } catch (err) {
          b.disabled = false;
          toast(err.message, 'err');
        }
      }),
  );
  pane.querySelectorAll('[data-padjust]').forEach(
    (b) =>
      (b.onclick = () => {
        const id = b.dataset.padjust;
        const p = c.proposals[id];
        ctx.openCorrection(p.key, p.after.depotId, {
          // Geschätzten CHF-Einstand leer lassen: beim Speichern aus den angepassten Werten neu berechnet.
          preset: { ...p.after, ...(p.estimatedChf ? { costChf: null } : {}), reason: `${p.reason} (Vorschlag aus dem Chat)` },
          source: 'Vorschlag aus dem Chat. Prüfe die Werte und passe sie an; gespeichert wird erst mit «Speichern».',
          onSaved: (after) => setStatus(id, 'accepted', { adjusted: true, after }),
        });
      }),
  );

  async function submit(text) {
    if (busyId) return toast('Bitte warten, bis die laufende Antwort fertig ist.', 'warn');
    busyId = c.id;
    // Frage sofort anzeigen
    const live = pane.querySelector('.live');
    live.insertAdjacentHTML('beforebegin', `<div class="msg user pending">${md(text)}</div>`);
    pane.querySelector('.starters')?.remove();
    live.hidden = false;
    ta.value = '';
    ta.disabled = true;
    form.querySelector('button').disabled = true;
    const statusEl = live.querySelector('.status');
    const textEl = live.querySelector('.livetext');
    statusEl.textContent = 'Denkt nach …';
    msgs.scrollTop = msgs.scrollHeight;
    let ok = false;
    try {
      await send(c, text, {
        onText: (t) => {
          if (!textEl.isConnected) return;
          textEl.innerHTML = md(t);
          statusEl.textContent = '';
          msgs.scrollTop = msgs.scrollHeight;
        },
        onStatus: (t) => {
          if (statusEl.isConnected) statusEl.textContent = t;
        },
      });
      ok = true;
      statusEl.textContent = 'Speichert das Gespräch …';
      await saveConversation(c, `Chat: ${c.title}`);
    } catch (err) {
      console.error(err);
      toast(ok ? `Antwort erhalten, aber nicht gespeichert: ${err.message}` : apiErrorText(err), 'err');
      if (!ok && ta.isConnected) {
        busyId = null;
        drawConversation(pane, c, ctx, redrawList);
        pane.querySelector('textarea').value = text;
        return;
      }
    } finally {
      busyId = null;
    }
    if (pane.isConnected) {
      drawConversation(pane, c, ctx, redrawList);
      redrawList();
    }
  }
}
