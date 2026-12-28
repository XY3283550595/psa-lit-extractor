// Property ontology, unit normalization/conversion and gold-standard matching rules.

export const DIMENSIONS = {
  forcePerWidth: {
    canonical: 'N/m',
    units: {
      'n/m': 1, 'n.m-1': 1, 'n/25mm': 40, 'n/25.4mm': 39.3701, 'n/24mm': 41.6667,
      'n/10mm': 100, 'n/mm': 1000, 'n/cm': 100, 'n.mm-1': 1000,
      'mn/m': 0.001, 'mn.m-1': 0.001, 'mn/25mm': 0.04,
      'gf/25mm': 0.392266, 'gf/25 mm': 0.392266, 'gf/mm': 9.80665, 'gf/cm': 0.980665,
      'gf/m': 0.00980665, 'kgf/cm': 98.0665, 'kgf/m': 9.80665, 'fgf/25mm': 0.392266,
      'lbf/in': 175.1268, 'ozf/in': 10.9452,
      'g/25mm': 0.392266,
    },
  },
  force: {
    canonical: 'N',
    units: {
      'n': 1, 'mn': 0.001, 'cn': 0.01, 'kn': 1000, 'gf': 0.00980665, 'kgf': 9.80665,
      'lbf': 4.44822, 'gn': 1,
    },
  },
  pressure: {
    canonical: 'Pa',
    units: {
      'pa': 1, 'kpa': 1000, 'mpa': 1e6, 'gpa': 1e9, 'n/m2': 1, 'n.m-2': 1,
      'n/mm2': 1e6, 'n.mm-2': 1e6, 'kn/m2': 1000, 'psi': 6894.757, 'bar': 1e5,
      'kgf/cm2': 98066.5, 'gf/cm2': 98.0665,
    },
  },
  temperature: {
    canonical: '°C',
    units: {
      '°c': { factor: 1, offset: 0 }, 'ºc': { factor: 1, offset: 0 }, 'c': { factor: 1, offset: 0 }, '℃': { factor: 1, offset: 0 },
      'degc': { factor: 1, offset: 0 }, 'degreec': { factor: 1, offset: 0 },
      '°f': { factor: 5 / 9, offset: -32 }, 'ºf': { factor: 5 / 9, offset: -32 }, 'f': { factor: 5 / 9, offset: -32 },
      'k': { factor: 1, offset: -273.15 }, '°k': { factor: 1, offset: -273.15 },
    },
  },
  angle: {
    canonical: '°',
    units: { '°': 1, 'deg': 1, 'degree': 1, 'degrees': 1, '度': 1, 'º': 1, '°': 1, 'rad': 57.29578 },
  },
  massPerMol: {
    canonical: 'g/mol',
    units: {
      'g/mol': 1, 'g.mol-1': 1, 'gmol-1': 1, 'g mol-1': 1, 'kg/mol': 1000, 'kg.mol-1': 1000, 'kgmol-1': 1000, 'g mole-1': 1,
      'da': 1, 'dalton': 1, 'kda': 1000, 'g/mole': 1, 'g·mol⁻¹': 1,
    },
  },
  time: {
    canonical: 'h',
    units: {
      'h': 1, 'hr': 1, 'hrs': 1, 'hour': 1, 'hours': 1, '小时': 1,
      'min': 1 / 60, 'mins': 1 / 60, 'minute': 1 / 60, 'minutes': 1 / 60, '分钟': 1 / 60,
      's': 1 / 3600, 'sec': 1 / 3600, 'second': 1 / 3600, 'seconds': 1 / 3600, '秒': 1 / 3600,
      'd': 24, 'day': 24, 'days': 24, '天': 24, 'ms': 1 / 3600000,
    },
  },
  timeMin: {
    canonical: 'min',
    units: {
      'min': 1, 'mins': 1, 'minute': 1, 'minutes': 1, '分钟': 1,
      'h': 60, 'hr': 60, 'hour': 60, 'hours': 60, '小时': 60,
      's': 1 / 60, 'sec': 1 / 60, 'second': 1 / 60, 'seconds': 1 / 60, '秒': 1 / 60,
      'd': 1440, 'day': 1440, 'days': 1440,
    },
  },
  // Cohesion displacement: canonical mm (separate from the nm-based `length` dimension
  // used for particle size so displacement values are not converted to nanometres).
  displacement: {
    canonical: 'mm',
    units: {
      'mm': 1, 'µm': 0.001, 'μm': 0.001, 'um': 0.001, 'micron': 0.001, 'microns': 0.001,
      'cm': 10, 'm': 1000, 'nm': 1e-6, 'in': 25.4, 'inch': 25.4, 'inches': 25.4, '"': 25.4,
      'mil': 0.0254,
    },
  },
  viscosity: {
    canonical: 'Pa·s',
    units: {
      'pa.s': 1, 'pa·s': 1, 'pas': 1, 'pa s': 1, 'mpa.s': 0.001, 'mpa·s': 0.001, 'mpas': 0.001,
      'cp': 0.001, 'mpa*s': 0.001, 'p': 0.1, 'poise': 0.1, 'cps': 0.001, 'mpa·s': 0.001,
    },
  },
  percent: {
    canonical: '%',
    units: { '%': 1, 'wt%': 1, 'wt.%': 1, '%wt': 1, 'wt %': 1, 'w%': 1, 'wt％': 1, '％': 1, 'percent': 1 },
  },
  length: {
    canonical: 'nm',
    units: {
      'nm': 1, 'µm': 1000, 'μm': 1000, 'um': 1000, 'mm': 1e6, 'cm': 1e7, 'm': 1e9,
      'å': 0.1, 'a': 0.1, 'angstrom': 0.1, 'pm': 0.001,
    },
  },
  energyPerArea: {
    canonical: 'mJ/m²',
    units: {
      'mj/m2': 1, 'mj/m²': 1, 'mj.m-2': 1, 'mj m-2': 1, 'mj/m^2': 1,
      'j/m2': 1000, 'j/m²': 1000, 'j.m-2': 1000, 'mj/cm2': 10, 'mj/mm2': 10000,
      'erg/cm2': 0.001, 'mj/cm²': 10,
    },
  },
  massPerArea: {
    canonical: 'g/m²',
    units: {
      'g/m2': 1, 'g/m²': 1, 'g.m-2': 1, 'gm-2': 1, 'gsm': 1,
      'mg/cm2': 10, 'mg/cm²': 10, 'mg/m2': 0.001, 'kg/m2': 1000,
    },
  },
  dimensionless: {
    canonical: 'dimensionless',
    units: { '': 1, '-': 1, 'dimensionless': 1, 'a.u.': 1, 'au': 1, '1': 1, 'ratio': 1, '%': 0.01 },
  },
  none: { canonical: '', units: {} },
};

