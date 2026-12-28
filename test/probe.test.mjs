import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROBE_CONDITION_COLUMNS, PROBE_PROPERTIES, PROBE_SHAPES,
  compactProbeUnit, isProbeProperty, normalizeProbeCondition, normalizeProbeShape,
  probeConditionKey, probeConditionRow, verifyProbeConditionEvidence,
} from '../src/probe.js';
import { assignIds, normObservation, runExtraction } from '../src/extract.js';
import { normFigureObservations } from '../src/figures.js';
import { OBS_SYSTEM, SAMPLE_SYSTEM } from '../src/prompts.js';
import { parseCsv } from '../src/util.js';

const close = (actual, expected, rel = 1e-5) => {
  assert.ok(Number.isFinite(actual), `expected finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= Math.max(1e-9, Math.abs(expected) * rel), `${actual} !~ ${expected}`);
};
const page2 = 'The crosslinked acrylic PSA was tested with a flat-ended cylindrical stainless steel probe (diameter 5 mm). The probe contacted the adhesive for 1 s under a 0.5 N preload, then separated at 10 mm/s at 25 °C. Peak tack stress was 120 kPa.';

test('ontology: only probe tack observations carry conditions', () => {
  assert.deepEqual(PROBE_PROPERTIES, ['probe_tack', 'probe_tack_N']);
  assert.ok(isProbeProperty('probe_tack'));
  assert.ok(isProbeProperty('probe_tack_N'));
  assert.ok(!isProbeProperty('loop_tack'));
  assert.ok(!isProbeProperty('peel_180'));
  assert.equal(PROBE_CONDITION_COLUMNS.length, 21);
  assert.equal(new Set(PROBE_CONDITION_COLUMNS).size, 21);
  assert.ok(PROBE_SHAPES.includes('flat_cylindrical'));
  assert.ok(PROBE_SHAPES.includes('spherical'));
});

test('units and shapes normalize without losing meaning', () => {
  assert.equal(compactProbeUnit(' N·mm⁻² '), 'nmm-2');
  assert.equal(compactProbeUnit('kPa'), 'kpa');
  assert.equal(compactProbeUnit('°C'), '°c');
  assert.equal(normalizeProbeShape('Flat-ended cylindrical'), 'flat_cylindrical');
  assert.equal(normalizeProbeShape('hemispherical'), 'spherical');
  assert.equal(normalizeProbeShape('annular probe'), 'annular');
  assert.equal(normalizeProbeShape('rectangular flat punch'), 'rectangular_flat');
  assert.equal(normalizeProbeShape(''), 'unknown');
  assert.equal(normalizeProbeShape('custom titanium geometry'), 'other');
});

test('flat cylindrical probe: canonical units and nominal area derivation', () => {
  const cond = normalizeProbeCondition({
    probe_material: 'stainless steel', probe_shape: 'Flat-ended cylindrical',
    probe_diameter_value: 5, probe_diameter_unit: 'mm',
    contact_force_value: 500, contact_force_unit: 'mN',
    contact_time_value: 1000, contact_time_unit: 'ms',
    separation_speed_value: 600, separation_speed_unit: 'mm/min',
    test_temperature_C: 25, evidence_quote: page2, page: 2,
  });
  assert.equal(cond.probe_shape, 'flat_cylindrical');
  assert.equal(cond.probe_material, 'stainless steel');
  assert.equal(cond.probe_diameter_mm, 5);
  close(cond.probe_area_mm2, Math.PI * 25 / 4);
  close(cond.contact_force_N, 0.5);
  assert.equal(cond.contact_force_source, 'reported');
  close(cond.contact_pressure_kPa, 0.5 / (Math.PI * 25 / 4) * 1000);
  assert.equal(cond.contact_pressure_source, 'derived_flat_probe');
  close(cond.contact_time_s, 1);
  close(cond.separation_speed_mm_s, 10);
  assert.equal(cond.test_temperature_C, 25);
  assert.equal(cond.probe_condition_page, 2);
  assert.equal(cond.probe_condition_verified, false);
  assert.match(cond.notes, /derived as nominal force/);
});

test('flat cylindrical probe: pressure-only derives force; reported values win', () => {
  const fromPressure = normalizeProbeCondition({
    probe_shape: 'flat_cylindrical', probe_diameter_value: '2.54', probe_diameter_unit: 'cm',
    contact_pressure_value: 5000, contact_pressure_unit: 'Pa',
  });
  close(fromPressure.probe_diameter_mm, 25.4);
  const area = Math.PI * 25.4 ** 2 / 4;
  close(fromPressure.probe_area_mm2, area, 2e-5);
  close(fromPressure.contact_pressure_kPa, 5);
  assert.equal(fromPressure.contact_pressure_source, 'reported');
  close(fromPressure.contact_force_N, 5 * 0.001 * area, 1e-4);
  assert.equal(fromPressure.contact_force_source, 'derived_flat_probe');

  const both = normalizeProbeCondition({
    probe_shape: 'flat_cylindrical', probe_diameter_value: 8, probe_diameter_unit: 'mm',
    contact_force_value: 1, contact_force_unit: 'N',
    contact_pressure_value: 20, contact_pressure_unit: 'kPa',
  });
  close(both.probe_area_mm2, Math.PI * 16);
  assert.equal(both.contact_force_N, 1);
  assert.equal(both.contact_pressure_kPa, 20);
  assert.equal(both.contact_force_source, 'reported');
  assert.equal(both.contact_pressure_source, 'reported');

  const psi = normalizeProbeCondition({ probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm', contact_pressure_value: 1, contact_pressure_unit: 'psi' });
  close(psi.contact_pressure_kPa, 6.894757293168);
});

test('non-flat or unknown geometry never gets geometric-derived fields', () => {
  for (const shape of ['spherical', 'annular', 'rectangular_flat', 'custom', '']) {
    const cond = normalizeProbeCondition({
      probe_shape: shape, probe_diameter_value: 5, probe_diameter_unit: 'mm',
      contact_force_value: 0.5, contact_force_unit: 'N',
      contact_pressure_value: 20, contact_pressure_unit: 'kPa',
    });
    assert.ok(cond, `condition should be retained for shape "${shape}"`);
    assert.equal(cond.probe_area_mm2, null);
    close(cond.contact_force_N, 0.5);
    close(cond.contact_pressure_kPa, 20);
    assert.equal(cond.contact_force_source, 'reported');
    assert.equal(cond.contact_pressure_source, 'reported');
  }
  const sphere = normalizeProbeCondition({ probe_shape: 'spherical', probe_diameter_value: 5, probe_diameter_unit: 'mm', contact_force_value: 0.5, contact_force_unit: 'N' });
  assert.equal(sphere.probe_area_mm2, null);
  assert.equal(sphere.contact_pressure_kPa, null);
  assert.equal(sphere.contact_pressure_source, '');
});

test('radius is doubled only for the probe dimension; units for time/speed/temperature/force convert', () => {
  const cond = normalizeProbeCondition({
    probe_shape: 'flat_cylindrical', probe_radius_value: 2.5, probe_radius_unit: 'mm',
    contact_force_value: 1, contact_force_unit: 'kgf',
    contact_time_value: 2, contact_time_unit: 'min',
    separation_speed_value: 5, separation_speed_unit: 'µm/s',
    temperature_value: 77, temperature_unit: '°F',
  });
  close(cond.probe_diameter_mm, 5);
  close(cond.contact_force_N, 9.80665);
  close(cond.contact_time_s, 120);
  close(cond.separation_speed_mm_s, 0.005);
  close(cond.test_temperature_C, 25);
  assert.match(cond.notes, /derived from reported radius/);

  assert.equal(normalizeProbeCondition({ temperature_value: 300, temperature_unit: 'K' }).test_temperature_C, 26.85);
  close(normalizeProbeCondition({ contact_force_value: 1, contact_force_unit: 'lbf', probe_shape: 'unknown' }).contact_force_N, 4.4482216153);
  close(normalizeProbeCondition({ contact_pressure_value: 1, contact_pressure_unit: 'kgf/cm²', probe_shape: 'unknown' }).contact_pressure_kPa, 98.0665);
  close(normalizeProbeCondition({ contact_pressure_value: 1, contact_pressure_unit: 'N cm⁻²', probe_shape: 'unknown' }).contact_pressure_kPa, 10);
  close(normalizeProbeCondition({ contact_pressure_value: 2, contact_pressure_unit: 'N·mm⁻²', probe_shape: 'unknown' }).contact_pressure_kPa, 2000);
  close(normalizeProbeCondition({ separation_speed_value: 60, separation_speed_unit: 'mm sec⁻¹', probe_shape: 'unknown' }).separation_speed_mm_s, 60);
  close(normalizeProbeCondition({ separation_speed_value: 1, separation_speed_unit: 'in/min', probe_shape: 'unknown' }).separation_speed_mm_s, 25.4 / 60);
});

test('missing, zero, negative or unrecognized quantities stay empty and are audited', () => {
  assert.equal(normalizeProbeCondition(null), null);
  assert.equal(normalizeProbeCondition({}), null);
  assert.equal(normalizeProbeCondition({ probe_shape: 'unknown', notes: 'not reported' }), null);
  assert.equal(normalizeProbeCondition({}, { fallbackTemperatureC: 25 }), null, 'fallback temperature alone must not create a record');
  const bad = normalizeProbeCondition({
    probe_shape: 'flat_cylindrical', probe_diameter_value: -5, probe_diameter_unit: 'mm',
    contact_time_value: 2, contact_time_unit: 'fortnights',
    contact_pressure_value: 100, contact_pressure_unit: 'psi',
    probe_material: 'glass',
  });
  assert.equal(bad.probe_diameter_mm, null);
  assert.equal(bad.probe_area_mm2, null);
  close(bad.contact_pressure_kPa, 100 * 6.894757293168, 2e-6);
  assert.equal(bad.contact_force_N, null, 'without a valid diameter, force must not be derived');
  assert.equal(bad.contact_pressure_source, 'reported');
  const invalidPressure = normalizeProbeCondition({ probe_shape: 'spherical', contact_pressure_value: -1, contact_pressure_unit: 'kPa' });
  assert.ok(invalidPressure, 'the reported probe shape is still a condition');
  assert.equal(invalidPressure.contact_pressure_kPa, null);
  assert.equal(invalidPressure.contact_pressure_source, '');
  assert.match(invalidPressure.notes, /negative value/);
  assert.equal(normalizeProbeCondition({ contact_pressure_value: -1, contact_pressure_unit: 'kPa' }), null);
  const unknown = normalizeProbeCondition({ probe_shape: 'unknown', contact_time_value: 2, contact_time_unit: 'fortnights', probe_material: 'glass' });
  assert.equal(unknown.contact_time_s, null);
  assert.match(unknown.notes, /not recognized/);
  const zeroDia = normalizeProbeCondition({ probe_shape: 'flat_cylindrical', probe_diameter_value: 0, probe_diameter_unit: 'mm', probe_material: 'steel' });
  assert.equal(zeroDia.probe_diameter_mm, null);
  assert.match(zeroDia.notes, /non-positive/);
});

test('top-level temperature is inherited but never overrides an explicitly reported one', () => {
  const inherited = normalizeProbeCondition({ probe_shape: 'unknown', contact_force_value: 0.5, contact_force_unit: 'N' }, { fallbackTemperatureC: 23, fallbackPage: 4 });
  assert.equal(inherited.test_temperature_C, 23);
  assert.equal(inherited.probe_condition_page, 4);
  const explicit = normalizeProbeCondition({ probe_shape: 'unknown', contact_force_value: 0.5, contact_force_unit: 'N', test_temperature_C: 40 }, { fallbackTemperatureC: 23, fallbackPage: 4 });
  assert.equal(explicit.test_temperature_C, 40);
});

test('evidence verification searches claimed page first, corrects the page, and flags misses', () => {
  const cond = normalizeProbeCondition({ probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm', evidence_quote: 'diameter 5 mm', page: 2 });
  const pages = [{ num: 1, text: page2 }, { num: 2, text: 'Results and discussion. Peak tack stress was 120 kPa.' }];
  const returned = verifyProbeConditionEvidence(cond, pages);
  assert.equal(returned, cond);
  assert.equal(cond.probe_condition_verified, true);
  assert.equal(cond.probe_condition_page, 1);
  const miss = normalizeProbeCondition({ probe_shape: 'flat_cylindrical', probe_material: 'quartz', evidence_quote: 'a fused quartz hemispherical indenter was used at 80 degrees', page: 2 });
  verifyProbeConditionEvidence(miss, pages);
  assert.equal(miss.probe_condition_verified, false);
  const noQuote = normalizeProbeCondition({ probe_shape: 'unknown', probe_material: 'steel' });
  verifyProbeConditionEvidence(noQuote, [{ num: 1, text: 'steel' }]);
  assert.equal(noQuote.probe_condition_verified, false);
});

test('dedupe key separates distinct test conditions and row links to observation_id', () => {
  const base = { probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm', contact_force_value: 0.5, contact_force_unit: 'N', contact_time_value: 1, contact_time_unit: 's' };
  const a = normalizeProbeCondition(base);
  const b = normalizeProbeCondition({ ...base, contact_time_value: 5 });
  const c = normalizeProbeCondition({ ...base });
  assert.notEqual(probeConditionKey(a), probeConditionKey(b));
  assert.equal(probeConditionKey(a), probeConditionKey(c));
  assert.equal(probeConditionKey(null), '');
  a.probe_condition_verified = true;
  const row = probeConditionRow({ batchId: 'B1', observationId: 'O-1', sampleId: 'S-1', sampleLabel: 'A1', doi: '10.1/x', property: 'probe_tack' }, a);
  assert.deepEqual(Object.keys(row), PROBE_CONDITION_COLUMNS);
  assert.equal(row.observation_id, 'O-1');
  assert.equal(row.batch_id, 'B1');
  assert.equal(row.probe_condition_verified, true);
  assert.equal(row.probe_shape, 'flat_cylindrical');
});

test('normObservation attaches conditions only to probe tack and keeps primary value untouched', () => {
  const doc = { numPages: 2, pages: [{ num: 1, text: page2 }, { num: 2, text: 'Results. Peak tack stress was 120 kPa.' }] };
  const chunk = { pageNums: [2] };
  const raw = {
    sample_label: 'A1', property: 'probe_tack', value_original: 120, unit_original: 'kPa',
    test_temperature_C: 25, page: 2, evidence: 'Table 2', evidence_quote: 'Peak tack stress was 120 kPa.',
    probe_condition: {
      probe_material: 'stainless steel', probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm',
      contact_force_value: 0.5, contact_force_unit: 'N', contact_time_value: 1, contact_time_unit: 's',
      separation_speed_value: 10, separation_speed_unit: 'mm/s', evidence_quote: 'flat-ended cylindrical stainless steel probe (diameter 5 mm)', page: 2,
    },
  };
  const obs = normObservation(raw, chunk, doc);
  assert.equal(obs.property, 'probe_tack');
  assert.equal(obs.value_standard, 120000);
  assert.equal(obs.unit_standard, 'Pa');
  assert.equal(obs.test_temperature_C, 25);
  assert.ok(obs.probe_condition);
  close(obs.probe_condition.probe_area_mm2, Math.PI * 25 / 4);
  close(obs.probe_condition.contact_pressure_kPa, 0.5 / (Math.PI * 25 / 4) * 1000);
  close(obs.probe_condition.contact_time_s, 1);
  close(obs.probe_condition.separation_speed_mm_s, 10);
  assert.equal(obs.probe_condition.test_temperature_C, 25);
  verifyProbeConditionEvidence(obs.probe_condition, doc.pages, obs.page);
  assert.equal(obs.probe_condition.probe_condition_verified, true);
  assert.equal(obs.probe_condition.probe_condition_page, 1);

  const leak = normObservation({ ...raw, property: 'loop_tack', value_original: 2, unit_original: 'N', value_standard: 2, unit_standard: 'N/25mm' }, chunk, doc);
  assert.equal(leak.probe_condition, undefined, 'non-probe observations must never carry probe conditions');
});

test('figure points inherit figure/series conditions and point-level fields override defaults', () => {
  const fig = {
    figure: 'Figure 3', property: 'probe_tack', unit: 'kPa',
    probe_condition: { probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm', probe_material: 'stainless steel' },
    series: [{
      legend: 'A1', x: [1, 2], y: [100, 150],
      probe_condition: { contact_force_value: 0.5, contact_force_unit: 'N' },
      points: [{ x: 1, value: 100 }, { x: 2, value: 150, probe_condition: { contact_time_value: 5, contact_time_unit: 's' } }],
    }],
  };
  const out = normFigureObservations(fig, { page: 2, captions: [] }, new Map(), '');
  assert.equal(out.length, 2);
  assert.equal(out[0].property, 'probe_tack');
  assert.ok(out[0].probe_condition && out[1].probe_condition);
  close(out[0].probe_condition.contact_force_N, 0.5);
  close(out[0].probe_condition.probe_area_mm2, Math.PI * 25 / 4);
  assert.equal(out[0].probe_condition.contact_time_s, null);
  assert.equal(out[1].probe_condition.probe_shape, 'flat_cylindrical');
  close(out[1].probe_condition.contact_force_N, 0.5);
  close(out[1].probe_condition.contact_time_s, 5);
  const nonProbe = normFigureObservations({ ...fig, property: 'peel_180' }, { page: 2, captions: [] }, new Map(), '');
  assert.ok(nonProbe.length > 0);
  assert.ok(nonProbe.every((o) => o.probe_condition === undefined));
});

test('batch writers export probe_conditions CSV, paired SQLite rows, dedicated XLSX sheet, and legacy-compatible empty table', async () => {
  const { writeBatchFiles, BATCH_FILES } = await import('../src/export.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-probe-export-'));
  const batchId = 'TEST-PROBE';
  const pages = [{ num: 1, text: page2 }, { num: 2, text: 'Results. Peak tack stress was 120 kPa.' }];
  const rawObs = {
    sample_label: 'A1', property: 'probe_tack', value_original: 120, unit_original: 'kPa', test_temperature_C: 25,
    page: 2, evidence: 'Table 2', evidence_quote: 'Peak tack stress was 120 kPa.',
    probe_condition: { probe_material: 'stainless steel', probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm', contact_force_value: 0.5, contact_force_unit: 'N', contact_time_value: 1, contact_time_unit: 's', separation_speed_value: 10, separation_speed_unit: 'mm/s', evidence_quote: 'diameter 5 mm', page: 2 },
  };
  const obsA = normObservation(rawObs, { pageNums: [2] }, { numPages: 2, pages });
  verifyProbeConditionEvidence(obsA.probe_condition, pages, obsA.page);
  const obsB = normObservation({ ...rawObs, probe_condition: { ...rawObs.probe_condition, contact_time_value: 5 }, value_original: 90, evidence_quote: 'Peak tack stress was 120 kPa.' }, { pageNums: [2] }, { numPages: 2, pages });
  const condA = probeConditionRow({ batchId, observationId: 'O-1', sampleId: 'S-1', sampleLabel: 'A1', doi: '10.1/x', property: 'probe_tack' }, obsA.probe_condition);
  const condB = probeConditionRow({ batchId, observationId: 'O-2', sampleId: 'S-1', sampleLabel: 'A1', doi: '10.1/x', property: 'probe_tack' }, obsB.probe_condition);
  const result = {
    batchId, createdAt: '2026-12-25 10:00:00', status: 'done',
    docs: [{ key: '01-doc', title: 'Probe tack study', doi: '10.1/x', year: 2026, source: 'local_pdf', source_type: 'journal', file: 'doc.pdf', status: 'done', numPages: 2, samples: [{ sample_label: 'A1' }], observations: [{ evidence_verified: true }, { evidence_verified: true }], errors: [], durationMs: 1 }],
    samples: [{ batch_id: batchId, sample_id: 'S-1', sample_label: 'A1', doi: '10.1/x', title: 'Probe tack study', formulation: 'A', process: 'dried' }],
    observations: [
      { batch_id: batchId, observation_id: 'O-1', sample_id: 'S-1', sample_label: 'A1', doi: '10.1/x', property: 'probe_tack', value_standard: obsA.value_standard, unit_standard: 'Pa', evidence_verified: true, page: 2 },
      { batch_id: batchId, observation_id: 'O-2', sample_id: 'S-1', sample_label: 'A1', doi: '10.1/x', property: 'probe_tack', value_standard: obsB.value_standard, unit_standard: 'Pa', evidence_verified: true, page: 2 },
    ],
    probeConditions: [condA, condB],
  };
  const out = path.join(root, 'with-probe');
  const first = writeBatchFiles(out, structuredClone(result));
  assert.equal(first.counts.probeObservations, 2);
  assert.equal(first.counts.probeConditions, 2);
  assert.ok(first.files.includes(BATCH_FILES.probeConditions));
  const csv = fs.readFileSync(path.join(out, BATCH_FILES.probeConditions), 'utf8');
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], PROBE_CONDITION_COLUMNS);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][PROBE_CONDITION_COLUMNS.indexOf('observation_id')], 'O-1');
  assert.equal(rows[2][PROBE_CONDITION_COLUMNS.indexOf('contact_time_s')], '5');
  assert.equal(rows[1][PROBE_CONDITION_COLUMNS.indexOf('probe_condition_verified')], 'true');
  const report = fs.readFileSync(path.join(out, BATCH_FILES.report), 'utf8');
  assert.match(report, /结构化探针条件记录 \| 2 \/ 2 条探针观测/);
  assert.match(report, /probe_conditions\.csv/);
  const xlsx = fs.readFileSync(path.join(out, `PSA_${batchId}.xlsx`));
  assert.ok(xlsx.includes(Buffer.from('<sheet name="探针测试条件"', 'utf8')), 'XLSX workbook should declare the dedicated probe-conditions sheet');
  assert.ok(xlsx.includes(Buffer.from('<sheet name="样品配方"', 'utf8')));
  const sqlite = await import('node:sqlite').catch(() => null);
  if (sqlite && first.files.includes(`PSA_${batchId}.sqlite`)) {
    const db = new sqlite.DatabaseSync(path.join(out, `PSA_${batchId}.sqlite`), { readOnly: true });
    try {
      const joined = db.prepare('SELECT p.observation_id, p.contact_time_s, p.contact_pressure_kPa, p.probe_condition_verified, o.property FROM probe_conditions p JOIN observations o ON o.observation_id = p.observation_id ORDER BY p.observation_id').all();
      assert.equal(joined.length, 2);
      assert.equal(joined[0].observation_id, 'O-1');
      assert.equal(joined[0].property, 'probe_tack');
      close(joined[0].contact_time_s, 1);
      close(joined[0].contact_pressure_kPa, 0.5 / (Math.PI * 25 / 4) * 1000);
      assert.equal(joined[0].probe_condition_verified, 1);
      assert.equal(joined[1].contact_time_s, 5);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM samples').get().c, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM observations').get().c, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM documents').get().c, 1);
    } finally { db.close(); }
  }

  // Legacy result.json (no probeConditions and no nested probe_condition) still exports cleanly.
  const legacy = structuredClone(result);
  delete legacy.probeConditions;
  delete legacy.probe_conditions;
  for (const o of legacy.observations) delete o.probe_condition;
  const outLegacy = path.join(root, 'legacy');
  const second = writeBatchFiles(outLegacy, legacy);
  assert.equal(second.counts.probeConditions, 0);
  assert.equal(second.counts.probeObservations, 2);
  const empty = fs.readFileSync(path.join(outLegacy, BATCH_FILES.probeConditions), 'utf8');
  assert.deepEqual(parseCsv(empty), [PROBE_CONDITION_COLUMNS]);
  assert.ok(fs.existsSync(path.join(outLegacy, `PSA_${batchId}.xlsx`)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('assignIds links flat probe rows to their observation and sample ids only when conditioned', () => {
  const sample = { sample_label: 'PSA-1' };
  const conditioned = normalizeProbeCondition({
    probe_material: 'stainless steel', probe_shape: 'flat cylindrical punch',
    probe_diameter_value: 5, probe_diameter_unit: 'mm',
    contact_force_value: 0.5, contact_force_unit: 'N',
    contact_time_value: 1, contact_time_unit: 's',
    evidence_quote: 'flat-ended cylindrical stainless steel probe', page: 2,
  }, { fallbackPage: 2 });
  const result = {
    batchId: 'NB-261225-1000', createdAt: '2026-12-25 10:00:00',
    docs: [{
      key: '01-probe', doi: '10.1/probe', file: 'probe.pdf', title: 'Probe study',
      samples: [sample],
      observations: [
        { _sample: sample, sample_label: 'PSA-1', property: 'probe_tack', value_standard: 120000, probe_condition: conditioned },
        { _sample: sample, sample_label: 'PSA-1', property: 'loop_tack', value_standard: 3.2 },
        { _sample: sample, sample_label: 'PSA-1', property: 'probe_tack_N', value_standard: 0.5, probe_condition: { ...conditioned } },
      ],
    }],
  };
  assignIds(result);
  assert.equal(result.samples.length, 1);
  assert.equal(result.observations.length, 3);
  assert.equal(result.probeConditions.length, 2);
  const [first, second] = result.probeConditions;
  assert.equal(first.observation_id, result.observations[0].observation_id);
  assert.equal(first.sample_id, result.samples[0].sample_id);
  assert.equal(first.property, 'probe_tack');
  assert.equal(first.probe_shape, 'flat_cylindrical');
  assert.equal(first.contact_force_N, 0.5);
  assert.equal(second.observation_id, result.observations[2].observation_id);
  assert.equal(second.property, 'probe_tack_N');
  assert.ok(!result.probeConditions.some((row) => row.observation_id === result.observations[1].observation_id));
});

function tinyProbePdf() {
  const lines = [
    'Journal of Adhesive Science, 2026, DOI: 10.1234/probe.test',
    'Probe tack study of model pressure-sensitive adhesive PSA-1',
    'Abstract',
    'This paper describes the preparation and the probe tack testing of a model pressure sensitive adhesive.',
    'The adhesive was coated on a polyethylene terephthalate film and dried at seventy degrees Celsius.',
    'The thickness of the dried adhesive layer was about fifty micrometres for every specimen.',
    'Methods',
    'The probe was a flat-ended cylindrical stainless steel probe with a diameter of 5 mm.',
    'The probe contacted the adhesive for 1 s under a contact force of 0.5 N in air.',
    'The probe was separated from the adhesive at a speed of 10 mm/s at 25 C.',
    'Results and discussion',
    'Peak probe tack stress was 120 kPa for sample PSA-1.',
    'The result was averaged over five repeated measurements on fresh specimens.',
    'The same batch was also used for peel and static shear experiments in a separate study.',
    'Acknowledgements',
    'The authors thank the laboratory staff for their assistance with the instrumentation.',
    'References',
    'One reference about pressure sensitive adhesives and their tack behaviour.',
    'Another reference about probe tack testing and the influence of contact time.',
  ];
  const stream = ['BT', '/F1 10 Tf', '40 770 Td', '14 TL'];
  for (const line of lines) stream.push(`(${line.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj T*`);
  stream.push('ET');
  const content = stream.join('\n');
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  bodies.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'ascii'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'ascii');
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'ascii');
}

test('end-to-end extraction writes, links and re-exports a probe condition from cache', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-probe-e2e-'));
  const pdfFile = path.join(root, 'probe-study.pdf');
  fs.writeFileSync(pdfFile, tinyProbePdf());
  const outDir = path.join(root, 'out');
  let calls = 0;
  const llm = {
    state: { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: 'fake' },
    async complete({ system }) {
      calls++;
      if (system === SAMPLE_SYSTEM) {
        return { text: JSON.stringify({ samples: [{ sample_label: 'PSA-1', system: 'acrylic', evidence: 'model pressure-sensitive adhesive PSA-1', page: 1 }] }), usage: {} };
      }
      if (system === OBS_SYSTEM) {
        return { text: JSON.stringify({ observations: [{
          sample_label: 'PSA-1', property: 'probe_tack', value_original: 120, unit_original: 'kPa', value_standard: 120000, unit_standard: 'Pa',
          evidence_quote: 'Peak probe tack stress was 120 kPa', page: 1, test_method: 'Probe tack', test_temperature_C: 25,
          probe_condition: {
            probe_material: 'stainless steel', probe_shape: 'flat_cylindrical', probe_diameter_value: 5, probe_diameter_unit: 'mm',
            contact_force_value: 0.5, contact_force_unit: 'N', contact_time_value: 1, contact_time_unit: 's',
            separation_speed_value: 10, separation_speed_unit: 'mm/s',
            evidence_quote: 'The probe was a flat-ended cylindrical stainless steel probe with a diameter of 5 mm.', page: 1,
          },
        }] }), usage: {} };
      }
      throw new Error(`unexpected model prompt in mock: ${String(system).slice(0, 60)}`);
    },
  };
  const cfg = {
    model: 'fake', llmBackend: 'harness', apiKey: '', chunkChars: 7000, sampleChunkChars: 60000, maxTextChars: 160000,
    concurrency: 3, docConcurrency: 1, cache: true, maxDocs: 0, temperature: 0.1, maxOutputTokens: 8000, timeoutMs: 10000, retries: 0,
    extractFigures: false, figureMaxPages: 10, figureScale: 2.2, figureMaxTokens: 4000, figureBatch: true, skipBackMatter: true, outputDir: outDir,
  };
  try {
    const first = await runExtraction({ cfg, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'PROBE-E2E', log: () => {} });
    assert.equal(first.status, 'done');
    assert.equal(first.docs[0].status, 'done', JSON.stringify(first.docs[0].errors || []));
    assert.equal(first.counts.samples, 1);
    assert.equal(first.counts.observations, 1);
    assert.equal(first.counts.probeObservations, 1);
    assert.equal(first.counts.probeConditions, 1);
    const obs = first.observations[0];
    assert.equal(obs.property, 'probe_tack');
    assert.equal(obs.value_standard, 120000);
    assert.equal(obs.evidence_verified, true);
    // The flattened observations.csv-style row stays unchanged; the nested, verified
    // condition lives in the per-document output and is exposed through probeConditions.
    assert.equal(first.docs[0].observations[0].probe_condition.probe_condition_verified, true);
    assert.equal(first.docs[0].observations[0].probe_condition.probe_diameter_mm, 5);
    const row = first.probeConditions[0];
    assert.equal(row.observation_id, obs.observation_id);
    assert.equal(row.sample_id, obs.sample_id);
    assert.equal(row.probe_material, 'stainless steel');
    assert.equal(row.probe_shape, 'flat_cylindrical');
    assert.equal(row.probe_diameter_mm, 5);
    close(row.probe_area_mm2, Math.PI * 25 / 4);
    assert.equal(row.contact_force_N, 0.5);
    close(row.contact_pressure_kPa, 0.5 / (Math.PI * 25 / 4) * 1000);
    assert.equal(row.contact_pressure_source, 'derived_flat_probe');
    assert.equal(row.contact_time_s, 1);
    assert.equal(row.separation_speed_mm_s, 10);
    assert.equal(row.test_temperature_C, 25);
    assert.equal(row.probe_condition_verified, true);
    const firstCalls = calls;
    assert.ok(firstCalls > 0);
    const csv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'probe_conditions.csv'), 'utf8'));
    assert.equal(csv.length, 2);
    assert.equal(csv[1][PROBE_CONDITION_COLUMNS.indexOf('probe_material')], 'stainless steel');

    const warm = await runExtraction({ cfg, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'PROBE-E2E-WARM', log: () => {} });
    assert.equal(calls, firstCalls, 'warm run should be served from cache');
    assert.equal(warm.cache.hits, 1);
    assert.equal(warm.counts.probeConditions, 1);
    assert.equal(warm.probeConditions[0].probe_material, 'stainless steel');
    assert.equal(warm.probeConditions[0].observation_id, warm.observations[0].observation_id);
    assert.equal(warm.probeConditions[0].probe_condition_verified, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
