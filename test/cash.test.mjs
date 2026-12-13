// Freier Investitionsbetrag pro Depot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDepot, applyTrade, groupTotals } from '../js/engine/portfolio.js';
import { evaluate } from '../js/engine/rules.js';

const fx = { USD: 1 };
const quotes = { AAA: { close: 80, date: '2026-12-11' } };
const mk = (cashChf) =>
  normalizeDepot({
    depots: [{ id: 'd1', name: 'A', bank: 'X', basis: 'cost', cashChf }, { id: 'd2', name: 'B', bank: 'X' }],
    positions: [{ symbol: 'AAA', depotId: 'd1', currency: 'USD', shares: 10, costPrice: 100, costChf: 1000 }],
  });

test('Ohne Angabe ist der freie Betrag null (nicht erfasst)', () => {
  assert.equal(mk(undefined).depots[0].cashChf, null);
  assert.equal(mk('x').depots[0].cashChf, null);
  assert.equal(mk(500).depots[0].cashChf, 500);
});

test('Trades buchen den freien Betrag nach, nur wenn erfasst', () => {
  const b = applyTrade(mk(1000), { side: 'buy', symbol: 'AAA', depotId: 'd1', shares: 5, price: 80, fxRate: 1, feesChf: 10, date: 'x' });
  assert.equal(b.cashAfter, 590);
  assert.equal(b.depot.depots[0].cashChf, 590);
  const s = applyTrade(b.depot, { side: 'sell', symbol: 'AAA', depotId: 'd1', shares: 5, price: 100, fxRate: 1, feesChf: 10, date: 'x' });
  assert.equal(s.cashAfter, 1080);
  const n = applyTrade(mk(null), { side: 'buy', symbol: 'AAA', depotId: 'd1', shares: 1, price: 80, fxRate: 1, date: 'x' });
  assert.equal(n.cashAfter, null);
  assert.equal(n.depot.depots[1].cashChf, null, 'anderes Depot unberührt');
});

test('Summen nach Bank enthalten den freien Betrag', () => {
  const [g] = groupTotals(mk(300), quotes, fx, 'bank');
  assert.equal(g.cashChf, 300);
  assert.equal(groupTotals(mk(null), quotes, fx, 'bank')[0].cashChf, null);
});

test('Gewicht zählt den freien Betrag mit; Nachkaufsignal sagt, ob er reicht', () => {
  const rules = { rules: [
    { id: 'n', type: 'below_cost_steps', enabled: true, scope: { all: true }, params: { steps: [10], tranche: 500, trancheUnit: 'chf' } },
    { id: 'w', type: 'max_weight', enabled: true, scope: { all: true }, params: { pct: 60 } },
  ] };
  const run = (cash) => evaluate({ depot: mk(cash), watchlist: { items: [] }, rules, prices: { quotes, fx }, state: {}, journal: { entries: [] }, today: '2026-12-14' }).items[0];
  const none = run(null);
  assert.ok(none.signals.some((s) => s.ruleId === 'w' && s.state === 'triggered'), 'ohne freien Betrag 100 % Gewicht');
  assert.equal(none.signals.find((s) => s.ruleId === 'n').cash, undefined);
  const rich = run(800);
  assert.ok(!rich.signals.some((s) => s.ruleId === 'w'), '800 / 1600 = 50 %');
  assert.match(rich.signals.find((s) => s.ruleId === 'n').cash, /frei im Depot: CHF 800/);
  assert.match(run(200).signals.find((s) => s.ruleId === 'n').cash, /reicht nicht/);
  assert.match(run(0).signals.find((s) => s.ruleId === 'n').cash, /kein freier Betrag/);
});
