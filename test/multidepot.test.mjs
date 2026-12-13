// Mehrere Depots, Übernahme alter Dateien und Regelvorschläge aus dem Chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDepot, filterPositions, groupTotals, applyTrade, posKey, lastBuyDate, DEFAULT_DEPOT_ID } from '../js/engine/portfolio.js';
import { evaluate, describeRule, validateRule } from '../js/engine/rules.js';

const old = { note: 'alt', positions: [{ symbol: 'AAA', currency: 'USD', shares: 10, costPrice: 100, costChf: 900, broker: '' }, { symbol: 'BBB', currency: 'USD', shares: 5, costPrice: 10, costChf: 40 }] };

test('Alte depot.json wird ohne Datenverlust ins Hauptdepot übernommen', () => {
  const d = normalizeDepot(old);
  assert.equal(d.depots.length, 1);
  assert.equal(d.depots[0].id, DEFAULT_DEPOT_ID);
  assert.equal(d.depots[0].name, 'Hauptdepot');
  assert.equal(d.note, 'alt');
  assert.deepEqual(d.positions.map((p) => p.depotId), [DEFAULT_DEPOT_ID, DEFAULT_DEPOT_ID]);
  assert.deepEqual(d.positions.map(({ depotId, ...p }) => p), old.positions, 'alle Felder bleiben');
  assert.equal(old.positions[0].depotId, undefined, 'Original unverändert');
  assert.deepEqual(normalizeDepot(d), d, 'zweimal anwenden ändert nichts');
});

const multi = normalizeDepot({
  depots: [
    { id: 'd1', name: 'Lang', bank: 'Swissquote', purpose: 'Langfristig' },
    { id: 'd2', name: 'Spek', bank: 'Migros Bank', purpose: 'Spekulativ' },
    { id: 'd3', name: 'Rohstoffe', bank: 'Swissquote', purpose: 'Spekulativ' },
  ],
  positions: [
    { symbol: 'AAA', depotId: 'd1', currency: 'USD', shares: 10, costPrice: 100, costChf: 800 },
    { symbol: 'AAA', depotId: 'd2', currency: 'USD', shares: 1, costPrice: 100, costChf: 80 },
    { symbol: 'BBB', depotId: 'd3', currency: 'USD', shares: 10, costPrice: 10, costChf: 80 },
    { symbol: 'CCC', depotId: 'gibtsnicht', currency: 'USD', shares: 1, costPrice: 10, costChf: 8 },
  ],
});
const quotes = { AAA: { close: 100 }, BBB: { close: 10 }, CCC: { close: 10 } };
const fx = { USD: 1 };

test('Unbekannte Depot-Zuordnung fällt ins erste Depot', () => {
  assert.equal(multi.positions.find((p) => p.symbol === 'CCC').depotId, 'd1');
});

test('Filtern nach Depot, Bank und Zweck', () => {
  assert.equal(filterPositions(multi, { by: 'all' }).length, 4);
  assert.deepEqual(filterPositions(multi, { by: 'depot', value: 'd2' }).map(posKey), ['d2/AAA']);
  assert.deepEqual(filterPositions(multi, { by: 'bank', value: 'Swissquote' }).map(posKey), ['d1/AAA', 'd3/BBB', 'd1/CCC']);
  assert.deepEqual(filterPositions(multi, { by: 'purpose', value: 'Spekulativ' }).map(posKey), ['d2/AAA', 'd3/BBB']);
});

test('Summen nach Depot, Bank und Zweck', () => {
  const byDepot = groupTotals(multi, quotes, fx, 'depot');
  assert.equal(byDepot.find((g) => g.key === 'd1').valueChf, 1010);
  const byBank = groupTotals(multi, quotes, fx, 'bank');
  assert.equal(byBank.find((g) => g.key === 'Swissquote').valueChf, 1110);
  assert.equal(byBank.find((g) => g.key === 'Swissquote').depots.length, 2);
  const byPurpose = groupTotals(multi, quotes, fx, 'purpose');
  assert.equal(byPurpose.find((g) => g.key === 'Spekulativ').valueChf, 200);
  assert.ok(Math.abs(byPurpose.reduce((s, g) => s + g.sharePct, 0) - 100) < 1e-9);
});

test('Trades gehören zu einem Depot', () => {
  const { depot } = applyTrade(multi, { side: 'buy', symbol: 'AAA', depotId: 'd3', shares: 2, price: 50, fxRate: 1, date: '2026-12-14' });
  assert.equal(depot.positions.filter((p) => p.symbol === 'AAA').length, 3);
  assert.equal(depot.positions.find((p) => posKey(p) === 'd1/AAA').shares, 10, 'anderes Depot unverändert');
  assert.throws(() => applyTrade(multi, { side: 'sell', symbol: 'BBB', depotId: 'd1', shares: 1, price: 1, date: 'x' }), /nicht im Depot «Lang»/);
  const s = applyTrade(multi, { side: 'sell', symbol: 'AAA', depotId: 'd2', shares: 1, price: 120, fxRate: 1, date: 'x' });
  assert.equal(s.realizedChf, 40);
  assert.equal(s.depot.positions.some((p) => posKey(p) === 'd2/AAA'), false);
});

