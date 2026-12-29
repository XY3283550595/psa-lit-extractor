// Independent, local-only evidence index for PSA observations (schema version 1).
// Raw batches, PDFs, Zotero, gold standards and ML datasets are read-only here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readPdfPages } from './pdf.js';
import { findBatchDirs, resolveBatchDir } from './backtest.js';
import { cleanText, normForMatch, PLUGIN_VERSION } from './util.js';

export const EVIDENCE_SCHEMA_VERSION = 1;
export const EVIDENCE_DB_FILENAME = 'psa_evidence.sqlite';
export const EVIDENCE_VIEWS_DIRNAME = 'evidence_views';
export const EVIDENCE_RENDERER_VERSION = 'psa-evidence-render-v1';

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS documents (
  doc_id TEXT PRIMARY KEY, file_path TEXT NOT NULL, file_size INTEGER NOT NULL,
  title TEXT, doi TEXT, year INTEGER, num_pages INTEGER, text_sha256 TEXT,
  extractor TEXT NOT NULL DEFAULT 'pdfjs', extractor_version TEXT,
  status TEXT NOT NULL DEFAULT 'indexed' CHECK (status IN ('indexed','no_text_layer','missing_pdf','hash_changed','error')),
  indexed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  doc_id TEXT NOT NULL REFERENCES documents(doc_id), page_no INTEGER NOT NULL CHECK (page_no >= 1),
  text TEXT NOT NULL, width_pt REAL, height_pt REAL, PRIMARY KEY (doc_id, page_no)
);
CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(doc_id UNINDEXED, page_no UNINDEXED, text, tokenize = 'unicode61');
CREATE TABLE IF NOT EXISTS evidence (
  evidence_id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(doc_id),
  page_no INTEGER NOT NULL CHECK (page_no >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('text','table','figure','condition','context')),
  quote TEXT, quote_norm TEXT, start_off INTEGER, end_off INTEGER,
  match_kind TEXT NOT NULL CHECK (match_kind IN ('exact','partial','prefix','not_found','page_only')),
  confidence REAL, occurrence_count INTEGER NOT NULL DEFAULT 0, bbox_norm TEXT, locator_json TEXT, created_at TEXT NOT NULL,
  CHECK (start_off IS NULL OR (start_off >= 0 AND end_off > start_off)),
  CHECK (bbox_norm IS NULL OR json_valid(bbox_norm))
);
CREATE INDEX IF NOT EXISTS idx_evidence_doc_page ON evidence(doc_id, page_no);
CREATE INDEX IF NOT EXISTS idx_evidence_match_kind ON evidence(match_kind);
CREATE TABLE IF NOT EXISTS batches (
  batch_id TEXT PRIMARY KEY, batch_dir TEXT NOT NULL, plugin_version TEXT, model TEXT,
  result_sha256 TEXT, indexed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batch_docs (
  batch_id TEXT NOT NULL REFERENCES batches(batch_id) ON DELETE CASCADE,
  doc_key TEXT NOT NULL, doc_id TEXT NOT NULL REFERENCES documents(doc_id), PRIMARY KEY (batch_id, doc_key)
);
CREATE TABLE IF NOT EXISTS observations (
  batch_id TEXT NOT NULL, observation_id TEXT NOT NULL, doc_id TEXT NOT NULL REFERENCES documents(doc_id),
  sample_label TEXT, property TEXT, value_standard REAL, unit_standard TEXT, page_no INTEGER,
  evidence_id TEXT REFERENCES evidence(evidence_id), source_verified INTEGER, is_estimated INTEGER,
  data_level TEXT, quality_flag TEXT, PRIMARY KEY (batch_id, observation_id),
  FOREIGN KEY (batch_id) REFERENCES batches(batch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_observations_evidence ON observations(evidence_id);
CREATE INDEX IF NOT EXISTS idx_observations_doc ON observations(doc_id);
CREATE TABLE IF NOT EXISTS renders (
  render_id TEXT PRIMARY KEY, evidence_id TEXT NOT NULL REFERENCES evidence(evidence_id), doc_id TEXT NOT NULL,
  view TEXT NOT NULL CHECK (view IN ('page','crop')), scale REAL, bbox_norm TEXT,
  renderer_version TEXT, png_path TEXT NOT NULL, png_sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_renders_evidence ON renders(evidence_id);
PRAGMA user_version = 1;
`;

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
const sha256 = sha256Hex;

export function evidenceDbPath(outputDir) {
  return path.join(path.resolve(String(outputDir || '')), EVIDENCE_DB_FILENAME);
}

export function openEvidenceDb(dbPath) {
  const file = String(dbPath || '');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') { try { db.exec('PRAGMA journal_mode = WAL;'); } catch { /* memory/read-only */ } }
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
  if (version > EVIDENCE_SCHEMA_VERSION) {
    db.close();
    throw new Error(`证据库 schema 版本 ${version} 高于当前支持的 ${EVIDENCE_SCHEMA_VERSION}，请升级插件`);
  }
  db.exec(SCHEMA_SQL);
  return db;
}

export function evidenceIdFor({ docId, pageNo, kind, startOff, endOff, quoteNorm }) {
  return 'ev_' + sha256([docId, String(pageNo), kind, startOff ?? '', endOff ?? '', quoteNorm || ''].join('|')).slice(0, 24);
}

export function renderIdFor({ evidenceId, view, scale, paddingPx, bboxNorm, rendererVersion }) {
  // padding changes the pixels of a crop, so it is part of the content-addressed cache key.
  return 'r_' + sha256([evidenceId, view, String(scale ?? ''), bboxNorm || '', String(paddingPx ?? ''), rendererVersion || ''].join('|')).slice(0, 16);
}

// Normalize text while retaining a map from every normalized character to its original 0-based index.
export function normalizedTextWithMap(raw) {
  const norm = [];
  const map = [];
  const ends = [];
  let offset = 0;
  for (const ch of String(raw ?? '')) {
    const n = normForMatch(ch);
    for (let k = 0; k < n.length; k++) { norm.push(n[k]); map.push(offset); ends.push(offset + ch.length); }
    offset += ch.length;
  }
  return { norm: norm.join(''), map, ends, raw: String(raw ?? '') };
}

function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let count = 0, from = 0;
  while (from <= hay.length - needle.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    count++; from = at + Math.max(1, needle.length);
  }
  return count;
}

function matchedAt(index, len, rawInfo) {
  const map = rawInfo.map;
  if (index < 0 || len <= 0 || index + len > map.length) return null;
  return { startOff: map[index], endOff: rawInfo.ends[index + len - 1] };
}

/**
 * Locate a quote in one page. Offsets always index the ORIGINAL raw page text, [start, end).
 * match_kind: exact > partial (half, |q|>=24) > prefix (short quote) > not_found / page_only.
 */
export function locateQuote(rawPageText, quote, claimedPageNo = null) {
  // Normalize each ORIGINAL character separately (ligatures can expand to two normalized
  // characters; control glyphs disappear) so offsets always address the untouched raw page text.
  const info = normalizedTextWithMap(rawPageText ?? '');
  const q = normForMatch(quote ?? '');
  const base = { pageNo: claimedPageNo, quoteNorm: q, startOff: null, endOff: null, occurrenceCount: 0 };
  if (!q) return { ...base, matchKind: 'page_only', confidence: 0 };
  if (!info.norm) return { ...base, matchKind: 'not_found', confidence: 0 };
  const exactAt = info.norm.indexOf(q);
  if (exactAt >= 0) {
    const span = matchedAt(exactAt, q.length, info);
    return { ...base, ...span, matchedNorm: q, matchKind: 'exact', confidence: 1,
      occurrenceCount: countOccurrences(info.norm, q) };
  }
  if (q.length >= 24) {
    const half = Math.floor(q.length / 2);
    for (const piece of [q.slice(0, half), q.slice(-half)]) {
      const at = info.norm.indexOf(piece);
      if (at >= 0) return { ...base, ...matchedAt(at, piece.length, info), matchedNorm: piece,
        matchKind: 'partial', confidence: 0.5, occurrenceCount: countOccurrences(info.norm, piece) };
    }
  }
  if (q.length >= 3 && q.length <= 12) {
    const prefix = q.slice(0, Math.max(3, Math.floor(q.length * 0.6)));
    const at = info.norm.indexOf(prefix);
    if (at >= 0) return { ...base, ...matchedAt(at, prefix.length, info), matchedNorm: prefix,
      matchKind: 'prefix', confidence: Math.min(0.99, 0.6 + 0.3 * (prefix.length / q.length)),
      occurrenceCount: countOccurrences(info.norm, prefix) };
  }
  return { ...base, matchKind: 'not_found', confidence: 0 };
}

function normalizeBbox(value) {
  if (value === null || value === undefined || value === '') return null;
  let v = value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (v && !Array.isArray(v) && typeof v === 'object') v = [v.x0, v.y0, v.x1, v.y1];
  if (!Array.isArray(v) || v.length !== 4) return null;
  const nums = v.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) return null;
  const [x0, y0, x1, y1] = nums;
  if (!(x1 > x0 && y1 > y0)) return null;
  return JSON.stringify(nums);
}

function boolBit(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return 1;
  if (v === false || v === 0 || v === '0' || v === 'false') return 0;
  return null;
}

function resolvePdfPath(doc, batchDir) {
  const raw = doc.file || doc.file_path || doc.filePath || doc.pdf || doc.pdfPath || doc.path || doc.source_file || doc.sourceFile;
  if (!raw || typeof raw !== 'string') return '';
  let p = raw.trim().replace(/^file:\/\//i, '');
  if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(p)) p = p.slice(1).replace(/\//g, '\\');
  if (!path.isAbsolute(p)) {
    for (const base of [batchDir, path.dirname(batchDir)]) {
      const c = path.resolve(base, p);
      if (fs.existsSync(c)) return c;
    }
    return path.resolve(batchDir, p);
  }
  return p;
}

function pageTextsFromDb(db, docId) {
  return db.prepare('SELECT page_no AS num, text FROM pages WHERE doc_id = ? ORDER BY page_no').all(docId)
    .map((p) => ({ num: Number(p.num), text: String(p.text ?? '') }));
}

export function evidenceCounts(db, batchId = null) {
  const tables = ['documents', 'pages', 'evidence', 'batches', 'observations', 'renders'];
  const out = {};
  for (const t of tables) out[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  if (batchId) {
    out.batch = {
      batchId,
      documents: Number(db.prepare('SELECT COUNT(DISTINCT doc_id) AS n FROM batch_docs WHERE batch_id = ?').get(batchId).n),
      observations: Number(db.prepare('SELECT COUNT(*) AS n FROM observations WHERE batch_id = ?').get(batchId).n),
    };
  }
  return out;
}

/**
 * Incrementally index one completed PSA batch. Re-indexing only rewrites this batch's snapshot rows.
 */
export async function indexBatch(db, { batchDir, outputDir, force = false, now = null, log = null, pagesByKey = null } = {}) {
  const dir = path.resolve(String(batchDir || ''));
  const resultPath = path.join(dir, 'result.json');
  if (!fs.existsSync(resultPath)) return { batchId: path.basename(dir), batchDir: dir, skipped: true, warnings: ['result.json 不存在'] };
  const rawResult = fs.readFileSync(resultPath);
  const resultText = rawResult.toString('utf8').replace(/^\uFEFF/, '');
  let result;
  try { result = JSON.parse(resultText); } catch (err) { throw new Error(`批次 result.json 无法解析: ${err?.message || err}`); }
  if (result.status && result.status !== 'done') return { batchId: result.batchId || path.basename(dir), batchDir: dir, skipped: true, warnings: [`批次状态为 ${result.status}`] };
  const batchId = String(result.batchId || path.basename(dir));
  const resultSha = sha256(rawResult);
  const nowIso = now || new Date().toISOString();
  const warnings = [];
  const existing = db.prepare('SELECT result_sha256 FROM batches WHERE batch_id = ?').get(batchId);
  if (existing && existing.result_sha256 === resultSha && !force) {
    const health = db.prepare("SELECT d.doc_id,d.file_path,d.status FROM documents d JOIN batch_docs bd ON bd.doc_id=d.doc_id WHERE bd.batch_id=?").all(batchId);
    // A cached batch is reusable only while its PDFs are still present and byte-identical.
    // Otherwise fall through so missing/mutated files are reported and tombstones updated.
    const filesIntact = health.length > 0 && health.every((r) => {
      if (r.status !== 'indexed' && r.status !== 'no_text_layer') return false;
      try { return fs.statSync(r.file_path).isFile() && sha256Hex(fs.readFileSync(r.file_path)) === r.doc_id; } catch { return false; }
    });
    if (filesIntact) {
      return { batchId, batchDir: dir, cached: true, ...evidenceCounts(db, batchId).batch, warnings };
    }
  }
  const docs = Array.isArray(result.docs) ? result.docs : (Array.isArray(result.documents) ? result.documents : []);
  const pageByDoc = new Map();
  const docIdByKey = new Map();
  let documentsIndexed = 0, pagesIndexed = 0;
  db.prepare(`INSERT INTO batches(batch_id,batch_dir,plugin_version,model,result_sha256,indexed_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(batch_id) DO UPDATE SET
    batch_dir=excluded.batch_dir,plugin_version=excluded.plugin_version,model=excluded.model,
    result_sha256=excluded.result_sha256,indexed_at=excluded.indexed_at`)
    .run(batchId, dir, result.pluginVersion || '', result.model || result.llm?.model || '', resultSha, nowIso);
  // Remember this batch's previous mappings before replacing them, so a temporarily missing
  // or unreadable PDF can be reported as a health problem instead of silently disappearing.
  const priorDocs = new Map(db.prepare('SELECT bd.doc_key,bd.doc_id FROM batch_docs bd WHERE bd.batch_id=?').all(batchId).map((r) => [String(r.doc_key), r.doc_id]));
  // Replace only this batch's document mappings and observation snapshot.
  db.prepare('DELETE FROM batch_docs WHERE batch_id = ?').run(batchId);
  db.prepare('DELETE FROM observations WHERE batch_id = ?').run(batchId);

  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i] || {};
    const key = String(doc.key || doc.doc_key || doc.docKey || doc.id || `doc-${i + 1}`);
    const pdfPath = resolvePdfPath(doc, dir);
    const priorDocId = priorDocs.get(key) || null;
    const restoreMissingMapping = () => {
      if (!priorDocId) return;
      db.prepare('INSERT OR REPLACE INTO batch_docs(batch_id,doc_key,doc_id) VALUES(?,?,?)').run(batchId, key, priorDocId);
      db.prepare("UPDATE documents SET status='missing_pdf', indexed_at=? WHERE doc_id=?").run(nowIso, priorDocId);
    };
    if (!pdfPath || !fs.existsSync(pdfPath) || !fs.statSync(pdfPath).isFile()) {
      warnings.push(`PDF 缺失，跳过文档 ${key}: ${pdfPath || '(未记录路径)'}`);
      restoreMissingMapping();
      continue;
    }
    let pdfBytes;
    try { pdfBytes = fs.readFileSync(pdfPath); } catch (err) {
      warnings.push(`无法读取 PDF ${key}: ${err?.message || err}`);
      restoreMissingMapping();
      continue;
    }
    const docId = sha256(pdfBytes);
    // The registered file now holds different bytes. Keep the old document row as an
    // auditable tombstone instead of leaving a stale 'indexed' status behind.
    if (priorDocId && priorDocId !== docId) {
      db.prepare("UPDATE documents SET status='hash_changed', indexed_at=? WHERE doc_id=?").run(nowIso, priorDocId);
    }
    let prev = db.prepare('SELECT * FROM documents WHERE doc_id = ?').get(docId);
    let pages = null;
    let needRebuild = force || !prev || prev.status !== 'indexed' && prev.status !== 'no_text_layer';
    if (!needRebuild && prev.status === 'indexed' && prev.extractor_version && prev.extractor_version !== PLUGIN_VERSION) {
      // Extraction text is deterministic for the same PDF bytes; retain valid stored pages.
      needRebuild = false;
    }
    if (needRebuild || !prev) {
      const supplied = pagesByKey instanceof Map ? pagesByKey.get(key) : (pagesByKey && typeof pagesByKey === 'object' ? pagesByKey[key] : null);
      try {
        if (Array.isArray(supplied) && supplied.length) {
          pages = supplied.map((p, idx) => ({ num: Number(p.num ?? p.page ?? idx + 1), text: String(p.text ?? '') }));
        } else {
          pages = (await readPdfPages(pdfPath)).pages || [];
        }
      }
      catch (err) {
        warnings.push(`PDF 解析失败 ${key}: ${err?.message || err}`);
        if (prev) db.prepare("UPDATE documents SET status='error', indexed_at=? WHERE doc_id=?").run(nowIso, docId);
        else db.prepare(`INSERT INTO documents(doc_id,file_path,file_size,title,doi,year,num_pages,extractor,extractor_version,status,indexed_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(docId, pdfPath, pdfBytes.length, doc.title || '', doc.doi || '', Number(doc.year) || null, 0, 'pdfjs', PLUGIN_VERSION, 'error', nowIso);
        db.prepare('INSERT OR REPLACE INTO batch_docs(batch_id,doc_key,doc_id) VALUES(?,?,?)').run(batchId, key, docId);
        continue;
      }
    } else {
      pages = pageTextsFromDb(db, docId);
    }
    pages = pages.map((p, idx) => ({ num: Number(p.num ?? idx + 1), text: String(p.text ?? '') })).filter((p) => Number.isInteger(p.num) && p.num >= 1).sort((a, b) => a.num - b.num);
    if (!pages.length) warnings.push(`文档 ${key} 未提取到任何页面文本`);
    const hasText = pages.some((p) => p.text.trim().length > 0);
    const status = hasText ? 'indexed' : 'no_text_layer';
    const textSha = sha256(pages.map((p) => `${p.num}\t${p.text}`).join('\n'));
    const rebuildPages = needRebuild || !prev || prev.text_sha256 !== textSha || prev.num_pages !== pages.length;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`INSERT INTO documents(doc_id,file_path,file_size,title,doi,year,num_pages,text_sha256,extractor,extractor_version,status,indexed_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(doc_id) DO UPDATE SET
        file_path=excluded.file_path,file_size=excluded.file_size,title=excluded.title,doi=excluded.doi,year=excluded.year,
        num_pages=excluded.num_pages,text_sha256=excluded.text_sha256,extractor=excluded.extractor,
        extractor_version=excluded.extractor_version,status=excluded.status,indexed_at=excluded.indexed_at`)
        .run(docId, pdfPath, pdfBytes.length, doc.title || prev?.title || '', doc.doi || prev?.doi || '', Number(doc.year) || prev?.year || null,
          pages.length, textSha, 'pdfjs', PLUGIN_VERSION, status, nowIso);
      if (rebuildPages) {
        db.prepare('DELETE FROM pages_fts WHERE doc_id = ?').run(docId);
        db.prepare('DELETE FROM pages WHERE doc_id = ?').run(docId);
        const insP = db.prepare('INSERT INTO pages(doc_id,page_no,text,width_pt,height_pt) VALUES(?,?,?,?,?)');
        const insF = db.prepare('INSERT INTO pages_fts(doc_id,page_no,text) VALUES(?,?,?)');
        for (const p of pages) { insP.run(docId, p.num, p.text, null, null); insF.run(docId, p.num, p.text); }
        pagesIndexed += pages.length;
      }
      db.prepare('INSERT OR REPLACE INTO batch_docs(batch_id,doc_key,doc_id) VALUES(?,?,?)').run(batchId, key, docId);
      db.exec('COMMIT');
    } catch (err) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw err; }
    documentsIndexed++;
    pageByDoc.set(docId, new Map(pages.map((p) => [p.num, p.text])));
    docIdByKey.set(key, docId);
    if (log) log(`证据库: 文档 ${key} → ${docId.slice(0, 12)}… (${status}, ${pages.length} 页)`);
  }

  const obsList = Array.isArray(result.observations) ? result.observations : [];
  let observationsIndexed = 0, anchored = 0;
  const insEv = db.prepare(`INSERT OR IGNORE INTO evidence(evidence_id,doc_id,page_no,kind,quote,quote_norm,start_off,end_off,match_kind,confidence,occurrence_count,bbox_norm,locator_json,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insObs = db.prepare(`INSERT OR REPLACE INTO observations(batch_id,observation_id,doc_id,sample_label,property,value_standard,unit_standard,page_no,evidence_id,source_verified,is_estimated,data_level,quality_flag)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < obsList.length; i++) {
      const obs = obsList[i] || {};
      const obsId = String(obs.observation_id ?? obs.observationId ?? obs.obs_id ?? `row-${i + 1}`);
      const sourceKey = String(obs.source_id ?? obs.doc_key ?? obs.docKey ?? obs.document_key ?? obs.source ?? '');
      const docId = docIdByKey.get(sourceKey) || null;
      if (!docId) {
        warnings.push(`观测 ${obsId} 的来源文档 ${sourceKey || '(空)'} 未索引，保留在批次文件中但未写入观测索引`);
        continue;
      }
      const quote = String(obs.evidence_quote ?? obs.evidence ?? obs.quote ?? obs.source_quote ?? '');
      const claimedPage = Number(obs.page ?? obs.evidence_page ?? obs.page_no);
      const validPage = Number.isInteger(claimedPage) && claimedPage >= 1;
      const pageMap = pageByDoc.get(docId) || new Map();
      const bboxNorm = normalizeBbox(obs.bbox_norm ?? obs.bbox);
      const qflag = Array.isArray(obs.quality_flag) ? obs.quality_flag.join(';') : String(obs.quality_flag ?? '');
      let kind = ['figure', 'table', 'condition', 'context'].includes(obs.evidence_kind) ? obs.evidence_kind : 'text';
      if (/figure/i.test(qflag) || /figure/i.test(String(obs.data_level || '')) || obs.is_estimated === true && kind === 'figure') kind = 'figure';
      else if (kind === 'text' && (/table/i.test(String(obs.data_level || '')))) kind = 'table';
      let evidenceId = null;
      if (validPage && pageMap.has(claimedPage)) {
        let located = locateQuote(pageMap.get(claimedPage), quote, claimedPage);
        let actualPage = claimedPage;
        let adjustedFrom = null;
        if (!['exact', 'partial', 'prefix'].includes(located.matchKind) && normForMatch(quote)) {
          for (const delta of [-1, 1]) {
            const p = claimedPage + delta;
            if (!pageMap.has(p)) continue;
            const alt = locateQuote(pageMap.get(p), quote, p);
            if (['exact', 'partial', 'prefix'].includes(alt.matchKind)) { located = alt; actualPage = p; adjustedFrom = claimedPage; break; }
          }
        }
        const qNorm = located.quoteNorm || normForMatch(quote);
        evidenceId = evidenceIdFor({ docId, pageNo: actualPage, kind, startOff: located.startOff, endOff: located.endOff, quoteNorm: qNorm });
        const locator = { source: 'psa_result', coord: 'normalized-top-left' };
        if (adjustedFrom !== null) locator.page_adjusted_from = adjustedFrom;
        if (obs.page !== undefined) locator.original_page = Number(obs.page);
        if (located.matchedNorm && located.matchedNorm !== qNorm) locator.matched_norm = located.matchedNorm;
        insEv.run(evidenceId, docId, actualPage, kind, quote || null, qNorm || null, located.startOff, located.endOff,
          located.matchKind, located.confidence, located.occurrenceCount, bboxNorm, JSON.stringify(locator), nowIso);
        if (['exact', 'partial', 'prefix'].includes(located.matchKind)) anchored++;
      } else if (validPage && !pageMap.has(claimedPage)) {
        warnings.push(`观测 ${obsId} 标注页码 ${claimedPage} 超出文档 ${sourceKey} 的有效页`);
      }
      const val = Number(obs.value_standard);
      insObs.run(batchId, obsId, docId, String(obs.sample_label ?? obs.sample_label_original ?? obs.sample_id ?? ''),
        String(obs.property ?? ''), Number.isFinite(val) ? val : null, String(obs.unit_standard ?? obs.unit ?? ''),
        validPage ? claimedPage : null, evidenceId, boolBit(obs.evidence_verified), boolBit(obs.is_estimated),
        String(obs.data_level ?? ''), qflag);
      observationsIndexed++;
    }
    // Re-indexing can replace an older snapshot whose quote no longer exists. Drop only
    // evidence no observation references any more (and its render-cache ledger rows).
    db.prepare(`DELETE FROM renders WHERE evidence_id IN (
      SELECT e.evidence_id FROM evidence e WHERE NOT EXISTS (SELECT 1 FROM observations o WHERE o.evidence_id=e.evidence_id))`).run();
    db.prepare('DELETE FROM evidence WHERE NOT EXISTS (SELECT 1 FROM observations o WHERE o.evidence_id=evidence.evidence_id)').run();
    db.exec('COMMIT');
  } catch (err) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw err; }
  return { batchId, batchDir: dir, cached: false, documentsIndexed, pagesIndexed, observationsIndexed, anchored, ...evidenceCounts(db, batchId).batch, warnings };
}

