// Prüflauf von Anfang bis Ende mit Testkursen (ohne Internet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const runScript = join(here, '..', 'check', 'run.mjs');

function makeFixture(depot, overrides = {}) {
  const quotes = {};
  for (const p of depot.positions) {
    if (p.symbol === 'MISS') continue; // simuliert ein unbekanntes Kürzel
    const base = p.costPrice > 0 ? p.costPrice : 0.3;
    const closes = Array.from({ length: 260 }, (_, i) => base * (1 + 0.3 * Math.sin(i / 20)));
    closes.push(overrides[p.symbol] ?? base * 0.75);
    quotes[p.yahoo] = { currency: p.symbol === 'TOR' ? 'USD' : p.currency, series: closes.map((close, i) => ({ date: new Date(Date.UTC(2025, 11, 1) + i * 86400000).toISOString().slice(0, 10), close })) };
  }
  return { quotes, fx: { USD: 0.79, AUD: 0.52, CAD: 0.57, GBP: 1.06 } };
}

function setup(basis = 'cost') {
  const dir = mkdtempSync(join(tmpdir(), 'marketapp-'));
  // Basis «Einstand»: die Testkurse liegen unter dem Einstand
  const base = JSON.parse(readFileSync(join(here, 'fixtures', 'depot.json'), 'utf8'));
  writeFileSync(join(dir, 'depot.json'), JSON.stringify({ ...base, depots: [{ id: 'd_haupt', name: 'Hauptdepot', basis }] }));
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ rules: [
    { id: 'r1', type: 'below_cost_steps', enabled: true, scope: { all: true }, params: { steps: [10, 20], tranche: 500, trancheUnit: 'chf' } },
    { id: 'r2', type: 'stop_loss', enabled: true, scope: { symbols: ['DWN'] }, params: { mode: 'pct', value: 50 } },
  ] }));
  writeFileSync(join(dir, 'journal.json'), JSON.stringify({ entries: [] }));
  const depot = JSON.parse(readFileSync(join(dir, 'depot.json'), 'utf8'));
  const fixture = join(dir, 'fixture.json');
  writeFileSync(fixture, JSON.stringify(makeFixture(depot, { DWN: 5 })));
  return { dir, fixture, depot };
}

const run = (dir, fixture, date) =>
  execFileSync('node', [runScript, '--data', dir, '--dry-run'], { env: { ...process.env, PRICE_SOURCE: 'fixture', FIXTURE_FILE: fixture, RUN_DATE: date, NTFY_TOPIC: '' }, encoding: 'utf8' });

test('Prüflauf schreibt Kurse, Signale und Zustand und meldet nur Neues', () => {
  const { dir, fixture } = setup();
  const out1 = run(dir, fixture, '2026-12-14');
  const prices = JSON.parse(readFileSync(join(dir, 'prices', 'latest.json'), 'utf8'));
  const signals = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));

  assert.equal(Object.keys(prices.quotes).length, 6, 'MISS fehlt');
  assert.ok(prices.problems.some((p) => p.startsWith('MISS')));
  assert.ok(prices.problems.some((p) => p.startsWith('TOR') && p.includes('Börsenkürzel prüfen')));
  assert.ok(prices.quotes.UPX.sma200 > 0);
  assert.equal(prices.fx.CHF, 1);

  const upx = signals.items.find((i) => i.symbol === 'UPX');
  assert.equal(upx.status, 'triggered');
  assert.match(upx.signals[0].text, /−20 %/);
  assert.equal(signals.items.find((i) => i.symbol === 'MISS').noPrice, true);
  assert.equal(signals.items.find((i) => i.symbol === 'SPIN').status, 'none');
  assert.ok(signals.items.find((i) => i.symbol === 'DWN').signals.some((s) => s.ruleType === 'stop_loss'));
  assert.ok(state.highSinceBuy["d_haupt/UPX"].high > 0);
  assert.match(out1, /Regeln ausgelöst/);
  assert.match(out1, /UPX: Nachkauf – Kurs unter Basis/);
  assert.doesNotMatch(out1.split('\n').filter((l) => l.startsWith('Neu:')).join('\n'), /\d+\.\d+/, 'Meldung ohne Beträge');

  // Zweiter Lauf mit gleichen Kursen: nichts Neues zu melden
  const out2 = run(dir, fixture, '2026-12-15');
  assert.match(out2, /davon 0 neu/);
  assert.doesNotMatch(out2, /Keine Push-Meldung/);
});

