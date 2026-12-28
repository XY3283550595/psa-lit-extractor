import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDataset, writeDataset, DATASET_COLUMNS, DATASET_SCHEMA_VERSION } from '../src/dataset.js';
import { PLUGIN_VERSION, BUILD_MARK, parseCsv } from '../src/util.js';

const RECIPE = [
  { name: 'butyl acrylate', role: 'monomer', amount_value: 70, amount_text: '70', unit: 'wt%', basis: 'total' },
  { name: 'acrylic acid', role: 'monomer', amount_value: 30, amount_text: '30', unit: 'wt%', basis: 'total' },
];

function sample(id, label) {
  return { sample_id: id, sample_label: label, sample_role: 'formulation', system: 'acrylic', formulation: 'fixture recipe' };
}

function obs(id, sampleId, property, value, unit, extra = {}) {
  return {
    observation_id: id, sample_id: sampleId, sample_label: extra.sample_label || '', sample_label_original: extra.sample_label || '',
    link_status: 'exact', property, value_original: value, unit_original: unit, value_standard: value, unit_standard: unit,
    peel_angle: '', substrate: '', test_method: '', test_temperature_C: null, is_estimated: false, quality_flag: 'ok',
    evidence_verified: true, page: 1, test_condition: null, ...extra,
  };
}

function comps(sampleId, items) {
  return items.map((c) => ({ sample_id: sampleId, ...c }));
}

function writeBatch(root, batchId, finishedAt, pluginVersion, docs, components = [], probeConditions = [], extra = {}) {
  const dir = path.join(root, batchId);
  fs.mkdirSync(dir, { recursive: true });
  const result = {
    batchId, batchDir: dir, status: 'done', createdAt: finishedAt, finishedAt, pluginVersion, buildMark: BUILD_MARK,
    docs, samples: docs.flatMap((d) => d.samples || []),
    observations: docs.flatMap((d) => (d.observations || []).map((o) => ({ ...o, doi: d.doi }))),
    components, probeConditions, testConditions: [], processSteps: [], formulationContext: [], errors: [], ...extra,
  };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
}

