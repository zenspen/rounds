// Import Anki .apkg / .colpkg files in the browser.
// Libraries load from jsDelivr only when you import (fflate = unzip, sql.js = SQLite, fzstd = zstd).
const CDN = 'https://cdn.jsdelivr.net/npm';
let libs;
async function loadLibs() {
  if (libs) return libs;
  const [fflate, fzstd] = await Promise.all([
    import(`${CDN}/fflate@0.8.2/+esm`),
    import(`${CDN}/fzstd@0.1.1/+esm`),
    loadScript(`${CDN}/sql.js@1.10.3/dist/sql-wasm.js`),
  ]);
  const SQL = await window.initSqlJs({ locateFile: f => `${CDN}/sql.js@1.10.3/dist/${f}` });
  libs = { fflate, fzstd, SQL };
  return libs;
}

function loadScript(src) {
  if (window.initSqlJs) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

const isZstd = u8 => u8[0] === 0x28 && u8[1] === 0xb5 && u8[2] === 0x2f && u8[3] === 0xfd;

// Minimal protobuf reader for the new media manifest: MediaEntries { repeated MediaEntry entries = 1 }
// MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; ... }
function readMediaProto(u8) {
  let i = 0;
  const varint = () => { let r = 0, s = 0, b; do { b = u8[i++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return r; };
  const names = [];
  while (i < u8.length) {
    const key = varint(), field = key >>> 3, wt = key & 7;
    if (wt !== 2) { if (wt === 0) varint(); else if (wt === 5) i += 4; else if (wt === 1) i += 8; continue; }
    const len = varint(), end = i + len;
    if (field === 1) {
      let name = '';
      while (i < end) {
        const k = varint(), f = k >>> 3, w = k & 7;
        if (w === 2) { const l = varint(); if (f === 1) name = new TextDecoder().decode(u8.subarray(i, i + l)); i += l; }
        else if (w === 0) varint(); else if (w === 5) i += 4; else if (w === 1) i += 8;
      }
      names.push(name);
    }
    i = end;
  }
  return names;
}

export async function parseApkg(file, onProgress = () => {}) {
  onProgress('Loading import tools…');
  const { fflate, fzstd, SQL } = await loadLibs();
  onProgress('Unzipping…');
  const zip = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
  let colBytes = zip['collection.anki21b'] || zip['collection.anki21'] || zip['collection.anki2'];
  if (!colBytes) throw new Error('No Anki collection found in this file.');
  if (isZstd(colBytes)) colBytes = fzstd.decompress(colBytes);

  onProgress('Reading cards…');
  const db = new SQL.Database(colBytes);
  const q = (sql) => { const r = db.exec(sql)[0]; return r ? r.values : []; };

  // Deck names (new schema has a decks table; old schema keeps JSON in col.decks)
  const deckNames = new Map();
  try { for (const [id, name] of q('select id, name from decks')) deckNames.set(String(id), String(name).replace(/\x1f/g, '::')); }
  catch { const j = JSON.parse(q('select decks from col')[0][0]); for (const d of Object.values(j)) deckNames.set(String(d.id), d.name); }

  const noteDeck = new Map(q('select nid, min(did) from cards group by nid').map(([n, d]) => [String(n), String(d)]));
  const rows = q('select id, guid, flds, tags from notes');
  db.close();

  if (rows.length === 1 && /update to the latest|please update/i.test(rows[0][2])) {
    throw new Error('This export needs a newer importer. In Anki, export again with "Support older Anki versions" checked.');
  }

  // Media: manifest maps zip entry number → filename
  const media = {};
  if (zip.media) {
    let names = {};
    const m = isZstd(zip.media) ? fzstd.decompress(zip.media) : zip.media;
    try { names = JSON.parse(new TextDecoder().decode(m)); }
    catch { readMediaProto(m).forEach((n, idx) => (names[idx] = n)); }
    for (const [k, name] of Object.entries(names)) {
      let bytes = zip[k];
      if (!bytes || !name) continue;
      if (isZstd(bytes)) bytes = fzstd.decompress(bytes);
      media[name] = bytes;
    }
  }

  const decks = new Map();
  for (const [id, guid, flds, tags] of rows) {
    const f = String(flds).split('\x1f').map(clean);
    const deckName = deckNames.get(noteDeck.get(String(id))) || 'Imported';
    if (!decks.has(deckName)) decks.set(deckName, []);
    const tagList = String(tags).trim().split(/\s+/).filter(Boolean);
    if (/\{\{c\d+::/.test(f[0])) decks.get(deckName).push({ guid, text: f[0], extra: f.slice(1).filter(Boolean).join('<br>'), tags: tagList });
    else decks.get(deckName).push({ guid, front: f[0], back: f[1] || '', extra: f.slice(2).filter(Boolean).join('<br>'), tags: tagList });
  }
  return { decks, media };
}

const clean = s => s.replace(/\[sound:[^\]]+\]/g, '');

// Tab/CSV text: Text<TAB>Extra<TAB>Tags (the deck-builder prompt's fallback format), or Front<TAB>Back
export function parseDelimited(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
  const sep = lines.some(l => l.includes('\t')) ? '\t' : (lines.some(l => l.includes(';')) ? ';' : ',');
  return lines.map(l => {
    const [a = '', b = '', c = ''] = splitLine(l, sep);
    const tags = c.split(/[\s,]+/).filter(Boolean);
    return /\{\{c\d+::/.test(a) ? { text: a, extra: b, tags } : { front: a, back: b, tags };
  });
}
function splitLine(line, sep) {
  if (sep === '\t') return line.split('\t');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
