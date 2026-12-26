// Regeltypen und Regelprüfung. Wird vom Regel-Editor (Browser) und vom täglichen
// Prüflauf (Node) gemeinsam verwendet, damit beide exakt gleich rechnen.
//
// Regelformat (rules.json -> rules[]):
// {
//   id: "r_...", type: "<Schlüssel aus RULE_TYPES>", enabled: true,
//   scope: { all: true } | { symbols: ["AAPL", ...] },
//          optional zusätzlich depotIds: ["d_...", ...] (nur Positionen in diesen
//          Depots; Watchlist-Titel gehören zu keinem Depot und fallen dann weg),
//   params: { ... je nach Regeltyp ... },
//   note: "Begründung in eigenen Worten",
//   createdAt: ISO, updatedAt: ISO
// }
// Das Format ist bewusst flach und vollständig beschrieben, damit der
// Regel-Assistent im Chat Regeln in genau dieser Form vorschlagen kann.

import { valuate, tradesInMonth, lastBuyDate, normalizeDepot, posKey } from './portfolio.js';

/** Ab welchem Abstand zur Auslöseschwelle ein Titel auf "beobachten" springt. */
export const NEAR = 0.05;

export const GROUPS = {
  kauf: 'Kauf',
  nachkauf: 'Nachkauf',
  verkauf: 'Verkauf',
  depot: 'Depot',
  pruefen: 'Überprüfen',
};

export const STATUS_LABELS = {
  none: 'nichts tun',
  watch: 'beobachten',
  triggered: 'Regel ausgelöst',
};

