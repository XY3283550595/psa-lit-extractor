// Per-document extraction cache.
// Key = sha256(PDF file bytes) + fingerprint of everything that can change the extraction
// result: model/backend settings, chunk sizes, figure settings, and the source code of the
// extraction pipeline (prompts / ontology / parsers). Change any of those and the key changes,
// so a stale result is never silently reused.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const CACHE_SCHEMA = 1;
const CODE_FILES = ['extract.js', 'prompts.js', 'ontology.js', 'figures.js', 'digitize.js', 'pdf.js'];

let codeFp = '';
function codeFingerprint() {
  if (codeFp) return codeFp;
  const h = createHash('sha256');
  for (const f of CODE_FILES) {
    h.update(f);
    h.update('\0');
    try { h.update(fs.readFileSync(path.join(SRC_DIR, f))); } catch { h.update('missing'); }
    h.update('\0');
  }
  codeFp = h.digest('hex').slice(0, 24);
  return codeFp;
}

function resolvedBackend(cfg) {
  if (cfg.llmBackend === 'api') return 'api';
  if (cfg.llmBackend === 'harness') return 'harness';
  const key = cfg.apiKey || process.env.DEEPSEEK_API_KEY || '';
  return key ? 'api' : 'harness';
}

// JSON with sorted keys so the fingerprint does not depend on property order.
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
}

export function cacheScope(cfg) {
  return stableStringify({
    schema: CACHE_SCHEMA,
    code: codeFingerprint(),
    backend: resolvedBackend(cfg),
    model: cfg.model || '',
    harnessProvider: cfg.harnessProvider || '',
    harnessModel: cfg.harnessModel || '',
    chunkChars: Number(cfg.chunkChars),
    sampleChunkChars: Number(cfg.sampleChunkChars),
    maxTextChars: Number(cfg.maxTextChars),
    temperature: Number(cfg.temperature),
    maxOutputTokens: Number(cfg.maxOutputTokens),
    extractFigures: cfg.extractFigures !== false,
    figureMaxPages: Number(cfg.figureMaxPages),
    figureScale: Number(cfg.figureScale),
    figureMaxTokens: Number(cfg.figureMaxTokens),
    figureBatch: cfg.figureBatch !== false,
    skipBackMatter: cfg.skipBackMatter !== false,
  });
}

export function cacheRoot(outputDir) {
  return path.join(outputDir, '.psa_cache');
}

export function docCacheKey(file, cfg) {
  const h = createHash('sha256');
  h.update('psa-doc-cache:');
  h.update(String(CACHE_SCHEMA));
  h.update('\0');
  h.update(fs.readFileSync(file));
  h.update('\0');
  h.update(cacheScope(cfg));
  return h.digest('hex');
}

function cacheFile(outputDir, key) {
  return path.join(cacheRoot(outputDir), 'docs', `${key}.json`);
}

// Returns the cached payload ({ doc, samplesMeta, ... }) or null on miss / unreadable cache.
export function readCachedDoc(outputDir, key) {
  try {
    const raw = fs.readFileSync(cacheFile(outputDir, key), 'utf8');
    const j = JSON.parse(raw);
    if (!j || j.schema !== CACHE_SCHEMA || j.key !== key) return null;
    const d = j.doc;
    if (!d || typeof d !== 'object' || d.status !== 'done') return null;
    if (!Array.isArray(d.samples) || !Array.isArray(d.observations)) return null;
    return j;
  } catch { return null; }
}

export function writeCachedDoc(outputDir, key, payload) {
  try {
    const file = cacheFile(outputDir, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...payload, schema: CACHE_SCHEMA, key, savedAt: new Date().toISOString() }), 'utf8');
    try { fs.renameSync(tmp, file); } catch { try { fs.unlinkSync(file); } catch { /* ignore */ } fs.renameSync(tmp, file); }
    return true;
  } catch { return false; }
}

export function clearCache(outputDir) {
  try { fs.rmSync(cacheRoot(outputDir), { recursive: true, force: true }); return true; } catch { return false; }
}
