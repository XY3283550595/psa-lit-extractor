// Structured formulation components and sample-label alignment.
// Pure helpers only: safe to unit-test without an LLM or filesystem.
import { normLabel } from './util.js';

export const COMPONENT_ROLES = [
  'monomer', 'polymer', 'tackifier', 'plasticizer', 'crosslinker', 'initiator',
  'catalyst', 'surfactant', 'solvent', 'additive', 'other', 'unknown',
];

export const COMPONENT_COLUMNS = [
  'batch_id', 'sample_id', 'component_index', 'name', 'role', 'amount_value', 'amount_text',
  'unit', 'basis', 'note',
  'normalized_fraction', 'normalization_type', 'normalization_group', 'normalization_status', 'normalization_note',
];

// Derived-only columns (v0.11.0). Raw amount_value/amount_text/unit/basis are never rewritten;
// these fields are recomputed deterministically from the structured component rows.
export const COMPONENT_NORMALIZATION_COLUMNS = [
  'normalized_fraction', 'normalization_type', 'normalization_group', 'normalization_status', 'normalization_note',
];

function asText(v, max = 500) {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

// The model is asked for the short controlled role names, but scientific papers and models
// sometimes return synonyms (including Chinese names). Fold those into a small stable enum.
export function normalizeComponentRole(role) {
  const raw = asText(role, 80);
  if (!raw) return 'unknown';
  if (COMPONENT_ROLES.includes(raw.toLowerCase())) return raw.toLowerCase();
  if (/增粘|增黏|tackif/i.test(raw)) return 'tackifier';
  if (/增塑|plasticiz/i.test(raw)) return 'plasticizer';
  if (/交联|固化剂|crosslink|curing agent/i.test(raw)) return 'crosslinker';
  if (/引发|initiator/i.test(raw)) return 'initiator';
  if (/催化|catalyst/i.test(raw)) return 'catalyst';
  if (/表面活性|乳化|surfactant|emulsifier/i.test(raw)) return 'surfactant';
  if (/溶剂|稀释剂|solvent|diluent|去离子水|蒸馏水|超纯水|纯水|^水$|^water$/i.test(raw)) return 'solvent';
  if (/单体|monomer|comonomer/i.test(raw)) return 'monomer';
  if (/预聚|聚合物|低聚物|大分子单体|多元醇|成膜树脂|基体树脂|polymer|prepolymer|oligomer|macromonomer|polyol|binder/i.test(raw)) return 'polymer';
  if (/助剂|填料|增强|抗氧|阻聚|链转移|流平|消泡|润湿|增稠|additive|filler|reinforc|stabilizer|inhibitor|chain transfer|wax/i.test(raw)) return 'additive';
  if (/其他|其它|other/i.test(raw)) return 'other';
  return 'other';
}

// Presentation-only unit aliases. No numeric conversion happens here; amount remains in the
// unit printed in the paper (or the model's short canonical spelling of it).
export function normalizeComponentUnit(unit) {
  let s = asText(unit, 40).replace(/\s+/g, ' ');
  if (!s) return '';
  if (/^(?:wt\.?\s*%|wt\s*%|% ?w\/w|% ?m\/m|weight ?%|质量(?:分数)?\s*%|质量百分比)$/i.test(s)) return 'wt%';
  if (/^(?:mol\.?\s*%|mol\s*%|% ?mol|mole ?%|摩尔(?:分数)?\s*%|物质的量\s*%)$/i.test(s)) return 'mol%';
  if (/^(?:vol\.?\s*%|vol\s*%|% ?v\/v|volume ?%|体积(?:分数)?\s*%)$/i.test(s)) return 'vol%';
  if (/^phr$/i.test(s)) return 'phr';
  if (/^phm$/i.test(s)) return 'phm';
  if (/^(?:parts?|份)$/i.test(s)) return 'parts';
  if (/^(?:ratio|比例)$/i.test(s)) return 'ratio';
  if (/^(?:g|mg|kg|μg|µg|ug|ml|l|μl|µl|ul|mol|mmol|umol|μmol|µmol|eq|equiv)$/i.test(s)) {
    const low = s.toLowerCase().replace(/μ/g, 'µ');
    if (low === 'ug') return 'µg';
    if (low === 'ul') return 'µl';
    if (low === 'umol') return 'µmol';
    return low;
  }
  if (/^(?:wt|质量)$/i.test(s)) return 'wt';
  return s;
}

// Parse ONLY a single explicit numeric amount (optionally followed by a known unit token).
// Ranges ("2–3"), inequalities, ratios ("4:1") and qualitative expressions stay text-only.
export function parseAmountNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || value === undefined) return null;
  const s = String(value).normalize('NFKC').trim().replace(/,/g, '');
  if (!s || /[–—~～±±]|\.\.|\d\s*[-]\s*\d|\d\s*[:/]\s*\d/.test(s)) return null;
  if (/^[<>≤≥≈~]/.test(s)) return null;
  const m = s.match(/^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)(?:\s*([A-Za-zµμ%.]+))?$/);
  if (!m) return null;
  if (m[2]) {
    const unit = normalizeComponentUnit(m[2]);
    const allowed = new Set(['wt%', 'mol%', 'vol%', 'phr', 'phm', 'parts', 'ratio', 'g', 'mg', 'kg', 'μg', 'µg', 'ml', 'l', 'μl', 'µl', 'mol', 'mmol', 'µmol', 'eq', 'equiv', '%']);
    if (!allowed.has(unit)) return null;
  }
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

