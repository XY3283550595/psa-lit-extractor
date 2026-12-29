// Plugin configuration schema (rendered by dsh-settings) and live-read helper.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { ALL_METRICS, normalizeEnabledMetrics } from './metrics.js';
import { ALL_FORMULATION_ASPECTS, normalizeEnabledFormulationAspects } from './formulation_scope.js';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();

// Optional per-machine defaults, never committed to git. Copy
// local.defaults.example.json to local.defaults.json and fill in your own paths
// to avoid entering them in the Settings UI (or set them there instead).
function loadLocalDefaults() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'local.defaults.json'), 'utf8'));
    const out = {};
    for (const k of ['zoteroDataDir', 'pdfDir', 'outputDir', 'groundTruthDir']) {
      if (raw && typeof raw[k] === 'string') out[k] = raw[k];
    }
    return out;
  } catch { return {}; }
}
const LOCAL_DEFAULTS = loadLocalDefaults();
const DEFAULT_ZOTERO_DIR = LOCAL_DEFAULTS.zoteroDataDir || path.join(HOME, 'Zotero');
const DEFAULT_PDF_DIR = LOCAL_DEFAULTS.pdfDir || path.join(HOME, 'Downloads');
const DEFAULT_OUTPUT_DIR = LOCAL_DEFAULTS.outputDir || path.join(HOME, 'psa_extract_out');
const DEFAULT_GROUND_TRUTH_DIR = LOCAL_DEFAULTS.groundTruthDir || '';

