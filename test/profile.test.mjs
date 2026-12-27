import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProfile, storageKey, sameRepo } from '../js/profile.js';

test('ohne Link-Zusatz: privates Depot mit den bisherigen Speichernamen', () => {
  const p = parseProfile('');
  assert.deepEqual([p.linked, p.owner, p.repo, p.label], [false, 'sunrisepoolstats', 'marketapp-data', 'Privat']);
  assert.equal(storageKey('marketapp.settings', p), 'marketapp.settings');
});

test('mit Link-Zusatz: anderes Repository, eigener Speicher, Name aus dem Link', () => {
  const p = parseProfile('?daten=Meine-Firma/market-data&name=Firma');
  assert.deepEqual([p.linked, p.owner, p.repo, p.label, p.error], [true, 'Meine-Firma', 'market-data', 'Firma', null]);
  assert.equal(storageKey('marketapp.settings', p), 'marketapp.settings@meine-firma/market-data');
  assert.equal(parseProfile('?daten=meine-firma/market-data').label, 'meine-firma');
});

test('Link auf das private Repository benutzt denselben Speicher wie ohne Zusatz', () => {
  assert.equal(parseProfile('?daten=SunrisePoolStats/MarketApp-Data').suffix, '');
});

test('unvollständige Links öffnen nie das private Depot', () => {
  for (const s of ['?daten=', '?daten=firma', '?daten=firma/', '?daten=a/b/c', '?daten=../x', '?daten=firma/..', '?daten=a/b%3Fx']) {
    const p = parseProfile(s);
    assert.notEqual(p.error, null, s);
    assert.notEqual(p.suffix, '', s);
    assert.equal(p.owner, '', s);
  }
});

test('sameRepo ohne Unterschied zwischen Gross- und Kleinschreibung', () => {
  assert.ok(sameRepo({ owner: 'A', repo: 'b' }, { owner: 'a', repo: 'B' }));
  assert.ok(!sameRepo({ owner: 'a', repo: 'b' }, { owner: 'a', repo: 'c' }));
});
