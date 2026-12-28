import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeProcessSteps, normalizeProcessStep, normalizeFormulationContext, normalizeFormulationContextItem,
  verifyContextEvidence, PROCESS_STEP_COLUMNS, FORMULATION_CONTEXT_COLUMNS,
} from '../src/context.js';
import { assignIds } from '../src/extract.js';
import { BATCH_FILES, writeBatchFiles } from '../src/export.js';
import { parseCsv, PLUGIN_VERSION } from '../src/util.js';

function csvRows(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

test('process steps: controlled type, explicit numeric fields, dedupe and merge', () => {
  const steps = normalizeProcessSteps([
    { step_type: '聚合反应', operation: 'Mix monomers', temperature_C: '80', time_s: '2 h', pressure_kPa: '', evidence: '80 C', page: 2 },
    { type: 'bar coating', operation: 'Coat', coating_speed_m_min: 1.5, coating_thickness_um: 40, uv_dose_mJ_cm2: 1200, relative_humidity_pct: 50, atmosphere: 'air' },
    { step_type: 'mixing', operation: 'Mix monomers', temperature_C: 80, time_s: '7200', evidence: '80 C', page: 2 },
    { step_type: 'other', operation: 'misc' },
    { operation: '' }, // nothing reported -> dropped
  ]);
  assert.equal(steps.length, 4);
  assert.equal(steps[0].step_type, 'polymerization');
  assert.equal(steps[0].temperature_C, 80);
  assert.equal(steps[0].time_s, null, 'non-numeric "2 h" must stay empty (null), not 2');
  assert.equal(steps[0].pressure_kPa, null);
  // same type + operation + numeric fields + atmosphere -> one merged row
  assert.equal(steps.filter((s) => s.step_type === 'mixing').length, 1);
  const mixed = steps.find((s) => s.step_type === 'mixing');
  assert.equal(mixed.time_s, 7200);
  assert.equal(mixed.evidence_quote, '80 C');
  assert.equal(mixed.evidence_page, 2);
  assert.equal(steps[1].step_type, 'coating');
  assert.equal(steps[1].coating_speed_m_min, 1.5);
  assert.equal(steps[1].coating_thickness_um, 40);
  assert.equal(steps[1].uv_dose_mJ_cm2, 1200);
  assert.equal(steps[1].temperature_C, null);
  assert.equal(steps[2].step_type, 'mixing');
  assert.equal(steps[3].step_type, 'other');
  assert.equal(normalizeProcessStep(null), null);
  assert.equal(normalizeProcessStep({ operation: 'x', uv_wavelength_nm: 365 }).uv_wavelength_nm, 365);
});

test('formulation context: canonical units, text-only fallbacks and no invented numbers', () => {
  const items = normalizeFormulationContext([
    { property: '固含量', value: '45 wt%', basis: 'total' },
    { property: 'viscosity', value: '3500 cP', basis: '25 °C Brookfield' },
    { property: 'density', value: 1.05, unit: 'g/mL' },
    { property: 'molecular_weight', value: '80 kDa', basis: 'GPC' },
    { property: 'Tg', value: 300, unit: 'K' },
    { property: 'ph', value: 7.2 },
    { property: 'appearance', value: 'milky white liquid' },
    { property: 'mixing_ratio', value: 'A:B = 2:1' },
    { property: 'viscosity', value: '1000-2000 mPa·s' },
    { property: 'solids_content', value: '45 wt%', unit: 'wt%', basis: 'total' },
    { property: 'viscosity', value: '20 cSt' },
    { property: 'molecular_weight', value: '80 kDa', basis: 'GPC' },
    { property: 'custom_color', value: 'amber' },
    { property: 'appearance', value: '' },
  ]);
  const by = (p) => items.filter((i) => i.property === p);
  const solids = by('solids_content');
  assert.equal(solids.length, 1, 'duplicate solids entry merges');
  assert.equal(solids[0].value_numeric, 45);
  assert.equal(solids[0].unit, 'wt%');
  assert.equal(solids[0].value_text, '45 wt%');

  const visc = by('viscosity');
  assert.equal(visc.length, 3);
  assert.equal(visc[0].value_numeric, 3500);
  assert.equal(visc[0].unit, 'mPa·s');
  assert.equal(visc[0].basis, '25 °C Brookfield');
  assert.equal(visc[1].value_text, '1000-2000 mPa·s');
  assert.equal(visc[1].value_numeric, null);
  assert.equal(visc[2].value_text, '20 cSt');
  assert.equal(visc[2].value_numeric, null);
  assert.equal(visc[2].unit, 'cSt');

  assert.equal(by('density')[0].value_numeric, 1.05);
  assert.equal(by('density')[0].unit, 'g/cm3');
  const mw = by('molecular_weight');
  assert.equal(mw.length, 1);
  assert.equal(mw[0].value_numeric, 80000);
  assert.equal(mw[0].unit, 'g/mol');
  const tg = by('glass_transition_temperature_C')[0];
  assert.ok(Math.abs(tg.value_numeric - 26.85) < 1e-9);
  assert.equal(tg.unit, '°C');
  assert.equal(by('ph')[0].value_numeric, 7.2);
  assert.equal(by('appearance')[0].value_text, 'milky white liquid');
  assert.equal(by('appearance')[0].value_numeric, null);
  assert.equal(by('mixing_ratio')[0].value_numeric, null);
  const unknown = by('other');
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].value_text, 'amber');
  assert.ok(unknown[0].notes.includes('original property: custom_color'));

  // Unknown unit must not silently produce a canonical numeric value.
  const bad = normalizeFormulationContextItem({ property: 'viscosity', value: 20, unit: 'cSt' });
  assert.equal(bad.value_numeric, null);
  assert.equal(bad.unit, 'cSt');
  assert.ok(bad.notes.includes('unrecognized unit'));
  // Unit mismatch between explicit field and inline suffix is flagged, numeric still emitted when convertible.
  const mismatch = normalizeFormulationContextItem({ property: 'density', value: '1.05 kg/m3', unit: 'g/cm3' });
  assert.ok(mismatch.notes.includes('unit mismatch'));
  assert.equal(normalizeFormulationContextItem({ property: 'appearance' }), null);
});