export async function indexAllBatches(db, { outputDir, onlyBatches = [], force = false, now = null, log = null } = {}) {
  const dirs = findBatchDirs(outputDir).filter((d) => fs.existsSync(path.join(d, 'result.json')));
  const wanted = (onlyBatches || []).map((x) => String(x || '').trim()).filter(Boolean);
  const selected = [];
  for (const d of dirs) {
    if (!wanted.length) { selected.push(d); continue; }
    let r = null;
    try { r = JSON.parse(fs.readFileSync(path.join(d, 'result.json'), 'utf8')); } catch { /* ignore */ }
    const bid = String(r?.batchId || path.basename(d));
    if (wanted.some((w) => w === bid || w === path.basename(d) || path.resolve(w) === path.resolve(d))) selected.push(d);
  }
  const batches = [], warnings = [];
  for (const dir of selected) {
    try {
      const out = await indexBatch(db, { batchDir: dir, outputDir, force, now, log });
      batches.push(out);
      for (const w of out.warnings || []) warnings.push(`${out.batchId}: ${w}`);
    } catch (err) { warnings.push(`${path.basename(dir)}: ${err?.message || err}`); }
  }
  return { batches, warnings, indexed: batches.filter((b) => !b.cached && !b.skipped).length, skipped: batches.filter((b) => b.cached || b.skipped).length };
}

