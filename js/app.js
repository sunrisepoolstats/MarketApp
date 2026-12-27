import { store, newId, todayIso } from './store.js';
import { loadSettings, saveSettings, clearSettings, Repo } from './github.js';
import { esc, num, chf, pct, cls, date, dateTime, toast, modal, formData, busy } from './ui.js';
import { valuate, applyTrade, tradesInMonth, ruleAdherence, fxRate, posKey, filterPositions, groupTotals, fillStartPrices, withStart, basisMap, applyDividend, dividendStats } from './engine/portfolio.js';
import { RULE_TYPES, GROUPS, ACTION_LABELS, LEVELS, signalLevel, describeRule, validateRule, parseSteps, appliesTo, applySnoozes, addMonths, buysInMonth } from './engine/rules.js';
import { viewChat, viewChatSettings, loadClaudeSettings, saveClaudeSettings, startPositionChat, thesisCheckPrompt, THESIS_VERDICTS } from './chat.js';
import { showTransfer, scanTransfer } from './transfer.js';
import { profile, storageKey, sameRepo } from './profile.js';
import { rank, weightsOf, RANK_FACTORS, DEFAULT_WEIGHTS } from './engine/ranking.js';

const main = document.getElementById('main');
const ROUTES = {
  '': viewStart,
  signale: viewSignals,
  geld: viewMoney,
  thesen: viewTheses,
  mehr: viewMore,
  watchlist: viewWatchlist,
  rangliste: viewRanking,
  depots: viewDepots,
  regeln: viewRules,
  chat: () => viewChat(main, { openRule, logRuleChange, render, openCorrection, saveCorrection, scan: () => scanTransfer(applyTransfer) }),
  journal: viewJournal,
  auswertung: viewStats,
  einstellungen: viewSettings,
};

// Welcher Menüpunkt zu einer Seite gehört
const NAV = { rangliste: 'rangliste', watchlist: 'rangliste', signale: 'signale', depots: 'depots', '': '' };

window.addEventListener('hashchange', () => {
  // «Zurück» auf dem Handy schliesst auch offene Fenster
  document.querySelectorAll('dialog[open]').forEach((x) => x.close());
  window.scrollTo(0, 0);
  render();
});
// «Zurückstellen» und «Wieder anzeigen» bei einem Signal (auch in Dialogen)
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-snooze], [data-unsnooze]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  if (b.dataset.snooze) return openSnooze(b.dataset.snooze, b.closest('dialog'));
  const hit = findSignal(b.dataset.unsnooze);
  if (hit)
    saveSnooze(hit.item, hit.s, { mode: 'cancel', until: null, note: '' }, b).then(() => {
      b.closest('dialog')?.close();
      render();
    }, () => {});
});
document.getElementById('reload').addEventListener('click', async () => {
  await loadData(true);
  render();
});

showProfile();
start();

/** Zeigt oben und im Fenstertitel, welches Depot offen ist. */
function showProfile() {
  const el = document.getElementById('profile');
  el.textContent = profile.label;
  el.title = profile.error ? '' : `Daten: ${loadSettings().owner}/${loadSettings().repo}`;
  document.body.classList.toggle('linked', profile.linked);
  if (profile.linked) document.title = `MarketApp ${profile.label}`;
}

async function start() {
  if (store.configured()) await loadData();
  render();
}

async function loadData(showToast = false) {
  main.innerHTML = '<p class="muted">Lade Daten …</p>';
  try {
    await store.load();
    await ensureStartPrices();
    // Seit dem Prüflauf zurückgestellte Signale gleich berücksichtigen
    refreshSnoozes();
    if (showToast) toast('Daten neu geladen');
  } catch (e) {
    store.data = null;
    store.error = e.message;
  }
}

/**
 * Positionen ohne Startkurs bekommen den letzten Schlusskurs als Startkurs (Stichtag = Kursdatum).
 * Läuft beim Laden; der tägliche Prüflauf macht dasselbe für Titel, die noch keinen Kurs hatten.
 */
async function ensureStartPrices() {
  const { changed } = fillStartPrices(store.data.depot, store.data.prices);
  if (!changed.length) return;
  try {
    await store.mutate((data) => {
      const r = fillStartPrices(data.depot, data.prices);
      if (!r.changed.length) return;
      data.depot = r.depot;
      const dates = [...new Set(r.depot.positions.filter((p) => r.changed.includes(posKey(p))).map((p) => p.startDate).filter(Boolean))];
      data.journal.entries.push({ id: newId('j'), kind: 'depot_change', date: todayIso(), at: new Date().toISOString(), action: 'Startkurs gesetzt', summary: `${r.changed.map((k) => k.split('/')[1]).join(', ')} (Schlusskurs ${dates.map(date).join(', ')})` });
    }, `Startkurs gesetzt: ${changed.length} Positionen`);
  } catch (e) {
    toast(`Startkurse konnten nicht gespeichert werden: ${e.message}`, 'err');
  }
}

