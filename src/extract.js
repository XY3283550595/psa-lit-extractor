// Core extraction pipeline: discover PDFs -> Pass A (samples/formulation) -> Pass B (observations)
// -> normalize/verify/dedupe -> assign ids -> write independent batch files.
import fs from 'node:fs';
import path from 'node:path';
import { readPdfPages, guessDoi, guessYear } from './pdf.js';
import { readZoteroItems, listPdfs } from './zotero.js';
import { activeProperty, parseRollingBallGrade, standardizeValue, PROPERTY_MAP, propertyFamily, normalizeUnitString, inferDimension } from './ontology.js';
import {
  cleanText, parseJsonLoose, verifyEvidence, roundSig, normLabel, batchId, fmtDate, reserveExtractionDir,
  makeLogger, mapLimit, safeFileName, resolveSpecimenWidth, loopTackWidthClues,
  PLUGIN_VERSION, BUILD_MARK,
} from './util.js';
import { writeBatchFiles, writeJsonAtomic, BATCH_FILES } from './export.js';
import { sampleSystemFor, sampleUserForEnabled, obsSystemFor, obsUserForEnabled, RECONCILE_SYSTEM, reconcileUser } from './prompts.js';
import { extractFigureObservations } from './figures.js';
import { docCacheKey, readCachedDoc, writeCachedDoc } from './cache.js';
import { normalizeEnabledMetrics, metricEnabled } from './metrics.js';
import {
  normalizeEnabledFormulationAspects, applyFormulationScope,
} from './formulation_scope.js';
import {
  isProbeProperty, normalizeProbeCondition, verifyProbeConditionEvidence, probeConditionKey, probeConditionRow,
} from './probe.js';
import {
  normalizeTestCondition, verifyTestConditionEvidence, testConditionKey, testConditionRow,
} from './conditions.js';
import { normalizeComponents, mergeComponents, resolveSampleLabel, applyFormulationNormalization } from './formulation.js';
import {
  normalizeProcessSteps, normalizeFormulationContext, mergeProcessSteps, mergeFormulationContext,
  verifyContextEvidence, PROCESS_NUMERIC_FIELDS,
} from './context.js';

// ---------- helpers ----------
function asStr(v, max = 3000) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'string' ? v : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  s = s.trim();
  return s.length > max ? s.slice(0, max) : s;
}

function asBool(v) {
  if (v === true) return true;
  if (v === false) return false;
  if (v === null || v === undefined) return false;
  const s = String(v).trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1' || s === '是' || s === 'y';
}

function parseNum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/,/g, '').trim();
  if (!s || /^n\/?a$|^null$|^-$|^—$/.test(s.toLowerCase())) return null;
  const m = s.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function parseAngle(v) {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v).trim();
  if (/未明确|assumed|unknown|n\/a|na/i.test(s)) return '';
  if (/180/.test(s)) return '180';
  if (/90/.test(s)) return '90';
  const n = parseNum(s);
  if (n === 180 || n === 90) return String(n);
  return '';
}

function parseTemp(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (/^(rt|room temp|room temperature|ambient|室温|常温)$/i.test(s)) return 25;
  const n = parseNum(s);
  return n === null ? null : n;
}

function splitText(text, maxChars) {
  const pieces = [];
  let rest = String(text ?? '');
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n\n', maxChars);
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf('\n', maxChars);
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf('. ', maxChars);
    if (cut < maxChars * 0.4) cut = maxChars;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.trim()) pieces.push(rest.trim());
  return pieces;
}

// Back matter (reference lists, bibliographies, acknowledgements) never carries formulation or
// property data, so drop it before chunking. Page objects keep their original numbers (text may
// become empty) so figure detection and evidence verification still see the complete document.
const BACK_MATTER_HEADING = /^[ \t]*(?:\d{1,2}\.?[ \t]*)?(?:References|REFERENCES|Bibliography|BIBLIOGRAPHY|Literature\s+cited|Acknowledg(?:e)?ments?|ACKNOWLEDG(?:E)?MENTS?|参考文献|致谢)[ \t]*:?[ \t]*$/m;

export function stripBackMatter(pages) {
  const out = [];
  let stopped = false;
  for (const p of pages || []) {
    const text = String(p.text || '');
    if (stopped) { out.push({ ...p, text: '' }); continue; }
    BACK_MATTER_HEADING.lastIndex = 0;
    const m = BACK_MATTER_HEADING.exec(text);
    if (m) {
      out.push({ ...p, text: text.slice(0, m.index).trimEnd() });
      stopped = true;
    } else {
      out.push({ ...p, text });
    }
  }
  return out;
}

export function chunkPages(pages, maxChars) {
  const chunks = [];
  let cur = { pageNums: [], texts: [], len: 0 };
  const flush = () => {
    if (!cur.texts.length) return;
    chunks.push({ text: cur.texts.join('\n'), pageNums: [...new Set(cur.pageNums)] });
    cur = { pageNums: [], texts: [], len: 0 };
  };
  for (const page of pages) {
    const text = cleanText(page.text || '').trim();
    if (!text) continue;
    const marker = `[[PAGE ${page.num}]]\n`;
    if (cur.len + marker.length + text.length > maxChars && cur.texts.length) flush();
    if (marker.length + text.length > maxChars) {
      for (const piece of splitText(text, Math.max(1000, maxChars - marker.length - 40))) {
        if (cur.len + marker.length + piece.length > maxChars && cur.texts.length) flush();
        cur.pageNums.push(page.num);
        cur.texts.push(marker + piece);
        cur.len += marker.length + piece.length + 1;
      }
    } else {
      cur.pageNums.push(page.num);
      cur.texts.push(marker + text);
      cur.len += marker.length + text.length + 1;
    }
  }
  flush();
  return chunks;
}

// ---------- document-level hints (units, substrates, conditions) ----------
function hintSnippets(flat, re, max = 2, radius = 80, need = null) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(flat)) && out.length < max) {
    const start = Math.max(0, m.index - radius);
    const end = Math.min(flat.length, m.index + m[0].length + radius);
    const snip = flat.slice(start, end).replace(/\s+/g, ' ').trim();
    if (need && !need.test(snip)) continue;
    if (snip.length > 4 && !out.includes(snip)) out.push(snip.length > 220 ? `${snip.slice(0, 220)}…` : snip);
  }
  return out;
}

// Build a compact "document-level clues" block from the full text. Tables often omit units
// (N/25 mm) and substrates (PE sheet / stainless steel plate) that only appear in Methods or
// running text far away from the table, so every observation chunk gets these clues.
export function buildDocHints(pages) {
  const flat = pages.map((p) => p.text || '').join('\n').replace(/\s+/g, ' ');
  const lines = [];
  const hasN25 = /N\s*[.\/·]\s*25\s*mm|N\s*\/\s*25\s*mm/i.test(flat);
  const n25 = hintSnippets(flat, /N\s*[.\/·]\s*25\s*mm(?:\s*-\s*1)?/gi, 3, 60);
  const nm = hintSnippets(flat, /N\s*\/\s*mm(?:\.?\s*-\s*1)?|N\s*m\s*[-−]\s*1/gi, 2, 50);
  if (n25.length) lines.push(`- 剥离强度单位：原文出现 N/25 mm 写法（…${n25[0]}…）。表头未标单位的剥离强度按 N/25 mm 记录（unit_original="N/25 mm"，换算 N/mm 为 ×0.04），不得写成 "N"。`);
  if (nm.length) lines.push(`- 剥离强度单位：原文出现 N/mm 或 N/m 写法（…${nm[0]}…）；标准单位统一为 N/mm（N/m ÷1000）。`);
  const gf25 = hintSnippets(flat, /gf\s*[\/·]\s*25\s*mm/gi, 3, 60);
  if (gf25.length) lines.push(`- 剥离强度单位：原文出现 gf/25 mm 写法（…${gf25[0]}…）。凡剥离强度以克力报告且上下文/表头为每 25 mm 宽度时，unit_original 必须写 "gf/25 mm"（换算 N/mm 为 ×0.000392266），不要只写 "gf"。`);
  const subj = [];
  for (const snip of hintSnippets(flat, /(?:adhered to|bonded to|coated on|test panel|test substrate|peel(?:ed)? from|substrate(?:s)? (?:was|were|used))[^.]{0,120}/gi, 6, 0)) {
    if (/stainless|steel|\bPE\b|polyethylene|glass|PET|polyester|PMMA|alumin(?:i)?um|polypropylene|\bPP\b/i.test(snip) && !subj.includes(snip)) subj.push(snip);
  }
  for (const snip of hintSnippets(flat, /(?:stainless[- ]steel|steel|\bPE\b|polyethylene|glass|PET|PMMA|alumin(?:i)?um)[^.]{0,40}(?:plate|plates|sheet|sheets|panel|panels|substrate|slide|slides|surface)/gi, 6, 0)) {
    if (!subj.some((x) => x.includes(snip) || snip.includes(x))) subj.push(snip);
  }
  if (subj.length) lines.push(`- 基材线索：${subj.slice(0, 4).map((x) => `“${x}”`).join('；')}。请按样品/表格/图注对应填 substrate，不要跨样品混用。`);
  const hold = hintSnippets(flat, /(?:holding\s+(?:power|time|strength)|adhesive-holding\s+time)[^.]{0,80}?\d+(?:\.\d+)?\s*(?:min|mins|minutes|h|hr|hours?)\b/gi, 3, 30);
  if (hold.length) lines.push(`- 持粘失效时间线索（统一记录为 holding_time，标准单位 min；h ×60）：${hold.map((x) => `“${x}”`).join('；')}。`);
  const disp = hintSnippets(flat, /(?:displacement|creep\s+displacement|sag(?:ging)?\s+distance|slip\s+distance)[^.]{0,100}?\d+(?:\.\d+)?\s*(?:mm|µm|μm|um|cm|in)\b/gi, 3, 30);
  if (disp.length) lines.push(`- 持粘位移线索（记录为 holding_displacement，标准单位 mm；规定时间写入 condition）：${disp.map((x) => `“${x}”`).join('；')}。`);
  const angle = hintSnippets(flat, /(?:180|90)\s*[°◦]\s*(?:peel|peeling)|peel[^.]{0,40}(?:180|90)\s*[°◦]/gi, 2, 30);
  if (angle.length) lines.push(`- 剥离角度线索：${angle.map((x) => `“${x}”`).join('；')}。`);
  const loopWidths = loopTackWidthClues(pages, 3);
  if (loopWidths.length) {
    lines.push(`- 环形初粘试样宽度线索（原文可能只是在正文/Methods 说明试样宽度，而数据以力 N 报告；仅当线索确实指环形初粘试样时使用）：${loopWidths.map((x) => `[p.${x.page}] “${x.snippet}”`).join('；')}。若用于环形初粘，specimen_width_mm 填换算后的毫米数（如 25、2.5 cm→25、1 in→25.4），width_evidence_quote 逐字复制上述/本片段中说明宽度的连续原文，width_page 填其页码；标准值 = 原文力换算为 N 后 × 25 ÷ specimen_width_mm。若宽度线索不适用或未明确给宽度，specimen_width_mm 留空。`);
  }
  let text = lines.join('\n');
  if (text.length > 3600) text = text.slice(0, 3590) + '…';
  return { text, hasN25, loopWidths };
}

