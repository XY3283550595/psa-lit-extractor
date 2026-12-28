// PDF text extraction via pdfjs-dist (resolved from the plugin, the profile, or DSH's own node_modules).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { cleanText } from './util.js';

let pdfjsPromise = null;
const workerByMod = new WeakMap();
function profileDir() {
  return process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
}

async function loadPdfjs() {
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = (async () => {
    // IMPORTANT: dsh-pdf (if installed) loads pdfjs-dist 4.x and its fake worker may be
    // registered on globalThis.pdfjsWorker in this same process. Loading a different pdfjs
    // major version here then fails with "API version does not match the Worker version".
    // Prefer the same bundled 4.x build as dsh-pdf, then the profile copy.
    const appRoots = [
      process.resourcesPath,
      path.join(path.dirname(process.execPath), 'resources'),
      path.dirname(process.execPath),
    ].filter(Boolean);
    const candidates = [
      pathToFileURL(path.join(profileDir(), 'node_modules', '@zhtx2026', 'dsh-pdf', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')).href,
      pathToFileURL(path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')).href,
      'pdfjs-dist/legacy/build/pdf.mjs',
      ...appRoots.map((root) => pathToFileURL(path.join(root, 'app.asar.unpacked', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')).href),
    ];
    const errors = [];
    // pdf.js caches the fake-worker handler on its PDFWorker class after the first
    // getDocument(). If an earlier call (or another plugin) resolved it while a different
    // pdfjs major owned globalThis.pdfjsWorker, the cached handler never refreshes and every
    // later call fails with an API/Worker version mismatch. Importing a fresh module instance
    // (different URL query) gives us a clean, unpoisoned PDFWorker cache.
    const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    for (const spec of candidates) {
      try {
        const sep = spec.includes('?') ? '&' : '?';
        const importSpec = spec.startsWith('file:') ? spec + sep + 'psa=' + stamp : spec;
        const mod = await import(importSpec);
        if (mod && typeof mod.getDocument === 'function') {
          // Other plugins in this same process may have registered a *different* pdfjs major
          // version on globalThis.pdfjsWorker; both versions then fail with "API version does
          // not match the Worker version". Pair this module with its own worker module, and
          // swap it in only while our getDocument() call is active (see withPdfWorker).
          try {
            const workerUrl = spec.endsWith('/pdf.mjs')
              ? spec.replace(/\/pdf\.mjs$/, '/pdf.worker.mjs')
              : pathToFileURL(path.join(path.dirname(spec), 'pdf.worker.mjs')).href;
            const worker = await import(workerUrl);
            if (worker && worker.WorkerMessageHandler) workerByMod.set(mod, worker);
          } catch { /* worker pairing is best-effort */ }
          return mod;
        }
      } catch (err) { errors.push(`${spec}: ${err?.message || err}`); }
    }
    throw new Error(`Unable to load pdfjs-dist. Tried:\n${errors.join('\n')}`);
  })();
  try { return await pdfjsPromise; } catch (err) { pdfjsPromise = null; throw err; }
}

async function withPdfWorker(pdfjs, fn) {
  const prev = globalThis.pdfjsWorker;
  const paired = pdfjs ? workerByMod.get(pdfjs) : null;
  if (paired) globalThis.pdfjsWorker = paired;
  try {
    return await fn();
  } finally {
    if (paired) {
      if (prev === undefined) { try { delete globalThis.pdfjsWorker; } catch { /* ignore */ } }
      else globalThis.pdfjsWorker = prev;
    }
  }
}

function itemsToText(items) {
  let out = '';
  let lastY = null;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const y = item.transform ? item.transform[5] : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 3 && out && !out.endsWith('\n')) out += '\n';
    out += item.str;
    if (item.hasEOL) out += '\n';
    else out += ' ';
    lastY = y;
  }
  return cleanText(out).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function readPdfPages(pdfPath) {
  const pdfjs = await loadPdfjs();
  return withPdfWorker(pdfjs, () => readPdfPagesInner(pdfjs, pdfPath));
}

async function readPdfPagesInner(pdfjs, pdfPath) {
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const loadingTask = pdfjs.getDocument({
    data,
    cMapUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  const pages = [];
  let metadata = {};
  try {
    const meta = await doc.getMetadata();
    metadata = {
      title: meta?.info?.Title || '',
      author: meta?.info?.Author || '',
      subject: meta?.info?.Subject || '',
      creationDate: meta?.info?.CreationDate || '',
    };
  } catch { /* ignore */ }
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    pages.push({ num: n, text: itemsToText(content.items) });
    page.cleanup();
  }
  try { await doc.destroy(); } catch { /* ignore */ }
  return { pages, numPages: doc.numPages, metadata };
}

export function guessDoi(text) {
  const s = String(text ?? '');
  const patterns = [
    /\b(10\.\d{4,9}\/[^\s"'<>{}]+?)(?=[\s,;)\]]|$)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      let doi = m[1].replace(/[.,;:]+$/, '');
      // trim unbalanced parentheses
      while (doi.endsWith(')') && (doi.match(/\(/g) || []).length < (doi.match(/\)/g) || []).length) doi = doi.slice(0, -1);
      if (doi.length > 6) return doi;
    }
  }
  return '';
}

export function guessYear(text) {
  const s = String(text ?? '');
  const m = s.match(/\b(19[7-9]\d|20[0-2]\d)\b/);
  return m ? Number(m[1]) : null;
}

// ---------- page rendering (for figure / chart reading with a vision model) ----------
let canvasPromise = null;

export async function loadCanvas() {
  if (canvasPromise) return canvasPromise;
  canvasPromise = (async () => {
    const { createRequire } = await import('node:module');
    const profile = profileDir();
    const tries = [
      () => createRequire(path.join(profile, 'package.json'))('@napi-rs/canvas'),
      () => createRequire(path.join(profile, 'node_modules', '@zhtx2026', 'dsh-pdf', 'package.json'))('@napi-rs/canvas'),
      () => createRequire(import.meta.url)('@napi-rs/canvas'),
    ];
    const errors = [];
    for (const t of tries) {
      try {
        const mod = t();
        if (mod && typeof mod.createCanvas === 'function') {
          // Electron 44 + @napi-rs/canvas 0.1.68 bug: ImageData objects produced by
          // ctx.createImageData() are silently ignored by ctx.putImageData() (the canvas
          // stays blank), while ImageData built with `new ImageData(Uint8ClampedArray, w, h)`
          // works. pdf.js paints every embedded raster image through putImageData(), so page
          // renders would lose all images. Rebuild the buffer in putImageData as a workaround.
          try {
            const proto = Object.getPrototypeOf(mod.createCanvas(1, 1).getContext('2d'));
            if (proto && typeof proto.putImageData === 'function' && !proto.__psaPutPatched) {
              const origPut = proto.putImageData;
              proto.putImageData = function putImageData(img, x, y, ...rest) {
                try {
                  if (img && img.data && img.data.length && typeof mod.ImageData === 'function') {
                    const copy = new mod.ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
                    return origPut.call(this, copy, x, y, ...rest);
                  }
                } catch { /* fall through to the original */ }
                return origPut.call(this, img, x, y, ...rest);
              };
              try { proto.__psaPutPatched = true; } catch { /* ignore */ }
            }
          } catch { /* best effort: rendering still works for vector-only pages */ }
          return mod;
        }
      } catch (err) { errors.push(String(err?.message || err)); }
    }
    throw new Error(`Unable to load @napi-rs/canvas (needed to render figure pages): ${errors.join(' | ')}`);
  })();
  try { return await canvasPromise; } catch (err) { canvasPromise = null; throw err; }
}

// Render the given 1-based page numbers to PNG buffers. Returns [{ page, png, width, height, scale }].
export async function renderPdfPages(pdfPath, pageNums, scale = 2.2) {
  const pdfjs = await loadPdfjs();
  return withPdfWorker(pdfjs, () => renderPdfPagesInner(pdfjs, pdfPath, pageNums, scale));
}

async function renderPdfPagesInner(pdfjs, pdfPath, pageNums, scale) {
  const { createCanvas } = await loadCanvas();
  const s = Math.max(1, Math.min(5, Number(scale) || 2.2));
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const doc = await pdfjs.getDocument({
    data,
    cMapUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const out = [];
  try {
    const wanted = [...new Set((pageNums || []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= doc.numPages))];
    for (const n of wanted) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: s });
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      out.push({ page: n, png: canvas.toBuffer('image/png'), width: canvas.width, height: canvas.height, scale: s });
      try { page.cleanup(); } catch { /* ignore */ }
    }
  } finally {
    try { await doc.destroy(); } catch { /* ignore */ }
  }
  return out;
}

// ---------- figure crops (chart regions) for vision reading ----------
// A figure caption sits just below (or above) its chart. Raster figures are located via the
// image placement transform; vector figures via the bbox of painted paths. In both cases we
// crop the rendered page around the chart so a vision model sees the axes and tick labels large.
function mulMatrix(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}
function applyMatrix(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
function pathBBox(args, OPS, ctm) {
  // pdf.js v4 passes [ops, coords, minMax] where minMax=[x0,y0,x1,y1] in path space.
  const mm = args[2];
  if (Array.isArray(mm) && mm.length === 4 && mm.every((v) => Number.isFinite(v))) {
    const p = [[mm[0], mm[1]], [mm[2], mm[1]], [mm[0], mm[3]], [mm[2], mm[3]]].map(([x, y]) => applyMatrix(ctm, x, y));
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  const ops = args[0], c = args[1] || [];
  const pts = [];
  let j = 0;
  for (const op of ops) {
    if (op === OPS.moveTo || op === OPS.lineTo) { pts.push([c[j], c[j + 1]]); j += 2; }
    else if (op === OPS.curveTo) {
      for (let k = 0; k < 3; k++) pts.push([c[j + 2 * k], c[j + 2 * k + 1]]);
      j += 6;
    } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
      for (let k = 0; k < 2; k++) pts.push([c[j + 2 * k], c[j + 2 * k + 1]]);
      j += 4;
    } else if (op === OPS.rectangle) {
      pts.push([c[j], c[j + 1]], [c[j] + c[j + 2], c[j + 1]], [c[j], c[j + 1] + c[j + 3]], [c[j] + c[j + 2], c[j + 1] + c[j + 3]]);
      j += 4;
    }
  }
  if (!pts.length) return null;
  const tp = pts.map(([x, y]) => applyMatrix(ctm, x, y));
  const xs = tp.map((p) => p[0]), ys = tp.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
function clusterBoxes(boxes, gap = 6) {
  const out = [];
  for (const b of boxes) {
    let hit = null;
    for (const c of out) {
      if (b.x0 < c.x1 + gap && b.x1 > c.x0 - gap && b.y0 < c.y1 + gap && b.y1 > c.y0 - gap) { hit = c; break; }
    }
    if (hit) {
      hit.x0 = Math.min(hit.x0, b.x0); hit.y0 = Math.min(hit.y0, b.y0);
      hit.x1 = Math.max(hit.x1, b.x1); hit.y1 = Math.max(hit.y1, b.y1);
    } else out.push({ ...b });
  }
  return out;
}
async function figureBoxes(page, pdfjs, captionLabels) {
  const OPS = pdfjs.OPS || {};
  const view = page.view;
  const W = view[2] - view[0], H = view[3] - view[1];
  const tc = await page.getTextContent();
  const caps = [];
  for (const label of captionLabels) {
    const m = String(label || '').match(/(\d+[a-z]?)/i);
    if (!m) continue;
    const re = new RegExp('^\\s*Fig(?:ure|\\.)?\\s*' + m[1] + '\\b', 'i');
    const item = tc.items.find((it) => re.test(String(it.str || '').trim()));
    if (!item) continue;
    const t = item.transform || [1, 0, 0, 1, 0, 0];
    const height = Number(item.height) || 9;
    caps.push({ label, x: t[4], yField: t[5], top: t[5] + height * 1.15 });
  }
  if (!caps.length) return { caps, boxes: new Map() };
  const images = [], paths = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let pending = null;
  let ol;
  try { ol = await page.getOperatorList(); } catch { ol = null; }
  if (ol) {
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i], args = ol.argsArray[i] || [];
      if (fn === OPS.save) stack.push(ctm.slice());
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mulMatrix(args, ctm);
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(ctm.slice());
        if (Array.isArray(args[0])) ctm = mulMatrix(args[0], ctm);
      } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        const p = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => applyMatrix(ctm, x, y));
        const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
        const b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
        if (b.x1 - b.x0 >= 60 && b.y1 - b.y0 >= 40 && !(b.x1 - b.x0 > W * 0.85 && b.y1 - b.y0 > H * 0.8)) images.push(b);
      } else if (fn === OPS.constructPath) {
        pending = pathBBox(args, OPS, ctm);
      } else if (fn === OPS.clip) {
        pending = null;
      } else if (fn === OPS.fill || fn === OPS.eoFill || fn === OPS.stroke || fn === OPS.closeStroke
        || fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) {
        if (pending) {
          const b = {
            x0: Math.max(0, pending.x0), y0: Math.max(0, pending.y0),
            x1: Math.min(W, pending.x1), y1: Math.min(H, pending.y1),
          };
          if (b.x1 - b.x0 > 1 && b.y1 - b.y0 > 1) paths.push(b);
          pending = null;
        }
      } else if (fn === OPS.endPath) {
        pending = null;
      }
    }
  }
  const vectorBoxes = clusterBoxes(paths).filter((b) => b.x1 - b.x0 >= 60 && b.y1 - b.y0 >= 40);
  const boxes = new Map();
  const pick = (list, cap, maxGap) => {
    const cand = list.filter((b) => {
      const gap = b.y0 - cap.yField;
      if (gap < -4 || gap > maxGap) return false;
      return b.x1 >= cap.x - 20 && b.x0 <= cap.x + 150;
    }).sort((a, b) => (a.y0 - cap.yField) - (b.y0 - cap.yField));
    if (!cand.length) return null;
    const best = cand[0];
    const group = cand.filter((b) => Math.abs(b.y0 - best.y0) <= 28 && b.x0 < best.x1 + 40 && b.x1 > best.x0 - 40);
    const u = { x0: Math.min(...group.map((b) => b.x0)), y0: Math.min(...group.map((b) => b.y0)), x1: Math.max(...group.map((b) => b.x1)), y1: Math.max(...group.map((b) => b.y1)) };
    return u;
  };
  // Text items with approximate bboxes (PDF user space). Short items near a vector chart are
  // axis tick labels, axis titles or legend entries and must be inside the crop.
  const textItems = [];
  for (const it of tc.items) {
    const s = String(it.str || '').trim();
    if (!s || s.length > 45) continue;
    if (/^\s*fig(?:ure|\.)?\s*\d/i.test(s)) continue; // caption lines
    const t = it.transform || [1, 0, 0, 1, 0, 0];
    const h = Number(it.height) || 9;
    const w = Math.max(Number(it.width) || 0, s.length * h * 0.45);
    // item.width/height are already in user-space units; transform's (a,b)/(c,d) only give the
    // reading direction and glyph "up" direction (they include the font scale).
    const la = Math.hypot(t[0], t[1]) || 1, lc = Math.hypot(t[2], t[3]) || 1;
    const ux = (t[0] / la) * w, uy = (t[1] / la) * w, vx = (t[2] / lc) * h, vy = (t[3] / lc) * h;
    const cs = [[t[4], t[5]], [t[4] + ux, t[5] + uy], [t[4] + vx, t[5] + vy], [t[4] + ux + vx, t[5] + uy + vy]];
    const xs = cs.map((q) => q[0]), ys = cs.map((q) => q[1]);
    textItems.push({
      s, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
      xMid: (Math.min(...xs) + Math.max(...xs)) / 2, yMid: (Math.min(...ys) + Math.max(...ys)) / 2,
    });
  }
  const expandWithText = (box, cap) => {
    let b = { ...box };
    const orig = { ...box };
    const capTop = cap.top + 2;
    for (const it of textItems) {
      if (it.y0 <= capTop + 1 || it.yMid <= capTop + 1) continue; // caption zone and below
      // All decisions use the original plot frame, never the growing box, so text from a
      // neighbouring figure in the other column can't cascade into the crop.
      const inside = it.x0 >= orig.x0 - 1 && it.x1 <= orig.x1 + 1 && it.y0 >= orig.y0 - 1 && it.y1 <= orig.y1 + 1;
      const left = !inside && it.x1 <= orig.x0 + 2 && it.x1 >= orig.x0 - 34
        && it.yMid >= orig.y0 - 2 && it.yMid <= orig.y1 + 2;                       // y tick labels, y axis title
      const below = !inside && it.y1 <= orig.y0 + 2 && it.y1 >= orig.y0 - 48
        && it.x0 >= orig.x0 - 16 && it.x1 <= orig.x1 + 16;                          // x ticks, x title, legend
      const above = !inside && it.y0 >= orig.y1 - 2 && it.y0 <= orig.y1 + 16
        && it.x0 >= orig.x0 - 12 && it.x1 <= orig.x1 + 12;                          // title above the frame
      if (!inside && !left && !below && !above) continue;
      if (!inside && it.s.length > 40) continue;
      b = {
        x0: Math.min(b.x0, it.x0 - 1), y0: Math.max(capTop, Math.min(b.y0, it.y0 - 1)),
        x1: Math.max(b.x1, it.x1 + 1), y1: Math.max(b.y1, it.y1 + 1),
      };
    }
    return b;
  };
  for (const cap of caps) {
    const r = pick(images, cap, 90);
    if (r) { boxes.set(cap.label, { ...r, source: 'raster' }); continue; }
    const v = pick(vectorBoxes, cap, 130);
    if (v) boxes.set(cap.label, { ...expandWithText(v, cap), source: 'vector' });
  }
  return { caps, boxes };
}
// Render each requested figure caption as a cropped, high-resolution PNG.
// pageReqs: [{ page, captions: [{ label }] }]; returns [{ page, crops: [{ label, png, width, height, source }] }]
export async function renderFigureCrops(pdfPath, pageReqs, scale = 2.2) {
  const pdfjs = await loadPdfjs();
  return withPdfWorker(pdfjs, () => renderFigureCropsInner(pdfjs, pdfPath, pageReqs, scale));
}
async function renderFigureCropsInner(pdfjs, pdfPath, pageReqs, scale) {
  const { createCanvas } = await loadCanvas();
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const doc = await pdfjs.getDocument({
    data,
    cMapUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: path.join(profileDir(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 1,
  }).promise;
  const out = [];
  try {
    for (const req of pageReqs || []) {
      const n = Number(req.page);
      if (!Number.isInteger(n) || n < 1 || n > doc.numPages || !(req.captions || []).length) continue;
      const page = await doc.getPage(n);
      const baseVp = page.getViewport({ scale: 1 });
      let caps = [], boxes = new Map();
      try {
        const r = await figureBoxes(page, pdfjs, req.captions.map((c) => c.label));
        caps = r.caps;
        boxes = r.boxes;
      } catch { /* fall back to full page */ }
      // render scale: make the smallest crop at least ~950 px wide (cap at 5x page scale)
      let s = Math.max(2.0, Math.min(4.0, Number(scale) || 2.2));
      const widths = [...boxes.values()].map((b) => b.x1 - b.x0);
      if (widths.length) {
        const minW = Math.max(60, Math.min(...widths));
        s = Math.max(s, Math.min(5, 950 / minW));
      }
      const vp = page.getViewport({ scale: s });
      const pageCanvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const pctx = pageCanvas.getContext('2d');
      pctx.fillStyle = 'white';
      pctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      await page.render({ canvasContext: pctx, viewport: vp }).promise;
      const crops = [];
      const capLabels = req.captions.map((c) => c.label);
      for (const label of capLabels) {
        const b = boxes.get(label);
        let bbox;
        if (b) {
          const pad = 8;
          bbox = {
            x0: Math.max(0, b.x0 - pad), y0: Math.max(0, b.y0 - pad),
            x1: Math.min(baseVp.width, b.x1 + pad), y1: Math.min(baseVp.height, b.y1 + pad),
          };
        } else {
          bbox = { x0: 0, y0: 0, x1: baseVp.width, y1: baseVp.height };
        }
        const [tlx, tly] = vp.convertToViewportPoint(bbox.x0, bbox.y1);
        const [brx, bry] = vp.convertToViewportPoint(bbox.x1, bbox.y0);
        const sx = Math.max(0, Math.floor(Math.min(tlx, brx)));
        const sy = Math.max(0, Math.floor(Math.min(tly, bry)));
        const sw = Math.min(pageCanvas.width - sx, Math.ceil(Math.abs(brx - tlx)));
        const sh = Math.min(pageCanvas.height - sy, Math.ceil(Math.abs(bry - tly)));
        if (sw < 40 || sh < 30) continue;
        const cv = createCanvas(sw, sh);
        const cx = cv.getContext('2d');
        cx.fillStyle = 'white';
        cx.fillRect(0, 0, sw, sh);
        cx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        crops.push({
          label, png: cv.toBuffer('image/png'), width: sw, height: sh,
          source: b ? b.source : 'page', bbox: bbox,
        });
      }
      out.push({ page: n, crops });
      try { page.cleanup(); } catch { /* ignore */ }
    }
  } finally {
    try { await doc.destroy(); } catch { /* ignore */ }
  }
  return out;
}
