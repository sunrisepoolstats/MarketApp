// Kleine Hilfsfunktionen für die Darstellung.

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const nf = (d) => new Intl.NumberFormat('de-CH', { minimumFractionDigits: d, maximumFractionDigits: d });
const nf2 = nf(2);
const nf0 = nf(0);
const nf1 = nf(1);

export function num(v, digits) {
  if (v == null || Number.isNaN(v)) return '–';
  if (digits != null) return nf(digits).format(v);
  const a = Math.abs(v);
  // Kurse unter 1 brauchen mehr Stellen (z.B. 0.16181 GBP)
  if (a > 0 && a < 1) return new Intl.NumberFormat('de-CH', { maximumFractionDigits: 5, minimumFractionDigits: 2 }).format(v);
  return nf2.format(v);
}

export function chf(v, digits = 0) {
  if (v == null || Number.isNaN(v)) return '–';
  const r = digits === 0 ? Math.round(v) : Math.round(v * 100) / 100;
  return `${(digits === 0 ? nf0 : nf2).format(r === 0 ? 0 : r)}`;
}

export function pct(v, signed = true) {
  if (v == null || Number.isNaN(v)) return '–';
  if (Math.abs(v) < 0.05) v = 0;
  const s = nf1.format(v);
  return `${signed && v > 0 ? '+' : ''}${s} %`;
}

export function cls(v) {
  if (v == null || Number.isNaN(v) || Math.abs(v) < 0.005) return '';
  return v > 0 ? 'pos' : 'neg';
}

export function date(iso) {
  if (!iso) return '–';
  const d = iso.length > 10 ? new Date(iso) : new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function dateTime(iso) {
  if (!iso) return '–';
  return new Date(iso).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, kind === 'err' ? 7000 : 3500);
}

/** Öffnet einen Dialog mit HTML-Inhalt. Gibt das dialog-Element zurück. */
export function modal(html, { wide = false } = {}) {
  const dlg = document.createElement('dialog');
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = `<button class="close" aria-label="Schliessen" data-close>×</button>${html}`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  // Nur schliessen, wenn Druck UND Loslassen ausserhalb des Fensters (auf dem
  // abgedunkelten Hintergrund) waren. Wer Text markiert und die Maus dabei über
  // den Rand hinauszieht, löst sonst einen «Klick» auf dem Dialog selbst aus.
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  dlg.addEventListener('pointerdown', (e) => {
    downOutside = e.target === dlg && outside(e);
  });
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) return dlg.close();
    if (downOutside && e.target === dlg && outside(e)) dlg.close();
    downOutside = false;
  });
  dlg.showModal();
  return dlg;
}

/** Liest alle benannten Felder eines Formulars als Objekt. */
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.multi) {
        out[el.name] = out[el.name] || [];
        if (el.checked) out[el.name].push(el.value);
      } else out[el.name] = el.checked;
    } else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = el.value.trim();
  }
  return out;
}

export async function busy(button, fn) {
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = 'Speichert …';
  }
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(e.message || String(e), 'err');
    throw e;
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}
