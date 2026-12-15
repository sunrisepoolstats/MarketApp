import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, validateRule, describeRule, addMonths, RULE_TYPES } from '../js/engine/rules.js';

const today = '2026-12-15';
const mk = (cash, extra = {}) => ({
  depots: [{ id: 'aa', name: 'AA', basis: 'start', cashChf: cash }],
  positions: [
    { depotId: 'aa', symbol: 'R1', currency: 'CHF', shares: 10, startPrice: 100, startChf: 1000, startDate: '2026-12-11', ...extra },
    { depotId: 'aa', symbol: 'R2', currency: 'CHF', shares: 10, startPrice: 100, startChf: 1000, startDate: '2026-12-11' },
    { depotId: 'aa', symbol: 'Q1', currency: 'CHF', shares: 60, startPrice: 100, startChf: 6000, startDate: '2026-12-11' },
  ],
});
const rule = (type, params, scope = { all: true }) => ({ id: `r_${type}_${JSON.stringify(scope)}`, type, enabled: true, scope, params });
const quotes = { R1: { close: 90, high52w: 100, sma200: 80 }, R2: { close: 100, high52w: 100, sma200: 80 }, Q1: { close: 90, high52w: 100, sma200: 80 } };
const run = (rules, depot = mk(1000), d = today) => evaluate({ depot, watchlist: { items: [] }, rules: { rules }, prices: { quotes, fx: { CHF: 1 } }, state: {}, journal: { entries: [] }, today: d });
const sig = (res, sym) => res.items.find((i) => i.symbol === sym).signals;
const pull = rule('trend_pullback', { minPct: 5, maxPct: 15, tranche: 500 });

test('Sektor-Budget sperrt Käufe im Sektor und meldet es beim Depot', () => {
  // Werte: R1 900, R2 1000, Q1 5400, frei 1000 -> total 8300; Sektor R1+R2 = 22.9 %
  const sec = rule('sector_budget', { name: 'Rohstoffe', pct: 20 }, { symbols: ['R1', 'R2'] });
  const res = run([pull, sec]);
  assert.match(sig(res, 'R1')[0].blockedBy, /Sektor «Rohstoffe» bereits 22\.9 %/);
  assert.ok(!sig(res, 'Q1')[0].blockedBy, 'anderer Sektor nicht gesperrt');
  assert.ok(res.depotNotes.some((n) => /Rohstoffe/.test(n)));
  const ok = run([pull, rule('sector_budget', { name: 'Rohstoffe', pct: 25 }, { symbols: ['R1', 'R2'] })]);
  assert.ok(!sig(ok, 'R1')[0].blockedBy);
  assert.ok(validateRule(rule('sector_budget', { name: '', pct: 20 }, { symbols: ['R1'] })).length, 'Name ist Pflicht');
  assert.ok(validateRule(rule('sector_budget', { name: 'X', pct: 20 })).length, 'braucht Titel');
  assert.match(describeRule(sec), /Sektor «Rohstoffe» höchstens 20 %/);
});

test('Reserve an freiem Geld', () => {
  // total 8300, 5 % = 415, frei 1000 -> verfügbar 585: Tranche 500 ok, 700 nicht
  assert.ok(!sig(run([pull, rule('cash_reserve', { pct: 5 })]), 'Q1')[0].blockedBy);
  const big = rule('trend_pullback', { minPct: 5, maxPct: 15, tranche: 700 });
  assert.match(sig(run([big, rule('cash_reserve', { pct: 5 })]), 'Q1')[0].blockedBy, /Reserve von 5 % unterschreiten/);
  assert.match(sig(run([pull, rule('cash_reserve', { pct: 5 })], mk(300)), 'Q1')[0].blockedBy, /Reserve von 5 %/);
  assert.ok(!sig(run([pull, rule('cash_reserve', { pct: 5 })], mk(null)), 'Q1')[0].blockedBy, 'ohne Barbestand keine Sperre');
});

test('Thesen-Check: fehlende These, fällig, bald fällig', () => {
  const tr = rule('thesis_review', { months: 12 }, { symbols: ['R1'] });
  let s = sig(run([tr]), 'R1');
  assert.equal(s[0].action, 'pruefen');
  assert.equal(s[0].state, 'near');
  assert.match(s[0].text, /keine These/);
  const withT = mk(1000, { thesis: 'Wird Produzent', thesisCheckedAt: '2025-12-10' });
  s = sig(run([tr], withT), 'R1');
  assert.equal(s[0].state, 'triggered');
  assert.match(s[0].text, /seit 2026-12-10/);
  assert.equal(run([tr], withT).items.find((i) => i.symbol === 'R1').status, 'triggered');
  const soon = mk(1000, { thesis: 'x', thesisCheckedAt: '2026-01-05' });
  assert.equal(sig(run([tr], soon), 'R1')[0].state, 'near');
  const fresh = mk(1000, { thesis: 'x', thesisCheckedAt: '2026-12-01' });
  assert.equal(sig(run([tr], fresh), 'R1').length, 0);
  assert.equal(RULE_TYPES.thesis_review.group, 'pruefen');
});

test('addMonths kappt am Monatsende', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2025-12-10', 12), '2026-12-10');
});
