import * as db from './db.js';
import * as store from './store.js';
import { previewAll, fmtInterval, State } from './fsrs.js';
import { renderCloze, plain, validateCloze, escapeHtml as esc, clozeOrdinals } from './cloze.js';

const $app = document.getElementById('app');
const $title = document.getElementById('title');
const $back = document.getElementById('backBtn');
const $topRight = document.getElementById('topRight');
const stack = [];
let cfg;

// ---------- helpers ----------
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content; };
function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
}
function setHeader(title, { back = false, right = '' } = {}) {
  $title.textContent = title; $back.hidden = !back; $topRight.textContent = right;
}
function go(view, params = {}, { replace = false } = {}) {
  if (replace) stack.pop();
  stack.push({ view, params });
  render();
}
function goBack() { stack.pop(); if (!stack.length) stack.push({ view: 'decks', params: {} }); render(); }
$back.onclick = goBack;
document.getElementById('tabs').onclick = e => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  stack.length = 0; go(b.dataset.tab);
};
function setTab(name) { document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name)); }

// Sanitize imported/generated HTML: keep simple formatting, images and tables; drop scripts, handlers, links.
const OK_TAGS = new Set('B I U EM STRONG BR DIV SPAN P SUB SUP UL OL LI IMG TABLE THEAD TBODY TR TD TH HR FONT SMALL BIG H1 H2 H3 H4 CODE PRE BLOCKQUOTE'.split(' '));
const urlCache = new Map();
async function mediaUrl(deckId, name) {
  const key = `${deckId}/${name}`;
  if (urlCache.has(key)) return urlCache.get(key);
  const m = await db.get('media', key);
  const url = m ? URL.createObjectURL(m.blob) : '';
  urlCache.set(key, url);
  return url;
}
async function safeHtml(html, deckId) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const root = doc.body.firstChild;
  const walk = async (el) => {
    for (const node of [...el.childNodes]) {
      if (node.nodeType === 8) { node.remove(); continue; }
      if (node.nodeType !== 1) continue;
      if (!OK_TAGS.has(node.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META'].includes(node.tagName)) { node.remove(); continue; }
        node.replaceWith(...node.childNodes); continue;
      }
      for (const a of [...node.attributes]) {
        const keep = a.name === 'class' || (node.tagName === 'IMG' && (a.name === 'src' || a.name === 'alt')) || a.name === 'colspan' || a.name === 'rowspan';
        if (!keep) node.removeAttribute(a.name);
      }
      if (node.tagName === 'IMG') {
        const src = node.getAttribute('src') || '';
        if (/^data:image\//.test(src)) {}
        else if (src && !/^[a-z]+:/i.test(src)) node.setAttribute('src', await mediaUrl(deckId, decodeURIComponent(src)));
        else node.remove();
      }
      await walk(node);
    }
  };
  await walk(root);
  return root.innerHTML;
}

function fileInput(accept, onFile, multiple = false) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = accept; i.multiple = multiple;
  i.onchange = () => i.files.length && onFile(multiple ? [...i.files] : i.files[0]);
  i.click();
}
function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- views ----------
const views = {
  async decks() {
    setTab('decks'); setHeader('Rounds');
    const [decks, st] = await Promise.all([db.all('decks'), store.stats()]);
    decks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const counts = await Promise.all(decks.map(d => store.deckCounts(d.id, cfg)));
    const due = counts.reduce((a, c) => a + c.learn + c.rev + c.new, 0);
    const frag = h(`
      <div class="stat-grid">
        <div class="stat"><b>${due}</b><span>due today</span></div>
        <div class="stat"><b>${st.today}</b><span>done today${st.todayMin ? ` · ${st.todayMin}m` : ''}</span></div>
        <div class="stat"><b>${st.streak}</b><span>day streak</span></div>
      </div>
      ${due ? `<button class="btn primary block" id="studyAll">Study everything due (${due})</button>` : ''}
      <h2>Decks</h2>
      <div id="list"></div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" id="imp">Import .apkg / .txt</button>
        <button class="btn" id="cramAll">Final review</button>
      </div>
      <p class="small muted" style="margin:14px 4px">Your cards and progress stay on this device. Back them up from Settings.</p>`);
    const list = frag.getElementById('list');
    if (!decks.length) list.append(h(`<div class="card-box muted">No decks yet. Import an Anki deck, build one from a lecture, or grab a free deck from the Library.</div>`));
    // Group by top-level "School::Course::..." path for a cleaner tree
    decks.forEach((d, i) => {
      const c = counts[i];
      const depth = d.name.split('::').length - 1;
      const short = d.name.split('::').pop();
      const el = h(`<div class="card-box deck row" style="margin-left:${Math.min(depth, 3) * 12}px">
        <div class="grow"><div class="name">${esc(short)}</div>
          ${depth ? `<div class="small muted">${esc(d.name.split('::').slice(0, -1).join(' › '))}</div>` : ''}
          ${d.license ? `<span class="lic">${esc(d.license)}</span>` : ''}</div>
        <div class="counts"><span class="c-new">${c.new}</span><span class="c-learn">${c.learn}</span><span class="c-rev">${c.rev}</span></div>
      </div>`).firstChild;
      el.onclick = () => go('deck', { id: d.id });
      list.append(el);
    });
    $app.replaceChildren(frag);
    document.getElementById('imp').onclick = importFlow;
    document.getElementById('cramAll').onclick = () => go('cramSetup', { ids: decks.map(d => d.id) });
    const sa = document.getElementById('studyAll');
    if (sa) sa.onclick = () => go('study', { ids: decks.map(d => d.id) });
  },

  async deck({ id }) {
    const d = await db.get('decks', id);
    if (!d) return goBack();
    setHeader(d.name.split('::').pop(), { back: true });
    const c = await store.deckCounts(id, cfg);
    const frag = h(`
      <div class="card-box">
        <div class="small muted">${esc(d.name)}</div>
        <div class="row" style="margin-top:8px"><div class="grow">${c.total} cards</div>
          <div class="counts"><span class="c-new">${c.new} new</span><span class="c-learn">${c.learn}</span><span class="c-rev">${c.rev} due</span></div></div>
        ${d.license || d.source ? `<div class="small muted" style="margin-top:8px">${d.license ? `License: ${esc(d.license)}. ` : ''}${d.source ? `Source: ${esc(d.source)}` : ''}</div>` : ''}
      </div>
      <button class="btn primary block" id="study" ${c.new + c.learn + c.rev ? '' : 'disabled'}>${c.new + c.learn + c.rev ? 'Study now' : 'Nothing due — nice'}</button>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn" id="cram">Final review</button>
        <button class="btn" id="browse">Browse / edit</button>
      </div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn" id="rename">Rename</button>
        <button class="btn" id="tsv">Export for Anki</button>
        <button class="btn danger" id="del">Delete</button>
      </div>`);
    $app.replaceChildren(frag);
    document.getElementById('study').onclick = () => go('study', { ids: [id] });
    document.getElementById('cram').onclick = () => go('cramSetup', { ids: [id] });
    document.getElementById('browse').onclick = () => go('browse', { id });
    document.getElementById('rename').onclick = async () => {
      const name = prompt('Deck name (use :: for sub-decks)', d.name);
      if (name && name.trim()) { d.name = name.trim(); await db.put('decks', d); render(); }
    };
    document.getElementById('tsv').onclick = () => exportTsv(d);
    document.getElementById('del').onclick = async () => {
      if (!confirm(`Delete "${d.name}" and all its progress?`)) return;
      await db.deleteDeck(id); toast('Deck deleted'); goBack();
    };
  },

  async study({ ids, cram = null }) {
    document.body.classList.add('studying');
    let q, total, isCram = Boolean(cram);
    if (isCram) { q = { learn: [], rev: [], fresh: cram.cards.slice() }; }
    else q = await store.buildQueue(ids, cfg);
    total = q.learn.length + q.rev.length + q.fresh.length;
    let done = 0, current = null, shownAt = 0, history = [];
    const notesCache = new Map();
    const note = async (c) => notesCache.get(c.noteId) || (notesCache.set(c.noteId, await db.get('notes', c.noteId)), notesCache.get(c.noteId));

    const pick = () => {
      const now = Date.now();
      const li = q.learn.findIndex(c => c.due <= now);
      if (li >= 0) return q.learn.splice(li, 1)[0];
      // interleave: roughly one new card per 3 reviews
      if (q.rev.length && (!q.fresh.length || (done % 4 !== 3))) return q.rev.shift();
      if (q.fresh.length) return q.fresh.shift();
      if (q.learn.length && q.learn[0].due <= now + 20 * 60000) return q.learn.shift(); // learn ahead
      return null;
    };

    const show = async (side) => {
      if (!current) {
        const waiting = q.learn.length ? q.learn[0].due - Date.now() : 0;
        setHeader(isCram ? 'Final review' : 'Study', { back: true });
        $app.replaceChildren(h(`<div class="done"><b>✓</b><p>${isCram ? `Final review done — ${done} cards.` : 'All caught up for now.'}</p>
          ${waiting > 0 ? `<p class="muted">${q.learn.length} learning card(s) come back in ${fmtInterval(waiting)}.</p>` : ''}
          <button class="btn primary" id="fin">Done</button></div>`));
        document.getElementById('fin').onclick = goBack;
        return;
      }
      const n = await note(current);
      const remaining = q.learn.length + q.rev.length + q.fresh.length + 1;
      setHeader(isCram ? 'Final review' : 'Study', { back: true, right: `${remaining} left` });
      let face;
      if (n.type === 'cloze') face = renderCloze(n.text, current.ord, side);
      else face = side === 'front' ? n.text : `${n.text}<hr>${n.back}`;
      const extra = side === 'back' && n.extra ? `<div class="extra">${await safeHtml(n.extra, n.deckId)}</div>` : '';
      const pct = total ? Math.min(100, (done / total) * 100) : 0;
      const ivs = side === 'back' && !isCram ? previewAll(current).map(fmtInterval) : null;
      $app.replaceChildren(h(`
        <div class="study">
          <div class="progress"><i style="width:${pct}%"></i></div>
          <div class="face">${await safeHtml(face, n.deckId)}${extra}
            ${side === 'back' && n.tags?.length ? `<div style="margin-top:12px">${n.tags.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}</div>
          <div class="answer-bar">
            ${side === 'front'
              ? `<button class="btn primary block" id="reveal" style="min-height:56px">Show answer</button>`
              : `<div class="grades">
                  <button class="g1" data-g="1">Again<small>${ivs ? ivs[0] : 'again'}</small></button>
                  <button class="g2" data-g="2">Hard<small>${ivs ? ivs[1] : ''}</small></button>
                  <button class="g3" data-g="3">Good<small>${ivs ? ivs[2] : ''}</small></button>
                  <button class="g4" data-g="4">Easy<small>${ivs ? ivs[3] : ''}</small></button></div>`}
            <div class="row small muted" style="margin-top:8px;justify-content:space-between">
              <button class="btn" id="undo" ${history.length ? '' : 'disabled'} style="min-height:34px;padding:4px 10px">Undo</button>
              <button class="btn" id="edit" style="min-height:34px;padding:4px 10px">Edit</button>
              <button class="btn" id="susp" style="min-height:34px;padding:4px 10px">Suspend</button>
            </div>
          </div>
        </div>`));
      const r = document.getElementById('reveal');
      if (r) r.onclick = () => show('back');
      document.querySelectorAll('.grades button').forEach(b => (b.onclick = () => grade(Number(b.dataset.g))));
      document.getElementById('undo').onclick = doUndo;
      document.getElementById('edit').onclick = () => go('edit', { noteId: n.id });
      document.getElementById('susp').onclick = async () => { current.suspended = true; await db.put('cards', current); toast('Suspended'); next(); };
      if (side === 'front') shownAt = Date.now();
    };

    const grade = async (g) => {
      const ms = Math.min(Date.now() - shownAt, 60000);
      const prev = current;
      const updated = await store.answer(current, g, ms, cfg, { cram: isCram });
      history.push({ prev, wasCram: isCram });
      done++;
      if (isCram) { if (g === 1) q.fresh.push(prev); }
      else if (updated.state !== State.Review && updated.due < store.dayEnd()) {
        q.learn.push(updated); q.learn.sort((a, b) => a.due - b.due);
      }
      next();
    };
    const doUndo = async () => {
      const last = history.pop(); if (!last) return;
      if (!last.wasCram) await store.undo(last.prev);
      [q.learn, q.rev, q.fresh].forEach(arr => { const i = arr.findIndex(c => c.id === last.prev.id); if (i >= 0) arr.splice(i, 1); });
      if (current) q.fresh.unshift(current);
      current = last.prev; done = Math.max(0, done - 1);
      show('front');
    };
    const next = () => { current = pick(); show('front'); };

    keyHandler = (e) => {
      if (!current) return;
      if (document.getElementById('reveal') && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); show('back'); }
      else if (!document.getElementById('reveal') && /^[1-4]$/.test(e.key)) grade(Number(e.key));
      else if (!document.getElementById('reveal') && e.key === ' ') { e.preventDefault(); grade(3); }
    };
    next();
  },

  async cramSetup({ ids }) {
    setHeader('Final review', { back: true });
    const frag = h(`
      <div class="card-box">
        <p style="margin-top:0">A time-boxed last pass before an exam. Rounds picks the cards you're most likely to miss — low recall, lapses, cards you only saw once recently, and <b>HighYield</b>-tagged cards — and sizes the set to your own pace.</p>
        <label class="f">How much time do you have?</label>
        <div class="seg" id="mins">${[15, 30, 60, 90, 120].map(m => `<button data-m="${m}" ${m === 60 ? 'class="on"' : ''}>${m < 60 ? m + 'm' : m / 60 + 'h'}</button>`).join('')}</div>
        <label class="f">Only cards with tag (optional)</label>
        <input type="text" id="tag" placeholder="e.g. Exam_2 or HighYield">
        <p class="small muted">Final review doesn't change your normal schedule. Cards you miss come back at the end.</p>
        <button class="btn primary block" id="go">Build my review</button>
        <p class="small muted" id="info"></p>
      </div>`);
    $app.replaceChildren(frag);
    let mins = 60;
    document.getElementById('mins').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      mins = Number(b.dataset.m);
      document.querySelectorAll('#mins button').forEach(x => x.classList.toggle('on', x === b));
    };
    document.getElementById('go').onclick = async () => {
      const r = await store.cramQueue(ids, mins, cfg, { tag: document.getElementById('tag').value.trim() });
      if (!r.cards.length) return toast('No matching cards.');
      toast(`${r.cards.length} cards at ~${Math.round(r.secs)}s each`);
      go('study', { ids, cram: r }, { replace: true });
    };
  },

  async browse({ id }) {
    const d = await db.get('decks', id);
    setHeader('Browse', { back: true, right: d.name.split('::').pop() });
    const notes = await db.byIndex('notes', 'deckId', id);
    const cards = await db.byIndex('cards', 'deckId', id);
    const susp = new Set(cards.filter(c => c.suspended).map(c => c.noteId));
    $app.replaceChildren(h(`<input type="search" id="s" placeholder="Search ${notes.length} notes (text or tag:Name)"><div class="card-box" id="res" style="margin-top:10px"></div>`));
    const res = document.getElementById('res');
    const draw = () => {
      const term = document.getElementById('s').value.trim().toLowerCase();
      const tagQ = term.startsWith('tag:') ? term.slice(4) : null;
      const hits = notes.filter(n => !term || (tagQ ? n.tags.some(t => t.toLowerCase().includes(tagQ)) : (plain(n.text) + ' ' + plain(n.back) + ' ' + plain(n.extra)).toLowerCase().includes(term))).slice(0, 200);
      res.replaceChildren(...hits.map(n => {
        const el = h(`<div class="list-item" style="cursor:pointer"><div>${esc(plain(n.text)).slice(0, 220)}</div>
          <div>${n.tags.map(t => `<span class="chip">${esc(t)}</span>`).join('')}${susp.has(n.id) ? '<span class="flag"> suspended</span>' : ''}</div></div>`).firstChild;
        el.onclick = () => go('edit', { noteId: n.id });
        return el;
      }));
      if (!hits.length) res.textContent = 'No matches.';
    };
    document.getElementById('s').oninput = draw;
    draw();
  },

  async edit({ noteId }) {
    const n = await db.get('notes', noteId);
    if (!n) return goBack();
    setHeader('Edit note', { back: true });
    const isC = n.type === 'cloze';
    $app.replaceChildren(h(`<div class="card-box">
      <label class="f">${isC ? 'Text (cloze)' : 'Front'}</label><textarea id="t">${esc(n.text)}</textarea>
      ${isC ? '' : `<label class="f">Back</label><textarea id="b">${esc(n.back)}</textarea>`}
      <label class="f">Extra</label><textarea id="x" style="min-height:90px">${esc(n.extra)}</textarea>
      <label class="f">Tags (space separated)</label><input type="text" id="tg" value="${esc(n.tags.join(' '))}">
      <p class="small flag" id="warn"></p>
      <div class="btn-row"><button class="btn primary" id="save">Save</button><button class="btn" id="unsusp">Unsuspend</button><button class="btn danger" id="del">Delete note</button></div></div>`));
    const t = document.getElementById('t');
    const check = () => { document.getElementById('warn').textContent = isC ? validateCloze(t.value).join(', ') : ''; };
    t.oninput = check; check();
    document.getElementById('save').onclick = async () => {
      n.text = t.value; if (!isC) n.back = document.getElementById('b').value;
      n.extra = document.getElementById('x').value;
      n.tags = document.getElementById('tg').value.split(/\s+/).filter(Boolean);
      n.modified = Date.now();
      await db.put('notes', n);
      if (isC) { // add cards for any new cloze numbers
        const cards = await db.byIndex('cards', 'noteId', n.id);
        const have = new Set(cards.map(c => c.ord));
        const { newCard } = await import('./fsrs.js');
        for (const ord of clozeOrdinals(n.text)) if (!have.has(ord))
          await db.put('cards', { id: db.uid(), noteId: n.id, deckId: n.deckId, ord, suspended: false, created: Date.now(), ...newCard() });
      }
      toast('Saved'); goBack();
    };
    document.getElementById('unsusp').onclick = async () => {
      const cards = await db.byIndex('cards', 'noteId', n.id);
      await db.putMany('cards', cards.map(c => ({ ...c, suspended: false }))); toast('Unsuspended');
    };
    document.getElementById('del').onclick = async () => {
      if (!confirm('Delete this note and its cards?')) return;
      const cards = await db.byIndex('cards', 'noteId', n.id);
      await db.tx(['notes', 'cards'], 'readwrite', s => { s('notes').delete(n.id); cards.forEach(c => s('cards').delete(c.id)); });
      toast('Deleted'); goBack();
    };
  },

  async build() {
    setTab('build'); setHeader('Build from lecture');
    const saved = (await db.kvGet('builder')) || {};
    const decks = await db.all('decks');
    $app.replaceChildren(h(`
      <div class="card-box">
        <p style="margin-top:0" class="small muted">Attach lecture slides (PDF) and/or paste the transcript, objectives or notes. Claude writes cloze cards using your method: LO-first, merged clozes, cue clozes, "why" in Extra, HighYield tags.</p>
        <label class="f">Lecture slides (PDF, up to ~100 pages)</label>
        <button class="btn block" id="pdf">Attach PDF</button><div class="small muted" id="pdfName"></div>
        <label class="f">Transcript / objectives / notes</label>
        <textarea id="txt" placeholder="Paste transcript, learning objectives, review slides text…"></textarea>
        <label class="f">Deck name</label>
        <input type="text" id="deck" list="deckNames" value="${esc(saved.deckPrefix || '')}" placeholder="School::Block 2::Endo::1a-Adrenal">
        <datalist id="deckNames">${decks.map(d => `<option value="${esc(d.name)}">`).join('')}</datalist>
        <div class="row"><div class="grow"><label class="f">Exam tag</label><input type="text" id="exam" value="${esc(saved.exam || 'Exam_1')}"></div>
          <div style="width:110px"><label class="f">Cards</label><input type="number" id="target" value="${saved.target || 120}" min="10" max="200"></div></div>
        <details style="margin-top:10px"><summary class="small muted">Source & license (for shared decks)</summary>
          <label class="f">Source</label><input type="text" id="src" placeholder="e.g. OpenStax Anatomy & Physiology 2e, ch. 17">
          <label class="f">License</label><input type="text" id="lic" placeholder="e.g. CC BY 4.0, or Personal use"></details>
        <label class="f">Access code</label><input type="password" id="code" value="${esc(saved.code || '')}" placeholder="From whoever runs this site">
        <button class="btn primary block" id="go" style="margin-top:14px">Build cards</button>
        <p class="small muted" id="status"></p>
      </div>
      <div id="preview"></div>`));
    let pdf = null;
    document.getElementById('pdf').onclick = () => fileInput('application/pdf', f => {
      if (f.size > 30e6) return toast('PDF is over 30 MB — split it first.');
      pdf = f; document.getElementById('pdfName').textContent = `${f.name} · ${(f.size / 1e6).toFixed(1)} MB`;
    });
    document.getElementById('go').onclick = async () => {
      const deckName = document.getElementById('deck').value.trim();
      if (!deckName) return toast('Give the deck a name.');
      const payload = {
        text: document.getElementById('txt').value,
        examTag: document.getElementById('exam').value.trim() || 'Exam_1',
        target: Number(document.getElementById('target').value) || 120,
        title: deckName.split('::').pop(),
      };
      if (!payload.text.trim() && !pdf) return toast('Attach a PDF or paste some text.');
      const code = document.getElementById('code').value;
      await db.kvSet('builder', { deckPrefix: deckName.split('::').slice(0, -1).join('::') + (deckName.includes('::') ? '::' : ''), exam: payload.examTag, target: payload.target, code });
      if (pdf) payload.pdfBase64 = await toBase64(pdf);
      const btn = document.getElementById('go'), status = document.getElementById('status');
      btn.disabled = true; status.textContent = 'Reading the lecture… this takes a few minutes for a full deck. Keep this screen open.';
      try {
        const result = await generate(payload, code, n => (status.textContent = `Writing cards… ${n} so far`));
        status.textContent = '';
        showPreview(result, { deckName, source: document.getElementById('src').value.trim(), license: document.getElementById('lic').value.trim() || 'Personal use' });
      } catch (e) { status.textContent = '⚠ ' + e.message; }
      finally { btn.disabled = false; }
    };
  },

  async library() {
    setTab('library'); setHeader('Library');
    $app.replaceChildren(h(`<p class="small muted" style="margin:4px">Free decks with licenses that allow sharing. Every deck shows its source and license.</p><div id="lib"></div>`));
    try {
      const idx = await (await fetch('library/index.json', { cache: 'no-cache' })).json();
      const have = new Set((await db.all('decks')).map(d => d.name));
      const lib = document.getElementById('lib');
      for (const item of idx.decks) {
        const el = h(`<div class="card-box"><div class="deck name">${esc(item.title)}</div>
          <div class="small muted">${esc(item.description)}</div>
          <span class="lic">${esc(item.license)}</span> <span class="small muted">${item.count} cards</span>
          <div style="margin-top:10px"><button class="btn ${have.has(item.deckName) ? '' : 'primary'}">${have.has(item.deckName) ? 'Update' : 'Add to my decks'}</button></div></div>`);
        el.querySelector('button').onclick = async () => {
          const data = await (await fetch('library/' + item.file)).json();
          const deck = (await store.findDeckByName(item.deckName)) || await store.createDeck({ name: item.deckName, source: data.source, license: data.license, description: item.description });
          const r = await store.addNotes(deck.id, data.notes);
          toast(`${r.added} added, ${r.updated} updated`); render();
        };
        lib.append(el);
      }
    } catch (e) { document.getElementById('lib').textContent = 'Library unavailable offline.'; }
  },

  async settings() {
    setTab('settings'); setHeader('Settings');
    const st = await store.stats();
    $app.replaceChildren(h(`
      <div class="card-box">
        <label class="f">Target retention (FSRS) — ${Math.round(cfg.retention * 100)}%</label>
        <input type="range" id="ret" min="0.8" max="0.97" step="0.01" value="${cfg.retention}" style="width:100%">
        <p class="small muted">Higher = more reviews, fewer misses. 90% is the sweet spot for most people; push to 93–95% in the last weeks before boards.</p>
        <label class="f">New cards per day (per deck)</label><input type="number" id="npd" value="${cfg.newPerDay}" min="0" max="9999">
        <label class="f">Maximum interval (days)</label><input type="number" id="maxi" value="${cfg.maxIntervalDays}" min="7" max="36500">
        <button class="btn primary block" id="save" style="margin-top:12px">Save</button>
      </div>
      <div class="card-box">
        <div class="row"><div class="grow">Reviews logged</div><b>${st.total}</b></div>
        <div class="row"><div class="grow">True retention</div><b>${st.retention == null ? '—' : Math.round(st.retention * 100) + '%'}</b></div>
      </div>
      <div class="card-box">
        <div class="btn-row"><button class="btn" id="bk">Back up everything</button><button class="btn" id="rs">Restore backup</button></div>
        <p class="small muted">Backups are a .json file with every deck, card and review. Images from imported decks aren't included — re-import the .apkg for those.</p>
      </div>
      <p class="small muted" style="margin:4px">Rounds uses FSRS (open-spaced-repetition, MIT) for scheduling. Imports Anki .apkg files. Not affiliated with Anki or AnkiHub.</p>`));
    document.getElementById('ret').oninput = e => (e.target.previousElementSibling.textContent = `Target retention (FSRS) — ${Math.round(e.target.value * 100)}%`);
    document.getElementById('save').onclick = async () => {
      cfg = { ...cfg, retention: Number(document.getElementById('ret').value), newPerDay: Number(document.getElementById('npd').value), maxIntervalDays: Number(document.getElementById('maxi').value) };
      await store.saveSettings({ retention: cfg.retention, newPerDay: cfg.newPerDay, maxIntervalDays: cfg.maxIntervalDays });
      toast('Saved');
    };
    document.getElementById('bk').onclick = async () => download(`rounds-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await db.exportAll()), 'application/json');
    document.getElementById('rs').onclick = () => fileInput('.json,application/json', async f => {
      try { await db.importAll(JSON.parse(await f.text())); toast('Restored'); } catch { toast('That file is not a Rounds backup.'); }
    });
  },
};

let keyHandler = null;
document.addEventListener('keydown', e => keyHandler && keyHandler(e));

async function render() {
  const { view, params } = stack[stack.length - 1];
  document.body.classList.remove('studying');
  keyHandler = null;
  window.scrollTo(0, 0);
  try { await views[view](params); }
  catch (e) { console.error(e); $app.replaceChildren(h(`<div class="card-box">Something went wrong: ${esc(e.message)}</div>`)); }
}

// ---------- import / export ----------
async function importFlow() {
  fileInput('.apkg,.colpkg,.txt,.tsv,.csv,.json', async (file) => {
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith('.json')) { await db.importAll(JSON.parse(await file.text())); toast('Backup restored'); return render(); }
      if (name.endsWith('.apkg') || name.endsWith('.colpkg')) {
        const { parseApkg } = await import('./apkg.js');
        const { decks, media } = await parseApkg(file, msg => toast(msg, 10000));
        let added = 0, cards = 0;
        for (const [deckName, notes] of decks) {
          if (!notes.length) continue;
          const deck = (await store.findDeckByName(deckName)) || await store.createDeck({ name: deckName, license: 'Imported (personal use)' });
          const r = await store.addNotes(deck.id, notes);
          added += r.added; cards += r.cards;
          const used = new Set();
          notes.forEach(n => [n.text, n.front, n.back, n.extra].join(' ').replace(/src="([^"]+)"/g, (_, s) => used.add(decodeURIComponent(s))));
          const rows = [...used].filter(m => media[m]).map(m => ({ key: `${deck.id}/${m}`, deckId: deck.id, blob: new Blob([media[m]]) }));
          if (rows.length) await db.putMany('media', rows);
        }
        toast(`Imported ${added} notes (${cards} cards) into ${decks.size} deck(s)`, 4000);
        return render();
      }
      const { parseDelimited } = await import('./apkg.js');
      const notes = parseDelimited(await file.text());
      const deckName = prompt('Deck name for these cards', file.name.replace(/\.[^.]+$/, ''));
      if (!deckName) return;
      const deck = (await store.findDeckByName(deckName)) || await store.createDeck({ name: deckName });
      const r = await store.addNotes(deck.id, notes);
      toast(`${r.added} notes added`); render();
    } catch (e) { console.error(e); toast('Import failed: ' + e.message, 6000); }
  });
}

