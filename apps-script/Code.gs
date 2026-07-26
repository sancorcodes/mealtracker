/**
 * Meals — Google Apps Script backend.
 *
 * This is the only thing that touches the spreadsheet, and the only place the
 * Anthropic API key exists. The phones hold a shared token and nothing else.
 *
 * SETUP (see README.md for the click-by-click version):
 *   1. Create a NEW, PRIVATE Google Sheet. Copy its ID out of the URL:
 *        https://docs.google.com/spreadsheets/d/THIS_PART_HERE/edit
 *   2. Go to script.google.com and create a STANDALONE project (not from the
 *      sheet's Extensions menu — see the note below). Paste this file in.
 *   3. Project Settings → Script properties, add three:
 *        SHEET_ID          the ID from step 1
 *        SHARED_TOKEN      any long random string you invent
 *        ANTHROPIC_API_KEY your key from console.anthropic.com
 *   4. Deploy → New deployment → Web app
 *        Execute as:      Me
 *        Who has access:  Anyone
 *      Copy the /exec URL into the app's Settings → Sync.
 *
 * Why standalone rather than attached to the sheet: a sheet-bound script
 * inherits the sheet's editors, so anyone you share the SHEET with could open
 * the script editor and read your API key. Standalone keeps data access and
 * credential access separate.
 *
 * "Who has access: Anyone" is required because the phones call this without a
 * Google login. The URL is unguessable and every request must carry
 * SHARED_TOKEN, but treat that URL like a password. If it ever leaks, change
 * SHARED_TOKEN and re-save the connection on both phones.
 */

// IMPORTANT: only ever APPEND new columns to these lists, never insert one in
// the middle. The sheet's existing rows are positional, so inserting a column
// shifts every value after it into the wrong field — an earlier version of this
// file added `untracked_days` before `updated_at` and made every People row
// read its timestamp as a list of weekdays.
var TABS = {
  People:   ['person', 'calorie_target', 'active', 'updated_at', 'untracked_days'],
  Foods:    ['id', 'name', 'kind', 'serving', 'cal', 'fat', 'carbs', 'protein', 'fiber', 'source', 'note', 'archived', 'updated_at',
             // Grouping: which parent entry a food nests under on the day screen.
             // Without these columns a sync silently flattens the protein shake,
             // because the sheet becomes the source of truth for the food list.
             'group', 'group_label', 'group_order'],
  Defaults: ['person', 'slot', 'food_id', 'days', 'on', 'order', 'updated_at'],
  Log:      ['date', 'person', 'slot', 'food_id', 'food_name', 'servings', 'cal', 'fat', 'carbs', 'protein', 'fiber', 'updated_at'],
  Days:     ['date', 'person', 'status', 'note', 'updated_at']
};

// Natural key per tab — what makes a row "the same row".
var KEYS = {
  People: ['person'],
  Foods: ['id'],
  Defaults: ['person', 'slot', 'food_id'],
  Log: ['date', 'person', 'slot', 'food_id'],
  Days: ['date', 'person']
};

var MODEL = 'claude-sonnet-5';

// ───────────────────────────────────────────────────────────── entry points ──

