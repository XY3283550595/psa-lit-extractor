// Figure / chart data extraction: find figure-caption pages, render those pages to PNG,
// ask a vision-capable model to read each plotted data point, and normalise the result into
// the same observation shape as text/table observations (data_level='figure', is_estimated=true,
// evidence = the caption text found in the page's text layer, so it can be verified).
import fs from 'node:fs';
import { renderPdfPages, renderFigureCrops } from './pdf.js';
import { refineFigureData } from './digitize.js';
import { cleanText, parseJsonLoose, salvageJsonText, roundSig, mapLimit } from './util.js';
import { canonicalProperty, standardizeValue, PROPERTY_MAP, propertyFamily, ONTOLOGY_PROMPT } from './ontology.js';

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
5. unit 写 y 轴上的单位（去掉 ×10^k 部分），如 "N/m"、"N/25 mm"、"N/m²"、"N"、"kPa"、"min"、"h"、"°C"；points.value 是刻度原值。轴上写 "N/25mm" 时 unit 写 "N/25 mm"。
6. property 只能取【可用指标】中的 name。映射约定：
   - 90° 剥离强度 → peel_90；180° 剥离强度 → peel_180；T 型剥离（T-peel strength）→ peel_T；只写 “peel strength” 但图中标明 90°/180°/T 时按对应角度；确实没有角度才用 peel_N_m / peel_adhesion。
   - 环形初粘：y 轴单位是 N/m² 或 kPa（应力）→ loop_tack_stress；单位是 N 或 N/m（力/线力）→ loop_tack。
   - 剪切强度（N/m²、Pa）→ shear_strength；剪切/持粘失效时间 → shear_h / static_shear_h。
   - 其它选最贴切的 name。
7. series：每条曲线/每根柱/每个图例一个条目，图中【所有】图例/曲线都必须输出，不能只读其中一条。legend 照抄图例文字（如 "60 μm"、"THA 0.0"、"BPO 2 phr"）；无图例的单系列用 ""。points：{"x": 数值, "value": 数值}；x 是横轴该点的数值（如 1、2、3 phr 或 0.1/0.5/1.0/3.0 wt.%），横轴每个刻度/类别都要给每个系列一个点；横轴是类别或无数字意义时按顺序用 0,1,2,... 并在 x_label 说明。
8. sample_pattern：每个数据点对应样品标签的模板，可用占位符 {x}（该点 x 值）与 {legend}（该系列 legend）。例：BPO 含量系列 + 60/120 μm 膜厚 → "ENR25/EPDM 60/40; BPO {x} phr; {legend}"；THA 改性系列 + 填料量 → "THA {legend} / {x} wt.%"。
   若一个系列的所有点都是同一根样品（x 变化只是测试条件，如测试速率 testing rate、温度、时间），把 sample_pattern 放到 series 级（如 "{legend}"），并把 x 连同名称、单位写进 condition（如 "testing rate {x} cm/min"）；不要把测试条件塞进 sample_pattern。
   若【已有样品标签】里有对应标签，让展开后的字符串与其写法完全一致（含空格与单位）。