test('evidence verification marks context rows and corrects page when quote is found elsewhere', () => {
  const sample = {
    page: 1,
    process_steps: [
      { step_type: 'drying', operation: 'Dry', temperature_C: 120, evidence_quote: 'dried at 120 C for 5 min', evidence_page: 1, evidence_verified: false },
      { step_type: 'curing', operation: 'UV cure', evidence_quote: 'fabricated quote not in paper', evidence_page: 2, evidence_verified: true },
      { step_type: 'mixing', operation: 'Mix', evidence_quote: '', evidence_page: 1, evidence_verified: true },
    ],
    formulation_context: [
      { property: 'solids_content', value_text: '45 wt%', evidence_quote: '45 wt% solids', evidence_page: 1, evidence_verified: false },
      { property: 'appearance', value_text: 'white', evidence_quote: 'clear film', evidence_page: 2, evidence_verified: false },
    ],
  };
  const pages = [
    { num: 1, text: 'We report a pressure-sensitive adhesive with 45 wt% solids.' },
    { num: 2, text: 'The wet film was dried at 120 C for 5 min. The cured film was transparent.' },
  ];
  verifyContextEvidence(sample, pages);
  assert.equal(sample.process_steps[0].evidence_verified, true);
  assert.equal(sample.process_steps[0].evidence_page, 2);
  assert.equal(sample.process_steps[1].evidence_verified, false);
  assert.equal(sample.process_steps[2].evidence_verified, false);
  assert.deepEqual(sample.formulation_context.map((c) => [c.evidence_verified, c.evidence_page]), [[true, 1], [false, 2]]);
});