/** Opening the URL in a browser gives a human-readable health check. */
function doGet() {
  var problems = [];
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SHEET_ID')) problems.push('SHEET_ID script property is missing');
  if (!props.getProperty('SHARED_TOKEN')) problems.push('SHARED_TOKEN script property is missing');
  if (!props.getProperty('ANTHROPIC_API_KEY')) problems.push('ANTHROPIC_API_KEY script property is missing (photo scanning will not work)');

  var sheetOk = 'not checked';
  try {
    var ss = openSheet_();
    sheetOk = 'opened "' + ss.getName() + '"';
  } catch (err) {
    problems.push('Could not open the sheet: ' + err.message);
  }

  var html = '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{font:15px/1.5 -apple-system,sans-serif;padding:24px;max-width:34rem;margin:auto}' +
    'li{margin:.3rem 0}.ok{color:#157f3d}.bad{color:#b3261e}</style>' +
    '<h2>Meals backend</h2>' +
    (problems.length
      ? '<p class="bad"><b>Not ready yet:</b></p><ul class="bad"><li>' + problems.join('</li><li>') + '</li></ul>'
      : '<p class="ok"><b>Ready.</b> Sheet ' + sheetOk + '.</p>') +
    '<p>This page is just a status check. The app talks to this same address in the background.</p>';

  return HtmlService.createHtmlOutput(html);
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    requireToken_(body.token);

    switch (body.action) {
      case 'ping':  return json_({ ok: true, result: { pong: true, serverTime: nowIso_() } });
      case 'pull':  return json_({ ok: true, result: pull_(body.payload || {}) });
      case 'push':  return json_({ ok: true, result: push_(body.payload || {}) });
      case 'seed':  return json_({ ok: true, result: seed_(body.payload || {}) });
      case 'scan':  return json_({ ok: true, result: scan_(body.payload || {}) });
      default:      return json_({ ok: false, error: 'Unknown action: ' + body.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function requireToken_(token) {
  var expected = PropertiesService.getScriptProperties().getProperty('SHARED_TOKEN');
  if (!expected) throw new Error('The script has no SHARED_TOKEN set yet');
  // Constant-time-ish compare so a wrong token can't be guessed a character at
  // a time by timing the response.
  if (!token || token.length !== expected.length) throw new Error('Wrong token');
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) throw new Error('Wrong token');
}

// ──────────────────────────────────────────────────────────── sheet helpers ──

function openSheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID script property is not set');
  return SpreadsheetApp.openById(id);
}

/** Create any missing tab and make sure row 1 holds the expected headers. */
function ensureTab_(name) {
  var ss = openSheet_();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  var headers = TABS[name];
  var first = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  var needsHeaders = false;
  for (var i = 0; i < headers.length; i++) {
    if (String(first[i]).trim() !== headers[i]) { needsHeaders = true; break; }
  }
  if (needsHeaders) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readTab_(name) {
  var sheet = ensureTab_(name);
  var headers = TABS[name];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var row = {};
    var blank = true;
    for (var c = 0; c < headers.length; c++) {
      var v = values[r][c];
      if (v !== '' && v !== null) blank = false;
      row[headers[c]] = normalizeCell_(headers[c], v);
    }
    if (!blank) out.push(row);
  }
  return out;
}

/**
 * Google hands dates back as Date objects and booleans as booleans; the app
 * wants plain strings and JSON. Normalise on the way out so the two sides
 * always agree on shape.
 */
function normalizeCell_(header, v) {
  if (v instanceof Date) {
    if (header === 'date') return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    return v.toISOString();
  }
  if (isListColumn_(header)) {
    if (typeof v === 'string') return v ? v.split('|') : [];
    return v;
  }
  if (header === 'on' || header === 'active' || header === 'archived') {
    return v === true || v === 'TRUE' || v === 'true' || v === 1;
  }
  return v;
}

/** Columns holding a list of weekdays, stored pipe-separated for readability. */
function isListColumn_(header) {
  return header === 'days' || header === 'untracked_days';
}

function serializeCell_(header, v) {
  if (isListColumn_(header) && Object.prototype.toString.call(v) === '[object Array]') return v.join('|');
  if (v === undefined || v === null) return '';
  return v;
}

function writeTab_(name, rows) {
  var sheet = ensureTab_(name);
  var headers = TABS[name];
  var last = sheet.getLastRow();
  if (last > 1) sheet.getRange(2, 1, last - 1, headers.length).clearContent();
  if (!rows.length) return;
  var values = rows.map(function (row) {
    return headers.map(function (h) { return serializeCell_(h, row[h]); });
  });
  sheet.getRange(2, 1, values.length, headers.length).setValues(values);
}

function keyOf_(tab, row) {
  return KEYS[tab].map(function (k) { return String(row[k]); }).join('|');
}

// ──────────────────────────────────────────────────────────────────── pull ──

function pull_(payload) {
  var since = payload.since || null;
  var result = { serverTime: nowIso_() };
  var changedSince = function (row) { return !since || String(row.updated_at || '') > since; };

  result.people   = readTab_('People').filter(changedSince);
  result.foods    = readTab_('Foods').filter(changedSince);
  result.defaults = readTab_('Defaults').filter(changedSince);

  var days = readTab_('Days');
  var log = readTab_('Log');
  result.days = days.filter(changedSince);

  // The app replaces a day wholesale, so send whole days: any (date, person)
  // that changed on either tab comes back complete. Sending only the changed
  // log rows would leave the other phone with a half-updated day.
  var touched = {};
  days.filter(changedSince).forEach(function (d) { touched[d.date + '|' + d.person] = true; });
  log.filter(changedSince).forEach(function (r) { touched[r.date + '|' + r.person] = true; });

  result.log = log.filter(function (r) { return touched[r.date + '|' + r.person]; });
  return result;
}

// ──────────────────────────────────────────────────────────────────── push ──

function push_(payload) {
  var changes = payload.changes || [];
  if (!changes.length) return { applied: 0 };

  // Two phones can push at once; serialise so neither read-modify-write is lost.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('The sheet was busy — try syncing again in a moment');

  try {
    var cache = {};
    var loaded = function (tab) {
      if (!cache[tab]) {
        cache[tab] = { rows: readTab_(tab), dirty: false };
      }
      return cache[tab];
    };

    var upsert = function (tab, incoming) {
      var t = loaded(tab);
      var k = keyOf_(tab, incoming);
      var found = -1;
      for (var i = 0; i < t.rows.length; i++) {
        if (keyOf_(tab, t.rows[i]) === k) { found = i; break; }
      }
      var clean = {};
      TABS[tab].forEach(function (h) { clean[h] = incoming[h] !== undefined ? incoming[h] : ''; });
      if (!clean.updated_at) clean.updated_at = nowIso_();

      if (found === -1) {
        t.rows.push(clean);
      } else {
        // Last write wins, compared on the timestamp the change was made.
        var existing = String(t.rows[found].updated_at || '');
        if (String(clean.updated_at) >= existing) t.rows[found] = clean;
      }
      t.dirty = true;
    };

    var remove = function (tab, incoming) {
      var t = loaded(tab);
      var k = keyOf_(tab, incoming);
      t.rows = t.rows.filter(function (r) { return keyOf_(tab, r) !== k; });
      t.dirty = true;
    };

    var applied = 0;
    changes.forEach(function (change) {
      var rows = change.payload || [];
      switch (change.kind) {
        case 'day':
          // Replace an entire day for one person: drop what's there, write what
          // the phone says, and record the day's tracked/not-tracked status.
          var p = change.payload || {};
          var t = loaded('Log');
          t.rows = t.rows.filter(function (r) {
            return !(String(r.date) === String(p.date) && String(r.person) === String(p.person));
          });
          t.dirty = true;
          (p.rows || []).forEach(function (r) { upsert('Log', r); });
          upsert('Days', {
            date: p.date, person: p.person, status: p.status || 'tracked',
            note: p.note || '', updated_at: change.at || nowIso_()
          });
          applied++;
          break;

        case 'log':
          rows.forEach(function (r) { change.op === 'delete' ? remove('Log', r) : upsert('Log', r); });
          applied += rows.length;
          break;

        case 'food':
          rows.forEach(function (r) { upsert('Foods', r); });
          applied += rows.length;
          break;

        case 'default':
          rows.forEach(function (r) { change.op === 'delete' ? remove('Defaults', r) : upsert('Defaults', r); });
          applied += rows.length;
          break;

        case 'person':
          rows.forEach(function (r) { upsert('People', r); });
          applied += rows.length;
          break;
      }
    });

    // Keep the Log readable when someone opens the sheet directly.
    if (cache.Log && cache.Log.dirty) {
      cache.Log.rows.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        if (a.person !== b.person) return a.person < b.person ? -1 : 1;
        return String(a.slot).localeCompare(String(b.slot));
      });
    }
    if (cache.Days && cache.Days.dirty) {
      cache.Days.rows.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return String(a.person).localeCompare(String(b.person));
      });
    }

    Object.keys(cache).forEach(function (tab) {
      if (cache[tab].dirty) writeTab_(tab, cache[tab].rows);
    });

    return { applied: applied };
  } finally {
    lock.releaseLock();
  }
}

