// Figure / chart data extraction: find figure-caption pages, render those pages to PNG,
// ask a vision-capable model to read each plotted data point, and normalise the result into
// the same observation shape as text/table observations (data_level='figure', is_estimated=true,
// evidence = the caption text found in the page's text layer, so it can be verified).
import fs from 'node:fs';
import { renderPdfPages, renderFigureCrops } from './pdf.js';
import { refineFigureData } from './digitize.js';
import { cleanText, parseJsonLoose, salvageJsonText, roundSig, mapLimit, resolveSpecimenWidth } from './util.js';
import { activeProperty, standardizeValue, propertyFamily, ONTOLOGY_PROMPT, ontologyPromptFor, inferDimension } from './ontology.js';
import { isProbeProperty, normalizeProbeCondition } from './probe.js';
import { normalizeTestCondition } from './conditions.js';
import { normalizeEnabledMetrics, isAllMetrics, metricEnabled, ALL_METRICS } from './metrics.js';

const CAPTION_RE = /(?:^|\n)[ \t]*(?:Figure|Fig\.?|FIGURE|FIG\.?)[ \t]*([0-9]{1,3}[a-z]?)[ \t]*[:.][ \t]*/g;

// Locate pages that carry "Figure N:" / "Figure N." captions and capture the caption lines.
export function findFigurePages(pages) {
  const out = [];
  for (const p of pages || []) {
    const text = String(p.text || '');
    const caps = [];
    const seen = new Set();
    CAPTION_RE.lastIndex = 0;
    let m;
    while ((m = CAPTION_RE.exec(text))) {
      const label = `Figure ${m[1]}`;
      if (seen.has(label)) continue;
      const start = m.index + (m[0].startsWith('\n') ? 1 : 0);
      const lines = text.slice(start).split('\n').slice(0, 6);
      let quote = '';
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        quote += (quote ? ' ' : '') + t;
        if (/[.。]$/.test(t) && quote.length > 14) break;
        if (quote.length > 420) break;
      }
      if (quote.length < 14) continue;
      seen.add(label);
      caps.push({ label, number: m[1], quote: quote.slice(0, 500) });
    }
    if (caps.length) out.push({ page: p.num, captions: caps });
  }
  return out;
}

