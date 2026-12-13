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

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { computeIndicators, highSince } from '../js/engine/indicators.js';
import { evaluate, RULE_TYPES, ACTION_LABELS } from '../js/engine/rules.js';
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
  for (const p of depot.positions) if (!instruments.has(p.symbol)) instruments.set(p.symbol, { symbol: p.symbol, yahoo: p.yahoo || p.symbol, currency: p.currency, openedAt: p.openedAt || null, held: true });
  for (const w of watchlist.items || []) if (!instruments.has(w.symbol)) instruments.set(w.symbol, { symbol: w.symbol, yahoo: w.yahoo || w.symbol, currency: w.currency, held: false });

  const problems = [];
  const quotes = {};
  const seriesBySymbol = {};
  await mapLimit([...instruments.values()], 4, async (ins) => {
    try {
      const { currency, series } = await source.fetchDaily(ins.yahoo);
      const ind = computeIndicators(series);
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

  const triggered = result.items.flatMap((it) => it.signals.filter((s) => s.state === 'triggered' && !s.blockedBy).map((s) => ({ ...s, symbol: it.symbol, depotName: it.depotName })));
  const multi = depot.depots.length > 1;
  const prevKeys = new Set(state.lastTriggered || []);
  const fresh = triggered.filter((s) => !prevKeys.has(s.key));
  newState.lastTriggered = triggered.map((s) => s.key);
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
  const lines = fresh.map((s) => `${s.symbol}${multi && s.depotName ? ` (${s.depotName})` : ''}: ${ACTION_LABELS[s.action] || s.action} – ${s.ruleType === 'watchlist_entry' ? 'Einstiegsmarke Watchlist' : RULE_TYPES[s.ruleType]?.label || s.ruleType}`);
  console.log(`Prüflauf ${today}: ${instruments.size} Titel, ${triggered.length} Regeln ausgelöst, davon ${fresh.length} neu.`);
  for (const p of problems) console.log(`Hinweis: ${p}`);
  for (const l of lines) console.log(`Neu: ${l}`);

  let message = null;
  if (lines.length) message = { title: `MarketApp: ${lines.length === 1 ? '1 Regel' : `${lines.length} Regeln`} ausgelöst`, body: lines.join('\n'), tags: 'chart_with_upwards_trend' };
  else if (failedAll) message = { title: 'MarketApp: Prüflauf ohne Kurse', body: 'Die Kurse konnten heute nicht geladen werden. Details im Daten-Repository unter Actions.', tags: 'warning' };
  if (message) await notify(message);
  return { signals, prices, message };
}

async function notify({ title, body, tags }) {
  const topic = process.env.NTFY_TOPIC;
  if (DRY || !topic) {
    console.log(`(Keine Push-Meldung gesendet${DRY ? ', Testlauf' : ', NTFY_TOPIC fehlt'}) ${title}\n${body}`);
    return;
  }
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const headers = { Title: title, Tags: tags };
  if (process.env.APP_URL) headers.Click = process.env.APP_URL;
  // Header müssen ASCII sein; ntfy akzeptiert RFC-2047-kodierte Titel.
  headers.Title = `=?UTF-8?B?${Buffer.from(title).toString('base64')}?=`;
  const res = await fetch(`${server}/${encodeURIComponent(topic)}`, { method: 'POST', headers, body });
  if (!res.ok) console.log(`Push fehlgeschlagen: HTTP ${res.status}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
