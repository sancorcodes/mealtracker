// app.js — screens and interactions.

import {
  SLOTS, SLOT_LABELS, MACROS, buildDay, buildSeries, materializeDay, groupEntries,
  remainingFor, dayKey, shiftDay, formatDayLabel, parseDayKey, isToday, round2,
} from './model.js';
import * as store from './store.js';
import { renderChart } from './chart.js';
import { openScanSheet } from './scan.js';
import { createSync } from './sync.js';

// Bump on every deploy. Shown in Settings so you can tell, from the phone
// itself, whether it is actually running the version you just pushed — which
// otherwise takes a laptop and a browser console to find out.
const BUILD = '2026-07-26e';

// Meals where packaged food with a nutrition card on the back turns up.
// Breakfast is left out on purpose: it's homemade yogurt, granola and a shake,
// none of which come with a label to photograph. Anything unusual there still
// goes in via "+ Add to breakfast".
const SCANNABLE = new Set(['lunch', 'dinner']);

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  screen: 'today',
  person: 'Santi',
  dateKey: dayKey(),
  range: 30,
  data: { foods: [], defaults: [], log: [], days: [], people: [] },
  day: null,
  foodFilter: '',
  // Which nested groups are open. Remembered between launches so someone who
  // fiddles with the shake daily isn't re-opening it every morning.
  expandedGroups: new Set(),
};

let sync;

// ── helpers ────────────────────────────────────────────────────────────────

const fmt = (n) => Math.round(n).toLocaleString();
const fmt1 = (n) => (Math.round(n * 10) / 10).toLocaleString();

function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

/**
 * Wire an element for both a tap and a press-and-hold.
 *
 * Written by hand rather than leaning on a library because the fiddly parts are
 * specific: a hold must not also fire the tap, Android must not pop its own
 * text-selection menu over the top, and a finger that drifts while pressing is
 * a scroll, not a hold.
 */
