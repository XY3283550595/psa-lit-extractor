// Structured probe-tack test conditions (covariates).
// Peak tack (observation) and the applied probe-test conditions are different things:
// contact_force_N / contact_pressure_kPa here describe HOW the test was run, never the
// measured peak tack. Conditions are kept only for probe_tack / probe_tack_N observations.
import { cleanText, roundSig, verifyEvidence } from './util.js';

export const PROBE_PROPERTIES = ['probe_tack', 'probe_tack_N'];
export const PROBE_SHAPES = ['flat_cylindrical', 'spherical', 'annular', 'rectangular_flat', 'other', 'unknown'];

export const PROBE_CONDITION_COLUMNS = [
  'batch_id', 'observation_id', 'sample_id', 'sample_label', 'doi', 'property',
  'probe_material', 'probe_shape', 'probe_diameter_mm', 'probe_area_mm2',
  'contact_force_N', 'contact_force_source', 'contact_pressure_kPa', 'contact_pressure_source',
  'contact_time_s', 'separation_speed_mm_s', 'test_temperature_C',
  'probe_condition_quote', 'probe_condition_page', 'probe_condition_verified', 'notes',
];

export function isProbeProperty(prop) {
  return PROBE_PROPERTIES.includes(String(prop || ''));
}

export function firstValue(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function asText(v, max = 500) {
  if (v === undefined || v === null) return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = cleanText(v).trim().replace(/,/g, '');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Normalize a unit string for lookup: unicode superscripts/minus, µ/μ, optional spaces, ^ and
// word forms ("per second") all collapse to the same compact key.
export function compactProbeUnit(unit) {
  let s = String(unit ?? '').trim();
  if (!s) return '';
  const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, (ch) => SUP[ch] || ch);
  s = s.replace(/[µμ]/g, 'u').replace(/[−–—]/g, '-').replace(/[·⋅*]/g, ' ').replace(/×/g, 'x');
  s = s.toLowerCase();
  s = s.replace(/\bper\b/g, '/');
  s = s.replace(/\bseconds?\b|\bsecs?\b/g, 's')
    .replace(/\bminutes?\b|\bmins?\b/g, 'min')
    .replace(/\bhours?\b|\bhrs?\b/g, 'h');
  s = s.replace(/\s+/g, '').replace(/\^/g, '').replace(/[()]/g, '').replace(/\./g, '');
  return s;
}

// All factors are "multiply the reported value by this to obtain the canonical unit".
export const DIAMETER_MM = {
  mm: 1, cm: 10, m: 1000, um: 0.001, um: 0.001, nm: 1e-6, in: 25.4, inch: 25.4, inches: 25.4, mil: 0.0254, ft: 304.8,
};
export const FORCE_N = {
  n: 1, newton: 1, newtons: 1, mn: 0.001, kn: 1000, gf: 0.00980665, g: 0.00980665, gram: 0.00980665, grams: 0.00980665,
  mg: 9.80665e-6, milligram: 9.80665e-6, milligrams: 9.80665e-6, mgf: 9.80665e-6,
  kgf: 9.80665, kg: 9.80665, kilogram: 9.80665, kilograms: 9.80665, lbf: 4.4482216153, lb: 4.4482216153,
  ozf: 0.27801385095, oz: 0.27801385095, dyn: 1e-5, dyne: 1e-5, dynes: 1e-5,
};
export const PRESSURE_KPA = {
  pa: 0.001, kpa: 1, mpa: 1000, gpa: 1e6, hpa: 0.1, bar: 100, mbar: 0.1, kbar: 1e5, psi: 6.894757293168,
  'n/m2': 0.001, 'kn/m2': 1, 'km-2': 1, 'nm-2': 0.001, 'knm-2': 1,
  'n/mm2': 1000, 'nmm-2': 1000, 'kn/mm2': 1e6, 'knmm-2': 1e6,
  'ncm-2': 10, 'kncm-2': 10000,
  'kg/cm2': 98.0665, 'kgcm-2': 98.0665, 'kgf/cm2': 98.0665, 'kgfcm-2': 98.0665,
  'g/cm2': 0.0980665, 'gcm-2': 0.0980665, 'gf/cm2': 0.0980665, 'gfcm-2': 0.0980665,
  'gf/mm2': 9.80665, 'gfmm-2': 9.80665, 'g/mm2': 9.80665, 'kg/mm2': 9806.65,
  'dyn/cm2': 0.0001, 'dyncm-2': 0.0001, atm: 101.325, mmhg: 0.133322368, torr: 0.133322368,
};
export const TIME_S = {
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1, ms: 0.001, millisecond: 0.001, milliseconds: 0.001,
  min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  d: 86400, day: 86400, days: 86400,
};
export const SPEED_MM_S = {
  'mm/s': 1, 'mms-1': 1, 'mmsec-1': 1, 'mm/sec': 1,
  'mm/min': 1 / 60, 'mmmin-1': 1 / 60, 'mm/minute': 1 / 60, 'mm/ms': 1000, 'mmms-1': 1000,
  'cm/s': 10, 'cms-1': 10, 'cmsec-1': 10, 'cm/sec': 10, 'cm/min': 1 / 6, 'cmmin-1': 1 / 6,
  'm/s': 1000, 'ms-1': 1000, 'msec-1': 1000, 'm/sec': 1000, 'm/min': 1000 / 60, 'mmin-1': 1000 / 60,
  'um/s': 0.001, 'ums-1': 0.001, 'umsec-1': 0.001, 'um/sec': 0.001, 'um/min': 0.001 / 60, 'umin-1': 0.001 / 60,
  'nm/s': 1e-6, 'nms-1': 1e-6, 'nmsec-1': 1e-6, 'in/s': 25.4, 'ins-1': 25.4, 'insec-1': 25.4, 'in/sec': 25.4, 'in/min': 25.4 / 60, 'inmin-1': 25.4 / 60,
  'ft/s': 304.8, 'fts-1': 304.8, 'ftsec-1': 304.8, 'ft/min': 5.08, 'ftmin-1': 5.08, 'm/h': 1000 / 3600, 'mm/h': 1 / 3600, 'mmh-1': 1 / 3600,
};

// Convert a reported value + unit; invalid / unknown units are ignored with an audit note.
export function convert(value, unit, factors, label, notes, { positive = false, nonNegative = false, digits = 8 } = {}) {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  if (positive && value <= 0) { notes.push(`${label} invalid non-positive value "${value}" ignored`); return null; }
  if (nonNegative && value < 0) { notes.push(`${label} negative value "${value}" ignored`); return null; }
  const key = compactProbeUnit(unit);
  if (!key) { notes.push(`${label} unit missing; value ${value} ignored`); return null; }
  const factor = factors[key];
  if (!Number.isFinite(factor)) { notes.push(`${label} unit "${unit}" not recognized; value ${value} ignored`); return null; }
  return roundSig(value * factor, digits);
}

// Read either value/unit pairs or a canonical pre-converted key (with an implicit canonical unit).
export function readQuantity(raw, valueKeys, unitKeys, canonical) {
  let unit = firstValue(raw, unitKeys);
  for (const k of valueKeys) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') continue;
    let value = parseNumber(v);
    if (typeof v === 'string') {
      const m = cleanText(v).trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(.*)$/i);
      if (m) {
        value = parseNumber(m[1]);
        if ((unit === undefined || unit === '') && m[2]) unit = m[2];
      }
    }
    return { value, unit: unit === undefined ? '' : unit };
  }
  if (canonical) {
    const [key, defaultUnit] = canonical;
    const v = raw[key];
    if (v !== undefined && v !== null && v !== '') {
      return { value: parseNumber(v), unit: unit === undefined || unit === '' ? defaultUnit : unit };
    }
  }
  return null;
}

