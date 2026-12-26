// Zurückstellen («stärker», «Datum», «nicht umsetzen») und Dringlichkeit der Signale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, updateSnoozes, signalLevel } from '../js/engine/rules.js';

const depot = { depots: [{ id: 'aa', name: 'AA', basis: 'start', cashChf: 5000 }], positions: [{ depotId: 'aa', symbol: 'A', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-11' }] };
const pull = { id: 'pull', type: 'trend_pullback', enabled: true, scope: { all: true }, params: { minPct: 10, maxPct: 20 } };
const key = 'pull|aa/A|';
const entry = (x) => ({ id: 'j1', kind: 'signal_snooze', key, ruleId: 'pull', symbol: 'A', depotId: 'aa', ...x });

/** Ein Prüflauf: gibt das Signal und den neuen Zustand zurück. */
function run(close, entries, { snoozes, today = '2026-12-28', sma200 = 70, stale = false } = {}) {
  const quotes = { A: { close, high52w: 100, sma200, stale } };
  const journal = { entries };
  const res = evaluate({ depot, watchlist: { items: [] }, rules: { rules: [pull] }, prices: { quotes, fx: { CHF: 1 } }, state: { snoozes }, journal, today });
  return { s: res.items[0].signals[0], snoozes: updateSnoozes(res.items, journal, quotes, snoozes, today) };
}

test('stärker: still bis zum Kursziel, danach bleibt das Signal sichtbar', () => {
  const e = [entry({ mode: 'stronger', target: 83.6, until: '2027-02-26' })];
  const a = run(88, e);
  assert.equal(a.s.state, 'snoozed');
  assert.equal(a.s.snoozeTarget, 83.6);
  assert.deepEqual(a.snoozes.reached, {});
  const b = run(83, e, { snoozes: a.snoozes });
  assert.equal(b.s.state, 'triggered');
  assert.equal(b.s.strongerId, 'j1');
  assert.equal(b.snoozes.reached.j1, '2026-12-28');
  const c = run(86, e, { snoozes: b.snoozes });
  assert.equal(c.s.state, 'triggered', 'erholt sich der Kurs leicht, verschwindet es nicht wieder');
});

test('stärker: ohne gültige Regel keine Meldung, spätestens am Enddatum wieder da', () => {
  const e = [entry({ mode: 'stronger', target: 83.6, until: '2027-02-26' })];
  const broken = run(82, e, { sma200: 85 });
  assert.equal(broken.s, undefined, 'Trend gebrochen');
  assert.deepEqual(broken.snoozes.reached, {});
  assert.equal(run(88, e, { today: '2027-02-26' }).s.state, 'snoozed');
  assert.equal(run(88, e, { today: '2027-02-27' }).s.state, 'triggered');
});

test('nicht umsetzen: still, bis das Signal endet und neu entsteht', () => {
  const e = [entry({ mode: 'end', until: null })];
  const a = run(88, e);
  assert.equal(a.s.state, 'snoozed');
  const near = run(91, e, { snoozes: a.snoozes });
  assert.equal(near.s.state, 'near');
  assert.deepEqual(near.snoozes.ended, {}, 'in der Nähe zählt noch nicht als beendet');
  assert.equal(run(88, e, { snoozes: near.snoozes }).s.state, 'snoozed');
  assert.deepEqual(run(97, e, { snoozes: a.snoozes, stale: true }).snoozes.ended, {}, 'veralteter Kurs beendet nichts');
  const over = run(97, e, { snoozes: near.snoozes });
  assert.equal(over.snoozes.ended.j1, '2026-12-28');
  assert.equal(run(88, e, { snoozes: over.snoozes }).s.state, 'triggered');
});

test('der letzte Eintrag gilt: wieder anzeigen und erneut zurückstellen', () => {
  const first = entry({ until: '2027-01-25' });
  assert.equal(run(88, [first]).s.state, 'snoozed', 'alter Eintrag ohne mode');
  assert.equal(run(88, [first, entry({ id: 'j2', mode: 'cancel', until: null })]).s.state, 'triggered');
  assert.equal(run(88, [first, entry({ id: 'j2', mode: 'cancel', until: null }), entry({ id: 'j3', mode: 'end' })]).s.state, 'snoozed');
});

test('Dringlichkeit', () => {
  const l = (ruleType, action, x = {}, rules) => signalLevel({ ruleId: 'r', ruleType, action, state: 'triggered', ...x }, rules);
  for (const t of ['stop_loss', 'trailing_stop', 'vol_stop', 'ma_cross', 'price_level']) assert.equal(l(t, 'verkauf'), 'urgent', t);
  assert.equal(l('dividend_cut', 'pruefen'), 'urgent');
  assert.equal(l('take_profit', 'verkauf'), 'plan');
  assert.equal(l('max_weight', 'verkauf'), 'plan');
  assert.equal(l('thesis_review', 'pruefen'), 'plan');
  assert.equal(l('dividend_yield_buy', 'kauf'), 'plan');
  assert.equal(l('price_level', 'verkauf', {}, [{ id: 'r', params: { direction: 'above' } }]), 'plan');
  assert.equal(l('trend_pullback', 'nachkauf', { blockedBy: 'Gewicht' }), 'watch');
  assert.equal(l('trend_pullback', 'nachkauf', { state: 'queued' }), 'watch');
  assert.equal(l('stop_loss', 'verkauf', { state: 'near' }), 'watch');
  assert.equal(l('stop_loss', 'verkauf', { state: 'snoozed' }), 'later');
});
