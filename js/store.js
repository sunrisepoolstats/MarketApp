// Lädt und speichert die Daten aus dem privaten Repository.
import { Repo, GitHubError, loadSettings } from './github.js';
import { normalizeDepot } from './engine/portfolio.js';

const FILES = {
  depot: ['depot.json', { positions: [] }],
  watchlist: ['watchlist.json', { items: [] }],
  rules: ['rules.json', { rules: [] }],
  journal: ['journal.json', { entries: [] }],
  signals: ['signals.json', null],
  prices: ['prices/latest.json', { quotes: {}, fx: {} }],
  state: ['state.json', { highSinceBuy: {} }],
  research: ['research/analysts.json', { items: {} }],
};
const EDITABLE = ['depot', 'watchlist', 'rules', 'journal'];

export const store = {
  data: null,
  sha: null,
  repo: null,
  loadedAt: null,

  configured() {
    const s = loadSettings();
    return !!(s.token && s.owner && s.repo);
  },

  async load() {
    this.repo = new Repo(loadSettings());
    const sha = await this.repo.headSha();
    this.data = await readAll(this.repo, sha);
    this.sha = sha;
    this.loadedAt = new Date();
    return this.data;
  },

  /**
   * Ändert Daten und speichert sie als ein Commit. fn bekommt eine frische Kopie
   * der Daten (vom aktuellen Stand im Repository) und ändert sie direkt.
   * Bei gleichzeitigen Änderungen (z.B. Prüflauf) wird neu geladen und wiederholt.
   */
  async mutate(fn, message) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const sha = await this.repo.headSha();
      const data = sha === this.sha ? structuredClone(this.data) : await readAll(this.repo, sha);
      const before = Object.fromEntries(EDITABLE.map((k) => [k, JSON.stringify(data[k])]));
      const result = await fn(data);
      const changed = {};
      for (const k of EDITABLE) if (JSON.stringify(data[k]) !== before[k]) changed[FILES[k][0]] = data[k];
      if (Object.keys(changed).length === 0) return result;
      try {
        this.sha = await this.repo.commitFiles(sha, changed, message);
        this.data = data;
        return result;
      } catch (e) {
        if (e instanceof GitHubError && (e.status === 409 || e.status === 422) && attempt < 2) continue;
        throw e;
      }
    }
  },
};

/**
 * Liest eine Datei ausserhalb der Kerndaten (z.B. Chats). Gibt fallback zurück, wenn sie fehlt.
 */
export async function readExtra(path, fallback) {
  const repo = store.repo || new Repo(loadSettings());
  return repo.readJson(path, null, fallback);
}

/**
 * Schreibt Dateien ausserhalb der Kerndaten in einem Commit. fn bekommt den
 * aktuellen Stand (über readExtra lesen) und gibt { 'pfad': objekt } zurück.
 * Bei gleichzeitigen Änderungen wird wiederholt.
 */
export async function writeExtra(fn, message) {
  const repo = store.repo || new Repo(loadSettings());
  for (let attempt = 0; attempt < 3; attempt++) {
    const sha = await repo.headSha();
    const files = await fn();
    try {
      const newSha = await repo.commitFiles(sha, files, message);
      if (store.sha === sha) store.sha = newSha;
      return;
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 409 || e.status === 422) && attempt < 2) continue;
      throw e;
    }
  }
}

async function readAll(repo, sha) {
  const entries = await Promise.all(Object.entries(FILES).map(async ([k, [path, fb]]) => [k, await repo.readJson(path, sha, fb)]));
  const data = Object.fromEntries(entries);
  // Ältere depot.json ohne Depotliste: im Speicher umstellen; gespeichert wird beim nächsten Ändern.
  data.depot = normalizeDepot(data.depot);
  return data;
}

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function todayIso() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
