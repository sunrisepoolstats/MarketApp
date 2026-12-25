// Depotbewertung und Nachführung von Positionen aus Journal-Trades.
// Reine Funktionen, laufen im Browser und in Node.

/** Id des Depots, in das bestehende Positionen ohne Depot-Zuordnung gehören. */
export const DEFAULT_DEPOT_ID = 'd_haupt';

const known = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * Bringt depot.json in das Format mit mehreren Depots, ohne Daten zu verlieren:
 * { depots: [{ id, name, bank, purpose, note, basis }], positions: [{ ..., depotId }] }
 * basis: 'start' (Standard, «Neustart»: Regeln und G/V ab Startkurs) oder 'cost' (ab Einstand, wo bekannt).
 * cashChf: Barbestand bzw. freier Investitionsbetrag des Depots in CHF, oder null (nicht erfasst).
 * dividendPoolChf: erhaltene Dividenden, die noch nicht wieder investiert sind (Käufe im Depot bauen ihn ab).
 * Ältere Dateien ohne depots-Liste bekommen ein Depot «Hauptdepot», alle
 * Positionen werden ihm zugeordnet. Gibt eine neue Kopie zurück.
 */
export function normalizeDepot(depot) {
  const d = { ...(depot || {}) };
  let depots = Array.isArray(d.depots) ? d.depots.map((x) => ({ bank: '', purpose: '', note: '', ...x, basis: x.basis === 'cost' ? 'cost' : 'start', cashChf: known(x.cashChf) ? x.cashChf : null, dividendPoolChf: known(x.dividendPoolChf) ? x.dividendPoolChf : 0 })) : [];
  if (depots.length === 0) depots = [{ id: DEFAULT_DEPOT_ID, name: 'Hauptdepot', bank: '', purpose: '', note: '', basis: 'start', cashChf: null, dividendPoolChf: 0 }];
  const ids = new Set(depots.map((x) => x.id));
  const fallback = depots[0].id;
  d.depots = depots;
  d.positions = (d.positions || []).map((p) => ({ ...p, depotId: ids.has(p.depotId) ? p.depotId : fallback }));
  return d;
}

/** Eindeutiger Schlüssel einer Position: derselbe Titel kann in mehreren Depots liegen. */
export function posKey(p) {
  return `${p.depotId || DEFAULT_DEPOT_ID}/${p.symbol}`;
}

/**
 * Wählt Positionen nach Ansicht aus.
 * view: { by: 'all' } | { by: 'depot', value: id } | { by: 'bank', value } | { by: 'purpose', value }
 */
export function filterPositions(depot, view) {
  if (!view || view.by === 'all') return depot.positions;
  const match = new Set(depot.depots.filter((x) => (view.by === 'depot' ? x.id : (x[view.by] || '')) === view.value).map((x) => x.id));
  return depot.positions.filter((p) => match.has(p.depotId));
}

/**
 * Summen nach Depot, Bank oder Zweck.
 * by: 'depot' | 'bank' | 'purpose'
 * Rückgabe: [{ key, label, depots: [ids], positions, valueChf, costChf, pnlChf, pnlPct, sharePct }]
 */
export function groupTotals(depot, quotes = {}, fx = {}, by = 'depot') {
  const v = valuate(depot.positions, quotes, fx, depot.depots);
  const groups = new Map();
  for (const dp of depot.depots) {
    const key = by === 'depot' ? dp.id : dp[by] || '';
    const label = by === 'depot' ? dp.name : dp[by] || '(ohne Angabe)';
    if (!groups.has(key)) groups.set(key, { key, label, depots: [], positions: 0, valueChf: 0, costChf: 0, costedValueChf: 0, cashChf: null, dividendPoolChf: 0 });
    groups.get(key).depots.push(dp.id);
    if (known(dp.cashChf)) groups.get(key).cashChf = (groups.get(key).cashChf ?? 0) + dp.cashChf;
    groups.get(key).dividendPoolChf += dp.dividendPoolChf || 0;
  }
  const byDepot = new Map(depot.depots.map((dp) => [dp.id, by === 'depot' ? dp.id : dp[by] || '']));
  for (const r of v.rows) {
    const g = groups.get(byDepot.get(r.depotId));
    if (!g) continue;
    g.positions++;
    g.valueChf += r.valueChf ?? 0;
    if (r.valueChf != null && known(r.basisChf)) {
      g.costChf += r.basisChf;
      g.costedValueChf += r.valueChf;
    }
  }
  return [...groups.values()].map(({ costedValueChf, ...g }) => ({
    ...g,
    pnlChf: costedValueChf - g.costChf,
    pnlPct: g.costChf > 0 ? ((costedValueChf - g.costChf) / g.costChf) * 100 : null,
    sharePct: v.totalChf > 0 ? (g.valueChf / v.totalChf) * 100 : null,
  }));
}