/** Uhrzeit des Prüflaufs (Mo–Fr 22:30 UTC) in lokaler Zeit, z.B. «23:30 Uhr». */
function runTimeLocal() {
  const d = new Date(Date.UTC(2026, 0, 5, 22, 30));
  const now = new Date();
  d.setUTCFullYear(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return `${d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })} Uhr`;
}

/** Basis-Einstellung des Depots einer Position. */
const depotBasis = (depotId) => basisMap(store.data.depot.depots).get(depotId) || 'start';
const BASIS_LABEL = { start: 'Startkurs', cost: 'Einstand' };

function route() {
  return location.hash.replace(/^#\/?/, '').split('/')[0];
}

function render() {
  if (profile.error != null) return viewBadLink();
  const r = route();
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#/${NAV[r] ?? 'mehr'}`));
  const asOf = store.data?.prices?.asOf;
  document.getElementById('asof').textContent = asOf ? `Kurse vom ${new Date(asOf).toLocaleDateString('de-CH', { day: 'numeric', month: 'numeric' })}` : '';
  if (!store.configured() && r !== 'einstellungen') return viewWelcome();
  if (!store.data && r !== 'einstellungen') return viewError();
  (ROUTES[r] || viewStart)();
}

function viewBadLink() {
  main.innerHTML = `
    <section class="card">
      <h1>Link unvollständig</h1>
      <p>Der Link nennt kein gültiges Daten-Repository: <code>${esc(profile.error || '(leer)')}</code></p>
      <p>Richtig ist die Form <code>?daten=konto/repository</code>, zum Beispiel <code>?daten=meine-firma/market-data&amp;name=Firma</code>.</p>
    </section>`;
}

function viewWelcome() {
  main.innerHTML = `
    <section class="card">
      <h1>Willkommen bei MarketApp</h1>
      <p>${profile.linked ? `Dieser Link öffnet das Depot <strong>${esc(profile.label)}</strong> (Daten: <code>${esc(profile.owner)}/${esc(profile.repo)}</code>). Es ist in diesem Browser noch nicht verbunden.` : 'Die App ist noch nicht mit deinem privaten Daten-Repository verbunden.'} Gib einmal pro Gerät deinen Zugriffsschlüssel ein; er bleibt nur in diesem Browser gespeichert.</p>
      <p><a class="btn primary" href="#/einstellungen">Verbindung einrichten</a> <button class="btn" id="scan">QR-Code scannen</button></p>
      <p class="muted small">Ist die App auf dem Computer schon eingerichtet? Dort unter ⚙︎ «Auf das Handy übertragen» wählen und hier den QR-Code scannen.</p>
      <p class="muted">Wie du den Schlüssel erstellst, steht in der <a href="https://github.com/sunrisepoolstats/MarketApp/blob/main/docs/ANLEITUNG.md" target="_blank" rel="noopener">Anleitung</a>.</p>
    </section>`;
  document.getElementById('scan').onclick = () => scanTransfer(applyTransfer);
}

function viewError() {
  main.innerHTML = `
    <section class="card">
      <h1>Daten konnten nicht geladen werden</h1>
      <p class="neg">${esc(store.error || 'Unbekannter Fehler')}</p>
      <p><a class="btn" href="#/einstellungen">Einstellungen prüfen</a> <button class="btn" id="retry">Nochmals versuchen</button></p>
    </section>`;
  document.getElementById('retry').onclick = async () => {
    await loadData();
    render();
  };
}

// ---------- Hilfsfunktionen für Daten ----------

function signalsFor(symbol, depotId = null) {
  const items = store.data.signals?.items || [];
  if (depotId) return items.find((i) => i.symbol === symbol && (i.depotId ? i.depotId === depotId : true)) || null;
  return items.find((i) => i.symbol === symbol) || null;
}

const BANKS = ['Swissquote', 'Migros Bank'];
const VIEW_KEY = storageKey('marketapp.view');

function depots() {
  return store.data.depot.depots;
}

function depotName(id) {
  return depots().find((x) => x.id === id)?.name || '–';
}

function multiDepot() {
  return depots().length > 1;
}

/** Aktuelle Ansicht der Übersicht: alle, ein Depot, eine Bank oder ein Zweck. */
function getView() {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null');
    if (!v || v.by === 'all') return { by: 'all' };
    if (v.by === 'depot' && !depots().some((x) => x.id === v.value)) return { by: 'all' };
    if ((v.by === 'bank' || v.by === 'purpose') && !depots().some((x) => (x[v.by] || '') === v.value)) return { by: 'all' };
    return v;
  } catch {
    return { by: 'all' };
  }
}

function setView(v) {
  localStorage.setItem(VIEW_KEY, JSON.stringify(v));
}

function viewLabel(v) {
  if (v.by === 'depot') return `Depot ${depotName(v.value)}`;
  if (v.by === 'bank') return `Bank ${v.value || '(ohne Angabe)'}`;
  if (v.by === 'purpose') return `Zweck ${v.value || '(ohne Angabe)'}`;
  return 'Alle Depots';
}

function depotSelect(name, selected, { required = true } = {}) {
  return `<select name="${name}" ${required ? 'required' : ''}>${depots().map((x) => `<option value="${esc(x.id)}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}${x.bank ? ` · ${esc(x.bank)}` : ''}</option>`).join('')}</select>`;
}

function findPos(key) {
  return store.data.depot.positions.find((p) => posKey(p) === key) || null;
}

// ---------- Signale: Dringlichkeit, Liste, Zurückstellen ----------

/** Depots, die zur Ansicht gehören. */
function viewDepots_(view = getView()) {
  return depots().filter((x) => view.by === 'all' || (view.by === 'depot' ? x.id === view.value : (x[view.by] || '') === view.value));
}

/** Depotauswahl als Knöpfe. Bank und Zweck wählt man auf der Depot-Seite; sie erscheinen dann als eigener Knopf. */
function viewChips() {
  if (!multiDepot()) return '';
  const cur = getView();
  const chip = (v, label) => `<button type="button" class="${JSON.stringify(v) === JSON.stringify(cur) ? 'on' : ''}" aria-pressed="${JSON.stringify(v) === JSON.stringify(cur)}" data-setview="${esc(JSON.stringify(v))}">${esc(label)}</button>`;
  return `<div class="seg" role="group" aria-label="Ansicht">${chip({ by: 'all' }, 'Alle')}${depots().map((x) => chip({ by: 'depot', value: x.id }, x.name)).join('')}${cur.by === 'bank' || cur.by === 'purpose' ? chip(cur, viewLabel(cur)) : ''}</div>`;
}

/** Alle Signale der Ansicht einzeln, mit Dringlichkeit. Watchlist-Titel zählen zu ihrem Ziel-Depot. */
function signalRows(view = getView()) {
  const inView = new Set(viewDepots_(view).map((x) => x.id));
  const rows = [];
  for (const item of store.data.signals?.items || []) {
    const depotId = item.depotId || item.targetDepotId || null;
    if (view.by !== 'all' && !(depotId ? inView.has(depotId) : item.kind !== 'watch' && store.data.depot.positions.some((p) => p.symbol === item.symbol && inView.has(p.depotId)))) continue;
    for (const s of item.signals || []) rows.push({ item, s, depotId, level: signalLevel(s, store.data.rules.rules) });
  }
  const order = (r) => (r.s.state === 'queued' ? 0 : r.s.state === 'triggered' ? 1 : 2);
  return rows.sort((a, b) => order(a) - order(b) || (b.s.score ?? 0) - (a.s.score ?? 0));
}

const LEVEL_ORDER = ['urgent', 'plan', 'watch', 'later'];

function itemLevel(item) {
  const have = new Set((item?.signals || []).map((s) => signalLevel(s, store.data.rules.rules)));
  return LEVEL_ORDER.find((l) => have.has(l)) || null;
}

function statusChip(item) {
  if (item?.noPrice) return '<span class="chip warn">kein Kurs</span>';
  const l = itemLevel(item);
  return l ? `<span class="chip lv-${l}">${esc(LEVELS[l].label)}</span>` : '<span class="chip st-none">nichts tun</span>';
}

const shortName = (item) => (item.name && item.name.length <= 24 ? item.name : item.symbol);
const VERBS = { kauf: 'kaufen', nachkauf: 'nachkaufen', verkauf: 'verkaufen', pruefen: 'prüfen' };

/** Regeltext für die Anzeige: Kurse gerundet, Tranche separat. */
function signalText(s, { short = false } = {}) {
  let t = String(s.text || '').replace(/, Tranche [\d.]+ CHF/, '');
  if (short) t = t.replace(/, Kurs [\d.]+, Rendite-Marke [\d.]+/, '');
  return t.replace(/\d+\.\d{3,}/g, (x) => num(Number(x))).replace(/\d{4}-\d{2}-\d{2}/g, (x) => date(x));
}

/** Barbestand eines Depots und was nach der Reserve-Regel für Käufe frei ist. */
function freeCash(depotId) {
  const d = store.data;
  const x = depots().find((y) => y.id === depotId);
  if (x?.cashChf == null) return null;
  const rule = d.rules.rules.find((r) => r.enabled && r.type === 'cash_reserve' && (!r.scope?.depotIds?.length || r.scope.depotIds.includes(depotId)));
  if (!rule) return { cash: x.cashChf, reserve: null, free: Math.max(x.cashChf, 0) };
  const v = valuate(d.depot.positions.filter((p) => p.depotId === depotId), d.prices.quotes, d.prices.fx, d.depot.depots);
  const reserve = (Number(rule.params.pct) / 100) * (v.totalChf + Math.max(x.cashChf, 0));
  return { cash: x.cashChf, pct: rule.params.pct, reserve, free: Math.max(x.cashChf - reserve, 0) };
}

function trancheText(s, depotId) {
  const tr = /Tranche ([\d.]+) CHF/.exec(s.text || '');
  if (s.action !== 'kauf' && s.action !== 'nachkauf') return '';
  const c = freeCash(depotId);
  const parts = [];
  if (tr) parts.push(`Vorschlag: CHF ${chf(Number(tr[1]))}`);
  if (c) parts.push(`frei in ${depotName(depotId)}: CHF ${chf(c.free)}${c.reserve != null ? ' (nach Reserve)' : ''}`);
  return parts.join(', ');
}

/** Warum ein Signal nur zum Beobachten ist. */
function watchReason(s) {
  if (s.state === 'queued') return s.queued || 'Warteliste';
  if (s.blockedBy) return `Gesperrt: ${s.blockedBy}`;
  return '';
}

function laterText(s) {
  let t;
  if (s.snoozeMode === 'end') t = 'bis das Signal endet und neu entsteht';
  else if (s.snoozeMode === 'stronger') t = `bis der Kurs auf ${num(s.snoozeTarget)} fällt, spätestens bis ${date(s.snoozedUntil)}`;
  else t = `bis ${date(s.snoozedUntil)}`;
  return `${t}${s.snoozeNote ? ` · «${s.snoozeNote}»` : ''}`;
}

const canSnooze = (s) => s.state === 'triggered' || s.state === 'queued';
const snoozeButton = (s) => (canSnooze(s) ? `<button type="button" class="btn small" data-snooze="${esc(s.key)}">Zurückstellen</button>` : '');
const unsnoozeButton = (s) => (s.state === 'snoozed' ? `<button type="button" class="btn small" data-unsnooze="${esc(s.key)}">Wieder anzeigen</button>` : '');

/** Signale eines Titels im Detailfenster. */
function signalList(item) {
  const list = item?.signals || [];
  if (!list.length) return '<p class="muted">Keine Regel in der Nähe der Auslöseschwelle.</p>';
  return `<div class="siglist">${list
    .map((s) => {
      const l = signalLevel(s, store.data.rules.rules);
      return `<div class="sig lv-${l}"><strong>${esc(LEVELS[l].label)} · ${esc(ACTION_LABELS[s.action] || s.action)}</strong><br>${esc(signalText(s))}
        ${watchReason(s) ? `<br><span class="muted">${esc(watchReason(s))}</span>` : ''}
        ${s.strongerId ? '<br><span class="muted">Stärker geworden, seit du es zurückgestellt hast.</span>' : ''}
        ${s.cash ? `<br><span class="${/reicht nicht|kein freier/.test(s.cash) ? 'neg' : 'muted'}">${esc(s.cash)}</span>` : ''}
        ${s.state === 'snoozed' ? `<br><span class="muted">Zurückgestellt ${esc(laterText(s))}</span>` : ''}
        ${canSnooze(s) || s.state === 'snoozed' ? `<div class="btns">${snoozeButton(s)}${unsnoozeButton(s)}</div>` : ''}</div>`;
    })
    .join('')}</div>`;
}

function findSignal(key) {
  for (const item of store.data.signals?.items || []) for (const s of item.signals || []) if (s.key === key) return { item, s };
  return null;
}

/** Frisch zurückgestellte oder wieder angezeigte Signale ohne neuen Prüflauf berücksichtigen. */
function refreshSnoozes() {
  const d = store.data;
  if (!d?.signals?.items) return;
  for (const it of d.signals.items)
    for (const s of it.signals || [])
      if (s.state === 'snoozed') {
        s.state = s.queued ? 'queued' : 'triggered';
        for (const k of ['snoozeId', 'snoozeMode', 'snoozedUntil', 'snoozeTarget', 'snoozeNote']) delete s[k];
      }
  applySnoozes(d.signals.items, d.journal, todayIso(), { quotes: d.prices?.quotes, snoozes: d.state?.snoozes });
}

const addDays = (n) => {
  const d = new Date(`${todayIso()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const STRONGER_MAX_DAYS = 60;
const URGENT_MAX_DAYS = 7;

/** Ab welchem Kurs die Kaufregel nicht mehr gilt (nur Zukauf im Aufwärtstrend), sonst null. */
function ruleFloor(s, q) {
  const rule = store.data.rules.rules.find((r) => r.id === s.ruleId);
  if (rule?.type !== 'trend_pullback' || !q) return null;
  return Math.max(q.sma200 || 0, q.high52w ? q.high52w * (1 - Number(rule.params.maxPct) / 100) : 0) || null;
}

function openSnooze(key, parentDialog) {
  const hit = findSignal(key);
  if (!hit) return;
  const { item, s } = hit;
  const rules = store.data.rules.rules;
  const urgent = signalLevel(s, rules) === 'urgent';
  const q = store.data.prices.quotes?.[item.symbol];
  const upward = s.ruleType === 'ma_cross' || (s.ruleType === 'price_level' && rules.find((r) => r.id === s.ruleId)?.params?.direction === 'above');
  const stronger = (s.action === 'kauf' || s.action === 'nachkauf') && q?.close > 0 && !upward;
  const opt = (mode, on, title, body) => `<label class="opt"><input type="radio" name="mode" value="${mode}" ${on ? 'checked' : ''}><span><strong>${title}</strong>${body}</span></label>`;
  const dlg = modal(`
    <h2>${esc(shortName(item))} zurückstellen</h2>
    <p class="muted">${esc(ACTION_LABELS[s.action] || s.action)}: ${esc(signalText(s, { short: true }))}${q?.close ? ` · Kurs ${num(q.close)} ${esc(q.currency || '')}` : ''}</p>
    <form class="form">
      ${stronger ? opt('stronger', true, 'Wieder melden, wenn es stärker wird', `<span class="sub">Der Kurs fällt nochmals um <select name="drop" aria-label="Rückgang in Prozent">${[3, 5, 10, 15].map((x) => `<option value="${x}" ${x === 5 ? 'selected' : ''}>${x} %</option>`).join('')}</select> auf rund <b id="starget"></b>, und deine Kaufregel gilt dann noch.</span><span class="sub neg" id="sfloor" hidden></span><span class="sub">Spätestens nach ${STRONGER_MAX_DAYS} Tagen erscheint es wieder.</span>`) : ''}
      ${opt('date', !stronger, 'Wieder melden am', `<span class="sub"><input name="until" type="date" min="${addDays(1)}" ${urgent ? `max="${addDays(URGENT_MAX_DAYS)}"` : ''} value="${addDays(urgent ? URGENT_MAX_DAYS : 30)}"></span>${urgent ? `<span class="sub">Dringende Signale ruhen höchstens ${URGENT_MAX_DAYS} Tage.</span>` : ''}`)}
      ${urgent ? '' : opt('end', false, 'Nicht umsetzen', '<span class="sub">Still, bis das Signal endet und später neu entsteht.</span>')}
      <label>Notiz<input name="note" placeholder="freiwillig, z.B. Zahlen im Februar abwarten"></label>
      <p class="muted small">Hast du schon gehandelt? Dann erfasse besser den Trade.</p>
      <p class="row-between"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  const target = () => Math.round(q.close * (1 - Number(form.elements.drop.value) / 100) * 10000) / 10000;
  if (stronger) {
    const show = () => {
      dlg.querySelector('#starget').textContent = `${num(target())} ${q.currency || ''}`;
      const floor = ruleFloor(s, q);
      const w = dlg.querySelector('#sfloor');
      w.hidden = !(floor && target() < floor);
      if (!w.hidden) w.textContent = `Achtung: Unter ${num(floor)} gilt diese Regel nicht mehr, dann käme keine Meldung. Wähle einen kleineren Rückgang oder ein Datum.`;
    };
    form.elements.drop.onchange = () => {
      form.elements.mode.value = 'stronger';
      show();
    };
    show();
  }
  form.elements.until.onchange = () => (form.elements.mode.value = 'date');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    if (f.mode === 'date' && !(f.until > todayIso())) return toast('Bitte ein Datum ab morgen wählen.', 'err');
    if (f.mode === 'date' && urgent && f.until > addDays(URGENT_MAX_DAYS)) return toast(`Dringende Signale ruhen höchstens ${URGENT_MAX_DAYS} Tage.`, 'err');
    const entry = { mode: f.mode, until: f.mode === 'date' ? f.until : f.mode === 'stronger' ? addDays(STRONGER_MAX_DAYS) : null, note: f.note || '' };
    if (f.mode === 'stronger') Object.assign(entry, { price: q.close, dropPct: Number(f.drop), target: target() });
    saveSnooze(item, s, entry, form.querySelector('.primary')).then(() => {
      dlg.close();
      parentDialog?.close?.();
      toast('Zurückgestellt');
      render();
    }, () => {});
  };
}

function saveSnooze(item, s, entry, button) {
  return busy(button, () =>
    store.mutate((data) => {
      data.journal.entries.push({ id: newId('j'), kind: 'signal_snooze', date: todayIso(), at: new Date().toISOString(), key: s.key, ruleId: s.ruleId, action: s.action, text: s.text, symbol: item.symbol, depotId: item.depotId || null, ...entry });
    }, `Signal ${entry.mode === 'cancel' ? 'wieder angezeigt' : 'zurückgestellt'}: ${item.symbol}`),
  ).then(refreshSnoozes);
}

/** Text eines Journal-Eintrags «signal_snooze» (ältere Einträge haben reason statt mode). */
function snoozeSummary(e) {
  if (e.mode === 'cancel') return 'wieder angezeigt';
  if (e.mode === 'end') return 'nicht umgesetzt, still bis das Signal neu entsteht';
  if (e.mode === 'stronger') return `zurückgestellt, bis der Kurs auf ${num(e.target)} fällt (−${e.dropPct} %), spätestens bis ${date(e.until)}`;
  return `zurückgestellt bis ${date(e.until)}${e.reason ? `: ${SNOOZE_REASONS[e.reason] || e.reason}` : ''}`;
}
const SNOOZE_REASONS = { skip: 'Bewusst nicht umgesetzt', money: 'Kein Geld frei', later: 'Später nochmals ansehen', done: 'Schon erledigt' };

function openItem(row) {
  if (row.item.kind === 'watch') openWatch(row.item.symbol);
  else openPosition(`${row.item.depotId || store.data.depot.positions.find((p) => p.symbol === row.item.symbol)?.depotId}/${row.item.symbol}`);
}

function viewSignals() {
  const d = store.data;
  const rows = signalRows();
  const by = (l) => rows.filter((r) => r.level === l);
  const depotChip = (r) => (multiDepot() && r.depotId ? `<span class="chip">${esc(depotName(r.depotId))}</span>` : '') + (r.item.kind === 'watch' ? '<span class="chip">Watchlist</span>' : '');
  const head = (l) => `<h2 class="lvhead"><span class="dot lv-${l}"></span>${LEVELS[l].label} <small>${LEVELS[l].hint}</small></h2>`;
  const card = (r) => {
    const { s, item } = r;
    const main_ = s.action === 'pruefen'
      ? s.ruleType === 'thesis_review' ? `<button class="btn small primary" data-tdone="${esc(`${item.depotId}/${item.symbol}`)}">Thesen-Check abschliessen</button>` : ''
      : `<button class="btn small primary" data-trade="${esc(item.symbol)}" data-depot="${esc(r.depotId || '')}">Trade erfassen</button>`;
    return `<article class="sigcard lv-${r.level}">
      <header><button type="button" class="linklike" data-open="${rows.indexOf(r)}"><strong>${esc(shortName(item))} ${VERBS[s.action] || ''}</strong></button> ${depotChip(r)}</header>
      <p>${esc(signalText(s))}</p>
      ${trancheText(s, r.depotId) ? `<p class="muted small">${esc(trancheText(s, r.depotId))}</p>` : ''}
      ${s.strongerId ? '<p class="small"><strong>Stärker geworden</strong>, seit du es zurückgestellt hast.</p>' : ''}
      <div class="btns">${main_}${snoozeButton(s)}</div></article>`;
  };
  const line = (r) => `<button type="button" class="sigline" data-open="${rows.indexOf(r)}"><strong>${esc(shortName(r.item))}</strong> ${depotChip(r)}<br><small class="muted">${esc(signalText(r.s, { short: true }))}${watchReason(r.s) ? ` · ${esc(watchReason(r.s))}` : ''}</small></button>`;
  const later = (r) => `<div class="sigline later"><div><strong>${esc(shortName(r.item))}</strong> ${depotChip(r)}<br><small class="muted">${esc(ACTION_LABELS[r.s.action] || '')} zurückgestellt ${esc(laterText(r.s))}</small></div>${unsnoozeButton(r.s)}</div>`;
  const notes = d.signals?.depotNotes || [];
  main.innerHTML = `
    ${viewChips()}
    ${!d.signals ? '<p class="note">Der tägliche Prüflauf hat noch nicht stattgefunden. Signale erscheinen nach dem ersten Lauf.</p>' : ''}
    ${rulesChangedSinceRun() ? '<p class="note">Du hast Regeln geändert. Die Änderungen gelten ab dem nächsten Prüflauf.</p>' : ''}
    ${['urgent', 'plan'].map((l) => `${head(l)}${by(l).length ? `<div class="sigcards">${by(l).map(card).join('')}</div>` : '<p class="muted none">Nichts offen.</p>'}`).join('')}
    ${head('watch')}${by('watch').length ? by('watch').map(line).join('') : '<p class="muted none">Kein Titel in der Nähe einer Regel.</p>'}
    ${by('later').length ? head('later') + by('later').map(later).join('') : ''}
    ${notes.length ? `<details class="more"><summary>Hinweise zu Budgets und Sperren (${notes.length})</summary><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}
    ${d.signals ? `<p class="muted small">Stand: Prüflauf vom ${dateTime(d.signals.runAt)}. Zurückstellen wirkt sofort, die Warteliste rückt mit dem nächsten Prüflauf nach.</p>` : ''}`;
  bindCommon();
  main.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openItem(rows[Number(b.dataset.open)])));
  main.querySelectorAll('[data-tdone]').forEach((b) => (b.onclick = () => openThesisDone(b.dataset.tdone)));
}

/** Knöpfe, die auf mehreren Seiten vorkommen. */
function bindCommon() {
  const v = getView();
  const defaultDepot = v.by === 'depot' ? v.value : null;
  main.querySelectorAll('[data-setview]').forEach((b) => (b.onclick = () => {
    setView(JSON.parse(b.dataset.setview));
    render();
  }));
  main.querySelectorAll('[data-trade]').forEach((b) => (b.onclick = () => openTradeForm(b.dataset.trade || null, b.dataset.depot || defaultDepot)));
  main.querySelectorAll('[data-pos]').forEach((el) => (el.onclick = () => openPosition(el.dataset.pos)));
  main.querySelectorAll('[data-adddiv]').forEach((b) => (b.onclick = () => openDividendForm(defaultDepot)));
}

function rulesChangedSinceRun() {
  const r = store.data.rules?.updatedAt;
  const run = store.data.signals?.runAt;
  return r && (!run || r > run);
}

function symbolsAll() {
  const d = store.data;
  const s = new Map();
  for (const p of d.depot.positions) s.set(p.symbol, { symbol: p.symbol, name: p.name, held: true });
  for (const w of d.watchlist.items || []) if (!s.has(w.symbol)) s.set(w.symbol, { symbol: w.symbol, name: w.name, held: false });
  return [...s.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

// ---------- Startseite ----------

/** Käufe und Kaufbudget eines Depots im laufenden Monat (budget null = keine Regel). */
function buyBudget(depotId) {
  const rule = store.data.rules.rules.find((r) => r.enabled && r.type === 'buy_budget' && (!r.scope?.depotIds?.length || r.scope.depotIds.includes(depotId)));
  return { bought: buysInMonth(store.data.journal, todayIso(), depotId), budget: rule ? Number(rule.params.count) : null };
}

/** Positionen mit Thesen-Check-Regel: nächster Termin, fehlende These. */
function thesisRows(view = getView()) {
  const today = todayIso();
  const rows = [];
  for (const p of filterPositions(store.data.depot, view)) {
    const rule = store.data.rules.rules.find((r) => r.enabled && r.type === 'thesis_review' && appliesTo(r, p.symbol, p.depotId));
    if (!rule) continue;
    const last = p.thesisCheckedAt || p.startDate || null;
    const missing = !String(p.thesis || '').trim();
    const due = last ? addMonths(last, Number(rule.params.months)) : null;
    rows.push({ p, missing, due, overdue: !missing && !!due && due <= today });
  }
  return rows.sort((a, b) => b.missing - a.missing || (a.due || '9').localeCompare(b.due || '9'));
}

function rankNow() {
  const d = store.data;
  return rank({ depot: d.depot, watchlist: d.watchlist, rules: d.rules, prices: d.prices, signals: d.signals, journal: d.journal, research: d.research, state: d.state, today: todayIso(), weights: weightsOf(d.rules) });
}

const monthName = () => new Date(`${todayIso()}T12:00:00`).toLocaleDateString('de-CH', { month: 'long' });
const dayMonth = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-CH', { day: 'numeric', month: 'long' });

function viewStart() {
  const d = store.data;
  const view = getView();
  const inView = viewDepots_(view);
  const ids = new Set(inView.map((x) => x.id));
  const v = valuate(filterPositions(d.depot, view), d.prices.quotes, d.prices.fx, d.depot.depots);
  const rows = signalRows(view);
  const count = (l) => rows.filter((r) => r.level === l).length;
  const todo = [...rows.filter((r) => r.level === 'urgent'), ...rows.filter((r) => r.level === 'plan')];
  const later = rows.filter((r) => r.level === 'later');
  const cnt = (l) => `<span class="${count(l) ? `lv-${l}` : 'zero'}"><b>${count(l)}</b>${LEVELS[l].label}</span>`;
  const tile = (href, title, body, wide = false) => `<a class="tile ${wide ? 'wide' : ''}" href="#/${href}"><span class="tt">${title}</span>${body}</a>`;

  const perDepot = inView.length > 1
    ? inView.map((x) => {
        const g = valuate(d.depot.positions.filter((p) => p.depotId === x.id), d.prices.quotes, d.prices.fx, d.depot.depots);
        return g.rows.length ? `${esc(x.name)} ${pct(g.costTotalChf ? (g.pnlChf / g.costTotalChf) * 100 : null)}` : '';
      }).filter(Boolean)
    : (() => {
        const top = [...v.rows].sort((a, b) => (b.valueChf ?? 0) - (a.valueChf ?? 0))[0];
        return [`${v.rows.length} Titel`, top ? `Grösster: ${esc(top.symbol)} ${pct(top.weightPct, false)}` : ''].filter(Boolean);
      })();

  const buy = rankNow().buy.filter((x) => ids.has(x.depotId));
  const wl = (d.watchlist.items || []).filter((w) => view.by === 'all' || ids.has(w.depotId)).length;

  const cashDepots = inView.filter((x) => x.cashChf != null);
  const cash = cashDepots.reduce((a, x) => a + x.cashChf, 0);
  const shownCash = cashDepots.filter((x) => x.cashChf || cashDepots.length === 1);
  const budgets = shownCash.map((x) => ({ x, ...buyBudget(x.id) })).filter((b) => b.budget != null);

  const th = thesisRows(view);
  const missing = th.filter((t) => t.missing).length;
  const overdue = th.filter((t) => t.overdue).length;
  const next = th.find((t) => !t.missing && !t.overdue && t.due);
  const nextCount = next ? th.filter((t) => t.due === next.due && !t.missing).length : 0;

  main.innerHTML = `
    ${viewChips()}
    ${!d.signals ? '<p class="note">Der tägliche Prüflauf hat noch nicht stattgefunden. Kurse und Signale erscheinen nach dem ersten Lauf (siehe Anleitung, Schritt 4).</p>' : ''}
    ${d.rules.rules.filter((r) => r.enabled).length === 0 ? '<p class="note">Noch keine aktiven Regeln. Lege deine Strategie unter <a href="#/regeln">Regeln</a> fest.</p>' : ''}
    <div class="tiles">
      ${tile('signale', 'Signale', `
        <span class="cnt">${cnt('urgent')}${cnt('plan')}${cnt('watch')}</span>
        ${todo.slice(0, 3).map((r) => `<span class="todo"><span class="dot lv-${r.level}"></span><span><strong>${esc(shortName(r.item))} ${VERBS[r.s.action] || ''}</strong> ${multiDepot() && r.depotId ? `<span class="chip">${esc(depotName(r.depotId))}</span>` : ''}<br><small class="muted">${esc(signalText(r.s, { short: true }))}</small></span></span>`).join('')}
        ${todo.length > 3 ? `<small class="muted">und ${todo.length - 3} weitere</small>` : ''}
        ${!todo.length && d.signals ? '<span class="todo"><span>Heute ist nichts zu tun.</span></span>' : ''}
        ${later.length ? `<small class="muted">${later.length} zurückgestellt: ${esc(later.slice(0, 3).map((r) => r.item.symbol).join(', '))}${later.length > 3 ? ' …' : ''}</small>` : ''}`, true)}
      ${tile('depots', 'Depots', `<span class="big">${chf(v.totalChf)}</span><small class="${cls(v.pnlChf)}"><b>${pct(v.costTotalChf ? (v.pnlChf / v.costTotalChf) * 100 : null)}</b> seit Start</small><small class="muted lines">${perDepot.join('<br>')}</small>`)}
      ${tile('rangliste', 'Kaufideen', buy.length ? `<span class="big">${esc(buy[0].symbol)}</span><small class="muted">Platz 1 der Rangliste</small><small class="muted lines">${buy.slice(1, 3).map((x, i) => `${i + 2}. ${esc(shortName(x))}`).join('<br>')}<br>${wl} Titel auf der Watchlist</small>` : `<span class="big">–</span><small class="muted">keine Kaufkandidaten</small><small class="muted lines">${wl} Titel auf der Watchlist</small>`)}
      ${tile('geld', 'Freies Geld', cashDepots.length ? `<span class="big ${cash < 0 ? 'neg' : ''}">${chf(cash)}</span>${shownCash.length > 1 ? `<small class="muted">${shownCash.map((x) => `${esc(x.name)} ${chf(x.cashChf)}`).join(' · ')}</small>` : '<small class="muted">CHF</small>'}${budgets.length ? `<small class="muted lines">Käufe im ${monthName()}:<br>${budgets.map((b) => `${esc(b.x.name)} ${b.bought} von ${b.budget}`).join(', ')}</small>` : ''}` : '<span class="big">–</span><small class="muted">nicht erfasst</small>')}
      ${tile('thesen', 'Thesen und Termine', !th.length ? '<span class="big">–</span><small class="muted">keine Titel mit Thesen-Check</small>'
        : overdue ? `<span class="big">${overdue} fällig</span><small class="muted">Thesen-Check jetzt machen</small>`
        : missing ? `<span class="big">${missing} offen</span><small class="muted">Titel ohne These</small>`
        : `<span class="big">${next ? dayMonth(next.due) : '–'}</span><small class="muted">nächster Thesen-Check</small><small class="muted lines">${nextCount} ${nextCount === 1 ? 'Titel' : 'Titel'}<br>nichts überfällig</small>`)}
    </div>`;
  bindCommon();
}

// ---------- Freies Geld ----------

function viewMoney() {
  const d = store.data;
  const list = viewDepots_();
  const divs = dividendStats(d.journal, { depotIds: list.map((x) => x.id), today: todayIso() });
  const limitRule = d.rules.rules.find((r) => r.enabled && r.type === 'max_trades_month');
  main.innerHTML = `
    ${viewChips()}
    ${list.map((x) => {
      const b = buyBudget(x.id);
      const c = freeCash(x.id);
      return `<section class="card">
        <div class="row-between"><h2>${esc(x.name)}</h2><button class="btn small" data-edit="${esc(x.id)}">Bearbeiten</button></div>
        <dl class="facts">
          <dt>Barbestand</dt><dd class="${x.cashChf < 0 ? 'neg' : ''}">${x.cashChf != null ? `CHF ${chf(x.cashChf)}` : 'nicht erfasst'}</dd>
          ${c?.reserve != null ? `<dt>Reserve, mindestens ${esc(c.pct)} %</dt><dd>CHF ${chf(c.reserve)}</dd><dt>frei für Käufe</dt><dd><strong>CHF ${chf(c.free)}</strong></dd>` : ''}
          <dt>Käufe im ${monthName()}</dt><dd>${b.bought}${b.budget != null ? ` von ${b.budget}` : ''}</dd>
          <dt>Dividenden zum Reinvestieren</dt><dd>CHF ${chf(x.dividendPoolChf || 0)}</dd>
        </dl>
      </section>`;
    }).join('')}
    <section class="card">
      <div class="row-between"><h2>Dividenden ${todayIso().slice(0, 4)}</h2><button class="btn small" data-adddiv>Dividende erfassen</button></div>
      <p>CHF ${chf(divs.yearChf)} <span class="muted">netto, nach Quellensteuer</span></p>
      <p class="muted small">Trades im ${monthName()} über alle Depots: ${tradesInMonth(d.journal, todayIso())}${limitRule ? ` von höchstens ${esc(limitRule.params.count)}` : ''}.</p>
    </section>`;
  bindCommon();
  main.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openDepot(b.dataset.edit)));
}

// ---------- Thesen und Termine ----------

function viewTheses() {
  const th = thesisRows();
  const dates = signalRows().filter((r) => r.level === 'later' && r.s.snoozedUntil).sort((a, b) => a.s.snoozedUntil.localeCompare(b.s.snoozedUntil));
  main.innerHTML = `
    ${viewChips()}
    <section class="card">
      <h2>Thesen-Check</h2>
      ${th.length ? th.map(({ p, missing, due, overdue }) => `<div class="thesis">
          <div class="row-between"><strong>${esc(shortName(p))}</strong><span class="chip ${overdue || missing ? 'lv-plan' : ''}">${missing ? 'These fehlt' : overdue ? `fällig seit ${date(due)}` : due ? `am ${date(due)}` : 'kein Datum'}</span></div>
          ${p.thesis ? `<details><summary>These ansehen</summary><p class="pre">${esc(p.thesis)}</p></details>` : ''}
          <div class="btns"><button class="btn small" data-thesis="${esc(posKey(p))}">These bearbeiten</button>${missing ? '' : `<button class="btn small" data-tdone="${esc(posKey(p))}">Check abschliessen</button>`}</div>
        </div>`).join('') : '<p class="muted">In dieser Ansicht gibt es keine Titel mit Thesen-Check.</p>'}
    </section>
    ${dates.length ? `<section class="card"><h2>Zurückgestellte Signale</h2>${dates.map((r) => `<p><strong>${esc(shortName(r.item))}</strong> <span class="muted">${esc(laterText(r.s))}</span></p>`).join('')}</section>` : ''}`;
  bindCommon();
  main.querySelectorAll('[data-thesis]').forEach((b) => (b.onclick = () => openThesis(b.dataset.thesis)));
  main.querySelectorAll('[data-tdone]').forEach((b) => (b.onclick = () => openThesisDone(b.dataset.tdone)));
}

// ---------- Mehr ----------

function viewMore() {
  const link = (href, title, text) => `<a class="moreitem" href="#/${href}"><strong>${title}</strong><small class="muted">${text}</small></a>`;
  main.innerHTML = `<section class="card morelist">
    ${link('regeln', 'Regeln', 'Deine Strategie festlegen und ändern')}
    ${link('journal', 'Journal', 'Trades, Dividenden, Änderungen')}
    ${link('auswertung', 'Auswertung', 'Regeltreue und realisierte Gewinne')}
    ${link('geld', 'Freies Geld', 'Barbestand, Reserve, Dividenden')}
    ${link('thesen', 'Thesen und Termine', 'Thesen-Check und Wiedervorlagen')}
    ${link('chat', 'Chat', 'Analyse und Regel-Assistent')}
    ${link('einstellungen', 'Einstellungen', 'Verbindung, Push-Meldungen, Handy')}
  </section>`;
}

/** Umschalter auf den Seiten unter «Ideen». */
function ideaTabs(active) {
  return `<div class="seg tabs">${[['rangliste', 'Rangliste'], ['watchlist', 'Watchlist']].map(([k, l]) => `<a class="${k === active ? 'on' : ''}" href="#/${k}">${l}</a>`).join('')}</div>`;
}

// ---------- Positionen (oben auf der Depot-Seite) ----------

function positionsSection() {
  const d = store.data;
  const view = getView();
  const multi = multiDepot();
  const inView = viewDepots_(view);
  const v = valuate(filterPositions(d.depot, view), d.prices.quotes, d.prices.fx, d.depot.depots);
  const rows = [...v.rows].sort((a, b) => (b.valueChf ?? 0) - (a.valueChf ?? 0));
  const defaultDepot = view.by === 'depot' ? view.value : null;
  const cash = inView.reduce((a, x) => a + (x.cashChf || 0), 0);
  const dot = (r) => {
    const l = itemLevel(signalsFor(r.symbol, r.depotId));
    return l && l !== 'later' ? ` <span class="dot lv-${l}" title="${esc(LEVELS[l].label)}"></span>` : '';
  };
  return `
    <section class="kpis">
      <div class="kpi"><span>Wertschriften</span><strong>CHF ${chf(v.totalChf)}</strong><small class="muted">mit Barbestand CHF ${chf(v.totalChf + cash)}</small></div>
      <div class="kpi"><span title="gegenüber Startkurs bzw. Einstand, je nach Depot">Gewinn/Verlust seit Start</span><strong class="${cls(v.pnlChf)}">CHF ${chf(v.pnlChf)}</strong><small class="${cls(v.pnlChf)}">${pct(v.costTotalChf ? (v.pnlChf / v.costTotalChf) * 100 : null)}</small></div>
    </section>
    <section class="card">
      <div class="row-between"><h2>${multi ? esc(viewLabel(view)) : 'Depot'}</h2><div class="btns"><button class="btn small primary" data-trade="" data-depot="${esc(defaultDepot || '')}">Trade erfassen</button><button class="btn small" id="addpos">Position erfassen</button><button class="btn small" data-adddiv>Dividende erfassen</button></div></div>
      <div class="poslist">${rows
        .map(
          (r) => `<button type="button" class="posrow" data-pos="${esc(posKey(r))}">
            <span><strong>${esc(shortName(r))}</strong>${dot(r)}${r.incomplete.length ? ' <span class="chip warn">unvollständig</span>' : ''}<br><small class="muted">${inView.length > 1 ? `${esc(depotName(r.depotId))} · ` : ''}${pct(r.weightPct, false)} Anteil</small></span>
            <span class="r">${chf(r.valueChf)}<br><small class="${cls(r.pnlPct)}">${pct(r.pnlPct)}</small></span>
          </button>`,
        )
        .join('')}</div>
      <div class="tablewrap wideonly"><table class="grid">
        <thead><tr><th>Titel</th>${multi ? '<th>Depot</th>' : ''}<th class="r">Anzahl</th><th class="r">Kurs</th><th class="r" title="Startkurs (Neustart) oder Einstand, je nach Depot-Einstellung">Basis</th><th class="r">Wert CHF</th><th class="r">G/V %</th><th class="r">G/V CHF</th><th class="r">Gewicht</th><th>Status</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr data-pos="${esc(posKey(r))}" class="click">
              <td><strong>${esc(r.symbol)}</strong>${r.incomplete.length ? ` <span class="chip warn" title="Fehlt: ${esc(r.incomplete.join(', '))}">unvollständig</span>` : ''}<br><small class="muted">${esc(r.name || '')}</small></td>
              ${multi ? `<td><small>${esc(depotName(r.depotId))}</small></td>` : ''}
              <td class="r">${num(r.shares, r.shares % 1 ? 4 : 0)}</td>
              <td class="r">${num(r.price)} <small class="muted">${esc(r.currency)}</small></td>
              <td class="r">${r.basisPrice != null ? `${num(r.basisPrice)}<br><small class="muted">${r.basisKind === 'cost' ? 'Einstand' : `Start ${r.basisSince ? date(r.basisSince) : ''}`}</small>` : '<small class="muted">folgt</small>'}</td>
              <td class="r">${chf(r.valueChf)}</td>
              <td class="r ${cls(r.pnlPct)}">${pct(r.pnlPct)}</td>
              <td class="r ${cls(r.pnlChf)}">${chf(r.pnlChf)}</td>
              <td class="r">${pct(r.weightPct, false)}</td>
              <td>${statusChip(signalsFor(r.symbol, r.depotId))}</td>
            </tr>`,
          )
          .join('')}</tbody>
      </table></div>
      ${multi ? '<p class="muted small">Gewicht: Anteil an dieser Ansicht. Regeln wie «Maximales Gewicht» rechnen mit dem Anteil am eigenen Depot.</p>' : ''}
      <p class="muted small">Kurse: Tagesschluss ${d.prices.asOf ? `vom Prüflauf ${dateTime(d.prices.asOf)}` : '(noch keine)'}. G/V gegenüber der Basis: Startkurs am Stichtag (Neustart) oder Einstand, je nach Einstellung des Depots; CHF inklusive Währungseffekt. ${v.missing.length ? `Ohne Kurs: ${esc(v.missing.join(', '))}.` : ''}</p>
      ${v.incomplete.length ? `<p class="note warn small">Unvollständig erfasst: ${esc(v.incomplete.join(', '))}. Ohne Anzahl fehlt der Wert dieser Positionen in Summen und Regeln. Zum Ergänzen die Zeile antippen und «Korrigieren» wählen.</p>` : ''}
      ${(d.prices.problems || []).length ? `<details><summary>Hinweise vom Prüflauf (${d.prices.problems.length})</summary><ul>${d.prices.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>` : ''}
    </section>`;
}

function openPosition(key) {
  const d = store.data;
  const v = valuate(d.depot.positions, d.prices.quotes, d.prices.fx, d.depot.depots);
  const r = v.rows.find((x) => posKey(x) === key);
  if (!r) return;
  const symbol = r.symbol;
  const q = d.prices.quotes?.[symbol];
  const hi = d.state?.highSinceBuy?.[key] ?? d.state?.highSinceBuy?.[symbol];
  const own = valuate(d.depot.positions.filter((p) => p.depotId === r.depotId), d.prices.quotes, d.prices.fx, d.depot.depots).rows.find((x) => x.symbol === symbol);
  const dp = d.depot.depots.find((x) => x.id === r.depotId);
  const posDiv = dividendStats(d.journal, { depotId: r.depotId, symbol, today: todayIso() });
  const dlg = modal(`
    <h2>${esc(r.symbol)} <small class="muted">${esc(r.name || '')}</small></h2>
    ${statusChip(signalsFor(symbol, r.depotId))}
    ${signalList(signalsFor(symbol, r.depotId))}
    ${r.incomplete.length ? `<p class="note warn">Unvollständig: es fehlt ${esc(r.incomplete.join(', '))}. Über «Korrigieren» ergänzen.</p>` : ''}
    <dl class="facts">
      <dt>Anzahl</dt><dd>${num(r.shares, r.shares % 1 ? 4 : 0)}</dd>
      <dt>Kurs</dt><dd>${num(r.price)} ${esc(r.currency)} ${q?.date ? `<small class="muted">(${date(q.date)}${q.stale ? ', veraltet' : ''})</small>` : ''}</dd>
      <dt>Startkurs</dt><dd>${r.startPrice != null ? `${num(r.startPrice)} ${esc(r.currency)} <small class="muted">(Stichtag ${r.startDate ? date(r.startDate) : '–'})</small> · total CHF ${chf(r.startChf, 2)}` : '<span class="muted">folgt mit dem nächsten Kurs</span>'}</dd>
      <dt>Einstand</dt><dd>${r.costPrice > 0 ? `${num(r.costPrice)} ${esc(r.currency)} · total CHF ${chf(r.costChf, 2)}` : r.costPrice === 0 ? '0 (Abspaltung)' : '<span class="muted">unbekannt</span>'}</dd>
      <dt>Basis für G/V und Regeln</dt><dd>${r.basisKind ? BASIS_LABEL[r.basisKind] : '–'}${depotBasis(r.depotId) === 'cost' && r.basisKind === 'start' ? ' <small class="muted">(Einstand unbekannt, darum Startkurs)</small>' : ''}</dd>
      <dt>Wert</dt><dd>CHF ${chf(r.valueChf, 2)} (${pct(own?.weightPct, false)} des Depots${multiDepot() ? `, ${pct(r.weightPct, false)} von allen` : ''})</dd>
      <dt>G/V</dt><dd class="${cls(r.pnlChf)}">${pct(r.pnlPct)} in ${esc(r.currency)} · CHF ${chf(r.pnlChf, 2)} (${pct(r.pnlPctChf)})</dd>
      <dt>50-/200-Tage-Linie</dt><dd>${num(q?.sma50)} / ${num(q?.sma200)}</dd>
      <dt>52-Wochen-Hoch</dt><dd>${num(q?.high52w)}</dd>
      ${q?.divYield != null ? `<dt>Dividendenrendite</dt><dd>${pct(q.divYield * 100, false)} <small class="muted">(Jahresdividende ${num(q.divAnnual)}${q.divSpecialExcluded ? ' ohne Sonderdividende' : ''}${q.divYieldAvg5y ? `, Ø 5 Jahre ${pct(q.divYieldAvg5y * 100, false)}` : ''})</small></dd>` : ''}
      <dt>Höchstkurs seit Kauf/Stichtag</dt><dd>${hi ? `${num(hi.high)} <small class="muted">(ab ${date(hi.since)})</small>` : '–'}</dd>
      <dt>Kursquelle</dt><dd><code>${esc(r.yahoo)}</code></dd>
      <dt>Depot</dt><dd>${esc(dp?.name || '–')}${dp?.bank ? ` · ${esc(dp.bank)}` : ''}${dp?.purpose ? ` · ${esc(dp.purpose)}` : ''}</dd>
      <dt>Gekauft ab</dt><dd>${r.openedAt ? date(r.openedAt) : '–'}</dd>
      ${posDiv.count ? `<dt>Dividenden</dt><dd>CHF ${chf(posDiv.yearChf, 2)} in ${todayIso().slice(0, 4)} · total CHF ${chf(posDiv.totalChf, 2)} <small class="muted">(${posDiv.count} Gutschriften)</small></dd>` : ''}
      ${r.note ? `<dt>Notiz</dt><dd>${esc(r.note)}</dd>` : ''}
      ${r.thesis ? `<dt>These</dt><dd>${esc(r.thesis)}${r.thesisCheckedAt ? `<br><small class="muted">letzter Thesen-Check ${date(r.thesisCheckedAt)}</small>` : ''}</dd>` : ''}
    </dl>
    <p><button class="btn primary" data-act="trade">Trade erfassen</button> <button class="btn" data-act="div">Dividende erfassen</button> <button class="btn" data-act="fix">Korrigieren</button></p>
    <p><button class="btn" data-act="thesis">These</button> <button class="btn" data-act="tcheck">Thesen-Check mit Claude</button> <button class="btn" data-act="tdone">Thesen-Check abschliessen</button></p>`);
  dlg.querySelector('[data-act=thesis]').onclick = () => {
    dlg.close();
    openThesis(key);
  };
  dlg.querySelector('[data-act=tcheck]').onclick = () => {
    dlg.close();
    if (!loadClaudeSettings().apiKey) return toast('Für den Thesen-Check braucht es den Chat mit Claude (Einstellungen).', 'err');
    startPositionChat(r, thesisCheckPrompt(r));
  };
  dlg.querySelector('[data-act=tdone]').onclick = () => {
    dlg.close();
    openThesisDone(key);
  };
  dlg.querySelector('[data-act=trade]').onclick = () => {
    dlg.close();
    openTradeForm(symbol, r.depotId);
  };
  dlg.querySelector('[data-act=div]').onclick = () => {
    dlg.close();
    openDividendForm(r.depotId, symbol);
  };
  dlg.querySelector('[data-act=fix]').onclick = () => {
    dlg.close();
    openCorrection(key);
  };
}

// Anlagethese pro Position (für den regelmässigen Thesen-Check)
function openThesis(key) {
  const p = findPos(key);
  if (!p) return;
  const dlg = modal(`
    <h2>These ${esc(p.symbol)}</h2>
    <form>
      <p class="muted small">Warum hältst du den Titel? Ein Satz These, dann 3 bis 4 messbare Meilensteine (z.B. «Finanzierung gesichert bis Ende 2027», «Produktionsstart 2028»). Der Thesen-Check prüft später genau diese Punkte.</p>
      <label>These und Meilensteine<textarea name="thesis" rows="7">${esc(p.thesis || '')}</textarea></label>
      <p class="row-between"><span></span><button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const thesis = form.elements.thesis.value.trim();
    busy(form.querySelector('.primary'), () =>
      store
        .mutate((data) => {
          const pos = data.depot.positions.find((x) => posKey(x) === key);
          if (!pos) throw new Error('Die Position wurde inzwischen geändert. Bitte neu laden.');
          pos.thesis = thesis || null;
          data.depot.updatedAt = new Date().toISOString();
        }, `These ${p.symbol}`)
        .then(() => {
          dlg.close();
          toast('These gespeichert');
          render();
        }),
    );
  };
}

// Abschluss eines Thesen-Checks: Urteil ins Journal, Datum an der Position
function openThesisDone(key) {
  const p = findPos(key);
  if (!p) return;
  const dlg = modal(`
    <h2>Thesen-Check ${esc(p.symbol)} abschliessen</h2>
    <form>
      <label>Datum<input type="date" name="date" value="${todayIso()}" required></label>
      <label>Urteil<select name="verdict">${Object.entries(THESIS_VERDICTS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <label>Kurze Begründung<textarea name="note" rows="3"></textarea></label>
      <p class="muted small">Ein Quartal ohne Fortschritt ist noch kein Verkaufsgrund. «Gescheitert» gilt, wenn ein Ausstiegsgrund deiner These eingetreten ist.</p>
      <p class="row-between"><span></span><button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const prev = [...store.data.journal.entries].reverse().find((x) => x.kind === 'thesis_check' && x.symbol === p.symbol && x.depotId === p.depotId);
    const twice = f.verdict === 'delayed' && prev?.verdict === 'delayed';
    busy(form.querySelector('.primary'), () =>
      store
        .mutate((data) => {
          const pos = data.depot.positions.find((x) => posKey(x) === key);
          if (!pos) throw new Error('Die Position wurde inzwischen geändert. Bitte neu laden.');
          pos.thesisCheckedAt = f.date;
          data.depot.updatedAt = new Date().toISOString();
          data.journal.entries.push({ id: newId('j'), kind: 'thesis_check', date: f.date, at: new Date().toISOString(), symbol: p.symbol, depotId: p.depotId, verdict: f.verdict, note: f.note || '', secondDelay: twice });
        }, `Thesen-Check ${p.symbol}`)
        .then(() => {
          dlg.close();
          toast(twice ? 'Gespeichert. Zum zweiten Mal in Folge «verzögert»: prüf die Ausstiegsgründe deiner These.' : 'Thesen-Check gespeichert');
          render();
        }),
    );
  };
}

// Manuelle Korrektur (Abspaltung, Split, Gratisaktien, Ersterfassung)
/**
 * Speichert eine Ersterfassung oder Korrektur einer Position und hält sie im Journal fest.
 * key: bestehende Position (depotId/Titel) oder null für eine neue; after: neue Werte.
 */
function saveCorrection(key, after, reason) {
  const sym = after.symbol;
  return store.mutate((data) => {
    const i = key ? data.depot.positions.findIndex((x) => posKey(x) === key) : -1;
    const before = i >= 0 ? data.depot.positions[i] : null;
    if (key && !before) throw new Error('Die Position wurde inzwischen geändert. Bitte neu laden.');
    if (!data.depot.depots.some((x) => x.id === after.depotId)) throw new Error('Unbekanntes Depot.');
    const clash = data.depot.positions.findIndex((x) => x.symbol === sym && x.depotId === after.depotId);
    if (clash >= 0 && clash !== i) throw new Error(`${sym} ist im Depot «${depotName(after.depotId)}» schon vorhanden. Bitte die bestehende Position korrigieren.`);
    // Fehlender Startkurs: letzter Schlusskurs; fehlender CHF-Betrag wird nachgerechnet.
    const merged = withStart(i >= 0 ? { ...before, ...after } : after, data.prices.quotes?.[sym], data.prices.fx);
    after = merged;
    if (i >= 0) data.depot.positions[i] = merged;
    else data.depot.positions.push(merged);
    data.depot.updatedAt = new Date().toISOString();
    data.journal.entries.push({ id: newId('j'), kind: 'correction', date: todayIso(), at: new Date().toISOString(), symbol: sym, depotId: after.depotId, reason, before, after });
  }, `Korrektur ${sym}: ${reason}`);
}

/**
 * Dialog für Ersterfassung und Korrektur. preset: vorgeschlagene Werte (z.B. aus dem Chat),
 * source: Hinweis oben im Dialog, onSaved(after) statt neu zeichnen.
 */
function openCorrection(key, depotId = null, { preset = null, source = null, onSaved = null } = {}) {
  const d = store.data;
  const p = key ? findPos(key) : null;
  const v = { ...(p || {}), ...(preset || {}) };
  const q0 = d.prices.quotes?.[v.symbol];
  const currencies = ['USD', 'AUD', 'CAD', 'GBP', 'EUR', 'CHF'];
  if (v.currency && !currencies.includes(v.currency)) currencies.push(v.currency);
  const dlg = modal(`
    <h2>${p ? `${esc(p.symbol)} korrigieren` : 'Position erfassen'}</h2>
    ${source ? `<p class="note">${esc(source)}</p>` : ''}
    <p class="muted">Nur für Ereignisse ohne eigenen Trade: Ersterfassung, Abspaltung, Aktiensplit, Gratisaktien oder Abgleich mit dem Bankauszug. Käufe und Verkäufe bitte als Trade erfassen. Jede Korrektur wird im Journal festgehalten.</p>
    <form class="form">
      <div class="grid2">
        <label>Kürzel<input name="symbol" required value="${esc(v.symbol || '')}" ${p ? 'readonly' : ''}></label>
        <label>Kürzel bei Yahoo Finance<input name="yahoo" value="${esc(v.yahoo || '')}" placeholder="leer = wie Kürzel, z.B. BHP.AX"></label>
        <label>Name<input name="name" value="${esc(v.name || '')}"></label>
        <label>Typ<select name="type">${['Aktie', 'ETF', 'Fonds', 'Andere'].map((t) => `<option ${v.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Währung<select name="currency">${currencies.map((c) => `<option ${v.currency === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Depot${depotSelect('depotId', v.depotId || depotId || depots()[0].id)}</label>
        <label>Anzahl<input name="shares" type="number" step="any" min="0" value="${v.shares ?? ''}"></label>
        <label>Startkurs (Originalwährung)<input name="startPrice" type="number" step="any" min="0" value="${v.startPrice ?? ''}" placeholder="leer = letzter Schlusskurs"></label>
        <label>Stichtag<input name="startDate" type="date" value="${esc(v.startDate || '')}"></label>
      </div>
      <p><button type="button" class="btn small" data-act="restart">Neustart ab heute</button> <small class="muted">setzt Startkurs und Stichtag auf den letzten Schlusskurs${q0?.date ? ` (${date(q0.date)}: ${num(q0.close)} ${esc(v.currency || '')})` : ''}; Regeln und G/V zählen dann ab hier.</small></p>
      <details ${v.costPrice != null || v.openedAt ? 'open' : ''}><summary>Einstand und Kaufdatum (freiwillig, falls bekannt)</summary>
      <div class="grid2">
        <label>Einstandskurs (Originalwährung)<input name="costPrice" type="number" step="any" min="0" value="${v.costPrice ?? ''}" placeholder="unbekannt"></label>
        <label>Einstand total CHF<input name="costChf" type="number" step="any" min="0" value="${v.costChf ?? ''}" placeholder="wird berechnet"></label>
        <label>Kaufdatum<input name="openedAt" type="date" value="${esc(v.openedAt || '')}"></label>
      </div>
      <p class="muted small">Ohne Einstand rechnet die App mit dem Startkurs, auch wenn das Depot auf «Einstand» steht. Ohne Kaufdatum zählt der Trailing-Stop ab dem Stichtag.</p>
      </details>
      <label>Notiz zur Position<input name="note" value="${esc(v.note || '')}"></label>
      <label>Grund der Korrektur (fürs Journal, freiwillig)<input name="reason" placeholder="z.B. Aktiensplit 10:1" value="${esc(preset?.reason || '')}"></label>
      <p class="muted small">Pflicht ist nur das Kürzel. Ohne Anzahl ist die Position als «unvollständig» markiert, weil sich ihr Wert nicht berechnen lässt. Der Startkurs wird automatisch gesetzt, sobald ein Kurs da ist.</p>
      <p class="row-between">
        ${p && !preset ? '<button type="button" class="btn danger" data-act="del">Position entfernen</button>' : '<span></span>'}
        <button class="btn primary">Speichern</button>
      </p>
    </form>`, { wide: true });
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const sym = f.symbol.toUpperCase();
    const numOrNull = (x) => (x === '' || x == null ? null : Number(x));
    const shares = numOrNull(f.shares);
    const costPrice = numOrNull(f.costPrice);
    const rate = fxRate(d.prices.fx, f.currency);
    const costChf = f.costChf !== '' ? Number(f.costChf) : rate && shares != null && costPrice != null ? Math.round(shares * costPrice * rate * 100) / 100 : null;
    const startPrice = numOrNull(f.startPrice);
    const startDate = f.startDate || null;
    // Startwerte in CHF neu rechnen, wenn sich Startkurs, Stichtag oder Anzahl ändern; sonst (z.B. nach Trades) beibehalten.
    const startChanged = !p || startPrice !== (p.startPrice ?? null) || startDate !== (p.startDate ?? null) || shares !== (p.shares ?? null) || form.dataset.restart;
    const startFx = startPrice == null ? null : form.dataset.restart || !p?.startFx || startPrice !== p.startPrice ? rate : p.startFx;
    const start = startPrice == null ? { startPrice: null, startDate: null, startFx: null, startChf: null } : { startPrice, startDate, startFx, startChf: startChanged ? (shares != null && startFx ? Math.round(shares * startPrice * startFx * 100) / 100 : null) : p.startChf ?? null };
    const after = { symbol: sym, depotId: f.depotId, yahoo: f.yahoo.trim() || sym, name: f.name, type: f.type, currency: f.currency, shares, costPrice, costChf, openedAt: f.openedAt || null, ...start, ...(p?.specialDividends ? { specialDividends: p.specialDividends } : {}), note: f.note };
    const reason = f.reason.trim() || (p ? 'Korrektur ohne Angabe' : 'Ersterfassung');
    busy(form.querySelector('.primary'), () => saveCorrection(p ? key : null, after, reason)).then(() => {
      dlg.close();
      toast('Gespeichert');
      if (onSaved) onSaved(after);
      else render();
    }, () => {});
  };
  dlg.querySelector('[data-act=restart]').onclick = () => {
    const sym = form.symbol.value.trim().toUpperCase();
    const q = d.prices.quotes?.[sym];
    if (!(q?.close > 0)) return toast(`Für ${sym || 'diesen Titel'} gibt es noch keinen Kurs. Der Startkurs wird nach dem nächsten Prüflauf gesetzt.`, 'warn');
    form.startPrice.value = q.close;
    form.startDate.value = q.date || todayIso();
    form.dataset.restart = '1';
    if (!form.reason.value.trim()) form.reason.value = `Neustart ab ${date(q.date || todayIso())}`;
    toast('Startkurs gesetzt. Mit «Speichern» übernehmen.');
  };
  const del = dlg.querySelector('[data-act=del]');
  if (del)
    del.onclick = () => {
      const reason = form.reason.value.trim() || 'Ohne Angabe';
      if (!confirm(`${p.symbol} ohne Verkauf aus dem Depot entfernen? Für Verkäufe bitte einen Trade erfassen.`)) return;
      busy(del, () =>
        store.mutate((data) => {
          const i = data.depot.positions.findIndex((x) => posKey(x) === key);
          if (i < 0) return;
          const [before] = data.depot.positions.splice(i, 1);
          data.journal.entries.push({ id: newId('j'), kind: 'correction', date: todayIso(), at: new Date().toISOString(), symbol: p.symbol, depotId: p.depotId, reason, before, after: null });
        }, `Position ${p.symbol} entfernt: ${reason}`),
      ).then(() => {
        dlg.close();
        render();
      }, () => {});
    };
}

// ---------- Trade erfassen mit Checkliste ----------

function openTradeForm(symbol, depotId = null) {
  if (!depotId && symbol) depotId = store.data.depot.positions.find((p) => p.symbol === symbol)?.depotId || null;
  const d = store.data;
  const syms = symbolsAll();
  const dlg = modal(`
    <h2>Trade erfassen</h2>
    <p class="muted">Erfasse den Trade, nachdem du ihn bei der Bank ausgeführt hast. Die Checkliste ist Pflicht; ein Trade ohne auslösende Regel wird als <strong>Regelbruch</strong> markiert.</p>
    <form class="form">
      <fieldset><legend>Trade</legend>
      <div class="grid2">
        ${multiDepot() ? `<label>Depot${depotSelect('depotId', depotId || depots()[0].id)}</label>` : `<input type="hidden" name="depotId" value="${esc(depots()[0].id)}">`}
        <label>Richtung<select name="side"><option value="buy">Kauf</option><option value="sell">Verkauf</option></select></label>
        <label>Titel<select name="symbol">${syms.map((s) => `<option value="${esc(s.symbol)}" ${s.symbol === symbol ? 'selected' : ''}>${esc(s.symbol)}${s.held ? '' : ' (Watchlist)'}</option>`).join('')}<option value="__new">Neuer Titel …</option></select></label>
      </div>
      <div class="grid2 newsym" hidden>
        <label>Kürzel<input name="newSymbol" placeholder="z.B. MSFT"></label>
        <label>Kürzel bei Yahoo Finance<input name="newYahoo" placeholder="z.B. MSFT oder BHP.AX"></label>
        <label>Name<input name="newName"></label>
        <label>Währung<select name="newCurrency">${['USD', 'AUD', 'CAD', 'GBP', 'EUR', 'CHF'].map((c) => `<option>${c}</option>`).join('')}</select></label>
        <label>Typ<select name="newType"><option>Aktie</option><option>ETF</option><option>Fonds</option><option>Andere</option></select></label>
      </div>
      <div class="grid2">
        <label>Datum<input name="date" type="date" value="${todayIso()}"></label>
        <label>Anzahl<input name="shares" type="number" step="any" min="0.000001" required></label>
        <label><span>Kurs in <span class="cur">–</span></span><input name="price" type="number" step="any" min="0" required></label>
        <label>Wechselkurs zu CHF<input name="fxRate" type="number" step="any" min="0" placeholder="leer = letzter bekannter Kurs"></label>
        <label>Gebühren CHF<input name="feesChf" type="number" step="any" min="0" value="0"></label>
        <label>Betrag CHF<output name="amount">–</output></label>
      </div>
      </fieldset>

      <fieldset><legend>Checkliste</legend>
        <label>1. Welche Regel löst diesen Trade aus?<select name="ruleId"></select></label>
        <p class="hint rulehint"></p>
        <label>2. Ist deine These für diesen Titel noch gültig?</label>
        <div class="radios"><label><input type="radio" name="thesisValid" value="ja"> Ja</label><label><input type="radio" name="thesisValid" value="nein"> Nein</label><label><input type="radio" name="thesisValid" value="unklar"> Unklar</label></div>
        <label>3. Positionsgrösse danach<output name="sizeAfter">–</output></label>
        <label>4. Wo ist dein Ausstieg? (Stop, Ziel oder Bedingung)<input name="exitPlan" placeholder="z.B. Stop bei 90, Gewinnziel 150"></label>
        <label>5. Wie ist deine Stimmung?<select name="mood"><option value="">bitte wählen</option>${['ruhig', 'zuversichtlich', 'ungeduldig', 'ängstlich', 'gierig', 'FOMO (Angst, etwas zu verpassen)', 'frustriert'].map((m) => `<option>${m}</option>`).join('')}</select></label>
        <label>6. Grund in einem Satz<input name="reason"></label>
        <p class="muted small">Pflicht sind nur Titel, Anzahl und Kurs. Die Checkliste darfst du lückenhaft lassen; der Trade wird dann im Journal mit «Checkliste unvollständig» markiert.</p>
      </fieldset>
      <div class="warnings"></div>
      <p class="row-between"><span></span><button class="btn primary">Trade speichern</button></p>
    </form>`, { wide: true });

  const form = dlg.querySelector('form');
  const el = (n) => form.elements[n];

  function current() {
    const sym = el('symbol').value;
    const isNew = sym === '__new';
    const s = isNew ? el('newSymbol').value.trim().toUpperCase() : sym;
    const dId = el('depotId').value;
    const pos = d.depot.positions.find((p) => p.symbol === s && p.depotId === dId);
    const other = d.depot.positions.find((p) => p.symbol === s);
    const wl = (d.watchlist.items || []).find((w) => w.symbol === s);
    const currency = isNew ? el('newCurrency').value : pos?.currency || other?.currency || wl?.currency || 'USD';
    return { s, isNew, pos, other, wl, currency, dId };
  }

  function refreshRules() {
    const { s, wl, pos, dId } = current();
    const side = el('side').value;
    const groups = side === 'buy' ? ['kauf', 'nachkauf', 'depot'] : ['verkauf', 'depot'];
    const item = signalsFor(s, pos ? dId : null);
    const trig = new Set((item?.signals || []).filter((x) => (x.state === 'triggered' || x.state === 'queued') && !x.blockedBy).map((x) => x.ruleId));
    const opts = d.rules.rules
      .filter((r) => groups.includes(RULE_TYPES[r.type]?.group) && !RULE_TYPES[r.type]?.constraint && appliesTo(r, s, dId))
      .map((r) => ({ id: r.id, label: `${trig.has(r.id) ? '✓ ausgelöst: ' : ''}${describeRule(r, depots())}` }));
    if (side === 'buy' && wl?.entryPrice) opts.push({ id: `watchlist:${s}`, label: `${trig.has(`watchlist:${s}`) ? '✓ ausgelöst: ' : ''}Watchlist-Einstiegsmarke ${wl.entryPrice}` });
    opts.sort((a, b) => b.label.startsWith('✓') - a.label.startsWith('✓'));
    el('ruleId').innerHTML = `<option value="">Keine Regel (spontan, wird als Regelbruch markiert)</option>` + opts.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('');
    const firstTrig = opts.find((o) => o.label.startsWith('✓'));
    if (firstTrig) el('ruleId').value = firstTrig.id;
    form.querySelector('.rulehint').textContent = trig.size ? 'Mit ✓ markierte Regeln hat der letzte Prüflauf für diesen Titel ausgelöst.' : 'Der letzte Prüflauf hat für diesen Titel keine Regel ausgelöst.';
  }

  function refreshCalc() {
    const { s, isNew, pos, currency } = current();
    form.querySelector('.newsym').hidden = !isNew;
    form.querySelector('.cur').textContent = currency;
    if (!el('fxRate').dataset.touched) el('fxRate').value = fxRate(d.prices.fx, currency) ?? '';
    if (!el('price').dataset.touched) el('price').value = d.prices.quotes?.[s]?.close ?? '';
    const qty = Number(el('shares').value) || 0;
    const price = Number(el('price').value) || 0;
    const rate = Number(el('fxRate').value) || 0;
    const amount = qty * price * rate;
    el('amount').value = amount ? `CHF ${chf(amount, 2)}` : '–';
    const { dId } = current();
    const v = valuate(d.depot.positions.filter((p) => p.depotId === dId), d.prices.quotes, d.prices.fx, d.depot.depots);
    const side = el('side').value;
    // Mit erfasstem freiem Betrag bleibt der Depotwert beim Trade gleich (Geld wird zu Wertschriften und umgekehrt).
    const cashNow = d.depot.depots.find((x) => x.id === dId)?.cashChf ?? null;
    const fees = Number(el('feesChf').value) || 0;
    const cashAfter = cashNow == null ? null : side === 'buy' ? cashNow - amount - fees : cashNow + amount - fees;
    const total = v.totalChf + (cashNow != null ? Math.max(cashNow, 0) : 0);
    const cur = v.rows.find((r) => r.symbol === s)?.valueChf || 0;
    const after = side === 'buy' ? cur + amount : Math.max(cur - amount, 0);
    const newTotal = cashNow != null ? total : side === 'buy' ? total + amount : total;
    const w = newTotal ? (after / newTotal) * 100 : 0;
    el('sizeAfter').value = amount ? `CHF ${chf(after)} · ${pct(w, false)} des Depots (heute ${pct(total ? (cur / total) * 100 : 0, false)})` : '–';
    if (cashAfter != null && amount) el('amount').value += ` · Barbestand danach CHF ${chf(cashAfter)}`;

    const warns = [];
    if (!el('ruleId').value) warns.push('Keine auslösende Regel: der Trade wird als <strong>Regelbruch</strong> markiert.');
    const mw = d.rules.rules.find((r) => r.type === 'max_weight' && appliesTo(r, s, dId));
    if (mw && side === 'buy' && w > Number(mw.params.pct)) warns.push(`Die Position wäre danach ${pct(w, false)} des Depots, deine Grenze ist ${esc(mw.params.pct)} %.`);
    const lim = d.rules.rules.find((r) => r.enabled && r.type === 'max_trades_month');
    const mt = tradesInMonth(d.journal, el('date').value || todayIso());
    if (lim && mt >= Number(lim.params.count)) warns.push(`Du hast diesen Monat schon ${mt} Trades erfasst (Grenze ${esc(lim.params.count)}).`);
    if (side === 'buy' && cashAfter != null && amount && cashAfter < 0) warns.push(`Der Barbestand im Depot reicht nicht (Barbestand CHF ${chf(cashNow)}, Kauf CHF ${chf(amount + fees)}).`);
    if (side === 'buy' && form.querySelector('[name=thesisValid]:checked')?.value === 'nein') warns.push('Du kaufst, obwohl die These nicht mehr gilt.');
    if (side === 'sell' && pos && qty > pos.shares) warns.push(`Es sind nur ${num(pos.shares, 0)} Stück im Depot.`);
    if (side === 'sell' && !pos && !isNew) warns.push(`${esc(s)} liegt nicht im Depot «${esc(depotName(el('depotId').value))}».`);
    if (['gierig', 'FOMO (Angst, etwas zu verpassen)', 'frustriert'].includes(el('mood').value)) warns.push('Deine Stimmung spricht für eine Nacht Abstand, bevor du handelst.');
    form.querySelector('.warnings').innerHTML = warns.map((w) => `<p class="note warn">${w}</p>`).join('');
  }

  ['price', 'fxRate'].forEach((n) => el(n).addEventListener('input', () => (el(n).dataset.touched = '1')));
  form.addEventListener('input', (e) => {
    if (['symbol', 'side', 'newSymbol', 'depotId'].includes(e.target.name)) {
      if (e.target.name === 'symbol') {
        delete el('price').dataset.touched;
        delete el('fxRate').dataset.touched;
      }
      refreshRules();
    }
    if (e.target.name === 'newCurrency') delete el('fxRate').dataset.touched;
    refreshCalc();
  });
  form.addEventListener('change', refreshCalc);
  refreshRules();
  refreshCalc();

  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const { s, isNew, currency } = current();
    if (!s) return toast('Bitte ein Kürzel angeben.', 'err');
    const rateUsed = f.fxRate !== '' ? Number(f.fxRate) : fxRate(d.prices.fx, currency);
    if (!(rateUsed > 0)) return toast(`Für ${currency} ist kein Wechselkurs bekannt. Bitte den Kurs zu CHF eingeben.`, 'err');
    f.fxRate = rateUsed;
    f.date = f.date || todayIso();
    const checklistMissing = [!f.thesisValid && 'These', !f.exitPlan?.trim() && 'Ausstieg', !f.mood && 'Stimmung', !f.reason?.trim() && 'Grund'].filter(Boolean);
    const trade = {
      side: f.side,
      symbol: s,
      shares: Number(f.shares),
      price: Number(f.price),
      fxRate: Number(f.fxRate),
      feesChf: Number(f.feesChf) || 0,
      date: f.date,
      depotId: f.depotId,
      meta: isNew ? { yahoo: f.newYahoo || s, name: f.newName, currency, type: f.newType } : undefined,
    };
    const rule = d.rules.rules.find((r) => r.id === f.ruleId);
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const wl = (data.watchlist.items || []).find((w) => w.symbol === s);
        const inDepot = data.depot.positions.some((p) => p.symbol === s && p.depotId === f.depotId);
        const elsewhere = data.depot.positions.find((p) => p.symbol === s);
        if (!isNew && !inDepot && elsewhere) trade.meta = { yahoo: elsewhere.yahoo, name: elsewhere.name, currency: elsewhere.currency, type: elsewhere.type, specialDividends: elsewhere.specialDividends };
        else if (!isNew && !inDepot && wl) trade.meta = { yahoo: wl.yahoo, name: wl.name, currency: wl.currency, type: wl.type || 'Aktie', specialDividends: wl.specialDividends };
        const { depot, realizedChf, realizedBasis, cashAfter, reinvestedChf } = applyTrade(data.depot, trade);
        data.depot = { ...depot, updatedAt: new Date().toISOString() };
        if (f.side === 'buy' && wl) data.watchlist.items = data.watchlist.items.filter((w) => w.symbol !== s);
        data.journal.entries.push({
          id: newId('t'),
          kind: 'trade',
          date: f.date,
          at: new Date().toISOString(),
          side: f.side,
          symbol: s,
          depotId: f.depotId,
          shares: trade.shares,
          price: trade.price,
          currency,
          fxRate: trade.fxRate,
          feesChf: trade.feesChf,
          amountChf: Math.round(trade.shares * trade.price * trade.fxRate * 100) / 100,
          realizedChf,
          ...(realizedBasis ? { realizedBasis } : {}),
          ...(cashAfter != null ? { cashAfterChf: cashAfter } : {}),
          ...(reinvestedChf ? { reinvestedChf } : {}),
          ruleId: f.ruleId || null,
          ruleText: f.ruleId ? (rule ? describeRule(rule, depots()) : 'Watchlist-Einstiegsmarke') : null,
          ruleBreak: !f.ruleId,
          checklist: { thesisValid: f.thesisValid || null, sizeAfter: form.elements.sizeAfter.value, exitPlan: f.exitPlan, mood: f.mood, reason: f.reason },
          ...(checklistMissing.length ? { checklistMissing } : {}),
        });
      }, `Trade: ${f.side === 'buy' ? 'Kauf' : 'Verkauf'} ${s}`),
    ).then(() => {
      dlg.close();
      toast(f.ruleId ? 'Trade gespeichert' : 'Trade gespeichert und als Regelbruch markiert', f.ruleId ? 'ok' : 'warn');
      render();
    }, () => {});
  };
}

// ---------- Dividende ----------

function openDividendForm(depotId = null, symbol = null) {
  const d = store.data;
  const dId0 = depotId || d.depot.depots[0].id;
  const symOptions = (dId) =>
    `<option value="">(ohne Titel)</option>` +
    d.depot.positions
      .filter((p) => p.depotId === dId)
      .map((p) => p.symbol)
      .sort()
      .map((x) => `<option ${x === symbol ? 'selected' : ''}>${esc(x)}</option>`)
      .join('');
  const dlg = modal(`
    <h2>Dividende erfassen</h2>
    <form class="form">
      <div class="grid2">
        <label>Depot<select name="depotId">${d.depot.depots.map((x) => `<option value="${esc(x.id)}" ${x.id === dId0 ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label>Titel<select name="symbol">${symOptions(dId0)}</select></label>
      </div>
      <div class="grid2">
        <label>Gutgeschrieben CHF (netto) *<input name="netChf" type="number" step="any" min="0" required placeholder="Betrag laut Bankbeleg"></label>
        <label>Quellensteuer CHF<input name="withholdingChf" type="number" step="any" min="0" placeholder="optional"></label>
      </div>
      <label>Datum<input name="date" type="date" value="${todayIso()}"></label>
      <label>Notiz<input name="note" placeholder="optional, z.B. Schlussdividende 2026"></label>
      <p class="muted small dvhint"></p>
      <p><button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  const hint = () => {
    const dp = d.depot.depots.find((x) => x.id === form.elements.depotId.value);
    form.querySelector('.dvhint').textContent =
      dp?.cashChf != null
        ? `Der Betrag zählt zum Barbestand (heute CHF ${chf(dp.cashChf)}) und zu den Dividenden zum Reinvestieren (heute CHF ${chf(dp.dividendPoolChf || 0)}).`
        : `Für dieses Depot ist kein Barbestand erfasst. Der Betrag zählt zu den Dividenden zum Reinvestieren (heute CHF ${chf(dp?.dividendPoolChf || 0)}).`;
  };
  form.elements.depotId.onchange = () => {
    form.elements.symbol.innerHTML = symOptions(form.elements.depotId.value);
    hint();
  };
  hint();
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const net = Number(f.netChf);
    if (!(net > 0)) return toast('Bitte den gutgeschriebenen Betrag in CHF angeben.', 'err');
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const { depot, cashAfter, poolAfter } = applyDividend(data.depot, { depotId: f.depotId, netChf: net });
        data.depot = { ...depot, updatedAt: new Date().toISOString() };
        data.journal.entries.push({
          id: newId('v'),
          kind: 'dividend',
          date: f.date || todayIso(),
          at: new Date().toISOString(),
          depotId: f.depotId,
          symbol: f.symbol || null,
          netChf: Math.round(net * 100) / 100,
          withholdingChf: f.withholdingChf === '' ? null : Number(f.withholdingChf),
          note: f.note || '',
          ...(cashAfter != null ? { cashAfterChf: cashAfter } : {}),
          poolAfterChf: poolAfter,
        });
      }, `Dividende ${f.symbol || ''} CHF ${net}`.replace('  ', ' ')),
    ).then(() => {
      dlg.close();
      toast('Dividende gespeichert', 'ok');
      render();
    }, () => {});
  };
}

