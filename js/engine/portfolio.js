// Depotbewertung und Nachführung von Positionen aus Journal-Trades.
// Reine Funktionen, laufen im Browser und in Node.

/** Id des Depots, in das bestehende Positionen ohne Depot-Zuordnung gehören. */
export const DEFAULT_DEPOT_ID = 'd_haupt';

/**
 * Bringt depot.json in das Format mit mehreren Depots, ohne Daten zu verlieren:
 * { depots: [{ id, name, bank, purpose, note }], positions: [{ ..., depotId }] }
 * Ältere Dateien ohne depots-Liste bekommen ein Depot «Hauptdepot», alle
 * Positionen werden ihm zugeordnet. Gibt eine neue Kopie zurück.
 */
export function normalizeDepot(depot) {
  const d = { ...(depot || {}) };
  let depots = Array.isArray(d.depots) ? d.depots.map((x) => ({ bank: '', purpose: '', note: '', ...x })) : [];
  if (depots.length === 0) depots = [{ id: DEFAULT_DEPOT_ID, name: 'Hauptdepot', bank: '', purpose: '', note: '' }];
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
  const v = valuate(depot.positions, quotes, fx);
  const groups = new Map();
  for (const dp of depot.depots) {
    const key = by === 'depot' ? dp.id : dp[by] || '';
    const label = by === 'depot' ? dp.name : dp[by] || '(ohne Angabe)';
    if (!groups.has(key)) groups.set(key, { key, label, depots: [], positions: 0, valueChf: 0, costChf: 0, costedValueChf: 0 });
    groups.get(key).depots.push(dp.id);
  }
  const byDepot = new Map(depot.depots.map((dp) => [dp.id, by === 'depot' ? dp.id : dp[by] || '']));
  for (const r of v.rows) {
    const g = groups.get(byDepot.get(r.depotId));
    if (!g) continue;
    g.positions++;
    g.valueChf += r.valueChf ?? 0;
    if (r.valueChf != null && known(r.costChf)) {
      g.costChf += r.costChf;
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
  const m = [];
  if (!(typeof p.shares === 'number' && Number.isFinite(p.shares))) m.push('Anzahl');
  if (!(typeof p.costPrice === 'number' && Number.isFinite(p.costPrice))) m.push('Einstandskurs');
  else if (!(typeof p.costChf === 'number' && Number.isFinite(p.costChf))) m.push('Einstand CHF');
  if (!p.currency) m.push('Währung');
  return m;
}

const known = (x) => typeof x === 'number' && Number.isFinite(x);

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
export function valuate(positions, quotes = {}, fx = {}) {
  const rows = positions.map((p) => {
    const q = quotes[p.symbol];
    const price = q?.close ?? null;
    const rate = fxRate(fx, p.currency);
    const valueLocal = price != null && known(p.shares) ? price * p.shares : null;
    const valueChf = valueLocal != null && rate != null ? valueLocal * rate : null;
    const hasCost = p.costPrice > 0;
    const pnlPct = price != null && hasCost ? (price / p.costPrice - 1) * 100 : null;
    const pnlChf = valueChf != null && p.costChf > 0 ? valueChf - p.costChf : null;
    const pnlPctChf = pnlChf != null ? (pnlChf / p.costChf) * 100 : null;
    const incomplete = missingFields(p);
    return { ...p, price, priceDate: q?.date ?? null, changePct: q?.changePct ?? null, valueLocal, valueChf, pnlPct, pnlChf, pnlPctChf, fx: rate, incomplete };
  });
  const totalChf = rows.reduce((s, r) => s + (r.valueChf ?? 0), 0);
  // Einstand nur dort zählen, wo auch ein Wert da ist; sonst wäre der Gewinn verzerrt.
  const both = rows.filter((r) => r.valueChf != null && known(r.costChf));
  const costTotalChf = both.reduce((s, r) => s + r.costChf, 0);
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
 * Rückgabe: { depot, realizedChf } (realizedChf nur bei Verkauf)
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
        note: '',
      });
    } else {
      const p = positions[idx];
      if (!known(p.shares)) throw new Error(`Bei ${p.symbol} fehlt die Anzahl. Bitte zuerst über «Korrigieren» ergänzen.`);
      const newShares = p.shares + qty;
      // Fehlt der bisherige Einstand, bleibt der Durchschnitt unbekannt.
      p.costPrice = known(p.costPrice) ? round((p.shares * p.costPrice + qty * price) / newShares) : null;
      p.costChf = known(p.costChf) ? round(p.costChf + addChf, 2) : null;
      p.shares = newShares;
    }
  } else if (trade.side === 'sell') {
    if (idx === -1) throw new Error(`${trade.symbol} ist nicht im Depot «${depotName}».`);
    const p = positions[idx];
    if (!known(p.shares)) throw new Error(`Bei ${p.symbol} fehlt die Anzahl. Bitte zuerst über «Korrigieren» ergänzen.`);
    if (qty > p.shares + 1e-9) throw new Error(`Es sind nur ${p.shares} Stück ${p.symbol} im Depot «${depotName}».`);
    if (known(p.costChf)) {
      const soldCostChf = p.costChf * (qty / p.shares);
      realizedChf = round(qty * price * rate - fees - soldCostChf, 2);
      p.costChf = round(p.costChf - soldCostChf, 2);
    } // ohne bekannten Einstand bleibt der realisierte Gewinn offen (null)
    p.shares = round(p.shares - qty);
    if (p.shares <= 1e-9) positions.splice(idx, 1);
  } else {
    throw new Error('Unbekannte Trade-Richtung.');
  }
  return { depot: { ...base, positions }, realizedChf };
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