test('Neustart (Standard): Prüflauf setzt fehlende Startkurse und misst Regeln daran', () => {
  const { dir, fixture } = setup('start');
  const out = run(dir, fixture, '2026-12-14');
  const depot = JSON.parse(readFileSync(join(dir, 'depot.json'), 'utf8'));
  const upx = depot.positions.find((p) => p.symbol === 'UPX');
  assert.ok(upx.startPrice > 0, 'Startkurs gesetzt');
  assert.ok(upx.startDate);
  assert.ok(upx.startChf > 0);
  assert.ok(upx.costPrice > upx.startPrice, 'Einstand bleibt erhalten');
  assert.equal(depot.positions.find((p) => p.symbol === 'MISS').startPrice, undefined, 'ohne Kurs kein Startkurs');
  assert.match(out, /Startkurs gesetzt/);
  const signals = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
  assert.equal(signals.items.find((i) => i.symbol === 'UPX').status, 'none', 'am Stichtag noch kein Rücksetzer');
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(state.highSinceBuy['d_haupt/UPX'].since, upx.startDate, 'Trailing-Stop zählt ab Stichtag');
  // zweiter Lauf: Startkurs bleibt
  run(dir, fixture, '2026-12-15');
  assert.equal(JSON.parse(readFileSync(join(dir, 'depot.json'), 'utf8')).positions.find((p) => p.symbol === 'UPX').startPrice, upx.startPrice);
});

test('Tagesbericht: Meldung auch ohne neue Signale, ohne Beträge', () => {
  const { dir, fixture } = setup('start');
  // ohne Schalter: zweiter Lauf meldet nichts
  run(dir, fixture, '2026-12-14');
  assert.doesNotMatch(run(dir, fixture, '2026-12-15'), /Tagesbericht/);
  const rules = JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8'));
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ ...rules, notify: { dailyReport: true } }));
  const out = run(dir, fixture, '2026-12-16');
  assert.match(out, /MarketApp: Tagesbericht 16\.12\.2026/);
  assert.match(out, /Titel geprüft, Depot heute [+-]?\d+\.\d %/);
  const body = out.slice(out.indexOf('Tagesbericht')).split('\n').slice(1).join('\n');
  assert.doesNotMatch(body.replace(/[+-]?\d+\.\d %/g, ''), /\d+\.\d/, 'keine Beträge');
});

test('Push-Zeitpunkt: Mittag in Zürich, Winter- und Sommerzeit', async () => {
  const { deliveryTime, zurichNoon } = await import('../check/run.mjs');
  // Winter (UTC+1): Lauf 22:30 UTC = 23:30 Zürich -> morgen 11:00 UTC
  assert.equal(deliveryTime(new Date('2026-12-15T22:30:00Z')).toISOString(), '2026-12-16T11:00:00.000Z');
  // Reserve 01:30 UTC = 02:30 Zürich -> heute 11:00 UTC
  assert.equal(deliveryTime(new Date('2026-12-16T01:30:00Z')).toISOString(), '2026-12-16T11:00:00.000Z');
  // Verspätet am Nachmittag -> sofort
  assert.equal(deliveryTime(new Date('2026-12-15T16:12:00Z')), null);
  // Sommer (UTC+2): 22:30 UTC = 00:30 Zürich -> heute 10:00 UTC
  assert.equal(deliveryTime(new Date('2026-07-07T22:30:00Z')).toISOString(), '2026-07-08T10:00:00.000Z');
  // Umstellungstage
  assert.equal(zurichNoon('2026-03-29').toISOString(), '2026-03-29T10:00:00.000Z');
  assert.equal(zurichNoon('2026-10-25').toISOString(), '2026-10-25T11:00:00.000Z');
  // Freitagabend -> Samstag Mittag
  assert.equal(deliveryTime(new Date('2026-12-18T22:30:00Z')).toISOString(), '2026-12-19T11:00:00.000Z');
});

