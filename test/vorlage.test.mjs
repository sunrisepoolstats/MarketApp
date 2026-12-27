import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const root = new URL('..', import.meta.url).pathname;

test('Startvorlage: der Prüflauf läuft mit leerem Depot durch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vorlage-'));
  try {
    await cp(join(root, 'vorlage/market-data'), dir, { recursive: true });
    const { stdout } = await promisify(execFile)('node', [join(root, 'check/run.mjs'), '--data', dir, '--dry-run'], { env: { ...process.env, PRICE_SOURCE: 'fixture', FIXTURE_FILE: join(root, 'test/fixtures/depot.json') } });
    assert.match(stdout, /0 Titel, 0 Regeln ausgelöst/);
    const signals = JSON.parse(await readFile(join(dir, 'signals.json'), 'utf8'));
    assert.deepEqual(signals.items, []);
    for (const f of ['prices/latest.json', 'state.json', 'depot.json']) JSON.parse(await readFile(join(dir, f), 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