// ---------- Depots ----------

function viewDepots() {
  const d = store.data;
  const { quotes, fx } = d.prices;
  const table = (by, title, help) => {
    const rows = groupTotals(d.depot, quotes, fx, by).sort((a, b) => b.valueChf - a.valueChf);
    return `<section class="card">
      <h2>${title}</h2>
      ${help ? `<p class="muted small">${help}</p>` : ''}
      <div class="tablewrap"><table class="grid">
        <thead><tr><th>${by === 'depot' ? 'Depot' : by === 'bank' ? 'Bank' : 'Zweck / Strategie'}</th>${by === 'depot' ? '<th>Bank</th><th>Zweck</th><th title="Bezug für G/V und Regeln">Basis</th>' : '<th class="r">Depots</th>'}<th class="r">Titel</th><th class="r" title="Barbestand bzw. freier Investitionsbetrag">Bar CHF</th><th class="r" title="Dividenden netto im laufenden Jahr; darunter: noch nicht reinvestiert">Dividenden ${todayIso().slice(0, 4)}</th><th class="r">Wert CHF</th><th class="r">Anteil</th><th class="r">G/V CHF</th><th class="r">G/V %</th><th></th></tr></thead>
        <tbody>${rows
          .map((g) => {
            const dp = by === 'depot' ? d.depot.depots.find((x) => x.id === g.key) : null;
            const view = by === 'depot' ? { by: 'depot', value: g.key } : { by, value: g.key };
            return `<tr>
              <td><a href="#/depots" data-view="${esc(JSON.stringify(view))}"><strong>${esc(g.label)}</strong></a>${dp?.note ? `<br><small class="muted">${esc(dp.note)}</small>` : ''}</td>
              ${by === 'depot' ? `<td>${esc(dp.bank || '–')}</td><td>${esc(dp.purpose || '–')}</td><td>${BASIS_LABEL[dp.basis] || 'Startkurs'}</td>` : `<td class="r">${g.depots.length}</td>`}
              <td class="r">${g.positions}</td>
              <td class="r ${g.cashChf < 0 ? 'neg' : ''}">${g.cashChf != null ? chf(g.cashChf) : '–'}</td>
              <td class="r">${chf(dividendStats(d.journal, { depotIds: g.depots, today: todayIso() }).yearChf)}${g.dividendPoolChf > 0 ? `<br><small class="muted">zum Reinvestieren ${chf(g.dividendPoolChf)}</small>` : ''}</td>
              <td class="r">${chf(g.valueChf)}</td>
              <td class="r">${pct(g.sharePct, false)}</td>
              <td class="r ${cls(g.pnlChf)}">${chf(g.pnlChf)}</td>
              <td class="r ${cls(g.pnlPct)}">${pct(g.pnlPct)}</td>
              <td class="r">${by === 'depot' ? `<button class="btn small" data-edit="${esc(g.key)}">Bearbeiten</button>` : ''}</td>
            </tr>`;
          })
          .join('')}</tbody>
      </table></div>
    </section>`;
  };
  main.innerHTML = `
    ${viewChips()}
    ${positionsSection()}
    <details class="more" ${sessionStorage.getItem('depotsOpen') ? 'open' : ''} id="manage"><summary>Depots vergleichen und verwalten</summary>
    <section class="card">
      <div class="row-between"><h2>Depots</h2><button class="btn small" id="add">Neues Depot</button></div>
      <p class="muted">Jedes Depot hat einen Namen, eine Bank und einen Zweck (z.B. «Langfristig», «Rohstoffe», «Spekulativ»). So kannst du nach Depot, nach Bank oder nach Zweck filtern und summieren. Ein Klick auf einen Namen filtert die App nach diesem Depot, dieser Bank oder diesem Zweck. Positionen verschiebst du in ein anderes Depot über <em>Titel anklicken → Korrigieren → Depot</em>.</p>
    </section>
    ${table('depot', 'Nach Depot')}
    ${multiDepot() ? table('bank', 'Nach Bank') + table('purpose', 'Nach Zweck / Strategie') : ''}
    </details>`;
  bindCommon();
  document.getElementById('addpos').onclick = () => openCorrection(null, getView().by === 'depot' ? getView().value : null);
  document.getElementById('manage').ontoggle = (e) => (e.target.open ? sessionStorage.setItem('depotsOpen', '1') : sessionStorage.removeItem('depotsOpen'));
  document.getElementById('add').onclick = () => openDepot(null);
  main.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openDepot(b.dataset.edit)));
  main.querySelectorAll('[data-view]').forEach(
    (a) =>
      (a.onclick = (e) => {
        e.preventDefault();
        setView(JSON.parse(a.dataset.view));
        render();
        window.scrollTo(0, 0);
      }),
  );
}