const FIGURE_SYSTEM = `你是一名严谨的科研数据数字化助手：从论文页面的图片中读取数据图里每个数据点的数值，输出 JSON。只能依据本页图片和文字；不要编造不可见的点。

【读图要求】
1. 只提取“数据图”：带离散数据标记点的折线图、柱状图、散点图、点线图。忽略照片、显微图、示意图、化学结构，以及没有离散数据点的连续曲线/谱图（TGA、DTG、DSC、FTIR、XRD、GPC、UV-vis、流变扫描曲线等——即使图注有 Figure 编号、坐标轴有数字，也忽略，不要输出任何点）。
2. 对每个数据图，按图例(legend)逐系列读取每个数据标记点的 y 值；折线图读标记点（marker）中心，不是线段；柱状图读柱顶，不是误差棒；误差棒/标准差不要当作数据点。
3. 用 y 轴刻度与网格线线性插值，读出每个点的“刻度原值”（如 16.0、2.5），尽量精确到刻度间距的 1/20（如网格间距 1 时估到 0.05）。只读图中实际画出的点；不要外推、补点或为了“凑数”造点。不要把倍率乘进去！标记点重叠/交叉时，顺着该颜色/图例对应的折线读该 x 处的 marker，不要读到别的系列上。
4. y 轴可能带缩放，如 “Tack × 10^-3 (N/m²)”、“Shear strength × 10^-4 (N/m²)”。此时：points.value 仍填刻度原值（如 16.0）；在 figure 对象里填 "y_scale":"10^-4"（照抄指数，负号保留；没有倍率填 ""），并在 "axis_label" 里照抄 y 轴标题全文（如 "Shear strength × 10^-4 (N/m²)"）。程序会按 ×10^k 的逆运算自己做换算（1/(10^k)）——你千万不要替它算，避免小数点/指数出错。
4b. 在 figure 对象里填 "y_min"、"y_max"、"y_step"：y 轴刻度数字的最小值、最大值、相邻刻度间距（数值，照抄坐标轴数字；如刻度线是 8、9、…、15 则 y_min=8, y_max=15, y_step=1）。无法确定时填 null。
5. unit 写 y 轴上的单位（去掉 ×10^k 部分），如 "N/m"、"N/25mm"、"N/25 mm"、"N/mm"、"N"、"kPa"、"min"、"h"、"mm"、"µm"；points.value 是刻度原值。轴上写 "N/25mm" 时 unit 可写 "N/25 mm"；程序会按指标统一换算（环形初粘 → N/25mm、180°/90° 剥离 → N/mm、失效时间 → min、位移 → mm）。
6. property 只能取【可用指标】中的 name，且只读三类核心性能。映射约定：
   - 粘接力只读 180° 与 90° 剥离：180° 剥离强度 → peel_180；90° 剥离强度 → peel_90。图中未标明剥离角度、T 型剥离（T-peel）、其他角度、剥离力（未按宽度归一）一律不输出。
   - 初粘力只读探针初粘、环形初粘与滚球初粘：环形初粘 loop tack → loop_tack（无论 y 轴单位是 N/25mm、N/mm、N/cm、N/m、N、gf/25mm 等，都算 loop_tack，标准值统一为 N/25mm；unit 照写 y 轴单位）。若环形初粘 y 轴单位是未按宽度归一的力（N、kN、mN、gf、kgf 等），必须使用环形试样的实际宽度 w mm：先看本页文本/图注，再看用户消息中的【全文环形初粘试样宽度线索】。找到明确宽度时，在 figure 对象顶层填 "specimen_width_mm": w（毫米数值，如 1 in→25.4、2.5 cm→25）、"width_evidence_quote": 逐字复制说明该宽度的连续原文（可在本页或线索给出的其他页）、"width_page": 该宽度所在页码；程序会按 原文力换算为 N × 25 ÷ w 计算标准值（例如 20 mm 宽、2.5 N → 3.125 N/25mm）。只有全文确实未给宽度时才按标准 25 mm 假设（1 N = 1 N/25mm），此时三个宽度字段留空/不填。宽度必须确实指环形初粘试样，不能把探针、剥离或其他测试的宽度拿来用；不确定就留空按 25 mm。若 y 轴单位已经是 N/25mm、N/mm、N/cm、N/m、gf/25mm 等线力，直接照写单位，不要填宽度，也不要再乘 25/w。探针初粘：y 轴单位是应力/压强（kPa、Pa、N/m²）→ probe_tack（标准 Pa）；y 轴单位是力（N、mN、gf）→ probe_tack_N（标准 N）。滚球初粘：图/轴/图注须明确是滚球法；y 轴为球在胶面上停止前的滚动距离（mm、cm、in 等，越小初粘越好）→ rolling_ball_tack，unit 照写 y 轴长度单位，程序统一 mm，保持原数值方向不取倒数或负数；y 轴明确为最大可粘球号/等级（如 Ball No.、ball number、号）→ rolling_ball_number，unit 写 "号"/"No." 或空，程序只接受正球号且不把 mm 等长度单位当球号。钢球直径、助跑距离不是性能值，不要画成 rolling_ball_*；没有依据区分口径就跳过。其他初粘（非探针/环形/滚球）不输出。
   - 内聚力只读失效时间与规定时间内的位移：剪切/持粘失效时间（y 轴 min、h、s 等）→ holding_time（标准 min）；规定时间后的剪切位移/蠕变位移（y 轴 mm、µm、cm 等）→ holding_displacement（标准 mm，并把规定时间、载荷写入 condition）。剪切强度（Pa、kPa、N/m²）、SAFT、搭接剪切强度、模量、Tg 等一律不输出。
   - 不属于上述属性的数据图整图跳过，不要用 "other:" 或旧指标名。
7. series：每条曲线/每根柱/每个图例一个条目，图中【所有】图例/曲线都必须输出，不能只读其中一条。legend 照抄图例文字（如 "60 μm"、"THA 0.0"、"BPO 2 phr"）；无图例的单系列用 ""。points：{"x": 数值, "value": 数值}；x 是横轴该点的数值（如 1、2、3 phr 或 0.1/0.5/1.0/3.0 wt.%），横轴每个刻度/类别都要给每个系列一个点；横轴是类别或无数字意义时按顺序用 0,1,2,... 并在 x_label 说明。
8. sample_pattern：每个数据点对应样品标签的模板，可用占位符 {x}（该点 x 值）与 {legend}（该系列 legend）。例：BPO 含量系列 + 60/120 μm 膜厚 → "ENR25/EPDM 60/40; BPO {x} phr; {legend}"；THA 改性系列 + 填料量 → "THA {legend} / {x} wt.%"。
   若一个系列的所有点都是同一根样品（x 变化只是测试条件，如测试速率 testing rate、温度、时间），把 sample_pattern 放到 series 级（如 "{legend}"），并把 x 连同名称、单位写进 condition（如 "testing rate {x} cm/min"）；不要把测试条件塞进 sample_pattern。
   若【已有样品标签】里有对应标签，让展开后的字符串与其写法完全一致（含空格与单位）。
9. peel_180 / peel_90 填 peel_angle（"180" / "90"）；页面/图注明确给出基材时填 substrate（如 "PET/PET"、"glass plate"、"stainless steel"），否则留空。series.condition 写该系列的条件（如 "coating thickness 60 μm"、"displacement after 24 h"、"1 kg load"）。
9b. 探针初粘（probe_tack / probe_tack_N）可附带结构化测试条件：仅当本页图/图注/本页文本明确给出时，可在 figure 对象或 series 对象加 "probe_condition":{...}（键与正文抽取相同：probe_material、probe_shape、probe_diameter_value+probe_diameter_unit、contact_force_value+contact_force_unit、contact_pressure_value+contact_pressure_unit、contact_time_value+contact_time_unit、separation_speed_value+separation_speed_unit、evidence_quote、page（本页）、notes）。缺失字段留空或省略，绝不套默认值；不要把峰值应力当 contact_pressure；形状未明确写 unknown。若横轴 x 在变化探针条件（如接触时间、分离速度、温度），不要写死 probe_condition 的对应字段（除非逐点明确），继续用 condition/x_label 说明即可。非探针指标不要填 probe_condition（见 9c）。
9c. 非探针指标（loop_tack / rolling_ball_tack / rolling_ball_number / peel_180 / peel_90 / holding_time / holding_displacement）可附带结构化测试条件：仅当本页图/图注/本页文本明确给出时，在 figure 或 series 对象加 "test_condition":{...}，字段按测试族区分（与正文抽取相同，全部用“原文数值+原文单位”对）：通用 relative_humidity_value+relative_humidity_unit；剥离 peel_speed_value+peel_speed_unit、peel_dwell_time_value+peel_dwell_time_unit、peel_specimen_width_value+peel_specimen_width_unit；环形初粘 loop_tack_specimen_width_value+loop_tack_specimen_width_unit、loop_tack_contact_area_value+loop_tack_contact_area_unit、loop_tack_contact_time_value+loop_tack_contact_time_unit、loop_tack_separation_speed_value+loop_tack_separation_speed_unit；滚球初粘 rolling_ball_diameter_value+rolling_ball_diameter_unit（钢球直径）、rolling_ball_mass_value+rolling_ball_mass_unit（钢球质量）、rolling_ball_incline_angle_value+rolling_ball_incline_angle_unit（斜面/槽倾角，°或rad）、rolling_ball_runup_distance_value+rolling_ball_runup_distance_unit（斜面上助跑/下滑距离，不是胶面滚动距离）；静态剪切 static_shear_load_value+static_shear_load_unit（原始 kg/g 照写，程序按 kgf/gf 换算并标注）、static_shear_lap_width_value+static_shear_lap_width_unit、static_shear_lap_length_value+static_shear_lap_length_unit、static_shear_lap_area_value+static_shear_lap_area_unit、static_shear_dwell_time_value+static_shear_dwell_time_unit、static_shear_test_duration_value+static_shear_test_duration_unit；以及 evidence_quote、page（本页）、notes。缺失字段省略或留空，绝不套默认值；若横轴 x 在变化这些条件（如剥离速度、载荷、时间），不要写死对应字段（除非逐点明确），继续用 condition/x_label 说明。探针指标不要填 test_condition。
10. 一个图里有多个不同指标的子图/双 y 轴时，按 (figure, panel) 拆成多个条目（panel 为 1、2…）。
11. 没有数据图时返回 {"figures": []}。
12. 只输出 JSON，不要 markdown 代码块或解释。结构：
{"figures":[{"figure":"Figure 3","panel":1,"caption":"...","property":"peel_90","unit":"N/25 mm","y_scale":"","axis_label":"90° peel strength (N/25 mm)","y_min":0,"y_max":20,"y_step":2,"peel_angle":"90","substrate":"stainless steel","test_method":"","x_label":"Benzoyl peroxide content","x_unit":"phr","sample_pattern":"ENR25/EPDM 60/40; BPO {x} phr; {legend}","series":[{"legend":"60 μm","condition":"coating thickness 60 μm","sample_pattern":"","points":[{"x":1,"value":12.4}]}]}]}`;

