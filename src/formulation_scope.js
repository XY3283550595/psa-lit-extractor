// User-selectable formulation-condition scope. Three aspects map 1:1 to the structured
// sample fields and their exported tables. Unlike performance metrics (at least one is
// required), all three may be switched off to run a performance-only extraction.

const GROUP_META = [
  {
    key: 'formulation', label: '配方条件', en: 'Formulation & process',
    color: '#b45309', bg: '#fffbeb',
  },
];

const ITEM_META = [
  {
    name: 'components', label: '配方组分',
    hint: '原料名称、角色、用量与配比',
  },
  {
    name: 'process_steps', label: '工艺步骤',
    hint: '聚合、涂布、干燥、固化等条件',
  },
  {
    name: 'formulation_context', label: '配方性质',
    hint: '固含量、黏度、pH、Tg 等',
  },
];

export const ALL_FORMULATION_ASPECTS = ITEM_META.map((it) => it.name);
const ALL_SET = new Set(ALL_FORMULATION_ASPECTS);

export const FORMULATION_GROUPS = GROUP_META.map((g) => ({
  ...g,
  items: ITEM_META.map((it) => ({ ...it, group: g.key })),
}));

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value instanceof Set) return [...value];
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* also accept comma-separated manual input */ }
    return s.split(/[\s,，;；]+/).filter(Boolean);
  }
  if (value && typeof value.toJSON === 'function') return asList(value.toJSON());
  return null;
}

// Runtime read path: missing / malformed input keeps the safe default (extract everything).
// An explicit empty list is meaningful here: it disables all structured formulation output.
export function normalizeEnabledFormulationAspects(value) {
  if (value === undefined || value === null) return [...ALL_FORMULATION_ASPECTS];
  const list = asList(value);
  if (!list) return [...ALL_FORMULATION_ASPECTS];
  if (list.length === 0) return [];
  const normalized = list.map((x) => String(x).trim());
  if (normalized.every((x) => !x)) return [...ALL_FORMULATION_ASPECTS];
  const chosen = new Set(normalized.filter((x) => ALL_SET.has(x)));
  if (!chosen.size) return [...ALL_FORMULATION_ASPECTS];
  return ALL_FORMULATION_ASPECTS.filter((name) => chosen.has(name));
}

// Save path: strict validation. An empty array is accepted; typos and non-list values are not.
export function validateEnabledFormulationAspects(value) {
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) {
    throw new Error('enabledFormulationAspects 必须是字符串数组');
  }
  const names = [...new Set(value.map((x) => x.trim()).filter(Boolean))];
  if (value.length > 0 && !names.length) throw new Error('enabledFormulationAspects 必须是字符串数组');
  const unknown = names.filter((x) => !ALL_SET.has(x));
  if (unknown.length) throw new Error(`未知配方条件：${unknown.join(', ')}`);
  const chosen = new Set(names);
  return ALL_FORMULATION_ASPECTS.filter((name) => chosen.has(name));
}

export function isAllFormulationAspects(enabled) {
  if (enabled === undefined || enabled === null) return true;
  return normalizeEnabledFormulationAspects(enabled).length === ALL_FORMULATION_ASPECTS.length;
}

export function formulationAspectEnabled(aspect, enabled) {
  if (enabled === undefined || enabled === null) return ALL_SET.has(aspect);
  const set = enabled instanceof Set
    ? enabled
    : new Set(normalizeEnabledFormulationAspects(enabled));
  return set.has(aspect);
}

export function formulationAspectsPayload(value) {
  return {
    catalog: FORMULATION_GROUPS,
    all: [...ALL_FORMULATION_ASPECTS],
    defaults: [...ALL_FORMULATION_ASPECTS],
    enabled: normalizeEnabledFormulationAspects(value),
  };
}

// Clear disabled structured fields in place so references already held by label linking
// and observations keep pointing at the same sample object.
export function applyFormulationScope(sample, enabled) {
  if (!sample || typeof sample !== 'object') return sample;
  if (!formulationAspectEnabled('components', enabled)) {
    sample.components = [];
    if ('formulation' in sample) sample.formulation = '';
    if ('formulation_raw' in sample) sample.formulation_raw = '';
    if ('component_count' in sample) sample.component_count = 0;
    if ('components_json' in sample) sample.components_json = '[]';
  }
  if (!formulationAspectEnabled('process_steps', enabled)) {
    sample.process_steps = [];
    if ('process' in sample) sample.process = '';
    if ('process_raw' in sample) sample.process_raw = '';
    if ('process_step_count' in sample) sample.process_step_count = 0;
  }
  if (!formulationAspectEnabled('formulation_context', enabled)) {
    sample.formulation_context = [];
    if ('formulation_context_count' in sample) sample.formulation_context_count = 0;
  }
  return sample;
}