export function normalizeProbeShape(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!s) return 'unknown';
  if (PROBE_SHAPES.includes(s)) return s;
  // Check planar non-circular punch shapes before the cylindrical synonyms ("punch").
  if (/rect|rectangle|square|矩形|方形|长方形/.test(s)) return 'rectangular_flat';
  if (/flat.*cylind|cylind.*flat|flat_punch|flat_face|flat_ended|punch|平头|平端|平面圆柱/.test(s)) return 'flat_cylindrical';
  if (/sphere|spherical|ball|hemispher|半球|球头|球形/.test(s)) return 'spherical';
  if (/annular|ring|环形|圆环/.test(s)) return 'annular';
  return 'other';
}

function convertTemperature(raw, notes, fallback) {
  const meas = readQuantity(raw, ['temperature_value', 'test_temperature_value', 'probe_temperature_value', 'contact_temperature_value'], ['temperature_unit', 'test_temperature_unit', 'probe_temperature_unit', 'contact_temperature_unit'], ['test_temperature_C', '°C']);
  if (!meas) return fallback === undefined ? null : fallback;
  if (meas.value === null) return fallback === undefined ? null : fallback;
  const key = compactProbeUnit(meas.unit);
  if (['°c', '℃', 'c', 'degc', 'degreec', 'degreesc', 'centigrade', 'oc'].includes(key)) return roundSig(meas.value, 8);
  if (['k', 'kelvin'].includes(key)) return roundSig(meas.value - 273.15, 8);
  if (['°f', '℉', 'f', 'degf', 'degreef', 'degreesf', 'of'].includes(key)) return roundSig((meas.value - 32) * 5 / 9, 8);
  notes.push(`test_temperature unit "${meas.unit}" not recognized; value ${meas.value} ignored`);
  return fallback === undefined ? null : fallback;
}