export const RULE_TYPES = {
  price_level: {
    group: 'kauf',
    label: 'Kurs erreicht Marke',
    help: 'Meldet sich, wenn der Schlusskurs eine feste Marke unter- oder überschreitet. Gilt nur für ausgewählte Titel, weil jede Marke zu einem Titel gehört.',
    needsSymbols: true,
    params: [
      { key: 'level', label: 'Kursmarke (in Originalwährung)', type: 'number', min: 0, step: 'any', required: true },
      { key: 'direction', label: 'Auslösen, wenn der Kurs', type: 'select', options: [['below', 'auf oder unter die Marke fällt'], ['above', 'auf oder über die Marke steigt']], default: 'below' },
    ],
  },
  ma_cross: {
    group: 'kauf',
    label: 'Kurs kreuzt gleitenden Durchschnitt',
    help: 'Meldet sich am Tag, an dem der Schlusskurs die 50- oder 200-Tage-Linie kreuzt.',
    params: [
      { key: 'period', label: 'Durchschnitt', type: 'select', options: [['50', '50 Tage'], ['200', '200 Tage']], default: '200' },
      { key: 'direction', label: 'Richtung', type: 'select', options: [['up', 'von unten nach oben'], ['down', 'von oben nach unten']], default: 'up' },
    ],
  },
  drawdown_from_high: {
    group: 'kauf',
    label: 'Rücksetzer vom Hoch',
    help: 'Meldet sich, wenn der Kurs mindestens so viele Prozent unter dem 52-Wochen-Hoch liegt.',
    params: [{ key: 'pct', label: 'Prozent unter dem 52-Wochen-Hoch', type: 'number', min: 1, max: 99, step: 'any', required: true, default: 20 }],
  },
  below_cost_steps: {
    group: 'nachkauf',
    label: 'Kurs unter Basis (Stufen)',
    help: 'Nachkauf in Tranchen, wenn der Kurs die Stufen unter der Basis erreicht. Basis ist je nach Depot-Einstellung der Startkurs (Neustart) oder der Einstand.',
    params: [
      { key: 'steps', label: 'Stufen in % unter Basis (z.B. 10, 20)', type: 'steps', required: true, default: '10, 20' },
      { key: 'tranche', label: 'Tranchengrösse', type: 'number', min: 0, step: 'any', default: 500 },
      { key: 'trancheUnit', label: 'Einheit der Tranche', type: 'select', options: [['chf', 'CHF'], ['shares', 'Stück']], default: 'chf' },
    ],
  },
  trend_pullback: {
    group: 'nachkauf',
    watch: true,
    label: 'Zukauf im Aufwärtstrend (Rücksetzer)',
    help: 'Zukaufen nach einer Delle, solange der Trend intakt ist: Kurs liegt im gewählten Band unter dem 52-Wochen-Hoch und zugleich über der 200-Tage-Linie. Fällt der Kurs unter die 200-Tage-Linie, gibt es kein Signal (kein Verbilligen im Abwärtstrend). Gilt auch für Watchlist-Titel (dann als Kauf).',
    params: [
      { key: 'minPct', label: 'Rücksetzer mindestens (% unter 52-Wochen-Hoch)', type: 'number', min: 1, max: 99, step: 'any', required: true, default: 5 },
      { key: 'maxPct', label: 'Rücksetzer höchstens (% unter 52-Wochen-Hoch)', type: 'number', min: 1, max: 99, step: 'any', required: true, default: 15 },
      { key: 'tranche', label: 'Tranche in CHF', type: 'number', min: 0, step: 'any', default: 1000 },
    ],
  },
  dividend_yield_buy: {
    group: 'nachkauf',
    watch: true,
    label: 'Dividenden-Zukauf (Rendite)',
    help: 'Für Dividendentitel: Zukauf in einer Delle, gemessen an der Dividendenrendite (letzte Jahresdividende / Kurs). Signal, wenn die Rendite mindestens dem Durchschnitt der letzten 5 Jahre (plus Zuschlag) oder einer festen Mindestrendite entspricht. Kein Signal, wenn die Dividende gekürzt oder ausgesetzt wurde. Gilt auch für Watchlist-Titel (dann als Kauf).',
    params: [
      { key: 'mode', label: 'Massstab', type: 'select', options: [['avg', 'Ø-Rendite der letzten 5 Jahre'], ['fixed', 'feste Mindestrendite']], default: 'avg' },
      { key: 'value', label: 'Zuschlag auf die Ø-Rendite in % bzw. Mindestrendite in %', type: 'number', min: 0, max: 50, step: 'any', required: true, default: 0 },
      { key: 'tranche', label: 'Tranche in CHF', type: 'number', min: 0, step: 'any', default: 1000 },
    ],
  },
  min_gap_days: {
    group: 'nachkauf',
    label: 'Mindestabstand zwischen Käufen',
    help: 'Sperrt Kauf- und Nachkaufsignale, solange der letzte Kauf desselben Titels (laut Journal) weniger Tage zurückliegt.',
    constraint: true,
    params: [{ key: 'days', label: 'Tage seit dem letzten Kauf', type: 'number', min: 1, step: 1, required: true, default: 30 }],
  },
  stop_loss: {
    group: 'verkauf',
    label: 'Stop-Loss',
    help: 'Verkaufssignal, wenn der Kurs eine Prozentschwelle unter der Basis (Startkurs oder Einstand) oder eine feste Marke erreicht.',
    params: [
      { key: 'mode', label: 'Art', type: 'select', options: [['pct', '% unter Basis'], ['level', 'feste Kursmarke']], default: 'pct' },
      { key: 'value', label: 'Wert (% oder Kurs in Originalwährung)', type: 'number', min: 0, step: 'any', required: true, default: 25 },
    ],
  },
  take_profit: {
    group: 'verkauf',
    label: 'Gewinnziel',
    help: 'Verkaufssignal, wenn der Kurs so viele Prozent über der Basis (Startkurs oder Einstand) liegt; ganz oder als Teilverkauf.',
    params: [
      { key: 'pct', label: '% über Basis', type: 'number', min: 1, step: 'any', required: true, default: 100 },
      { key: 'sellPct', label: 'Davon verkaufen (% der Position)', type: 'number', min: 1, max: 100, step: 'any', default: 50 },
    ],
  },
  trailing_stop: {
    group: 'verkauf',
    label: 'Trailing-Stop',
    help: 'Verkaufssignal, wenn der Kurs so viele Prozent unter den höchsten Schlusskurs seit dem Kauf fällt.',
    params: [{ key: 'pct', label: '% unter dem Höchstkurs seit Kauf bzw. Stichtag', type: 'number', min: 1, max: 99, step: 'any', required: true, default: 20 }],
  },
  vol_stop: {
    group: 'verkauf',
    label: 'Volatilitäts-Stop',
    help: 'Trailing-Stop, dessen Abstand sich nach der Schwankung des Titels richtet: Faktor × Monatsschwankung (aus den Kursen des letzten Jahres), begrenzt durch Minimum und Maximum. Ruhige Titel bekommen einen engen, wilde einen weiten Stop. Gemessen ab dem Höchstkurs seit Kauf bzw. Stichtag.',
    params: [
      { key: 'mult', label: 'Faktor × Monatsschwankung', type: 'number', min: 0.5, max: 10, step: 'any', required: true, default: 3 },
      { key: 'minPct', label: 'Abstand mindestens (%)', type: 'number', min: 1, max: 99, step: 'any', default: 10 },
      { key: 'maxPct', label: 'Abstand höchstens (%)', type: 'number', min: 1, max: 99, step: 'any', default: 40 },
    ],
  },
  max_weight: {
    group: 'depot',
    label: 'Maximales Gewicht pro Titel',
    help: 'Sperrt Käufe und Nachkäufe, sobald ein Titel die Grenze erreicht. Wahlweise meldet die Regel bei Übergewicht zusätzlich ein Verkaufssignal.',
    params: [
      { key: 'pct', label: '% des Depots pro Titel', type: 'number', min: 1, max: 100, step: 'any', required: true, default: 10 },
      { key: 'onExceed', label: 'Bei Übergewicht', type: 'select', options: [['sell', 'Verkaufssignal (zurück auf die Grenze)'], ['block', 'nur Zukäufe sperren']], default: 'sell' },
    ],
  },
  sector_budget: {
    group: 'depot',
    label: 'Sektor-Budget',
    help: 'Fasst die ausgewählten Titel zu einem Sektor zusammen. Erreicht ihr gemeinsames Gewicht im Depot das Budget, sind Käufe und Nachkäufe in diesem Sektor gesperrt. Es wird nichts verkauft. Pro Sektor eine Regel.',
    needsSymbols: true,
    constraint: true,
    params: [
      { key: 'name', label: 'Name des Sektors', type: 'text', required: true, default: '' },
      { key: 'pct', label: 'Budget: höchstens % des Depots', type: 'number', min: 1, max: 100, step: 'any', required: true, default: 25 },
    ],
  },
  cash_reserve: {
    group: 'depot',
    label: 'Reserve an freiem Geld',
    help: 'Sperrt Käufe und Nachkäufe, wenn danach weniger freies Geld im Depot bliebe als dieser Anteil des Depotwerts. Wirkt nur, wenn der Barbestand des Depots erfasst ist.',
    constraint: true,
    params: [{ key: 'pct', label: 'Mindestens % des Depots frei', type: 'number', min: 0, max: 100, step: 'any', required: true, default: 5 }],
  },
  dividend_cut: {
    group: 'pruefen',
    watch: true,
    label: 'Dividende gekürzt',
    help: 'Warnt, wenn die letzte Jahresdividende um mindestens diesen Prozentsatz unter der vorherigen liegt oder seit über 18 Monaten nichts mehr bezahlt wurde. Bei Dividendentiteln der wichtigste Grund, die Position zu überprüfen. Kleine Rückgänge können von Wechselkursen kommen (z.B. Dividende in USD festgelegt, in CHF bezahlt).',
    params: [{ key: 'pct', label: 'Rückgang mindestens (%)', type: 'number', min: 1, max: 100, step: 'any', required: true, default: 10 }],
  },
  thesis_review: {
    group: 'pruefen',
    label: 'Thesen-Check fällig',
    help: 'Erinnert in festen Abständen daran, die Anlagethese eines Titels zu überprüfen (Geld, Verwässerung, Fortschritt, Markt, Insider, Analysten). Gezählt wird ab dem letzten Thesen-Check, sonst ab dem Stichtag. Meldet auch, wenn noch keine These erfasst ist.',
    params: [{ key: 'months', label: 'Alle wie viele Monate', type: 'number', min: 1, max: 60, step: 1, required: true, default: 12 }],
  },
  buy_budget: {
    group: 'depot',
    label: 'Kaufbudget pro Monat',
    help: 'Begrenzt, wie viele Kaufsignale pro Depot und Monat voll gemeldet werden. Zählt die Käufe im Journal dieses Monats mit. Gemeldet wird der stärkste Kandidat (grösster Abstand zur Auslöseschwelle), die übrigen kommen auf die Warteliste und erscheinen im Push nur als Anzahl. Watchlist-Titel zählen beim Ziel-Depot mit, das bei der Watchlist eingetragen ist.',
    constraint: true,
    params: [{ key: 'count', label: 'Kaufsignale pro Monat', type: 'number', min: 1, step: 1, required: true, default: 1 }],
  },
  max_trades_month: {
    group: 'depot',
    label: 'Maximale Anzahl Trades',
    help: 'Sperrt Kauf- und Nachkaufsignale, sobald im laufenden Monat so viele Trades im Journal stehen. Verkaufssignale bleiben aktiv.',
    constraint: true,
    params: [{ key: 'count', label: 'Trades pro Monat', type: 'number', min: 1, step: 1, required: true, default: 4 }],
  },
};

