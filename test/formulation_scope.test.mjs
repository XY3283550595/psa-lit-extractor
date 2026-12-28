import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  ALL_FORMULATION_ASPECTS, FORMULATION_GROUPS, applyFormulationScope, formulationAspectEnabled,
  formulationAspectsPayload, isAllFormulationAspects, normalizeEnabledFormulationAspects,
  validateEnabledFormulationAspects,
} from '../src/formulation_scope.js';
import { ALL_METRICS, normalizeEnabledMetrics } from '../src/metrics.js';
import {
  SAMPLE_SYSTEM, sampleSystemFor, sampleUser, sampleUserForEnabled,
} from '../src/prompts.js';
import { createMetricsHandler } from '../src/settings.js';
import { cacheScope, docCacheKey } from '../src/cache.js';
import { runExtraction } from '../src/extract.js';
import { parseCsv } from '../src/util.js';

const HOST = '127.0.0.1:57858';

function fakeRes() {
  return {
    status: 0, headers: null, body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(data) { if (data !== undefined) this.body += String(data); },
  };
}

async function call(handler, { method = 'GET', headers = { host: HOST }, body } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.headers = headers;
  const res = fakeRes();
  await handler(req, res);
  let json = null;
  try { json = res.body ? JSON.parse(res.body) : null; } catch { /* leave null */ }
  return { status: res.status, json, text: res.body };
}

function fixture({
  metrics = ALL_METRICS,
  aspects = ALL_FORMULATION_ASPECTS,
  editorError = null,
  noEditor = false,
} = {}) {
  const state = {
    enabledMetrics: normalizeEnabledMetrics(metrics),
    enabledFormulationAspects: normalizeEnabledFormulationAspects(aspects),
  };
  const entry = { options: { id: 'include:psa-lit-extractor' }, marker: true };
  const edits = [];
  const ctx = {
    fiber: { entry },
    get(name) {
      if (name !== 'configEditor' || noEditor) return undefined;
      return {
        async edit(row, change) {
          edits.push({ row, beforeMetrics: structuredClone(state.enabledMetrics), beforeAspects: structuredClone(state.enabledFormulationAspects) });
          if (editorError) throw editorError;
          const next = change({
            enabledMetrics: state.enabledMetrics.slice(),
            enabledFormulationAspects: state.enabledFormulationAspects.slice(),
            apiKey: 'keep-me',
          });
          state.enabledMetrics = next.enabledMetrics.slice();
          state.enabledFormulationAspects = next.enabledFormulationAspects.slice();
          state.lastConfig = next;
        },
      };
    },
  };
  const getCfg = () => ({
    enabledMetrics: normalizeEnabledMetrics(state.enabledMetrics),
    enabledFormulationAspects: normalizeEnabledFormulationAspects(state.enabledFormulationAspects),
  });
  return { state, entry, edits, getCfg, handler: createMetricsHandler({ ctx, getCfg }) };
}

function tinyPdf(lines) {
  const stream = ['BT', '/F1 10 Tf', '40 770 Td', '14 TL'];
  for (const line of lines) stream.push(`(${line.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj T*`);
  stream.push('ET');
  const content = stream.join('\n');
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  bodies.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'ascii'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'ascii');
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'ascii');
}

function testCfg(outputDir, overrides = {}) {
  return {
    model: 'fake', llmBackend: 'harness', apiKey: '', chunkChars: 7000, sampleChunkChars: 60000,
    maxTextChars: 160000, concurrency: 2, docConcurrency: 1, cache: true, maxDocs: 0,
    temperature: 0.1, maxOutputTokens: 8000, timeoutMs: 10000, retries: 0, extractFigures: false,
    figureMaxPages: 10, figureScale: 2.2, figureMaxTokens: 4000, figureBatch: true,
    skipBackMatter: true, outputDir, ...overrides,
  };
}