export function overviewEvidence(db) {
  return {
    ...evidenceCounts(db),
    documentStatus: db.prepare('SELECT status, COUNT(*) AS n FROM documents GROUP BY status ORDER BY status').all(),
    anchors: db.prepare('SELECT kind, match_kind, COUNT(*) AS n, ROUND(AVG(confidence),3) AS avg_confidence FROM evidence GROUP BY kind, match_kind ORDER BY kind, n DESC').all(),
  };
}

export function queryObservationEvidence(db, { batchId, observationId } = {}) {
  const id = String(observationId || '').trim();
  if (!id) return { error: 'observation_not_found', message: '缺少 observationId' };
  const obs = batchId
    ? db.prepare('SELECT * FROM observations WHERE observation_id = ? AND batch_id = ?').get(id, String(batchId))
    : db.prepare('SELECT * FROM observations WHERE observation_id = ? ORDER BY batch_id LIMIT 1').get(id);
  if (!obs) return { error: 'observation_not_found', message: `未找到观测 ${batchId ? `${batchId}/` : ''}${id}` };
  const ev = obs.evidence_id ? db.prepare('SELECT * FROM evidence WHERE evidence_id = ?').get(obs.evidence_id) : null;
  const doc = db.prepare('SELECT doc_id,file_path,title,doi,year,status,num_pages FROM documents WHERE doc_id = ?').get(obs.doc_id);
  let pageText = null, window = null, matchText = null;
  if (ev) {
    const pg = db.prepare('SELECT text FROM pages WHERE doc_id = ? AND page_no = ?').get(ev.doc_id, ev.page_no);
    pageText = pg?.text ?? null;
    if (pageText !== null && ev.start_off !== null && ev.start_off !== undefined && ev.end_off > ev.start_off) {
      window = pageText.slice(Math.max(0, ev.start_off - 120), Math.min(pageText.length, ev.end_off + 120));
      matchText = pageText.slice(ev.start_off, ev.end_off);
    }
  }
  return {
    observation: { batch_id: obs.batch_id, observation_id: obs.observation_id, sample_label: obs.sample_label, property: obs.property,
      value_standard: obs.value_standard, unit_standard: obs.unit_standard, page_no: obs.page_no, source_verified: obs.source_verified,
      is_estimated: obs.is_estimated, data_level: obs.data_level, quality_flag: obs.quality_flag },
    evidence: ev ? { evidence_id: ev.evidence_id, kind: ev.kind, page_no: ev.page_no, quote: ev.quote, quote_norm: ev.quote_norm,
      start_off: ev.start_off, end_off: ev.end_off, match_kind: ev.match_kind, confidence: ev.confidence,
      occurrence_count: ev.occurrence_count, bbox_norm: ev.bbox_norm, locator: ev.locator_json ? JSON.parse(ev.locator_json) : null } : null,
    document: doc || null,
    matched_text: matchText, context_window: window,
    note: 'source_verified 是原批次抽取时的核验标记；match_kind 是本次基于已存页面文本重新定位的结果。figure_read 为读图估值。',
  };
}

