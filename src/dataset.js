// Cross-batch, leakage-aware, ML-ready dataset builder.
// Deterministic content-hash IDs are stable across re-runs / batch ids; split groups are whole
// connected components of documents linked by shared exact structured formulations (or by being
// the same document), so no document, sample or recipe can straddle train/val/test.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { toCsv, PLUGIN_VERSION } from './util.js';
import { findBatchDirs } from './backtest.js';
import { PROPERTIES } from './ontology.js';
import { deriveTestConditionRows, writeJsonAtomic } from './export.js';
import { TEST_CONDITION_COLUMNS, testConditionKey } from './conditions.js';
import { PROCESS_NUMERIC_FIELDS, FORMULATION_CONTEXT_UNITS } from './context.js';
import { applyFormulationNormalization } from './formulation.js';

export const DATASET_SCHEMA_VERSION = '1.2';
export const DEFAULT_SEED = 42;
export const DEFAULT_RATIOS = { train: 0.8, val: 0.1, test: 0.1 };

const CONDITION_FEATURES = [
  'test_type', 'test_method', 'test_temperature_C', 'relative_humidity_pct',
  'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s', 'peel_specimen_width_mm',
  'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm',
  'static_shear_load_N', 'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2',
  'static_shear_dwell_time_s', 'static_shear_test_duration_s',
  'probe_material', 'probe_shape', 'probe_diameter_mm', 'probe_area_mm2',
  'contact_force_N', 'contact_pressure_kPa', 'contact_time_s', 'separation_speed_mm_s',
  'condition_evidence_verified',
];

export const DATASET_COLUMNS = [
  'obs_uid', 'doc_uid', 'sample_uid', 'group_id', 'split', 'property', 'unit', 'value', 'is_estimated',
  ...CONDITION_FEATURES,
  'substrate', 'quality_flag', 'evidence_verified', 'source_observation_id', 'source_batch_id', 'plugin_version',
  'sample_label', 'sample_label_original', 'link_status', 'doi', 'year', 'title', 'source_page',
];
export const DATASET_SAMPLE_COLUMNS = [
  'sample_uid', 'doc_uid', 'group_id', 'split', 'sample_label', 'sample_role', 'doi', 'year', 'title',
  'system', 'subsystem', 'substrates', 'component_count', 'components_json',
  'process_step_count', 'formulation_context_count', 'formulation', 'process',
  'source_batch_id', 'source_sample_id',
];
export const DATASET_COMPONENT_COLUMNS = [
  'component_uid', 'sample_uid', 'doc_uid', 'group_id', 'split', 'name', 'role', 'amount_value', 'amount_text',
  'unit', 'basis', 'note',
  'normalized_fraction', 'normalization_type', 'normalization_group', 'normalization_status', 'normalization_note',
  'source_batch_id', 'source_sample_id',
];
export const DATASET_PROCESS_STEP_COLUMNS = [
  'step_uid', 'sample_uid', 'doc_uid', 'group_id', 'split', 'step_index', 'step_type', 'operation',
  ...PROCESS_NUMERIC_FIELDS,
  'atmosphere', 'evidence_quote', 'evidence_page', 'evidence_verified', 'notes', 'source_batch_id', 'source_sample_id',
];
export const DATASET_FORMULATION_CONTEXT_COLUMNS = [
  'context_uid', 'sample_uid', 'doc_uid', 'group_id', 'split', 'context_index', 'property', 'value_text', 'value_numeric',
  'unit', 'basis', 'evidence_quote', 'evidence_page', 'evidence_verified', 'notes', 'source_batch_id', 'source_sample_id',
];
export const DATASET_DOC_COLUMNS = [
  'doc_uid', 'group_id', 'split', 'doi', 'title', 'year', 'source_type', 'file', 'selected_batch_id',
  'plugin_version', 'other_batch_ids', 'identity_method', 'samples', 'observations', 'components', 'recipe_fp',
];
export const DATASET_SPLIT_COLUMNS = [
  'group_id', 'split', 'documents', 'samples', 'observations', 'primary_property', 'doc_uids', 'sample_uids',
];
export const DATASET_COLUMNS_BY_FILE = {
  'dataset.csv': DATASET_COLUMNS,
  'train.csv': DATASET_COLUMNS,
  'val.csv': DATASET_COLUMNS,
  'test.csv': DATASET_COLUMNS,
  'samples.csv': DATASET_SAMPLE_COLUMNS,
  'components.csv': DATASET_COMPONENT_COLUMNS,
  'process_steps.csv': DATASET_PROCESS_STEP_COLUMNS,
  'formulation_context.csv': DATASET_FORMULATION_CONTEXT_COLUMNS,
  'documents.csv': DATASET_DOC_COLUMNS,
  'splits.csv': DATASET_SPLIT_COLUMNS,
};

const ACTIVE_PROPERTIES = new Map(PROPERTIES.map((p) => [p.name, p]));
const SPLIT_ORDER = ['train', 'val', 'test'];

function sha(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function shortHash(text) {
  return sha(text).slice(0, 20);
}
export function normalizeLabel(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}
function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}
export function stableDocUid(identity) {
  return `doc_${shortHash(`doc\0${identity}`)}`;
}
export function stableSampleUid(docUid, sampleLabel, disambiguator = '') {
  return `smp_${shortHash(`sample\0${docUid}\0${normalizeLabel(sampleLabel)}\0${disambiguator}`)}`;
}
export function stableObsUid(sampleUid, property, unit, value, isEstimated, conditionKey, contextKey = '') {
  return `obs_${shortHash(`obs\0${sampleUid}\0${property}\0${unit}\0${value}\0${isEstimated ? 1 : 0}\0${conditionKey}\0${contextKey}`)}`;
}

