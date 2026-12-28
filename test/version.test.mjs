import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PLUGIN_VERSION, BUILD_MARK, parseCsv } from '../src/util.js';
import { BATCH_FILES, DOC_COLUMNS, writeBatchFiles } from '../src/export.js';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));

function doc(key, pluginVersion) {
  const d = {
    key, title: `Fixture ${key}`, doi: `10.1000/${key}`, year: 2026, source: 'local', source_type: 'pdf',
    file: `${key}.pdf`, status: 'done', numPages: 1, textChars: 42, samples: [], observations: [], errors: [], durationMs: 120, model: 'fake',
  };
  if (pluginVersion !== undefined) d.pluginVersion = pluginVersion;
  return d;
}

function batchResult(batchId, legacy = false) {
  const r = {
    batchId, batchDir: '', status: 'done', createdAt: '2026-12-25 12:00:00',
    docs: [doc('doc_new', legacy ? undefined : PLUGIN_VERSION), doc('doc_cached', legacy ? undefined : '0.6.0-origin')],
    samples: [], observations: [], errors: [], llm: {}, durationMs: 10, finishedAt: '2026-12-25 12:00:01',
  };
  if (!legacy) { r.pluginVersion = PLUGIN_VERSION; r.buildMark = BUILD_MARK; }
  return r;
}

function csvRows(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

test('plugin version is sourced from package.json', () => {
  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.match(PLUGIN_VERSION, /^\d+\.\d+\.\d+/);
  assert.equal(BUILD_MARK, 'timestamped-extraction-folders-v1');
  assert.equal(DOC_COLUMNS.at(-1), 'plugin_version');
});

test('export stamps batch version while documents keep their original extraction version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-version-'));
  try {
    const outDir = path.join(root, 'VER-1');
    const res = batchResult('VER-1');
    const w = writeBatchFiles(outDir, res, () => {});
    assert.ok(w.files.includes('documents.csv'));

    const docs = csvRows(path.join(outDir, BATCH_FILES.documents));
    assert.deepEqual(docs.map((d) => [d.doc_key, d.plugin_version]), [
      ['doc_new', PLUGIN_VERSION], ['doc_cached', '0.6.0-origin'],
    ]);

    const json = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    assert.equal(json.pluginVersion, PLUGIN_VERSION);
    assert.equal(json.buildMark, BUILD_MARK);
    assert.deepEqual(json.documents.map((d) => d.plugin_version), [PLUGIN_VERSION, '0.6.0-origin']);
    assert.deepEqual(json.docs.map((d) => d.pluginVersion), [PLUGIN_VERSION, '0.6.0-origin']);

    const report = fs.readFileSync(path.join(outDir, BATCH_FILES.report), 'utf8');
    assert.ok(report.includes(`- 插件版本：${PLUGIN_VERSION}（构建标记：${BUILD_MARK}）`));

    const xlsx = fs.readFileSync(path.join(outDir, BATCH_FILES.xlsx(res.batchId)));
    assert.ok(xlsx.includes(Buffer.from(PLUGIN_VERSION, 'utf8')));
    assert.ok(xlsx.includes(Buffer.from('plugin_version', 'utf8')));
    assert.ok(xlsx.includes(Buffer.from('版本标注', 'utf8')));

    const db = new DatabaseSync(path.join(outDir, BATCH_FILES.sqlite(res.batchId)), { readOnly: true });
    try {
      const cols = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
      assert.ok(cols.includes('plugin_version'));
      const rows = db.prepare('SELECT doc_key, plugin_version FROM documents ORDER BY doc_key').all();
      assert.deepEqual(rows.map((r) => [r.doc_key, r.plugin_version]), [
        ['doc_cached', '0.6.0-origin'], ['doc_new', PLUGIN_VERSION],
      ]);
    } finally { db.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('re-exporting a legacy batch does not invent a plugin version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-version-legacy-'));
  try {
    const outDir = path.join(root, 'VER-OLD');
    const res = batchResult('VER-OLD', true);
    writeBatchFiles(outDir, res, () => {});

    const docs = csvRows(path.join(outDir, BATCH_FILES.documents));
    assert.deepEqual(docs.map((d) => [d.doc_key, d.plugin_version]), [['doc_new', ''], ['doc_cached', '']]);

    const json = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    assert.equal(Object.hasOwn(json, 'pluginVersion'), false);
    assert.equal(Object.hasOwn(json, 'buildMark'), false);
    assert.ok(json.documents.every((d) => d.plugin_version === ''));
    assert.ok(json.docs.every((d) => !Object.hasOwn(d, 'pluginVersion')));

    const report = fs.readFileSync(path.join(outDir, BATCH_FILES.report), 'utf8');
    assert.ok(report.includes('- 插件版本：未记录（旧批次）'));
    const xlsx = fs.readFileSync(path.join(outDir, BATCH_FILES.xlsx(res.batchId)));
    assert.ok(xlsx.includes(Buffer.from('未记录（旧批次）', 'utf8')));

    const db = new DatabaseSync(path.join(outDir, BATCH_FILES.sqlite(res.batchId)), { readOnly: true });
    try {
      const rows = db.prepare('SELECT plugin_version FROM documents').all();
      assert.equal(rows.length, 2);
      assert.ok(rows.every((r) => r.plugin_version == null || r.plugin_version === ''));
    } finally { db.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
