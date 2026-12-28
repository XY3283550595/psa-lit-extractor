// Unified, test-type-specific structured test conditions ("test_conditions").
//
// One wide row per observation. Column names are the controlled vocabulary: the test family
// (peel / loop_tack / rolling_ball / static_shear / probe_tack) is encoded by test_type and every physical
// quantity carries its canonical unit in the column suffix. Probe-tack columns are a projection
// of src/probe.js so that existing probe_conditions.csv consumers keep working unchanged.
import { cleanText, roundSig, verifyEvidence } from './util.js';
import {
  firstValue, asText, parseNumber, compactProbeUnit, readQuantity, convert,
  DIAMETER_MM, FORCE_N, TIME_S, SPEED_MM_S, normalizeProbeCondition,
} from './probe.js';

export const TEST_TYPES = ['probe_tack', 'loop_tack', 'rolling_ball', 'peel', 'static_shear'];

export const TEST_CONDITION_COLUMNS = [
  'batch_id', 'observation_id', 'sample_id', 'sample_label', 'doi', 'property',
  'test_type', 'test_method', 'test_temperature_C', 'relative_humidity_pct',
  // peel
  'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s', 'peel_specimen_width_mm',
  // loop tack
  'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2',
  'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
  // rolling ball tack (distance or maximum ball grade)
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg',
  'rolling_ball_runup_distance_mm',
  // static shear (holding time / holding displacement)
  'static_shear_load_N', 'static_shear_load_source',
  'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2', 'lap_joint_area_source',
  'static_shear_dwell_time_s', 'static_shear_test_duration_s',
  // probe tack (same names as probe_conditions.csv, reusing the controlled vocabulary)
  'probe_material', 'probe_shape', 'probe_diameter_mm', 'probe_area_mm2',
  'contact_force_N', 'contact_force_source', 'contact_pressure_kPa', 'contact_pressure_source',
  'contact_time_s', 'separation_speed_mm_s',
  // evidence / audit
  'condition_evidence_quote', 'condition_evidence_page', 'condition_evidence_verified', 'notes',
];

const COMMON_NUMERIC = [
  'test_temperature_C', 'relative_humidity_pct', 'peel_angle_deg', 'peel_speed_mm_s',
  'peel_dwell_time_s', 'peel_specimen_width_mm', 'loop_tack_specimen_width_mm',
  'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg',
  'rolling_ball_runup_distance_mm',
  'static_shear_load_N', 'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2',
  'static_shear_dwell_time_s', 'static_shear_test_duration_s',
  'probe_diameter_mm', 'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa',
  'contact_time_s', 'separation_speed_mm_s', 'condition_evidence_page',
];
export const TEST_CONDITION_NUMERIC_COLUMNS = new Set(COMMON_NUMERIC);

const AREA_MM2 = {
  mm2: 1, 'mm²': 1, 'mm^2': 1, squaremm: 1, squaremillimeter: 1, squaremillimeters: 1,
  cm2: 100, 'cm²': 100, 'cm^2': 100, squarecm: 100, squarecentimeter: 100, squarecentimeters: 100,
  m2: 1e6, 'm²': 1e6, 'm^2': 1e6, squarem: 1e6, squaremeter: 1e6, squaremeters: 1e6,
  in2: 645.16, 'in²': 645.16, 'in^2': 645.16, squarein: 645.16, squareinch: 645.16, squareinches: 645.16,
  ft2: 92903.04, 'ft²': 92903.04, 'ft^2': 92903.04, squareft: 92903.04, squarefoot: 92903.04,
};
const PERCENT = {
  '%': 1, pct: 1, percent: 1, percentage: 1, '%rh': 1, 'rh%': 1, rhpct: 1, relativehumidity: 1,
};
const MASS_UNITS = new Set(['kg', 'g', 'mg', 'kilogram', 'kilograms', 'gram', 'grams', 'milligram', 'milligrams']);
// Factors multiply the reported value to obtain the canonical unit.
const MASS_G = {
  kg: 1000, g: 1, gm: 1, mg: 0.001, ug: 1e-6, ng: 1e-9, lb: 453.59237, lbs: 453.59237,
  pound: 453.59237, pounds: 453.59237, oz: 28.349523125, grain: 0.06479891,
};
const ANGLE_DEG = {
  '°': 1, deg: 1, degree: 1, degrees: 1, 度: 1, 角度: 1, rad: 180 / Math.PI, radian: 180 / Math.PI,
  radians: 180 / Math.PI, 弧度: 180 / Math.PI,
};