function validDoi(value) {
  const doi = String(value ?? '').trim().toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '').replace(/[.,;]+$/, '');
  if (!/^10\.\d{4,9}\/\S+$/.test(doi)) return '';
  // Reject obviously truncated extraction artefacts such as "10.1016/S0377-0257(03".
  const open = (doi.match(/\(/g) || []).length;
  const close = (doi.match(/\)/g) || []).length;
  if (open !== close) return '';
  if (/[<>"{}|\\^`]/.test(doi)) return '';
  return doi;
}

const SUPPLEMENT_RE = /(^|[\s._\-/])(si|si\d+|supp|suppl|supplement|supplementary|supporting|mmc\d*|esm|moesm\d*|appendix)([\s._\-/]|$)/i;
export function isSupplementaryDoc(doc) {
  const hay = `${path.basename(String(doc?.file || ''), path.extname(String(doc?.file || '')))} ${doc?.title || ''}`;
  return SUPPLEMENT_RE.test(hay) || /\b(mm)\d{4,}\b/i.test(hay);
}

const FILE_HASH_CACHE = new Map();
function fileSha256(file) {
  try {
    const p = path.resolve(String(file));
    const st = fs.statSync(p);
    if (!st.isFile()) return '';
    const cacheKey = `${p}|${st.size}|${st.mtimeMs}`;
    if (FILE_HASH_CACHE.has(cacheKey)) return FILE_HASH_CACHE.get(cacheKey);
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    } finally { fs.closeSync(fd); }
    const digest = h.digest('hex');
    FILE_HASH_CACHE.set(cacheKey, digest);
    return digest;
  } catch { return ''; }
}

// Stable document identity: valid DOI (supplements additionally keyed by their own file name),
// otherwise SHA-256 of the source file bytes, otherwise the normalized file path / base name.
export function canonicalDocIdentity(doc) {
  const doi = validDoi(doc?.doi);
  const file = String(doc?.file || '').trim();
  const base = path.basename(file, path.extname(file)).replace(/^\d+[-_]/, '').toLowerCase();
  if (doi) {
    if (isSupplementaryDoc(doc)) {
      const suppKey = base || normalizeText(doc.title).slice(0, 80) || 'supplement';
      return { key: `doi:${doi}|supplement:${suppKey}`, method: 'doi_supplement' };
    }
    return { key: `doi:${doi}`, method: 'doi' };
  }
  const digest = fileSha256(file);
  if (digest) return { key: `file_sha256:${digest}`, method: 'file_sha256' };
  if (base) return { key: `file_name:${base}`, method: 'file_name' };
  return { key: `title:${normalizeText(doc?.title).slice(0, 200)}`, method: 'title' };
}

function parseJsonMaybe(value, fallback) {
  if (Array.isArray(value) || (value && typeof value === 'object')) return value;
  try { return JSON.parse(String(value)); } catch { return fallback; }
}
function componentsOfSample(sample, batchComponents) {
  if (batchComponents?.has(sample.sample_id)) return batchComponents.get(sample.sample_id);
  if (Array.isArray(sample.components)) return sample.components;
  const parsed = parseJsonMaybe(sample.components_json, []);
  return Array.isArray(parsed) ? parsed : [];
}
function rowsOfSample(sample, batchRows, key) {
  const nested = parseJsonMaybe(sample[key], []);
  if (Array.isArray(nested) && nested.length) return nested;
  if (batchRows?.has(sample.sample_id)) return batchRows.get(sample.sample_id);
  return Array.isArray(nested) ? nested : [];
}
function componentLine(c) {
  return [normalizeText(c.name), normalizeText(c.role), normalizeText(c.amount_value ?? c.amount_text ?? ''),
    normalizeText(c.unit), normalizeText(c.basis)].join('~');
}
function recipeSignature(components) {
  const valid = (components || []).filter((c) => c && String(c.name || '').trim());
  if (valid.length < 2) return '';
  const hasAmount = valid.some((c) => Number.isFinite(Number(c.amount_value)) && String(c.amount_value ?? '').trim() !== ''
    || String(c.amount_text || '').trim() !== '');
  if (!hasAmount) return '';
  const lines = valid.map(componentLine).sort();
  return `rcp_${shortHash(`recipe\0${lines.join('|')}`)}`;
}

function parseNumeric(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).trim().replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function timeOf(batch) {
  const r = batch.result;
  for (const v of [r.finishedAt, r.createdAt, batch.progress?.updatedAt]) {
    const t = Date.parse(String(v || ''));
    if (Number.isFinite(t)) return t;
  }
  try { return fs.statSync(path.join(batch.dir, 'result.json')).mtimeMs; } catch { return 0; }
}
function compareBatchNewer(a, b) {
  if (a.time !== b.time) return a.time - b.time;
  return String(a.batchId).localeCompare(String(b.batchId));
}