// ──────────────────────────────────────────────────────────────────── seed ──

/** First-run only: fill empty reference tabs. Never overwrites existing rows. */
function seed_(payload) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('The sheet was busy — try again in a moment');
  try {
    var out = {};
    [['People', payload.people], ['Foods', payload.foods], ['Defaults', payload.defaults]]
      .forEach(function (pair) {
        var tab = pair[0], incoming = pair[1] || [];
        var existing = readTab_(tab);
        if (existing.length || !incoming.length) { out[tab] = existing.length ? 'left alone' : 'nothing to add'; return; }
        var clean = incoming.map(function (row) {
          var r = {};
          TABS[tab].forEach(function (h) { r[h] = row[h] !== undefined ? row[h] : ''; });
          if (!r.updated_at) r.updated_at = nowIso_();
          return r;
        });
        writeTab_(tab, clean);
        out[tab] = 'seeded ' + clean.length + ' rows';
      });
    ensureTab_('Log');
    ensureTab_('Days');
    return out;
  } finally {
    lock.releaseLock();
  }
}

// ──────────────────────────────────────────────────────────────────── scan ──

var SCAN_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'The meal or product name. Empty string if the card does not show one.' },
    serving: { type: 'string', description: 'Serving size as printed, e.g. "1 meal" or "per 100g".' },
    cal: { type: 'number', description: 'Calories per serving.' },
    fat: { type: 'number', description: 'Total fat in grams per serving.' },
    carbs: { type: 'number', description: 'Total carbohydrate in grams per serving.' },
    protein: { type: 'number', description: 'Protein in grams per serving.' },
    fiber: { type: 'number', description: 'Dietary fiber in grams per serving. 0 if not shown.' },
    confidence: {
      type: 'object',
      description: 'Per field: "high" if clearly legible, "low" if inferred, blurred, cropped, or guessed.',
      properties: {
        name: { type: 'string', enum: ['high', 'low'] },
        serving: { type: 'string', enum: ['high', 'low'] },
        cal: { type: 'string', enum: ['high', 'low'] },
        fat: { type: 'string', enum: ['high', 'low'] },
        carbs: { type: 'string', enum: ['high', 'low'] },
        protein: { type: 'string', enum: ['high', 'low'] },
        fiber: { type: 'string', enum: ['high', 'low'] }
      },
      required: ['name', 'serving', 'cal', 'fat', 'carbs', 'protein', 'fiber'],
      additionalProperties: false
    }
  },
  required: ['name', 'serving', 'cal', 'fat', 'carbs', 'protein', 'fiber', 'confidence'],
  additionalProperties: false
};

