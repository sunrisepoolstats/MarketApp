#!/usr/bin/env node
// Wöchentliche Websuche: Analysten-Änderungen und wichtige News pro Titel.
// Ergebnis: research/analysts.json im Daten-Repository, Punktwert −2 bis +2 pro Titel
// (für den Faktor «Analysten und News» der Rangliste in der App).
//
// Die Suche läuft als geplante Aufgabe im Claude-Projekt, ohne API-Schlüssel:
//   node check/research.mjs --data ../marketapp-data --plan
//     gibt die Titel dieser Woche mit fertigem Suchauftrag als JSON aus. Ist die letzte Suche jünger
//     als MAX_AGE_DAYS (Standard 4), ist die Liste leer. FORCE=1 plant trotzdem.
//   node app/check/research.mjs --data . --apply ergebnis.json
//     prüft das Ergebnis und schreibt research/analysts.json. Format:
//     { "date": "JJJJ-MM-TT", "model": "…", "items": { "KÜRZEL": { score, analysts, news, summary, sources } } }
//
// Reserve über den API-Schlüssel: node app/check/research.mjs --data .
// Braucht ANTHROPIC_API_KEY. Ohne Schlüssel oder wenn die letzte Suche jünger als
// MAX_AGE_DAYS (Standard 6.5) ist, passiert nichts. FORCE=1 sucht trotzdem.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { valuate, normalizeDepot } from '../js/engine/portfolio.js';
import { rank } from '../js/engine/ranking.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';
// Preise USD pro Million Tokens (Eingabe, Ausgabe) und pro Websuche, für die Kostenschätzung im Log
const PRICES = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] };
const SEARCH_USD = 0.01;
const TINY_CHF = 300;

const SYSTEM = `Du recherchierst für einen Privatanleger in der Schweiz, der seine Aktien nach festen Regeln verwaltet.
Du bewertest nur die Richtung der jüngsten Entwicklung, nicht ob die Aktie an sich gut ist.
Antworte auf Deutsch (Schweizer Schreibweise, ss statt ß).`;

export function prompt(t, today) {
  return `Titel: ${t.name || t.symbol} (Börsenkürzel ${t.yahoo || t.symbol}${t.currency ? `, Handelswährung ${t.currency}` : ''}). Heute ist ${today}.

Suche im Web nach:
1. Änderungen von Analysten in den letzten 3 Monaten: Hoch- oder Herabstufungen, angehobene oder gesenkte Kursziele. Entscheidend ist die Richtung, nicht das Niveau.
2. Wichtige Unternehmensnews der letzten 4 Wochen (Zahlen, Prognosen, Finanzierungen, Kapitalerhöhungen, Projektfortschritte, Produktprobleme, Rechtsfälle, Insiderkäufe oder -verkäufe).

Bei kleinen Firmen ohne Analysten zählen vor allem die News.

Bewerte mit einer ganzen Zahl:
+2 klar positiv (mehrere Hochstufungen oder höhere Kursziele, oder sehr gute News)
+1 eher positiv
 0 neutral, gemischt oder nichts Wesentliches gefunden
-1 eher negativ
-2 klar negativ (Herabstufungen, gesenkte Kursziele, Gewinnwarnung, starke Verwässerung, schwere Probleme)

Gib am Schluss nur einen JSON-Block aus, ohne weiteren Text danach:
{"score": 0, "analysts": "ein Satz zu den Analysten", "news": "ein Satz zu den News", "summary": "höchstens 160 Zeichen", "sources": ["URL", "URL"]}`;
}

/** Letzten JSON-Block aus einem Text lesen und prüfen. */
export function parseResult(text) {
  const t = String(text);
  const end = t.lastIndexOf('}');
  let obj = null;
  // Von hinten den ersten Block suchen, der als JSON mit «score» lesbar ist
  for (let i = t.lastIndexOf('{', end); i >= 0 && !obj; i = t.lastIndexOf('{', i - 1)) {
    try {
      const o = JSON.parse(t.slice(i, end + 1));
      if (o && typeof o === 'object' && 'score' in o) obj = o;
    } catch {}
  }
  if (!obj) throw new Error('Keine gültige Antwort (JSON fehlt)');
  return cleanResult(obj);
}