test('formulation scope catalog, canonical validation, and selective field clearing', () => {
  assert.deepEqual(ALL_FORMULATION_ASPECTS, ['components', 'process_steps', 'formulation_context']);
  assert.equal(FORMULATION_GROUPS.length, 1);
  assert.deepEqual(FORMULATION_GROUPS[0].items.map((i) => i.name), ALL_FORMULATION_ASPECTS);

  assert.deepEqual(normalizeEnabledFormulationAspects(undefined), ALL_FORMULATION_ASPECTS);
  assert.deepEqual(normalizeEnabledFormulationAspects(null), ALL_FORMULATION_ASPECTS);
  assert.deepEqual(normalizeEnabledFormulationAspects('not json'), ALL_FORMULATION_ASPECTS);
  assert.deepEqual(normalizeEnabledFormulationAspects(['bogus']), ALL_FORMULATION_ASPECTS);
  assert.deepEqual(normalizeEnabledFormulationAspects([]), []);
  assert.deepEqual(normalizeEnabledFormulationAspects(['formulation_context', 'components', 'components']), ['components', 'formulation_context']);
  assert.equal(isAllFormulationAspects([]), false);
  assert.equal(isAllFormulationAspects(['bogus']), true, 'malformed runtime config falls back to full extraction');
  assert.equal(formulationAspectEnabled('components', []), false);

  assert.deepEqual(validateEnabledFormulationAspects([]), [], 'performance-only extraction uses an explicit empty selection');
  assert.deepEqual(validateEnabledFormulationAspects(['formulation_context', 'components']), ['components', 'formulation_context']);
  for (const bad of ['components', ['not_a_field'], [42], [''], {}, { components: true }]) {
    assert.throws(() => validateEnabledFormulationAspects(bad), /必须是字符串数组|未知配方条件/);
  }

  const sample = {
    sample_label: 'PSA-1', system: 'solvent acrylic', conditions_raw: '180 degree peel, 300 mm/min', substrates: 'PET; glass',
    formulation: '90 BA / 10 AA', formulation_raw: 'raw recipe', components: [{ name: 'BA', role: 'monomer' }], components_json: '[{"name":"BA"}]', component_count: 1,
    process: 'polymerized at 75 C', process_raw: 'raw process', process_steps: [{ step_type: 'polymerization', temperature_C: 75 }], process_step_count: 1,
    formulation_context: [{ property: 'solids_content', value_numeric: 40 }], formulation_context_count: 1,
    evidence: 'Table 1', page: 2, notes: 'keep metadata',
  };
  applyFormulationScope(sample, ['components']);
  assert.equal(sample.components.length, 1);
  assert.equal(sample.formulation, '90 BA / 10 AA');
  assert.deepEqual(sample.process_steps, []);
  assert.equal(sample.process, '');
  assert.equal(sample.process_raw, '');
  assert.equal(sample.process_step_count, 0);
  assert.deepEqual(sample.formulation_context, []);
  assert.equal(sample.formulation_context_count, 0);
  assert.equal(sample.conditions_raw, '180 degree peel, 300 mm/min');
  assert.equal(sample.substrates, 'PET; glass');
  assert.equal(sample.notes, 'keep metadata');

  applyFormulationScope(sample, []);
  assert.deepEqual(sample.components, []);
  assert.equal(sample.formulation, '');
  assert.equal(sample.formulation_raw, '');
  assert.equal(sample.components_json, '[]');
  assert.equal(sample.component_count, 0);
  assert.equal(sample.system, 'solvent acrylic');
  assert.equal(sample.evidence, 'Table 1');
});

test('formulation scope changes model prompts; all-enabled keeps original prompt verbatim', () => {
  const doc = { title: 'T', doi: '10.1/x', year: 2026 };
  const chunk = { text: 'Sample S1 was polymerized at 75 C and gave 3 N/25 mm.' };
  for (const enabled of [undefined, null, ALL_FORMULATION_ASPECTS, ['bogus']]) {
    assert.equal(sampleSystemFor(enabled), SAMPLE_SYSTEM);
    assert.equal(sampleUserForEnabled(doc, chunk, 0, 1, enabled), sampleUser(doc, chunk, 0, 1));
  }

  const onlyComponents = sampleSystemFor(['components']);
  assert.notEqual(onlyComponents, SAMPLE_SYSTEM);
  assert.match(onlyComponents, /【配方组分（已启用）】/);
  assert.match(onlyComponents, /- components/);
  assert.ok(!onlyComponents.includes('【工艺步骤（已启用）】'));
  assert.ok(!onlyComponents.includes('【配方性质（已启用）】'));
  assert.ok(!onlyComponents.includes('process_steps'));
  assert.ok(!onlyComponents.includes('formulation_context'));
  assert.match(sampleUserForEnabled(doc, chunk, 0, 1, ['components']), /填写本次已启用的字段/);
  assert.notEqual(sampleUserForEnabled(doc, chunk, 0, 1, ['components']), sampleUser(doc, chunk, 0, 1));

  const onlyProcess = sampleSystemFor(['process_steps']);
  assert.match(onlyProcess, /【工艺步骤（已启用）】/);
  assert.ok(!onlyProcess.includes('【配方组分（已启用）】'));
  assert.ok(!onlyProcess.includes('components'));
  assert.ok(!onlyProcess.includes('formulation_context'));

  const none = sampleSystemFor([]);
  assert.match(none, /本次未启用任何配方条件/);
  assert.ok(!none.includes('【配方组分（已启用）】'));
  assert.ok(!none.includes('【工艺步骤（已启用）】'));
  assert.ok(!none.includes('【配方性质（已启用）】'));
  assert.ok(!none.includes('process_steps'));
  assert.ok(!none.includes('components'));
  assert.ok(!none.includes('formulation_context'));
  assert.match(sampleUserForEnabled(doc, chunk, 0, 1, []), /只识别并列出该片段中出现的全部样品标签/);
  assert.deepEqual(formulationAspectsPayload(['components']).enabled, ['components']);
  assert.deepEqual(formulationAspectsPayload(undefined).enabled, ALL_FORMULATION_ASPECTS);
});