// Restrict the vision prompt to enabled metrics. Full scope keeps FIGURE_SYSTEM unchanged.
export function figureSystemFor(enabled = null) {
  const list = normalizeEnabledMetrics(enabled);
  if (isAllMetrics(list)) return FIGURE_SYSTEM;
  return `【本次启用的指标范围（最高优先级）】仅允许输出：${list.join('、')}。停用的指标即使在本页图中出现、即使下文映射规则提到它，也一律跳过、不得输出。\n\n${FIGURE_SYSTEM}`;
}

function figureUser(doc, fp, pageText, sampleLabels, loopWidthClues = [], enabled = null) {
  const caps = fp.captions.map((c) => `- ${c.label}: ${c.quote}`).join('\n');
  const widthHints = Array.isArray(loopWidthClues) && loopWidthClues.length
    ? `【全文环形初粘试样宽度线索】（自动从全文检索，仅供 loop_tack 且 y 轴为未归一化力时使用；必须确认线索确实指环形初粘试样，引用原文时 width_evidence_quote 从线索或本页文本逐字复制连续片段）：\n${loopWidthClues.map((x) => `- [p.${x.page}] “${x.snippet}”`).join('\n')}`
    : '';
  const labels = sampleLabels && sampleLabels.length
    ? sampleLabels.slice(0, 80).map((s) => `- ${s}`).join('\n')
    : '（无）';
  return [
    `文献：${doc.title || ''}${doc.doi ? `（DOI: ${doc.doi}）` : ''}`,
    `本页：第 ${fp.page} 页（共 ${doc.numPages || '?'} 页）`,
    `本页图注（由版面文本识别；请对照图片确认实际有哪些数据图，再逐图读点）：`,
    caps,
    '',
    `【已有样品标签】（sample_pattern 展开后尽量与其中之一完全一致；没有对应就不勉强）：`,
    labels,
    ...(widthHints ? ['', widthHints] : []),
    '',
    `【可用指标】（property 必须取以下 name 之一；本次只启用这些指标，其余不要输出）：`,
    ontologyPromptFor(isAllMetrics(enabled) ? ALL_METRICS : normalizeEnabledMetrics(enabled)),
    '',
    `【本页文本】（图注/图例/单位/条件参考；图中数值请直接从图片读取，不要从文本猜）：`,
    cleanText(pageText || '').slice(0, 5000),
  ].join('\n');
}