function onTapOrHold(el, { onTap, onHold, ms = 450 }) {
  let timer = null;
  let held = false;
  let startY = 0;

  const cancel = () => { clearTimeout(timer); timer = null; };

  el.addEventListener('pointerdown', (ev) => {
    held = false;
    startY = ev.clientY;
    timer = setTimeout(() => {
      held = true;
      navigator.vibrate?.(12);   // ignored where unsupported
      onHold();
    }, ms);
  });
  el.addEventListener('pointermove', (ev) => {
    // More than a few pixels of travel means they're scrolling the list.
    if (Math.abs(ev.clientY - startY) > 8) cancel();
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => el.addEventListener(t, cancel));
  el.addEventListener('contextmenu', (ev) => ev.preventDefault());

  el.addEventListener('click', (ev) => {
    if (held) {           // the hold already did the work
      held = false;
      ev.preventDefault();
      return;
    }
    onTap();
  });
}

function personRecord(person) {
  return state.data.people.find((p) => p.person === person);
}

function personTarget(person) {
  return personRecord(person)?.calorie_target ?? 2000;
}

function untrackedDaysFor(person) {
  return personRecord(person)?.untracked_days ?? [];
}

function foodById(id) {
  return state.data.foods.find((f) => f.id === id);
}

async function reloadRows() {
  const [log, days] = await Promise.all([
    store.getAll(store.STORES.log),
    store.getAll(store.STORES.days),
  ]);
  state.data.log = log;
  state.data.days = days;
}

function currentRows() {
  return state.data.log.filter((r) => r.date === state.dateKey);
}

function currentDayRow() {
  return state.data.days.find((d) => d.date === state.dateKey && d.person === state.person) ?? null;
}

function rebuildDay() {
  state.day = buildDay({
    dateKey: state.dateKey,
    person: state.person,
    foods: state.data.foods,
    defaults: state.data.defaults,
    logRows: currentRows(),
    dayRow: currentDayRow(),
    untrackedDays: untrackedDaysFor(state.person),
  });
  return state.day;
}

/** Persist whatever is currently ticked on the Today screen. */
async function persistDay(status) {
  const day = state.day;
  const rows = materializeDay(day);
  await store.replaceDay({
    dateKey: state.dateKey,
    person: state.person,
    rows,
    status: status ?? day.status,
  });
  await reloadRows();
  rebuildDay();
  renderToday();
  sync?.nudge();
}

// ── Today ──────────────────────────────────────────────────────────────────

function renderToday() {
  const day = state.day ?? rebuildDay();
  const untracked = day.status === 'not_tracked';

  document.body.classList.toggle('day-untracked', untracked);
  $('#untracked-banner').hidden = !untracked;
  $('#untrack-toggle').checked = untracked;

  $('#date-main').textContent = formatDayLabel(state.dateKey);
  const d = parseDayKey(state.dateKey);
  $('#date-sub').textContent = isToday(state.dateKey)
    ? d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

  // Don't let people wander into the future; there is nothing to log there.
  $('#next-day').disabled = state.dateKey >= dayKey();
  $('#next-day').style.opacity = state.dateKey >= dayKey() ? '.3' : '';

  const host = $('#slots');
  host.innerHTML = '';
  for (const slot of SLOTS) host.append(renderSlot(slot, day));

  renderTotals(day);
}

function renderSlot(slot, day) {
  const entries = day.slots[slot];
  const wrap = document.createElement('section');
  wrap.className = 'slot';

  const cal = entries.filter((e) => e.checked).reduce((a, e) => a + e.nutrition.cal * (e.servings ?? 1), 0);
  wrap.innerHTML = `
    <div class="slot-head">
      <span class="slot-title">${SLOT_LABELS[slot]}</span>
      <span class="slot-cal">${cal ? fmt(cal) + ' cal' : ''}</span>
    </div>`;

  const list = document.createElement('div');
  list.className = 'items';

  // "Extras" is a chip rail — they're incidental, tapped often, and a full row
  // each would push dinner off the screen.
  if (slot === 'extra') {
    const chips = document.createElement('div');
    chips.className = 'chips';
    if (!entries.length) {
      chips.innerHTML = '<span class="slot-empty">No extras set up yet.</span>';
    }
    for (const e of entries) {
      const b = document.createElement('button');
      const n = e.servings ?? 1;
      b.className = 'chip' + (e.checked ? ' is-on' : '') + (n !== 1 ? ' has-mult' : '');
      b.innerHTML = `${escapeHtml(e.name)}${n !== 1 ? ` <b class="mult">×${fmtMult(n)}</b>` : ''}`
        + ` · ${fmt(e.nutrition.cal * n)}`;
      b.title = `${e.name} — tap to add, press and hold for an amount`;
      onTapOrHold(b, {
        onTap: () => toggleEntry(slot, e.key),
        onHold: () => openAmount(slot, e.key),
      });
      chips.append(b);
    }
    const add = document.createElement('button');
    add.className = 'chip';
    add.textContent = '+ Add';
    add.onclick = () => openPicker('extra');
    chips.append(add);
    list.append(chips);
    wrap.append(list);
    return wrap;
  }

  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'slot-empty';
    empty.textContent =
      slot === 'dinner' ? 'Nothing yet — pick a meal or scan a card.'
      : slot === 'lunch' && ['Sat', 'Sun'].includes(day.weekday) ? 'No weekday yogurt cup at the weekend. Add something if you ate.'
      : 'Nothing scheduled.';
    list.append(empty);
  }

  for (const block of groupEntries(entries)) {
    if (block.type === 'item') {
      list.append(itemRow(slot, block.entry));
      continue;
    }
    list.append(groupBlock(slot, block));
  }

  const bar = document.createElement('div');
  bar.className = 'slot-buttons';

  const add = document.createElement('button');
  add.className = SCANNABLE.has(slot) ? 'btn' : 'btn btn-quiet';
  add.textContent = slot === 'dinner' ? 'Choose meal' : `+ Add to ${SLOT_LABELS[slot].toLowerCase()}`;
  add.onclick = () => openPicker(slot);
  bar.append(add);

  if (SCANNABLE.has(slot)) {
    const scan = document.createElement('button');
    scan.className = 'btn btn-primary';
    scan.textContent = '📷 Scan card';
    scan.onclick = () => startScan(slot);
    bar.append(scan);
  }
  list.append(bar);

  wrap.append(list);
  return wrap;
}

/**
 * A grouped food (the protein shake) drawn as one parent entry with its
 * ingredients nested underneath.
 *
 * The parent's tick governs the whole thing; each ingredient keeps its own.
 * Collapsed by default, because the parent line already carries the number you
 * usually want and four extra rows would push dinner off the screen.
 */
function groupBlock(slot, block) {
  const on = block.entries.filter((e) => e.checked);
  const all = block.entries.length;
  const cal = on.reduce((a, e) => a + e.nutrition.cal * (e.servings ?? 1), 0);
  const expanded = state.expandedGroups.has(block.group);

  const wrap = document.createElement('div');
  wrap.className = 'group-block' + (on.length ? '' : ' is-empty') + (expanded ? ' is-open' : '');

  const parent = document.createElement('div');
  parent.className = 'item is-parent' + (on.length ? ' is-on' : ' is-off');

  // The tick is its own target so it can mean "all of it / none of it" while
  // tapping the row means "show me the parts".
  const tick = document.createElement('button');
  tick.className = 'tick tick-btn' + (on.length && on.length < all ? ' is-partial' : '');
  tick.innerHTML = on.length === all ? '✓' : on.length ? '–' : '';
  tick.setAttribute('aria-label', on.length ? `Remove the whole ${block.label}` : `Add the whole ${block.label}`);
  tick.setAttribute('aria-pressed', String(on.length > 0));
  tick.onclick = (ev) => { ev.stopPropagation(); toggleGroup(slot, block.group); };
  parent.append(tick);

  const tap = document.createElement('button');
  tap.className = 'item-tap group-tap';
  tap.setAttribute('aria-expanded', String(expanded));
  const summary = on.length === all ? `${all} ingredients`
    : on.length ? `${on.length} of ${all} ingredients`
    : 'skipped today';
  tap.innerHTML = `
    <span class="item-body">
      <span class="item-name">${escapeHtml(block.label)}</span>
      <span class="item-sub">${summary}</span>
    </span>
    <span class="item-cal">${on.length ? fmt(cal) : '0'}</span>
    <span class="caret" aria-hidden="true">${expanded ? '▾' : '▸'}</span>`;
  tap.onclick = () => {
    expanded ? state.expandedGroups.delete(block.group) : state.expandedGroups.add(block.group);
    store.setMeta('ui.expandedGroups', [...state.expandedGroups]);
    renderToday();
  };
  parent.append(tap);
  wrap.append(parent);

  if (expanded) {
    const kids = document.createElement('div');
    kids.className = 'group-children';
    for (const e of block.entries) kids.append(itemRow(slot, e, { compact: true }));
    wrap.append(kids);
  }
  return wrap;
}

