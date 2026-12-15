import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDividend, applyTrade, dividendStats, normalizeDepot, groupTotals } from '../js/engine/portfolio.js';
import { evaluate } from '../js/engine/rules.js';

const depot = () => ({
  depots: [
    { id: 'a', name: 'Alpha', cashChf: 1000 },
    { id: 'b', name: 'Beta', cashChf: null },
  ],
  positions: [{ symbol: 'XYZ', depotId: 'a', yahoo: 'XYZ', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-01', startFx: 1, startChf: 1000 }],
});

test('alte Depots bekommen dividendPoolChf 0', () => {
  assert.equal(normalizeDepot(depot()).depots[0].dividendPoolChf, 0);
});

test('Dividende erhöht Barbestand und Topf', () => {
  const r = applyDividend(depot(), { depotId: 'a', netChf: 120.5 });
  assert.equal(r.cashAfter, 1120.5);
  assert.equal(r.poolAfter, 120.5);
  const r2 = applyDividend(depot(), { depotId: 'b', netChf: 50 });
  assert.equal(r2.cashAfter, null);
  assert.equal(r2.poolAfter, 50);
  assert.throws(() => applyDividend(depot(), { depotId: 'a', netChf: 0 }));
  assert.throws(() => applyDividend(depot(), { depotId: 'x', netChf: 5 }));
});

test('Kauf baut Dividenden zum Reinvestieren ab, Verkauf nicht', () => {
  let { depot: dp } = applyDividend(depot(), { depotId: 'a', netChf: 300 });
  const buy = applyTrade(dp, { side: 'buy', symbol: 'XYZ', depotId: 'a', shares: 2, price: 100, fxRate: 1, feesChf: 10, date: '2026-12-15' });
  assert.equal(buy.reinvestedChf, 210);
  assert.equal(buy.depot.depots[0].dividendPoolChf, 90);
  assert.equal(buy.cashAfter, 1300 - 210);
  const buy2 = applyTrade(buy.depot, { side: 'buy', symbol: 'XYZ', depotId: 'a', shares: 5, price: 100, fxRate: 1, date: '2026-12-15' });
  assert.equal(buy2.reinvestedChf, 90);
  assert.equal(buy2.depot.depots[0].dividendPoolChf, 0);
  const sell = applyTrade(buy2.depot, { side: 'sell', symbol: 'XYZ', depotId: 'a', shares: 1, price: 100, fxRate: 1, date: '2026-12-15' });
  assert.equal(sell.reinvestedChf, 0);
  assert.equal(sell.depot.depots[0].dividendPoolChf, 0);
});

test('dividendStats summiert pro Depot, Jahr und 12 Monate', () => {
  const journal = {
    entries: [
      { kind: 'dividend', date: '2026-05-02', depotId: 'a', symbol: 'XYZ', netChf: 100, withholdingChf: 53.85 },
      { kind: 'dividend', date: '2025-12-20', depotId: 'a', symbol: 'XYZ', netChf: 40 },
      { kind: 'dividend', date: '2025-06-01', depotId: 'a', symbol: 'ABC', netChf: 30 },
      { kind: 'dividend', date: '2026-04-01', depotId: 'b', symbol: null, netChf: 7 },
      { kind: 'trade', date: '2026-04-01', depotId: 'a', netChf: 999 },
    ],
  };
  const a = dividendStats(journal, { depotId: 'a', today: '2026-12-15' });
  assert.deepEqual([a.yearChf, a.prevYearChf, a.last12mChf, a.totalChf, a.withholdingYearChf, a.count], [100, 70, 140, 170, 53.85, 3]);
  assert.equal(a.bySymbol.get('ABC'), 30);
  assert.equal(dividendStats(journal, { today: '2026-12-15' }).totalChf, 177);
  assert.equal(dividendStats(journal, { depotIds: ['b'], today: '2026-12-15' }).yearChf, 7);
  assert.equal(dividendStats(journal, { depotId: 'a', symbol: 'XYZ', today: '2026-12-15' }).totalChf, 140);
});

test('groupTotals und Kaufsignale zeigen den Dividenden-Topf', () => {
  const { depot: dp } = applyDividend(depot(), { depotId: 'a', netChf: 80 });
  const g = groupTotals(normalizeDepot(dp), { XYZ: { close: 100 } }, {}, 'depot');
  assert.equal(g.find((x) => x.key === 'a').dividendPoolChf, 80);
  const res = evaluate({
    depot: dp,
    watchlist: { items: [] },
    rules: { rules: [{ id: 'r1', type: 'price_level', group: 'kauf', enabled: true, params: { level: 200, direction: 'below' }, scope: { symbols: ['XYZ'] } }] },
    prices: { quotes: { XYZ: { close: 100, date: '2026-12-15' } }, fx: {} },
    state: {},
    journal: { entries: [] },
    today: '2026-12-15',
  });
  const it = res.items.find((i) => i.symbol === 'XYZ');
  assert.equal(it.dividendPoolChf, 80);
  const s = it.signals.find((x) => x.action === 'kauf' || x.action === 'nachkauf');
  assert.ok(s, 'Kaufsignal erwartet');
  assert.match(s.cash, /davon Dividenden zum Reinvestieren CHF 80/);
});