// Normalize the nested probe_condition object returned with one probe observation. Returns null
// when no condition is actually present; absent fields stay null/''/'unknown' (never imputed).
export function normalizeProbeCondition(raw, opts = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const notes = [];
  const fallbackT = opts.fallbackTemperatureC;
  const material = asText(firstValue(raw, ['probe_material', 'material', 'probe_tip_material']), 120);
  const shape = normalizeProbeShape(firstValue(raw, ['probe_shape', 'shape', 'probe_geometry', 'geometry']));

  let diameter = null;
  const dia = readQuantity(raw, ['probe_diameter_value', 'diameter_value', 'probe_diameter'], ['probe_diameter_unit', 'diameter_unit', 'probe_diameter_unit_original'], ['probe_diameter_mm', 'mm']);
  if (dia && dia.value !== null) {
    diameter = convert(dia.value, dia.unit, DIAMETER_MM, 'probe_diameter', notes, { positive: true });
  } else {
    const rad = readQuantity(raw, ['probe_radius_value', 'radius_value', 'probe_radius'], ['probe_radius_unit', 'radius_unit'], ['probe_radius_mm', 'mm']);
    if (rad && rad.value !== null) {
      const r = convert(rad.value, rad.unit, DIAMETER_MM, 'probe_radius', notes, { positive: true });
      if (r !== null) { diameter = roundSig(r * 2, 8); notes.push(`probe diameter derived from reported radius: 2 × ${r} mm`); }
    }
  }

  const forceM = readQuantity(raw, ['contact_force_value', 'probe_contact_force_value', 'probe_force_value', 'preload_value', 'applied_force_value', 'contact_force'], ['contact_force_unit', 'probe_contact_force_unit', 'probe_force_unit', 'preload_unit', 'applied_force_unit', 'contact_force_unit_original'], ['contact_force_N', 'N']);
  const forceReported = forceM && forceM.value !== null ? convert(forceM.value, forceM.unit, FORCE_N, 'contact_force', notes, { nonNegative: true }) : null;
  const pressM = readQuantity(raw, ['contact_pressure_value', 'probe_contact_pressure_value', 'probe_pressure_value', 'preload_pressure_value', 'applied_pressure_value', 'contact_pressure'], ['contact_pressure_unit', 'probe_contact_pressure_unit', 'probe_pressure_unit', 'preload_pressure_unit', 'applied_pressure_unit', 'contact_pressure_unit_original'], ['contact_pressure_kPa', 'kPa']);
  const pressureReported = pressM && pressM.value !== null ? convert(pressM.value, pressM.unit, PRESSURE_KPA, 'contact_pressure', notes, { nonNegative: true }) : null;
  const timeM = readQuantity(raw, ['contact_time_value', 'probe_contact_time_value', 'dwell_time_value', 'contact_time'], ['contact_time_unit', 'probe_contact_time_unit', 'dwell_time_unit', 'contact_time_unit_original'], ['contact_time_s', 's']);
  const contactTime = timeM && timeM.value !== null ? convert(timeM.value, timeM.unit, TIME_S, 'contact_time', notes, { nonNegative: true }) : null;
  const speedM = readQuantity(raw, ['separation_speed_value', 'probe_separation_speed_value', 'pull_speed_value', 'withdrawal_speed_value', 'separation_speed'], ['separation_speed_unit', 'probe_separation_speed_unit', 'pull_speed_unit', 'withdrawal_speed_unit', 'separation_speed_unit_original'], ['separation_speed_mm_s', 'mm/s']);
  // SPEED keys are already normalized lowercase; compact the lookup key.
  let sepSpeed = null;
  if (speedM && speedM.value !== null) {
    const key = compactProbeUnit(speedM.unit);
    sepSpeed = convert(speedM.value, key, SPEED_MM_S, 'separation_speed', notes, { nonNegative: true });
  }
  // Temperature fallback comes from the observation's top-level test_temperature_C, but a
  // fallback alone must not turn an otherwise empty probe_condition into a condition record.
  const tempFromRaw = convertTemperature(raw, notes);
  const temp = tempFromRaw === null && Number.isFinite(fallbackT) ? roundSig(fallbackT, 8) : tempFromRaw;

  // Nominal area and cross-derivation of force <-> pressure are ONLY valid for a flat-faced
  // cylindrical probe with a known diameter. Spheres / hemispherical / unknown shapes: no guess.
  let area = null;
  let force = forceReported;
  let pressure = pressureReported;
  let forceSource = force !== null ? 'reported' : '';
  let pressureSource = pressure !== null ? 'reported' : '';
  if (shape === 'flat_cylindrical' && diameter !== null && diameter > 0) {
    area = roundSig(Math.PI * diameter * diameter / 4, 6);
    if (force !== null && forceSource === 'reported' && pressure === null) {
      pressure = roundSig(force / area * 1000, 6);
      pressureSource = 'derived_flat_probe';
      notes.push(`contact_pressure derived as nominal force / (π·d²/4): ${force} N / ${area} mm² = ${pressure} kPa`);
    } else if (pressure !== null && pressureSource === 'reported' && force === null) {
      force = roundSig(pressure * 0.001 * area, 6);
      forceSource = 'derived_flat_probe';
      notes.push(`contact_force derived as nominal pressure × (π·d²/4): ${pressure} kPa × ${area} mm² = ${force} N`);
    }
  }

  const quote = asText(firstValue(raw, ['evidence_quote', 'probe_condition_quote', 'probe_evidence_quote', 'quote', 'condition_quote']), 500);
  const rawPage = Number(firstValue(raw, ['page', 'evidence_page', 'probe_condition_page', 'probe_page']));
  let page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : null;
  if (page === null && Number.isFinite(Number(opts.fallbackPage)) && Number(opts.fallbackPage) >= 1) page = Math.trunc(Number(opts.fallbackPage));
  const nestedNotes = asText(firstValue(raw, ['notes', 'note']), 500);
  const allNotes = [nestedNotes, ...notes].filter(Boolean).join('; ').slice(0, 1500);

  const hasValue = !!(material || shape !== 'unknown' || diameter !== null || force !== null || pressure !== null || contactTime !== null || sepSpeed !== null || tempFromRaw !== null);
  if (!hasValue) return null;
  const roundOrNull = (v) => (v === null || v === undefined ? null : roundSig(v, 6));
  return {
    probe_material: material,
    probe_shape: shape,
    probe_diameter_mm: roundOrNull(diameter),
    probe_area_mm2: roundOrNull(area),
    contact_force_N: roundOrNull(force),
    contact_force_source: forceSource,
    contact_pressure_kPa: roundOrNull(pressure),
    contact_pressure_source: pressureSource,
    contact_time_s: roundOrNull(contactTime),
    separation_speed_mm_s: roundOrNull(sepSpeed),
    test_temperature_C: roundOrNull(temp),
    probe_condition_quote: quote,
    probe_condition_page: page,
    probe_condition_verified: false,
    notes: allNotes,
  };
}