export function testTypeForProperty(property) {
  const p = String(property || '');
  if (p === 'probe_tack' || p === 'probe_tack_N') return 'probe_tack';
  if (p === 'loop_tack') return 'loop_tack';
  if (p === 'rolling_ball_tack' || p === 'rolling_ball_number' || p === 'tack_ball') return 'rolling_ball';
  if (p === 'peel_180' || p === 'peel_90') return 'peel';
  if (p === 'holding_time' || p === 'holding_displacement') return 'static_shear';
  return '';
}

function readConditionQuantity(raw, valueKeys, unitKeys, canonical, factors, label, notes, opts = {}) {
  const m = readQuantity(raw, valueKeys, unitKeys, canonical);
  if (!m) return null;
  if (m.value === null) {
    const rawVal = firstValue(raw, valueKeys);
    if (rawVal !== undefined) notes.push(`${label} value "${String(rawVal).slice(0, 40)}" is not numeric; ignored`);
    return null;
  }
  return convert(m.value, m.unit, factors, label, notes, opts);
}

function readTemperature(raw, notes, fallback) {
  const m = readQuantity(raw,
    ['temperature_value', 'test_temperature_value', 'test_temperature_C', 'test_temperature'],
    ['temperature_unit', 'test_temperature_unit'],
    ['test_temperature_C', '°C']);
  if (!m) return fallback === undefined ? null : fallback;
  if (m.value === null) {
    notes.push(`test_temperature value "${String(firstValue(raw, ['temperature_value', 'test_temperature_value', 'test_temperature_C', 'test_temperature']) ?? '').slice(0, 40)}" is not numeric; ignored`);
    return fallback === undefined ? null : fallback;
  }
  const key = compactProbeUnit(m.unit);
  if (['°c', '℃', 'c', 'degc', 'degreec', 'degreesc', 'centigrade', 'oc'].includes(key)) return roundSig(m.value, 8);
  if (['k', 'kelvin'].includes(key)) return roundSig(m.value - 273.15, 8);
  if (['°f', '℉', 'f', 'degf', 'degreef', 'degreesf', 'of'].includes(key)) return roundSig((m.value - 32) * 5 / 9, 8);
  notes.push(`test_temperature unit "${m.unit}" not recognized; value ${m.value} ignored`);
  return fallback === undefined ? null : fallback;
}

function readHumidity(raw, notes) {
  const v = readConditionQuantity(raw,
    ['relative_humidity_value', 'humidity_value', 'rh_value', 'relative_humidity'],
    ['relative_humidity_unit', 'humidity_unit', 'rh_unit', 'relative_humidity_unit_original'],
    ['relative_humidity_pct', '%'], PERCENT, 'relative_humidity', notes, { nonNegative: true });
  if (v === null || v === undefined) return null;
  if (v > 100) { notes.push(`relative_humidity ${v}% outside 0–100%; ignored`); return null; }
  return v;
}

function readEvidence(raw, opts, fallbackPage) {
  const quote = asText(firstValue(raw, ['condition_evidence_quote', 'evidence_quote', 'condition_quote', 'quote']), 500);
  const rawPage = Number(firstValue(raw, ['condition_evidence_page', 'evidence_page', 'page', 'condition_page']));
  let page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : null;
  if (page === null && Number.isFinite(Number(fallbackPage)) && Number(fallbackPage) >= 1) page = Math.trunc(Number(fallbackPage));
  return { quote, page };
}