// Split one chunk in two at a page boundary (falls back to a line boundary) so a
// truncated / unparseable answer can be retried on smaller inputs.
export function splitChunkInTwo(chunk) {
  const parts = String(chunk.text || '').split(/(?=\[\[PAGE \d+\]\]\n)/).filter((x) => x.trim());
  let leftText;
  let rightText;
  if (parts.length >= 2) {
    const total = parts.reduce((n, x) => n + x.length, 0);
    let acc = 0;
    let cut = 1;
    for (let k = 0; k < parts.length - 1; k++) {
      acc += parts[k].length;
      cut = k + 1;
      if (acc >= total / 2) break;
    }
    leftText = parts.slice(0, cut).join('');
    rightText = parts.slice(cut).join('');
  } else {
    // Single-page / single-table chunk: split on line boundaries but keep the table header
    // in front of the second half so column alignment does not drift after truncation.
    const t = chunk.text;
    const lines = t.split('\n');
    const numCount = (l) => (String(l).match(/(?<![\w.])[-+]?\d+(?:[.,]\d+)?(?![\w])/g) || []).length;
    let accLen = 0;
    let cutLine = lines.length;
    for (let i = 0; i < lines.length; i++) {
      accLen += lines[i].length + 1;
      if (accLen >= t.length / 2) { cutLine = i + 1; break; }
    }
    cutLine = Math.max(1, Math.min(lines.length - 1, cutLine));
    let header = [];
    const cutInsideData = cutLine > 0 && cutLine < lines.length
      && numCount(lines[cutLine - 1]) + numCount(lines[cutLine]) >= 2;
    if (cutInsideData) {
      // Data rows carry >=3 numbers; walk back to the first data row, then take everything above it
      // up to a blank line / page marker / prose sentence as the full table header (caption, columns).
      const isRow = (l) => {
        const t = String(l).trim();
        if (t.length > 300) return false;
        const rest = t.replace(/^\S+\s*/, ''); // strip the sample label token
        return numCount(t) >= 3 && !/[a-z]/i.test(rest); // data rows are numeric after the label
      };
      let s = cutLine - 1;
      while (s > 0 && isRow(lines[s - 1])) s--;
      let h = s - 1;
      while (h >= 0) {
        const l = lines[h].trim();
        if (!l || /^\[\[PAGE/.test(l) || l.length > 240) break;
        if (/[.;]$/.test(l) && (l.match(/[A-Za-z]{3,}/g) || []).length >= 5) break;
        h--;
      }
      header = lines.slice(h + 1, s);
      if (header.join('\n').length > 1400) header = header.slice(-20);
    }
    leftText = lines.slice(0, cutLine).join('\n');
    rightText = (header.length ? `${header.join('\n')}\n[续表，表头同上]\n` : '') + lines.slice(cutLine).join('\n');
  }
  const pagesOf = (txt) => [...txt.matchAll(/\[\[PAGE (\d+)\]\]/g)].map((m) => Number(m[1]));
  const mk = (txt) => {
    const pgs = pagesOf(txt);
    return { text: txt.trim(), pageNums: pgs.length ? [...new Set(pgs)] : chunk.pageNums.slice() };
  };
  return [mk(leftText), mk(rightText)].filter((c) => c.text);
}

const RETRYABLE_CHUNK = /max-tokens|max_tokens|length|invalid JSON|empty text|无法解析|truncat/i;

// Ask the model for one chunk; on a retryable failure (output truncated by max tokens,
// or JSON that does not parse) split the chunk in half and recurse.
export async function askWithSplit({ chunk, ask, label, log, depth = 0, maxDepth = 6 }) {
  try {
    return await ask(chunk, label);
  } catch (err) {
    const msg = err?.message || String(err);
    if (depth >= maxDepth || !RETRYABLE_CHUNK.test(msg)) throw err;
    const parts = splitChunkInTwo(chunk);
    if (parts.length < 2) throw err;
    log(`${label}: ${msg.slice(0, 160)}；拆成 ${parts.length} 个更小的块重试`, 'warn');
    const out = [];
    for (const part of parts) {
      const sub = await askWithSplit({ chunk: part, ask, label: `${label}.${out.length + 1}`, log, depth: depth + 1, maxDepth });
      if (Array.isArray(sub)) out.push(...sub);
    }
    return out;
  }
}

function truncatePages(pages, maxChars) {
  const out = [];
  let used = 0;
  for (const page of pages) {
    if (used >= maxChars) break;
    const remain = maxChars - used;
    let text = cleanText(page.text || '').trim();
    if (text.length > remain) text = text.slice(0, remain);
    out.push({ num: page.num, text });
    used += text.length;
  }
  return out;
}

function guessSourceType(doc) {
  const title = `${doc.title || ''} ${doc.file || ''}`;
  if (/supporting information|\bSI\b/i.test(title)) return 'journal_si';
  if (/\bPatent\b|专利|US\d{6,}|CN\d{6,}|WO\d{4}/i.test(title)) return 'patent';
  if (/thesis|dissertation|学位论文/i.test(title)) return 'thesis';
  if (/\b10\.\d{4,9}\//.test(doc.doi || '')) return 'journal';
  return 'unknown';
}

async function askJson(llm, { system, user, label, expectKey, log }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await llm.complete({
        system,
        user: attempt === 0 ? user : `${user}\n\n注意：上一次输出不是合法 JSON。请直接输出一个合法 JSON 对象（键为 "${expectKey}"），不要任何其他文字或代码块。`,
        json: true,
        label,
      });
      // A salvaged partial reply is better than nothing, but it silently drops the tail of a
      // long table. Treat truncation as retryable so the caller splits the chunk and re-asks
      // for smaller slices; only if splitting bottoms out does the chunk fail.
      if (res.truncated) throw new Error(`${label}: output truncated by max-tokens`);
    } catch (err) {
      // A token-truncated answer won't get better by asking the same prompt again: let the
      // caller shrink the chunk instead of doubling the request count.
      if (/max-tokens|max_tokens/i.test(err?.message || '')) throw err;
      throw err;
    }
    const parsed = parseJsonLoose(res.text);
    if (parsed && typeof parsed === 'object') {
      const obj = Array.isArray(parsed) ? { [expectKey]: parsed } : parsed;
      if (Array.isArray(obj[expectKey])) return { obj, result: res };
      log(`${label}: JSON 缺少 "${expectKey}" 数组，重试`, 'warn');
    } else {
      log(`${label}: 无法解析 JSON，重试`, 'warn');
    }
  }
  throw new Error(`${label}: model returned invalid JSON twice`);
}

// ---------- library discovery ----------
export async function listLibrary(cfg) {
  const out = { zotero: null, pdfDir: null };
  try {
    const items = await readZoteroItems(cfg.zoteroDataDir, { withPdfsOnly: false });
    const withPdfs = items.filter((it) => it.pdfs.length > 0);
    out.zotero = {
      dataDir: cfg.zoteroDataDir,
      ok: true,
      items: items.length,
      itemsWithPdf: withPdfs.length,
      pdfCount: items.reduce((n, it) => n + it.pdfs.length, 0),
      recent: withPdfs.slice(-30).map((it) => ({ title: it.title, doi: it.doi, year: it.year, pdfs: it.pdfs })),
    };
  } catch (err) {
    out.zotero = { dataDir: cfg.zoteroDataDir, ok: false, error: String(err?.message || err) };
  }
  try {
    const pdfs = listPdfs(cfg.pdfDir);
    out.pdfDir = { dir: cfg.pdfDir, ok: true, count: pdfs.length, files: pdfs.slice(0, 200) };
  } catch (err) {
    out.pdfDir = { dir: cfg.pdfDir, ok: false, error: String(err?.message || err) };
  }
  return out;
}

export async function discoverDocs(cfg, opts = {}) {
  const { paths = [], dirs = [], source = 'auto', doi = '', limit = 0, tag = '' } = opts;
  const docs = [];
  const seen = new Set();
  const add = (file, meta) => {
    if (!file) return;
    const abs = path.resolve(file);
    if (seen.has(abs.toLowerCase())) return;
    seen.add(abs.toLowerCase());
    docs.push({ file: abs, ...meta });
  };
  const localMeta = (file) => ({ source: 'local_pdf', title: path.basename(file, path.extname(file)), doi: '', year: null, zoteroKey: '', itemType: 'pdf' });
  // Accept a PDF file, or a directory (scanned recursively, up to 6 levels) as a local input.
  const addLocalPath = (p) => {
    const abs = path.resolve(String(p).replace(/^["']|["']$/g, '').trim());
    let st;
    try { st = fs.statSync(abs); } catch { return false; }
    if (st.isDirectory()) {
      for (const pdf of listPdfs(abs, { recursive: true, maxDepth: 6 })) add(pdf, localMeta(pdf));
      return true;
    }
    if (st.isFile() && /\.pdf$/i.test(abs)) {
      add(abs, localMeta(abs));
      return true;
    }
    return false;
  };
  const explicitLocal = (Array.isArray(paths) && paths.length) || (Array.isArray(dirs) && dirs.length);
  if (explicitLocal) {
    // Explicit local inputs (files or folders) override Zotero / pdfDir discovery.
    let missing = 0;
    for (const p of paths) if (!addLocalPath(p)) missing++;
    for (const d of dirs) if (!addLocalPath(d)) missing++;
    if (!docs.length && missing) {
      throw new Error('指定的本地路径中没有找到 PDF 文件（请检查路径是否存在、是否为 PDF 或包含 PDF 的文件夹）');
    }
  } else {
    if (source === 'zotero' || source === 'auto') {
      try {
        const items = await readZoteroItems(cfg.zoteroDataDir, { withPdfsOnly: true });
        for (const it of items) {
          for (const pdf of it.pdfs) {
            add(pdf, {
              source: it.publication || 'Zotero',
              title: it.title || path.basename(pdf, path.extname(pdf)),
              doi: it.doi || '',
              year: it.year ?? null,
              zoteroKey: it.key || '',
              itemType: it.itemType || '',
            });
          }
        }
      } catch (err) {
        if (source === 'zotero') throw err;
      }
    }
    if (source === 'pdf_dir' || source === 'auto' || (source === 'zotero' && !docs.length)) {
      for (const pdf of listPdfs(cfg.pdfDir)) {
        add(pdf, { source: 'local_pdf', title: path.basename(pdf, path.extname(pdf)), doi: '', year: null, zoteroKey: '', itemType: 'pdf' });
      }
    }
  }
  let out = docs;
  if (tag) {
    const t = String(tag).toLowerCase();
    out = out.filter((d) => `${d.title} ${d.file} ${d.doi}`.toLowerCase().includes(t));
  }
  if (doi) {
    const d = String(doi).toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
    out = out.filter((x) => (x.doi || '').toLowerCase() === d || (x.title || '').toLowerCase().includes(d));
  }
  const lim = Number(limit || 0);
  if (lim > 0) out = out.slice(0, lim);
  return out;
}

// ---------- normalization ----------
function validPage(v, doc) {
  const p = Number(v);
  if (!Number.isFinite(p)) return null;
  const n = Math.trunc(p);
  if (n < 1 || n > (doc.numPages || 1e9)) return null;
  return n;
}

function normSample(raw, chunk, doc, enabled = null) {
  if (!raw || typeof raw !== 'object') return null;
  const label = asStr(raw.sample_label ?? raw.label ?? raw.name, 80).trim();
  if (!label) return null;
  const page = validPage(raw.page, doc) ?? chunk.pageNums[0] ?? 1;
  const evidence = asStr(raw.evidence, 200);
  const sample = {
    sample_label: label,
    system: asStr(raw.system, 80),
    subsystem: '',
    formulation: asStr(raw.formulation, 3000),
    components: normalizeComponents(raw.components),
    process_steps: normalizeProcessSteps(raw.process_steps),
    formulation_context: normalizeFormulationContext(raw.formulation_context),
    aliases: [],
    formulation_raw: asStr(raw.formulation_raw, 4000),
    process: asStr(raw.process, 1500),
    process_raw: asStr(raw.process_raw, 2000),
    conditions_raw: asStr(raw.conditions_raw, 1000),
    substrates: Array.isArray(raw.substrates) ? raw.substrates.map((s) => asStr(s, 60)).filter(Boolean).join('; ') : asStr(raw.substrates, 300),
    evidence,
    page,
    is_estimated: asBool(raw.is_estimated),
    data_level: /table|表/i.test(evidence) ? 'table' : 'text',
    si_status: /supporting|\bSI\b|补充信息|支撑信息/i.test(evidence) ? 'referenced_si' : 'unknown',
    notes: asStr(raw.notes, 500),
  };
  return applyFormulationScope(sample, enabled);
}

export function normObservation(raw, chunk, doc, enabled = null) {
  if (!raw || typeof raw !== 'object') return null;
  const propRaw = asStr(raw.property ?? raw.property_name, 80);
  if (!propRaw) return null;
  const label = asStr(raw.sample_label ?? raw.sample, 80).trim();
  // Only the active core-performance ontology is emitted by new extractions; legacy/out-of-scope
  // properties returned by the model are dropped. Common legacy names for in-scope metrics are
  // coerced to their active property and standardized to the unified unit.
  const prop = activeProperty(propRaw);
  if (!prop) return null;
  const rawValue = raw.value_original ?? raw.value;
  let valOrig;
  if (prop === 'rolling_ball_number' && typeof rawValue === 'string' && rawValue.trim() !== '' && !Number.isFinite(Number(rawValue.trim()))) {
    // A labelled grade ("No. 8", "8号") is ordinal, not a length prefix. Parse it as a whole
    // string so malformed values such as "12.7 mm" cannot be salvaged as the number 12.7.
    valOrig = parseRollingBallGrade(rawValue);
  } else {
    valOrig = parseNum(rawValue);
    // Numeric-looking strings without a unit label still take this path; textual grade labels
    // that parseNum cannot read are handled here as a fallback.
    if (valOrig === null && prop === 'rolling_ball_number') valOrig = parseRollingBallGrade(rawValue);
  }
  if (valOrig === null) return null;
  // User-selected extraction scope: disabled metrics are dropped even if the model ignored the
  // restricted prompt. Direct callers that omit `enabled` keep the historical full-scope default.
  if (!metricEnabled(prop, enabled)) return null;
  const inOntology = PROPERTY_MAP.has(prop);
  const unitOrig = asStr(raw.unit_original ?? raw.unit, 50).replace(/\s+/g, ' ');
  const modelStd = parseNum(raw.value_standard);
  const modelStdUnit = asStr(raw.unit_standard, 50);
  let widthInfo = { widthMm: null, note: '' };
  let std;
  if (inOntology) {
    const opts = {};
    // Bare-force loop tack: use the specimen width only when a verbatim quote in the document
    // supports it; otherwise standardizeValue keeps the 25 mm standard-width assumption.
    if (prop === 'loop_tack' && inferDimension(unitOrig) === 'force') {
      widthInfo = resolveSpecimenWidth(raw, doc.pages || [], raw.page ?? null);
      if (widthInfo.widthMm) opts.widthMm = widthInfo.widthMm;
    }
    std = standardizeValue(prop, valOrig, unitOrig, modelStd, modelStdUnit, opts);
  } else {
    std = {
      value: modelStd ?? valOrig,
      unit: modelStdUnit || unitOrig,
      converted: false,
      note: `property "${propRaw}" not in ontology; kept raw value`,
    };
  }
  const notes = [];
  if (asStr(raw.notes, 500)) notes.push(asStr(raw.notes, 500));
  if (prop !== propRaw && !prop.startsWith('other:')) notes.push(`property normalized: ${propRaw} -> ${prop}`);
  if (std.note) notes.push(std.note);
  if (widthInfo.widthMm) {
    notes.push(`环形初粘试样宽度 ${widthInfo.widthMm} mm 有原文逐字依据（p.${widthInfo.page}）：“${widthInfo.quote}”；按 力×25/宽度 换算为 N/25mm`);
  } else if (widthInfo.note) {
    notes.push(widthInfo.note);
  }

  let page = validPage(raw.page, doc);
  if (page === null) page = chunk.pageNums[0] ?? 1;

  let angle = parseAngle(raw.peel_angle);
  let angleBasis = asStr(raw.angle_basis, 30).toLowerCase();
  const fam = propertyFamily(prop);
  if (fam === 'peel') {
    if (!angle) {
      if (/^peel_90/.test(prop)) { angle = '90'; angleBasis = 'reported'; }
      else if (/^peel_180/.test(prop)) { angle = '180'; angleBasis = 'reported'; }
      else angleBasis = 'assumed';
    } else if (!angleBasis) {
      angleBasis = 'reported';
    }
  } else {
    angle = '';
    angleBasis = '';
  }

  const ev = asStr(raw.evidence, 200);
  const quote = asStr(raw.evidence_quote ?? raw.quote, 400);
  let level = asStr(raw.data_level, 20).toLowerCase();
  if (!/^(table|text)$/.test(level)) level = /table|表/i.test(ev) ? 'table' : 'text';

  let condition = asStr(raw.condition, 300);
  if (widthInfo.widthMm && !/\b(?:width|wide)\b|宽/i.test(condition)) {
    condition = [condition, `loop tack specimen width ${widthInfo.widthMm} mm`].filter(Boolean).join('; ').slice(0, 300);
  }
  const tempC = parseTemp(raw.test_temperature_C ?? raw.test_temperature);
  const probeCondition = isProbeProperty(prop) && raw.probe_condition && typeof raw.probe_condition === 'object' && !Array.isArray(raw.probe_condition)
    ? normalizeProbeCondition(raw.probe_condition, { fallbackTemperatureC: tempC, fallbackPage: page })
    : null;
  const testCondition = !isProbeProperty(prop) && raw.test_condition && typeof raw.test_condition === 'object' && !Array.isArray(raw.test_condition)
    ? normalizeTestCondition(raw.test_condition, { property: prop, angle, fallbackTemperatureC: tempC, fallbackPage: page })
    : null;

  return {
    sample_label: label,
    property: prop,
    property_raw: propRaw,
    value_original: valOrig,
    unit_original: unitOrig,
    value_standard: std.value === null || std.value === undefined ? null : roundSig(std.value, 6),
    unit_standard: std.unit || '',
    peel_angle: angle,
    angle_basis: angleBasis,
    substrate: asStr(raw.substrate, 120),
    test_method: asStr(raw.test_method, 200),
    test_temperature_C: tempC,
    condition,
    data_level: level,
    evidence: ev,
    evidence_quote: quote,
    page,
    notes: notes.filter(Boolean).join('; '),
    is_estimated: asBool(raw.is_estimated),
    ...(probeCondition ? { probe_condition: probeCondition } : {}),
    ...(testCondition ? { test_condition: testCondition } : {}),
    _chunkPages: chunk.pageNums.slice(),
    _unitConverted: std.converted,
    _conversionNote: std.note || '',
  };
}

// ---------- evidence verification ----------
function verifyObsEvidence(obs, doc) {
  if (!obs.evidence_quote) return { verified: false, page: obs.page, confidence: 0 };
  const pageByNum = new Map(doc.pages.map((p) => [p.num, p.text || '']));
  const candidates = [];
  if (pageByNum.has(obs.page)) candidates.push(obs.page);
  for (const p of obs._chunkPages || []) if (!candidates.includes(p)) candidates.push(p);
  for (const p of [obs.page - 1, obs.page + 1]) if (p >= 1 && p <= doc.numPages && !candidates.includes(p)) candidates.push(p);
  for (const p of candidates) {
    const r = verifyEvidence(obs.evidence_quote, pageByNum.get(p) || '');
    if (r.verified) {
      if (p !== obs.page) obs.notes = [obs.notes, `evidence found on page ${p} (model said ${obs.page})`].filter(Boolean).join('; ');
      return { verified: true, page: p, confidence: r.confidence };
    }
  }
  return { verified: false, page: obs.page, confidence: 0 };
}

// ---------- sample-label reconciliation ----------
function labelContextSnippet(label, pages) {
  const needle = String(label || '').replace(/\s+/g, ' ').trim();
  if (!needle) return '';
  for (const p of pages || []) {
    const text = String(p.text || '').replace(/\s+/g, ' ');
    const at = text.indexOf(needle);
    if (at < 0) continue;
    return text.slice(Math.max(0, at - 90), Math.min(text.length, at + needle.length + 150)).trim();
  }
  return '';
}

function addSampleAlias(sample, rawLabel) {
  const label = asStr(rawLabel, 80).trim();
  if (!sample || !label) return;
  if (normLabel(label) === normLabel(sample.sample_label)) return;
  if (!Array.isArray(sample.aliases)) sample.aliases = [];
  if (!sample.aliases.some((a) => normLabel(a) === normLabel(label))) sample.aliases.push(label);
}

// Only leftover labels reach this semantic reconciliation pass. The model may map a descriptive
// label to an existing sample, or return null (which keeps the visible auto-created fallback).
export async function reconcileLabels({ doc, llm, samples, unmatched, log = () => {}, cfg = {} }) {
  const mapped = new Map();
  if (!unmatched.length || !samples.length || cfg.reconcileLinks === false) return mapped;
  const batchSize = 24;
  for (let start = 0; start < unmatched.length; start += batchSize) {
    const group = unmatched.slice(start, start + batchSize);
    try {
      const { obj } = await askJson(llm, {
        system: RECONCILE_SYSTEM,
        user: reconcileUser(doc, samples, group),
        label: `[${doc.key}] 标签对齐 ${start + 1}-${start + group.length}`,
        expectKey: 'links',
        log,
      });
      const byKey = new Map(group.map((u) => [normLabel(u.label), u]));
      for (const link of Array.isArray(obj.links) ? obj.links : []) {
        if (!link || typeof link !== 'object') continue;
        const key = normLabel(link.observation_label ?? link.label ?? '');
        if (!byKey.has(key)) continue;
        if (/low|低/i.test(String(link.confidence || ''))) continue;
        const idx = Number(link.sample_index);
        if (!Number.isInteger(idx) || idx < 1 || idx > samples.length) continue;
        mapped.set(key, samples[idx - 1]);
      }
    } catch (err) {
      log(`[${doc.key}] 标签对齐模型调用失败（保留自动补建）: ${err?.message || err}`, 'warn');
    }
  }
  if (mapped.size) log(`[${doc.key}] 标签对齐：${unmatched.length} 个未匹配标签中，模型确认 ${mapped.size} 个对应已有样品`);
  return mapped;
}

// ---------- per-document extraction ----------
export async function extractDocument(docInfo, cfg, llm, log, docIndex = 0) {
  const started = Date.now();
  const enabledMetrics = normalizeEnabledMetrics(cfg.enabledMetrics);
  const enabledSet = new Set(enabledMetrics);
  const enabledFormulationAspects = normalizeEnabledFormulationAspects(cfg.enabledFormulationAspects);
  const doc = {
    key: '',
    title: docInfo.title || path.basename(docInfo.file, path.extname(docInfo.file)),
    doi: docInfo.doi || '',
    pluginVersion: PLUGIN_VERSION,
    year: docInfo.year ?? null,
    source: docInfo.source || 'local_pdf',
    file: docInfo.file,
    zoteroKey: docInfo.zoteroKey || '',
    status: 'pending',
    errors: [],
    chunkCounts: { sample: 0, observations: 0, figures: 0 },
    figureReport: null,
    pages: [],
    samples: [],
    observations: [],
  };
  const slugBase = (doc.doi || path.basename(doc.file, path.extname(doc.file))).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48) || 'doc';
  doc.key = `${String(docIndex + 1).padStart(2, '0')}-${slugBase}`;

  let parsed;
  try {
    parsed = await readPdfPages(doc.file);
  } catch (err) {
    doc.status = 'failed';
    doc.error = `PDF 读取失败: ${err?.message || err}`;
    doc.durationMs = Date.now() - started;
    return doc;
  }
  const rawPages = parsed.pages;
  const totalChars = rawPages.reduce((n, p) => n + (p.text?.length || 0), 0);
  doc.numPages = parsed.numPages;
  doc.textChars = totalChars;
  const headText = rawPages.slice(0, 2).map((p) => p.text || '').join('\n');
  if (!doc.doi) doc.doi = guessDoi(headText) || '';
  if (!doc.year) doc.year = guessYear(headText) || null;
  if (!doc.title || doc.title === path.basename(doc.file, path.extname(doc.file))) {
    if (parsed.metadata?.title && parsed.metadata.title.trim().length > 4) doc.title = parsed.metadata.title.trim();
  }
  doc.source_type = guessSourceType(doc);
  if (totalChars < 400) {
    doc.status = 'skipped';
    doc.error = '无文字层（可能是图片型扫描件；v1 不支持 OCR）';
    doc.durationMs = Date.now() - started;
    return doc;
  }
  const pages = truncatePages(rawPages, cfg.maxTextChars);
  doc.pages = pages;
  const docHints = buildDocHints(pages);
  // Chunking input: drop references / acknowledgements (doc.pages keeps the full text for
  // evidence verification and figure detection).
  const contentPages = cfg.skipBackMatter === false ? pages : stripBackMatter(pages);
  let trimmedPages = 0;
  let trimmedChars = 0;
  for (let k = 0; k < pages.length; k++) {
    const before = (pages[k].text || '').length;
    const after = (contentPages[k].text || '').length;
    if (after < before) { trimmedPages++; trimmedChars += before - after; }
  }
  if (trimmedChars > 0) {
    doc.backMatter = { pages: trimmedPages, chars: trimmedChars };
    log(`[${doc.key}] 跳过参考文献/致谢等文末内容：${trimmedPages} 页 / ${trimmedChars} 字符`);
  }

  // Pass A: samples / formulations
  const sampleChunks = chunkPages(contentPages, cfg.sampleChunkChars);
  doc.chunkCounts.sample = sampleChunks.length;
  const sampleLabels = [];
  const sampleByKey = new Map();
  const addSample = (s) => {
    if (!s) return;
    const key = normLabel(s.sample_label);
    const prev = sampleByKey.get(key);
    if (!prev) {
      s._order = sampleByKey.size;
      sampleByKey.set(key, s);
      sampleLabels.push(s.sample_label);
      return;
    }
    for (const f of ['system', 'formulation', 'formulation_raw', 'process', 'process_raw', 'conditions_raw', 'substrates', 'evidence', 'notes']) {
      if ((!prev[f] || prev[f].length < 8) && s[f]) prev[f] = s[f];
    }
    if (s.formulation_raw && s.formulation_raw.length > (prev.formulation_raw || '').length) prev.formulation_raw = s.formulation_raw;
    if (s.process_raw && s.process_raw.length > (prev.process_raw || '').length) prev.process_raw = s.process_raw;
    prev.components = mergeComponents(prev.components, s.components);
    prev.process_steps = mergeProcessSteps(prev.process_steps, s.process_steps);
    prev.formulation_context = mergeFormulationContext(prev.formulation_context, s.formulation_context);
    if (!Array.isArray(prev.aliases)) prev.aliases = [];
  };
  if (sampleChunks.length) {
    const sampleResults = await mapLimit(sampleChunks, Math.max(1, cfg.concurrency), async (chunk, i) => {
      try {
        const label = `[${doc.key}] 配方 ${i + 1}/${sampleChunks.length}`;
        const samples = await askWithSplit({
          chunk,
          log,
          label,
          ask: async (ch, lbl) => {
            const { obj } = await askJson(llm, {
              system: sampleSystemFor(enabledFormulationAspects),
              user: sampleUserForEnabled(doc, ch, i, sampleChunks.length, enabledFormulationAspects),
              label: lbl,
              expectKey: 'samples',
              log,
            });
            return (Array.isArray(obj.samples) ? obj.samples : []).map((raw) => normSample(raw, ch, doc, enabledFormulationAspects)).filter(Boolean);
          },
        });
        return samples;
      } catch (err) {
        log(`[${doc.key}] 配方分块 ${i + 1} 失败: ${err?.message || err}`, 'warn');
        return { __error: err };
      }
    });
    sampleResults.forEach((res, i) => {
      if (!res || res.__error) {
        doc.errors.push(`sample chunk ${i + 1}: ${res?.__error?.message || 'failed'}`);
        return;
      }
      const arr = Array.isArray(res) ? res : [];
      arr.forEach((s) => addSample(s));
    });
  }
  doc.samples = [...sampleByKey.values()].sort((a, b) => (a._order ?? 0) - (b._order ?? 0));
  for (const s of doc.samples) verifyContextEvidence(s, pages);

  // Pass B: observations
  const obsChunks = chunkPages(contentPages, cfg.chunkChars);
  doc.chunkCounts.observations = obsChunks.length;
  const allObs = [];
  if (obsChunks.length) {
    const obsResults = await mapLimit(obsChunks, Math.max(1, cfg.concurrency), async (chunk, i) => {
      try {
        const label = `[${doc.key}] 观测 ${i + 1}/${obsChunks.length}`;
        return await askWithSplit({
          chunk,
          log,
          label,
          ask: async (ch, lbl) => {
            const { obj } = await askJson(llm, {
              system: obsSystemFor(enabledMetrics),
              user: obsUserForEnabled(doc, ch, i, obsChunks.length, sampleLabels, docHints.text, enabledMetrics),
              label: lbl,
              expectKey: 'observations',
              log,
            });
            return (obj.observations || []).map((raw) => normObservation(raw, ch, doc, enabledSet)).filter(Boolean);
          },
        });
      } catch (err) {
        log(`[${doc.key}] 观测分块 ${i + 1} 失败: ${err?.message || err}`, 'warn');
        return { __error: err };
      }
    });
    obsResults.forEach((res, i) => {
      if (!res || res.__error) {
        doc.errors.push(`observation chunk ${i + 1}: ${res?.__error?.message || 'failed'}`);
        return;
      }
      for (const o of res) allObs.push(o);
    });
  }

  // Pass C: figures (vision). Render figure-caption pages and read chart data points.
  const pageTextByPage = new Map(pages.map((p) => [p.num, p.text || '']));
  try {
    const figRes = await extractFigureObservations({ doc, cfg, llm, log, sampleLabels, pageTextByPage, loopWidthClues: docHints.loopWidths, enabled: enabledMetrics });
    allObs.push(...figRes.observations);
    doc.figureReport = figRes.report;
    doc.chunkCounts.figures = figRes.report.observations;
  } catch (err) {
    doc.errors.push(`figures: ${err?.message || err}`);
    log(`[${doc.key}] 读图阶段失败（继续）: ${err?.message || err}`, 'warn');
  }

  // Repair peel observations whose table omitted the unit (or wrote bare "N") when the
  // document itself uses N/25 mm ("N.25 mm-1" / "N/25 mm") elsewhere.
  if (docHints.hasN25) {
    for (const o of allObs) {
      if (propertyFamily(o.property) !== 'peel') continue;
      if (o.value_standard !== null && o.value_standard !== undefined) continue;
      const u = normalizeUnitString(o.unit_original);
      const v = Number(o.value_original);
      if (!['', 'n', 'mn', 'gf', 'kgf', 'cn'].includes(u)) continue;
      if (!Number.isFinite(v) || v <= 0) continue;
      const std = standardizeValue(o.property, v, 'N/25 mm', null, null);
      if (std.value === null) continue;
      o.value_standard = roundSig(std.value, 6);
      o.unit_standard = std.unit;
      o.unit_original = 'N/25 mm';
      o.notes = [o.notes, `原文未给单位（或仅写 "${u}"），按全文 N/25 mm 线索推断并换算为 N/mm`].filter(Boolean).join('; ');
      o._unitInferred = true;
    }
  }

  // Label resolution: deterministic exact/alias first, then one batched semantic pass for
  // descriptive leftovers, then a clearly marked auto-created sample as the last resort.
  const findVisibleSample = (label) => {
    const k = normLabel(label);
    if (!k) return null;
    if (sampleByKey.has(k)) return { sample: sampleByKey.get(k), method: 'exact' };
    for (const s of sampleByKey.values()) {
      if ((s.aliases || []).some((a) => normLabel(a) === k)) return { sample: s, method: 'alias' };
    }
    const resolved = resolveSampleLabel(label, [...sampleByKey.values()]);
    return resolved ? { sample: resolved.sample, method: resolved.method === 'exact' ? 'exact' : 'alias' } : null;
  };
  const genericLabel = (label) => !String(label || '').trim() || /^(未命名(?:样品)?|样品|sample|unknown|n\/a)$/i.test(String(label).trim());
  const unmatchedMap = new Map();
  for (const o of allObs) {
    const rawLabel = o.sample_label || '未命名样品';
    o._raw_label = rawLabel;
    const found = findVisibleSample(rawLabel);
    if (found) {
      o._sample = found.sample;
      if (normLabel(rawLabel) !== normLabel(found.sample.sample_label)) addSampleAlias(found.sample, rawLabel);
      o._link_status = found.method === 'exact' ? 'exact' : 'alias';
    } else if (!genericLabel(rawLabel)) {
      const key = normLabel(rawLabel) || rawLabel;
      if (!unmatchedMap.has(key)) unmatchedMap.set(key, { label: rawLabel, key, observations: [], context: '' });
      unmatchedMap.get(key).observations.push(o);
    }
  }
  const unmatched = [...unmatchedMap.values()];
  for (const u of unmatched) u.context = labelContextSnippet(u.label, pages);
  const semanticLinks = await reconcileLabels({
    doc, llm, samples: [...sampleByKey.values()], unmatched, log: (m, lv) => log(m, lv), cfg,
  });
  for (const u of unmatched) {
    if (!semanticLinks.has(u.key)) continue;
    const target = semanticLinks.get(u.key);
    if (!sampleByKey.has(normLabel(target.sample_label)) && ![...sampleByKey.values()].includes(target)) continue;
    addSampleAlias(target, u.label);
    for (const o of u.observations) {
      o._sample = target;
      o._link_status = 'llm_matched';
    }
  }

  // unresolved labels stay visible as auto-created samples; they are never merged by substring
  const autoSamples = [];
  for (const o of allObs) {
    if (o._sample) continue;
    const rawLabel = o._raw_label || o.sample_label || '未命名样品';
    const key = normLabel(rawLabel) || `auto${autoSamples.length + 1}`;
    let matched = sampleByKey.get(key);
    if (!matched) {
      matched = {
        sample_label: rawLabel,
        system: '',
        subsystem: '',
        formulation: '',
        components: [],
        process_steps: [],
        formulation_context: [],
        aliases: [],
        formulation_raw: '',
        process: '',
        process_raw: '',
        conditions_raw: '',
        substrates: '',
        evidence: '',
        page: o.page,
        is_estimated: false,
        data_level: 'text',
        si_status: 'unknown',
        notes: '由性能观测标签自动补建（配方抽取未列出该标签）',
        sample_role: 'auto_created',
        _order: 10000 + autoSamples.length,
        _verify: false,
      };
      autoSamples.push(matched);
      sampleByKey.set(key, matched);
      sampleLabels.push(rawLabel);
    }
    o._sample = matched;
    o._link_status = 'auto_created';
  }

  // link canonical labels + verify evidence + dedupe
  const dedupe = new Map();
  const obsKey = (o) => [normLabel(o.sample_label), o.property, o.value_standard ?? '', o.unit_standard || '', o.peel_angle || '', normLabel(o.substrate), normLabel(o.condition), probeConditionKey(o.probe_condition), testConditionKey(o.test_condition)].join('|');
  let dropped = 0;
  for (const o of allObs) {
    const matched = o._sample;
    if (!matched) continue;
    o.sample_label_original = o._raw_label || o.sample_label || matched.sample_label;
    o.sample_label = matched.sample_label;
    if (!matched.system && o.system) matched.system = o.system;

    const v = verifyObsEvidence(o, doc);
    o.evidence_verified = v.verified;
    if (v.verified && v.page !== o.page) o.page = v.page;
    const flags = [];
    if (!v.verified) flags.push('unverified');
    if (o.probe_condition) {
      verifyProbeConditionEvidence(o.probe_condition, doc.pages, o.page);
      if (!o.probe_condition.probe_condition_verified) flags.push('probe_condition_unverified');
    }
    if (o.test_condition) {
      verifyTestConditionEvidence(o.test_condition, doc.pages, o.page);
      if (!o.test_condition.condition_evidence_verified) flags.push('test_condition_unverified');
    }
    if (o.is_estimated) flags.push(o.data_level === 'figure' ? 'figure_read' : 'model_predicted');
    if (o._conversionNote) flags.push('unit_check');
    if (!o.unit_original) flags.push('unit_missing');
    if (o.value_standard === null) flags.push('no_standard_value');
    o.quality_flag = flags.join(';') || 'ok';

    const dkey = obsKey(o);
    const existing = dedupe.get(dkey);
    if (existing) {
      dropped++;
      if (existing.data_level !== 'table' && o.data_level === 'table') dedupe.set(dkey, o);
      continue;
    }
    dedupe.set(dkey, o);
  }
  doc.samples = [...sampleByKey.values()];
  const finalObs = [...dedupe.values()];
  // Contact angle measured on stainless steel: keep both the generic contact_deg record
  // (substrate blank) and the steel-specific contact_SS_deg record, mirroring the gold schema.
  for (const o of [...finalObs]) {
    if (!Number.isFinite(Number(o.value_standard))) continue;
    let extra = null;
    if (o.property === 'contact_SS_deg') {
      extra = { ...o, property: 'contact_deg', substrate: '', notes: [o.notes, 'generic record derived from contact_SS_deg (same measurement)'].filter(Boolean).join('; ') };
    } else if (o.property === 'contact_deg' && /steel|stainless|不锈钢|钢/.test(String(o.substrate || ''))) {
      extra = { ...o, property: 'contact_SS_deg', notes: [o.notes, 'steel-specific record derived from contact_deg (same measurement)'].filter(Boolean).join('; ') };
    }
    if (!extra) continue;
    const k = obsKey(extra);
    if (!dedupe.has(k)) { dedupe.set(k, extra); finalObs.push(extra); doc.contactDerived = (doc.contactDerived || 0) + 1; }
  }
  const order = new Map(doc.samples.map((s, i) => [s, i]));
  finalObs.sort((a, b) => (order.get(a._sample) ?? 0) - (order.get(b._sample) ?? 0));
  doc.observations = finalObs;
  doc.deduped = dropped;
  doc.durationMs = Date.now() - started;
  doc.model = llm.state.lastBackend || '';
  // Disabled formulation aspects must not survive in any sample, including auto-created
  // observation-only samples added while linking labels.
  for (const sample of doc.samples || []) applyFormulationScope(sample, enabledFormulationAspects);
  if (doc.errors.length && !doc.samples.length && !doc.observations.length) {
    doc.status = 'failed';
    doc.error = doc.errors[0];
  } else {
    doc.status = 'done';
  }
  log(`[${doc.key}] 完成：${doc.samples.length} 样品 / ${doc.observations.length} 观测 / ${doc.observations.filter((o) => o.probe_condition).length} 条探针条件（证据核验 ${doc.observations.filter((o) => o.evidence_verified).length}/${doc.observations.length}），耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return doc;
}

// ---------- batch progress ----------
function makeProgress(batchDir, batch, log) {
  const state = {
    batchId: batch,
    batchDir,
    pluginVersion: PLUGIN_VERSION,
    status: 'running',
    stage: 'init',
    done: 0,
    total: 0,
    message: '',
    startedAt: fmtDate(),
    updatedAt: fmtDate(),
    logs: [],
  };
  const file = path.join(batchDir, 'progress.json');
  const flush = () => {
    state.updatedAt = fmtDate();
    try { writeJsonAtomic(file, state); } catch { /* ignore */ }
  };
  flush();
  return {
    state,
    update(patch) { Object.assign(state, patch); flush(); },
    log(message, level = 'info') {
      const line = `[psa-extract] ${fmtDate()} ${String(level).toUpperCase()} ${message}`;
      state.logs.push(line);
      if (state.logs.length > 200) state.logs.splice(0, state.logs.length - 200);
      state.updatedAt = fmtDate();
      flush();
      log(message, level);
    },
  };
}

export function readProgress(batchDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(batchDir, 'progress.json'), 'utf8'));
  } catch { return null; }
}

// ---------- ids + finalize ----------
export function assignIds(result) {
  const date = result.createdAt;
  const samples = [];
  const observations = [];
  const probeConditions = [];
  const testConditions = [];
  const components = [];
  const processSteps = [];
  const formulationContext = [];
  let formulationSeq = 0;
  let autoSeq = 0;
  let obsSeq = 0;
  result.docs.forEach((doc, di) => {
    const docMap = new Map();
    (doc.samples || []).forEach((s) => {
      const isAuto = (s.sample_role || 'formulation') === 'auto_created';
      const sid = isAuto ? `U${String(++autoSeq).padStart(3, '0')}` : `F${String(++formulationSeq).padStart(3, '0')}`;
      docMap.set(s, sid);
      // Keep the raw per-document records in sync with the normalized batch tables: the
      // serialized result.json and the cross-batch ML dataset link observations and conditions
      // through these batch-local IDs.
      s.sample_id = sid;
      const comps = applyFormulationNormalization(Array.isArray(s.components) ? s.components : [], sid);
      s.components = comps;
      const aliasList = Array.isArray(s.aliases) ? s.aliases : [];
      const steps = Array.isArray(s.process_steps) ? s.process_steps : [];
      const context = Array.isArray(s.formulation_context) ? s.formulation_context : [];
      samples.push({
        batch_id: result.batchId,
        sample_id: sid,
        sample_label: s.sample_label || '',
        aliases: aliasList.join('; '),
        component_count: comps.length,
        components_json: JSON.stringify(comps),
        process_step_count: steps.length,
        formulation_context_count: context.length,
        doi: doc.doi || '',
        source: doc.source || '',
        year: doc.year ?? '',
        title: doc.title || '',
        system: s.system || '',
        subsystem: s.subsystem || '',
        substrates: s.substrates || '',
        formulation: s.formulation || '',
        process: s.process || '',
        conditions_raw: s.conditions_raw || '',
        data_level: s.data_level || '',
        evidence: s.evidence || '',
        is_estimated: !!s.is_estimated,
        source_file: doc.file || '',
        page: s.page ?? '',
        formulation_raw: s.formulation_raw || '',
        process_raw: s.process_raw || '',
        test_conditions_summary: s.conditions_raw || '',
        sample_role: s.sample_role || 'formulation',
        source_type: doc.source_type || 'unknown',
        si_status: s.si_status || 'unknown',
        notes: s.notes || '',
        extraction_model: doc.model || '',
        extracted_at: date,
        evidence_verified: s._verify === false ? false : (s._verify === true ? true : ''),
      });
      comps.forEach((c, ci) => {
        components.push({
          batch_id: result.batchId,
          sample_id: sid,
          component_index: ci + 1,
          name: c.name || '',
          role: c.role || 'unknown',
          amount_value: c.amount_value ?? '',
          amount_text: c.amount_text ?? '',
          unit: c.unit || '',
          basis: c.basis || '',
          note: c.note || '',
          normalized_fraction: c.normalized_fraction ?? '',
          normalization_type: c.normalization_type || '',
          normalization_group: c.normalization_group || '',
          normalization_status: c.normalization_status || 'not_normalizable',
          normalization_note: c.normalization_note || '',
        });
      });
      steps.forEach((st, si) => {
        const row = {
          batch_id: result.batchId,
          sample_id: sid,
          step_index: si + 1,
          step_type: st.step_type || 'unknown',
          operation: st.operation || '',
        };
        for (const f of PROCESS_NUMERIC_FIELDS) row[f] = st[f] ?? '';
        row.atmosphere = st.atmosphere || '';
        row.evidence_quote = st.evidence_quote || '';
        row.evidence_page = st.evidence_page ?? '';
        row.evidence_verified = st.evidence_verified === true;
        row.notes = st.notes || '';
        processSteps.push(row);
      });
      context.forEach((c, ci) => {
        formulationContext.push({
          batch_id: result.batchId,
          sample_id: sid,
          context_index: ci + 1,
          property: c.property || 'other',
          value_text: c.value_text || '',
          value_numeric: c.value_numeric ?? '',
          unit: c.unit || '',
          basis: c.basis || '',
          evidence_quote: c.evidence_quote || '',
          evidence_page: c.evidence_page ?? '',
          evidence_verified: c.evidence_verified === true,
          notes: c.notes || '',
        });
      });
    });
    (doc.observations || []).forEach((o) => {
      const observationId = `O${String(++obsSeq).padStart(3, '0')}`;
      const sampleId = docMap.get(o._sample) || '';
      o.observation_id = observationId;
      o.sample_id = sampleId;
      observations.push({
        batch_id: result.batchId,
        observation_id: observationId,
        sample_id: sampleId,
        sample_label: o.sample_label || '',
        sample_label_original: o.sample_label_original || o.sample_label || '',
        link_status: o._link_status || o.link_status || '',
        doi: doc.doi || '',
        source_id: doc.key || '',
        system: o._sample?.system || '',
        property: o.property || '',
        peel_angle: o.peel_angle || '',
        angle_basis: o.angle_basis || '',
        value_original: o.value_original ?? '',
        unit_original: o.unit_original || '',
        value_standard: o.value_standard ?? '',
        unit_standard: o.unit_standard || '',
        substrate: o.substrate || '',
        test_method: o.test_method || '',
        test_temperature_C: o.test_temperature_C ?? '',
        dwell_time_original: '',
        is_estimated: !!o.is_estimated,
        quality_flag: o.quality_flag || '',
        source_file: doc.file || '',
        page: o.page ?? '',
        evidence: o.evidence || '',
        evidence_quote: o.evidence_quote || '',
        evidence_verified: !!o.evidence_verified,
        data_level: o.data_level || '',
        notes: o.notes || '',
        condition: o.condition || '',
        replicates: '',
        extraction_model: doc.model || '',
        extracted_at: date,
      });
      const condMeta = {
        batchId: result.batchId, observationId, sampleId, sampleLabel: o.sample_label || '', doi: doc.doi || '',
        property: o.property || '', testMethod: o.test_method || '', temperatureC: o.test_temperature_C ?? '',
      };
      if (o.probe_condition) probeConditions.push(probeConditionRow(condMeta, o.probe_condition));
      // Unified 1-row-per-observation table; probe rows are a projection of the probe condition.
      testConditions.push(testConditionRow(condMeta, o.probe_condition || o.test_condition || null));
    });
  });
  result.samples = samples;
  result.observations = observations;
  result.probeConditions = probeConditions;
  result.testConditions = testConditions;
  result.components = components;
  result.processSteps = processSteps;
  result.formulationContext = formulationContext;
  return result;
}

function serializeDoc(doc) {
  const clone = { ...doc };
  clone.samples = (doc.samples || []).map(({ _order, _verify, ...rest }) => rest);
  clone.observations = (doc.observations || []).map(({ _sample, _chunkPages, _unitConverted, _conversionNote, _link_status, _raw_label, ...rest }) => ({
    ...rest,
    link_status: _link_status || rest.link_status || '',
  }));
  delete clone.pages;
  return clone;
}

function docKeyFor(info, docIndex, doi) {
  const slugBase = (doi || path.basename(info.file, path.extname(info.file))).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48) || 'doc';
  return `${String(docIndex + 1).padStart(2, '0')}-${slugBase}`;
}

function makeCachePayload(doc, key) {
  return {
    key,
    doc: serializeDoc(doc),
    samplesMeta: (doc.samples || []).map((s) => ({ _verify: s._verify })),
  };
}

// Rebuild a live doc from a cache payload: re-key it for its position in this batch and re-link
// observations to their samples (assignIds relies on the _sample object reference and on
// samples[]._verify, neither of which is part of the serialized doc).
function restoreCachedDoc(payload, info, docIndex) {
  const base = payload.doc || {};
  const doc = { ...base };
  // Keep the slug the fresh extraction used (DOI when known, file name otherwise) and only
  // renumber the position prefix so docs stay in the requested order.
  const stored = /^\d+-(.+)$/.exec(String(base.key || ''));
  const slug = stored ? stored[1] : docKeyFor(info, docIndex, '').replace(/^\d+-/, '');
  doc.key = `${String(docIndex + 1).padStart(2, '0')}-${slug}`;
  doc.source = info.source || base.source || 'local_pdf';
  doc.file = info.file;
  doc.zoteroKey = info.zoteroKey || '';
  // Provenance is tied to the extraction that produced the data, not to the run that reuses it.
  // Cached payloads written from v0.6.1 onward carry their original version; older payloads have none.
  doc.pluginVersion = base.pluginVersion || 'unknown';
  const samples = (Array.isArray(base.samples) ? base.samples : []).map((s) => ({ ...s }));
  const meta = Array.isArray(payload.samplesMeta) ? payload.samplesMeta : [];
  samples.forEach((s, i) => { if (meta[i] && meta[i]._verify !== undefined) s._verify = meta[i]._verify; });
  const byLabel = new Map(samples.map((s) => [s.sample_label, s]));
  const observations = [];
  for (const raw of Array.isArray(base.observations) ? base.observations : []) {
    const o = { ...raw };
    const s = byLabel.get(o.sample_label) || samples.find((x) => normLabel(x.sample_label || '') === normLabel(o.sample_label || ''));
    if (!s) continue;
    o._sample = s;
    observations.push(o);
  }
  doc.samples = samples;
  doc.observations = observations;
  doc.fromCache = true;
  doc.durationMs = 0;
  return doc;
}

function finalizeResult(result, batchDir, log) {
  assignIds(result);
  const out = { ...result, docs: result.docs.map((d) => serializeDoc(d)), files: [] };
  // Page text is kept in memory for this extraction and handed directly to the
  // evidence ledger; it is deliberately not duplicated into result.json.
  const pagesByDoc = new Map();
  for (const d of result.docs || []) {
    if (d.key && Array.isArray(d.pages) && d.pages.length) {
      pagesByDoc.set(d.key, d.pages.map((p) => ({ page: p.page ?? p.num ?? null, text: p.text || '' })));
    }
  }
  const { files, counts } = writeBatchFiles(batchDir, out, log, { pagesByDoc });
  out.files = files;
  out.counts = counts;
  out.finishedAt = fmtDate();
  writeJsonAtomic(path.join(batchDir, BATCH_FILES.json), out);
  return { result: out, files, counts };
}

// ---------- public API ----------
export async function runExtraction({ cfg, args = {}, log = makeLogger(), batchOverride = '', batchDirOverride = '' }) {
  const started = Date.now();
  const startedDate = new Date(started);
  // Normalize once so the cache key, prompts, and output config all describe the same scope.
  const enabledMetrics = normalizeEnabledMetrics(cfg.enabledMetrics);
  const enabledFormulationAspects = normalizeEnabledFormulationAspects(cfg.enabledFormulationAspects);
  cfg = { ...cfg, enabledMetrics, enabledFormulationAspects };
  const enabledSet = new Set(enabledMetrics);
  const bid = batchOverride || batchId(startedDate);
  const baseDir = args.outputDir ? path.resolve(args.outputDir) : path.resolve(cfg.outputDir);
  const batchDir = batchDirOverride ? path.resolve(String(batchDirOverride)) : reserveExtractionDir(baseDir, startedDate);
  fs.mkdirSync(path.join(batchDir, 'docs'), { recursive: true });
  const progress = makeProgress(batchDir, bid, log);
  progress.update({ stage: 'discover', message: '扫描文献来源…' });

  const limit = args.limit !== undefined && args.limit !== null && args.limit !== '' ? Number(args.limit) : (Number(cfg.maxDocs) || 0);
  const docsFound = await discoverDocs(cfg, { paths: args.paths, dirs: args.dirs, source: args.source, doi: args.doi, tag: args.tag, limit });
  if (!docsFound.length) {
    progress.update({ status: 'failed', stage: 'discover', message: '未找到任何 PDF 文献。请检查 Zotero 数据目录/PDF 目录，或用 paths / dirs 指定本地 PDF 文件或文件夹。' });
    throw new Error('未找到任何 PDF 文献。可先调用 psa_library 检查 Zotero 与 PDF 目录，或用 paths / dirs 指定本地 PDF 文件或文件夹。');
  }

  const result = {
    batchId: bid,
    batchDir,
    createdAt: fmtDate(),
    pluginVersion: PLUGIN_VERSION,
    buildMark: BUILD_MARK,
    status: 'running',
    type: 'independent_extraction_batch',
    note: '独立新批次表；不写回 Zotero / 金标准 / 现有库。机器抽取，请人工抽查 evidence_quote。',
    source: args.source || 'auto',
    config: {
      model: cfg.model,
      backend: cfg.llmBackend,
      chunkChars: cfg.chunkChars,
      sampleChunkChars: cfg.sampleChunkChars,
      maxTextChars: cfg.maxTextChars,
      concurrency: cfg.concurrency,
      temperature: cfg.temperature,
      maxOutputTokens: cfg.maxOutputTokens,
      enabledMetrics,
      enabledFormulationAspects,
    },
    docs: [],
    samples: [],
    observations: [],
    probeConditions: [],
    testConditions: [],
    components: [],
    deduped: 0,
    llm: { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: '' },
    errors: [],
  };
  const llm = args._llm;
  const docConcurrency = Math.max(1, Math.min(8, Math.floor(Number(args.docConcurrency ?? cfg.docConcurrency) || 1)));
  const useCache = args.cache !== false && cfg.cache !== false;
  result.config.docConcurrency = docConcurrency;
  result.config.cache = useCache;
  result.config.figureBatch = cfg.figureBatch !== false;
  result.config.skipBackMatter = cfg.skipBackMatter !== false;
  progress.update({ total: docsFound.length, done: 0, stage: 'extract', message: `共 ${docsFound.length} 篇文献，开始抽取（文献并发 ${docConcurrency}${useCache ? '，启用缓存' : ''}）` });

  const docsOut = new Array(docsFound.length).fill(null);
  let completed = 0;
  let cacheHits = 0;
  let cacheSaved = 0;

  const makeFailedDoc = (info, i, err) => ({
    key: docKeyFor(info, i, info.doi || ''),
    title: info.title || path.basename(info.file),
    doi: info.doi || '',
    pluginVersion: PLUGIN_VERSION,
    year: info.year ?? null,
    source: info.source || 'local_pdf',
    file: info.file,
    status: 'failed',
    error: `抽取异常: ${err?.message || err}`,
    errors: [String(err?.message || err)],
    samples: [],
    observations: [],
    chunkCounts: { sample: 0, observations: 0, figures: 0 },
    durationMs: 0,
    model: llm.state.lastBackend || '',
  });

  await mapLimit(docsFound.map((info, i) => ({ info, i })), docConcurrency, async ({ info, i }) => {
    progress.update({ message: `抽取 ${i + 1}/${docsFound.length}：${info.title || path.basename(info.file)}` });
    let doc = null;
    try {
      let cacheKey = '';
      if (useCache) {
        try {
          cacheKey = docCacheKey(info.file, cfg);
          const cached = readCachedDoc(baseDir, cacheKey);
          if (cached) {
            doc = restoreCachedDoc(cached, info, i);
            cacheHits++;
            progress.log(`[${doc.key}] 命中缓存，跳过模型调用：${(doc.samples || []).length} 样品 / ${(doc.observations || []).length} 观测`);
          }
        } catch (err) {
          progress.log(`[${String(i + 1).padStart(2, '0')}] 读取缓存失败（改为重新抽取）: ${err?.message || err}`, 'warn');
          doc = null;
        }
      }
      if (!doc) {
        doc = await extractDocument(info, cfg, llm, progress.log, i);
        if (useCache && doc && doc.status === 'done' && !(doc.errors || []).length) {
          cacheKey = cacheKey || docCacheKey(info.file, cfg);
          if (writeCachedDoc(baseDir, cacheKey, makeCachePayload(doc, cacheKey))) cacheSaved++;
        }
      }
    } catch (err) {
      doc = makeFailedDoc(info, i, err);
      progress.log(`[${doc.key}] 抽取异常: ${err?.message || err}`, 'error');
    }
    docsOut[i] = doc;
    result.deduped += doc.deduped || 0;
    completed++;
    result.docs = docsOut.filter(Boolean);
    try {
      writeJsonAtomic(path.join(batchDir, 'docs', `${doc.key}.json`), serializeDoc(doc));
      result.llm = { ...llm.state };
      const interim = { ...result, samples: [], observations: [] };
      interim.docs = result.docs.map(serializeDoc);
      writeJsonAtomic(path.join(batchDir, BATCH_FILES.json), interim);
    } catch { /* non-fatal */ }
    progress.update({ done: completed });
  });

  result.llm = { ...llm.state };
  // Defense-in-depth: no disabled metric may survive into result.json / CSV / Excel / SQLite even
  // if a future code path forgets to pass the scope down to its normalizer.
  for (const d of result.docs) {
    if (d && Array.isArray(d.observations)) d.observations = d.observations.filter((o) => metricEnabled(o.property, enabledSet));
    if (d && Array.isArray(d.samples)) {
      for (const sample of d.samples) applyFormulationScope(sample, enabledFormulationAspects);
    }
  }
  result.cache = { enabled: useCache, hits: cacheHits, misses: docsFound.length - cacheHits, saved: cacheSaved };
  result.errors = result.docs.filter((d) => d.status === 'failed').map((d) => `${d.title}: ${d.error || (d.errors || []).join('; ')}`);
  const { result: finalResult, files, counts } = finalizeResult(result, batchDir, progress.log);
  finalResult.status = 'done';
  finalResult.finishedAt = fmtDate();
  finalResult.durationMs = Date.now() - started;
  writeJsonAtomic(path.join(batchDir, BATCH_FILES.json), finalResult);
  progress.update({
    status: 'done',
    stage: 'finished',
    done: docsFound.length,
    total: docsFound.length,
    message: `完成：${counts.samples} 样品 / ${counts.observations} 观测 / ${counts.probeConditions} 条探针条件；输出 ${batchDir}${cacheHits ? `（缓存命中 ${cacheHits}/${docsFound.length} 篇）` : ''}`,
    resultFile: path.join(batchDir, BATCH_FILES.json),
  });
  progress.log(`批次 ${bid} 完成：${counts.samples} 样品 / ${counts.observations} 观测 / ${counts.probeConditions} 条探针条件，输出目录 ${batchDir}`);
  return { ...finalResult, summary: { batchId: bid, batchDir, files, counts } };
}
