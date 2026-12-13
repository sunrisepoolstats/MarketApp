import { store, newId, todayIso } from './store.js';
import { loadSettings, saveSettings, clearSettings, Repo } from './github.js';
import { esc, num, chf, pct, cls, date, dateTime, toast, modal, formData, busy } from './ui.js';
import { valuate, applyTrade, tradesInMonth, ruleAdherence, fxRate } from './engine/portfolio.js';
import { RULE_TYPES, GROUPS, STATUS_LABELS, ACTION_LABELS, describeRule, validateRule, parseSteps } from './engine/rules.js';

const main = document.getElementById('main');
const ROUTES = {
  '': viewOverview,
  watchlist: viewWatchlist,
  regeln: viewRules,
  journal: viewJournal,
  auswertung: viewStats,
  einstellungen: viewSettings,
};

window.addEventListener('hashchange', render);
document.getElementById('reload').addEventListener('click', async () => {
  await loadData(true);
  render();
});

start();

async function start() {
  if (store.configured()) await loadData();
  render();
}

async function loadData(showToast = false) {
  main.innerHTML = '<p class="muted">Lade Daten …</p>';
  try {
    await store.load();
    if (showToast) toast('Daten neu geladen');
  } catch (e) {
    store.data = null;
    store.error = e.message;
  }
}