function asStr(v, max = 300) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'string' ? v : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  s = s.trim();
  return s.length > max ? s.slice(0, max) : s;
}

function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const m = v.replace(/,/g, '').match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i);
    if (m) { const n = Number(m[0]); return Number.isFinite(n) ? n : null; }
  }
  return null;
}

function fmtX(x) {
  if (x === null || x === undefined) return '';
  const n = Number(x);
  if (Number.isFinite(n)) return String(n);
  return String(x);
}

function normFigureLabel(v, fallback) {
  const s = asStr(v, 40);
  const m = s.match(/(?:figure|fig\.?|图)\s*([0-9]{1,3}[a-z]?)/i);
  if (m) return `Figure ${m[1]}`;
  return fallback;
}

function fillPattern(pattern, legend, x) {
  let s = String(pattern || '').trim();
  if (!s) return '';
  return s
    .replace(/\{x\}/gi, fmtX(x))
    .replace(/\{legend\}/gi, legend || '')
    .replace(/\{series\}/gi, legend || '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*([/;])\s*/g, ' $1 ')
    .trim();
}

function pointsOf(series, fig) {
  const pts = [];
  const pushPoint = (x, y, extra = {}) => {
    const value = num(y);
    if (value === null) return;
    const xn = num(x);
    pts.push({ x: xn === null ? asStr(x, 60) : xn, value, ...extra });
  };
  if (Array.isArray(series.points)) {
    for (const p of series.points) {
      if (Array.isArray(p)) pushPoint(p[0], p[1]);
      else if (p && typeof p === 'object') {
        const extra = p.probe_condition && typeof p.probe_condition === 'object' && !Array.isArray(p.probe_condition) ? { probe_condition: p.probe_condition } : {};
        pushPoint(p.x ?? p.x_value ?? p[0], p.value ?? p.y ?? p.y_value ?? p[1], extra);
      }
    }
  } else if (Array.isArray(series.y) || Array.isArray(series.values)) {
    const ys = series.y || series.values;
    const xs = Array.isArray(series.x) ? series.x : (Array.isArray(fig.x_values) ? fig.x_values : []);
    ys.forEach((y, i) => pushPoint(xs[i] ?? i, y));
  }
  return pts;
}

function inferTemp(s) {
  const m = String(s || '').match(/(\d+(?:\.\d+)?)\s*(?:°|º)?\s*C\b/);
  return m ? Number(m[1]) : null;
}

// Figure/series-level probe conditions act as defaults for every plotted point; a point-level
// object (when the x axis varies a condition) overrides them.
function mergeRawProbe(...parts) {
  const out = {};
  let any = false;
  for (const part of parts) {
    if (part && typeof part === 'object' && !Array.isArray(part)) { Object.assign(out, part); any = true; }
  }
  return any ? out : null;
}


// Parse an axis multiplier such as "10^-4", "x10^-3", "1e-4", pure number, or unicode superscripts.
export function parseFigureScale(v) {
  if (v === null || v === undefined) return 1;
  if (typeof v === 'number') return Number.isFinite(v) && v !== 0 ? v : 1;
  let s = String(v).trim();
  if (!s) return 1;
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, (ch) => ({ '⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','⁻':'-','⁺':'+' }[ch]))
       .replace(/[×xX*·]/g, '').replace(/[−–—]/g, '-').replace(/\s+/g, '').replace(/[\^]/g, '^');
  let m = s.match(/^10\^?([+-]?\d+(?:\.\d+)?)$/);
  if (m) return Math.pow(10, Number(m[1]));
  m = s.match(/^1e([+-]?\d+)$/i);
  if (m) return Math.pow(10, Number(m[1]));
  const n = Number(s);
  return Number.isFinite(n) && n !== 0 ? n : 1;
}

