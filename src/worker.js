// Cloudflare Worker: serves the app (static assets) and one API route that turns
// lecture material into cloze cards with Claude. Secrets (set with wrangler):
//   ANTHROPIC_API_KEY  – your Claude API key
//   APP_PASSCODE       – shared code your friends type in, so strangers can't spend your credits
const MODEL = 'claude-sonnet-5-5';

const SYSTEM = `You build Anki-style CLOZE flashcards for a medical student. Follow this method exactly.

SOURCES: Use ONLY the material provided. Never invent facts. If you add a derived answer, write "derived" in extra. If the material looks incomplete or unreadable, say so in "notes".

WORKFLOW
1. Extract learning objectives (LOs) first; if none are given, build them from slide titles. Cover every part of every LO. Items marked mandatory ("drugs to know", red/starred text) are mandatory. Cut anything not tied to an LO or a mandatory item.
2. Weight lecturer emphasis ("remember this", "boards"); skip asides.
3. Target the card count requested. Merge rather than multiply. Fewer high-yield cards beat many thin ones.

CARD RULES
- Cloze only, Anki syntax {{c1::answer}} or {{c1::answer::hint}}. Short, atomic, complete grammatical sentences with the verb visible. Difficulty about 50/50.
- Order easiest first: tier 1 definitions/associations; tier 2 single-step mechanisms; tier 3 lists, numbers, adverse effects, contraindications; tier 4 comparisons and clinical vignettes.
- No two cards may have indistinguishable fronts. Keep the discriminating subject visible; hide only the answer.
- Spell out acronyms the first time. No slide numbers or names of people in cards.
- MERGE under ONE cloze number: opposite/contrast pairs (high/low, increased/decreased), parallel clauses, ordered sequences (CRH -> ACTH -> cortisol), complementary numbers (80% and 20%), a label with its findings, coordinated items of the same kind (2-3 per cloze, at most 4 groups). Do NOT merge answers of different kinds.
- CUE CLOZE: when a drug, disease, hormone or condition name identifies the answer, hide it as its own cloze number.
- Cloze only the word carrying the meaning: [increased] ACTH; [hypo]natremia (all prefixes in a sentence share one number); gluco[neogenesis]. Define jargon in parentheses the first time.
- Add reasoning-chain cards (cause -> feedback -> result), decision-tree cards (if X then Y) and source cards for intermediates.
- Never let a stem state the answer of a sibling card. No cards about lecturer slips (put slips in extra).
- Cloze numbers must be consecutive from c1, braces balanced, no empty cloze.

EXTRA FIELD (back): explain WHY in 1-3 sentences, not a restatement. Every drug and diagnosis gets a mnemonic that follows pathway order plus a short "what is blocked, what is not"; mark invented mnemonics "(mine)". Flag lecturer slips and source conflicts (follow slides over a slip).

TAGS: the exam tag given, LO1..LOn, and HighYield for what the lecturer stressed.

Return everything by calling the save_cards tool once.`;

const TOOL = {
  name: 'save_cards',
  description: 'Save the finished deck.',
  input_schema: {
    type: 'object',
    properties: {
      objectives: { type: 'array', items: { type: 'string' }, description: 'LO1..LOn text' },
      cards: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Cloze sentence with {{c1::...}}' },
            extra: { type: 'string', description: 'Why / mnemonic / flags (simple HTML ok)' },
            tags: { type: 'array', items: { type: 'string' } },
            tier: { type: 'integer', minimum: 1, maximum: 4 },
          },
          required: ['text', 'extra', 'tags', 'tier'],
        },
      },
      notes: { type: 'string', description: 'Missing/unreadable sources, conflicts, lecturer slips, LO coverage line' },
    },
    required: ['objectives', 'cards', 'notes'],
  },
};

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

async function generate(request, env) {
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'Server has no ANTHROPIC_API_KEY set.' }, 500);
  if (env.APP_PASSCODE && request.headers.get('x-rounds-code') !== env.APP_PASSCODE) return json({ error: 'Wrong access code.' }, 401);

  const body = await request.json();
  const { text = '', pdfBase64 = '', examTag = 'Exam_1', target = 120, title = '' } = body;
  if (!text.trim() && !pdfBase64) return json({ error: 'Add lecture text or a PDF.' }, 400);

  const content = [];
  if (pdfBase64) content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } });
  if (text.trim()) content.push({ type: 'text', text: `<material>\n${text.slice(0, 400000)}\n</material>` });
  content.push({ type: 'text', text: `Lecture: ${title || 'untitled'}\nExam tag: ${examTag}\nTarget about ${Math.min(200, Math.max(10, Number(target) || 120))} cards. Build the deck now.` });

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.MODEL || MODEL,
      max_tokens: 32000,
      stream: true,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: 'tool', name: 'save_cards' },
      messages: [{ role: 'user', content }],
    }),
  });
  if (!upstream.ok) return json({ error: `Claude API ${upstream.status}: ${(await upstream.text()).slice(0, 500)}` }, 502);
  // Stream server-sent events straight through so long builds never time out.
  return new Response(upstream.body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/generate' && request.method === 'POST') {
      try { return await generate(request, env); } catch (e) { return json({ error: String(e.message || e) }, 500); }
    }
    if (url.pathname === '/api/health') return json({ ok: true, ai: Boolean(env.ANTHROPIC_API_KEY), passcode: Boolean(env.APP_PASSCODE) });
    return env.ASSETS.fetch(request);
  },
};
