import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEST_CONDITION_COLUMNS, normalizeTestCondition, testTypeForProperty,
  verifyTestConditionEvidence, testConditionKey, testConditionRow,
} from '../src/conditions.js';
import { deriveTestConditionRows, BATCH_FILES } from '../src/export.js';
import { writeBatchFiles } from '../src/export.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function close(actual, expected, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} !~ ${expected}`);
}

test('conditions: property-to-test-type mapping covers the three core families', () => {
  assert.equal(testTypeForProperty('probe_tack'), 'probe_tack');
  assert.equal(testTypeForProperty('probe_tack_N'), 'probe_tack');
  assert.equal(testTypeForProperty('loop_tack'), 'loop_tack');
  assert.equal(testTypeForProperty('peel_180'), 'peel');
  assert.equal(testTypeForProperty('peel_90'), 'peel');
  assert.equal(testTypeForProperty('holding_time'), 'static_shear');
  assert.equal(testTypeForProperty('holding_displacement'), 'static_shear');
  assert.equal(testTypeForProperty('tg_C'), '');
});

test('conditions: peel normalization converts speed/dwell/width, keeps temperature/humidity and angle', () => {
  const c = normalizeTestCondition({
    temperature_value: 23, temperature_unit: '°C',
    relative_humidity_value: 50, relative_humidity_unit: '%RH',
    peel_speed_value: 300, peel_speed_unit: 'mm/min',
    peel_dwell_time_value: 30, peel_dwell_time_unit: 'min',
    peel_specimen_width_value: 25, peel_specimen_width_unit: 'mm',
    condition_evidence_quote: 'peeled at 300 mm/min after 30 min dwell', condition_evidence_page: 3,
  }, { property: 'peel_180', angle: '180' });
  assert.equal(c.peel_angle_deg, 180);
  close(c.peel_speed_mm_s, 5);
  close(c.peel_dwell_time_s, 1800);
  assert.equal(c.peel_specimen_width_mm, 25);
  assert.equal(c.test_temperature_C, 23);
  assert.equal(c.relative_humidity_pct, 50);
  assert.equal(c.condition_evidence_page, 3);
  assert.equal(c.condition_evidence_verified, false);
  assert.equal(c.notes, '');
});

test('conditions: loop-tack and static-shear normalization converts units and derives lap area without imputation', () => {
  const loop = normalizeTestCondition({
    loop_tack_specimen_width_value: 25, loop_tack_specimen_width_unit: 'mm',
    loop_tack_contact_area_value: 25, loop_tack_contact_area_unit: 'cm²',
    loop_tack_contact_time_value: 5, loop_tack_contact_time_unit: 's',
    loop_tack_separation_speed_value: 300, loop_tack_separation_speed_unit: 'mm/min',
  }, { property: 'loop_tack' });
  assert.equal(loop.loop_tack_specimen_width_mm, 25);
  close(loop.loop_tack_contact_area_mm2, 2500);
  assert.equal(loop.loop_tack_contact_time_s, 5);
  close(loop.loop_tack_separation_speed_mm_s, 5);
  assert.equal(loop.peel_angle_deg, null);

  const shear = normalizeTestCondition({
    temperature_value: 296.15, temperature_unit: 'K',
    static_shear_load_value: 500, static_shear_load_unit: 'g',
    lap_joint_width_value: 25, lap_joint_width_unit: 'mm',
    lap_joint_length_value: 12.5, lap_joint_length_unit: 'mm',
    static_shear_dwell_time_value: 20, static_shear_dwell_time_unit: 'min',
    static_shear_test_duration_value: 24, static_shear_test_duration_unit: 'h',
  }, { property: 'holding_time' });
  close(shear.test_temperature_C, 23);
  close(shear.static_shear_load_N, 4.903325, 1e-5);
  assert.equal(shear.static_shear_load_source, 'reported_mass_as_load');
  assert.equal(shear.lap_joint_width_mm, 25);
  assert.equal(shear.lap_joint_length_mm, 12.5);
  close(shear.lap_joint_area_mm2, 312.5);
  assert.equal(shear.lap_joint_area_source, 'derived_width_x_length');
  assert.equal(shear.static_shear_dwell_time_s, 1200);
  assert.equal(shear.static_shear_test_duration_s, 86400);
  assert.match(shear.notes, /reported as mass/);
  assert.match(shear.notes, /lap width × lap length/);

  const reported = normalizeTestCondition({
    static_shear_load_value: 1.5, static_shear_load_unit: 'N',
    lap_joint_area_value: 200, lap_joint_area_unit: 'mm²',
  }, { property: 'holding_displacement' });
  assert.equal(reported.static_shear_load_N, 1.5);
  assert.equal(reported.static_shear_load_source, 'reported');
  assert.equal(reported.lap_joint_area_mm2, 200);
  assert.equal(reported.lap_joint_area_source, 'reported');
  assert.equal(reported.static_shear_test_duration_s, null);
});