export function parseSteps(v) {
  if (Array.isArray(v)) return v.map(Number).filter((x) => x > 0).sort((a, b) => a - b);
  return String(v ?? '')
    .split(/[,;\s]+/)
    .map((s) => Math.abs(Number(s.replace('%', '').replace('−', '-'))))
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
}

/** Prüft eine Regel auf Vollständigkeit. Gibt eine Liste von Fehlermeldungen zurück. */
export function validateRule(rule) {
  const errors = [];
  const def = RULE_TYPES[rule.type];
  if (!def) return [`Unbekannter Regeltyp: ${rule.type}`];
  const symbols = rule.scope?.symbols || [];
  if (def.needsSymbols && (rule.scope?.all || symbols.length === 0)) errors.push('Diese Regel braucht mindestens einen ausgewählten Titel.');
  if (!rule.scope?.all && symbols.length === 0) errors.push('Wähle «alle Titel» oder mindestens einen Titel.');
  if (rule.scope?.depotIds && !Array.isArray(rule.scope.depotIds)) errors.push('Depotauswahl muss eine Liste sein.');
  if (Array.isArray(rule.scope?.depotIds) && rule.scope.depotIds.length === 0) errors.push('Wähle «alle Depots» oder mindestens ein Depot.');
  for (const p of def.params) {
    const v = rule.params?.[p.key];
    if (p.type === 'steps') {
      if (p.required && parseSteps(v).length === 0) errors.push(`${p.label}: mindestens eine Stufe angeben.`);
    } else if (p.type === 'text') {
      if (p.required && !String(v ?? '').trim()) errors.push(`${p.label}: fehlt.`);
    } else if (p.type === 'number') {
      if (p.required && (v === '' || v == null || Number.isNaN(Number(v)))) errors.push(`${p.label}: Zahl fehlt.`);
      else if (v !== '' && v != null) {
        if (p.min != null && Number(v) < p.min) errors.push(`${p.label}: mindestens ${p.min}.`);
        if (p.max != null && Number(v) > p.max) errors.push(`${p.label}: höchstens ${p.max}.`);
      }
    }
  }
  const lo = Number(rule.params?.minPct);
  const hi = Number(rule.params?.maxPct);
  if ((rule.type === 'trend_pullback' || rule.type === 'vol_stop') && lo > 0 && hi > 0 && lo > hi) errors.push('Minimum darf nicht grösser als Maximum sein.');
  return errors;
}

/**
 * Kurze, lesbare Beschreibung einer Regel, z.B. für Liste, Journal und Push.
 * depots (optional): depot.depots, damit Depotnamen statt Ids erscheinen.
 */
export function describeRule(rule, depots = null) {
  // Fehlende Werte (Entwurf) als «?» zeigen
  const required = new Set((RULE_TYPES[rule.type]?.params || []).filter((x) => x.required).map((x) => x.key));
  const p = Object.fromEntries(Object.entries(rule.params || {}).map(([k, v]) => [k, required.has(k) && (v == null || v === '' || (Array.isArray(v) && !v.length)) ? '?' : v]));
  let scope = rule.scope?.all ? 'alle Titel' : (rule.scope?.symbols || []).join(', ') || 'noch keine Titel';
  const dIds = rule.scope?.depotIds;
  if (Array.isArray(dIds) && dIds.length) scope += ` in ${dIds.map((id) => depots?.find((x) => x.id === id)?.name || id).join(', ')}`;
  const fmt = (x) => String(x);
  let text;
  switch (rule.type) {
    case 'price_level':
      text = `Kurs ${p.direction === 'above' ? 'steigt über' : 'fällt unter'} ${fmt(p.level)}`;
      break;
    case 'ma_cross':
      text = `Kurs kreuzt ${p.period}-Tage-Linie ${p.direction === 'down' ? 'nach unten' : 'nach oben'}`;
      break;
    case 'drawdown_from_high':
      text = `Kurs ${p.pct} % oder mehr unter 52-Wochen-Hoch`;
      break;
    case 'below_cost_steps':
      text = `Nachkauf bei ${p.steps === '?' ? '?' : parseSteps(p.steps).map((s) => `−${s} %`).join(', ')} unter Basis` + (p.tranche ? `, Tranche ${p.tranche} ${p.trancheUnit === 'shares' ? 'Stück' : 'CHF'}` : '');
      break;
    case 'trend_pullback':
      text = `Zukauf bei Rücksetzer ${p.minPct} bis ${p.maxPct} % unter 52-Wochen-Hoch, nur über 200-Tage-Linie` + (p.tranche ? `, Tranche ${p.tranche} CHF` : '');
      break;
    case 'vol_stop':
      text = `Volatilitäts-Stop ${p.mult} × Monatsschwankung` + (p.minPct || p.maxPct ? ` (${p.minPct ?? '–'} bis ${p.maxPct ?? '–'} %)` : '') + ' unter Höchstkurs seit Kauf/Stichtag';
      break;
    case 'dividend_yield_buy':
      text = p.mode === 'fixed' ? `Dividenden-Zukauf ab ${p.value} % Rendite` : `Dividenden-Zukauf ab Ø-Rendite 5 Jahre${Number(p.value) ? ` + ${p.value} %` : ''}`;
      if (p.tranche) text += `, Tranche ${p.tranche} CHF`;
      break;
    case 'dividend_cut':
      text = `Warnung bei Dividendenkürzung ab ${p.pct} %`;
      break;
    case 'sector_budget':
      text = `Sektor «${p.name}» höchstens ${p.pct} % des Depots`;
      break;
    case 'cash_reserve':
      text = `Mindestens ${p.pct} % des Depots als freies Geld behalten`;
      break;
    case 'thesis_review':
      text = `Thesen-Check alle ${p.months} Monate`;
      break;
    case 'min_gap_days':
      text = `Mindestens ${p.days} Tage zwischen zwei Käufen`;
      break;
    case 'stop_loss':
      text = p.mode === 'level' ? `Stop-Loss bei Kurs ${fmt(p.value)}` : `Stop-Loss ${p.value} % unter Basis`;
      break;
    case 'take_profit':
      text = `Gewinnziel +${p.pct} %, ${p.sellPct ?? 100} % verkaufen`;
      break;
    case 'trailing_stop':
      text = `Trailing-Stop ${p.pct} % unter Höchstkurs seit Kauf/Stichtag`;
      break;
    case 'max_weight':
      text = `Höchstens ${p.pct} % des Depots pro Titel` + (p.onExceed === 'block' ? ', darüber nur Zukäufe sperren' : '');
      break;
    case 'max_trades_month':
      text = `Höchstens ${p.count} Trades pro Monat`;
      break;
    case 'buy_budget':
      text = `Höchstens ${p.count} ${Number(p.count) === 1 ? 'Kaufsignal' : 'Kaufsignale'} pro Monat voll melden, weitere auf die Warteliste`;
      break;
    default:
      text = rule.type;
  }
  return `${text} (${scope})`;
}