export function findEvidence(db, { batchId = '', doi = '', title = '', property = '', unit = '', limit = 50 } = {}) {
  const where = [], params = [];
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  if (batchId) { where.push('o.batch_id = ?'); params.push(String(batchId)); }
  if (doi) { where.push("lower(COALESCE(d.doi,'')) LIKE ?"); params.push('%' + String(doi).toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '') + '%'); }
  if (title) { where.push("lower(COALESCE(d.title,'')) LIKE ?"); params.push('%' + String(title).toLowerCase() + '%'); }
  if (property) { where.push('lower(COALESCE(o.property,\'\')) = ?'); params.push(String(property).toLowerCase()); }
  if (unit) { where.push('lower(COALESCE(o.unit_standard,\'\')) = ?'); params.push(String(unit).toLowerCase()); }
  const sql = `SELECT o.batch_id,o.observation_id,o.sample_label,o.property,o.value_standard,o.unit_standard,o.page_no AS obs_page,
    o.source_verified,o.is_estimated,o.data_level,o.quality_flag,o.evidence_id,
    d.doc_id,d.title,d.doi,d.year,d.file_path,d.status AS doc_status,
    e.kind,e.match_kind,e.confidence,e.page_no AS evidence_page,e.quote,e.start_off,e.end_off,e.bbox_norm
    FROM observations o JOIN documents d ON d.doc_id=o.doc_id LEFT JOIN evidence e ON e.evidence_id=o.evidence_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.batch_id,o.observation_id LIMIT ?`;
  return { rows: db.prepare(sql).all(...params, lim), limit: lim };
}