// Additive unit families. Only amounts in the same family AND with the same normalized basis
// participate in one normalization group. %, wt%, mol%, vol%, ratio, phr, phm and parts stay
// in separate families; mass/volume/mole units may be converted inside their own family.
const UNIT_FAMILY_INFO = new Map([
  ['wt%', { family: 'wt%', label: 'wt%', factor: 1, type: 'wt_percent_share' }],
  ['mol%', { family: 'mol%', label: 'mol%', factor: 1, type: 'mol_percent_share' }],
  ['vol%', { family: 'vol%', label: 'vol%', factor: 1, type: 'vol_percent_share' }],
  ['%', { family: '%', label: '%', factor: 1, type: 'percent_share' }],
  ['ratio', { family: 'ratio', label: 'ratio', factor: 1, type: 'ratio_share' }],
  ['phr', { family: 'phr', label: 'phr', factor: 1, type: 'phr_share' }],
  ['phm', { family: 'phm', label: 'phm', factor: 1, type: 'phm_share' }],
  ['parts', { family: 'parts', label: 'parts', factor: 1, type: 'parts_share' }],
  ['g', { family: 'mass', label: 'g', factor: 1, type: 'mass_fraction' }],
  ['mg', { family: 'mass', label: 'g', factor: 0.001, type: 'mass_fraction' }],
  ['kg', { family: 'mass', label: 'g', factor: 1000, type: 'mass_fraction' }],
  ['μg', { family: 'mass', label: 'g', factor: 1e-6, type: 'mass_fraction' }],
  ['µg', { family: 'mass', label: 'g', factor: 1e-6, type: 'mass_fraction' }],
  ['ml', { family: 'volume', label: 'ml', factor: 1, type: 'volume_fraction' }],
  ['l', { family: 'volume', label: 'ml', factor: 1000, type: 'volume_fraction' }],
  ['μl', { family: 'volume', label: 'ml', factor: 0.001, type: 'volume_fraction' }],
  ['µl', { family: 'volume', label: 'ml', factor: 0.001, type: 'volume_fraction' }],
  ['mol', { family: 'mole', label: 'mol', factor: 1, type: 'mole_fraction' }],
  ['mmol', { family: 'mole', label: 'mol', factor: 0.001, type: 'mole_fraction' }],
  ['μmol', { family: 'mole', label: 'mol', factor: 1e-6, type: 'mole_fraction' }],
  ['µmol', { family: 'mole', label: 'mol', factor: 1e-6, type: 'mole_fraction' }],
]);

function finiteAmountValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function formatAmountNumber(n) {
  if (!Number.isFinite(n)) return '';
  const rounded = Number.parseFloat(n.toPrecision(10));
  return String(rounded);
}

