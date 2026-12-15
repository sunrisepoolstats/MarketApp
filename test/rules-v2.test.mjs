import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeIndicators, annualVol } from '../js/engine/indicators.js';
import { evaluate, validateRule, describeRule, volStopDistance, trancheChf } from '../js/engine/rules.js';

const today = '2026-12-15';
const depot = (extra = {}) => ({
  depots: [{ id: 'd1', name: 'BB', basis: 'start', cashChf: 5000 }],
  positions: [
    { depotId: 'd1', symbol: 'AAA', currency: 'CHF', shares: 10, startPrice: 100, startChf: 1000, startDate: '2026-12-13', ...extra },
    { depotId: 'd1', symbol: 'BBB', currency: 'CHF', shares: 100, startPrice: 100, startChf: 10000, startDate: '2026-12-13' },
  ],
});
const rule = (type, params, scope = { all: true }) => ({ id: `r_${type}`, type, enabled: true, scope, params });
const run = (rules, quotes, state = {}) =>
  evaluate({ depot: depot(), watchlist: { items: [] }, rules: { rules }, prices: { quotes, fx: { CHF: 1 } }, state, journal: { entries: [] }, today });
const sig = (res, sym) => res.items.find((i) => i.symbol === sym).signals;

test('Schwankung: konstante Rendite ergibt 0, zu kurze Reihe null', () => {
  assert.equal(annualVol([1, 2, 3]), null);
  const s = Array.from({ length: 100 }, (_, i) => 100 * 1.01 ** i);
  assert.ok(Math.abs(annualVol(s)) < 1e-9);
  const zig = Array.from({ length: 253 }, (_, i) => (i % 2 ? 101 : 99));
  const v = computeIndicators(zig.map((close, i) => ({ date: String(i), close }))).vol1y;
  assert.ok(v > 0.2 && v < 0.4, `vol ${v}`);
});

test('Zukauf im Aufwärtstrend: nur im Band und über der 200-Tage-Linie', () => {
  const r = rule('trend_pullback', { minPct: 5, maxPct: 15, tranche: 1000 });
  const q = (close, sma200) => ({ AAA: { close, high52w: 100, sma200 }, BBB: { close: 100, high52w: 100, sma200: 90 } });
  let s = sig(run([r], q(90, 80)), 'AAA');
  assert.equal(s[0].state, 'triggered');
  assert.equal(s[0].action, 'nachkauf');
  assert.match(s[0].cash, /5000/);
  assert.equal(sig(run([r], q(90, 95)), 'AAA').length, 0, 'unter 200-Tage-Linie: kein Signal');
  assert.equal(sig(run([r], q(80, 70)), 'AAA').length, 0, 'zu tief gefallen: kein Signal');
  assert.equal(sig(run([r], q(96, 80)), 'AAA')[0].state, 'near');
  assert.equal(sig(run([r], q(99, 80)), 'AAA').length, 0);
});

test('Volatilitäts-Stop: Abstand aus Schwankung, begrenzt', () => {
  assert.ok(Math.abs(volStopDistance(0.2, { mult: 3, minPct: 10, maxPct: 40 }) - 0.6 / Math.sqrt(12)) < 1e-12);
  assert.equal(volStopDistance(0.02, { mult: 3, minPct: 10, maxPct: 40 }), 0.1);
  assert.equal(volStopDistance(2, { mult: 3, minPct: 10, maxPct: 40 }), 0.4);
  assert.equal(volStopDistance(null, { mult: 3 }), null);
  const r = rule('vol_stop', { mult: 3, minPct: 10, maxPct: 40 });
  const state = { highSinceBuy: { 'd1/AAA': { high: 100 } } };
  // vol 20 % -> Abstand ~17.3 %, Marke ~82.7
  assert.equal(sig(run([r], { AAA: { close: 80, vol1y: 0.2 }, BBB: { close: 100 } }, state), 'AAA')[0].state, 'triggered');
  assert.equal(sig(run([r], { AAA: { close: 85, vol1y: 0.2 }, BBB: { close: 100 } }, state), 'AAA')[0].state, 'near');
  assert.equal(sig(run([r], { AAA: { close: 95, vol1y: 0.2 }, BBB: { close: 100 } }, state), 'AAA').length, 0);
  assert.equal(sig(run([r], { AAA: { close: 50 }, BBB: { close: 100 } }, state), 'AAA').length, 0, 'ohne Schwankung kein Signal');
});

test('Maximalgewicht «nur sperren»: kein Verkaufssignal, aber Zukauf gesperrt', () => {
  const quotes = { AAA: { close: 90, high52w: 100, sma200: 80 }, BBB: { close: 90, high52w: 100, sma200: 80 } };
  const pull = rule('trend_pullback', { minPct: 5, maxPct: 15 });
  const block = rule('max_weight', { pct: 25, onExceed: 'block' });
  const s = sig(run([pull, block], quotes), 'BBB');
  assert.ok(!s.some((x) => x.action === 'verkauf'));
  assert.match(s.find((x) => x.action === 'nachkauf').blockedBy, /Gewicht/);
  assert.ok(!sig(run([pull, block], quotes), 'AAA')[0].blockedBy);
  const sell = rule('max_weight', { pct: 25 });
  assert.ok(sig(run([sell], quotes), 'BBB').some((x) => x.action === 'verkauf'), 'ohne Angabe weiterhin Verkaufssignal');
});

test('Validierung und Beschreibung der neuen Regeln', () => {
  assert.equal(validateRule(rule('trend_pullback', { minPct: 5, maxPct: 15 })).length, 0);
  assert.ok(validateRule(rule('trend_pullback', { minPct: 20, maxPct: 15 })).length);
  assert.match(describeRule(rule('max_weight', { pct: 25, onExceed: 'block' })), /nur Zukäufe sperren/);
  assert.match(describeRule(rule('vol_stop', { mult: 3, minPct: 10, maxPct: 40 })), /3 × Monatsschwankung/);
  assert.equal(trancheChf(rule('trend_pullback', { tranche: 1000 }), 10, 1), 1000);
  assert.equal(trancheChf(rule('below_cost_steps', { tranche: 5, trancheUnit: 'shares' }), 10, 0.8), 40);
});
