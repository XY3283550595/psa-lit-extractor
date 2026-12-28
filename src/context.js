// Structured process steps and formulation context ("process + formulation state").
//
// These fields complement the free-text process/formulation summaries. Process steps are a
// long table (one row per step); formulation context is a long key-value table of explicit
// formulation-state properties (solids content, viscosity, pH, appearance, mixing ratio …).
// Both keep a verbatim evidence quote + page, verified by the extractor after all pages are read.
import { normLabel, roundSig, verifyEvidence } from './util.js';

export const PROCESS_STEP_TYPES = [
  'polymerization', 'mixing', 'neutralization', 'emulsification', 'coating',
  'drying', 'curing', 'aging', 'post_treatment', 'other', 'unknown',
];

export const PROCESS_NUMERIC_FIELDS = [
  'temperature_C', 'time_s', 'heating_rate_C_min', 'pressure_kPa', 'relative_humidity_pct',
  'uv_dose_mJ_cm2', 'uv_wavelength_nm', 'coating_speed_m_min', 'coating_thickness_um',
];

// Canonical unit expected for every numeric process-step column. Values are stored in these units.
export const PROCESS_STEP_UNITS = {
  temperature_C: '°C', time_s: 's', heating_rate_C_min: '°C/min', pressure_kPa: 'kPa',
  relative_humidity_pct: '%', uv_dose_mJ_cm2: 'mJ/cm2', uv_wavelength_nm: 'nm',
  coating_speed_m_min: 'm/min', coating_thickness_um: 'µm',
};

export const PROCESS_STEP_COLUMNS = [
  'batch_id', 'sample_id', 'step_index', 'step_type', 'operation',
  ...PROCESS_NUMERIC_FIELDS,
  'atmosphere', 'evidence_quote', 'evidence_page', 'evidence_verified', 'notes',
];

export const PROCESS_STEP_NUMERIC_COLUMNS = new Set([...PROCESS_NUMERIC_FIELDS, 'evidence_page', 'step_index']);

// Controlled property vocabulary + canonical unit for each numeric property. Text properties
// (appearance, mixing_ratio) have no numeric unit. `other` keeps the model's own unit as text.
export const FORMULATION_CONTEXT_PROPERTIES = [
  'solids_content', 'viscosity', 'ph', 'appearance', 'density', 'mixing_ratio',
  'neutralization_degree', 'molecular_weight', 'acid_value', 'hydroxyl_value',
  'glass_transition_temperature_C', 'other',
];
export const FORMULATION_CONTEXT_UNITS = {
  solids_content: 'wt%', viscosity: 'mPa·s', ph: '', appearance: '', density: 'g/cm3',
  mixing_ratio: '', neutralization_degree: '%', molecular_weight: 'g/mol',
  acid_value: 'mg KOH/g', hydroxyl_value: 'mg KOH/g', glass_transition_temperature_C: '°C', other: '',
};
export const FORMULATION_CONTEXT_NUMERIC_PROPERTIES = new Set([
  'solids_content', 'viscosity', 'ph', 'density', 'neutralization_degree', 'molecular_weight',
  'acid_value', 'hydroxyl_value', 'glass_transition_temperature_C', 'other',
]);
export const FORMULATION_CONTEXT_COLUMNS = [
  'batch_id', 'sample_id', 'context_index', 'property', 'value_text', 'value_numeric', 'unit', 'basis',
  'evidence_quote', 'evidence_page', 'evidence_verified', 'notes',
];
export const FORMULATION_CONTEXT_NUMERIC_COLUMNS = new Set(['context_index', 'value_numeric', 'evidence_page']);

function asText(v, max = 500) {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  return s.length > max ? s.slice(0, max) : s;
}
function firstValue(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  return undefined;
}
function positiveInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
}
function finiteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  const s = String(v).normalize('NFKC').trim().replace(/[−–—]/g, '-').replace(/,/g, '');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function normalizeProcessStepType(value) {
  const raw = asText(value, 80).toLowerCase();
  if (!raw) return 'unknown';
  if (PROCESS_STEP_TYPES.includes(raw)) return raw;
  if (/聚合|共聚|合成|polymeri|synthesi|copolymeri/.test(raw)) return 'polymerization';
  if (/混合|搅拌|混匀|mixing|mix\b|blend|stir/.test(raw)) return 'mixing';
  if (/中和|neutrali/.test(raw)) return 'neutralization';
  if (/乳化|emulsif/.test(raw)) return 'emulsification';
  if (/涂布|涂膜|流延|涂覆|coating|cast|doctor|blade|wire.?bar|slot.?die/.test(raw)) return 'coating';
  if (/干燥|烘干|脱水|drying|dry\b|oven|solvent removal|evaporat/.test(raw)) return 'drying';
  if (/固化|交联|光固化|热固化|curing|cure\b|crosslink|uv.?cur/.test(raw)) return 'curing';
  if (/熟化|养护|陈化|aging|age\b|matur|conditioning/.test(raw)) return 'aging';
  if (/后处理|纯化|过滤|洗涤|脱气|post.?treat|purif|filtration|wash|degas/.test(raw)) return 'post_treatment';
  if (/其他|其它|other|misc/.test(raw)) return 'other';
  if (/未知|unknown|n\/a/.test(raw)) return 'unknown';
  return 'other';
}

