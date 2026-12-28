// DSH host plugin: PSA (pressure-sensitive adhesive) literature data extractor.
// Registers model-visible tools: psa_library / psa_extract / psa_status / psa_audit / psa_backtest / psa_export / psa_dataset / psa_schema.
import fs from 'node:fs';
import path from 'node:path';
import { Config, readConfig } from './src/config.js';
import { ALL_METRICS } from './src/metrics.js';
import { ALL_FORMULATION_ASPECTS, formulationAspectsPayload } from './src/formulation_scope.js';
import { registerMetricsRoute, METRICS_ROUTE_PATH } from './src/settings.js';
import { batchId, reserveExtractionDir, makeLogger, fmtDate, BUILD_MARK, PLUGIN_VERSION } from './src/util.js';
import { createLlm } from './src/llm.js';
import { readPdfPages } from './src/pdf.js';
import { AUDIT_SCHEMA_VERSION, AUDIT_GATES, EVIDENCE_LEDGER_COLUMNS } from './src/audit.js';
import {
  listLibrary, discoverDocs, runExtraction, readProgress,
} from './src/extract.js';
import { writeBatchFiles, writeJsonAtomic, SAMPLE_COLUMNS, OBSERVATION_COLUMNS, DOC_COLUMNS, BATCH_FILES } from './src/export.js';
import { PROPERTIES, ONTOLOGY_PROMPT } from './src/ontology.js';
import { resolveBatchDir, findBatchDirs, runBacktest, loadGold, normalizeDoi } from './src/backtest.js';
import { PROBE_CONDITION_COLUMNS, PROBE_PROPERTIES, PROBE_SHAPES } from './src/probe.js';
import { COMPONENT_COLUMNS, COMPONENT_ROLES, COMPONENT_NORMALIZATION_COLUMNS } from './src/formulation.js';
import { TEST_CONDITION_COLUMNS, TEST_TYPES } from './src/conditions.js';
import {
  PROCESS_STEP_COLUMNS, PROCESS_STEP_TYPES, FORMULATION_CONTEXT_COLUMNS,
  PROCESS_NUMERIC_FIELDS, PROCESS_STEP_UNITS, FORMULATION_CONTEXT_PROPERTIES, FORMULATION_CONTEXT_UNITS,
  FORMULATION_CONTEXT_NUMERIC_PROPERTIES,
} from './src/context.js';
import { writeDataset, DATASET_SCHEMA_VERSION, DATASET_COLUMNS_BY_FILE, DEFAULT_RATIOS } from './src/dataset.js';

export const name = 'psa-lit-extractor';
export const inject = ['tools'];
export { Config };

