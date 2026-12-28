import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import {
  extractionTimeName, reserveExtractionDir, BUILD_MARK, PLUGIN_VERSION,
} from '../src/util.js';
import { resolveBatchDir } from '../src/backtest.js';
import { buildDataset } from '../src/dataset.js';

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function registerTools(config) {
  const registered = new Map();
  const ctx = {
    tools: { register(tool) { registered.set(tool.name, tool); return () => {}; } },
    effect(fn) { return fn(); },
    get() { return undefined; },
  };
  apply(ctx, config);
  return registered;
}

function fixtureResult(batchId, dir, docKey, doi) {
  const sample = { sample_id: 'F001', sample_label: `PSA-${docKey}`, sample_role: 'formulation', system: 'acrylic', formulation: 'fixture recipe' };
  const observation = {
    observation_id: `${docKey}1`, sample_id: 'F001', sample_label: sample.sample_label, sample_label_original: sample.sample_label,
    link_status: 'exact', property: 'peel_180', value_original: 1.5, unit_original: 'N/mm', value_standard: 1.5, unit_standard: 'N/mm',
    peel_angle: '180', substrate: 'steel', test_method: '180 peel', is_estimated: false, quality_flag: 'ok',
    evidence_verified: true, page: 1, test_condition: null,
  };
  const doc = {
    key: docKey, title: `Paper ${docKey}`, doi, year: 2026, source: 'local', source_type: 'pdf', file: `${docKey}.pdf`,
    status: 'done', pluginVersion: PLUGIN_VERSION, samples: [sample], observations: [observation], errors: [], durationMs: 12,
  };
  return {
    batchId, batchDir: dir, status: 'done', createdAt: '2026-12-28 19:00:00', finishedAt: '2026-12-28 19:00:02',
    pluginVersion: PLUGIN_VERSION, buildMark: BUILD_MARK, docs: [doc], samples: [sample], observations: [observation],
    components: [], probeConditions: [], testConditions: [], processSteps: [], formulationContext: [], errors: [],
    llm: { calls: 0 }, durationMs: 2000,
  };
}

function writeResult(dir, result) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
}