// Extract a "× 10^-4"-style multiplier from an axis label if the model did not give y_scale.
function scaleFromAxisLabel(label) {
  const s = String(label || '').replace(/[−–—]/g, '-');
  const m = s.match(/[x×X*]\s*10\s*\^?\s*([+-]?\d+(?:\.\d+)?)/) || s.match(/10\s*\^?\s*([+-]?\d+(?:\.\d+)?)/);
  if (!m) return 1;
  const e = Number(m[1]);
  return Number.isFinite(e) && Math.abs(e) <= 12 ? Math.pow(10, e) : 1;
}

export function normFigureObservations(fig, fp, captionsByLabel, pageText, doc = null, enabled = null) {
  const out = [];
  if (!fig || typeof fig !== 'object') return out;
  const label = normFigureLabel(fig.figure ?? fig.label, fp.captions[0]?.label || 'Figure');
  const cap = captionsByLabel.get(label) || null;
  const propRaw = asStr(fig.property ?? fig.property_name, 80);
  // Only active core-performance metrics are emitted: probe/loop tack, 180°/90° peel,
  // failure time and displacement. Legacy/out-of-scope figure properties are skipped.
  const property = activeProperty(propRaw);
  if (!propRaw || !property) return out;
  if (!metricEnabled(property, enabled)) return out;
  const fam = propertyFamily(property);
  const unit = cleanText(asStr(fig.unit ?? fig.unit_original ?? fig.y_unit, 40)).replace(/\s+/g, ' ');
  const seriesList = Array.isArray(fig.series) ? fig.series : [];
  if (!seriesList.length) return out;
  const xLabel = asStr(fig.x_label, 80);
  const xUnit = asStr(fig.x_unit, 30);
  const peel = fam === 'peel';
  let angle = '';
  if (peel) {
    const a = asStr(fig.peel_angle, 20).replace(/°/g, '');
    if (/^(90|180)$/.test(a)) angle = a;
    else if (/^t[\s-]?peel$/i.test(a) || /^t$/i.test(a)) angle = 'T-peel';
    else if (/^peel_90/.test(property)) angle = '90';
    else if (/^peel_180/.test(property)) angle = '180';
    else if (property === 'peel_T') angle = 'T-peel';
  }
  const baseTemp = inferTemp(fig.condition);
  const scale = parseFigureScale(fig.y_scale ?? fig.y_axis_scale ?? fig.scale ?? '') !== 1
    ? parseFigureScale(fig.y_scale ?? fig.y_axis_scale ?? fig.scale ?? '')
    : scaleFromAxisLabel(fig.axis_label ?? fig.y_axis_label ?? '');
  for (const series of seriesList) {
    if (!series || typeof series !== 'object') continue;
    const legend = asStr(series.legend ?? series.name ?? series.label, 80);
    const pts = pointsOf(series, fig);
    const rawProbeBase = isProbeProperty(property) ? mergeRawProbe(fig.probe_condition, series.probe_condition) : null;
    const rawTestBase = !isProbeProperty(property) ? mergeRawProbe(fig.test_condition, series.test_condition) : null;
    const testBaseNorm = rawTestBase ? normalizeTestCondition(rawTestBase, { property, angle, fallbackTemperatureC: baseTemp, fallbackPage: fp.page }) : null;
    const pattern = asStr(series.sample_pattern, 160) || asStr(fig.sample_pattern, 160);
    const conditionBits = [];
    const cond = asStr(series.condition ?? fig.condition, 200);
    if (cond) conditionBits.push(cond);
    // Loop tack read from a force-only y axis (N, gf …): convert with the specimen width only
    // when a verbatim quote in the document states it; otherwise keep the 25 mm standard assumption.
    let widthInfo = { widthMm: null, note: '' };
    if (property === 'loop_tack' && inferDimension(unit) === 'force') {
      const widthSource = {};
      for (const k of ['specimen_width_mm', 'loop_tack_width_mm', 'loop_tack_specimen_width_mm', 'width_mm', 'width_evidence_quote', 'specimen_width_evidence_quote', 'width_quote', 'width_page', 'specimen_width_page']) {
        if (series[k] !== undefined && series[k] !== null && series[k] !== '') widthSource[k] = series[k];
        else if (fig[k] !== undefined && fig[k] !== null && fig[k] !== '') widthSource[k] = fig[k];
      }
      if (!widthSource.specimen_width_mm && testBaseNorm && testBaseNorm.loop_tack_specimen_width_mm !== null) {
        widthSource.specimen_width_mm = testBaseNorm.loop_tack_specimen_width_mm;
        widthSource.width_evidence_quote = testBaseNorm.condition_evidence_quote || '';
        widthSource.width_page = testBaseNorm.condition_evidence_page ?? fp.page;
      }
      const pages = doc && Array.isArray(doc.pages) && doc.pages.length ? doc.pages : [{ num: fp.page, text: pageText || '' }];
      widthInfo = resolveSpecimenWidth(widthSource, pages, fp.page);
    }
    const widthOpts = widthInfo.widthMm ? { widthMm: widthInfo.widthMm } : {};
    for (const p of pts) {
      const physicalValue = roundSig(p.value / scale, 6);
      const std = standardizeValue(property, physicalValue, unit, null, null, widthOpts);
      const pointTemp = num(fig.test_temperature_C) ?? baseTemp;
      const rawProbe = isProbeProperty(property) ? mergeRawProbe(rawProbeBase, p.probe_condition) : null;
      const probeCondition = rawProbe ? normalizeProbeCondition(rawProbe, { fallbackTemperatureC: pointTemp, fallbackPage: fp.page }) : null;
      const rawTest = !isProbeProperty(property) ? mergeRawProbe(rawTestBase, p.test_condition) : null;
      const testCondition = rawTest ? normalizeTestCondition(rawTest, { property, angle, fallbackTemperatureC: pointTemp, fallbackPage: fp.page }) : null;
      let sampleLabel = fillPattern(pattern, legend, p.x);
      if (!sampleLabel) sampleLabel = legend || `${label} x=${fmtX(p.x)}`;
      // When the x axis is a formulation variable (filler content, ratio …) and the
      // model's sample_pattern forgot {x}, fold x into the sample identity so different
      // compositions of the same series don't collapse into one sample.
      {
        const xs = [...new Set(pts.map((q) => fmtX(q.x)))];
        const condLikeX = /(rate|speed|temp|time|duration|freq|strain|angle|humid|cycle|load|pressure|thickness|gap|weight)/i.test(`${xLabel} ${xUnit}`);
        if (xs.length > 1 && xLabel && !/\{x\}/i.test(pattern) && !condLikeX) {
          sampleLabel = `${sampleLabel} @ ${xLabel} ${fmtX(p.x)}${xUnit ? ` ${xUnit}` : ''}`;
        }
      }
      const xInfo = xLabel ? `${xLabel}=${fmtX(p.x)}${xUnit ? ` ${xUnit}` : ''}` : '';
      const widthCond = widthInfo.widthMm && !/\b(?:width|wide)\b|宽/i.test(conditionBits.join(' ')) ? `loop tack specimen width ${widthInfo.widthMm} mm` : '';
      const condStr = [...conditionBits, widthCond, xInfo].filter(Boolean).join('; ').slice(0, 300);
      const notes = [
        `从 ${label}${fig.panel ? ` panel ${fig.panel}` : ''} 读取的图估点（系列 "${legend || '-'}"，x=${fmtX(p.x)}${xUnit ? ` ${xUnit}` : ''}）；误差棒/误差未恢复，读数为近似值，不能视为表格精确值`,
        scale !== 1 ? `y 轴倍率 ${fig.y_scale || '由轴标题识别'}：刻度原值 ${p.value} ÷ ${scale} = ${physicalValue}` : '',
        std.note || '',
        widthInfo.widthMm ? `环形初粘试样宽度 ${widthInfo.widthMm} mm 有原文逐字依据（p.${widthInfo.page}）：“${widthInfo.quote}”；按 力×25/宽度 换算为 N/25mm` : widthInfo.note || '',
        asStr(fig.notes, 150),
      ].filter(Boolean).join('; ');
      out.push({
        sample_label: sampleLabel,
        property,
        property_raw: propRaw,
        value_original: physicalValue,
        unit_original: unit,
        value_standard: std.value === null || std.value === undefined ? null : roundSig(std.value, 6),
        unit_standard: std.unit || '',
        peel_angle: angle,
        angle_basis: peel ? (angle ? '图注/属性' : '') : '',
        substrate: asStr(fig.substrate, 120),
        test_method: asStr(fig.test_method, 200),
        test_temperature_C: pointTemp,
        condition: condStr,
        data_level: 'figure',
        evidence: label,
        evidence_quote: cap ? cap.quote : asStr(fig.caption, 400),
        page: fp.page,
        notes,
        is_estimated: true,
        ...(probeCondition ? { probe_condition: probeCondition } : {}),
        ...(testCondition ? { test_condition: testCondition } : {}),
        _figure: true,
        _figure_label: label,
        _figure_kind: asStr(fig.chart_type, 30),
        _series: legend,
        _x: p.x,
        _chunkPages: [fp.page],
        _unitConverted: std.converted,
        _conversionNote: std.note || '',
      });
    }
  }
  return out;
}