const GUIDANCE = [
  '本机已安装压敏胶文献数据抽取插件 psa-lit-extractor（本地插件）。能力：从文本型 PDF 英文期刊正文与支撑信息（SI）中抽取压敏胶样品配方/工艺与核心性能数值观测，每格附原文证据与页码，输出独立的批次表（CSV / Excel / JSON / SQLite），并可对已有金标准库做回测。当前抽取范围为三类核心性能（v0.10.0 起共 9 项）：初粘力=探针初粘 probe_tack（应力 Pa）/ probe_tack_N（力 N）、环形初粘 loop_tack（统一 N/25mm）、滚球初粘滚动距离 rolling_ball_tack（统一 mm，球在胶面停止前的距离，越小初粘越好，保留原数值方向）与最大球号 rolling_ball_number（有序正等级，标准单位 dimensionless）；粘接力=180°/90° 剥离 peel_180 / peel_90（统一 N/mm）；内聚力=失效时间 holding_time（统一 min）与规定时间内位移 holding_displacement（统一 mm）。其余性能不作为新抽取观测输出，旧批次与金标准的历史指标仍可回测，旧名 tack_ball 归并为 rolling_ball_number。',
  '探针初粘附加测试条件：每条 probe_tack / probe_tack_N 观测旁可带结构化的 probe_conditions 记录（探针材质/形状/直径mm/面积mm²、接触力N、接触压力kPa、接触时间s、分离速度mm/s、测试温度°C 及原文证据页码），输出到 probe_conditions.csv 与 Excel 的“探针测试条件”工作表；该表是解释初粘力差异的协变量，不改变初粘力主值、不参与回测。',
  '统一测试条件（2026-12-25 起，v0.7.0）：新增按测试类型组织的 test_conditions 宽表（一行一条观测），与每条观测按 observation_id 一对一；test_type 分为 probe_tack（探针初粘，同 probe_conditions 投影）、loop_tack（环形初粘宽度/接触面积/接触时间/分离速度等）、rolling_ball（滚球初粘，钢球直径 mm/质量 g/斜面倾角 deg/助跑距离 mm 等协变量）、peel（角度/速度/停留时间/试样宽度等）、static_shear（持粘载荷/搭接宽度/长度/面积/停留时间/测试时长等），另含温度、湿度、方法、原文证据与 condition_evidence_verified。输出 test_conditions.csv、Excel「测试条件」工作表、SQLite test_conditions 表；未报告留空，不改变主观测值。',
  '结构化工艺与配方上下文（v0.7.1）：样品抽取新增 process_steps（按实际顺序的工艺步骤：step_type、operation、temperature_C、time_s、heating_rate_C_min、pressure_kPa、relative_humidity_pct、uv_dose_mJ_cm2、uv_wavelength_nm、coating_speed_m_min、coating_thickness_um、atmosphere，仅原文明确报告时填数值并换算为固定单位，否则空）和 formulation_context（配方状态/特性：property 取 solids_content/viscosity/ph/appearance/density/mixing_ratio/neutralization_degree/molecular_weight/acid_value/hydroxyl_value/glass_transition_temperature_C/other；value_text 保留原文值，value_numeric 仅在单一明确数值且单位可规范化时填写，unit 为规范单位，basis 为原文依据）。每条带 evidence_quote/evidence_page/evidence_verified，抽取后逐字核验。输出 process_steps.csv、formulation_context.csv，以及 Excel「工艺步骤」「配方上下文」工作表和 SQLite 同名表；samples.csv 增加 process_step_count / formulation_context_count；老批次对应 CSV 只有表头，不从自由文本猜造。',
  '配方与性能关联（2026-12-25 起）：samples 增加结构化配方组分数及 components_json，并另出 components.csv（一行一个组分：name/role/amount_value/amount_text/unit/basis/note；v0.11.0 起另含派生归一化列 normalized_fraction/normalization_type/normalization_group/normalization_status/normalization_note）。原始 amount_value/amount_text/unit/basis 保留不改；normalized_fraction 仅对同一样品、同一计量单位族且同一 basis 的数值组分计算为组内占比（0–1，组内合计为 1），不跨单位族/基准、不补造缺失、不对缺量/负值/零合计归一，也不把非组成单位当成份额或强行补足 100%。normalization_status：complete=该组覆盖样品全部结构化组分；partial=仅归一其中一组；not_normalizable=未归一（占比留空，原因见 normalization_note）。样品编号采用批次内短号 F001…（配方抽取建立的样品）与 U001…（仅由性能观测标签自动补建的样品）。性能观测优先按标签精确/别名确定性匹配，剩余描述性标签才由模型结合配方与上下文对齐；observations 保留 sample_label_original 与 link_status（exact/alias/llm_matched/auto_created）。',
  '跨批次机器学习数据集（v0.7.0；v0.7.1 增加结构化工艺/配方上下文；v0.11.0 为 schema 1.2 增加组分归一化列）：psa_dataset 扫描同一输出目录下多个已完成批次，按文档身份选最新成功抽取并去重，生成稳定内容哈希 ID（doc_uid/sample_uid/obs_uid/group_id，以及组分的 component_uid、工艺步骤的 step_uid、配方上下文的 context_uid）与防泄漏切分：同一文档或共享完全相同结构化配方的文档处于同一连通组，整组只进入 train/val/test 之一。输出 dataset.csv、train/val/test.csv、samples.csv、components.csv、process_steps.csv、formulation_context.csv、documents.csv、splits.csv、schema.json、manifest.json、dataset_report.md（schema 1.2）；默认输出到 <outputDir>/ml_dataset。process_steps / formulation_context 为样品级长表，通过 sample_uid 关联 samples/dataset，并带 group_id 与 split。components.csv 与 samples.components_json 带 normalized_fraction / normalization_type / normalization_group / normalization_status / normalization_note；旧批次在构建时按同一确定性规则在内存派生，不回写原批次；component_uid 与配方指纹只用原始组分内容，分组归属不因归一化列改变。默认保留读图估值（is_estimated=true/quality_flag=figure_read），只排除论文模型预测（quality_flag 含 model_predicted）；includeEstimated=true 可纳入模型预测。',
  '工具：psa_library（查看 Zotero 库、PDF 目录与金标准现状）、psa_extract（开始抽取；默认等待完成，wait=false 可后台跑）、psa_status（查看批次进度/结果）、psa_backtest（按 DOI+指标族+单位+条件+数值容差对金标准回测，报告命中率）、psa_export（重新生成批次文件）、psa_dataset（跨批次构建 ML 数据集并做防泄漏切分）、psa_schema（字段与指标本体说明）。',
  '抓取范围前端（v0.8.0 性能指标，v0.8.2 配方条件）：DSH 侧栏底部的「压敏胶指标」快捷入口（设置/账号区旁，折叠侧栏时显示图标，点击后打开「压敏胶抓取设置」）会弹出紧凑设置面板；也可从 DSH 插件详情页的「压敏胶抓取指标」卡片设置。两处都可按初粘力 / 粘接力 / 内聚力勾选允许抽取的 9 项性能指标（初粘力下新增滚球初粘·滚动距离与滚球初粘·最大球号，配置项 enabledMetrics，至少启用 1 项），并新增按「配方条件」组勾选配方组分 components、工艺步骤 process_steps、配方性质 formulation_context（固含量、黏度、pH、Tg 等，配置项 enabledFormulationAspects，默认三项全开，可全关做纯性能抽取）。保存后仅对下一次新抽取生效：已启用的性能和配方条件才进入模型提示与结果校验/导出，关闭的配方方面不会被抽出，也不会由标签自动补建；样品标签、体系、测试条件与基材等关联信息仍保留。已有批次、ML 数据集与历史缓存不会被改写，但当前启用范围参与缓存键，切换范围后不会误用其他范围的缓存；回测与 psa_dataset 也不按当前开关筛减历史数据。psa_extract 与 psa_status 会显示当次实际启用的性能指标与配方条件范围。',
  '典型流程：用户说“从文献里抽数据/抽取压敏胶配方性能”时，先用 psa_library 确认是否有可用 PDF，再用 psa_extract；长任务可 wait=false 后用 psa_status 轮询。抽取完成后按需 psa_backtest。数据只写入输出目录的独立新批次，不改 Zotero、现有库或金标准。',
  '版本标注（v0.6.1 起）：输出会记录抽取所用插件版本号——result.json 顶层 pluginVersion/buildMark，documents.csv / docs/*.json / SQLite documents 表的 plugin_version，报告头部及 Excel「说明」工作表；旧批次重新导出时不伪造版本。',
  '证据与一致性审计（v0.9.0，借鉴 ThermoML agentic framework 的分级证据门控与来源 ID 思路）：每次新抽取与 psa_export 会在原有 evidence_verified 之外生成 evidence_ledger.csv（逐条主张：观测、探针条件、统一条件、工艺步骤、配方上下文）、audit_report.json、audit_report.md，并在 result.json.audit / 报告概览中给出 pass / pass_with_warnings / review_required。deterministic 检查包括引文在页文本中重定位、数字是否字面出现（换算/派生量仅告警）、ID/每观测恰一条件/样品计数/正数等引用与一致性、平头圆柱面积 A=πd²/4 与压力-力、搭接面积=宽×长。它只是词法/结构审计，不判断语义真值或实验有效性；无页文本（旧批次/缓存）时标为 stored_flags_only/not_rechecked，不冒充重新核对原文。psa_audit 可对已有批次重新审计：本地原 PDF 仍可用时重读页文本；缺失时保留已有完整审计或降级为存储标记复查。审计不修改观测值、金标准、历史批次或 ML 数据集。',
  '工具新增 psa_audit（对批次做证据与一致性审计；校验引文、数字字面、ID/计数与探针/搭接几何）。审计结论不是科学正确性的证明；pass_with_warnings 建议人工抽检，review_required 先处理错误。',
  '滚球初粘（v0.10.0）：初粘力下新增两项独立指标——rolling_ball_tack 为球在胶面停止前滚过的距离（统一 mm；反向指标，数值越小初粘越好，保持原方向，不取倒数），rolling_ball_number 为最大可粘球号（有序等级，value_standard 保留正球号数值，unit_standard=dimensionless）；后者兼容旧名 tack_ball/旧金标准球号回测，但不与滚动距离、钢球直径、探针/环形初粘混配。原文须明确是水平胶面滚球法；钢球直径/质量、斜面倾角、释放点到胶面的助跑距离等写入 test_conditions（test_type=rolling_ball）的 rolling_ball_diameter_mm / rolling_ball_mass_g / rolling_ball_incline_angle_deg / rolling_ball_runup_distance_mm，仅作解释协变量，不改变主值、不参与回测。滚动距离支持长度单位换算，最大球号仅接受正球号及等级标签/无量纲/空单位，带长度单位的球号或直径不会被当成球号；看不清等级/方向/口径时留空。可在初粘力组内单项启停，旧批次不改写。',
  '配方组分归一化（v0.11.0）：components.csv / Excel「配方组分」/ SQLite components / samples.components_json / ML 数据集 components 增加派生列 normalized_fraction（组内占比，0–1）、normalization_type、normalization_group、normalization_status、normalization_note。按同一样品、同一计量单位族（wt% / mol% / vol% / % / ratio / phr / phm / parts 各自独立；mass、volume、mole 各自族内换算）且同一规范化 basis 分组；仅当组内所有成员都有有限非负数值、成员至少 2 个且合计 > 0 才归一。complete=组覆盖样品全部结构化组分；partial=仅归一其中一组，样品还有其他组分未纳入；not_normalizable=占比留空，原因见 note。原始 amount_value/amount_text/unit/basis 不改，不跨单位族/基准；当量(eq)等非组成单位不归一，ratio 仅在自身 group 内取相对份额、不与质量/摩尔/百分比混合；不补造缺失、不强制补足 100%。新抽取在 assignIds 时派生并存储；psa_export 与 psa_dataset 对旧批次按同一规则派生（旧批次文件默认不被改写，重新导出时才写出派生列）；归一化不改变观测值、金标准、回测或配方分组。',
  '输出目录（v0.11.1）：每次抽取都在输出目录下新建一个以本地抽取开始时间命名的独立文件夹，格式 <YYYYMMDD-HHMMSS>，如同一秒内多次启动或同名目录已存在则追加 -2、-3…；每次抽取都新建目录，不复用旧结果。batchId 仍是逻辑批次号（默认 NB-YYYYMMDD-HHMMSS，可自定义），xlsx/sqlite 仍以 batchId 命名（位于时间目录内）；psa_status / psa_export / psa_backtest / psa_audit / psa_dataset 可按逻辑 batchId、latest 或批次目录路径定位，旧版 outputDir/<batchId>/ 批次目录保持兼容、不被改写。',
  'v1 限制：不识别图片型扫描件（无文字层）；中文/专利仅尽力支持。模型调用按插件配置（DeepSeek API Key 或当前对话模型）。',
].join('\n');

const EMPTY_SCHEMA = { type: 'object', additionalProperties: true };

function formatEnabledMetrics(enabled) {
  if (!Array.isArray(enabled)) return '未记录（旧批次）';
  const known = ALL_METRICS.filter((name) => enabled.includes(name));
  if (known.length === ALL_METRICS.length) return `全部 ${known.length} 项`;
  return `${known.length}/${ALL_METRICS.length} 项：${known.length ? known.join(', ') : '无'}`;
}

function formatEnabledFormulationAspects(enabled) {
  if (!Array.isArray(enabled)) return '未记录（旧批次）';
  const known = ALL_FORMULATION_ASPECTS.filter((name) => enabled.includes(name));
  const labels = { components: '配方组分', process_steps: '工艺步骤', formulation_context: '配方性质' };
  if (known.length === ALL_FORMULATION_ASPECTS.length) return `全部 ${known.length} 项（${known.map((n) => labels[n]).join('、')}）`;
  return `${known.length}/${ALL_FORMULATION_ASPECTS.length} 项：${known.length ? known.map((n) => labels[n]).join('、') : '无（仅性能抽取）'}`;
}

function renderText(lines) {
  return [{ type: 'text', text: Array.isArray(lines) ? lines.join('\n') : String(lines ?? '') }];
}

function batchFilesSummary(batchDir, batch = '') {
  let bid = String(batch || '');
  if (!bid) {
    for (const f of ['result.json', 'progress.json']) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(batchDir, f), 'utf8'));
        if (meta?.batchId) { bid = String(meta.batchId); break; }
      } catch { /* try next */ }
    }
  }
  if (!bid) bid = path.basename(batchDir);
  return {
    dir: path.resolve(batchDir),
    samples: path.join(batchDir, BATCH_FILES.samples),
    components: path.join(batchDir, BATCH_FILES.components),
    processSteps: path.join(batchDir, BATCH_FILES.processSteps),
    formulationContext: path.join(batchDir, BATCH_FILES.formulationContext),
    observations: path.join(batchDir, BATCH_FILES.observations),
    testConditions: path.join(batchDir, BATCH_FILES.testConditions),
    documents: path.join(batchDir, BATCH_FILES.documents),
    xlsx: path.join(batchDir, BATCH_FILES.xlsx(bid)),
    sqlite: path.join(batchDir, BATCH_FILES.sqlite(bid)),
    report: path.join(batchDir, BATCH_FILES.report),
    json: path.join(batchDir, BATCH_FILES.json),
    probeConditions: path.join(batchDir, BATCH_FILES.probeConditions),
  };
}