function openDepot(id) {
  const d = store.data;
  const dp = id ? d.depot.depots.find((x) => x.id === id) : null;
  const count = dp ? d.depot.positions.filter((p) => p.depotId === id).length : 0;
  const purposes = [...new Set(d.depot.depots.map((x) => x.purpose).filter(Boolean))];
  const banks = [...new Set([...BANKS, ...d.depot.depots.map((x) => x.bank).filter(Boolean)])];
  const dlg = modal(`
    <h2>${dp ? `Depot «${esc(dp.name)}» bearbeiten` : 'Neues Depot'}</h2>
    <form class="form">
      <label>Name<input name="name" value="${esc(dp?.name || '')}" placeholder="z.B. Swissquote Langfristig (leer = Bank oder «Depot n»)"></label>
      <div class="grid2">
        <label>Bank<input name="bank" list="banklist" value="${esc(dp?.bank || '')}" placeholder="z.B. Swissquote"></label>
        <label>Zweck / Strategie<input name="purpose" list="purposelist" value="${esc(dp?.purpose || '')}" placeholder="z.B. Langfristig, Rohstoffe, Spekulativ"></label>
      </div>
      <datalist id="banklist">${banks.map((b) => `<option value="${esc(b)}">`).join('')}</datalist>
      <datalist id="purposelist">${purposes.map((b) => `<option value="${esc(b)}">`).join('')}</datalist>
      <label>Notiz<input name="note" value="${esc(dp?.note || '')}"></label>
      <div class="grid2">
        <label>Barbestand (frei investierbar) CHF<input name="cashChf" type="number" step="any" value="${dp?.cashChf ?? ''}" placeholder="leer = nicht erfasst"></label>
        <label>Dividenden zum Reinvestieren CHF<input name="dividendPoolChf" type="number" step="any" min="0" value="${dp ? dp.dividendPoolChf || 0 : 0}"></label>
      </div>
      <p class="muted small">Käufe ziehen den Barbestand ab, Verkäufe und Dividenden zählen ihn dazu. Er zählt zum Depotwert für das Gewicht pro Titel, und Kauf-/Nachkaufsignale zeigen, ob er reicht. Dividenden zum Reinvestieren: erfasste Dividenden, die noch nicht wieder angelegt sind. Ein Kauf in diesem Depot baut sie ab. Hier lässt sich der Wert von Hand korrigieren.</p>
      <label>Basis für G/V und Regeln<select name="basis">
        <option value="start" ${dp?.basis !== 'cost' ? 'selected' : ''}>Startkurs (Neustart ab Stichtag)</option>
        <option value="cost" ${dp?.basis === 'cost' ? 'selected' : ''}>Einstand (wo bekannt, sonst Startkurs)</option>
      </select></label>
      ${dp && count ? `<p><button type="button" class="btn small" data-act="restart">Neustart ab heute für alle ${count} Positionen</button> <small class="muted">setzt bei allen Positionen dieses Depots Startkurs und Stichtag auf den letzten Schlusskurs.</small></p>` : ''}
      <p class="row-between">
        ${dp ? `<button type="button" class="btn danger" data-act="del" ${count || d.depot.depots.length === 1 ? 'disabled title="Nur leere Depots lassen sich löschen; das letzte Depot bleibt."' : ''}>Depot löschen</button>` : '<span></span>'}
        <button class="btn primary">Speichern</button>
      </p>
      ${dp && count ? `<p class="muted small">Dieses Depot enthält ${count} Positionen. Löschen geht erst, wenn es leer ist.</p>` : ''}
    </form>`);
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const item = { id: dp?.id || newId('d'), name: f.name.trim() || dp?.name || f.bank.trim() || `Depot ${d.depot.depots.length + 1}`, bank: f.bank, purpose: f.purpose, note: f.note, basis: f.basis === 'cost' ? 'cost' : 'start', cashChf: f.cashChf === '' ? null : Number(f.cashChf), dividendPoolChf: Math.max(Number(f.dividendPoolChf) || 0, 0) };
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        if (data.depot.depots.some((x) => x.id !== item.id && x.name.toLowerCase() === item.name.toLowerCase())) throw new Error('Es gibt schon ein Depot mit diesem Namen.');
        const i = data.depot.depots.findIndex((x) => x.id === item.id);
        if (i >= 0) data.depot.depots[i] = { ...data.depot.depots[i], ...item };
        else data.depot.depots.push(item);
        data.depot.updatedAt = new Date().toISOString();
        data.journal.entries.push({ id: newId('j'), kind: 'depot_change', date: todayIso(), at: new Date().toISOString(), action: i >= 0 ? 'geändert' : 'neu', depotId: item.id, summary: [item.name, item.bank, item.purpose, `Basis ${BASIS_LABEL[item.basis]}`, item.cashChf != null ? `Barbestand CHF ${chf(item.cashChf)}` : '', item.dividendPoolChf ? `Dividenden zum Reinvestieren CHF ${chf(item.dividendPoolChf)}` : ''].filter(Boolean).join(' · ') });
      }, `Depot ${dp ? 'geändert' : 'neu'}: ${item.name}`),
    ).then(() => {
      dlg.close();
      render();
    }, () => {});
  };
  const restart = dlg.querySelector('[data-act=restart]');
  if (restart)
    restart.onclick = () => {
      if (!confirm(`Neustart für alle Positionen in «${dp.name}»? Startkurs und Stichtag werden auf den letzten Schlusskurs gesetzt; Einstand und Kaufdatum bleiben gespeichert.`)) return;
      busy(restart, () =>
        store.mutate((data) => {
          const done = [];
          data.depot.positions = data.depot.positions.map((p) => {
            if (p.depotId !== id) return p;
            const n = withStart(p, data.prices.quotes?.[p.symbol], data.prices.fx, { force: true });
            if (n !== p) done.push(p.symbol);
            return n;
          });
          data.depot.updatedAt = new Date().toISOString();
          data.journal.entries.push({ id: newId('j'), kind: 'depot_change', date: todayIso(), at: new Date().toISOString(), action: 'Neustart', depotId: id, summary: `${dp.name}: ${done.join(', ') || 'keine Kurse'}` });
          return done;
        }, `Neustart: ${dp.name}`),
      ).then((done) => {
        dlg.close();
        toast(`Neustart gesetzt für ${done.length} Positionen.`);
        render();
      }, () => {});
    };
  const del = dlg.querySelector('[data-act=del]');
  if (del && !del.disabled)
    del.onclick = () => {
      if (!confirm(`Depot «${dp.name}» löschen?`)) return;
      busy(del, () =>
        store.mutate((data) => {
          if (data.depot.positions.some((p) => p.depotId === id)) throw new Error('Das Depot enthält noch Positionen.');
          data.depot.depots = data.depot.depots.filter((x) => x.id !== id);
          for (const r of data.rules.rules) if (r.scope?.depotIds) r.scope.depotIds = r.scope.depotIds.filter((x) => x !== id);
          data.journal.entries.push({ id: newId('j'), kind: 'depot_change', date: todayIso(), at: new Date().toISOString(), action: 'gelöscht', depotId: id, summary: dp.name });
        }, `Depot gelöscht: ${dp.name}`),
      ).then(() => {
        dlg.close();
        render();
      }, () => {});
    };
}

