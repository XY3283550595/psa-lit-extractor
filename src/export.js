// Batch writers: CSV / XLSX / JSON / SQLite + human-readable report. No dependency on extract.js.
import fs from 'node:fs';
import path from 'node:path';
import { toCsv, fmtDate, makeLogger } from './util.js';
import { buildXlsx } from './xlsx.js';
import { PROBE_CONDITION_COLUMNS, isProbeProperty, probeConditionRow } from './probe.js';
import {
  COMPONENT_JSON_COLUMN, applyFormulationNormalization, buildFormulationRow,
  componentDetail, expandFormulationRows, formulationColumns,
} from './formulation.js';
import { TEST_CONDITION_COLUMNS, TEST_CONDITION_NUMERIC_COLUMNS, testConditionRow } from './conditions.js';
import {
  auditBatch, compactAudit, buildAuditMarkdown, EVIDENCE_LEDGER_COLUMNS,
  AUDIT_SCHEMA_VERSION, AUDIT_LEDGER_FILE, AUDIT_REPORT_FILE, AUDIT_MARKDOWN_FILE,
} from './audit.js';
import {
  PROCESS_STEP_COLUMNS, PROCESS_STEP_NUMERIC_COLUMNS, FORMULATION_CONTEXT_COLUMNS,
  FORMULATION_CONTEXT_NUMERIC_COLUMNS,
} from './context.js';

export const SAMPLE_COLUMNS = [
  'batch_id', 'sample_id', 'sample_label', 'aliases', 'component_count', 'components_json',
  'process_step_count', 'formulation_context_count', 'doi', 'source', 'year', 'title', 'system', 'subsystem', 'substrates',
  'formulation', 'process', 'conditions_raw', 'data_level', 'evidence', 'is_estimated', 'source_file', 'page',
  'formulation_raw', 'process_raw', 'test_conditions_summary', 'sample_role', 'source_type', 'si_status', 'notes',
  'extraction_model', 'extracted_at', 'evidence_verified',
];

export const OBSERVATION_COLUMNS = [
  'batch_id', 'observation_id', 'sample_id', 'sample_label', 'sample_label_original', 'link_status', 'doi', 'source_id', 'system', 'property',
  'peel_angle', 'angle_basis', 'value_original', 'unit_original', 'value_standard', 'unit_standard',
  'substrate', 'test_method', 'test_temperature_C', 'dwell_time_original', 'is_estimated', 'quality_flag',
  'source_file', 'page', 'evidence', 'evidence_quote', 'evidence_verified', 'data_level', 'notes',
  'condition', 'replicates', 'extraction_model', 'extracted_at',
];

export const DOC_COLUMNS = [
  'batch_id', 'doc_key', 'title', 'doi', 'year', 'source', 'source_type', 'file', 'status', 'num_pages',
  'text_chars', 'sample_chunks', 'observation_chunks', 'samples', 'observations', 'verified', 'verified_rate',
  'errors', 'duration_s', 'model', 'plugin_version',
];

export const BATCH_FILES = {
  samples: 'samples.csv',
  components: 'components.csv',
  processSteps: 'process_steps.csv',
  formulationContext: 'formulation_context.csv',
  observations: 'observations.csv',
  testConditions: 'test_conditions.csv',
  probeConditions: 'probe_conditions.csv',
  documents: 'documents.csv',
  xlsx: (batch) => `PSA_${batch}.xlsx`,
  sqlite: (batch) => `PSA_${batch}.sqlite`,
  report: 'extraction_report.md',
  auditLedger: AUDIT_LEDGER_FILE,
  auditReport: AUDIT_REPORT_FILE,
  auditMarkdown: AUDIT_MARKDOWN_FILE,
  json: 'result.json',
};

export function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
    fs.renameSync(tmp, file);
  }
}

export function docToRow(doc, batchId, fallbackPluginVersion = '') {
  const verified = (doc.observations ?? []).filter((o) => o.evidence_verified === true).length;
  const total = (doc.observations ?? []).length;
  return {
    batch_id: batchId,
    doc_key: doc.key,
    title: doc.title,
    doi: doc.doi,
    year: doc.year,
    source: doc.source,
    source_type: doc.source_type,
    file: doc.file,
    status: doc.status,
    num_pages: doc.numPages ?? doc.num_pages ?? null,
    text_chars: doc.textChars ?? doc.text_chars ?? null,
    sample_chunks: doc.chunkCounts?.sample ?? 0,
    observation_chunks: doc.chunkCounts?.observations ?? 0,
    samples: (doc.samples ?? []).length,
    observations: total,
    verified,
    verified_rate: total ? `${Math.round((verified / total) * 100)}%` : '',
    errors: (doc.errors ?? []).join(' | '),
    duration_s: doc.durationMs ? Number((doc.durationMs / 1000).toFixed(1)) : null,
    model: doc.model || '',
    plugin_version: doc.pluginVersion || fallbackPluginVersion || '',
  };
}

function sampleRows(result) {
  return (result.samples ?? []).map((s) => ({
    ...s,
    batch_id: result.batchId,
    process_step_count: s.process_step_count ?? (Array.isArray(s.process_steps) ? s.process_steps.length : 0),
    formulation_context_count: s.formulation_context_count ?? (Array.isArray(s.formulation_context) ? s.formulation_context.length : 0),
  }));
}
function observationRows(result) {
  return (result.observations ?? []).map((o) => ({ ...o, batch_id: result.batchId }));
}
function probeConditionRows(result) {
  return (result.probeConditions ?? []).map((p) => ({ ...p, batch_id: result.batchId }));
}
function processStepRows(result) {
  return (result.processSteps ?? []).map((r) => ({ ...r, batch_id: result.batchId }));
}
function formulationContextRows(result) {
  return (result.formulationContext ?? []).map((r) => ({ ...r, batch_id: result.batchId }));
}

