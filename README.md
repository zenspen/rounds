# Rounds

Spaced-repetition flashcards for med students. It's a phone-first web app you add to the home screen. It schedules with FSRS, imports Anki decks, and has two things Anki doesn't: a **lecture-to-cards builder** and a time-boxed **Final review** mode. The builder runs the "Anki Cloze Deck Builder" method automatically.

## What's in it

| Feature | Notes |
|---|---|
| FSRS scheduling | FSRS-4.5 with a target-retention slider. 90% by default; raise it to 93–95% close to boards. Anki-style 4 AM day rollover. |
| Cloze + basic cards | Anki `{{c1::answer::hint}}` syntax. Each cloze number becomes one card. |
| Import | `.apkg` / `.colpkg` (old and new Anki formats, with images), Anki text export (`Text<TAB>Extra<TAB>Tags`), CSV, Rounds backups. Cards come in as new; Anki review history isn't carried over yet. |
| Build from lecture | Attach slides (PDF) and/or paste the transcript. Claude writes cloze cards using the method: LOs first, merge rules, cue clozes, "why" plus a mnemonic in Extra, Exam/LO/HighYield tags. The built-in QA flags bad cloze syntax and near-duplicate fronts (>0.88), and you review every card before saving. |
| Final review | Pick 15 min to 2 h. It ranks cards by how likely you are to miss them (low recall, lapses, Again presses, seen-once-recently, HighYield), sizes the set to your own median seconds per card, and leaves your real schedule untouched. |
| Browse / edit | Search by text or `tag:LO3`, edit, suspend, delete. Editing a cloze note adds cards for any new cloze numbers. |
| Export | Per-deck "Export for Anki" text file, and a full JSON backup. |
| Offline | A service worker caches the app. All data lives in the browser's IndexedDB on that device. |
| Library | Free decks under share-friendly licenses, each showing its source and license. Ships with a 32-note adrenal/HPA starter deck. |

## Deploy (same GitHub → Cloudflare flow as the other builds)

```bash
npm install
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY   # your Claude API key (console.anthropic.com)
npx wrangler secret put APP_PASSCODE        # share this code only with friends
npx wrangler deploy                         # → rounds.workbench-co.workers.dev
```

Or connect the GitHub repo in Cloudflare → Workers → Import a repository, then add the two secrets under Settings → Variables. For local dev, copy `.dev.vars.example` to `.dev.vars` and run `npm run dev`.

`npm test` runs the scheduler, cloze and import tests.

**Builder cost.** Every build is one Claude call billed to your key. The passcode stops strangers from spending it. To use a different model, set a `MODEL` variable.

**Service worker.** Bump `VERSION` in `public/sw.js` when you deploy so phones pick up the new files.

## Content: what you can and can't bundle

- **Fine to bundle (with attribution):** OpenStax *Anatomy & Physiology 2e* and other OpenStax books are CC BY 4.0. Run chapter text through the builder, set Source to the book and chapter and License to "CC BY 4.0", then add the JSON to `public/library/` and list it in `index.json`.
- **Non-commercial only:** Radiopaedia is CC BY-NC-SA. It works for a free app; if you ever charge, it has to come out.
- **Don't bundle:** AnKing / AnkiHub decks, First Aid, Boards & Beyond, Sketchy, UWorld, Pathoma, StatPearls.com content. Students can still import their *own* copies with "Import .apkg". That's personal use, and it's how most people would move over.
- **Strongest moat:** the builder. Every student's own lecture slides become cards in minutes, and that's content nobody else has.

## Files

```
public/            static app (served by Workers Assets)
  js/fsrs.js       scheduler
  js/cloze.js      cloze parsing, rendering, QA
  js/store.js      decks/cards/queues/final review
  js/apkg.js       Anki import (loads fflate, sql.js, fzstd from jsDelivr only when importing)
  js/app.js        UI
  library/         open-license decks
src/worker.js      serves assets + POST /api/generate (streams Claude output)
```

## Roadmap ideas

Import Anki scheduling so people keep their progress; sync across devices (Cloudflare D1 + login); FSRS parameter optimization from your own review log; image occlusion; a shared class deck that classmates can suggest edits to.
