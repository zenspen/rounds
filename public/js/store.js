// Deck/note/card operations on top of db.js
import * as db from './db.js';
import { newCard, review as fsrsReview, State, defaults, retrievability } from './fsrs.js';
import { clozeOrdinals, isCloze, plain } from './cloze.js';

const MIN = 60000, DAY = 86400000;

export async function settings() {
  return { ...defaults, newPerDay: 30, secsPerCard: 12, ...(await db.kvGet('settings') || {}) };
}
export const saveSettings = s => db.kvSet('settings', s);

// Anki-style day boundary: the day rolls over at 4 AM local time
export function dayStart(now = Date.now()) {
  const d = new Date(now);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  d.setHours(4, 0, 0, 0);
  return d.getTime();
}
export const dayEnd = (now = Date.now()) => dayStart(now) + DAY;

export async function createDeck({ name, source = '', license = '', description = '' }) {
  const deck = { id: db.uid(), name, source, license, description, created: Date.now() };
  await db.put('decks', deck);
  return deck;
}

export async function findDeckByName(name) {
  return (await db.all('decks')).find(d => d.name === name);
}

// notes: [{ text, extra, tags, guid, front, back }]. Cloze if text has {{c1::...}}, else basic front/back.
// Existing guid in the deck → note text updated, scheduling kept (never duplicates).
export async function addNotes(deckId, notes) {
  const existing = new Map((await db.byIndex('notes', 'deckId', deckId)).map(n => [n.guid, n]));
  const existingCards = await db.byIndex('cards', 'deckId', deckId);
  const cardKey = new Set(existingCards.map(c => `${c.noteId}:${c.ord}`));
  const noteRows = [], cardRows = [];
  let added = 0, updated = 0;
  for (const n of notes) {
    const guid = n.guid || 'g' + hash(plain(n.text || n.front));
    const prev = existing.get(guid);
    const type = n.text && isCloze(n.text) ? 'cloze' : 'basic';
    const note = {
      id: prev?.id || db.uid(), deckId, guid, type,
      text: type === 'cloze' ? n.text : (n.front ?? n.text ?? ''),
      back: type === 'basic' ? (n.back ?? n.extra ?? '') : '',
      extra: type === 'cloze' ? (n.extra || '') : (n.extra && n.back ? n.extra : ''),
      tags: [...new Set((n.tags || []).filter(Boolean))],
      modified: Date.now(),
    };
    prev ? updated++ : added++;
    noteRows.push(note);
    const ords = type === 'cloze' ? clozeOrdinals(note.text) : [1];
    for (const ord of ords) {
      if (cardKey.has(`${note.id}:${ord}`)) continue;
      cardRows.push({ id: db.uid(), noteId: note.id, deckId, ord, suspended: false, created: Date.now(), ...newCard() });
    }
  }
  await db.tx(['notes', 'cards'], 'readwrite', s => {
    noteRows.forEach(n => s('notes').put(n));
    cardRows.forEach(c => s('cards').put(c));
  });
  return { added, updated, cards: cardRows.length };
}

export async function deckCounts(deckId, cfg, now = Date.now()) {
  const cards = (await db.byIndex('cards', 'deckId', deckId)).filter(c => !c.suspended);
  const end = dayEnd(now);
  const learn = cards.filter(c => (c.state === State.Learning || c.state === State.Relearning) && c.due <= now + 20 * MIN).length;
  const rev = cards.filter(c => c.state === State.Review && c.due < end).length;
  const newLeft = Math.max(0, cfg.newPerDay - await newIntroducedToday(deckId, now));
  const nw = Math.min(newLeft, cards.filter(c => c.state === State.New).length);
  return { total: cards.length, learn, rev, new: nw };
}

async function newIntroducedToday(deckId, now) {
  const start = dayStart(now);
  const logs = await db.tx(['revlog'], 'readonly', s =>
    new Promise(res => { const r = s('revlog').index('t').getAll(IDBKeyRange.lowerBound(start)); r.onsuccess = () => res(r.result); }));
  return logs.filter(l => l.deckId === deckId && l.prevState === State.New).length;
}