function route() {
  return location.hash.replace(/^#\/?/, '').split('/')[0];
}

function render() {
  const r = route();
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#/${r}`));
  if (!store.configured() && r !== 'einstellungen') return viewWelcome();
  if (!store.data && r !== 'einstellungen') return viewError();
  (ROUTES[r] || viewOverview)();
}

function viewWelcome() {
  main.innerHTML = `
    <section class="card">
      <h1>Willkommen bei MarketApp</h1>
      <p>Die App ist noch nicht mit deinem privaten Daten-Repository verbunden. Gib einmal pro Gerät deinen Zugriffsschlüssel ein; er bleibt nur in diesem Browser gespeichert.</p>
      <p><a class="btn primary" href="#/einstellungen">Verbindung einrichten</a></p>
      <p class="muted">Wie du den Schlüssel erstellst, steht in der <a href="https://github.com/sunrisepoolstats/MarketApp/blob/main/docs/ANLEITUNG.md" target="_blank" rel="noopener">Anleitung</a>.</p>
    </section>`;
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

function signalsFor(symbol) {
  return store.data.signals?.items?.find((i) => i.symbol === symbol) || null;
}

function statusChip(item) {
  const st = item?.status || 'none';
  if (item?.noPrice) return '<span class="chip warn">kein Kurs</span>';
  return `<span class="chip st-${st}">${esc(STATUS_LABELS[st])}</span>`;
}

function signalList(item) {
  if (!item?.signals?.length) return '<p class="muted">Keine Regel in der Nähe der Auslöseschwelle.</p>';
  return `<ul class="signals">${item.signals
    .map(
      (s) => `<li class="${s.state === 'triggered' && !s.blockedBy ? 'trig' : 'near'}">
        <strong>${esc(ACTION_LABELS[s.action] || s.action)}</strong> · ${esc(s.text)}
        ${s.blockedBy ? `<br><span class="muted">Gesperrt: ${esc(s.blockedBy)}</span>` : ''}
        ${s.state === 'near' ? '<span class="muted"> (in der Nähe)</span>' : ''}
      </li>`,
    )
    .join('')}</ul>`;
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

// ---------- Übersicht ----------

function viewOverview() {
  const d = store.data;
  const v = valuate(d.depot.positions, d.prices.quotes, d.prices.fx);
  const sig = d.signals;
  const rows = [...v.rows].sort((a, b) => (b.valueChf ?? 0) - (a.valueChf ?? 0));
  const triggered = (sig?.items || []).filter((i) => i.status === 'triggered');
  const watching = (sig?.items || []).filter((i) => i.status === 'watch');
  const monthTrades = tradesInMonth(d.journal, todayIso());
  const limitRule = d.rules.rules.find((r) => r.enabled && r.type === 'max_trades_month');

  main.innerHTML = `
    <section class="kpis">
      <div class="kpi"><span>Depotwert</span><strong>CHF ${chf(v.totalChf)}</strong></div>
      <div class="kpi"><span>Gewinn/Verlust</span><strong class="${cls(v.pnlChf)}">CHF ${chf(v.pnlChf)}</strong><small class="${cls(v.pnlChf)}">${pct(v.costTotalChf ? (v.pnlChf / v.costTotalChf) * 100 : null)}</small></div>
      <div class="kpi"><span>Trades diesen Monat</span><strong>${monthTrades}${limitRule ? ` / ${esc(limitRule.params.count)}` : ''}</strong></div>
      <div class="kpi"><span>Letzter Prüflauf</span><strong class="small">${sig ? dateTime(sig.runAt) : 'noch keiner'}</strong></div>
    </section>

    ${!sig ? '<p class="note">Der tägliche Prüflauf hat noch nicht stattgefunden. Kurse und Signale erscheinen nach dem ersten Lauf (siehe Anleitung, Schritt 4).</p>' : ''}
    ${rulesChangedSinceRun() ? '<p class="note">Du hast Regeln geändert. Die Änderungen gelten ab dem nächsten Prüflauf.</p>' : ''}
    ${(sig?.depotNotes || []).map((n) => `<p class="note warn">${esc(n)}</p>`).join('')}
    ${d.rules.rules.filter((r) => r.enabled).length === 0 ? '<p class="note">Noch keine aktiven Regeln. Lege deine Strategie unter <a href="#/regeln">Regeln</a> fest.</p>' : ''}

    <section class="card">
      <h2>Was deine Regeln heute verlangen</h2>
      ${
        triggered.length || watching.length
          ? `<div class="sigcards">${[...triggered, ...watching]
              .map(
                (i) => `<article class="sigcard st-${i.status}">
                  <header><strong>${esc(i.symbol)}</strong> ${statusChip(i)} ${i.kind === 'watch' ? '<span class="chip">Watchlist</span>' : ''}</header>
                  ${signalList(i)}
                  <button class="btn small" data-trade="${esc(i.symbol)}">Trade erfassen</button>
                </article>`,
              )
              .join('')}</div>`
          : `<p class="muted">${sig ? 'Keine Regel ausgelöst. Nichts tun.' : 'Noch keine Signale.'}</p>`
      }
    </section>

    <section class="card">
      <div class="row-between"><h2>Depot</h2><div><button class="btn small" id="addpos">Position erfassen</button> <button class="btn small primary" data-trade="">Trade erfassen</button></div></div>
      <div class="tablewrap"><table class="grid">
        <thead><tr><th>Titel</th><th class="r">Anzahl</th><th class="r">Kurs</th><th class="r">Einstand</th><th class="r">Wert CHF</th><th class="r">G/V %</th><th class="r">G/V CHF</th><th class="r">Gewicht</th><th>Status</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr data-pos="${esc(r.symbol)}" class="click">
              <td><strong>${esc(r.symbol)}</strong><br><small class="muted">${esc(r.name || '')}</small></td>
              <td class="r">${num(r.shares, r.shares % 1 ? 4 : 0)}</td>
              <td class="r">${num(r.price)} <small class="muted">${esc(r.currency)}</small></td>
              <td class="r">${r.costPrice > 0 ? num(r.costPrice) : '<small class="muted">0 (Abspaltung)</small>'}</td>
              <td class="r">${chf(r.valueChf)}</td>
              <td class="r ${cls(r.pnlPct)}">${pct(r.pnlPct)}</td>
              <td class="r ${cls(r.pnlChf)}">${chf(r.pnlChf)}</td>
              <td class="r">${pct(r.weightPct, false)}</td>
              <td>${statusChip(signalsFor(r.symbol))}</td>
            </tr>`,
          )
          .join('')}</tbody>
      </table></div>
      <p class="muted small">Kurse: Tagesschluss ${d.prices.asOf ? `vom Prüflauf ${dateTime(d.prices.asOf)}` : '(noch keine)'}. G/V CHF inklusive Währungseffekt seit Kauf. ${v.missing.length ? `Ohne Kurs: ${esc(v.missing.join(', '))}.` : ''}</p>
      ${(d.prices.problems || []).length ? `<details><summary>Hinweise vom Prüflauf (${d.prices.problems.length})</summary><ul>${d.prices.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>` : ''}
    </section>`;

  main.querySelectorAll('[data-trade]').forEach((b) => (b.onclick = () => openTradeForm(b.dataset.trade || null)));
  main.querySelectorAll('[data-pos]').forEach((tr) => (tr.onclick = () => openPosition(tr.dataset.pos)));
  document.getElementById('addpos').onclick = () => openCorrection(null);
}

function openPosition(symbol) {
  const d = store.data;
  const v = valuate(d.depot.positions, d.prices.quotes, d.prices.fx);
  const r = v.rows.find((x) => x.symbol === symbol);
  const q = d.prices.quotes?.[symbol];
  const hi = d.state?.highSinceBuy?.[symbol];
  const dlg = modal(`
    <h2>${esc(r.symbol)} <small class="muted">${esc(r.name || '')}</small></h2>
    ${statusChip(signalsFor(symbol))}
    ${signalList(signalsFor(symbol))}
    <dl class="facts">
      <dt>Anzahl</dt><dd>${num(r.shares, r.shares % 1 ? 4 : 0)}</dd>
      <dt>Kurs</dt><dd>${num(r.price)} ${esc(r.currency)} ${q?.date ? `<small class="muted">(${date(q.date)}${q.stale ? ', veraltet' : ''})</small>` : ''}</dd>
      <dt>Einstand</dt><dd>${num(r.costPrice)} ${esc(r.currency)} · total CHF ${chf(r.costChf, 2)}</dd>
      <dt>Wert</dt><dd>CHF ${chf(r.valueChf, 2)} (${pct(r.weightPct, false)} des Depots)</dd>
      <dt>G/V</dt><dd class="${cls(r.pnlChf)}">${pct(r.pnlPct)} in ${esc(r.currency)} · CHF ${chf(r.pnlChf, 2)} (${pct(r.pnlPctChf)})</dd>
      <dt>50-/200-Tage-Linie</dt><dd>${num(q?.sma50)} / ${num(q?.sma200)}</dd>
      <dt>52-Wochen-Hoch</dt><dd>${num(q?.high52w)}</dd>
      <dt>Höchstkurs seit Kauf</dt><dd>${hi ? `${num(hi.high)} <small class="muted">(ab ${date(hi.since)})</small>` : '–'}</dd>
      <dt>Kursquelle</dt><dd><code>${esc(r.yahoo)}</code></dd>
      <dt>Bank</dt><dd>${esc(r.broker || '–')}</dd>
      <dt>Gekauft ab</dt><dd>${r.openedAt ? date(r.openedAt) : '–'}</dd>
      ${r.note ? `<dt>Notiz</dt><dd>${esc(r.note)}</dd>` : ''}
    </dl>
    <p><button class="btn primary" data-act="trade">Trade erfassen</button> <button class="btn" data-act="fix">Korrigieren</button></p>`);
  dlg.querySelector('[data-act=trade]').onclick = () => {
    dlg.close();
    openTradeForm(symbol);
  };
  dlg.querySelector('[data-act=fix]').onclick = () => {
    dlg.close();
    openCorrection(symbol);
  };
}

// Manuelle Korrektur (Abspaltung, Split, Gratisaktien, Ersterfassung)
function openCorrection(symbol) {
  const d = store.data;
  const p = symbol ? d.depot.positions.find((x) => x.symbol === symbol) : null;
  const dlg = modal(`
    <h2>${p ? `${esc(p.symbol)} korrigieren` : 'Position erfassen'}</h2>
    <p class="muted">Nur für Ereignisse ohne eigenen Trade: Ersterfassung, Abspaltung, Aktiensplit, Gratisaktien oder Abgleich mit dem Bankauszug. Käufe und Verkäufe bitte als Trade erfassen. Jede Korrektur wird im Journal festgehalten.</p>
    <form class="form">
      <div class="grid2">
        <label>Kürzel<input name="symbol" required value="${esc(p?.symbol || '')}" ${p ? 'readonly' : ''}></label>
        <label>Kürzel bei Yahoo Finance<input name="yahoo" required value="${esc(p?.yahoo || '')}" placeholder="z.B. BHP.AX"></label>
        <label>Name<input name="name" value="${esc(p?.name || '')}"></label>
        <label>Typ<select name="type">${['Aktie', 'ETF', 'Fonds', 'Andere'].map((t) => `<option ${p?.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Währung<select name="currency">${['USD', 'AUD', 'CAD', 'GBP', 'EUR', 'CHF'].map((c) => `<option ${p?.currency === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Bank<select name="broker">${['', 'Swissquote', 'Migros Bank'].map((b) => `<option ${p?.broker === b ? 'selected' : ''} value="${b}">${b || '–'}</option>`).join('')}</select></label>
        <label>Anzahl<input name="shares" type="number" step="any" min="0" required value="${p?.shares ?? ''}"></label>
        <label>Einstandskurs (Originalwährung)<input name="costPrice" type="number" step="any" min="0" required value="${p?.costPrice ?? ''}"></label>
        <label>Einstand total CHF<input name="costChf" type="number" step="any" min="0" value="${p?.costChf ?? ''}"></label>
        <label>Gekauft ab (für Trailing-Stop)<input name="openedAt" type="date" value="${esc(p?.openedAt || '')}"></label>
      </div>
      <label>Notiz zur Position<input name="note" value="${esc(p?.note || '')}"></label>
      <label>Grund der Korrektur (fürs Journal)<input name="reason" required placeholder="z.B. Aktiensplit 10:1"></label>
      <p class="row-between">
        ${p ? '<button type="button" class="btn danger" data-act="del">Position entfernen</button>' : '<span></span>'}
        <button class="btn primary">Speichern</button>
      </p>
    </form>`, { wide: true });
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const sym = f.symbol.toUpperCase();
    const shares = Number(f.shares);
    const costPrice = Number(f.costPrice);
    const rate = fxRate(d.prices.fx, f.currency);
    const costChf = f.costChf !== '' ? Number(f.costChf) : rate ? Math.round(shares * costPrice * rate * 100) / 100 : 0;
    const after = { symbol: sym, yahoo: f.yahoo, name: f.name, type: f.type, currency: f.currency, broker: f.broker, shares, costPrice, costChf, openedAt: f.openedAt || null, note: f.note };
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const i = data.depot.positions.findIndex((x) => x.symbol === sym);
        const before = i >= 0 ? data.depot.positions[i] : null;
        if (!p && before) throw new Error(`${sym} ist schon im Depot. Bitte die bestehende Position korrigieren.`);
        if (i >= 0) data.depot.positions[i] = { ...before, ...after };
        else data.depot.positions.push(after);
        data.depot.updatedAt = new Date().toISOString();
        data.journal.entries.push({ id: newId('j'), kind: 'correction', date: todayIso(), at: new Date().toISOString(), symbol: sym, reason: f.reason, before, after });
      }, `Korrektur ${sym}: ${f.reason}`),
    ).then(() => {
      dlg.close();
      toast('Gespeichert');
      render();
    }, () => {});
  };
  const del = dlg.querySelector('[data-act=del]');
  if (del)
    del.onclick = () => {
      const reason = form.reason.value.trim();
      if (!reason) return toast('Bitte einen Grund für die Korrektur angeben.', 'err');
      if (!confirm(`${p.symbol} ohne Verkauf aus dem Depot entfernen? Für Verkäufe bitte einen Trade erfassen.`)) return;
      busy(del, () =>
        store.mutate((data) => {
          const i = data.depot.positions.findIndex((x) => x.symbol === p.symbol);
          if (i < 0) return;
          const [before] = data.depot.positions.splice(i, 1);
          data.journal.entries.push({ id: newId('j'), kind: 'correction', date: todayIso(), at: new Date().toISOString(), symbol: p.symbol, reason, before, after: null });
        }, `Position ${p.symbol} entfernt: ${reason}`),
      ).then(() => {
        dlg.close();
        render();
      }, () => {});
    };
}

// ---------- Trade erfassen mit Checkliste ----------

function openTradeForm(symbol) {
  const d = store.data;
  const syms = symbolsAll();
  const dlg = modal(`
    <h2>Trade erfassen</h2>
    <p class="muted">Erfasse den Trade, nachdem du ihn bei der Bank ausgeführt hast. Die Checkliste ist Pflicht; ein Trade ohne auslösende Regel wird als <strong>Regelbruch</strong> markiert.</p>
    <form class="form">
      <fieldset><legend>Trade</legend>
      <div class="grid2">
        <label>Richtung<select name="side"><option value="buy">Kauf</option><option value="sell">Verkauf</option></select></label>
        <label>Titel<select name="symbol">${syms.map((s) => `<option value="${esc(s.symbol)}" ${s.symbol === symbol ? 'selected' : ''}>${esc(s.symbol)}${s.held ? '' : ' (Watchlist)'}</option>`).join('')}<option value="__new">Neuer Titel …</option></select></label>
      </div>
      <div class="grid2 newsym" hidden>
        <label>Kürzel<input name="newSymbol" placeholder="z.B. MSFT"></label>
        <label>Kürzel bei Yahoo Finance<input name="newYahoo" placeholder="z.B. MSFT oder BHP.AX"></label>
        <label>Name<input name="newName"></label>
        <label>Währung<select name="newCurrency">${['USD', 'AUD', 'CAD', 'GBP', 'EUR', 'CHF'].map((c) => `<option>${c}</option>`).join('')}</select></label>
        <label>Typ<select name="newType"><option>Aktie</option><option>ETF</option><option>Fonds</option><option>Andere</option></select></label>
        <label>Bank<select name="newBroker"><option value="">–</option><option>Swissquote</option><option>Migros Bank</option></select></label>
      </div>
      <div class="grid2">
        <label>Datum<input name="date" type="date" required value="${todayIso()}"></label>
        <label>Anzahl<input name="shares" type="number" step="any" min="0" required></label>
        <label><span>Kurs in <span class="cur">–</span></span><input name="price" type="number" step="any" min="0" required></label>
        <label>Wechselkurs zu CHF<input name="fxRate" type="number" step="any" min="0" required></label>
        <label>Gebühren CHF<input name="feesChf" type="number" step="any" min="0" value="0"></label>
        <label>Betrag CHF<output name="amount">–</output></label>
      </div>
      </fieldset>

      <fieldset><legend>Checkliste</legend>
        <label>1. Welche Regel löst diesen Trade aus?<select name="ruleId"></select></label>
        <p class="hint rulehint"></p>
        <label>2. Ist deine These für diesen Titel noch gültig?</label>
        <div class="radios"><label><input type="radio" name="thesisValid" value="ja" required> Ja</label><label><input type="radio" name="thesisValid" value="nein"> Nein</label><label><input type="radio" name="thesisValid" value="unklar"> Unklar</label></div>
        <label>3. Positionsgrösse danach<output name="sizeAfter">–</output></label>
        <label>4. Wo ist dein Ausstieg? (Stop, Ziel oder Bedingung)<input name="exitPlan" required placeholder="z.B. Stop bei 90, Gewinnziel 150"></label>
        <label>5. Wie ist deine Stimmung?<select name="mood" required><option value="">bitte wählen</option>${['ruhig', 'zuversichtlich', 'ungeduldig', 'ängstlich', 'gierig', 'FOMO (Angst, etwas zu verpassen)', 'frustriert'].map((m) => `<option>${m}</option>`).join('')}</select></label>
        <label>6. Grund in einem Satz<input name="reason" required></label>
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
    const pos = d.depot.positions.find((p) => p.symbol === s);
    const wl = (d.watchlist.items || []).find((w) => w.symbol === s);
    const currency = isNew ? el('newCurrency').value : pos?.currency || wl?.currency || 'USD';
    return { s, isNew, pos, wl, currency };
  }

  function refreshRules() {
    const { s, wl } = current();
    const side = el('side').value;
    const groups = side === 'buy' ? ['kauf', 'nachkauf', 'depot'] : ['verkauf', 'depot'];
    const item = signalsFor(s);
    const trig = new Set((item?.signals || []).filter((x) => x.state === 'triggered' && !x.blockedBy).map((x) => x.ruleId));
    const opts = d.rules.rules
      .filter((r) => r.enabled && groups.includes(RULE_TYPES[r.type]?.group) && !RULE_TYPES[r.type]?.constraint && (r.scope.all || r.scope.symbols?.includes(s)))
      .map((r) => ({ id: r.id, label: `${trig.has(r.id) ? '✓ ausgelöst: ' : ''}${describeRule(r)}` }));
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
    const v = valuate(d.depot.positions, d.prices.quotes, d.prices.fx);
    const total = v.totalChf;
    const cur = v.rows.find((r) => r.symbol === s)?.valueChf || 0;
    const side = el('side').value;
    const after = side === 'buy' ? cur + amount : Math.max(cur - amount, 0);
    const newTotal = side === 'buy' ? total + amount : total;
    const w = newTotal ? (after / newTotal) * 100 : 0;
    el('sizeAfter').value = amount ? `CHF ${chf(after)} · ${pct(w, false)} des Depots (heute ${pct(newTotal ? (cur / total) * 100 : 0, false)})` : '–';

    const warns = [];
    if (!el('ruleId').value) warns.push('Keine auslösende Regel: der Trade wird als <strong>Regelbruch</strong> markiert.');
    const mw = d.rules.rules.find((r) => r.enabled && r.type === 'max_weight' && (r.scope.all || r.scope.symbols?.includes(s)));
    if (mw && side === 'buy' && w > Number(mw.params.pct)) warns.push(`Die Position wäre danach ${pct(w, false)} des Depots, deine Grenze ist ${esc(mw.params.pct)} %.`);
    const lim = d.rules.rules.find((r) => r.enabled && r.type === 'max_trades_month');
    const mt = tradesInMonth(d.journal, el('date').value || todayIso());
    if (lim && mt >= Number(lim.params.count)) warns.push(`Du hast diesen Monat schon ${mt} Trades erfasst (Grenze ${esc(lim.params.count)}).`);
    if (side === 'buy' && form.querySelector('[name=thesisValid]:checked')?.value === 'nein') warns.push('Du kaufst, obwohl die These nicht mehr gilt.');
    if (side === 'sell' && pos && qty > pos.shares) warns.push(`Es sind nur ${num(pos.shares, 0)} Stück im Depot.`);
    if (['gierig', 'FOMO (Angst, etwas zu verpassen)', 'frustriert'].includes(el('mood').value)) warns.push('Deine Stimmung spricht für eine Nacht Abstand, bevor du handelst.');
    form.querySelector('.warnings').innerHTML = warns.map((w) => `<p class="note warn">${w}</p>`).join('');
  }

  ['price', 'fxRate'].forEach((n) => el(n).addEventListener('input', () => (el(n).dataset.touched = '1')));
  form.addEventListener('input', (e) => {
    if (['symbol', 'side', 'newSymbol'].includes(e.target.name)) {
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
    const trade = {
      side: f.side,
      symbol: s,
      shares: Number(f.shares),
      price: Number(f.price),
      fxRate: Number(f.fxRate),
      feesChf: Number(f.feesChf) || 0,
      date: f.date,
      meta: isNew ? { yahoo: f.newYahoo || s, name: f.newName, currency, type: f.newType, broker: f.newBroker } : undefined,
    };
    const rule = d.rules.rules.find((r) => r.id === f.ruleId);
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const wl = (data.watchlist.items || []).find((w) => w.symbol === s);
        if (!isNew && !data.depot.positions.some((p) => p.symbol === s) && wl) trade.meta = { yahoo: wl.yahoo, name: wl.name, currency: wl.currency, type: wl.type || 'Aktie' };
        const { depot, realizedChf } = applyTrade(data.depot, trade);
        data.depot = { ...depot, updatedAt: new Date().toISOString() };
        if (f.side === 'buy' && wl) data.watchlist.items = data.watchlist.items.filter((w) => w.symbol !== s);
        data.journal.entries.push({
          id: newId('t'),
          kind: 'trade',
          date: f.date,
          at: new Date().toISOString(),
          side: f.side,
          symbol: s,
          shares: trade.shares,
          price: trade.price,
          currency,
          fxRate: trade.fxRate,
          feesChf: trade.feesChf,
          amountChf: Math.round(trade.shares * trade.price * trade.fxRate * 100) / 100,
          realizedChf,
          ruleId: f.ruleId || null,
          ruleText: f.ruleId ? (rule ? describeRule(rule) : 'Watchlist-Einstiegsmarke') : null,
          ruleBreak: !f.ruleId,
          checklist: { thesisValid: f.thesisValid, sizeAfter: form.elements.sizeAfter.value, exitPlan: f.exitPlan, mood: f.mood, reason: f.reason },
        });
      }, `Trade: ${f.side === 'buy' ? 'Kauf' : 'Verkauf'} ${s}`),
    ).then(() => {
      dlg.close();
      toast(f.ruleId ? 'Trade gespeichert' : 'Trade gespeichert und als Regelbruch markiert', f.ruleId ? 'ok' : 'warn');
      render();
    }, () => {});
  };
}

// ---------- Watchlist ----------

function viewWatchlist() {
  const d = store.data;
  const items = d.watchlist.items || [];
  main.innerHTML = `
    <section class="card">
      <div class="row-between"><h2>Watchlist</h2><button class="btn primary small" id="add">Titel hinzufügen</button></div>
      <p class="muted">Titel, die du noch nicht besitzt. Erreicht der Kurs deine Einstiegsmarke, meldet sich die App. Kauf-Regeln mit «alle Titel» gelten auch hier.</p>
      ${
        items.length
          ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Titel</th><th class="r">Kurs</th><th class="r">Einstiegsmarke</th><th class="r">Abstand</th><th>Kaufgrund</th><th>Status</th></tr></thead><tbody>
        ${items
          .map((w) => {
            const q = d.prices.quotes?.[w.symbol];
            const dist = q?.close && w.entryPrice ? (q.close / w.entryPrice - 1) * 100 : null;
            return `<tr class="click" data-sym="${esc(w.symbol)}"><td><strong>${esc(w.symbol)}</strong><br><small class="muted">${esc(w.name || '')}</small></td>
            <td class="r">${num(q?.close)} <small class="muted">${esc(w.currency)}</small></td><td class="r">${w.entryPrice ? num(Number(w.entryPrice)) : '–'}</td><td class="r">${pct(dist)}</td>
            <td>${esc(w.reason || '')}</td><td>${statusChip(signalsFor(w.symbol))}</td></tr>`;
          })
          .join('')}</tbody></table></div>`
          : '<p class="muted">Noch keine Titel auf der Watchlist.</p>'
      }
    </section>`;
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
      </div>
      <label>Kaufgrund / These<textarea name="reason" rows="3" required>${esc(w?.reason || '')}</textarea></label>
      <p class="row-between">${w ? '<button type="button" class="btn danger" data-act="del">Entfernen</button>' : '<span></span>'}<button class="btn primary">Speichern</button></p>
    </form>`);
  const form = dlg.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const sym = f.symbol.toUpperCase();
    const item = { symbol: sym, yahoo: f.yahoo || sym, name: f.name, currency: f.currency, type: f.type, entryPrice: f.entryPrice ? Number(f.entryPrice) : null, reason: f.reason, addedAt: w?.addedAt || todayIso() };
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
                <div class="grow"><strong>${esc(RULE_TYPES[r.type].label)}</strong><br>${esc(describeRule(r))}${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ''}</div>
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
  data.journal.entries.push({ id: newId('j'), kind: 'rule_change', date: todayIso(), at: now, action, ruleId: (after || before).id, summary: describeRule(after || before), before: before || null, after: after || null });
}

