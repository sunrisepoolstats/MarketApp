import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyResearch, planResearch, selectTitles } from '../check/research.mjs';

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

function dataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'plan-'));
  mkdirSync(join(dir, 'research'));
  writeFileSync(join(dir, 'watchlist.json'), JSON.stringify({ items: [{ symbol: 'A', name: 'A AG', yahoo: 'A.SW', currency: 'CHF' }, { symbol: 'B', name: 'B AG' }] }));
  writeFileSync(join(dir, 'research/analysts.json'), JSON.stringify({ updatedAt: '2026-12-21T12:00:00.000Z', items: { B: { score: 1, asOf: '2026-11-01' }, WEG: { score: 1, asOf: '2026-12-21' } } }));
  return dir;
}
const quiet = () => {};

test('planResearch: Suchaufträge ohne API-Schlüssel, leer wenn aktuell', async () => {
  const dir = dataDir();
  const p = await planResearch({ dataDir: dir, today: '2026-12-27', log: quiet });
  assert.deepEqual(p.titles.map((t) => t.symbol).sort(), ['A', 'B']);
  assert.match(p.titles.find((t) => t.symbol === 'A').prompt, /A AG \(Börsenkürzel A\.SW, Handelswährung CHF\)\. Heute ist 2026-12-27/);
  const skip = await planResearch({ dataDir: dir, today: '2026-12-23', log: quiet });
  assert.equal(skip.skipped, true);
  assert.deepEqual(skip.titles, []);
});

test('applyResearch: speichert gültige Titel, meldet fehlende und unbekannte', async () => {
  const dir = dataDir();
  const file = join(dir, 'research/analysts.json');
  const input = { date: '2026-12-27', model: 'm', items: { A: { score: 5, summary: 'gut', sources: ['https://x.ch', 'javascript:1'], extra: 1 }, FREMD: { score: 1 } } };
  await applyResearch({ dataDir: dir, input, now: '2026-12-27', log: quiet });
  const out = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(out.items.A, { score: 2, analysts: '', news: '', summary: 'gut', sources: ['https://x.ch'], asOf: '2026-12-27' });
  assert.equal(out.items.B.asOf, '2026-11-01', 'alter Stand bleibt');
  assert.ok(!out.items.WEG && !out.items.FREMD);
  assert.deepEqual(out.searched, ['A']);
  assert.equal(out.errors.length, 2);
});

test('applyResearch: ohne gültiges Ergebnis bleibt die Datei unverändert', async () => {
  const dir = dataDir();
  const file = join(dir, 'research/analysts.json');
  const before = readFileSync(file, 'utf8');
  await assert.rejects(applyResearch({ dataDir: dir, input: { date: '2026-12-27', items: { A: { summary: 'ohne Punkte' } } }, now: '2026-12-27', log: quiet }), /Kein gültiges Ergebnis/);
  await assert.rejects(applyResearch({ dataDir: dir, input: { date: '2026-11-01', items: { A: { score: 1 } } }, now: '2026-12-27', log: quiet }), /Datum/);
  assert.equal(readFileSync(file, 'utf8'), before);
});
