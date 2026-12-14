// Tiny IndexedDB wrapper. Everything lives on the device; nothing is sent anywhere.
const NAME = 'rounds', VERSION = 1;
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('decks', { keyPath: 'id' });
      const notes = db.createObjectStore('notes', { keyPath: 'id' });
      notes.createIndex('deckId', 'deckId');
      notes.createIndex('guid', 'guid');
      const cards = db.createObjectStore('cards', { keyPath: 'id' });
      cards.createIndex('deckId', 'deckId');
      cards.createIndex('noteId', 'noteId');
      const rev = db.createObjectStore('revlog', { keyPath: 'id', autoIncrement: true });
      rev.createIndex('cardId', 'cardId');
      rev.createIndex('t', 't');
      db.createObjectStore('media', { keyPath: 'key' });
      db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function tx(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let out;
    Promise.resolve(fn(name => t.objectStore(name))).then(v => (out = v), reject);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const get = (store, key) => tx([store], 'readonly', s => wrap(s(store).get(key)));
export const all = (store) => tx([store], 'readonly', s => wrap(s(store).getAll()));
export const byIndex = (store, index, value) => tx([store], 'readonly', s => wrap(s(store).index(index).getAll(value)));
export const put = (store, value, key) => tx([store], 'readwrite', s => wrap(key === undefined ? s(store).put(value) : s(store).put(value, key)));
export const del = (store, key) => tx([store], 'readwrite', s => wrap(s(store).delete(key)));

export function putMany(store, values) {
  return tx([store], 'readwrite', s => { const os = s(store); values.forEach(v => os.put(v)); });
}

export async function deleteDeck(deckId) {
  const [notes, cards] = await Promise.all([byIndex('notes', 'deckId', deckId), byIndex('cards', 'deckId', deckId)]);
  const media = (await all('media')).filter(m => m.deckId === deckId);
  await tx(['decks', 'notes', 'cards', 'media'], 'readwrite', s => {
    s('decks').delete(deckId);
    notes.forEach(n => s('notes').delete(n.id));
    cards.forEach(c => s('cards').delete(c.id));
    media.forEach(m => s('media').delete(m.key));
  });
}

export const kvGet = key => get('kv', key);
export const kvSet = (key, v) => put('kv', v, key);

export async function exportAll() {
  const out = {};
  for (const s of ['decks', 'notes', 'cards', 'revlog']) out[s] = await all(s);
  out.version = 1; out.exported = new Date().toISOString();
  return out;
}

export async function importAll(data) {
  await tx(['decks', 'notes', 'cards', 'revlog'], 'readwrite', s => {
    for (const name of ['decks', 'notes', 'cards', 'revlog']) (data[name] || []).forEach(v => s(name).put(v));
  });
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