/** Ein Ergebnis prüfen und auf die gespeicherten Felder kürzen. */
export function cleanResult(obj) {
  if (obj?.score == null || obj.score === '') throw new Error('Punktwert fehlt');
  const score = Math.max(-2, Math.min(2, Math.round(Number(obj.score))));
  if (Number.isNaN(score)) throw new Error('Punktwert fehlt');
  const s = (x, n) => String(x ?? '').trim().slice(0, n);
  return { score, analysts: s(obj.analysts, 300), news: s(obj.news, 300), summary: s(obj.summary, 200), sources: (Array.isArray(obj.sources) ? obj.sources : []).filter((u) => /^https?:\/\//.test(u)).slice(0, 5) };
}

/** Ein Titel: Anfrage mit Websuche, bei pause_turn fortsetzen. Gibt { result, usage } zurück. */
export async function researchOne(client, t, { model = DEFAULT_MODEL, today }) {
  const messages = [{ role: 'user', content: prompt(t, today) }];
  const usage = { input: 0, output: 0, searches: 0 };
  let useFallback = true;
  for (let turn = 0; turn < 4; turn++) {
    const params = {
      model,
      max_tokens: 16000,
      system: SYSTEM,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 4 }],
      messages,
    };
    if (useFallback) Object.assign(params, { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    let res;
    try {
      res = await client.beta.messages.create(params);
    } catch (e) {
      // Ältere Kontos/Modelle ohne Rückfall-Funktion: ohne nochmals versuchen
      if (useFallback && e?.status === 400 && /fallback/i.test(String(e?.message))) {
        useFallback = false;
        turn--;
        continue;
      }
      throw e;
    }
    usage.input += (res.usage?.input_tokens || 0) + (res.usage?.cache_creation_input_tokens || 0) + (res.usage?.cache_read_input_tokens || 0);
    usage.output += res.usage?.output_tokens || 0;
    usage.searches += res.usage?.server_tool_use?.web_search_requests || 0;
    if (res.stop_reason === 'refusal') throw new Error('Anfrage abgelehnt');
    if (res.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: res.content });
      continue;
    }
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return { result: parseResult(text), usage };
  }
  throw new Error('Zu viele Fortsetzungen');
}

/** Titel für die Suche: Positionen (ohne Kleinstpositionen) und Watchlist, je Kürzel einmal. */
export function titlesFor(depot, watchlist, prices) {
  const d = normalizeDepot(depot);
  const v = valuate(d.positions, prices?.quotes || {}, prices?.fx || {}, d.depots);
  const out = new Map();
  for (const r of v.rows) if ((r.valueChf ?? 0) >= TINY_CHF && !out.has(r.symbol)) out.set(r.symbol, { symbol: r.symbol, name: r.name, yahoo: r.yahoo, currency: r.currency });
  for (const w of watchlist?.items || []) if (!out.has(w.symbol)) out.set(w.symbol, { symbol: w.symbol, name: w.name, yahoo: w.yahoo, currency: w.currency });
  return [...out.values()];
}

/**
 * Wählt die Titel, die diese Woche durchsucht werden (spart Kosten):
 * die obersten `top` der Kauf- und der Verkaufsliste, Titel mit einem Kauf-/Verkaufssignal
 * (ausgelöst, Warteliste oder nahe) und Titel, deren letzte Suche `refreshDays` oder älter ist.
 * So hat jeder Titel spätestens nach `refreshDays` Tagen wieder frische Daten.
 * @returns {{ symbol: string, why: string }[]}
 */
export function selectTitles(titles, { ranking, signals, prev, today, top = 6, refreshDays = 28 }) {
  const why = new Map();
  const add = (sym, w) => {
    if (titles.some((t) => t.symbol === sym) && !why.has(sym)) why.set(sym, w);
  };
  for (const it of signals?.items || []) for (const s of it.signals || []) if (['triggered', 'queued', 'near'].includes(s.state) && s.action !== 'pruefen') add(it.symbol, 'Signal');
  (ranking?.buy || []).slice(0, top).forEach((x) => add(x.symbol, 'oben in Kaufliste'));
  (ranking?.sell || []).slice(0, top).forEach((x) => add(x.symbol, 'oben in Verkaufsliste'));
  for (const t of titles) {
    const asOf = prev?.items?.[t.symbol]?.asOf;
    if (!asOf || (Date.parse(today) - Date.parse(asOf)) / 86400000 >= refreshDays - 0.5) add(t.symbol, asOf ? `letzte Suche ${asOf}` : 'noch nie gesucht');
  }
  return [...why].map(([symbol, w]) => ({ symbol, why: w }));
}