/** All of it or none of it — whichever the current state isn't. */
async function toggleGroup(slot, group) {
  const entries = state.day.slots[slot].filter((e) => e.group === group);
  if (!entries.length) return;
  const turnOn = !entries.some((e) => e.checked);
  for (const e of entries) e.checked = turnOn;
  state.day.totals = buildTotals(state.day);
  renderTotals(state.day);
  await persistDay();
}

function itemRow(slot, e, { compact = false } = {}) {
  const row = document.createElement('div');
  row.className = 'item' + (e.checked ? ' is-on' : ' is-off') + (compact ? ' is-compact' : '');

  const n = e.servings ?? 1;
  const tap = document.createElement('button');
  tap.className = 'item-tap';
  tap.setAttribute('aria-pressed', String(e.checked));
  tap.innerHTML = `
    <span class="tick" aria-hidden="true">✓</span>
    <span class="item-body">
      <span class="item-name">${escapeHtml(e.name)}${n !== 1 ? ` <b class="mult">×${fmtMult(n)}</b>` : ''}${e.orphaned ? ' <span class="badge badge-warn">removed</span>' : ''}</span>
      ${e.serving ? `<span class="item-sub">${escapeHtml(e.serving)}</span>` : ''}
    </span>
    <span class="item-cal">${fmt(e.nutrition.cal * n)}</span>`;
  // Same gesture as the chips: hold anything to say how much of it.
  onTapOrHold(tap, {
    onTap: () => toggleEntry(slot, e.key),
    onHold: () => openAmount(slot, e.key),
  });
  row.append(tap);

  // Non-default items were added by hand, so offer a way to take them away
  // entirely rather than just unticking.
  if (!e.isDefault) {
    const x = document.createElement('button');
    x.className = 'item-x';
    x.textContent = '✕';
    x.title = `Remove ${e.name}`;
    x.setAttribute('aria-label', `Remove ${e.name}`);
    x.onclick = (ev) => { ev.stopPropagation(); removeEntry(slot, e.key); };
    row.append(x);
  }
  return row;
}

function renderTotals(day) {
  const target = personTarget(state.person);
  const t = day.totals;
  const remaining = remainingFor(t, target);
  const bar = $('#totalsbar');

  $('#tot-cal').textContent = fmt(t.cal);
  $('#tot-target').textContent = `of ${fmt(target)} cal`;
  $('#rem-num').textContent = fmt(Math.abs(remaining));
  $('#rem-word').textContent = remaining < 0 ? 'over' : 'left';

  bar.classList.toggle('is-over', remaining < 0);
  bar.classList.toggle('is-close', remaining >= 0 && remaining <= 150);

  const pct = Math.max(0, Math.min(100, (t.cal / target) * 100));
  $('#progress-fill').style.width = `${pct}%`;

  $('#macros').innerHTML = MACROS.filter((m) => m !== 'cal')
    .map((m) => `<div class="macro"><b>${fmt1(t[m])}g</b><span>${m}</span></div>`)
    .join('');
}

async function toggleEntry(slot, key) {
  const e = state.day.slots[slot].find((x) => x.key === key);
  if (!e) return;
  e.checked = !e.checked;
  // Recompute totals from the mutated day before writing.
  state.day.totals = buildTotals(state.day);
  renderTotals(state.day);
  await persistDay();
}

async function removeEntry(slot, key) {
  state.day.slots[slot] = state.day.slots[slot].filter((x) => x.key !== key);
  state.day.totals = buildTotals(state.day);
  await persistDay();
}

function buildTotals(day) {
  const checked = Object.values(day.slots).flat().filter((e) => e.checked);
  const totals = {};
  for (const m of MACROS) totals[m] = 0;
  for (const e of checked) for (const m of MACROS) totals[m] += (e.nutrition[m] ?? 0) * (e.servings ?? 1);
  return totals;
}

function addFoodToDay(slot, food, { servings = 1 } = {}) {
  const day = state.day;
  const key = `${slot}:${food.id}`;
  const existing = day.slots[slot].find((e) => e.key === key);
  if (existing) {
    existing.checked = true;
  } else {
    day.slots[slot].push({
      key, foodId: food.id, name: food.name, serving: food.serving ?? '',
      servings,
      nutrition: Object.fromEntries(MACROS.map((m) => [m, Number(food[m]) || 0])),
      checked: true, isDefault: false, orphaned: false,
    });
  }
  day.totals = buildTotals(day);
  return persistDay();
}

