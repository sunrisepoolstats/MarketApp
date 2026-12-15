// Testquelle: liest Kurse aus einer JSON-Datei (für Tests ohne Internet).
// Format: { "quotes": { "AAPL": { "currency": "USD", "series": [{date, close}, ...] } }, "fx": { "USD": 0.8 } }
import { readFileSync } from 'node:fs';

let data;
function load() {
  if (!data) data = JSON.parse(readFileSync(process.env.FIXTURE_FILE, 'utf8'));
  return data;
}

export async function fetchDaily(symbol) {
  const q = load().quotes[symbol];
  if (!q) throw new Error('Symbol nicht gefunden');
  return { currency: q.currency, series: q.series, dividends: q.dividends || [], exchange: 'fixture', name: q.name || null };
}

export async function fetchFxToChf(currency) {
  if (currency === 'CHF') return 1;
  const r = load().fx[currency];
  if (r == null) throw new Error(`Kein Wechselkurs für ${currency}`);
  return r;
}
