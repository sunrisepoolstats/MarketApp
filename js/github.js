// Zugriff auf das private Daten-Repository über die GitHub-Schnittstelle.
// Der Zugriffsschlüssel (fine-grained token) bleibt im Browser (localStorage)
// und wird nur an api.github.com geschickt.

import { profile, storageKey } from './profile.js';

const API = 'https://api.github.com';
const KEY = storageKey('marketapp.settings');

export function loadSettings() {
  const base = { owner: profile.owner, repo: profile.repo, branch: 'main', token: '' };
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {}
  // Steht das Repository im Link, gilt immer der Link.
  return { ...base, ...saved, ...(profile.linked ? { owner: profile.owner, repo: profile.repo } : {}) };
}

export function saveSettings(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function clearSettings() {
  localStorage.removeItem(KEY);
}

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function b64ToUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class Repo {
  constructor({ owner, repo, branch, token }) {
    this.owner = owner;
    this.repo = repo;
    this.branch = branch || 'main';
    this.token = token;
  }

  async req(method, path, body) {
    const res = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = `GitHub antwortet mit ${res.status}`;
      try {
        const j = await res.json();
        if (j.message) msg += `: ${j.message}`;
      } catch {}
      if (res.status === 401) msg = 'Der Zugriffsschlüssel ist ungültig oder abgelaufen.';
      if (res.status === 404) msg = 'Daten-Repository oder Datei nicht gefunden. Stimmen Name und Berechtigung des Schlüssels?';
      if (res.status === 409 && /empty/i.test(msg)) msg = 'Das Daten-Repository ist noch leer. Zuerst die Startvorlage hineinlegen oder auf GitHub eine erste Datei (README) erstellen.';
      throw new GitHubError(res.status, msg);
    }
    return res.status === 204 ? null : res.json();
  }

  async headSha() {
    const ref = await this.req('GET', `/git/ref/heads/${this.branch}`);
    return ref.object.sha;
  }

  /** Liest eine JSON-Datei. Gibt fallback zurück, wenn sie fehlt. */
  async readJson(path, ref, fallback) {
    try {
      const f = await this.req('GET', `/contents/${path}?ref=${encodeURIComponent(ref || this.branch)}`);
      if (f.content) return JSON.parse(b64ToUtf8(f.content));
      // Dateien über 1 MB: über die Blob-Schnittstelle laden
      const blob = await this.req('GET', `/git/blobs/${f.sha}`);
      return JSON.parse(b64ToUtf8(blob.content));
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404 && fallback !== undefined) return fallback;
      throw e;
    }
  }

  /**
   * Schreibt mehrere Dateien in einem einzigen Commit.
   * files: { 'depot.json': object, ... }
   * Schlägt fehl (409/422), wenn sich der Branch inzwischen geändert hat.
   */
  async commitFiles(baseSha, files, message) {
    const base = await this.req('GET', `/git/commits/${baseSha}`);
    const tree = await this.req('POST', '/git/trees', {
      base_tree: base.tree.sha,
      tree: Object.entries(files).map(([path, obj]) => ({ path, mode: '100644', type: 'blob', content: JSON.stringify(obj, null, 2) + '\n' })),
    });
    const commit = await this.req('POST', '/git/commits', { message, tree: tree.sha, parents: [baseSha] });
    await this.req('PATCH', `/git/refs/heads/${this.branch}`, { sha: commit.sha, force: false });
    return commit.sha;
  }
}
