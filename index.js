// DSH host plugin: PSA (pressure-sensitive adhesive) literature data extractor.
// Registers model-visible tools: psa_library / psa_extract / psa_status / psa_backtest / psa_export / psa_schema.
import fs from 'node:fs';
import path from 'node:path';
import { Config, readConfig } from './src/config.js';
import { batchId, makeLogger, fmtDate, BUILD_MARK } from './src/util.js';
import { createLlm } from './src/llm.js';
import {
  listLibrary, discoverDocs, runExtraction, readProgress,
} from './src/extract.js';
import { writeBatchFiles, writeJsonAtomic, SAMPLE_COLUMNS, OBSERVATION_COLUMNS, DOC_COLUMNS, BATCH_FILES } from './src/export.js';
import { PROPERTIES, ONTOLOGY_PROMPT } from './src/ontology.js';
import { resolveBatchDir, findBatchDirs, runBacktest, loadGold, normalizeDoi } from './src/backtest.js';

export const name = 'psa-lit-extractor';
export const inject = ['tools'];
export { Config };

const GUIDANCE = [
  '本机已安装压敏胶文献数据抽取插件 psa-lit-extractor（本地插件）。能力：从文本型 PDF 英文期刊正文与支撑信息（SI）中抽取压敏胶样品配方/工艺与性能数值观测，每格附原文证据与页码，输出独立的批次表（CSV / Excel / JSON / SQLite），并可对已有金标准库做回测。',
  '工具：psa_library（查看 Zotero 库、PDF 目录与金标准现状）、psa_extract（开始抽取；默认等待完成，wait=false 可后台跑）、psa_status（查看批次进度/结果）、psa_backtest（按 DOI+指标族+单位+条件+数值容差对金标准回测，报告命中率）、psa_export（重新生成批次文件）、psa_schema（字段与指标本体说明）。',
  '典型流程：用户说“从文献里抽数据/抽取压敏胶配方性能”时，先用 psa_library 确认是否有可用 PDF，再用 psa_extract；长任务可 wait=false 后用 psa_status 轮询。抽取完成后按需 psa_backtest。数据只写入输出目录的独立新批次，不改 Zotero、现有库或金标准。',
  'v1 限制：不识别图片型扫描件（无文字层）；中文/专利仅尽力支持。模型调用按插件配置（DeepSeek API Key 或当前对话模型）。',
].join('\n');

const EMPTY_SCHEMA = { type: 'object', additionalProperties: true };

function renderText(lines) {
  return [{ type: 'text', text: Array.isArray(lines) ? lines.join('\n') : String(lines ?? '') }];
}

function batchFilesSummary(batchDir) {
  const bid = path.basename(batchDir);
  return {
    dir: path.resolve(batchDir),
    samples: path.join(batchDir, BATCH_FILES.samples),
    observations: path.join(batchDir, BATCH_FILES.observations),
    documents: path.join(batchDir, BATCH_FILES.documents),
    xlsx: path.join(batchDir, BATCH_FILES.xlsx(bid)),
    sqlite: path.join(batchDir, BATCH_FILES.sqlite(bid)),
    report: path.join(batchDir, BATCH_FILES.report),
    json: path.join(batchDir, BATCH_FILES.json),
  };
}

