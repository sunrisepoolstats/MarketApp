// Rangliste für Käufe und Verkäufe. Rechnet nur in der App (nicht im Prüflauf),
// damit Änderungen an den Gewichten sofort sichtbar sind.
//
// Vier Faktoren, je 0..1, gewichtet zu 0..100 Punkten:
//   room     Platz im Depot (Maximalgewicht, Sektor-Budget, Anzahl Titel im Sektor)
//   price    Kurs-Situation (Rücksetzer im Trend, Erholung nach Schwäche, Dividendenrendite)
//   analyst  Analysten- und News-Trend aus der wöchentlichen Websuche (research/analysts.json)
//   thesis   letzter Thesen-Check
// Die Verkaufs-Rangliste nutzt dieselben Gewichte, mit umgekehrter Bedeutung.

import { valuate, posKey, normalizeDepot } from './portfolio.js';
import { appliesTo, volStopDistance, RULE_TYPES } from './rules.js';

export const RANK_FACTORS = {
  room: {
    label: 'Platz im Depot',
    help: 'Wie viel Raum der Titel und sein Sektor noch haben: Abstand zum Maximalgewicht und zum Sektor-Budget. Neue Titel in einem Sektor, der schon genug Titel hat (Sektorbetrag ÷ 1\'500 CHF, 2 bis 6), bekommen hier nichts. Beim Verkauf zählt umgekehrt das Übergewicht.',
  },
  price: {
    label: 'Kurs-Situation',
    help: 'Wie günstig der Moment ist: Rücksetzer im intakten Aufwärtstrend, Erholung nach längerer Schwäche (wieder über der 200-Tage-Linie) oder, bei Dividendentiteln, Rendite über der Kaufmarke. Beim Verkauf: gebrochener Trend und Nähe zum Stop.',
  },
  analyst: {
    label: 'Analysten und News',
    help: 'Richtung der Analysten-Einschätzungen und wichtige News der letzten Wochen, aus der wöchentlichen Websuche (−2 bis +2; jeder Titel spätestens alle 4 Wochen). Ohne aktuelle Daten neutral.',
  },
  thesis: {
    label: 'These',
    help: 'Ergebnis des letzten Thesen-Checks: «auf Kurs» voll, «verzögert» wenig, «gescheitert» nichts. Ohne Thesen-Check neutral.',
  },
};

export const DEFAULT_WEIGHTS = { room: 30, price: 30, analyst: 20, thesis: 20 };
export const MIN_POSITION_CHF = 1500;
const TINY_CHF = 300; // Kleinstpositionen (z.B. Reste) nicht ranken
const ANALYST_MAX_AGE_DAYS = 35; // Websuche frischt jeden Titel spätestens nach 4 Wochen auf

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const pct = (x) => `${(x * 100).toFixed(1)} %`;

export function weightsOf(rules) {
  const w = { ...DEFAULT_WEIGHTS, ...(rules?.ranking?.weights || {}) };
  for (const k of Object.keys(DEFAULT_WEIGHTS)) w[k] = Math.max(0, Number(w[k]) || 0);
  return w;
}

/** Erlaubte Anzahl Titel in einem Sektor nach der Faustregel (Sektorbetrag ÷ Mindestgrösse, 2 bis 6). */
export function maxTitlesInSector(sectorChf, minChf = MIN_POSITION_CHF) {
  return Math.max(2, Math.min(6, Math.floor(sectorChf / minChf)));
}

function score(parts, w) {
  const sum = Object.keys(DEFAULT_WEIGHTS).reduce((a, k) => a + w[k], 0);
  if (!sum) return 0;
  return Math.round(Object.keys(DEFAULT_WEIGHTS).reduce((a, k) => a + w[k] * parts[k], 0) / sum * 100);
}

function lastThesisVerdict(journal, symbol, depotId) {
  const e = [...(journal?.entries || [])].reverse().find((x) => x.kind === 'thesis_check' && x.symbol === symbol && (!depotId || !x.depotId || x.depotId === depotId));
  return e?.verdict || null;
}

