#!/usr/bin/env node
// Täglicher Prüflauf. Läuft als GitHub Action im privaten Daten-Repository:
//   node app/check/run.mjs --data .
// Holt Schlusskurse und Wechselkurse, berechnet Kennzahlen, prüft die Regeln,
// schreibt prices/latest.json, signals.json und state.json und schickt bei neu
// ausgelösten Regeln eine Push-Meldung über ntfy (ohne Beträge).
//
// Umgebungsvariablen:
//   NTFY_TOPIC    Kanalname bei ntfy (ohne Angabe: keine Meldung)
//   NTFY_SERVER   Standard https://ntfy.sh
//   APP_URL       Link, der in der Meldung geöffnet wird
//   PRICE_SOURCE  yahoo (Standard) oder fixture (Tests, mit FIXTURE_FILE)
//   RUN_DATE      Stichtag YYYY-MM-DD (nur für Tests)
//   NOTIFY_NOW    1 = Meldung sofort senden (manueller Lauf). Sonst kommt sie um 12:00 Uhr Zürich:
//                 Läufe in der Nacht planen sie bei ntfy für den Mittag ein, verspätete Läufe
//                 zwischen 12 und 22 Uhr senden sofort.
//   NOW           Zeitpunkt ISO (nur für Tests)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { computeIndicators, highSince, dividendIndicators } from '../js/engine/indicators.js';
import { evaluate, updateSnoozes, RULE_TYPES, ACTION_LABELS } from '../js/engine/rules.js';
import { normalizeDepot, posKey, fillStartPrices, basisMap, basisOf } from '../js/engine/portfolio.js';

const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const DATA = argVal('--data', '.');
const DRY = args.includes('--dry-run');