// ── Amount ─────────────────────────────────────────────────────────────────
//
// Press and hold anything on the day screen to say how much of it you had.
// The multiplier rides on the log row's `servings`, which the totals, the
// sheet and the CSV export already understood — so this is a new way to reach
// an existing field rather than a new concept in the data.

const QUICK_AMOUNTS = [0.5, 1, 1.5, 2, 3, 4];
const fmtMult = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

let amountTarget = null;   // { slot, key }

function openAmount(slot, key) {
  const e = state.day.slots[slot].find((x) => x.key === key);
  if (!e) return;
  amountTarget = { slot, key };

  $('#amount-title').textContent = e.name;
  $('#amount-serving').textContent = e.serving
    ? `One serving is ${e.serving} · ${fmt(e.nutrition.cal)} cal`
    : `One serving is ${fmt(e.nutrition.cal)} cal`;

  const input = $('#amount-input');
  input.value = fmtMult(e.servings ?? 1);

  const quick = $('#amount-quick');
  quick.innerHTML = '';
  for (const n of QUICK_AMOUNTS) {
    const b = document.createElement('button');
    b.className = 'chip chip-toggle';
    b.textContent = `×${fmtMult(n)}`;
    b.onclick = () => { input.value = fmtMult(n); syncAmountUi(e); };
    quick.append(b);
  }

  input.oninput = () => syncAmountUi(e);
  syncAmountUi(e);
  openSheet('#amount-sheet');
}

/** Keep the quick buttons and the running total in step with the input. */
function syncAmountUi(entry) {
  const n = Number($('#amount-input').value);
  const valid = Number.isFinite(n) && n > 0;
  $$('#amount-quick .chip').forEach((b) => {
    b.classList.toggle('is-on', valid && b.textContent === `×${fmtMult(n)}`);
  });
  $('#amount-save').disabled = !valid;
  $('#amount-preview').textContent = valid
    ? `${fmtMult(n)} × ${fmt(entry.nutrition.cal)} = ${fmt(entry.nutrition.cal * n)} cal`
    : 'Enter an amount greater than zero.';
}

async function saveAmount() {
  if (!amountTarget) return;
  const { slot, key } = amountTarget;
  const n = Number($('#amount-input').value);
  if (!Number.isFinite(n) || n <= 0) return;

  const e = state.day.slots[slot].find((x) => x.key === key);
  if (!e) return;
  e.servings = n;
  e.checked = true;          // choosing an amount means you had it
  state.day.totals = buildTotals(state.day);
  closeSheets();
  await persistDay();
  toast(`${e.name} ×${fmtMult(n)}`);
}

async function clearAmount() {
  if (!amountTarget) return;
  const { slot, key } = amountTarget;
  const e = state.day.slots[slot].find((x) => x.key === key);
  if (!e) return;
  e.checked = false;
  e.servings = 1;
  state.day.totals = buildTotals(state.day);
  closeSheets();
  await persistDay();
}

// ── Picker ─────────────────────────────────────────────────────────────────

let pickerSlot = 'dinner';

function openPicker(slot) {
  pickerSlot = slot;
  $('#picker-title').textContent = slot === 'dinner' ? 'Choose dinner' : `Add to ${SLOT_LABELS[slot].toLowerCase()}`;
  $('#picker-search').value = '';
  $('#picker-scan').hidden = !SCANNABLE.has(slot);
  renderPickerList('');
  openSheet('#picker-sheet');
  setTimeout(() => $('#picker-search').focus(), 120);
}

function renderPickerList(q) {
  const query = q.trim().toLowerCase();
  const pool = state.data.foods.filter((f) => !f.archived);
  // Dinner defaults to the meal library; everything else offers the lot.
  const preferred = pickerSlot === 'dinner' ? ['dinner', 'combo', 'extra', 'ingredient'] : ['combo', 'extra', 'ingredient', 'dinner'];
  const matches = pool
    .filter((f) => !query || f.name.toLowerCase().includes(query))
    .sort((a, b) => {
      const ka = preferred.indexOf(a.kind), kb = preferred.indexOf(b.kind);
      if (ka !== kb) return ka - kb;
      return a.name.localeCompare(b.name);
    });

  const host = $('#picker-list');
  host.innerHTML = '';
  if (!matches.length) {
    host.innerHTML = '<p class="hint" style="padding:16px 4px">No match. Scan a card or add it by hand in Settings.</p>';
    return;
  }
  for (const f of matches.slice(0, 200)) {
    const b = document.createElement('button');
    b.className = 'picker-row';
    b.innerHTML = `
      <span class="pr-body">
        <span class="pr-name">${escapeHtml(f.name)}</span>
        <span class="pr-sub">${escapeHtml(f.serving || '')}${f.note ? ' · ⚠ check card' : ''}</span>
      </span>
      <span class="pr-cal">${fmt(f.cal)}</span>`;
    b.onclick = async () => {
      closeSheets();
      await addFoodToDay(pickerSlot, f);
      toast(`${f.name} added`);
    };
    host.append(b);
  }
}