export function normalizeUnitString(unit) {
  let u = String(unit ?? '').trim().toLowerCase();
  if (!u) return '';
  u = u.replace(/\u00b5/g, 'u').replace(/\u03bc/g, 'u');
  u = u.replace(/\u00b2/g, '2').replace(/\u00b3/g, '3').replace(/\u207b/g, '-').replace(/\u00b9/g, '1');
  u = u.replace(/[·•∙]/g, '.').replace(/\s+/g, ' ').trim();
  // remove spaces around operators/units only where it helps canonical lookup
  u = u.replace(/\s*\/\s*/g, '/').replace(/\s*-\s*/g, '-').replace(/\s*\.\s*/g, '.');
  u = u.replace(/\^\s*([+-]?\d+)/g, '$1').replace(/\s+(?=[a-z0-9])/g, ' ').trim();
  u = u.replace(/^the /, '');
  return u;
}

// Try to convert value from one unit string to a target unit string using a given dimension.
// Returns { value, unit } or null when conversion is unknown.
export function convertUnit(value, fromUnit, toUnit, dimName) {
  const dim = DIMENSIONS[dimName];
  if (!dim) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  let su = String(fromUnit ?? '');
  let scale = 1;
  const sm = su.match(/(?:×|x|\*)\s*10\s*(?:\^|\*\*)?\s*([+-]?\d+)/i) || su.match(/10\s*\^\s*([+-]?\d+)/);
  if (sm) { scale = Math.pow(10, Number(sm[1])); su = su.replace(sm[0], ' '); }
  const from = normalizeUnitString(su);
  const to = normalizeUnitString(toUnit);
  const fromDef = dim.units[from] ?? dim.units[from.replace(/\s/g, '')];
  const toDef = dim.units[to] ?? dim.units[to.replace(/\s/g, '')];
  if (fromDef === undefined || toDef === undefined) return null;
  const toBase = (v, def) => (typeof def === 'number' ? v * def : (v + def.offset) * def.factor);
  const fromBase = (v, def) => (typeof def === 'number' ? v / def : v / def.factor - def.offset);
  const base = toBase(n, fromDef) * scale;
  const out = fromBase(base, toDef);
  return { value: out, unit: toUnit };
}

// Find dimension for a unit string (best effort).
export function inferDimension(unit) {
  const u = normalizeUnitString(unit);
  if (!u) return null;
  for (const [name, dim] of Object.entries(DIMENSIONS)) {
    if (dim.units[u] !== undefined) return name;
  }
  return null;
}