export function estimateUsd(model, u) {
  const [pi, po] = PRICES[model] || PRICES[DEFAULT_MODEL];
  return (u.input * pi + u.output * po) / 1e6 + u.searches * SEARCH_USD;
}

/** Daten lesen und die Titel dieser Woche wählen. Gibt { skipped: true, prev } zurück, wenn die letzte Suche noch aktuell ist. */
async function prepare({ dataDir, today, force, maxAgeDays, log }) {
  const read = async (f, fb) => {
    try {
      return JSON.parse(await readFile(join(dataDir, f), 'utf8'));
    } catch {
      return fb;
    }
  };
  const prev = await read('research/analysts.json', { items: {} });
  if (!force && prev.updatedAt && (Date.parse(today) - Date.parse(prev.updatedAt.slice(0, 10))) / 86400000 < maxAgeDays) {
    log(`Websuche: letzte Suche vom ${prev.updatedAt.slice(0, 10)}, noch aktuell. Nichts zu tun.`);
    return { skipped: true, prev };
  }
  const [depot, watchlist, prices, rules, signals, journal, state] = await Promise.all([read('depot.json', { positions: [] }), read('watchlist.json', { items: [] }), read('prices/latest.json', { quotes: {}, fx: {} }), read('rules.json', {}), read('signals.json', { items: [] }), read('journal.json', { entries: [] }), read('state.json', {})]);
  const allTitles = titlesFor(depot, watchlist, prices);
  let ranking = null;
  try {
    ranking = rank({ depot, watchlist, rules, prices, signals, journal, research: prev, state, today });
  } catch (e) {
    log(`Websuche: Rangliste nicht berechenbar (${e.message}), suche alle Titel.`);
  }
  const chosen = ranking || !allTitles.length ? selectTitles(allTitles, { ranking, signals, prev, today, top: rules?.research?.top ?? 6, refreshDays: rules?.research?.refreshDays ?? 28 }) : allTitles.map((t) => ({ symbol: t.symbol, why: 'alle' }));
  const titles = allTitles.filter((t) => chosen.some((c) => c.symbol === t.symbol));
  log(`Websuche: ${titles.length} von ${allTitles.length} Titeln diese Woche: ${chosen.map((c) => `${c.symbol} (${c.why})`).join(', ')}.`);
  return { prev, rules, allTitles, titles };
}

async function save(dataDir, out, allTitles) {
  // Titel, die nicht mehr im Depot oder auf der Watchlist sind, entfernen
  for (const k of Object.keys(out.items)) if (!allTitles.some((t) => t.symbol === k)) delete out.items[k];
  await mkdir(join(dataDir, 'research'), { recursive: true });
  await writeFile(join(dataDir, 'research/analysts.json'), JSON.stringify(out, null, 2) + '\n');
}

/** Suchaufträge dieser Woche für die geplante Aufgabe im Claude-Projekt. */
export async function planResearch({ dataDir, today = new Date().toISOString().slice(0, 10), force = false, maxAgeDays = 4, log = console.error }) {
  const p = await prepare({ dataDir, today, force, maxAgeDays, log });
  if (p.skipped) return { date: today, skipped: true, lastSearch: p.prev.updatedAt.slice(0, 10), titles: [] };
  return { date: today, system: SYSTEM, titles: p.titles.map((t) => ({ symbol: t.symbol, prompt: prompt(t, today) })) };
}