function loadBatches(outputDir, batchIds) {
  const wanted = (Array.isArray(batchIds) ? batchIds : String(batchIds || '').split(','))
    .map((s) => String(s).trim()).filter(Boolean);
  const batches = findBatchDirs(outputDir).map((dir) => {
    let result;
    try { result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')); } catch { return null; }
    let progress = null;
    try { progress = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8')); } catch { /* optional */ }
    return {
      dir, batchId: result.batchId || path.basename(dir), result, progress, time: 0,
      pluginVersion: result.pluginVersion || 'unknown',
    };
  }).filter(Boolean).map((b) => ({ ...b, time: timeOf(b) }));
  if (!wanted.length) return batches;
  // v0.11.1: accept the logical batchId even though the folder is named by extraction time;
  // old folder names and absolute batch directory paths remain valid selectors.
  const matches = (b, w) => String(b.batchId) === w || path.basename(b.dir) === w || path.resolve(b.dir) === path.resolve(w);
  const missing = wanted.filter((w) => !batches.some((b) => matches(b, w)));
  if (missing.length) throw new Error(`找不到指定批次: ${missing.join(', ')}`);
  return batches.filter((b) => wanted.some((w) => matches(b, w)));
}

export function splitRatios(options = {}) {
  const ratios = {
    train: options.trainRatio ?? options.train ?? DEFAULT_RATIOS.train,
    val: options.valRatio ?? options.val ?? DEFAULT_RATIOS.val,
    test: options.testRatio ?? options.test ?? DEFAULT_RATIOS.test,
  };
  const clean = {};
  for (const k of SPLIT_ORDER) {
    const v = Number(ratios[k]);
    if (!Number.isFinite(v) || v < 0) throw new Error(`切分比例 ${k} 必须是非负数`);
    clean[k] = v;
  }
  const sum = clean.train + clean.val + clean.test;
  if (sum <= 0) throw new Error('切分比例之和必须大于 0');
  return { train: clean.train / sum, val: clean.val / sum, test: clean.test / sum };
}

// Whole-group split assignment: stratified by each group's primary property, with deterministic
// seeded order inside strata and greedy filling of the observation-weighted target ratios.
export function assignSplits(groups, ratios, seed = DEFAULT_SEED) {
  const active = SPLIT_ORDER.filter((s) => ratios[s] > 0);
  const warnings = [];
  if (!groups.length) return { warnings: ['没有可分配的分组（无成功文献）'] };
  for (const g of groups) {
    g.split = 'train';
    g.weight = Math.max(1, (g.observations || []).length);
  }
  const totalWeight = groups.reduce((n, g) => n + g.weight, 0);
  const target = Object.fromEntries(active.map((s) => [s, Math.max(1e-9, totalWeight * ratios[s])]));
  const current = Object.fromEntries(SPLIT_ORDER.map((s) => [s, 0]));
  const counts = Object.fromEntries(SPLIT_ORDER.map((s) => [s, 0]));
  const byStratum = new Map();
  for (const g of groups) {
    const key = g.primary_property || 'none';
    if (!byStratum.has(key)) byStratum.set(key, []);
    byStratum.get(key).push(g);
  }
  const strata = [...byStratum.entries()].map(([key, gs]) => ({
    key, gs, weight: gs.reduce((n, g) => n + g.weight, 0),
  })).sort((a, b) => (b.weight - a.weight) || a.key.localeCompare(b.key));
  for (const stratum of strata) {
    const ordered = [...stratum.gs].sort((a, b) => {
      const ha = sha(`${seed}\0${a.group_id}`);
      const hb = sha(`${seed}\0${b.group_id}`);
      return ha < hb ? -1 : ha > hb ? 1 : a.group_id.localeCompare(b.group_id);
    });
    for (const g of ordered) {
      let best = active[0];
      let bestScore = Infinity;
      for (const s of active) {
        const score = (current[s] + g.weight) / target[s];
        if (score < bestScore - 1e-12) { best = s; bestScore = score; }
      }
      g.split = best;
      current[best] += g.weight;
      counts[best] += 1;
    }
  }
  // Guarantee non-empty non-zero splits when there are enough distinct groups to do so.
  for (const s of ['val', 'test']) {
    if (!active.includes(s) || counts[s] > 0) continue;
    const donors = SPLIT_ORDER
      .filter((d) => d !== s && counts[d] > 1)
      .sort((a, b) => {
        const ta = counts[a] / Math.max(ratios[a], 1e-9);
        const tb = counts[b] / Math.max(ratios[b], 1e-9);
        return tb - ta;
      });
    if (!donors.length) continue;
    const donor = donors[0];
    const movable = groups.filter((g) => g.split === donor)
      .sort((a, b) => (a.weight - b.weight) || a.group_id.localeCompare(b.group_id));
    const g = movable[0];
    g.split = s;
    counts[donor] -= 1;
    counts[s] += 1;
  }
  // If train somehow ended up empty while others hold groups, move one back.
  if (active.includes('train') && counts.train === 0) {
    for (const donor of ['test', 'val']) {
      if (counts[donor] > 1) {
        const g = groups.filter((x) => x.split === donor).sort((a, b) => (b.weight - a.weight) || a.group_id.localeCompare(b.group_id))[0];
        g.split = 'train'; counts[donor] -= 1; counts.train += 1; break;
      }
    }
  }
  for (const s of active) {
    if (counts[s] === 0) warnings.push(`split ${s} 没有分到任何分组（分组数 ${groups.length} 太少，无法同时满足比例和非空）`);
  }
  return { warnings };
}

class UnionFind {
  constructor(items) { this.parent = new Map(items.map((x) => [x, x])); }
  find(x) {
    let p = this.parent.get(x);
    if (p === undefined) { this.parent.set(x, x); return x; }
    if (p !== x) { p = this.find(p); this.parent.set(x, p); }
    return p;
  }
  union(a, b) {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent.set(rb, ra); else this.parent.set(ra, rb);
  }
}

function valueForColumn(row, col) {
  const v = row[col];
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}
function projectRow(row, columns) {
  return Object.fromEntries(columns.map((c) => [c, valueForColumn(row, c)]));
}

export function buildDataset(options = {}) {
  const outputDir = path.resolve(String(options.outputDir || '.'));
  const batches = loadBatches(outputDir, options.batchIds ?? options.batches);
  if (!batches.length) throw new Error(`输出目录 ${outputDir} 下没有可用的已完成批次（result.json）`);
  const ratios = splitRatios(options);
  const seed = options.seed ?? DEFAULT_SEED;
  // Figure-read values carry is_estimated=true but are experimental (quality_flag=figure_read);
  // only the paper's own model predictions/theory are excluded by default.
  const includeModelPredictions = !!(options.includeEstimated || options.includeModelPredicted);
  const warnings = [];

  // 1) Choose the latest successful extraction per document identity (no stale duplicate mixing).
  const candidates = new Map();
  const superseded = [];
  const batchMeta = [];
  for (const batch of batches) {
    const docs = Array.isArray(batch.result.docs) ? batch.result.docs : [];
    let selectedHere = 0;
    for (const doc of docs) {
      if (doc.status !== 'done') continue;
      const identity = canonicalDocIdentity(doc);
      const docUid = stableDocUid(identity.key);
      const candidate = {
        batch, doc, docUid, identity, pluginVersion: doc.pluginVersion || batch.result.pluginVersion || 'unknown',
      };
      const prev = candidates.get(docUid);
      if (!prev) { candidates.set(docUid, candidate); selectedHere += 1; continue; }
      if (compareBatchNewer(candidate.batch, prev.batch) > 0) {
        superseded.push({ doc_uid: docUid, dropped_batch_id: prev.batch.batchId, selected_batch_id: candidate.batch.batchId });
        candidates.set(docUid, candidate);
      } else {
        superseded.push({ doc_uid: docUid, dropped_batch_id: candidate.batch.batchId, selected_batch_id: prev.batch.batchId });
      }
    }
    batchMeta.push({
      batch_id: batch.batchId, dir: batch.dir, plugin_version: batch.pluginVersion,
      finished_at: batch.result.finishedAt || batch.result.createdAt || batch.progress?.updatedAt || '',
      documents_done: docs.filter((d) => d.status === 'done').length,
    });
  }
  if (!candidates.size) throw new Error('所有批次都没有 status=done 的文献可构建数据集');

  const docs = [...candidates.values()].sort((a, b) => a.docUid.localeCompare(b.docUid));
  const batchComponentsByBatch = new Map();
  const batchProcessStepsByBatch = new Map();
  const batchContextByBatch = new Map();
  for (const batch of batches) {
    const map = new Map();
    const stepMap = new Map();
    const contextMap = new Map();
    for (const c of batch.result.components || []) {
      if (!c || !c.sample_id) continue;
      if (!map.has(c.sample_id)) map.set(c.sample_id, []);
      map.get(c.sample_id).push(c);
    }
    for (const st of batch.result.processSteps || []) {
      if (!st || !st.sample_id) continue;
      if (!stepMap.has(st.sample_id)) stepMap.set(st.sample_id, []);
      stepMap.get(st.sample_id).push(st);
    }
    for (const c of batch.result.formulationContext || []) {
      if (!c || !c.sample_id) continue;
      if (!contextMap.has(c.sample_id)) contextMap.set(c.sample_id, []);
      contextMap.get(c.sample_id).push(c);
    }
    batchComponentsByBatch.set(batch.batchId + '|' + batch.dir, map);
    batchProcessStepsByBatch.set(batch.batchId + '|' + batch.dir, stepMap);
    batchContextByBatch.set(batch.batchId + '|' + batch.dir, contextMap);
  }

  const allowedProps = ACTIVE_PROPERTIES;
  const excluded = {
    missing_value: 0, non_numeric_value: 0, missing_unit: 0,
    unknown_property: 0, model_predicted: 0, duplicate_observation: 0,
  };
  const observations = [];
  const samples = [];
  const components = [];
  const processSteps = [];
  const formulationContext = [];
  const docRecords = [];
  const obsSeen = new Set();
  const uf = new UnionFind(docs.map((d) => d.docUid));
  const recipeOwners = new Map();

  for (const { batch, doc, docUid, identity, pluginVersion } of docs) {
    const batchComponents = batchComponentsByBatch.get(batch.batchId + '|' + batch.dir) || new Map();
    const batchProcessSteps = batchProcessStepsByBatch.get(batch.batchId + '|' + batch.dir) || new Map();
    const batchContext = batchContextByBatch.get(batch.batchId + '|' + batch.dir) || new Map();
    const docSamples = (Array.isArray(doc.samples) ? doc.samples : []).map((s) => ({ raw: s }));
    const labelCounts = new Map();
    for (const s of docSamples) {
      const lab = normalizeLabel(s.raw.sample_label);
      labelCounts.set(lab, (labelCounts.get(lab) || 0) + 1);
    }
    const sampleById = new Map();
    const docSampleUids = [];
    for (const s of docSamples) {
      const raw = s.raw;
      const lab = normalizeLabel(raw.sample_label);
      const disamb = labelCounts.get(lab) > 1 ? shortHash(`${normalizeText(raw.formulation)}\0${normalizeText(raw.process)}`) : '';
      const sampleUid = stableSampleUid(docUid, raw.sample_label, disamb);
      s.sampleUid = sampleUid;
      if (sampleById.has(raw.sample_id)) { sampleUid + ''; }
      sampleById.set(raw.sample_id, s);
      docSampleUids.push(sampleUid);
    }
    const docRecipeFps = new Set();
    for (const s of docSamples) {
      const raw = s.raw;
      // Normalization is derived deterministically in memory, so batches extracted before
      // v0.11.0 (no stored normalization fields) and newer batches yield identical features.
      const comps = applyFormulationNormalization(componentsOfSample(raw, batchComponents), raw.sample_id || s.sampleUid);
      const steps = rowsOfSample(raw, batchProcessSteps, 'process_steps');
      const context = rowsOfSample(raw, batchContext, 'formulation_context');
      const fp = recipeSignature(comps);
      s.recipe_fp = fp;
      s.components = comps;
      if (fp) {
        docRecipeFps.add(fp);
        if (!recipeOwners.has(fp)) recipeOwners.set(fp, docUid);
        else uf.union(docUid, recipeOwners.get(fp));
      }
      const sampleRow = {
        sample_uid: s.sampleUid, doc_uid: docUid, sample_label: raw.sample_label || '', sample_role: raw.sample_role || '',
        doi: doc.doi || '', year: doc.year ?? '', title: doc.title || '', system: raw.system || '', subsystem: raw.subsystem || '',
        substrates: raw.substrates || '', component_count: comps.length || Number(raw.component_count) || 0,
        components_json: JSON.stringify(comps || []), process_step_count: steps.length, formulation_context_count: context.length,
        formulation: raw.formulation || '', process: raw.process || '',
        source_batch_id: batch.batchId, source_sample_id: raw.sample_id || '', _recipe_fp: fp,
      };
      samples.push(sampleRow);
      comps.forEach((c, i) => {
        components.push({
          component_uid: `cmp_${shortHash(`component\0${s.sampleUid}\0${i}\0${componentLine(c)}`)}`,
          sample_uid: s.sampleUid, doc_uid: docUid, name: c.name || '', role: c.role || '',
          amount_value: c.amount_value ?? '', amount_text: c.amount_text || '', unit: c.unit || '', basis: c.basis || '',
          note: c.note || '',
          normalized_fraction: c.normalized_fraction ?? '', normalization_type: c.normalization_type || '',
          normalization_group: c.normalization_group || '', normalization_status: c.normalization_status || 'not_normalizable',
          normalization_note: c.normalization_note || '',
          source_batch_id: batch.batchId, source_sample_id: raw.sample_id || '',
        });
      });
      steps.forEach((st, i) => {
        const stType = st.step_type || 'unknown';
        const operation = st.operation || '';
        const line = [stType, operation, ...PROCESS_NUMERIC_FIELDS.map((f) => st[f] ?? ''), st.atmosphere || ''].join('~');
        const stepUid = `pst_${shortHash(`process_step\0${s.sampleUid}\0${i + 1}\0${line}`)}`;
        const row = {
          step_uid: stepUid, sample_uid: s.sampleUid, doc_uid: docUid, step_index: i + 1, step_type: stType, operation,
          atmosphere: st.atmosphere || '', evidence_quote: st.evidence_quote || '', evidence_page: st.evidence_page ?? '',
          evidence_verified: st.evidence_verified === true ? 'true' : (st.evidence_verified === false ? 'false' : ''),
          notes: st.notes || '', source_batch_id: batch.batchId, source_sample_id: raw.sample_id || '',
        };
        for (const f of PROCESS_NUMERIC_FIELDS) row[f] = st[f] ?? '';
        processSteps.push(row);
      });
      context.forEach((c, i) => {
        const property = c.property || 'other';
        const valueText = c.value_text ?? (c.value ?? '');
        const line = [property, normalizeText(valueText), normalizeText(c.value_numeric ?? ''), normalizeText(c.unit || ''), normalizeText(c.basis || '')].join('~');
        const contextUid = `fctx_${shortHash(`formulation_context\0${s.sampleUid}\0${i + 1}\0${line}`)}`;
        formulationContext.push({
          context_uid: contextUid, sample_uid: s.sampleUid, doc_uid: docUid, context_index: i + 1, property,
          value_text: valueText, value_numeric: c.value_numeric ?? '', unit: c.unit || '', basis: c.basis || '',
          evidence_quote: c.evidence_quote || '', evidence_page: c.evidence_page ?? '',
          evidence_verified: c.evidence_verified === true ? 'true' : (c.evidence_verified === false ? 'false' : ''),
          notes: c.notes || '', source_batch_id: batch.batchId, source_sample_id: raw.sample_id || '',
        });
      });
    }

    const tcByObs = new Map(deriveTestConditionRows(batch.result).map((r) => [r.observation_id, r]));
    let docObsCount = 0;
    for (const o of doc.observations || []) {
      const property = String(o.property || '');
      if (!allowedProps.has(property)) { excluded.unknown_property += 1; continue; }
      const isEstimated = !!o.is_estimated;
      const isModelPredicted = isEstimated && /model[_ -]?predict|predicted/i.test(String(o.quality_flag || ''));
      if (isModelPredicted && !includeModelPredictions) { excluded.model_predicted += 1; continue; }
      if (o.value_standard === null || o.value_standard === undefined || String(o.value_standard).trim() === '') {
        excluded.missing_value += 1; continue;
      }
      const value = parseNumeric(o.value_standard);
      if (value === null) { excluded.non_numeric_value += 1; continue; }
      const unit = String(o.unit_standard || '').trim();
      if (!unit) { excluded.missing_unit += 1; continue; }
      const s = sampleById.get(o.sample_id);
      if (!s) { excluded.missing_value += 1; continue; }
      const tc = tcByObs.get(o.observation_id) || {};
      const tcData = {};
      for (const col of TEST_CONDITION_COLUMNS) tcData[col] = valueForColumn(tc, col);
      const condKey = testConditionKey(tcData);
      // Substrate and test method are part of the measurement context: the same numeric value on
      // different adherends/methods is a distinct measurement and must not collapse onto one ID.
      const contextKey = `${normalizeLabel(o.substrate)}\0${normalizeLabel(o.test_method)}`;
      const obsUid = stableObsUid(s.sampleUid, property, unit, value, isEstimated, condKey, contextKey);
      if (obsSeen.has(obsUid)) { excluded.duplicate_observation += 1; continue; }
      obsSeen.add(obsUid);
      const row = {
        obs_uid: obsUid, doc_uid: docUid, sample_uid: s.sampleUid, property, unit, value, is_estimated: isEstimated,
        ...Object.fromEntries(CONDITION_FEATURES.map((k) => [k, tcData[k] ?? ''])),
        substrate: o.substrate || '',
        quality_flag: o.quality_flag || '', evidence_verified: o.evidence_verified === true ? 'true' : (o.evidence_verified === false ? 'false' : ''),
        source_observation_id: o.observation_id || '', source_batch_id: batch.batchId, plugin_version: pluginVersion,
        sample_label: s.raw.sample_label || o.sample_label || '', sample_label_original: o.sample_label_original || o.sample_label || '',
        link_status: o.link_status || '', doi: doc.doi || '', year: doc.year ?? '', title: doc.title || '', source_page: o.page ?? '',
      };
      observations.push(row);
      docObsCount += 1;
    }
    const d = {
      doc_uid: docUid, identity, batch, doc, pluginVersion,
      recipe_fps: [...docRecipeFps].sort(), sampleUids: docSampleUids, observations: docObsCount,
      doi: doc.doi || '', title: doc.title || '', year: doc.year ?? '', source_type: doc.source_type || doc.source || '', file: doc.file || '',
      other_batch_ids: superseded.filter((x) => x.doc_uid === docUid).map((x) => x.dropped_batch_id).sort(),
    };
    docRecords.push(d);
  }

  // 2) Connected components of documents (same doc trivially; identical structured recipes union).
  const byRoot = new Map();
  for (const d of docRecords) {
    const root = uf.find(d.doc_uid);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(d);
  }
  const groups = [];
  for (const memberDocs of byRoot.values()) {
    memberDocs.sort((a, b) => a.doc_uid.localeCompare(b.doc_uid));
    const docUids = new Set(memberDocs.map((d) => d.doc_uid));
    const memberSamples = samples.filter((s) => docUids.has(s.doc_uid));
    const memberObs = observations.filter((o) => docUids.has(o.doc_uid));
    const memberComps = components.filter((c) => docUids.has(c.doc_uid));
    const memberSteps = processSteps.filter((st) => docUids.has(st.doc_uid));
    const memberContext = formulationContext.filter((c) => docUids.has(c.doc_uid));
    const groupId = `grp_${shortHash(`group\0${memberDocs.map((d) => d.doc_uid).join('|')}`)}`;
    const propWeights = new Map();
    for (const o of memberObs) propWeights.set(o.property, (propWeights.get(o.property) || 0) + 1);
    const primary = [...propWeights.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))[0]?.[0] || 'none';
    const g = {
      group_id: groupId, docs: memberDocs, docUids, samples: memberSamples, observations: memberObs, components: memberComps,
      processSteps: memberSteps, formulationContext: memberContext,
      primary_property: primary, recipe_linked: new Set(memberDocs.flatMap((d) => d.recipe_fps)).size > 0 && memberDocs.length > 1,
      split: 'train', weight: 0,
    };
    groups.push(g);
  }
  groups.sort((a, b) => a.group_id.localeCompare(b.group_id));
  const splitRes = assignSplits(groups, ratios, seed);
  warnings.push(...(splitRes.warnings || []));
  const groupByDoc = new Map();
  for (const g of groups) for (const d of g.docs) groupByDoc.set(d.doc_uid, g);

  // 3) Project rows into final files.
  for (const g of groups) {
    for (const s of g.samples) { s.group_id = g.group_id; s.split = g.split; s.year = s.year ?? ''; }
    for (const c of g.components) { c.group_id = g.group_id; c.split = g.split; }
    for (const st of g.processSteps) { st.group_id = g.group_id; st.split = g.split; }
    for (const c of g.formulationContext) { c.group_id = g.group_id; c.split = g.split; }
    for (const o of g.observations) { o.group_id = g.group_id; o.split = g.split; }
    for (const d of g.docs) { d.group_id = g.group_id; d.split = g.split; }
  }
  const orderSplit = (s) => SPLIT_ORDER.indexOf(s);
  observations.sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id)
    || a.property.localeCompare(b.property) || a.sample_uid.localeCompare(b.sample_uid) || a.obs_uid.localeCompare(b.obs_uid));
  const datasetRows = observations.map((o) => projectRow(o, DATASET_COLUMNS));
  const sampleRows = samples.map((s) => projectRow(s, DATASET_SAMPLE_COLUMNS))
    .sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id) || a.sample_uid.localeCompare(b.sample_uid));
  const componentRows = components.map((c) => projectRow(c, DATASET_COMPONENT_COLUMNS))
    .sort((a, b) => a.group_id.localeCompare(b.group_id) || a.sample_uid.localeCompare(b.sample_uid) || a.component_uid.localeCompare(b.component_uid));
  const processStepRows = processSteps.map((st) => projectRow(st, DATASET_PROCESS_STEP_COLUMNS))
    .sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id)
      || a.sample_uid.localeCompare(b.sample_uid) || (Number(a.step_index) - Number(b.step_index)) || a.step_uid.localeCompare(b.step_uid));
  const formulationContextRows = formulationContext.map((c) => projectRow(c, DATASET_FORMULATION_CONTEXT_COLUMNS))
    .sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id)
      || a.sample_uid.localeCompare(b.sample_uid) || (Number(a.context_index) - Number(b.context_index)) || a.context_uid.localeCompare(b.context_uid));
  const docRows = docRecords.map((d) => ({
    doc_uid: d.doc_uid, group_id: d.group_id, split: d.split, doi: d.doi, title: d.title, year: d.year ?? '',
    source_type: d.source_type, file: d.file, selected_batch_id: d.batch.batchId, plugin_version: d.pluginVersion,
    other_batch_ids: d.other_batch_ids.join(';'), identity_method: d.identity.method,
    samples: d.sampleUids.length, observations: d.observations,
    components: components.filter((c) => c.doc_uid === d.doc_uid).length, recipe_fp: d.recipe_fps.join(';'),
  })).sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id) || a.doc_uid.localeCompare(b.doc_uid));
  const splitRows = groups.map((g) => ({
    group_id: g.group_id, split: g.split, documents: g.docs.length, samples: g.samples.length, observations: g.observations.length,
    primary_property: g.primary_property, doc_uids: g.docs.map((d) => d.doc_uid).join(';'),
    sample_uids: g.samples.map((s) => s.sample_uid).sort().join(';'),
  })).sort((a, b) => (orderSplit(a.split) - orderSplit(b.split)) || a.group_id.localeCompare(b.group_id));

  const splitSummary = Object.fromEntries(SPLIT_ORDER.map((s) => [s, {
    groups: groups.filter((g) => g.split === s).length,
    documents: docRows.filter((d) => d.split === s).length,
    samples: sampleRows.filter((d) => d.split === s).length,
    processSteps: processStepRows.filter((d) => d.split === s).length,
    formulationContext: formulationContextRows.filter((d) => d.split === s).length,
    observations: datasetRows.filter((d) => d.split === s).length,
  }]));
  const propertySummary = {};
  for (const o of datasetRows) {
    propertySummary[o.property] ??= { unit: o.unit, total: 0, train: 0, val: 0, test: 0 };
    propertySummary[o.property].total += 1;
    propertySummary[o.property][o.split] += 1;
  }
  const schema = {
    schema_version: DATASET_SCHEMA_VERSION, generated_by_plugin_version: options.pluginVersion || 'unknown',
    primary_key: 'obs_uid', files: DATASET_COLUMNS_BY_FILE, target: { value: 'numeric, canonical unit in `unit`', property_units: Object.fromEntries(Object.entries(propertySummary).map(([k, v]) => [k, v.unit])) },
    keys: {
      obs_uid: 'sha256(sampleUid + property + unit + numeric value + is_estimated + canonical condition key + normalized substrate + normalized test_method)', sample_uid: 'sha256(document identity + normalized sample_label [+ formulation disambiguator])',
      doc_uid: 'sha256(DOI identity or supplemental key / source file SHA-256 / fallback file name)', group_id: 'sha256(sorted member doc_uids); split unit',
      component_uid: 'sha256(sampleUid + component index + normalized component content)',
      step_uid: 'sha256(sampleUid + step index + normalized step content)',
      context_uid: 'sha256(sampleUid + context index + normalized formulation-context content)',
    },
    split_policy: 'group-disjoint: whole connected components of same-document and exact-structured-recipe links; never split by row',
    feature_units: {
      process_steps: {
        temperature_C: '°C', time_s: 's', heating_rate_C_min: '°C/min', pressure_kPa: 'kPa',
        relative_humidity_pct: '%', uv_dose_mJ_cm2: 'mJ/cm²', uv_wavelength_nm: 'nm',
        coating_speed_m_min: 'm/min', coating_thickness_um: 'µm',
      },
      formulation_context: FORMULATION_CONTEXT_UNITS,
      components: {
        normalized_fraction: 'fraction 0..1: amount / same-sample group total; groups share additive unit family and normalized basis; no imputation/forced 100%',
        normalization_status: 'complete | partial | not_normalizable (empty fraction = not normalized)',
      },
      missing_value_policy: 'empty cell = not reported in source or not convertible to a single numeric value; never impute zero',
    },
    join_keys: {
      dataset_observations: 'sample_uid -> samples.sample_uid (also carries doc_uid/group_id/split)',
      components: 'sample_uid -> samples.sample_uid', process_steps: 'sample_uid -> samples.sample_uid',
      formulation_context: 'sample_uid -> samples.sample_uid',
    },
    assumptions: ['value is canonical numeric value; figure-read values keep is_estimated=true with quality_flag=figure_read; paper model predictions (quality_flag includes model_predicted) are excluded by default', 'empty condition cells = not reported/unknown, not zero', 'unit is carried in `unit`; train separate models or normalize per property', 'components.normalized_fraction is a derived within-group share (0..1) per sample plus additive unit family and normalized basis; raw amount_value/unit/basis are preserved. complete = group covers all structured components of the sample; partial = only a subset; not_normalizable = empty fraction. Groups never cross basis/unit families, amounts are never imputed, and percentages are never forced to add to 100% when the reported recipe is incomplete'],
  };

  const manifest = {
    schema_version: DATASET_SCHEMA_VERSION, generated_at: new Date().toISOString(), source_output_dir: outputDir,
    seed, ratios, include_model_predictions: includeModelPredictions,
    batch_filter: options.batchIds ?? options.batches ?? null,
    source_batches: batchMeta, selected_documents: docRows.length, superseded_documents: superseded,
    counts: {
      documents: docRows.length, samples: sampleRows.length, components: componentRows.length,
      normalizedComponents: componentRows.filter((c) => c.normalization_status === 'complete' || c.normalization_status === 'partial').length,
      completeNormalizationGroups: new Set(componentRows.filter((c) => c.normalization_status === 'complete').map((c) => c.normalization_group)).size,
      partialNormalizationGroups: new Set(componentRows.filter((c) => c.normalization_status === 'partial').map((c) => c.normalization_group)).size,
      processSteps: processStepRows.length, formulationContext: formulationContextRows.length,
      observations: datasetRows.length, groups: groups.length,
    },
    splits: splitSummary, properties: propertySummary, excluded,
    warnings: [...new Set(warnings)], files: Object.keys(DATASET_COLUMNS_BY_FILE),
  };
  return {
    schema, manifest, datasetRows, sampleRows, componentRows, processStepRows, formulationContextRows,
    docRows, splitRows, groups, warnings: manifest.warnings,
  };
}

