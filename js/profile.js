// Welches Daten-Repository gehört zu dieser Seite?
//
// Ohne Zusatz im Link:  .../MarketApp/                                    privates Depot (Standard)
// Mit Zusatz im Link:   .../MarketApp/?daten=konto/repository&name=Firma  anderes Depot
//
// Der Link nennt nur Namen, nie einen Schlüssel. Alles, was die App im Browser speichert
// (Zugriffsschlüssel, Claude-Schlüssel, gewählte Ansicht), liegt pro Daten-Repository getrennt.
// So bekommt ein fremder Link nie den Schlüssel eines anderen Repositorys.

export const DEFAULT_OWNER = 'sunrisepoolstats';
export const DEFAULT_REPO = 'marketapp-data';

const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const REPO = /^(?!\.{1,2}$)[\w.-]{1,100}$/;

/** Liest den Link-Zusatz. search: z.B. «?daten=konto/repository&name=Firma». */
export function parseProfile(search) {
  const q = new URLSearchParams(search || '');
  const standard = { linked: false, owner: DEFAULT_OWNER, repo: DEFAULT_REPO, label: 'Privat', suffix: '', error: null };
  if (!q.has('daten')) return standard;
  const raw = q.get('daten').trim();
  const [owner, repo, ...rest] = raw.split('/');
  // Nie stillschweigend das private Depot öffnen, wenn der Link unvollständig ist
  if (rest.length || !OWNER.test(owner || '') || !REPO.test(repo || '')) return { linked: true, owner: '', repo: '', label: 'Link ungültig', suffix: '@ungueltig', error: raw };
  // GitHub unterscheidet bei Namen nicht zwischen Gross- und Kleinschreibung
  const id = `${owner}/${repo}`.toLowerCase();
  if (id === `${DEFAULT_OWNER}/${DEFAULT_REPO}`) return standard;
  const label = (q.get('name') || '').trim().slice(0, 30) || owner;
  return { linked: true, owner, repo, label, suffix: `@${id}`, error: null };
}

/** Merkt sich den Namen aus dem Link, damit er auch bei Links ohne «name» (z.B. aus der Push-Meldung) erscheint. */
function rememberLabel(p, search) {
  if (!p.linked || p.error != null) return p;
  try {
    const key = storageKey('marketapp.label', p);
    if (new URLSearchParams(search).get('name')?.trim()) localStorage.setItem(key, p.label);
    else p.label = localStorage.getItem(key) || p.label;
  } catch {}
  return p;
}

export const profile = rememberLabel(parseProfile(globalThis.location?.search), globalThis.location?.search);

/** Name im Browser-Speicher, getrennt pro Daten-Repository. Das private Depot behält die bisherigen Namen. */
export function storageKey(base, p = profile) {
  return base + p.suffix;
}

export function sameRepo(a, b) {
  const id = (x) => `${x?.owner}/${x?.repo}`.toLowerCase();
  return id(a) === id(b);
}