test('Prüflauf plant die Meldung bei ntfy auf 12 Uhr, manuell sofort', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const got = [];
  const srv = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      got.push({ url: req.url, at: req.headers.at, body: b });
      res.end('{}');
    });
  }).listen(0);
  const port = srv.address().port;
  const go = (extra) =>
    new Promise((ok, fail) => {
      const { dir, fixture } = setup();
      execFile('node', [runScript, '--data', dir], { env: { ...process.env, PRICE_SOURCE: 'fixture', FIXTURE_FILE: fixture, RUN_DATE: '2026-12-15', NTFY_TOPIC: 'topic', NTFY_SERVER: `http://127.0.0.1:${port}`, ...extra } }, (e, out) => (e ? fail(e) : ok(out)));
    });
  const out = await go({ NOW: '2026-12-15T22:30:00Z', NOTIFY_NOW: '' });
  assert.match(out, /geplant für 2026-12-16 12:00 Uhr Zürich/);
  await go({ NOW: '2026-12-15T22:30:00Z', NOTIFY_NOW: '1' });
  srv.close();
  assert.equal(got.length, 2);
  assert.equal(got[0].url, '/topic/marketapp-2026-12-16');
  assert.equal(got[0].at, String(Date.parse('2026-12-16T11:00:00Z') / 1000));
  assert.equal(got[1].url, '/topic');
  assert.equal(got[1].at, undefined);
});

test('Gesperrte Kaufsignale werden trotzdem gemeldet (mit Grund, ohne Beträge)', () => {
  const { dir, fixture } = setup();
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ rules: [
    { id: 'r1', type: 'below_cost_steps', enabled: true, scope: { all: true }, params: { steps: [10, 20], tranche: 500, trancheUnit: 'chf' } },
    { id: 'r9', type: 'max_weight', enabled: true, scope: { all: true }, params: { pct: 1, onExceed: 'block' } },
  ] }));
  const out = run(dir, fixture, '2026-12-14');
  assert.match(out, /Neu: UPX: Nachkauf – Kurs unter Basis \(Stufen\) \(gesperrt: Gewicht bereits/);
  assert.doesNotMatch(out, /CHF \d/);
});

test('Kaufbudget: Warteliste im Push nur als Anzahl, nur einmal gemeldet', () => {
  const { dir, fixture } = setup();
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ rules: [
    { id: 'r1', type: 'below_cost_steps', enabled: true, scope: { all: true }, params: { steps: [10, 20], tranche: 500, trancheUnit: 'chf' } },
    { id: 'rb', type: 'buy_budget', enabled: true, scope: { all: true }, params: { count: 1 } },
  ] }));
  const out = run(dir, fixture, '2026-12-14');
  const neu = out.split('\n').filter((l) => l.startsWith('Neu:'));
  assert.equal(neu.filter((l) => /Nachkauf/.test(l)).length, 1, 'nur ein Nachkauf voll gemeldet');
  assert.ok(neu.some((l) => /^Neu: \+\d+ weitere? Kaufsignale? auf der Warteliste/.test(l)), out);
  const signals = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
  assert.ok(signals.items.some((i) => i.signals.some((s) => s.state === 'queued')));
  const out2 = run(dir, fixture, '2026-12-15');
  assert.doesNotMatch(out2, /^Neu:/m, 'Warteliste nicht jeden Tag neu melden');
});

test('Push nach «wieder melden, wenn es stärker wird» nennt den Titel erneut', () => {
  const { dir, fixture } = setup();
  run(dir, fixture, '2026-12-14');
  const sig = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
  const it = sig.items.find((i) => i.symbol === 'UPX');
  const s = it.signals.find((x) => x.state === 'triggered');
  // UPX steht bei 75: Ziel 70 noch nicht erreicht, dann erreicht
  const entry = { id: 'jx', kind: 'signal_snooze', mode: 'stronger', key: s.key, ruleId: s.ruleId, symbol: 'UPX', depotId: it.depotId, target: 70, until: '2027-02-12', date: '2026-12-14' };
  writeFileSync(join(dir, 'journal.json'), JSON.stringify({ entries: [entry] }));
  assert.doesNotMatch(run(dir, fixture, '2026-12-15'), /UPX: Nachkauf/);
  const fx = JSON.parse(readFileSync(fixture, 'utf8'));
  fx.quotes.UPX.series.at(-1).close = 69;
  writeFileSync(fixture, JSON.stringify(fx));
  assert.match(run(dir, fixture, '2026-12-16'), /UPX.*Nachkauf.*stärker geworden/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).snoozes.reached.jx, '2026-12-16');
  assert.doesNotMatch(run(dir, fixture, '2026-12-17'), /stärker geworden/, 'nur einmal melden');
});