9. peel 类填 peel_angle（"90"、"180"、"T-peel"）；页面/图注明确给出基材时填 substrate（如 "PET/PET"、"glass plate"、"stainless steel"），否则留空。series.condition 写该系列的条件（如 "coating thickness 60 μm"）。
10. 一个图里有多个不同指标的子图/双 y 轴时，按 (figure, panel) 拆成多个条目（panel 为 1、2…）。
11. 没有数据图时返回 {"figures": []}。
12. 只输出 JSON，不要 markdown 代码块或解释。结构：
{"figures":[{"figure":"Figure 3","panel":1,"caption":"...","property":"peel_T","unit":"N/m","y_scale":"","axis_label":"Peel strength (N/m)","y_min":0,"y_max":180,"y_step":20,"peel_angle":"T-peel","substrate":"PET/PET","test_method":"","x_label":"Benzoyl peroxide content","x_unit":"phr","sample_pattern":"ENR25/EPDM 60/40; BPO {x} phr; {legend}","series":[{"legend":"60 μm","condition":"coating thickness 60 μm","sample_pattern":"","points":[{"x":1,"value":106.0}]}]}]}`;

function figureUser(doc, fp, pageText, sampleLabels) {
  const caps = fp.captions.map((c) => `- ${c.label}: ${c.quote}`).join('\n');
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
    '',
    `【可用指标】（property 必须取以下 name 之一）：`,
    ONTOLOGY_PROMPT,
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
  const pushPoint = (x, y) => {
    const value = num(y);
    if (value === null) return;
    const xn = num(x);
    pts.push({ x: xn === null ? asStr(x, 60) : xn, value });
  };
  if (Array.isArray(series.points)) {
    for (const p of series.points) {
      if (Array.isArray(p)) pushPoint(p[0], p[1]);
      else if (p && typeof p === 'object') pushPoint(p.x ?? p.x_value ?? p[0], p.value ?? p.y ?? p.y_value ?? p[1]);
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

export function normFigureObservations(fig, fp, captionsByLabel, pageText) {
  const out = [];
  if (!fig || typeof fig !== 'object') return out;
  const label = normFigureLabel(fig.figure ?? fig.label, fp.captions[0]?.label || 'Figure');
  const cap = captionsByLabel.get(label) || null;
  const propRaw = asStr(fig.property ?? fig.property_name, 80);
  const property = canonicalProperty(propRaw);
  if (!propRaw || !PROPERTY_MAP.has(property)) return out;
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
    const pattern = asStr(series.sample_pattern, 160) || asStr(fig.sample_pattern, 160);
    const conditionBits = [];
    const cond = asStr(series.condition ?? fig.condition, 200);
    if (cond) conditionBits.push(cond);
    for (const p of pts) {
      const physicalValue = roundSig(p.value / scale, 6);
      const std = standardizeValue(property, physicalValue, unit, null, null);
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
      const condStr = [...conditionBits, xInfo].filter(Boolean).join('; ').slice(0, 300);
      const notes = [
        `从 ${label}${fig.panel ? ` panel ${fig.panel}` : ''} 读取的图估点（系列 "${legend || '-'}"，x=${fmtX(p.x)}${xUnit ? ` ${xUnit}` : ''}）；误差棒/误差未恢复，读数为近似值，不能视为表格精确值`,
        scale !== 1 ? `y 轴倍率 ${fig.y_scale || '由轴标题识别'}：刻度原值 ${p.value} ÷ ${scale} = ${physicalValue}` : '',
        std.note || '',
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
        test_temperature_C: num(fig.test_temperature_C) ?? baseTemp,
        condition: condStr,
        data_level: 'figure',
        evidence: label,
        evidence_quote: cap ? cap.quote : asStr(fig.caption, 400),
        page: fp.page,
        notes,
        is_estimated: true,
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
export async function extractFigureObservations({ doc, cfg, llm, log, sampleLabels = [], pageTextByPage = null }) {
  const started = Date.now();
  const report = { pages: 0, captions: 0, crops: 0, calls: 0, observations: 0, error: '' };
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
      let user = figureUser(doc, fpForPrompt, textByPage.get(job.page) || '', sampleLabels);
      if (job.kind === 'batch' && n > 1) {
        const list = job.items.map((it, k) => `第 ${k + 1} 张 = ${it.cap.label}`).join('；');
        user += `\n\n【注意】本次按顺序提供该页中 ${n} 张数据图的局部放大裁剪图（每张图只含一张子图，坐标轴与图例已完整保留）：${list}。请逐张读取：第 k 张图里的点只归属于它对应的 figure；每张图里的所有 series 都要输出。不要输出本页未列出的图。`;
      } else if (job.kind !== 'page' && n === 1) {
        user += `\n\n【注意】本次只提供该页中 ${job.items[0].cap.label} 的局部放大裁剪图（仅包含这一张图，坐标轴与图例已完整保留）。请只读这一张图，只输出对应 figure=${job.items[0].cap.label} 的条目；本页其他图不在图中，不要输出。`;
      }
      const maxTokens = n <= 1 ? baseTokens : Math.min(16000, baseTokens + 1200 * (n - 1));
      const res = await llm.complete({
        system: FIGURE_SYSTEM,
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
        obs.push(...normFigureObservations(fig, fpSingle, job.capsByLabel, textByPage.get(job.page) || ''));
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