/**
 * Welche Angaben einer Position fehlen noch? Unvollständige Positionen dürfen
 * gespeichert werden; fehlende Werte fliessen nicht in Summen und Regeln ein.
 */
export function missingFields(p) {
  // Ein unbekannter Einstand ist kein Mangel: dann gilt der Startkurs.
  const m = [];
  if (!known(p.shares)) m.push('Anzahl');
  if (!p.currency) m.push('Währung');
  return m;
}


/**
 * Bezugsgrösse einer Position für G/V und Regeln.
 * depotBasis 'start': Startkurs (Stichtag). 'cost': Einstand, falls bekannt (> 0), sonst Startkurs.
 * Rückgabe { kind: 'start'|'cost'|null, price, chf, since } – since ist das Datum, ab dem der
 * Höchstkurs für den Trailing-Stop zählt.
 */
export function basisOf(p, depotBasis = 'start') {
  const cost = p.costPrice > 0 ? { kind: 'cost', price: p.costPrice, chf: known(p.costChf) ? p.costChf : null, since: p.openedAt || p.startDate || null } : null;
  const start = known(p.startPrice) && p.startPrice > 0 ? { kind: 'start', price: p.startPrice, chf: known(p.startChf) ? p.startChf : null, since: p.startDate || p.openedAt || null } : null;
  if (depotBasis === 'cost' && cost) return cost;
  return start || cost || { kind: null, price: null, chf: null, since: p.openedAt || null };
}

/** Basis-Einstellung pro Depot-Id. */
export function basisMap(depots) {
  return new Map((depots || []).map((x) => [x.id, x.basis === 'cost' ? 'cost' : 'start']));
}

/**
 * Setzt den Startkurs einer Position auf den Schlusskurs aus quote (Stichtag = Kursdatum).
 * force=false: nur wenn noch keiner gesetzt ist; ergänzt sonst nur einen fehlenden CHF-Betrag.
 */
export function withStart(p, quote, fx, { force = false } = {}) {
  if (!force && known(p.startPrice)) {
    if (!known(p.startChf) && known(p.shares)) {
      const r = p.startFx ?? fxRate(fx, p.currency);
      if (r) return { ...p, startChf: round(p.shares * p.startPrice * r, 2) };
    }
    return p;
  }
  if (!(quote?.close > 0)) return p;
  const rate = fxRate(fx, p.currency);
  return {
    ...p,
    startPrice: quote.close,
    startDate: quote.date || null,
    startFx: rate,
    startChf: known(p.shares) && rate ? round(p.shares * quote.close * rate, 2) : null,
  };
}

/** Ergänzt fehlende Startkurse aus den letzten Kursen. Rückgabe { depot, changed: [Schlüssel] }. */
export function fillStartPrices(depot, prices) {
  const changed = [];
  const positions = depot.positions.map((p) => {
    const n = withStart(p, prices?.quotes?.[p.symbol], prices?.fx || {});
    if (n !== p) changed.push(posKey(p));
    return n;
  });
  return { depot: { ...depot, positions }, changed };
}

export function fxRate(fx, currency) {
  if (!currency) return null;
  if (currency === 'CHF') return 1;
  const r = fx?.[currency];
  return typeof r === 'number' && r > 0 ? r : null;
}