/** Gilt die Regel für diesen Titel? depotId null = Watchlist (kein Depot). */
export function appliesTo(rule, symbol, depotId = null) {
  if (!rule.enabled) return false;
  const dIds = rule.scope?.depotIds;
  if (Array.isArray(dIds) && dIds.length && !dIds.includes(depotId)) return false;
  if (rule.scope?.all) return true;
  return (rule.scope?.symbols || []).includes(symbol);
}

const pct = (x) => `${(x * 100).toFixed(1)} %`;

/**
 * Prüft alle Regeln für Depot und Watchlist.
 * @param {object} input
 *   depot      depot.json
 *   watchlist  watchlist.json
 *   rules      rules.json
 *   prices     prices/latest.json ({ quotes, fx })
 *   state      state.json ({ highSinceBuy: { "depotId/SYM": { since, high } } })
 *   journal    journal.json
 *   today      YYYY-MM-DD
 * @returns {{ items: object[], depotNotes: string[] }}
 */
export function evaluate({ depot: rawDepot, watchlist, rules, prices, state, journal, today }) {
  const depot = normalizeDepot(rawDepot);
  // Entwürfe (unvollständige oder ausgeschaltete Regeln) zählen nie mit.
  const ruleList = (rules?.rules || []).filter((r) => r.enabled && validateRule(r).length === 0);
  const quotes = prices?.quotes || {};
  const val = valuate(depot.positions, quotes, prices?.fx || {}, depot.depots);
  // Gewicht pro Titel innerhalb seines eigenen Depots (Depots können verschiedene Strategien haben)
  const weightInDepot = new Map();
  const totalOf = new Map();
  // Freier Betrag zählt zum Depotwert: Gewicht = Position / (Wertschriften + freier Betrag)
  for (const dp of depot.depots) {
    const v = valuate(depot.positions.filter((p) => p.depotId === dp.id), quotes, prices?.fx || {}, depot.depots);
    const total = v.totalChf + Math.max(dp.cashChf ?? 0, 0);
    totalOf.set(dp.id, total);
    for (const r of v.rows) weightInDepot.set(posKey(r), total > 0 && r.valueChf != null ? (r.valueChf / total) * 100 : null);
  }
  const cashOf = new Map(depot.depots.map((x) => [x.id, x.cashChf ?? null]));
  const poolOf = new Map(depot.depots.map((x) => [x.id, x.dividendPoolChf || 0]));
  const items = [];
  const depotNotes = [];

  // Sektor-Budgets: gemeinsames Gewicht der Titel einer Regel, pro Depot
  const sectorWeight = (rule, depotId) =>
    depot.positions.filter((p) => p.depotId === depotId && (rule.scope?.symbols || []).includes(p.symbol)).reduce((sum, p) => sum + (weightInDepot.get(posKey(p)) || 0), 0);
  for (const rule of ruleList.filter((r) => r.type === 'sector_budget')) {
    for (const dp of depot.depots) {
      if (Array.isArray(rule.scope?.depotIds) && rule.scope.depotIds.length && !rule.scope.depotIds.includes(dp.id)) continue;
      if (!depot.positions.some((p) => p.depotId === dp.id && (rule.scope?.symbols || []).includes(p.symbol))) continue;
      const sw = sectorWeight(rule, dp.id);
      if (sw >= Number(rule.params.pct)) depotNotes.push(`${dp.name}: Sektor «${rule.params.name}» bei ${sw.toFixed(1)} % (Budget ${rule.params.pct} %). Käufe in diesem Sektor sind gesperrt.`);
    }
  }

  const monthTrades = tradesInMonth(journal || { entries: [] }, today);
  const tradeLimit = ruleList.find((r) => r.enabled && r.type === 'max_trades_month');
  const tradeLimitReached = tradeLimit && monthTrades >= Number(tradeLimit.params.count);
  if (tradeLimitReached) depotNotes.push(`Monatslimit erreicht: ${monthTrades} von ${tradeLimit.params.count} Trades. Kauf- und Nachkaufsignale sind gesperrt.`);

  const evalSymbol = (symbol, kind, row, q, w) => {
    const signals = [];
    const depotId = row?.depotId ?? null;
    const where = depotId ? `${depotId}/${symbol}` : symbol;
    // score: wie deutlich die Schwelle überschritten ist (in Prozentpunkten), für die Rangfolge im Kaufbudget
    const add = (rule, action, st, text, detail = '', score = null) => signals.push({ ruleId: rule?.id ?? null, ruleType: rule?.type ?? 'watchlist_entry', action, state: st, text, key: `${rule?.id ?? 'watch'}|${where}|${detail}`, ...(st === 'triggered' && score != null ? { score: Math.round(score * 100) / 100 } : {}) });
    if (!q || q.close == null) return { signals, noPrice: true };
    const close = q.close;

    for (const rule of ruleList) {
      if (!appliesTo(rule, symbol, depotId)) continue;
      const p = rule.params || {};
      const def = RULE_TYPES[rule.type];
      if (!def) continue;
      if (kind === 'watch' && def.group !== 'kauf' && !def.watch) continue;

      switch (rule.type) {
        case 'price_level': {
          const lvl = Number(p.level);
          if (!(lvl > 0)) break;
          const action = kind === 'position' && p.direction !== 'above' ? 'nachkauf' : 'kauf';
          if (p.direction === 'above') {
            if (close >= lvl) add(rule, action, 'triggered', `Kurs ${close} über Marke ${lvl}`);
            else if (close >= lvl * (1 - NEAR)) add(rule, action, 'near', `Kurs ${close} nahe Marke ${lvl}`);
          } else {
            if (close <= lvl) add(rule, action, 'triggered', `Kurs ${close} unter Marke ${lvl}`, '', (lvl / close - 1) * 100);
            else if (close <= lvl * (1 + NEAR)) add(rule, action, 'near', `Kurs ${close} nahe Marke ${lvl}`);
          }
          break;
        }
        case 'ma_cross': {
          const per = String(p.period) === '50' ? 50 : 200;
          const ma = q[`sma${per}`];
          const prevMa = q[`prevSma${per}`];
          if (ma == null || prevMa == null || q.prevClose == null) break;
          const up = p.direction !== 'down';
          const action = kind === 'position' ? (up ? 'nachkauf' : 'verkauf') : 'kauf';
          const crossed = up ? q.prevClose < prevMa && close >= ma : q.prevClose > prevMa && close <= ma;
          if (crossed) add(rule, action, 'triggered', `Kurs kreuzt ${per}-Tage-Linie ${up ? 'nach oben' : 'nach unten'}`, q.date, 0);
          else if (up ? close < ma && close >= ma * (1 - NEAR) : close > ma && close <= ma * (1 + NEAR)) add(rule, action, 'near', `Kurs nahe der ${per}-Tage-Linie`);
          break;
        }
        case 'drawdown_from_high': {
          if (!q.high52w) break;
          const dd = 1 - close / q.high52w;
          const th = Number(p.pct) / 100;
          const action = kind === 'position' ? 'nachkauf' : 'kauf';
          if (dd >= th) add(rule, action, 'triggered', `${pct(dd)} unter 52-Wochen-Hoch`, '', (dd - th) * 100);
          else if (dd >= th - NEAR) add(rule, action, 'near', `${pct(dd)} unter 52-Wochen-Hoch (Schwelle ${p.pct} %)`);
          break;
        }
        case 'below_cost_steps': {
          if (kind !== 'position' || !(row.basisPrice > 0)) break;
          const drop = 1 - close / row.basisPrice;
          const steps = parseSteps(p.steps);
          const reached = steps.filter((s) => drop >= s / 100);
          const tr = p.tranche ? `, Tranche ${p.tranche} ${p.trancheUnit === 'shares' ? 'Stück' : 'CHF'}` : '';
          if (reached.length) {
            const s = reached.at(-1);
            add(rule, 'nachkauf', 'triggered', `Stufe −${s} % unter ${row.basisKind === 'cost' ? 'Einstand' : 'Startkurs'} erreicht (${pct(drop)})${tr}`, `step${s}`, (drop - s / 100) * 100);
          } else if (steps.length && drop >= steps[0] / 100 - NEAR) {
            add(rule, 'nachkauf', 'near', `${pct(Math.max(drop, 0))} unter ${row.basisKind === 'cost' ? 'Einstand' : 'Startkurs'}, erste Stufe −${steps[0]} %`);
          }
          break;
        }
        case 'stop_loss': {
          if (kind !== 'position') break;
          let level;
          if (p.mode === 'level') level = Number(p.value);
          else if (row.basisPrice > 0) level = row.basisPrice * (1 - Number(p.value) / 100);
          if (!(level > 0)) break;
          if (close <= level) add(rule, 'verkauf', 'triggered', `Stop-Loss erreicht (Marke ${round4(level)})`);
          else if (close <= level * (1 + NEAR)) add(rule, 'verkauf', 'near', `Nahe Stop-Loss (Marke ${round4(level)})`);
          break;
        }
        case 'take_profit': {
          if (kind !== 'position' || !(row.basisPrice > 0)) break;
          const target = row.basisPrice * (1 + Number(p.pct) / 100);
          const part = Number(p.sellPct || 100) >= 100 ? 'ganz verkaufen' : `${p.sellPct} % verkaufen`;
          if (close >= target) add(rule, 'verkauf', 'triggered', `Gewinnziel +${p.pct} % erreicht, ${part}`);
          else if (close >= target * (1 - NEAR)) add(rule, 'verkauf', 'near', `Nahe Gewinnziel +${p.pct} %`);
          break;
        }
        case 'trailing_stop': {
          if (kind !== 'position') break;
          const high = Math.max((state?.highSinceBuy?.[where] ?? state?.highSinceBuy?.[symbol])?.high ?? 0, close);
          const level = high * (1 - Number(p.pct) / 100);
          if (close <= level) add(rule, 'verkauf', 'triggered', `Trailing-Stop: ${pct(1 - close / high)} unter Höchstkurs ${round4(high)}`);
          else if (close <= level * (1 + NEAR)) add(rule, 'verkauf', 'near', `Nahe Trailing-Stop (Marke ${round4(level)})`);
          break;
        }
        case 'trend_pullback': {
          if (!q.high52w || q.sma200 == null) break;
          const dd = 1 - close / q.high52w;
          const lo = Number(p.minPct) / 100;
          const hi = Number(p.maxPct) / 100;
          if (close <= q.sma200) break; // Trend gebrochen: kein Zukauf
          const action = kind === 'position' ? 'nachkauf' : 'kauf';
          const tr = p.tranche ? `, Tranche ${p.tranche} CHF` : '';
          if (dd >= lo && dd <= hi) add(rule, action, 'triggered', `Rücksetzer ${pct(dd)} unter 52-Wochen-Hoch, Trend intakt (über 200-Tage-Linie)${tr}`, '', dd * 100);
          else if (dd < lo && dd >= Math.max(lo - 0.02, lo / 2)) add(rule, action, 'near', `${pct(dd)} unter 52-Wochen-Hoch (Zukauf ab ${p.minPct} %)`);
          break;
        }
        case 'vol_stop': {
          if (kind !== 'position') break;
          const dist = volStopDistance(q.vol1y, p);
          if (dist == null) break;
          const high = Math.max((state?.highSinceBuy?.[where] ?? state?.highSinceBuy?.[symbol])?.high ?? 0, close);
          const level = high * (1 - dist);
          if (close <= level) add(rule, 'verkauf', 'triggered', `Volatilitäts-Stop: ${pct(1 - close / high)} unter Höchstkurs ${round4(high)} (Abstand ${pct(dist)})`);
          else if (close <= level * (1 + NEAR)) add(rule, 'verkauf', 'near', `Nahe Volatilitäts-Stop (Marke ${round4(level)}, Abstand ${pct(dist)})`);
          break;
        }
        case 'dividend_yield_buy': {
          if (q.divYield == null) break;
          const action = kind === 'position' ? 'nachkauf' : 'kauf';
          const cut = q.divSuspended || (q.divPrevAnnual > 0 && q.divAnnual < q.divPrevAnnual * 0.9);
          let th;
          if (p.mode === 'fixed') th = Number(p.value) / 100;
          else if (q.divYieldAvg5y > 0) th = q.divYieldAvg5y * (1 + Number(p.value || 0) / 100);
          if (!(th > 0)) break;
          const y = q.divYield;
          const ref = p.mode === 'fixed' ? `Schwelle ${pct(th)}` : `Ø 5 Jahre ${pct(q.divYieldAvg5y)}${Number(p.value) ? `, Schwelle ${pct(th)}` : ''}`;
          const tr = p.tranche ? `, Tranche ${p.tranche} CHF` : '';
          if (cut) {
            if (y >= th * 0.95) add(rule, action, 'near', `Rendite ${pct(y)} (${ref}), aber Dividende gekürzt: kein Zukauf`);
            break;
          }
          if (y >= th) add(rule, action, 'triggered', `Dividendenrendite ${pct(y)} (${ref}), Kurs ${round4(close)}, Rendite-Marke ${round4(q.divAnnual / th)}${tr}`, '', (y / th - 1) * 100);
          else if (y >= th * 0.95) add(rule, action, 'near', `Dividendenrendite ${pct(y)} nahe Schwelle (${ref}), Rendite-Marke ${round4(q.divAnnual / th)}`);
          break;
        }
        case 'dividend_cut': {
          if (q.divAnnual == null) break;
          if (q.divSuspended) {
            add(rule, 'pruefen', 'triggered', `Keine Dividende mehr seit ${q.divLastDate}`, `susp${q.divLastDate}`);
            break;
          }
          if (!(q.divPrevAnnual > 0)) break;
          const drop = 1 - q.divAnnual / q.divPrevAnnual;
          if (drop >= Number(p.pct) / 100) add(rule, 'pruefen', 'triggered', `Dividende um ${pct(drop)} gekürzt (${round4(q.divPrevAnnual)} → ${round4(q.divAnnual)})`, `cut${q.divLastDate}`);
          break;
        }
        case 'thesis_review': {
          if (kind !== 'position') break;
          const last = row.thesisCheckedAt || row.startDate || null;
          if (!String(row.thesis || '').trim()) {
            add(rule, 'pruefen', 'near', 'Noch keine These erfasst (über «These» beim Titel)');
            break;
          }
          if (!last) break;
          const due = addMonths(last, Number(p.months));
          if (today >= due) add(rule, 'pruefen', 'triggered', `Thesen-Check fällig (seit ${due}${row.thesisCheckedAt ? `, letzter Check ${row.thesisCheckedAt}` : ''})`, due);
          else if (Date.parse(due) - Date.parse(today) <= 30 * 86400000) add(rule, 'pruefen', 'near', `Thesen-Check am ${due} fällig`);
          break;
        }
        case 'max_weight': {
          if (kind !== 'position' || w == null) break;
          const max = Number(p.pct);
          if (p.onExceed === 'block') break; // sperrt nur (siehe unten), kein Verkaufssignal
          if (w > max) add(rule, 'verkauf', 'triggered', `Übergewichtet: ${w.toFixed(1)} % des Depots (max. ${max} %)`);
          else if (w > max * 0.9) add(rule, 'verkauf', 'near', `Gewicht ${w.toFixed(1)} %, nahe Maximum ${max} %`);
          break;
        }
        default:
          break;
      }
    }

    // Sperren: Mindestabstand, Maximalgewicht, Monatslimit
    const buyish = signals.filter((s) => s.action === 'kauf' || s.action === 'nachkauf');
    if (buyish.length) {
      const blocks = [];
      const gap = ruleList.find((r) => r.type === 'min_gap_days' && appliesTo(r, symbol, depotId));
      if (gap) {
        const last = lastBuyDate(journal || { entries: [] }, symbol, depotId);
        if (last) {
          const days = Math.floor((Date.parse(today) - Date.parse(last)) / 86400000);
          if (days < Number(gap.params.days)) blocks.push(`letzter Kauf vor ${days} Tagen (Mindestabstand ${gap.params.days})`);
        }
      }
      const mw = ruleList.find((r) => r.type === 'max_weight' && appliesTo(r, symbol, depotId));
      if (mw && w != null && w >= Number(mw.params.pct)) blocks.push(`Gewicht bereits ${w.toFixed(1)} % (max. ${mw.params.pct} %)`);
      for (const sr of ruleList.filter((r) => r.type === 'sector_budget' && appliesTo(r, symbol, depotId))) {
        const sw = sectorWeight(sr, depotId);
        if (sw >= Number(sr.params.pct)) blocks.push(`Sektor «${sr.params.name}» bereits ${sw.toFixed(1)} % (Budget ${sr.params.pct} %)`);
      }
      if (tradeLimitReached) blocks.push('Monatslimit an Trades erreicht');
      if (blocks.length) for (const s of buyish) s.blockedBy = blocks.join('; ');
      // Reicht der freie Betrag des Depots?
      const cash = depotId ? cashOf.get(depotId) : null;
      if (cash != null)
        for (const s of buyish) {
          const r = ruleList.find((x) => x.id === s.ruleId);
          const tranche = trancheChf(r, close, row?.fx);
          if (cash <= 0) s.cash = 'kein freier Betrag im Depot';
          else if (tranche && tranche > cash) s.cash = `freier Betrag CHF ${Math.round(cash)} reicht nicht für die Tranche (CHF ${Math.round(tranche)})`;
          else s.cash = `frei im Depot: CHF ${Math.round(cash)}`;
        }
      // Reserve an freiem Geld
      const rr = cash != null ? ruleList.find((r) => r.type === 'cash_reserve' && appliesTo(r, symbol, depotId)) : null;
      if (rr) {
        const reserve = (Number(rr.params.pct) / 100) * (totalOf.get(depotId) || 0);
        const avail = cash - reserve;
        for (const s of buyish) {
          const tranche = trancheChf(ruleList.find((x) => x.id === s.ruleId), close, row?.fx);
          let why = null;
          if (avail <= 0) why = `Reserve von ${rr.params.pct} % (CHF ${Math.round(reserve)}) erreicht`;
          else if (tranche && tranche > avail) why = `Tranche würde die Reserve von ${rr.params.pct} % unterschreiten (verfügbar CHF ${Math.round(avail)})`;
          if (why) s.blockedBy = s.blockedBy ? `${s.blockedBy}; ${why}` : why;
        }
      }
      const pool = depotId ? poolOf.get(depotId) : 0;
      if (pool > 0) for (const s of buyish) s.cash = s.cash ? `${s.cash}, davon Dividenden zum Reinvestieren CHF ${Math.round(pool)}` : `Dividenden zum Reinvestieren: CHF ${Math.round(pool)}`;
    }
    return { signals };
  };

  const depotName = new Map(depot.depots.map((x) => [x.id, x.name]));
  for (const row of val.rows) {
    const { signals, noPrice } = evalSymbol(row.symbol, 'position', row, quotes[row.symbol], weightInDepot.get(posKey(row)));
    items.push({ symbol: row.symbol, name: row.name, kind: 'position', depotId: row.depotId, depotName: depotName.get(row.depotId), cashChf: cashOf.get(row.depotId), dividendPoolChf: poolOf.get(row.depotId) || 0, status: statusOf(signals), signals, noPrice: !!noPrice });
  }
  for (const wl of watchlist?.items || []) {
    if (depot.positions.some((p) => p.symbol === wl.symbol)) continue;
    const q = quotes[wl.symbol];
    const { signals, noPrice } = evalSymbol(wl.symbol, 'watch', null, q, null);
    if (q?.close != null && Number(wl.entryPrice) > 0) {
      const lvl = Number(wl.entryPrice);
      const key = `watch|${wl.symbol}|entry`;
      if (q.close <= lvl) signals.push({ ruleId: `watchlist:${wl.symbol}`, ruleType: 'watchlist_entry', action: 'kauf', state: 'triggered', text: `Einstiegsmarke ${lvl} erreicht`, key, score: Math.round((lvl / q.close - 1) * 10000) / 100 });
      else if (q.close <= lvl * (1 + NEAR)) signals.push({ ruleId: `watchlist:${wl.symbol}`, ruleType: 'watchlist_entry', action: 'kauf', state: 'near', text: `Nahe Einstiegsmarke ${lvl}`, key });
      if (tradeLimitReached) for (const s of signals) if (s.action !== 'verkauf') s.blockedBy = 'Monatslimit an Trades erreicht';
    }
    items.push({ symbol: wl.symbol, name: wl.name, kind: 'watch', ...(wl.depotId ? { targetDepotId: wl.depotId } : {}), status: statusOf(signals), signals, noPrice: !!noPrice });
  }

  // Zurückgestellte Signale zählen nicht mehr
  applySnoozes(items, journal, today, { quotes, snoozes: state?.snoozes });

  // Kaufbudget pro Depot: nur die stärksten Kaufsignale voll melden, den Rest auf die Warteliste
  for (const rule of ruleList.filter((r) => r.type === 'buy_budget')) {
    for (const dp of depot.depots) {
      if (Array.isArray(rule.scope?.depotIds) && rule.scope.depotIds.length && !rule.scope.depotIds.includes(dp.id)) continue;
      const count = Number(rule.params.count);
      const bought = buysInMonth(journal || { entries: [] }, today, dp.id);
      let free = Math.max(0, count - bought);
      const cands = items
        .filter((i) => (i.kind === 'position' ? i.depotId === dp.id : i.targetDepotId === dp.id))
        .flatMap((i) => i.signals.filter((s) => s.state === 'triggered' && (s.action === 'kauf' || s.action === 'nachkauf')));
      // Ungesperrte zuerst, dann nach Stärke
      cands.sort((a, b) => !!a.blockedBy - !!b.blockedBy || (b.score ?? 0) - (a.score ?? 0));
      let queued = 0;
      for (const s of cands) {
        if (!s.blockedBy && free > 0) {
          free--;
          continue;
        }
        s.state = 'queued';
        s.queued = `Warteliste: Kaufbudget ${count} pro Monat${bought ? `, diesen Monat schon ${bought} gekauft` : ''}`;
        queued++;
      }
      if (queued) depotNotes.push(`${dp.name}: Kaufbudget ${bought} von ${count} diesen Monat genutzt, ${queued} ${queued === 1 ? 'Kaufsignal' : 'Kaufsignale'} auf der Warteliste.`);
    }
  }
  for (const it of items) it.status = statusOf(it.signals);
  return { items, depotNotes, valuation: { totalChf: val.totalChf, costTotalChf: val.costTotalChf, missing: val.missing } };
}