function splitSubset(rows, split) { return rows.filter((r) => r.split === split); }
function markdownReport(manifest) {
  const L = ['# 压敏胶跨批次 ML 数据集报告', ''];
  L.push(`- 生成时间：${manifest.generated_at}`);
  L.push(`- 原始批次目录：\`${manifest.source_output_dir}\``);
  L.push(`- 种子：${manifest.seed}；比例 train/val/test = ${manifest.ratios.train.toFixed(3)}/${manifest.ratios.val.toFixed(3)}/${manifest.ratios.test.toFixed(3)}`);
  L.push(`- 分组：${manifest.counts.groups} 个；文献 ${manifest.counts.documents}；样品 ${manifest.counts.samples}；组分 ${manifest.counts.components}；工艺步骤 ${manifest.counts.processSteps ?? 0}；配方上下文 ${manifest.counts.formulationContext ?? 0}；数值观测 ${manifest.counts.observations}`);
  L.push('- 切分单位是整组（同一文档 + 共享完全相同结构化配方的文档连通分量），文档/样品/配方不会跨 train/val/test；防泄漏是分组隔离，不是因果去偏。');
  L.push('');
  L.push('## 切分统计');
  L.push('');
  L.push('| split | 分组 | 文献 | 样品 | 工艺步骤 | 配方上下文 | 观测 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const s of SPLIT_ORDER) {
    const x = manifest.splits[s];
    L.push(`| ${s} | ${x.groups} | ${x.documents} | ${x.samples} | ${x.processSteps ?? 0} | ${x.formulationContext ?? 0} | ${x.observations} |`);
  }
  L.push('');
  L.push('## 各性能目标');
  L.push('');
  L.push('| property | unit | total | train | val | test |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  for (const [k, v] of Object.entries(manifest.properties).sort((a, b) => b[1].total - a[1].total)) {
    L.push(`| ${k} | ${v.unit} | ${v.total} | ${v.train} | ${v.val} | ${v.test} |`);
  }
  L.push('');
  L.push('## 稳定 ID 与去重');
  L.push('');
  L.push('- `doc_uid`、`sample_uid`、`obs_uid`、`group_id` 均为内容哈希，不含批次 ID、时间戳或自增序号；同样的输入重复构建会得到相同 ID。');
  L.push('- 同一文档出现在多个批次时，只采用该文档最新一次成功抽取（按完成时间，其次批次 ID 字典序）；其余批次记录在 `manifest.superseded_documents` 与 `documents.other_batch_ids`，不混入旧版本观测。');
  L.push('- 观测以 `obs_uid` 去重：样品/性能/数值/单位/估计标志/规范化条件/基材/测试方法全部相同才视为同一条；不同基材或方法即使数值相同也保留为不同记录。');
  L.push('- 工艺步骤与配方上下文也带稳定内容哈希 ID（`step_uid` / `context_uid`）、`group_id` 与 `split`，通过 `sample_uid` 与 `samples.csv` / `dataset.csv` 关联；同组特征不会跨切分泄漏，同一个样品下的所有步骤/上下文与它所属文献同 split。');
  L.push('- DOI 缺失或格式不完整（括号不配对等）的文献回退到源文件 SHA-256；SI/补充材料即使有 DOI 也附加自身文件名键，避免与正文合并。');
  L.push('');
  L.push('## 纳入与排除');
  L.push('');
  L.push('- 仅纳入 `status=done` 文献、本体核心九项性能（含滚球初粘；rolling_ball_number 为有序等级）、`value_standard` 可解析为数值且有标准单位的观测。');
  L.push(`- 默认排除论文自己的模型预测/理论值（quality_flag 含 model_predicted，排除 ${manifest.excluded.model_predicted} 条）；可用 includeEstimated=true 纳入并仍保留 is_estimated/quality_flag 列。`);
  L.push('- 读图估值（quality_flag 含 figure_read，is_estimated=true）属于实验观测的数字化估计，默认保留；同样保留其 is_estimated、quality_flag 与证据核验标记，可据此做敏感性分析或剔除。');
  L.push(`- 排除计数：非核心性能 ${manifest.excluded.unknown_property}；缺值/失联样品 ${manifest.excluded.missing_value}；非数值 ${manifest.excluded.non_numeric_value}；缺单位 ${manifest.excluded.missing_unit}；论文模型预测 ${manifest.excluded.model_predicted}；重复观测 ${manifest.excluded.duplicate_observation}。`);
  L.push('- 条件列缺失一律留空；空不等于 0。训练时不要把空条件填 0 或跨单位直接混训，应按 property（及单位/条件组）分开建模。');
  L.push('- `evidence_verified` 与 `condition_evidence_verified` 仅表示证据文本能否在原文匹配，不表示科学正确；建议用 evidence_verified=true 子集做敏感性分析。');
  L.push('');
  L.push('## 源批次');
  L.push('');
  L.push('| batch | plugin_version | documents_done | finished_at |');
  L.push('| --- | --- | --- | --- |');
  for (const b of manifest.source_batches) L.push(`| ${b.batch_id} | ${b.plugin_version} | ${b.documents_done} | ${b.finished_at} |`);
  if (manifest.warnings.length) {
    L.push(''); L.push('## 警告'); L.push('');
    for (const w of manifest.warnings) L.push(`- ${w}`);
  }
  L.push('');
  L.push('## 文件');
  L.push('');
  L.push('- `dataset.csv`：全部可用观测（含 split）；`train.csv` / `val.csv` / `test.csv`：同一 schema 的切分子集。');
  L.push('- `samples.csv`：跨批次去重样品及配方字段；`components.csv`：结构化组分长表；`documents.csv`：选定文献、来源批次与分组；`splits.csv`：每个分组归属。');
  L.push('- `components.csv` 的归一化派生列：`normalized_fraction` 为同一样品、同一计量单位族且同一 basis 的数值组分组内占比（0–1，组内合计为 1），原始 `amount_value` / `unit` / `basis` 保留；`normalization_type` 标明 wt_percent_share / mass_fraction 等类型，`normalization_group` 为 `{source_sample_id}:G{n}` 候选组 ID。`normalization_status=complete` 表示该组覆盖样品全部结构化组分；`partial` 表示仅覆盖其中一组；`not_normalizable` 表示未归一（fraction 为空，原因见 `normalization_note`）。不跨单位族/基准；当量(eq)等非组成单位不归一，ratio 仅在自身 ratio 组内计算相对份额、不与质量/摩尔/百分比混合；不补造缺量、不对缺量/负值/零合计归一，也不把非组成单位当成份额或强行补足 100%。旧批次在构建数据集时用同一规则在内存中派生，不回写原批次；`component_uid` 与用于防泄漏分组的配方指纹仍只由原始组分内容决定，加入归一化列不改变组归属。');
  L.push('- `process_steps.csv`：结构化工艺步骤长表（每行一步，按样品 `step_index` 排序；含受控 `step_type`、operation、温度/时间/升温速率/压力/湿度/UV/涂布速度与厚度等数值列、atmosphere、原文证据与核验标记、`step_uid` 与 split）。空数值表示原文未报告，不是 0；字段单位固定，详见 `schema.json` 的 `feature_units.process_steps`。');
  L.push('- `formulation_context.csv`：结构化配方状态/特性长表（每行一个 property，含 `value_text`、可解析时的规范数值 `value_numeric` 与 `unit`、`basis`、原文证据与核验标记、`context_uid` 与 split）。`value_numeric` 为空表示原文未给单一明确数值或单位无法规范化，此时以 `value_text` 为准；不要把它当作 0。与观测表通过 `sample_uid` 关联，是样品级协变量而非测试条件。');
  L.push('- `schema.json`：列名、主键、单位与切分规则；`manifest.json`：完整统计与来源；`dataset_report.md`：本报告。');
  L.push('');
  return L.join('\n');
}