/**
 * Bewertet alle Positionen in Originalwährung und CHF.
 * @param positions depot.positions
 * @param quotes    prices/latest.json -> quotes (nach Symbol)
 * @param fx        prices/latest.json -> fx (Währung -> CHF)
 */
export function valuate(positions, quotes = {}, fx = {}, depots = null) {
  // Ohne Depotangaben gilt der Einstand (wo bekannt), sonst die Einstellung des Depots.
  const bm = depots ? basisMap(depots) : null;
  const rows = positions.map((p) => {
    const b = basisOf(p, bm ? bm.get(p.depotId) || 'start' : 'cost');
    const q = quotes[p.symbol];
    const price = q?.close ?? null;
    const rate = fxRate(fx, p.currency);
    const valueLocal = price != null && known(p.shares) ? price * p.shares : null;
    const valueChf = valueLocal != null && rate != null ? valueLocal * rate : null;
    const pnlPct = price != null && b.price > 0 ? (price / b.price - 1) * 100 : null;
    const pnlChf = valueChf != null && b.chf > 0 ? valueChf - b.chf : null;
    const pnlPctChf = pnlChf != null ? (pnlChf / b.chf) * 100 : null;
    const incomplete = missingFields(p);
    return { ...p, price, priceDate: q?.date ?? null, changePct: q?.changePct ?? null, valueLocal, valueChf, pnlPct, pnlChf, pnlPctChf, fx: rate, incomplete, basisKind: b.kind, basisPrice: b.price, basisChf: b.chf, basisSince: b.since };
  });
  const totalChf = rows.reduce((s, r) => s + (r.valueChf ?? 0), 0);
  // Basis nur dort zählen, wo auch ein Wert da ist; sonst wäre der Gewinn verzerrt.
  const both = rows.filter((r) => r.valueChf != null && known(r.basisChf));
  const costTotalChf = both.reduce((s, r) => s + r.basisChf, 0);
  for (const r of rows) r.weightPct = totalChf > 0 && r.valueChf != null ? (r.valueChf / totalChf) * 100 : null;
  const missing = rows.filter((r) => r.valueChf == null && known(r.shares)).map((r) => r.symbol);
  const incomplete = rows.filter((r) => r.incomplete.length).map((r) => r.symbol);
  return { rows, totalChf, costTotalChf, pnlChf: both.reduce((s, r) => s + r.valueChf, 0) - costTotalChf, missing, incomplete };
}

const round = (x, d = 6) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Wendet einen Trade auf das Depot an und gibt ein neues Depot zurück.
 * trade: { side:'buy'|'sell', symbol, depotId (ohne Angabe: erstes Depot), shares, price (Originalwährung), fxRate (-> CHF), feesChf,
 *          date, meta?: {yahoo,name,type,currency} für neue Positionen }
 * Rückgabe: { depot, realizedChf, realizedBasis, cashAfter } (realized* nur bei Verkauf; cashAfter = freier Betrag danach oder null)
 */