function normalizedComponentFlatRows(result, samples) {
  // Accept both the current wide rows and legacy flat per-component rows.
  const raw = flatComponentRows(result);
  const bySample = new Map();
  raw.forEach((c, i) => {
    const key = c.sample_id;
    if (!bySample.has(key)) bySample.set(key, []);
    bySample.get(key).push(i);
  });
  const out = new Array(raw.length);
  for (const [sampleId, indices] of bySample) {
    const sorted = [...indices].sort((a, b) => (Number(raw[a].component_index) || 0) - (Number(raw[b].component_index) || 0) || a - b);
    const normalized = applyFormulationNormalization(sorted.map((i) => raw[i]), sampleId || '');
    sorted.forEach((origIdx, k) => {
      const row = { ...raw[origIdx], ...normalized[k], batch_id: result.batchId };
      delete row.role;
      out[origIdx] = row;
    });
  }
  return out;
}

// Public batch table: exactly one wide row per formulation/sample that has structured
// components. The per-component normalized numeric values stay in components_json.
function normalizedComponentRows(result, samples, flatRows) {
  const bySample = new Map();
  for (const c of flatRows) {
    if (!bySample.has(c.sample_id)) bySample.set(c.sample_id, []);
    bySample.get(c.sample_id).push(c);
  }
  const rows = [];
  for (const s of samples) {
    const list = bySample.get(s.sample_id);
    if (!list || !list.length) continue;
    const ordered = [...list].sort((a, b) => (Number(a.component_index) || 0) - (Number(b.component_index) || 0));
    s.component_count = ordered.length;
    s.components_json = JSON.stringify(ordered.map(componentDetail));
    rows.push(buildFormulationRow(s, ordered));
  }
  return rows;
}

function flatComponentRows(result) {
  return expandFormulationRows(result.components ?? []).map((c) => ({ ...c, batch_id: result.batchId }));
}

// Unified test_conditions rows, 1:1 with observations. New batches already carry them from
// assignIds (which still has the nested probe/test_condition objects); legacy batches get only
// the fields that are safely derivable from flat observation columns / probe_conditions.
export function deriveTestConditionRows(result) {
  const observations = result.observations ?? [];
  const existing = new Map((result.testConditions ?? []).filter((r) => r && r.observation_id).map((r) => [r.observation_id, r]));
  const probes = new Map((result.probeConditions ?? []).filter((r) => r && r.observation_id).map((r) => [r.observation_id, r]));
  return observations.map((o) => {
    const id = o.observation_id;
    if (id && existing.has(id)) {
      const row = { ...existing.get(id), batch_id: result.batchId };
      if (!row.doi && o.doi) row.doi = o.doi;
      return row;
    }
    const meta = {
      batchId: result.batchId, observationId: id || '', sampleId: o.sample_id || '', sampleLabel: o.sample_label || '',
      doi: o.doi || '', property: o.property || '', testMethod: o.test_method || '', temperatureC: o.test_temperature_C ?? '',
      angle: o.peel_angle || '',
    };
    const cond = isProbeProperty(o.property) ? (probes.get(id) || null) : (o.test_condition || null);
    return testConditionRow(meta, cond);
  });
}