// Normalize the nested `test_condition` object returned for non-probe observations. The schema
// is keyed by test type so a peel speed never shares a field name with a loop-tack speed. Values
// are converted to canonical units; absent fields stay null (never imputed). Returns null when
// the record carries no family-specific condition and no explicit temperature/humidity.
export function normalizeTestCondition(raw, opts = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const property = String(opts.property || '');
  const type = testTypeForProperty(property);
  if (!type || type === 'probe_tack') return null;
  const notes = [];
  const out = {
    relative_humidity_pct: null,
    peel_angle_deg: null, peel_speed_mm_s: null, peel_dwell_time_s: null, peel_specimen_width_mm: null,
    loop_tack_specimen_width_mm: null, loop_tack_contact_area_mm2: null,
    loop_tack_contact_time_s: null, loop_tack_separation_speed_mm_s: null,
    rolling_ball_diameter_mm: null, rolling_ball_mass_g: null,
    rolling_ball_incline_angle_deg: null, rolling_ball_runup_distance_mm: null,
    static_shear_load_N: null, static_shear_load_source: '',
    lap_joint_width_mm: null, lap_joint_length_mm: null, lap_joint_area_mm2: null, lap_joint_area_source: '',
    static_shear_dwell_time_s: null, static_shear_test_duration_s: null,
  };
  const tempRaw = readTemperature(raw, notes);
  const temp = tempRaw === null && Number.isFinite(Number(opts.fallbackTemperatureC)) ? roundSig(Number(opts.fallbackTemperatureC), 8) : tempRaw;
  out.relative_humidity_pct = readHumidity(raw, notes);
  let familyHasValue = false;

  if (type === 'peel') {
    const angle = Number(opts.angle);
    if (Number.isFinite(angle) && angle > 0) out.peel_angle_deg = angle;
    out.peel_speed_mm_s = readConditionQuantity(raw,
      ['peel_speed_value', 'peel_test_speed_value', 'peel_rate_value', 'peeling_speed_value', 'peel_speed'],
      ['peel_speed_unit', 'peel_test_speed_unit', 'peel_rate_unit', 'peeling_speed_unit', 'peel_speed_unit_original'],
      ['peel_speed_mm_s', 'mm/s'], SPEED_MM_S, 'peel_speed', notes, { nonNegative: true });
    out.peel_dwell_time_s = readConditionQuantity(raw,
      ['peel_dwell_time_value', 'peel_residence_time_value', 'peel_dwell_value', 'peel_dwell_time'],
      ['peel_dwell_time_unit', 'peel_residence_time_unit', 'peel_dwell_unit', 'peel_dwell_time_unit_original'],
      ['peel_dwell_time_s', 's'], TIME_S, 'peel_dwell_time', notes, { nonNegative: true });
    out.peel_specimen_width_mm = readConditionQuantity(raw,
      ['peel_specimen_width_value', 'peel_width_value', 'peel_specimen_width'],
      ['peel_specimen_width_unit', 'peel_width_unit', 'peel_specimen_width_unit_original'],
      ['peel_specimen_width_mm', 'mm'], DIAMETER_MM, 'peel_specimen_width', notes, { positive: true });
    familyHasValue = [out.peel_speed_mm_s, out.peel_dwell_time_s, out.peel_specimen_width_mm].some((x) => x !== null);
  } else if (type === 'loop_tack') {
    out.loop_tack_specimen_width_mm = readConditionQuantity(raw,
      ['loop_tack_specimen_width_value', 'loop_tack_width_value', 'loop_specimen_width_value', 'specimen_width_value', 'loop_tack_specimen_width', 'loop_tack_width'],
      ['loop_tack_specimen_width_unit', 'loop_tack_width_unit', 'loop_specimen_width_unit', 'specimen_width_unit', 'loop_tack_width_unit_original', 'specimen_width_unit_original'],
      ['loop_tack_specimen_width_mm', 'mm'], DIAMETER_MM, 'loop_tack_specimen_width', notes, { positive: true });
    out.loop_tack_contact_area_mm2 = readConditionQuantity(raw,
      ['loop_tack_contact_area_value', 'loop_contact_area_value', 'loop_tack_area_value', 'loop_tack_contact_area'],
      ['loop_tack_contact_area_unit', 'loop_contact_area_unit', 'loop_tack_area_unit', 'loop_tack_contact_area_unit_original'],
      ['loop_tack_contact_area_mm2', 'mm²'], AREA_MM2, 'loop_tack_contact_area', notes, { positive: true });
    out.loop_tack_contact_time_s = readConditionQuantity(raw,
      ['loop_tack_contact_time_value', 'loop_contact_time_value', 'loop_tack_dwell_time_value', 'loop_tack_contact_time'],
      ['loop_tack_contact_time_unit', 'loop_contact_time_unit', 'loop_tack_dwell_time_unit', 'loop_tack_contact_time_unit_original'],
      ['loop_tack_contact_time_s', 's'], TIME_S, 'loop_tack_contact_time', notes, { nonNegative: true });
    out.loop_tack_separation_speed_mm_s = readConditionQuantity(raw,
      ['loop_tack_separation_speed_value', 'loop_separation_speed_value', 'loop_tack_speed_value', 'loop_tack_separation_speed'],
      ['loop_tack_separation_speed_unit', 'loop_separation_speed_unit', 'loop_tack_speed_unit', 'loop_tack_separation_speed_unit_original'],
      ['loop_tack_separation_speed_mm_s', 'mm/s'], SPEED_MM_S, 'loop_tack_separation_speed', notes, { nonNegative: true });
    familyHasValue = [out.loop_tack_specimen_width_mm, out.loop_tack_contact_area_mm2, out.loop_tack_contact_time_s, out.loop_tack_separation_speed_mm_s].some((x) => x !== null);
  } else if (type === 'rolling_ball') {
    out.rolling_ball_diameter_mm = readConditionQuantity(raw,
      ['rolling_ball_diameter_value', 'rolling_ball_ball_diameter_value', 'rolling_ball_size_value', 'rolling_ball_diameter'],
      ['rolling_ball_diameter_unit', 'rolling_ball_ball_diameter_unit', 'rolling_ball_size_unit', 'rolling_ball_diameter_unit_original'],
      ['rolling_ball_diameter_mm', 'mm'], DIAMETER_MM, 'rolling_ball_diameter', notes, { positive: true });
    out.rolling_ball_mass_g = readConditionQuantity(raw,
      ['rolling_ball_mass_value', 'rolling_ball_ball_mass_value', 'rolling_ball_weight_value', 'rolling_ball_mass'],
      ['rolling_ball_mass_unit', 'rolling_ball_ball_mass_unit', 'rolling_ball_weight_unit', 'rolling_ball_mass_unit_original'],
      ['rolling_ball_mass_g', 'g'], MASS_G, 'rolling_ball_mass', notes, { positive: true });
    out.rolling_ball_incline_angle_deg = readConditionQuantity(raw,
      ['rolling_ball_incline_angle_value', 'rolling_ball_angle_value', 'rolling_ball_inclination_value', 'rolling_ball_incline_angle'],
      ['rolling_ball_incline_angle_unit', 'rolling_ball_angle_unit', 'rolling_ball_inclination_unit', 'rolling_ball_incline_angle_unit_original'],
      ['rolling_ball_incline_angle_deg', '°'], ANGLE_DEG, 'rolling_ball_incline_angle', notes, { positive: true });
    if (out.rolling_ball_incline_angle_deg !== null && out.rolling_ball_incline_angle_deg > 90) {
      notes.push(`rolling_ball_incline_angle ${out.rolling_ball_incline_angle_deg}° outside (0, 90]; ignored`);
      out.rolling_ball_incline_angle_deg = null;
    }
    out.rolling_ball_runup_distance_mm = readConditionQuantity(raw,
      ['rolling_ball_runup_distance_value', 'rolling_ball_run_up_distance_value', 'rolling_ball_release_distance_value', 'rolling_ball_runup_distance'],
      ['rolling_ball_runup_distance_unit', 'rolling_ball_run_up_distance_unit', 'rolling_ball_release_distance_unit', 'rolling_ball_runup_distance_unit_original'],
      ['rolling_ball_runup_distance_mm', 'mm'], DIAMETER_MM, 'rolling_ball_runup_distance', notes, { positive: true });
    familyHasValue = [out.rolling_ball_diameter_mm, out.rolling_ball_mass_g, out.rolling_ball_incline_angle_deg, out.rolling_ball_runup_distance_mm].some((x) => x !== null);
  } else if (type === 'static_shear') {
    out.static_shear_load_N = readConditionQuantity(raw,
      ['static_shear_load_value', 'shear_load_value', 'static_load_value', 'static_shear_load'],
      ['static_shear_load_unit', 'shear_load_unit', 'static_load_unit', 'static_shear_load_unit_original'],
      ['static_shear_load_N', 'N'], FORCE_N, 'static_shear_load', notes, { nonNegative: true });
    if (out.static_shear_load_N !== null) {
      const loadMeas = readQuantity(raw,
        ['static_shear_load_value', 'shear_load_value', 'static_load_value', 'static_shear_load'],
        ['static_shear_load_unit', 'shear_load_unit', 'static_load_unit', 'static_shear_load_unit_original'],
        ['static_shear_load_N', 'N']);
      const unitKey = compactProbeUnit(loadMeas?.unit || 'N');
      if (MASS_UNITS.has(unitKey)) {
        out.static_shear_load_source = 'reported_mass_as_load';
        notes.push(`static_shear_load reported as mass (${loadMeas.unit}); converted to N assuming standard gravity (kg→kgf, g→gf)`);
      } else {
        out.static_shear_load_source = 'reported';
      }
    }
    out.lap_joint_width_mm = readConditionQuantity(raw,
      ['static_shear_lap_width_value', 'lap_joint_width_value', 'static_lap_width_value', 'lap_width_value', 'lap_joint_width', 'static_shear_lap_width'],
      ['static_shear_lap_width_unit', 'lap_joint_width_unit', 'static_lap_width_unit', 'lap_width_unit', 'lap_joint_width_unit_original'],
      ['lap_joint_width_mm', 'mm'], DIAMETER_MM, 'lap_joint_width', notes, { positive: true });
    out.lap_joint_length_mm = readConditionQuantity(raw,
      ['static_shear_lap_length_value', 'lap_joint_length_value', 'static_lap_length_value', 'lap_length_value', 'lap_joint_length', 'static_shear_lap_length'],
      ['static_shear_lap_length_unit', 'lap_joint_length_unit', 'static_lap_length_unit', 'lap_length_unit', 'lap_joint_length_unit_original'],
      ['lap_joint_length_mm', 'mm'], DIAMETER_MM, 'lap_joint_length', notes, { positive: true });
    out.lap_joint_area_mm2 = readConditionQuantity(raw,
      ['static_shear_lap_area_value', 'lap_joint_area_value', 'static_lap_area_value', 'lap_area_value', 'lap_joint_area', 'static_shear_lap_area'],
      ['static_shear_lap_area_unit', 'lap_joint_area_unit', 'static_lap_area_unit', 'lap_area_unit', 'lap_joint_area_unit_original'],
      ['lap_joint_area_mm2', 'mm²'], AREA_MM2, 'lap_joint_area', notes, { positive: true });
    if (out.lap_joint_area_mm2 !== null) {
      out.lap_joint_area_source = 'reported';
    } else if (out.lap_joint_width_mm !== null && out.lap_joint_length_mm !== null) {
      out.lap_joint_area_mm2 = roundSig(out.lap_joint_width_mm * out.lap_joint_length_mm, 6);
      out.lap_joint_area_source = 'derived_width_x_length';
      notes.push(`lap_joint_area derived as lap width × lap length: ${out.lap_joint_width_mm} mm × ${out.lap_joint_length_mm} mm = ${out.lap_joint_area_mm2} mm²`);
    }
    out.static_shear_dwell_time_s = readConditionQuantity(raw,
      ['static_shear_dwell_time_value', 'static_shear_dwell_value', 'static_dwell_time_value', 'static_shear_dwell_time'],
      ['static_shear_dwell_time_unit', 'static_shear_dwell_unit', 'static_dwell_time_unit', 'static_shear_dwell_time_unit_original'],
      ['static_shear_dwell_time_s', 's'], TIME_S, 'static_shear_dwell_time', notes, { nonNegative: true });
    out.static_shear_test_duration_s = readConditionQuantity(raw,
      ['static_shear_test_duration_value', 'static_shear_duration_value', 'test_duration_value', 'static_shear_test_duration'],
      ['static_shear_test_duration_unit', 'static_shear_duration_unit', 'test_duration_unit', 'static_shear_test_duration_unit_original'],
      ['static_shear_test_duration_s', 's'], TIME_S, 'static_shear_test_duration', notes, { nonNegative: true });
    familyHasValue = [out.static_shear_load_N, out.lap_joint_width_mm, out.lap_joint_length_mm, out.lap_joint_area_mm2, out.static_shear_dwell_time_s, out.static_shear_test_duration_s].some((x) => x !== null);
  }

  const explicitTemperature = tempRaw !== null;
  if (!familyHasValue && out.relative_humidity_pct === null && !explicitTemperature) return null;
  const ev = readEvidence(raw, opts, opts.fallbackPage);
  const nestedNotes = asText(firstValue(raw, ['notes', 'note']), 500);
  out.test_temperature_C = temp === null ? null : roundSig(temp, 6);
  for (const k of Object.keys(out)) {
    if (out[k] !== null && out[k] !== '' && typeof out[k] === 'number') out[k] = roundSig(out[k], 6);
  }
  out.condition_evidence_quote = ev.quote;
  out.condition_evidence_page = ev.page;
  out.condition_evidence_verified = false;
  out.notes = [nestedNotes, ...notes].filter(Boolean).join('; ').slice(0, 1500);
  return out;
}