test('conditions: invalid values are ignored with notes; no condition/fallback temperature yields null', () => {
  const c = normalizeTestCondition({
    temperature_value: 'not-a-number', temperature_unit: '°C',
    relative_humidity_value: 150, relative_humidity_unit: '%',
    peel_specimen_width_value: 0, peel_specimen_width_unit: 'mm',
    peel_speed_value: 300, peel_speed_unit: 'furlongs/fortnight',
  }, { property: 'peel_180' });
  assert.equal(c, null);
  const d = normalizeTestCondition({
    peel_speed_value: 300, peel_speed_unit: 'furlongs/fortnight',
    temperature_value: 25, temperature_unit: '°C',
  }, { property: 'peel_180' });
  assert.equal(d.peel_speed_mm_s, null);
  assert.equal(d.test_temperature_C, 25);
  assert.match(d.notes, /not recognized/);
  assert.equal(normalizeTestCondition({}, { property: 'peel_180' }), null);
  assert.equal(normalizeTestCondition(null, { property: 'peel_180' }), null);
  assert.equal(normalizeTestCondition({ peel_speed_value: 1 }, { property: 'probe_tack' }), null);
  const fb = normalizeTestCondition({ peel_specimen_width_value: 25, peel_specimen_width_unit: 'mm' },
    { property: 'peel_180', angle: '90', fallbackTemperatureC: 23, fallbackPage: 7 });
  assert.equal(fb.peel_angle_deg, 90);
  assert.equal(fb.test_temperature_C, 23);
  assert.equal(fb.condition_evidence_page, 7);
});

test('conditions: evidence verification searches pages and flags missing quotes', () => {
  const pages = [{ num: 1, text: 'other text' }, { num: 4, text: 'The peel test was run at 300 mm/min and 23 °C.' }];
  const c = normalizeTestCondition({
    peel_speed_value: 300, peel_speed_unit: 'mm/min', temperature_value: 23, temperature_unit: '°C',
    condition_evidence_quote: 'run at 300 mm/min and 23 °C', condition_evidence_page: 1,
  }, { property: 'peel_180' });
  verifyTestConditionEvidence(c, pages);
  assert.equal(c.condition_evidence_verified, true);
  assert.equal(c.condition_evidence_page, 4);
  const bad = normalizeTestCondition({ peel_speed_value: 1, peel_speed_unit: 'mm/min', condition_evidence_quote: 'never said' }, { property: 'peel_180' });
  verifyTestConditionEvidence(bad, pages);
  assert.equal(bad.condition_evidence_verified, false);
});