function writeSqlite(file, batch, samples, observations, documents, probeConditions, components, testConditions, processSteps, formulationContext, log) {
  let sqlite;
  try { sqlite = process.getBuiltinModule ? process.getBuiltinModule('node:sqlite') : null; } catch { sqlite = null; }
  if (!sqlite) { log('node:sqlite unavailable; skipped SQLite export', 'warn'); return false; }
  try {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
    const db = new sqlite.DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE samples (
        batch_id TEXT, sample_id TEXT PRIMARY KEY, doi TEXT, source TEXT, year INTEGER, title TEXT, system TEXT,
        subsystem TEXT, sample_label TEXT, aliases TEXT, component_count INTEGER, components_json TEXT,
        process_step_count INTEGER, formulation_context_count INTEGER,
        substrates TEXT, formulation TEXT, process TEXT, conditions_raw TEXT,
        data_level TEXT, evidence TEXT, is_estimated INTEGER, source_file TEXT, page INTEGER, formulation_raw TEXT,
        process_raw TEXT, test_conditions_summary TEXT, sample_role TEXT, source_type TEXT, si_status TEXT, notes TEXT,
        extraction_model TEXT, extracted_at TEXT, evidence_verified TEXT
      )`);
      db.exec(`CREATE TABLE observations (
        batch_id TEXT, observation_id TEXT PRIMARY KEY, sample_id TEXT, sample_label TEXT, sample_label_original TEXT,
        link_status TEXT, doi TEXT, source_id TEXT,
        system TEXT, property TEXT, peel_angle TEXT, angle_basis TEXT, value_original REAL, unit_original TEXT,
        value_standard REAL, unit_standard TEXT, substrate TEXT, test_method TEXT, test_temperature_C REAL,
        dwell_time_original TEXT, is_estimated INTEGER, quality_flag TEXT, source_file TEXT, page INTEGER,
        evidence TEXT, evidence_quote TEXT, evidence_verified INTEGER, data_level TEXT, notes TEXT, condition TEXT,
        replicates TEXT, extraction_model TEXT, extracted_at TEXT
      )`);
      db.exec(`CREATE TABLE documents (
        batch_id TEXT, doc_key TEXT PRIMARY KEY, title TEXT, doi TEXT, year INTEGER, source TEXT, source_type TEXT,
        file TEXT, status TEXT, num_pages INTEGER, text_chars INTEGER, sample_chunks INTEGER, observation_chunks INTEGER,
        samples INTEGER, observations INTEGER, verified INTEGER, verified_rate TEXT, errors TEXT, duration_s REAL, model TEXT,
        plugin_version TEXT
      )`);
      db.exec(`CREATE TABLE probe_conditions (
        batch_id TEXT, observation_id TEXT PRIMARY KEY, sample_id TEXT, sample_label TEXT, doi TEXT, property TEXT,
        probe_material TEXT, probe_shape TEXT, probe_diameter_mm REAL, probe_area_mm2 REAL, contact_force_N REAL,
        contact_force_source TEXT, contact_pressure_kPa REAL, contact_pressure_source TEXT, contact_time_s REAL,
        separation_speed_mm_s REAL, test_temperature_C REAL, probe_condition_quote TEXT, probe_condition_page INTEGER,
        probe_condition_verified INTEGER, notes TEXT
      )`);
      const tcSql = TEST_CONDITION_COLUMNS.map((c) => {
        if (c === 'observation_id') return `${c} TEXT PRIMARY KEY`;
        const type = TEST_CONDITION_NUMERIC_COLUMNS.has(c) ? 'REAL' : (c === 'condition_evidence_verified' ? 'INTEGER' : 'TEXT');
        return `${c} ${type}`;
      }).join(', ');
      db.exec(`CREATE TABLE test_conditions (${tcSql})`);
      // One row per formulation. Ingredient columns are named `ingredient:<name>` and the
      // numeric raw + normalized component details are stored as JSON in components_json.
      const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
      const componentTableColumns = formulationColumns(components);
      const compSql = componentTableColumns.map((c) => `${quoteIdent(c)} ${c === 'component_count' ? 'INTEGER' : 'TEXT'}`).join(', ');
      db.exec(`CREATE TABLE components (${compSql}, PRIMARY KEY (sample_id))`);
      const psSql = PROCESS_STEP_COLUMNS.map((c) => {
        if (c === 'step_index' || c === 'evidence_verified') return `${c} INTEGER`;
        return `${c} ${PROCESS_STEP_NUMERIC_COLUMNS.has(c) ? 'REAL' : 'TEXT'}`;
      }).join(', ');
      db.exec(`CREATE TABLE process_steps (${psSql}, PRIMARY KEY (sample_id, step_index))`);
      const fcSql = FORMULATION_CONTEXT_COLUMNS.map((c) => {
        if (c === 'context_index' || c === 'evidence_verified') return `${c} INTEGER`;
        return `${c} ${FORMULATION_CONTEXT_NUMERIC_COLUMNS.has(c) ? 'REAL' : 'TEXT'}`;
      }).join(', ');
      db.exec(`CREATE TABLE formulation_context (${fcSql}, PRIMARY KEY (sample_id, context_index))`);
      const insert = (table, cols, row) => {
        const stmt = db.prepare(`INSERT INTO ${table} (${cols.map(quoteIdent).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
        stmt.run(...cols.map((c) => {
          const v = row[c];
          if (v === undefined || v === null) return null;
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (typeof v === 'number') return Number.isFinite(v) ? v : null;
          return typeof v === 'string' ? v : JSON.stringify(v);
        }));
      };
      for (const row of samples) insert('samples', SAMPLE_COLUMNS, row);
      for (const row of observations) insert('observations', OBSERVATION_COLUMNS, row);
      for (const row of documents) insert('documents', DOC_COLUMNS, row);
      for (const row of probeConditions) insert('probe_conditions', PROBE_CONDITION_COLUMNS, row);
      // testConditionRow uses '' for unreported cells so CSV stays blank; SQLite REAL columns
      // should hold NULL for unreported numeric covariates rather than a text empty string.
      const tcRows = testConditions.map((row) => {
        const out = { ...row };
        for (const c of TEST_CONDITION_NUMERIC_COLUMNS) if (out[c] === '') out[c] = null;
        return out;
      });
      for (const row of tcRows) insert('test_conditions', TEST_CONDITION_COLUMNS, row);
      for (const row of components) insert('components', componentTableColumns, row);
      for (const row of processSteps) insert('process_steps', PROCESS_STEP_COLUMNS, row);
      for (const row of formulationContext) insert('formulation_context', FORMULATION_CONTEXT_COLUMNS, row);
      db.exec('CREATE INDEX idx_obs_sample ON observations(sample_id)');
      db.exec('CREATE INDEX idx_obs_property ON observations(property)');
      db.exec('CREATE INDEX idx_smp_doi ON samples(doi)');
      db.exec('CREATE INDEX idx_pc_sample ON probe_conditions(sample_id)');
      db.exec('CREATE INDEX idx_pc_property ON probe_conditions(property)');
      db.exec('CREATE INDEX idx_tc_sample ON test_conditions(sample_id)');
      db.exec('CREATE INDEX idx_tc_type ON test_conditions(test_type)');
      db.exec('CREATE INDEX idx_tc_property ON test_conditions(property)');
      db.exec('CREATE INDEX idx_comp_sample ON components(sample_id)');
      db.exec('CREATE INDEX idx_ps_sample ON process_steps(sample_id)');
      db.exec('CREATE INDEX idx_ps_type ON process_steps(step_type)');
      db.exec('CREATE INDEX idx_fc_sample ON formulation_context(sample_id)');
      db.exec('CREATE INDEX idx_fc_property ON formulation_context(property)');
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
    return true;
  } catch (err) {
    log(`SQLite export failed: ${err?.message || err}`, 'warn');
    return false;
  }
}

function sheetRows(rows, columns) {
  return [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))];
}

