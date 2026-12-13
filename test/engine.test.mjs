import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeIndicators, highSince } from '../js/engine/indicators.js';
import { valuate, applyTrade, ruleAdherence, tradesInMonth } from '../js/engine/portfolio.js';
import { evaluate, validateRule, describeRule, parseSteps, RULE_TYPES } from '../js/engine/rules.js';

const series = (closes, start = '2025-01-01') => closes.map((close, i) => ({ date: new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10), close }));

test('Kennzahlen: gleitende Durchschnitte und 52-Wochen-Hoch', () => {
  const s = series(Array.from({ length: 300 }, (_, i) => 100 + i));
  const ind = computeIndicators(s);
  assert.equal(ind.close, 399);
  assert.equal(ind.prevClose, 398);
  assert.equal(ind.sma50, (350 + 399) / 2);
  assert.equal(ind.sma200, (200 + 399) / 2);
  assert.equal(ind.high52w, 399);
  assert.equal(highSince(s, s[10].date), 399);
  assert.equal(computeIndicators(series([1, 2, 3])).sma50, null);
});

const depot = {
  positions: [
    { symbol: 'AAA', currency: 'USD', shares: 10, costPrice: 100, costChf: 900 },
    { symbol: 'BBB', currency: 'AUD', shares: 100, costPrice: 10, costChf: 600 },
    { symbol: 'SPIN', currency: 'AUD', shares: 50, costPrice: 0, costChf: 0 },
  ],
};
const fx = { USD: 0.8, AUD: 0.5 };

test('Bewertung in CHF mit Gewicht und G/V', () => {
  const quotes = { AAA: { close: 150 }, BBB: { close: 8 }, SPIN: { close: 1 } };
  const v = valuate(depot.positions, quotes, fx);
  const a = v.rows.find((r) => r.symbol === 'AAA');
  assert.equal(a.valueChf, 1200);
  assert.equal(a.pnlPct, 50);
  assert.equal(a.pnlChf, 300);
  assert.equal(v.totalChf, 1200 + 400 + 25);
  assert.equal(v.rows.find((r) => r.symbol === 'SPIN').pnlPct, null);
  assert.ok(Math.abs(v.rows.reduce((s, r) => s + r.weightPct, 0) - 100) < 1e-9);
});

test('Trades führen Stückzahl, Einstand und Einstand CHF nach', () => {
  let { depot: d } = applyTrade(depot, { side: 'buy', symbol: 'AAA', shares: 10, price: 50, fxRate: 0.9, feesChf: 10, date: '2026-12-14' });
  const a = d.positions.find((p) => p.symbol === 'AAA');
  assert.equal(a.shares, 20);
  assert.equal(a.costPrice, 75);
  assert.equal(a.costChf, 900 + 450 + 10);
  const r = applyTrade(d, { side: 'sell', symbol: 'AAA', shares: 5, price: 100, fxRate: 1, feesChf: 0, date: '2026-12-15' });
  assert.equal(r.depot.positions.find((p) => p.symbol === 'AAA').shares, 15);
  assert.equal(r.realizedChf, 500 - 340);
  const all = applyTrade(r.depot, { side: 'sell', symbol: 'AAA', shares: 15, price: 100, fxRate: 1, date: '2026-12-16' });
  assert.equal(all.depot.positions.some((p) => p.symbol === 'AAA'), false);
  const n = applyTrade(depot, { side: 'buy', symbol: 'NEW', shares: 3, price: 10, fxRate: 1, date: '2026-12-16', meta: { currency: 'CAD', yahoo: 'NEW.TO' } });
  assert.deepEqual(n.depot.positions.at(-1).openedAt, '2026-12-16');
  assert.throws(() => applyTrade(depot, { side: 'sell', symbol: 'AAA', shares: 11, price: 1, date: 'x' }));
  assert.equal(depot.positions[0].shares, 10, 'Original bleibt unverändert');
});

const rule = (type, params, scope = { all: true }) => ({ id: `r_${type}`, type, enabled: true, scope, params });
const run = (rules, quotes, extra = {}) =>
  evaluate({ depot, watchlist: extra.watchlist || { items: [] }, rules: { rules }, prices: { quotes, fx }, state: extra.state || {}, journal: extra.journal || { entries: [] }, today: '2026-12-14' });
const item = (res, sym) => res.items.find((i) => i.symbol === sym);

test('Nachkauf-Stufen unter Einstand', () => {
  const r = run([rule('below_cost_steps', { steps: [10, 20], tranche: 500, trancheUnit: 'chf' })], { AAA: { close: 79 }, BBB: { close: 9.3 }, SPIN: { close: 1 } });
  const a = item(r, 'AAA');
  assert.equal(a.status, 'triggered');
  assert.match(a.signals[0].text, /−20 %/);
  assert.equal(item(r, 'BBB').status, 'watch');
  assert.equal(item(r, 'SPIN').status, 'none', 'Einstand 0 wird übersprungen');
});

test('Stop-Loss, Gewinnziel, Trailing-Stop', () => {
  const r = run(
    [rule('stop_loss', { mode: 'pct', value: 25 }), rule('take_profit', { pct: 40, sellPct: 50 }), rule('trailing_stop', { pct: 20 })],
    { AAA: { close: 150 }, BBB: { close: 7.4 }, SPIN: { close: 1 } },
    { state: { highSinceBuy: { AAA: { high: 200 }, SPIN: { high: 2 } } } },
  );
  const a = item(r, 'AAA').signals.map((s) => s.ruleType).sort();
  assert.deepEqual(a, ['take_profit', 'trailing_stop']);
  assert.equal(item(r, 'BBB').signals[0].ruleType, 'stop_loss');
  assert.equal(item(r, 'SPIN').signals[0].ruleType, 'trailing_stop');
});

