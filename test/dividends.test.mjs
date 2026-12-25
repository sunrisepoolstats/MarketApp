import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dividendIndicators } from '../js/engine/indicators.js';
import { evaluate } from '../js/engine/rules.js';
import { noAmounts } from '../check/run.mjs';

const day = (i) => new Date(Date.UTC(2021, 11, 20) + i * 86400000).toISOString().slice(0, 10);
const series = (n, f) => Array.from({ length: n }, (_, i) => ({ date: day(i), close: f(i) }));
// 5 Jahre täglich (Kalendertage), Kurs 100, jährliche Dividende 5 im April
const S = series(5 * 365 + 1, () => 100);
const yearly = (amounts) => amounts.map((amount, k) => ({ date: `${2022 + k}-04-14`, amount }));

test('Dividenden-Kennzahlen: Jahresdividende, Vorjahr, Ø-Rendite, ausgesetzt', () => {
  const d = dividendIndicators(S, yearly([5, 5, 5, 5, 6]));
  assert.equal(d.divPerYear, 1);
  assert.equal(d.divAnnual, 6);
  assert.equal(d.divPrevAnnual, 5);
  assert.ok(Math.abs(d.divYield - 0.06) < 1e-9);
  assert.ok(d.divYieldAvg5y > 0.05 && d.divYieldAvg5y < 0.055, String(d.divYieldAvg5y));
  assert.equal(d.divSuspended, false);
  const q = dividendIndicators(S, [{ date: '2023-03-01', amount: 1 }, { date: '2023-06-01', amount: 1 }, { date: '2023-09-01', amount: 1 }, { date: '2023-12-01', amount: 1 }]);
  assert.equal(q.divSuspended, true, 'seit 2 Jahren nichts');
  assert.equal(q.divYield, 0);
  const quarterly = [];
  for (let y = 2025; y <= 2026; y++) for (const m of ['02', '05', '08', '11']) quarterly.push({ date: `${y}-${m}-10`, amount: 1 });
  const qq = dividendIndicators(S, quarterly);
  assert.equal(qq.divPerYear, 4);
  assert.equal(qq.divAnnual, 4);
  assert.equal(dividendIndicators(S, []), null);
  assert.equal(dividendIndicators(series(400, () => 100), yearly([5])).divYieldAvg5y, null, 'zu kurze Reihe');
});

const depot = { depots: [{ id: 'bb', name: 'BB', basis: 'start', cashChf: 5000 }], positions: [{ depotId: 'bb', symbol: 'DIV', currency: 'CHF', shares: 10, startPrice: 100, startChf: 1000, startDate: '2026-12-01' }] };
const run = (rules, q) => evaluate({ depot, watchlist: { items: [] }, rules: { rules }, prices: { quotes: { DIV: { close: 100, ...q } }, fx: { CHF: 1 } }, state: {}, journal: { entries: [] }, today: '2026-12-15' }).items[0].signals;
const rule = (type, params) => ({ id: 'r_' + type, type, enabled: true, scope: { all: true }, params });

test('Dividenden-Zukauf: Ø-Rendite, feste Schwelle, Kürzung blockiert', () => {
  const avg = rule('dividend_yield_buy', { mode: 'avg', value: 0, tranche: 1000 });
  const base = { divAnnual: 5, divPrevAnnual: 5, divYield: 0.05, divYieldAvg5y: 0.045 };
  let s = run([avg], base);
  assert.equal(s[0].state, 'triggered');
  assert.equal(s[0].action, 'nachkauf');
  assert.match(s[0].text, /Rendite-Marke 111\.1/);
  assert.match(s[0].cash, /5000/);
  assert.equal(run([avg], { ...base, divYieldAvg5y: 0.052 })[0].state, 'near');
  assert.equal(run([avg], { ...base, divYieldAvg5y: 0.06 }).length, 0);
  assert.equal(run([rule('dividend_yield_buy', { mode: 'fixed', value: 4.5 })], base)[0].state, 'triggered');
  assert.equal(run([rule('dividend_yield_buy', { mode: 'fixed', value: 6 })], base).length, 0);
  s = run([avg], { ...base, divAnnual: 4, divPrevAnnual: 5, divYield: 0.06 });
  assert.equal(s[0].state, 'near');
  assert.match(s[0].text, /gekürzt/);
  assert.equal(run([avg], { close: 100 }).length, 0, 'ohne Dividendendaten nichts');
});