test('v0.11.1: extraction folders use local start time and never collide', () => {
  assert.equal(BUILD_MARK, 'timestamped-extraction-folders-v1');
  const root = makeTemp('psa-rundir-');
  try {
    const when = new Date(2026, 0, 2, 3, 4, 5);
    assert.equal(extractionTimeName(when), '20260102-030405');
    const first = reserveExtractionDir(root, when);
    const second = reserveExtractionDir(root, when);
    assert.equal(path.basename(first), '20260102-030405');
    assert.equal(path.basename(second), '20260102-030405-2');
    for (const dir of [first, second]) {
      assert.ok(fs.statSync(dir).isDirectory());
      assert.ok(fs.statSync(path.join(dir, 'docs')).isDirectory());
    }
    assert.equal(path.dirname(first), path.resolve(root));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('v0.11.1: psa_extract creates a fresh time folder per run, keeps batchId logical, and psa_status resolves it', async () => {
  const root = makeTemp('psa-rundir-tool-');
  try {
    const tools = registerTools({ outputDir: root, llmBackend: 'harness' });
    const extract = tools.get('psa_extract');
    const status = tools.get('psa_status');
    assert.ok(extract && status);
    const missingPdf = path.join(root, 'does-not-exist.pdf');

    const beforeStamp = extractionTimeName(new Date());
    const first = await extract.execute({ paths: [missingPdf], batchId: 'CUSTOM-ID', outputDir: root });
    const afterStamp = extractionTimeName(new Date());
    assert.match(first.error, /没有找到 PDF/);
    assert.equal(first.batchId, 'CUSTOM-ID');
    const firstDir = first.batchDir;
    assert.notEqual(path.basename(firstDir), 'CUSTOM-ID');
    assert.match(path.basename(firstDir), /^\d{8}-\d{6}(-\d+)?$/);
    assert.ok([beforeStamp, afterStamp].includes(path.basename(firstDir)), 'folder name is the local extraction start time');
    assert.ok(fs.existsSync(path.join(firstDir, 'progress.json')));
    const firstProgress = JSON.parse(fs.readFileSync(path.join(firstDir, 'progress.json'), 'utf8'));
    assert.equal(firstProgress.batchId, 'CUSTOM-ID');
    assert.equal(firstProgress.status, 'failed');

    // Same logical batchId again: a new independent folder, never reusing/overwriting the previous one.
    const second = await extract.execute({ paths: [missingPdf], batchId: 'CUSTOM-ID', outputDir: root, overwrite: true });
    assert.match(second.error, /没有找到 PDF/);
    assert.equal(second.batchId, 'CUSTOM-ID');
    const secondDir = second.batchDir;
    assert.notEqual(path.resolve(secondDir), path.resolve(firstDir));
    assert.match(path.basename(secondDir), /^\d{8}-\d{6}(-\d+)?$/);
    assert.notEqual(path.basename(secondDir), 'CUSTOM-ID');
    assert.ok(fs.existsSync(path.join(firstDir, 'progress.json')), 'first run folder remains untouched');

    const customDirs = [firstDir, secondDir].sort((a, b) =>
      fs.statSync(path.join(b, 'progress.json')).mtimeMs - fs.statSync(path.join(a, 'progress.json')).mtimeMs);
    const st = await status.execute({ batch: 'CUSTOM-ID', outputDir: root });
    assert.equal(st.error, undefined);
    assert.equal(st.batchId, 'CUSTOM-ID');
    assert.equal(path.resolve(st.batchDir), path.resolve(customDirs[0]));
    assert.equal(st.running, false);
    assert.equal(st.result, null);
    const recentEntry = st.recent.find((r) => path.resolve(r.batchDir) === path.resolve(secondDir));
    assert.equal(recentEntry.batchId, 'CUSTOM-ID');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('v0.11.1: logical batchId, timestamp folder, absolute dir and legacy layout all resolve; export/dataset/status keep working', async () => {
  const root = makeTemp('psa-rundir-resolve-');
  try {
    const tools = registerTools({ outputDir: root, llmBackend: 'harness' });
    const status = tools.get('psa_status');
    const exporter = tools.get('psa_export');

    // Legacy direct batchId folder written by older plugin versions stays readable.
    const legacyDir = path.join(root, 'OLD-LEGACY');
    writeResult(legacyDir, fixtureResult('OLD-LEGACY', legacyDir, 'L', '10.1000/legacy'));
    const oldTime = new Date('2025-01-01T00:00:00Z');
    fs.utimesSync(legacyDir, oldTime, oldTime);
    fs.utimesSync(path.join(legacyDir, 'result.json'), oldTime, oldTime);
    assert.equal(path.resolve(resolveBatchDir(root, 'OLD-LEGACY')), path.resolve(legacyDir));

    // New timestamp folder carrying a logical batchId; xlsx/sqlite keep the batchId in their names.
    const timeDir = reserveExtractionDir(root, new Date(2026, 0, 2, 3, 4, 5));
    assert.equal(path.basename(timeDir), '20260102-030405');
    writeResult(timeDir, fixtureResult('DONE-LOGICAL', timeDir, 'A', '10.1000/a'));
    const laterTime = new Date('2026-01-02T03:04:06Z');
    fs.utimesSync(path.join(timeDir, 'result.json'), laterTime, laterTime);

    assert.equal(path.resolve(resolveBatchDir(root, 'DONE-LOGICAL')), path.resolve(timeDir));
    assert.equal(path.resolve(resolveBatchDir(root, '20260102-030405')), path.resolve(timeDir));
    assert.equal(path.resolve(resolveBatchDir(root, timeDir)), path.resolve(timeDir));
    assert.equal(path.resolve(resolveBatchDir(root, 'latest')), path.resolve(timeDir));
    assert.throws(() => resolveBatchDir(root, 'NO-SUCH-BATCH'), /找不到批次/);

    const st = await status.execute({ batch: 'DONE-LOGICAL', outputDir: root });
    assert.equal(st.error, undefined);
    assert.equal(st.batchId, 'DONE-LOGICAL');
    assert.equal(st.result.batchId, 'DONE-LOGICAL');
    assert.equal(st.result.status, 'done');
    assert.equal(st.running, false);
    assert.equal(path.basename(st.files.xlsx), 'PSA_DONE-LOGICAL.xlsx');
    assert.equal(path.dirname(st.files.xlsx), timeDir);
    assert.equal(path.basename(st.files.sqlite), 'PSA_DONE-LOGICAL.sqlite');
    assert.ok(st.recent.some((r) => r.batchId === 'DONE-LOGICAL' && path.basename(r.batchDir) === '20260102-030405'));
    assert.ok(st.recent.some((r) => r.batchId === 'OLD-LEGACY'));

    const ex = await exporter.execute({ batch: 'DONE-LOGICAL', outputDir: root });
    assert.equal(ex.error, undefined);
    assert.equal(ex.batchId, 'DONE-LOGICAL');
    assert.equal(path.dirname(ex.files.xlsx), timeDir);
    assert.equal(path.basename(ex.files.xlsx), 'PSA_DONE-LOGICAL.xlsx');
    assert.equal(path.basename(ex.files.sqlite), 'PSA_DONE-LOGICAL.sqlite');
    assert.ok(fs.existsSync(path.join(timeDir, 'PSA_DONE-LOGICAL.xlsx')));

    // Dataset accepts the logical batchId and still sees old-style batch folders.
    const built = buildDataset({ outputDir: root, batchIds: ['DONE-LOGICAL'], seed: 42 });
    assert.equal(built.manifest.counts.documents, 1);
    assert.equal(built.manifest.counts.observations, 1);
    assert.equal(built.datasetRows.length, 1);
    const all = buildDataset({ outputDir: root, seed: 42 });
    assert.equal(all.manifest.counts.documents, 2);
    assert.throws(() => buildDataset({ outputDir: root, batchIds: ['NOT-THERE'], seed: 42 }), /找不到指定批次/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