export function writeDataset(options = {}) {
  const outputDir = path.resolve(String(options.outputDir || '.'));
  const outDir = path.resolve(String(options.outDir || path.join(outputDir, 'ml_dataset')));
  if (outDir === outputDir) throw new Error('outDir 不能等于批次输出根目录，请使用子目录');
  const built = buildDataset({ ...options, outputDir });
  fs.mkdirSync(outDir, { recursive: true });
  const write = (name, content) => fs.writeFileSync(path.join(outDir, name), content, 'utf8');
  for (const [name, cols] of Object.entries(DATASET_COLUMNS_BY_FILE)) {
    let rows;
    if (name === 'dataset.csv') rows = built.datasetRows;
    else if (name === 'train.csv' || name === 'val.csv' || name === 'test.csv') rows = splitSubset(built.datasetRows, name.replace('.csv', ''));
    else if (name === 'samples.csv') rows = built.sampleRows;
    else if (name === 'components.csv') rows = built.componentRows;
    else if (name === 'process_steps.csv') rows = built.processStepRows;
    else if (name === 'formulation_context.csv') rows = built.formulationContextRows;
    else if (name === 'documents.csv') rows = built.docRows;
    else rows = built.splitRows;
    write(name, toCsv(rows, cols));
  }
  const manifest = { ...built.manifest, files: [...built.manifest.files, 'schema.json', 'manifest.json', 'dataset_report.md'] };
  writeJsonAtomic(path.join(outDir, 'manifest.json'), manifest);
  writeJsonAtomic(path.join(outDir, 'schema.json'), built.schema);
  write('dataset_report.md', markdownReport(manifest));
  return {
    outDir, files: manifest.files, counts: manifest.counts, splits: manifest.splits, properties: manifest.properties,
    excluded: manifest.excluded, seed: manifest.seed, ratios: manifest.ratios, warnings: manifest.warnings,
    superseded: manifest.superseded_documents.length,
  };
}