test('settings GET/POST expose both scopes, validate independently, and preserve unrelated config', async () => {
  const f = fixture({ metrics: ['peel_90', 'holding_displacement'], aspects: ['formulation_context', 'components'] });
  const got = await call(f.handler);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.enabled, ['peel_90', 'holding_displacement']);
  assert.deepEqual(got.json.formulationAspects.enabled, ['components', 'formulation_context']);
  assert.deepEqual(got.json.formulationAspects.all, ALL_FORMULATION_ASPECTS);
  assert.deepEqual(got.json.formulationAspects.defaults, ALL_FORMULATION_ASPECTS);
  assert.equal(got.json.formulationAspects.catalog[0].label, '配方条件');
  assert.equal(got.json.apiKey, undefined);

  const both = await call(f.handler, {
    method: 'POST',
    headers: { host: HOST, origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: { enabledMetrics: ['loop_tack', 'peel_180', 'loop_tack'], enabledFormulationAspects: ['process_steps', 'components', 'components'] },
  });
  assert.equal(both.status, 200);
  assert.deepEqual(both.json.enabled, ['peel_180', 'loop_tack']);
  assert.deepEqual(both.json.formulationAspects.enabled, ['components', 'process_steps']);
  assert.equal(f.edits.length, 1);
  assert.equal(f.state.lastConfig.apiKey, 'keep-me');
  assert.deepEqual(f.state.lastConfig.enabledMetrics, ['peel_180', 'loop_tack']);
  assert.deepEqual(f.state.lastConfig.enabledFormulationAspects, ['components', 'process_steps']);

  const onlyAspects = await call(f.handler, { method: 'POST', body: { enabledFormulationAspects: [] } });
  assert.equal(onlyAspects.status, 200);
  assert.deepEqual(onlyAspects.json.enabled, ['peel_180', 'loop_tack'], 'omitted metrics keep their saved value');
  assert.deepEqual(onlyAspects.json.formulationAspects.enabled, []);
  assert.deepEqual(f.state.enabledMetrics, ['peel_180', 'loop_tack']);
  assert.deepEqual(f.state.enabledFormulationAspects, []);

  const onlyMetrics = await call(f.handler, { method: 'POST', body: { enabledMetrics: ['holding_time'] } });
  assert.equal(onlyMetrics.status, 200);
  assert.deepEqual(onlyMetrics.json.enabled, ['holding_time']);
  assert.deepEqual(onlyMetrics.json.formulationAspects.enabled, [], 'omitted aspects keep their saved value');
  assert.equal(f.state.lastConfig.apiKey, 'keep-me');
  assert.equal(f.edits.length, 3);

  const before = f.edits.length;
  for (const [body, pattern] of [
    [{}, /缺少 enabledMetrics 或 enabledFormulationAspects 字段/],
    [{ enabledFormulationAspects: 'components' }, /必须是字符串数组/],
    [{ enabledFormulationAspects: ['components', 'unknown'] }, /未知配方条件/],
    [{ enabledFormulationAspects: [{}] }, /必须是字符串数组/],
    [{ enabledMetrics: [], enabledFormulationAspects: ['components'] }, /至少保留一个/],
    [{ enabledMetrics: ['peel_180'], enabledFormulationAspects: ['bad'] }, /未知配方条件/],
  ]) {
    const r = await call(f.handler, { method: 'POST', body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, pattern);
  }
  assert.equal(f.edits.length, before, 'rejected payloads never touch configEditor');

  const failing = fixture({ editorError: new Error('layer conflict') });
  const failed = await call(failing.handler, { method: 'POST', body: { enabledFormulationAspects: ['components'] } });
  assert.equal(failed.status, 409);
  assert.match(failed.json.error, /layer conflict/);
  assert.deepEqual(failing.state.enabledFormulationAspects, ALL_FORMULATION_ASPECTS);
});

test('cache key separates every formulation scope and normalizes equivalent orderings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-scope-cache-'));
  try {
    const file = path.join(root, 'paper.pdf');
    fs.writeFileSync(file, tinyPdf(['Sample S1 loop tack 3 N/25 mm.']));
    const base = testCfg(path.join(root, 'out'), { enabledMetrics: ['loop_tack'] });
    const key = (aspects) => docCacheKey(file, { ...base, enabledFormulationAspects: aspects });
    assert.equal(key(undefined), key(ALL_FORMULATION_ASPECTS));
    assert.equal(key(['formulation_context', 'components']), key(['components', 'formulation_context']));
    assert.equal(new Set([key(undefined), key(['components']), key(['components', 'process_steps']), key([])]).size, 4);
    assert.equal(new Set([key([]), key(['components'])]).size, 2);
    assert.notEqual(key(undefined), key(['process_steps']));
    const scoped = cacheScope({ ...base, enabledFormulationAspects: [] });
    assert.match(scoped, /"enabledFormulationAspects":\[\]/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('end-to-end: disabled formulation aspects never prompt, persist, export, or reuse another scope cache', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-formulation-scope-e2e-'));
  const pdfFile = path.join(root, 'scope-study.pdf');
  fs.writeFileSync(pdfFile, tinyPdf([
    'Journal of Adhesive Science, 2026, DOI: 10.1234/scope.test',
    'Formulation and performance of acrylic pressure-sensitive adhesives',
    'This study investigates the adhesion and viscoelastic behavior of solvent-borne acrylic pressure-sensitive adhesives.',
    'The adhesive films were conditioned at 23 C and 50 percent relative humidity before testing.',
    'Sample PSA-1 was prepared from 90 wt% butyl acrylate and 10 wt% acrylic acid.',
    'The monomers were polymerized in ethyl acetate at 75 C for 1 h and then coated on PET film.',
    'The formulated adhesive had a solids content of 40 wt%.',
    'Sample PSA-1 gave a loop tack of 3.2 N/25 mm.',
  ]));
  const samplePrompts = [];
  const llm = {
    state: { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: 'fake' },
    async complete({ system, user }) {
      this.state.calls++;
      if (system.includes('压敏胶（PSA）文献数据抽取专家')) {
        samplePrompts.push(system);
        assert.match(user, /scope-study|10\.1234\/scope\.test/);
        return {
          text: JSON.stringify({ samples: [{
            sample_label: 'PSA-1', system: 'solvent acrylic', evidence: 'Table 1', page: 1,
            formulation: '90 wt% butyl acrylate + 10 wt% acrylic acid',
            formulation_raw: '90 wt% butyl acrylate and 10 wt% acrylic acid',
            components: [
              { name: 'butyl acrylate', role: 'monomer', amount: '90', unit: 'wt%', basis: 'total monomers' },
              { name: 'acrylic acid', role: 'monomer', amount: '10', unit: 'wt%', basis: 'total monomers' },
            ],
            process: 'polymerized at 75 C for 1 h',
            process_raw: 'polymerized in ethyl acetate at 75 C for 1 h',
            process_steps: [{
              step_type: 'polymerization', operation: 'polymerized in ethyl acetate', temperature_C: 75, time_s: 3600,
              evidence: 'polymerized in ethyl acetate at 75 C for 1 h', page: 1,
            }],
            formulation_context: [{
              property: 'solids_content', value: '40', unit: 'wt%', basis: 'formulated adhesive',
              evidence: 'solids content of 40 wt%', page: 1,
            }],
            conditions_raw: 'loop tack at 25 C', substrates: 'PET', evidence_quote: 'Sample PSA-1 was prepared',
          }] }),
          usage: {},
        };
      }
      if (system.includes('压敏胶（PSA）核心性能数据抽取专家')) {
        return {
          text: JSON.stringify({ observations: [{
            sample_label: 'PSA-1', property: 'loop_tack', value_original: 3.2, unit_original: 'N/25 mm',
            value_standard: 3.2, unit_standard: 'N/25 mm', test_method: 'loop tack', substrate: 'PET',
            evidence: 'Results', evidence_quote: 'Sample PSA-1 gave a loop tack of 3.2 N/25 mm.', page: 1,
          }] }),
          usage: {},
        };
      }
      throw new Error(`unexpected prompt: ${String(system).slice(0, 120)}`);
    },
  };
  try {
    const cfg = testCfg(path.join(root, 'out'), { enabledMetrics: ['loop_tack'], enabledFormulationAspects: ['components'] });
    const first = await runExtraction({ cfg, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'SCOPE-E2E', log: () => {} });
    assert.equal(first.status, 'done');
    assert.equal(first.docs[0].status, 'done', JSON.stringify({ doc: first.docs[0], errors: first.errors }).slice(0, 4000));
    assert.deepEqual(first.config.enabledMetrics, ['loop_tack']);
    assert.deepEqual(first.config.enabledFormulationAspects, ['components']);
    assert.equal(samplePrompts.length, 1);
    assert.ok(!samplePrompts[0].includes('process_steps'));
    assert.ok(!samplePrompts[0].includes('formulation_context'));
    assert.ok(!samplePrompts[0].includes('【工艺步骤（已启用）】'));
    assert.equal(first.docs[0].samples.length, 1);
    const sample = first.docs[0].samples[0];
    assert.equal(sample.components.length, 2);
    assert.deepEqual(sample.process_steps, []);
    assert.equal(sample.process, '');
    assert.equal(sample.process_raw, '');
    assert.deepEqual(sample.formulation_context, []);
    assert.equal(sample.conditions_raw, 'loop tack at 25 C');
    assert.equal(sample.substrates, 'PET');
    assert.equal(sample.components[0].name, 'butyl acrylate');
    assert.equal(first.counts.samples, 1);
    assert.equal(first.counts.observations, 1);
    assert.equal(first.counts.components, 2);
    assert.equal(first.counts.processSteps, 0);
    assert.equal(first.counts.formulationContext, 0);
    assert.equal(first.observations[0].property, 'loop_tack');
    const sampleCsv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'samples.csv'), 'utf8'));
    const header = sampleCsv[0];
    assert.equal(sampleCsv[1][header.indexOf('components_json')].includes('butyl acrylate'), true);
    assert.equal(sampleCsv[1][header.indexOf('components_json')], (sampleCsv[1][header.indexOf('components_json')]));
    for (const [file, rows] of [['components.csv', 3], ['process_steps.csv', 1], ['formulation_context.csv', 1]]) {
      assert.equal(parseCsv(fs.readFileSync(path.join(first.batchDir, file), 'utf8')).length, rows, file);
    }

    const cfg2 = { ...cfg, enabledFormulationAspects: ['components', 'process_steps'] };
    const second = await runExtraction({ cfg: cfg2, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'SCOPE-E2E-PROCESS', log: () => {} });
    assert.equal(second.status, 'done');
    assert.equal(second.cache.hits, 0, 'a different formulation scope must not reuse the cached document');
    assert.equal(second.cache.misses, 1);
    assert.equal(samplePrompts.length, 2);
    assert.ok(samplePrompts[1].includes('process_steps'));
    assert.ok(!samplePrompts[1].includes('【配方性质（已启用）】'));
    assert.ok(!samplePrompts[1].includes('formulation_context'));
    const sample2 = second.docs[0].samples[0];
    assert.equal(sample2.components.length, 2);
    assert.equal(sample2.process_steps.length, 1);
    assert.equal(sample2.process_steps[0].temperature_C, 75);
    assert.deepEqual(sample2.formulation_context, []);
    assert.equal(second.counts.components, 2);
    assert.equal(second.counts.processSteps, 1);
    assert.equal(second.counts.formulationContext, 0);
    assert.equal(parseCsv(fs.readFileSync(path.join(second.batchDir, 'formulation_context.csv'), 'utf8')).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
