// Anki-compatible cloze parsing: {{c1::answer}} or {{c1::answer::hint}}
const RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

export function clozeOrdinals(text) {
  const set = new Set();
  for (const m of text.matchAll(RE)) set.add(Number(m[1]));
  return [...set].sort((a, b) => a - b);
}

export const isCloze = text => /\{\{c\d+::/.test(text || '');

export function renderCloze(text, ord, side) {
  return text.replace(RE, (_, n, ans, hint) => {
    if (Number(n) !== ord) return ans;
    if (side === 'front') return `<span class="cloze">[${hint ? escapeHtml(hint) : '…'}]</span>`;
    return `<span class="cloze">${ans}</span>`;
  });
}

// Plain-text version for search / duplicate checks
export function plain(html) {
  return String(html || '')
    .replace(RE, (_, n, ans) => ans)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim();
}

// QA checks from the deck-builder method: balanced braces, no empty cloze, consecutive numbers from c1
export function validateCloze(text) {
  const problems = [];
  const open = (text.match(/\{\{/g) || []).length, close = (text.match(/\}\}/g) || []).length;
  if (open !== close) problems.push('unbalanced {{ }}');
  for (const m of text.matchAll(RE)) if (!m[2].trim()) problems.push(`empty c${m[1]}`);
  const ords = clozeOrdinals(text);
  if (!ords.length) problems.push('no cloze');
  ords.forEach((n, i) => { if (n !== i + 1) problems.push('cloze numbers not consecutive from c1'); });
  return [...new Set(problems)];
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