async function exportTsv(deck) {
  const notes = await db.byIndex('notes', 'deckId', deck.id);
  const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ');
  const lines = ['#separator:tab', '#html:true', '#tags column:3',
    ...notes.map(n => n.type === 'cloze' ? [n.text, n.extra, n.tags.join(' ')].map(clean).join('\t') : [n.text, n.back, n.tags.join(' ')].map(clean).join('\t'))];
  download(`${deck.name.replace(/[^\w-]+/g, '_')}.txt`, lines.join('\n'), 'text/plain');
  toast('Import in Anki with File › Import (Cloze note type)');
}

const toBase64 = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f); });

// ---------- AI builder ----------
async function generate(payload, code, onProgress) {
  const resp = await fetch('/api/generate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-rounds-code': code }, body: JSON.stringify(payload) });
  if (!resp.ok) { let m = `Server error ${resp.status}`; try { m = (await resp.json()).error || m; } catch {} throw new Error(m); }
  const reader = resp.body.getReader(), dec = new TextDecoder();
  let buf = '', json = '', lastCount = 0, stop = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = chunk.split('\n').find(l => l.startsWith('data:'));
      if (!line) continue;
      let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta') {
        json += ev.delta.partial_json;
        const n = (json.match(/"tier"\s*:/g) || []).length;
        if (n !== lastCount) { lastCount = n; onProgress(n); }
      } else if (ev.type === 'message_delta') stop = ev.delta?.stop_reason || stop;
      else if (ev.type === 'error') throw new Error(ev.error?.message || 'Claude API error');
    }
  }
  try { return JSON.parse(json); }
  catch { throw new Error(stop === 'max_tokens' ? 'The deck was too long to finish — lower the card count and try again.' : 'Could not read the generated cards. Try again.'); }
}

