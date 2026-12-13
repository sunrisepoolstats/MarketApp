// Depotbewertung und Nachführung von Positionen aus Journal-Trades.
// Reine Funktionen, laufen im Browser und in Node.

export function fxRate(fx, currency) {
  if (!currency || currency === 'CHF') return 1;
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
    const valueLocal = price != null ? price * p.shares : null;
    const valueChf = valueLocal != null && rate != null ? valueLocal * rate : null;
    const hasCost = p.costPrice > 0;
    const pnlPct = price != null && hasCost ? (price / p.costPrice - 1) * 100 : null;
    const pnlChf = valueChf != null && p.costChf > 0 ? valueChf - p.costChf : null;
    const pnlPctChf = pnlChf != null ? (pnlChf / p.costChf) * 100 : null;
    return { ...p, price, priceDate: q?.date ?? null, changePct: q?.changePct ?? null, valueLocal, valueChf, pnlPct, pnlChf, pnlPctChf, fx: rate };
  });
  const totalChf = rows.reduce((s, r) => s + (r.valueChf ?? 0), 0);
  const costTotalChf = rows.reduce((s, r) => s + (r.costChf ?? 0), 0);
  for (const r of rows) r.weightPct = totalChf > 0 && r.valueChf != null ? (r.valueChf / totalChf) * 100 : null;
  const missing = rows.filter((r) => r.valueChf == null).map((r) => r.symbol);
  return { rows, totalChf, costTotalChf, pnlChf: totalChf - costTotalChf, missing };
}

const round = (x, d = 6) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Wendet einen Trade auf das Depot an und gibt ein neues Depot zurück.
 * trade: { side:'buy'|'sell', symbol, shares, price (Originalwährung), fxRate (-> CHF), feesChf,
 *          date, meta?: {yahoo,name,type,currency} für neue Positionen }
 * Rückgabe: { depot, realizedChf } (realizedChf nur bei Verkauf)
 */
export function applyTrade(depot, trade) {
  const positions = depot.positions.map((p) => ({ ...p }));
  const idx = positions.findIndex((p) => p.symbol === trade.symbol);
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
      const newShares = p.shares + qty;
      p.costPrice = round((p.shares * p.costPrice + qty * price) / newShares);
      p.costChf = round((p.costChf || 0) + addChf, 2);
      p.shares = newShares;
    }
  } else if (trade.side === 'sell') {
    if (idx === -1) throw new Error(`${trade.symbol} ist nicht im Depot.`);
    const p = positions[idx];
    if (qty > p.shares + 1e-9) throw new Error(`Es sind nur ${p.shares} Stück ${p.symbol} im Depot.`);
    const soldCostChf = (p.costChf || 0) * (qty / p.shares);
    realizedChf = round(qty * price * rate - fees - soldCostChf, 2);
    p.shares = round(p.shares - qty);
    p.costChf = round((p.costChf || 0) - soldCostChf, 2);
    if (p.shares <= 1e-9) positions.splice(idx, 1);
  } else {
    throw new Error('Unbekannte Trade-Richtung.');
  }
  return { depot: { ...depot, positions }, realizedChf };
}

/** Anzahl Trades im Kalendermonat des Stichtags (YYYY-MM-DD). */
export function tradesInMonth(journal, isoDate) {
  const month = isoDate.slice(0, 7);
  return journal.entries.filter((e) => e.kind === 'trade' && e.date?.slice(0, 7) === month).length;
}

/** Datum des letzten Kaufs eines Titels laut Journal, oder null. */
export function lastBuyDate(journal, symbol) {
  const buys = journal.entries.filter((e) => e.kind === 'trade' && e.side === 'buy' && e.symbol === symbol).map((e) => e.date);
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