function paramInput(p, value) {
  const v = value ?? p.default ?? '';
  if (p.type === 'select') return `<label>${esc(p.label)}<select name="p_${p.key}">${p.options.map(([k, l]) => `<option value="${esc(k)}" ${String(v) === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  if (p.type === 'steps') return `<label>${esc(p.label)}<input name="p_${p.key}" value="${esc(Array.isArray(v) ? v.join(', ') : v)}"></label>`;
  return `<label>${esc(p.label)}<input name="p_${p.key}" type="number" step="${p.step || 'any'}" ${p.min != null ? `min="${p.min}"` : ''} ${p.max != null ? `max="${p.max}"` : ''} value="${esc(v)}"></label>`;
}

function openRule(id) {
  const d = store.data;
  const r = id ? d.rules.rules.find((x) => x.id === id) : null;
  const typeOpts = Object.entries(GROUPS)
    .map(([g, gl]) => `<optgroup label="${gl}">${Object.entries(RULE_TYPES).filter(([, t]) => t.group === g).map(([k, t]) => `<option value="${k}" ${r?.type === k ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</optgroup>`)
    .join('');
  const syms = symbolsAll();
  const dlg = modal(`
    <h2>${r ? 'Regel bearbeiten' : 'Neue Regel'}</h2>
    <form class="form">
      <label>Regeltyp<select name="type" ${r ? 'disabled' : ''}>${typeOpts}</select></label>
      <p class="hint typehelp"></p>
      <div class="params grid2"></div>
      <fieldset><legend>Gilt für</legend>
        <div class="radios"><label><input type="radio" name="scopeAll" value="all" ${!r || r.scope.all ? 'checked' : ''}> alle Titel</label><label><input type="radio" name="scopeAll" value="some" ${r && !r.scope.all ? 'checked' : ''}> ausgewählte Titel</label></div>
        <div class="symbols">${syms.map((s) => `<label class="tag"><input type="checkbox" data-multi="1" name="symbols" value="${esc(s.symbol)}" ${r?.scope.symbols?.includes(s.symbol) ? 'checked' : ''}> ${esc(s.symbol)}</label>`).join('')}</div>
      </fieldset>
      <label>Begründung (warum diese Regel?)<textarea name="note" rows="2">${esc(r?.note || '')}</textarea></label>
      <div class="errors"></div>
      <p class="row-between">${r ? '<button type="button" class="btn danger" data-act="del">Löschen</button>' : '<span></span>'}<button class="btn primary">Speichern</button></p>
    </form>`, { wide: true });
  const form = dlg.querySelector('form');
  const typeSel = form.elements.type;
  const drawParams = () => {
    const t = RULE_TYPES[typeSel.value];
    form.querySelector('.typehelp').textContent = t.help;
    form.querySelector('.params').innerHTML = t.params.map((p) => paramInput(p, r && r.type === typeSel.value ? r.params[p.key] : undefined)).join('');
    if (t.needsSymbols) form.querySelector('[name=scopeAll][value=some]').checked = true;
    else if (!r) form.querySelector('[name=scopeAll][value=all]').checked = true;
    drawScope();
  };
  const drawScope = () => (form.querySelector('.symbols').hidden = form.querySelector('[name=scopeAll]:checked').value === 'all');
  typeSel.onchange = drawParams;
  form.querySelectorAll('[name=scopeAll]').forEach((x) => (x.onchange = drawScope));
  drawParams();

  form.onsubmit = (e) => {
    e.preventDefault();
    const f = formData(form);
    const type = typeSel.value;
    const def = RULE_TYPES[type];
    const params = {};
    for (const p of def.params) {
      const raw = f[`p_${p.key}`];
      params[p.key] = p.type === 'number' ? (raw === '' ? null : Number(raw)) : p.type === 'steps' ? parseSteps(raw) : raw;
    }
    const now = new Date().toISOString();
    const rule = {
      id: r?.id || newId('r'),
      type,
      enabled: r ? r.enabled : true,
      scope: f.scopeAll === 'all' ? { all: true } : { symbols: f.symbols || [] },
      params,
      note: f.note,
      createdAt: r?.createdAt || now,
      updatedAt: now,
    };
    const errs = validateRule(rule);
    if (errs.length) {
      form.querySelector('.errors').innerHTML = errs.map((x) => `<p class="note warn">${esc(x)}</p>`).join('');
      return;
    }
    busy(form.querySelector('.primary'), () =>
      store.mutate((data) => {
        const i = data.rules.rules.findIndex((x) => x.id === rule.id);
        const before = i >= 0 ? data.rules.rules[i] : null;
        if (i >= 0) data.rules.rules[i] = rule;
        else data.rules.rules.push(rule);
        logRuleChange(data, before ? 'geändert' : 'neu', before, rule);
      }, `Regel ${r ? 'geändert' : 'neu'}: ${def.label}`),
    ).then(() => {
      dlg.close();
      toast('Regel gespeichert. Sie gilt ab dem nächsten Prüflauf.');
      render();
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
  const label = { trade: 'Trade', rule_change: 'Regel', correction: 'Korrektur', note: 'Notiz' };
  main.innerHTML = `
    <section class="card">
      <div class="row-between"><h2>Journal</h2><button class="btn primary small" id="trade">Trade erfassen</button></div>
      <div class="filters">${[['all', 'Alle'], ['trade', 'Trades'], ['rule_change', 'Regeländerungen'], ['correction', 'Korrekturen']].map(([k, l]) => `<button class="btn small ${filter === k ? 'primary' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
      ${
        shown.length
          ? `<ul class="journal">${shown
              .map((e) => {
                let body = '';
                if (e.kind === 'trade')
                  body = `<strong>${e.side === 'buy' ? 'Kauf' : 'Verkauf'} ${num(e.shares, e.shares % 1 ? 4 : 0)} ${esc(e.symbol)}</strong> zu ${num(e.price)} ${esc(e.currency)} · CHF ${chf(e.amountChf)}
                  ${typeof e.realizedChf === 'number' ? ` · realisiert <span class="${cls(e.realizedChf)}">CHF ${chf(e.realizedChf)}</span>` : ''}
                  ${e.ruleBreak ? ' <span class="chip st-triggered">Regelbruch</span>' : ` <span class="chip st-none">Regel: ${esc(e.ruleText || '')}</span>`}
                  <br><small class="muted">These gültig: ${esc(e.checklist?.thesisValid)} · Ausstieg: ${esc(e.checklist?.exitPlan)} · Stimmung: ${esc(e.checklist?.mood)} · Grund: ${esc(e.checklist?.reason)}</small>`;
                else if (e.kind === 'rule_change') body = `Regel ${esc(e.action)}: ${esc(e.summary)}`;
                else if (e.kind === 'correction') body = `Korrektur <strong>${esc(e.symbol)}</strong>: ${esc(e.reason)}${e.after ? ` · neu ${num(e.after.shares, 0)} Stück, Einstand ${num(e.after.costPrice)}` : ' · Position entfernt'}`;
                else body = esc(e.text || '');
                return `<li><span class="when">${date(e.date)}</span><span class="chip">${label[e.kind] || e.kind}</span><div>${body}</div></li>`;
              })
              .join('')}</ul>`
          : '<p class="muted">Noch keine Einträge.</p>'
      }
    </section>`;
  document.getElementById('trade').onclick = () => openTradeForm(null);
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

// ---------- Einstellungen ----------

function viewSettings() {
  const s = loadSettings();
  main.innerHTML = `
    <section class="card">
      <h2>Verbindung zum Daten-Repository</h2>
      <p class="muted">Der Zugriffsschlüssel wird nur in diesem Browser gespeichert und nur an GitHub geschickt. Auf einem fremden Gerät nach Gebrauch «Schlüssel vergessen» wählen.</p>
      <form class="form" id="f">
        <div class="grid2">
          <label>GitHub-Konto<input name="owner" required value="${esc(s.owner)}"></label>
          <label>Daten-Repository<input name="repo" required value="${esc(s.repo)}"></label>
        </div>
        <label>Zugriffsschlüssel (fine-grained token)<input name="token" type="password" autocomplete="off" placeholder="${s.token ? 'gespeichert, zum Ändern neu eingeben' : 'github_pat_…'}"></label>
        <p class="row-between"><button type="button" class="btn danger" id="forget">Schlüssel vergessen</button><button class="btn primary">Speichern und verbinden</button></p>
      </form>
    </section>
    <section class="card">
      <h2>Über diese Version</h2>
      <p class="muted">MarketApp Version 1. Die App entscheidet nichts und gibt keine Anlageempfehlung; sie zeigt nur, was deine eigenen Regeln verlangen.</p>
    </section>`;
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
