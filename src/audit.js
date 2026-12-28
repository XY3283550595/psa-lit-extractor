// Deterministic evidence and consistency audit for an extraction batch.
// This is a lexical/structural audit, not a semantic truth judge. It can
// re-locate a stored quotation in supplied document pages and check that
// numbers literally occur in that quotation. It cannot prove that a quote
// describes the property, sample, unit, or condition it was attached to.

import path from 'node:path';
import { cleanText, verifyEvidence, fmtDate } from './util.js';

export const AUDIT_SCHEMA_VERSION = '1.0';
export const AUDIT_REPORT_FILE = 'audit_report.json';
export const AUDIT_MARKDOWN_FILE = 'audit_report.md';
export const AUDIT_LEDGER_FILE = 'evidence_ledger.csv';
export const AUDIT_GATES = { PASS: 'pass', WARN: 'pass_with_warnings', REVIEW: 'review_required' };

export const EVIDENCE_LEDGER_COLUMNS = [
  'claim_id', 'claim_type', 'entity_id', 'sample_id', 'sample_label', 'doi', 'property_or_field',
  'stored_page', 'audited_page', 'stored_verified', 'quote_present', 'evidence_quote', 'match_level',
  'match_confidence', 'numeric_check', 'numeric_detail', 'consistency_check', 'status', 'severity', 'issues',
];

const POSITIVE_TEST_NUMERIC = [
  'relative_humidity_pct', 'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s', 'peel_specimen_width_mm',
  'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm',
  'static_shear_load_N', 'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2', 'static_shear_dwell_time_s',
  'static_shear_test_duration_s', 'probe_diameter_mm', 'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa',
  'contact_time_s', 'separation_speed_mm_s',
];
const PROCESS_NUMERIC = [
  'temperature_C', 'time_s', 'heating_rate_C_min', 'pressure_kPa', 'relative_humidity_pct', 'uv_dose_mJ_cm2',
  'uv_wavelength_nm', 'coating_speed_m_min', 'coating_thickness_um',
];
const TEST_NUMERIC = [
  'test_temperature_C', 'relative_humidity_pct', 'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s',
  'peel_specimen_width_mm', 'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s',
  'loop_tack_separation_speed_mm_s', 'static_shear_load_N', 'lap_joint_width_mm', 'lap_joint_length_mm',
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm',
  'lap_joint_area_mm2', 'static_shear_dwell_time_s', 'static_shear_test_duration_s', 'probe_diameter_mm',
  'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa', 'contact_time_s', 'separation_speed_mm_s',
];

function numericValue(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && v.trim() !== 'NaN') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}
function truthyFlag(v) {
  return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';
}
function safeText(v) {
  return v === null || v === undefined ? '' : String(v);
}
function relDiff(a, b) {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
}
function pageNumber(v) {
  const n = numericValue(v);
  return n !== null && n > 0 ? Math.trunc(n) : null;
}
function normalizedForInclude(text) {
  return cleanText(String(text))
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\s\u00a0\u200b-\u200d]+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Re-locate a stored quote in page texts, preferring the claimed page. */
export function classifyEvidenceQuote(quote, pages, claimedPage) {
  const raw = safeText(quote).trim();
  if (!raw) return { level: 'missing', confidence: 0, found_page: null, reason: 'quote is empty' };
  if (!Array.isArray(pages) || pages.length === 0) {
    return { level: 'not_rechecked', confidence: null, found_page: null, reason: 'page text not supplied to audit' };
  }
  const claimed = pageNumber(claimedPage);
  const ordered = [...pages].sort((a, b) => {
    if (a.page === claimed) return -1;
    if (b.page === claimed) return 1;
    return (a.page || 0) - (b.page || 0);
  });
  const q = normalizedForInclude(raw);
  let weak = null;
  for (const p of ordered) {
    const text = safeText(p.text);
    if (!text.trim()) continue;
    if (q.length > 0 && normalizedForInclude(text).includes(q)) {
      return { level: 'exact_normalized', confidence: 1, found_page: p.page ?? null, reason: 'contiguous span matches after normalization' };
    }
    if (!weak) {
      try {
        const res = verifyEvidence(raw, text);
        if (res && res.verified) {
          const isExact = res.confidence === 1;
          weak = {
            level: isExact ? 'exact_normalized' : (res.match_mode || (res.confidence === 0.5 ? 'partial_half_quote' : 'partial_prefix')),
            confidence: res.confidence ?? null, found_page: p.page ?? null,
            reason: res.reason || res.match_note || 'weak token match',
          };
          if (weak.level === 'exact_normalized') return weak;
        }
      } catch {
        // A verifier failure must not turn into a false "quote verified".
      }
    }
  }
  if (weak) return weak;
  return { level: 'miss', confidence: 0, found_page: null, reason: 'quote was not found in supplied page text' };
}

