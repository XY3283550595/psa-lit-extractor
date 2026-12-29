import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  COMPONENT_COLUMNS, buildFormulationRow, expandFormulationRows, formulationColumns,
  labelAliasCandidates, mergeComponents, normalizeComponent, normalizeComponentUnit, normalizeComponents,
  parseAmountNumber, resolveSampleLabel,
} from '../src/formulation.js';
import { assignIds, runExtraction } from '../src/extract.js';
import { OBS_SYSTEM, RECONCILE_SYSTEM, SAMPLE_SYSTEM } from '../src/prompts.js';
import { parseCsv, PLUGIN_VERSION, BUILD_MARK } from '../src/util.js';

test('formulation: no role classification, display-only unit normalization', () => {
  assert.equal(COMPONENT_COLUMNS.includes('role'), false);
  const c = normalizeComponent({ name: 'HDDA', role: 'crosslinker', amount: '0.1', unit: 'phr' });
  assert.equal('role' in c, false, 'legacy/model-supplied role is ignored');
  assert.equal(normalizeComponentUnit('wt. %'), 'wt%');
  assert.equal(normalizeComponentUnit('质量分数%'), 'wt%');
  assert.equal(normalizeComponentUnit('mol %'), 'mol%');
  assert.equal(normalizeComponentUnit('PHR'), 'phr');
  assert.equal(normalizeComponentUnit('parts'), 'parts');
  assert.equal(normalizeComponentUnit('g'), 'g');
});

test('formulation: single amounts parse numerically; ranges, ratios and inequalities stay text-only', () => {
  assert.equal(parseAmountNumber(12.5), 12.5);
  assert.equal(parseAmountNumber('12.5'), 12.5);
  assert.equal(parseAmountNumber('12.5 wt%'), 12.5);
  assert.equal(parseAmountNumber('1,000 g'), 1000);
  assert.equal(parseAmountNumber('5 phr'), 5);
  assert.equal(parseAmountNumber('2–3'), null);
  assert.equal(parseAmountNumber('2-3'), null);
  assert.equal(parseAmountNumber('4:1'), null);
  assert.equal(parseAmountNumber('≤ 0.5'), null);
  assert.equal(parseAmountNumber('about 10'), null);
  assert.equal(parseAmountNumber('1.2 μm'), null);
  assert.equal(parseAmountNumber(''), null);
  assert.equal(parseAmountNumber(NaN), null);
});

test('formulation: component normalization drops nameless rows, dedupes, and merges complementary notes', () => {
  const rows = normalizeComponents([
    { name: '2-EHA', role: 'monomer', amount: '80 wt%', unit: 'wt.%', basis: 'total monomers' },
    { name: '2-EHA', role: 'monomer', amount: '80 wt%', unit: 'wt%', basis: 'total monomers' },
    { name: ' ', role: 'monomer', amount: 5 },
    { name: 'HDDA', role: 'crosslinker', amount: '0.1', unit: 'phr' },
    { name: 'HDDA', role: 'crosslinker', amount: '0.1', unit: 'phr', note: 'internal crosslinker' },
    { name: 'Tackifier', role: '增粘树脂', amount: '2–5', unit: 'phr', note: 'range as printed' },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].amount_value, 80);
  assert.equal(rows[0].amount_text, '80 wt%');
  assert.equal(rows[0].unit, 'wt%');
  assert.equal(rows[0].basis, 'total monomers');
  const hdda = normalizeComponent({ name: 'HDDA', role: 'crosslinker', amount: '0.1', unit: 'phr' });
  assert.equal(hdda.amount_value, 0.1);
  assert.equal(hdda.amount_text, '0.1');
  const tackifier = rows.find((c) => c.name === 'Tackifier');
  assert.equal('role' in tackifier, false);
  assert.equal(tackifier.amount_value, null);
  assert.equal(tackifier.amount_text, '2–5');
  assert.equal(rows.find((c) => c.name === 'HDDA').note, 'internal crosslinker', 'duplicate in one chunk fills the missing note');
  const withoutNote = normalizeComponents([{ name: 'HDDA', role: 'crosslinker', amount: '0.1', unit: 'phr' }]);
  const merged = mergeComponents(withoutNote, rows);
  assert.equal(merged.length, 3, 'union keeps distinct components and fills a missing note');
  assert.equal(merged.find((c) => c.name === 'HDDA').note, 'internal crosslinker');
});