test('extraction assignIds builds context rows with batch/sample ids and counts', () => {
  const result = {
    batchId: 'CTX-1', createdAt: '2026-12-25 12:00:00',
    docs: [{
      doi: '10.1000/ctx', key: 'ctx', status: 'done', source: 'local', year: 2026, title: 'ctx', file: 'ctx.pdf',
      samples: [{
        sample_label: 'PSA-1', sample_role: 'formulation', page: 1,
        process_steps: [
          { step_type: 'polymerization', operation: 'Polymerize', temperature_C: 80, time_s: 7200, evidence_quote: 'q', evidence_page: 1, evidence_verified: true },
          { step_type: 'coating', operation: 'Coat', coating_speed_m_min: 1.5, coating_thickness_um: 40 },
        ],
        formulation_context: [{ property: 'solids_content', value_text: '45 wt%', value_numeric: 45, unit: 'wt%', evidence_quote: 'q', evidence_page: 1, evidence_verified: true }],
      }],
      observations: [],
    }],
  };
  assignIds(result);
  assert.equal(result.samples.length, 1);
  assert.equal(result.samples[0].process_step_count, 2);
  assert.equal(result.samples[0].formulation_context_count, 1);
  assert.equal(result.processSteps.length, 2);
  assert.equal(result.processSteps[0].batch_id, 'CTX-1');
  assert.equal(result.processSteps[0].sample_id, 'F001');
  assert.equal(result.processSteps[0].step_index, 1);
  assert.equal(result.processSteps[0].temperature_C, 80);
  assert.equal(result.processSteps[1].step_index, 2);
  assert.equal(result.processSteps[1].coating_thickness_um, 40);
  assert.equal(result.processSteps[1].temperature_C, '');
  assert.equal(result.formulationContext.length, 1);
  assert.equal(result.formulationContext[0].sample_id, 'F001');
  assert.equal(result.formulationContext[0].value_numeric, 45);
});