/** Ergebnis der geplanten Aufgabe prüfen und speichern. Ohne einen einzigen gültigen Titel bleibt die Datei unverändert. */
export async function applyResearch({ dataDir, input, now = new Date().toISOString().slice(0, 10), log = console.log }) {
  const { date } = input || {};
  const age = (Date.parse(now) - Date.parse(date)) / 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !(age >= -1 && age <= 3)) throw new Error(`Datum ungültig oder älter als 3 Tage: ${date}`);
  const { prev, allTitles, titles } = await prepare({ dataDir, today: date, force: true, log });
  const given = input.items && typeof input.items === 'object' ? input.items : {};
  const items = { ...(prev.items || {}) };
  const errors = [];
  const searched = [];
  for (const [symbol, raw] of Object.entries(given)) {
    if (!allTitles.some((t) => t.symbol === symbol)) {
      errors.push(`${symbol}: nicht im Depot oder auf der Watchlist`);
      continue;
    }
    try {
      items[symbol] = { ...cleanResult(raw), asOf: date };
      searched.push(symbol);
      log(`${symbol}: ${items[symbol].score > 0 ? '+' : ''}${items[symbol].score} · ${items[symbol].summary}`);
    } catch (e) {
      errors.push(`${symbol}: ${e.message}`);
    }
  }
  for (const t of titles) if (!(t.symbol in given)) errors.push(`${t.symbol}: kein Ergebnis`);
  if (!searched.length) throw new Error(`Kein gültiges Ergebnis: ${errors.join('; ')}`);
  const out = { updatedAt: new Date(`${date}T12:00:00Z`).toISOString(), model: String(input.model || 'claude').slice(0, 60), costUsd: null, usage: null, searched, errors, items };
  await save(dataDir, out, allTitles);
  log(`Websuche: ${searched.length} Titel gespeichert${errors.length ? `, Fehler: ${errors.join('; ')}` : ''}.`);
  return out;
}

export async function runResearch({ dataDir, client, today = new Date().toISOString().slice(0, 10), force = false, maxAgeDays = 6.5, concurrency = 3, log = console.log }) {
  const p = await prepare({ dataDir, today, force, maxAgeDays, log });
  if (p.skipped) return { skipped: true };
  const { prev, rules, allTitles, titles } = p;
  const model = rules?.research?.model || DEFAULT_MODEL;
  const items = { ...(prev.items || {}) };
  const total = { input: 0, output: 0, searches: 0 };
  const errors = [];
  let i = 0;
  const worker = async () => {
    while (i < titles.length) {
      const t = titles[i++];
      try {
        const { result, usage } = await researchOne(client, t, { model, today });
        items[t.symbol] = { ...result, asOf: today };
        for (const k of Object.keys(total)) total[k] += usage[k];
        log(`${t.symbol}: ${result.score > 0 ? '+' : ''}${result.score} · ${result.summary}`);
      } catch (e) {
        errors.push(`${t.symbol}: ${e.message}`);
        if (items[t.symbol]) items[t.symbol] = { ...items[t.symbol], error: e.message };
        log(`${t.symbol}: Fehler: ${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, titles.length) }, worker));
  const costUsd = Math.round(estimateUsd(model, total) * 100) / 100;
  const out = { updatedAt: new Date(`${today}T12:00:00Z`).toISOString(), model, costUsd, usage: total, searched: titles.map((t) => t.symbol), errors, items };
  await save(dataDir, out, allTitles);
  log(`Websuche: ${titles.length - errors.length} von ${titles.length} Titeln, ${total.searches} Suchen, geschätzte Kosten USD ${costUsd.toFixed(2)}.`);
  return out;
}

// Direkt aufgerufen
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i > 0 ? process.argv[i + 1] : null;
  };
  const dataDir = arg('--data') || '.';
  if (process.argv.includes('--plan')) {
    console.log(JSON.stringify(await planResearch({ dataDir, force: process.env.FORCE === '1', maxAgeDays: Number(process.env.MAX_AGE_DAYS || 4) }), null, 2));
    process.exit(0);
  }
  if (process.argv.includes('--apply')) {
    await applyResearch({ dataDir, input: JSON.parse(await readFile(arg('--apply'), 'utf8')) });
    process.exit(0);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log('Websuche: kein ANTHROPIC_API_KEY als Secret hinterlegt, wird übersprungen.');
    process.exit(0);
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const { default: Anthropic } = await import(join(here, '..', 'js', 'vendor', 'anthropic-sdk.js'));
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 });
  await runResearch({ dataDir, client, force: process.env.FORCE === '1', maxAgeDays: Number(process.env.MAX_AGE_DAYS || 6.5) });
}
