import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  PROPERTIES, PROPERTY_MAP, activeProperty, propertyFamily,
  parseRollingBallGrade, standardizeValue, matchCompatible,
} from '../src/ontology.js';
import { ALL_METRICS, metricEnabled } from '../src/metrics.js';
import { backtestCompatible, tackTestClass } from '../src/backtest.js';
import {
  TEST_CONDITION_COLUMNS, normalizeTestCondition, testTypeForProperty, verifyTestConditionEvidence,
} from '../src/conditions.js';
import { normObservation, assignIds } from '../src/extract.js';
import { normFigureObservations } from '../src/figures.js';
import { writeBatchFiles, BATCH_FILES } from '../src/export.js';
import { buildDataset } from '../src/dataset.js';
import { verifyEvidence, parseCsv, PLUGIN_VERSION, BUILD_MARK } from '../src/util.js';

function close(actual, expected, eps = 1e-9) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= eps, `${actual} !~ ${expected}`);
}

function csvObjects(file) {
  const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
  return rows.filter((r) => r.some((v) => String(v).trim() !== '')).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

test('rolling-ball: registry exposes two focused tack metrics and independent enable/disable scope', () => {
  assert.equal(PLUGIN_VERSION, '0.11.1');
  assert.equal(BUILD_MARK, 'timestamped-extraction-folders-v1');
  assert.equal(PROPERTIES.length, 9);
  assert.equal(ALL_METRICS.length, 9);
  assert.ok(ALL_METRICS.includes('rolling_ball_tack') && ALL_METRICS.includes('rolling_ball_number'));
  assert.equal(PROPERTY_MAP.get('rolling_ball_tack').unit, 'mm');
  assert.equal(PROPERTY_MAP.get('rolling_ball_number').unit, 'dimensionless');
  assert.equal(propertyFamily('rolling_ball_tack'), 'tack');
  assert.equal(propertyFamily('rolling_ball_number'), 'tack');
  assert.equal(propertyFamily('holding_displacement'), 'shear_displacement');
  assert.equal(activeProperty('rolling_ball_distance'), 'rolling_ball_tack');
  assert.equal(activeProperty('rolling_ball_tack_distance'), 'rolling_ball_tack');
  assert.equal(activeProperty('rolling_ball'), 'rolling_ball_tack');
  assert.equal(activeProperty('rolling_ball_grade'), 'rolling_ball_number');
  assert.equal(activeProperty('rolling_ball_tack_number'), 'rolling_ball_number');
  assert.equal(activeProperty('max_ball_number'), 'rolling_ball_number');
  assert.equal(activeProperty('tack_ball'), 'rolling_ball_number');
  assert.equal(metricEnabled('rolling_ball_tack', ['rolling_ball_tack']), true);
  assert.equal(metricEnabled('rolling_ball_number', ['rolling_ball_tack']), false);
  assert.equal(metricEnabled('rolling_ball_number', ['rolling_ball_number', 'holding_time']), true);
  assert.equal(metricEnabled('rolling_ball_tack', ['rolling_ball_number', 'holding_time']), false);
});

test('rolling-ball: rolling distance converts to mm and rejects negative or ball-grade inputs', () => {
  for (const [value, unit, expected] of [[3, 'cm', 30], [2, 'in', 50.8], [30, 'mm', 30], [0, 'mm', 0], [0.05, 'm', 50]]) {
    const r = standardizeValue('rolling_ball_tack', value, unit);
    close(r.value, expected, 1e-6);
    assert.equal(r.unit, 'mm');
    assert.equal(r.converted, true);
  }
  // Model's standard value never overrides the deterministic original-unit conversion.
  const cm = standardizeValue('rolling_ball_tack', 3, 'cm', 999, 'mm');
  close(cm.value, 30, 1e-6);
  assert.match(cm.note, /differs from model standard/);
  for (const [value, unit, pattern] of [
    [-5, 'mm', /non-negative rolling distance/],
    ['-5', 'mm', /non-negative rolling distance/],
    [30, '号', /could not convert unit/],
    [30, 's', /could not convert unit/],
    ['abc', 'mm', /^$/],
    [30, '', /no original unit/],
  ]) {
    const r = standardizeValue('rolling_ball_tack', value, unit);
    assert.equal(r.value, null, `distance ${value} ${unit} must not be standardized`);
    assert.equal(r.unit, 'mm');
    assert.match(r.note, pattern);
  }
});

test('rolling-ball: maximum ball grade is a positive labelled ordinal stored as dimensionless number', () => {
  for (const [raw, expected] of [
    ['8号', 8], ['No. 8', 8], ['No.8', 8], ['#8', 8], ['no.12', 12],
    ['maximum ball 14', 14], ['ball tack 8', 8], ['max. ball no. 8', 8],
    ['tack ball number 8', 8], ['ball no. 12', 12],
  ]) assert.equal(parseRollingBallGrade(raw), expected, raw);
  for (const raw of ['8 mm', '12.7 mm', '0号', '0', '-3', 'abc', '']) {
    assert.equal(parseRollingBallGrade(raw), null, raw);
  }
  for (const [value, unit] of [['8号', '号'], ['No. 8', '号'], [8, '号'], ['8', '号'], [8, ''], [8, 'dimensionless']]) {
    const r = standardizeValue('rolling_ball_number', value, unit);
    assert.equal(r.value, 8, `${value} ${unit}`);
    assert.equal(r.unit, 'dimensionless');
    assert.equal(r.converted, true);
  }
  for (const [value, unit] of [['12.7 mm', '号'], [0, '号'], [-3, '号'], ['No. 8', 'mm'], ['abc', '号']]) {
    const r = standardizeValue('rolling_ball_number', value, unit, 12.7, '号');
    assert.equal(r.value, null, `${value} ${unit} must not silently become a grade`);
    assert.equal(r.unit, 'dimensionless');
    assert.match(r.note, /positive reported ball grade/);
  }
});

test('rolling-ball: test conditions convert physical covariates and ignore nonphysical/blank entries', () => {
  assert.equal(testTypeForProperty('rolling_ball_tack'), 'rolling_ball');
  assert.equal(testTypeForProperty('rolling_ball_number'), 'rolling_ball');
  assert.equal(testTypeForProperty('tack_ball'), 'rolling_ball');
  assert.equal(testTypeForProperty('holding_time'), 'static_shear');
  for (const col of ['rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm']) {
    assert.ok(TEST_CONDITION_COLUMNS.includes(col), col);
  }
  const quote = 'All rolling tests used a 12.7 mm steel ball of mass 8.3 g on a 30° incline with a 100 mm (10 cm) run-up at 23 °C and 50 % RH.';
  const c = normalizeTestCondition({
    temperature_value: 23, temperature_unit: '°C',
    relative_humidity_value: 50, relative_humidity_unit: '%RH',
    rolling_ball_diameter_value: 12.7, rolling_ball_diameter_unit: 'mm',
    rolling_ball_mass_value: 8.3, rolling_ball_mass_unit: 'g',
    rolling_ball_incline_angle_value: 30, rolling_ball_incline_angle_unit: '°',
    rolling_ball_runup_distance_value: 10, rolling_ball_runup_distance_unit: 'cm',
    condition_evidence_quote: quote, condition_evidence_page: 1,
  }, { property: 'rolling_ball_number', fallbackPage: 1 });
  assert.ok(c);
  close(c.test_temperature_C, 23);
  close(c.relative_humidity_pct, 50);
  close(c.rolling_ball_diameter_mm, 12.7);
  close(c.rolling_ball_mass_g, 8.3);
  close(c.rolling_ball_incline_angle_deg, 30);
  close(c.rolling_ball_runup_distance_mm, 100);
  assert.equal(c.condition_evidence_verified, false);
  assert.equal(c.condition_evidence_quote, quote);
  verifyTestConditionEvidence(c, [{ num: 1, text: `Methods. ${quote}` }], 1);
  assert.equal(c.condition_evidence_verified, true);

  const bad = normalizeTestCondition({
    rolling_ball_diameter_value: 12.7, rolling_ball_diameter_unit: 'mm',
    rolling_ball_mass_value: 0, rolling_ball_mass_unit: 'g',
    rolling_ball_incline_angle_value: 100, rolling_ball_incline_angle_unit: 'deg',
  }, { property: 'rolling_ball_tack' });
  assert.ok(bad, 'valid diameter keeps the condition record despite bad siblings');
  close(bad.rolling_ball_diameter_mm, 12.7);
  assert.equal(bad.rolling_ball_mass_g, null);
  assert.equal(bad.rolling_ball_incline_angle_deg, null);
  assert.match(bad.notes, /rolling_ball_mass invalid non-positive/);
  assert.match(bad.notes, /rolling_ball_incline_angle .*outside \(0, 90\]/);
  assert.equal(normalizeTestCondition({}, { property: 'rolling_ball_number' }), null);
  assert.equal(normalizeTestCondition({ temperature_value: 23, temperature_unit: '°C' }, { property: 'probe_tack' }), null);
  const blank = normalizeTestCondition({ rolling_ball_mass_value: 0, rolling_ball_mass_unit: 'g' }, { property: 'rolling_ball_tack' });
  assert.equal(blank, null, 'only invalid fields means no condition row');
  // Ambiguous rolling-distance wording names the reported tack value, not the run-up.
  assert.equal(normalizeTestCondition({ rolling_ball_rolling_distance_value: 30, rolling_ball_rolling_distance_unit: 'mm' }, { property: 'rolling_ball_tack' }), null);
});

test('rolling-ball: legacy tack_ball grades stay comparable but rolling distance is a separate tack readout', () => {
  assert.equal(tackTestClass('rolling_ball_number'), 'ball');
  assert.equal(tackTestClass('tack_ball'), 'ball');
  assert.equal(tackTestClass('rolling_ball_tack'), 'rolling_distance');
  assert.equal(tackTestClass('loop_tack'), 'loop');
  assert.equal(tackTestClass('probe_tack_N'), 'probe_width');
  for (const [goldUnit, oursUnit] of [['号', 'dimensionless'], ['', 'dimensionless'], ['号', '号']]) {
    const m = matchCompatible({ property: 'tack_ball', unit_standard: goldUnit }, { property: 'rolling_ball_number', unit_standard: oursUnit });
    assert.equal(m.compatible, true, `${goldUnit} vs ${oursUnit}: ${m.reason}`);
    const b = backtestCompatible({ property: 'tack_ball', unit_standard: goldUnit }, { property: 'rolling_ball_number', unit_standard: oursUnit });
    assert.equal(b.compatible, true, `${goldUnit} vs ${oursUnit}: ${b.reason}`);
  }
  for (const gold of [
    { property: 'tack_ball', unit_standard: '号' },
    { property: 'rolling_ball_tack', unit_standard: 'mm' },
    { property: 'loop_tack', unit_standard: 'N/25mm' },
  ]) {
    assert.equal(matchCompatible(gold, { property: 'rolling_ball_tack', unit_standard: 'mm' }).compatible, gold.property === 'rolling_ball_tack');
  }
  // Shared mm units alone must never permit a maximum-ball grade to match a rolling distance.
  const unitOnly = matchCompatible({ property: 'rolling_ball_tack', unit_standard: 'mm' }, { property: 'tack_ball', unit_standard: 'mm' });
  assert.equal(unitOnly.compatible, true);
  const guarded = backtestCompatible({ property: 'rolling_ball_tack', unit_standard: 'mm' }, { property: 'tack_ball', unit_standard: 'mm' });
  assert.equal(guarded.compatible, false);
  assert.match(guarded.reason, /tack test rolling_distance != ball/);
  const guardedReverse = backtestCompatible({ property: 'tack_ball', unit_standard: 'mm' }, { property: 'rolling_ball_tack', unit_standard: 'mm' });
  assert.equal(guardedReverse.compatible, false);
});

test('rolling-ball: observation normalization handles aliases/labels and enforces enabled scope', () => {
  const page = 'RB-A rolled 3 cm (30 mm). RB-B reached maximum ball No. 8. RB-C reached maximum ball 10号.';
  const doc = { key: '01-rb', doi: '10.1000/rb', title: 'RB fixture', year: 2026, pages: [{ num: 1, text: page }], numPages: 1 };
  const chunk = { pageNums: [1], text: page };
  const distanceRaw = { property: 'rolling_ball_distance', sample_label: 'RB-A', value_original: 3, unit_original: 'cm', evidence_quote: 'RB-A rolled 3 cm (30 mm).', page: 1 };
  const gradeRaw = { property: 'tack_ball', sample_label: 'RB-C', value_original: '10号', unit_original: '号', evidence_quote: 'RB-C reached maximum ball 10号.', page: 1 };
  const d = normObservation(distanceRaw, chunk, doc, ['rolling_ball_tack']);
  assert.equal(d.property, 'rolling_ball_tack');
  assert.equal(d.property_raw, 'rolling_ball_distance');
  close(d.value_original, 3);
  assert.equal(d.unit_original, 'cm');
  close(d.value_standard, 30);
  assert.equal(d.unit_standard, 'mm');
  assert.match(d.notes, /property normalized: rolling_ball_distance -> rolling_ball_tack/);
  assert.equal(d.test_condition, undefined);
  const g = normObservation(gradeRaw, chunk, doc, ['rolling_ball_number', 'holding_time']);
  assert.equal(g.property, 'rolling_ball_number');
  assert.equal(g.property_raw, 'tack_ball');
  close(g.value_original, 10);
  close(g.value_standard, 10);
  assert.equal(g.unit_standard, 'dimensionless');
  assert.match(g.notes, /property normalized: tack_ball -> rolling_ball_number/);
  assert.equal(normObservation(distanceRaw, chunk, doc, ['rolling_ball_number']), null);
  assert.equal(normObservation(gradeRaw, chunk, doc, ['rolling_ball_tack']), null);
  assert.equal(normObservation({ ...gradeRaw, value_original: '12.7 mm' }, chunk, doc), null, 'ball diameter string is not a grade');
  assert.equal(normObservation({ ...distanceRaw, value_original: 'far' }, chunk, doc), null, 'non-numeric distance is dropped');
  // holding_time keeps its own ontology: a cm length is not converted to minutes and is left
  // with a null standard value for review (the existing policy for unconvertible units).
  const notRolling = normObservation({ ...distanceRaw, property: 'holding_time' }, chunk, doc);
  assert.equal(notRolling.property, 'holding_time', 'holding_time still uses its own ontology');
  assert.equal(notRolling.value_standard, null);
});

test('rolling-ball: figure readings keep estimated flag while converting distance and grade series', () => {
  const caps = new Map([['Figure 2', { quote: 'Rolling-ball tack measured along a 30° incline; distance in cm, highest ball retained.' }]]);
  const fp = { page: 2, captions: [{ label: 'Figure 2' }] };
  const distanceFig = {
    figure: 'Figure 2', property: 'rolling_ball_tack', unit: 'cm',
    test_method: 'rolling ball tack', condition: '23 °C, 50 % RH',
    test_condition: { rolling_ball_diameter_value: 12.7, rolling_ball_diameter_unit: 'mm', rolling_ball_incline_angle_value: 30, rolling_ball_incline_angle_unit: '°' },
    series: [{ legend: 'RB-A', sample_pattern: 'RB-A-{x}', x: [1, 2], y: [3, 4] }],
  };
  const d = normFigureObservations(distanceFig, fp, caps, '', null, ['rolling_ball_tack', 'rolling_ball_number']);
  assert.equal(d.length, 2);
  assert.deepEqual(d.map((o) => o.sample_label), ['RB-A-1', 'RB-A-2']);
  assert.ok(d.every((o) => o.property === 'rolling_ball_tack' && o.unit_standard === 'mm' && o.is_estimated === true && o.data_level === 'figure'));
  close(d[0].value_original, 3);
  close(d[0].value_standard, 30);
  close(d[1].value_standard, 40);
  close(d[0].test_condition.rolling_ball_diameter_mm, 12.7);
  close(d[0].test_condition.rolling_ball_incline_angle_deg, 30);
  const gradeFig = {
    figure: 'Figure 2', property: 'rolling_ball_number', unit: '号',
    test_method: 'rolling ball tack', series: [{ legend: 'RB-B', points: [{ x: 1, value: 8 }, { x: 2, value: 10 }] }],
  };
  const g = normFigureObservations(gradeFig, fp, caps, '', null, ['rolling_ball_tack']);
  assert.equal(g.length, 0, 'disabled maximum-ball grade must not leak from figures');
  const gEnabled = normFigureObservations(gradeFig, fp, caps, '', null, ['rolling_ball_number']);
  assert.equal(gEnabled.length, 2);
  assert.ok(gEnabled.every((o) => o.property === 'rolling_ball_number' && o.unit_standard === 'dimensionless' && o.is_estimated === true));
  assert.deepEqual(gEnabled.map((o) => o.value_standard), [8, 10]);
});

test('rolling-ball: end-to-end batch, CSV/Excel/SQLite, audit and ML dataset preserve both readouts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-rolling-ball-'));
  try {
    const batchId = 'FIX-RB-001';
    const pageText = [
      'Table 1. Rolling-ball tack on a 30° incline at 23 °C and 50 % RH.',
      'All rolling tests used a 12.7 mm steel ball of mass 8.3 g on a 30° incline with a 100 mm (10 cm) run-up at 23 °C and 50 % RH.',
      'RB-A rolled 3 cm (30 mm). RB-B reached maximum ball No. 8. RB-C reached maximum ball 10号.',
    ].join(' ');
    const pages = [{ num: 1, text: pageText }];
    const doc = {
      key: '01-10.1000_rb', title: 'Rolling-ball fixture', doi: '10.1000/rb', year: 2026,
      source: 'local', source_type: 'pdf', file: 'fixture.pdf', status: 'done', numPages: 1,
      textChars: pageText.length, model: 'fake', durationMs: 5, errors: [], pages,
    };
    const chunk = { pageNums: [1], text: pageText };
    const conditionQuote = 'All rolling tests used a 12.7 mm steel ball of mass 8.3 g on a 30° incline with a 100 mm (10 cm) run-up at 23 °C and 50 % RH.';
    const raw = [
      {
        sample_label: 'RB-A', property: 'rolling_ball_tack', value_original: 3, unit_original: 'cm',
        test_method: 'rolling ball tack', test_temperature_C: 23, data_level: 'table', evidence: '表 1', evidence_quote: 'RB-A rolled 3 cm (30 mm).', page: 1,
        test_condition: {
          temperature_value: 23, temperature_unit: '°C', relative_humidity_value: 50, relative_humidity_unit: '%RH',
          rolling_ball_diameter_value: 12.7, rolling_ball_diameter_unit: 'mm',
          rolling_ball_mass_value: 8.3, rolling_ball_mass_unit: 'g',
          rolling_ball_incline_angle_value: 30, rolling_ball_incline_angle_unit: '°',
          rolling_ball_runup_distance_value: 10, rolling_ball_runup_distance_unit: 'cm',
          condition_evidence_quote: conditionQuote, condition_evidence_page: 1,
        },
      },
      {
        sample_label: 'RB-B', property: 'rolling_ball_number', value_original: 'No. 8', unit_original: '号',
        test_method: 'rolling ball tack', data_level: 'table', evidence: '表 1', evidence_quote: 'RB-B reached maximum ball No. 8.', page: 1,
      },
      {
        sample_label: 'RB-C', property: 'tack_ball', value_original: '10号', unit_original: '号',
        test_method: 'rolling ball tack', data_level: 'table', evidence: '表 1', evidence_quote: 'RB-C reached maximum ball 10号.', page: 1,
      },
    ];
    const observations = raw.map((r) => {
      const o = normObservation(r, chunk, doc);
      assert.ok(o, `normalization unexpectedly dropped ${r.sample_label}`);
      o.evidence_verified = verifyEvidence(o.evidence_quote, pageText).verified;
      assert.equal(o.evidence_verified, true);
      if (o.test_condition) verifyTestConditionEvidence(o.test_condition, pages, o.page);
      return o;
    });
    const sampleObjects = [];
    for (const o of observations) {
      let s = sampleObjects.find((x) => x.sample_label === o.sample_label);
      if (!s) { s = { sample_label: o.sample_label, system: 'acrylic', sample_role: 'formulation', _verify: true }; sampleObjects.push(s); }
      o._sample = s;
    }
    const result = {
      batchId, createdAt: '2026-12-28 10:00:00', status: 'done', pluginVersion: PLUGIN_VERSION, buildMark: BUILD_MARK,
      docs: [{ ...doc, samples: sampleObjects, observations }], errors: [], durationMs: 5, model: 'fake',
    };
    assignIds(result);
    assert.equal(result.samples.length, 3);
    assert.equal(result.observations.length, 3);
    assert.equal(result.testConditions.length, 3, 'one test-condition row for every observation');
    assert.equal(result.probeConditions.length, 0, 'rolling ball must not leak into probe_conditions');
    assert.deepEqual(result.observations.map((o) => o.observation_id), ['O001', 'O002', 'O003']);
    assert.deepEqual(result.observations.map((o) => o.sample_id), ['F001', 'F002', 'F003']);
    assert.deepEqual(result.observations.map((o) => o.property), ['rolling_ball_tack', 'rolling_ball_number', 'rolling_ball_number']);
    assert.deepEqual(result.observations.map((o) => o.value_standard), [30, 8, 10]);
    assert.deepEqual(result.observations.map((o) => o.unit_standard), ['mm', 'dimensionless', 'dimensionless']);
    assert.ok(result.testConditions.every((r) => r.test_type === 'rolling_ball'));
    assert.equal(result.testConditions[0].condition_evidence_verified, true);
    assert.equal(result.testConditions[1].condition_evidence_verified, false, 'no invented covariates when not reported');
    assert.equal(result.testConditions[1].rolling_ball_mass_g, '');

    const outDir = path.join(root, 'batches', batchId);
    const written = writeBatchFiles(outDir, result, () => {}, { pagesByDoc: new Map([[doc.key, [{ page: 1, text: pageText }]]]) });
    for (const f of [BATCH_FILES.observations, BATCH_FILES.testConditions, BATCH_FILES.probeConditions, BATCH_FILES.xlsx(batchId), BATCH_FILES.report]) {
      assert.ok(written.files.includes(f), `missing ${f}`);
    }
    assert.ok(fs.existsSync(path.join(outDir, BATCH_FILES.json)), 'result.json is written atomically by writeBatchFiles');
    assert.equal(written.counts.observations, 3);
    assert.equal(written.counts.testConditions, 3);
    assert.equal(written.counts.verifiedTestConditions, 1);

    const obsRows = csvObjects(path.join(outDir, BATCH_FILES.observations));
    assert.equal(obsRows.length, 3);
    assert.deepEqual(obsRows.map((r) => [r.property, r.value_standard, r.unit_standard]), [
      ['rolling_ball_tack', '30', 'mm'], ['rolling_ball_number', '8', 'dimensionless'], ['rolling_ball_number', '10', 'dimensionless'],
    ]);
    const condRows = csvObjects(path.join(outDir, BATCH_FILES.testConditions));
    assert.equal(condRows.length, 3);
    assert.deepEqual(condRows.map((r) => r.observation_id), ['O001', 'O002', 'O003']);
    assert.ok(condRows.every((r) => r.test_type === 'rolling_ball'));
    assert.deepEqual(
      [condRows[0].rolling_ball_diameter_mm, condRows[0].rolling_ball_mass_g, condRows[0].rolling_ball_incline_angle_deg, condRows[0].rolling_ball_runup_distance_mm, condRows[0].test_temperature_C, condRows[0].relative_humidity_pct],
      ['12.7', '8.3', '30', '100', '23', '50'],
    );
    assert.ok(condRows.slice(1).every((r) => ['rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm'].every((k) => r[k] === '')));
    const probeRows = csvObjects(path.join(outDir, BATCH_FILES.probeConditions));
    assert.equal(probeRows.length, 0);
    const xlsx = fs.readFileSync(path.join(outDir, BATCH_FILES.xlsx(batchId)));
    assert.ok(xlsx.includes(Buffer.from('<sheet name="测试条件"', 'utf8')), 'unified conditions sheet present');
    assert.ok(xlsx.includes(Buffer.from('<sheet name="性能观测"', 'utf8')), 'observations sheet present');

    const db = new DatabaseSync(path.join(outDir, BATCH_FILES.sqlite(batchId)), { readOnly: true });
    try {
      const cols = db.prepare('PRAGMA table_info(test_conditions)').all().map((c) => c.name);
      for (const col of ['test_type', 'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm']) assert.ok(cols.includes(col), col);
      const rows = db.prepare('SELECT observation_id, test_type, rolling_ball_diameter_mm, rolling_ball_mass_g, rolling_ball_incline_angle_deg, rolling_ball_runup_distance_mm FROM test_conditions ORDER BY observation_id').all();
      assert.equal(rows.length, 3);
      assert.ok(rows.every((r) => r.test_type === 'rolling_ball'));
      assert.equal(rows[0].rolling_ball_diameter_mm, 12.7);
      assert.equal(rows[0].rolling_ball_mass_g, 8.3);
      assert.equal(rows[0].rolling_ball_incline_angle_deg, 30);
      assert.equal(rows[0].rolling_ball_runup_distance_mm, 100);
      assert.ok(rows.slice(1).every((r) => r.rolling_ball_diameter_mm === null && r.rolling_ball_mass_g === null));
      const obs = db.prepare('SELECT observation_id, property, value_standard, unit_standard FROM observations ORDER BY observation_id').all();
      assert.deepEqual(obs.map((r) => [r.property, r.value_standard, r.unit_standard]), [
        ['rolling_ball_tack', 30, 'mm'], ['rolling_ball_number', 8, 'dimensionless'], ['rolling_ball_number', 10, 'dimensionless'],
      ]);
    } finally {
      db.close();
    }
    const auditJson = JSON.parse(fs.readFileSync(path.join(outDir, 'audit_report.json'), 'utf8'));
    assert.ok(['pass', 'pass_with_warnings'].includes(result.audit.summary.gate), JSON.stringify(result.audit.summary));
    assert.equal(auditJson.summary.errors, 0, JSON.stringify(auditJson.findings || []));
    assert.equal(result.audit.summary.byClaimType.test_condition?.total, 3);
    assert.equal(result.audit.summary.byClaimType.observation?.total, 3);
    const saved = JSON.parse(fs.readFileSync(path.join(outDir, BATCH_FILES.json), 'utf8'));
    assert.equal(saved.pluginVersion, PLUGIN_VERSION);
    assert.equal(saved.buildMark, BUILD_MARK);
    assert.equal(saved.testConditions.length, 3);
    assert.equal(saved.testConditions[0].test_type, 'rolling_ball', JSON.stringify(saved.testConditions[0]));
    assert.match(fs.readFileSync(path.join(outDir, BATCH_FILES.report), 'utf8'), /0\.10\.0/);
    const built = buildDataset({ outputDir: path.join(root, 'batches'), seed: 42 });
    assert.equal(built.datasetRows.length, 3);
    const ds = built.datasetRows;
    assert.deepEqual(ds.map((r) => [r.property, Number(r.value), r.unit]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]), [
      ['rolling_ball_number', 8, 'dimensionless'], ['rolling_ball_number', 10, 'dimensionless'], ['rolling_ball_tack', 30, 'mm'],
    ]);
    assert.ok(ds.every((r) => r.test_type === 'rolling_ball'), JSON.stringify(ds.map((r) => ({ property: r.property, test_type: r.test_type }))));
    const first = ds.find((r) => r.property === 'rolling_ball_tack');
    assert.equal(Number(first.rolling_ball_diameter_mm), 12.7);
    assert.equal(Number(first.rolling_ball_mass_g), 8.3);
    assert.equal(Number(first.rolling_ball_incline_angle_deg), 30);
    assert.equal(Number(first.rolling_ball_runup_distance_mm), 100);
    assert.equal(String(first.condition_evidence_verified).toLowerCase(), 'true');
    assert.equal(ds.filter((r) => r.property === 'rolling_ball_number').length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