function analystOf(research, symbol, today) {
  const r = research?.items?.[symbol];
  if (!r || typeof r.score !== 'number') return { value: 0.5, info: null };
  const age = (Date.parse(today) - Date.parse(r.asOf || research.updatedAt || today)) / 86400000;
  if (age > ANALYST_MAX_AGE_DAYS) return { value: 0.5, info: { ...r, stale: true } };
  return { value: clamp((r.score + 2) / 4), info: r };
}

/**
 * Kurs-Situation für einen Kauf (0..1) mit Hinweisen.
 * divRule: Dividenden-Kaufregel, die für den Titel gilt (oder null).
 */
export function buyPriceFactor(q, divRule = null) {
  const notes = [];
  if (!q || q.close == null) return { value: 0, notes: ['kein Kurs'] };
  if (divRule && q.divYield != null) {
    const p = divRule.params || {};
    const th = p.mode === 'fixed' ? Number(p.value) / 100 : q.divYieldAvg5y > 0 ? q.divYieldAvg5y * (1 + Number(p.value || 0) / 100) : null;
    if (th > 0) {
      const ratio = q.divYield / th;
      notes.push(`Rendite ${pct(q.divYield)} (Marke ${pct(th)})`);
      return { value: clamp((ratio - 0.85) / 0.3), notes };
    }
  }
  const dd = q.high52w ? 1 - q.close / q.high52w : 0;
  if (q.sma200 == null) {
    notes.push('junge Kursreihe (keine 200-Tage-Linie)');
    return { value: clamp(dd / 0.15) * 0.6, notes };
  }
  const recovering = q.low52w > 0 && q.high52w > 0 && q.low52w <= 0.8 * q.high52w && q.close >= q.sma200 && q.sma50 != null && q.prevSma50 != null && q.sma50 > q.prevSma50 && dd >= 0.1;
  if (recovering) {
    notes.push('Erholung nach Schwäche');
    return { value: 1, notes, recovery: true };
  }
  if (q.close < q.sma200) {
    notes.push('unter 200-Tage-Linie');
    return { value: 0.1, notes };
  }
  if (dd < 0.05) return { value: (dd / 0.05) * 0.3, notes: ['nahe am Hoch'] };
  notes.push(`Rücksetzer ${pct(dd)}`);
  return { value: dd <= 0.25 ? clamp(0.3 + ((dd - 0.05) / 0.1) * 0.7) : 0.6, notes };
}

/**
 * Rangliste berechnen.
 * @returns {{ buy: object[], sell: object[] }}  je Eintrag: symbol, name, kind, depotId, total, parts, notes, signal
 */