test('formulation: alias candidates and resolution match exact labels without PSA-1/PSA-10 confusion', () => {
  assert.deepEqual(labelAliasCandidates('PSA-10'), ['psa10']);
  assert.deepEqual(labelAliasCandidates('A1 – 0 phm CNC'), ['a10phmcnc', 'a1']);
  assert.deepEqual(labelAliasCandidates('XL-353 ; 0.1% crosslinker'), ['xl35301crosslinker', 'xl353']);
  const samples = [{ sample_label: 'PSA-1' }, { sample_label: 'PSA-10' }, { sample_label: 'A1' }];
  assert.equal(resolveSampleLabel('psa-1', samples).method, 'exact');
  assert.equal(resolveSampleLabel('PSA-1', samples).sample.sample_label, 'PSA-1');
  assert.equal(resolveSampleLabel('PSA-10', samples).sample.sample_label, 'PSA-10');
  assert.equal(resolveSampleLabel('PSA-1 (control)', samples).sample.sample_label, 'PSA-1');
  assert.equal(resolveSampleLabel('A1 – 0 phm CNC', samples).sample.sample_label, 'A1');
  assert.equal(resolveSampleLabel('XL-353 ; 0.1% crosslinker', samples), null);
  assert.equal(resolveSampleLabel('', samples), null);
});

test('assignIds: short F/U/O identifiers, one row per formulation, and original labels survive', () => {
  const result = {
    batchId: 'NB-261225-120000', createdAt: '2026-12-25 12:00:00',
    docs: [
      {
        key: '01-a', doi: '10.1/a', file: 'a.pdf', title: 'A',
        samples: [
          { sample_label: 'PSA-1', sample_role: 'formulation', aliases: ['PSA-1 (control)'], components: [{ name: '2-EHA', role: 'monomer', amount_value: 80, amount_text: '80 wt%', unit: 'wt%', basis: '', note: '' }] },
          { sample_label: 'PSA-9', sample_role: 'auto_created', aliases: [], components: [] },
        ],
        observations: [
          { _sample: null, sample_label: 'PSA-1', sample_label_original: 'PSA-1', _link_status: 'exact', property: 'loop_tack', value_standard: 3.2, unit_standard: 'N/25 mm' },
          { _sample: null, sample_label: 'PSA-9', sample_label_original: 'PSA-9', _link_status: 'auto_created', property: 'loop_tack', value_standard: 2, unit_standard: 'N/25 mm' },
        ],
      },
      {
        key: '02-b', doi: '10.1/b', file: 'b.pdf', title: 'B',
        samples: [{ sample_label: 'PSA-1', sample_role: 'formulation', components: [] }],
        observations: [{ _sample: null, sample_label: 'PSA-1', _link_status: 'alias', property: 'peel_180', value_standard: 0.5, unit_standard: 'N/mm' }],
      },
    ],
  };
  // Use the actual _sample references created by extraction.
  result.docs[0].observations[0]._sample = result.docs[0].samples[0];
  result.docs[0].observations[1]._sample = result.docs[0].samples[1];
  result.docs[1].observations[0]._sample = result.docs[1].samples[0];
  assignIds(result);
  assert.deepEqual(result.samples.map((s) => s.sample_id), ['F001', 'U001', 'F002']);
  assert.deepEqual(result.observations.map((o) => o.observation_id), ['O001', 'O002', 'O003']);
  assert.deepEqual(result.observations.map((o) => o.link_status), ['exact', 'auto_created', 'alias']);
  assert.equal(result.samples[0].component_count, 1);
  assert.equal(result.samples[1].component_count, 0);
  assert.equal(result.samples[0].aliases, 'PSA-1 (control)');
  assert.equal(JSON.parse(result.samples[0].components_json)[0].name, '2-EHA');
  assert.equal('role' in JSON.parse(result.samples[0].components_json)[0], false);
  assert.equal(result.components.length, 1);
  assert.deepEqual(Object.keys(result.components[0]), formulationColumns(result.components));
  assert.equal(result.components[0].sample_id, 'F001');
  assert.equal(result.components[0].component_count, 1);
  assert.equal(result.components[0].component_index, undefined);
  assert.equal(result.observations[0].sample_id, 'F001');
  assert.equal(result.observations[1].sample_id, 'U001');
  assert.equal(result.observations[2].sample_id, 'F002');
});