function renderExtractResult(value) {
  if (value.error) return renderText(`psa_extract failed: ${value.error}${value.batchDir ? `\n批次目录: ${value.batchDir}` : ''}`);
  if (value.started) return renderText(`已在后台开始抽取。\nbatch: ${value.batchId}\n批次目录: ${value.batchDir}\n下一步: 用 psa_status（batch=${value.batchId}）查看进度；完成后用 psa_backtest（batch=${value.batchId}）回测。`);
  const L = [];
  L.push(`抽取完成：${value.batchId}`);
  L.push(`插件版本: ${value.pluginVersion || '—'}`);
  if (value.enabledMetrics) L.push(`启用指标: ${formatEnabledMetrics(value.enabledMetrics)}`);
  if (value.enabledFormulationAspects) L.push(`启用配方条件: ${formatEnabledFormulationAspects(value.enabledFormulationAspects)}`);
  L.push(`批次目录: ${value.batchDir}`);
  L.push(`样品: ${value.counts?.samples ?? value.samples?.length ?? 0}；观测: ${value.counts?.observations ?? value.observations?.length ?? 0}`);
  if (value.counts?.components !== undefined) L.push(`结构化配方组分: ${value.counts?.components ?? 0} 条（见 components.csv / “配方组分”工作表）`);
  if (value.counts?.normalizedComponents !== undefined) L.push(`已归一化组分: ${value.counts.normalizedComponents} / ${value.counts.components ?? 0} 条（complete 组 ${value.counts.completeNormalizationGroups ?? 0}，partial 组 ${value.counts.partialNormalizationGroups ?? 0}；见 normalization_status / normalization_note）`);
  if (value.counts?.processSteps !== undefined) L.push(`结构化工艺步骤: ${value.counts?.processSteps ?? 0} 条（见 process_steps.csv / “工艺步骤”工作表）`);
  if (value.counts?.formulationContext !== undefined) L.push(`结构化配方上下文: ${value.counts?.formulationContext ?? 0} 条（见 formulation_context.csv / “配方上下文”工作表）`);
  L.push(`模型调用: ${value.llm?.calls ?? 0} 次；后端: ${value.llm?.lastBackend || '—'}；token: prompt ${value.llm?.promptTokens ?? 0} / completion ${value.llm?.completionTokens ?? 0}`);
  if (value.cache?.enabled) L.push(`缓存: 命中 ${value.cache.hits ?? 0} / 共 ${(value.cache.hits ?? 0) + (value.cache.misses ?? 0)} 篇（未命中 ${value.cache.misses ?? 0} 篇实际调用模型）`);
  if (value.counts?.probeConditions !== undefined) L.push(`探针初粘条件记录: ${value.counts?.probeConditions ?? 0} 条（探针初粘观测 ${value.counts?.probeObservations ?? 0} 条；均在 probe_conditions.csv / “探针测试条件”工作表）`);
  if (value.counts?.testConditions !== undefined) L.push(`统一测试条件记录: ${value.counts?.testConditions ?? 0} 条（见 test_conditions.csv / “测试条件”工作表）`);
  if (value.errors?.length) L.push(`失败/告警: ${value.errors.length} 条：${value.errors.slice(0, 5).join(' | ')}`);
  if (value.files) {
    L.push(`文件: ${Object.values(value.files).join(' | ')}`);
  }
  L.push('请人工抽查 evidence_quote；每次抽取都是独立新批次，不写回原库。');
  return renderText(L);
}

function buildExtractTool(ctx, getCfg) {
  return {
    name: 'psa_extract',
    description: 'Extract PSA samples (formulation/process), structured formulation components (name/role/amount/unit/basis), structured process steps (process_steps: step_type/operation/temperature_C/time_s/heating_rate_C_min/pressure_kPa/relative_humidity_pct/uv_dose_mJ_cm2/uv_wavelength_nm/coating_speed_m_min/coating_thickness_um/atmosphere, numeric only when clearly reported and unit-normalizable) and formulation context (formulation_context: property/value_text/value_numeric/unit/basis for solids_content/viscosity/ph/appearance/density/mixing_ratio/neutralization_degree/molecular_weight/acid_value/hydroxyl_value/glass_transition_temperature_C/other) into process_steps.csv, formulation_context.csv and dedicated Excel sheets, plus numeric property observations from local PDF literature into an independent batch (CSV/Excel/JSON/SQLite), with evidence quote + page per value. Every run creates its own new folder named by local extraction start time (YYYYMMDD-HHMMSS, with -2, -3… on same-second collisions) under outputDir; batchId remains the logical batch label and xlsx/sqlite file names still use it. Outputs are stamped with the extracting plugin version (result.json pluginVersion, documents plugin_version, report and Excel notes). Samples use short batch-local IDs (F001… for formulation samples, U001… for observation-only auto-created samples); observations keep sample_label_original and link_status. Test-condition covariates are captured in a unified test_conditions table (probe_tack / loop_tack / rolling_ball / peel / static_shear: temperature, humidity, speed, dwell, width/area, ball diameter/mass/incline/run-up, static load etc., with evidence), exported as test_conditions.csv and a dedicated Excel sheet; probe_conditions.csv remains as the probe-specific view. Conditions do not replace main property values. Extraction scope is controlled by plugin config: enabledMetrics selects the core performance metrics (at least one), and enabledFormulationAspects independently enables components, process_steps and/or formulation_context (all enabled by default; an empty list means performance-only extraction). Both scopes are set in the sidebar quick panel or plugin-detail front-end card; only enabled metrics and formulation aspects are prompted and allowed in outputs and in the cache key, while sample labels, systems and raw test conditions remain available for linking. Formulation scope changes do not modify existing batches or ML datasets. Default waits for completion; set wait=false for a long run, then poll psa_status. Args: paths[] (explicit PDF files or folders), dirs[] (folders scanned recursively for PDFs), source (auto|zotero|pdf_dir), doi, tag, limit, outputDir, batchId, backend (auto|api|harness), model, concurrency, docConcurrency (documents processed in parallel, default 2), cache (reuse earlier extraction of the same PDF+model+params, default true), wait. Local inputs (paths/dirs) skip Zotero discovery and identify DOI/title/year from the PDF itself.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Optional explicit PDF file paths, or folders (scanned recursively for PDFs); overrides library discovery.' },
        dirs: { type: 'array', items: { type: 'string' }, description: 'Optional local folders scanned recursively for PDFs (e.g. a Downloads folder or a folder of downloaded papers). Can be combined with paths; when either is given, Zotero/pdfDir discovery is skipped.' },
        source: { type: 'string', enum: ['auto', 'zotero', 'pdf_dir'], description: 'Where to discover PDFs. Default auto: Zotero attachments first, then pdfDir. Ignored when paths or dirs are given.' },
        doi: { type: 'string', description: 'Restrict by DOI (or DOI substring/title substring).' },
        tag: { type: 'string', description: 'Restrict by title/file/DOI substring.' },
        limit: { type: 'integer', description: 'Max documents this run (overrides cfg.maxDocs).' },
        outputDir: { type: 'string', description: 'Base output directory; each run creates a fresh YYYYMMDD-HHMMSS timestamp folder inside it. Default from plugin config.' },
        batchId: { type: 'string', description: 'Optional logical batch id (alphanumeric, ., -, _) recorded in metadata and used for xlsx/sqlite names; it does not name the folder. Default NB-YYYYMMDD-HHMMSS.' },
        backend: { type: 'string', enum: ['auto', 'api', 'harness'], description: 'Override llmBackend for this run.' },
        model: { type: 'string', description: 'Override model name for this run (API mode).' },
        concurrency: { type: 'integer', description: 'Parallel model requests 1-8.' },
        docConcurrency: { type: 'integer', description: 'Documents extracted in parallel 1-8 (default from plugin config, 2). Total in-flight requests is roughly docConcurrency × concurrency.' },
        cache: { type: 'boolean', description: 'Reuse a cached extraction of the same PDF, model and parsing parameters instead of calling the model again (default true). Pass false to force a fresh extraction.' },
        wait: { type: 'boolean', description: 'true/false. false returns immediately and runs in background.' },
        figures: { type: 'boolean', description: 'Read data points from charts/figures via page rendering + a vision model (default: plugin config extractFigures). Set false to skip figure extraction.' },
        overwrite: { type: 'boolean', description: 'Deprecated and ignored: every extraction now creates a new timestamp-named folder, so an existing batchId/result is never overwritten.' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => renderExtractResult(v) },
    timeoutMs: 3600000,
    async execute(args = {}) {
      const base = getCfg();
      const cfg = { ...base };
      let bid = '';
      let batchDir = '';
      try {
        if (args.figures !== undefined) cfg.extractFigures = args.figures === true;
        if (args.backend) cfg.llmBackend = String(args.backend);
        if (args.model) cfg.model = String(args.model);
        if (args.concurrency !== undefined) cfg.concurrency = Math.max(1, Math.min(8, Number(args.concurrency) || 3));
        if (args.docConcurrency !== undefined) cfg.docConcurrency = Math.max(1, Math.min(8, Number(args.docConcurrency) || 2));
        if (args.limit !== undefined && args.limit !== null && args.limit !== '') cfg.maxDocs = Math.max(0, Number(args.limit) || 0);
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const startedDate = new Date();
        bid = args.batchId && /^[A-Za-z0-9._-]+$/.test(String(args.batchId)) ? String(args.batchId) : batchId(startedDate);
        const log = makeLogger();
        const llm = createLlm(ctx, cfg, log);
        const runArgs = {
          paths: Array.isArray(args.paths) ? args.paths : [],
          dirs: Array.isArray(args.dirs) ? args.dirs : [],
          source: args.source || 'auto',
          doi: args.doi || '',
          tag: args.tag || '',
          limit: cfg.maxDocs || 0,
          docConcurrency: cfg.docConcurrency,
          cache: args.cache !== false && cfg.cache !== false,
          outputDir,
          _llm: llm,
        };
        if (!cfg.apiKey && !process.env.DEEPSEEK_API_KEY && cfg.llmBackend === 'api') {
          return { error: 'llmBackend=api 但未配置 DeepSeek API Key（在插件设置里填写 apiKey，或设置环境变量 DEEPSEEK_API_KEY，或 backend=harness）。', batchId: bid };
        }
        // v0.11.1: reserve a fresh extraction-time folder for every run. batchId is only a logical
        // label, so reusing the same batchId (or overwrite=true) never reopens or overwrites old output.
        batchDir = reserveExtractionDir(outputDir, startedDate);
        const runKey = path.resolve(batchDir);
        const promise = runExtraction({ cfg, args: runArgs, log, batchOverride: bid, batchDirOverride: batchDir })
          .then((res) => { activeRuns.delete(runKey); return res; })
          .catch((err) => {
            activeRuns.delete(runKey);
            const msg = String(err?.message || err);
            try {
              writeJsonAtomic(path.join(batchDir, 'progress.json'), {
                batchId: bid, batchDir, pluginVersion: PLUGIN_VERSION, status: 'failed', stage: 'error', message: msg, error: msg, updatedAt: fmtDate(),
              });
            } catch { /* non-fatal */ }
            log(`批次 ${bid} 失败: ${msg}`, 'error');
            throw err;
          });
        activeRuns.set(runKey, promise);
        promise.catch(() => { /* handled by await or background */ });
        if (args.wait === false) {
          return {
            started: true, batchId: bid, batchDir, status: 'running',
            pluginVersion: PLUGIN_VERSION,
            enabledMetrics: [...cfg.enabledMetrics],
            enabledFormulationAspects: [...cfg.enabledFormulationAspects],
            message: `抽取已在后台开始。用 psa_status（batch=${bid}）查看进度；完成后用 psa_backtest（batch=${bid}）回测。`,
          };
        }
        const res = await promise;
        return {
          batchId: bid, batchDir, status: 'done',
          pluginVersion: res.pluginVersion || PLUGIN_VERSION,
          enabledMetrics: res.config?.enabledMetrics || [...cfg.enabledMetrics],
          enabledFormulationAspects: res.config?.enabledFormulationAspects || [...cfg.enabledFormulationAspects],
          counts: res.counts, llm: res.llm, errors: res.errors || [], cache: res.cache || null,
          files: batchFilesSummary(batchDir, res.batchId || bid),
          summary: { docs: (res.docs || []).length, samples: res.samples?.length ?? 0, observations: res.observations?.length ?? 0 },
        };
      } catch (err) {
        return { error: String(err?.message || err), batchId: bid, batchDir: batchDir || undefined };
      }
    },
  };
}

