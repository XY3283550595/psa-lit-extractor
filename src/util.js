// Shared utilities: CSV, JSON repair, text normalization, atomic writes, concurrency.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Single source of truth for the release number is package.json. Read it once at module load
// so every batch output is stamped with the version of the installed plugin that wrote it.
// (v0.8.2: also surfaced by the metrics settings endpoint for the sidebar quick entry.)
function readPluginVersion() {
  try {
    const pkgFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    return pkg.version ? String(pkg.version) : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const PLUGIN_VERSION = readPluginVersion();
export const BUILD_MARK = 'timestamped-extraction-folders-v1';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fmtDate(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export function batchId(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `NB-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

// v0.11.1 output layout: every extraction run gets its own folder named after the local
// extraction start time. The logical batch id (result.batchId) is independent of the folder name.
export function extractionTimeName(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

// Atomically reserve a fresh timestamp-named folder under outputDir. Two runs started in the
// same second (or a pre-existing folder with the same stamp) get -2, -3, ... suffixes.
export function reserveExtractionDir(outputDir, date = new Date()) {
  const baseDir = path.resolve(String(outputDir || '.'));
  fs.mkdirSync(baseDir, { recursive: true });
  const stamp = extractionTimeName(date);
  for (let seq = 1; seq <= 9999; seq++) {
    const dir = path.join(baseDir, seq === 1 ? stamp : `${stamp}-${seq}`);
    try {
      fs.mkdirSync(dir);
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    return dir;
  }
  throw new Error(`无法在 ${baseDir} 下为抽取时间 ${stamp} 创建独立目录`);
}

export function makeLogger(onLog) {
  return (message, level = 'info') => {
    try {
      const line = `[psa-extract] ${fmtDate()} ${level.toUpperCase()} ${message}`;
      if (typeof onLog === 'function') onLog(line);
    } catch { /* ignore */ }
  };
}

// ---------- CSV ----------
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else if (ch === '\r') {
      // ignore; newline handled by \n
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''));
}

export function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'string' ? value : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows, columns) {
  const cols = columns ?? collectColumns(rows);
  const head = cols.map(csvEscape).join(',');
  const body = rows.map((r) => cols.map((c) => csvEscape(r[c])).join(','));
  return `\uFEFF${[head, ...body].join('\r\n')}\r\n`;
}

export function collectColumns(rows) {
  const seen = new Set();
  const cols = [];
  for (const row of rows ?? []) {
    for (const key of Object.keys(row)) {
      if (key === '__internal' || seen.has(key)) continue;
      seen.add(key); cols.push(key);
    }
  }
  return cols;
}

// ---------- JSON repair ----------
export function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const tryParse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
  let v = tryParse(s);
  if (v !== undefined) return v;
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  let start = -1;
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) start = firstObj; else start = firstArr;
  if (start < 0) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        const candidate = s.slice(start, i + 1);
        v = tryParse(candidate);
        if (v !== undefined) return v;
        // trailing commas / single quotes fallback
        const repaired = candidate
          .replace(/,\s*([}\]])/g, '$1')
          .replace(/[\u201C\u201D]/g, '"')
          .replace(/[\u2018\u2019]/g, "'");
        v = tryParse(repaired);
        if (v !== undefined) return v;
        return null;
      }
    }
  }
  return null;
}

// ---------- Text normalization ----------
const LIGATURES = {
  '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u00A0': ' ', '\u2009': ' ', '\u200A': ' ', '\u202F': ' ', '\u00AD': '',
};

export function cleanText(s) {
  let out = String(s ?? '');
  out = out.replace(/[\uFB00-\uFB04\u2010-\u2015\u2212\u00A0\u2009\u200A\u202F\u00AD]/g, (ch) => LIGATURES[ch] ?? ch);
  // Some embedded fonts map minus / plus-minus / degree glyphs to control codes (e.g. RSC and Wiley PDFs):
  // \u0001 and \u0004 are minus, \u0002 is a multiply sign, \u000E is degree, \u0019 is '='.
  // \u0003 / \u0005 are minus or ± depending on the font; decide from the preceding character (number => ±, else minus).
  out = out.replace(/[\u0001\u0004]/g, '-').replace(/\u0002/g, '×').replace(/\u000e/g, '°').replace(/\u0019/g, '=');
  out = out.replace(/(\d)\s*\u0003\s*(?=[\d.])/g, '$1 -').replace(/^(\s*)\u0003\s*(?=[\d.])/g, '$1-').replace(/([^\d])\u0003\s*(?=[\d.])/g, '$1±');
  out = out.replace(/(\d)\s*\u0005\s*(?=[\d.])/g, '$1 ±').replace(/^(\s*)\u0005\s*(?=[\d.])/g, '$1-').replace(/([^\d])\u0005\s*(?=[\d.])/g, '$1-');
  out = out.replace(/\r\n?/g, '\n');
  return out;
}

// Normalized text used for verbatim evidence verification: lowercase, strip everything except letters/digits/CJK.
export function normForMatch(s) {
  return cleanText(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

// Evidence verification: quote must appear (normalized) within page text. Falls back to a sliding
// token/substring match (allowing OCR line-break differences) and returns a confidence.
export function verifyEvidence(quote, pageText) {
  const q = normForMatch(quote ?? '');
  const t = normForMatch(pageText ?? '');
  if (!q) return { verified: false, confidence: 0, reason: 'empty quote' };
  if (!t) return { verified: false, confidence: 0, reason: 'no page text' };
  if (t.includes(q)) return { verified: true, confidence: 1, reason: 'exact normalized match' };
  if (q.length >= 24) {
    const half = Math.floor(q.length / 2);
    const head = q.slice(0, half), tail = q.slice(-half);
    if (t.includes(head) || t.includes(tail)) return { verified: true, confidence: 0.5, reason: 'partial match (half quote found)' };
  }
  // longest token overlap ratio for short numeric quotes
  if (q.length <= 12 && q.length >= 3 && t.includes(q.slice(0, Math.max(3, Math.floor(q.length * 0.6))))) {
    return { verified: true, confidence: 0.6, reason: 'prefix match' };
  }
  return { verified: false, confidence: 0, reason: 'not found in page text' };
}

// ---------- loop-tack specimen width (for force-only reports such as "3.2 N") ----------
// Returns mm for a model-reported width. A bare number is interpreted as mm (the prompt asks
// for millimetres); an explicit unit in the string ("1 in", "2.5 cm") is honoured.
function parseWidthMm(v) {
  if (v === null || v === undefined || v === '') return null;
  let s = String(v).replace(',', '.').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (/(?:mm|cm|in(?:ch(?:es)?)?)\s*(?:\/|·|⋅)\s*(?:min|s|sec|h)\b/i.test(s)) return null;
  const m = s.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (/\b(?:in|inch|inches)\b|"/i.test(s) && !/\bmm\b/i.test(s)) n *= 25.4;
  else if (/\bcm\b/i.test(s) && !/\bmm\b/i.test(s)) n *= 10;
  else if (/(?:µm|μm|\bum\b)/i.test(s)) n *= 0.001;
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? n : null;
}

const WIDTH_UNIT_MM = { mm: 1, cm: 10, µm: 0.001, μm: 0.001, um: 0.001, nm: 0.000001, m: 1000, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4 };

// True when the verbatim quote itself states the width value w (in any common unit).
function quoteSupportsWidth(quote, w) {
  const q = cleanText(quote || '').replace(/(\d),(\d)/g, '$1.$2');
  const tol = Math.max(0.05, w * 0.01);
  const widthWord = /\b(?:width|wide|dimension|dimensions)\b|宽度|宽为|宽约|试样尺寸|宽\s*\d/i;
  for (const m of q.matchAll(/(\d+(?:\.\d+)?)\s*(?:-\s*)?(mm|cm|µm|μm|um|nm|m|inches?|inch|in|")(?![a-z/²³])/gi)) {
    const val = Number(m[1]) * WIDTH_UNIT_MM[m[2].toLowerCase()];
    if (!Number.isFinite(val) || Math.abs(val - w) > tol) continue;
    // A length alone ("gauge length 50 mm", "300 mm/min") is not a width statement: require a
    // width/dimension cue close to the measurement.
    const around = q.slice(Math.max(0, (m.index || 0) - 40), (m.index || 0) + m[0].length + 40);
    if (widthWord.test(around)) return true;
  }
  // Dimensions such as "25 × 100 mm" / "25 x 100 mm" where the unit follows the second number.
  for (const m of q.matchAll(/(\d+(?:\.\d+)?)\s*(?:mm|cm|µm|μm|um|inches?|inch|in|")?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(mm|cm|µm|μm|um|inches?|inch|in|")(?![a-z/²³])/gi)) {
    const val = Number(m[1]) * WIDTH_UNIT_MM[m[2].toLowerCase()];
    if (Number.isFinite(val) && Math.abs(val - w) <= tol) return true;
  }
  // Looser fallback for quotes like "width (mm): 25 ± 1" or "25-mm-wide" with spacing oddities.
  if (widthWord.test(q) && /(?:mm|cm|µm|μm|um|inch|英寸)/i.test(q)) {
    for (const m of q.matchAll(/\d+(?:\.\d+)?/g)) {
      const around = q.slice(Math.max(0, (m.index || 0) - 40), (m.index || 0) + m[0].length + 40);
      if (Math.abs(Number(m[0]) - w) <= tol && widthWord.test(around)) return true;
    }
  }
  return false;
}

// Resolve a model-proposed loop-tack specimen width only when the width value is plausible AND
// a verbatim quote found in the document states that width. Returns { widthMm, page, quote, note };
// widthMm is null when absent/rejected (callers then fall back to the standard 25 mm assumption).
export function resolveSpecimenWidth(source, pages = [], preferredPage = null) {
  if (!source || typeof source !== 'object') return { widthMm: null, note: '' };
  const rawWidth = source.specimen_width_mm ?? source.loop_tack_width_mm ?? source.loop_tack_specimen_width_mm ?? source.width_mm;
  const present = rawWidth !== undefined && rawWidth !== null && rawWidth !== '';
  if (!present) return { widthMm: null, note: '' };
  const w = parseWidthMm(rawWidth);
  if (w === null) return { widthMm: null, note: `model-reported loop tack specimen width "${String(rawWidth).slice(0, 30)}" is not a plausible width (1–1000 mm); ignored` };
  const quote = String(source.width_evidence_quote ?? source.specimen_width_evidence_quote ?? source.width_quote ?? '').trim().slice(0, 500);
  if (!quote) return { widthMm: null, note: `model reported loop tack width ${w} mm without verbatim width evidence; ignored, standard 25 mm assumption kept` };
  if (!quoteSupportsWidth(quote, w)) return { widthMm: null, note: `width evidence quote does not state ${w} mm; width ignored, standard 25 mm assumption kept` };
  const wantPage = Number(source.width_page ?? source.specimen_width_page ?? preferredPage);
  const ordered = [];
  for (const p of pages || []) if (p && p.num === wantPage) ordered.push(p);
  for (const p of pages || []) if (p && p.num !== wantPage) ordered.push(p);
  for (const p of ordered) {
    const r = verifyEvidence(quote, p.text || '');
    if (r.verified) return { widthMm: w, page: p.num, quote, note: '' };
  }
  return { widthMm: null, note: `width evidence quote not found in document text; width ${w} mm ignored, standard 25 mm assumption kept` };
}

function widthMeasurementIn(text) {
  return /(?:\d+(?:\.\d+)?\s*(?:-\s*)?(?:mm|cm|in(?:ch(?:es)?)?)(?![a-z/²³])|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:mm|cm|in(?:ch(?:es)?)?)(?![a-z/²³]))/i.test(text);
}

// Doc-level clues so a model reading a table chunk can find a specimen width that is stated in
// Methods on another page. Snippets are continuous verbatim windows; the model still has to copy
// the quote and the deterministic resolver above verifies it against the PDF text.
export function loopTackWidthClues(pages = [], max = 3) {
  const out = [];
  const seen = new Set();
  const add = (page, snippet, score) => {
    const s = snippet.replace(/\s+/g, ' ').trim();
    if (s.length < 12 || !widthMeasurementIn(s)) return;
    const key = normForMatch(s);
    if (seen.has(key) || out.some((o) => { const k = normForMatch(o.snippet); return k.includes(key) || key.includes(k); })) return;
    seen.add(key);
    out.push({ page, snippet: s.length > 300 ? s.slice(0, 300) : s, score });
  };
  for (const p of pages || []) {
    const flat = cleanText(p.text || '').replace(/\s+/g, ' ');
    if (!flat) continue;
    // 1) Closest windows around explicit loop-tack mentions (higher score when width is nearby).
    const re = /(?:loop\s*tack(?:ing)?|环形初粘(?:力)?)/gi;
    let m;
    while ((m = re.exec(flat)) && out.length < max * 4) {
      const before = flat.slice(Math.max(0, m.index - 200), m.index);
      const after = flat.slice(m.index + m[0].length, Math.min(flat.length, m.index + m[0].length + 240));
      const win = `${before}${flat.slice(m.index, m.index + m[0].length)}${after}`.trim();
      if (!widthMeasurementIn(win)) continue;
      // Pick a width-anchored measurement inside the window (not a gauge length or other mm
      // figure that merely happens to sit near a loop-tack mention).
      const candRe = /(?:\d+(?:\.\d+)?\s*(?:-\s*)?(?:mm|cm|in(?:ch(?:es)?)?)(?![a-z/²³])|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:mm|cm|in(?:ch(?:es)?)?)(?![a-z/²³]))/gi;
      let wm = null;
      let cm;
      while ((cm = candRe.exec(win)) !== null) {
        const w = parseWidthMm(cm[0]);
        if (w === null) continue;
        const local = win.slice(Math.max(0, cm.index - 55), Math.min(win.length, cm.index + cm[0].length + 40));
        if (quoteSupportsWidth(local, w)) { wm = cm; break; }
      }
      if (!wm) continue;
      // make the snippet continuous and center-clipped rather than inserting an ellipsis inside
      const center = wm ? (wm.index || 0) + Math.floor(wm[0].length / 2) : Math.floor(win.length / 2);
      const start = Math.max(0, center - 150);
      const snippet = win.slice(start, start + 300);
      const near = /(?:loop\s*tack|环形初粘)[^.]{0,100}$/i.test(before) || /^(?:[^.]{0,100})(?:width|wide|cut|strip|specimen|宽)/i.test(after);
      add(p.num, snippet, near ? 2 : 1);
    }
    // 2) Generic specimen-dimension sentences (may apply to peel too; only a lead for the model).
    const sentences = flat.split(/(?<=[.!?])\s+/);
    for (const s of sentences) {
      if (!widthMeasurementIn(s)) continue;
      if (!/\b(?:width|wide|cut(?:\s+into)?|dimension|specimen|strip|tape|film|sample)\b|宽度|宽为|试样|胶带/i.test(s)) continue;
      if (/\b(?:peel(?:ing)?|probe|tensile|shear|holding)\b/i.test(s) && !/\b(?:loop)\b|环形/i.test(s)) continue;
      add(p.num, s.trim(), 0);
    }
  }
  out.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of out) {
    if (picked.length >= max) break;
    if (picked.some((o) => o.page === c.page && (normForMatch(o.snippet).includes(normForMatch(c.snippet).slice(0, 30)) || normForMatch(c.snippet).includes(normForMatch(o.snippet).slice(0, 30))))) continue;
    picked.push(c);
  }
  return picked;
}

export function roundSig(value, digits = 6) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n === 0) return 0;
  return Number(n.toPrecision(digits));
}

export function normLabel(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

export function escapeXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // strip control chars invalid in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
}

export async function mapLimit(items, limit, fn) {
  const list = Array.from(items ?? []);
  const results = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length || 1)) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= list.length) return;
      try { results[idx] = await fn(list[idx], idx); } catch (err) { results[idx] = { __error: err }; }
    }
  });
  await Promise.all(workers);
  return results;
}

export function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v).replace(/,/g, '').match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

export function safeFileName(name) {
  return String(name ?? 'untitled').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120) || 'untitled';
}

// A truncated model reply (finish reason length / max-tokens) usually still contains
// many complete objects. Salvage the longest valid prefix of the results array.
export function salvageJsonText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const clean = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { JSON.parse(clean); return clean; } catch { /* truncated */ }
  const m = clean.match(/"(observations|samples|items|figures)"\s*:\s*\[/);
  if (!m) return null;
  const start = m.index + m[0].length;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let lastObjEnd = -1;
  for (let i = start; i < clean.length; i++) {
    const ch = clean[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') { depth++; continue; }
    if (ch === '}' || ch === ']') {
      depth--;
      if (ch === '}' && depth === 0) lastObjEnd = i; // closed one array element
      if (ch === ']' && depth < 0) break;
      continue;
    }
  }
  if (lastObjEnd < 0) return null;
  const candidate = clean.slice(0, start) + clean.slice(start, lastObjEnd + 1) + ']}';
  try { JSON.parse(candidate); return candidate; } catch { return null; }
}