// Each property: canonical unit, dimension, human description (Chinese), optional flexible units.
export const ALL_PROPERTIES = [
  // ---- peel ----
  // Active extraction scope (focus: true) — 2026-12-24 reconfiguration:
  //   初粘力: probe_tack / probe_tack_N, loop_tack (N/25mm),
  //           rolling_ball_tack (rolling distance, mm; smaller = higher tack),
  //           rolling_ball_number (maximum ball grade; dimensionless ordinal label)
  //   粘接力: peel_180 / peel_90 (N/mm)
  //   内聚力: holding_time (min), holding_displacement (mm)
  // Legacy definitions below are kept in PROPERTY_MAP for normalizing old batches and
  // backtesting old gold-standard rows, but are not offered to the extraction model.
  { name: 'peel_90', unit: 'N/mm', dim: 'forcePerWidth', focus: true, desc: '90°剥离强度（统一 N/mm）' },
  { name: 'peel_180', unit: 'N/mm', dim: 'forcePerWidth', focus: true, desc: '180°剥离强度（统一 N/mm）' },
  { name: 'peel_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '剥离强度（剥离角度未明确）' },
  { name: 'peel_90_steady_state', unit: 'N/m', dim: 'forcePerWidth', desc: '90°稳态剥离强度' },
  { name: 'peel_SS_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '不锈钢(SS)基材剥离强度（角度未明确）' },
  { name: 'peel_PE_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: 'PE基材剥离强度（角度未明确）' },
  { name: 'peel_GL_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '玻璃基材剥离强度（角度未明确）' },
  { name: 'peel_PET_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: 'PET基材剥离强度（角度未明确）' },
  { name: 'peel_PP_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: 'PP基材剥离强度（角度未明确）' },
  { name: 'peel_PVC_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: 'PVC基材剥离强度（角度未明确）' },
  { name: 'peel_dry_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '干态/干燥后剥离强度（角度未明确）' },
  { name: 'peel_wet_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '湿态/水浸后剥离强度（角度未明确）' },
  { name: 'peel_T', unit: 'N/m', dim: 'forcePerWidth', desc: '特定温度下剥离强度' },
  { name: 'peel_adhesion', unit: 'N/m', dim: 'forcePerWidth', desc: '剥离粘合力（通用，角度未明确）' },
  { name: 'peel_N', unit: 'N', dim: 'force', desc: '剥离力（N；原文以力而非 N/m 宽度归一报告时）' },
  // ---- tack ----
  { name: 'loop_tack', unit: 'N/25mm', dim: 'forcePerWidth', focus: true, desc: '环形初粘力（统一 N/25mm；原文仅给力时，有原文宽度依据按 F×25/w 换算，未给宽度按 25 mm 宽标准环形试样换算）' },
  { name: 'tack_N', unit: 'N', dim: 'force', desc: '初粘力（力值，N）' },
  { name: 'tack_N_m', unit: 'N/m', dim: 'forcePerWidth', desc: '初粘力（按宽度，N/m）' },
  { name: 'probe_tack', unit: 'Pa', dim: 'pressure', focus: true, desc: '探针初粘峰值应力（Pa；原文常以 kPa 报告，kPa ×1000 → Pa）' },
  { name: 'probe_tack_N', unit: 'N', dim: 'force', focus: true, desc: '探针初粘峰值力（N，原文以力报告时）' },
  { name: 'tack_ball', unit: 'dimensionless', dim: 'dimensionless', desc: '滚球初粘（球号）' },
  { name: 'rolling_ball_tack', unit: 'mm', dim: 'displacement', focus: true, desc: '滚球初粘滚动距离（统一 mm；球在胶面停止前滚过的距离，数值越小初粘越好；不是球号、钢球直径或持粘位移）' },
  { name: 'rolling_ball_number', unit: 'dimensionless', dim: 'dimensionless', focus: true, desc: '滚球初粘最大球号（有序等级；value_standard 为球号数值、unit_standard 为 dimensionless；不是钢球直径）' },
  { name: 'loop_tack_stress', unit: 'Pa', dim: 'pressure', desc: '环形初粘应力（Pa；原文常以 kPa 或 N/m² 报告）' },
  // ---- shear / holding ----
  { name: 'shear_h', unit: 'h', dim: 'time', desc: '持粘/剪切失效时间（h）' },
  { name: 'static_shear_h', unit: 'h', dim: 'time', desc: '静态剪切持粘时间（h）' },
  { name: 'shear_70C_h', unit: 'h', dim: 'time', desc: '70°C 持粘时间（h）' },
  { name: 'shear_23C_h', unit: 'h', dim: 'time', desc: '23°C 持粘时间（h）' },
  { name: 'shear_20C_h', unit: 'h', dim: 'time', desc: '20°C 持粘时间（h）' },
  { name: 'holding_time', unit: 'min', dim: 'timeMin', focus: true, desc: '内聚失效时间/持粘失效时间（统一 min；h ×60、s ÷60、d ×1440；温度、载荷、界限符写入 condition）' },
  { name: 'holding_displacement', unit: 'mm', dim: 'displacement', focus: true, desc: '内聚力：规定时间内的持粘/静态剪切位移（统一 mm；µm ÷1000、cm ×10；规定时间与载荷写入 condition）' },
  { name: 'saft_C', unit: '°C', dim: 'temperature', desc: '剪切粘接失效温度 SAFT（°C）' },
  { name: 'saft_SS_C', unit: '°C', dim: 'temperature', desc: '不锈钢(SS) SAFT（°C）' },
  { name: 'shear_strength', unit: 'Pa', dim: 'pressure', desc: '剪切强度（Pa 或 N/m²）' },
  { name: 'shear_strength_N', unit: 'N', dim: 'force', desc: '剪切强度（N；原文以力报告时）' },
  { name: 'lapshear_Pa', unit: 'Pa', dim: 'pressure', desc: '搭接剪切强度（Pa）' },
  // ---- thermal / rheology ----
  { name: 'tg_C', unit: '°C', dim: 'temperature', desc: '玻璃化转变温度 Tg（°C）' },
  { name: 'td_C', unit: '°C', dim: 'temperature', desc: '热分解温度 Td（°C）' },
  { name: 'td_T5_C', unit: '°C', dim: 'temperature', desc: '5% 失重温度 T5（°C）' },
  { name: 'td_T30_C', unit: '°C', dim: 'temperature', desc: '30% 失重温度 T30（°C）' },
  { name: 'td_T50_C', unit: '°C', dim: 'temperature', desc: '50% 失重温度 T50（°C）' },
  { name: 'td_Tmax_C', unit: '°C', dim: 'temperature', desc: '最大分解速率温度 Tmax（°C）' },
  { name: 'tand', unit: 'dimensionless', dim: 'dimensionless', desc: '损耗因子 tanδ' },
  { name: 'gprime_Gp_Pa', unit: 'Pa', dim: 'pressure', desc: "储能模量 G'（Pa）" },
  { name: 'gprime_Gpp_Pa', unit: 'Pa', dim: 'pressure', desc: "损耗模量 G''（Pa）" },
  { name: 'gprime_Gp_23C_Pa', unit: 'Pa', dim: 'pressure', desc: "23°C 储能模量 G'（Pa）" },
  { name: 'omega_crossover', unit: 'rad/s', dim: 'none', desc: 'G′/G″ 交叉频率（rad/s）' },
  // ---- surface / molecular / other ----
  { name: 'contact_deg', unit: '°', dim: 'angle', desc: '水接触角（°）' },
  { name: 'contact_SS_deg', unit: '°', dim: 'angle', desc: '不锈钢/钢基材接触角（°）' },
  { name: 'contact_mJm2', unit: 'mJ/m²', dim: 'energyPerArea', desc: '表面能（mJ/m²）' },
  { name: 'size_nm', unit: 'nm', dim: 'length', desc: '粒径（nm）' },
  { name: 'mw_Mn_gmol', unit: 'g/mol', dim: 'massPerMol', desc: '数均分子量 Mn（g/mol）' },
  { name: 'mw_Mw_gmol', unit: 'g/mol', dim: 'massPerMol', desc: '重均分子量 Mw（g/mol）' },
  { name: 'mw_PDI', unit: 'dimensionless', dim: 'dimensionless', desc: '分子量分布 PDI' },
  { name: 'gel_%', unit: '%', dim: 'percent', desc: '凝胶含量 gel content（%，交联不溶物比例；不是 coagulum）' },
  { name: 'solid_%', unit: '%', dim: 'percent', desc: '固含量（%）' },
  { name: 'viscosity', unit: 'Pa·s', dim: 'viscosity', desc: '粘度（Pa·s）' },
  { name: 'water_%', unit: '%', dim: 'percent', desc: '含水量（%）' },
  { name: 'shrink_%', unit: '%', dim: 'percent', desc: '收缩率（%）' },
  { name: 'transmit_%', unit: '%', dim: 'percent', desc: '透光率（%）' },
  { name: 'haze_%', unit: '%', dim: 'percent', desc: '雾度（%）' },
  { name: 'coatweight_gm2', unit: 'g/m²', dim: 'massPerArea', desc: '涂布量（g/m²）' },
  { name: 'tensile_strength_MPa', unit: 'MPa', dim: 'pressure', desc: '拉伸强度（MPa）' },
  { name: 'elongation_%', unit: '%', dim: 'percent', desc: '断裂伸长率（%）' },
  { name: 'debonding_energy', unit: 'mJ/m²', dim: 'energyPerArea', desc: '脱粘/剥离能（mJ/m²）' },
  { name: 'relax_s', unit: 's', dim: 'time', desc: '应力松弛时间（s）' },
  // ---- extended set (to cover gold-standard vocabulary) ----
  { name: 'Mc', unit: 'g/mol', dim: 'massPerMol', desc: '临界分子量 Mc（g/mol）' },
  { name: 'entanglement_Me', unit: 'g/mol', dim: 'massPerMol', desc: '缠结分子量 Me（g/mol）' },
  { name: 'Mw_soluble_fraction', unit: 'g/mol', dim: 'massPerMol', desc: '可溶部分重均分子量（g/mol）' },
  { name: 'Tm_C', unit: '°C', dim: 'temperature', desc: '熔融温度 Tm（°C）' },
  { name: 'TGA_residue_%', unit: '%', dim: 'percent', desc: 'TGA 残余质量（%）' },
  { name: 'TGA_stage1_T_C', unit: '°C', dim: 'temperature', desc: 'TGA 第一失重阶段温度（°C）' },
  { name: 'TGA_stage1_loss_%', unit: '%', dim: 'percent', desc: 'TGA 第一失重阶段失重率（%）' },
  { name: 'TGA_stage2_T_C', unit: '°C', dim: 'temperature', desc: 'TGA 第二失重阶段温度（°C）' },
  { name: 'TGA_stage2_loss_%', unit: '%', dim: 'percent', desc: 'TGA 第二失重阶段失重率（%）' },
  { name: 'temp_resistance_C', unit: '°C', dim: 'temperature', desc: '耐热温度（temperature resistance，非流变/SAFT 时用；°C）' },
  { name: 'hard_segment_%', unit: '%', dim: 'percent', desc: '硬段含量（wt%）' },
  { name: 'PPG2000_%', unit: '%', dim: 'percent', desc: 'PPG2000 含量（wt%）' },
  { name: 'PPG450_%', unit: '%', dim: 'percent', desc: 'PPG450 含量（wt%）' },
  { name: 'bonded_urethane_%', unit: '%', dim: 'percent', desc: '键合型氨酯贡献（%，TGA 分解归属）' },
  { name: 'free_urethane_%', unit: '%', dim: 'percent', desc: '自由型氨酯贡献（%）' },
  { name: 'coagulum_%', unit: '%', dim: 'percent', desc: '凝聚物/凝胶块含量 coagulum（%，乳胶凝聚产生的凝胶块；不是 gel content）' },
  { name: 'rheology_G_crossover', unit: 'Pa', dim: 'pressure', desc: 'G′/G″ 交叉点模量（Pa）' },
  { name: 'rheology_T_crossover', unit: '°C', dim: 'temperature', desc: 'G′/G″ 交叉点温度（°C）' },
  { name: 'Gprime_ratio_100_0.1', unit: 'dimensionless', dim: 'dimensionless', desc: "G′(100 rad/s)/G′(0.1 rad/s) 比值" },
  { name: 'contact_angle_diiodomethane', unit: '°', dim: 'angle', desc: '二碘甲烷接触角（°）' },
];

// Active vocabulary: what new extractions are allowed to emit and what psa_schema displays.
export const PROPERTIES = ALL_PROPERTIES.filter((p) => p.focus);
export const PROPERTY_MAP = new Map(ALL_PROPERTIES.map((p) => [p.name, p]));
export const ACTIVE_PROPERTY_NAMES = new Set(PROPERTIES.map((p) => p.name));

// Legacy names the model may still emit for the focused metrics: coerce them to the active
// property so the value is standardized into the unified unit instead of being dropped.
export const FOCUS_ALIASES = {
  peel_90_steady_state: 'peel_90',
  static_shear_h: 'holding_time',
  shear_h: 'holding_time',
  shear_70C_h: 'holding_time',
  shear_70c_h: 'holding_time',
  shear_23C_h: 'holding_time',
  shear_23c_h: 'holding_time',
  shear_20C_h: 'holding_time',
  shear_20c_h: 'holding_time',
  static_shear: 'holding_time',
  tack_ball: 'rolling_ball_number',
};

// Map any raw/legacy property name to an active (focus) property name; '' if out of scope.
export function activeProperty(propRaw) {
  let p = canonicalProperty(propRaw);
  if (!ACTIVE_PROPERTY_NAMES.has(p)) {
    const f = FOCUS_ALIASES[p] || FOCUS_ALIASES[p.toLowerCase()] || '';
    if (f) p = f;
  }
  return ACTIVE_PROPERTY_NAMES.has(p) ? p : '';
}

export const PROPERTY_ALIASES = {
  tg: 'tg_C', glass_transition_temperature: 'tg_C', glass_transition: 'tg_C',
  td: 'td_C', decomposition_temperature: 'td_C', tga_td: 'td_C',
  t5: 'td_T5_C', t50: 'td_T50_C', tmax: 'td_Tmax_C',
  gel: 'gel_%', gel_content: 'gel_%', 'gel_content_%': 'gel_%', gel_percent: 'gel_%',
  coagulum_fraction: 'coagulum_%', 'coagulum_content': 'coagulum_%', coagulum: 'coagulum_%',
  solid: 'solid_%', solid_content: 'solid_%', 'solid_content_%': 'solid_%',
  visc_pas: 'viscosity', viscosity_pa_s: 'viscosity',
  mn: 'mw_Mn_gmol', mw: 'mw_Mw_gmol', pdi: 'mw_PDI', mwd: 'mw_PDI', dispersity: 'mw_PDI',
  mw_mn: 'mw_Mn_gmol', mw_mw: 'mw_Mw_gmol', mw_mwd: 'mw_PDI', mw_pdi: 'mw_PDI',
  particle_size: 'size_nm', particle_size_nm: 'size_nm', diameter_nm: 'size_nm',
  surface_energy: 'contact_mJm2',
  water_contact_angle: 'contact_deg', contact_angle: 'contact_deg', contact_angle_water: 'contact_deg',
  contact_angle_ss: 'contact_SS_deg',
  loop_tack_force: 'loop_tack', tack_loop_n: 'loop_tack', tack_loop_n_m: 'tack_N_m',
  loop_tack_n_25mm: 'loop_tack', 'loop_tack_n/25mm': 'loop_tack',
  probe_tack_peak_force: 'probe_tack', probe_tack_peak: 'probe_tack',
  probe_tack_force: 'probe_tack_N', probe_tack_peak_force_n: 'probe_tack_N', probe_tack_peak_load: 'probe_tack_N',
  rolling_ball_distance: 'rolling_ball_tack', rolling_ball_tack_distance: 'rolling_ball_tack',
  rolling_tack: 'rolling_ball_tack', ball_tack_distance: 'rolling_ball_tack',
  rolling_ball: 'rolling_ball_tack', rolling_ball_grade: 'rolling_ball_number',
  rolling_ball_tack_number: 'rolling_ball_number', ball_number: 'rolling_ball_number',
  tack_ball_number: 'rolling_ball_number', max_ball_number: 'rolling_ball_number',
  peel_180_strength: 'peel_180', peel_90_strength: 'peel_90', peel_strength_180: 'peel_180', peel_strength_90: 'peel_90',
  peel_adhesion_180: 'peel_180', peel_adhesion_90: 'peel_90',
  cohesion_failure_time: 'holding_time', holding_failure_time: 'holding_time', shear_failure_time: 'holding_time',
  static_shear_time: 'holding_time', holding_power_time: 'holding_time', holding_time_min: 'holding_time',
  holding_displacement_mm: 'holding_displacement', shear_displacement: 'holding_displacement',
  shear_displacement_mm: 'holding_displacement', static_shear_displacement: 'holding_displacement',
  displacement_mm: 'holding_displacement', creep_displacement: 'holding_displacement',
  gprime_pa: 'gprime_Gp_Pa', storage_modulus: 'gprime_Gp_Pa', g_pa: 'gprime_Gp_Pa',
  gpp_pa: 'gprime_Gpp_Pa', loss_modulus: 'gprime_Gpp_Pa',
  tan_delta: 'tand', tan_delta_25c: 'tand',
  transmittance: 'transmit_%', 'transmittance_%': 'transmit_%',
  coat_weight_g_m2: 'coatweight_gm2', coating_weight: 'coatweight_gm2',
  peel_adhesion_n_m: 'peel_N_m', peel: 'peel_N_m', peel_strength: 'peel_N_m',
  peeling_strength: 'peel_N_m',
  static_shear: 'static_shear_h', shear: 'shear_h',
  debonding_energy_j_m2: 'debonding_energy',
  elongation_at_break: 'elongation_%', tensile_strength: 'tensile_strength_MPa',
  haze: 'haze_%', transmission: 'transmit_%',
  shrink_7d: 'shrink_%',
};

export function canonicalProperty(prop) {
  if (!prop) return '';
  const raw = String(prop).trim();
  if (PROPERTY_MAP.has(raw)) return raw;
  const key = raw.toLowerCase().replace(/\s+/g, '_').replace(/-/g, '_');
  if (PROPERTY_MAP.has(key)) return key;
  if (PROPERTY_ALIASES[key]) return PROPERTY_ALIASES[key];
  for (const alias of Object.keys(PROPERTY_ALIASES)) {
    if (key === alias || key.replace(/_+/g, '') === alias.replace(/_+/g, '')) return PROPERTY_ALIASES[alias];
  }
  // tolerate suffixed variant like tg_C_2
  const stripped = key.replace(/^(peel|tack|shear|tg|td|gel|solid|mw|gprime)/, (m) => m);
  if (PROPERTY_MAP.has(stripped)) return stripped;
  return key;
}

// Parse uncommon width-normalized force units such as "N/19 mm", "N/25.4 mm", "gf/10 mm",
// "N.25 mm-1" (all meaning force per that width) into N/m, the dimension's base unit.
// Returns null when the string is not of that numeric-width form.
export function parseForcePerWidthToNm(value, unitOriginal) {
  const v = Number(value);
  if (!Number.isFinite(v)) return null;
  let s = String(unitOriginal ?? '').trim();
  if (!s) return null;
  s = s.replace(/[·•∙]/g, '/').replace(/×|x/gi, '*');
  s = s.replace(/⁻¹/g, '-1').replace(/¹/g, '1').replace(/\^/g, '');
  // strip a leading scale like "*10^3" / "×10^3" (rare in original unit strings)
  let scale = 1;
  const sm = s.match(/(?:\*|)\s*10\s*\^\s*([+-]?\d+)/i);
  if (sm) { scale = Math.pow(10, Number(sm[1])); s = s.replace(sm[0], ''); }
  s = s.replace(/\s+/g, '');
  // N/25mm, N/25.4 mm, N/15 mm, gf/10mm, g/25 mm, oz/in, lbf/in, lbs/in ...
  // The numeric denominator is the actual specimen width and MUST participate in the conversion.
  let m = s.match(/^(mn|cn|kn|n|kgf?|gf|lbf|lbs|ozf|oz|g)(?:\/|\.)?(\d+(?:\.\d+)?)(mm|cm|m|in(?:ch)?\.?|")(?:-1|−1)?$/i);
  let widthFactor = NaN;
  if (m) {
    widthFactor = Number(m[2]);
  } else {
    m = s.match(/^(mn|cn|kn|n|kgf?|gf|lbf|lbs|ozf|oz|g)(?:\/|\.)?(mm|cm|m|in(?:ch)?\.?|")(?:-1|−1)?$/i);
    if (!m) return null;
    widthFactor = 1;
  }
  const forceToN = { n: 1, mn: 0.001, cn: 0.01, kn: 1000, gf: 0.00980665, g: 0.00980665, kgf: 9.80665, kg: 9.80665, lbf: 4.44822, lbs: 4.44822, ozf: 0.2780139, oz: 0.2780139 };
  const widthToMm = { mm: 1, cm: 10, m: 1000, in: 25.4, 'in.': 25.4, inch: 25.4, 'inch.': 25.4, '"': 25.4 };
  const fn = forceToN[m[1].toLowerCase()];
  const wm = widthToMm[(m.length > 3 ? m[3] : m[2]).toLowerCase()];
  if (!Number.isFinite(fn) || !Number.isFinite(wm) || !Number.isFinite(widthFactor) || widthFactor <= 0) return null;
  return (v * scale * fn / (widthFactor * wm)) * 1000; // N/mm * 1000 = N/m
}

// Parse an explicitly labelled rolling-ball grade ("8号", "No. 8", "#8").
// Returns a positive finite number or null; bare numeric strings are handled by Number() only.
export function parseRollingBallGrade(value) {
  if (typeof value !== 'string') return null;
  const m = value.normalize('NFKC').trim().match(/^(?:(?:no\.?|number|ball|max(?:imum)?\.?|ball\s+tack|tack\s+ball)(?:\s+(?:ball|size|grade|number|no\.?))?\s*){0,2}#?\s*(\d+(?:\.\d+)?)\s*(?:号(?:球)?|#|no\.?)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Normalize (value_original, unit_original) to a canonical standard value/unit.
// Returns { value, unit, converted, note }.
export function standardizeValue(propName, valueOriginal, unitOriginal, modelStandard, modelStandardUnit, opts = {}) {
  const prop = PROPERTY_MAP.get(canonicalProperty(propName));
  const mStd = (modelStandard === null || modelStandard === undefined || modelStandard === '') ? NaN : Number(modelStandard);
  let v = Number(valueOriginal);
  // Rolling-ball tack reports the largest ball grade that stays on the adhesive. This is an
  // ordinal grade label ("8号", "No. 8", "#8"), not a length or a continuous physical quantity.
  if (prop?.name === 'rolling_ball_number') {
    if (!Number.isFinite(v) && typeof valueOriginal === 'string') {
      const parsed = parseRollingBallGrade(valueOriginal);
      if (parsed !== null) v = parsed;
    }
    const u = normalizeUnitString(unitOriginal).replace(/[.\s]/g, '');
    const gradeUnits = new Set(['', '-', 'dimensionless', 'au', '1', 'ratio', 'none', 'unitless', '号', '号球', '球号', '钢球号', '球号等级', '级', '等级', 'ball', 'ballno', 'ballnumber', 'ballgrade', 'grade', 'no', 'number', '#']);
    if (gradeUnits.has(u) && Number.isFinite(v) && v > 0) {
      return { value: Number(v.toPrecision(6)), unit: 'dimensionless', converted: true, note: '' };
    }
    return { value: null, unit: 'dimensionless', converted: false, note: `rolling_ball_number requires a positive reported ball grade with a grade label (got "${valueOriginal}" ${unitOriginal || ''})` };
  }
  if (!prop || !Number.isFinite(v)) {
    return {
      value: Number.isFinite(mStd) ? mStd : null,
      unit: modelStandardUnit || prop?.unit || '',
      converted: false,
      note: '',
    };
  }
  // loop_tack is unified to N/25mm. Force-per-width inputs are converted deterministically;
  // a force-only report is converted with the witnessed specimen width (opts.widthMm, F×25/w)
  // when available, otherwise treated as the standard 25 mm loop width (1 N = 1 N/25mm).
  if (prop.name === 'loop_tack') {
    const rawU = String(unitOriginal ?? '').trim();
    if (!rawU) {
      return { value: null, unit: prop.unit, converted: false, note: 'no original unit; value left blank' };
    }
    let nm = null;
    const conv = convertUnit(v, rawU, prop.unit, prop.dim);
    if (conv) nm = conv.value;
    else {
      const parsed = parseForcePerWidthToNm(v, rawU);
      if (parsed !== null) nm = parsed * 0.025; // N/m -> N/25mm
    }
    if (nm !== null) {
      const std = Number(nm.toPrecision(6));
      let note = '';
      if (Number.isFinite(mStd) && normalizeUnitString(modelStandardUnit) === normalizeUnitString(prop.unit)) {
        const diff = Math.abs(std - mStd);
        const rel = Math.abs(mStd) > 1e-9 ? diff / Math.abs(mStd) : diff;
        if (rel > 0.02 && diff > 1e-6) note = `unit conversion differs from model standard (model=${mStd} ${modelStandardUnit || ''}); used deterministic conversion`;
      }
      return { value: std, unit: prop.unit, converted: true, note };
    }
    if (inferDimension(rawU) === 'force') {
      const f = convertUnit(v, rawU, 'N', 'force');
      if (f) {
        const w = Number(opts.widthMm);
        if (Number.isFinite(w) && w >= 1 && w <= 1000) {
          const std = Number((f.value * 25 / w).toPrecision(6));
          return {
            value: std,
            unit: prop.unit,
            converted: true,
            note: `force reported; converted using stated specimen width ${w} mm: ${Number(f.value.toPrecision(6))} N × 25/${w} = ${std} N/25mm`,
          };
        }
        return {
          value: Number(f.value.toPrecision(6)),
          unit: prop.unit,
          converted: true,
          note: 'force reported; treated as N/25mm on 25 mm standard loop width',
        };
      }
    }
    return {
      value: null,
      unit: prop.unit,
      converted: false,
      note: `could not convert unit "${rawU}" for loop_tack; only force or force-per-width units are accepted (loop tack unified to N/25mm)`,
    };
  }
  if (prop.dim === 'dimensionless') {
    const u = normalizeUnitString(unitOriginal);
    if (!u || ['', '-', 'dimensionless', 'a.u.', 'au', '1', 'ratio', 'none', 'unitless'].includes(u)) {
      return { value: Number.isFinite(v) ? v : (Number.isFinite(mStd) ? mStd : null), unit: 'dimensionless', converted: true, note: '' };
    }
    if (u === '%') {
      return { value: v / 100, unit: 'dimensionless', converted: true, note: 'percent converted to fraction' };
    }
  }
  if (prop.dim === 'none') {
    return { value: Number.isFinite(mStd) ? mStd : v, unit: modelStandardUnit || prop.unit, converted: false, note: '' };
  }
  // Handle prefix-style units that normalizeUnitString misses (e.g. "kPa" already handled)
  let conv = null;
  if (unitOriginal) conv = convertUnit(v, unitOriginal, prop.unit, prop.dim);
  if (!conv && unitOriginal && prop.dim === 'forcePerWidth') {
    const nm = parseForcePerWidthToNm(v, unitOriginal);
    if (nm !== null) conv = convertUnit(nm, 'N/m', prop.unit, prop.dim);
  }
  if (!conv && prop.dim === 'temperature' && unitOriginal && /^k$/i.test(String(unitOriginal).trim())) {
    conv = convertUnit(v, 'K', prop.unit, prop.dim);
  }
  if (conv) {
    let std = Number(conv.value.toPrecision(6));
    let note = '';
    if (prop.name === 'rolling_ball_tack' && std < 0) {
      return { value: null, unit: prop.unit, converted: false, note: `rolling_ball_tack must be a non-negative rolling distance; got ${v} ${unitOriginal || ''}` };
    }
    if (Number.isFinite(mStd) && normalizeUnitString(modelStandardUnit) === normalizeUnitString(prop.unit)) {
      // compare deterministic conversion with model's own standard value
      const diff = Math.abs(std - mStd);
      const rel = Math.abs(mStd) > 1e-9 ? diff / Math.abs(mStd) : diff;
      if (rel > 0.02 && diff > 1e-6) {
        note = `unit conversion differs from model standard (model=${mStd} ${modelStandardUnit || ''}); used deterministic conversion`;
      }
    }
    return { value: std, unit: prop.unit, converted: true, note };
  }
  // No usable original unit: do NOT trust the model's own standard value (it often writes 0
  // when the unit is unknown). Leave the standard value blank for manual review.
  return {
    value: null,
    unit: prop.unit,
    converted: false,
    note: unitOriginal
      ? `could not convert unit "${unitOriginal}" for ${prop.name}; value left blank`
      : 'no original unit; value left blank',
  };
}

// ---------- backtest matching ----------
const FAMILIES = [
  [/^peel/, 'peel'],
  [/^(loop_tack|tack|probe_tack|rolling_ball)/, 'tack'],
  [/^holding_displacement/, 'shear_displacement'],
  [/^(shear(?!_strength)|static_shear|holding_time)/, 'shear_time'],
  [/^(saft|temp_resistance)/, 'thermal_resistance'],
  [/^tg(?!a)/, 'tg'],
  [/^tm(?:$|_)/, 'tm'],
  [/^(td_|tga_|t5$|t50$|tmax$)/, 'td'],
  [/^mc(?:$|_)/, 'mc'],
  [/^entanglement_me/, 'me'],
  [/^mw_soluble/, 'Mw'],
  [/^coagulum/, 'coagulum'],
  [/^hard_segment/, 'hard_segment'],
  [/^ppg2000/, 'PPG2000'],
  [/^ppg450/, 'PPG450'],
  [/^bonded_urethane/, 'urethane_bonded'],
  [/^free_urethane/, 'urethane_free'],
  [/^rheology_g/, 'rheology_G'],
  [/^rheology_t/, 'rheology_T'],
  [/^gel/, 'gel'],
  [/^solid/, 'solid'],
  [/^(contact_deg|contact_ss_deg|contact_water|contact_angle)/, 'contact_angle'],
  [/^(contact_mjm2|surface_energy)/, 'surface_energy'],
  [/^(size|particle)/, 'particle_size'],
  [/^(mw_mn|mn$)/, 'Mn'],
  [/^(mw_mw|mw$)/, 'Mw'],
  [/^(mw_pdi|pdi|mwd)/, 'PDI'],
  [/^gprime_gpp/, 'Gpp'],
  [/^(gdoubleprime|gpp)/, 'Gpp'],
  [/^gprime_ratio/, 'Gp_ratio'],
  [/^gprime/, 'Gp'],
  [/^(tand|tan_delta)/, 'tand'],
  [/^visc/, 'viscosity'],
  [/^transmit/, 'transmittance'],
  [/^haze/, 'haze'],
  [/^shrink/, 'shrink'],
  [/^(coatweight|coat_weight)/, 'coatweight'],
  [/^tensile/, 'tensile'],
  [/^elongation/, 'elongation'],
  [/^debonding/, 'debonding'],
  [/^lapshear/, 'lapshear'],
  [/^shear_strength/, 'shear_strength'],
  [/^(omega_crossover|relaxation_time|relax_s)/, 'rheo_time'],
  [/^water/, 'water'],
  [/^tack_ball/, 'tack_ball'],
];

export function propertyFamily(prop) {
  const p = String(prop ?? '').trim();
  const lower = p.toLowerCase();
  for (const [re, fam] of FAMILIES) if (re.test(lower)) return fam;
  return lower;
}

const SUBSTRATE_RULES = {
  peel_SS_N_m: ['stainless', 'steel', 'ss', 'sus', '不锈钢', '钢'],
  peel_PE_N_m: ['pe', 'polyethylene', '聚乙烯'],
  peel_GL_N_m: ['glass', 'gl', '玻璃'],
  peel_PET_N_m: ['pet', 'polyester', '聚酯'],
  peel_PP_N_m: ['pp', 'polypropylene', '聚丙烯'],
  peel_PVC_N_m: ['pvc', 'polyvinyl', '聚氯乙烯'],
  contact_SS_deg: ['stainless', 'steel', 'ss', 'sus', '不锈钢', '钢'],
  saft_SS_C: ['stainless', 'steel', 'ss', 'sus', '不锈钢', '钢'],
  lapshear_AL_Pa: ['al', 'aluminum', 'aluminium', '铝'],
  lapshear_SS_Pa: ['stainless', 'steel', 'ss', 'sus', '不锈钢', '钢'],
};

function normText(s) {
  return String(s ?? '').toLowerCase();
}

// Returns { compatible, reason } for matching a gold observation with an extracted observation.
export function matchCompatible(gold, ours) {
  const gProp = canonicalProperty(gold.property || '');
  const oProp = canonicalProperty(ours.property || '');
  const gFam = propertyFamily(gold.property || '');
  const oFam = propertyFamily(ours.property || '');
  if (gFam !== oFam) return { compatible: false, reason: `family ${gFam} != ${oFam}` };

  const gUnit = normalizeUnitString(gold.unit_standard || gold.unit || '');
  const oUnit = normalizeUnitString(ours.unit_standard || ours.unit || '');
  // Loop tack is unified to N/25mm in new extractions, while gold/old rows may store the
  // same test as N/m or as a bare force N (standard 25 mm loop width): treat these as comparable.
  // Only when BOTH sides are loop tack: a bare-force probe-tack gold row must not become
  // comparable to a width-normalized loop-tack observation just because both mention force.
  const loopTackBasis = gFam === 'tack' && gProp === 'loop_tack' && oProp === 'loop_tack';
  // Legacy gold `tack_ball` and the new `rolling_ball_number` both denote the same ordinal
  // ball-grade readout; allow their label/bare unit spellings to compare but never a distance.
  const ballNumberBasis = gFam === 'tack' && ['tack_ball', 'rolling_ball_number'].includes(gProp) && ['tack_ball', 'rolling_ball_number'].includes(oProp);
  let unitsComparable = gUnit === oUnit || (gUnit === '' || oUnit === '') || (gFam === 'tack' && ((gUnit === 'n' && oUnit === 'n') || (gUnit === 'n/m' && oUnit === 'n/m')))
    || ballNumberBasis
    || (loopTackBasis && ((gUnit === 'n' && (oUnit === 'n/25mm' || oUnit === 'n/25 mm')) || ((gUnit === 'n/25mm' || gUnit === 'n/25 mm') && oUnit === 'n')));
  if (!unitsComparable && gUnit && oUnit) {
    // Units of the same dimension can be compared after deterministic conversion (e.g. min <-> h).
    const gDim = inferDimension(gUnit);
    const oDim = inferDimension(oUnit);
    if (gDim && gDim === oDim && convertUnit(1, oUnit, gUnit, gDim)) unitsComparable = true;
  }
  if (!unitsComparable) return { compatible: false, reason: `unit ${gUnit} != ${oUnit}` };

  if (gFam === 'peel') {
    // substrate: if gold property encodes a substrate, ours must mention it (if ours has substrate info)
    const subs = SUBSTRATE_RULES[gold.property];
    const oSub = normText(ours.substrate);
    if (subs && oSub && !subs.some((s) => oSub.includes(s))) {
      return { compatible: false, reason: `substrate "${ours.substrate}" incompatible with ${gold.property}` };
    }
    // angle
    let gAngle = gold.peel_angle && gold.peel_angle !== '未明确' ? String(gold.peel_angle).replace('°', '') : '';
    if (!gAngle) {
      if (/^peel_90/.test(gold.property)) gAngle = '90';
      else if (/^peel_180/.test(gold.property)) gAngle = '180';
    }
    let oAngle = ours.peel_angle && ours.peel_angle !== '未明确' ? String(ours.peel_angle).replace('°', '') : '';
    if (!oAngle) {
      if (/^peel_90/.test(ours.property)) oAngle = '90';
      else if (/^peel_180/.test(ours.property)) oAngle = '180';
    }
    if (gAngle && oAngle && gAngle !== oAngle) {
      return { compatible: false, reason: `peel angle ${gAngle} != ${oAngle}` };
    }
  }
  if (gFam === 'tack' && gProp === 'tack_ball') {
    // ball number is integer-like; numeric tolerance handles it
  }
  return { compatible: true, reason: 'ok' };
}

// The full prompt is the default (all metrics). A restricted extraction passes its enabled
// property names so the model only sees metrics it is allowed to emit.
export function ontologyPromptFor(enabled = null) {
  const allow = enabled ? new Set(enabled) : null;
  return PROPERTIES.filter((p) => !allow || allow.has(p.name))
    .map((p) => `${p.name} (${p.unit}) — ${p.desc}`).join('\n');
}
export const ONTOLOGY_PROMPT = ontologyPromptFor(null);