// Study queue: due (re)learning → due reviews → today's new cards
export async function buildQueue(deckIds, cfg, now = Date.now()) {
  const end = dayEnd(now);
  let learn = [], rev = [], fresh = [];
  for (const id of deckIds) {
    const cards = (await db.byIndex('cards', 'deckId', id)).filter(c => !c.suspended);
    learn.push(...cards.filter(c => (c.state === State.Learning || c.state === State.Relearning)));
    rev.push(...cards.filter(c => c.state === State.Review && c.due < end));
    const left = Math.max(0, cfg.newPerDay - await newIntroducedToday(id, now));
    fresh.push(...cards.filter(c => c.state === State.New).sort((a, b) => a.created - b.created || a.ord - b.ord).slice(0, left));
  }
  learn.sort((a, b) => a.due - b.due);
  rev.sort((a, b) => retrievability(a, now) - retrievability(b, now)); // most-forgotten first
  return { learn, rev, fresh };
}

export async function answer(card, rating, ms, cfg, { cram = false } = {}) {
  const now = Date.now();
  const next = cram ? card : fsrsReview(card, rating, now, cfg);
  await db.tx(['cards', 'revlog'], 'readwrite', s => {
    if (!cram) s('cards').put(next);
    s('revlog').add({ cardId: card.id, deckId: card.deckId, t: now, rating, ms, prevState: card.state, cram });
  });
  return next;
}

export async function undo(prevCard) {
  await db.tx(['cards', 'revlog'], 'readwrite', s => new Promise(res => {
    s('cards').put(prevCard);
    const idx = s('revlog').index('cardId').openCursor(IDBKeyRange.only(prevCard.id), 'prev');
    idx.onsuccess = () => { const cur = idx.result; if (cur) cur.delete(); res(); };
  }));
}

// Final-review / cram queue: time-boxed, ranked by how likely you are to miss each card.
export async function cramQueue(deckIds, minutes, cfg, { tag = '' } = {}) {
  const now = Date.now();
  const logs = await db.all('revlog');
  const real = logs.filter(l => !l.cram && l.ms > 0 && l.ms < 120000).map(l => l.ms).sort((a, b) => a - b);
  const secs = real.length >= 30 ? real[Math.floor(real.length / 2)] / 1000 : cfg.secsPerCard;
  const target = Math.max(10, Math.round(minutes * 60 / secs));
  const again = new Map();
  for (const l of logs) if (l.rating === 1) again.set(l.cardId, (again.get(l.cardId) || 0) + 1);
  const yesterday = dayStart(now) - DAY;
  const pool = [];
  for (const id of deckIds) {
    const cards = (await db.byIndex('cards', 'deckId', id)).filter(c => !c.suspended);
    const notes = new Map((await db.byIndex('notes', 'deckId', id)).map(n => [n.id, n]));
    for (const c of cards) {
      const note = notes.get(c.noteId);
      if (tag && !note?.tags?.some(t => t.toLowerCase() === tag.toLowerCase())) continue;
      const high = note?.tags?.some(t => /^highyield$/i.test(t)) ? 1 : 0;
      const r = c.state === State.New ? 0.5 : retrievability(c, now);
      const fresh = c.last >= yesterday && c.reps <= 2 ? 1.5 : 0;   // seen once, recently: shaky
      const score = (1 - r) * 3 + c.lapses * 2 + (again.get(c.id) || 0) + high + fresh;
      pool.push({ card: c, score });
    }
  }
  pool.sort((a, b) => b.score - a.score);
  return { cards: pool.slice(0, target).map(p => p.card), secs, target, pool: pool.length };
}

export async function stats() {
  const logs = (await db.all('revlog')).filter(l => !l.cram);
  const start = dayStart();
  const today = logs.filter(l => l.t >= start);
  const reviewsOnly = logs.filter(l => l.prevState === State.Review);
  const retention = reviewsOnly.length ? reviewsOnly.filter(l => l.rating > 1).length / reviewsOnly.length : null;
  const days = new Set(logs.map(l => dayStart(l.t)));
  let streak = 0, d = start;
  if (!days.has(d)) d -= DAY;
  while (days.has(d)) { streak++; d -= DAY; }
  return { today: today.length, todayMin: Math.round(today.reduce((a, l) => a + l.ms, 0) / 60000), retention, streak, total: logs.length };
}

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// Near-duplicate check (doc's QA rule: flag fronts with similarity > 0.88)
export function similarity(a, b) {
  const grams = s => { const m = new Map(); s = s.toLowerCase(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = grams(a), B = grams(b);
  let inter = 0, na = 0, nb = 0;
  A.forEach((v, k) => { na += v; inter += Math.min(v, B.get(k) || 0); });
  B.forEach(v => (nb += v));
  return na + nb ? (2 * inter) / (na + nb) : 0;
}
