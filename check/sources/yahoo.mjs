// Kursquelle Yahoo Finance (inoffizielle Chart-Schnittstelle, Tagesschlusskurse).
// Jede Kursquelle exportiert dieselben zwei Funktionen, damit sie austauschbar ist:
//   fetchDaily(symbol)   -> { currency, series: [{ date: 'YYYY-MM-DD', close }], dividends: [{ date, amount }] }  (älteste zuerst)
//   fetchFxToChf(cur)    -> Zahl (1 Einheit cur in CHF)

const BASE = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; MarketApp daily check)', Accept: 'application/json' };

async function getJson(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (res.status === 404) throw Object.assign(new Error('Symbol nicht gefunden'), { fatal: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

export async function fetchDaily(symbol, { range = '5y' } = {}) {
  // 5 Jahre: für die durchschnittliche Dividendenrendite; events=div liefert die Ausschüttungen mit.
  const json = await getJson(`${BASE}${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false&events=div`);
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error(json?.chart?.error?.description || 'Keine Daten');
  const offset = r.meta?.gmtoffset ?? 0;
  const closes = r.indicators?.quote?.[0]?.close || [];
  let currency = r.meta?.currency || null;
  let factor = 1;
  // Londoner Kurse kommen in Pence (GBp) und werden in Pfund umgerechnet.
  if (currency === 'GBp' || currency === 'GBX') {
    currency = 'GBP';
    factor = 0.01;
  }
  const byDate = new Map();
  (r.timestamp || []).forEach((t, i) => {
    const c = closes[i];
    if (c == null || Number.isNaN(c)) return;
    const date = new Date((t + offset) * 1000).toISOString().slice(0, 10);
    byDate.set(date, Math.round(c * factor * 1e6) / 1e6);
  });
  const series = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, close]) => ({ date, close }));
  if (!series.length) throw new Error('Keine Schlusskurse');
  const dividends = Object.values(r.events?.dividends || {})
    .filter((d) => d && d.amount > 0 && d.date)
    .map((d) => ({ date: new Date((d.date + offset) * 1000).toISOString().slice(0, 10), amount: Math.round(d.amount * factor * 1e6) / 1e6 }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { currency, series, dividends, exchange: r.meta?.exchangeName || null, name: r.meta?.longName || r.meta?.shortName || null };
}

export async function fetchFxToChf(currency) {
  if (currency === 'CHF') return 1;
  const { series } = await fetchDaily(`${currency}CHF=X`, { range: '5d' });
  return series.at(-1).close;
}