function makeFixture(root, opts = {}) {
  const b1 = opts.b1 || 'B1', b2 = opts.b2 || 'B2';
  const t1 = opts.t1 || '2026-12-25T10:00:00Z', t2 = opts.t2 || '2026-12-25T11:00:00Z';
  const docBase = (key, doi, title, year) => ({ key, doi, title, year, source: 'local', source_type: 'pdf', file: `${key}.pdf`, status: 'done', pluginVersion: '0.7.0-old-batch' });

  const cItem = (name, amount, role = 'monomer') => ({ name, role, amount_value: amount, amount_text: String(amount), unit: 'wt%', basis: 'total' });
  const recipes = {
    FB1: [cItem('acrylic acid', 30), cItem('butyl acrylate', 70)], // reversed order of RECIPE: same recipe fingerprint
    FC1: [cItem('butyl acrylate', 80), cItem('acrylic acid', 20)],
    FD1: [cItem('2-EHA', 80), cItem('acrylic acid', 20)],
    FE1: [cItem('butyl acrylate', 60), cItem('2-EHA', 40)],
    FF1: [cItem('butyl acrylate', 75), cItem('acrylic acid', 25)],
    FG1: [cItem('butyl acrylate', 85), cItem('acrylic acid', 15)],
  };

  const oldA = docBase('A', '10.1000/a', 'Paper A', 2024);
  oldA.samples = [sample('FA1', 'PSA-1')];
  oldA.observations = [obs('OLD-A1', 'FA1', 'peel_180', 1.2, 'N/mm', { sample_label: 'PSA-1', substrate: 'steel', test_method: '180 peel' })];

  const docB = docBase('B', '10.1000/b', 'Paper B', 2025);
  docB.samples = [sample('FB1', 'PSA-B1')];
  docB.observations = [obs('B1', 'FB1', 'peel_180', 1.5, 'N/mm', {
    sample_label: 'PSA-B1', substrate: 'Al', test_method: '180 peel', peel_angle: '180',
    test_condition: { peel_speed_mm_s: 300, condition_evidence_verified: false, condition_evidence_quote: '300 mm/min' },
  })];

  const defs = [
    ['C', '10.1000/c', 'Paper C', 2024, 'FC1', 'PSA-C', 'holding_time', 24, 'h',
      { peel_angle: '', substrate: '', test_method: 'static shear', test_condition: { static_shear_load_N: 1.0, test_temperature_C: 70, lap_joint_area_mm2: 312.5, condition_evidence_verified: true, condition_evidence_quote: '1 N at 70 C' } }],
    ['D', '10.1000/d', 'Paper D', 2023, 'FD1', 'PSA-D', 'loop_tack', 4.5, 'N/25mm', {}],
    ['E', '10.1000/e', 'Paper E', 2025, 'FE1', 'PSA-E', 'peel_90', 0.8, 'N/mm', { peel_angle: '90' }],
    ['F', '10.1000/f', 'Paper F', 2024, 'FF1', 'PSA-F', 'probe_tack', 98000, 'Pa', {}],
    ['G', '10.1000/g', 'Paper G', 2022, 'FG1', 'PSA-G', 'holding_displacement', 2.5, 'mm', {}],
  ];
  const docsB1 = [oldA, docB];
  const compsB1 = [...comps('FA1', RECIPE), ...Object.entries(recipes).flatMap(([id, list]) => comps(id, list))];
  for (const [key, doi, title, year, sid, label, property, value, unit, extra] of defs) {
    const d = docBase(key, doi, title, year);
    d.samples = [sample(sid, label)];
    d.observations = [obs(`${key}1`, sid, property, value, unit, { sample_label: label, ...extra })];
    docsB1.push(d);
  }
  writeBatch(root, b1, t1, '0.7.0-old-batch', docsB1, compsB1);

  const newA = docBase('A', '10.1000/a', 'Paper A', 2024);
  newA.pluginVersion = '0.7.0-new';
  newA.samples = [{
    ...sample('FA1', 'PSA-1'),
    formulation_context: [
      { property: 'solids_content', value_text: '45 wt%', value_numeric: 45, unit: 'wt%', basis: 'total', evidence_quote: '45 wt% solids', evidence_page: 1, evidence_verified: true },
      { property: 'appearance', value_text: 'milky white liquid', value_numeric: null, unit: '', basis: 'visual', evidence_quote: 'milky white liquid', evidence_page: 1, evidence_verified: true },
    ],
  }];
  const condA = { peel_speed_mm_s: 300, test_temperature_C: 23, condition_evidence_verified: true, condition_evidence_page: 1, condition_evidence_quote: '300 mm/min at 23 C' };
  const labelA = { sample_label: 'PSA-1' };
  newA.observations = [
    obs('A1', 'FA1', 'peel_180', 1.5, 'N/mm', { ...labelA, substrate: 'steel', test_method: '180 peel', peel_angle: '180', test_condition: condA }),
    obs('A1_glass', 'FA1', 'peel_180', 1.5, 'N/mm', { ...labelA, substrate: 'glass', test_method: '180 peel', peel_angle: '180', test_condition: { ...condA } }),
    obs('A1_dup', 'FA1', 'peel_180', 1.5, 'N/mm', { ...labelA, substrate: 'steel', test_method: '180 peel', peel_angle: '180', test_condition: { ...condA } }),
    obs('A2', 'FA1', 'peel_180', 2.0, 'N/mm', { ...labelA, peel_angle: '180', is_estimated: true, quality_flag: 'figure_read' }),
    obs('A3', 'FA1', 'peel_180', 9.9, 'N/mm', { ...labelA, is_estimated: true, quality_flag: 'model_predicted' }),
    obs('A4', 'FA1', 'loop_tack', 3.4, 'N/25mm', { ...labelA }),
    obs('A5', 'FA1', 'peel_180', null, 'N/mm', { ...labelA }),
    obs('A6', 'FA1', 'tg_C', 25, '°C', { ...labelA }),
    obs('A7', 'FA1', 'peel_180', 1.7, '', { ...labelA }),
    obs('A8', 'FA1', 'peel_180', 'n/a', 'N/mm', { ...labelA }),
    obs('A9', 'FA1', 'probe_tack', 170000, 'Pa', { ...labelA, test_method: 'probe tack' }),
  ];
  const probeConditions = [{
    observation_id: 'A9', probe_material: 'glass', probe_shape: 'flat_cylindrical', probe_diameter_mm: 5, probe_area_mm2: 19.63,
    contact_force_N: 0.5, contact_force_source: 'reported', contact_pressure_kPa: 25.46, contact_time_s: 1, separation_speed_mm_s: 10,
    probe_condition_verified: true, probe_condition_quote: 'glass probe', probe_condition_page: 1,
  }];
  const processSteps = [
    {
      sample_id: 'FA1', step_index: 1, step_type: 'polymerization', operation: 'Mix monomers and heat', temperature_C: 80, time_s: 7200,
      heating_rate_C_min: 2, pressure_kPa: null, relative_humidity_pct: null, uv_dose_mJ_cm2: null, uv_wavelength_nm: null,
      coating_speed_m_min: null, coating_thickness_um: null, atmosphere: 'N2', evidence_quote: 'polymerized at 80 C for 2 h under N2',
      evidence_page: 2, evidence_verified: true, notes: '',
    },
    {
      sample_id: 'FA1', step_index: 2, step_type: 'coating', operation: 'Bar coat and dry', temperature_C: 100, time_s: 300,
      heating_rate_C_min: null, pressure_kPa: null, relative_humidity_pct: 50, uv_dose_mJ_cm2: null, uv_wavelength_nm: null,
      coating_speed_m_min: 1.5, coating_thickness_um: 40, atmosphere: 'air', evidence_quote: 'coated at 1.5 m/min to 40 um and dried at 100 C',
      evidence_page: 3, evidence_verified: true, notes: '',
    },
  ];
  writeBatch(root, b2, t2, '0.7.0-new', [newA], comps('FA1', RECIPE), probeConditions, { processSteps });
}