export function searchText(db, { query = '', limit = 20, docId = '', batchId = '' } = {}) {
  const q = String(query || '').trim();
  if (!q) return { error: 'empty_query', message: '请提供 FTS5 检索式，例如 probe tack、"holding time"、peel AND 180' };
  const lim = Math.max(1, Math.min(100, Number(limit) || 20));
  const where = ['pages_fts MATCH ?'], params = [q];
  if (docId) { where.push('pages_fts.doc_id = ?'); params.push(String(docId)); }
  if (batchId) { where.push('pages_fts.doc_id IN (SELECT doc_id FROM batch_docs WHERE batch_id = ?)'); params.push(String(batchId)); }
  try {
    const rows = db.prepare(`SELECT pages_fts.doc_id,pages_fts.page_no,d.title,d.doi,d.year,
      snippet(pages_fts,2,'[',']',' … ',16) AS snippet,bm25(pages_fts) AS rank
      FROM pages_fts JOIN documents d ON d.doc_id=pages_fts.doc_id WHERE ${where.join(' AND ')}
      ORDER BY rank LIMIT ?`).all(...params, lim);
    return { query: q, rows };
  } catch (err) {
    return { error: 'fts_query_invalid', message: String(err?.message || err), query: q,
      hint: '关键词直接输入；短语用双引号；布尔用 AND/OR/NOT。' };
  }
}

