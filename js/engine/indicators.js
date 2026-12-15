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

/** Höchster Schlusskurs ab einem Datum (inklusive), für den Trailing-Stop. */
export function highSince(series, sinceDate) {
  const pts = sinceDate ? series.filter((p) => p.date >= sinceDate) : [];
  if (pts.length === 0) return null;
  return Math.max(...pts.map((p) => p.close));
}