/** Datum (YYYY-MM-DD) plus Monate, am Monatsende gekappt. */
export function addMonths(iso, months) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Tranchengrösse einer Kaufregel in CHF (null = keine Tranche festgelegt). */
export function trancheChf(rule, close, fx) {
  const t = Number(rule?.params?.tranche);
  if (!(t > 0)) return null;
  if (rule.type === 'below_cost_steps' && rule.params.trancheUnit === 'shares') return t * close * (fx || 0);
  if (rule.type === 'below_cost_steps' || rule.type === 'trend_pullback' || rule.type === 'dividend_yield_buy') return t;
  return null;
}

/** Stop-Abstand (Anteil) aus Jahresschwankung: Faktor × Monatsschwankung, begrenzt. */
export function volStopDistance(vol1y, p) {
  if (!(vol1y > 0)) return null;
  let d = (Number(p.mult) * vol1y) / Math.sqrt(12);
  if (Number(p.minPct) > 0) d = Math.max(d, Number(p.minPct) / 100);
  if (Number(p.maxPct) > 0) d = Math.min(d, Number(p.maxPct) / 100);
  return d;
}

function round4(x) {
  return Math.round(x * 10000) / 10000;
}

export function statusOf(signals) {
  if (signals.some((s) => s.state === 'triggered' && !s.blockedBy)) return 'triggered';
  if (signals.some((s) => s.state !== 'snoozed')) return 'watch';
  return 'none';
}

