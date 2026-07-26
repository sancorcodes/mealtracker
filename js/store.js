// store.js — on-device storage (IndexedDB) plus the pending-change outbox.
//
// Design rule: the phone is always writable. Every change lands here first and
// is queued for the sheet separately, so the UI never waits on a network and
// nothing is lost in a tunnel.

const DB_NAME = 'mealtracker';
const DB_VERSION = 1;

export const STORES = {
  foods: 'foods',        // key: id
  defaults: 'defaults',  // key: person|slot|food_id
  log: 'log',            // key: date|person|slot|food_id
  days: 'days',          // key: date|person
  people: 'people',      // key: person
  meta: 'meta',          // key: name
  outbox: 'outbox',      // auto-increment
};

export const logKey = (r) => `${r.date}|${r.person}|${r.slot}|${r.food_id}`;
export const dayRowKey = (r) => `${r.date}|${r.person}`;
export const defaultKey = (r) => `${r.person}|${r.slot}|${r.food_id}`;

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.foods)) db.createObjectStore(STORES.foods, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.defaults)) db.createObjectStore(STORES.defaults, { keyPath: '_key' });
      if (!db.objectStoreNames.contains(STORES.log)) {
        const s = db.createObjectStore(STORES.log, { keyPath: '_key' });
        s.createIndex('by_date', 'date');
        s.createIndex('by_person', 'person');
      }
      if (!db.objectStoreNames.contains(STORES.days)) {
        const s = db.createObjectStore(STORES.days, { keyPath: '_key' });
        s.createIndex('by_date', 'date');
      }
      if (!db.objectStoreNames.contains(STORES.people)) db.createObjectStore(STORES.people, { keyPath: 'person' });
      if (!db.objectStoreNames.contains(STORES.meta)) db.createObjectStore(STORES.meta, { keyPath: 'name' });
      if (!db.objectStoreNames.contains(STORES.outbox)) db.createObjectStore(STORES.outbox, { keyPath: 'seq', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, names, mode) {
  const t = db.transaction(names, mode);
  return {
    t,
    store: (n) => t.objectStore(n),
    done: new Promise((res, rej) => {
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    }),
  };
}

const asPromise = (req) =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

export async function getAll(name) {
  const db = await openDb();
  return asPromise(tx(db, [name], 'readonly').store(name).getAll());
}

export async function get(name, key) {
  const db = await openDb();
  return asPromise(tx(db, [name], 'readonly').store(name).get(key));
}

export async function putAll(name, rows) {
  if (!rows.length) return;
  const db = await openDb();
  const { store, done } = tx(db, [name], 'readwrite');
  const s = store(name);
  for (const r of rows) s.put(r);
  return done;
}

export async function put(name, row) {
  return putAll(name, [row]);
}

export async function del(name, key) {
  const db = await openDb();
  const { store, done } = tx(db, [name], 'readwrite');
  store(name).delete(key);
  return done;
}

export async function clear(name) {
  const db = await openDb();
  const { store, done } = tx(db, [name], 'readwrite');
  store(name).clear();
  return done;
}

// --- meta ------------------------------------------------------------------

export async function getMeta(name, fallback = null) {
  const row = await get(STORES.meta, name);
  return row === undefined || row === null ? fallback : row.value;
}

export async function setMeta(name, value) {
  return put(STORES.meta, { name, value });
}

// --- outbox ----------------------------------------------------------------
//
// One entry per logical change. `sync.js` drains this in order. Entries carry
// the full payload rather than a diff, so replaying is idempotent — the same
// entry applied twice leaves the sheet in the same state.

export async function enqueue(entry) {
  const db = await openDb();
  const { store, done } = tx(db, [STORES.outbox], 'readwrite');
  store(STORES.outbox).put({ ...entry, at: new Date().toISOString() });
  return done;
}

export async function outbox() {
  return getAll(STORES.outbox);
}

export async function dropFromOutbox(seqs) {
  if (!seqs.length) return;
  const db = await openDb();
  const { store, done } = tx(db, [STORES.outbox], 'readwrite');
  const s = store(STORES.outbox);
  for (const seq of seqs) s.delete(seq);
  return done;
}

// --- writes that also queue for sync --------------------------------------

const stamp = () => new Date().toISOString();

export async function saveLogRows(rows) {
  const prepared = rows.map((r) => ({ ...r, _key: logKey(r), updated_at: stamp() }));
  await putAll(STORES.log, prepared);
  await enqueue({ kind: 'log', op: 'put', payload: prepared });
  return prepared;
}

export async function deleteLogRows(rows) {
  const keys = rows.map(logKey);
  const db = await openDb();
  const { store, done } = tx(db, [STORES.log], 'readwrite');
  const s = store(STORES.log);
  for (const k of keys) s.delete(k);
  await done;
  await enqueue({ kind: 'log', op: 'delete', payload: rows.map((r) => ({ ...r, _key: logKey(r) })) });
}

/**
 * Replace a whole day's rows for one person in a single transaction. Used every
 * time the Today screen changes, so a day is never half-written.
 */
export async function replaceDay({ dateKey, person, rows, status = 'tracked', note = '' }) {
  const db = await openDb();
  const { store, done } = tx(db, [STORES.log, STORES.days], 'readwrite');
  const logStore = store(STORES.log);
  const existing = await asPromise(logStore.index('by_date').getAll(dateKey));
  for (const r of existing) {
    if (r.person === person) logStore.delete(r._key);
  }
  const prepared = rows.map((r) => ({ ...r, _key: logKey(r), updated_at: stamp() }));
  for (const r of prepared) logStore.put(r);

  const dayRow = { date: dateKey, person, status, note, updated_at: stamp() };
  store(STORES.days).put({ ...dayRow, _key: dayRowKey(dayRow) });
  await done;

  // One outbox entry describing the day as a whole. Replaying it is safe.
  await enqueue({ kind: 'day', op: 'replace', payload: { date: dateKey, person, status, note, rows: prepared } });
  return { rows: prepared, dayRow };
}

export async function saveFood(food) {
  const row = { ...food, updated_at: stamp() };
  await put(STORES.foods, row);
  await enqueue({ kind: 'food', op: 'put', payload: [row] });
  return row;
}

export async function saveDefaults(rows) {
  const prepared = rows.map((r) => ({ ...r, _key: defaultKey(r), updated_at: stamp() }));
  await putAll(STORES.defaults, prepared);
  await enqueue({ kind: 'default', op: 'put', payload: prepared });
  return prepared;
}

export async function deleteDefault(row) {
  await del(STORES.defaults, defaultKey(row));
  await enqueue({ kind: 'default', op: 'delete', payload: [{ ...row, _key: defaultKey(row) }] });
}

export async function savePerson(person) {
  const row = { ...person, updated_at: stamp() };
  await put(STORES.people, row);
  await enqueue({ kind: 'person', op: 'put', payload: [row] });
  return row;
}

// --- first run -------------------------------------------------------------

/**
 * Load the starter data from the old sheet.
 *
 * Additive on purpose: it inserts rows that aren't there yet and fills in
 * missing bookkeeping fields, but never overwrites nutrition values or targets,
 * because by the time a second version ships the user may have corrected some
 * of them by hand. Blowing those away on an app update would be unforgivable.
 */
export async function seedIfEmpty() {
  const [foodsDoc, defaultsDoc] = await Promise.all([
    fetch(new URL('../seed/foods.json', import.meta.url)).then((r) => r.json()),
    fetch(new URL('../seed/defaults.json', import.meta.url)).then((r) => r.json()),
  ]);

  const version = `${foodsDoc.version}.${defaultsDoc.version}`;
  const firstRun = !(await getMeta('seeded', false));

  // No early return on a matching seedVersion.
  //
  // There used to be one, and it caused a bug worth remembering: a phone
  // fetched the new seed files while still running the OLD store.js, which
  // recorded the new seedVersion but had no rename logic. When the new
  // store.js arrived, the version already matched, so it returned early and the
  // rename never ran — permanently.
  //
  // Everything below is content-checked (does this id exist? does this name
  // differ?) and idempotent, so running it on every launch is both cheap — a
  // few hundred rows — and self-correcting. A version number can't tell you
  // what a previous version actually managed to do; the data can.
  const [haveFoods, haveDefaults, havePeople] = await Promise.all([
    getAll(STORES.foods), getAll(STORES.defaults), getAll(STORES.people),
  ]);
  const foodIds = new Set(haveFoods.map((f) => f.id));
  const defaultsByKey = new Map(haveDefaults.map((d) => [d._key, d]));
  const peopleNames = new Set(havePeople.map((p) => p.person));

  const newFoods = foodsDoc.foods
    .filter((f) => !foodIds.has(f.id))
    .map((f) => ({ ...f, archived: false, updated_at: stamp() }));

  const newDefaults = [];
  for (const d of defaultsDoc.defaults) {
    const key = defaultKey(d);
    const existing = defaultsByKey.get(key);
    if (!existing) {
      newDefaults.push({ ...d, _key: key, updated_at: stamp() });
    } else if (existing.order !== d.order || !existing.days) {
      // Presentation-only fields are safe to refresh; `on` is the user's choice
      // and is left exactly as they set it.
      newDefaults.push({ ...existing, order: d.order, days: existing.days ?? d.days });
    }
  }

  const newPeople = defaultsDoc.people
    .filter((p) => !peopleNames.has(p.person))
    .map((p) => ({ ...p, updated_at: stamp() }));

  // Repair grouping metadata on foods that already exist locally.
  //
  // These fields decide that the shake's ingredients nest under one parent. The
  // sheet is the source of truth for the food list, so a sync against a sheet
  // whose Foods tab lacks the group columns strips them and the shake silently
  // flattens. Restoring them here (and queueing the fix upward) means one bad
  // pull can't leave the app permanently wrong.
  //
  // Deliberately narrow: only the three group fields. Nutrition is left alone,
  // because the user may have corrected a value against the physical card and
  // that must always win over the seed.
  const patchedFoods = [];
  for (const seedFood of foodsDoc.foods) {
    const existing = haveFoods.find((f) => f.id === seedFood.id);
    if (!existing) continue;
    const wrong =
      (existing.group ?? null) !== (seedFood.group ?? null) ||
      (existing.group_label ?? null) !== (seedFood.group_label ?? null) ||
      (existing.group_order ?? null) !== (seedFood.group_order ?? null);
    if (!wrong) continue;
    patchedFoods.push({
      ...existing,
      group: seedFood.group ?? null,
      group_label: seedFood.group_label ?? null,
      group_order: seedFood.group_order ?? null,
      updated_at: stamp(),
    });
  }

  // Backfill fields added after a person's row already existed. Only ever fills
  // blanks — never overwrites a value someone has set.
  const patchedPeople = [];
  const untrackedRepaired = await getMeta('migr.untrackedDays', false);
  for (const seedPerson of defaultsDoc.people) {
    const existing = havePeople.find((p) => p.person === seedPerson.person);
    if (!existing) continue;
    const unset = existing.untracked_days === undefined;
    // A person round-tripped through a sheet that had no untracked_days column
    // comes back with an empty list rather than nothing at all, which is
    // indistinguishable from "track every day" — a legitimate choice. So the
    // empty case is repaired exactly once, behind a flag, rather than being
    // re-imposed every launch against someone who genuinely wants all seven.
    const blankedByTheSheet = !untrackedRepaired && (existing.untracked_days?.length ?? 0) === 0;
    if (unset || blankedByTheSheet) {
      patchedPeople.push({ ...existing, untracked_days: seedPerson.untracked_days ?? [], updated_at: stamp() });
    }
  }
  await setMeta('migr.untrackedDays', true);

  await putAll(STORES.foods, [...newFoods, ...patchedFoods]);
  await putAll(STORES.defaults, newDefaults);
  await putAll(STORES.people, [...newPeople, ...patchedPeople]);

  // --- Changes that must reach an installation already in use ---------------
  //
  // The bulk seed above is deliberately not queued for sync: the backend seeds
  // the sheet itself on first run, and re-uploading the whole library on every
  // version bump would be wasteful. Renames and retirements are different —
  // they're edits to rows that already exist on the sheet, so they do need
  // pushing, or the two phones would disagree about what things are called.
  if (!firstRun) {
    const renamed = [];
    for (const r of foodsDoc.rename_foods ?? []) {
      const food = haveFoods.find((f) => f.id === r.id);
      if (!food || food.name === r.name) continue;
      renamed.push({ ...food, name: r.name, updated_at: stamp() });
    }
    if (renamed.length) {
      await putAll(STORES.foods, renamed);
      await enqueue({ kind: 'food', op: 'put', payload: renamed });
    }

    const retired = [];
    for (const r of defaultsDoc.retire_defaults ?? []) {
      const key = defaultKey(r);
      if (!defaultsByKey.has(key)) continue;
      retired.push({ ...r, _key: key });
    }
    for (const row of retired) {
      await del(STORES.defaults, row._key);
    }
    if (retired.length) {
      await enqueue({ kind: 'default', op: 'delete', payload: retired });
    }

    if (newDefaults.length) await enqueue({ kind: 'default', op: 'put', payload: newDefaults });
    if (newFoods.length || patchedFoods.length) {
      await enqueue({ kind: 'food', op: 'put', payload: [...newFoods, ...patchedFoods] });
    }
    if (patchedPeople.length) await enqueue({ kind: 'person', op: 'put', payload: patchedPeople });
  }

  await setMeta('seeded', true);
  await setMeta('seedVersion', version);
  return firstRun;
}

/** Everything the UI needs in one shot. */
export async function loadAll() {
  const [foods, defaults, log, days, people] = await Promise.all([
    getAll(STORES.foods),
    getAll(STORES.defaults),
    getAll(STORES.log),
    getAll(STORES.days),
    getAll(STORES.people),
  ]);
  return { foods, defaults, log, days, people };
}

export async function exportCsv() {
  const { log } = await loadAll();
  const cols = ['date', 'person', 'slot', 'food_id', 'food_name', 'servings', 'cal', 'fat', 'carbs', 'protein', 'fiber', 'updated_at'];
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const sorted = [...log].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.person.localeCompare(b.person)));
  return [cols.join(','), ...sorted.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}
