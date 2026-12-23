// PDF text extraction via pdfjs-dist (resolved from the plugin, the profile, or DSH's own node_modules).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { cleanText } from './util.js';

let pdfjsPromise = null;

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
    for (const spec of candidates) {
      try {
        const mod = await import(spec);
        if (mod && typeof mod.getDocument === 'function') return mod;
      } catch (err) { errors.push(`${spec}: ${err?.message || err}`); }
    }
    throw new Error(`Unable to load pdfjs-dist. Tried:\n${errors.join('\n')}`);
  })();
  try { return await pdfjsPromise; } catch (err) { pdfjsPromise = null; throw err; }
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