// ── Scan ───────────────────────────────────────────────────────────────────

function startScan(slot) {
  closeSheets();
  openScanSheet({
    slot,
    openSheet, closeSheets, toast,
    onSave: async ({ food, alsoLog }) => {
      const saved = await store.saveFood(food);
      state.data.foods.push(saved);
      if (alsoLog) await addFoodToDay(slot, saved);
      else renderToday();
      sync?.nudge();
      toast(`${saved.name} saved`);
    },
  });
}

// ── Trends ─────────────────────────────────────────────────────────────────

function renderTrends() {
  const target = personTarget(state.person);
  const series = buildSeries({
    person: state.person,
    days: state.range,
    foods: state.data.foods,
    defaults: state.data.defaults,
    logRows: state.data.log,
    dayRows: state.data.days,
    target,
  });

  const hasData = series.summary.trackedDays > 0 || series.summary.untracked > 0;
  $('#trend-empty').hidden = hasData;
  $('#chart').innerHTML = renderChart({ points: series.points, target });

  const s = series.summary;
  $('#trend-stats').innerHTML = `
    ${stat(s.average === null ? '—' : fmt(s.average), 'Average calories')}
    ${stat(s.trackedDays, `Days tracked of ${state.range}`)}
    ${stat(s.onTarget, 'On target (±50)')}
    ${stat(`${s.over} / ${s.under}`, 'Over / under')}
    ${s.untracked ? stat(s.untracked, 'Marked not tracked') : ''}`;
}

const stat = (big, label) => `<div class="stat"><b>${big}</b><span>${label}</span></div>`;

// ── Settings ───────────────────────────────────────────────────────────────

