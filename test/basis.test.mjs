// Startkurs (Neustart) oder Einstand als Basis für G/V und Regeln.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valuate, basisOf, withStart, fillStartPrices, applyTrade, normalizeDepot } from '../js/engine/portfolio.js';
import { evaluate } from '../js/engine/rules.js';

const fx = { USD: 0.8 };
const quotes = { AAA: { close: 80, date: '2026-12-11' }, BBB: { close: 50, date: '2026-12-11' } };
const mk = (basis) =>
  normalizeDepot({
    depots: [{ id: 'd1', name: 'Test', basis }],
    positions: [
      { symbol: 'AAA', depotId: 'd1', currency: 'USD', shares: 10, costPrice: 100, costChf: 900, startPrice: 90, startDate: '2026-12-11', startFx: 0.8, startChf: 720 },
      { symbol: 'BBB', depotId: 'd1', currency: 'USD', shares: 2, costPrice: null, costChf: null, startPrice: 40, startDate: '2026-12-11', startFx: 0.8, startChf: 64 },
    ],
  });

test('Depots ohne Angabe starten mit Basis Startkurs', () => {
  assert.equal(normalizeDepot({ positions: [] }).depots[0].basis, 'start');
  assert.equal(normalizeDepot({ depots: [{ id: 'x', name: 'x' }], positions: [] }).depots[0].basis, 'start');
});

test('Basis Startkurs vs. Einstand; unbekannter Einstand fällt auf den Startkurs zurück', () => {
  const p = mk('start').positions;
  assert.equal(basisOf(p[0], 'start').price, 90);
  assert.equal(basisOf(p[0], 'cost').price, 100);
  assert.equal(basisOf(p[1], 'cost').kind, 'start');
  assert.equal(basisOf({ costPrice: 0, startPrice: 5 }, 'cost').kind, 'start', 'Einstand 0 (Abspaltung) gilt nicht');
  assert.equal(basisOf({ openedAt: '2026-01-01', costPrice: 10, startPrice: 9, startDate: '2026-12-11' }, 'start').since, '2026-12-11');
  assert.equal(basisOf({ openedAt: '2026-01-01', costPrice: 10, startPrice: 9, startDate: '2026-12-11' }, 'cost').since, '2026-01-01');
  assert.equal(basisOf({ costPrice: 10, startPrice: 9, startDate: '2026-12-11' }, 'cost').since, '2026-12-11', 'ohne Kaufdatum: Stichtag');
});

test('G/V richtet sich nach der Depot-Einstellung', () => {
  const s = valuate(mk('start').positions, quotes, fx, mk('start').depots);
  const c = valuate(mk('cost').positions, quotes, fx, mk('cost').depots);
  assert.equal(Math.round(s.rows[0].pnlPct * 10) / 10, -11.1);
  assert.equal(Math.round(c.rows[0].pnlPct), -20);
  assert.equal(c.rows[1].basisKind, 'start');
  assert.equal(c.rows[1].pnlPct, 25);
  assert.equal(c.costTotalChf, 900 + 64);
});

test('Regeln: Stop-Loss misst an der Basis', () => {
  const rules = { rules: [{ id: 'r', type: 'stop_loss', enabled: true, scope: { all: true }, params: { mode: 'pct', value: 15 } }] };
  const run = (basis) => evaluate({ depot: mk(basis), watchlist: { items: [] }, rules, prices: { quotes, fx }, state: {}, journal: { entries: [] }, today: '2026-12-14' });
  assert.equal(run('cost').items.find((i) => i.symbol === 'AAA').status, 'triggered', '80 <= 85 (100 −15 %)');
  assert.notEqual(run('start').items.find((i) => i.symbol === 'AAA').status, 'triggered', '80 > 76.5 (90 −15 %)');
});

test('Startkurs setzen, Neustart erzwingen, CHF nachrechnen', () => {
  const p = { symbol: 'X', currency: 'USD', shares: 3 };
  const n = withStart(p, { close: 10, date: '2026-12-11' }, fx);
  assert.deepEqual([n.startPrice, n.startDate, n.startFx, n.startChf], [10, '2026-12-11', 0.8, 24]);
  assert.equal(withStart(n, { close: 20, date: '2026-12-14' }, fx), n, 'bestehender Startkurs bleibt');
  assert.equal(withStart(n, { close: 20, date: '2026-12-14' }, fx, { force: true }).startPrice, 20);
  const noShares = withStart({ symbol: 'Y', currency: 'USD', shares: null }, { close: 10, date: 'd' }, fx);
  assert.equal(noShares.startChf, null);
  assert.equal(withStart({ ...noShares, shares: 5 }, null, fx).startChf, 40, 'CHF nachgerechnet, sobald Anzahl da');
  const { changed } = fillStartPrices({ depots: [], positions: [p, n] }, { quotes: { X: { close: 1 } }, fx });
  assert.equal(changed.length, 1);
});

test('Trades führen Startkurs mit; Verkauf rechnet Gewinn gegen die Basis', () => {
  const d = mk('start');
  const { depot } = applyTrade(d, { side: 'buy', symbol: 'AAA', depotId: 'd1', shares: 10, price: 70, fxRate: 0.8, date: '2026-12-14' });
  const a = depot.positions.find((p) => p.symbol === 'AAA');
  assert.equal(a.startPrice, 80);
  assert.equal(a.costPrice, 85);
  const s = applyTrade(depot, { side: 'sell', symbol: 'AAA', depotId: 'd1', shares: 10, price: 100, fxRate: 0.8, date: '2026-12-15' });
  assert.equal(s.realizedBasis, 'start');
  assert.equal(s.realizedChf, 800 - (720 + 560) / 2);
  const n = applyTrade(d, { side: 'buy', symbol: 'NEW', depotId: 'd1', shares: 1, price: 5, fxRate: 0.8, date: '2026-12-14' }).depot.positions.find((p) => p.symbol === 'NEW');
  assert.deepEqual([n.startPrice, n.startDate], [5, '2026-12-14']);
});
