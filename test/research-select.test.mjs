import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTitles } from '../check/research.mjs';

const titles = ['A', 'B', 'C', 'D', 'E'].map((symbol) => ({ symbol }));
const prev = { items: { A: { asOf: '2026-12-21' }, B: { asOf: '2026-12-21' }, C: { asOf: '2026-12-21' }, D: { asOf: '2026-11-20' } } };

test('selectTitles: oben in Rangliste, Signal, veraltet, nie gesucht', () => {
  const ranking = { buy: [{ symbol: 'A' }, { symbol: 'B' }], sell: [{ symbol: 'B' }] };
  const signals = { items: [{ symbol: 'C', signals: [{ state: 'near', action: 'pruefen' }] }] };
  const r = selectTitles(titles, { ranking, signals, prev, today: '2026-12-28', top: 1 });
  assert.deepEqual(r.map((x) => x.symbol).sort(), ['A', 'B', 'D', 'E']);
  const r2 = selectTitles(titles, { ranking: { buy: [], sell: [] }, signals: { items: [{ symbol: 'C', signals: [{ state: 'triggered', action: 'kauf' }] }] }, prev, today: '2026-12-28', top: 1 });
  assert.deepEqual(r2.map((x) => x.symbol).sort(), ['C', 'D', 'E']);
});
