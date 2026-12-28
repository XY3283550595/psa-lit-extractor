import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditBatch, compactAudit, buildAuditMarkdown, classifyEvidenceQuote, numericTokens,
  AUDIT_SCHEMA_VERSION, AUDIT_GATES, EVIDENCE_LEDGER_COLUMNS,
} from '../src/audit.js';
import { writeBatchFiles, deriveTestConditionRows, BATCH_FILES } from '../src/export.js';
import { parseCsv, PLUGIN_VERSION, BUILD_MARK } from '../src/util.js';
import { apply } from '../index.js';

function csvRows(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

const PAGE_1 = [
  'The probe tack stress was 120 kPa.',
  'The flat cylindrical probe (5 mm diameter) contacted at 0.5 N for 1 s, separated at 10 mm/s at 25 °C.',
  'The coating was dried at 120 °C for 300 s.',
  'The solids content was 45 wt%.',
].join(' ');

function fixture(overrides = {}) {
  const batchId = overrides.batchId || 'AUDIT-1';
  const area = Math.round(Math.PI * 25 / 4 * 1e6) / 1e6;
  const pressure = Math.round(0.5 / (Math.PI * 25 / 4) * 1000 * 1e6) / 1e6;
  const raw = {
    batchId, createdAt: '2026-12-28 00:00:00', status: 'done', pluginVersion: PLUGIN_VERSION, buildMark: BUILD_MARK,
    docs: [{
      key: '01-doc', title: 'Audit fixture', doi: '10.1000/audit', year: 2026, source: 'local_pdf', source_type: 'journal',
      file: 'doc.pdf', status: 'done', numPages: 2, samples: [], observations: [], errors: [], durationMs: 1,
      pluginVersion: PLUGIN_VERSION,
    }],
    samples: [{
      batch_id: batchId, sample_id: 'F001', sample_label: 'A1', doi: '10.1000/audit', title: 'Audit fixture',
      component_count: 1, process_step_count: 1, formulation_context_count: 1, evidence_verified: true,
    }],
    components: [{
      sample_id: 'F001', component_index: 1, name: 'Butyl acrylate', role: 'monomer', amount_value: 30,
      amount_text: '30 g', unit: 'g', basis: 'total monomer', note: '',
    }],
    observations: [{
      batch_id: batchId, observation_id: 'O001', sample_id: 'F001', sample_label: 'A1', doi: '10.1000/audit',
      source_id: '01-doc', property: 'probe_tack', value_original: 120, unit_original: 'kPa',
      value_standard: 120, unit_standard: 'kPa', test_temperature_C: 25, page: 1,
      evidence_quote: 'The probe tack stress was 120 kPa.', evidence_verified: true, is_estimated: false, quality_flag: '',
    }],
    probeConditions: [{
      batch_id: batchId, observation_id: 'O001', sample_id: 'F001', sample_label: 'A1', doi: '10.1000/audit',
      property: 'probe_tack', probe_material: 'stainless steel', probe_shape: 'flat_cylindrical', probe_diameter_mm: 5,
      probe_area_mm2: area, contact_force_N: 0.5, contact_force_source: 'reported', contact_pressure_kPa: pressure,
      contact_pressure_source: 'derived_flat_probe', contact_time_s: 1, separation_speed_mm_s: 10, test_temperature_C: 25,
      probe_condition_quote: 'The flat cylindrical probe (5 mm diameter) contacted at 0.5 N for 1 s, separated at 10 mm/s at 25 °C.',
      probe_condition_page: 1, probe_condition_verified: true, notes: '',
    }],
    processSteps: [{
      batch_id: batchId, sample_id: 'F001', step_index: 1, step_type: 'drying', operation: 'Dry coating',
      temperature_C: 120, time_s: 300, heating_rate_C_min: null, pressure_kPa: null, relative_humidity_pct: null,
      uv_dose_mJ_cm2: null, uv_wavelength_nm: null, coating_speed_m_min: null, coating_thickness_um: null, atmosphere: '',
      evidence_quote: 'The coating was dried at 120 °C for 300 s.', evidence_page: 1, evidence_verified: true,
    }],
    formulationContext: [{
      batch_id: batchId, sample_id: 'F001', context_index: 1, property: 'solids_content', value_text: '45 wt%',
      value_numeric: 45, unit: 'wt%', basis: 'total mass', evidence_quote: 'The solids content was 45 wt%.',
      evidence_page: 1, evidence_verified: true,
    }],
  };
  const withOverrides = { ...raw, ...overrides };
  if (!withOverrides.testConditions) withOverrides.testConditions = deriveTestConditionRows(withOverrides);
  return withOverrides;
}

function pagesMap() {
  return new Map([['01-doc', [{ page: 1, text: PAGE_1 }, { page: 2, text: 'Unrelated appendix text.' }]]]);
}

test('audit: numeric literals handle separators, decimals and scientific notation', () => {
  assert.deepEqual(numericTokens('25 °C; 1.2 × 10^-3 Pa; 1.2×10⁻³; 1.2e-3; 10,000 kPa; 0.000525 Pa s; 295–302 K'),
    [25, 0.0012, 0.0012, 0.0012, 10000, 0.000525, 295, 302]);
});

test('audit: normalized quote matching prefers the claimed page and never promotes weak/missing matches', () => {
  const pages = [
    { page: 1, text: 'Viscosity was measured at 25 °C. The film’s tack was high.' },
    { page: 2, text: 'A different sentence about drying.' },
  ];
  assert.equal(classifyEvidenceQuote('The film\'s tack was high.', pages, 1).level, 'exact_normalized');
  const moved = classifyEvidenceQuote('Viscosity was measured at 25 °C.', pages, 2);
  assert.equal(moved.level, 'exact_normalized');
  assert.equal(moved.found_page, 1);
  const weak = classifyEvidenceQuote('Viscosity was measured at 25 °C and then the sample exploded.', pages, 1);
  assert.notEqual(weak.level, 'exact_normalized');
  assert.notEqual(weak.level, 'miss');
  assert.equal(classifyEvidenceQuote('This sentence is absent from both pages.', pages, 1).level, 'miss');
  assert.equal(classifyEvidenceQuote('', pages, 1).level, 'missing');
  assert.equal(classifyEvidenceQuote('anything', null, 1).level, 'not_rechecked');
});

test('audit: writeBatchFiles emits ledger/report artifacts, compact result summary and updated notes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-audit-'));
  try {
    const out = path.join(root, 'AUDIT-1');
    const res = fixture();
    const w = writeBatchFiles(out, res, () => {}, { pagesByDoc: pagesMap() });
    assert.equal(w.counts.auditGate, 'pass');
    assert.equal(w.counts.auditErrors, 0);
    assert.equal(w.counts.auditWarnings, 0);
    assert.equal(w.counts.auditLedgerRows, 5);
    for (const f of [BATCH_FILES.auditLedger, BATCH_FILES.auditReport, BATCH_FILES.auditMarkdown]) {
      assert.ok(w.files.includes(f));
      assert.ok(fs.existsSync(path.join(out, f)));
    }
    const rows = csvRows(path.join(out, BATCH_FILES.auditLedger));
    assert.deepEqual(Object.keys(rows[0]), EVIDENCE_LEDGER_COLUMNS);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map((r) => r.claim_type), ['observation', 'probe_condition', 'test_condition', 'process_step', 'formulation_context']);
    assert.ok(rows.every((r) => r.status === 'pass' && r.match_level === 'exact_normalized'));
    assert.equal(rows[0].numeric_check, 'supported_literal');
    assert.equal(rows[1].numeric_check, 'supported_literal');
    const report = JSON.parse(fs.readFileSync(path.join(out, BATCH_FILES.auditReport), 'utf8'));
    assert.equal(report.schemaVersion, AUDIT_SCHEMA_VERSION);
    assert.equal(report.basis, 'page_text_rechecked');
    assert.equal(report.summary.gate, AUDIT_GATES.PASS);
    assert.equal(report.ledger.length, 5);
    const md = fs.readFileSync(path.join(out, BATCH_FILES.auditMarkdown), 'utf8');
    assert.match(md, /证据与一致性审计报告/);
    assert.match(md, /pass（未发现审计问题）/);
    const json = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
    assert.equal(json.audit.schemaVersion, AUDIT_SCHEMA_VERSION);
    assert.equal(json.audit.basis, 'page_text_rechecked');
    assert.equal(Object.hasOwn(json.audit, 'ledger'), false, 'result.json embeds only the compact summary');
    const human = fs.readFileSync(path.join(out, BATCH_FILES.report), 'utf8');
    assert.match(human, /证据与一致性审计结论 \| \*\*pass\*\*/);
    const xlsx = fs.readFileSync(path.join(out, BATCH_FILES.xlsx(res.batchId)));
    assert.ok(xlsx.includes(Buffer.from('证据审计结论', 'utf8')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('audit: provenance conflicts, missing rows, count mismatches and geometry inconsistencies are gated', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-audit-bad-'));
  try {
    const out = path.join(root, 'BASE');
    const base = fixture({ batchId: 'BASE' });
    writeBatchFiles(out, base, () => {}, { pagesByDoc: pagesMap() });

    // Supplied pages, stored flag says verified but the quote is absent.
    const wrongQuote = structuredClone(base);
    wrongQuote.observations[0].evidence_quote = 'The appendix lists an unrelated calorimetry procedure.';
    const a1 = auditBatch(wrongQuote, { pagesByDoc: pagesMap() });
    assert.equal(a1.summary.gate, 'review_required');
    const c1 = a1.ledger.find((r) => r.claim_type === 'observation');
    assert.equal(c1.match_level, 'miss');
    assert.match(c1.issues, /quote_not_in_document/);
    assert.match(c1.issues, /stored_verified_conflict/);

    // Correct quote on the wrong stored page is a warning, and literal mismatch is only a warning.
    const moved = structuredClone(base);
    moved.observations[0].evidence_page = 2;
    moved.observations[0].value_original = 130;
    moved.observations[0].value_standard = 130;
    const a2 = auditBatch(moved, { pagesByDoc: pagesMap() });
    assert.equal(a2.summary.gate, 'pass_with_warnings');
    const c2 = a2.ledger.find((r) => r.claim_type === 'observation');
    assert.match(c2.issues, /page_moved:2->1/);
    assert.equal(c2.numeric_check, 'literal_not_found');
    assert.equal(c2.status, 'warn');

    // Probe geometry: reported area/pressure do not match diameter/force.
    const geom = structuredClone(base);
    geom.probeConditions[0].contact_pressure_kPa = 40;
    geom.probeConditions[0].contact_pressure_source = 'reported';
    geom.testConditions[0].contact_pressure_kPa = 40;
    geom.testConditions[0].contact_pressure_source = 'reported';
    const a3 = auditBatch(geom);
    const codes = a3.findings.map((f) => f.code);
    assert.ok(codes.includes('probe_pressure_inconsistent'));
    assert.equal(a3.summary.gate, 'review_required');

    // Referential / cardinality failures.
    const broken = structuredClone(base);
    broken.testConditions = [];
    broken.samples[0].process_step_count = 2;
    broken.observations.push({ ...broken.observations[0], observation_id: 'O002', sample_id: 'MISSING' });
    const a4 = auditBatch(broken);
    const codes4 = a4.findings.map((f) => f.code);
    assert.ok(codes4.includes('missing_test_condition_row'));
    assert.ok(codes4.includes('sample_child_count_mismatch'));
    assert.ok(codes4.includes('orphan_observation'));
    assert.equal(a4.summary.gate, 'review_required');

    // Derived pressure without force or area is structurally impossible.
    const missingInputs = structuredClone(base);
    missingInputs.probeConditions[0].probe_shape = 'unknown';
    missingInputs.probeConditions[0].probe_diameter_mm = null;
    missingInputs.probeConditions[0].probe_area_mm2 = null;
    missingInputs.probeConditions[0].contact_force_N = null;
    missingInputs.probeConditions[0].contact_pressure_source = 'derived_flat_probe';
    missingInputs.probeConditions[0].contact_pressure_kPa = 25;
    missingInputs.testConditions[0].probe_shape = 'unknown';
    missingInputs.testConditions[0].probe_diameter_mm = '';
    missingInputs.testConditions[0].probe_area_mm2 = '';
    missingInputs.testConditions[0].contact_force_N = '';
    missingInputs.testConditions[0].contact_pressure_source = 'derived_flat_probe';
    const a5 = auditBatch(missingInputs);
    const codes5 = a5.findings.map((f) => f.code);
    assert.ok(codes5.includes('geometry_derivation_on_nonflat_probe'));
    assert.ok(codes5.includes('derived_pressure_missing_inputs'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('audit: without page text the report is explicitly degraded and never claims re-verification', () => {
  const res = fixture();
  const a = auditBatch(res);
  assert.equal(a.basis, 'stored_flags_only');
  assert.equal(a.documentsWithSuppliedPages, 0);
  assert.equal(a.documentsInBatch, 1);
  assert.equal(a.ledger.length, 5);
  assert.ok(a.ledger.every((r) => r.match_level === 'not_rechecked' && r.consistency_check === 'stored_flags_only'));
  assert.ok(a.ledger.every((r) => r.audited_page === ''));
  assert.ok(a.limitations.some((l) => /not independently re-verified/i.test(l)));
  const compact = compactAudit(a);
  assert.equal(Object.hasOwn(compact, 'ledger'), false);
  assert.equal(compact.summary.ledgerRows, 5);
  const md = buildAuditMarkdown(a);
  assert.match(md, /无页文本时只复查存储标记，不宣称重新核对原文/);
});

test('audit: psa_audit is registered and re-audits a completed batch; no-PDF fallback keeps a prior full audit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-audit-tool-'));
  try {
    const res = fixture({ batchId: 'AUDIT-TOOL' });
    writeBatchFiles(path.join(root, 'AUDIT-TOOL'), res, () => {}, { pagesByDoc: pagesMap() });
    const registered = [];
    const ctx = {
      tools: { register: (tool) => { registered.push(tool); return () => {}; } },
      effect: (fn) => fn(),
    };
    apply(ctx, { outputDir: root });
    const tool = registered.find((t) => t.name === 'psa_audit');
    assert.ok(tool, 'psa_audit must be registered');
    assert.ok(tool.description.includes('not a semantic truth'));
    const v = await tool.execute({ batch: 'AUDIT-TOOL', outputDir: root });
    assert.equal(v.error, undefined);
    assert.equal(v.audit.summary.gate, 'pass');
    assert.equal(v.pagesRechecked, 0, 'fixture doc.pdf does not exist on disk');
    assert.ok(v.notes.some((n) => n.includes('只复查存储标记')));
    assert.equal(v.audit.basis, 'page_text_rechecked', 'the existing page-audited report is preserved, not overwritten with a weaker basis');
    assert.ok(fs.existsSync(path.join(root, 'AUDIT-TOOL', BATCH_FILES.auditLedger)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