/** Numeric literals in a quote, including thousands separators and scientific forms. */
export function numericTokens(text) {
  let s = cleanText(safeText(text)).normalize('NFKC').replace(/[\u2212\u2010-\u2015]/g, '-');
  s = s.replace(/[×xX]\s*10\s*\^?\s*([+\-−]?\d+)/g, (_m, e) => `e${String(e).replace('−', '-')}`)
    .replace(/[×xX]\s*10\s*([⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_m, e) => {
      const trans = { '⁻': '-', '⁺': '+', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
      return `e${[...e].map((c) => trans[c] ?? c).join('')}`;
    })
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1')
    // Cleaning/replacement above can leave a space between the coefficient
    // and the converted exponent ("1.2 e-3"); glue them into one literal.
    .replace(/(\d)\s+(e[+-]?\d+)/gi, '$1$2');
  const out = [];
  // Return magnitudes. Signs are separators in ranges such as 295-302 and
  // units such as °C-1, while the numeric comparison here is about the
  // magnitude of a reported value (e.g. -20 °C and 20 °C both yield 20).
  const re = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const n = Number(m[0]);
    if (Number.isFinite(n)) out.push(Math.abs(n));
  }
  return out;
}
function literalMatches(target, tokens) {
  const absTol = 1e-9;
  const relTol = 0.02;
  const magnitude = Math.abs(target);
  return tokens.find((n) => Math.abs(n - magnitude) <= Math.max(absTol, relTol * Math.max(magnitude, Math.abs(n))));
}
function fmtNum(n) {
  return Number.isFinite(n) ? String(n) : safeText(n);
}
function makeClaim({ claim_id, claim_type, entity_id, row, property_or_field, issues }) {
  return {
    claim_id, claim_type, entity_id: entity_id ?? '', sample_id: row?.sample_id ?? '', sample_label: row?.sample_label ?? '',
    doi: row?.doi ?? '', property_or_field: property_or_field ?? '', stored_page: '', audited_page: '',
    stored_verified: false, quote_present: false, evidence_quote: '', match_level: 'not_rechecked', match_confidence: '',
    numeric_check: 'not_applicable', numeric_detail: '', consistency_check: 'stored_flags_only', status: 'pass', severity: 'info', issues,
  };
}
function addIssue(claim, kind, code) {
  claim.issues.push({ severity: kind, code });
}
function evidenceForClaim(row, kind) {
  if (kind === 'test_condition' || kind === 'probe_condition') {
    return {
      quote: row.probe_condition_quote ?? row.condition_evidence_quote ?? '',
      page: row.probe_condition_page ?? row.condition_evidence_page ?? '',
      verified: row.probe_condition_verified ?? row.condition_evidence_verified ?? false,
    };
  }
  // Observations use `page` in the normalized schema; structured process and
  // formulation rows use `evidence_page`. Accept either without changing the
  // stored record.
  return { quote: row.evidence_quote ?? '', page: row.evidence_page ?? row.page ?? '', verified: row.evidence_verified ?? false };
}
function isFigureReadObservation(row) {
  const flags = safeText(row.quality_flag).toLowerCase();
  return truthyFlag(row.is_estimated) && (flags.includes('figure') || safeText(row.data_level).toLowerCase() === 'figure');
}
function auditEvidence(claim, pages) {
  if (!claim.quote_present) {
    claim.match_level = 'missing';
    claim.match_confidence = 0;
    addIssue(claim, 'error', 'quote_missing');
    return;
  }
  const res = classifyEvidenceQuote(claim.evidence_quote, pages, claim.stored_page);
  claim.match_level = res.level;
  claim.match_confidence = res.confidence ?? '';
  if (res.found_page !== null && res.found_page !== undefined) {
    claim.audited_page = res.found_page;
    const stored = pageNumber(claim.stored_page);
    if (stored === null) addIssue(claim, 'warning', `page_was_missing:${res.found_page}`);
    else if (stored !== res.found_page) addIssue(claim, 'warning', `page_moved:${stored}->${res.found_page}`);
  }
  if (res.level === 'exact_normalized') {
    if (!claim.stored_verified) addIssue(claim, 'warning', 'stored_false_but_quote_found');
  } else if (res.level === 'miss') {
    addIssue(claim, 'error', 'quote_not_in_document');
    if (claim.stored_verified) addIssue(claim, 'error', 'stored_verified_conflict');
  } else if (res.level !== 'not_rechecked') {
    addIssue(claim, 'warning', `weak_quote_match:${res.level}`);
    if (claim.stored_verified) addIssue(claim, 'warning', 'stored_true_but_match_is_weak');
  }
  if (safeText(claim.evidence_quote).replace(/\s+/g, ' ').trim().length < 8) addIssue(claim, 'warning', 'short_quote');
}
function auditNumeric(claim, targets) {
  if (!targets.length) {
    claim.numeric_check = 'not_applicable';
    return;
  }
  if (!claim.quote_present) {
    claim.numeric_check = 'not_checked_no_quote';
    return;
  }
  const tokens = numericTokens(claim.evidence_quote);
  const results = targets.map((t) => {
    const hit = literalMatches(t.target, tokens);
    return { field: t.field, target: t.target, matched: hit !== undefined, hit: hit === undefined ? null : hit };
  });
  const matched = results.filter((r) => r.matched);
  const missing = results.filter((r) => !r.matched);
  claim.numeric_detail = [
    matched.length ? `matched=${matched.map((r) => `${r.field}:${fmtNum(r.target)}≈${fmtNum(r.hit)}`).join('|')}` : '',
    missing.length ? `not_literal=${missing.map((r) => `${r.field}:${fmtNum(r.target)}`).join('|')}` : '',
  ].filter(Boolean).join('; ');
  if (missing.length === 0) claim.numeric_check = 'supported_literal';
  else if (matched.length > 0) {
    addIssue(claim, 'warning', `some_numbers_not_literal:${missing.map((r) => r.field).join(',')}`);
    claim.numeric_check = 'partial_literal';
  } else {
    addIssue(claim, 'warning', `numeric_literal_not_found:${missing.map((r) => r.field).join(',')}`);
    claim.numeric_check = 'literal_not_found';
  }
}
function finishClaim(claim) {
  const errors = claim.issues.filter((i) => i.severity === 'error');
  const warnings = claim.issues.filter((i) => i.severity === 'warning');
  claim.status = errors.length ? 'fail' : (warnings.length ? 'warn' : 'pass');
  claim.severity = errors.length ? 'error' : (warnings.length ? 'warning' : 'info');
  claim.issues = claim.issues.map((i) => i.code).join('; ');
  return claim;
}
function fieldTargets(row, fields, skip = new Set()) {
  const out = [];
  for (const f of fields) {
    if (skip.has(f)) continue;
    const n = numericValue(row[f]);
    if (n !== null) out.push({ field: f, target: n });
  }
  return out;
}
function noteCounts(rows) {
  const map = new Map();
  for (const r of rows) map.set(r, (map.get(r) || 0) + 1);
  return [...map.entries()].filter(([id, n]) => id && n > 1).map(([id, n]) => `${id}×${n}`);
}
function buildPagesIndex(result, pagesByDoc) {
  const index = new Map();
  const put = (key, pages) => {
    if (!key || !Array.isArray(pages) || !pages.length) return;
    const k = String(key).toLowerCase();
    if (!index.has(k)) index.set(k, pages);
  };
  if (pagesByDoc && typeof pagesByDoc.get === 'function') {
    for (const [key, pages] of pagesByDoc.entries()) {
      put(key, pages);
      const doc = (result.docs || []).find((d) => d.key === key);
      if (doc) {
        put(doc.doi, pages);
        put(doc.source_id, pages);
        put(doc.file || doc.source_file, pages);
        if (doc.file || doc.source_file) put(path.basename(doc.file || doc.source_file), pages);
      }
    }
  }
  return index;
}
function createPagesResolver(result, pagesIndex) {
  const obsById = new Map((result.observations || []).map((o) => [o.observation_id, o]));
  const sampleById = new Map((result.samples || []).map((s) => [s.sample_id, s]));
  return (row, kind) => {
    const keys = [];
    if (kind === 'observation') keys.push(row.source_id);
    if (row.source_id) keys.push(row.source_id);
    if (row.doc_key) keys.push(row.doc_key);
    if (kind !== 'observation' && row.observation_id) {
      const o = obsById.get(row.observation_id);
      if (o) keys.push(o.source_id);
    }
    if (row.sample_id) {
      const s = sampleById.get(row.sample_id);
      if (s) {
        keys.push(s.doi, s.source_id, s.file || s.source_file);
        if (s.file || s.source_file) keys.push(path.basename(s.file || s.source_file));
      }
    }
    keys.push(row.doi, row.source_id, row.source_file);
    for (const k of keys) {
      if (!k) continue;
      const pages = pagesIndex.get(String(k).toLowerCase());
      if (pages) return pages;
    }
    return null;
  };
}

/**
 * Audit a batch result in memory. pagesByDoc (Map keyed by document key) is
 * optional; without it the report explicitly degrades to consistency and
 * stored-flag checks. The returned object includes compact-report fields plus
 * the per-claim `ledger` rows.
 */
export function auditBatch(result, opts = {}) {
  const pagesIndex = buildPagesIndex(result, opts.pagesByDoc);
  const pagesResolver = createPagesResolver(result, pagesIndex);
  const ledger = [];
  const findings = [];
  const addFinding = (code, severity, claim_type, entity_id, message) => {
    findings.push({ code, severity, claim_type, entity_id: entity_id ?? '', message });
  };
  const samples = Array.isArray(result.samples) ? result.samples : [];
  const observations = Array.isArray(result.observations) ? result.observations : [];
  const probeRows = Array.isArray(result.probeConditions) ? result.probeConditions : [];
  const testRows = Array.isArray(result.testConditions) ? result.testConditions : [];
  const compRows = Array.isArray(result.components) ? result.components : [];
  const stepRows = Array.isArray(result.processSteps) ? result.processSteps : [];
  const contextRows = Array.isArray(result.formulationContext) ? result.formulationContext : [];

  const recheck = (claim, row, kind, numericTargets = null, figureRead = false) => {
    const ev = evidenceForClaim(row, kind);
    claim.evidence_quote = safeText(ev.quote);
    claim.quote_present = claim.evidence_quote.trim().length > 0;
    claim.stored_page = ev.page ?? '';
    claim.stored_verified = truthyFlag(ev.verified);
    const pages = pagesResolver(row, kind);
    auditEvidence(claim, pages);
    if (figureRead) claim.numeric_check = 'not_applicable_figure_read';
    else if (!claim.quote_present) claim.numeric_check = 'not_checked_no_quote';
    else if (!numericTargets || numericTargets.length === 0) claim.numeric_check = 'not_applicable';
    else auditNumeric(claim, numericTargets);
    claim.consistency_check = pages && pages.length ? 'pages_available' : 'stored_flags_only';
    ledger.push(finishClaim(claim));
  };

  for (const o of observations) {
    const targets = [];
    const vo = numericValue(o.value_original);
    const vs = numericValue(o.value_standard);
    if (vo !== null) targets.push({ field: 'value_original', target: vo });
    if (vs !== null) targets.push({ field: 'value_standard', target: vs });
    const claim = makeClaim({
      claim_id: `OBS:${o.observation_id ?? ''}`, claim_type: 'observation', entity_id: o.observation_id,
      row: o, property_or_field: o.property, issues: [],
    });
    recheck(claim, o, 'observation', targets, isFigureReadObservation(o));
  }

  const obsById = new Map(observations.map((o) => [o.observation_id, o]));
  for (const r of probeRows) {
    const skip = new Set();
    if (safeText(r.contact_force_source).includes('derived')) skip.add('contact_force_N');
    if (safeText(r.contact_pressure_source).includes('derived')) skip.add('contact_pressure_kPa');
    // The probe schema stores a nominal circular area computed from a flat
    // cylindrical probe's diameter, so it is a derived quantity even without
    // a separate source flag. Geometry consistency is checked below.
    if (safeText(r.probe_shape).toLowerCase() === 'flat_cylindrical' && numericValue(r.probe_diameter_mm) > 0) skip.add('probe_area_mm2');
    const targets = fieldTargets(r, ['probe_diameter_mm', 'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa', 'contact_time_s', 'separation_speed_mm_s', 'test_temperature_C'], skip);
    const claim = makeClaim({
      claim_id: `PROBE:${r.observation_id ?? ''}`, claim_type: 'probe_condition', entity_id: r.observation_id,
      row: r, property_or_field: r.property, issues: [],
    });
    recheck(claim, r, 'probe_condition', targets, false);
  }

  for (const r of testRows) {
    const skip = new Set();
    if (safeText(r.lap_joint_area_source).includes('derived')) skip.add('lap_joint_area_mm2');
    if (safeText(r.static_shear_load_source).includes('reported_mass')) skip.add('static_shear_load_N');
    if (safeText(r.contact_force_source).includes('derived')) skip.add('contact_force_N');
    if (safeText(r.contact_pressure_source).includes('derived')) skip.add('contact_pressure_kPa');
    if (safeText(r.probe_shape).toLowerCase() === 'flat_cylindrical' && numericValue(r.probe_diameter_mm) > 0) skip.add('probe_area_mm2');
    const targets = fieldTargets(r, TEST_NUMERIC, skip);
    const claim = makeClaim({
      claim_id: `TEST:${r.observation_id ?? ''}`, claim_type: 'test_condition', entity_id: r.observation_id,
      row: r, property_or_field: [r.test_type, r.property].filter(Boolean).join(' / '), issues: [],
    });
    // The unified test_conditions table has one row per observation even when the source
    // reports no covariates. Such a blank row is a valid "not reported", not a missing quote.
    const hasTextualCondition = ['probe_material', 'probe_shape', 'static_shear_load_source', 'lap_joint_area_source'].some((f) => {
      const text = safeText(r[f]).trim().toLowerCase();
      return text !== '' && !(f === 'probe_shape' && text === 'unknown');
    });
    if (targets.length === 0 && !hasTextualCondition) {
      claim.match_level = 'not_applicable';
      claim.numeric_check = 'not_applicable';
      claim.consistency_check = 'no_condition_reported';
      ledger.push(finishClaim(claim));
      continue;
    }
    recheck(claim, r, 'test_condition', targets, false);
  }

  for (const r of stepRows) {
    const targets = fieldTargets(r, PROCESS_NUMERIC);
    const claim = makeClaim({
      claim_id: `STEP:${r.sample_id ?? ''}:${r.step_index ?? ''}`, claim_type: 'process_step',
      entity_id: `${r.sample_id ?? ''}:${r.step_index ?? ''}`, row: r,
      property_or_field: [r.step_type, r.operation].filter(Boolean).join(' / '), issues: [],
    });
    recheck(claim, r, 'process_step', targets, false);
  }

  for (const r of contextRows) {
    const targets = [];
    const v = numericValue(r.value_numeric);
    if (v !== null) targets.push({ field: 'value_numeric', target: v });
    const claim = makeClaim({
      claim_id: `CTX:${r.sample_id ?? ''}:${r.context_index ?? ''}`, claim_type: 'formulation_context',
      entity_id: `${r.sample_id ?? ''}:${r.context_index ?? ''}`, row: r, property_or_field: r.property, issues: [],
    });
    recheck(claim, r, 'formulation_context', targets, false);
  }

  // --- referential / uniqueness checks ---
  const sampleIds = new Set(samples.map((s) => s.sample_id).filter(Boolean));
  const obsIds = new Set(observations.map((o) => o.observation_id).filter(Boolean));
  for (const s of noteCounts(samples.map((s) => s.sample_id))) addFinding('duplicate_sample_id', 'error', 'samples', s, `样品编号重复：${s}`);
  for (const s of noteCounts(observations.map((o) => o.observation_id))) addFinding('duplicate_observation_id', 'error', 'observations', s, `观测编号重复：${s}`);
  for (const o of observations) {
    if (!sampleIds.has(o.sample_id)) addFinding('orphan_observation', 'error', 'observation', o.observation_id, `观测 ${o.observation_id} 指向不存在的样品 ${o.sample_id}`);
  }
  for (const [rows, label] of [[probeRows, 'probe_condition'], [testRows, 'test_condition']]) {
    for (const id of noteCounts(rows.map((r) => r.observation_id))) addFinding(`duplicate_${label}_id`, 'error', label, id, `${label} 对同一观测重复出现：${id}`);
    for (const r of rows) {
      if (!obsIds.has(r.observation_id)) addFinding(`orphan_${label}`, 'error', label, r.observation_id, `${label} 指向不存在的观测 ${r.observation_id}`);
    }
  }
  for (const [rows, label] of [[compRows, 'component'], [stepRows, 'process_step'], [contextRows, 'formulation_context']]) {
    for (const r of rows) {
      if (!sampleIds.has(r.sample_id)) addFinding(`orphan_${label}`, 'error', label, r.sample_id, `${label} 指向不存在的样品 ${r.sample_id}`);
    }
  }
  for (const id of noteCounts(stepRows.map((r) => `${r.sample_id}:${r.step_index}`))) addFinding('duplicate_process_step', 'error', 'process_step', id, `工艺步骤复合键重复：${id}`);
  for (const id of noteCounts(contextRows.map((r) => `${r.sample_id}:${r.context_index}`))) addFinding('duplicate_formulation_context', 'error', 'formulation_context', id, `配方上下文复合键重复：${id}`);

  // --- one-to-one test conditions and sample child counts ---
  if (Array.isArray(result.testConditions)) {
    const testByObs = new Map();
    for (const r of testRows) testByObs.set(r.observation_id, (testByObs.get(r.observation_id) || 0) + 1);
    for (const o of observations) {
      if (!(testByObs.get(o.observation_id) > 0)) addFinding('missing_test_condition_row', 'error', 'observation', o.observation_id, `观测 ${o.observation_id} 缺少统一测试条件行`);
    }
    for (const r of testRows) {
      const o = obsById.get(r.observation_id);
      if (!o) continue;
      const isProbe = /^probe_tack(_N)?$/.test(safeText(o.property));
      const isRollingBall = ['rolling_ball_tack', 'rolling_ball_number', 'tack_ball'].includes(o.property);
      const expectedType = isProbe ? 'probe_tack' : (o.property === 'loop_tack' ? 'loop_tack' : (isRollingBall ? 'rolling_ball' : ((o.property === 'peel_180' || o.property === 'peel_90') ? 'peel' : 'static_shear')));
      if (r.test_type && r.test_type !== expectedType) addFinding('test_type_mismatch', 'error', 'test_condition', r.observation_id, `测试条件类型 ${r.test_type} 与观测性能 ${o.property} 不一致`);
      if (r.property && r.property !== o.property) addFinding('test_property_mismatch', 'error', 'test_condition', r.observation_id, `测试条件性能 ${r.property} 与观测 ${o.property} 不一致`);
    }
    for (const r of probeRows) {
      const o = obsById.get(r.observation_id);
      if (o && !/^probe_tack(_N)?$/.test(safeText(o.property))) addFinding('probe_condition_on_nonprobe_observation', 'error', 'probe_condition', r.observation_id, `探针条件挂在非探针初粘观测 ${r.observation_id} 上`);
    }
  }
  const compCount = new Map();
  const stepCount = new Map();
  const ctxCount = new Map();
  for (const r of compRows) compCount.set(r.sample_id, (compCount.get(r.sample_id) || 0) + 1);
  for (const r of stepRows) stepCount.set(r.sample_id, (stepCount.get(r.sample_id) || 0) + 1);
  for (const r of contextRows) ctxCount.set(r.sample_id, (ctxCount.get(r.sample_id) || 0) + 1);
  for (const s of samples) {
    for (const [field, map, label] of [
      ['component_count', compCount, '组分'], ['process_step_count', stepCount, '工艺步骤'], ['formulation_context_count', ctxCount, '配方上下文'],
    ]) {
      if (!(field in s)) continue;
      const declared = numericValue(s[field]);
      const actual = map.get(s.sample_id) || 0;
      if (declared !== null && declared !== actual) addFinding('sample_child_count_mismatch', 'error', label, s.sample_id, `样品 ${s.sample_id} 的 ${field}=${declared}，但 ${label} 长表实际 ${actual} 行`);
    }
  }

  // --- numerical / geometry consistency of structured conditions ---
  for (const r of testRows) {
    for (const f of POSITIVE_TEST_NUMERIC) {
      const n = numericValue(r[f]);
      if (n !== null && n <= 0) addFinding('nonpositive_condition_value', 'error', 'test_condition', r.observation_id, `观测 ${r.observation_id} 的 ${f} 应大于 0，实际 ${n}`);
    }
  }
  for (const r of probeRows) {
    for (const f of ['probe_diameter_mm', 'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa', 'contact_time_s', 'separation_speed_mm_s']) {
      const n = numericValue(r[f]);
      if (n !== null && n <= 0) addFinding('nonpositive_probe_value', 'error', 'probe_condition', r.observation_id, `探针条件 ${r.observation_id} 的 ${f} 应大于 0，实际 ${n}`);
    }
  }
  const checkProbeGeometry = (r, kind) => {
    const shape = safeText(r.probe_shape).toLowerCase();
    const diameter = numericValue(r.probe_diameter_mm);
    const area = numericValue(r.probe_area_mm2);
    const force = numericValue(r.contact_force_N);
    const pressure = numericValue(r.contact_pressure_kPa);
    const derivedForce = safeText(r.contact_force_source).includes('derived');
    const derivedPressure = safeText(r.contact_pressure_source).includes('derived');
    if (shape === 'flat_cylindrical' && diameter !== null && diameter > 0) {
      const expectedArea = Math.PI * diameter * diameter / 4;
      if (area !== null && area > 0 && relDiff(area, expectedArea) > 0.05) {
        addFinding('probe_area_inconsistent', 'error', kind, r.observation_id, `观测 ${r.observation_id} 的探针面积 ${area} mm² 与直径 ${diameter} mm 的圆面积 ${expectedArea.toFixed(4)} mm² 相差超过 5%`);
      }
      if (area !== null && area > 0 && force !== null && pressure !== null) {
        const expectedPressure = force / area * 1000;
        if (relDiff(pressure, expectedPressure) > 0.05) addFinding('probe_pressure_inconsistent', 'error', kind, r.observation_id, `观测 ${r.observation_id} 的接触压力 ${pressure} kPa 与接触力/面积 ${expectedPressure.toFixed(3)} kPa 相差超过 5%`);
      }
    } else if (shape && shape !== 'flat_cylindrical' && (derivedForce || derivedPressure)) {
      addFinding('geometry_derivation_on_nonflat_probe', 'error', kind, r.observation_id, `观测 ${r.observation_id} 的探针形状为 ${shape}，却用平头圆柱几何推导力或压力`);
    }
    if (derivedPressure && !(force !== null && force > 0 && area !== null && area > 0)) {
      addFinding('derived_pressure_missing_inputs', 'error', kind, r.observation_id, `观测 ${r.observation_id} 的压力标记为推导值，但接触力或面积缺失/非正`);
    }
  };
  for (const r of testRows) checkProbeGeometry(r, 'test_condition');
  for (const r of probeRows) checkProbeGeometry(r, 'probe_condition');
  for (const r of testRows) {
    const w = numericValue(r.lap_joint_width_mm);
    const l = numericValue(r.lap_joint_length_mm);
    const a = numericValue(r.lap_joint_area_mm2);
    if (r.test_type === 'static_shear') {
      for (const f of ['lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2', 'static_shear_load_N']) {
        const n = numericValue(r[f]);
        if (n !== null && n <= 0) addFinding('nonpositive_static_shear_value', 'error', 'test_condition', r.observation_id, `静态剪切条件 ${r.observation_id} 的 ${f} 应大于 0，实际 ${n}`);
      }
      if (w !== null && l !== null && a !== null && w > 0 && l > 0 && a > 0) {
        const expected = w * l;
        if (relDiff(a, expected) > 0.05) addFinding('lap_area_inconsistent', 'error', 'test_condition', r.observation_id, `观测 ${r.observation_id} 的搭接面积 ${a} mm² 与宽×长 ${expected} mm² 相差超过 5%`);
      }
      if (safeText(r.lap_joint_area_source).includes('derived') && !(w !== null && w > 0 && l !== null && l > 0)) {
        addFinding('derived_lap_area_missing_inputs', 'error', 'test_condition', r.observation_id, `观测 ${r.observation_id} 的搭接面积标记为推导值，但宽度或长度缺失/非正`);
      }
    }
  }

  for (const o of observations) {
    if (numericValue(o.value_standard) === null) addFinding('standard_value_missing', 'warning', 'observation', o.observation_id, `观测 ${o.observation_id} 缺少规范数值 value_standard（原文可能未给单一明确数值）`);
  }

  const countsByStatus = { pass: 0, warn: 0, fail: 0 };
  const countsByType = {};
  for (const r of ledger) {
    countsByStatus[r.status] += 1;
    if (!countsByType[r.claim_type]) countsByType[r.claim_type] = { total: 0, pass: 0, warn: 0, fail: 0 };
    countsByType[r.claim_type].total += 1;
    countsByType[r.claim_type][r.status] += 1;
  }
  const findingErrors = findings.filter((f) => f.severity === 'error').length;
  const findingWarnings = findings.filter((f) => f.severity === 'warning').length;
  const errors = countsByStatus.fail + findingErrors;
  const warnings = countsByStatus.warn + findingWarnings;
  const gate = errors > 0 ? AUDIT_GATES.REVIEW : (warnings > 0 ? AUDIT_GATES.WARN : AUDIT_GATES.PASS);
  let availableDocs = 0;
  for (const d of result.docs || []) {
    if (pagesIndex.get(String(d.key).toLowerCase())) availableDocs += 1;
  }
  const basis = availableDocs > 0 ? (availableDocs === (result.docs || []).length ? 'page_text_rechecked' : 'mixed_page_text_and_stored_flags') : 'stored_flags_only';
  const report = {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    batchId: result.batchId || '',
    generatedAt: opts.now || fmtDate(),
    basis,
    documentsWithSuppliedPages: availableDocs,
    documentsInBatch: (result.docs || []).length,
    limitations: [
      'Deterministic lexical/structural audit only; not a semantic truth or experimental validity judgment.',
      'Exact/weak matches use normalized text; punctuation, spacing, dashes and quote glyphs are ignored.',
      'Numeric support checks literal presence in the stored quote (within 2% relative tolerance), not that the number plays the claimed role; normalized/derived units may legitimately be absent.',
      'Geometry checks cover flat-cylindrical probe area/pressure and static-shear lap area; only structural/referential consistency is checked elsewhere.',
      'When page text was not available, match_level is not_rechecked and stored flags are not independently re-verified.',
    ],
    summary: {
      gate, errors, warnings, ledgerRows: ledger.length, claims: countsByStatus,
      batchFindings: { errors: findingErrors, warnings: findingWarnings, total: findings.length }, byClaimType: countsByType,
    },
    findings,
  };
  return { ...report, ledger };
}

export function compactAudit(audit) {
  if (!audit) return null;
  const { ledger: _ledger, ...compact } = audit;
  return compact;
}

export function buildAuditMarkdown(audit) {
  const s = audit.summary || {};
  const gateLabel = {
    [AUDIT_GATES.PASS]: 'pass（未发现审计问题）',
    [AUDIT_GATES.WARN]: 'pass_with_warnings（有告警，建议人工复核）',
    [AUDIT_GATES.REVIEW]: 'review_required（有错误，需复核/修正）',
  }[s.gate] || s.gate;
  const lines = [];
  lines.push('# 证据与一致性审计报告', '');
  lines.push(`- **批次**：${audit.batchId || '-'}`);
  lines.push(`- **审计 schema**：${audit.schemaVersion}`);
  lines.push(`- **生成时间**：${audit.generatedAt}`);
  lines.push(`- **检查依据**：${audit.basis}（${audit.documentsWithSuppliedPages}/${audit.documentsInBatch} 份文档带页文本；无页文本时只复查存储标记，不宣称重新核对原文）`);
  lines.push(`- **审计结论**：**${gateLabel}**`);
  lines.push(`- **错误 ${s.errors ?? 0} · 告警 ${s.warnings ?? 0} · 证据台账 ${s.ledgerRows ?? 0} 行**`, '');
  lines.push('> 这不是对“论文结论正确”的认证，也不是语义判断。本审计只做确定性的词法/结构检查：核对引文能否在给定页文本中定位、数值是否字面出现在引文中，以及编号/引用完整性、计数和几何一致性。即使通过，仍需研究者核对数值究竟对应哪个样品、单位、温度和测试条件。', '');
  lines.push('## 1. 逐条证据台账', '', '| 指标 | 数量 |', '|---|---:|');
  lines.push(`| pass | ${s.claims?.pass ?? 0} |`);
  lines.push(`| warn | ${s.claims?.warn ?? 0} |`);
  lines.push(`| fail | ${s.claims?.fail ?? 0} |`);
  lines.push(`| 批次级 findings（错误/告警） | ${s.batchFindings?.errors ?? 0} / ${s.batchFindings?.warnings ?? 0} |`, '');
  lines.push('| claim_type | 总数 | pass | warn | fail |', '|---|---:|---:|---:|---:|');
  for (const [type, c] of Object.entries(s.byClaimType || {})) lines.push(`| ${type} | ${c.total} | ${c.pass} | ${c.warn} | ${c.fail} |`);
  lines.push('', '逐条引文与数值检查见 `evidence_ledger.csv`；机器可读结果见 `audit_report.json`。', '');
  lines.push('**判读规则**：`exact_normalized` 表示忽略大小写/空白/破折号/引号及标点后，引文是某页文本的连续片段；`weak_quote_match` 只有部分词重合，永远不算通过；`miss` 表示在提供的页文本中找不到引文；`not_rechecked` 表示当时没有页文本可用于定位。数值 `supported_literal` 只说明数字在引文里字面出现，`partial_literal`/`literal_not_found` 可能来自单位换算或派生量，也可能来自抽取错误，须人工判断。`figure_read` 的估读观测豁免数值字面检查。', '');
  lines.push('## 2. 批次级一致性问题', '');
  if (!audit.findings?.length) lines.push('未发现批次级一致性问题。');
  else {
    lines.push('| 级别 | 代码 | 对象 | 说明 |', '|---|---|---|---|');
    for (const f of audit.findings) lines.push(`| ${f.severity} | ${f.code} | ${f.claim_type}:${String(f.entity_id).replaceAll('|', '/')} | ${String(f.message).replaceAll('|', '/')} |`);
  }
  lines.push('', '## 3. 局限与使用建议', '');
  for (const l of audit.limitations || []) lines.push(`- ${l}`);
  lines.push('- 建议处理顺序：先看 `fail` 条目及 `review_required` 的批次级错误，再看 `warn`；任何用于建模或进入金标准库的值仍应回溯原文与实验条件。');
  lines.push('- 本审计不修改抽取值、金标准、Zotero 或历史批次；它只是给当前批次附加一份可复查的证据质量记录。', '');
  return lines.join('\n');
}