test('batch export writes process_steps / formulation_context CSV, Excel sheets and SQLite tables; legacy batches get empty tables', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-context-export-'));
  try {
    const outDir = path.join(root, 'CTX-1');
    const res = {
      batchId: 'CTX-1', batchDir: outDir, status: 'done', createdAt: '2026-12-25 12:00:00', finishedAt: '2026-12-25 12:00:01',
      pluginVersion: PLUGIN_VERSION, buildMark: 'process-context-v1',
      docs: [{ key: 'doc1', doi: '10.1000/d', title: 'D', year: 2026, source: 'local', source_type: 'pdf', file: 'd.pdf', status: 'done', samples: [], observations: [], errors: [] }],
      samples: [{ sample_id: 'F001', sample_label: 'PSA-1', process_step_count: 1, formulation_context_count: 1 }],
      observations: [], components: [], probeConditions: [], testConditions: [],
      processSteps: [{
        batch_id: 'CTX-1', sample_id: 'F001', step_index: 1, step_type: 'drying', operation: 'Dry', temperature_C: 120, time_s: 300,
        heating_rate_C_min: '', pressure_kPa: '', relative_humidity_pct: '', uv_dose_mJ_cm2: '', uv_wavelength_nm: '',
        coating_speed_m_min: '', coating_thickness_um: '', atmosphere: 'air', evidence_quote: 'dried at 120 C', evidence_page: 2, evidence_verified: true, notes: '',
      }],
      formulationContext: [{
        batch_id: 'CTX-1', sample_id: 'F001', context_index: 1, property: 'solids_content', value_text: '45 wt%', value_numeric: 45, unit: 'wt%', basis: 'total',
        evidence_quote: '45 wt% solids', evidence_page: 1, evidence_verified: true, notes: '',
      }],
      errors: [], llm: {},
    };
    const w = writeBatchFiles(outDir, res, () => {});
    assert.equal(w.files.includes('process_steps.csv'), true);
    assert.equal(w.files.includes('formulation_context.csv'), true);
    assert.equal(w.counts.processSteps, 1);
    assert.equal(w.counts.verifiedProcessSteps, 1);
    assert.equal(w.counts.formulationContext, 1);
    assert.equal(w.counts.verifiedFormulationContext, 1);

    const psteps = csvRows(path.join(outDir, BATCH_FILES.processSteps));
    assert.equal(psteps.length, 1);
    assert.deepEqual(Object.keys(psteps[0]), PROCESS_STEP_COLUMNS);
    assert.equal(psteps[0].step_type, 'drying');
    assert.equal(psteps[0].temperature_C, '120');
    assert.equal(psteps[0].pressure_kPa, '');
    assert.equal(psteps[0].evidence_verified, 'true');
    const fctx = csvRows(path.join(outDir, BATCH_FILES.formulationContext));
    assert.equal(fctx.length, 1);
    assert.deepEqual(Object.keys(fctx[0]), FORMULATION_CONTEXT_COLUMNS);
    assert.equal(fctx[0].value_numeric, '45');
    assert.equal(fctx[0].unit, 'wt%');

    const samples = csvRows(path.join(outDir, BATCH_FILES.samples));
    assert.equal(samples[0].process_step_count, '1');
    assert.equal(samples[0].formulation_context_count, '1');

    const xlsx = fs.readFileSync(path.join(outDir, BATCH_FILES.xlsx('CTX-1')));
    for (const name of ['工艺步骤', '配方上下文', 'process_steps.csv', 'formulation_context.csv']) {
      assert.ok(xlsx.includes(Buffer.from(name, 'utf8')), `xlsx missing ${name}`);
    }
    const report = fs.readFileSync(path.join(outDir, BATCH_FILES.report), 'utf8');
    assert.ok(report.includes('结构化工艺步骤记录'));
    assert.ok(report.includes('结构化配方上下文记录'));

    const db = new DatabaseSync(path.join(outDir, BATCH_FILES.sqlite('CTX-1')), { readOnly: true });
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
      assert.ok(tables.includes('process_steps'));
      assert.ok(tables.includes('formulation_context'));
      const row = db.prepare('SELECT step_type, temperature_C, pressure_kPa, evidence_verified FROM process_steps').get();
      assert.equal(row.step_type, 'drying');
      assert.equal(row.temperature_C, 120);
      assert.ok(row.pressure_kPa === null || row.pressure_kPa === '');
      assert.equal(row.evidence_verified, 1);
      const ctx = db.prepare('SELECT property, value_numeric, unit, evidence_verified FROM formulation_context').get();
      assert.equal(ctx.property, 'solids_content');
      assert.equal(ctx.value_numeric, 45);
      assert.equal(ctx.unit, 'wt%');
      assert.equal(ctx.evidence_verified, 1);
    } finally { db.close(); }

    // Legacy batch (no context arrays): headers only, no invented rows, counts zero.
    const legacyDir = path.join(root, 'CTX-OLD');
    const legacy = {
      batchId: 'CTX-OLD', batchDir: legacyDir, status: 'done', createdAt: '2026-12-25 12:00:00',
      docs: [], samples: [], observations: [], errors: [],
    };
    const lw = writeBatchFiles(legacyDir, legacy, () => {});
    assert.equal(lw.counts.processSteps, 0);
    assert.equal(lw.counts.formulationContext, 0);
    assert.equal(csvRows(path.join(legacyDir, BATCH_FILES.processSteps)).length, 0);
    assert.equal(csvRows(path.join(legacyDir, BATCH_FILES.formulationContext)).length, 0);
    assert.deepEqual(parseCsv(fs.readFileSync(path.join(legacyDir, BATCH_FILES.processSteps), 'utf8'))[0], PROCESS_STEP_COLUMNS);
    assert.deepEqual(parseCsv(fs.readFileSync(path.join(legacyDir, BATCH_FILES.formulationContext), 'utf8'))[0], FORMULATION_CONTEXT_COLUMNS);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