function processStepKey(step) {
  return [
    step.step_type, normLabel(step.operation),
    ...PROCESS_NUMERIC_FIELDS.map((f) => step[f] ?? ''),
    normLabel(step.atmosphere),
  ].join('|');
}

export function normalizeProcessStep(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {
    step_type: normalizeProcessStepType(firstValue(raw, ['step_type', 'type', 'stage'])),
    operation: asText(firstValue(raw, ['operation', 'description', 'name', 'process']), 500),
  };
  for (const f of PROCESS_NUMERIC_FIELDS) {
    const v = finiteNumber(firstValue(raw, [f, f.toLowerCase(), f.replace('_C', '').replace('_s', ''), f.replace('_C_min', '_rate')]));
    out[f] = v === null ? null : roundSig(v, 8);
  }
  out.atmosphere = asText(firstValue(raw, ['atmosphere', 'gas', 'environment']), 120);
  out.evidence_quote = asText(firstValue(raw, ['evidence_quote', 'evidence', 'quote']), 500);
  out.evidence_page = positiveInt(firstValue(raw, ['evidence_page', 'page']));
  out.evidence_verified = raw.evidence_verified === true;
  out.notes = asText(firstValue(raw, ['notes', 'note']), 500);
  const hasValue = PROCESS_NUMERIC_FIELDS.some((f) => out[f] !== null);
  if (!out.operation && !out.evidence_quote && !hasValue && !out.atmosphere && !out.notes) return null;
  return out;
}

export function mergeProcessSteps(existing, incoming) {
  const out = [];
  const byKey = new Map();
  for (const raw of [...(existing || []), ...(incoming || [])]) {
    const step = raw && typeof raw === 'object' ? raw : null;
    if (!step) continue;
    const key = processStepKey(step);
    const prev = byKey.get(key);
    if (!prev) {
      const copy = { ...step };
      byKey.set(key, copy);
      out.push(copy);
    } else {
      for (const f of ['atmosphere', 'evidence_quote', 'notes']) if (!prev[f] && step[f]) prev[f] = step[f];
      if (!prev.evidence_page && step.evidence_page) prev.evidence_page = step.evidence_page;
      if (step.evidence_verified === true) prev.evidence_verified = true;
    }
  }
  return out;
}

export function normalizeProcessSteps(raw) {
  if (!Array.isArray(raw)) return [];
  return mergeProcessSteps([], raw.map((item) => normalizeProcessStep(item)).filter(Boolean));
}

export function normalizeContextProperty(value) {
  const raw = asText(value, 100);
  if (!raw) return 'other';
  const lower = raw.toLowerCase().replace(/\s+/g, '_');
  if (FORMULATION_CONTEXT_PROPERTIES.includes(raw)) return raw;
  if (FORMULATION_CONTEXT_PROPERTIES.includes(lower)) return lower;
  if (/solid.?content|solids|固含量|含固量/.test(raw)) return 'solids_content';
  if (/viscosit|粘度|黏度/.test(raw)) return 'viscosity';
  if (/^ph$|^ph_value$|酸碱度|ph值/i.test(raw)) return 'ph';
  if (/appearance|外观|状态/.test(raw)) return 'appearance';
  if (/density|密度/.test(raw)) return 'density';
  if (/mixing.?ratio|mix.?ratio|配比|混配比|混合比例/.test(raw)) return 'mixing_ratio';
  if (/neutrali|中和度/.test(raw)) return 'neutralization_degree';
  if (/molecular.?weight|mol.?weight|分子量|^mn$|^mw$|^m_w$|^m_n$/i.test(raw)) return 'molecular_weight';
  if (/acid.?value|酸值/.test(raw)) return 'acid_value';
  if (/hydroxyl.?value|羟值/.test(raw)) return 'hydroxyl_value';
  if (/glass.?transition|^tg$|玻璃化转变/i.test(raw)) return 'glass_transition_temperature_C';
  return 'other';
}