export const ACTION_LABELS = { kauf: 'Kauf', nachkauf: 'Nachkauf', verkauf: 'Verkauf', pruefen: 'Prüfen' };

/** Käufe im Kalendermonat des Stichtags in einem Depot (Einträge ohne Depot zählen überall). */
export function buysInMonth(journal, isoDate, depotId) {
  const month = isoDate.slice(0, 7);
  return journal.entries.filter((e) => e.kind === 'trade' && e.side === 'buy' && e.date?.slice(0, 7) === month && (!e.depotId || e.depotId === depotId)).length;
}

/**
 * Zurückgestellte Signale (Journal-Einträge «signal_snooze»). Der letzte Eintrag pro Signal gilt.
 *   mode 'date'     (auch ältere Einträge ohne mode): still bis `until`
 *   mode 'stronger' nur Kaufsignale: still, bis der Kurs `target` erreicht und die Regel dann noch gilt,
 *                   spätestens bis `until`
 *   mode 'end'      still, bis das Signal endet; entsteht es später neu, meldet es sich wieder
 *   mode 'cancel'   Zurückstellen aufgehoben
 * Was der Prüflauf dazu festhält, steht in state.json unter snoozes:
 *   { reached: { [Eintrag-id]: Datum }, ended: { [Eintrag-id]: Datum } }
 */
