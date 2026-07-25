// sync.js — talks to the Apps Script endpoint sitting in front of the Google Sheet.
//
// Two quirks of Apps Script drive the shape of this file:
//
//  1. It cannot answer a CORS preflight. Any request with a JSON content-type
//     triggers one and fails. So every POST goes out as text/plain, which the
//     browser treats as a "simple request" and sends without a preflight. The
//     body is still JSON; only the declared type differs.
//  2. It answers with a 302 to googleusercontent.com. fetch follows that
//     automatically, so it needs no handling — but it does mean we cannot read
//     response headers, only the body.

import * as store from './store.js';

export async function getConfig() {
  return {
    endpoint: (await store.getMeta('sync.endpoint')) ?? '',
    token: (await store.getMeta('sync.token')) ?? '',
  };
}

export async function callEndpoint(action, payload, { timeoutMs = 45000 } = {}) {
  const { endpoint, token } = await getConfig();
  if (!endpoint) throw new Error('No Google Sheet connected yet');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      // Deliberately text/plain — see note at the top of this file.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token, payload }),
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`Server said ${res.status}`);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      // Apps Script renders an HTML error page when the deployment is
      // misconfigured; surface something a human can act on.
      throw new Error('Got a web page instead of data — check the deployment is set to "Anyone" access');
    }
    if (!data.ok) throw new Error(data.error || 'Unknown error from the script');
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

export function createSync({ onStatus = () => {}, onPulled = () => {} } = {}) {
  let config = { endpoint: '', token: '' };
  let running = false;
  let queued = false;

  const status = (kind, text) => onStatus({ kind, text });

  async function refreshStatus() {
    const pending = (await store.outbox()).length;
    if (!config.endpoint) {
      status('off', 'Not connected to a Google Sheet — everything is saved on this phone only.');
      return;
    }
    if (pending) {
      status('pending', `${pending} change${pending === 1 ? '' : 's'} waiting to sync.`);
      return;
    }
    const last = await store.getMeta('sync.lastAt');
    status('ok', last ? `Everything synced. Last sync ${new Date(last).toLocaleString()}.` : 'Connected, not synced yet.');
  }

  return {
    get config() { return config; },

    describe() {
      if (!config.endpoint) return 'Not connected to a Google Sheet — everything is saved on this phone only.';
      return 'Connected.';
    },

    async init() {
      config = await getConfig();
      await refreshStatus();
      window.addEventListener('online', () => this.nudge());
      // Opportunistic: drain anything left over from a previous session.
      if (config.endpoint) this.run().catch(() => {});
    },

    async configure({ endpoint, token }) {
      await store.setMeta('sync.endpoint', endpoint);
      await store.setMeta('sync.token', token);
      config = { endpoint, token };
      await refreshStatus();
      if (endpoint) this.run({ force: true }).catch(() => {});
    },

    /** Fire-and-forget; safe to call on every change. */
    nudge() {
      if (!config.endpoint) { refreshStatus(); return; }
      if (running) { queued = true; return; }
      this.run().catch(() => {});
    },

    async run({ force = false } = {}) {
      if (!config.endpoint) {
        await refreshStatus();
        return { ok: false, error: 'No Google Sheet connected', pushed: 0 };
      }
      if (running) return { ok: true, pushed: 0, note: 'already running' };
      if (!navigator.onLine && !force) {
        status('pending', 'Offline — changes are queued and will sync when you have signal.');
        return { ok: false, error: 'offline', pushed: 0 };
      }

      running = true;
      try {
        // First connection: hand the sheet our starter library. The script only
        // accepts this while its reference tabs are empty, so re-running it is
        // harmless and it can never clobber a sheet already in use.
        if (!(await store.getMeta('sync.seededRemote', false))) {
          const { foods, defaults, people } = await store.loadAll();
          await callEndpoint('seed', {
            foods,
            people,
            defaults: defaults.map(({ _key, ...d }) => d),
          });
          await store.setMeta('sync.seededRemote', true);
        }

        const pending = await store.outbox();

        // Push first so our own edits win any last-write-wins comparison
        // against a stale copy on the sheet.
        if (pending.length) {
          await callEndpoint('push', { changes: pending.map(({ seq, ...rest }) => rest) });
          await store.dropFromOutbox(pending.map((p) => p.seq));
        }

        const since = (await store.getMeta('sync.lastAt')) ?? null;
        const result = await callEndpoint('pull', { since });
        await applyPull(result);

        await store.setMeta('sync.lastAt', result.serverTime ?? new Date().toISOString());
        await refreshStatus();
        if (result && (result.log?.length || result.days?.length || result.foods?.length || result.people?.length || result.defaults?.length)) {
          await onPulled();
        }
        return { ok: true, pushed: pending.length };
      } catch (err) {
        status('error', `Sync problem: ${err.message}`);
        return { ok: false, error: err.message, pushed: 0 };
      } finally {
        running = false;
        if (queued) { queued = false; setTimeout(() => this.run().catch(() => {}), 400); }
      }
    },
  };
}

async function applyPull(result) {
  if (!result) return;
  if (result.foods?.length) {
    await store.putAll(store.STORES.foods, result.foods);
  }
  if (result.people?.length) {
    await store.putAll(store.STORES.people, result.people);
  }
  if (result.defaults?.length) {
    await store.putAll(store.STORES.defaults, result.defaults.map((d) => ({ ...d, _key: store.defaultKey(d) })));
  }
  if (result.days?.length) {
    await store.putAll(store.STORES.days, result.days.map((d) => ({ ...d, _key: store.dayRowKey(d) })));
  }
  if (result.log?.length) {
    // The server sends whole days; replace rather than merge so an item deleted
    // on the other phone actually disappears here instead of coming back.
    const touched = new Set(result.log.map((r) => `${r.date}|${r.person}`));
    const existing = await store.getAll(store.STORES.log);
    for (const r of existing) {
      if (touched.has(`${r.date}|${r.person}`)) await store.del(store.STORES.log, r._key);
    }
    await store.putAll(store.STORES.log, result.log.map((r) => ({ ...r, _key: store.logKey(r) })));
  }
}