test('conditions: unified row projection covers peel fallback angle, probe projection, unknown and blank conditions', () => {
  assert.ok(TEST_CONDITION_COLUMNS.includes('peel_speed_mm_s'));
  assert.ok(TEST_CONDITION_COLUMNS.includes('lap_joint_area_mm2'));
  assert.ok(TEST_CONDITION_COLUMNS.includes('contact_force_N'));
  assert.equal(TEST_CONDITION_COLUMNS.at(-1), 'notes');
  const result = {
    batchId: 'COND-1',
    observations: [
      { observation_id: 'O1', sample_id: 'F001', sample_label: 'PSA-1', doi: '10.1/a', property: 'peel_180', peel_angle: '180', test_method: '180° peel, 300 mm/min',
        test_condition: { peel_speed_mm_s: 5, test_temperature_C: 23, condition_evidence_verified: true, condition_evidence_quote: '300 mm/min' } },
      { observation_id: 'O2', sample_id: 'U001', sample_label: 'PSA-2', property: 'loop_tack', test_method: '' },
      { observation_id: 'O3', sample_id: 'F001', sample_label: 'PSA-1', property: 'probe_tack', test_method: 'probe tack' },
      { observation_id: 'O4', sample_id: 'F001', sample_label: 'PSA-1', property: 'unknown_prop' },
    ],
    probeConditions: [{
      observation_id: 'O3', probe_material: 'glass', probe_shape: 'flat_cylindrical', probe_diameter_mm: 5,
      contact_force_N: 0.5, contact_pressure_kPa: 25.46, contact_time_s: 1, separation_speed_mm_s: 10,
      probe_condition_verified: true, probe_condition_quote: 'glass probe', probe_condition_page: 2,
    }],
  };
  const rows = deriveTestConditionRows(result);
  assert.deepEqual(rows.map((r) => r.observation_id), ['O1', 'O2', 'O3', 'O4']);
  assert.equal(rows.length, result.observations.length);
  assert.equal(rows[0].batch_id, 'COND-1');
  assert.equal(rows[0].test_type, 'peel');
  assert.equal(rows[0].peel_angle_deg, 180);
  assert.equal(rows[0].peel_speed_mm_s, 5);
  assert.equal(rows[0].condition_evidence_verified, true);
  assert.equal(rows[1].test_type, 'loop_tack');
  assert.equal(rows[1].loop_tack_specimen_width_mm, '');
  assert.equal(rows[1].test_temperature_C, '');
  assert.equal(rows[2].test_type, 'probe_tack');
  assert.equal(rows[2].probe_material, 'glass');
  assert.equal(rows[2].contact_force_N, 0.5);
  assert.equal(rows[2].condition_evidence_verified, true);
  assert.equal(rows[3].test_type, '');
});

test('conditions: writeBatchFiles emits test_conditions.csv/xlsx/sqlite while keeping probe_conditions', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-conditions-'));
  try {
    const outDir = path.join(root, 'COND-1');
    const res = {
      batchId: 'COND-1', batchDir: outDir, status: 'done', createdAt: '2026-12-25 12:00:00',
      docs: [{ key: 'd1', title: 'Fixture', doi: '10.1/a', year: 2026, source: 'local', source_type: 'pdf', file: 'd1.pdf',
        status: 'done', numPages: 2, textChars: 20, samples: [], observations: [], errors: [], durationMs: 1, model: 'fake', pluginVersion: '0.7.0' }],
      samples: [{ sample_id: 'F001', sample_label: 'PSA-1', doi: '10.1/a', title: 'Fixture', year: 2026 }],
      observations: [
        { observation_id: 'O1', sample_id: 'F001', sample_label: 'PSA-1', doi: '10.1/a', property: 'peel_180', peel_angle: '180',
          value_standard: 1.2, unit_standard: 'N/mm', value_original: 1.2, unit_original: 'N/mm', evidence_verified: true, page: 1,
          test_condition: { peel_speed_mm_s: 5, test_temperature_C: 23, condition_evidence_quote: '300 mm/min', condition_evidence_verified: true } },
        { observation_id: 'O2', sample_id: 'F001', sample_label: 'PSA-1', doi: '10.1/a', property: 'probe_tack',
          value_standard: 170000, unit_standard: 'Pa', value_original: 170, unit_original: 'kPa', evidence_verified: true, page: 2 },
      ],
      probeConditions: [], components: [], testConditions: [], pluginVersion: '0.7.0', errors: [],
    };
    const w = writeBatchFiles(outDir, res, () => {});
    assert.ok(w.files.includes(BATCH_FILES.testConditions));
    assert.ok(fs.existsSync(path.join(outDir, BATCH_FILES.testConditions)));
    assert.ok(fs.existsSync(path.join(outDir, BATCH_FILES.probeConditions)));
    assert.ok(fs.readFileSync(path.join(outDir, BATCH_FILES.xlsx('COND-1'))).includes(Buffer.from('测试条件', 'utf8')));
    assert.equal(res.testConditions.length, 2);
    assert.equal(res.testConditions[1].probe_shape, 'unknown');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
