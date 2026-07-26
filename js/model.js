// model.js — pure logic. No DOM, no storage, no network.
// Everything here is a plain function so it can be tested directly (see test/model.test.mjs).

export const SLOTS = ['breakfast', 'lunch', 'dinner', 'extra'];
export const SLOT_LABELS = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  extra: 'Extras',
};
export const MACROS = ['cal', 'fat', 'carbs', 'protein', 'fiber'];
const DAY_ABBREV = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------------------------------------------------------------------------
// Dates. We use plain 'YYYY-MM-DD' strings everywhere as the day key, and are
// careful to stay in LOCAL time — `new Date('2025-05-26')` parses as UTC and
// can land on the previous day for anyone west of Greenwich, which would put
// meals on the wrong date. So we never hand a bare day key to the Date parser.
// ---------------------------------------------------------------------------

export function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d); // local midnight, not UTC
}

export function weekdayOf(key) {
  return DAY_ABBREV[parseDayKey(key).getDay()];
}

export function shiftDay(key, delta) {
  const d = parseDayKey(key);
  d.setDate(d.getDate() + delta);
  return dayKey(d);
}

export function isToday(key) {
  return key === dayKey();
}

export function formatDayLabel(key) {
  const d = parseDayKey(key);
  const today = dayKey();
  if (key === today) return 'Today';
  if (key === shiftDay(today, -1)) return 'Yesterday';
  if (key === shiftDay(today, 1)) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------------
// Day assembly
//
// The rule that keeps history honest:
//
//   * A day with NO log rows and NO Days row is *projected* — we show the
//     default items ticked so the screen is useful immediately, but nothing has
//     been written and the day does not appear in Trends.
//   * The moment anything is touched, the day is *materialized*: a Days row
//     plus real log rows for everything ticked. From then on the log rows are
//     the sole truth and defaults only decide what else is offered.
//
// Without that split, every day you never opened would silently show a full
// default breakfast in your history, which would be a lie.
// ---------------------------------------------------------------------------

export function buildDay({
  dateKey, person, foods, defaults, logRows = [], dayRow = null, untrackedDays = [],
}) {
  const foodById = new Map(foods.map((f) => [f.id, f]));
  const weekday = weekdayOf(dateKey);
  const materialized = Boolean(dayRow) || logRows.length > 0;
  // An explicit choice always wins. Otherwise some weekdays start life as
  // not-tracked — days you don't normally log shouldn't need dismissing every
  // week, and shouldn't quietly become zeros in the trend either.
  const status = dayRow?.status ?? (untrackedDays.includes(weekday) ? 'not_tracked' : 'tracked');

  // Sorted by the explicit `order` field: storage hands these back in key order,
  // which is alphabetical, and would list breakfast as shake→yogurt→milk.
  const offered = defaults
    .filter((d) => d.person === person && (d.days?.includes(weekday) ?? true))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));

  const rowsFor = (slot) =>
    logRows.filter((r) => r.person === person && r.slot === slot);

  const slots = {};
  for (const slot of SLOTS) {
    const entries = [];
    const seen = new Set();

    // 1. Anything actually logged, in log order.
    for (const row of rowsFor(slot)) {
      const food = foodById.get(row.food_id);
      // A log row carries its own nutrition, so a food deleted from the
      // library later doesn't corrupt or vanish from history.
      entries.push({
        key: `${slot}:${row.food_id}`,
        foodId: row.food_id,
        // The CURRENT name wins, falling back to the one recorded at the time.
        //
        // Nutrition is deliberately frozen into the log row so that correcting
        // a meal's calories can't rewrite months of history — but names are not
        // nutrition. Freezing those too meant renaming a food left every day
        // you'd already logged showing the old label indefinitely, which reads
        // as the rename having failed. The stored name still covers the case
        // that matters: a food deleted from the library, where there is no
        // current name to fall back to.
        name: food?.name ?? row.food_name ?? row.food_id,
        serving: food?.serving ?? '',
        servings: row.servings ?? 1,
        nutrition: pickMacros(row),
        checked: true,
        isDefault: offered.some((d) => d.slot === slot && d.food_id === row.food_id),
        orphaned: !food,
        group: food?.group ?? null,
        groupLabel: food?.group_label ?? null,
        groupOrder: food?.group_order ?? 0,
      });
      seen.add(row.food_id);
    }

    // 2. Defaults for this slot that aren't already logged — offered, and
    //    pre-ticked only while the day is still a projection.
    for (const def of offered.filter((d) => d.slot === slot)) {
      if (seen.has(def.food_id)) continue;
      const food = foodById.get(def.food_id);
      if (!food) continue;
      entries.push({
        key: `${slot}:${def.food_id}`,
        foodId: def.food_id,
        name: food.name,
        serving: food.serving,
        servings: 1,
        nutrition: pickMacros(food),
        checked: materialized ? false : Boolean(def.on),
        isDefault: true,
        orphaned: false,
        group: food.group ?? null,
        groupLabel: food.group_label ?? null,
        groupOrder: food.group_order ?? 0,
      });
    }

    // Keep the slot in the order you set in Settings, not the order rows came
    // back from storage. Without this the list visibly reshuffles the moment
    // you tick anything, because saved rows arrive sorted by food id.
    // Anything not in the defaults (added by hand today) keeps its own order,
    // after the regulars.
    const orderOf = new Map(
      offered.filter((d) => d.slot === slot).map((d) => [d.food_id, d.order ?? 99])
    );
    slots[slot] = entries
      .map((e, i) => ({ e, k: orderOf.has(e.foodId) ? orderOf.get(e.foodId) : 1000 + i }))
      .sort((a, b) => a.k - b.k)
      .map((d) => d.e);
  }

  const counted = status === 'not_tracked' ? [] : Object.values(slots).flat().filter((e) => e.checked);
  return {
    dateKey,
    person,
    weekday,
    status,
    materialized,
    slots,
    totals: sumEntries(counted),
  };
}