export function snoozeEntry(journal, key) {
  let last = null;
  for (const e of journal?.entries || []) if (e.kind === 'signal_snooze' && e.key === key) last = e;
  return last;
}

/** Status eines Eintrags: { active, stronger } (stronger = Kursziel fürs Wiedermelden erreicht). */
function snoozeStatus(e, today, close, snoozes) {
  if (!e || e.mode === 'cancel') return { active: false, stronger: false };
  if (e.mode === 'end') return { active: !snoozes?.ended?.[e.id], stronger: false };
  if (e.mode === 'stronger' && (snoozes?.reached?.[e.id] || (close != null && e.target > 0 && close <= e.target))) return { active: false, stronger: true };
  return { active: e.until >= today, stronger: false };
}

/** Bis wann ein Signal zurückgestellt ist, oder null (auch bei «bis das Signal endet»). */
export function snoozedUntil(journal, key, today) {
  const e = snoozeEntry(journal, key);
  return e && snoozeStatus(e, today).active ? e.until || null : null;
}

/**
 * Markiert zurückgestellte Signale (state 'snoozed') und setzt den Status neu.
 * Wird vom Prüflauf und von der App (für frisch zurückgestellte Signale) verwendet.
 */
export function applySnoozes(items, journal, today, { quotes = {}, snoozes = null } = {}) {
  for (const it of items || []) {
    for (const s of it.signals || []) {
      if (s.state !== 'triggered' && s.state !== 'queued') continue;
      const e = snoozeEntry(journal, s.key);
      const st = snoozeStatus(e, today, quotes[it.symbol]?.close, snoozes);
      if (st.active) {
        s.state = 'snoozed';
        s.snoozeId = e.id;
        s.snoozeMode = e.mode || 'date';
        if (e.until) s.snoozedUntil = e.until;
        if (e.mode === 'stronger') s.snoozeTarget = e.target;
        if (e.note) s.snoozeNote = e.note;
      } else if (st.stronger) s.strongerId = e.id;
    }
    it.status = statusOf(it.signals || []);
  }
  return items;
}