function unitKey(unit) {
  return asText(unit, 40).normalize('NFKC').toLowerCase()
    .replace(/μ/g, 'µ').replace(/[·•*]/g, '.').replace(/\s+/g, '')
    .replace(/³/g, '3').replace(/²/g, '2').replace(/⁻¹/g, '-1');
}

// Numbers are only produced for explicit single values; ranges/inequalities stay text-only.
function splitValueUnit(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? { number: value, unit: '' } : { number: null, unit: '', text: '' };
  const text = asText(value, 160);
  if (!text) return { number: null, unit: '', text: '' };
  const m = text.normalize('NFKC').match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/);
  if (!m) return { number: null, unit: '', text };
  const n = Number(m[1].replace(/^[+−]/, '-'));
  return Number.isFinite(n) ? { number: n, unit: m[2].trim(), text } : { number: null, unit: '', text };
}

// Conversion factors are keyed by normalised unit; each maps to [factor, canonical unit].
// Temperature in K is handled separately because it needs an offset, not just a factor.
const UNIT_TABLE = {
  solids_content: { 'wt%': [1, 'wt%'], '%': [1, 'wt%'], 'wt.%': [1, 'wt%'], '%w/w': [1, 'wt%'], 'wt/wt': [1, 'wt%'], 'g/100g': [1, 'wt%'] },
  viscosity: {
    'mpa.s': [1, 'mPa·s'], 'mpa-s': [1, 'mPa·s'], mpas: [1, 'mPa·s'], cp: [1, 'mPa·s'], cps: [1, 'mPa·s'],
    'pa.s': [1000, 'mPa·s'], 'pa-s': [1000, 'mPa·s'], pas: [1000, 'mPa·s'], p: [100, 'mPa·s'], poise: [100, 'mPa·s'],
  },
  density: {
    'g/cm3': [1, 'g/cm3'], 'g/ml': [1, 'g/cm3'], 'g/ml-1': [1, 'g/cm3'], 'kg/m3': [0.001, 'g/cm3'],
    'kg/l': [1, 'g/cm3'], 'g/l': [0.001, 'g/cm3'],
  },
  neutralization_degree: { '%': [1, '%'], percent: [1, '%'], pct: [1, '%'] },
  molecular_weight: {
    'g/mol': [1, 'g/mol'], 'g.mol-1': [1, 'g/mol'], da: [1, 'g/mol'], dalton: [1, 'g/mol'],
    kda: [1000, 'g/mol'], 'kg/mol': [1000, 'g/mol'],
  },
  acid_value: { 'mgkoh/g': [1, 'mg KOH/g'], 'mg/g': [null, 'mg KOH/g'] },
  hydroxyl_value: { 'mgkoh/g': [1, 'mg KOH/g'], 'mg/g': [null, 'mg KOH/g'] },
  glass_transition_temperature_C: {
    '°c': [1, '°C'], '℃': [1, '°C'], c: [1, '°C'], degc: [1, '°C'], 'degreec': [1, '°C'], '°c)': [1, '°C'],
  },
};