function pickMacros(src) {
  const out = {};
  for (const m of MACROS) out[m] = num(src[m]);
  return out;
}

function num(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function sumEntries(entries) {
  const totals = {};
  for (const m of MACROS) totals[m] = 0;
  for (const e of entries) {
    const mult = e.servings ?? 1;
    for (const m of MACROS) totals[m] += (e.nutrition[m] ?? 0) * mult;
  }
  return totals;
}

/**
 * Split a slot's entries into runs for display: grouped foods (the protein
 * shake and its parts) collapse into one block, everything else stays loose.
 * A group's position is where its first member appeared, so the day keeps the
 * order you set in Settings.
 */
export function groupEntries(entries) {
  const out = [];
  const byGroup = new Map();
  for (const e of entries) {
    if (!e.group) { out.push({ type: 'item', entry: e }); continue; }
    if (!byGroup.has(e.group)) {
      const block = { type: 'group', group: e.group, label: e.groupLabel ?? e.group, entries: [] };
      byGroup.set(e.group, block);
      out.push(block);
    }
    byGroup.get(e.group).entries.push(e);
  }
  for (const block of byGroup.values()) {
    block.entries.sort((a, b) => (a.groupOrder ?? 0) - (b.groupOrder ?? 0));
  }
  return out;
}

/** Remaining calories against a target. Negative means over. */
export function remainingFor(totals, target) {
  return round2(target - totals.cal);
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

/** What the log rows for a materialized day should be, given the ticked entries. */
export function materializeDay(day) {
  const rows = [];
  for (const slot of SLOTS) {
    for (const e of day.slots[slot]) {
      if (!e.checked) continue;
      rows.push({
        date: day.dateKey,
        person: day.person,
        slot,
        food_id: e.foodId,
        food_name: e.name,
        servings: e.servings ?? 1,
        ...e.nutrition,
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Trend series
//
// Only days with an explicit Days row appear. `not_tracked` days become a null
// point, which the chart renders as a genuine break in the line rather than a
// misleading drop to zero.
// ---------------------------------------------------------------------------

export function buildSeries({ person, days = 30, foods, defaults, logRows = [], dayRows = [], target, endKey = dayKey() }) {
  const byDate = new Map();
  for (const r of logRows) {
    if (r.person !== person) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  const dayByDate = new Map(
    dayRows.filter((d) => d.person === person).map((d) => [d.date, d])
  );

  const points = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = shiftDay(endKey, -i);
    const dayRow = dayByDate.get(key) ?? null;
    const rows = byDate.get(key) ?? [];
    if (!dayRow && rows.length === 0) {
      points.push({ date: key, cal: null, status: 'no_data' });
      continue;
    }
    if (dayRow?.status === 'not_tracked') {
      points.push({ date: key, cal: null, status: 'not_tracked' });
      continue;
    }
    const day = buildDay({ dateKey: key, person, foods, defaults, logRows: rows, dayRow });
    points.push({ date: key, cal: round2(day.totals.cal), status: 'tracked', totals: day.totals });
  }

  return { person, target, points, summary: summarize(points, target) };
}

/**
 * A day counts as "on target" within a tolerance band, because landing exactly
 * on 1840 never happens and a strict comparison would report 0% forever.
 */
export function summarize(points, target, tolerance = 50) {
  let onTarget = 0, over = 0, under = 0, untracked = 0, noData = 0, sum = 0, n = 0;
  for (const p of points) {
    if (p.status === 'not_tracked') { untracked++; continue; }
    if (p.status === 'no_data' || p.cal === null) { noData++; continue; }
    n++; sum += p.cal;
    if (p.cal > target + tolerance) over++;
    else if (p.cal < target - tolerance) under++;
    else onTarget++;
  }
  return {
    onTarget, over, under, untracked, noData,
    trackedDays: n,
    average: n ? round2(sum / n) : null,
  };
}

/** Rolling mean over tracked points; nulls pass through so gaps survive. */
export function rollingAverage(points, window = 7) {
  return points.map((p, i) => {
    if (p.cal === null) return { date: p.date, cal: null };
    const slice = points.slice(Math.max(0, i - window + 1), i + 1).filter((q) => q.cal !== null);
    if (!slice.length) return { date: p.date, cal: null };
    return { date: p.date, cal: round2(slice.reduce((a, q) => a + q.cal, 0) / slice.length) };
  });
}