// Search the claimed page first, then the whole document (Methods may be pages away from the
// value table). Sets probe_condition_page to the page where the quote was actually found.
export function verifyProbeConditionEvidence(cond, pages = [], fallbackPage = null) {
  if (!cond) return cond;
  if (!cond.probe_condition_page && fallbackPage) cond.probe_condition_page = fallbackPage;
  if (!cond.probe_condition_quote) { cond.probe_condition_verified = false; return cond; }
  const wanted = Number(cond.probe_condition_page);
  const ordered = [];
  for (const p of pages || []) if (p && p.num === wanted) ordered.push(p);
  for (const p of pages || []) if (p && p.num !== wanted) ordered.push(p);
  for (const p of ordered) {
    const r = verifyEvidence(cond.probe_condition_quote, p.text || '');
    if (r.verified) {
      cond.probe_condition_page = p.num;
      cond.probe_condition_verified = true;
      return cond;
    }
  }
  cond.probe_condition_verified = false;
  return cond;
}

// Stable representation used only to keep genuinely different probe conditions separate during
// observation dedupe (same sample/value/condition text but different probe setups must survive).
export function probeConditionKey(cond) {
  if (!cond) return '';
  const norm = (v) => (v === null || v === undefined ? '' : String(v).toLowerCase().replace(/\s+/g, ' ').trim());
  return [
    norm(cond.probe_material), cond.probe_shape || '', cond.probe_diameter_mm ?? '', cond.probe_area_mm2 ?? '',
    cond.contact_force_N ?? '', cond.contact_pressure_kPa ?? '', cond.contact_time_s ?? '', cond.separation_speed_mm_s ?? '',
    cond.test_temperature_C ?? '',
  ].join('|');
}

// Build the flat child-table row linked 1:1 to its observation_id.
export function probeConditionRow(meta, cond) {
  return {
    batch_id: meta.batchId,
    observation_id: meta.observationId,
    sample_id: meta.sampleId,
    sample_label: meta.sampleLabel || '',
    doi: meta.doi || '',
    property: meta.property || '',
    probe_material: cond.probe_material || '',
    probe_shape: cond.probe_shape || 'unknown',
    probe_diameter_mm: cond.probe_diameter_mm ?? '',
    probe_area_mm2: cond.probe_area_mm2 ?? '',
    contact_force_N: cond.contact_force_N ?? '',
    contact_force_source: cond.contact_force_source || '',
    contact_pressure_kPa: cond.contact_pressure_kPa ?? '',
    contact_pressure_source: cond.contact_pressure_source || '',
    contact_time_s: cond.contact_time_s ?? '',
    separation_speed_mm_s: cond.separation_speed_mm_s ?? '',
    test_temperature_C: cond.test_temperature_C ?? '',
    probe_condition_quote: cond.probe_condition_quote || '',
    probe_condition_page: cond.probe_condition_page ?? '',
    probe_condition_verified: !!cond.probe_condition_verified,
    notes: cond.notes || '',
  };
}