function csvRows(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

test('dataset: dedicated columns exist and build is deterministic with stable content-hash IDs', () => {
  assert.equal(DATASET_SCHEMA_VERSION, '1.2');
  for (const c of ['obs_uid', 'doc_uid', 'sample_uid', 'group_id', 'split', 'substrate', 'test_type', 'probe_material', 'contact_force_N', 'plugin_version']) {
    assert.ok(DATASET_COLUMNS.includes(c), `missing ${c}`);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-dataset-'));
  try {
    makeFixture(root);
    const a = buildDataset({ outputDir: root, seed: 42 });
    const b = buildDataset({ outputDir: root, seed: 42 });
    const ids = (x) => ({
      docs: x.docRows.map((r) => r.doc_uid).sort(), samples: x.sampleRows.map((r) => r.sample_uid).sort(),
      obs: x.datasetRows.map((r) => r.obs_uid).sort(), groups: x.splitRows.map((r) => r.group_id).sort(),
      split: x.datasetRows.map((r) => r.split),
    });
    assert.deepEqual(ids(a), ids(b));
    assert.deepEqual(a.processStepRows.map((r) => r.step_uid).sort(), b.processStepRows.map((r) => r.step_uid).sort());
    assert.deepEqual(a.formulationContextRows.map((r) => r.context_uid).sort(), b.formulationContextRows.map((r) => r.context_uid).sort());
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dataset: latest successful version per document, reading estimates kept, model predictions excluded, duplicates counted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-dataset-'));
  try {
    makeFixture(root);
    const built = buildDataset({ outputDir: root, seed: 42, pluginVersion: PLUGIN_VERSION });
    const m = built.manifest;
    assert.equal(m.counts.documents, 7);
    assert.equal(m.counts.samples, 7);
    assert.equal(m.counts.components, 14);
    assert.equal(m.counts.processSteps, 2);
    assert.equal(m.counts.formulationContext, 2);
    assert.equal(m.counts.observations, 11);
    assert.equal(m.counts.groups, 6);
    assert.deepEqual(m.excluded, { missing_value: 1, non_numeric_value: 1, missing_unit: 1, unknown_property: 1, model_predicted: 1, duplicate_observation: 1 });
    assert.equal(m.superseded_documents.length, 1);
    assert.equal(m.superseded_documents[0].dropped_batch_id, 'B1');
    assert.equal(m.superseded_documents[0].selected_batch_id, 'B2');
    assert.equal(built.schema.generated_by_plugin_version, PLUGIN_VERSION);
    const step = built.processStepRows.find((r) => r.step_type === 'polymerization');
    assert.equal(step.operation, 'Mix monomers and heat');
    assert.equal(step.temperature_C, 80);
    assert.equal(step.time_s, 7200);
    assert.equal(step.atmosphere, 'N2');
    assert.equal(step.evidence_verified, 'true');
    assert.equal(step.pressure_kPa, '');
    const solid = built.formulationContextRows.find((r) => r.property === 'solids_content');
    assert.equal(solid.value_text, '45 wt%');
    assert.equal(solid.value_numeric, 45);
    assert.equal(solid.unit, 'wt%');
    const appearance = built.formulationContextRows.find((r) => r.property === 'appearance');
    assert.equal(appearance.value_numeric, '');
    assert.equal(appearance.value_text, 'milky white liquid');

    const docA = built.docRows.find((d) => d.doi === '10.1000/a');
    assert.equal(docA.selected_batch_id, 'B2');
    assert.equal(docA.plugin_version, '0.7.0-new');
    assert.equal(docA.other_batch_ids, 'B1');
    assert.ok(built.datasetRows.filter((r) => r.doi === '10.1000/a').every((r) => r.plugin_version === '0.7.0-new'));
    assert.ok(!built.datasetRows.some((r) => r.value === 1.2), 'superseded old extraction value must not leak into dataset');
    assert.ok(!built.datasetRows.some((r) => r.value === 9.9), 'model_predicted should be excluded by default');

    const fig = built.datasetRows.find((r) => r.source_observation_id === 'A2');
    assert.equal(fig.is_estimated, 'true');
    assert.equal(fig.quality_flag, 'figure_read');
    assert.equal(fig.value, 2);
    // Conditions absent for this observation stay empty, never filled with zero.
    assert.equal(fig.test_type, 'peel');
    assert.equal(fig.test_temperature_C, '');
    assert.equal(fig.peel_speed_mm_s, '');
    assert.equal(fig.contact_force_N, '');

    // Same value/sample/context but different substrate -> two distinct observations.
    const ones = built.datasetRows.filter((r) => r.doi === '10.1000/a' && r.value === 1.5);
    assert.equal(ones.length, 2);
    assert.deepEqual(ones.map((r) => r.substrate).sort(), ['glass', 'steel']);
    assert.notEqual(ones[0].obs_uid, ones[1].obs_uid);
    // Duplicate (same substrate steel + same value + same normalized conditions) collapsed.
    assert.ok(!built.datasetRows.some((r) => r.source_observation_id === 'A1_dup'));

    const probe = built.datasetRows.find((r) => r.source_observation_id === 'A9');
    assert.equal(probe.test_type, 'probe_tack');
    assert.equal(probe.probe_material, 'glass');
    assert.equal(probe.contact_force_N, 0.5);
    const shear = built.datasetRows.find((r) => r.source_observation_id === 'C1');
    assert.equal(shear.test_type, 'static_shear');
    assert.equal(shear.static_shear_load_N, 1);
    assert.equal(shear.lap_joint_area_mm2, 312.5);
    assert.equal(shear.test_temperature_C, 70);

    const withPred = buildDataset({ outputDir: root, seed: 42, includeEstimated: true, pluginVersion: PLUGIN_VERSION });
    assert.equal(withPred.manifest.excluded.model_predicted, 0);
    assert.equal(withPred.manifest.counts.observations, 12);
    assert.equal(withPred.manifest.include_model_predictions, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dataset: group-disjoint split keeps same-document and shared-recipe documents together; IDs independent of batch names/timestamps', () => {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-dataset-a-'));
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-dataset-b-'));
  try {
    makeFixture(rootA);
    makeFixture(rootB, { b1: 'ZZ-OLD-BATCH', b2: 'AA-NEW-BATCH', t1: '2025-01-01T00:00:00Z', t2: '2025-01-02T00:00:00Z' });
    const opts = { seed: 7, trainRatio: 0.6, valRatio: 0.2, testRatio: 0.2, pluginVersion: PLUGIN_VERSION };
    const out = writeDataset({ ...opts, outputDir: rootA, outDir: path.join(rootA, 'ml') });
    const built = buildDataset({ ...opts, outputDir: rootA });
    const other = buildDataset({ ...opts, outputDir: rootB });
    assert.equal(out.outDir, path.join(rootA, 'ml'));
    for (const f of ['dataset.csv', 'train.csv', 'val.csv', 'test.csv', 'samples.csv', 'components.csv', 'process_steps.csv', 'formulation_context.csv', 'documents.csv', 'splits.csv', 'schema.json', 'manifest.json', 'dataset_report.md']) {
      assert.ok(fs.existsSync(path.join(out.outDir, f)), `missing ${f}`);
      assert.ok(out.files.includes(f), `manifest file list missing ${f}`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(out.outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.counts.observations, 11);
    assert.equal(manifest.splits.train.groups + manifest.splits.val.groups + manifest.splits.test.groups, 6);
    assert.ok(manifest.splits.train.documents > 0 && manifest.splits.val.documents > 0 && manifest.splits.test.documents > 0);
    assert.equal(manifest.splits.train.observations + manifest.splits.val.observations + manifest.splits.test.observations, 11);

    const docA = built.docRows.find((d) => d.doi === '10.1000/a');
    const docB = built.docRows.find((d) => d.doi === '10.1000/b');
    assert.equal(docA.group_id, docB.group_id, 'documents sharing an identical structured recipe must be in one group');
    assert.equal(docA.split, docB.split);
    assert.equal(new Set(built.docRows.map((d) => d.group_id)).size, 6);
    // Sample-level process steps / formulation context inherit their sample's group and split.
    const fa1 = built.sampleRows.find((r) => r.source_sample_id === 'FA1');
    assert.equal(fa1.process_step_count, 2);
    assert.equal(fa1.formulation_context_count, 2);
    for (const row of built.processStepRows) {
      const doc = built.docRows.find((d) => d.doc_uid === row.doc_uid);
      assert.equal(row.sample_uid, fa1.sample_uid);
      assert.equal(row.split, doc.split);
      assert.equal(row.group_id, doc.group_id);
      assert.ok(row.step_uid.startsWith('pst_'));
    }
    for (const row of built.formulationContextRows) {
      const doc = built.docRows.find((d) => d.doc_uid === row.doc_uid);
      assert.equal(row.sample_uid, fa1.sample_uid);
      assert.equal(row.split, doc.split);
      assert.ok(row.context_uid.startsWith('fctx_'));
    }
    for (const g of new Set(built.docRows.map((d) => d.group_id))) {
      assert.equal(new Set(built.docRows.filter((d) => d.group_id === g).map((d) => d.split)).size, 1);
    }
    for (const s of new Set(built.sampleRows.map((r) => r.sample_uid))) {
      assert.equal(new Set(built.sampleRows.filter((r) => r.sample_uid === s).map((r) => r.split)).size, 1);
    }
    assert.equal(built.groups.length, 6);

    // Output files partition dataset.csv exactly.
    const all = csvRows(path.join(out.outDir, 'dataset.csv'));
    const parts = ['train.csv', 'val.csv', 'test.csv'].flatMap((f) => csvRows(path.join(out.outDir, f)));
    assert.equal(all.length, 11);
    assert.deepEqual(parts.map((r) => r.obs_uid).sort(), all.map((r) => r.obs_uid).sort());
    assert.equal(new Set(parts.map((r) => r.obs_uid)).size, 11);
    assert.equal(csvRows(path.join(out.outDir, 'components.csv')).length, 14);
    assert.equal(csvRows(path.join(out.outDir, 'process_steps.csv')).length, 2);
    assert.equal(csvRows(path.join(out.outDir, 'formulation_context.csv')).length, 2);
    assert.equal(csvRows(path.join(out.outDir, 'samples.csv')).length, 7);
    assert.equal(csvRows(path.join(out.outDir, 'documents.csv')).length, 7);
    assert.equal(csvRows(path.join(out.outDir, 'splits.csv')).length, 6);

    // Batch id / timestamp changes do not change any stable identifier or group assignment for the same seed.
    const key = (x, names) => x.map((r) => names.map((n) => r[n]).join('|')).sort();
    assert.deepEqual(key(built.docRows, ['doc_uid', 'group_id', 'split']), key(other.docRows, ['doc_uid', 'group_id', 'split']));
    assert.deepEqual(key(built.sampleRows, ['sample_uid', 'group_id', 'split']), key(other.sampleRows, ['sample_uid', 'group_id', 'split']));
    assert.deepEqual(key(built.datasetRows, ['obs_uid', 'group_id', 'split']), key(other.datasetRows, ['obs_uid', 'group_id', 'split']));
    assert.deepEqual(key(built.componentRows, ['component_uid', 'sample_uid', 'group_id', 'split']), key(other.componentRows, ['component_uid', 'sample_uid', 'group_id', 'split']));
    assert.deepEqual(key(built.processStepRows, ['step_uid', 'sample_uid', 'group_id', 'split']), key(other.processStepRows, ['step_uid', 'sample_uid', 'group_id', 'split']));
    assert.deepEqual(key(built.formulationContextRows, ['context_uid', 'sample_uid', 'group_id', 'split']), key(other.formulationContextRows, ['context_uid', 'sample_uid', 'group_id', 'split']));
    assert.ok(built.datasetRows.every((r) => r.source_batch_id !== other.datasetRows.find((x) => x.obs_uid === r.obs_uid).source_batch_id));
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});