// ---------- Watchlist ----------

function viewWatchlist() {
  const d = store.data;
  const view = getView();
  const ids = new Set(viewDepots_(view).map((x) => x.id));
  const items = (d.watchlist.items || []).filter((w) => view.by === 'all' || ids.has(w.depotId));
  main.innerHTML = `
    ${ideaTabs('watchlist')}
    ${viewChips()}
    <section class="card">
      <div class="row-between"><h2>Watchlist</h2><button class="btn primary small" id="add">Titel hinzufügen</button></div>
      <p class="muted">Titel, die du noch nicht besitzt. Erreicht der Kurs deine Einstiegsmarke, meldet sich die App. Kauf-Regeln mit «alle Titel» gelten auch hier.</p>
      ${
        items.length
          ? `<div class="poslist">${items
            .map((w) => {
              const q = d.prices.quotes?.[w.symbol];
              return `<button type="button" class="posrow" data-sym="${esc(w.symbol)}"><span><strong>${esc(shortName(w))}</strong>${w.depotId && multiDepot() ? ` <span class="chip">${esc(depotName(w.depotId))}</span>` : ''}<br><small class="muted">${esc(w.symbol)}${w.entryPrice ? ` · Marke ${num(Number(w.entryPrice))}` : ''}</small></span><span class="r">${num(q?.close)} <small class="muted">${esc(w.currency)}</small><br>${statusChip(signalsFor(w.symbol))}</span></button>`;
            })
            .join('')}</div>
          <div class="tablewrap wideonly"><table class="grid"><thead><tr><th>Titel</th><th class="r">Kurs</th><th class="r">Einstiegsmarke</th><th class="r">Abstand</th><th>Kaufgrund</th><th>Status</th></tr></thead><tbody>
        ${items
          .map((w) => {
            const q = d.prices.quotes?.[w.symbol];
            const dist = q?.close && w.entryPrice ? (q.close / w.entryPrice - 1) * 100 : null;
            return `<tr class="click" data-sym="${esc(w.symbol)}"><td><strong>${esc(w.symbol)}</strong><br><small class="muted">${esc(w.name || '')}</small></td>
            <td class="r">${num(q?.close)} <small class="muted">${esc(w.currency)}</small></td><td class="r">${w.entryPrice ? num(Number(w.entryPrice)) : '–'}</td><td class="r">${pct(dist)}</td>
            <td>${esc(w.reason || '')}</td><td>${statusChip(signalsFor(w.symbol))}</td></tr>`;
          })
          .join('')}</tbody></table></div>`
          : '<p class="muted">Keine Titel in dieser Ansicht.</p>'
      }
    </section>`;
  bindCommon();
  document.getElementById('add').onclick = () => openWatch(null);
  main.querySelectorAll('[data-sym]').forEach((tr) => (tr.onclick = () => openWatch(tr.dataset.sym)));
}