function parseCli(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (key === 'includeEstimated' || key === 'help') { args[key] = true; continue; }
    if (next !== undefined && !next.startsWith('--')) { args[key] = next; i += 1; }
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseCli(process.argv.slice(2));
  if (a.help) {
    console.log('用法: node src/dataset.js --outputDir <批次根目录> [--outDir <数据集目录>] [--batches id1,id2] [--seed 42] [--trainRatio 0.8 --valRatio 0.1 --testRatio 0.1] [--includeEstimated]');
  } else {
    try {
      const res = writeDataset({
        outputDir: a.outputDir || '.', outDir: a.outDir, batchIds: a.batches, seed: a.seed !== undefined ? Number(a.seed) : undefined,
        trainRatio: a.trainRatio !== undefined ? Number(a.trainRatio) : undefined,
        valRatio: a.valRatio !== undefined ? Number(a.valRatio) : undefined,
        testRatio: a.testRatio !== undefined ? Number(a.testRatio) : undefined,
        includeEstimated: !!a.includeEstimated,
        pluginVersion: PLUGIN_VERSION,
      });
      console.log(JSON.stringify({ outDir: res.outDir, counts: res.counts, splits: res.splits, excluded: res.excluded, warnings: res.warnings, superseded: res.superseded }, null, 2));
    } catch (err) {
      console.error(`dataset build failed: ${err?.message || err}`);
      process.exitCode = 1;
    }
  }
}