export function buildMarkdownReport(result) {
  const docs = result.docs ?? [];
  const pluginVersion = result.pluginVersion || '未记录（旧批次）';
  const lines = [];
  lines.push(`# 压敏胶文献数据抽取报告 · ${result.batchId}`);
  lines.push('');
  lines.push(`- 生成时间：${result.createdAt}`);
  lines.push(`- 插件版本：${pluginVersion}${result.buildMark ? `（构建标记：${result.buildMark}）` : ''}`);
  lines.push(`- 批次目录：\`${result.batchDir}\``);
  lines.push(`- 输出性质：**独立新批次表**（不写回、不修改金标准/现有库）`);
  lines.push(`- 模型调用：${result.llm?.calls ?? 0} 次，输入 ${result.llm?.promptTokens ?? 0} tokens，输出 ${result.llm?.completionTokens ?? 0} tokens（最后使用 ${result.llm?.lastBackend || '未知'}）`);
  lines.push('');
  lines.push('## 结果概览');
  lines.push('');
  lines.push('| 指标 | 数量 |');
  lines.push('| --- | --- |');
  lines.push(`| 处理文献 | ${docs.length} |`);
  lines.push(`| 成功 | ${docs.filter((d) => d.status === 'done').length} |`);
  lines.push(`| 跳过（无文字层） | ${docs.filter((d) => d.status === 'skipped').length} |`);
  lines.push(`| 失败 | ${docs.filter((d) => d.status === 'failed').length} |`);
  lines.push(`| 样品（配方）记录 | ${(result.samples ?? []).length} |`);
  const compRows = flatComponentRows(result);
  const formulationCount = new Set(compRows.map((c) => c.sample_id)).size;
  lines.push(`| 配方行数（一行一个配方，含结构化组分） | ${formulationCount} |`);
  lines.push(`| 结构化配方组分条目数（各配方行内合计） | ${compRows.length} |`);
  const normalizedCompCount = compRows.filter((c) => c.normalization_status === 'complete' || c.normalization_status === 'partial').length;
  const completeGroups = new Set(compRows.filter((c) => c.normalization_status === 'complete').map((c) => c.normalization_group)).size;
  const partialGroups = new Set(compRows.filter((c) => c.normalization_status === 'partial').map((c) => c.normalization_group)).size;
  lines.push(`| 已归一化组分条目 | ${normalizedCompCount} / ${compRows.length}（complete 组 ${completeGroups}，partial 组 ${partialGroups}） |`);
  lines.push(`| 有结构化组分的样品 | ${(result.samples ?? []).filter((s) => Number(s.component_count) > 0).length} / ${(result.samples ?? []).length} |`);
  const psteps = result.processSteps ?? [];
  const fctx = result.formulationContext ?? [];
  lines.push(`| 结构化工艺步骤记录 | ${psteps.length} |`);
  lines.push(`| 工艺步骤证据通过核验 | ${psteps.filter((p) => p.evidence_verified === true).length} / ${psteps.length} |`);
  lines.push(`| 有结构化工艺步骤的样品 | ${(result.samples ?? []).filter((s) => Number(s.process_step_count) > 0).length} / ${(result.samples ?? []).length} |`);
  lines.push(`| 结构化配方上下文记录 | ${fctx.length} |`);
  lines.push(`| 配方上下文证据通过核验 | ${fctx.filter((c) => c.evidence_verified === true).length} / ${fctx.length} |`);
  lines.push(`| 有结构化配方上下文的样品 | ${(result.samples ?? []).filter((s) => Number(s.formulation_context_count) > 0).length} / ${(result.samples ?? []).length} |`);
  lines.push(`| 性能观测记录 | ${(result.observations ?? []).length} |`);
  const obs = result.observations ?? [];
  const probeObs = obs.filter((o) => isProbeProperty(o.property));
  const pcs = result.probeConditions ?? [];
  lines.push(`| 探针初粘观测（probe_tack / probe_tack_N） | ${probeObs.length} |`);
  lines.push(`| 结构化探针条件记录 | ${pcs.length}${probeObs.length ? ` / ${probeObs.length} 条探针观测` : ''} |`);
  lines.push(`| 探针条件证据通过核验 | ${pcs.filter((p) => p.probe_condition_verified === true).length} / ${pcs.length} |`);
  const tcs = deriveTestConditionRows(result);
  lines.push(`| 结构化测试条件记录（全类型） | ${tcs.length} / ${obs.length} 条观测 |`);
  lines.push(`| 测试条件证据通过核验 | ${tcs.filter((p) => p.condition_evidence_verified === true).length} / ${tcs.length} |`);
  const verified = obs.filter((o) => o.evidence_verified === true).length;
  lines.push(`| 证据通过核验 | ${verified} / ${obs.length}${obs.length ? `（${Math.round((verified / obs.length) * 100)}%）` : ''} |`);
  if (result.audit) {
    const a = result.audit;
    lines.push(`| 证据与一致性审计结论 | **${a.summary?.gate || ''}**（错误 ${a.summary?.errors ?? 0}，告警 ${a.summary?.warnings ?? 0}；依据 ${a.basis || ''}） |`);
    lines.push(`| 证据台账 | ${a.summary?.ledgerRows ?? 0} 条：pass ${a.summary?.claims?.pass ?? 0} / warn ${a.summary?.claims?.warn ?? 0} / fail ${a.summary?.claims?.fail ?? 0} |`);
  }
  lines.push(`| 自动补建样品（仅有观测标签） | ${(result.samples ?? []).filter((s) => s.sample_role === 'auto_created').length} |`);
  lines.push(`| 去重删除的重复观测 | ${result.deduped ?? 0} |`);
  lines.push('');
  lines.push('## 文献明细');
  lines.push('');
  lines.push('| 文献 | DOI | 页数 | 字符数 | 分块(配方/观测) | 样品 | 观测 | 证据核验 | 状态 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const d of docs) {
    const row = docToRow(d, result.batchId, result.pluginVersion || '');
    const title = String(d.title || '').replace(/\|/g, '\\|').slice(0, 70);
    lines.push(`| ${title} | ${d.doi || ''} | ${row.num_pages ?? ''} | ${row.text_chars ?? ''} | ${row.sample_chunks}/${row.observation_chunks} | ${row.samples} | ${row.observations} | ${row.verified_rate} | ${d.status}${d.error ? `：${String(d.error).replace(/\|/g, '\\|').slice(0, 120)}` : ''} |`);
  }
  lines.push('');
  const failed = docs.filter((d) => d.status !== 'done');
  if (failed.length) {
    lines.push('## 失败/跳过说明');
    lines.push('');
    for (const d of failed) lines.push(`- **${d.title || d.file}**（${d.status}）：${d.error || (d.errors ?? []).join('; ') || '未知'}`);
    lines.push('');
  }
  lines.push('## 说明与局限');
  lines.push('');
  lines.push('- 抽取单位为「原文数值 + 原文单位（value_original/unit_original）」与「标准单位值（value_standard/unit_standard）」双列；单位换算由程序确定性完成（N/25mm ×40 → N/m 等），模型标准值仅作对照。');
  lines.push('- `evidence_quote` 为模型逐字复制的原文片段，`evidence_verified` 表示该片段能否在对应页文本中匹配（true=通过；false=未通过，需人工抽查）。');
  lines.push('- `is_estimated=true` 表示该数值是论文自己的模型预测/理论计算，并非实验测量值；回测时应单独统计。');
  lines.push('- 表头未标单位、或表题缺失时，模型按测试宽度/方法推断并在 `notes` 写明依据；无法推断时 `value_standard` 留空，不猜测。');
  lines.push('- 图片型扫描件（无文字层）v1 不处理，会在文献清单中标为 skipped；中文文献、专利文本可尝试抽取但尚未纳入验证。');
  lines.push('- `probe_conditions` 是仅针对探针初粘观测（`probe_tack` / `probe_tack_N`）的测试条件协变量子表，按 `observation_id` 与观测一对一关联；未报告的条件留空，不填补默认值。它不参与回测匹配，也不改变 `value_standard`（探针初粘峰值）。滚球初粘 v0.10.0：滚动距离 `rolling_ball_tack` 统一为 mm（越小初粘越好，保留原方向，不取倒数）；最大球号 `rolling_ball_number` 保留正球号数值，`unit_standard=dimensionless` 表示有序等级，不把钢球直径/质量或斜面助跑距离当作球号或滚动距离。两类滚球结果按 `test_condition` 记录钢球直径、质量、斜面倾角和助跑距离。');
  lines.push('- 仅当 `probe_shape=flat_cylindrical` 且探针直径已知时，才按平头圆柱名义面积 A=πd²/4 由接触力/接触压力推导另一个量；`contact_force_source` 或 `contact_pressure_source=derived_flat_probe` 即程序派生。球形/环形/未知形状不派生，也不由未知面积把 `probe_tack_N` 换算成 `probe_tack`。');
  lines.push('- `probe_condition_verified` 仅表示条件证据 `probe_condition_quote` 能否在该文档某页文本中逐字/高置信匹配；未通过时仍需人工核对。不同测试条件（如不同探针直径、接触时间、分离速度）应作为不同条件组分析，不能直接合并。');
  lines.push('- `test_conditions` 是按测试类型组织的统一条件长表（test_type：probe_tack / loop_tack / rolling_ball / peel / static_shear），与 `observations.observation_id` 一对一。探针初粘的条件从 `probe_conditions` 投影，仍保留该原子表；环形初粘、滚球初粘、剥离、持粘记录各自的实验条件与 `condition_evidence_verified`。未报告留空，不填默认值；条件不改变主观测值。');
  lines.push('- 通用条件单位已程序化换算：温度 °C、湿度 %、角度 °、速度 mm/s、时间 s、尺寸 mm / mm²、静态持粘载荷 N。原文以质量表示的持黏载荷会标记 `static_shear_load_source=reported_mass_as_load`；搭接面积优先原文值，缺失时仅由搭接宽×长派生并标记 `lap_joint_area_source=derived_width_x_length`。这些条件是解释协变量，不是性能主值。');
  lines.push('- 样品编号简化为批次内短号：`F001、F002…` 是由配方抽取建立的样品，`U001、U002…` 是配方未列出、仅由性能观测标签自动补建的样品；编号不携带日期或批次，跨批次可能重复，必须与 `batch_id` 联合使用。');
  lines.push('- v0.12.0 配方改为“一行一个配方”：`components.csv` / 「配方组分」sheet / SQLite `components` 表不再把同一配方的组分拆成多行，而是每个含结构化组分的样品一行。固定列为 `batch_id`、`sample_id`、`sample_label`、`component_count`；每种原料按原文名称展开为 `ingredient:<原料名>` 列，单元格为用量+单位（有计量基准时附 `[basis]`，同原料多次加入在同一格用 `; ` 连接）；`components_json` 保存该配方全部组分的详细数组（name、amount_value、amount_text、unit、basis、note 及派生归一化字段），`samples.components_json` 为同一数组。抽取、导出与数据集不再输出或区分 `role`；历史批次里的旧 role 字段被忽略，不改写旧文件。`amount_value` 仅在原文为单一明确数值时填写，范围/比例/未报告保持空值并保留 `amount_text`。派生归一化字段：`normalized_fraction` 为同计量族且同 basis 的数值组分占组内合计的比例（0–1，组内和为 1），`normalization_type` 标明归一类型（如 wt_percent_share / mass_fraction），`normalization_group` 为样品内候选组 ID；`normalization_status=complete` 表示该组覆盖样品全部结构化组分，`partial` 表示只归一其中一组、样品还有其他组分未纳入，`not_normalizable` 表示未归一、原因见 `normalization_note`。原始 amount_value/amount_text/unit/basis 不改；不跨单位族或 basis，不对缺量/负值/零合计归一，不补造缺失用量或强行补足 100%。归一化占比是描述性派生特征，不替代原文配方，也不等于物料平衡或配方完整性的证明。');
  lines.push('- `process_steps.csv` / 「工艺步骤」sheet / SQLite `process_steps` 表保存结构化工艺步骤长表（一行一步，按 `step_index` 排序）：`step_type` 使用受控类型（polymerization / mixing / neutralization / emulsification / coating / drying / curing / aging / post_treatment / other / unknown），`operation` 为该步的简短描述，并带温度 °C、时间 s、升温速率 °C/min、压力 kPa、相对湿度 %、UV 剂量 mJ/cm²、UV 波长 nm、涂布速度 m/min、涂布厚度 µm 等数值列及 `atmosphere`。数值仅在原文明确报告时填写并换算为规范单位，否则留空（null/空白），未报告不等于 0；`evidence_quote` / `evidence_page` 为该步的逐字原文证据及核验后的页码，`evidence_verified` 仅表示该片段能否在文档文本层匹配。同一文本块的多个步骤按数组顺序保留，跨文本块的同内容步骤去重。');
  lines.push('- `formulation_context.csv` / 「配方上下文」sheet / SQLite `formulation_context` 表保存除配方组分和工艺步骤之外的配方状态/特性长表（一行一个 property）：固含量 solids_content（wt%）、粘度 viscosity（mPa·s）、pH（无量纲文本/数值）、外观 appearance（文本）、密度 density（g/cm3）、混配比 mixing_ratio（文本）、中和度 neutralization_degree（%）、分子量 molecular_weight（g/mol）、酸值 acid_value / 羟值 hydroxyl_value（mg KOH/g）、玻璃化转变温度 glass_transition_temperature_C（°C）及 other。`value_text` 始终保留原文简明值；`value_numeric` 仅在原文为单一明确数值且单位可规范化时填写，范围/文字/未知单位时留空；`unit` 为规范化单位，`basis` 为原文给出的计量或测量依据；`evidence_quote` / `evidence_page` / `evidence_verified` 为逐字证据与核验结果。配方上下文不重复组分用量、工艺步骤或测试条件。');
  lines.push('- 旧批次（v0.7.0 及更早）没有工艺步骤/配方上下文字段：`process_steps.csv`、`formulation_context.csv` 只有表头，样品表中对应计数为 0；不会从自由文本反向猜测或补造结构。');
  lines.push('- 性能关联优先按清单标签逐字/规范化匹配（`exact`），再尝试无歧义的代码别名（`alias`），仅对剩余描述性标签调用模型对齐（`llm_matched`）；仍无法确认时保留原标签并自动补建样品（`auto_created`），不按字符串包含关系猜测。`observations.sample_label_original` 保留原始标签，`link_status` 记录关联方式。');
  lines.push('- 版本标注：`result.json` 顶层的 `pluginVersion`（及 `buildMark`）是本批生成所用的插件版本；`documents.csv` / `docs/*.json` / SQLite `documents.plugin_version` 是实际抽取该文献的插件版本。缓存命中时保留最初抽取该文献的版本，旧批次没有记录时留空或标为 `unknown`。');
  lines.push('- 证据与一致性审计（v0.9.0）：`evidence_ledger.csv` / `audit_report.json` / `audit_report.md` 是确定性的词法/结构审计，不是语义真值判断。有页文本时复核引文能否定位、数字是否字面出现在引文中，并核对编号/引用完整性、样品计数、平头圆柱探针面积/压力与搭接面积几何关系；无页文本时 basis=stored_flags_only，只复查存储标记，不宣称重新核对原文。`pass` 仅表示未发现词法/结构问题，`pass_with_warnings` 建议抽检，`review_required` 需先处理错误。数值单位换算/派生量可能不在原文引文中字面出现，会记为告警而非直接判错；figure_read 估读观测不做数值字面要求。审计不修改抽取值、金标准或历史批次。');
  lines.push('- 本批次结果独立存放，**不会写回** Zotero、金标准 CSV 或任何现有数据库。');
  lines.push('');
  lines.push('## 文件');
  lines.push('');
  lines.push('- `samples.csv` / `components.csv` / `process_steps.csv` / `formulation_context.csv` / `observations.csv` / `test_conditions.csv` / `probe_conditions.csv` / `documents.csv`：UTF-8 BOM CSV（Excel 可直接打开）；老批次没有对应结构时 CSV 只有表头。');
  lines.push(`- \`${BATCH_FILES.xlsx(result.batchId)}\`：Excel（样品配方 / 配方组分 / 工艺步骤 / 配方上下文 / 性能观测 / 测试条件 / 探针测试条件 / 文献清单 / 说明）`);
  lines.push(`- \`${BATCH_FILES.sqlite(result.batchId)}\`：SQLite（samples / components / process_steps / formulation_context / observations / test_conditions / probe_conditions / documents 八表，可 SQL 查询）`);
  lines.push('- `result.json`：完整结构化结果（含全部字段与统计）');
  lines.push('- `evidence_ledger.csv` / `audit_report.json` / `audit_report.md`：逐条证据台账、机器可读与可读的证据/一致性审计报告（嵌入 `result.json` 的 `audit` 为不含逐条 ledger 的摘要）');
  lines.push('- `docs/*.json`：每篇文献的抽取明细');
  lines.push('');
  return lines.join('\n');
}