async function readJson(rel, fallback) {
  try {
    return JSON.parse(await readFile(join(DATA, rel), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw new Error(`${rel}: ${e.message}`);
  }
}

async function writeJson(rel, obj) {
  const path = join(DATA, rel);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(obj, null, 2) + '\n');
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function main() {
  const sourceName = process.env.PRICE_SOURCE || 'yahoo';
  const source = await import(`./sources/${sourceName}.mjs`);
  const today = process.env.RUN_DATE || new Date().toISOString().slice(0, 10);

  let depot = normalizeDepot(await readJson('depot.json'));
  const watchlist = await readJson('watchlist.json', { items: [] });
  const rules = await readJson('rules.json', { rules: [] });
  const journal = await readJson('journal.json', { entries: [] });
  const state = await readJson('state.json', { highSinceBuy: {}, lastTriggered: [] });
  const previous = await readJson('prices/latest.json', { quotes: {}, fx: {} });

  const instruments = new Map();
  for (const p of depot.positions) if (!instruments.has(p.symbol)) instruments.set(p.symbol, { symbol: p.symbol, yahoo: p.yahoo || p.symbol, currency: p.currency, openedAt: p.openedAt || null, held: true, specialDividends: p.specialDividends });
  for (const w of watchlist.items || []) if (!instruments.has(w.symbol)) instruments.set(w.symbol, { symbol: w.symbol, yahoo: w.yahoo || w.symbol, currency: w.currency, held: false, specialDividends: w.specialDividends });

  const problems = [];
  const quotes = {};
  const seriesBySymbol = {};
  await mapLimit([...instruments.values()], 4, async (ins) => {
    try {
      const { currency, series, dividends } = await source.fetchDaily(ins.yahoo);
      const ind = { ...computeIndicators(series), ...(dividendIndicators(series, dividends, ins.specialDividends) || {}) };
      seriesBySymbol[ins.symbol] = series;
      quotes[ins.symbol] = { yahoo: ins.yahoo, currency, ...ind, stale: false };
      if (ins.currency && currency && ins.currency !== currency) {
        problems.push(`${ins.symbol} (${ins.yahoo}): Kursquelle liefert ${currency}, erfasst ist ${ins.currency}. Börsenkürzel prüfen.`);
      }
    } catch (e) {
      problems.push(`${ins.symbol} (${ins.yahoo}): ${e.message}`);
      if (previous.quotes?.[ins.symbol]) quotes[ins.symbol] = { ...previous.quotes[ins.symbol], stale: true };
    }
  });

  const currencies = new Set([...instruments.values()].map((i) => i.currency).filter(Boolean));
  const fx = { CHF: 1 };
  for (const cur of currencies) {
    if (cur === 'CHF') continue;
    try {
      fx[cur] = await source.fetchFxToChf(cur);
    } catch (e) {
      problems.push(`Wechselkurs ${cur}/CHF: ${e.message}`);
      if (previous.fx?.[cur]) fx[cur] = previous.fx[cur];
    }
  }

  // Fehlende Startkurse (neue Positionen) mit dem heutigen Schlusskurs setzen.
  const filled = fillStartPrices(depot, { quotes: Object.fromEntries(Object.entries(quotes).filter(([, q]) => !q.stale)), fx });
  if (filled.changed.length) {
    depot = filled.depot;
    await writeJson('depot.json', { ...depot, updatedAt: new Date().toISOString() });
    console.log(`Startkurs gesetzt: ${filled.changed.join(', ')}`);
  }

  // Höchstkurs seit Kauf bzw. Stichtag (je nach Basis des Depots) für den Trailing-Stop nachführen
  const highSinceBuy = {};
  const bm = basisMap(depot.depots);
  // Schlüssel «Depot/Titel»; ältere Zustände mit nur «Titel» werden übernommen.
  for (const p of depot.positions) {
    const key = posKey(p);
    const q = quotes[p.symbol];
    const prev = state.highSinceBuy?.[key] ?? state.highSinceBuy?.[p.symbol];
    const since = basisOf(p, bm.get(p.depotId)).since || prev?.since || today;
    let high = prev && prev.since === since ? prev.high : null;
    if (high == null && seriesBySymbol[p.symbol]) high = highSince(seriesBySymbol[p.symbol], since);
    if (q?.close != null && !q.stale) high = Math.max(high ?? 0, q.close);
    if (high != null) highSinceBuy[key] = { since, high };
  }

  const prices = { asOf: new Date().toISOString(), source: sourceName, fx, quotes, problems };
  const newState = { ...state, highSinceBuy };
  const result = evaluate({ depot, watchlist, rules, prices, state: newState, journal, today });
  newState.snoozes = updateSnoozes(result.items, journal, quotes, state.snoozes, today);

  // Kaufsignale werden immer gemeldet, auch wenn Budget, Reserve oder Gewicht sie sperren (mit Grund).
  const triggered = result.items.flatMap((it) => it.signals.filter((s) => s.state === 'triggered' && (!s.blockedBy || s.action === 'kauf' || s.action === 'nachkauf')).map((s) => ({ ...s, symbol: it.symbol, depotName: it.depotName })));
  const multi = depot.depots.length > 1;
  // Kaufsignale auf der Warteliste (Kaufbudget) erscheinen im Push nur als Anzahl
  const queued = result.items.flatMap((it) => it.signals.filter((s) => s.state === 'queued'));
  const prevKeys = new Set(state.lastTriggered || []);
  // Nach «wieder melden, wenn es stärker wird» gilt das Signal als neu, auch auf der Warteliste
  const pushKey = (s) => `${s.key}${s.strongerId ? `#s${s.strongerId}` : ''}`;
  const fresh = triggered.filter((s) => !prevKeys.has(pushKey(s)));
  const freshQueuedAll = queued.filter((s) => !prevKeys.has(`${pushKey(s)}#q`));
  const freshStronger = freshQueuedAll.filter((s) => s.strongerId && !prevKeys.has(pushKey(s)));
  const freshQueued = freshQueuedAll.filter((s) => !freshStronger.includes(s));
  newState.lastTriggered = [...triggered.map(pushKey), ...queued.map((s) => `${pushKey(s)}#q`)];
  newState.lastRun = prices.asOf;

  const signals = {
    runAt: prices.asOf,
    runDate: today,
    rulesVersion: rules.updatedAt || null,
    items: result.items,
    depotNotes: result.depotNotes,
    problems,
    newlyTriggered: fresh.map((s) => s.key),
  };

  await writeJson('prices/latest.json', prices);
  await writeJson('signals.json', signals);
  await writeJson('state.json', newState);

  const failedAll = instruments.size > 0 && Object.values(quotes).every((q) => q.stale);
  const lines = fresh.map((s) => `${s.symbol}${multi && s.depotName ? ` (${s.depotName})` : ''}: ${ACTION_LABELS[s.action] || s.action} – ${s.ruleType === 'watchlist_entry' ? 'Einstiegsmarke Watchlist' : RULE_TYPES[s.ruleType]?.label || s.ruleType}${s.strongerId ? ', stärker geworden' : ''}${s.blockedBy ? ` (gesperrt: ${noAmounts(s.blockedBy)})` : ''}`);
  console.log(`Prüflauf ${today}: ${instruments.size} Titel, ${triggered.length} Regeln ausgelöst, davon ${fresh.length} neu.`);
  for (const p of problems) console.log(`Hinweis: ${p}`);
  for (const s of freshStronger) lines.push(`${s.symbol}: ${ACTION_LABELS[s.action] || s.action} – stärker geworden (auf der Warteliste)`);
  if (freshQueued.length) lines.push(`+${freshQueued.length} ${freshQueued.length === 1 ? 'weiteres Kaufsignal' : 'weitere Kaufsignale'} auf der Warteliste (Kaufbudget, Details in der App)`);
  for (const l of lines) console.log(`Neu: ${l}`);

  let message = null;
  const daily = rules.notify?.dailyReport ? dailyReport({ depot, quotes, fx, result, triggered, queued, problems, instruments }) : null;
  if (fresh.length) message = { title: `MarketApp: ${fresh.length === 1 ? '1 Regel' : `${fresh.length} Regeln`} ausgelöst`, body: lines.join('\n') + (daily ? `\n\n${daily}` : ''), tags: 'chart_with_upwards_trend' };
  else if (lines.length) message = { title: `MarketApp: ${freshQueuedAll.length === 1 ? '1 Kaufsignal' : `${freshQueuedAll.length} Kaufsignale`} auf der Warteliste`, body: lines.join('\n') + (daily ? `\n\n${daily}` : ''), tags: 'hourglass' };
  else if (failedAll) message = { title: 'MarketApp: Prüflauf ohne Kurse', body: 'Die Kurse konnten heute nicht geladen werden. Details im Daten-Repository unter Actions.', tags: 'warning' };
  else if (daily) message = { title: `MarketApp: Tagesbericht ${today.split('-').reverse().join('.')}`, body: daily, tags: 'memo' };
  if (message) {
    const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
    message.at = process.env.NOTIFY_NOW === '1' ? null : deliveryTime(now);
    await notify(message);
  }
  return { signals, prices, message };
}

/** Push-Texte enthalten keine Beträge: CHF-Angaben aus Sperrgründen entfernen. */
export function noAmounts(t) {
  return String(t).replace(/,?\s*\(?(verfügbar )?CHF\s*[\d'’.,]+\)?/g, '');
}

/** Kurzer Tagesbericht ohne Beträge: Titel, Signale, Tagesveränderung in %. */
export function dailyReport({ depot, quotes, fx, result, triggered, queued = [], problems, instruments }) {
  const near = result.items.filter((i) => i.status === 'watch' && i.signals.some((s) => s.state === 'near')).length;
  // Tagesveränderung des Depots in % (Wert heute gegen Wert zum Vortagesschluss, in CHF zum heutigen Kurs)
  let now = 0;
  let prev = 0;
  for (const p of depot.positions) {
    const q = quotes[p.symbol];
    const r = p.currency === 'CHF' ? 1 : fx[p.currency];
    if (!q || q.stale || q.close == null || q.prevClose == null || !r || !(p.shares > 0)) continue;
    now += p.shares * q.close * r;
    prev += p.shares * q.prevClose * r;
  }
  const lines = [];
  const chg = prev > 0 ? ((now / prev - 1) * 100).toFixed(1) : null;
  lines.push(`${instruments.size} Titel geprüft${chg != null ? `, Depot heute ${chg > 0 ? '+' : ''}${chg} %` : ''}.`);
  lines.push(triggered.length ? `${triggered.length} ${triggered.length === 1 ? 'Regel ausgelöst' : 'Regeln ausgelöst'} (Details in der App).` : 'Keine Regel ausgelöst. Nichts tun.');
  if (queued.length) lines.push(`${queued.length} ${queued.length === 1 ? 'Kaufsignal' : 'Kaufsignale'} auf der Warteliste.`);
  if (near) lines.push(`${near} ${near === 1 ? 'Titel' : 'Titel'} in der Nähe einer Schwelle.`);
  if (problems.length) lines.push(`${problems.length} ${problems.length === 1 ? 'Hinweis' : 'Hinweise'} zu Kursen (siehe App).`);
  return lines.join('\n');
}

const ZURICH = 'Europe/Zurich';

/** Datum und Stunde in Zürich: { date: 'YYYY-MM-DD', hour, minute } */
export function zurichParts(d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: ZURICH, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, hour: Number(o.hour), minute: Number(o.minute) };
}

/** 12:00 Uhr Zürich am Datum (YYYY-MM-DD) als Date, Winter- und Sommerzeit berücksichtigt. */
export function zurichNoon(date) {
  for (const utcHour of [11, 10]) {
    const d = new Date(`${date}T${String(utcHour).padStart(2, '0')}:00:00Z`);
    if (zurichParts(d).hour === 12) return d;
  }
  throw new Error(`Kein 12-Uhr-Zeitpunkt für ${date}`);
}

/**
 * Wann soll die Meldung ankommen? null = sofort.
 * Vor 12 Uhr: heute 12 Uhr. 12 bis 22 Uhr (verspäteter Lauf): sofort. Ab 22 Uhr: morgen 12 Uhr.
 */
export function deliveryTime(now) {
  const z = zurichParts(now);
  if (z.hour < 12) return zurichNoon(z.date);
  if (z.hour < 22) return null;
  const next = new Date(`${z.date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return zurichNoon(next.toISOString().slice(0, 10));
}

async function notify({ title, body, tags, at }) {
  const topic = process.env.NTFY_TOPIC;
  const when = at ? `geplant für ${zurichParts(at).date} 12:00 Uhr Zürich` : 'sofort';
  if (DRY || !topic) {
    console.log(`(Keine Push-Meldung gesendet${DRY ? ', Testlauf' : ', NTFY_TOPIC fehlt'}; ${when}) ${title}\n${body}`);
    return;
  }
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const headers = { Title: title, Tags: tags };
  if (process.env.APP_URL) headers.Click = process.env.APP_URL;
  // Header müssen ASCII sein; ntfy akzeptiert RFC-2047-kodierte Titel.
  headers.Title = `=?UTF-8?B?${Buffer.from(title).toString('base64')}?=`;
  // Geplante Meldung: ntfy stellt sie zur angegebenen Zeit zu. Gleiche Sequenz-Id pro Mittag,
  // damit ein zweiter Lauf (Reserve) die Meldung ersetzt statt verdoppelt.
  let url = `${server}/${encodeURIComponent(topic)}`;
  if (at) {
    headers.At = String(Math.floor(at.getTime() / 1000));
    url += `/marketapp-${zurichParts(at).date}`;
  }
  const res = await fetch(url, { method: 'POST', headers, body });
  if (!res.ok) console.log(`Push fehlgeschlagen: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
  else console.log(`Push ${when} an ntfy übergeben.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