function openWatch(symbol) {
  const w = symbol ? store.data.watchlist.items.find((x) => x.symbol === symbol) : null;
  const dlg = modal(`
    <h2>${w ? esc(w.symbol) : 'Titel auf die Watchlist'}</h2>
    ${w ? signalList(signalsFor(w.symbol)) : ''}
    <form class="form">
      <div class="grid2">
        <label>Kürzel<input name="symbol" required value="${esc(w?.symbol || '')}" ${w ? 'readonly' : ''}></label>
        <label>Kürzel bei Yahoo Finance<input name="yahoo" value="${esc(w?.yahoo || '')}" placeholder="z.B. MSFT oder BHP.AX"></label>
        <label>Name<input name="name" value="${esc(w?.name || '')}"></label>
        <label>Währung<select name="currency">${['USD', 'AUD', 'CAD', 'GBP', 'EUR', 'CHF'].map((c) => `<option ${w?.currency === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Einstiegsmarke (Kurs)<input name="entryPrice" type="number" step="any" min="0" value="${esc(w?.entryPrice ?? '')}"></label>
        <label>Typ<select name="type">${['Aktie', 'ETF', 'Fonds', 'Andere'].map((t) => `<option ${w?.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label title="Für das Kaufbudget: Kaufsignale dieses Titels zählen bei diesem Depot mit">Ziel-Depot<select name="depotId"><option value="">(keines)</option>${depots().map((x) => `<option value="${esc(x.id)}" ${w?.depotId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      </div>
      <label>Kaufgrund / These<textarea name="reason" rows="3">${esc(w?.reason || '')}</textarea></label>
      <p class="row-between">${w ? '<button type="button" class="btn danger" data-act="del">Entfernen</button>' : '<span></span>'}<button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const sym = f.symbol.toUpperCase();
    const item = { symbol: sym, yahoo: f.yahoo || sym, name: f.name, currency: f.currency, type: f.type, entryPrice: f.entryPrice ? Number(f.entryPrice) : null, reason: f.reason, ...(f.depotId ? { depotId: f.depotId } : {}), ...(w?.specialDividends ? { specialDividends: w.specialDividends } : {}), addedAt: w?.addedAt || todayIso() };
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        data.watchlist.items = data.watchlist.items || [];
        const i = data.watchlist.items.findIndex((x) => x.symbol === sym);
        if (i >= 0) data.watchlist.items[i] = item;
        else data.watchlist.items.push(item);
      }, `Watchlist: ${sym}`),
    ).then(() => {
      dlg.close();
      render();
    }, () => {});
  };
  const del = dlg.querySelector('[data-act=del]');
  if (del)
    del.onclick = () =>
      busy(del, () => store.mutate((data) => (data.watchlist.items = data.watchlist.items.filter((x) => x.symbol !== symbol)), `Watchlist: ${symbol} entfernt`)).then(() => {
        dlg.close();
        render();
      }, () => {});
}

// ---------- Rangliste ----------

let rankDraft = null; // Gewichte, die gerade mit den Reglern verschoben, aber noch nicht gespeichert sind

function viewRanking() {
  const d = store.data;
  const saved = weightsOf(d.rules);
  const w = rankDraft || saved;
  const res = d.research || {};
  main.innerHTML = `
    ${ideaTabs('rangliste')}
    ${viewChips()}
    <div id="rlists"></div>
    <details class="more" ${rankDraft ? 'open' : ''}><summary>Gewichtung der Rangliste anpassen</summary>
    <section class="card">
      <h2>Gewichtung</h2>
      <p class="muted small">Wie stark jeder Faktor zählt. Die Listen oben rechnen beim Verschieben sofort neu; gilt erst nach «Speichern» (wird im Journal festgehalten).</p>
      <div class="sliders">${Object.entries(RANK_FACTORS)
        .map(([k, f]) => `<label class="slider"><span class="row-between"><strong>${esc(f.label)}</strong><output id="o_${k}">${w[k]}</output></span>
          <input type="range" min="0" max="50" step="5" value="${w[k]}" data-w="${k}">
          <small class="muted">${esc(f.help)}</small></label>`)
        .join('')}</div>
      <p class="row-between"><button class="btn small" id="rreset">Standard (30/30/20/20)</button>
        <span><span class="muted small" id="rstate"></span> <button class="btn small" id="rundo">Verwerfen</button> <button class="btn primary small" id="rsave">Speichern</button></span></p>
    </section></details>
    <p class="muted small">Analysten und News: ${res.updatedAt ? `Websuche vom ${date(res.updatedAt)}${res.costUsd != null ? ` (geschätzte Kosten USD ${Number(res.costUsd).toFixed(2)})` : ''}${res.errors?.length ? `, ${res.errors.length} Fehler` : ''}` : 'noch keine Websuche. Sie läuft einmal pro Woche als geplante Aufgabe im Claude-Projekt (Anleitung, Schritt 9).'}</p>`;
  drawRankLists();

  main.querySelectorAll('[data-w]').forEach(
    (inp) =>
      (inp.oninput = () => {
        rankDraft = { ...(rankDraft || weightsOf(store.data.rules)), [inp.dataset.w]: Number(inp.value) };
        document.getElementById(`o_${inp.dataset.w}`).textContent = inp.value;
        drawRankLists();
      }),
  );
  bindCommon();
  document.getElementById('rreset').onclick = () => {
    rankDraft = { ...DEFAULT_WEIGHTS };
    viewRanking();
  };
  document.getElementById('rundo').onclick = () => {
    rankDraft = null;
    viewRanking();
  };
  const save = document.getElementById('rsave');
  save.onclick = () => {
    const nw = { ...(rankDraft || weightsOf(store.data.rules)) };
    busy(save, () =>
      store.mutate((data) => {
        const before = weightsOf(data.rules);
        data.rules.ranking = { ...(data.rules.ranking || {}), weights: nw };
        const fmt = (x) => Object.keys(DEFAULT_WEIGHTS).map((k) => `${RANK_FACTORS[k].label} ${x[k]}`).join(', ');
        data.journal.entries.push({ id: newId('j'), kind: 'rule_change', date: todayIso(), at: new Date().toISOString(), action: 'geändert', ruleId: 'ranking', summary: `Rangliste-Gewichte: ${fmt(nw)} (vorher ${fmt(before)})`, before: { weights: before }, after: { weights: nw } });
      }, 'Rangliste: Gewichte'),
    ).then(() => {
      rankDraft = null;
      toast('Gewichte gespeichert');
      viewRanking();
    }, () => {});
  };
}

function drawRankLists() {
  const d = store.data;
  const saved = weightsOf(d.rules);
  const w = rankDraft || saved;
  const changed = JSON.stringify(w) !== JSON.stringify(saved);
  document.getElementById('rstate').textContent = changed ? 'nicht gespeichert' : '';
  document.getElementById('rundo').hidden = !changed;
  document.getElementById('rsave').disabled = !changed;
  document.getElementById('rreset').disabled = JSON.stringify(w) === JSON.stringify(DEFAULT_WEIGHTS);
  const view = getView();
  const inView = (x) => view.by === 'all' || (view.by === 'depot' ? x.depotId === view.value : (depots().find((y) => y.id === x.depotId)?.[view.by] || '') === view.value);
  const r = rank({ depot: d.depot, watchlist: d.watchlist, rules: d.rules, prices: d.prices, signals: d.signals, journal: d.journal, research: d.research, state: d.state, today: todayIso(), weights: w });
  const bar = (v) => `<span class="rbar" title="${Math.round(v * 100)} %"><span style="width:${Math.round(v * 100)}%"></span></span>`;
  const anCell = (x) => (x.analyst ? `<span title="${esc([x.analyst.analysts, x.analyst.news].filter(Boolean).join(' · '))}${x.analyst.stale ? ' (veraltet)' : ''}">${x.analyst.score > 0 ? '+' : ''}${x.analyst.score}${x.analyst.stale ? ' <small class="muted">alt</small>' : ''}</span>` : '<span class="muted">–</span>');
  const table = (list, kind) =>
    list.length
      ? `<div class="tablewrap"><table class="grid rank"><thead><tr><th>#</th><th>Titel</th>${multiDepot() ? '<th>Depot</th>' : ''}<th class="r">Punkte</th><th class="wideonly">${esc(RANK_FACTORS.room.label)}</th><th class="wideonly">${esc(RANK_FACTORS.price.label)}</th><th class="r wideonly">Analysten</th><th class="wideonly">These</th><th>Hinweise</th></tr></thead><tbody>
        ${list
          .map(
            (x, i) => `<tr>
              <td>${i + 1}</td>
              <td><strong>${esc(x.symbol)}</strong>${x.kind === 'watch' ? ' <span class="chip">Watchlist</span>' : ''}${x.signal ? ` <span class="chip lv-${signalLevel(x.signal, d.rules.rules)}" title="${esc(x.signal.text)}">${x.signal.state === 'queued' ? 'Warteliste' : x.signal.blockedBy ? 'gesperrt' : 'Signal'}</span>` : ''}<br><small class="muted">${esc(x.name || '')}${x.kind === 'position' ? ` · ${pct(x.weight, false)}` : ''}</small></td>
              ${multiDepot() ? `<td><small>${esc(depotName(x.depotId))}</small></td>` : ''}
              <td class="r"><strong>${x.total}</strong></td>
              <td class="wideonly">${bar(x.parts.room)}</td><td class="wideonly">${bar(x.parts.price)}</td>
              <td class="r wideonly">${anCell(x)}</td>
              <td class="wideonly"><small>${x.verdict ? esc(THESIS_VERDICTS[x.verdict] || x.verdict) : '<span class="muted">–</span>'}</small></td>
              <td><small>${esc(x.notes.join(' · '))}</small>${x.analyst?.summary ? `<br><small class="muted wideonly">${esc(x.analyst.summary)}</small>` : ''}</td>
            </tr>`,
          )
          .join('')}</tbody></table></div>`
      : `<p class="muted">${kind === 'buy' ? 'Keine Kaufkandidaten in dieser Ansicht.' : 'Keine Positionen in dieser Ansicht.'}</p>`;

  document.getElementById('rlists').innerHTML = `
    <section class="card">
      <h2>Kaufen: wer zuerst Geld bekommt</h2>
      <p class="muted small">Positionen mit einer Kauf- oder Nachkaufregel und Watchlist-Titel mit Ziel-Depot. Die Punkte ordnen nur; ob jetzt gekauft wird, sagen weiterhin die Regeln (Markierung «Signal»).</p>
      ${table(r.buy.filter(inView), 'buy')}
    </section>
    <section class="card">
      <h2>Verkaufen: was zuerst abgegeben wird</h2>
      <p class="muted small">Für den Fall, dass du Geld brauchst oder umbauen willst. Rohstoff-Korb: Kurs zählt nur halb, dort entscheidet der Thesen-Check.</p>
      ${table(r.sell.filter(inView), 'sell')}
    </section>`;
}

// ---------- Regel-Editor ----------

function viewRules() {
  const d = store.data;
  const rules = d.rules.rules;
  main.innerHTML = `
    <section class="card">
      <div class="row-between"><h2>Regeln</h2><button class="btn primary small" id="add">Neue Regel</button></div>
      <p class="muted">Hier legst du deine Strategie fest. Jede Regel gilt für alle Titel oder für ausgewählte und lässt sich ein- und ausschalten. Änderungen gelten ab dem nächsten Prüflauf und werden im Journal festgehalten.</p>
      ${rulesChangedSinceRun() ? '<p class="note">Seit dem letzten Prüflauf geändert: gilt ab dem nächsten Lauf.</p>' : ''}
      ${Object.entries(GROUPS)
        .map(([g, label]) => {
          const list = rules.filter((r) => RULE_TYPES[r.type]?.group === g);
          return `<h3>${label}</h3>${
            list.length
              ? `<ul class="rules">${list
                  .map(
                    (r) => `<li class="${r.enabled ? '' : 'off'}">
                <label class="switch" title="ein/aus"><input type="checkbox" data-toggle="${esc(r.id)}" ${r.enabled ? 'checked' : ''}><span></span></label>
                <div class="grow"><strong>${esc(RULE_TYPES[r.type].label)}</strong>${validateRule(r).length ? ` <span class="chip warn" title="${esc(validateRule(r).join(' '))}">Entwurf, unvollständig</span>` : ''}<br>${esc(describeRule(r, depots()))}${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ''}</div>
                <button class="btn small" data-edit="${esc(r.id)}">Bearbeiten</button>
              </li>`,
                  )
                  .join('')}</ul>`
              : '<p class="muted small">Keine Regel.</p>'
          }`;
        })
        .join('')}
    </section>`;
  document.getElementById('add').onclick = () => openRule(null);
  main.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openRule(b.dataset.edit)));
  main.querySelectorAll('[data-toggle]').forEach(
    (cb) =>
      (cb.onchange = () => {
        const id = cb.dataset.toggle;
        const errs = validateRule(store.data.rules.rules.find((x) => x.id === id) || {});
        if (cb.checked && errs.length) {
          cb.checked = false;
          return toast(`Erst ergänzen, dann einschalten: ${errs.join(' ')}`, 'err');
        }
        busy(null, () =>
          store.mutate((data) => {
            const r = data.rules.rules.find((x) => x.id === id);
            const before = { ...r };
            r.enabled = cb.checked;
            r.updatedAt = new Date().toISOString();
            logRuleChange(data, cb.checked ? 'eingeschaltet' : 'ausgeschaltet', before, r);
          }, `Regel ${cb.checked ? 'eingeschaltet' : 'ausgeschaltet'}`),
        ).then(render, render);
      }),
  );
}