var SCAN_PROMPT = [
  'Read this nutrition facts label and return the values for ONE serving.',
  '',
  'Rules:',
  '- If the label gives both "per serving" and "per container" columns, use PER SERVING.',
  '- Report grams as numbers only, without units.',
  '- If a value is genuinely absent from the label, return 0 and mark that field low confidence.',
  '- Do not calculate or estimate values that are not printed. Guessing a plausible',
  '  number is worse than returning 0 and flagging it, because the person checking',
  '  this cannot tell a guess from a reading.',
  '- Mark a field "low" whenever glare, blur, a fold, or cropping means you are not certain.',
  '- For the name, prefer the dish name printed on the card over the brand.'
].join('\n');

function scan_(payload) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('No ANTHROPIC_API_KEY set in the script yet');
  if (!payload.image) throw new Error('No image received');

  var request = {
    model: MODEL,
    max_tokens: 1024,
    // Reading a printed label is not an intelligence-sensitive task, so this
    // runs cheap and fast. If real cards turn out to be misread, raise effort to
    // 'medium' here before reaching for anything else.
    thinking: { type: 'disabled' },
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: SCAN_SCHEMA }
    },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: payload.mime || 'image/jpeg', data: payload.image } },
        { type: 'text', text: SCAN_PROMPT }
      ]
    }]
  };

  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(request),
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) {
    var msg = 'Claude returned ' + code;
    try {
      var errBody = JSON.parse(text);
      if (errBody && errBody.error && errBody.error.message) msg += ': ' + errBody.error.message;
    } catch (ignored) {}
    if (code === 401) msg = 'The API key was rejected — check ANTHROPIC_API_KEY in the script properties';
    if (code === 400 && text.indexOf('credit') !== -1) msg = 'Out of API credit — top up at console.anthropic.com';
    if (code === 429) msg = 'Rate limited — wait a moment and try again';
    throw new Error(msg);
  }

  var body = JSON.parse(text);

  // Safety classifiers can decline a request; that arrives as a normal 200, so
  // check before reading content or we'd hand back a confusing crash.
  if (body.stop_reason === 'refusal') {
    throw new Error('Claude declined to read that image. Type the values in instead.');
  }

  var out = '';
  (body.content || []).forEach(function (block) {
    if (block.type === 'text') out += block.text;
  });
  if (!out) throw new Error('Claude sent an empty response — try another photo');

  var parsed;
  try {
    parsed = JSON.parse(out);
  } catch (err) {
    throw new Error('Could not make sense of the reply — try another photo');
  }
  return parsed;
}

// ─────────────────────────────────────────────────────────────────── utils ──

function nowIso_() {
  return new Date().toISOString();
}

/**
 * Run this from the editor (Run ▸ selfTest) after setup. It checks the three
 * properties, opens the sheet, and creates the tabs, without needing the phones.
 */
function selfTest() {
  var props = PropertiesService.getScriptProperties();
  var missing = ['SHEET_ID', 'SHARED_TOKEN', 'ANTHROPIC_API_KEY'].filter(function (k) {
    return !props.getProperty(k);
  });
  if (missing.length) throw new Error('Missing script properties: ' + missing.join(', '));

  var ss = openSheet_();
  Object.keys(TABS).forEach(function (t) { ensureTab_(t); });

  // String()-wrap the counts: Logger's %s renders a number as "5.0", which
  // reads like something went wrong when it hasn't.
  Logger.log('Sheet "%s" is reachable and all %s tabs exist.',
    ss.getName(), String(Object.keys(TABS).length));
  Logger.log('Rows — Foods: %s, Log: %s, Days: %s',
    String(readTab_('Foods').length), String(readTab_('Log').length), String(readTab_('Days').length));
  Logger.log('Empty tabs are expected until the app syncs for the first time.');
  return 'OK';
}