test('Dividendenkürzung: Warnung, kleiner Rückgang nicht, ausgesetzt', () => {
  const cut = rule('dividend_cut', { pct: 10 });
  let s = run([cut], { divAnnual: 4, divPrevAnnual: 5, divLastDate: '2026-04-14' });
  assert.equal(s[0].action, 'pruefen');
  assert.equal(s[0].state, 'triggered');
  assert.match(s[0].text, /20\.0 % gekürzt/);
  assert.equal(run([cut], { divAnnual: 4.8, divPrevAnnual: 5, divLastDate: '2026-04-14' }).length, 0);
  assert.match(run([cut], { divAnnual: 0, divSuspended: true, divLastDate: '2024-04-14' })[0].text, /seit 2024-04-14/);
});

test('Push ohne Beträge', () => {
  assert.equal(noAmounts('Reserve von 5 % (CHF 1450) erreicht'), 'Reserve von 5 % erreicht');
  assert.equal(noAmounts('Tranche würde die Reserve von 5 % unterschreiten (verfügbar CHF 585)'), 'Tranche würde die Reserve von 5 % unterschreiten');
  assert.equal(noAmounts('Sektor «Rohstoffe» bereits 25.5 % (Budget 25 %)'), 'Sektor «Rohstoffe» bereits 25.5 % (Budget 25 %)');
});

test('Dividenden- und Trendregeln gelten auch für Watchlist-Titel', () => {
  const res = evaluate({ depot: { depots: [], positions: [] }, watchlist: { items: [{ symbol: 'W', currency: 'CHF' }] }, rules: { rules: [
    rule('dividend_yield_buy', { mode: 'avg', value: 0 }),
    rule('dividend_cut', { pct: 10 }),
    rule('trend_pullback', { minPct: 5, maxPct: 15 }),
  ] }, prices: { quotes: { W: { close: 90, high52w: 100, sma200: 80, divAnnual: 4, divPrevAnnual: 5, divYield: 0.06, divYieldAvg5y: 0.05, divLastDate: '2026-04-01' } }, fx: { CHF: 1 } }, state: {}, journal: { entries: [] }, today: '2026-12-15' });
  const s = res.items[0].signals;
  assert.ok(s.some((x) => x.ruleType === 'trend_pullback' && x.action === 'kauf' && x.state === 'triggered'));
  assert.ok(s.some((x) => x.ruleType === 'dividend_cut' && x.state === 'triggered'));
  assert.ok(s.some((x) => x.ruleType === 'dividend_yield_buy' && x.state === 'near'), 'nach Kürzung kein Kauf');
});

test('Zahlungen pro Jahr aus dem Abstand: Quartalszahler mit 9 Zahlungen in 2 Jahren', () => {
  const pays = ['2024-12-10', '2025-03-10', '2025-06-10', '2025-09-10', '2025-12-10', '2026-03-10', '2026-06-10', '2026-09-10', '2026-12-10'].map((date) => ({ date, amount: 0.5 }));
  const d = dividendIndicators(S.map((p, i) => ({ ...p, date: new Date(Date.UTC(2021, 11, 16) + i * 86400000).toISOString().slice(0, 10) })), pays);
  assert.equal(d.divPerYear, 4);
  assert.equal(d.divAnnual, 2);
});

test('Sonderdividenden zählen nicht zu Rendite, Durchschnitt und Zahlungen pro Jahr', () => {
  const half = [];
  for (let y = 2022; y <= 2026; y++) half.push({ date: `${y}-04-09`, amount: 1.2 }, { date: `${y}-08-06`, amount: 0.8 });
  const clean = dividendIndicators(S, half);
  // Zwei Zahlungen im Jahr mit ungleichen Abständen
  assert.equal(clean.divPerYear, 2);
  assert.equal(clean.divAnnual, 2);
  // Eigene Zahlung (wie Reckitt, Februar 2026)
  const withSpecial = [...half, { date: '2026-02-02', amount: 2.4 }].sort((a, b) => a.date.localeCompare(b.date));
  assert.notEqual(dividendIndicators(S, withSpecial).divAnnual, 2);
  const { divSpecialExcluded, ...rest } = dividendIndicators(S, withSpecial, [{ date: '2026-02-04' }]);
  assert.equal(divSpecialExcluded, true);
  assert.deepEqual(rest, clean);
  // Teil einer Zahlung (wie Cembra, 4.60 + 1.00 am gleichen Tag)
  const part = dividendIndicators(S, yearly([4, 4, 4, 4, 5.6]), [{ date: '2026-04-14', amount: 1 }]);
  assert.equal(part.divAnnual, 4.6);
  assert.equal(part.divPrevAnnual, 4);
  // Ohne Treffer bleibt alles gleich
  assert.deepEqual(dividendIndicators(S, half, [{ date: '2020-01-01' }]), clean);
});
