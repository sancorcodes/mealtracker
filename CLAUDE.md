# Meals — working notes

A calorie tracker for **Santiago and his partner Shawn**, built July 2026 to replace a Google
Sheet planner that needed a laptop. Installed on both their Android phones.

- Live: <https://sancorcodes.github.io/mealtracker/> (GitHub Pages, repo `sancorcodes/mealtracker`)
- Full setup and user-facing docs: [README.md](README.md)

**Santiago is not a programmer.** Explain things in plain English, say what a change costs and what
could go wrong, and give click-by-click steps for anything involving accounts. Keep the technical
reasoning in code comments and the README, not in conversation.

## Shape of the thing

Plain HTML/CSS/ES modules, no build step, no dependencies — deliberately, so it stays maintainable
and still works in five years. Data lives on-device in IndexedDB and syncs through a standalone
Google Apps Script to a private Google Sheet. That script also holds the Anthropic API key used to
read nutrition-label photos, so no key is ever on a phone or in this repo.

```
Phone (IndexedDB, offline-first) → Apps Script (holds the key) → Google Sheet (shared truth)
                                                               → Claude (reads card photos)
```

## Deploying is TWO things

1. **The app**: `git push` — GitHub Pages serves it, phones update themselves on next launch.
2. **The script**: if `apps-script/Code.gs` changed, paste it into script.google.com AND
   **Deploy → Manage deployments → pencil → Version: New version → Deploy**.

Skipping step 2's redeploy is the classic mistake: saving alone leaves `/exec` serving the old
code, so the phones talk to the previous version and nothing appears to change.

Bump `BUILD` in `js/app.js` and `CACHE` in `sw.js` on every deploy. `BUILD` shows at the bottom of
Settings, which is the only way to tell from a phone what it is actually running.

## Tests

`python3 -m http.server 8777` then open `/test/test.html`. The tab title reports pass/fail.

The load-bearing ones reproduce the original spreadsheet's own figures — Santi's Monday at 1,544
cal / 296.12 remaining, Shawn's at 1,284 / 456.37. They're built from **explicit rows**, not from
the current defaults, precisely so that changing a recipe can't quietly invalidate the one check
that proves the arithmetic matches the source data. Keep it that way.

## Things that cost real time to work out

Each of these looked like something else at first. If a symptom here recurs, start with the cause.

- **A change won't appear on a phone.** Two caches are stacked: the app's own, and Chrome's HTTP
  cache underneath it. GitHub Pages sets a 10-minute max-age, so a plain `fetch()` can return
  stale files — and different files landing on different sides of that produced a phone running
  the new stylesheet against old JavaScript. `sw.js` now uses `{cache:'reload'}` on install and
  `{cache:'no-cache'}` at runtime. Don't remove either. Settings → **Force refresh app files** is
  the escape hatch; it never touches IndexedDB.

- **A food's property vanishes after syncing.** The sheet is the source of truth for the food
  list, so any field without a column in `TABS.Foods` is silently dropped on every pull. This
  flattened the modular shake repeatedly. **Any new field on a food needs a matching column in
  `Code.gs`.** `seedIfEmpty` repairs known cases and runs after every pull as a backstop.

- **Only ever APPEND columns to `TABS`, never insert.** Sheet rows are positional. Inserting
  `untracked_days` before `updated_at` made every People row read its timestamp as a weekday list.

- **Don't gate migrations behind a version number.** A phone recorded a new seed version while
  running older code that couldn't act on it, so the migration was skipped forever. The reconcile
  in `seedIfEmpty` is content-checked and idempotent, and runs every launch. Keep it that way.

- **Log rows freeze nutrition, not names.** Numbers are copied into the log so correcting a meal's
  calories can't rewrite history. Names resolve to the food's *current* name, falling back to the
  recorded one only for a food deleted from the library — otherwise a rename never reaches days
  already logged and looks broken.

- **Apps Script POSTs must be `Content-Type: text/plain`.** Anything else triggers a CORS
  preflight that Apps Script cannot answer.

## Known data corrections

Both documented at the bottom of the README:

- The source sheet's Monday macro totals were short by exactly one evening shake (its calorie
  column summed all eight rows; the macro columns stopped one row early). Ours are correct; the
  tests assert the discrepancy is precisely one shake.
- `PC carribean sweet potato` was listed at 116 g protein for an 830 cal meal. Recorded as 16 g and
  flagged in-app pending a check against the physical card.