const activeRuns = new Map();

function buildStatusTool(getCfg) {
  return {
    name: 'psa_status',
    description: 'Show extraction progress/result for a batch, or list recent batches. Each run is stored in a YYYYMMDD-HHMMSS folder; batch accepts the logical batch id, a timestamp folder name, "latest", or a batch directory path. Args: batch, outputDir.',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Batch id, "latest", or absolute batch dir. Default latest.' },
        outputDir: { type: 'string', description: 'Base output directory override.' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_status: ${v.error}`);
      const L = [];
      L.push(`batch: ${v.batchId} (${v.batchDir})`);
      L.push(`运行中: ${v.running ? '是' : '否'}`);
      const p = v.progress || {};
      L.push(`进度: status=${p.status || '—'} stage=${p.stage || '—'} done=${p.done ?? '—'}/${p.total ?? '—'} ${p.message || ''}`);
      if (v.result) L.push(`结果: ${v.result.status} | 文档 ${v.result.docs} | 样品 ${v.result.samples} | 结构化配方组分 ${v.result.components ?? '—'} | 观测 ${v.result.observations} | 测试条件 ${v.result.testConditions ?? '—'} | 探针条件 ${v.result.probeConditions ?? '—'} | 失败 ${v.result.errors} | 用时 ${v.result.durationMs ? Math.round(v.result.durationMs / 1000) + 's' : '—'}`);
      if (v.result && !v.result.error) L.push(`插件版本: ${v.result.pluginVersion || '未记录（旧批次）'}`);
      if (v.result && !v.result.error) L.push(`启用指标: ${formatEnabledMetrics(v.result.enabledMetrics)}`);
      if (v.result && !v.result.error) L.push(`启用配方条件: ${formatEnabledFormulationAspects(v.result.enabledFormulationAspects)}`);
      if (v.files) L.push(`文件: ${v.files.xlsx} | ${v.files.observations}`);
      if (v.recent?.length) {
        L.push('最近批次:');
        for (const r of v.recent) {
          const folder = r.batchDir ? path.basename(r.batchDir) : '';
          const where = folder && folder !== r.batchId ? ` [${folder}]` : '';
          L.push(`  ${r.batchId}${where}  ${r.status || '?'}  样品 ${r.samples ?? '?'} / 观测 ${r.observations ?? '?'}  ${r.updatedAt || ''}`);
        }
      }
      return renderText(L);
    } },
    timeoutMs: 120000,
    async execute(args = {}) {
      try {
        const cfg = getCfg();
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const batchDir = resolveBatchDir(outputDir, args.batch || 'latest');
        const progress = readProgress(batchDir);
        const resultFile = path.join(batchDir, 'result.json');
        let result = null;
        if (fs.existsSync(resultFile)) {
          try {
            const r = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
            result = {
              batchId: r.batchId || '', status: r.status || '', docs: r.docs?.length ?? 0, samples: r.samples?.length ?? 0,
              components: r.components?.length ?? r.samples?.reduce?.((n, s) => n + (Number(s.component_count) || 0), 0) ?? 0,
              processSteps: Array.isArray(r.processSteps) ? r.processSteps.length : (r.samples || []).reduce((n, s) => n + (Array.isArray(s.process_steps) ? s.process_steps.length : 0), 0),
              formulationContext: Array.isArray(r.formulationContext) ? r.formulationContext.length : (r.samples || []).reduce((n, s) => n + (Array.isArray(s.formulation_context) ? s.formulation_context.length : 0), 0),
              observations: r.observations?.length ?? 0, errors: r.errors?.length ?? 0, durationMs: r.durationMs || 0,
              probeConditions: Array.isArray(r.probeConditions) ? r.probeConditions.length : (r.observations || []).filter((o) => o.probe_condition).length,
              testConditions: Array.isArray(r.testConditions) ? r.testConditions.length : (r.observations || []).length,
              llm: r.llm || null, finishedAt: r.finishedAt || '',
              pluginVersion: r.pluginVersion || '',
              buildMark: r.buildMark || '',
              enabledMetrics: Array.isArray(r.config?.enabledMetrics) ? r.config.enabledMetrics : null,
              enabledFormulationAspects: Array.isArray(r.config?.enabledFormulationAspects) ? r.config.enabledFormulationAspects : null,
            };
          } catch (err) { result = { error: String(err?.message || err) }; }
        }
        const bid = progress?.batchId || result?.batchId || path.basename(batchDir);
        const recent = findBatchDirs(outputDir).slice(0, 10).map((d) => {
          let r = null;
          try { r = JSON.parse(fs.readFileSync(path.join(d, 'result.json'), 'utf8')); } catch { /* ignore */ }
          let p = null;
          try { p = JSON.parse(fs.readFileSync(path.join(d, 'progress.json'), 'utf8')); } catch { /* ignore */ }
          return {
            batchId: r?.batchId || p?.batchId || path.basename(d),
            batchDir: d,
            status: p?.status || r?.status || '',
            samples: r?.samples?.length ?? null,
            observations: r?.observations?.length ?? null,
            updatedAt: p?.updatedAt || r?.finishedAt || '',
          };
        });
        return { batchId: bid, batchDir, running: activeRuns.has(path.resolve(batchDir)), progress, result, recent, files: batchFilesSummary(batchDir, bid) };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildLibraryTool(getCfg) {
  return {
    name: 'psa_library',
    description: 'Inspect the literature sources available to the extractor: Zotero library, PDF directory, and the gold-standard library used for backtests. Args (all optional overrides): zoteroDataDir, pdfDir, groundTruthDir.',
    parameters: {
      type: 'object',
      properties: {
        zoteroDataDir: { type: 'string' },
        pdfDir: { type: 'string' },
        groundTruthDir: { type: 'string' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_library: ${v.error}`);
      const L = [];
      L.push(`Zotero: ${v.library?.zotero?.ok ? `${v.library.zotero.items} 条，${v.library.zotero.itemsWithPdf} 条有 PDF，共 ${v.library.zotero.pdfCount} 个附件` : '不可用: ' + (v.library?.zotero?.error || '')}  (${v.library?.zotero?.dataDir})`);
      L.push(`PDF 目录: ${v.library?.pdfDir?.ok ? `${v.library.pdfDir.count} 个 PDF` : '不可用: ' + (v.library?.pdfDir?.error || '')}  (${v.library?.pdfDir?.dir})`);
      if (v.gold?.error) L.push(`金标准: 不可用 (${v.gold.error})`);
      else if (v.gold) L.push(`金标准: ${v.gold.observations} 条观测 / ${v.gold.samples} 个样品 / ${v.gold.dois.length} 篇文献 (${v.gold.dir})`);
      L.push(`可抽取文档预览: ${v.docsPreview?.length || 0} 篇`);
      for (const d of (v.docsPreview || []).slice(0, 15)) L.push(`  - ${d.title} | ${d.doi || '无 DOI'} | ${d.file}`);
      if (v.hint) L.push(v.hint);
      return renderText(L);
    } },
    timeoutMs: 180000,
    async execute(args = {}) {
      try {
        const cfg = { ...getCfg() };
        for (const k of ['zoteroDataDir', 'pdfDir', 'groundTruthDir']) if (args[k]) cfg[k] = String(args[k]);
        const lib = await listLibrary(cfg);
        let gold = null;
        try {
          const g = loadGold(cfg.groundTruthDir);
          const dois = [...new Set(g.observations.map((o) => normalizeDoi(o.doi)).filter(Boolean))];
          gold = { dir: g.dir, observations: g.observations.length, samples: g.samples.length, dois };
        } catch (err) {
          gold = { dir: cfg.groundTruthDir, error: String(err?.message || err) };
        }
        let docs = [];
        try { docs = (await discoverDocs(cfg, { limit: 20 })).map((d) => ({ title: d.title, doi: d.doi, file: d.file, source: d.source })); } catch { /* ignore */ }
        const total = (lib.zotero?.pdfCount || 0) + (lib.pdfDir?.count || 0);
        return {
          library: lib,
          gold,
          docsPreview: docs,
          hint: total ? '可用 psa_extract 开始抽取：不传 paths 时自动从 Zotero/PDF 目录发现文档；可先用 doi/tag/limit 限定范围。' : '未发现可抽取的 PDF。请把 PDF 放入配置的 pdfDir（或 Zotero 附件），或用 paths 直接指定 PDF 路径。',
          config: { zoteroDataDir: cfg.zoteroDataDir, pdfDir: cfg.pdfDir, outputDir: cfg.outputDir, groundTruthDir: cfg.groundTruthDir, llmBackend: cfg.llmBackend, model: cfg.model, hasApiKey: !!(cfg.apiKey || process.env.DEEPSEEK_API_KEY) },
        };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildBacktestTool(getCfg) {
  return {
    name: 'psa_backtest',
    description: 'Backtest an extraction batch against the gold-standard library. Matching: same DOI + property family + unit + peel angle/substrate + tack test type + numeric tolerance (default rel 2%, abs 0.01), one-to-one greedy. Reports hit rate overall/by property/by DOI, misses, and files (backtest_report.json/.md, backtest_matches.csv). Args: batch (default latest), groundTruthDir, relTol, absTol, all.',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Batch id, "latest", or absolute batch dir.' },
        outputDir: { type: 'string' },
        groundTruthDir: { type: 'string', description: 'Override gold-standard directory.' },
        relTol: { type: 'number', description: 'Relative tolerance, default 0.02 (2%).' },
        absTol: { type: 'number', description: 'Absolute tolerance, default 0.01.' },
        all: { type: 'boolean', description: 'Use all gold observations instead of only the batch DOIs.' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_backtest: ${v.error}`);
      const s = v.summary || {};
      const L = [];
      L.push(`回测 ${v.batchId}: 命中 ${s.matched}/${s.goldValid} = ${(100 * (s.hitRateValid || 0)).toFixed(1)}%（有效口径）；全部口径 ${(100 * (s.hitRateAll || 0)).toFixed(1)}%；剔除非物理负值 ${s.excludedNonPhysical}`);
      L.push(`抽取: ${s.oursObservations} 观测 / ${s.oursSamples} 样品；证据核验率 ${(100 * (s.oursEvidenceVerifiedRate || 0)).toFixed(1)}%；样品级命中 ${s.goldSamplesHit}/${s.goldSamples}`);
      for (const row of (s.byProperty || [])) L.push(`  ${row.family}: ${row.matched}/${row.valid} = ${(100 * (row.hitRateValid || 0)).toFixed(1)}% (金标准 ${row.gold}, 我方 ${row.ours})`);
      for (const row of (s.byDoi || [])) L.push(`  ${row.doi}: ${row.matched}/${row.valid} = ${(100 * (row.hitRateValid || 0)).toFixed(1)}%`);
      if (s.misses?.length) {
        L.push(`未命中 ${s.misses.length} 条:`);
        for (const m of s.misses.slice(0, 20)) L.push(`  - ${m.gold_sample_label} ${m.property} = ${m.value_standard} ${m.unit_standard} (${m.reason})`);
      }
      for (const n of (v.notes || [])) L.push(`注: ${n}`);
      if (v.files) L.push(`文件: ${v.files.json} | ${v.files.markdown} | ${v.files.matches}`);
      return renderText(L);
    } },
    timeoutMs: 300000,
    async execute(args = {}) {
      try {
        const cfg = getCfg();
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const batchDir = resolveBatchDir(outputDir, args.batch || 'latest');
        const rep = runBacktest({
          batchDir,
          groundTruthDir: args.groundTruthDir || cfg.groundTruthDir,
          relTol: args.relTol, absTol: args.absTol, all: args.all === true, write: true,
        });
        return {
          batchId: rep.batchId, batchDir, summary: rep.summary, notes: rep.notes,
          errors: rep.errors, files: rep.files,
        };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildExportTool(getCfg) {
  return {
    name: 'psa_export',
    description: 'Regenerate the batch files (CSV / Excel / JSON / SQLite / report) from a batch result.json, including samples.csv, components.csv, process_steps.csv (structured process steps), formulation_context.csv (structured formulation state/properties), unified test_conditions.csv (all test types) and probe_conditions.csv (probe-specific view); corresponding Excel sheets are written. Args: batch (default latest), outputDir.',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Batch id, "latest", or absolute batch dir.' },
        outputDir: { type: 'string' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_export: ${v.error}`);
      return renderText(`已重新导出 ${v.batchId}: 样品 ${v.counts?.samples ?? 0}，配方组分 ${v.counts?.components ?? 0}（已归一化 ${v.counts?.normalizedComponents ?? 0}），工艺步骤 ${v.counts?.processSteps ?? 0}，配方上下文 ${v.counts?.formulationContext ?? 0}，观测 ${v.counts?.observations ?? 0}，测试条件 ${v.counts?.testConditions ?? 0}，探针条件 ${v.counts?.probeConditions ?? 0}\n${Object.values(v.files || {}).join('\n')}`);
    } },
    timeoutMs: 120000,
    async execute(args = {}) {
      try {
        const cfg = getCfg();
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const batchDir = resolveBatchDir(outputDir, args.batch || 'latest');
        const file = path.join(batchDir, 'result.json');
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        const { files, counts } = writeBatchFiles(batchDir, r, makeLogger());
        r.files = files;
        r.counts = counts;
        writeJsonAtomic(file, r);
        const rid = r.batchId || path.basename(batchDir);
        return { batchId: rid, batchDir, counts, files: batchFilesSummary(batchDir, rid) };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildDatasetTool(getCfg) {
  return {
    name: 'psa_dataset',
    description: 'Build a cross-batch, leakage-aware ML-ready dataset from completed extraction batches under outputDir. Selects the latest successful extraction per document identity, deduplicates, assigns stable content-hash IDs (doc_uid/sample_uid/obs_uid/group_id, plus component_uid/step_uid/context_uid) and splits whole connected groups (same document, or documents sharing an identical structured formulation signature) into train/val/test so no document/sample/recipe leaks across splits. Writes schema 1.2 files: dataset.csv, train.csv, val.csv, test.csv, samples.csv, components.csv, process_steps.csv (sample-level process steps with numeric fields and evidence), formulation_context.csv (sample-level formulation properties/state with numeric fields and evidence), documents.csv, splits.csv, schema.json, manifest.json and dataset_report.md into outDir (default <outputDir>/ml_dataset). v0.11.0 adds derived formulation-component normalization columns to components.csv and samples.components_json: normalized_fraction, normalization_type, normalization_group, normalization_status, normalization_note (same-sample, same additive unit family and same basis groups; raw amounts preserved; not_normalizable rows have empty fraction; old batches are normalized deterministically in memory without modifying source batches). Process-step and context tables carry sample_uid/doc_uid/group_id/split and join to samples/dataset on sample_uid. Does not modify any batch or gold library. Keeps experimental figure-read values (is_estimated=true, quality_flag=figure_read) and excludes only paper model predictions by default. Args: outputDir, outDir, batches[] (optional batch ids), seed (default 42), trainRatio/valRatio/testRatio (default 0.8/0.1/0.1), includeEstimated (default false; true also includes paper model predictions/theory).',
    parameters: {
      type: 'object',
      properties: {
        outputDir: { type: 'string', description: 'Base output directory containing completed batches; defaults to plugin config outputDir.' },
        outDir: { type: 'string', description: 'Dataset output directory; default <outputDir>/ml_dataset.' },
        batches: { type: 'array', items: { type: 'string' }, description: 'Optional subset of batch ids/absolute batch dirs to include.' },
        seed: { type: 'number', description: 'Deterministic split seed (default 42).' },
        trainRatio: { type: 'number', description: 'Train ratio (default 0.8).' },
        valRatio: { type: 'number', description: 'Validation ratio (default 0.1).' },
        testRatio: { type: 'number', description: 'Test ratio (default 0.1).' },
        includeEstimated: { type: 'boolean', description: 'Include paper model predictions/theory (quality_flag contains model_predicted); default false. Figure-read estimates are kept regardless.' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_dataset: ${v.error}`);
      const L = [];
      L.push(`数据集已生成: ${v.outDir}`);
      L.push(`观测 ${v.counts?.observations ?? 0} | 样品 ${v.counts?.samples ?? 0} | 文献 ${v.counts?.documents ?? 0} | 分组 ${v.counts?.groups ?? 0} | 组分 ${v.counts?.components ?? 0} | 工艺步骤 ${v.counts?.processSteps ?? 0} | 配方上下文 ${v.counts?.formulationContext ?? 0}`);
      L.push(`切分: train ${v.splits?.train?.observations ?? 0} 观测 / ${v.splits?.train?.groups ?? 0} 组；val ${v.splits?.val?.observations ?? 0} / ${v.splits?.val?.groups ?? 0} 组；test ${v.splits?.test?.observations ?? 0} / ${v.splits?.test?.groups ?? 0} 组`);
      if (v.properties) L.push(`性能分布: ${Object.entries(v.properties).map(([k, x]) => `${k} ${x.total}`).join('；')}`);
      if (v.warnings?.length) L.push(`警告: ${v.warnings.join(' | ')}`);
      L.push(`文件: ${(v.files || []).map((f) => path.join(v.outDir, f)).join(' | ')}`);
      return renderText(L);
    } },
    timeoutMs: 300000,
    async execute(args = {}) {
      try {
        const cfg = getCfg();
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const outDir = args.outDir ? path.resolve(String(args.outDir)) : path.join(outputDir, 'ml_dataset');
        return writeDataset({
          outputDir, outDir, batchIds: args.batches, seed: args.seed,
          trainRatio: args.trainRatio, valRatio: args.valRatio, testRatio: args.testRatio,
          includeEstimated: !!args.includeEstimated, pluginVersion: PLUGIN_VERSION,
        });
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildAuditTool(getCfg) {
  return {
    name: 'psa_audit',
    description: 'Run the deterministic evidence and consistency audit for a completed extraction batch and refresh evidence_ledger.csv, audit_report.json and audit_report.md. When the original local PDFs are still readable, page text is re-read to relocate each stored quotation and check whether numeric targets appear literally in the quote; otherwise stored flags are rechecked and the report is explicitly marked as not rechecked (never presented as a fresh page audit). Checks reference/count integrity, one test-condition row per observation, positive numeric conditions, flat-cylindrical probe area A=πd²/4 and force/pressure consistency, and lap area=width×length. Gates: pass / pass_with_warnings / review_required. This is a lexical/structural audit, not a semantic truth or experiment-validity judge; it does not alter extracted values, gold standards, existing ML datasets or Zotero. Args: batch (default latest), outputDir.',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Batch id, "latest", or absolute batch dir.' },
        outputDir: { type: 'string' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_audit: ${v.error}`);
      const a = v.audit || {};
      const s = a.summary || {};
      return renderText([
        `批次 ${v.batchId} 证据与一致性审计：${s.gate || '未知'}（错误 ${s.errors ?? 0}，告警 ${s.warnings ?? 0}）`,
        `依据：${a.basis || ''}；重新读取页文本的文档 ${v.pagesRechecked}/${v.documentsInBatch}。`,
        `台账 ${s.ledgerRows ?? 0} 条：pass ${s.claims?.pass ?? 0} / warn ${s.claims?.warn ?? 0} / fail ${s.claims?.fail ?? 0}；数字字面 ${JSON.stringify(s.numeric || {})}`,
        ...(v.notes || []).map((n) => `说明：${n}`),
        `文件：${Object.values(v.files || {}).join(', ')}`,
      ]);
    } },
    timeoutMs: 300000,
    async execute(args = {}) {
      try {
        const cfg = getCfg();
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const batchDir = resolveBatchDir(outputDir, args.batch || 'latest');
        const file = path.join(batchDir, 'result.json');
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        const pagesByDoc = new Map();
        const notes = [];
        const docsInBatch = (r.docs || []).length;
        for (const d of r.docs || []) {
          const pdfFile = d.file || d.source_file || '';
          if (!pdfFile || !fs.existsSync(pdfFile)) continue;
          try {
            const parsed = await readPdfPages(pdfFile);
            const pages = (parsed.pages || []).map((p) => ({ page: p.num ?? p.page ?? null, text: p.text || '' }));
            if (d.key && pages.length) pagesByDoc.set(d.key, pages);
          } catch (err) {
            notes.push(`无法重读 ${d.key || pdfFile}：${String(err?.message || err).slice(0, 160)}`);
          }
        }
        if (!pagesByDoc.size) notes.push('未提供页文本（原 PDF 不可用或指向缓存结果），只复查存储标记与结构；不宣称重新核对原文。');
        const { files, counts } = writeBatchFiles(batchDir, r, makeLogger(), { pagesByDoc });
        r.files = files;
        r.counts = counts;
        writeJsonAtomic(file, r);
        const rid = r.batchId || path.basename(batchDir);
        return {
          batchId: rid, batchDir, audit: r.audit,
          documentsInBatch: docsInBatch, pagesRechecked: pagesByDoc.size, notes,
          counts, files: batchFilesSummary(batchDir, rid),
        };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

function buildSchemaTool(getCfg) {
  return {
  name: 'psa_schema',
  description: 'Show the PSA extraction data dictionary (v0.11.1 extraction-time folders, v0.11.0 formulation-component normalization, v0.10.0 rolling-ball tack): property ontology (names, canonical units, descriptions), sample/observation/document columns, structured formulation component columns and roles including derived normalization columns/statuses/rules, structured process-step schema (types, numeric fields and units), formulation-context schema (properties, units), unified test-condition schema (test types, columns, units, derived-field markers), probe test-condition schema, current extraction scopes (enabledMetrics and enabledFormulationAspects), evidence-audit schema (v0.9.0: evidence_ledger.csv columns, gates pass/pass_with_warnings/review_required, bases, numeric literal check and its limits), ML dataset (schema 1.2) columns/ID/split conventions including process_steps, formulation_context and normalized components, batch output files and extraction-time output layout, and backtest matching rules.',
  parameters: { type: 'object', properties: {} },
  output: { schema: EMPTY_SCHEMA, render: (_a, v) => renderText([
    `核心性能指标本体（${v.properties?.length || 0} 个，新抽取仅输出以下指标）与输出字段说明：`,
    ...(v.properties || []).map((p) => `${p.name} (${p.unit}) — ${p.desc}`),
    '',
    `样品表列: ${(v.sampleColumns || []).join(', ')}`,
    `配方组分表列: ${(v.componentColumns || []).join(', ')}（role 枚举: ${(v.componentRoles || []).join(', ')}）`,
    `配方组分归一化派生列: ${(v.componentNormalization?.columns || []).join(', ')}；状态枚举: ${(v.componentNormalization?.statuses || []).join(' / ')}；规则: ${v.componentNormalization?.rules || ''}`,
    `工艺步骤表列（process_steps，按 batch_id+sample_id 关联样品）: ${(v.processStepColumns || []).join(', ')}`,
    `工艺步骤 step_type 枚举: ${(v.processStepTypes || []).join(', ')}；数值字段规范单位: ${Object.entries(v.processStepUnits || {}).map(([k, x]) => `${k}=${x || '无量纲/文本'}`).join(', ')}`,
    `配方上下文表列（formulation_context，按 batch_id+sample_id 关联样品）: ${(v.formulationContextColumns || []).join(', ')}`,
    `配方上下文 property 枚举与规范单位: ${Object.entries(v.formulationContextUnits || {}).map(([k, x]) => `${k}=${x || '文本/无量纲'}`).join(', ')}`,
    `观测表列: ${(v.observationColumns || []).join(', ')}`,
    `统一测试条件表列（test_conditions，1:1 关联 observations.observation_id）: ${(v.testConditionColumns || []).join(', ')}`,
    `通用测试条件 test_type 枚举: ${(v.testTypes || []).join(', ')}`,
    `探针测试条件列: ${(v.probeConditionColumns || []).join(', ')}`,
    `探针条件适用范围: ${(v.probeProperties || []).join(', ')}；探针形状枚举: ${(v.probeShapes || []).join(', ')}`,
    `文献表列: ${(v.docColumns || []).join(', ')}`,
    `批次文件: ${Object.entries(v.batchFiles || {}).map(([k, x]) => `${k}=${x}`).join('; ')}`,
    `ML 数据集（psa_dataset）schema 版本: ${v.dataset?.schemaVersion}；文件列: ${Object.entries(v.dataset?.files || {}).map(([f, c]) => `${f}(${c.length}列)`).join(', ')}`,
    `ML 数据集切分与 ID: ${v.dataset?.splitPolicy}；${v.dataset?.ids}`,
    `匹配规则: ${(v.matchingRules || []).join('；')}`,
    `证据与一致性审计: schema ${v.audit?.schemaVersion}；结论枚举 ${(v.audit?.gates || []).join(' / ')}；依据枚举 ${(v.audit?.bases || []).join(' / ')}`,
    `证据台账列（evidence_ledger.csv）: ${(v.audit?.ledgerColumns || []).join(', ')}`,
    `证据审计边界: ${v.audit?.semantics || ''}`,
    `构建标记: ${v.buildMark}`,
    `插件版本: ${v.pluginVersion}`,
    `指标范围: 当前启用 ${(v.enabledMetrics?.current || []).join(', ') || '—'}；${v.enabledMetrics?.semantics || ''}`,
    `配方条件范围: 当前启用 ${(v.formulationAspects?.current || []).join(', ') || '无（仅性能抽取）'}；${v.formulationAspects?.semantics || ''}`,
  ]) },
  timeoutMs: 60000,
  async execute() {
    return {
      properties: PROPERTIES,
      ontologyPrompt: ONTOLOGY_PROMPT,
      sampleColumns: SAMPLE_COLUMNS,
      componentColumns: COMPONENT_COLUMNS,
      componentRoles: COMPONENT_ROLES,
      componentNormalization: {
        columns: COMPONENT_NORMALIZATION_COLUMNS,
        statuses: ['complete', 'partial', 'not_normalizable'],
        rules: '按同一样品、同一计量单位族（wt%/mol%/vol%/%/ratio/phr/phm/parts 各自独立；mass、volume、mole 各自族内换算）且同一规范化 basis 分组；整组有限非负、成员≥2、合计>0 时 normalized_fraction=组内换算量/组内合计（0–1，组内和=1）；原始 amount_value/amount_text/unit/basis 保留。complete=该组覆盖样品全部结构化组分；partial=仅归一其中一组，样品还有其他组分未纳入；not_normalizable=未归一（占比留空，原因见 normalization_note），包括缺量、负值、零合计、单组分、空/非组成单位。不跨族/基准；当量(eq)等非组成单位不归一，ratio 仅在自身 ratio 组内计算相对份额，不与质量/摩尔/百分比混合；不补造缺失、不强制补足100%；归一化占比不改变观测、回测或配方分组。',
      },
      processStepColumns: PROCESS_STEP_COLUMNS,
      processStepTypes: PROCESS_STEP_TYPES,
      processStepUnits: Object.fromEntries(PROCESS_NUMERIC_FIELDS.map((f) => [f, PROCESS_STEP_UNITS[f] || ''])),
      formulationContextColumns: FORMULATION_CONTEXT_COLUMNS,
      formulationContextProperties: FORMULATION_CONTEXT_PROPERTIES,
      formulationContextUnits: FORMULATION_CONTEXT_UNITS,
      formulationContextNumericProperties: [...FORMULATION_CONTEXT_NUMERIC_PROPERTIES],
      observationColumns: OBSERVATION_COLUMNS,
      docColumns: DOC_COLUMNS,
      testConditionColumns: TEST_CONDITION_COLUMNS,
      testTypes: TEST_TYPES,
      probeConditionColumns: PROBE_CONDITION_COLUMNS,
      probeProperties: PROBE_PROPERTIES,
      probeShapes: PROBE_SHAPES,
      audit: {
        schemaVersion: AUDIT_SCHEMA_VERSION,
        gates: Object.values(AUDIT_GATES),
        bases: ['page_text_rechecked', 'mixed_page_text_and_stored_flags', 'stored_flags_only'],
        ledgerColumns: EVIDENCE_LEDGER_COLUMNS,
        semantics: '确定性词法/结构审计，非语义真值或实验有效性判断；有页文本时重定位引文并检查数字字面出现，无页文本时 not_rechecked 只复查存储标记；审计结果不修改抽取值，不进入回测或 ML 数据集特征',
      },
      buildMark: BUILD_MARK,
      pluginVersion: PLUGIN_VERSION,
      enabledMetrics: {
        all: [...ALL_METRICS],
        defaults: [...ALL_METRICS],
        current: getCfg().enabledMetrics,
        storage: '插件配置 enabledMetrics；在 DSH 侧栏「压敏胶指标」快捷入口（面板标题「压敏胶抓取设置」）或插件详情页「压敏胶抓取指标」卡片设置',
        route: `GET/POST ${METRICS_ROUTE_PATH}（仅本机同源；GET 返回 catalog/all/enabled 与 formulationAspects.{catalog,all,enabled}；POST 可提交 {enabledMetrics:[...]}、{enabledFormulationAspects:[...]} 或两者，经 configEditor 保存，省略的量保持原值）`,
        semantics: '只影响之后的新抽取（提示与结果校验）；至少启用 1 项性能指标；不改写已有批次、ML 数据集与历史缓存，也不筛减回测历史数据；启用范围参与缓存键，切换后不会误用其他范围的缓存',
      },
      formulationAspects: {
        all: [...ALL_FORMULATION_ASPECTS],
        defaults: [...ALL_FORMULATION_ASPECTS],
        current: getCfg().enabledFormulationAspects,
        storage: '插件配置 enabledFormulationAspects；在 DSH 侧栏「压敏胶指标」快捷入口（面板标题「压敏胶抓取设置」）的「配方条件」组或插件详情页「压敏胶抓取指标」卡片设置',
        route: `GET/POST ${METRICS_ROUTE_PATH}（GET 返回 formulationAspects.{catalog,all,enabled}；POST {enabledFormulationAspects:[...]} 经 configEditor 保存；空数组 [] 合法，表示纯性能抽取）`,
        semantics: '只影响之后的新抽取：关闭的方面不进入模型提示、不进入结果/校验/导出、也不会由性能标签自动补建；全部关闭时仍保留样品标签、体系、测试条件原文与基材等关联信息及性能观测。已有批次、ML 数据集与历史缓存不会被改写，但当前范围参与缓存键，切换范围后不会复用其他范围的缓存',
      },
      batchFiles: { ...BATCH_FILES, xlsx: `PSA_<batch>.xlsx`, sqlite: `PSA_<batch>.sqlite` },
      dataset: {
        schemaVersion: DATASET_SCHEMA_VERSION, files: DATASET_COLUMNS_BY_FILE, defaultRatios: DEFAULT_RATIOS,
        splitPolicy: '先按文档身份（合法 DOI / 补充材料 DOI+文件名 / 源文件 SHA-256 / 文件名回退）取最新成功抽取，再做文档连通分量：同文档以及共享完全相同结构化配方签名（>=2 个组分且至少一个用量）的文档连成一组，整组只进 train/val/test 之一',
        ids: 'doc_uid=doc_+sha256(identity)[:20]；sample_uid=smp_+sha256(doc_uid+规范化标签[+同标签重复时的配方/工艺消歧])[:20]；obs_uid=obs_+sha256(sample_uid+property+unit+数值+is_estimated+规范化条件键+规范化substrate+规范化test_method)[:20]；component_uid=comp_+sha256(sample_uid+规范化组分内容)[:20]；step_uid=pst_+sha256(sample_uid+步骤序号+步骤内容)[:20]；context_uid=fctx_+sha256(sample_uid+条目序号+条目内容)[:20]；group_id=grp_+sha256(成员 doc_uid 排序连接)[:20]；均为内容哈希，不含批次号/时间戳/自增序号',
      },
      matchingRules: [
        '同 DOI（忽略大小写、去 https://doi.org/ 前缀）',
        '同指标族（propertyFamily）',
        '单位标准化后相同（缺单位放行）',
        '剥离：角度不一致则拒绝；金标准基材有约束时，我方基材存在则须匹配',
        '接触角：contact_SS_deg 只配 contact_SS_deg 或基材含钢的抽取；泛用 contact_deg 不配钢基材抽取',
        '初粘：loop_tack / probe_tack / probe_tack_N / rolling_ball_tack（滚动距离）/ rolling_ball_number（最大球号）等子类不得混配；环形初粘新抽取统一 N/25mm（旧数据的 N/m、N 力值可按 25 mm 宽度基准比较）',
        '滚球初粘：rolling_ball_tack 为反向距离指标，统一 mm（mm×1、cm×10、µm×0.001、m×1000、in×25.4）；rolling_ball_number 为有序球号等级，仅接受正球号及号/No./#/dimensionless/空等等级标签，不把钢球直径、质量、助跑距离或胶面滚动距离当球号；旧金标准 tack_ball 与新 rolling_ball_number 视为同一最大球号口径可比较（缺省/标签单位兼容），但两者均不与 rolling_ball_tack 距离或其他初粘类型匹配；数值超差或非法球号不命中',
        '核心单位：loop_tack → N/25mm；rolling_ball_tack → mm；rolling_ball_number → dimensionless（有序球号）；peel_180 / peel_90 → N/mm；holding_time → min；holding_displacement → mm',
        '新抽取仅输出 9 个核心指标（v0.10.0 初粘力新增 rolling_ball_tack、rolling_ball_number）；旧批次/金标准中的其他指标保留历史词表用于回测，不计入新的抽取范围',
        '探针测试条件仅作解释初粘力的协变量：probe_conditions.csv 每条记录带 observation_id，按该键关联 observations.csv；不改变初粘力主值、不参与回测；未报告的字段留空，不套用默认值',
        '探针条件单位：直径 mm、面积 mm²、接触力 N、接触压力 kPa、接触时间 s、分离速度 mm/s、温度 °C；仅平头圆柱平探针在所报直径有效时可派生面积/接触力/接触压力（报告值优先），其他形状不做几何派生',
        '统一测试条件按测试类型分族：温度°C、湿度%、角度°、速度mm/s、时间s、尺寸mm/mm²、载荷N、滚球钢球直径mm/质量g/斜面倾角deg/助跑距离mm；质量表示的持粘载荷标记 static_shear_load_source=reported_mass_as_load；搭接面积优先原文，缺失时仅由宽×长派生并标记 lap_joint_area_source=derived_width_x_length',
        'test_conditions 与 observations.observation_id 一对一；探针初粘条件由 probe_conditions 投影并保留原表；通用条件不改变主观测值、不进入回测匹配；未报告留空不填默认值',
        '跨批次 ML 数据集按组切分（同一文档或相同结构化配方的整组只进一个 split），防泄漏不等同于因果去偏；默认保留读图估值（is_estimated=true, figure_read），仅排除论文模型预测/理论值（quality_flag 含 model_predicted），缺失条件留空不填 0',
        '数值：|ours-gold| <= max(absTol=0.01, relTol=0.02*|gold|)，按相对误差升序一对一贪心',
        '非物理负值金标准（Mn/Mw/PDI/Gp/Gpp/剥离/初粘/时间等 < 0）剔除出有效分母；tg/td 等负温度保留',
        '样品标签不可直接比对（金标准为内部编号 001-1 等）；样品级命中经“命中观测→金标准 sample_id”间接统计',
        '样品编号为批次内短号：F001… 为配方抽取建立的样品，U001… 为仅由观测标签自动补建的样品；跨批次可能重复，须与 batch_id 联合使用',
        '配方组分为长表（一行一个组分），按 batch_id + sample_id 关联 samples；原始 amount_value 仅在原文为单一明确数值时填写，范围/比例/未报告为空并保留 amount_text，原始用量不改、不补造、不强制补足100%。派生 normalized_fraction 仅对同一样品+同一计量单位族+同一 basis 的组归一为 0–1（组内合计为1）；normalization_status=complete（覆盖全部结构化组分）/partial（仅覆盖一组）/not_normalizable（normalized_fraction 为空，原因见 normalization_note）；归一化列不参与配方指纹与 component_uid，不改变观测值或回测',
        '结构化工艺步骤（process_steps）与配方上下文（formulation_context）是样品级长表：批次内通过 batch_id+sample_id 关联 samples，ML 数据集中通过 sample_uid 关联 samples/dataset（并带 group_id/split）；一条一步/一条一属性，不做步骤合并或跨样品补全；数值仅原文明确报告且单位可规范化时填写，否则留空，原文 value_text/operation 与 evidence_quote/evidence_page/evidence_verified 保留；它们不改变性能观测主值、不替代结构化配方组分、不进入回测匹配',
        '性能关联顺序：exact（规范化标签相等）→ alias（无歧义的代码别名）→ llm_matched（模型按配方/工艺/上下文确认）→ auto_created（保留原标签并另建 U 样品）；observations.sample_label_original 保留原始标签',
        '配方条件范围（enabledFormulationAspects）：components / process_steps / formulation_context 可独立启停，默认三项全开，空数组合法（仅性能抽取）；关闭项不进提示、结果与缓存，样品标签/体系/测试条件/基材仍保留；不改写已有批次与 ML 数据集',
      ],
      outputLayout: '自 v0.11.1 起每次抽取在 outputDir 下新建独立时间目录 outputDir/<YYYYMMDD-HHMMSS>/（本地抽取开始时间；同秒冲突追加 -2、-3…），batchId 为逻辑批次号，不决定目录名，不复用/覆盖旧目录，旧版 outputDir/<batchId>/ 目录仍兼容读取。时间目录下: samples.csv, components.csv, process_steps.csv, formulation_context.csv, observations.csv, test_conditions.csv, probe_conditions.csv, documents.csv, PSA_<batchId>.xlsx（含「工艺步骤」「配方上下文」表）, PSA_<batchId>.sqlite（含 process_steps / formulation_context 表）, extraction_report.md, result.json, progress.json, docs/<doc>.json；回测追加 backtest_report.json/.md, backtest_matches.csv；跨批次数据集在 outputDir/ml_dataset/（或 outDir）: dataset.csv, train.csv, val.csv, test.csv, samples.csv, components.csv, process_steps.csv, formulation_context.csv, documents.csv, splits.csv, schema.json, manifest.json, dataset_report.md',
    };
  },
  };
}

export function apply(ctx, config = {}) {
  const getCfg = () => readConfig(config || {});
  const tools = [
    buildLibraryTool(getCfg),
    buildExtractTool(ctx, getCfg),
    buildStatusTool(getCfg),
    buildBacktestTool(getCfg),
    buildExportTool(getCfg),
    buildAuditTool(getCfg),
    buildDatasetTool(getCfg),
    buildSchemaTool(getCfg),
  ];
  ctx.effect(() => {
    const disposers = tools.map((tool) => ctx.tools.register(tool));
    return () => {
      for (const d of disposers) { try { if (typeof d === 'function') d(); } catch { /* ignore */ } }
    };
  }, 'psa-lit-extractor: tools');

  try {
    const sp = ctx.get?.('systemPrompt') ?? ctx.systemPrompt;
    if (sp && typeof sp.section === 'function') {
      ctx.effect(() => sp.section({ name: 'plugin:psa-lit-extractor', order: 165, text: GUIDANCE }), 'psa-lit-extractor: guidance');
    }
  } catch { /* systemPrompt service optional */ }

  // Web-only optional route for the plugin-detail metrics card. Headless hosts never run it.
  try {
    registerMetricsRoute(ctx, getCfg);
  } catch (err) {
    console.error(`[psa-lit-extractor] metrics route registration failed: ${err?.message || err}`);
  }
}
