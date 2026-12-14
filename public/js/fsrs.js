// FSRS-4.5 scheduler (Free Spaced Repetition Scheduler), plain JS, no deps.
// Algorithm by the open-spaced-repetition project (MIT). Default weights below.
export const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031,
  1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];
const DECAY = -0.5;
const FACTOR = 19 / 81; // makes R(S, S) = 0.9
const MIN = 60 * 1000, DAY = 24 * 60 * MIN;

export const Rating = { Again: 1, Hard: 2, Good: 3, Easy: 4 };
export const State = { New: 0, Learning: 1, Review: 2, Relearning: 3 };

export const defaults = {
  retention: 0.9,
  maxIntervalDays: 3650,
  learningSteps: [1, 10],    // minutes
  relearningSteps: [10],     // minutes
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function newCard() {
  return { state: State.New, due: 0, stability: 0, difficulty: 0, reps: 0, lapses: 0, step: 0, last: 0 };
}

export function retrievability(card, now = Date.now()) {
  if (card.state === State.New || !card.stability) return 0;
  const t = Math.max(0, (now - card.last) / DAY);
  return Math.pow(1 + FACTOR * t / card.stability, DECAY);
}

const initS = g => Math.max(W[g - 1], 0.1);
const initD = g => clamp(W[4] - Math.exp(W[5] * (g - 1)) + 1, 1, 10);
function nextD(d, g) {
  const delta = -W[6] * (g - 3);
  const dp = d + delta * ((10 - d) / 9);           // linear damping
  return clamp(W[7] * initD(4) + (1 - W[7]) * dp, 1, 10); // mean reversion
}
function recallS(d, s, r, g) {
  const hard = g === 2 ? W[15] : 1, easy = g === 4 ? W[16] : 1;
  return s * (1 + Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) *
    (Math.exp((1 - r) * W[10]) - 1) * hard * easy);
}
function forgetS(d, s, r) {
  const v = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]);
  return Math.min(v, s);
}
export function intervalDays(s, opts = defaults) {
  const iv = (s / FACTOR) * (Math.pow(opts.retention, 1 / DECAY) - 1);
  return clamp(Math.round(iv), 1, opts.maxIntervalDays);
}

// Returns a NEW card object; does not mutate.
export function review(card, g, now = Date.now(), opts = defaults) {
  const c = { ...card };
  const r = retrievability(card, now);
  if (c.state === State.New) {
    c.difficulty = initD(g);
    c.stability = initS(g);
  } else if (c.state === State.Review) {
    c.difficulty = nextD(c.difficulty, g);
    c.stability = g === 1 ? forgetS(card.difficulty, card.stability, r) : recallS(card.difficulty, card.stability, r, g);
  } else {
    // learning/relearning steps: adjust difficulty, keep stability until graduation
    c.difficulty = nextD(c.difficulty, g);
  }
  c.reps += 1;
  c.last = now;

  const toReview = () => {
    c.state = State.Review; c.step = 0;
    c.due = now + intervalDays(c.stability, opts) * DAY;
  };
  const stepsFor = s => (s === State.Relearning ? opts.relearningSteps : opts.learningSteps);

  if (card.state === State.Review) {
    if (g === 1) {
      c.lapses += 1;
      const steps = opts.relearningSteps;
      if (steps.length) { c.state = State.Relearning; c.step = 0; c.due = now + steps[0] * MIN; }
      else toReview();
    } else toReview();
    return c;
  }

  // New / Learning / Relearning
  const learnState = card.state === State.Relearning ? State.Relearning : State.Learning;
  const steps = stepsFor(learnState);
  if (g === 4) { toReview(); return c; }
  if (g === 1) { c.state = learnState; c.step = 0; c.due = now + (steps[0] ?? 1) * MIN; return c; }
  if (g === 2) {
    c.state = learnState;
    const a = steps[c.step] ?? 1, b = steps[c.step + 1];
    c.due = now + (b ? (a + b) / 2 : a * 1.5) * MIN;
    return c;
  }
  // Good
  const next = (card.state === State.New ? 0 : c.step) + 1;
  if (next >= steps.length) toReview();
  else { c.state = learnState; c.step = next; c.due = now + steps[next] * MIN; }
  return c;
}

export function previewAll(card, now = Date.now(), opts = defaults) {
  return [1, 2, 3, 4].map(g => review(card, g, now, opts).due - now);
}

export function fmtInterval(ms) {
  const m = ms / MIN;
  if (m < 60) return `${Math.max(1, Math.round(m))}m`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)}h`;
  const d = h / 24;
  if (d < 31) return `${Math.round(d)}d`;
  if (d < 365) return `${(d / 30).toFixed(1).replace(/\.0$/, '')}mo`;
  return `${(d / 365).toFixed(1).replace(/\.0$/, '')}y`;
}
