import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newCard, review, retrievability, intervalDays, State, fmtInterval } from '../public/js/fsrs.js';
import { clozeOrdinals, renderCloze, validateCloze, plain } from '../public/js/cloze.js';
import { parseDelimited } from '../public/js/apkg.js';

const DAY = 864e5, t0 = Date.UTC(2026, 0, 1);

test('R equals target retention when elapsed = stability', () => {
  const c = { ...newCard(), state: State.Review, stability: 10, last: t0 };
  assert.ok(Math.abs(retrievability(c, t0 + 10 * DAY) - 0.9) < 1e-9);
  assert.equal(intervalDays(10), 10);
});

test('new card: Good walks learning steps then graduates', () => {
  let c = review(newCard(), 3, t0);
  assert.equal(c.state, State.Learning); assert.equal(c.due - t0, 10 * 60000);
  c = review(c, 3, c.due);
  assert.equal(c.state, State.Review);
  assert.equal(Math.round((c.due - c.last) / DAY), 4); // initial S(Good)=3.71 → 4d
});

test('Easy graduates immediately with longer interval than Good', () => {
  const e = review(newCard(), 4, t0);
  assert.equal(e.state, State.Review);
  assert.ok(e.due - t0 >= 13 * DAY);
});

test('review intervals grow on Good, lapse on Again', () => {
  let c = review(newCard(), 4, t0);
  const ivs = [];
  for (let i = 0; i < 5; i++) { const before = c.due; c = review(c, 3, c.due); ivs.push((c.due - before) / DAY); }
  for (let i = 1; i < ivs.length; i++) assert.ok(ivs[i] > ivs[i - 1], `intervals should grow: ${ivs}`);
  const s = c.stability;
  const l = review(c, 1, c.due);
  assert.equal(l.state, State.Relearning); assert.equal(l.lapses, 1); assert.ok(l.stability < s);
  const back = review(l, 3, l.due);
  assert.equal(back.state, State.Review);
});

test('ordering of buttons: Again < Hard < Good < Easy for a review card', () => {
  const c = { ...newCard(), state: State.Review, stability: 20, difficulty: 5, last: t0, due: t0 + 20 * DAY, reps: 3 };
  const d = [1, 2, 3, 4].map(g => review(c, g, t0 + 20 * DAY).due);
  assert.ok(d[0] < d[1] && d[1] < d[2] && d[2] < d[3], d.join());
});

test('fmtInterval', () => {
  assert.equal(fmtInterval(60000), '1m'); assert.equal(fmtInterval(4 * DAY), '4d'); assert.equal(fmtInterval(400 * DAY), '1.1y');
});

test('cloze render and ordinals', () => {
  const t = 'In {{c1::males}}, {{c2::FSH}} acts on {{c3::Sertoli cells::cell type}}.';
  assert.deepEqual(clozeOrdinals(t), [1, 2, 3]);
  assert.equal(renderCloze(t, 3, 'front'), 'In males, FSH acts on <span class="cloze">[cell type]</span>.');
  assert.equal(renderCloze(t, 2, 'back'), 'In males, <span class="cloze">FSH</span> acts on Sertoli cells.');
  assert.equal(plain(t), 'In males, FSH acts on Sertoli cells.');
  assert.deepEqual(validateCloze('{{c2::x}} only'), ['cloze numbers not consecutive from c1']);
  assert.deepEqual(validateCloze('{{c1::}} y'), ['empty c1']);
});

test('TSV import (Text<TAB>Extra<TAB>Tags) and basic CSV', () => {
  const n = parseDelimited('#separator:tab\nThe {{c1::clavicle}} is a strut.\tWhy\tExam_1 LO1\nFront,"Back, with comma",tag');
  assert.equal(n[0].text, 'The {{c1::clavicle}} is a strut.'); assert.deepEqual(n[0].tags, ['Exam_1', 'LO1']);
});

test('starter library deck passes cloze QA', () => {
  const deck = JSON.parse(readFileSync(new URL('../public/library/starter-adrenal.json', import.meta.url)));
  for (const n of deck.notes) assert.deepEqual(validateCloze(n.text), [], n.text);
});
