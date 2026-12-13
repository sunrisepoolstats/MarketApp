// QR-Übertragung: Verschlüsselung mit Code, Ablauf, falscher Code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seal, open, newCode, normalizeCode } from '../js/transfer.js';
import { qrcode, jsQR } from '../js/vendor/qr.js';

const payload = {
  gh: { owner: 'konto', repo: 'daten', branch: 'main', token: `github_pat_${'A'.repeat(82)}` },
  claude: { apiKey: `sk-ant-api03-${'b'.repeat(95)}`, model: 'claude-opus-5-5', maxSearches: 5 },
};

test('Code hat 8 eindeutige Zeichen', () => {
  const c = newCode();
  assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(normalizeCode(' k7qm 4xpa '), 'K7QM4XPA');
});

test('Verschlüsseln und mit richtigem Code entschlüsseln', async () => {
  const code = newCode();
  const text = await seal(payload, code);
  assert.ok(text.startsWith('MA1.'));
  assert.ok(!text.includes('github_pat') && !text.includes('sk-ant'), 'Schlüssel nicht im Klartext');
  assert.deepEqual(await open(text, code.toLowerCase().replace('-', ' ')), payload);
});

test('Falscher Code, abgelaufen, manipuliert', async () => {
  const code = newCode();
  const now = Date.now();
  const text = await seal(payload, code, now);
  await assert.rejects(open(text, 'AAAA-AAAA'), /Code stimmt nicht/);
  await assert.rejects(open(text, code, now + 6 * 60 * 1000), /abgelaufen/);
  const parts = text.split('.');
  parts[1] = (parseInt(parts[1], 36) + 3600000).toString(36); // Ablauf verlängert
  await assert.rejects(open(parts.join('.'), code, now), /Code stimmt nicht/);
  await assert.rejects(open('hallo', code), /kein Übertragungs-Code/);
});

test('QR-Code ist lesbar', async () => {
  const text = await seal(payload, newCode());
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  assert.ok(n <= 101, `QR-Grösse ${n} Module`);
  const scale = 4, margin = 4, size = (n + 2 * margin) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c))
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const i = (((r + margin) * scale + y) * size + (c + margin) * scale + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
    }
  assert.equal(jsQR(data, size, size).data, text);
});