// Run the figure-reading pass for one document. Returns normalised observations (not yet merged).
// Each caption is read from its own cropped, high-resolution chart image (axes and legend
// included); captions whose chart region cannot be located fall back to the whole page.
export async function extractFigureObservations({ doc, cfg, llm, log, sampleLabels = [], pageTextByPage = null, loopWidthClues = [], enabled = null }) {
  const started = Date.now();
  const report = { pages: 0, captions: 0, crops: 0, calls: 0, observations: 0, error: '' };
  const enabledList = normalizeEnabledMetrics(enabled ?? cfg.enabledMetrics);
  if (cfg.extractFigures === false || Number(cfg.figureMaxPages) === 0) return { observations: [], report };
  const figPages = findFigurePages(doc.pages);
  if (!figPages.length) {
    log(`[${doc.key}] 未发现图注，跳过读图`);
    return { observations: [], report };
  }
  const limited = figPages.slice(0, Math.max(1, Number(cfg.figureMaxPages) || 10));
  report.pages = limited.length;
  report.captions = limited.reduce((n, p) => n + p.captions.length, 0);
  const textByPage = pageTextByPage || new Map((doc.pages || []).map((p) => [p.num, p.text || '']));

  // 1) crop each caption's chart region
  const cropsByPage = new Map();
  try {
    const cropped = await renderFigureCrops(
      doc.file,
      limited.map((p) => ({ page: p.page, captions: p.captions.map((c) => ({ label: c.label })) })),
      cfg.figureScale,
    );
    for (const r of cropped) {
      cropsByPage.set(r.page, new Map((r.crops || []).filter((c) => c.png).map((c) => [c.label, c])));
    }
  } catch (err) {
    report.error = String(err?.message || err);
    log(`[${doc.key}] 图区裁剪失败，回退整页读图: ${report.error}`, 'warn');
  }
  let pageImgs = new Map();
  const pagesNeedingFull = limited.filter((fp) => {
    const cmap = cropsByPage.get(fp.page) || new Map();
    return fp.captions.some((c) => !cmap.get(c.label));
  });
  if (pagesNeedingFull.length) {
    try {
      const rendered = await renderPdfPages(doc.file, pagesNeedingFull.map((p) => p.page), cfg.figureScale);
      pageImgs = new Map(rendered.map((r) => [r.page, r]));
    } catch (err) {
      report.error = report.error || String(err?.message || err);
      log(`[${doc.key}] 整页渲染失败: ${String(err?.message || err)}`, 'warn');
    }
  }

  // 2) figure jobs per page. By default all cropped charts of one page are sent in ONE request
  // (figureBatch), cutting model calls on multi-figure pages; figureBatch=false keeps one request
  // per chart. Captions without a usable crop share one whole-page job.
  const jobs = [];
  const baseTokens = Math.max(1500, Number(cfg.figureMaxTokens) || 4000);
  const batchPages = cfg.figureBatch !== false;
  for (const fp of limited) {
    const cmap = cropsByPage.get(fp.page) || new Map();
    const allCaps = new Map(fp.captions.map((c) => [c.label, c]));
    const cropped = [];
    for (const cap of fp.captions) {
      const crop = cmap.get(cap.label);
      if (!crop) continue;
      report.crops++;
      cropped.push({
        cap,
        image: { data: crop.png, mediaType: 'image/png', name: `${doc.key}-p${fp.page}-${cap.label.replace(/[^A-Za-z0-9]+/g, '')}.png` },
        kind: crop.source || 'crop',
      });
    }
    if (cropped.length) {
      if (batchPages) {
        jobs.push({ page: fp.page, items: cropped, allowed: cropped.map((it) => it.cap.label), capsByLabel: allCaps, kind: 'batch' });
      } else {
        for (const it of cropped) {
          jobs.push({ page: fp.page, items: [it], allowed: [it.cap.label], capsByLabel: allCaps, kind: it.kind });
        }
      }
    }
    const missing = fp.captions.filter((c) => !cmap.get(c.label));
    if (missing.length) {
      const img = pageImgs.get(fp.page);
      if (!img) continue;
      jobs.push({
        page: fp.page,
        items: [{ cap: null, image: { data: img.png, mediaType: 'image/png', name: `${doc.key}-p${fp.page}.png` }, kind: 'page' }],
        allowed: missing.map((c) => c.label), capsByLabel: allCaps, kind: 'page', captionsForPrompt: missing,
      });
    }
  }
  report.calls = jobs.length;

  const results = await mapLimit(jobs, Math.max(1, Number(cfg.concurrency) || 3), async (job, i) => {
    const capsForPrompt = job.captionsForPrompt || job.items.map((it) => it.cap).filter(Boolean);
    const fpForPrompt = { page: job.page, captions: capsForPrompt };
    const tagNames = job.items.map((it) => (it.cap ? it.cap.label : '整页')).join('+');
    const label = `[${doc.key}] 读图 ${i + 1}/${jobs.length} p.${job.page} ${tagNames} (${job.kind})`;
    try {
      const n = job.items.length;
      let user = figureUser(doc, fpForPrompt, textByPage.get(job.page) || '', sampleLabels, loopWidthClues, enabledList);
      if (job.kind === 'batch' && n > 1) {
        const list = job.items.map((it, k) => `第 ${k + 1} 张 = ${it.cap.label}`).join('；');
        user += `\n\n【注意】本次按顺序提供该页中 ${n} 张数据图的局部放大裁剪图（每张图只含一张子图，坐标轴与图例已完整保留）：${list}。请逐张读取：第 k 张图里的点只归属于它对应的 figure；每张图里的所有 series 都要输出。不要输出本页未列出的图。`;
      } else if (job.kind !== 'page' && n === 1) {
        user += `\n\n【注意】本次只提供该页中 ${job.items[0].cap.label} 的局部放大裁剪图（仅包含这一张图，坐标轴与图例已完整保留）。请只读这一张图，只输出对应 figure=${job.items[0].cap.label} 的条目；本页其他图不在图中，不要输出。`;
      }
      const maxTokens = n <= 1 ? baseTokens : Math.min(16000, baseTokens + 1200 * (n - 1));
      const res = await llm.complete({
        system: figureSystemFor(enabledList),
        user,
        json: true,
        maxTokens,
        label,
        images: job.items.map((it) => it.image),
      });
      let text = res.text || '';
      let parsed = parseJsonLoose(text);
      if (!parsed) parsed = parseJsonLoose(salvageJsonText(text) || '');
      let figs = [];
      if (Array.isArray(parsed)) figs = parsed;
      else if (parsed && Array.isArray(parsed.figures)) figs = parsed.figures;
      else if (parsed && Array.isArray(parsed.items)) figs = parsed.items;
      if (!figs.length) {
        const head = String(text || '').replace(/\s+/g, ' ').slice(0, 180);
        log(`${label}: 返回中没有 figures 数组；原文开头: ${head}`, 'warn');
        return [];
      }
      const want = new Set(job.allowed);
      const obs = [];
      for (const fig of figs) {
        if (!fig || typeof fig !== 'object') continue;
        // Skip disabled properties before optional pixel digitization (the expensive local step).
        const figProperty = activeProperty(asStr(fig.property ?? fig.property_name, 80));
        if (figProperty && !metricEnabled(figProperty, enabledList)) {
          log(`${label}: 跳过已停用指标 ${figProperty}`, 'debug');
          continue;
        }
        const defaultLabel = job.items[0].cap ? job.items[0].cap.label : (capsForPrompt[0]?.label || 'Figure');
        if (!fig.figure && !fig.label && job.items.length === 1 && job.items[0].cap) fig.figure = job.items[0].cap.label;
        const fl = normFigureLabel(fig.figure ?? fig.label, defaultLabel);
        if (!want.has(fl)) { log(`${label}: 忽略非本图条目 ${fl}`, 'warn'); continue; }
        const item = job.items.find((it) => it.cap && it.cap.label === fl) || job.items[0];
        const fpSingle = { page: job.page, captions: [job.capsByLabel.get(fl) || item.cap || capsForPrompt[0]] };
        if (item.cap && item.image && item.image.data) {
          const dig = await refineFigureData(fig, item.image.data).catch(() => ({ applied: false }));
          if (dig.applied) {
            fig.notes = [asStr(fig.notes, 200), `已用像素坐标校准 ${dig.changed}/${dig.total} 个数据点（网格线标定 + 彩色标记识别）`].filter(Boolean).join('; ');
            log(`${label}: ${fl} 像素数字化校准 ${dig.changed}/${dig.total} 点`);
          } else if (process.env.PSA_FIG_DEBUG) {
            log(`${label}: ${fl} 未做像素校准: ${dig.reason}`, 'debug');
          }
        }
        obs.push(...normFigureObservations(fig, fpSingle, job.capsByLabel, textByPage.get(job.page) || '', doc, enabledList));
      }
      log(`${label}: 读到 ${figs.length} 图 → ${obs.length} 点`);
      return obs;
    } catch (err) {
      log(`${label} 失败: ${err?.message || err}`, 'warn');
      return { __error: err };
    }
  });
  const out = [];
  for (const r of results) {
    if (!r) continue;
    if (r.__error) { report.error = report.error || String(r.__error?.message || r.__error); doc.errors.push(`figure page: ${String(r.__error?.message || r.__error)}`); continue; }
    for (const o of r) out.push(o);
  }
  report.observations = out.length;
  log(`[${doc.key}] 读图完成：${report.pages} 页 / ${report.captions} 图注 / ${report.crops} 局部裁剪图 / ${report.calls} 次模型调用 → ${out.length} 个图估点，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return { observations: out, report };
}
