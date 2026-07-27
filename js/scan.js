// scan.js — photograph a nutrition card, have Claude read it, confirm, save.
//
// Nothing is ever written straight from the model's answer. Label photos catch
// glare and creases, and a wrong number would quietly poison the meal database
// and every day logged from it afterwards. So the parsed values always land in
// an editable form first, and only a deliberate Save commits them.

import { getConfig, callEndpoint } from './sync.js';

const MAX_EDGE = 1400;   // plenty for label text, keeps the upload small
const JPEG_QUALITY = 0.82;

/** Pre-select the type that matches where the scan was started from. */
function defaultKind(slot) {
  if (slot === 'dinner') return 'dinner';
  if (slot === 'lunch' || slot === 'breakfast') return 'combo';
  return 'extra';
}

export function openScanSheet({ slot, openSheet, closeSheets, toast, onSave }) {
  const body = document.getElementById('scan-body');
  body.innerHTML = `
    <div class="scan-drop" id="drop">
      <p style="margin:0 0 12px"><strong>Take a photo of the nutrition panel</strong></p>
      <p style="margin:0 0 16px;font-size:13.5px">Fill the frame with the label and keep it flat. You'll get to check every number before anything is saved.</p>
      <button class="btn btn-primary" id="take">📷 Take photo</button>
      <button class="btn btn-quiet" id="manual" style="margin-top:8px">Enter it by hand instead</button>
    </div>
    <input type="file" id="file" accept="image/*" capture="environment" hidden>`;

  const fileInput = body.querySelector('#file');
  body.querySelector('#take').onclick = () => fileInput.click();
  body.querySelector('#manual').onclick = () => showForm({ name: '', serving: '1 meal' }, null);
  fileInput.onchange = () => { if (fileInput.files?.[0]) handleFile(fileInput.files[0]); };

  openSheet('#scan-sheet');

  async function handleFile(file) {
    const { endpoint } = await getConfig();
    let dataUrl;
    try {
      dataUrl = await downscale(file);
    } catch {
      toast("Couldn't read that image");
      return;
    }

    if (!endpoint) {
      body.innerHTML = `
        <img class="scan-preview" src="${dataUrl}" alt="The card you photographed">
        <p class="hint">Photo reading needs the Google Sheet connection set up first (Settings → Sync).
        For now, type the numbers in — the photo stays on screen so you can read them off it.</p>`;
      showForm({ name: '', serving: '1 meal' }, dataUrl, { append: true });
      return;
    }

    body.innerHTML = `
      <img class="scan-preview" src="${dataUrl}" alt="The card you photographed">
      <div class="scan-status" id="status">Reading the label…</div>`;

    try {
      const parsed = await callEndpoint('scan', { image: dataUrl.split(',')[1], mime: 'image/jpeg' });
      showForm(normalize(parsed), dataUrl, { confidence: parsed?.confidence ?? {} });
    } catch (err) {
      body.innerHTML = `
        <img class="scan-preview" src="${dataUrl}" alt="The card you photographed">
        <p class="conf-note">Couldn't read it automatically: ${escapeHtml(err.message)}</p>
        <p class="hint">Type the numbers in from the photo above.</p>`;
      showForm({ name: '', serving: '1 meal' }, dataUrl, { append: true });
    }
  }

  function showForm(values, dataUrl, { confidence = {}, append = false } = {}) {
    const v = { cal: 0, fat: 0, carbs: 0, protein: 0, fiber: 0, ...values };
    const low = (k) => (confidence[k] === 'low' ? ' low-conf' : '');

    const form = document.createElement('div');
    form.innerHTML = `
      ${Object.values(confidence).includes('low')
        ? '<p class="conf-note">⚠ Some values were hard to read — the ones outlined in amber are worth double-checking against the card.</p>'
        : ''}
      <div class="form-grid">
        <div class="wide"><label for="s-name">Meal name</label>
          <input class="input${low('name')}" id="s-name" value="${escapeAttr(v.name)}" placeholder="e.g. PC lemon cream chickpeas"></div>
        <div class="wide"><label for="s-serving">Serving</label>
          <input class="input${low('serving')}" id="s-serving" value="${escapeAttr(v.serving ?? '')}"></div>
        <div><label for="s-cal">Calories</label><input class="input${low('cal')}" id="s-cal" type="number" inputmode="decimal" value="${v.cal}"></div>
        <div><label for="s-protein">Protein (g)</label><input class="input${low('protein')}" id="s-protein" type="number" inputmode="decimal" value="${v.protein}"></div>
        <div><label for="s-carbs">Carbs (g)</label><input class="input${low('carbs')}" id="s-carbs" type="number" inputmode="decimal" value="${v.carbs}"></div>
        <div><label for="s-fat">Fat (g)</label><input class="input${low('fat')}" id="s-fat" type="number" inputmode="decimal" value="${v.fat}"></div>
        <div><label for="s-fiber">Fiber (g)</label><input class="input${low('fiber')}" id="s-fiber" type="number" inputmode="decimal" value="${v.fiber}"></div>
        <div><label for="s-kind">Type</label>
          <select class="input" id="s-kind">
            ${['dinner', 'combo', 'extra']
              .map((k) => `<option value="${k}"${k === defaultKind(slot) ? ' selected' : ''}>${k}</option>`)
              .join('')}
          </select></div>
      </div>
      <label class="switch-row" style="margin-bottom:10px">
        <span><strong>Also add to this day</strong><small>Otherwise it just joins your meal database</small></span>
        <input type="checkbox" class="switch" id="s-log" checked>
      </label>
      <div class="sheet-actions">
        <button class="btn" id="s-cancel">Cancel</button>
        <button class="btn btn-primary" id="s-save">Save</button>
      </div>
      <p class="hint" style="margin-top:10px">Check the numbers against the card before saving — anything wrong here will follow the meal around.</p>`;

    if (append) body.append(form);
    else {
      body.innerHTML = dataUrl ? `<img class="scan-preview" src="${dataUrl}" alt="The card you photographed">` : '';
      body.append(form);
    }

    const num = (id) => { const n = Number(document.getElementById(id).value); return Number.isFinite(n) ? n : 0; };

    form.querySelector('#s-cancel').onclick = () => closeSheets();
    form.querySelector('#s-save').onclick = async () => {
      const name = document.getElementById('s-name').value.trim();
      if (!name) { toast('Give the meal a name'); return; }
      const cal = num('s-cal');
      if (cal <= 0 && !confirm('Calories are zero. Save anyway?')) return;

      const food = {
        id: slugify(name),
        name,
        kind: document.getElementById('s-kind').value,
        serving: document.getElementById('s-serving').value.trim() || '1 meal',
        cal, fat: num('s-fat'), carbs: num('s-carbs'), protein: num('s-protein'), fiber: num('s-fiber'),
        source: 'scanned card',
        archived: false,
      };
      const alsoLog = document.getElementById('s-log').checked;
      closeSheets();
      await onSave({ food, alsoLog });
    };
  }
}

/** Shrink and re-encode so a 4 MB phone photo becomes a ~150 KB upload. */
async function downscale(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

function normalize(parsed) {
  const n = (v) => {
    const x = Number(v);
    return Number.isFinite(x) && x >= 0 ? Math.round(x * 10) / 10 : 0;
  };
  return {
    name: (parsed?.name ?? '').toString().slice(0, 80),
    serving: (parsed?.serving ?? '1 meal').toString().slice(0, 60),
    cal: n(parsed?.cal), fat: n(parsed?.fat), carbs: n(parsed?.carbs),
    protein: n(parsed?.protein), fiber: n(parsed?.fiber),
  };
}

const slugify = (s) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) +
  '-' + Math.random().toString(36).slice(2, 6);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const escapeAttr = escapeHtml;