// Deterministic within-group normalization for structured formulation components.
//
// For each sample, rows sharing (additive unit family, normalized basis) form a candidate group.
// If every member has a single finite non-negative amount, at least two members exist and the
// converted total is positive, normalized_fraction = member amount / group total (0..1, sums to
// 1 within the group). Otherwise the whole group is left unnormalized. status=complete means the
// group covers every structured component row of the sample; partial means the group is a valid
// subset with other sample components outside it; not_normalizable means fraction is null.
// This never invents missing amounts, never crosses basis/unit families and never forces a
// complete recipe to 100% when the paper only quantified a subset.
export function applyFormulationNormalization(components, sampleId = '') {
  const list = Array.isArray(components) ? components : [];
  const sid = asText(sampleId, 120);
  const rows = list.map((c) => {
    const src = c && typeof c === 'object' ? c : {};
    const unit = normalizeComponentUnit(src.unit);
    return {
      base: { ...src },
      unit,
      info: UNIT_FAMILY_INFO.get(unit) || null,
      basisKey: normLabel(src.basis),
      amount: finiteAmountValue(src.amount_value),
    };
  });
  const groups = new Map();
  rows.forEach((r, i) => {
    if (!r.info) return;
    const key = `${r.info.family}\u0000${r.basisKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const result = rows.map((r) => ({
    ...r.base,
    normalized_fraction: null,
    normalization_type: '',
    normalization_group: '',
    normalization_status: 'not_normalizable',
    normalization_note: '',
  }));
  let groupSeq = 0;
  for (const indices of groups.values()) {
    groupSeq += 1;
    const groupId = sid ? `${sid}:G${groupSeq}` : `G${groupSeq}`;
    const info = rows[indices[0]].info;
    const missing = indices.filter((i) => rows[i].amount === null);
    const negative = indices.filter((i) => rows[i].amount !== null && rows[i].amount < 0);
    const converted = indices.map((i) => (rows[i].amount === null ? null : rows[i].amount * rows[i].info.factor));
    const convertedSum = converted.reduce((acc, v) => acc + (v === null ? 0 : v), 0);
    const units = new Set(indices.map((i) => rows[i].unit));
    const sameUnit = units.size === 1;
    const displayUnit = sameUnit ? rows[indices[0]].unit : info.label;
    const shownTotal = sameUnit ? indices.reduce((acc, i) => acc + (rows[i].amount ?? 0), 0) : convertedSum;
    let reason = '';
    if (missing.length > 0) reason = 'missing_amount';
    else if (negative.length > 0) reason = 'negative_amount';
    else if (!Number.isFinite(convertedSum)) reason = 'non_finite_total';
    else if (convertedSum <= 0) reason = 'zero_total';
    else if (indices.length < 2) reason = 'single_component';
    const normalized = !reason;
    const coversAll = indices.length === list.length;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      const out = result[i];
      out.normalization_group = groupId;
      if (normalized) {
        out.normalized_fraction = converted[k] / convertedSum;
        out.normalization_type = info.type;
        out.normalization_status = coversAll ? 'complete' : 'partial';
        const totalText = formatAmountNumber(shownTotal);
        out.normalization_note = coversAll
          ? `同组数值合计=${totalText} ${displayUnit}（组内归一，覆盖样品全部 ${list.length} 个结构化组分）`
          : `同组数值合计=${totalText} ${displayUnit}（仅组内归一，样品另有 ${list.length - indices.length} 个组分未纳入本组）`;
      } else if (reason === 'missing_amount') {
        out.normalization_note = rows[i].amount === null
          ? '未填写：amount_value 为空或非数值（同组不进行归一化）'
          : `同组存在未定量组分，不进行归一化（${indices.length - missing.length}/${indices.length} 个有数值）`;
      } else if (reason === 'negative_amount') {
        out.normalization_note = '同组含负值，不进行归一化';
      } else if (reason === 'non_finite_total') {
        out.normalization_note = '同组换算后合计不是有限数值，不进行归一化';
      } else if (reason === 'zero_total') {
        out.normalization_note = '同组数值合计为 0，无法归一化';
      } else if (reason === 'single_component') {
        out.normalization_note = '同组仅 1 个数值组分，不足以归一化';
      }
    }
  }
  // Rows with an unrecognized/empty/additive-incompatible unit never enter a group.
  rows.forEach((r, i) => {
    if (r.info) return;
    const note = r.unit
      ? `未归一：单位 ${r.unit} 不属于可归一化的组成用量单位`
      : '未归一：用量单位为空，无法确认可加性';
    result[i].normalization_group = '';
    result[i].normalization_note = r.amount === null && !r.unit ? '未填写：amount_value 为空或非数值，且用量单位为空' : note;
  });
  return result;
}

// Accept one raw LLM component object; emit the stable public structure.
export function normalizeComponent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = asText(raw.name ?? raw.component ?? raw.ingredient, 120);
  if (!name) return null;
  const rawAmount = raw.amount ?? raw.value ?? raw.amount_value ?? raw.amount_text ?? '';
  const amountText = asText(raw.amount_text ?? raw.amount ?? raw.value, 80);
  const amountValue = parseAmountNumber(raw.amount_value ?? rawAmount);
  return {
    name,
    role: normalizeComponentRole(raw.role ?? raw.type),
    amount_value: amountValue,
    amount_text: amountText || (amountValue !== null ? String(amountValue) : ''),
    unit: normalizeComponentUnit(raw.unit),
    basis: asText(raw.basis ?? raw.reference ?? raw.denominator, 160),
    note: asText(raw.note ?? raw.notes, 300),
  };
}

export function normalizeComponents(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const c = normalizeComponent(item);
    if (!c) continue;
    const key = [normLabel(c.name), c.role, normLabel(c.amount_text), c.unit.toLowerCase(), normLabel(c.basis)].join('|');
    const prev = out.find((c) => [normLabel(c.name), c.role, normLabel(c.amount_text), c.unit.toLowerCase(), normLabel(c.basis)].join('|') === key);
    if (prev) {
      if (!prev.basis && c.basis) prev.basis = c.basis;
      if (!prev.note && c.note) prev.note = c.note;
      continue;
    }
    seen.add(key);
    out.push(c);
  }
  return out;
}

// Same sample can be seen in several text chunks / tables. Union its component rows, filling
// missing notes/basis rather than replacing a complete list with a partial later chunk.
export function mergeComponents(existing, incoming) {
  const out = [];
  const byKey = new Map();
  for (const c of [...(existing || []), ...(incoming || [])]) {
    if (!c || !c.name) continue;
    const key = [normLabel(c.name), c.role, normLabel(c.amount_text), String(c.unit || '').toLowerCase(), normLabel(c.basis)].join('|');
    const prev = byKey.get(key);
    if (!prev) {
      const copy = { ...c };
      byKey.set(key, copy);
      out.push(copy);
    } else {
      if (!prev.basis && c.basis) prev.basis = c.basis;
      if (!prev.note && c.note) prev.note = c.note;
    }
  }
  return out;
}

// Label variant candidates for sample <-> observation alignment. The full normalized label is
// always first. The remaining keys are conservative aliases: a prefix before a descriptor
// separator ("A1 – 0 phm CNC", "XL-353 ; 0.1% crosslinker", "PSA-1 (control)") and explicit
// code-like tokens ("1 wt% A1 ; IBOA 20%"). It deliberately does NOT use substring containment,
// which would confuse PSA-1 with PSA-10.
export function labelAliasCandidates(label) {
  const raw = String(label ?? '').normalize('NFKC').trim();
  if (!raw) return [];
  const keys = [];
  const seen = new Set();
  const add = (s) => {
    const k = normLabel(s);
    if (k && !seen.has(k)) { seen.add(k); keys.push(k); }
  };
  add(raw);
  const trimTail = raw.replace(/\s*[\(（\[【][^\)）\]】]*[\)）\]】]\s*$/, '').trim();
  if (trimTail) add(trimTail);
  // Descriptor separators: semicolon/colon/pipe/brackets, en/em dash, or a spaced hyphen.
  const sep = raw.search(/[;；:：|（(\[【]|[–—]|\s[-‐‑]\s/);
  if (sep > 0) add(raw.slice(0, sep).trim());
  const comma = raw.search(/[,，]\s*/);
  if (comma > 0) add(raw.slice(0, comma).trim());
  // Code-like tokens inside a descriptive label (e.g. "1 wt% A1 ; IBOA 20%").
  const tokenRe = /[A-Za-z\u4e00-\u9fff]{1,10}[-_]?\d+(?:[A-Za-z0-9]*)(?:[-_][A-Za-z0-9]+)*/g;
  let m;
  while ((m = tokenRe.exec(raw))) add(m[0]);
  return keys;
}

// Deterministic label resolution: canonical exact match, then unique alias hit. Returns
// { sample, method: 'exact' | 'alias' } or null. Callers may then try semantic reconciliation.
export function resolveSampleLabel(label, samples) {
  const list = Array.isArray(samples) ? samples : [];
  if (!list.length) return null;
  const full = normLabel(label);
  if (!full) return null;
  const exact = list.find((s) => normLabel(s.sample_label) === full);
  if (exact) return { sample: exact, method: 'exact' };
  const aliasKeys = labelAliasCandidates(label).slice(1);
  const matches = new Set();
  for (const key of aliasKeys) {
    for (const s of list) if (normLabel(s.sample_label) === key) matches.add(s);
  }
  if (matches.size === 1) return { sample: [...matches][0], method: 'alias' };
  return null;
}