async function showPreview(result, meta) {
  const cards = (result.cards || []).sort((a, b) => (a.tier || 9) - (b.tier || 9));
  // QA: validate cloze syntax and flag near-duplicate fronts (> 0.88 similarity)
  const fronts = cards.map(c => plain(c.text));
  const flags = cards.map((c, i) => {
    const f = validateCloze(c.text);
    for (let j = 0; j < i; j++) if (store.similarity(fronts[i], fronts[j]) > 0.88) { f.push(`near-duplicate of #${j + 1}`); break; }
    return f;
  });
  const coverage = (result.objectives || []).map((lo, i) => `LO${i + 1}: ${cards.filter(c => c.tags?.includes(`LO${i + 1}`)).length}`).join(' · ');
  const box = document.getElementById('preview');
  box.replaceChildren(h(`
    <div class="card-box">
      <b>${cards.length} cards</b> <span class="small muted">· ${cards.reduce((a, c) => a + clozeOrdinals(c.text).length, 0)} reviews</span>
      ${coverage ? `<p class="small muted">${esc(coverage)}</p>` : ''}
      ${result.notes ? `<details><summary class="small">Notes from the builder</summary><p class="small">${esc(result.notes)}</p></details>` : ''}
      <button class="btn primary block" id="saveDeck" style="margin-top:10px">Save to “${esc(meta.deckName.split('::').pop())}”</button>
    </div>
    <div class="card-box" id="cardList"></div>`));
  const list = document.getElementById('cardList');
  cards.forEach((c, i) => {
    const el = h(`<label class="list-item row" style="align-items:flex-start">
      <input type="checkbox" ${flags[i].length ? '' : 'checked'} data-i="${i}" style="margin-top:5px;width:20px;height:20px">
      <div class="grow"><div class="small muted">#${i + 1} · Tier ${c.tier || '?'}</div><div>${esc(c.text).replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, '<span class="cloze">$2</span><sup class="muted">$1</sup>')}</div>
      <div class="small muted">${esc(plain(c.extra)).slice(0, 200)}</div>
      ${flags[i].length ? `<div class="flag">⚠ ${esc(flags[i].join(', '))}</div>` : ''}
      <div>${(c.tags || []).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div></div></label>`);
    list.append(el);
  });
  document.getElementById('saveDeck').onclick = async () => {
    const keep = [...list.querySelectorAll('input[type=checkbox]')].filter(x => x.checked).map(x => cards[Number(x.dataset.i)]);
    if (!keep.length) return toast('Nothing selected.');
    const deck = (await store.findDeckByName(meta.deckName)) || await store.createDeck({ name: meta.deckName, source: meta.source, license: meta.license });
    const r = await store.addNotes(deck.id, keep.map(c => ({ text: c.text, extra: c.extra, tags: c.tags })));
    toast(`Saved ${r.added} notes · ${r.cards} cards`);
    stack.length = 0; go('deck', { id: deck.id });
  };
  box.scrollIntoView({ behavior: 'smooth' });
}

// ---------- boot ----------
(async () => {
  cfg = await store.settings();
  try { if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js'); } catch {}
  try { if (navigator.storage?.persist) navigator.storage.persist(); } catch {}
  go('decks');
})();
