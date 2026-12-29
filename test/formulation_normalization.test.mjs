import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applyFormulationNormalization, COMPONENT_COLUMNS, COMPONENT_NORMALIZATION_COLUMNS, formulationColumns,
} from '../src/formulation.js';
import { assignIds } from '../src/extract.js';
import { BATCH_FILES, writeBatchFiles } from '../src/export.js';
import { buildDataset, writeDataset, DATASET_SCHEMA_VERSION } from '../src/dataset.js';
import { parseCsv, PLUGIN_VERSION, BUILD_MARK } from '../src/util.js';

function near(actual, expected, eps = 1e-12) {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);
}

function csvObjects(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

test('formulation normalization: complete coverage, raw fields preserved, input not mutated, idempotent', () => {
  const raw = [
    { name: 'BA', role: 'monomer', amount_value: 80, amount_text: '80 wt%', unit: 'wt.%', basis: 'total', note: 'main monomer' },
    { name: 'AA', role: 'monomer', amount_value: 20, amount_text: '20 wt%', unit: 'wt%', basis: 'Total', note: '' },
  ];
  const snapshot = JSON.stringify(raw);
  const out = applyFormulationNormalization(raw, 'F001');
  assert.equal(JSON.stringify(raw), snapshot, 'input objects must not be mutated');
  assert.equal(out.length, 2);
  near(out[0].normalized_fraction, 0.8);
  near(out[1].normalized_fraction, 0.2);
  near(out[0].normalized_fraction + out[1].normalized_fraction, 1);
  for (const r of out) {
    assert.equal(r.normalization_status, 'complete');
    assert.equal(r.normalization_type, 'wt_percent_share');
    assert.equal(r.normalization_group, 'F001:G1');
    assert.ok(r.normalization_note.includes('覆盖样品全部 2 个结构化组分'));
    assert.ok(r.normalization_note.includes('wt%'));
    for (const k of COMPONENT_NORMALIZATION_COLUMNS) assert.ok(Object.hasOwn(r, k), `missing derived column ${k}`);
  }
  // Original display units and all raw amount fields survive untouched.
  assert.equal(out[0].amount_value, 80);
  assert.equal(out[0].amount_text, '80 wt%');
  assert.equal(out[0].unit, 'wt.%');
  assert.equal(out[0].basis, 'total');
  assert.equal(out[0].note, 'main monomer');
  assert.equal(out[1].unit, 'wt%');
  assert.equal(out[1].basis, 'Total');
  // Re-applying the derivation to already-derived rows is stable.
  assert.deepEqual(applyFormulationNormalization(out, 'F001'), out);
  // Numeric strings from older result.json files are accepted without rewriting them.
  const strings = applyFormulationNormalization([
    { name: 'BA', amount_value: '80', unit: 'wt%', basis: 'total' },
    { name: 'AA', amount_value: '20', unit: 'wt%', basis: 'total' },
  ], 'F002');
  near(strings[0].normalized_fraction, 0.8);
  near(strings[1].normalized_fraction, 0.2);
  assert.equal(strings[0].amount_value, '80');
  assert.equal(strings[1].normalization_status, 'complete');
});

test('formulation normalization: separate unit families in one sample are normalized only within their own group (partial)', () => {
  const out = applyFormulationNormalization([
    { name: 'BA', amount_value: 80, unit: 'wt%', basis: 'total monomers' },
    { name: 'AA', amount_value: 20, unit: 'wt%', basis: 'Total monomers' },
    { name: 'Tackifier', amount_value: 10, unit: 'phr', basis: 'per 100 parts monomer' },
    { name: 'Crosslinker', amount_value: 0.5, unit: 'phr', basis: 'per 100 parts monomer' },
  ], 'F010');
  near(out[0].normalized_fraction, 0.8);
  near(out[1].normalized_fraction, 0.2);
  near(out[2].normalized_fraction, 10 / 10.5);
  near(out[3].normalized_fraction, 0.5 / 10.5);
  assert.equal(out[0].normalization_group, 'F010:G1');
  assert.equal(out[1].normalization_group, 'F010:G1');
  assert.equal(out[2].normalization_group, 'F010:G2');
  assert.equal(out[3].normalization_group, 'F010:G2');
  assert.equal(out[0].normalization_type, 'wt_percent_share');
  assert.equal(out[2].normalization_type, 'phr_share');
  for (const r of out) assert.equal(r.normalization_status, 'partial');
  assert.ok(out[0].normalization_note.includes('仅组内归一') && out[0].normalization_note.includes('样品另有 2 个组分未纳入'));
  assert.ok(out[2].normalization_note.includes('样品另有 2 个组分未纳入'));
  // Raw values are kept (no rescaling to 100): phr rows stay 10 and 0.5.
  assert.equal(out[2].amount_value, 10);
  assert.equal(out[3].amount_value, 0.5);
});

test('formulation normalization: basis partitions groups; different units never mix, even when single', () => {
  const byBasis = applyFormulationNormalization([
    { name: 'BA', amount_value: 80, unit: 'wt%', basis: 'total' },
    { name: 'AA', amount_value: 20, unit: 'wt%', basis: 'total' },
    { name: 'Solvent', amount_value: 30, unit: 'wt%', basis: 'excluding solvent' },
    { name: 'Water', amount_value: 5, unit: 'wt%', basis: 'excluding solvent' },
  ], 'F020');
  near(byBasis[0].normalized_fraction, 0.8);
  near(byBasis[1].normalized_fraction, 0.2);
  near(byBasis[2].normalized_fraction, 30 / 35);
  near(byBasis[3].normalized_fraction, 5 / 35);
  assert.equal(byBasis[0].normalization_group, byBasis[1].normalization_group);
  assert.equal(byBasis[2].normalization_group, byBasis[3].normalization_group);
  assert.notEqual(byBasis[0].normalization_group, byBasis[2].normalization_group);
  for (const r of byBasis) assert.equal(r.normalization_status, 'partial');

  const mixed = applyFormulationNormalization([
    { name: 'A', amount_value: 70, unit: 'wt%', basis: 'total' },
    { name: 'B', amount_value: 30, unit: 'mol%', basis: 'total' },
    { name: 'C', amount_value: 10, unit: '%', basis: 'total' },
    { name: 'D', amount_value: 5, unit: 'phr', basis: 'total' },
    { name: 'E', amount_value: 1, unit: 'ratio', basis: 'total' },
  ], 'F030');
  assert.equal(new Set(mixed.map((r) => r.normalization_group)).size, 5, 'each unit family/basis pair is its own group');
  for (const r of mixed) {
    assert.equal(r.normalized_fraction, null, 'single-member groups must not become 100%');
    assert.equal(r.normalization_type, '');
    assert.equal(r.normalization_status, 'not_normalizable');
    assert.ok(r.normalization_note.includes('仅 1 个数值组分'));
  }
});

test('formulation normalization: unit conversions inside mass/volume/mole families and each share family', () => {
  const mass = applyFormulationNormalization([
    { name: 'BA', amount_value: 50, unit: 'g', basis: 'feed' },
    { name: 'AA', amount_value: 50, unit: 'mg', basis: 'feed' },
  ], 'F100');
  near(mass[0].normalized_fraction, 50 / 50.05);
  near(mass[1].normalized_fraction, 0.05 / 50.05);
  assert.equal(mass[0].normalization_type, 'mass_fraction');
  assert.equal(mass[1].normalization_type, 'mass_fraction');
  assert.equal(mass[0].normalization_status, 'complete');
  assert.ok(mass[0].normalization_note.includes('50.05 g'));
  assert.equal(mass[0].amount_value, 50);
  assert.equal(mass[0].unit, 'g');
  assert.equal(mass[1].unit, 'mg');
  const microMass = applyFormulationNormalization([
    { name: 'X', amount_value: 1000, unit: 'ug', basis: 'feed' },
    { name: 'Y', amount_value: 1, unit: 'mg', basis: 'feed' },
  ], 'F101');
  near(microMass[0].normalized_fraction, 0.5);
  near(microMass[1].normalized_fraction, 0.5);
  assert.equal(microMass[0].normalization_type, 'mass_fraction');

  const volume = applyFormulationNormalization([
    { name: 'X', amount_value: 2, unit: 'l', basis: 'feed' },
    { name: 'Y', amount_value: 500, unit: 'ml', basis: 'feed' },
  ], 'F102');
  near(volume[0].normalized_fraction, 0.8);
  near(volume[1].normalized_fraction, 0.2);
  assert.equal(volume[0].normalization_type, 'volume_fraction');
  assert.equal(volume[0].normalization_status, 'complete');

  const mole = applyFormulationNormalization([
    { name: 'X', amount_value: 1, unit: 'mmol', basis: 'feed' },
    { name: 'Y', amount_value: 500, unit: 'umol', basis: 'feed' },
  ], 'F103');
  near(mole[0].normalized_fraction, 2 / 3);
  near(mole[1].normalized_fraction, 1 / 3);
  assert.equal(mole[0].normalization_type, 'mole_fraction');
  assert.equal(mole[0].normalization_status, 'complete');

  const shares = [
    ['mol%', 1, 3, 0.25, 0.75, 'mol_percent_share'],
    ['vol%', 20, 80, 0.2, 0.8, 'vol_percent_share'],
    ['%', 10, 30, 0.25, 0.75, 'percent_share'],
    ['ratio', 1, 3, 0.25, 0.75, 'ratio_share'],
    ['phr', 5, 15, 0.25, 0.75, 'phr_share'],
    ['phm', 2, 3, 0.4, 0.6, 'phm_share'],
    ['parts', 1, 3, 0.25, 0.75, 'parts_share'],
  ];
  for (const [unit, a, b, fa, fb, type] of shares) {
    const rows = applyFormulationNormalization([
      { name: 'A', amount_value: a, unit, basis: 'same' },
      { name: 'B', amount_value: b, unit, basis: 'same' },
    ], `F-${type}`);
    near(rows[0].normalized_fraction, fa);
    near(rows[1].normalized_fraction, fb);
    assert.equal(rows[0].normalization_type, type, unit);
    assert.equal(rows[1].normalization_type, type, unit);
    assert.equal(rows[0].normalization_status, 'complete', unit);
    assert.equal(rows[0].normalization_group, rows[1].normalization_group, unit);
  }
});

test('formulation normalization: missing, negative, zero-total, singleton and non-composition units stay unnormalized', () => {
  // A missing amount blocks only its own group; the other group in the sample still normalizes.
  const missing = applyFormulationNormalization([
    { name: 'BA', amount_value: 80, amount_text: '80 wt%', unit: 'wt%', basis: 'total' },
    { name: 'AA', amount_value: null, amount_text: '2–5 wt%', unit: 'wt%', basis: 'total' },
    { name: 'Tackifier', amount_value: 10, unit: 'phr', basis: 'per 100 monomer' },
    { name: 'Crosslinker', amount_value: 0.5, unit: 'phr', basis: 'per 100 monomer' },
  ], 'F040');
  for (const r of [missing[0], missing[1]]) {
    assert.equal(r.normalized_fraction, null);
    assert.equal(r.normalization_type, '');
    assert.equal(r.normalization_status, 'not_normalizable');
    assert.equal(r.normalization_group, 'F040:G1');
  }
  assert.ok(missing[0].normalization_note.includes('同组存在未定量组分') && missing[0].normalization_note.includes('1/2'));
  assert.ok(missing[1].normalization_note.includes('amount_value 为空或非数值'));
  assert.equal(missing[0].amount_value, 80);
  assert.equal(missing[1].amount_value, null);
  assert.equal(missing[1].amount_text, '2–5 wt%');
  near(missing[2].normalized_fraction, 10 / 10.5);
  near(missing[3].normalized_fraction, 0.5 / 10.5);
  assert.equal(missing[2].normalization_status, 'partial');
  assert.equal(missing[3].normalization_status, 'partial');

  const negative = applyFormulationNormalization([
    { name: 'A', amount_value: -10, unit: 'wt%', basis: 'total' },
    { name: 'B', amount_value: 30, unit: 'wt%', basis: 'total' },
  ], 'F041');
  for (const r of negative) {
    assert.equal(r.normalized_fraction, null);
    assert.equal(r.normalization_status, 'not_normalizable');
    assert.ok(r.normalization_note.includes('同组含负值'));
  }

  const zero = applyFormulationNormalization([
    { name: 'A', amount_value: 0, unit: 'wt%', basis: 'total' },
    { name: 'B', amount_value: 0, unit: 'wt%', basis: 'total' },
  ], 'F042');
  for (const r of zero) {
    assert.equal(r.normalized_fraction, null);
    assert.equal(r.normalization_status, 'not_normalizable');
    assert.ok(r.normalization_note.includes('合计为 0'));
  }

  const single = applyFormulationNormalization([{ name: 'A', amount_value: 80, unit: 'wt%', basis: 'total' }], 'F043');
  assert.equal(single[0].normalized_fraction, null);
  assert.equal(single[0].normalization_status, 'not_normalizable');
  assert.ok(single[0].normalization_note.includes('仅 1 个数值组分'));

  const nonComposition = applyFormulationNormalization([
    { name: 'Catalyst residue', amount_value: 5, unit: 'eq', basis: 'monomer' },
    { name: 'Unreported unit', amount_value: 5, unit: '', basis: 'monomer' },
  ], 'F044');
  for (const r of nonComposition) {
    assert.equal(r.normalized_fraction, null);
    assert.equal(r.normalization_type, '');
    assert.equal(r.normalization_status, 'not_normalizable');
    assert.equal(r.normalization_group, '');
  }
  assert.ok(nonComposition[0].normalization_note.includes('单位 eq 不属于可归一化的组成用量单位'));
  assert.ok(nonComposition[1].normalization_note.includes('无法确认可加性'));

  assert.deepEqual(applyFormulationNormalization([], 'F000'), []);
  assert.equal(COMPONENT_COLUMNS.filter((c) => COMPONENT_NORMALIZATION_COLUMNS.includes(c)).length, 0,
    'wide table keeps derived fields inside each recipe row components_json, not as flat per-component columns');
});

test('assignIds: new extraction stores derived normalization on components, components_json and counts', () => {
  const result = {
    batchId: 'NB-261228-170000', createdAt: '2026-12-28 17:00:00',
    docs: [{
      key: '01-norm', doi: '10.1000/norm', file: 'norm.pdf', title: 'Norm',
      samples: [{
        sample_label: 'PSA-1', sample_role: 'formulation', aliases: [],
        components: [
          { name: 'BA', role: 'monomer', amount_value: 80, amount_text: '80 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
          { name: 'AA', role: 'monomer', amount_value: 20, amount_text: '20 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
        ],
      }],
      observations: [],
    }],
  };
  assignIds(result);
  assert.equal(result.components.length, 1, 'one formulation stays in one row');
  assert.deepEqual(Object.keys(result.components[0]), formulationColumns(result.components));
  assert.equal(result.components[0].component_count, 2);
  assert.equal(result.components[0]['ingredient:BA'], '80 wt% [total monomers]');
  assert.equal(result.components[0]['ingredient:AA'], '20 wt% [total monomers]');
  const rowDetails = JSON.parse(result.components[0].components_json);
  assert.deepEqual(rowDetails.map((c) => c.normalized_fraction), [0.8, 0.2]);
  assert.ok(rowDetails.every((c) => c.normalization_status === 'complete' && c.normalization_type === 'wt_percent_share' && !('role' in c)));
  assert.equal(rowDetails[0].normalization_group, 'F001:G1');
  assert.equal(rowDetails[0].amount_value, 80);
  assert.equal(rowDetails[0].unit, 'wt%');
  const embedded = JSON.parse(result.samples[0].components_json);
  assert.deepEqual(embedded.map((c) => c.normalized_fraction), [0.8, 0.2]);
  assert.ok(embedded.every((c) => c.normalization_status === 'complete'));
  assert.equal(result.samples[0].component_count, 2);
  const real = rowDetails.every((c) => (c.normalization_note || '').length > 0);
  assert.ok(real);
});

test('export: a legacy batch without stored normalization is derived into CSV, Excel, SQLite, components_json and report', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-norm-export-'));
  try {
    const batchId = 'NORM-OLD-1';
    const batchDir = path.join(root, batchId);
    fs.mkdirSync(batchDir, { recursive: true });
    const legacy = {
      batchId, batchDir, status: 'done', createdAt: '2026-12-26 10:00:00', pluginVersion: '0.10.0', buildMark: 'rolling-ball-v1',
      docs: [], samples: [{ sample_id: 'F001', sample_label: 'PSA-1', sample_role: 'formulation', component_count: 2 }],
      components: [
        { batch_id: batchId, sample_id: 'F001', component_index: 1, name: 'BA', role: 'monomer', amount_value: 80, amount_text: '80 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
        { batch_id: batchId, sample_id: 'F001', component_index: 2, name: 'AA', role: 'monomer', amount_value: 20, amount_text: '20 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
      ],
      observations: [], probeConditions: [], testConditions: [], processSteps: [], formulationContext: [], errors: [],
    };
    const legacyFile = path.join(batchDir, 'result.json');
    fs.writeFileSync(legacyFile, JSON.stringify(legacy), 'utf8');
    const before = fs.readFileSync(legacyFile, 'utf8');

    const written = writeBatchFiles(batchDir, JSON.parse(before), () => {});
    assert.equal(written.counts.components, 2);
    assert.equal(written.counts.formulationRows, 1);
    assert.equal(written.counts.normalizedComponents, 2);
    assert.equal(written.counts.completeNormalizationGroups, 1);
    assert.equal(written.counts.partialNormalizationGroups, 0);

    // components.csv: one row for the one formulation; per-component raw + derived fields live in components_json.
    const compCsvPath = path.join(batchDir, 'components.csv');
    const compMatrix = parseCsv(fs.readFileSync(compCsvPath, 'utf8'));
    assert.deepEqual(compMatrix[0], ['batch_id', 'sample_id', 'sample_label', 'component_count', 'ingredient:BA', 'ingredient:AA', 'components_json']);
    assert.equal(compMatrix.length, 2, 'header + one recipe row');
    const compRows = csvObjects(compCsvPath);
    assert.equal(compRows.length, 1);
    assert.equal(compRows[0].component_count, '2');
    assert.equal(compRows[0]['ingredient:BA'], '80 wt% [total monomers]');
    const detailRows = JSON.parse(compRows[0].components_json);
    assert.deepEqual(detailRows.map((r) => [r.amount_value, r.amount_text, r.unit, r.normalized_fraction]), [
      [80, '80 wt%', 'wt%', 0.8],
      [20, '20 wt%', 'wt%', 0.2],
    ]);
    assert.ok(detailRows.every((r) => r.normalization_status === 'complete' && r.normalization_type === 'wt_percent_share' && r.normalization_group === 'F001:G1' && !('role' in r)));

    // samples.csv components_json includes the derived fields, with raw fields intact.
    const samplesPath = path.join(batchDir, BATCH_FILES.samples);
    const sampleHeader = parseCsv(fs.readFileSync(samplesPath, 'utf8'))[0];
    const samples = csvObjects(samplesPath);
    const embedded = JSON.parse(samples[0].components_json);
    assert.deepEqual(embedded.map((c) => c.normalized_fraction), [0.8, 0.2]);
    assert.ok(embedded.every((c) => c.normalization_status === 'complete'));
    assert.equal(embedded[0].amount_value, 80);
    assert.ok(sampleHeader.includes('components_json'));

    // Re-exported result.json / Excel / report carry the derived fields and explanation.
    const saved = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
    assert.equal(saved.components.length, 1);
    assert.equal(saved.components[0].sample_id, 'F001');
    assert.equal(saved.components[0].component_count, 2);
    assert.deepEqual(JSON.parse(saved.components[0].components_json).map((c) => c.normalized_fraction), [0.8, 0.2]);
    assert.ok(saved.files.includes('components.csv'));
    const xlsx = fs.readFileSync(path.join(batchDir, BATCH_FILES.xlsx(batchId)));
    for (const token of ['配方组分', 'ingredient:BA', 'ingredient:AA', 'components_json', 'normalized_fraction', 'normalization_status']) {
      assert.ok(xlsx.includes(Buffer.from(token, 'utf8')), `xlsx missing ${token}`);
    }
    const report = fs.readFileSync(path.join(batchDir, BATCH_FILES.report), 'utf8');
    assert.ok(report.includes('已归一化组分条目'));
    assert.ok(report.includes('normalized_fraction'));

    // SQLite has the derived columns and stores raw values unchanged.
    const sqliteFile = path.join(batchDir, BATCH_FILES.sqlite(batchId));
    assert.ok(fs.existsSync(sqliteFile), 'sqlite file should be exported when node:sqlite is available');
    const db = new DatabaseSync(sqliteFile, { readOnly: true });
    try {
      const cols = db.prepare('PRAGMA table_info(components)').all().map((r) => r.name);
      assert.deepEqual(cols, ['batch_id', 'sample_id', 'sample_label', 'component_count', 'ingredient:BA', 'ingredient:AA', 'components_json']);
      const rows = db.prepare('SELECT sample_id, component_count, "ingredient:BA" AS ba, "ingredient:AA" AS aa, components_json FROM components').all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].component_count, 2);
      assert.equal(rows[0].ba, '80 wt% [total monomers]');
      const details = JSON.parse(rows[0].components_json);
      assert.deepEqual(details.map((r) => [r.name, r.amount_value, r.amount_text, r.unit]), [['BA', 80, '80 wt%', 'wt%'], ['AA', 20, '20 wt%', 'wt%']]);
      near(details[0].normalized_fraction, 0.8);
      near(details[1].normalized_fraction, 0.2);
      assert.ok(details.every((r) => r.normalization_status === 'complete' && r.normalization_type === 'wt_percent_share' && r.normalization_group === 'F001:G1' && !('role' in r)));
    } finally { db.close(); }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeLegacyDatasetBatch(root, batchId, finishedAt, pluginVersion, components) {
  const dir = path.join(root, batchId);
  fs.mkdirSync(dir, { recursive: true });
  const sample = { sample_id: 'F001', sample_label: 'PSA-1', sample_role: 'formulation', system: 'acrylic', component_count: 2 };
  const observation = {
    observation_id: 'O001', sample_id: 'F001', sample_label: 'PSA-1', sample_label_original: 'PSA-1', link_status: 'exact',
    property: 'peel_180', value_original: 1.2, unit_original: 'N/mm', value_standard: 1.2, unit_standard: 'N/mm',
    peel_angle: '180', substrate: 'steel', test_method: '180 peel', test_condition: null,
    evidence_verified: true, page: 1, is_estimated: false, quality_flag: 'ok',
  };
  const doc = {
    key: 'doc1', doi: '10.1000/norm.dataset', title: 'Normalization dataset paper', year: 2026,
    source: 'local', source_type: 'pdf', file: 'norm.pdf', status: 'done', pluginVersion,
    samples: [sample], observations: [observation],
  };
  const result = {
    batchId, batchDir: dir, status: 'done', createdAt: finishedAt, finishedAt, pluginVersion,
    docs: [doc], samples: [sample], observations: [{ ...observation, doi: doc.doi }],
    components, probeConditions: [], testConditions: [], processSteps: [], formulationContext: [], errors: [],
  };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
  return dir;
}

test('dataset schema 1.2: legacy batches gain normalization in memory without changing UIDs or splits, and raw files stay untouched', () => {
  assert.equal(DATASET_SCHEMA_VERSION, '1.2');
  assert.equal(PLUGIN_VERSION, '0.13.0');
  assert.equal(BUILD_MARK, 'evidence-review-v1');
  const rootOld = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-norm-ds-old-'));
  const rootNew = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-norm-ds-new-'));
  try {
    const raw = [
      { sample_id: 'F001', component_index: 1, name: 'BA', role: 'monomer', amount_value: 80, amount_text: '80 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
      { sample_id: 'F001', component_index: 2, name: 'AA', role: 'monomer', amount_value: 20, amount_text: '20 wt%', unit: 'wt%', basis: 'total monomers', note: '' },
    ];
    const oldDir = writeLegacyDatasetBatch(rootOld, 'OLD-NORM-BATCH', '2026-12-20T10:00:00Z', '0.10.0', raw);
    const derived = applyFormulationNormalization(raw, 'F001');
    writeLegacyDatasetBatch(rootNew, 'NEW-NORM-BATCH', '2026-12-28T10:00:00Z', '0.11.0', derived);
    const rawFile = path.join(oldDir, 'result.json');
    const before = fs.readFileSync(rawFile, 'utf8');

    const oldBuilt = buildDataset({ outputDir: rootOld, pluginVersion: PLUGIN_VERSION });
    const newBuilt = buildDataset({ outputDir: rootNew, pluginVersion: PLUGIN_VERSION });
    assert.equal(oldBuilt.componentRows.length, 2);
    assert.equal(newBuilt.componentRows.length, 2);
    near(oldBuilt.componentRows[0].normalized_fraction, 0.8);
    near(oldBuilt.componentRows[1].normalized_fraction, 0.2);
    for (const [i, row] of oldBuilt.componentRows.entries()) {
      assert.equal(row.amount_value, raw[i].amount_value);
      assert.equal(row.amount_text, raw[i].amount_text);
      assert.equal(row.unit, raw[i].unit);
      assert.equal(row.basis, raw[i].basis);
      assert.equal(row.normalization_status, 'complete');
      assert.equal(row.normalization_type, 'wt_percent_share');
      assert.equal(row.normalization_group, 'F001:G1');
    }
    assert.equal(oldBuilt.manifest.counts.normalizedComponents, 2);
    assert.equal(oldBuilt.manifest.counts.completeNormalizationGroups, 1);
    assert.equal(oldBuilt.manifest.counts.partialNormalizationGroups, 0);
    assert.equal(newBuilt.manifest.counts.normalizedComponents, 2);
    assert.equal(newBuilt.manifest.counts.completeNormalizationGroups, 1);

    // Same content with/without stored derived fields -> identical stable IDs and leakage grouping.
    const byName = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));
    const oldC = byName(oldBuilt.componentRows);
    const newC = byName(newBuilt.componentRows);
    for (const name of ['BA', 'AA']) {
      assert.equal(oldC[name].component_uid, newC[name].component_uid);
      near(oldC[name].normalized_fraction, newC[name].normalized_fraction);
      assert.equal(oldC[name].normalization_type, newC[name].normalization_type);
      assert.equal(oldC[name].normalization_status, newC[name].normalization_status);
      assert.equal(oldC[name].normalization_group, newC[name].normalization_group);
      assert.equal(oldC[name].split, newC[name].split);
    }
    const oldS = oldBuilt.sampleRows[0];
    const newS = newBuilt.sampleRows[0];
    assert.equal(oldS.sample_uid, newS.sample_uid);
    assert.equal(oldS.group_id, newS.group_id);
    assert.equal(oldS.split, newS.split);
    assert.deepEqual(JSON.parse(oldS.components_json).map((c) => c.normalized_fraction), [0.8, 0.2]);
    assert.equal(oldBuilt.datasetRows.length, 1);
    assert.equal(newBuilt.datasetRows.length, 1);
    assert.equal(oldBuilt.datasetRows[0].obs_uid, newBuilt.datasetRows[0].obs_uid);
    assert.equal(oldBuilt.datasetRows[0].group_id, newBuilt.datasetRows[0].group_id);
    assert.equal(oldBuilt.datasetRows[0].split, newBuilt.datasetRows[0].split);

    // Building the dataset does not modify a legacy batch; dataset files get derived features.
    assert.equal(fs.readFileSync(rawFile, 'utf8'), before, 'buildDataset must not rewrite the legacy batch');
    assert.equal(fs.existsSync(path.join(oldDir, 'components.csv')), false, 'building a dataset must not write into the old batch directory');
    const outDir = path.join(rootOld, 'ml_out');
    const out = writeDataset({ outputDir: rootOld, outDir, pluginVersion: PLUGIN_VERSION });
    assert.equal(outDir, out.outDir);
    assert.equal(out.counts.normalizedComponents, 2);
    assert.equal(out.counts.completeNormalizationGroups, 1);
    const dsComp = csvObjects(path.join(outDir, 'components.csv'));
    assert.equal(dsComp.length, 2);
    assert.equal(dsComp.find((r) => r.name === 'BA').normalized_fraction, '0.8');
    assert.equal(dsComp.find((r) => r.name === 'AA').normalized_fraction, '0.2');
    for (const r of dsComp) {
      assert.equal(r.normalization_status, 'complete');
      assert.equal(r.normalization_type, 'wt_percent_share');
      assert.equal(r.unit, 'wt%');
      assert.ok(r.component_uid.startsWith('cmp_'));
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.schema_version, '1.2');
    assert.equal(manifest.counts.normalizedComponents, 2);
    assert.equal(manifest.counts.completeNormalizationGroups, 1);
    const report = fs.readFileSync(path.join(outDir, 'dataset_report.md'), 'utf8');
    assert.ok(report.includes('normalized_fraction'));
    assert.ok(report.includes('complete'));
    assert.equal(fs.readFileSync(rawFile, 'utf8'), before, 'writeDataset must not rewrite the legacy batch');
    assert.equal(fs.existsSync(path.join(oldDir, 'components.csv')), false);
  } finally {
    fs.rmSync(rootOld, { recursive: true, force: true });
    fs.rmSync(rootNew, { recursive: true, force: true });
  }
});