// Resolve schemastery from the profile (the plugin checkout has no node_modules of its own).
async function loadZ() {
  const profile = process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
  const candidates = [
    '@deepseek-ai/schemastery',
    pathToFileURL(path.join(profile, 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.mjs')).href,
  ];
  const errors = [];
  for (const spec of candidates) {
    try {
      const mod = await import(spec);
      const z = mod?.default ?? mod;
      if (z && typeof z.object === 'function') return z;
    } catch (err) { errors.push(`${spec}: ${err?.message || err}`); }
  }
  throw new Error(`无法加载 @deepseek-ai/schemastery: ${errors.join(' | ')}`);
}
const z = await loadZ();

export const Config = z.object({
  enabledMetrics: z.array(z.string()).default([...ALL_METRICS])
    .description('本次允许抽取的性能指标（初粘力 / 粘接力 / 内聚力，共 9 项：探针初粘应力/力、环形初粘、滚球初粘滚动距离/最大球号、180°/90° 剥离、持粘失效时间/规定时间位移）。可在侧栏「压敏胶指标」快捷入口或插件详情页勾选保存；旧批次与 ML 数据集不会被改写。')
    .volatile(),
  enabledFormulationAspects: z.array(z.string()).default([...ALL_FORMULATION_ASPECTS])
    .description('本次允许抽取的配方条件：配方组分（components）/ 工艺步骤（process_steps）/ 配方性质（formulation_context，含固含量、黏度、pH、Tg 等）。默认全开，可全部关闭做纯性能抽取；关闭项不进入提示与结果，样品标签与测试条件原文仍保留用于性能关联。')
    .volatile(),
  reviewEnabled: z.boolean().default(true)
    .description('抽取后自动复核（默认开启）：新抽取完成后自动写入本地证据库，把每条观测的原文锚点重新定位到 PDF 文本层并生成复核统计。关闭后仅跳过本次自动复核，不改变抽取内容、观测值或导出文件；仍可手动调用 psa_evidence。可在侧栏「压敏胶指标」或插件详情页的前端开关中修改。')
    .volatile(),
  apiKey: z.string().default('')
    .description('DeepSeek API Key（以 sk- 开头）。留空时若 llmBackend=auto 会改用当前对话所用的模型（不消耗 API Key）；也可用环境变量 DEEPSEEK_API_KEY。')
    .volatile(),
  apiBase: z.string().default('https://api.deepseek.com')
    .description('DeepSeek API 地址。一般保持 https://api.deepseek.com（也可用兼容 OpenAI 格式的中转地址）。')
    .volatile(),
  model: z.string().default('deepseek-chat')
    .description('抽取用模型名。deepseek-chat 质量与价格均衡、支持 JSON 模式；长论文场景推荐使用。')
    .volatile(),
  llmBackend: z.union(['auto', 'api', 'harness']).default('auto')
    .description('调用模型的方式：auto=有 API Key 就直连 DeepSeek，否则用当前对话的模型；api=强制直连；harness=强制用当前对话模型（不花钱但走对话额度）。')
    .volatile(),
  harnessProvider: z.string().default('')
    .description('harness 方式的模型提供商（留空 = 跟随当前对话模型）。一般不用填。')
    .volatile(),
  harnessModel: z.string().default('')
    .description('harness 方式的模型名（留空 = 跟随当前对话模型）。一般不用填。')
    .volatile(),
  zoteroDataDir: z.string().default(DEFAULT_ZOTERO_DIR)
    .description('Zotero 数据目录（含 zotero.sqlite 与 storage/）。默认 ~/Zotero；用其他库时改成对应目录。')
    .volatile(),
  pdfDir: z.string().default(DEFAULT_PDF_DIR)
    .description('没有 Zotero 附件时，从这个目录（递归）扫描 PDF 文献。默认 ~/Downloads。')
    .volatile(),
  outputDir: z.string().default(DEFAULT_OUTPUT_DIR)
    .description('抽取结果输出目录（每次抽取生成独立批次文件：CSV / Excel / JSON / SQLite）。默认 ~/psa_extract_out。')
    .volatile(),
  groundTruthDir: z.string().default(DEFAULT_GROUND_TRUTH_DIR)
    .description('回测用金标准目录（含 PSA_全量整合_样品配方主表.csv 与 PSA_全量整合_性能观测主表.csv）。默认空，做回测前需指定。')
    .volatile(),
  chunkChars: z.natural().min(1500).max(30000).default(7000)
    .description('性能观测抽取时每段正文的字符数上限（按页切分）。越小越稳但调用次数越多；默认 7000（实测调到 10000 会让表格密集的文献触发 max-tokens 截断重试，反而更慢）。')
    .volatile(),
  sampleChunkChars: z.natural().min(10000).max(120000).default(60000)
    .description('样品配方抽取时单次送入模型的最大字符数；超过则分块抽取。默认 60000。')
    .volatile(),
  concurrency: z.natural().min(1).max(8).default(3)
    .description('同时向模型发送的请求数（1-8）。默认 3；遇到限流可降到 1-2。')
    .volatile(),
  docConcurrency: z.natural().min(1).max(8).default(2)
    .description('同时抽取的文献篇数（1-8）。默认 2；单篇内部仍按 concurrency 并发请求，总请求数约为两者乘积，遇到限流请调小。')
    .volatile(),
  cache: z.boolean().default(true)
    .description('抽取结果缓存。同一 PDF、同一模型与同一组解析参数再次抽取时直接复用上次结果，不再调用模型；默认开启。缓存放在输出目录的 .psa_cache 下，不改变抽取质量。')
    .volatile(),
  maxTextChars: z.natural().min(20000).max(400000).default(160000)
    .description('单篇 PDF 最多抽取的字符数（从第 1 页起截断）；默认 160000，通常足够覆盖正文与附表。')
    .volatile(),
  maxDocs: z.natural().min(0).max(10000).default(0)
    .description('一次最多抽取多少篇文献；0 = 不限制。')
    .volatile(),
  temperature: z.number().min(0).max(1).default(0.1)
    .description('模型采样温度。抽取任务建议保持 0.1（更稳定、少发挥）。')
    .volatile(),
  maxOutputTokens: z.natural().min(1000).max(32000).default(8000)
    .description('单次模型输出的 token 上限。表格很多时可加到 12000；默认 8000。')
    .volatile(),
  timeoutMs: z.natural().min(10000).max(600000).default(180000)
    .description('单次模型请求的超时（毫秒）。默认 180000（3 分钟）。')
    .volatile(),
  retries: z.natural().min(0).max(5).default(2)
    .description('模型请求失败后的重试次数。默认 2。')
    .volatile(),
  extractFigures: z.boolean().default(true)
    .description('是否读取数据图（曲线图/柱状图/散点图）中的数值并写入观测（data_level=figure，is_estimated=true，证据=图注原文）。需要模型支持图片输入（harness 跟随当前多模态模型即可）；false 则跳过读图。')
    .volatile(),
  figureBatch: z.boolean().default(true)
    .description('同一页上的多张数据图合并为一次读图请求（减少调用次数、提速）；默认开启。关闭后每张图单独请求（旧行为）。')
    .volatile(),
  skipBackMatter: z.boolean().default(true)
    .description('分块前跳过参考文献、致谢等文末内容（不送进抽取模型，减少无效调用；只对分块生效，证据核验仍使用全文）；默认开启。')
    .volatile(),
  figureMaxPages: z.natural().min(0).max(60).default(10)
    .description('每篇文献最多读取多少个含图注页面（从前往后取）。0 = 不读图。默认 10。')
    .volatile(),
  figureScale: z.number().min(1).max(4).default(2.2)
    .description('含图页面渲染成 PNG 的缩放倍率（越大越清晰、上传字节越多）。默认 2.2。')
    .volatile(),
  figureMaxTokens: z.natural().min(1500).max(16000).default(4000)
    .description('单页读图时模型输出的 token 上限。默认 4000；图中数据点很多时可加到 8000。')
    .volatile(),
});

export const DEFAULTS = {
  enabledMetrics: [...ALL_METRICS],
  enabledFormulationAspects: [...ALL_FORMULATION_ASPECTS],
  reviewEnabled: true,
  apiKey: '', apiBase: 'https://api.deepseek.com', model: 'deepseek-chat', llmBackend: 'auto',
  harnessProvider: '', harnessModel: '', zoteroDataDir: DEFAULT_ZOTERO_DIR, pdfDir: DEFAULT_PDF_DIR,
  outputDir: DEFAULT_OUTPUT_DIR, groundTruthDir: DEFAULT_GROUND_TRUTH_DIR,
  chunkChars: 4500, sampleChunkChars: 40000, concurrency: 4, docConcurrency: 2, cache: true, maxTextChars: 200000, maxDocs: 0,
  temperature: 0.1, maxOutputTokens: 16000, timeoutMs: 300000, retries: 2,
  extractFigures: true, figureBatch: true, skipBackMatter: true, figureMaxPages: 10, figureScale: 2.2, figureMaxTokens: 6000,
};

export function unwrap(value) {
  if (value && typeof value === 'object' && typeof value.get === 'function') {
    try { return value.get(); } catch { return undefined; }
  }
  return value;
}

// Local extraction-quality tuning. The host injects old schema defaults into
// `section`, which otherwise override DEFAULTS; apply the tuned values last.
export const EXTRACTION_TUNING = {
  chunkChars: 4500, sampleChunkChars: 40000, concurrency: 4, docConcurrency: 2,
  maxTextChars: 200000, maxOutputTokens: 16000, timeoutMs: 300000, retries: 2,
  figureMaxTokens: 6000,
};

export function readConfig(section = {}) {
  const out = {};
  for (const key of Object.keys(DEFAULTS)) {
    const raw = unwrap(section?.[key]);
    out[key] = raw === undefined || raw === null ? DEFAULTS[key] : raw;
  }
  for (const key of ['chunkChars', 'sampleChunkChars', 'concurrency', 'docConcurrency', 'maxTextChars', 'maxDocs', 'maxOutputTokens', 'timeoutMs', 'retries', 'figureMaxPages', 'figureScale', 'figureMaxTokens']) {
    const n = Number(out[key]);
    out[key] = Number.isFinite(n) ? n : DEFAULTS[key];
  }
  out.temperature = Number.isFinite(Number(out.temperature)) ? Number(out.temperature) : DEFAULTS.temperature;
  out.enabledMetrics = normalizeEnabledMetrics(out.enabledMetrics);
  out.enabledFormulationAspects = normalizeEnabledFormulationAspects(out.enabledFormulationAspects);
  out.reviewEnabled = out.reviewEnabled !== false && out.reviewEnabled !== 'false';
  Object.assign(out, EXTRACTION_TUNING);
  return out;
}
