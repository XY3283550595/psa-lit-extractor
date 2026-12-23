// Batch writers: CSV / XLSX / JSON / SQLite + human-readable report. No dependency on extract.js.
import fs from 'node:fs';
import path from 'node:path';
import { toCsv, fmtDate, makeLogger } from './util.js';
import { buildXlsx } from './xlsx.js';

export const SAMPLE_COLUMNS = [
  'batch_id', 'sample_id', 'doi', 'source', 'year', 'title', 'system', 'subsystem', 'sample_label', 'substrates',
  'formulation', 'process', 'conditions_raw', 'data_level', 'evidence', 'is_estimated', 'source_file', 'page',
  'formulation_raw', 'process_raw', 'test_conditions_summary', 'sample_role', 'source_type', 'si_status', 'notes',
  'extraction_model', 'extracted_at', 'evidence_verified',
];

export const OBSERVATION_COLUMNS = [
  'batch_id', 'observation_id', 'sample_id', 'sample_label', 'doi', 'source_id', 'system', 'property',
  'peel_angle', 'angle_basis', 'value_original', 'unit_original', 'value_standard', 'unit_standard',
  'substrate', 'test_method', 'test_temperature_C', 'dwell_time_original', 'is_estimated', 'quality_flag',
  'source_file', 'page', 'evidence', 'evidence_quote', 'evidence_verified', 'data_level', 'notes',
  'condition', 'replicates', 'extraction_model', 'extracted_at',
];

export const DOC_COLUMNS = [
  'batch_id', 'doc_key', 'title', 'doi', 'year', 'source', 'source_type', 'file', 'status', 'num_pages',
  'text_chars', 'sample_chunks', 'observation_chunks', 'samples', 'observations', 'verified', 'verified_rate',
  'errors', 'duration_s', 'model',
];

export const BATCH_FILES = {
  samples: 'samples.csv',
  observations: 'observations.csv',
  documents: 'documents.csv',
  xlsx: (batch) => `PSA_${batch}.xlsx`,
  sqlite: (batch) => `PSA_${batch}.sqlite`,
  report: 'extraction_report.md',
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

export function docToRow(doc, batchId) {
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
  };
}

function sampleRows(result) {
  return (result.samples ?? []).map((s) => ({ ...s, batch_id: result.batchId }));
}
function observationRows(result) {
  return (result.observations ?? []).map((o) => ({ ...o, batch_id: result.batchId }));
}