function renderExtractResult(value) {
  if (value.error) return renderText(`psa_extract failed: ${value.error}${value.batchDir ? `\n批次目录: ${value.batchDir}` : ''}`);
  if (value.started) return renderText(`已在后台开始抽取。\nbatch: ${value.batchId}\n批次目录: ${value.batchDir}\n下一步: 用 psa_status（batch=${value.batchId}）查看进度；完成后用 psa_backtest（batch=${value.batchId}）回测。`);
  const L = [];
  L.push(`抽取完成：${value.batchId}`);
  L.push(`批次目录: ${value.batchDir}`);
  L.push(`样品: ${value.counts?.samples ?? value.samples?.length ?? 0}；观测: ${value.counts?.observations ?? value.observations?.length ?? 0}`);
  L.push(`模型调用: ${value.llm?.calls ?? 0} 次；后端: ${value.llm?.lastBackend || '—'}；token: prompt ${value.llm?.promptTokens ?? 0} / completion ${value.llm?.completionTokens ?? 0}`);
  if (value.cache?.enabled) L.push(`缓存: 命中 ${value.cache.hits ?? 0} / 共 ${(value.cache.hits ?? 0) + (value.cache.misses ?? 0)} 篇（未命中 ${value.cache.misses ?? 0} 篇实际调用模型）`);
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
    description: 'Extract PSA samples (formulation/process) and numeric property observations from local PDF literature into an independent batch (CSV/Excel/JSON/SQLite), with evidence quote + page per value. Default waits for completion; set wait=false for a long run, then poll psa_status. Args: paths[] (explicit PDF files or folders), dirs[] (folders scanned recursively for PDFs), source (auto|zotero|pdf_dir), doi, tag, limit, outputDir, batchId, backend (auto|api|harness), model, concurrency, docConcurrency (documents processed in parallel, default 2), cache (reuse earlier extraction of the same PDF+model+params, default true), wait, overwrite. Local inputs (paths/dirs) skip Zotero discovery and identify DOI/title/year from the PDF itself.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Optional explicit PDF file paths, or folders (scanned recursively for PDFs); overrides library discovery.' },
        dirs: { type: 'array', items: { type: 'string' }, description: 'Optional local folders scanned recursively for PDFs (e.g. a Downloads folder or a folder of downloaded papers). Can be combined with paths; when either is given, Zotero/pdfDir discovery is skipped.' },
        source: { type: 'string', enum: ['auto', 'zotero', 'pdf_dir'], description: 'Where to discover PDFs. Default auto: Zotero attachments first, then pdfDir. Ignored when paths or dirs are given.' },
        doi: { type: 'string', description: 'Restrict by DOI (or DOI substring/title substring).' },
        tag: { type: 'string', description: 'Restrict by title/file/DOI substring.' },
        limit: { type: 'integer', description: 'Max documents this run (overrides cfg.maxDocs).' },
        outputDir: { type: 'string', description: 'Base output directory; default from plugin config.' },
        batchId: { type: 'string', description: 'Optional explicit batch id (alphanumeric, -, _). Default NB-YYYYMMDD-HHMMSS.' },
        backend: { type: 'string', enum: ['auto', 'api', 'harness'], description: 'Override llmBackend for this run.' },
        model: { type: 'string', description: 'Override model name for this run (API mode).' },
        concurrency: { type: 'integer', description: 'Parallel model requests 1-8.' },
        docConcurrency: { type: 'integer', description: 'Documents extracted in parallel 1-8 (default from plugin config, 2). Total in-flight requests is roughly docConcurrency × concurrency.' },
        cache: { type: 'boolean', description: 'Reuse a cached extraction of the same PDF, model and parsing parameters instead of calling the model again (default true). Pass false to force a fresh extraction.' },
        wait: { type: 'boolean', description: 'true/false. false returns immediately and runs in background.' },
        figures: { type: 'boolean', description: 'Read data points from charts/figures via page rendering + a vision model (default: plugin config extractFigures). Set false to skip figure extraction.' },
        overwrite: { type: 'boolean', description: 'Allow reusing an existing batchId with result.json.' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => renderExtractResult(v) },
    timeoutMs: 3600000,
    async execute(args = {}) {
      const base = getCfg();
      const cfg = { ...base };
      try {
        if (args.figures !== undefined) cfg.extractFigures = args.figures === true;
        if (args.backend) cfg.llmBackend = String(args.backend);
        if (args.model) cfg.model = String(args.model);
        if (args.concurrency !== undefined) cfg.concurrency = Math.max(1, Math.min(8, Number(args.concurrency) || 3));
        if (args.docConcurrency !== undefined) cfg.docConcurrency = Math.max(1, Math.min(8, Number(args.docConcurrency) || 2));
        if (args.limit !== undefined && args.limit !== null && args.limit !== '') cfg.maxDocs = Math.max(0, Number(args.limit) || 0);
        const outputDir = path.resolve(args.outputDir ? String(args.outputDir) : cfg.outputDir);
        const bid = args.batchId && /^[A-Za-z0-9._-]+$/.test(String(args.batchId)) ? String(args.batchId) : batchId();
        const batchDir = path.join(outputDir, bid);
        if (fs.existsSync(path.join(batchDir, 'result.json')) && args.overwrite !== true) {
          return { error: `批次 ${bid} 已存在（${batchDir}）。换一个 batchId，或传 overwrite=true。`, batchId: bid, batchDir };
        }
        fs.mkdirSync(path.join(batchDir, 'docs'), { recursive: true });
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
          return { error: 'llmBackend=api 但未配置 DeepSeek API Key（在插件设置里填写 apiKey，或设置环境变量 DEEPSEEK_API_KEY，或 backend=harness）。', batchId: bid, batchDir };
        }
        const promise = runExtraction({ cfg, args: runArgs, log, batchOverride: bid })
          .then((res) => { activeRuns.delete(bid); return res; })
          .catch((err) => {
            activeRuns.delete(bid);
            const msg = String(err?.message || err);
            try {
              writeJsonAtomic(path.join(batchDir, 'progress.json'), {
                batchId: bid, batchDir, status: 'failed', stage: 'error', message: msg, error: msg, updatedAt: fmtDate(),
              });
            } catch { /* non-fatal */ }
            log(`批次 ${bid} 失败: ${msg}`, 'error');
            throw err;
          });
        activeRuns.set(bid, promise);
        promise.catch(() => { /* handled by await or background */ });
        if (args.wait === false) {
          return {
            started: true, batchId: bid, batchDir, status: 'running',
            message: `抽取已在后台开始。用 psa_status（batch=${bid}）查看进度；完成后用 psa_backtest（batch=${bid}）回测。`,
          };
        }
        const res = await promise;
        return {
          batchId: bid, batchDir, status: 'done',
          counts: res.counts, llm: res.llm, errors: res.errors || [], cache: res.cache || null,
          files: batchFilesSummary(batchDir),
          summary: { docs: (res.docs || []).length, samples: res.samples?.length ?? 0, observations: res.observations?.length ?? 0 },
        };
      } catch (err) {
        return { error: String(err?.message || err), batchId: bid, batchDir };
      }
    },
  };
}

