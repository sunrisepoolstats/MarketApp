import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rank, buyPriceFactor, maxTitlesInSector, weightsOf, DEFAULT_WEIGHTS } from '../js/engine/ranking.js';
import { parseResult, researchOne, runResearch, titlesFor } from '../check/research.mjs';

const today = '2026-12-21';
const depot = {
  depots: [{ id: 'aa', name: 'AA', basis: 'start', cashChf: 2000 }],
  positions: [
    { depotId: 'aa', symbol: 'Q1', currency: 'CHF', shares: 30, startPrice: 100, startDate: '2026-12-01' },
    { depotId: 'aa', symbol: 'Q2', currency: 'CHF', shares: 20, startPrice: 100, startDate: '2026-12-01' },
    { depotId: 'aa', symbol: 'R1', currency: 'CHF', shares: 10, startPrice: 100, startDate: '2026-12-01' },
    { depotId: 'aa', symbol: 'U1', currency: 'CHF', shares: 20, startPrice: 100, startDate: '2026-12-01' },
    { depotId: 'aa', symbol: 'TINY', currency: 'CHF', shares: 1, startPrice: 100, startDate: '2026-12-01' },
  ],
};
const quotes = {
  Q1: { close: 100, high52w: 110, low52w: 90, sma200: 95, sma50: 100, prevSma50: 99 },
  Q2: { close: 100, high52w: 140, low52w: 70, sma200: 95, sma50: 96, prevSma50: 95 }, // Erholung nach Schwäche
  R1: { close: 100, high52w: 200, low52w: 90, sma200: 130, sma50: 110, prevSma50: 112 },
  U1: { close: 100, high52w: 105, low52w: 90, sma200: 95 },
  TINY: { close: 100 },
  W1: { close: 50, divYield: 0.06, divYieldAvg5y: 0.05 },
};
const rule = (id, type, params, scope) => ({ id, type, enabled: true, scope, params });
const rules = {
  rules: [
    rule('pull', 'trend_pullback', { minPct: 10, maxPct: 20, tranche: 500 }, { symbols: ['Q1', 'Q2', 'R1'], depotIds: ['aa'] }),
    rule('mw', 'max_weight', { pct: 40, onExceed: 'block' }, { symbols: ['Q1', 'Q2', 'R1', 'U1'], depotIds: ['aa'] }),
    rule('sek', 'sector_budget', { name: 'Tech', pct: 50 }, { symbols: ['Q1', 'Q2', 'W2'], depotIds: ['aa'] }),
    rule('div', 'dividend_yield_buy', { mode: 'avg', value: 0, tranche: 1000 }, { symbols: ['W1'] }),
    rule('these', 'thesis_review', { months: 12 }, { symbols: ['R1'], depotIds: ['aa'] }),
    rule('vs', 'vol_stop', { mult: 2, minPct: 10, maxPct: 40 }, { symbols: ['Q1'], depotIds: ['aa'] }),
  ],
};
const watchlist = { items: [{ symbol: 'W1', depotId: 'aa' }, { symbol: 'W2', depotId: 'aa', entryPrice: 10 }, { symbol: 'W3' }] };
const run = (extra = {}) => rank({ depot, watchlist, rules, prices: { quotes: { ...quotes, W2: { close: 12, high52w: 20, sma200: 11 } }, fx: { CHF: 1 } }, signals: { items: [] }, journal: { entries: [] }, research: null, state: {}, today, ...extra });

test('Rangliste: Auswahl der Kaufkandidaten', () => {
  const r = run();
  const syms = r.buy.map((x) => x.symbol);
  assert.ok(syms.includes('Q1') && syms.includes('W1'));
  assert.ok(!syms.includes('U1'), 'ohne Kaufregel (Umbau-Kandidat) nicht im Kauf-Ranking');
  assert.ok(!syms.includes('TINY'), 'Kleinstposition nicht');
  assert.ok(!syms.includes('W3'), 'Watchlist ohne Ziel-Depot nicht');
  assert.ok(syms.includes('W2'), 'Watchlist mit Einstiegsmarke');
  assert.ok(r.sell.some((x) => x.symbol === 'U1'), 'Umbau-Kandidat aber im Verkauf-Ranking');
  assert.deepEqual(r.weights, DEFAULT_WEIGHTS);
});

test('Kurs-Situation: Erholung, Rücksetzer, unter 200-Tage-Linie, Dividende', () => {
  const r = run();
  const get = (s) => r.buy.find((x) => x.symbol === s);
  assert.equal(get('Q2').parts.price, 1);
  assert.ok(get('Q2').notes.includes('Erholung nach Schwäche'));
  assert.equal(get('R1').parts.price, 0.1);
  assert.ok(get('Q1').parts.price > 0.3 && get('Q1').parts.price < 1, 'Rücksetzer 9 %');
  assert.equal(get('W1').parts.price, clampR((1.2 - 0.85) / 0.3));
  assert.equal(buyPriceFactor({ close: 100, high52w: 100 }).value, 0, 'junge Kursreihe am Hoch');
  assert.equal(buyPriceFactor(null).value, 0);
});
const clampR = (x) => Math.max(0, Math.min(1, x));