function writeSqlite(file, batch, samples, observations, documents, log) {
  let sqlite;
  try { sqlite = process.getBuiltinModule ? process.getBuiltinModule('node:sqlite') : null; } catch { sqlite = null; }
  if (!sqlite) { log('node:sqlite unavailable; skipped SQLite export', 'warn'); return false; }
  try {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
    const db = new sqlite.DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE samples (
        batch_id TEXT, sample_id TEXT PRIMARY KEY, doi TEXT, source TEXT, year INTEGER, title TEXT, system TEXT,
        subsystem TEXT, sample_label TEXT, substrates TEXT, formulation TEXT, process TEXT, conditions_raw TEXT,
        data_level TEXT, evidence TEXT, is_estimated INTEGER, source_file TEXT, page INTEGER, formulation_raw TEXT,
        process_raw TEXT, test_conditions_summary TEXT, sample_role TEXT, source_type TEXT, si_status TEXT, notes TEXT,
        extraction_model TEXT, extracted_at TEXT, evidence_verified TEXT
      )`);
      db.exec(`CREATE TABLE observations (
        batch_id TEXT, observation_id TEXT PRIMARY KEY, sample_id TEXT, sample_label TEXT, doi TEXT, source_id TEXT,
        system TEXT, property TEXT, peel_angle TEXT, angle_basis TEXT, value_original REAL, unit_original TEXT,
        value_standard REAL, unit_standard TEXT, substrate TEXT, test_method TEXT, test_temperature_C REAL,
        dwell_time_original TEXT, is_estimated INTEGER, quality_flag TEXT, source_file TEXT, page INTEGER,
        evidence TEXT, evidence_quote TEXT, evidence_verified INTEGER, data_level TEXT, notes TEXT, condition TEXT,
        replicates TEXT, extraction_model TEXT, extracted_at TEXT
      )`);
      db.exec(`CREATE TABLE documents (
        batch_id TEXT, doc_key TEXT PRIMARY KEY, title TEXT, doi TEXT, year INTEGER, source TEXT, source_type TEXT,
        file TEXT, status TEXT, num_pages INTEGER, text_chars INTEGER, sample_chunks INTEGER, observation_chunks INTEGER,
        samples INTEGER, observations INTEGER, verified INTEGER, verified_rate TEXT, errors TEXT, duration_s REAL, model TEXT
      )`);
      const insert = (table, cols, row) => {
        const stmt = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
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
      db.exec('CREATE INDEX idx_obs_sample ON observations(sample_id)');
      db.exec('CREATE INDEX idx_obs_property ON observations(property)');
      db.exec('CREATE INDEX idx_smp_doi ON samples(doi)');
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
  const lines = [];
  lines.push(`# 压敏胶文献数据抽取报告 · ${result.batchId}`);
  lines.push('');
  lines.push(`- 生成时间：${result.createdAt}`);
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
  lines.push(`| 性能观测记录 | ${(result.observations ?? []).length} |`);
  const obs = result.observations ?? [];
  const verified = obs.filter((o) => o.evidence_verified === true).length;
  lines.push(`| 证据通过核验 | ${verified} / ${obs.length}${obs.length ? `（${Math.round((verified / obs.length) * 100)}%）` : ''} |`);
  lines.push(`| 自动补建样品（仅有观测标签） | ${(result.samples ?? []).filter((s) => s.sample_role === 'auto_created').length} |`);
  lines.push(`| 去重删除的重复观测 | ${result.deduped ?? 0} |`);
  lines.push('');
  lines.push('## 文献明细');
  lines.push('');
  lines.push('| 文献 | DOI | 页数 | 字符数 | 分块(配方/观测) | 样品 | 观测 | 证据核验 | 状态 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const d of docs) {
    const row = docToRow(d, result.batchId);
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
  lines.push('- 本批次结果独立存放，**不会写回** Zotero、金标准 CSV 或任何现有数据库。');
  lines.push('');
  lines.push('## 文件');
  lines.push('');
  lines.push('- `samples.csv` / `observations.csv` / `documents.csv`：UTF-8 BOM CSV（Excel 可直接打开）');
  lines.push(`- \`${BATCH_FILES.xlsx(result.batchId)}\`：Excel（样品配方 / 性能观测 / 文献清单 / 说明）`);
  lines.push(`- \`${BATCH_FILES.sqlite(result.batchId)}\`：SQLite（samples / observations / documents 三表，可 SQL 查询）`);
  lines.push('- `result.json`：完整结构化结果（含全部字段与统计）');
  lines.push('- `docs/*.json`：每篇文献的抽取明细');
  lines.push('');
  return lines.join('\n');
}

export function writeBatchFiles(batchDir, result, log = makeLogger()) {
  fs.mkdirSync(batchDir, { recursive: true });
  const samples = sampleRows(result);
  const observations = observationRows(result);
  const documents = (result.docs ?? []).map((d) => docToRow(d, result.batchId));
  result.samples = samples;
  result.observations = observations;

  const files = [];
  const write = (name, content) => {
    const file = path.join(batchDir, name);
    fs.writeFileSync(file, content, 'utf8');
    files.push(name);
  };
  write(BATCH_FILES.samples, toCsv(samples, SAMPLE_COLUMNS));
  write(BATCH_FILES.observations, toCsv(observations, OBSERVATION_COLUMNS));
  write(BATCH_FILES.documents, toCsv(documents, DOC_COLUMNS));

  const noteRows = [
    ['项目', '说明'],
    ['批次', result.batchId],
    ['生成时间', result.createdAt],
    ['输出性质', '独立新批次表；不写回 Zotero / 金标准 / 现有库'],
    ['样品数', String(samples.length)],
    ['观测数', String(observations.length)],
    ['证据核验通过', `${observations.filter((o) => o.evidence_verified === true).length} / ${observations.length}`],
    ['模型', result.llm?.lastBackend || ''],
    ['说明', 'value_original/unit_original 为原文口径；value_standard/unit_standard 为标准单位；evidence_verified 为证据片段是否在对应页匹配。'],
    ['说明', 'is_estimated=TRUE 表示论文自身的模型预测/理论计算值；quality_flag 含 unverified / unit_missing / model_predicted 等标记。'],
    ['说明', '未标单位且无法推断时 value_standard 留空；本批数据为机器抽取，发表或对外使用前请人工抽查 evidence_quote。'],
  ];
  const xlsx = buildXlsx([
    { name: '样品配方', rows: sheetRows(samples, SAMPLE_COLUMNS) },
    { name: '性能观测', rows: sheetRows(observations, OBSERVATION_COLUMNS) },
    { name: '文献清单', rows: sheetRows(documents, DOC_COLUMNS) },
    { name: '说明', rows: noteRows },
  ]);
  const xlsxName = BATCH_FILES.xlsx(result.batchId);
  fs.writeFileSync(path.join(batchDir, xlsxName), xlsx);
  files.push(xlsxName);

  const sqliteName = BATCH_FILES.sqlite(result.batchId);
  const sqliteOk = writeSqlite(path.join(batchDir, sqliteName), result.batchId, samples, observations, documents, log);
  if (sqliteOk) files.push(sqliteName);

  write(BATCH_FILES.report, buildMarkdownReport(result));
  writeJsonAtomic(path.join(batchDir, BATCH_FILES.json), {
    ...result,
    documents,
    files,
  });
  return { files, counts: { documents: documents.length, samples: samples.length, observations: observations.length } };
}
