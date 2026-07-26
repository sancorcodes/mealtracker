// chart.js — a small SVG line chart, hand-rolled so the app stays self-contained
// and works offline. The one thing it must get right: a day you didn't track is
// a BREAK in the line, never a drop to zero.

import { rollingAverage, parseDayKey } from './model.js';

const W = 340;
const H = 168;
const PAD = { top: 12, right: 8, bottom: 20, left: 34 };

export function renderChart({ points, target }) {
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const values = points.filter((p) => p.cal !== null).map((p) => p.cal);
  if (!values.length) {
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="No tracked days yet">
      <text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="currentColor" opacity=".4" font-size="12">
        Nothing tracked in this range yet
      </text></svg>`;
  }

  // Always include the target line in range, and pad by 10% so points aren't
  // glued to the frame.
  const lo = Math.min(...values, target) * 0.9;
  const hi = Math.max(...values, target) * 1.08;
  const span = hi - lo || 1;

  const x = (i) => PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v) => PAD.top + plotH - ((v - lo) / span) * plotH;

  const avg = rollingAverage(points, 7);

  // Split into contiguous runs so gaps genuinely break the stroke.
  const runs = (series) => {
    const out = [];
    let cur = [];
    series.forEach((p, i) => {
      if (p.cal === null) {
        if (cur.length) out.push(cur);
        cur = [];
      } else {
        cur.push([x(i), y(p.cal)]);
      }
    });
    if (cur.length) out.push(cur);
    return out;
  };

  const pathOf = (run) =>
    run.length === 1
      ? '' // a lone point has no line; the dot below still renders it
      : 'M' + run.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join('L');

  const calRuns = runs(points);
  const avgRuns = runs(avg);

  const targetY = y(target);
  // Drop any gridline that would sit on top of the target line — with only a
  // day or two of data the range is tight and the labels collide.
  const gridVals = [lo + span * 0.15, target, lo + span * 0.85].filter(
    (v, i) => i === 1 || Math.abs(y(v) - targetY) > 11
  );

  const dots = points
    .map((p, i) =>
      p.cal === null
        ? ''
        : `<circle cx="${x(i).toFixed(1)}" cy="${y(p.cal).toFixed(1)}" r="${points.length > 90 ? 1.3 : 2.4}"
             fill="var(--accent)"><title>${p.date}: ${Math.round(p.cal)} cal</title></circle>`
    )
    .join('');

  // Mark untracked days along the baseline so a gap reads as deliberate rather
  // than as missing data. A solid stub is legible at any density; a dashed one
  // renders as a stray colon once the points get close together.
  const gapTicks = points
    .map((p, i) =>
      p.status === 'not_tracked'
        ? `<line x1="${x(i).toFixed(1)}" y1="${PAD.top + plotH + 1}" x2="${x(i).toFixed(1)}" y2="${PAD.top + plotH - 6}"
             stroke="var(--ink-3)" stroke-width="2" stroke-opacity=".55" stroke-linecap="round"
           ><title>${p.date}: not tracked</title></line>`
        : ''
    )
    .join('');

  // Anchor the end labels inward so they aren't clipped by the viewBox.
  const labelIdx = pickLabels(points);
  const xLabels = labelIdx.map((i, n) => {
    const first = n === 0, last = n === labelIdx.length - 1;
    const anchor = first ? 'start' : last ? 'end' : 'middle';
    const px = first ? PAD.left : last ? W - PAD.right : x(i);
    return `<text x="${px.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" font-size="9.5"
              fill="var(--ink-3)">${shortDate(points[i].date)}</text>`;
  }).join('');

  const yLabels = gridVals.map(
    (v) => `<text x="${PAD.left - 5}" y="${(y(v) + 3.2).toFixed(1)}" text-anchor="end" font-size="9.5"
              fill="var(--ink-3)">${Math.round(v)}</text>`
  ).join('');

  const grid = gridVals.map(
    (v) => `<line x1="${PAD.left}" y1="${y(v).toFixed(1)}" x2="${W - PAD.right}" y2="${y(v).toFixed(1)}"
              stroke="var(--line)" stroke-width="1"/>`
  ).join('');

  return `<svg viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Daily calories against a target of ${target}. Untracked days appear as gaps.">
    ${grid}
    <line x1="${PAD.left}" y1="${targetY.toFixed(1)}" x2="${W - PAD.right}" y2="${targetY.toFixed(1)}"
      stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="4 3"/>
    ${yLabels}
    ${avgRuns.map((r) => `<path d="${pathOf(r)}" fill="none" stroke="var(--ink-3)" stroke-width="1.5"
        stroke-opacity=".65" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}
    ${calRuns.map((r) => `<path d="${pathOf(r)}" fill="none" stroke="var(--accent)" stroke-width="2"
        stroke-linejoin="round" stroke-linecap="round"/>`).join('')}
    ${dots}
    ${gapTicks}
    ${xLabels}
  </svg>`;
}

function pickLabels(points) {
  const n = points.length;
  const want = Math.min(5, n);
  if (n <= 1) return [0];
  const step = (n - 1) / (want - 1);
  return Array.from({ length: want }, (_, k) => Math.round(k * step));
}

function shortDate(key) {
  return parseDayKey(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