export function applyTrade(depot, trade) {
  const base = normalizeDepot(depot);
  const depotId = trade.depotId || base.depots[0].id;
  if (!base.depots.some((x) => x.id === depotId)) throw new Error('Unbekanntes Depot.');
  const depotName = base.depots.find((x) => x.id === depotId).name;
  const positions = base.positions.map((p) => ({ ...p }));
  const idx = positions.findIndex((p) => p.symbol === trade.symbol && p.depotId === depotId);
  const qty = Number(trade.shares);
  const price = Number(trade.price);
  const rate = Number(trade.fxRate) || 1;
  const fees = Number(trade.feesChf) || 0;
  if (!(qty > 0) || !(price >= 0)) throw new Error('Stückzahl und Kurs müssen positiv sein.');
  let realizedChf = null;
  let realizedBasis = null;

  if (trade.side === 'buy') {
    const addChf = qty * price * rate + fees;
    if (idx === -1) {
      const m = trade.meta || {};
      positions.push({
        symbol: trade.symbol,
        depotId,
        yahoo: m.yahoo || trade.symbol,
        name: m.name || '',
        type: m.type || 'Aktie',
        currency: m.currency || 'USD',
        broker: m.broker || '',
        shares: qty,
        costPrice: round(price),
        costChf: round(addChf, 2),
        openedAt: trade.date,
        // Neu gekauft: Startkurs = Kaufkurs
        startPrice: round(price),
        startDate: trade.date,
        startFx: rate,
        startChf: round(addChf, 2),
        ...(m.specialDividends ? { specialDividends: m.specialDividends } : {}),
        note: '',
      });
    } else {
      const p = positions[idx];
      if (!known(p.shares)) throw new Error(`Bei ${p.symbol} fehlt die Anzahl. Bitte zuerst über «Korrigieren» ergänzen.`);
      const newShares = p.shares + qty;
      // Fehlt der bisherige Einstand, bleibt der Durchschnitt unbekannt.
      p.costPrice = known(p.costPrice) ? round((p.shares * p.costPrice + qty * price) / newShares) : null;
      p.costChf = known(p.costChf) ? round(p.costChf + addChf, 2) : null;
      if (known(p.startPrice)) {
        p.startPrice = round((p.shares * p.startPrice + qty * price) / newShares);
        p.startChf = known(p.startChf) ? round(p.startChf + addChf, 2) : null;
      }
      p.shares = newShares;
    }
  } else if (trade.side === 'sell') {
    if (idx === -1) throw new Error(`${trade.symbol} ist nicht im Depot «${depotName}».`);
    const p = positions[idx];
    if (!known(p.shares)) throw new Error(`Bei ${p.symbol} fehlt die Anzahl. Bitte zuerst über «Korrigieren» ergänzen.`);
    if (qty > p.shares + 1e-9) throw new Error(`Es sind nur ${p.shares} Stück ${p.symbol} im Depot «${depotName}».`);
    // Realisierter Gewinn gegenüber der Basis des Depots (Startkurs oder Einstand); unbekannt bleibt null.
    const b = basisOf(p, base.depots.find((x) => x.id === depotId).basis);
    const part = qty / p.shares;
    if (known(b.chf)) {
      realizedChf = round(qty * price * rate - fees - b.chf * part, 2);
      realizedBasis = b.kind;
    }
    if (known(p.costChf)) p.costChf = round(p.costChf * (1 - part), 2);
    if (known(p.startChf)) p.startChf = round(p.startChf * (1 - part), 2);
    p.shares = round(p.shares - qty);
    if (p.shares <= 1e-9) positions.splice(idx, 1);
  } else {
    throw new Error('Unbekannte Trade-Richtung.');
  }
  // Barbestand: Kauf (inkl. Gebühren) zieht ab, Verkauf (nach Gebühren) zählt dazu – nur wenn erfasst.
  // Dividenden zum Reinvestieren: ein Kauf im Depot gilt zuerst als Reinvestition und baut sie ab.
  let reinvestedChf = 0;
  const depots = base.depots.map((x) => {
    if (x.id !== depotId) return x;
    const y = { ...x };
    if (known(x.cashChf)) {
      const delta = trade.side === 'buy' ? -(qty * price * rate + fees) : qty * price * rate - fees;
      y.cashChf = round(x.cashChf + delta, 2);
    }
    if (trade.side === 'buy' && x.dividendPoolChf > 0) {
      reinvestedChf = round(Math.min(x.dividendPoolChf, qty * price * rate + fees), 2);
      y.dividendPoolChf = round(x.dividendPoolChf - reinvestedChf, 2);
    }
    return y;
  });
  const cashAfter = depots.find((x) => x.id === depotId).cashChf;
  return { depot: { ...base, depots, positions }, realizedChf, realizedBasis, cashAfter, reinvestedChf };
}

/**
 * Bucht eine Dividendengutschrift in ein Depot.
 * div: { depotId, netChf (gutgeschrieben, nach Quellensteuer), toCash = true }
 * Der Betrag zählt zum Barbestand (falls erfasst) und zu den Dividenden zum Reinvestieren.
 * Rückgabe: { depot, cashAfter, poolAfter }
 */