test('Max. Gewicht löst Verkauf aus und sperrt Nachkauf', () => {
  const r = run([rule('max_weight', { pct: 50 }), rule('below_cost_steps', { steps: [10] })], { AAA: { close: 89 }, BBB: { close: 1 }, SPIN: { close: 1 } });
  const a = item(r, 'AAA');
  const sell = a.signals.find((s) => s.action === 'verkauf');
  const buy = a.signals.find((s) => s.action === 'nachkauf');
  assert.equal(sell.state, 'triggered');
  assert.ok(buy.blockedBy);
  assert.equal(a.status, 'triggered');
});

test('Mindestabstand und Monatslimit sperren Käufe', () => {
  const journal = { entries: [{ kind: 'trade', side: 'buy', symbol: 'AAA', date: '2026-12-01' }, { kind: 'trade', side: 'sell', symbol: 'BBB', date: '2026-12-02' }] };
  const r = run([rule('min_gap_days', { days: 30 }), rule('below_cost_steps', { steps: [10] })], { AAA: { close: 80 }, BBB: { close: 8 }, SPIN: { close: 1 } }, { journal });
  assert.equal(item(r, 'AAA').status, 'watch');
  assert.match(item(r, 'AAA').signals[0].blockedBy, /13 Tagen/);
  assert.equal(item(r, 'BBB').status, 'triggered');
  const r2 = run([rule('max_trades_month', { count: 2 }), rule('below_cost_steps', { steps: [10] }), rule('stop_loss', { mode: 'pct', value: 15 })], { AAA: { close: 80 }, BBB: { close: 8 }, SPIN: { close: 1 } }, { journal });
  assert.equal(r2.depotNotes.length, 1);
  assert.equal(item(r2, 'BBB').status, 'triggered', 'Verkauf bleibt aktiv');
  assert.ok(item(r2, 'AAA').signals.find((s) => s.action === 'nachkauf').blockedBy);
  assert.equal(tradesInMonth(journal, '2026-12-31'), 2);
});

test('GD-Kreuzung, Rücksetzer und Kursmarke inkl. Watchlist', () => {
  const quotes = {
    AAA: { close: 105, prevClose: 99, sma200: 100, prevSma200: 100, high52w: 140 },
    BBB: { close: 8, high52w: 10 },
    SPIN: { close: 1 },
    WWW: { close: 48, high52w: 80 },
  };
  const watchlist = { items: [{ symbol: 'WWW', entryPrice: 50 }] };
  const r = run([rule('ma_cross', { period: '200', direction: 'up' }), rule('drawdown_from_high', { pct: 25 }), rule('price_level', { level: 8.2, direction: 'below' }, { symbols: ['BBB'] })], quotes, { watchlist });
  assert.deepEqual(item(r, 'AAA').signals.map((s) => s.ruleType).sort(), ['drawdown_from_high', 'ma_cross']);
  assert.equal(item(r, 'BBB').signals.find((s) => s.ruleType === 'price_level').state, 'triggered');
  const w = item(r, 'WWW');
  assert.equal(w.kind, 'watch');
  assert.deepEqual(w.signals.map((s) => s.ruleType).sort(), ['drawdown_from_high', 'watchlist_entry']);
});

test('Abgeschaltete Regeln und Titelauswahl', () => {
  const off = { ...rule('stop_loss', { mode: 'pct', value: 10 }), enabled: false };
  const only = rule('stop_loss', { mode: 'pct', value: 10 }, { symbols: ['BBB'] });
  const r = run([off, only], { AAA: { close: 10 }, BBB: { close: 1 }, SPIN: { close: 1 } });
  assert.equal(item(r, 'AAA').status, 'none');
  assert.equal(item(r, 'BBB').status, 'triggered');
});

test('Regelprüfung und Beschreibung', () => {
  assert.deepEqual(parseSteps('−10 %, 20;5'), [5, 10, 20]);
  assert.ok(validateRule(rule('price_level', { level: 5 })).length > 0, 'Kursmarke braucht Titel');
  assert.equal(validateRule(rule('stop_loss', { mode: 'pct', value: 20 })).length, 0);
  assert.ok(validateRule(rule('trailing_stop', { pct: '' })).length > 0);
  for (const type of Object.keys(RULE_TYPES)) {
    const params = Object.fromEntries(RULE_TYPES[type].params.map((p) => [p.key, p.default ?? 1]));
    assert.equal(typeof describeRule(rule(type, params, { symbols: ['AAA'] })), 'string');
  }
});

test('Regeltreue pro Monat', () => {
  const j = { entries: [
    { kind: 'trade', date: '2026-12-01', ruleId: 'r1', realizedChf: 100 },
    { kind: 'trade', date: '2026-12-05', ruleId: null, realizedChf: -50 },
    { kind: 'trade', date: '2026-11-05', ruleId: 'r1' },
    { kind: 'rule_change', date: '2026-12-05' },
  ] };
  const [dec, nov] = ruleAdherence(j);
  assert.equal(dec.pct, 50);
  assert.equal(dec.realizedSpontChf, -50);
  assert.equal(nov.pct, 100);
});
