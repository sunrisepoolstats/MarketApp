// Kennzahlen aus einer Reihe von Tagesschlusskursen (älteste zuerst).
// Wird vom täglichen Prüflauf (Node) verwendet; reine Funktionen ohne Abhängigkeiten.

export function sma(values, period, endIndex = values.length - 1) {
  if (endIndex + 1 < period) return null;
  let sum = 0;
  for (let i = endIndex - period + 1; i <= endIndex; i++) sum += values[i];
  return sum / period;
}

/**
 * @param {{date:string, close:number}[]} series Tagesschlusskurse, älteste zuerst
 * @returns Kennzahlen für den letzten Tag der Reihe
 */
export function computeIndicators(series) {
  const closes = series.map((p) => p.close);
  const n = closes.length;
  if (n === 0) return null;
  const last = n - 1;
  const window52w = closes.slice(Math.max(0, n - 252));
  return {
    date: series[last].date,
    close: closes[last],
    prevClose: n > 1 ? closes[last - 1] : null,
    changePct: n > 1 ? (closes[last] / closes[last - 1] - 1) * 100 : null,
    sma50: sma(closes, 50),
    sma200: sma(closes, 200),
    prevSma50: n > 1 ? sma(closes, 50, last - 1) : null,
    prevSma200: n > 1 ? sma(closes, 200, last - 1) : null,
    high52w: Math.max(...window52w),
    low52w: Math.min(...window52w),
    vol1y: annualVol(closes.slice(Math.max(0, n - 253))),
  };
}

/**
 * Annualisierte Schwankung (Volatilität) aus Tagesschlusskursen:
 * Standardabweichung der täglichen Log-Renditen × √252. Ergebnis als Anteil
 * (0.3 = 30 % pro Jahr). Braucht mindestens 60 Kurse, sonst null.
 */
export function annualVol(closes) {
  const r = [];
  for (let i = 1; i < closes.length; i++) if (closes[i - 1] > 0 && closes[i] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 59) return null;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const varc = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(varc) * Math.sqrt(252);
}

/**
 * Dividenden-Kennzahlen aus Kursreihe und Ausschüttungen (beide älteste zuerst, gleiche Währung).
 * Jahresdividende = Summe der letzten n Zahlungen, n = Zahlungen pro Jahr (aus den letzten 2 Jahren
 * geschätzt). Das ist robuster als ein fixes 12-Monats-Fenster, wenn sich der Zahltag verschiebt.
 * Ø-Rendite 5 Jahre = (Dividenden der letzten 5 Jahre / Jahre) / Durchschnittskurs derselben Zeit.
 */
export function dividendIndicators(series, allDividends, special = []) {
  const dividends = withoutSpecial(allDividends, special);
  if (!series?.length || !dividends?.length) return null;
  const lastDate = series.at(-1).date;
  const close = series.at(-1).close;
  const minus = (iso, days) => new Date(Date.parse(iso) - days * 86400000).toISOString().slice(0, 10);
  // Zahlungen pro Jahr aus dem mittleren Abstand der letzten Zahlungen schätzen. Robuster als «Anzahl in
  // 2 Jahren / 2» (zählt je nach Fensterrand eine zu viel) und als der Median, der bei ungleichen Abständen
  // (z.B. April und August) drei statt zwei Zahlungen ergibt.
  const recent = dividends.filter((d) => d.date > minus(lastDate, 3 * 365)).slice(-9);
  const span = recent.length > 1 ? (Date.parse(recent.at(-1).date) - Date.parse(recent[0].date)) / 86400000 : 0;
  const gap = span > 0 ? span / (recent.length - 1) : 365;
  const perYear = Math.max(1, Math.min(12, Math.round(365 / Math.max(gap, 1))));
  const lastN = dividends.slice(-perYear);
  const prevN = dividends.slice(-2 * perYear, -perYear);
  const annual = lastN.reduce((a, d) => a + d.amount, 0);
  const prevAnnual = prevN.length === perYear ? prevN.reduce((a, d) => a + d.amount, 0) : null;
  const lastPaid = dividends.at(-1).date;
  // Ausgesetzt: seit mehr als 18 Monaten (bzw. dem Doppelten des Zahlungsabstands) nichts bezahlt
  const suspended = lastPaid < minus(lastDate, Math.max(548, (730 / perYear) * 1.5));
  const from5 = minus(lastDate, 5 * 365);
  const s5 = series.filter((p) => p.date > from5);
  const years = (Date.parse(lastDate) - Date.parse(s5[0].date)) / (365 * 86400000);
  let avgYield5y = null;
  if (years >= 3.5) {
    const divSum = dividends.filter((d) => d.date > from5).reduce((a, d) => a + d.amount, 0);
    const avgPrice = s5.reduce((a, p) => a + p.close, 0) / s5.length;
    if (divSum > 0 && avgPrice > 0) avgYield5y = divSum / years / avgPrice;
  }
  return {
    divAnnual: suspended ? 0 : annual,
    divPrevAnnual: prevAnnual,
    divPerYear: perYear,
    divLastDate: lastPaid,
    divSuspended: suspended,
    divYield: close > 0 ? (suspended ? 0 : annual) / close : null,
    divYieldAvg5y: avgYield5y,
    ...(dividends !== allDividends ? { divSpecialExcluded: true } : {}),
  };
}

/**
 * Rechnet einmalige Sonderdividenden heraus, damit Rendite und Durchschnitt nur die ordentliche Dividende zeigen.
 * special: [{ date (Ex-Tag, ±7 Tage), amount? }]; ohne amount zählt die ganze Zahlung an diesem Tag als Sonderdividende,
 * mit amount nur dieser Teil (z.B. ordentliche und Sonderdividende in einer Zahlung).
 */
export function withoutSpecial(dividends, special) {
  if (!dividends?.length || !special?.length) return dividends;
  let changed = false;
  const out = [];
  for (const d of dividends) {
    const s = special.find((x) => x?.date && Math.abs(Date.parse(x.date) - Date.parse(d.date)) <= 7 * 86400000);
    if (!s) {
      out.push(d);
      continue;
    }
    changed = true;
    const rest = s.amount > 0 ? Math.round((d.amount - s.amount) * 1e6) / 1e6 : 0;
    if (rest > 0) out.push({ ...d, amount: rest });
  }
  return changed ? out : dividends;
}

/** Höchster Schlusskurs ab einem Datum (inklusive), für den Trailing-Stop. */
export function highSince(series, sinceDate) {
  const pts = sinceDate ? series.filter((p) => p.date >= sinceDate) : [];
  if (pts.length === 0) return null;
  return Math.max(...pts.map((p) => p.close));
}