const activeRuns = new Map();

function buildStatusTool(getCfg) {
  return {
    name: 'psa_status',
    description: 'Show extraction progress/result for a batch, or list recent batches. Args: batch (batch id / "latest" / absolute batch dir), outputDir.',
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
      if (v.result) L.push(`结果: ${v.result.status} | 文档 ${v.result.docs} | 样品 ${v.result.samples} | 观测 ${v.result.observations} | 失败 ${v.result.errors} | 用时 ${v.result.durationMs ? Math.round(v.result.durationMs / 1000) + 's' : '—'}`);
      if (v.files) L.push(`文件: ${v.files.xlsx} | ${v.files.observations}`);
      if (v.recent?.length) {
        L.push('最近批次:');
        for (const r of v.recent) L.push(`  ${r.batchId}  ${r.status || '?'}  样品 ${r.samples ?? '?'} / 观测 ${r.observations ?? '?'}  ${r.updatedAt || ''}`);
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
        const bid = progress?.batchId || path.basename(batchDir);
        const resultFile = path.join(batchDir, 'result.json');
        let result = null;
        if (fs.existsSync(resultFile)) {
          try {
            const r = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
            result = {
              status: r.status || '', docs: r.docs?.length ?? 0, samples: r.samples?.length ?? 0,
              observations: r.observations?.length ?? 0, errors: r.errors?.length ?? 0, durationMs: r.durationMs || 0,
              llm: r.llm || null, finishedAt: r.finishedAt || '',
            };
          } catch (err) { result = { error: String(err?.message || err) }; }
        }
        const recent = findBatchDirs(outputDir).slice(0, 10).map((d) => {
          let r = null;
          try { r = JSON.parse(fs.readFileSync(path.join(d, 'result.json'), 'utf8')); } catch { /* ignore */ }
          let p = null;
          try { p = JSON.parse(fs.readFileSync(path.join(d, 'progress.json'), 'utf8')); } catch { /* ignore */ }
          return {
            batchId: r?.batchId || p?.batchId || path.basename(d),
            status: p?.status || r?.status || '',
            samples: r?.samples?.length ?? null,
            observations: r?.observations?.length ?? null,
            updatedAt: p?.updatedAt || r?.finishedAt || '',
          };
        });
        return { batchId: bid, batchDir, running: activeRuns.has(bid), progress, result, recent, files: batchFilesSummary(batchDir) };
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
    description: 'Regenerate the batch files (CSV / Excel / JSON / SQLite / report) from a batch result.json. Args: batch (default latest), outputDir.',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Batch id, "latest", or absolute batch dir.' },
        outputDir: { type: 'string' },
      },
    },
    output: { schema: EMPTY_SCHEMA, render: (_a, v) => {
      if (v.error) return renderText(`psa_export: ${v.error}`);
      return renderText(`已重新导出 ${v.batchId}: 样品 ${v.counts?.samples ?? 0}，观测 ${v.counts?.observations ?? 0}\n${Object.values(v.files || {}).join('\n')}`);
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
        return { batchId: r.batchId || path.basename(batchDir), batchDir, counts, files: batchFilesSummary(batchDir) };
      } catch (err) {
        return { error: String(err?.message || err) };
      }
    },
  };
}

