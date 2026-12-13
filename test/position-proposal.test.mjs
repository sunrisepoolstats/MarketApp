// Positionsvorschläge aus dem Chat: Prüfung und Umrechnung, bevor eine Karte erscheint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positionFromProposal } from '../js/chat.js';
import { normalizeDepot } from '../js/engine/portfolio.js';

const depot = normalizeDepot({
  depots: [{ id: 'd1', name: 'Lang', bank: 'Testbank', purpose: 'Langfristig' }, { id: 'd2', name: 'Spek', bank: 'Andere', purpose: 'Spekulativ' }],
  positions: [{ symbol: 'AAA', depotId: 'd1', yahoo: 'AAA', name: 'Alpha', type: 'Aktie', currency: 'USD', shares: 10, costPrice: 50, costChf: 450 }],
});
const fx = { USD: 0.8, CAD: 0.6 };

test('Neue Position: vollständig, CHF wird mit heutigem Kurs geschätzt', () => {
  const r = positionFromProposal({ action: 'add', depot_id: 'd2', symbol: 'bbb', yahoo: 'BBB.TO', name: 'Beta', currency: 'cad', shares: 100, cost_price: 4, reason: 'Kauf 2024 erfasst' }, depot, fx);
  assert.deepEqual(r.errors, []);
  assert.equal(r.key, null);
  assert.equal(r.after.symbol, 'BBB');
  assert.equal(r.after.currency, 'CAD');
  assert.equal(r.after.depotId, 'd2');
  assert.equal(r.after.costChf, 240);
  assert.equal(r.estimatedChf, true);
});

test('Neue Position ohne Anzahl und Einstand ist erlaubt, nur die Währung ist Pflicht', () => {
  const r = positionFromProposal({ action: 'add', depot_id: 'd2', symbol: 'CCC', reason: 'x' }, depot, fx);
  assert.deepEqual(r.errors, ['Währung fehlt.']);
  const ok = positionFromProposal({ action: 'add', depot_id: 'd2', symbol: 'CCC', currency: 'USD', reason: 'x' }, depot, fx);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.after.yahoo, 'CCC');
  assert.equal(ok.after.shares, null);
  assert.equal(ok.after.costChf, null);
  assert.equal(ok.estimatedChf, false);
});

test('Korrektur: nur Einstandskurs, CHF wird neu geschätzt, Rest bleibt', () => {
  const r = positionFromProposal({ action: 'update', depot_id: 'd1', symbol: 'AAA', cost_price: 60, reason: 'Einstand laut Abrechnung' }, depot, fx);
  assert.deepEqual(r.errors, []);
  assert.equal(r.key, 'd1/AAA');
  assert.equal(r.before.costPrice, 50);
  assert.equal(r.after.costPrice, 60);
  assert.equal(r.after.costChf, 480);
  assert.equal(r.after.name, 'Alpha');
  assert.equal(r.after.shares, 10);
});

test('Korrektur mit angegebenem CHF-Einstand wird nicht geschätzt', () => {
  const r = positionFromProposal({ action: 'update', depot_id: 'd1', symbol: 'AAA', cost_price: 60, cost_chf: 500, reason: 'r' }, depot, fx);
  assert.equal(r.after.costChf, 500);
  assert.equal(r.estimatedChf, false);
});

test('Falsche Aktion, falsches Depot, fehlender Grund werden gemeldet', () => {
  assert.ok(positionFromProposal({ action: 'add', depot_id: 'd1', symbol: 'AAA', reason: 'r' }, depot, fx).errors.some((e) => e.includes('schon vorhanden')));
  assert.ok(positionFromProposal({ action: 'update', depot_id: 'd2', symbol: 'AAA', shares: 1, reason: 'r' }, depot, fx).errors.some((e) => e.includes('action add')));
  assert.ok(positionFromProposal({ action: 'update', depot_id: 'dx', symbol: 'AAA', shares: 1, reason: 'r' }, depot, fx).errors.some((e) => e.includes('Unbekannte Depot-Id')));
  assert.ok(positionFromProposal({ action: 'update', depot_id: 'd1', symbol: 'AAA', shares: 1 }, depot, fx).errors.some((e) => e.includes('Grund')));
  assert.ok(positionFromProposal({ action: 'update', depot_id: 'd1', symbol: 'AAA', shares: -1, reason: 'r' }, depot, fx).errors.some((e) => e.includes('Zahl')));
});
