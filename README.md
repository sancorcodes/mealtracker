# Meals

A phone app for tracking what you and Shawn eat each day, built on top of a Google Sheet.

It opens to today already filled in with your usual breakfast and lunch, leaves dinner as the one
thing to choose, and shows how the day stands against your calorie target. You can add a new meal
by photographing the nutrition card on the back. Everything is saved on the phone first, so it
works with no signal, and syncs to a Google Sheet that both phones share.

---

## Setup

There are four things to set up. It takes about twenty minutes once, and then you never touch it
again. Do them in order — each one produces something the next one needs.

**A note before you start:** nowhere in this process should you send anyone a password, including
me. The one secret involved (your API key) gets pasted directly into Google's script editor and
nowhere else.

### 1. Make the Google Sheet

1. Go to [sheets.new](https://sheets.new) — this creates a new, blank spreadsheet.
2. Name it something like **Meals data**.
3. **Leave the sharing alone.** A new sheet is private to you, which is what you want. Do *not*
   set it to "Anyone with the link."
4. To let Shawn see it, click **Share** and add his email address specifically.
5. Look at the address bar. You'll see something like:
   ```
   https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit
   ```
   Copy the long jumble between `/d/` and `/edit`. That's the **Sheet ID**. Keep it handy.

### 2. Get an API key for photo reading

This is what reads the nutrition cards. It's billed separately from your Claude subscription — your
Max plan does not cover it — but at roughly half a cent per photo, the $5 minimum will last years.

1. Go to [console.anthropic.com](https://console.anthropic.com) and sign in.
2. Create a **new workspace** called something like `meals-app`, and set a **monthly spend limit of
   $2** on it. This is the safety net: even in the worst case, nothing can run up a real bill.
3. Inside that workspace, create an **API key**. Copy it. You'll paste it in the next step and
   won't be able to see it again afterwards.
4. Add $5 of credit to the account if you haven't already.

### 3. Set up the script

The script is the piece that talks to both the sheet and Claude. It holds your API key so your
phones never have to.

1. Go to [script.google.com](https://script.google.com) and click **New project**.

   > Do this from script.google.com, **not** from the sheet's Extensions menu. A script created
   > from inside the sheet can be opened by anyone who can edit the sheet — meaning Shawn, or
   > anyone you ever share it with, could read your API key. Creating it separately keeps the data
   > and the key apart.

2. Name the project **Meals backend**.
3. Delete whatever code is in the editor, and paste in the entire contents of
   [`apps-script/Code.gs`](apps-script/Code.gs) from this project.
4. Click the **gear icon (Project Settings)** in the left sidebar. Scroll to **Script properties**
   and click **Add script property** three times, to add:

   | Property | Value |
   |---|---|
   | `SHEET_ID` | the long jumble you copied in step 1 |
   | `SHARED_TOKEN` | any long random string you invent — see below |
   | `ANTHROPIC_API_KEY` | the key from step 2 |

   For `SHARED_TOKEN`, mash the keyboard for 30-odd characters, or use a password manager's
   generator. It's the thing that stops a stranger who somehow found your script's address from
   reading your data. It doesn't need to be memorable; you'll paste it into each phone once.

5. Click **Save**.
6. Back in the editor, choose **selfTest** from the function dropdown at the top and click **Run**.
   Google will ask you to authorise the script — this is it asking permission to touch *your own*
   sheet, which is expected. Approve it. You'll pass a "Google hasn't verified this app" screen;
   click **Advanced** → **Go to Meals backend**. That warning is about the script being yours
   rather than a published product, not about it being unsafe.

   If it worked, the log will say the sheet is reachable and the tabs were created. Go and look at
   the sheet — it should now have `People`, `Foods`, `Defaults`, `Log` and `Days` tabs.

7. Click **Deploy** → **New deployment**. Click the gear next to "Select type" and choose
   **Web app**. Then:
   - **Execute as:** Me
   - **Who has access:** Anyone
   - Click **Deploy**, approve again if asked.

   > "Anyone" sounds alarming and is worth understanding. Your phones have to reach this without
   > signing into Google, and this is the only setting that allows that. What protects it is that
   > the address is long and unguessable *and* every request must carry your `SHARED_TOKEN`. Treat
   > the address like a password. Nobody can extract your API key through it — the key is only ever
   > used inside the script.

8. Copy the **Web app URL** it gives you. It ends in `/exec`. Open it in a browser: you should see
   a small "Meals backend — Ready" page. If it lists problems instead, fix those first.

### 4. Put the app on your phones

1. First, publish the app (see **Deploying** below) — this gives you a web address.
2. On each phone, open that address in Chrome.
3. Tap the **⋮** menu → **Add to Home screen**. It now behaves like any other app.
4. Open it, go to **Settings → Sync**, and paste in:
   - the **Web app URL** from step 3.8
   - the **`SHARED_TOKEN`** you invented
5. Tap **Save connection**, then **Sync now**. The first sync copies your meal library into the
   sheet. Do this on your phone first, then Shawn's — the second phone will pull down what the
   first one uploaded rather than seeding it twice.

---

## Deploying

The app is a folder of plain files with no build step, which is why updating it is a single
command and why it will still work in five years.

**First time:**

```bash
cd ~/Developer/mealtracker
gh auth login
```

That opens a browser where you approve access — no password is typed anywhere, and I never see
your credentials. Then:

```bash
gh repo create mealtracker --private --source=. --push
```

Then turn on GitHub Pages: on github.com open the repo → **Settings** → **Pages** → under
"Branch" pick `main` and `/ (root)` → **Save**. After a minute your app is live at
`https://sancorcodes.github.io/mealtracker/`.

> A private repo needs a paid GitHub plan to use Pages. If you'd rather not pay, use
> `--public` instead of `--private`: the app's *code* becomes public, which is harmless — it
> contains no data, no keys, and no sheet address. Your data stays in your private Google Sheet.

**Any time after that:**

```bash
cd ~/Developer/mealtracker && git add -A && git commit -m "update" && git push
```

Both phones pick up the change next time they open the app.

---

## How it fits together

```
Your phone  ─┐
             ├─→  Apps Script  ─→  Google Sheet   (shared data)
Shawn's     ─┘    (holds key)  └─→  Claude        (reads card photos)
```

- **Your phone** keeps a full copy of everything, so the app opens instantly and works offline.
  Changes queue up and go out when you have signal.
- **The Apps Script** is the only thing that touches the sheet or the API key.
- **The sheet** is the shared source of truth and stays readable and editable by hand.

### The sheet's tabs

| Tab | What's in it |
|---|---|
| `People` | You and Shawn, and your daily calorie targets |
| `Foods` | Every meal and food the app knows about |
| `Defaults` | Which items fill in automatically, for whom, on which days |
| `Log` | One row per thing eaten, per person, per day |
| `Days` | One row per person per day, recording tracked vs not tracked |

You can read and even edit these by hand; the app picks up changes on the next sync. What you
should *not* do is rename tabs, reorder columns, or delete the header row — that's the one way to
confuse it.

**Why the log stores its own calorie numbers** rather than looking them up: if you later correct a
meal's nutrition, days you already logged keep the values they were recorded with. Correcting a
typo today shouldn't silently rewrite your history.

---

## Things worth knowing

**Days you don't open don't count.** A day only enters your history once you touch it or mark it
untracked. Untouched days aren't quietly filled in with a default breakfast you may not have eaten.

**"Don't track today"** records a deliberate gap. In Trends it's a genuine break in the line, not a
drop to zero, so a holiday doesn't look like a day of fasting.

**Every scan is checked before it's saved.** Claude fills in the form; nothing is written until you
tap Save. Values it wasn't confident about are outlined in amber. This matters because a misread
number would follow that meal around forever.

**Costs.** Roughly half a cent per card scanned. Scanning four new meals a week is about 15 cents a
month. The $2 workspace cap is there so a mistake can't become expensive.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| "Got a web page instead of data" | The deployment's access isn't set to "Anyone". Redeploy with that setting. |
| "Wrong token" | The token in the app's Settings doesn't match `SHARED_TOKEN` in the script. |
| "The API key was rejected" | Re-paste `ANTHROPIC_API_KEY` in the script properties. |
| "Out of API credit" | Top up at console.anthropic.com. |
| Sync dot stays amber | Changes are queued. It's normal offline; if it persists online, open Settings → Sync and read the message under the boxes. |
| You edited the sheet and the app didn't notice | Tap the dot in the top right to sync. |
| You think the address leaked | Change `SHARED_TOKEN` in the script properties, then update it in both phones' Settings. |

**To change the token**, edit the `SHARED_TOKEN` script property, click Save, then re-save the
connection on both phones. You do not need to redeploy.

---

## For anyone reading the code

No build step, no dependencies, no framework. Plain ES modules served as static files.

| File | Does |
|---|---|
| `js/model.js` | All the arithmetic. Pure functions, no DOM — this is where day assembly, totals and the trend series live. |
| `js/store.js` | IndexedDB plus the outbox of unsent changes. |
| `js/sync.js` | Talks to Apps Script. Note the `text/plain` content type — it's deliberate, to dodge a CORS preflight Apps Script can't answer. |
| `js/scan.js` | Camera, image downscaling, confirm-before-save. |
| `js/chart.js` | The SVG trend chart, including the gap handling. |
| `js/app.js` | Screens and event wiring. |
| `apps-script/Code.gs` | The backend. Paste into a standalone Apps Script project. |
| `test/test.html` | Model tests. Serve the folder and open it; the tab title reports pass/fail. |

Run the tests with any static server:

```bash
cd ~/Developer/mealtracker && python3 -m http.server 8777
```

then open `http://localhost:8777/test/test.html`. The service worker deliberately does not register
on localhost, so you always see your latest edits.

### A note on the source spreadsheet

The seed data came from the original planner sheet. Two things in it were wrong and are corrected
here:

- **`PC carribean sweet potato`** was listed at 116 g protein against 830 calories, which is
  impossible alongside its 132 g of carbs and 26 g of fat. Recorded as 16 g and flagged in the app
  for a check against the physical card.
- **Monday's macro totals** in the planner were each short by exactly one evening protein shake —
  the calorie column summed all eight rows, but the fat/carbs/protein/fiber columns stopped one row
  early. Shawn's column was unaffected because he had no evening shake that day. The tests assert
  the corrected figures and prove the discrepancy is precisely one shake.