function logRuleChange(data, action, before, after) {
  const now = new Date().toISOString();
  data.rules.updatedAt = now;
  data.journal.entries.push({ id: newId('j'), kind: 'rule_change', date: todayIso(), at: now, action, ruleId: (after || before).id, summary: describeRule(after || before, store.data?.depot?.depots), before: before || null, after: after || null });
}

function paramInput(p, value) {
  const v = value ?? p.default ?? '';
  if (p.type === 'select') return `<label>${esc(p.label)}<select name="p_${p.key}">${p.options.map(([k, l]) => `<option value="${esc(k)}" ${String(v) === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  if (p.type === 'text') return `<label>${esc(p.label)}<input name="p_${p.key}" value="${esc(v)}"></label>`;
  if (p.type === 'steps') return `<label>${esc(p.label)}<input name="p_${p.key}" value="${esc(Array.isArray(v) ? v.join(', ') : v)}"></label>`;
  return `<label>${esc(p.label)}<input name="p_${p.key}" type="number" step="${p.step || 'any'}" ${p.min != null ? `min="${p.min}"` : ''} ${p.max != null ? `max="${p.max}"` : ''} value="${esc(v)}"></label>`;
}

/**
 * Regel-Dialog. preset: Vorschlag (z.B. aus dem Chat) als Vorlage für eine neue Regel
 * oder als Änderung der Regel id. onSaved(rule) wird nach dem Speichern aufgerufen.
 */
function openRule(id, { preset = null, source = null, onSaved = null } = {}) {
  const d = store.data;
  const existing = id ? d.rules.rules.find((x) => x.id === id) : null;
  const r = preset ? { ...(existing || {}), ...preset, id: existing?.id, enabled: existing ? existing.enabled : true } : existing;
  const isEdit = !!existing;
  const typeOpts = Object.entries(GROUPS)
    .map(([g, gl]) => `<optgroup label="${gl}">${Object.entries(RULE_TYPES).filter(([, t]) => t.group === g).map(([k, t]) => `<option value="${k}" ${r?.type === k ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</optgroup>`)
    .join('');
  const syms = symbolsAll();
  for (const sym of r?.scope?.symbols || []) if (!syms.some((x) => x.symbol === sym)) syms.push({ symbol: sym });
  const dIds = r?.scope?.depotIds || [];
  const dlg = modal(`
    <h2>${isEdit ? 'Regel bearbeiten' : 'Neue Regel'}</h2>
    ${source ? `<p class="note">${esc(source)}</p>` : ''}
    <form class="form">
      <label>Regeltyp<select name="type" ${isEdit ? 'disabled' : ''}>${typeOpts}</select></label>
      <p class="hint typehelp"></p>
      <div class="params grid2"></div>
      <fieldset><legend>Gilt für</legend>
        <div class="radios"><label><input type="radio" name="scopeAll" value="all" ${!r || r.scope?.all ? 'checked' : ''}> alle Titel</label><label><input type="radio" name="scopeAll" value="some" ${r && !r.scope?.all ? 'checked' : ''}> ausgewählte Titel</label></div>
        <div class="symbols">${syms.map((s) => `<label class="tag"><input type="checkbox" data-multi="1" name="symbols" value="${esc(s.symbol)}" ${r?.scope?.symbols?.includes(s.symbol) ? 'checked' : ''}> ${esc(s.symbol)}</label>`).join('')}</div>
        ${
          multiDepot()
            ? `<div class="radios depotradios"><label><input type="radio" name="depotAll" value="all" ${dIds.length ? '' : 'checked'}> in allen Depots und auf der Watchlist</label><label><input type="radio" name="depotAll" value="some" ${dIds.length ? 'checked' : ''}> nur in ausgewählten Depots</label></div>
               <div class="symbols depots">${depots().map((x) => `<label class="tag"><input type="checkbox" data-multi="1" name="depotIds" value="${esc(x.id)}" ${dIds.includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('')}</div>`
            : ''
        }
      </fieldset>
      <label>Begründung (warum diese Regel?)<textarea name="note" rows="2">${esc(r?.note || '')}</textarea></label>
      <div class="errors"></div>
      <p class="row-between">${isEdit && !preset ? '<button type="button" class="btn danger" data-act="del">Löschen</button>' : '<span></span>'}<button class="btn primary">Speichern</button></p>
    </form>`, { wide: true });
  const form = dlg.querySelector('form');
  const typeSel = form.elements.type;
  const drawParams = () => {
    const t = RULE_TYPES[typeSel.value];
    form.querySelector('.typehelp').textContent = t.help;
    form.querySelector('.params').innerHTML = t.params.map((p) => paramInput(p, r && r.type === typeSel.value ? r.params?.[p.key] : undefined)).join('');
    if (t.needsSymbols) form.querySelector('[name=scopeAll][value=some]').checked = true;
    else if (!r) form.querySelector('[name=scopeAll][value=all]').checked = true;
    drawScope();
  };
  const drawScope = () => {
    form.querySelector('.symbols').hidden = form.querySelector('[name=scopeAll]:checked').value === 'all';
    const dsel = form.querySelector('[name=depotAll]:checked');
    if (dsel) form.querySelector('.symbols.depots').hidden = dsel.value === 'all';
  };
  typeSel.onchange = drawParams;
  form.querySelectorAll('[name=scopeAll],[name=depotAll]').forEach((x) => (x.onchange = drawScope));
  drawParams();

  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const type = typeSel.value;
    const def = RULE_TYPES[type];
    const params = {};
    for (const p of def.params) {
      const raw = f[`p_${p.key}`];
      params[p.key] = p.type === 'number' ? (raw === '' ? null : Number(raw)) : p.type === 'steps' ? parseSteps(raw) : p.type === 'text' ? String(raw ?? '').trim() : raw;
    }
    const now = new Date().toISOString();
    const scope = f.scopeAll === 'all' ? { all: true } : { symbols: f.symbols || [] };
    if (f.depotAll === 'some') scope.depotIds = f.depotIds || [];
    const rule = {
      id: existing?.id || newId('r'),
      type,
      enabled: existing ? existing.enabled : true,
      scope,
      params,
      note: f.note,
      ...(source ? { origin: 'chat' } : {}),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    // Unvollständige Regeln werden als ausgeschalteter Entwurf gespeichert.
    const errs = validateRule(rule);
    if (errs.length) rule.enabled = false;
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const i = data.rules.rules.findIndex((x) => x.id === rule.id);
        const before = i >= 0 ? data.rules.rules[i] : null;
        if (i >= 0) data.rules.rules[i] = rule;
        else data.rules.rules.push(rule);
        logRuleChange(data, (before ? 'geändert' : 'neu') + (source ? ' (Vorschlag aus dem Chat)' : ''), before, rule);
      }, `Regel ${existing ? 'geändert' : 'neu'}: ${def.label}`),
    ).then(() => {
      dlg.close();
      if (errs.length) toast(`Als Entwurf gespeichert (ausgeschaltet). Noch offen: ${errs.join(' ')}`, 'warn');
      else toast(rule.enabled ? 'Regel gespeichert. Sie gilt ab dem nächsten Prüflauf.' : 'Regel gespeichert (ausgeschaltet).');
      if (onSaved) onSaved(rule);
      else render();
    }, () => {});
  };
  const del = dlg.querySelector('[data-act=del]');
  if (del)
    del.onclick = () => {
      if (!confirm('Regel löschen? Ausschalten ist oft die bessere Wahl, weil die Regel dann erhalten bleibt.')) return;
      busy(del, () =>
        store.mutate((data) => {
          const i = data.rules.rules.findIndex((x) => x.id === id);
          const [before] = data.rules.rules.splice(i, 1);
          logRuleChange(data, 'gelöscht', before, null);
        }, 'Regel gelöscht'),
      ).then(() => {
        dlg.close();
        render();
      }, () => {});
    };
}