test('Regeln mit Depotauswahl, Gewicht pro Depot, Mindestabstand pro Depot', () => {
  const rules = { rules: [
    { id: 'sl', type: 'stop_loss', enabled: true, scope: { all: true, depotIds: ['d2'] }, params: { mode: 'pct', value: 5 } },
    { id: 'mw', type: 'max_weight', enabled: true, scope: { all: true }, params: { pct: 60 } },
    { id: 'gap', type: 'min_gap_days', enabled: true, scope: { all: true }, params: { days: 30 } },
    { id: 'dd', type: 'drawdown_from_high', enabled: true, scope: { all: true }, params: { pct: 10 } },
  ] };
  const q = { AAA: { close: 90, high52w: 120 }, BBB: { close: 10, high52w: 10 }, CCC: { close: 10 } };
  const journal = { entries: [{ kind: 'trade', side: 'buy', symbol: 'AAA', depotId: 'd2', date: '2026-12-10' }] };
  const r = evaluate({ depot: multi, watchlist: { items: [] }, rules, prices: { quotes: q, fx }, state: {}, journal, today: '2026-12-14' });
  const it = (key) => r.items.find((i) => `${i.depotId}/${i.symbol}` === key);
  assert.ok(it('d2/AAA').signals.some((s) => s.ruleId === 'sl'), 'Stop-Loss gilt in d2');
  assert.ok(!it('d1/AAA').signals.some((s) => s.ruleId === 'sl'), 'aber nicht in d1');
  assert.ok(it('d2/AAA').signals.some((s) => s.ruleId === 'mw' && s.state === 'triggered'), 'AAA ist 100 % von d2');
  assert.ok(it('d1/AAA').signals.some((s) => s.ruleId === 'mw' && s.state === 'triggered'), 'AAA ist 90 % von d1');
  assert.match(it('d2/AAA').signals.find((s) => s.ruleId === 'dd').blockedBy, /Mindestabstand/);
  assert.doesNotMatch(it('d1/AAA').signals.find((s) => s.ruleId === 'dd').blockedBy || '', /Mindestabstand/, 'Kauf in d2 sperrt d1 nicht');
  assert.equal(it('d1/AAA').depotName, 'Lang');
  assert.notEqual(it('d1/AAA').signals[0].key, it('d2/AAA').signals[0].key, 'Push-Schlüssel je Depot');
  assert.equal(lastBuyDate(journal, 'AAA', 'd1'), null);
  assert.equal(lastBuyDate({ entries: [{ kind: 'trade', side: 'buy', symbol: 'AAA', date: '2026-01-01' }] }, 'AAA', 'd1'), '2026-01-01', 'alte Einträge ohne Depot zählen');
});

test('Regelbeschreibung und Prüfung mit Depots', () => {
  const rule = { type: 'trailing_stop', enabled: true, scope: { all: true, depotIds: ['d2'] }, params: { pct: 20 } };
  assert.match(describeRule(rule, multi.depots), /alle Titel in Spek/);
  assert.equal(validateRule(rule).length, 0);
  assert.ok(validateRule({ ...rule, scope: { all: true, depotIds: [] } }).length > 0);
});

test('Chat: Regelvorschlag wird umgewandelt und geprüft', async () => {
  const { ruleFromProposal, md } = await import('../js/chat.js');
  const ok = ruleFromProposal({ type: 'below_cost_steps', scope_all: false, symbols: ['nvda'], depot_ids: ['d1'], params: { steps: '10, 20', tranche: '500', trancheUnit: 'chf' }, note: 'x' }, multi.depots);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rule.scope, { symbols: ['NVDA'], depotIds: ['d1'] });
  assert.deepEqual(ok.rule.params, { steps: [10, 20], tranche: 500, trancheUnit: 'chf' });
  assert.ok(ruleFromProposal({ type: 'nope', params: {} }).errors.length);
  assert.ok(ruleFromProposal({ type: 'stop_loss', scope_all: true, params: { mode: 'prozent', value: 5 } }).errors.some((e) => /keine erlaubte Auswahl/.test(e)));
  assert.ok(ruleFromProposal({ type: 'stop_loss', scope_all: true, params: { value: 5, foo: 1 } }).errors.some((e) => /foo/.test(e)));
  assert.ok(ruleFromProposal({ type: 'trailing_stop', scope_all: true, depot_ids: ['zz'], params: { pct: 5 } }, multi.depots).errors.some((e) => /zz/.test(e)));
  assert.equal(md('**a** <b>\n- x\n- y'), '<p><strong>a</strong> &lt;b&gt;</p><ul><li>x</li><li>y</li></ul>');
});