// Mirrors verifyProbeConditionEvidence, for the unified non-probe condition object.
export function verifyTestConditionEvidence(cond, pages = [], fallbackPage = null) {
  if (!cond) return cond;
  if (!cond.condition_evidence_page && fallbackPage) cond.condition_evidence_page = fallbackPage;
  if (!cond.condition_evidence_quote) { cond.condition_evidence_verified = false; return cond; }
  const wanted = Number(cond.condition_evidence_page);
  const ordered = [];
  for (const p of pages || []) if (p && p.num === wanted) ordered.push(p);
  for (const p of pages || []) if (p && p.num !== wanted) ordered.push(p);
  for (const p of ordered) {
    const r = verifyEvidence(cond.condition_evidence_quote, p.text || '');
    if (r.verified) {
      cond.condition_evidence_page = p.num;
      cond.condition_evidence_verified = true;
      return cond;
    }
  }
  cond.condition_evidence_verified = false;
  return cond;
}

const KEY_FIELDS = [
  'test_temperature_C', 'relative_humidity_pct', 'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s', 'peel_specimen_width_mm',
  'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
  'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm',
  'static_shear_load_N', 'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2',
  'static_shear_dwell_time_s', 'static_shear_test_duration_s',
  'probe_material', 'probe_shape', 'probe_diameter_mm', 'probe_area_mm2', 'contact_force_N', 'contact_pressure_kPa',
  'contact_time_s', 'separation_speed_mm_s',
];

