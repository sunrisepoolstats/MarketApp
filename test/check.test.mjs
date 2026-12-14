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