const SCHEMA_TOOL = {
  name: 'psa_schema',
  description: 'Show the PSA extraction data dictionary: property ontology (names, canonical units, descriptions), sample/observation/document columns, batch output files, and backtest matching rules.',
  parameters: { type: 'object', properties: {} },
  output: { schema: EMPTY_SCHEMA, render: (_a, v) => renderText([
    `指标本体（${v.properties?.length || 0} 个）与输出字段说明：`,
    ...(v.properties || []).map((p) => `${p.name} (${p.unit}) — ${p.desc}`),
    '',
    `样品表列: ${(v.sampleColumns || []).join(', ')}`,
    `观测表列: ${(v.observationColumns || []).join(', ')}`,
    `文献表列: ${(v.docColumns || []).join(', ')}`,
    `批次文件: ${Object.entries(v.batchFiles || {}).map(([k, x]) => `${k}=${x}`).join('; ')}`,
    `匹配规则: ${(v.matchingRules || []).join('；')}`,
    `构建标记: ${v.buildMark}`,
  ]) },
  timeoutMs: 60000,
  async execute() {
    return {
      properties: PROPERTIES,
      ontologyPrompt: ONTOLOGY_PROMPT,
      sampleColumns: SAMPLE_COLUMNS,
      observationColumns: OBSERVATION_COLUMNS,
      docColumns: DOC_COLUMNS,
      buildMark: BUILD_MARK,
      batchFiles: { ...BATCH_FILES, xlsx: `PSA_<batch>.xlsx`, sqlite: `PSA_<batch>.sqlite` },
      matchingRules: [
        '同 DOI（忽略大小写、去 https://doi.org/ 前缀）',
        '同指标族（propertyFamily）',
        '单位标准化后相同（缺单位放行）',
        '剥离：角度不一致则拒绝；金标准基材有约束时，我方基材存在则须匹配',
        '接触角：contact_SS_deg 只配 contact_SS_deg 或基材含钢的抽取；泛用 contact_deg 不配钢基材抽取',
        '初粘：loop_tack / tack_ball / tack_N_m(probe) / tack_N(force) 子类不得混配',
        '数值：|ours-gold| <= max(absTol=0.01, relTol=0.02*|gold|)，按相对误差升序一对一贪心',
        '非物理负值金标准（Mn/Mw/PDI/Gp/Gpp/剥离/初粘/时间等 < 0）剔除出有效分母；tg/td 等负温度保留',
        '样品标签不可直接比对（金标准为内部编号 001-1 等）；样品级命中经“命中观测→金标准 sample_id”间接统计',
      ],
      outputLayout: 'outputDir/<batchId>/ 下: samples.csv, observations.csv, documents.csv, PSA_<batch>.xlsx, PSA_<batch>.sqlite, extraction_report.md, result.json, progress.json, docs/<doc>.json；回测追加 backtest_report.json/.md, backtest_matches.csv',
    };
  },
};

export function apply(ctx, config = {}) {
  const getCfg = () => readConfig(config || {});
  const tools = [
    buildLibraryTool(getCfg),
    buildExtractTool(ctx, getCfg),
    buildStatusTool(getCfg),
    buildBacktestTool(getCfg),
    buildExportTool(getCfg),
    SCHEMA_TOOL,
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
}