/**
 * Nach dem Prüflauf festhalten, welche Kursziele erreicht und welche Signale beendet sind.
 * Ein Signal gilt erst als beendet, wenn die Regel auch nicht mehr «in der Nähe» ist, damit ein
 * Titel genau an der Schwelle nicht dauernd neu meldet. Ohne frischen Kurs bleibt alles, wie es ist.
 */
export function updateSnoozes(items, journal, quotes, prev, today) {
  const out = { reached: {}, ended: {} };
  const latest = new Map();
  for (const e of journal?.entries || []) if (e.kind === 'signal_snooze' && e.key && e.id) latest.set(e.key, e);
  for (const e of latest.values()) {
    const it = (items || []).find((i) => i.symbol === e.symbol && (e.depotId ? i.depotId === e.depotId : true));
    if (e.mode === 'stronger') {
      const hit = it?.signals.some((s) => s.strongerId === e.id);
      if (prev?.reached?.[e.id] || hit) out.reached[e.id] = prev?.reached?.[e.id] || today;
    } else if (e.mode === 'end') {
      const q = quotes?.[e.symbol];
      const unknown = it && (it.noPrice || !q || q.stale);
      const alive = it?.signals.some((s) => s.key === e.key || (s.ruleId === e.ruleId && s.state === 'near'));
      if (prev?.ended?.[e.id] || (!unknown && !alive)) out.ended[e.id] = prev?.ended?.[e.id] || today;
    }
  }
  return out;
}

export const LEVELS = {
  urgent: { label: 'Dringend', hint: 'heute oder morgen handeln' },
  plan: { label: 'Einplanen', hint: 'in den nächsten Tagen entscheiden' },
  watch: { label: 'Beobachten', hint: 'nichts zu tun' },
  later: { label: 'Zurückgestellt', hint: '' },
};

/**
 * Dringlichkeit eines Signals: urgent (rot), plan (orange), watch (blau), later (zurückgestellt).
 * rules: Regelliste, um Verkaufsmarken nach oben (Gewinnziel) von Stops zu unterscheiden.
 */
export function signalLevel(s, rules = []) {
  if (s.state === 'snoozed') return 'later';
  if (s.state !== 'triggered' || s.blockedBy) return 'watch';
  if (s.ruleType === 'dividend_cut') return 'urgent';
  if (s.action !== 'verkauf') return 'plan';
  if (s.ruleType === 'take_profit' || s.ruleType === 'max_weight') return 'plan';
  if (s.ruleType === 'price_level' && rules.find((r) => r.id === s.ruleId)?.params?.direction === 'above') return 'plan';
  return 'urgent';
}