export function normalizeFormulationContextItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawProperty = firstValue(raw, ['property', 'name', 'type', 'key']);
  let property = normalizeContextProperty(rawProperty);
  const rawValue = firstValue(raw, ['value', 'value_numeric', 'value_text', 'value_original']);
  if (rawValue === undefined) return null;
  let valueText = asText(rawValue, 160);
  if (!valueText) return null;
  let rawUnit = asText(firstValue(raw, ['unit', 'unit_text', 'unit_original', 'units']), 60);
  let valueNumeric = null;
  let unit = '';
  let notes = asText(firstValue(raw, ['notes', 'note']), 500);
  const evidenceQuote = asText(firstValue(raw, ['evidence_quote', 'evidence', 'quote']), 500);
  const evidencePage = positiveInt(firstValue(raw, ['evidence_page', 'page']));

  if (property === 'appearance' || property === 'mixing_ratio') {
    unit = property === 'mixing_ratio' ? '' : '';
  } else {
    const parsed = splitValueUnit(rawValue);
    const inlineUnit = parsed.unit || '';
    if (rawUnit && inlineUnit && unitKey(rawUnit) !== unitKey(inlineUnit)) notes = [notes, `unit mismatch: field=${rawUnit}; value=${inlineUnit}`].filter(Boolean).join('; ');
    const candidateUnit = rawUnit || inlineUnit;
    valueText = asText(rawValue, 160);
    if (property === 'other') {
      valueNumeric = parsed.number;
      unit = rawUnit || inlineUnit;
      if (valueNumeric !== null) valueNumeric = roundSig(valueNumeric, 8);
    } else if (property === 'ph') {
      if (candidateUnit === '' || ['ph', '-'].includes(unitKey(candidateUnit))) {
        valueNumeric = parsed.number;
        unit = '';
      } else {
        notes = [notes, `unrecognized pH unit "${candidateUnit}"; value kept as text`].filter(Boolean).join('; ');
      }
    } else if (parsed.number !== null) {
      const canonicalProperty = property;
      let key = unitKey(candidateUnit);
      let converted = null;
      if (canonicalProperty === 'glass_transition_temperature_C' && (key === 'k' || key === 'kelvin')) {
        converted = { number: parsed.number - 273.15, unit: '°C' };
      } else {
        if (!key) key = unitKey(FORMULATION_CONTEXT_UNITS[canonicalProperty]);
        const conv = UNIT_TABLE[canonicalProperty]?.[key];
        if (conv && conv[0] !== null) converted = { number: parsed.number * conv[0], unit: conv[1] };
      }
      if (converted) {
        valueNumeric = roundSig(converted.number, 8);
        unit = converted.unit;
      } else {
        // Do not silently relabel an unknown/non-convertible unit: keep the value as text only.
        notes = [notes, `unrecognized unit "${candidateUnit || '(empty)'}" for ${canonicalProperty}; numeric value not emitted`].filter(Boolean).join('; ');
        unit = candidateUnit;
      }
    } else {
      unit = candidateUnit;
    }
  }
  if (property === 'other' && rawProperty) {
    const rawLabel = asText(rawProperty, 100);
    if (!/^other$/i.test(rawLabel)) notes = [notes, `original property: ${rawLabel}`].filter(Boolean).join('; ');
  }
  const out = {
    property, value_text: valueText, value_numeric: valueNumeric, unit,
    basis: asText(firstValue(raw, ['basis', 'reference', 'denominator', 'measurement_condition']), 200),
    evidence_quote: evidenceQuote, evidence_page: evidencePage, evidence_verified: raw.evidence_verified === true,
    notes,
  };
  if (!out.value_text && out.value_numeric === null) return null;
  return out;
}

function contextKey(item) {
  return [item.property, normLabel(item.value_text), item.unit || '', normLabel(item.basis)].join('|');
}

export function mergeFormulationContext(existing, incoming) {
  const out = [];
  const byKey = new Map();
  for (const raw of [...(existing || []), ...(incoming || [])]) {
    const item = raw && typeof raw === 'object' ? raw : null;
    if (!item) continue;
    const key = contextKey(item);
    const prev = byKey.get(key);
    if (!prev) {
      const copy = { ...item };
      byKey.set(key, copy);
      out.push(copy);
    } else {
      for (const f of ['basis', 'evidence_quote', 'notes']) if (!prev[f] && item[f]) prev[f] = item[f];
      if (!prev.evidence_page && item.evidence_page) prev.evidence_page = item.evidence_page;
      if (item.evidence_verified === true) prev.evidence_verified = true;
      if ((prev.value_numeric === null || prev.value_numeric === undefined) && item.value_numeric !== null && item.value_numeric !== undefined) {
        prev.value_numeric = item.value_numeric;
        prev.unit = item.unit;
      }
    }
  }
  return out;
}

export function normalizeFormulationContext(raw) {
  if (!Array.isArray(raw)) return [];
  return mergeFormulationContext([], raw.map((item) => normalizeFormulationContextItem(item)).filter(Boolean));
}

// Verify the verbatim quote of every process step / formulation-context row against the
// document text layer. Claimed page is tried first, then the rest of the document; if found on
// another page the page is corrected (same policy as observation/test-condition evidence).
export function verifyContextEvidence(sample, pages = []) {
  if (!sample || typeof sample !== 'object') return sample;
  const fallback = positiveInt(sample.page);
  const verifyRows = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      row.evidence_verified = false;
      if (!row.evidence_quote) continue;
      const claimed = positiveInt(row.evidence_page) || fallback;
      if (!row.evidence_page && claimed) row.evidence_page = claimed;
      const ordered = (pages || []).filter((p) => p && typeof p.text === 'string').slice().sort((a, b) => {
        const aw = a.num === claimed ? 0 : 1;
        const bw = b.num === claimed ? 0 : 1;
        return aw - bw || (Number(a.num) || 0) - (Number(b.num) || 0);
      });
      for (const p of ordered) {
        const r = verifyEvidence(row.evidence_quote, p.text || '');
        if (r.verified) {
          row.evidence_page = p.num;
          row.evidence_verified = true;
          break;
        }
      }
    }
  };
  verifyRows(sample.process_steps);
  verifyRows(sample.formulation_context);
  return sample;
}