// Dedupe signature for structured non-probe conditions (probe_condition keeps its own key).
export function testConditionKey(cond) {
  if (!cond) return '';
  const norm = (v) => (v === null || v === undefined ? '' : String(v).toLowerCase().replace(/\s+/g, ' ').trim());
  return KEY_FIELDS.map((k) => norm(cond[k])).join('|');
}

// Build the unified flat row linked 1:1 to an observation. `cond` is either a normalized probe
// condition (for probe_tack/probe_tack_N) or a normalized generic test_condition object.
export function testConditionRow(meta, cond) {
  const property = String(meta?.property || '');
  const type = testTypeForProperty(property);
  const c = cond && typeof cond === 'object' ? cond : {};
  const row = {};
  for (const col of TEST_CONDITION_COLUMNS) row[col] = '';
  row.batch_id = meta?.batchId || '';
  row.observation_id = meta?.observationId || '';
  row.sample_id = meta?.sampleId || '';
  row.sample_label = meta?.sampleLabel || '';
  row.doi = meta?.doi || '';
  row.property = property;
  row.test_type = type;
  row.test_method = meta?.testMethod || '';
  row.test_temperature_C = c.test_temperature_C ?? meta?.temperatureC ?? '';
  if (type === 'probe_tack') {
    row.probe_material = c.probe_material || '';
    row.probe_shape = c.probe_shape || 'unknown';
    row.probe_diameter_mm = c.probe_diameter_mm ?? '';
    row.probe_area_mm2 = c.probe_area_mm2 ?? '';
    row.contact_force_N = c.contact_force_N ?? '';
    row.contact_force_source = c.contact_force_source || '';
    row.contact_pressure_kPa = c.contact_pressure_kPa ?? '';
    row.contact_pressure_source = c.contact_pressure_source || '';
    row.contact_time_s = c.contact_time_s ?? '';
    row.separation_speed_mm_s = c.separation_speed_mm_s ?? '';
    row.condition_evidence_quote = c.probe_condition_quote || '';
    row.condition_evidence_page = c.probe_condition_page ?? '';
    row.condition_evidence_verified = !!c.probe_condition_verified;
    row.notes = c.notes || '';
    return row;
  }
  for (const k of [
    'relative_humidity_pct', 'peel_angle_deg', 'peel_speed_mm_s', 'peel_dwell_time_s', 'peel_specimen_width_mm',
    'loop_tack_specimen_width_mm', 'loop_tack_contact_area_mm2', 'loop_tack_contact_time_s', 'loop_tack_separation_speed_mm_s',
    'rolling_ball_diameter_mm', 'rolling_ball_mass_g', 'rolling_ball_incline_angle_deg', 'rolling_ball_runup_distance_mm',
    'static_shear_load_N', 'static_shear_load_source', 'lap_joint_width_mm', 'lap_joint_length_mm', 'lap_joint_area_mm2',
    'lap_joint_area_source', 'static_shear_dwell_time_s', 'static_shear_test_duration_s',
  ]) {
    if (c[k] !== undefined && c[k] !== null) row[k] = c[k];
  }
  if (type === 'peel' && row.peel_angle_deg === '') {
    const a = Number(meta?.angle ?? c.peel_angle_deg);
    if (Number.isFinite(a) && a > 0) row.peel_angle_deg = a;
  }
  row.condition_evidence_quote = c.condition_evidence_quote || '';
  row.condition_evidence_page = c.condition_evidence_page ?? '';
  row.condition_evidence_verified = !!c.condition_evidence_verified;
  row.notes = c.notes || '';
  return row;
}

export { normalizeProbeCondition };