export function rank({ depot: rawDepot, watchlist, rules, prices, signals, journal, research, state, today, weights }) {
  const depot = normalizeDepot(rawDepot);
  const w = weights || weightsOf(rules);
  const ruleList = (rules?.rules || []).filter((r) => r.enabled);
  const quotes = prices?.quotes || {};
  const fx = prices?.fx || {};
  const sigItems = signals?.items || [];

  // Werte und Gewichte pro Depot (inkl. Barbestand)
  const perDepot = new Map();
  for (const dp of depot.depots) {
    const v = valuate(depot.positions.filter((p) => p.depotId === dp.id), quotes, fx, depot.depots);
    const total = v.totalChf + Math.max(dp.cashChf ?? 0, 0);
    const weight = new Map(v.rows.map((r) => [r.symbol, total > 0 && r.valueChf != null ? (r.valueChf / total) * 100 : 0]));
    const value = new Map(v.rows.map((r) => [r.symbol, r.valueChf ?? 0]));
    perDepot.set(dp.id, { total, weight, value, rows: v.rows });
  }

  const sectorsFor = (symbol, depotId) => ruleList.filter((r) => r.type === 'sector_budget' && (r.scope?.symbols || []).includes(symbol) && (!r.scope?.depotIds?.length || r.scope.depotIds.includes(depotId)));
  const sectorInfo = (rule, depotId) => {
    const d = perDepot.get(depotId);
    const held = d.rows.filter((r) => (rule.scope?.symbols || []).includes(r.symbol) && (d.value.get(r.symbol) || 0) >= TINY_CHF);
    const weightSum = held.reduce((a, r) => a + (d.weight.get(r.symbol) || 0), 0);
    const maxTitles = maxTitlesInSector((Number(rule.params.pct) / 100) * d.total);
    return { name: rule.params.name, pct: Number(rule.params.pct), weight: weightSum, count: held.length, maxTitles };
  };
  const signalOf = (symbol, depotId, kind) => {
    const it = sigItems.find((i) => i.symbol === symbol && (kind === 'watch' ? i.kind === 'watch' : i.depotId === depotId));
    return it?.signals || [];
  };

  const buy = [];
  const sell = [];
  const candidates = [
    ...depot.positions.map((p) => ({ symbol: p.symbol, name: p.name, kind: 'position', depotId: p.depotId, held: true })),
    ...(watchlist?.items || []).filter((x) => x.depotId && !depot.positions.some((p) => p.symbol === x.symbol && p.depotId === x.depotId)).map((x) => ({ symbol: x.symbol, name: x.name, kind: 'watch', depotId: x.depotId, held: false })),
  ];

  for (const c of candidates) {
    const d = perDepot.get(c.depotId);
    if (!d) continue;
    if (c.held && (d.value.get(c.symbol) || 0) < TINY_CHF) continue;
    const q = quotes[c.symbol];
    const wNow = c.held ? d.weight.get(c.symbol) || 0 : 0;
    const maxRule = ruleList.find((r) => r.type === 'max_weight' && appliesTo(r, c.symbol, c.held ? c.depotId : c.depotId));
    const secs = sectorsFor(c.symbol, c.depotId).map((r) => sectorInfo(r, c.depotId));
    const notes = [];

    // Platz im Depot
    const roomW = maxRule ? clamp(1 - wNow / Number(maxRule.params.pct)) : 0.5;
    let roomS = 0.5;
    if (secs.length) {
      roomS = Math.min(...secs.map((s) => clamp(1 - s.weight / s.pct)));
      for (const s of secs) {
        if (s.weight >= s.pct) notes.push(`Sektor «${s.name}» voll (${s.weight.toFixed(1)} % von ${s.pct} %)`);
        if (!c.held && s.count >= s.maxTitles) {
          roomS = 0;
          notes.push(`Sektor «${s.name}» hat schon ${s.count} Titel (Faustregel max. ${s.maxTitles})`);
        }
      }
    }
    if (maxRule && wNow >= Number(maxRule.params.pct)) notes.push(`Maximalgewicht erreicht (${wNow.toFixed(1)} %)`);
    const room = (roomW + roomS) / 2;

    // Analysten, These
    const an = analystOf(research, c.symbol, today);
    const verdict = c.held ? lastThesisVerdict(journal, c.symbol, c.depotId) : null;
    const thesis = verdict === 'on_track' ? 1 : verdict === 'delayed' ? 0.25 : verdict === 'failed' ? 0 : 0.5;
    const basket = ruleList.some((r) => r.type === 'thesis_review' && appliesTo(r, c.symbol, c.depotId));

    // Kauf: nur Titel, für die eine Kauf- oder Nachkaufregel gilt (Umbau-Kandidaten ohne Zukauf fallen weg)
    const buyRules = ruleList.filter((r) => ['kauf', 'nachkauf'].includes(RULE_TYPES[r.type]?.group) && !RULE_TYPES[r.type]?.constraint && (c.kind === 'watch' ? (r.scope?.all || (r.scope?.symbols || []).includes(c.symbol)) && !r.scope?.depotIds?.length : appliesTo(r, c.symbol, c.depotId)));
    const wlEntry = c.kind === 'watch' && Number((watchlist?.items || []).find((x) => x.symbol === c.symbol)?.entryPrice) > 0;
    const buyable = buyRules.length > 0 || wlEntry;
    const divRule = ruleList.find((r) => r.type === 'dividend_yield_buy' && (c.kind === 'watch' ? (r.scope?.symbols || []).includes(c.symbol) && !r.scope?.depotIds?.length : appliesTo(r, c.symbol, c.depotId)));
    const pb = buyPriceFactor(q, divRule);
    const bParts = { room, price: pb.value, analyst: an.value, thesis };
    const sigs = signalOf(c.symbol, c.depotId, c.kind);
    const buySig = sigs.find((s) => (s.action === 'kauf' || s.action === 'nachkauf') && ['triggered', 'queued'].includes(s.state));
    if (buyable) buy.push({ ...c, weight: wNow, total: score(bParts, w), parts: bParts, notes: [...pb.notes, ...notes], analyst: an.info, verdict, recovery: !!pb.recovery, signal: buySig ? { state: buySig.state, text: buySig.text, blockedBy: buySig.blockedBy || null, action: buySig.action, ruleType: buySig.ruleType, ruleId: buySig.ruleId } : null });

    // Verkauf (nur gehaltene Titel)
    if (!c.held) continue;
    const overW = maxRule ? clamp((wNow / Number(maxRule.params.pct) - 0.6) / 0.6) : 0.3;
    const overS = secs.length ? Math.max(...secs.map((s) => clamp((s.weight / s.pct - 0.8) / 0.4))) : 0.3;
    const sNotes = [];
    let sp = 0;
    if (q?.close != null) {
      const dd = q.high52w ? 1 - q.close / q.high52w : 0;
      if (q.sma200 != null && q.close < q.sma200) {
        sp = 0.5 + clamp((dd - 0.1) / 0.3) * 0.5;
        sNotes.push('unter 200-Tage-Linie');
      } else sp = clamp((dd - 0.1) / 0.3) * 0.5;
      const vs = ruleList.find((r) => r.type === 'vol_stop' && appliesTo(r, c.symbol, c.depotId));
      const hi = state?.highSinceBuy?.[`${c.depotId}/${c.symbol}`]?.high ?? state?.highSinceBuy?.[c.symbol]?.high;
      const dist = vs ? volStopDistance(q.vol1y, vs.params || {}) : null;
      if (dist && hi) {
        const prox = clamp((1 - q.close / Math.max(hi, q.close)) / dist);
        if (prox >= 0.7) sNotes.push(`nahe am Volatilitäts-Stop (${Math.round(prox * 100)} % des Abstands)`);
        sp = Math.max(sp, prox);
      }
    }
    if (basket) {
      sp *= 0.5;
      sNotes.push('Korb: Thesen-Check entscheidet');
    }
    if (maxRule && wNow > Number(maxRule.params.pct)) sNotes.push(`übergewichtet (${wNow.toFixed(1)} % von max. ${maxRule.params.pct} %)`);
    for (const s of secs) if (s.weight > s.pct) sNotes.push(`Sektor «${s.name}» über Budget`);
    const sParts = { room: (overW + overS) / 2, price: sp, analyst: 1 - an.value, thesis: 1 - thesis };
    const sellSig = sigs.find((s) => s.action === 'verkauf' && s.state === 'triggered');
    sell.push({ ...c, weight: wNow, total: score(sParts, w), parts: sParts, notes: sNotes, analyst: an.info, verdict, signal: sellSig ? { state: sellSig.state, text: sellSig.text, action: sellSig.action, ruleType: sellSig.ruleType, ruleId: sellSig.ruleId } : null });
  }

  const byTotal = (a, b) => b.total - a.total || a.symbol.localeCompare(b.symbol);
  return { buy: buy.sort(byTotal), sell: sell.sort(byTotal), weights: w };
}
