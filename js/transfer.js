// Schlüssel per QR-Code von einem Gerät aufs andere übertragen.
//
// Sicherheit:
// - Der QR-Code enthält die Schlüssel nur verschlüsselt (AES-GCM 256). Der Schlüssel dafür
//   wird aus einem zufälligen 8-stelligen Code abgeleitet (PBKDF2-SHA256, 600'000 Runden),
//   der nur auf dem Bildschirm steht und am Handy von Hand eingetippt wird. Ein Foto oder
//   Bildschirmfoto des QR-Codes allein nützt also nichts.
// - Kein Server dazwischen: Der QR-Code wird im Browser erzeugt und in der App mit der
//   Kamera gelesen. Er ist keine Web-Adresse, landet also nicht im Browserverlauf.
// - Kurz gültig: Der QR-Code verschwindet nach 90 Sekunden; das Ablaufdatum (5 Minuten)
//   ist mitverschlüsselt und wird beim Entschlüsseln geprüft.

import { qrcode, jsQR } from './vendor/qr.js';
import { esc, modal, toast } from './ui.js';

const PREFIX = 'MA1';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O und 1/I
const ITERATIONS = 600000;
export const SHOW_SECONDS = 90;
const VALID_MS = 5 * 60 * 1000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Zufälliger Code wie «K7QM-4XPA» (8 Zeichen, 40 Bit). */
export function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...r].map((x) => ALPHABET[x % 32]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export function normalizeCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

async function deriveKey(code, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(normalizeCode(code)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Verschlüsselt die Daten. Rückgabe: Text für den QR-Code. */
export async function seal(payload, code, now = Date.now()) {
  const exp = (now + VALID_MS).toString(36);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(code, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${PREFIX}.${exp}`) }, key, enc.encode(JSON.stringify(payload))));
  return [PREFIX, exp, b64url(salt), b64url(iv), b64url(ct)].join('.');
}

/** Entschlüsselt den Text aus dem QR-Code. Wirft verständliche Fehler. */
export async function open(text, code, now = Date.now()) {
  const parts = String(text || '').trim().split('.');
  if (parts.length !== 5 || parts[0] !== PREFIX) throw new Error('Das ist kein Übertragungs-Code von MarketApp.');
  const [, exp, salt, iv, ct] = parts;
  if (now > parseInt(exp, 36)) throw new Error('Der QR-Code ist abgelaufen. Bitte am Computer einen neuen anzeigen.');
  const key = await deriveKey(code, unb64url(salt));
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv), additionalData: enc.encode(`${PREFIX}.${exp}`) }, key, unb64url(ct));
    return JSON.parse(dec.decode(plain));
  } catch {
    throw new Error('Der Code stimmt nicht. Bitte genau so eintippen, wie er am Computer steht.');
  }
}

// ---------- Computer: QR-Code anzeigen ----------

/** Zeigt den QR-Code. payload enthält die Schlüssel, die übertragen werden. */
export async function showTransfer(payload, labels) {
  const code = newCode();
  const text = await seal(payload, code);
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const dlg = modal(`
    <h2>Auf das Handy übertragen</h2>
    <p>Öffne die App auf dem Handy, tippe auf <strong>QR-Code scannen</strong> (unter ⚙︎ oder auf der Startseite) und richte die Kamera auf diesen Code. Danach tippst du den Code darunter ein.</p>
    <div class="qrbox">${qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true })}</div>
    <p class="transfercode">${esc(code)}</p>
    <p class="muted small">Enthält verschlüsselt: ${esc(labels.join(', '))}. Ohne den Code oben ist der QR-Code nutzlos. Kein Bildschirmfoto machen und den Code niemandem schicken.</p>
    <p class="muted small">Verschwindet in <strong class="countdown">${SHOW_SECONDS}</strong> Sekunden.</p>`);
  let left = SHOW_SECONDS;
  const timer = setInterval(() => {
    left--;
    const el = dlg.querySelector('.countdown');
    if (el) el.textContent = left;
    if (left <= 0) dlg.close();
  }, 1000);
  dlg.addEventListener('close', () => clearInterval(timer));
  return dlg;
}

// ---------- Handy: QR-Code scannen ----------

/**
 * Öffnet die Kamera, liest den QR-Code, fragt nach dem Code und gibt die
 * entschlüsselten Daten an onData(payload) weiter.
 */
export function scanTransfer(onData) {
  const dlg = modal(`
    <h2>Schlüssel vom Computer übernehmen</h2>
    <p class="muted">Am Computer unter ⚙︎ <strong>Auf ein anderes Gerät übertragen</strong> → <strong>QR-Code anzeigen</strong> wählen. Dann hier die Kamera auf den QR-Code richten.</p>
    <div class="scanbox"><video playsinline muted></video><p class="scanstatus muted">Kamera wird gestartet …</p></div>
    <details class="small"><summary>Ohne Kamera: Text einfügen</summary><textarea class="pasted" rows="3" placeholder="MA1.…"></textarea><button type="button" class="btn small usepaste">Weiter</button></details>
    <form class="form codeform" hidden>
      <p class="okscan">QR-Code gelesen.</p>
      <label>Code vom Computer-Bildschirm<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" required></label>
      <p class="row-between"><span></span><button class="btn primary">Übernehmen</button></p>
    </form>`);
  const video = dlg.querySelector('video');
  const status = dlg.querySelector('.scanstatus');
  const form = dlg.querySelector('.codeform');
  let stream = null;
  let stopped = false;
  let scanned = null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const detector = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;

  const stop = () => {
    stopped = true;
    if (stream) for (const t of stream.getTracks()) t.stop();
    stream = null;
  };
  dlg.addEventListener('close', stop);

  const found = (text) => {
    if (!String(text).startsWith(`${PREFIX}.`)) {
      status.textContent = 'Das ist kein QR-Code von MarketApp. Weiter suchen …';
      return false;
    }
    scanned = text;
    stop();
    dlg.querySelector('.scanbox').hidden = true;
    dlg.querySelector('details').hidden = true;
    form.hidden = false;
    form.elements.code.focus();
    return true;
  };

  const tick = async () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth) {
      try {
        if (detector) {
          const codes = await detector.detect(video);
          if (codes.length && found(codes[0].rawValue)) return;
        } else {
          const w = Math.min(video.videoWidth, 800);
          const h = Math.round((video.videoHeight / video.videoWidth) * w);
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(video, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          const r = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
          if (r?.data && found(r.data)) return;
        }
      } catch (e) {
        console.warn(e);
      }
    }
    setTimeout(tick, 200);
  };

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (stopped) return stop();
      video.srcObject = stream;
      await video.play();
      status.textContent = 'Kamera auf den QR-Code richten …';
      tick();
    } catch (e) {
      const denied = e?.name === 'NotAllowedError';
      status.textContent = denied
        ? 'Der Kamerazugriff ist blockiert. iPhone: Einstellungen → Safari → Kamera → «Fragen» oder «Erlauben». Android/Chrome: auf das Schloss links neben der Adresse tippen → Berechtigungen → Kamera erlauben. Dann nochmals «QR-Code scannen».'
        : 'Die Kamera lässt sich nicht öffnen. Bitte die Seite neu laden und nochmals versuchen, oder den Text unten einfügen.';
    }
  })();

  dlg.querySelector('.usepaste').onclick = () => {
    const t = dlg.querySelector('.pasted').value.trim();
    if (!found(t)) toast('Das ist kein Übertragungs-Text von MarketApp.', 'err');
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('.primary');
    btn.disabled = true;
    btn.textContent = 'Prüft …';
    try {
      const payload = await open(scanned, form.elements.code.value);
      dlg.close();
      await onData(payload);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Übernehmen';
    }
  };
  return dlg;
}
