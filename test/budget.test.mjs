import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, describeRule, validateRule, applySnoozes, snoozedUntil } from '../js/engine/rules.js';

const today = '2026-12-20';
const depot = {
  depots: [
    { id: 'aa', name: 'AA', basis: 'start', cashChf: 5000 },
    { id: 'bb', name: 'BB', basis: 'start', cashChf: 5000 },
  ],
  positions: [
    { depotId: 'aa', symbol: 'A1', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-11' },
    { depotId: 'aa', symbol: 'A2', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-11' },
    { depotId: 'aa', symbol: 'A3', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-11' },
    { depotId: 'bb', symbol: 'B1', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-11' },
  ],
};
// Rücksetzer: A1 8 %, A2 12 %, A3 6 %, B1 9 %
const quotes = {
  A1: { close: 92, high52w: 100, sma200: 80 },
  A2: { close: 88, high52w: 100, sma200: 80 },
  A3: { close: 94, high52w: 100, sma200: 80 },
  B1: { close: 91, high52w: 100, sma200: 80 },
  W1: { close: 50, divYield: 0.06, divYieldAvg5y: 0.05, divAnnual: 3, divPrevAnnual: 3 },
};
const rule = (id, type, params, scope = { all: true }) => ({ id, type, enabled: true, scope, params });
const pull = rule('pull', 'trend_pullback', { minPct: 5, maxPct: 15, tranche: 500 });
const div = rule('div', 'dividend_yield_buy', { mode: 'avg', value: 0, tranche: 1000 }, { symbols: ['W1'] });
const budgetAA = rule('bud', 'buy_budget', { count: 1 }, { all: true, depotIds: ['aa'] });
const run = (rules, { journal = { entries: [] }, watch = [] } = {}) =>
  evaluate({ depot, watchlist: { items: watch }, rules: { rules }, prices: { quotes, fx: { CHF: 1 } }, state: {}, journal, today });
const s = (res, sym) => res.items.find((i) => i.symbol === sym).signals[0];

test('Kaufbudget: nur der stärkste Kandidat bleibt ausgelöst, Rest auf die Warteliste', () => {
  const res = run([pull, budgetAA]);
  assert.equal(s(res, 'A2').state, 'triggered', 'A2 hat den grössten Rücksetzer');
  assert.equal(s(res, 'A1').state, 'queued');
  assert.equal(s(res, 'A3').state, 'queued');
  assert.match(s(res, 'A1').queued, /Warteliste: Kaufbudget 1 pro Monat/);
  assert.equal(s(res, 'B1').state, 'triggered', 'BB hat kein Budget');
  assert.equal(res.items.find((i) => i.symbol === 'A1').status, 'watch');
  assert.ok(res.depotNotes.some((n) => /AA: Kaufbudget 0 von 1 .* 2 Kaufsignale auf der Warteliste/.test(n)));
  assert.equal(s(res, 'A2').score, 12);
});

test('Kaufbudget zählt Käufe des Monats im Depot', () => {
  const journal = { entries: [{ kind: 'trade', side: 'buy', symbol: 'A3', depotId: 'aa', date: '2026-12-16' }, { kind: 'trade', side: 'buy', symbol: 'B1', depotId: 'bb', date: '2026-12-16' }] };
  const res = run([pull, budgetAA], { journal });
  for (const x of ['A1', 'A2', 'A3']) assert.equal(s(res, x).state, 'queued', x);
  assert.match(s(res, 'A1').queued, /schon 1 gekauft/);
  const prev = { entries: [{ kind: 'trade', side: 'buy', symbol: 'A3', depotId: 'aa', date: '2026-11-30' }] };
  assert.equal(s(run([pull, budgetAA], { journal: prev }), 'A2').state, 'triggered', 'Vormonat zählt nicht');
});

test('Kaufbudget: gesperrte Signale nehmen keinen Platz weg, Watchlist zählt beim Ziel-Depot', () => {
  const mw = rule('mw', 'max_weight', { pct: 5, onExceed: 'block' }, { symbols: ['A2'] });
  const res = run([pull, budgetAA, mw]);
  assert.equal(s(res, 'A1').state, 'triggered', 'A2 gesperrt, darum A1');
  assert.equal(s(res, 'A2').state, 'queued');
  const w = run([pull, div, budgetAA], { watch: [{ symbol: 'W1', depotId: 'aa' }] });
  assert.equal(s(w, 'W1').state, 'triggered', 'W1 (Score 20) vor A2 (12)');
  assert.equal(s(w, 'A1').state, 'queued');
});

test('Rangfolge über Regeltypen hinweg nach Score', () => {
  const w = run([pull, div, budgetAA], { watch: [{ symbol: 'W1', depotId: 'aa' }] });
  // W1: 6 % / 5 % -> 20 Punkte, A2: 12 Punkte
  assert.equal(w.items.find((i) => i.symbol === 'W1').signals[0].state, 'triggered');
  assert.equal(s(w, 'A2').state, 'queued');
  const noTarget = run([pull, div, budgetAA], { watch: [{ symbol: 'W1' }] });
  assert.equal(noTarget.items.find((i) => i.symbol === 'W1').signals[0].state, 'triggered');
  assert.equal(s(noTarget, 'A2').state, 'triggered', 'Watchlist ohne Ziel-Depot zählt nicht');
});

test('Ausblenden («Später») bis Datum', () => {
  const key = 'pull|aa/A2|';
  const journal = { entries: [{ kind: 'signal_snooze', key, until: '2027-01-19', date: today }] };
  assert.equal(snoozedUntil(journal, key, today), '2027-01-19');
  assert.equal(snoozedUntil(journal, key, '2027-01-20'), null);
  const res = run([pull, budgetAA], { journal });
  assert.equal(s(res, 'A2').state, 'snoozed');
  assert.equal(s(res, 'A2').snoozedUntil, '2027-01-19');
  assert.equal(s(res, 'A1').state, 'triggered', 'nächster Kandidat rückt nach');
  assert.equal(res.items.find((i) => i.symbol === 'A2').status, 'none');
  // nachträglich in der App
  const res2 = run([pull]);
  applySnoozes(res2.items, journal, today);
  assert.equal(s(res2, 'A2').state, 'snoozed');
  assert.equal(res2.items.find((i) => i.symbol === 'A2').status, 'none');
});

test('Regeltyp Kaufbudget: Beschreibung und Prüfung', () => {
  assert.deepEqual(validateRule(budgetAA), []);
  assert.match(describeRule(budgetAA, depot.depots), /Höchstens 1 Kaufsignal pro Monat voll melden, weitere auf die Warteliste \(alle Titel in AA\)/);
  assert.ok(validateRule(rule('x', 'buy_budget', { count: 0 })).length);
});