function tinyFormulationPdf() {
  const lines = [
    'Journal of Adhesive Science, 2026, DOI: 10.1234/formulation.test',
    'Formulation and performance of acrylic pressure-sensitive adhesives',
    'Synthesis and preparation',
    'Sample PSA-1 was prepared with 90 wt% butyl acrylate and 10 wt% acrylic acid.',
    'The monomers were polymerized in ethyl acetate and coated on PET film.',
    'Results and discussion',
    'Sample PSA-1 gave a loop tack of 3.2 N/25 mm.',
    'Sample PSA-1 (control) gave a loop tack of 3.0 N/25 mm.',
    'The crosslinked adhesive with 0.1 wt% HDDA gave a loop tack of 2.8 N/25 mm.',
    'Sample PSA-9 gave a loop tack of 2.0 N/25 mm.',
    'Acknowledgements',
    'The authors thank the laboratory staff for assistance.',
  ];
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

test('end-to-end: components, exact/alias/semantic/auto links export and reload from cache', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa-formulation-e2e-'));
  const pdfFile = path.join(root, 'formulation-study.pdf');
  fs.writeFileSync(pdfFile, tinyFormulationPdf());
  const outDir = path.join(root, 'out');
  const semanticLabel = 'crosslinked adhesive with 0.1 wt% HDDA';
  let calls = 0;
  let reconcileCalls = 0;
  const llm = {
    state: { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: 'fake' },
    async complete({ system, user }) {
      calls++;
      if (system === SAMPLE_SYSTEM) {
        return { text: JSON.stringify({ samples: [{
          sample_label: 'PSA-1', system: 'acrylic', evidence: 'Sample PSA-1 was prepared', page: 1,
          formulation: '90 wt% butyl acrylate + 10 wt% acrylic acid',
          components: [
            { name: 'butyl acrylate', role: 'monomer', amount: '90 wt%', unit: 'wt%', basis: 'total monomers' },
            { name: 'acrylic acid', role: 'monomer', amount: '10 wt%', unit: 'wt%', basis: 'total monomers' },
          ],
        }] }), usage: {} };
      }
      if (system === OBS_SYSTEM) {
        return { text: JSON.stringify({ observations: [
          { sample_label: 'PSA-1', property: 'loop_tack', value_original: 3.2, unit_original: 'N/25 mm', value_standard: 3.2, unit_standard: 'N/25 mm', evidence: 'Results', evidence_quote: 'Sample PSA-1 gave a loop tack of 3.2 N/25 mm.', page: 1 },
          { sample_label: 'PSA-1 (control)', property: 'loop_tack', value_original: 3.0, unit_original: 'N/25 mm', value_standard: 3.0, unit_standard: 'N/25 mm', evidence: 'Results', evidence_quote: 'Sample PSA-1 (control) gave a loop tack of 3.0 N/25 mm.', page: 1 },
          { sample_label: semanticLabel, property: 'loop_tack', value_original: 2.8, unit_original: 'N/25 mm', value_standard: 2.8, unit_standard: 'N/25 mm', evidence: 'Results', evidence_quote: 'The crosslinked adhesive with 0.1 wt% HDDA gave a loop tack of 2.8 N/25 mm.', page: 1 },
          { sample_label: 'PSA-9', property: 'loop_tack', value_original: 2.0, unit_original: 'N/25 mm', value_standard: 2.0, unit_standard: 'N/25 mm', evidence: 'Results', evidence_quote: 'Sample PSA-9 gave a loop tack of 2.0 N/25 mm.', page: 1 },
        ] }), usage: {} };
      }
      if (system === RECONCILE_SYSTEM) {
        reconcileCalls++;
        assert.match(user, /PSA-1/);
        return { text: JSON.stringify({ links: [{ observation_label: semanticLabel, sample_index: 1, confidence: 'high' }] }), usage: {} };
      }
      throw new Error(`unexpected model prompt in mock: ${String(system).slice(0, 60)}`);
    },
  };
  const cfg = {
    model: 'fake', llmBackend: 'harness', apiKey: '', chunkChars: 7000, sampleChunkChars: 60000, maxTextChars: 160000,
    concurrency: 3, docConcurrency: 1, cache: true, maxDocs: 0, temperature: 0.1, maxOutputTokens: 8000, timeoutMs: 10000, retries: 0,
    extractFigures: false, figureMaxPages: 10, figureScale: 2.2, figureMaxTokens: 4000, figureBatch: true, skipBackMatter: true, outputDir: outDir,
  };
  try {
    const first = await runExtraction({ cfg, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'FORM-E2E', log: () => {} });
    assert.equal(first.status, 'done');
    assert.equal(first.docs[0].status, 'done', JSON.stringify(first.docs[0].errors || []));
    assert.equal(first.pluginVersion, PLUGIN_VERSION);
    assert.equal(first.buildMark, BUILD_MARK);
    assert.equal(first.docs[0].pluginVersion, PLUGIN_VERSION);
    const firstResultJson = JSON.parse(fs.readFileSync(path.join(first.batchDir, 'result.json'), 'utf8'));
    assert.equal(firstResultJson.pluginVersion, PLUGIN_VERSION);
    assert.equal(firstResultJson.buildMark, BUILD_MARK);
    assert.equal(firstResultJson.docs[0].pluginVersion, PLUGIN_VERSION);
    assert.ok(firstResultJson.files.includes('documents.csv'));
    const firstDocsCsv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'documents.csv'), 'utf8'));
    const firstDocHeader = firstDocsCsv[0];
    assert.equal(firstDocsCsv[1][firstDocHeader.indexOf('plugin_version')], PLUGIN_VERSION);
    const firstDocJson = JSON.parse(fs.readFileSync(path.join(first.batchDir, 'docs', `${first.docs[0].key}.json`), 'utf8'));
    assert.equal(firstDocJson.pluginVersion, PLUGIN_VERSION);
    const firstProgress = JSON.parse(fs.readFileSync(path.join(first.batchDir, 'progress.json'), 'utf8'));
    assert.equal(firstProgress.pluginVersion, PLUGIN_VERSION);
    assert.ok(fs.readFileSync(path.join(first.batchDir, 'extraction_report.md'), 'utf8').includes(`插件版本：${PLUGIN_VERSION}`));
    const firstXlsx = fs.readFileSync(path.join(first.batchDir, 'PSA_FORM-E2E.xlsx'));
    assert.ok(firstXlsx.includes(Buffer.from(PLUGIN_VERSION, 'utf8')));
    assert.ok(firstXlsx.includes(Buffer.from('plugin_version', 'utf8')));
    assert.equal(reconcileCalls, 1);
    assert.equal(first.counts.samples, 2, JSON.stringify(first.samples.map((s) => [s.sample_id, s.sample_label, s.sample_role, s.aliases])));
    assert.equal(first.counts.observations, 4);
    assert.equal(first.counts.components, 2);
    assert.equal(first.counts.formulationRows, 1);
    assert.deepEqual(first.samples.map((s) => [s.sample_id, s.sample_label, s.sample_role, s.component_count]), [
      ['F001', 'PSA-1', 'formulation', 2],
      ['U001', 'PSA-9', 'auto_created', 0],
    ]);
    assert.equal(first.samples[0].aliases, 'PSA-1 (control); crosslinked adhesive with 0.1 wt% HDDA');
    assert.deepEqual(first.observations.map((o) => [o.observation_id, o.sample_id, o.sample_label, o.sample_label_original, o.link_status]), [
      ['O001', 'F001', 'PSA-1', 'PSA-1', 'exact'],
      ['O002', 'F001', 'PSA-1', 'PSA-1 (control)', 'alias'],
      ['O003', 'F001', 'PSA-1', semanticLabel, 'llm_matched'],
      ['O004', 'U001', 'PSA-9', 'PSA-9', 'auto_created'],
    ]);
    assert.ok(first.observations.every((o) => o.evidence_verified === true));
    assert.equal(first.components.length, 1, 'the two ingredients share one formulation row');
    assert.deepEqual(first.components.map((c) => [c.sample_id, c.sample_label, c.component_count]), [['F001', 'PSA-1', 2]]);
    assert.deepEqual(Object.keys(first.components[0]), formulationColumns(first.components));
    assert.match(first.components[0]['ingredient:butyl acrylate'], /^90 wt%/);
    assert.match(first.components[0]['ingredient:acrylic acid'], /^10 wt%/);
    const wideDetails = JSON.parse(first.components[0].components_json);
    assert.deepEqual(wideDetails.map((c) => [c.name, c.amount_value, c.unit, c.normalized_fraction]), [
      ['butyl acrylate', 90, 'wt%', 0.9],
      ['acrylic acid', 10, 'wt%', 0.1],
    ]);
    assert.ok(wideDetails.every((c) => !('role' in c)));
    assert.deepEqual(expandFormulationRows(first.components).map((c) => c.name), ['butyl acrylate', 'acrylic acid']);
    assert.equal(first.files.includes('components.csv'), true);
    const componentsCsv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'components.csv'), 'utf8'));
    assert.deepEqual(componentsCsv[0], formulationColumns(first.components));
    assert.equal(componentsCsv.length, 2, 'header + exactly one row for the one formulation');
    const compHeader = componentsCsv[0];
    const compRow = componentsCsv[1];
    assert.equal(compRow[compHeader.indexOf('sample_id')], 'F001');
    assert.equal(compRow[compHeader.indexOf('component_count')], '2');
    assert.match(compRow[compHeader.indexOf('ingredient:butyl acrylate')], /^90 wt%/);
    assert.equal(compHeader.some((h) => h === 'role' || h.includes(':monomer')), false);
    const samplesCsv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'samples.csv'), 'utf8'));
    const sampleHeader = samplesCsv[0];
    assert.ok(sampleHeader.indexOf('aliases') > sampleHeader.indexOf('sample_label'));
    assert.equal(samplesCsv[1][sampleHeader.indexOf('components_json')].includes('butyl acrylate'), true);
    const observationsCsv = parseCsv(fs.readFileSync(path.join(first.batchDir, 'observations.csv'), 'utf8'));
    assert.equal(observationsCsv[1][observationsCsv[0].indexOf('link_status')], 'exact');
    assert.equal(observationsCsv[3][observationsCsv[0].indexOf('sample_label_original')], semanticLabel);
    const xlsx = fs.readFileSync(path.join(first.batchDir, 'PSA_FORM-E2E.xlsx'));
    assert.ok(xlsx.includes(Buffer.from('<sheet name="配方组分"', 'utf8')));
    const sqlite = await import('node:sqlite').catch(() => null);
    if (sqlite && first.files.includes('PSA_FORM-E2E.sqlite')) {
      const db = new sqlite.DatabaseSync(path.join(first.batchDir, 'PSA_FORM-E2E.sqlite'), { readOnly: true });
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM components').get().c, 1);
        const rows = db.prepare('SELECT c.sample_id, c.sample_label, c.component_count, c."ingredient:butyl acrylate" AS ba, c."ingredient:acrylic acid" AS aa, c.components_json FROM components c').all();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].sample_id, 'F001');
        assert.equal(rows[0].sample_label, 'PSA-1');
        assert.equal(rows[0].component_count, 2);
        assert.match(rows[0].ba, /^90 wt%/);
        assert.match(rows[0].aa, /^10 wt%/);
        assert.equal(JSON.parse(rows[0].components_json)[0].name, 'butyl acrylate');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM observations WHERE link_status = ?').get('llm_matched').c, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS c FROM observations WHERE sample_label_original = 'PSA-1 (control)' AND link_status = 'alias'").get().c, 1);
      } finally { db.close(); }
    }

    // Simulate a document cached by an earlier plugin release: its extraction version must stay
    // attached to that document even though this batch is generated by the current release.
    const cacheDocsDir = path.join(outDir, '.psa_cache', 'docs');
    const cacheFiles = fs.readdirSync(cacheDocsDir).filter((f) => f.endsWith('.json'));
    assert.equal(cacheFiles.length, 1);
    const cachePath = path.join(cacheDocsDir, cacheFiles[0]);
    const cachedPayload = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    cachedPayload.doc.pluginVersion = '0.6.0-cached-origin';
    fs.writeFileSync(cachePath, JSON.stringify(cachedPayload), 'utf8');

    const firstCalls = calls;
    const warm = await runExtraction({ cfg, args: { paths: [pdfFile], _llm: llm, cache: true }, batchOverride: 'FORM-E2E-WARM', log: () => {} });
    assert.equal(calls, firstCalls, 'warm run should be served from cache');
    assert.equal(warm.cache.hits, 1);
    assert.equal(warm.pluginVersion, PLUGIN_VERSION);
    assert.equal(warm.docs[0].pluginVersion, '0.6.0-cached-origin');
    assert.equal(warm.docs[0].fromCache, true);
    const warmResultJson = JSON.parse(fs.readFileSync(path.join(warm.batchDir, 'result.json'), 'utf8'));
    assert.equal(warmResultJson.pluginVersion, PLUGIN_VERSION);
    assert.equal(warmResultJson.docs[0].pluginVersion, '0.6.0-cached-origin');
    const warmDocJson = JSON.parse(fs.readFileSync(path.join(warm.batchDir, 'docs', `${warm.docs[0].key}.json`), 'utf8'));
    assert.equal(warmDocJson.pluginVersion, '0.6.0-cached-origin');
    assert.ok(fs.readFileSync(path.join(warm.batchDir, 'extraction_report.md'), 'utf8').includes(`插件版本：${PLUGIN_VERSION}`));
    assert.equal(warm.counts.samples, 2);
    assert.equal(warm.counts.observations, 4);
    assert.equal(warm.counts.components, 2);
    assert.equal(warm.counts.formulationRows, 1);
    assert.deepEqual(warm.samples.map((s) => [s.sample_id, s.sample_label, s.sample_role, s.component_count]), [
      ['F001', 'PSA-1', 'formulation', 2],
      ['U001', 'PSA-9', 'auto_created', 0],
    ]);
    assert.deepEqual(warm.observations.map((o) => [o.observation_id, o.sample_id, o.link_status]), [
      ['O001', 'F001', 'exact'],
      ['O002', 'F001', 'alias'],
      ['O003', 'F001', 'llm_matched'],
      ['O004', 'U001', 'auto_created'],
    ]);
    assert.equal(warm.samples[0].aliases, 'PSA-1 (control); crosslinked adhesive with 0.1 wt% HDDA');
    assert.equal(warm.components.length, 1);
    assert.deepEqual(Object.keys(warm.components[0]), formulationColumns(warm.components));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