export function verifyEvidenceBatch(db, { batchId = '' } = {}) {
  const where = batchId ? 'WHERE o.batch_id = ?' : '';
  const params = batchId ? [String(batchId)] : [];
  const counts = {};
  for (const r of db.prepare(`SELECT COALESCE(e.match_kind,'no_anchor') AS k, COUNT(*) AS n FROM observations o
    LEFT JOIN evidence e ON e.evidence_id=o.evidence_id ${where} GROUP BY k`).all(...params)) counts[r.k] = Number(r.n);
  const mismatches = db.prepare(`SELECT o.batch_id,o.observation_id,o.property,o.value_standard,o.unit_standard,o.page_no,o.source_verified,
    e.match_kind,e.confidence,e.quote,e.evidence_id FROM observations o LEFT JOIN evidence e ON e.evidence_id=o.evidence_id
    ${where ? where + ' AND ' : 'WHERE '} ((o.source_verified=1 AND e.match_kind IN ('not_found','page_only')) OR (o.source_verified=0 AND e.match_kind IN ('exact','prefix')))`).all(...params);
  const anomalies = db.prepare(`SELECT o.batch_id,o.observation_id,o.sample_label,o.property,o.value_standard,o.unit_standard,o.page_no,o.source_verified,o.is_estimated,o.quality_flag,
    e.evidence_id,COALESCE(e.match_kind,'no_anchor') AS match_kind,e.confidence,e.quote
    FROM observations o LEFT JOIN evidence e ON e.evidence_id=o.evidence_id
    ${where ? where + ' AND ' : 'WHERE '} (o.evidence_id IS NULL OR e.match_kind IN ('not_found','partial','prefix','page_only'))
    ORDER BY o.batch_id,o.observation_id`).all(...params);
  const docStatus = batchId
    ? db.prepare('SELECT d.doc_id,d.title,d.doi,d.status,d.num_pages,d.file_path FROM documents d JOIN batch_docs bd ON bd.doc_id=d.doc_id WHERE bd.batch_id=? ORDER BY bd.doc_key').all(String(batchId))
    : db.prepare('SELECT doc_id,title,doi,status,num_pages,file_path FROM documents ORDER BY indexed_at').all();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { batchId: batchId || null, observations: total, match_kind: counts, source_verified_mismatches: mismatches,
    review_items: anomalies, documents: docStatus,
    note: '仅为重新定位/一致性复核，不判断实验语义真值，也不修改观测值；partial/prefix/not_found/page_only 建议人工抽查。' };
}
