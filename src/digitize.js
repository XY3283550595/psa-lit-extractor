// Deterministic pixel digitisation for vector/raster line charts that have
// (a) light-grey horizontal grid lines at every y tick and
// (b) saturated, differently-coloured series with visible markers.
//
// The vision model reads the chart approximately (and is good at axis text, series
// legends and sample semantics).  This module re-reads the marker positions from the
// cropped PNG at pixel precision: grid lines are located, y tick values reported by
// the model (y_min / y_max / y_step) anchor the axis, coloured pixels are clustered
// into the series colours, and marker centroids give the final value.  It only
// replaces a model value when the pixel reading agrees with the reported axis range
// and the resulting deltas are small; otherwise it leaves the model output untouched.

import { loadCanvas } from './pdf.js';

const MAX_GRIDLINES = 80;
const MIN_COLORED = 200;

function toNum(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function skip(reason) {
  return { applied: false, reason };
}

/**
 * Try to refine the values of `fig.series[].points[]` in place using the chart pixels.
 * @param {object} fig  figure object as produced by the vision model (with series[].points[].{x,value},
 *                      y_min, y_max, y_step)
 * @param {Buffer|Uint8Array} png  cropped chart PNG
 * @returns {Promise<{applied:boolean, reason?:string, changed?:number, total?:number, maxDelta?:number}>}
 */
export async function refineFigureData(fig, png) {
  try {
    return await refineInner(fig, png);
  } catch (err) {
    return skip(`digitize error: ${String(err?.message || err)}`);
  }
}

async function refineInner(fig, png) {
  if (!fig || typeof fig !== 'object') return skip('no figure');
  const series = Array.isArray(fig.series) ? fig.series.filter((s) => s && Array.isArray(s.points) && s.points.length) : [];
  const k = series.length;
  if (k < 2 || k > 6) return skip(`series count ${k} not in 2..6`);

  // Common ascending x list shared by every series (required to align columns).
  const xs0 = series[0].points.map((p) => toNum(p.x));
  if (xs0.some((x) => !Number.isFinite(x))) return skip('non-numeric x');
  const xs = [...new Set(xs0)].sort((a, b) => a - b);
  if (xs.length < 2 || xs.length > 16) return skip(`x count ${xs.length}`);
  const aligned = series.every((s) => {
    if (s.points.length !== xs.length) return false;
    const got = s.points.map((p) => toNum(p.x)).sort((a, b) => a - b);
    return got.every((x, i) => Math.abs(x - xs[i]) < 1e-6);
  });
  if (!aligned) return skip('series x sets differ');
  for (const s of series) s.points = s.points.slice().sort((a, b) => toNum(a.x) - toNum(b.x));

  // Axis ticks reported by the model.
  const ymin = toNum(fig.y_min);
  const ymax = toNum(fig.y_max);
  const ystep = toNum(fig.y_step);
  if (!Number.isFinite(ymin) || !Number.isFinite(ymax) || !Number.isFinite(ystep) || !(ymax > ymin) || !(ystep > 0)) {
    return skip('no axis tick report');
  }
  const steps = Math.round((ymax - ymin) / ystep);
  if (steps < 2 || steps > MAX_GRIDLINES || Math.abs(steps * ystep - (ymax - ymin)) > 1e-9 * Math.max(1, ymax)) {
    return skip('tick report not integral');
  }

  // Decode PNG.
  const canvasMod = await loadCanvas();
  const img = await canvasMod.loadImage(Buffer.from(png));
  const W = img.width;
  const H = img.height;
  if (W < 40 || H < 40) return skip('image too small');
  const cv = canvasMod.createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, W, H).data;

  const at = (x, y, c) => imageData[(y * W + x) * 4 + c];
  const satOf = (x, y) => {
    const r = at(x, y, 0);
    const g = at(x, y, 1);
    const b = at(x, y, 2);
    return Math.max(r, g, b) - Math.min(r, g, b);
  };
  const grayOf = (x, y) => (at(x, y, 0) + at(x, y, 1) + at(x, y, 2)) / 3;

  // 1) Horizontal light-grey grid lines: neutral rows covering >35% of the width.
  const rows = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) {
      const r = at(x, y, 0);
      const g = at(x, y, 1);
      const b = at(x, y, 2);
      if (Math.max(r, g, b) - Math.min(r, g, b) < 18) {
        const gr = (r + g + b) / 3;
        if (gr > 120 && gr < 246) n++;
      }
    }
    rows[y] = n;
  }
  const groups = [];
  for (let y = 0; y < H; y++) {
    if (rows[y] > W * 0.35) {
      if (groups.length && y - groups[groups.length - 1][groups[groups.length - 1].length - 1] <= 2) {
        groups[groups.length - 1].push(y);
      } else {
        groups.push([y]);
      }
    }
  }
  const grids = [];
  for (const g of groups) {
    let best = g[0];
    for (const y of g) if (rows[y] > rows[best]) best = y;
    if (!grids.length || best - grids[grids.length - 1] >= 8) grids.push(best);
  }
  if (grids.length !== steps + 1) return skip(`gridlines ${grids.length} != ticks ${steps + 1}`);
  const ytop = grids[0];
  const ybot = grids[grids.length - 1];
  if (ybot - ytop < 40) return skip('plot too short');

  // 2) Coloured pixels inside the plot area → hue clusters (one per series colour).
  // Series colours in scientific charts differ mainly in hue (blue/red/green/purple…);
  // anti-aliased edge pixels keep the same hue with lower saturation, so matching by
  // hue is far more stable than clustering RGB centroids.
  const hueOf = (r, g, b) => {
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    if (d <= 0) return 0;
    let h;
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return h;
  };
  const hist = new Float64Array(72);
  let coloredCount = 0;
  for (let y = ytop; y <= ybot; y++) {
    for (let x = 0; x < W; x++) {
      const r = at(x, y, 0);
      const g = at(x, y, 1);
      const b = at(x, y, 2);
      const d = Math.max(r, g, b) - Math.min(r, g, b);
      if (d > 40) {
        coloredCount++;
        const bin = Math.min(71, Math.floor(hueOf(r, g, b) / 5));
        hist[bin] += d;
      }
    }
  }
  if (coloredCount < MIN_COLORED) return skip('too few coloured pixels');
  // Circular smoothing then pick k peaks at least 20° apart.
  const smHist = new Float64Array(72);
  for (let i = 0; i < 72; i++) {
    smHist[i] = hist[(i + 71) % 72] + 2 * hist[i] + hist[(i + 1) % 72];
  }
  const cand = [];
  for (let i = 0; i < 72; i++) {
    const prev = smHist[(i + 71) % 72];
    const next = smHist[(i + 1) % 72];
    if (smHist[i] >= prev && smHist[i] >= next) cand.push([i, smHist[i]]);
  }
  cand.sort((x, y) => y[1] - x[1]);
  const peaksH = [];
  for (const [bin] of cand) {
    if (peaksH.every((p) => Math.min(Math.abs(p - bin), 72 - Math.abs(p - bin)) >= 4)) peaksH.push(bin);
    if (peaksH.length === k) break;
  }
  if (peaksH.length < k) return skip(`colour clusters found ${peaksH.length} < ${k}`);
  const peaksDeg = peaksH.map((b) => b * 5 + 2.5);
  const hueDist = (a, b) => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  };
  const labelOf = (x, y) => {
    const r = at(x, y, 0);
    const g = at(x, y, 1);
    const b = at(x, y, 2);
    if (Math.max(r, g, b) - Math.min(r, g, b) <= 40) return -1;
    const h = hueOf(r, g, b);
    let bi = -1;
    let bd = 18; // degrees
    for (let j = 0; j < peaksDeg.length; j++) {
      const dist = hueDist(h, peaksDeg[j]);
      if (dist < bd) { bd = dist; bi = j; }
    }
    return bi;
  };

  // 3) Data columns = local maxima of the coloured-pixel column histogram.
  const colsum = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = ytop; y <= ybot; y++) if (satOf(x, y) > 40) n++;
    colsum[x] = n;
  }
  const sm = new Float64Array(W);
  const WIN = 4;
  for (let x = 0; x < W; x++) {
    let s = 0;
    let c = 0;
    for (let d = -WIN; d <= WIN; d++) {
      const xx = x + d;
      if (xx >= 0 && xx < W) { s += colsum[xx]; c++; }
    }
    sm[x] = s / c;
  }
  const pos = [];
  for (let x = 0; x < W; x++) if (sm[x] > 0) pos.push(sm[x]);
  pos.sort((a, b) => a - b);
  const base = pos.length ? pos[Math.floor(pos.length / 2)] : 0;
  const thr = Math.max(base * 1.25, 8);
  const peaks = [];
  for (let x = 5; x < W - 5; x++) {
    if (sm[x] >= sm[x - 1] && sm[x] >= sm[x + 1] && sm[x] >= thr) {
      if (peaks.length && x - peaks[peaks.length - 1][0] < 12) {
        if (sm[x] > peaks[peaks.length - 1][1]) peaks[peaks.length - 1] = [x, sm[x]];
      } else {
        peaks.push([x, sm[x]]);
      }
    }
  }
  if (peaks.length < xs.length) return skip(`data columns found ${peaks.length} < ${xs.length}`);
  peaks.sort((a, b) => b[1] - a[1]);
  const xcols = peaks.slice(0, xs.length).map((p) => p[0]).sort((a, b) => a - b);
  // Columns must be spread out, not clustered at one marker.
  for (let i = 1; i < xcols.length; i++) if (xcols[i] - xcols[i - 1] < 14) return skip('x columns too close');

  // 4) Marker row centroid per (column, colour cluster).
  const yc = new Map();
  const ycW = new Map();
  for (const x of xcols) {
    for (let c = 0; c < k; c++) {
      const ys = [];
      const ws = [];
      for (let y = ytop; y <= ybot; y++) {
        let cnt = 0;
        for (let xx = Math.max(0, x - 9); xx <= Math.min(W - 1, x + 9); xx++) {
          if (labelOf(xx, y) === c) cnt++;
        }
        if (cnt >= 3) { ys.push(y); ws.push(cnt); }
      }
      if (!ys.length) { yc.set(`${x}:${c}`, null); continue; }
      const cl = [];
      for (let i = 0; i < ys.length; i++) {
        const y = ys[i];
        const w = ws[i];
        if (cl.length && y - cl[cl.length - 1][cl[cl.length - 1].length - 1][0] <= 2) {
          cl[cl.length - 1].push([y, w]);
        } else {
          cl.push([[y, w]]);
        }
      }
      let bestG = cl[0];
      let bestW = -1;
      for (const g of cl) {
        let sw = 0;
        for (const [, w] of g) sw += w;
        if (sw > bestW) { bestW = sw; bestG = g; }
      }
      let sy = 0;
      let sw = 0;
      for (const [y, w] of bestG) { sy += y * w; sw += w; }
      yc.set(`${x}:${c}`, sy / sw);
      ycW.set(`${x}:${c}`, sw);
    }
  }

  // Marker-strength gate: a data column where a series' marker is covered by another
  // series' marker leaves only the thin line pixels of that colour (tiny pixel count).
  // Treat such columns as "no marker" so the model's own value is kept for that point.
  const medianW = [];
  for (let c = 0; c < k; c++) {
    const ws = xcols.map((x) => ycW.get(`${x}:${c}`) || 0).sort((a, b) => a - b);
    medianW.push(ws[Math.floor(ws.length / 2)] || 0);
  }
  const markerAt = (x, c) => {
    const y = yc.get(`${x}:${c}`);
    const w = ycW.get(`${x}:${c}`) || 0;
    if (y === null || y === undefined) return null;
    if (w < Math.max(25, 0.3 * medianW[c])) return null;
    return y;
  };

  // 5) Rank-vote series ↔ colour assignment using fully visible columns.
  const votes = Array.from({ length: k }, () => new Array(k).fill(0));
  let usableCols = 0;
  for (let ci = 0; ci < xcols.length; ci++) {
    const ys = [];
    let all = true;
    for (let c = 0; c < k; c++) {
      const y = markerAt(xcols[ci], c);
      if (y === null) { all = false; break; }
      ys.push([c, y]);
    }
    if (!all) continue;
    ys.sort((a, b) => a[1] - b[1]); // smaller y = larger value
    const orderByModel = series
      .map((s, i) => [i, toNum(s.points[ci].value)])
      .sort((a, b) => b[1] - a[1]);
    usableCols++;
    for (let r = 0; r < k; r++) votes[ys[r][0]][orderByModel[r][0]]++;
  }
  if (!usableCols) return skip('no fully visible data column');
  // Greedy bijection by votes (cluster → series index).
  const assign = new Array(k).fill(-1);
  const used = new Array(k).fill(false);
  const pairs = [];
  for (let c = 0; c < k; c++) for (let s = 0; s < k; s++) pairs.push([votes[c][s], c, s]);
  pairs.sort((a, b) => b[0] - a[0]);
  const need = Math.max(1, Math.floor(usableCols / 2));
  for (const [v, c, s] of pairs) {
    if (v < need) continue;
    if (assign[c] !== -1 || used[s]) continue;
    assign[c] = s;
    used[s] = true;
  }
  if (process.env.PSA_DIG_DEBUG) console.error('[digitize] hues', peaksDeg, 'xcols', xcols, 'votes', votes.map((r) => r.join(',')), 'usable', usableCols, 'assign', assign, 'w', xcols.map((x) => Array.from({ length: k }, (_, c) => [Math.round(yc.get(`${x}:${c}`) ?? -1), Math.round(ycW.get(`${x}:${c}`) || 0)])));
  if (assign.some((s) => s === -1) || used.some((u) => !u)) return skip('ambiguous colour assignment');

  // 6) Pixel value with absolute axis anchoring: top gridline = ymax, bottom = ymin.
  const valueAt = (y) => ymax + ((y - ytop) / (ybot - ytop)) * (ymin - ymax);
  const rng = ymax - ymin;
  const clusterOfSeries = new Array(k).fill(-1);
  for (let c = 0; c < k; c++) clusterOfSeries[assign[c]] = c;

  // Sanity check: the model's numbers should broadly agree with the pixel reading.
  let n = 0;
  let sumAbs = 0;
  for (let ci = 0; ci < xs.length; ci++) {
    for (let s = 0; s < k; s++) {
      const y = markerAt(xcols[ci], clusterOfSeries[s]);
      if (y === null) continue;
      sumAbs += Math.abs(valueAt(y) - toNum(series[s].points[ci].value));
      n++;
    }
  }
  if (!n) return skip('no marker centres');
  const meanAbs = sumAbs / n;
  if (meanAbs > 0.12 * rng) return skip(`model/pixel disagreement too large (mean ${meanAbs.toFixed(3)} of range ${rng})`);

  // 7) Refine in place with a per-point guard.
  let changed = 0;
  let total = 0;
  let maxDelta = 0;
  for (let ci = 0; ci < xs.length; ci++) {
    for (let s = 0; s < k; s++) {
      total++;
      const y = markerAt(xcols[ci], clusterOfSeries[s]);
      if (y === null) continue;
      const p = series[s].points[ci];
      const mv = toNum(p.value);
      if (!Number.isFinite(mv)) continue;
      const pv = valueAt(y);
      const delta = Math.abs(pv - mv);
      if (delta > 0.2 * rng) continue;
      const rounded = Math.round(pv * 100) / 100;
      if (Math.abs(rounded - mv) >= 0.005) {
        p.value = rounded;
        changed++;
        if (delta > maxDelta) maxDelta = delta;
      }
    }
  }
  if (!changed) return skip('pixel values already equal model values');
  return { applied: true, changed, total, maxDelta: Math.round(maxDelta * 1000) / 1000 };
}
