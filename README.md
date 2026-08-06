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

This is what reads the nutrition cards. It is billed separately from your Claude Max subscription —
Max does not cover API use and gives you no API credit — but at roughly half a cent per photo, the
minimum top-up will last years.

The point of the next few steps is to build a spending cage around this key *before* it exists, so
that no bug, no runaway loop and no leaked address can cost you real money.

#### 2a. Create the account

1. Go to [console.anthropic.com](https://console.anthropic.com) and sign in. Use the same email as
   your Claude account if you like; it's a separate system either way, and signing in creates an
   "organization" with you as its admin.
2. Go to **Settings → Billing** and add a payment method, then buy the smallest credit top-up
   offered (a few dollars). Nothing works until there's credit on the account.

#### 2b. Set an organization-wide spend limit — the real backstop

This is the one that protects you absolutely, because it applies to everything on the account.

1. Go to **https://platform.claude.com/settings/limits**.
2. Under **Spend limits**, click **Set spend limit** (or **Change Limit** if one exists).
3. Enter **5**.

Your account starts on the "Start" tier, whose built-in ceiling is **$500 a month**. That is the
number you are replacing. Left alone, $500 is what stands between you and a mistake; $5 is the
number you actually want.

#### 2c. Create a workspace for the app

A workspace is a labelled box for API keys. It's worth the extra two minutes because it gives you a
one-click kill switch (see 2e).

1. Go to **https://platform.claude.com/settings/workspaces**.
2. Click **Create workspace** (some views label it **Add Workspace**).
3. Name it `meals-app`, pick any colour, click **Create**.

#### 2d. Create the key *inside* the workspace

1. Click `meals-app` in the workspace list. The console switches into that workspace — you'll see
   its name in the selector at the top left, and the address bar will read
   `/settings/workspaces/wrkspc_…`.
2. Click **API keys** in the left sidebar. Confirm the workspace selector still says `meals-app`.
3. Click **Create key** and give it any name you like — it's only a label to help you recognise it
   later, and nothing reads it. `meal-key` is as good as anything.
4. Copy the key now. You cannot view it again afterwards; if you lose it, delete it and make
   another.

> **This is the step that's easy to get wrong.** A key created from the general account settings
> page instead of from inside the workspace lands in the **Default Workspace** — the one workspace
> that cannot have limits set on it — and keys **cannot be moved between workspaces** afterwards.
> If you realise you did this, delete that key and create a new one from inside `meals-app`.

> **On per-workspace spend limits:** the console has been reorganized, and opening a workspace now
> switches the whole console into that workspace's context rather than showing a Limits tab. If a
> per-workspace spend limit is available it'll be on the workspaces *list* page, probably behind a
> **…** menu on the row. It's optional — the organization limit from 2b covers this workspace too,
> and is the stronger control of the two.

#### 2e. Know where the kill switch is

If you ever suspect the script's address has leaked, or the app starts behaving oddly, go to
**https://platform.claude.com/settings/workspaces**, click the **…** menu next to `meals-app`, and
choose **Archive**. That instantly revokes every key in the workspace and stops all spending. It
cannot be undone, but recovering is just making a new workspace and key and pasting the new key
into the script.

Simpler still if you only want to stop one key: open the workspace, go to **API keys**, and delete
the key. Same effect, and you can make another immediately.

That's a heavier hammer than rotating `SHARED_TOKEN` (see the troubleshooting table), so use it
when you want everything stopped now and sorted out afterwards.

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

   If it worked, the log will say the sheet is reachable and all 5 tabs exist, and report zero rows
   in Foods, Log and Days.

   **Zero rows is correct here.** All the script has done is create the tabs and write their header
   rows. Your meals and food library arrive later, the first time you tap **Sync now** on a phone
   (step 4).

   Now go and look at the sheet. If you already had it open in another browser tab, **refresh that
   page** — Google Sheets won't show tabs a script added while you were looking at it. Along the
   bottom you should see `People`, `Foods`, `Defaults`, `Log` and `Days`, each with a bold header
   row. The original blank `Sheet1` will still be there; it's harmless, delete it if you like.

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
3. Tap the **⋮** menu and choose **Install** (older versions of Chrome call it **Add to Home
   screen**).

   > You may also see **Create shortcut**. Don't use that one — it makes a bookmark that opens in a
   > browser tab with the address bar showing, and it won't work offline. **Install** is the one
   > that registers a real app: own icon, no address bar, works with no signal.
   >
   > Chrome only offers **Install** once it has checked the app's manifest, icons and service worker
   > over HTTPS. So if you see it, the deployment is sound. If you *only* see **Create shortcut**,
   > something is wrong with the deployment — check the address is the `https://…github.io/…` one
   > and not a local file.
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
cd ~/Developer/mealtracker && gh auth login
```

This asks a short series of questions. Answer them like this:

| Question | Answer |
|---|---|
| Where do you use GitHub? | **GitHub.com** |
| What is your preferred protocol for Git operations on this host? | **HTTPS** |
| Authenticate Git with your GitHub credentials? | **Y** |
| How would you like to authenticate GitHub CLI? | **Login with a web browser** |

Use the arrow keys to move between options and Enter to choose.

It then prints a **one-time code** (like `A1B2-C3D4`) and waits. Note the code, press Enter, and
your browser opens a GitHub page asking for it. Paste it in, click **Continue**, then **Authorize
github**. Back in Terminal you should see `✓ Logged in as …`.

Pick **HTTPS** rather than SSH — SSH needs a key pair you'd have to generate and register first,
for no benefit here. And **"Login with a web browser"** is what keeps this password-free: GitHub
issues the CLI a token once you approve it in the browser, so no password is ever typed into the
terminal.

Then:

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

Both phones pick up the change next time they open the app, and reload
themselves once when the new version takes over.

If a change still doesn't appear, close the app fully (swipe it out of the
recent-apps list, don't just background it) and reopen, then check the build
stamp at the bottom of Settings. If it's still wrong, use **Settings → Force
refresh app files**.

For a phone that's really stuck — particularly if it looks half-updated, e.g.
new styling but old behaviour — clear Chrome's cache, which is a separate layer
underneath the app's own:

> Android **Settings → Apps → Chrome → Storage & cache → Clear cache**

Use **Clear cache**, never **Clear storage**. Clear cache only drops downloaded
copies of files. Clear storage would wipe the app's local database — your logged
days and your sync settings — and you'd have to re-enter the script URL and
token.

GitHub Pages can also take a minute or two to publish. To check whether the
problem is the server or the phone, run:

```bash
curl -s https://sancorcodes.github.io/mealtracker/sw.js | grep -o "mealtracker-v[0-9]*"
```

If that shows the version you just pushed, the server is fine and it's the
phone's cache.

### When `apps-script/Code.gs` changes

Pushing to GitHub only updates the app. The script is a separate thing that
lives in your Google account, so it needs a separate two-step update:

1. Open [script.google.com](https://script.google.com) → **Meals backend**, select all the code in
   the editor, and paste the current contents of `apps-script/Code.gs` over it. Save.
2. **Deploy → Manage deployments →** click the **pencil** on the existing deployment → set
   **Version** to **New version** → **Deploy**.

Step 2 is the one people miss. Saving alone leaves the `/exec` URL serving the
old code, so the phones keep talking to the previous version and nothing appears
to change. The URL itself stays the same, so there's nothing to re-enter on the
phones.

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

**The sheet is the source of truth for the food list**, which has a consequence worth
understanding: if a food has a property the sheet has no column for, syncing quietly discards it.
That happened once — the shake's grouping was stripped on every sync, so the ingredients kept
flattening no matter how many times the app was updated. The app now notices and repairs it on
launch, but the real fix is that any new field on a food needs a matching column in
`TABS.Foods` in `Code.gs`.

**Only ever append columns to those lists, never insert one in the middle.** Rows in the sheet are
positional, so inserting a column shifts every value after it into the wrong field.

**Why the log stores its own calorie numbers** rather than looking them up: if you later correct a
meal's nutrition, days you already logged keep the values they were recorded with. Correcting a
typo today shouldn't silently rewrite your history.

**Names are the exception.** Renaming a food updates how it appears everywhere, including on days
already logged, because a rename doesn't change what you ate — it's the same food with a better
label. Only if a food is deleted from the library does an old day fall back to the name it was
recorded with. (The CSV export still contains the name as recorded at the time, since that's meant
to be the archive.)

---

## Things worth knowing

**Days you don't open don't count.** A day only enters your history once you touch it or mark it
untracked. Untouched days aren't quietly filled in with a default breakfast you may not have eaten.

**"Don't track today"** records a deliberate gap. In Trends it's a genuine break in the line, not a
drop to zero, so a holiday doesn't look like a day of fasting.

**Friday, Saturday and Sunday start untracked.** They open with the "not tracking this day" banner
and contribute nothing, because that's the normal pattern. Tap **Track it** on any of them and the
day behaves normally, with the usual breakfast pre-filled. Which days behave this way is per person
and editable under **Settings → Days you track**.

**The protein shake is one entry with four ingredients nested underneath it.** The parent row shows
the shake's total and how many ingredients are in it; tap the row to fold the ingredients out, tap
its tick to take the whole shake in or out at once. Each ingredient keeps its own tick, so dropping
the banana leaves the rest alone. The parent's tick shows a dash when only some are in.

It stays folded up by default so it takes one line rather than five, and remembers whether you left
it open. The components are:

| Component | Portion | Cal |
|---|---|---|
| Truvani protein | 1 scoop (vanilla and chocolate are identical) | 130 |
| Banana | 1/6 banana (16.5 g) | 17.5 |
| PB powder | 1/2 tbsp | 15 |
| Psyllium fiber | 7 g | 25 |

All four together come to 187.5 cal and 22 g protein.

**Press and hold anything to say how much.** Tapping a chip or an item adds one serving; holding it
for half a second opens an amount dialog with quick ×0.5 to ×4 buttons and a box for anything else.
Two tablespoons of peanut butter is hold → ×2 → Save, and the item then shows a **×2** badge. It
works on the meal rows too, not just the chips.

The multiplier is stored on the logged item, so it syncs, appears in the CSV export, and is part of
your history rather than a display trick. Removing an item clears its amount — re-adding starts
back at one serving.

**Every scan is checked before it's saved.** Claude fills in the form; nothing is written until you
tap Save. Values it wasn't confident about are outlined in amber. This matters because a misread
number would follow that meal around forever.

**Costs.** Roughly half a cent per card scanned. Scanning four new meals a week is about 15 cents a
month. The $5 organization limit is there so a mistake can't become expensive — you'd have to scan
several thousand cards in a month to reach it.

You can see exactly what's been spent at any time on the **Usage** page in the console, filtered to
the `meals-app` workspace.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| "Got a web page instead of data" | The deployment's access isn't set to "Anyone". Redeploy with that setting. |
| "Wrong token" | The token in the app's Settings doesn't match `SHARED_TOKEN` in the script. |
| "The API key was rejected" | Re-paste `ANTHROPIC_API_KEY` in the script properties. |
| "Out of API credit" | Either genuinely out of credit, or you've hit the $5 spend limit from step 2b. Check **Settings → Limits** and the **Usage** page before topping up — at half a cent a scan, hitting $5 means something is wrong, not that you're scanning a lot. |
| Sync dot stays amber | Changes are queued. It's normal offline; if it persists online, open Settings → Sync and read the message under the boxes. |
| You edited the sheet and the app didn't notice | Tap the dot in the top right to sync. |
| You think the address leaked | Change `SHARED_TOKEN` in the script properties, then update it in both phones' Settings. |
| A phone has lost its sync settings | Reconnect it — see **Finding the connection details again** below. Nothing is lost; the data is on the sheet. |

**To change the token**, edit the `SHARED_TOKEN` script property, click Save, then re-save the
connection on both phones. You do not need to redeploy.

### Finding the connection details again

The web app URL and token live only on each phone, so anything that clears a phone's storage —
reinstalling the app, "Clear storage" in Chrome, a factory reset — takes them with it. **No data is
lost**: it's all on the sheet, and reconnecting pulls it back.

**The URL.** Two places:

- **From the other phone**, if it's still connected: Settings → Sync. The top box holds the URL in
  plain text, ready to copy. (The token below it is masked.)
- **From the script**: [script.google.com](https://script.google.com) → **Meals backend** →
  **Deploy** → **Manage deployments**. The active deployment shows the Web app URL with a copy
  button. It ends in `/exec`.

  > Use **Manage deployments**, not **New deployment**. A new deployment mints a *different* URL
  > and the old one keeps working, so you can end up with two phones talking to two deployments of
  > the same script — which is a genuinely confusing thing to debug later.

**The token** is the `SHARED_TOKEN` script property: same project → gear icon (**Project Settings**)
→ **Script properties**.

Paste both into Settings → Sync, **Save connection**, then **Sync now**.

> Worth doing once, now: copy the URL and token into your password manager. Reinstalling the app is
> the standard fix for a stuck icon or a stubborn cache, and it wipes exactly these two values.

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
