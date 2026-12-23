// Shared utilities: CSV, JSON repair, text normalization, atomic writes, concurrency.
export const BUILD_MARK = 'fig-2-marker';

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
