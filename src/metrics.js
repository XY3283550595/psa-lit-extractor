// User-selectable extraction scope. The front-end card and the extraction pipeline share this
// catalog, so a saved UI selection is enforced both in prompts and while normalizing outputs.
import { PROPERTIES, propertyFamily } from './ontology.js';

export const ALL_METRICS = PROPERTIES.map((p) => p.name);

const GROUP_META = [
  { key: 'tack', label: '初粘力', en: 'Tack', color: '#2563eb', bg: '#eff6ff' },
  { key: 'peel', label: '粘接力', en: 'Peel', color: '#7c3aed', bg: '#f5f3ff' },
  { key: 'cohesion', label: '内聚力', en: 'Cohesion', color: '#0f766e', bg: '#f0fdfa' },
];

const ITEM_META = {
  probe_tack: { label: '探针初粘 · 峰值应力', hint: 'probe tack stress（应力/压强）', unit: 'Pa' },
  probe_tack_N: { label: '探针初粘 · 峰值力', hint: 'probe tack force（力值）', unit: 'N' },
  loop_tack: { label: '环形初粘', hint: 'loop tack', unit: 'N/25mm' },
  rolling_ball_tack: { label: '滚球初粘 · 滚动距离', hint: 'rolling ball tack distance（越小初粘越好）', unit: 'mm' },
  rolling_ball_number: { label: '滚球初粘 · 最大球号', hint: 'rolling ball tack maximum ball number（有序等级）', unit: '号' },
  peel_180: { label: '180° 剥离强度', hint: '180° peel strength', unit: 'N/mm' },
  peel_90: { label: '90° 剥离强度', hint: '90° peel strength', unit: 'N/mm' },
  holding_time: { label: '持粘失效时间', hint: 'static shear failure time', unit: 'min' },
  holding_displacement: { label: '规定时间内的位移', hint: 'shear displacement at a specified time', unit: 'mm' },
};

// propertyFamily() uses ontology family names ('shear_time' / 'shear_displacement') for the
// cohesion metrics, whereas the UI groups them under the single key 'cohesion'.
const GROUP_FAMILIES = {
  tack: ['tack'],
  peel: ['peel'],
  cohesion: ['shear_time', 'shear_displacement'],
};

export const METRIC_GROUPS = GROUP_META
  .map((g) => ({
    ...g,
    items: PROPERTIES.filter((p) => (GROUP_FAMILIES[g.key] || [g.key]).includes(propertyFamily(p.name))).map((p) => ({
      name: p.name,
      group: g.key,
      label: ITEM_META[p.name]?.label || p.name,
      hint: ITEM_META[p.name]?.hint || p.desc || '',
      unit: ITEM_META[p.name]?.unit || p.unit,
    })),
  }))
  .filter((g) => g.items.length);

// Fallback bucket for future focused metrics added to ontology.js without UI metadata.
const grouped = new Set(METRIC_GROUPS.flatMap((g) => g.items.map((it) => it.name)));
const ungrouped = PROPERTIES.filter((p) => !grouped.has(p.name));
if (ungrouped.length) {
  METRIC_GROUPS.push({
    key: 'other', label: '其他', en: 'Other', color: '#475569', bg: '#f8fafc',
    items: ungrouped.map((p) => ({ name: p.name, group: 'other', label: p.name, hint: p.desc || '', unit: p.unit })),
  });
}

const ALL_SET = new Set(ALL_METRICS);

function asList(value) {
  if (Array.isArray(value)) return value;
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

// Runtime read path: missing / malformed / empty selections fall back to all metrics so an
// accidental empty config never silently turns extraction into an expensive no-op.
export function normalizeEnabledMetrics(value) {
  const list = asList(value);
  if (!list) return [...ALL_METRICS];
  const chosen = new Set(list.map((x) => String(x).trim()).filter((x) => ALL_SET.has(x)));
  if (!chosen.size) return [...ALL_METRICS];
  return ALL_METRICS.filter((name) => chosen.has(name));
}

// Save path: strict validation. The API reports these messages to the UI instead of guessing.
export function validateEnabledMetrics(value) {
  const list = asList(value);
  if (!list) throw new Error('enabledMetrics 必须是字符串数组');
  const names = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  const unknown = names.filter((x) => !ALL_SET.has(x));
  if (unknown.length) throw new Error(`未知指标：${unknown.join(', ')}`);
  const chosen = new Set(names);
  const canonical = ALL_METRICS.filter((name) => chosen.has(name));
  if (!canonical.length) throw new Error('至少保留一个启用的性能指标');
  return canonical;
}

export function isAllMetrics(enabled) {
  const list = normalizeEnabledMetrics(enabled);
  return list.length === ALL_METRICS.length;
}

export function metricEnabled(property, enabled) {
  if (!enabled) return ALL_SET.has(property);
  const set = enabled instanceof Set ? enabled : new Set(normalizeEnabledMetrics(enabled));
  return set.has(property);
}

export function metricsPayload(value) {
  const enabled = normalizeEnabledMetrics(value);
  return {
    catalog: METRIC_GROUPS,
    all: [...ALL_METRICS],
    defaults: [...ALL_METRICS],
    enabled,
  };
}