// ---------- Journal ----------

function viewJournal() {
  const d = store.data;
  const entries = [...d.journal.entries].sort((a, b) => (b.at || b.date).localeCompare(a.at || a.date));
  const filter = sessionStorage.getItem('journalFilter') || 'all';
  const shown = entries.filter((e) => filter === 'all' || e.kind === filter);
  const label = { trade: 'Trade', dividend: 'Dividende', rule_change: 'Regel', correction: 'Korrektur', depot_change: 'Depot', note: 'Notiz', thesis_check: 'Thesen-Check', signal_snooze: 'Signal' };
  main.innerHTML = `
    <section class="card">
      <div class="row-between"><h2>Journal</h2><div><button class="btn small" id="div">Dividende erfassen</button> <button class="btn primary small" id="trade">Trade erfassen</button></div></div>
      <div class="filters">${[['all', 'Alle'], ['trade', 'Trades'], ['dividend', 'Dividenden'], ['rule_change', 'Regeländerungen'], ['correction', 'Korrekturen'], ['thesis_check', 'Thesen-Checks'], ['signal_snooze', 'Zurückgestellt']].map(([k, l]) => `<button class="btn small ${filter === k ? 'primary' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
      ${
        shown.length
          ? `<ul class="journal">${shown
              .map((e) => {
                let body = '';
                if (e.kind === 'trade')
                  body = `<strong>${e.side === 'buy' ? 'Kauf' : 'Verkauf'} ${num(e.shares, e.shares % 1 ? 4 : 0)} ${esc(e.symbol)}</strong> zu ${num(e.price)} ${esc(e.currency)} · CHF ${chf(e.amountChf)}
                  ${typeof e.realizedChf === 'number' ? ` · realisiert <span class="${cls(e.realizedChf)}">CHF ${chf(e.realizedChf)}</span>${e.realizedBasis === 'start' ? ' <small class="muted">(ab Startkurs)</small>' : ''}` : ''}${typeof e.cashAfterChf === 'number' ? ` <small class="muted">· Barbestand danach CHF ${chf(e.cashAfterChf)}</small>` : ''}${typeof e.reinvestedChf === 'number' ? ` <small class="muted">· davon Dividenden reinvestiert CHF ${chf(e.reinvestedChf)}</small>` : ''}
                  ${e.ruleBreak ? ' <span class="chip st-triggered">Regelbruch</span>' : ` <span class="chip st-none">Regel: ${esc(e.ruleText || '')}</span>`}${e.checklistMissing?.length ? ` <span class="chip warn">Checkliste unvollständig</span>` : ''}
                  <br><small class="muted">These gültig: ${esc(e.checklist?.thesisValid || '–')} · Ausstieg: ${esc(e.checklist?.exitPlan || '–')} · Stimmung: ${esc(e.checklist?.mood || '–')} · Grund: ${esc(e.checklist?.reason || '–')}</small>`;
                else if (e.kind === 'dividend')
                  body = `<strong>Dividende${e.symbol ? ` ${esc(e.symbol)}` : ''}</strong> CHF ${chf(e.netChf, 2)} netto${typeof e.withholdingChf === 'number' && e.withholdingChf ? ` <small class="muted">(Quellensteuer CHF ${chf(e.withholdingChf, 2)})</small>` : ''}${typeof e.cashAfterChf === 'number' ? ` <small class="muted">· Barbestand danach CHF ${chf(e.cashAfterChf)}</small>` : ''}${e.note ? `<br><small class="muted">${esc(e.note)}</small>` : ''}`;
                else if (e.kind === 'depot_change') body = `Depot ${esc(e.action)}: <strong>${esc(e.summary)}</strong>`;
                else if (e.kind === 'rule_change') body = `Regel ${esc(e.action)}: ${esc(e.summary)}`;
                else if (e.kind === 'thesis_check') body = `Thesen-Check <strong>${esc(e.symbol)}</strong>: ${esc(THESIS_VERDICTS[e.verdict] || e.verdict)}${e.note ? ` · ${esc(e.note)}` : ''}${e.secondDelay ? ' · <span class="neg">zum zweiten Mal verzögert</span>' : ''}`;
                else if (e.kind === 'signal_snooze') body = `<strong>${esc(e.symbol)}</strong> ${esc(ACTION_LABELS[e.action] || e.action || '')} ${esc(snoozeSummary(e))}<br><small class="muted">${esc(e.text || '')}${e.note ? ` · ${esc(e.note)}` : ''}</small>`;
                else if (e.kind === 'correction') body = `Korrektur <strong>${esc(e.symbol)}</strong>: ${esc(e.reason)}${e.after ? ` · neu ${e.after.shares == null ? '? ' : num(e.after.shares, 0)} Stück, Einstand ${num(e.after.costPrice)}` : ' · Position entfernt'}`;
                else body = esc(e.text || '');
                if (multiDepot() && e.depotId) body += ` <span class="chip">${esc(depotName(e.depotId))}</span>`;
                return `<li><span class="when">${date(e.date)}</span><span class="chip">${label[e.kind] || e.kind}</span><div>${body}</div></li>`;
              })
              .join('')}</ul>`
          : '<p class="muted">Noch keine Einträge.</p>'
      }
    </section>`;
  document.getElementById('trade').onclick = () => openTradeForm(null);
  document.getElementById('div').onclick = () => openDividendForm(null);
  main.querySelectorAll('[data-f]').forEach(
    (b) =>
      (b.onclick = () => {
        sessionStorage.setItem('journalFilter', b.dataset.f);
        viewJournal();
      }),
  );
}

// ---------- Auswertung ----------

function viewStats() {
  const d = store.data;
  const months = ruleAdherence(d.journal);
  const total = months.reduce((a, m) => ({ trades: a.trades + m.trades, withRule: a.withRule + m.withRule }), { trades: 0, withRule: 0 });
  main.innerHTML = `
    <section class="kpis">
      <div class="kpi"><span>Regeltreue gesamt</span><strong>${total.trades ? pct((total.withRule / total.trades) * 100, false) : '–'}</strong><small>${total.withRule} von ${total.trades} Trades mit Regel</small></div>
    </section>
    <section class="card">
      <h2>Regeltreue pro Monat</h2>
      ${
        months.length
          ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Monat</th><th class="r">Trades</th><th class="r">mit Regel</th><th class="r">Regeltreue</th><th class="r">Realisiert mit Regel</th><th class="r">Realisiert spontan</th></tr></thead><tbody>
        ${months.map((m) => `<tr><td>${esc(m.month)}</td><td class="r">${m.trades}</td><td class="r">${m.withRule}</td><td class="r">${pct(m.pct, false)}</td><td class="r ${cls(m.realizedRuleChf)}">CHF ${chf(m.realizedRuleChf)}</td><td class="r ${cls(m.realizedSpontChf)}">CHF ${chf(m.realizedSpontChf)}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="muted small">Realisiert = Gewinn oder Verlust aus Verkäufen in CHF, getrennt nach Trades mit und ohne Regel.</p>`
          : '<p class="muted">Noch keine Trades erfasst.</p>'
      }
    </section>`;
}

// ---------- Übertragung von einem anderen Gerät ----------

async function applyTransfer(payload) {
  const got = [];
  // Schlüssel eines anderen Depots nicht unter diesem speichern
  if (payload.gh?.token && !sameRepo(payload.gh, loadSettings()))
    return toast(`Dieser QR-Code gehört zu ${payload.gh.owner}/${payload.gh.repo}. Bitte zuerst auf diesem Gerät den Link zu diesem Depot öffnen und dort scannen.`, 'err');
  if (payload.gh?.token) {
    try {
      await new Repo({ ...loadSettings(), ...payload.gh }).headSha();
    } catch (err) {
      return toast(`GitHub-Zugang funktioniert nicht: ${err.message}`, 'err');
    }
    saveSettings({ ...loadSettings(), ...payload.gh });
    got.push('GitHub-Zugang');
  }
  if (payload.claude?.apiKey) {
    saveClaudeSettings({ ...loadClaudeSettings(), ...payload.claude });
    got.push('Claude-Schlüssel');
  }
  if (!got.length) return toast('Der QR-Code enthielt keine Schlüssel.', 'err');
  toast(`Übernommen: ${got.join(' und ')}`);
  if (payload.gh) await loadData();
  location.hash = '#/';
  render();
}

// ---------- Einstellungen ----------

function viewSettings() {
  const s = loadSettings();
  main.innerHTML = `
    <section class="card scancard">
      <div class="row-between"><div><h2>Schlüssel vom Computer holen</h2><p class="muted">Am Computer unter ⚙︎ «Auf ein anderes Gerät übertragen» den QR-Code anzeigen, dann hier scannen. Die Kamera öffnet sich direkt in der App, du brauchst keine andere App.</p></div>
      <button class="btn primary" id="tscan2">QR-Code scannen</button></div>
    </section>
    <section class="card">
      <h2>Verbindung zum Daten-Repository</h2>
      <p class="muted">Der Zugriffsschlüssel wird nur in diesem Browser gespeichert und nur an GitHub geschickt. Auf einem fremden Gerät nach Gebrauch «Schlüssel vergessen» wählen.</p>
      ${profile.linked ? `<p class="note">Konto und Repository kommen aus dem Link. Die Schlüssel gelten nur für das Depot ${esc(profile.label)}, nicht für andere Depots in diesem Browser.</p>` : ''}
      <form class="form" id="f">
        <div class="grid2">
          <label>GitHub-Konto<input name="owner" required value="${esc(s.owner)}" ${profile.linked ? 'readonly' : ''}></label>
          <label>Daten-Repository<input name="repo" required value="${esc(s.repo)}" ${profile.linked ? 'readonly' : ''}></label>
        </div>
        <label>Zugriffsschlüssel (fine-grained token)<input name="token" type="password" autocomplete="off" placeholder="${s.token ? 'gespeichert, zum Ändern neu eingeben' : 'github_pat_…'}"></label>
        <p class="row-between"><button type="button" class="btn danger" id="forget">Schlüssel vergessen</button><button class="btn primary">Speichern und verbinden</button></p>
      </form>
    </section>
    ${store.data ? `<section class="card">
      <h2>Push-Meldungen</h2>
      <p class="muted">Der Prüflauf läuft Montag bis Freitag um ${runTimeLocal()} (nach Börsenschluss in New York). Die Push-Meldung kommt am nächsten Tag um 12:00 Uhr Zürcher Zeit, also Dienstag bis Samstag. Verspätet sich der Lauf über Mittag hinaus, kommt sie sofort nach dem Lauf. Ein Lauf, den du von Hand startest, meldet sich sofort. Ohne Tagesbericht kommt eine Meldung nur, wenn eine Regel neu auslöst.</p>
      <label class="inline"><input type="checkbox" id="daily" ${store.data.rules.notify?.dailyReport ? 'checked' : ''}> Tagesbericht: nach jedem Prüflauf eine kurze Meldung, auch wenn nichts ausgelöst hat</label>
      <p class="muted small">Die Meldung enthält keine Beträge, nur Anzahl Titel, Signale und die Tagesveränderung in Prozent. Gilt ab dem nächsten Prüflauf.</p>
    </section>` : ''}
    <section class="card" id="chatsettings"></section>
    <section class="card">
      <h2>Auf ein anderes Gerät übertragen</h2>
      <p class="muted">Überträgt die Schlüssel per QR-Code, ohne Abtippen und ohne fremden Server. Der QR-Code ist verschlüsselt; auf dem anderen Gerät tippst du zusätzlich einen Code ein, der nur hier auf dem Bildschirm steht.</p>
      ${profile.linked ? `<p class="note">Auf dem anderen Gerät zuerst den Link zum Depot ${esc(profile.label)} öffnen und dort scannen.</p>` : ''}
      <form class="form" id="tf">
        <label class="inline"><input type="checkbox" name="gh" ${s.token ? 'checked' : 'disabled'}> Zugang zum Daten-Repository (GitHub)</label>
        <label class="inline"><input type="checkbox" name="claude" ${loadClaudeSettings().apiKey ? 'checked' : 'disabled'}> Claude-Schlüssel für den Chat</label>
        <p class="row-between"><button type="button" class="btn" id="tscan">Hier einen QR-Code scannen</button><button class="btn primary">QR-Code anzeigen</button></p>
      </form>
    </section>
    <section class="card">
      <h2>Über diese Version</h2>
      <p class="muted">MarketApp Version 1.2. Die App entscheidet nichts und gibt keine Anlageempfehlung; sie zeigt nur, was deine eigenen Regeln verlangen.</p>
    </section>`;
  viewChatSettings(document.getElementById('chatsettings'));
  const daily = document.getElementById('daily');
  if (daily)
    daily.onchange = () =>
      busy(null, () =>
        store.mutate((data) => {
          data.rules.notify = { ...(data.rules.notify || {}), dailyReport: daily.checked };
        }, `Tagesbericht ${daily.checked ? 'ein' : 'aus'}`),
      ).then(
        () => toast(daily.checked ? 'Tagesbericht eingeschaltet. Er kommt nach dem nächsten Prüflauf.' : 'Tagesbericht ausgeschaltet.'),
        () => (daily.checked = !daily.checked),
      );
  document.getElementById('tscan').onclick = () => scanTransfer(applyTransfer);
  document.getElementById('tscan2').onclick = () => scanTransfer(applyTransfer);
  document.getElementById('tf').onsubmit = (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const payload = {};
    const labels = [];
    const cur = loadSettings();
    if (f.gh && cur.token) {
      payload.gh = { owner: cur.owner, repo: cur.repo, branch: cur.branch, token: cur.token };
      labels.push('GitHub-Zugang');
    }
    const cl = loadClaudeSettings();
    if (f.claude && cl.apiKey) {
      payload.claude = { apiKey: cl.apiKey, model: cl.model, maxSearches: cl.maxSearches };
      labels.push('Claude-Schlüssel');
    }
    if (!labels.length) return toast('Nichts ausgewählt.', 'err');
    showTransfer(payload, labels).catch((err) => toast(err.message, 'err'));
  };
  const form = document.getElementById('f');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = formData(form);
    const next = { ...s, owner: f.owner, repo: f.repo, token: f.token || s.token };
    if (!next.token) return toast('Bitte den Zugriffsschlüssel eingeben.', 'err');
    try {
      await new Repo(next).headSha();
    } catch (err) {
      return toast(`Verbindung fehlgeschlagen: ${err.message}`, 'err');
    }
    saveSettings(next);
    toast('Verbunden');
    await loadData();
    location.hash = '#/';
    render();
  };
  document.getElementById('forget').onclick = () => {
    clearSettings();
    store.data = null;
    toast('Schlüssel aus diesem Browser gelöscht');
    viewSettings();
  };
}