export function writeBatchFiles(batchDir, result, log = makeLogger(), opts = {}) {
  fs.mkdirSync(batchDir, { recursive: true });
  const samples = sampleRows(result);
  const observations = observationRows(result);
  const probeConditions = probeConditionRows(result);
  const testConditions = deriveTestConditionRows(result);
  const flatComponents = normalizedComponentFlatRows(result, samples);
  const components = normalizedComponentRows(result, samples, flatComponents);
  const componentColumns = formulationColumns(components);
  const processSteps = processStepRows(result);
  const formulationContext = formulationContextRows(result);
  const normalizedCompCount = flatComponents.filter((c) => c.normalization_status === 'complete' || c.normalization_status === 'partial').length;
  const completeGroups = new Set(flatComponents.filter((c) => c.normalization_status === 'complete').map((c) => c.normalization_group)).size;
  const partialGroups = new Set(flatComponents.filter((c) => c.normalization_status === 'partial').map((c) => c.normalization_group)).size;
  const documents = (result.docs ?? []).map((d) => docToRow(d, result.batchId, result.pluginVersion || ''));
  result.samples = samples;
  result.observations = observations;
  result.probeConditions = probeConditions;
  result.testConditions = testConditions;
  result.components = components;
  result.processSteps = processSteps;
  result.formulationContext = formulationContext;

  // Evidence audit runs after normalized rows exist but before human-readable
  // notes/report are built, so the gate and counts describe exactly this export.
  let auditFull = null;
  const priorAuditFilesExist = result.audit && result.audit.schemaVersion === AUDIT_SCHEMA_VERSION
    && [AUDIT_LEDGER_FILE, AUDIT_REPORT_FILE, AUDIT_MARKDOWN_FILE].every((f) => fs.existsSync(path.join(batchDir, f)));
  if (opts.pagesByDoc && typeof opts.pagesByDoc.get === 'function' && opts.pagesByDoc.size > 0) {
    auditFull = auditBatch(result, { pagesByDoc: opts.pagesByDoc });
  } else if (!priorAuditFilesExist) {
    // Faithful degraded mode: no page text was retained (legacy cache/batch),
    // so only consistency and stored flags can be audited.
    auditFull = auditBatch(result);
  }
  if (auditFull) result.audit = compactAudit(auditFull);

  const files = [];
  const write = (name, content) => {
    const file = path.join(batchDir, name);
    fs.writeFileSync(file, content, 'utf8');
    files.push(name);
  };
  write(BATCH_FILES.samples, toCsv(samples, SAMPLE_COLUMNS));
  write(BATCH_FILES.components, toCsv(components, componentColumns));
  write(BATCH_FILES.processSteps, toCsv(processSteps, PROCESS_STEP_COLUMNS));
  write(BATCH_FILES.formulationContext, toCsv(formulationContext, FORMULATION_CONTEXT_COLUMNS));
  write(BATCH_FILES.observations, toCsv(observations, OBSERVATION_COLUMNS));
  write(BATCH_FILES.testConditions, toCsv(testConditions, TEST_CONDITION_COLUMNS));
  write(BATCH_FILES.probeConditions, toCsv(probeConditions, PROBE_CONDITION_COLUMNS));
  write(BATCH_FILES.documents, toCsv(documents, DOC_COLUMNS));

  const noteRows = [
    ['项目', '说明'],
    ['批次', result.batchId],
    ['生成时间', result.createdAt],
    ['插件版本', result.pluginVersion || '未记录（旧批次）'],
    ['构建标记', result.buildMark || ''],
    ['版本标注', '批次级 pluginVersion 为生成该批次的插件版本；documents.csv、SQLite documents 与 docs/*.json 的 plugin_version 为该文献最初抽取时的插件版本（缓存命中保留原版本，旧数据未记录时留空）。'],
    ['输出性质', '独立新批次表；不写回 Zotero / 金标准 / 现有库'],
    ['样品数', String(samples.length)],
    ['样品编号规则', 'F001… 为配方抽取建立的样品；U001… 为仅由性能观测标签自动补建的样品；批次内递增，跨批次可能重复。'],
    ['配方行数（一行一个配方）', String(components.length)],
    ['结构化配方组分条目数', String(flatComponents.length)],
    ['有结构化组分的样品数', String(samples.filter((s) => Number(s.component_count) > 0).length)],
    ['结构化工艺步骤数', String(processSteps.length)],
    ['工艺步骤证据核验通过', `${processSteps.filter((p) => p.evidence_verified === true).length} / ${processSteps.length}`],
    ['有结构化工艺步骤的样品数', String(samples.filter((s) => Number(s.process_step_count) > 0).length)],
    ['结构化配方上下文记录数', String(formulationContext.length)],
    ['配方上下文证据核验通过', `${formulationContext.filter((c) => c.evidence_verified === true).length} / ${formulationContext.length}`],
    ['有结构化配方上下文的样品数', String(samples.filter((s) => Number(s.formulation_context_count) > 0).length)],
    ['观测数', String(observations.length)],
    ['探针初粘观测数', String(observations.filter((o) => isProbeProperty(o.property)).length)],
    ['结构化探针条件记录数', String(probeConditions.length)],
    ['结构化测试条件记录数（全类型）', String(testConditions.length)],
    ['测试条件证据核验通过', `${testConditions.filter((p) => p.condition_evidence_verified === true).length} / ${testConditions.length}`],
    ['证据核验通过', `${observations.filter((o) => o.evidence_verified === true).length} / ${observations.length}`],
    ['探针条件证据核验通过', `${probeConditions.filter((p) => p.probe_condition_verified === true).length} / ${probeConditions.length}`],
    ['证据审计结论', result.audit ? `${result.audit.summary.gate}（错误 ${result.audit.summary.errors}，告警 ${result.audit.summary.warnings}）` : ''],
    ['证据审计依据', result.audit ? `${result.audit.basis}（${result.audit.documentsWithSuppliedPages}/${result.audit.documentsInBatch} 份文档带页文本）` : ''],
    ['证据审计范围', 'evidence_ledger.csv 逐条登记观测、探针条件、统一测试条件、工艺步骤、配方上下文；核对引文定位、数值字面出现、引用/计数完整性及探针/搭接几何。只是词法/结构检查，不是语义真值或实验有效性认证；无页文本时 match_level=not_rechecked，不宣称重新核对原文。'],
    ['证据审计处理', 'pass_with_warnings 建议人工抽检 numeric_literal_* / weak_quote_match 等告警；review_required 先处理 fail 与批次级错误。审计不修改任何抽取值、金标准或历史批次。'],
    ['模型', result.llm?.lastBackend || ''],
    ['说明', 'value_original/unit_original 为原文口径；value_standard/unit_standard 为标准单位；evidence_verified 为证据片段是否在对应页匹配。'],
    ['说明', 'is_estimated=TRUE 表示论文自身的模型预测/理论计算值；quality_flag 含 unverified / unit_missing / model_predicted 等标记。'],
    ['说明', '未标单位且无法推断时 value_standard 留空；本批数据为机器抽取，发表或对外使用前请人工抽查 evidence_quote。'],
    ['探针测试条件', 'probe_conditions 子表按 observation_id 与探针初粘观测（probe_tack / probe_tack_N）一对一关联；缺值留空，不填默认值；contact_pressure 是加载条件，不是初粘峰值。'],
    ['探针条件派生', '仅平头圆柱且直径已知：A=πd²/4；标记 derived_flat_probe 的 contact_force_N 或 contact_pressure_kPa 为程序按名义面积派生；球形/未知形状不派生。probe_condition_verified 仅表示条件证据文本是否在该文档中匹配。'],
    ['通用测试条件', 'test_conditions.csv / 测试条件 sheet / SQLite test_conditions 表与 observations.observation_id 一对一；按 test_type（probe_tack / loop_tack / rolling_ball / peel / static_shear）组织专有名词列。探针初粘条件自 probe_conditions 投影并保留原表；其余类型记录各自条件，不改变主观测值。'],
    ['通用条件单位与派生', '温度°C、湿度%、速度mm/s、时间s、尺寸mm/mm²、载荷N；质量表示的持粘载荷标记 reported_mass_as_load；搭接面积优先原文值，缺失时仅由宽×长派生并标记 derived_width_x_length。未报告留空，不填默认值。condition_evidence_verified 仅表示条件证据能否在该文档匹配。'],
    ['配方组分', 'components.csv / 配方组分 sheet / SQLite components 表为宽表：一行且仅一行代表一个配方（样品），同一配方的全部原料都保留在该行。固定列为 batch_id、sample_id、sample_label、component_count；每种原料按名称展开为一列 ingredient:<原料名>，单元格为原文用量+单位（有基准时以 [基准] 标注，同一原料多次出现用分号合并在同一格）；最后一列 components_json 保存该配方全部组分的详细数组（原始 amount_value/amount_text/unit/basis/note + 派生归一化字段）。不抽取、不输出 role。amount_value 仅在单一明确数值时填写，amount_text 保留原文表达式；不补造缺失用量、不强制补足 100%。'],
    ['配方组分归一化', `已归一化 ${normalizedCompCount} / ${flatComponents.length} 个组分条目（complete 组 ${completeGroups}，partial 组 ${partialGroups}；共 ${components.length} 个配方行）。normalized_fraction 只在同一样品、同一计量单位族且同一 basis 的组内计算（组内合计为 1，范围 0–1）；逐组分数值保存在 components_json 与 samples.components_json 中，原始 amount_value/unit/basis 保留，单位换算仅用于组内占比。`],
    ['配方组分归一化状态', 'complete=该组覆盖样品全部结构化组分；partial=只归一该组，样品另有组分未纳入（其他单位族/基准或未定量）；not_normalizable=未归一，normalized_fraction 留空，原因见 normalization_note。不跨单位族或 basis，不把当量(eq)等非组成单位归一；ratio 仅在自身 ratio 组内计算相对份额，不与质量/摩尔/百分比混合；不对缺量/负值/零合计归一，不补造缺失值，也不强行补足 100%。归一化是描述性派生特征，不等于物料平衡或配方完整性得到证实。'],
    ['工艺步骤', 'process_steps.csv / 工艺步骤 sheet / SQLite process_steps 表：一行一步，按样品 step_index 排序；step_type 受控；数值列单位固定为 °C、s、°C/min、kPa、%、mJ/cm²、nm、m/min、µm，仅原文明确报告时填写并换算，否则留空；未报告≠0。evidence_quote/evidence_page 为逐字证据与核验页码，evidence_verified 仅表示能否在文本层匹配。'],
    ['配方上下文', 'formulation_context.csv / 配方上下文 sheet / SQLite formulation_context 表：一行一个配方状态/特性，受控 property 与规范单位（wt%、mPa·s、无量纲、g/cm3、%、g/mol、mg KOH/g、°C；外观/混配比/other 为文本）。value_numeric 仅在单一明确数值且单位可规范化时填写，否则留空并保留 value_text；basis 为原文依据；不重复组分/步骤/测试条件，不从自由文本猜造。条目带 evidence_quote/evidence_page/evidence_verified。'],
    ['样品与性能关联', 'exact=规范化标签精确匹配；alias=代码别名唯一匹配；llm_matched=模型按配方/工艺/上下文对齐；auto_created=未能确认，保留原标签并另建 U 开头样品。observations.sample_label_original 保留原标签。'],
  ];
  const xlsx = buildXlsx([
    { name: '样品配方', rows: sheetRows(samples, SAMPLE_COLUMNS) },
    { name: '配方组分', rows: sheetRows(components, componentColumns) },
    { name: '工艺步骤', rows: sheetRows(processSteps, PROCESS_STEP_COLUMNS) },
    { name: '配方上下文', rows: sheetRows(formulationContext, FORMULATION_CONTEXT_COLUMNS) },
    { name: '性能观测', rows: sheetRows(observations, OBSERVATION_COLUMNS) },
    { name: '测试条件', rows: sheetRows(testConditions, TEST_CONDITION_COLUMNS) },
    { name: '探针测试条件', rows: sheetRows(probeConditions, PROBE_CONDITION_COLUMNS) },
    { name: '文献清单', rows: sheetRows(documents, DOC_COLUMNS) },
    { name: '说明', rows: noteRows },
  ]);
  const xlsxName = BATCH_FILES.xlsx(result.batchId);
  fs.writeFileSync(path.join(batchDir, xlsxName), xlsx);
  files.push(xlsxName);

  const sqliteName = BATCH_FILES.sqlite(result.batchId);
  const sqliteOk = writeSqlite(
    path.join(batchDir, sqliteName), result.batchId, samples, observations, documents, probeConditions, components,
    testConditions, processSteps, formulationContext, log,
  );
  if (sqliteOk) files.push(sqliteName);

  if (auditFull) {
    write(BATCH_FILES.auditLedger, toCsv(auditFull.ledger, EVIDENCE_LEDGER_COLUMNS));
    writeJsonAtomic(path.join(batchDir, BATCH_FILES.auditReport), auditFull);
    files.push(BATCH_FILES.auditReport);
    write(BATCH_FILES.auditMarkdown, `${buildAuditMarkdown(auditFull)}\n`);
  } else if (priorAuditFilesExist) {
    files.push(BATCH_FILES.auditLedger, BATCH_FILES.auditReport, BATCH_FILES.auditMarkdown);
  }
  write(BATCH_FILES.report, buildMarkdownReport(result));
  writeJsonAtomic(path.join(batchDir, BATCH_FILES.json), {
    ...result,
    documents,
    files,
  });
  return {
    files,
    counts: {
      documents: documents.length, samples: samples.length, components: flatComponents.length,
      formulationRows: components.length, ingredientColumns: componentColumns.length - 5,
      normalizedComponents: flatComponents.filter((c) => c.normalization_status === 'complete' || c.normalization_status === 'partial').length,
      completeNormalizationGroups: new Set(flatComponents.filter((c) => c.normalization_status === 'complete').map((c) => c.normalization_group)).size,
      partialNormalizationGroups: new Set(flatComponents.filter((c) => c.normalization_status === 'partial').map((c) => c.normalization_group)).size,
      observations: observations.length,
      processSteps: processSteps.length, verifiedProcessSteps: processSteps.filter((p) => p.evidence_verified === true).length,
      formulationContext: formulationContext.length, verifiedFormulationContext: formulationContext.filter((c) => c.evidence_verified === true).length,
      probeObservations: observations.filter((o) => isProbeProperty(o.property)).length, probeConditions: probeConditions.length,
      testConditions: testConditions.length, verifiedTestConditions: testConditions.filter((t) => t.condition_evidence_verified === true).length,
      auditGate: result.audit?.summary?.gate || '', auditErrors: result.audit?.summary?.errors ?? 0,
      auditWarnings: result.audit?.summary?.warnings ?? 0, auditLedgerRows: result.audit?.summary?.ledgerRows ?? 0,
    },
  };
}
