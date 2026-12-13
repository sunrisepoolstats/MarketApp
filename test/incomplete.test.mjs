// Unvollständig erfasste Positionen und Regel-Entwürfe dürfen gespeichert werden,
// zählen aber nicht in Summen, Gewinne und Signale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valuate, groupTotals, applyTrade, missingFields, normalizeDepot, fxRate } from '../js/engine/portfolio.js';
import { evaluate, describeRule, validateRule } from '../js/engine/rules.js';

const quotes = { AAA: { close: 10 }, BBB: { close: 20 }, CCC: { close: 5 } };
const fx = { USD: 1 };
const depot = normalizeDepot({
  positions: [
    { symbol: 'AAA', currency: 'USD', shares: 10, costPrice: 5, costChf: 50 },
    { symbol: 'BBB', currency: 'USD', shares: null, costPrice: null, costChf: null },
    { symbol: 'CCC', currency: 'USD', shares: 4, costPrice: null, costChf: null },
  ],
});

test('missingFields: nur Anzahl und Währung zählen, ein unbekannter Einstand nicht', () => {
  assert.deepEqual(missingFields(depot.positions[0]), []);
  assert.deepEqual(missingFields(depot.positions[1]), ['Anzahl']);
  assert.deepEqual(missingFields(depot.positions[2]), []);
  assert.deepEqual(missingFields({ shares: 1, currency: '' }), ['Währung']);
  assert.equal(fxRate(fx, ''), null, 'ohne Währung kein Kurs (nicht stillschweigend 1)');
});

test('Bewertung: ohne Anzahl kein Wert, ohne Basis kein Gewinn, Summen bleiben richtig', () => {
  const v = valuate(depot.positions, quotes, fx);
  const b = v.rows.find((r) => r.symbol === 'BBB');
  const c = v.rows.find((r) => r.symbol === 'CCC');
  assert.equal(b.valueChf, null);
  assert.equal(c.valueChf, 20);
  assert.equal(c.pnlChf, null);
  assert.equal(v.totalChf, 120);
  assert.equal(v.costTotalChf, 50);
  assert.equal(v.pnlChf, 50, 'Gewinn nur aus AAA');
  assert.deepEqual(v.incomplete, ['BBB']);
  assert.deepEqual(v.missing, [], 'fehlende Anzahl ist kein fehlender Kurs');
  const [g] = groupTotals({ ...depot, depots: depot.depots.map((x) => ({ ...x, basis: 'cost' })) }, quotes, fx, 'depot');
  assert.equal(g.valueChf, 120);
  assert.equal(g.pnlChf, 50);
});

test('Trades: ohne Anzahl klare Meldung, ohne Einstand bleibt er unbekannt', () => {
  assert.throws(() => applyTrade(depot, { side: 'buy', symbol: 'BBB', shares: 1, price: 20, fxRate: 1, date: 'x' }), /fehlt die Anzahl/);
  const { depot: d2 } = applyTrade(depot, { side: 'buy', symbol: 'CCC', shares: 1, price: 5, fxRate: 1, date: 'x' });
  const c = d2.positions.find((p) => p.symbol === 'CCC');
  assert.equal(c.shares, 5);
  assert.equal(c.costPrice, null);
  const s = applyTrade(d2, { side: 'sell', symbol: 'CCC', shares: 2, price: 6, fxRate: 1, date: 'x' });
  assert.equal(s.realizedChf, null);
  assert.equal(s.depot.positions.find((p) => p.symbol === 'CCC').shares, 3);
});

test('Regel-Entwurf ohne Wert: lesbar, nie ausgewertet, auch wenn eingeschaltet', () => {
  const draft = { id: 'r1', type: 'stop_loss', enabled: true, scope: { all: true }, params: { mode: 'pct', value: null } };
  assert.ok(validateRule(draft).length > 0);
  assert.match(describeRule(draft), /\?/);
  const res = evaluate({ depot, watchlist: { items: [] }, rules: { rules: [draft] }, prices: { quotes, fx }, state: {}, journal: { entries: [] }, today: '2026-12-14' });
  assert.equal(res.items.flatMap((i) => i.signals).length, 0);
});