test('Platz im Depot und Faustregel für neue Titel im Sektor', () => {
  // Depot: Q1 3000, Q2 2000, R1 1000, U1 2000, TINY 100, Cash 2000 -> 10100; Tech 50 % = 5050 -> max 3 Titel
  assert.equal(maxTitlesInSector(5050), 3);
  assert.equal(maxTitlesInSector(100), 2);
  assert.equal(maxTitlesInSector(1e6), 6);
  const r = run();
  const w2 = r.buy.find((x) => x.symbol === 'W2');
  assert.ok(w2.parts.room > 0, 'Sektor hat Platz für einen 3. Titel');
  const tight = { ...rules, rules: rules.rules.map((x) => (x.id === 'sek' ? { ...x, params: { name: 'Tech', pct: 25 } } : x)) };
  const r2 = run({ rules: tight });
  const w2b = r2.buy.find((x) => x.symbol === 'W2');
  assert.match(w2b.notes.join(' '), /hat schon 2 Titel \(Faustregel max\. 2\)/);
  assert.match(w2b.notes.join(' '), /Sektor «Tech» voll/);
});

test('Analysten und These fliessen ein, Gewichte verschieben die Rangfolge', () => {
  const research = { updatedAt: today, items: { Q1: { score: 2, asOf: today, summary: 'Hochstufungen' }, Q2: { score: -2, asOf: '2026-11-01' } } };
  const journal = { entries: [{ kind: 'thesis_check', symbol: 'R1', depotId: 'aa', verdict: 'failed', date: today }] };
  const r = run({ research, journal });
  const q1 = r.buy.find((x) => x.symbol === 'Q1');
  assert.equal(q1.parts.analyst, 1);
  assert.equal(r.buy.find((x) => x.symbol === 'Q2').parts.analyst, 0.5, 'veraltet = neutral');
  assert.equal(r.buy.find((x) => x.symbol === 'R1').parts.thesis, 0);
  assert.equal(r.sell.find((x) => x.symbol === 'R1').parts.thesis, 1);
  assert.ok(r.sell.find((x) => x.symbol === 'R1').notes.includes('Korb: Thesen-Check entscheidet'));
  const onlyAnalyst = run({ research, journal, weights: { room: 0, price: 0, analyst: 50, thesis: 0 } });
  assert.equal(onlyAnalyst.buy[0].symbol, 'Q1');
  assert.equal(onlyAnalyst.buy[0].total, 100);
  assert.deepEqual(weightsOf({ ranking: { weights: { room: 10 } } }), { ...DEFAULT_WEIGHTS, room: 10 });
});

test('Websuche: Antwort lesen', () => {
  const r = parseResult('Text vorher {kein json} ...\n```json\n{"score": 3, "analysts": "a", "news": "n", "summary": "s", "sources": ["https://a.ch", "x"]}\n```');
  assert.equal(r.score, 2, 'auf ±2 begrenzt');
  assert.deepEqual(r.sources, ['https://a.ch']);
  assert.throws(() => parseResult('nichts'), /JSON fehlt/);
});

const fakeClient = (answers) => {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        create: async (p) => {
          calls.push(p);
          const a = answers.shift();
          if (a instanceof Error) throw a;
          return a;
        },
      },
    },
  };
};
const msg = (text, stop = 'end_turn', searches = 1) => ({ stop_reason: stop, content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: searches } } });

test('Websuche: pause_turn fortsetzen, ohne Rückfall erneut versuchen', async () => {
  const err = Object.assign(new Error('400 fallbacks: not supported'), { status: 400 });
  const c = fakeClient([err, msg('suche …', 'pause_turn'), msg('{"score": -1, "summary": "Kursziele gesenkt"}')]);
  const { result, usage } = await researchOne(c, { symbol: 'X', name: 'X AG' }, { today });
  assert.equal(result.score, -1);
  assert.equal(usage.searches, 2);
  assert.equal(c.calls.length, 3);
  assert.ok(c.calls[0].fallbacks && !c.calls[1].fallbacks, 'zweiter Versuch ohne fallbacks');
  assert.equal(c.calls[2].messages.length, 2, 'pause_turn: Antwort angehängt');
  assert.equal(c.calls[1].tools[0].type, 'web_search_20260318');
  assert.equal(c.calls[1].model, 'claude-opus-5-5');
});

test('Websuche: Lauf schreibt research/analysts.json, überspringt wenn aktuell', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-'));
  writeFileSync(join(dir, 'depot.json'), JSON.stringify(depot));
  writeFileSync(join(dir, 'watchlist.json'), JSON.stringify(watchlist));
  mkdirSync(join(dir, 'prices'));
  writeFileSync(join(dir, 'prices/latest.json'), JSON.stringify({ quotes, fx: { CHF: 1 } }));
  const titles = titlesFor(depot, watchlist, { quotes, fx: { CHF: 1 } });
  assert.ok(!titles.some((t) => t.symbol === 'TINY'));
  const c = fakeClient(titles.map((t, i) => (t.symbol === 'R1' ? new Error('kaputt') : msg(`{"score": ${i % 3 - 1}, "summary": "${t.symbol}"}`))));
  const out = await runResearch({ dataDir: dir, client: c, today, concurrency: 2, log: () => {} });
  const saved = JSON.parse(readFileSync(join(dir, 'research/analysts.json'), 'utf8'));
  assert.equal(Object.keys(saved.items).length, titles.length - 1);
  assert.equal(saved.errors.length, 1);
  assert.ok(saved.costUsd > 0);
  assert.equal(out.items.Q1.asOf, today);
  const again = await runResearch({ dataDir: dir, client: fakeClient([]), today: '2026-12-24', log: () => {} });
  assert.equal(again.skipped, true);
});