export function applyDividend(depot, div) {
  const base = normalizeDepot(depot);
  const depotId = div.depotId || base.depots[0].id;
  if (!base.depots.some((x) => x.id === depotId)) throw new Error('Unbekanntes Depot.');
  const net = Number(div.netChf);
  if (!(net > 0)) throw new Error('Der Dividendenbetrag muss positiv sein.');
  const depots = base.depots.map((x) => {
    if (x.id !== depotId) return x;
    return {
      ...x,
      cashChf: known(x.cashChf) && div.toCash !== false ? round(x.cashChf + net, 2) : x.cashChf,
      dividendPoolChf: round((x.dividendPoolChf || 0) + net, 2),
    };
  });
  const dp = depots.find((x) => x.id === depotId);
  return { depot: { ...base, depots }, cashAfter: dp.cashChf, poolAfter: dp.dividendPoolChf };
}

/**
 * Dividenden laut Journal. depotId = null: alle Depots; symbol optional.
 * Rückgabe: { yearChf, prevYearChf, last12mChf, totalChf, withholdingYearChf, count, bySymbol: Map }
 */
export function dividendStats(journal, { depotId = null, depotIds = null, symbol = null, today } = {}) {
  const t = today || new Date().toISOString().slice(0, 10);
  const year = t.slice(0, 4);
  const prev = String(Number(year) - 1);
  const from12 = `${prev}${t.slice(4)}`;
  const r = { yearChf: 0, prevYearChf: 0, last12mChf: 0, totalChf: 0, withholdingYearChf: 0, count: 0, bySymbol: new Map() };
  for (const e of journal?.entries || []) {
    if (e.kind !== 'dividend' || !known(e.netChf)) continue;
    if (depotId && e.depotId !== depotId) continue;
    if (depotIds && !depotIds.includes(e.depotId)) continue;
    if (symbol && e.symbol !== symbol) continue;
    r.count++;
    r.totalChf += e.netChf;
    if (e.date?.startsWith(year)) {
      r.yearChf += e.netChf;
      if (known(e.withholdingChf)) r.withholdingYearChf += e.withholdingChf;
    }
    if (e.date?.startsWith(prev)) r.prevYearChf += e.netChf;
    if (e.date > from12 && e.date <= t) r.last12mChf += e.netChf;
    const k = e.symbol || '';
    r.bySymbol.set(k, (r.bySymbol.get(k) || 0) + e.netChf);
  }
  for (const k of ['yearChf', 'prevYearChf', 'last12mChf', 'totalChf', 'withholdingYearChf']) r[k] = round(r[k], 2);
  return r;
}

/** Anzahl Trades im Kalendermonat des Stichtags (YYYY-MM-DD). */
export function tradesInMonth(journal, isoDate) {
  const month = isoDate.slice(0, 7);
  return journal.entries.filter((e) => e.kind === 'trade' && e.date?.slice(0, 7) === month).length;
}

/**
 * Datum des letzten Kaufs eines Titels laut Journal, oder null.
 * Mit depotId zählen nur Käufe in diesem Depot (Einträge ohne Depot zählen überall).
 */
export function lastBuyDate(journal, symbol, depotId = null) {
  const buys = journal.entries
    .filter((e) => e.kind === 'trade' && e.side === 'buy' && e.symbol === symbol && (!depotId || !e.depotId || e.depotId === depotId))
    .map((e) => e.date);
  return buys.length ? buys.sort().at(-1) : null;
}

/** Regeltreue pro Monat: Anteil Trades mit auslösender Regel. */
export function ruleAdherence(journal) {
  const months = new Map();
  for (const e of journal.entries) {
    if (e.kind !== 'trade') continue;
    const m = e.date.slice(0, 7);
    const row = months.get(m) || { month: m, trades: 0, withRule: 0, realizedRuleChf: 0, realizedSpontChf: 0 };
    row.trades++;
    if (e.ruleId) row.withRule++;
    if (typeof e.realizedChf === 'number') {
      if (e.ruleId) row.realizedRuleChf += e.realizedChf;
      else row.realizedSpontChf += e.realizedChf;
    }
    months.set(m, row);
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month)).map((r) => ({ ...r, pct: r.trades ? (r.withRule / r.trades) * 100 : null }));
}