function renderSettings() {
  // targets
  $('#targets-card').innerHTML = state.data.people
    .map((p) => `
      <div class="field-row">
        <label for="tgt-${p.person}">${escapeHtml(p.person)}</label>
        <input class="input" id="tgt-${p.person}" type="number" inputmode="numeric"
               min="800" max="6000" step="10" value="${p.calorie_target}">
      </div>`)
    .join('');
  for (const p of state.data.people) {
    const input = $(`#tgt-${CSS.escape(p.person)}`);
    input.onchange = async () => {
      const v = Number(input.value);
      if (!Number.isFinite(v) || v < 800 || v > 6000) {
        input.value = p.calorie_target;
        toast('Target must be between 800 and 6,000');
        return;
      }
      await store.savePerson({ ...p, calorie_target: v });
      p.calorie_target = v;
      toast(`${p.person}'s target is now ${fmt(v)}`);
      sync?.nudge();
    };
  }

  renderTrackDays();

  // defaults, grouped by person then slot
  const host = $('#defaults-card');
  host.innerHTML = '';
  for (const person of state.data.people.map((p) => p.person)) {
    const g = document.createElement('div');
    g.className = 'defaults-group';
    g.innerHTML = `<h4>${escapeHtml(person)}</h4>`;
    // Group by meal, then by the order they're eaten in — storage hands them
    // back alphabetically, which reads as scrambled.
    const rows = state.data.defaults
      .filter((d) => d.person === person)
      .sort((a, b) =>
        SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || (a.order ?? 99) - (b.order ?? 99)
      );
    if (!rows.length) g.innerHTML += '<p class="hint">Nothing set up.</p>';
    for (const d of rows) {
      const f = foodById(d.food_id);
      if (!f) continue;
      const row = document.createElement('div');
      row.className = 'food-row';
      const days = d.days?.length === 7 ? 'every day' : (d.days ?? []).join(' ');
      row.innerHTML = `
        <div class="fr-body">
          <div class="fr-name">${escapeHtml(f.name)}</div>
          <div class="fr-sub">${SLOT_LABELS[d.slot]} · ${escapeHtml(days)} · ${fmt(f.cal)} cal</div>
        </div>`;
      const sw = document.createElement('input');
      sw.type = 'checkbox';
      sw.className = 'switch';
      sw.checked = Boolean(d.on);
      sw.title = 'Pre-select this item each day';
      sw.onchange = async () => {
        d.on = sw.checked;
        await store.saveDefaults([d]);
        sync?.nudge();
      };
      row.append(sw);
      g.append(row);
    }
    host.append(g);
  }

  renderFoodList();
  $('#food-search').oninput = (e) => { state.foodFilter = e.target.value; renderFoodList(); };
  $('#add-food-btn').onclick = () => openFoodEditor(null);

  // sync
  renderSyncCard();

  navigator.storage?.estimate?.().then((est) => {
    if (!est?.usage) return;
    $('#storage-hint').textContent =
      `${state.data.log.length} logged items stored on this phone (${(est.usage / 1024 / 1024).toFixed(1)} MB).`;
  });

  $('#version-note').textContent =
    `Meals · build ${BUILD} · ${state.data.foods.length} foods · ${state.data.days.length} recorded days`;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function renderTrackDays() {
  const host = $('#trackdays-card');
  host.innerHTML = '';
  for (const p of state.data.people) {
    const untracked = new Set(p.untracked_days ?? []);
    const wrap = document.createElement('div');
    wrap.className = 'defaults-group';
    wrap.innerHTML = `<h4>${escapeHtml(p.person)}</h4>`;
    const rail = document.createElement('div');
    rail.className = 'day-rail';
    for (const d of WEEKDAYS) {
      const b = document.createElement('button');
      const tracked = !untracked.has(d);
      b.className = 'daychip' + (tracked ? ' is-on' : '');
      b.textContent = d[0];
      b.title = `${p.person}: ${d} ${tracked ? 'tracked' : 'not tracked'} by default`;
      b.setAttribute('aria-label', b.title);
      b.setAttribute('aria-pressed', String(tracked));
      b.onclick = async () => {
        const next = new Set(p.untracked_days ?? []);
        next.has(d) ? next.delete(d) : next.add(d);
        // Keep the stored order stable so the sheet doesn't churn.
        const list = WEEKDAYS.filter((x) => next.has(x));
        await store.savePerson({ ...p, untracked_days: list });
        p.untracked_days = list;
        renderTrackDays();
        if (state.screen === 'today') { rebuildDay(); }
        sync?.nudge();
      };
      rail.append(b);
    }
    wrap.append(rail);
    host.append(wrap);
  }
}

function renderFoodList() {
  const q = state.foodFilter.trim().toLowerCase();
  const rows = state.data.foods
    .filter((f) => !q || f.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 300);

  const host = $('#food-list');
  host.innerHTML = '';
  for (const f of rows) {
    const row = document.createElement('div');
    row.className = 'food-row' + (f.archived ? ' is-archived' : '');
    row.innerHTML = `
      <div class="fr-body">
        <div class="fr-name">${escapeHtml(f.name)} ${f.note ? '<span class="badge badge-warn">check</span>' : ''}</div>
        <div class="fr-sub">${fmt(f.cal)} cal · ${fmt1(f.protein)}p ${fmt1(f.carbs)}c ${fmt1(f.fat)}f</div>
      </div>
      <button class="btn btn-quiet" style="min-height:36px;padding:6px 10px">Edit</button>`;
    row.querySelector('button').onclick = () => openFoodEditor(f);
    host.append(row);
  }
  if (!rows.length) host.innerHTML = '<p class="hint">No match.</p>';
}

function renderSyncCard() {
  const host = $('#sync-card');
  const cfg = sync?.config ?? {};
  host.innerHTML = `
    <div class="field-row" style="display:block">
      <label for="sync-url">Google Sheet connection</label>
      <input class="input" id="sync-url" type="url" placeholder="Apps Script web app URL"
             value="${escapeAttr(cfg.endpoint ?? '')}" style="width:100%;text-align:left;margin-top:6px">
    </div>
    <div class="field-row" style="display:block">
      <label for="sync-token">Shared token</label>
      <input class="input" id="sync-token" type="password" placeholder="the secret you set in the script"
             value="${escapeAttr(cfg.token ?? '')}" style="width:100%;text-align:left;margin-top:6px">
    </div>
    <p class="hint" id="sync-state">${escapeHtml(sync?.describe() ?? 'Not connected.')}</p>
    <div class="sheet-actions">
      <button class="btn" id="sync-save">Save connection</button>
      <button class="btn btn-primary" id="sync-now">Sync now</button>
    </div>`;

  $('#sync-save').onclick = async () => {
    await sync.configure({ endpoint: $('#sync-url').value.trim(), token: $('#sync-token').value.trim() });
    toast('Connection saved');
    renderSyncCard();
  };
  $('#sync-now').onclick = async () => {
    toast('Syncing…');
    const r = await sync.run({ force: true });
    toast(r.ok ? `Synced ${r.pushed} change${r.pushed === 1 ? '' : 's'}` : `Sync failed: ${r.error}`);
    await reloadRows();
    rebuildDay();
    renderSyncCard();
  };
}

// ── Food editor ────────────────────────────────────────────────────────────

function openFoodEditor(food) {
  const isNew = !food;
  const f = food ?? { id: '', name: '', kind: 'dinner', serving: '1 meal', cal: 0, fat: 0, carbs: 0, protein: 0, fiber: 0 };
  $('#food-sheet-title').textContent = isNew ? 'Add a food' : 'Edit food';
  $('#food-body').innerHTML = `
    ${f.note ? `<p class="conf-note">⚠ ${escapeHtml(f.note)}</p>` : ''}
    <div class="form-grid">
      <div class="wide"><label for="f-name">Name</label><input class="input" id="f-name" value="${escapeAttr(f.name)}"></div>
      <div class="wide"><label for="f-serving">Serving</label><input class="input" id="f-serving" value="${escapeAttr(f.serving ?? '')}"></div>
      <div><label for="f-cal">Calories</label><input class="input" id="f-cal" type="number" inputmode="decimal" value="${f.cal}"></div>
      <div><label for="f-protein">Protein (g)</label><input class="input" id="f-protein" type="number" inputmode="decimal" value="${f.protein}"></div>
      <div><label for="f-carbs">Carbs (g)</label><input class="input" id="f-carbs" type="number" inputmode="decimal" value="${f.carbs}"></div>
      <div><label for="f-fat">Fat (g)</label><input class="input" id="f-fat" type="number" inputmode="decimal" value="${f.fat}"></div>
      <div><label for="f-fiber">Fiber (g)</label><input class="input" id="f-fiber" type="number" inputmode="decimal" value="${f.fiber}"></div>
      <div><label for="f-kind">Type</label>
        <select class="input" id="f-kind">
          ${['dinner', 'combo', 'extra', 'ingredient'].map((k) => `<option value="${k}"${k === f.kind ? ' selected' : ''}>${k}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="sheet-actions">
      ${isNew ? '' : `<button class="btn btn-danger" id="f-archive">${f.archived ? 'Restore' : 'Archive'}</button>`}
      <button class="btn btn-primary" id="f-save">Save</button>
    </div>
    ${isNew ? '' : '<p class="hint" style="margin-top:10px">Editing these numbers does not change days you already logged — history keeps the values it was saved with.</p>'}`;

  $('#f-save').onclick = async () => {
    const name = $('#f-name').value.trim();
    if (!name) { toast('Give it a name'); return; }
    const next = {
      ...f,
      id: f.id || slugify(name),
      name,
      kind: $('#f-kind').value,
      serving: $('#f-serving').value.trim(),
      cal: numOf('#f-cal'), fat: numOf('#f-fat'), carbs: numOf('#f-carbs'),
      protein: numOf('#f-protein'), fiber: numOf('#f-fiber'),
      note: undefined,
      archived: Boolean(f.archived),
    };
    const saved = await store.saveFood(next);
    const i = state.data.foods.findIndex((x) => x.id === saved.id);
    if (i >= 0) state.data.foods[i] = saved; else state.data.foods.push(saved);
    closeSheets();
    renderFoodList();
    sync?.nudge();
    toast(`${saved.name} saved`);
  };

  const arch = $('#f-archive');
  if (arch) arch.onclick = async () => {
    const saved = await store.saveFood({ ...f, archived: !f.archived });
    const i = state.data.foods.findIndex((x) => x.id === saved.id);
    if (i >= 0) state.data.foods[i] = saved;
    closeSheets();
    renderFoodList();
    toast(saved.archived ? 'Archived' : 'Restored');
  };

  openSheet('#food-sheet');
}

const numOf = (sel) => { const v = Number($(sel).value); return Number.isFinite(v) ? v : 0; };
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) + '-' + Math.random().toString(36).slice(2, 6);

// ── Sheets ─────────────────────────────────────────────────────────────────

function openSheet(sel) {
  closeSheets();
  $('#backdrop').hidden = false;
  $(sel).hidden = false;
}

function closeSheets() {
  $('#backdrop').hidden = true;
  $$('.sheet').forEach((s) => { s.hidden = true; });
}

// ── Navigation ─────────────────────────────────────────────────────────────

function go(screen) {
  state.screen = screen;
  document.body.classList.toggle('on-today', screen === 'today');
  $$('.screen').forEach((s) => { s.hidden = s.dataset.screen !== screen; });
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.goto === screen));
  if (screen === 'today') { rebuildDay(); renderToday(); }
  if (screen === 'trends') renderTrends();
  if (screen === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

function renderPeopleSwitch() {
  const host = $('#people-switch');
  host.innerHTML = '';
  for (const p of state.data.people) {
    const b = document.createElement('button');
    b.className = 'is-on-candidate' + (p.person === state.person ? ' is-on' : '');
    b.classList.toggle('is-on', p.person === state.person);
    b.textContent = p.person;
    b.onclick = async () => {
      state.person = p.person;
      await store.setMeta('person', p.person);
      renderPeopleSwitch();
      go(state.screen);
    };
    host.append(b);
  }
}

// ── Boot ───────────────────────────────────────────────────────────────────

async function boot() {
  // Ask the browser not to evict our storage.
  //
  // By default a site's data is "best effort": Android may clear it when the
  // device is short on space, which takes the log, the sync URL and the token
  // with it and looks exactly like the app spontaneously disconnecting. An
  // installed app is normally granted this without prompting. It can only ever
  // help, so the result isn't worth branching on.
  navigator.storage?.persist?.().catch(() => {});

  await store.seedIfEmpty();
  state.data = await store.loadAll();
  state.person = (await store.getMeta('person')) ?? state.data.people[0]?.person ?? 'Santi';
  state.expandedGroups = new Set(await store.getMeta('ui.expandedGroups', []));

  sync = createSync({
    onStatus: (s) => {
      const dot = $('#sync-dot');
      dot.className = `sync-dot is-${s.kind}`;
      dot.title = s.text;
      const note = $('#sync-state');
      if (note) note.textContent = s.text;
    },
    onPulled: async () => {
      // Re-run the reconcile after every pull, not just at boot.
      //
      // A pull replaces the food list with the sheet's copy, so a sheet whose
      // Foods tab predates a field simply drops it — which flattened the shake
      // again seconds after the app had repaired it, making the app look broken
      // when it was being overwritten. Repairing after the pull rather than only
      // before it means a stale backend degrades to a little redundant syncing
      // instead of a permanently wrong screen.
      await store.seedIfEmpty();
      state.data = await store.loadAll();
      renderPeopleSwitch();
      go(state.screen);
    },
  });
  await sync.init();

  renderPeopleSwitch();
  rebuildDay();
  go('today');

  // date nav
  $('#prev-day').onclick = () => { state.dateKey = shiftDay(state.dateKey, -1); rebuildDay(); renderToday(); };
  $('#next-day').onclick = () => {
    if (state.dateKey >= dayKey()) return;
    state.dateKey = shiftDay(state.dateKey, 1); rebuildDay(); renderToday();
  };
  $('#date-label').onclick = () => {
    const input = document.createElement('input');
    input.type = 'date';
    input.value = state.dateKey;
    input.max = dayKey();
    input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(input);
    input.onchange = () => {
      if (input.value) { state.dateKey = input.value; rebuildDay(); renderToday(); }
      input.remove();
    };
    input.showPicker ? input.showPicker() : input.click();
  };

  $('#untrack-toggle').onchange = async (e) => {
    await persistDay(e.target.checked ? 'not_tracked' : 'tracked');
    toast(e.target.checked ? "Marked as not tracked — it'll show as a gap" : 'Tracking this day again');
  };
  $('#resume-tracking').onclick = async () => { await persistDay('tracked'); };

  $$('.tab').forEach((t) => { t.onclick = () => go(t.dataset.goto); });
  $('#picker-search').oninput = (e) => renderPickerList(e.target.value);
  // Whichever meal the picker was opened for — not always dinner now.
  $('#picker-scan').onclick = () => startScan(pickerSlot);
  $('#amount-save').onclick = saveAmount;
  $('#amount-remove').onclick = clearAmount;
  $('#amount-input').onkeydown = (e) => { if (e.key === 'Enter') saveAmount(); };

  $('#backdrop').onclick = closeSheets;
  $$('[data-close-sheet]').forEach((b) => { b.onclick = closeSheets; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); });

  $('#sync-btn').onclick = async () => {
    const r = await sync.run({ force: true });
    toast(r.ok ? (r.pushed ? `Synced ${r.pushed} change${r.pushed === 1 ? '' : 's'}` : 'Up to date') : `Sync failed: ${r.error}`);
    if (r.ok) { await reloadRows(); rebuildDay(); if (state.screen === 'today') renderToday(); }
  };

  // Escape hatch for a phone stuck on an old copy of the app. Deliberately
  // scoped to app FILES: it clears the caches and the service worker, and does
  // not go near IndexedDB, so nothing you've logged can be lost by tapping it.
  // It syncs first anyway, so anything queued is safely on the sheet before
  // anything is thrown away.
  $('#refresh-btn').onclick = async () => {
    const btn = $('#refresh-btn');
    btn.disabled = true;
    btn.textContent = 'Syncing first…';
    try {
      if (sync?.config?.endpoint) await sync.run({ force: true });
    } catch { /* proceed regardless — a failed sync must not block the repair */ }

    btn.textContent = 'Clearing app files…';
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch { /* nothing useful to do; the reload below is still worth trying */ }

    // Cache-busted so the reload cannot be answered from Chrome's own HTTP
    // cache, which is what caused the stale-stylesheet problem in the first place.
    location.replace(`${location.pathname}?fresh=${Date.now()}`);
  };

  $('#export-btn').onclick = async () => {
    const csv = await store.exportCsv();
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `meal-history-${dayKey()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };

  $$('#range-row .chip').forEach((c) => {
    c.onclick = () => {
      state.range = Number(c.dataset.range);
      $$('#range-row .chip').forEach((x) => x.classList.toggle('is-on', x === c));
      renderTrends();
    };
  });

  // If the app is left open overnight, roll to the new day on return.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    sync?.nudge();
    if (state.screen === 'today' && state.dateKey < dayKey() && state.dateKey === state._openedOn) {
      state.dateKey = dayKey();
      rebuildDay();
      renderToday();
    }
  });
  state._openedOn = state.dateKey;

  // Offline support stays off on localhost — a cache sitting between me and my
  // own edits is nothing but a nuisance while developing.
  const isLocalDev = ['localhost', '127.0.0.1'].includes(location.hostname);
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !isLocalDev) {
    navigator.serviceWorker.register('sw.js').catch(() => {});

    // When a new version takes over, reload once so the running page isn't left
    // as a mix of old JS and new files. Without this you have to close and
    // reopen the app by hand to see an update, which is exactly the trap this
    // whole mechanism is supposed to spare you.
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;   // guard: controllerchange can fire more than once
      reloading = true;
      location.reload();
    });
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const escapeAttr = escapeHtml;

boot().catch((err) => {
  console.error(err);
  document.body.innerHTML = `<pre style="padding:20px;white-space:pre-wrap">Something went wrong starting the app:\n\n${escapeHtml(err.message)}\n\nTry closing and reopening it.</pre>`;
});

export { state };
