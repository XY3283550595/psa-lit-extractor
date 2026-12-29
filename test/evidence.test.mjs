import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  EVIDENCE_SCHEMA_VERSION, EVIDENCE_RENDERER_VERSION, sha256Hex, evidenceDbPath,
  openEvidenceDb, evidenceIdFor, renderIdFor, normalizedTextWithMap, locateQuote,
  evidenceCounts, indexBatch, overviewEvidence, queryObservationEvidence, findEvidence,
  searchText, verifyEvidenceBatch, EVIDENCE_VIEWS_DIRNAME,
} from '../src/evidence_db.js';
import { renderEvidence, clearRenderCache } from '../src/render_evidence.js';
import { runExtraction } from '../src/extract.js';
import { SAMPLE_SYSTEM, OBS_SYSTEM } from '../src/prompts.js';
import { normForMatch, PLUGIN_VERSION } from '../src/util.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `psa-${name}-`));
const rm = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };
const NOW = '2026-12-28T13:00:00.000Z';

function tinyPdf() {
  const lines = [
    'Journal of Adhesive Science, 2026, DOI: 10.1234/evidence.test',
    'Evidence review study of model pressure-sensitive adhesive PSA-1',
    'Peak probe tack stress was 120 kPa for sample PSA-1.',
    'Gel content was 95.2 wt% for sample PSA-1.',
    'The specimen was tested at room temperature.',
    'Experimental details. The adhesive formulation was mixed in a glass reactor for sixty minutes at ambient temperature before coating onto release liner.',
    'Mechanical measurements were performed after conditioning the coated film for twenty-four hours in a controlled laboratory atmosphere.',
    'Each specimen was mounted on a clean stainless steel plate and allowed to equilibrate before the instrument recorded the peak response.',
    'Data are reported as the mean of three independent replicate measurements obtained from separate cast films of the same batch.',
    'Additional characterization followed standard laboratory practice and is provided for context only; it is not used as a performance observation.',
  ];
  const stream = ['BT', '/F1 12 Tf', '40 770 Td', '16 TL'];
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

test('schema: independent evidence DB uses FTS5, foreign keys, CHECK constraints and version guard', () => {
  const dir = tmp('ev-schema');
  try {
    const dbPath = evidenceDbPath(dir);
    assert.equal(dbPath, path.join(dir, 'psa_evidence.sqlite'));
    const db = openEvidenceDb(dbPath);
    try {
      assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), EVIDENCE_SCHEMA_VERSION);
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all().map((r) => r.name);
      for (const t of ['batches', 'batch_docs', 'documents', 'pages', 'pages_fts', 'evidence', 'observations', 'renders']) assert.ok(tables.includes(t), `missing ${t}`);
      // CREATE VIRTUAL TABLE also yields shadow tables; the public FTS table is what matters.
      db.prepare("INSERT INTO documents(doc_id,file_path,file_size,status,indexed_at) VALUES('doc1','x.pdf',1,'indexed',?)").run(NOW);
      db.prepare("INSERT INTO pages_fts(doc_id,page_no,text) VALUES('doc1',1,'probe tack stress 120 kPa')").run();
      const hit = db.prepare("SELECT doc_id,page_no FROM pages_fts WHERE pages_fts MATCH ?").all('tack');
      assert.deepEqual(hit.map((r) => ({ ...r })), [{ doc_id: 'doc1', page_no: 1 }]);
      const insEv = db.prepare(`INSERT INTO evidence(evidence_id,doc_id,page_no,kind,match_kind,confidence,occurrence_count,created_at)
        VALUES(?,?,?,?,?,?,?,?)`);
      assert.throws(() => insEv.run('ev_badkind', 'doc1', 1, 'other', 'exact', 1, 1, NOW));
      assert.throws(() => insEv.run('ev_badpage', 'doc1', 0, 'text', 'exact', 1, 1, NOW));
      assert.throws(() => insEv.run('ev_no_doc', 'doc-missing', 1, 'text', 'exact', 1, 1, NOW));
      insEv.run('ev_ok', 'doc1', 1, 'text', 'page_only', 0, 0, NOW);
      assert.throws(() => db.prepare("INSERT INTO evidence(evidence_id,doc_id,page_no,kind,start_off,end_off,match_kind,created_at) VALUES('ev_badspan','doc1',1,'text',5,5,'exact',?)").run(NOW));
      assert.throws(() => db.prepare("INSERT INTO evidence(evidence_id,doc_id,page_no,kind,bbox_norm,match_kind,created_at) VALUES('ev_badbbox','doc1',1,'figure','not-json','exact',?)").run(NOW));
      db.prepare("INSERT INTO batches(batch_id,batch_dir,result_sha256,indexed_at) VALUES('b1','dir','sha',?)").run(NOW);
      db.prepare("INSERT INTO batch_docs(batch_id,doc_key,doc_id) VALUES('b1','k','doc1')").run();
      assert.throws(() => db.prepare("DELETE FROM documents WHERE doc_id='doc1'").run(), /FOREIGN KEY/i);
      // Deleting a batch cascades its mappings and observations, but never documents or pages.
      db.prepare("INSERT INTO observations(batch_id,observation_id,doc_id) VALUES('b1','O1','doc1')").run();
      db.prepare("DELETE FROM batches WHERE batch_id='b1'").run();
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM batch_docs').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 1);
    } finally { db.close(); }
    // Reopening is idempotent.
    const again = openEvidenceDb(dbPath); assert.equal(again.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 1); again.close();
    // Refuse a future schema rather than silently downgrading it.
    const future = path.join(dir, 'future.sqlite');
    const raw = openEvidenceDb(future); raw.close();
    const db2 = new DatabaseSync(future); db2.exec('PRAGMA user_version = 99'); db2.close();
    assert.throws(() => openEvidenceDb(future), /schema 版本 99/);
  } finally { rm(dir); }
});

test('quote anchoring: original-text offsets, normalization map, exact/partial/prefix/miss/page_only', () => {
  const raw = 'Gel content was 95.2 wt% (average).\n\u00a0Gel content was 95.2 wt% again.';
  const exact = locateQuote(raw, '  gel CONTENT was 95.2 wt%  ', 3);
  assert.equal(exact.matchKind, 'exact');
  assert.equal(exact.pageNo, 3);
  assert.equal(exact.confidence, 1);
  assert.equal(exact.occurrenceCount, 2);
  assert.equal(exact.quoteNorm, normForMatch('gel content was 95.2 wt%'));
  assert.equal(normForMatch(raw.slice(exact.startOff, exact.endOff)), exact.quoteNorm);
  // Second occurrence is anchored to the real raw offset, not to the normalized index.
  const second = raw.indexOf('Gel content', raw.indexOf('Gel content') + 1);
  assert.ok(exact.startOff < second);
  const mapped = normalizedTextWithMap(raw);
  assert.equal(mapped.raw, raw);
  assert.equal(mapped.norm[normForMatch(raw.slice(0, second)).length - 1] !== undefined, true);
  assert.equal(mapped.map.length, mapped.norm.length);
  assert.equal(mapped.ends.length, mapped.norm.length);
  assert.ok(mapped.ends.every((v, i) => v > mapped.map[i]));

  const chinese = '实验结论：初粘力为 1.25 N，剥离强度为 2.5 N/mm。';
  const zh = locateQuote(chinese, '初粘力为 1.25 N');
  assert.equal(zh.matchKind, 'exact');
  assert.equal(chinese.slice(zh.startOff, zh.endOff), '初粘力为 1.25 N');
  // Ligature expansion keeps every mapped character inside the untouched raw slice.
  const lig = 'The ﬁlm showed eﬃcient tack.';
  const ligHit = locateQuote(lig, 'film showed efficient tack');
  if (ligHit.matchKind === 'exact') assert.equal(normForMatch(lig.slice(ligHit.startOff, ligHit.endOff)), ligHit.quoteNorm);

  const firstHalf = 'The adhesive exhibited excellent tack properties';
  const longQuote = `${firstHalf} and its cohesive strength remained high after aging`;
  const longRaw = `Introduction. ${firstHalf}, which was expected. More discussion follows here.`;
  assert.ok(normForMatch(longQuote).length >= 24);
  const partial = locateQuote(longRaw, longQuote, 1);
  assert.equal(partial.matchKind, 'partial');
  assert.equal(partial.confidence, 0.5);
  assert.equal(normForMatch(longRaw.slice(partial.startOff, partial.endOff)), partial.matchedNorm);
  assert.ok(partial.matchedNorm.length < partial.quoteNorm.length);

  const prefix = locateQuote('The tackin response was recorded quickly.', 'tackiness', 1);
  assert.equal(prefix.matchKind, 'prefix');
  assert.ok(prefix.confidence > 0.6 && prefix.confidence <= 0.99);
  assert.equal(prefix.matchedNorm, 'tacki');
  assert.equal('The tackin response was recorded quickly.'.slice(prefix.startOff, prefix.endOff), 'tacki');
  const tooLongForPrefix = locateQuote('tackiness was absent but tackin appears', 'tackiness value', 1);
  assert.equal(tooLongForPrefix.matchKind, 'not_found');
  assert.equal(locateQuote('unrelated page content', 'not present here', 2).matchKind, 'not_found');
  assert.equal(locateQuote('', 'anything', 1).matchKind, 'not_found');
  const onlyPage = locateQuote('some text', '   ', 4);
  assert.equal(onlyPage.matchKind, 'page_only');
  assert.equal(onlyPage.startOff, null);
  assert.equal(onlyPage.confidence, 0);
});

test('content-addressed evidence and render IDs are stable and include all render inputs', () => {
  const base = { docId: 'd'.repeat(64), pageNo: 2, kind: 'text', startOff: 10, endOff: 30, quoteNorm: 'probe tack' };
  const id = evidenceIdFor(base);
  assert.match(id, /^ev_[0-9a-f]{24}$/);
  assert.equal(evidenceIdFor({ ...base }), id);
  assert.notEqual(evidenceIdFor({ ...base, pageNo: 3 }), id);
  assert.notEqual(evidenceIdFor({ ...base, kind: 'figure' }), id);
  assert.notEqual(evidenceIdFor({ ...base, startOff: 11 }), id);
  const r = { evidenceId: id, view: 'crop', scale: 2, paddingPx: 12, bboxNorm: '[0.1,0.1,0.5,0.5]', rendererVersion: EVIDENCE_RENDERER_VERSION };
  assert.match(renderIdFor(r), /^r_[0-9a-f]{16}$/);
  assert.equal(renderIdFor({ ...r }), renderIdFor(r));
  assert.notEqual(renderIdFor({ ...r, paddingPx: 20 }), renderIdFor(r));
  assert.notEqual(renderIdFor({ ...r, bboxNorm: '[0.1,0.1,0.6,0.5]' }), renderIdFor(r));
  assert.notEqual(renderIdFor({ ...r, rendererVersion: 'v2' }), renderIdFor(r));
});

function makeBatch(dir, pdfPath, result) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  return dir;
}

test('indexBatch: pages/FTS, adjacent-page relocation, shared anchors, filters, verify and cache health', async () => {
  const root = tmp('ev-index');
  const outDir = path.join(root, 'out');
  const pdfPath = path.join(root, 'paper.pdf');
  try {
    fs.writeFileSync(pdfPath, tinyPdf());
    const docId = sha256Hex(fs.readFileSync(pdfPath));
    const p1 = 'Introduction. Peak tack stress was 120 kPa for sample PSA-1. The tackin response was quick. Figure 1 shows the setup.';
    const p2 = 'Results. Gel content was 95.2 wt% for sample PSA-1. A holding time of 30 min was reported.';
    const result = {
      batchId: 'B-EV-1', status: 'done', pluginVersion: PLUGIN_VERSION, model: 'fake-evidence',
      docs: [{ key: 'doc-a', file: pdfPath, title: 'Probe tack and gel content study', doi: '10.1234/Evidence.Test', year: 2026 }],
      observations: [
        { observation_id: 'O-1', source_id: 'doc-a', sample_label: 'PSA-1', property: 'probe_tack', value_standard: 120000, unit_standard: 'Pa', evidence_quote: 'Peak tack stress was 120 kPa', page: 1, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-1b', source_id: 'doc-a', sample_label: 'PSA-1', property: 'peel_180', value_standard: 0.2, unit_standard: 'N/mm', evidence_quote: 'peak tack stress was 120 kPa', page: 1, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-2', source_id: 'doc-a', sample_label: 'PSA-1', property: 'formulation_solids', value_standard: 95.2, unit_standard: 'wt%', evidence_quote: 'Gel content was 95.2 wt%', page: 1, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-3', source_id: 'doc-a', sample_label: 'PSA-1', property: 'holding_time', value_standard: 30, unit_standard: 'min', evidence_quote: 'A sentence that is not present in the paper', page: 2, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-4', source_id: 'doc-a', sample_label: 'PSA-1', property: 'peel_90', value_standard: 0.1, unit_standard: 'N/mm', evidence_quote: '', page: 1, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-5', source_id: 'doc-a', sample_label: 'PSA-1', property: 'loop_tack', value_standard: 3.2, unit_standard: 'N/25mm', evidence_quote: 'tackiness', page: 1, evidence_verified: true, data_level: 'text' },
        { observation_id: 'O-6', source_id: 'doc-a', sample_label: 'PSA-1', property: 'probe_tack_N', value_standard: 1.2, unit_standard: 'N', evidence_quote: 'Figure 1 shows the setup', page: 1, evidence_verified: true, evidence_kind: 'figure', bbox_norm: [0.05, 0.05, 0.5, 0.3], is_estimated: true, quality_flag: 'figure_read', data_level: 'figure_read' },
        { observation_id: 'O-7', source_id: 'missing-doc', sample_label: 'PSA-9', property: 'probe_tack', value_standard: 1, unit_standard: 'Pa', evidence_quote: 'ghost', page: 1, evidence_verified: false },
      ],
    };
    const batchDir = makeBatch(path.join(root, 'batch-a'), pdfPath, result);
    const pagesByKey = new Map([['doc-a', [{ num: 1, text: p1 }, { num: 2, text: p2 }]]]);
    const db = openEvidenceDb(evidenceDbPath(outDir));
    try {
      const first = await indexBatch(db, { batchDir, outputDir: outDir, pagesByKey, now: NOW });
      assert.equal(first.batchId, 'B-EV-1');
      assert.equal(first.cached, false);
      assert.equal(first.documentsIndexed, 1);
      assert.equal(first.pagesIndexed, 2);
      assert.equal(first.observationsIndexed, 7);
      assert.equal(first.anchored, 5);
      assert.ok(first.warnings.some((w) => w.includes('O-7')));
      assert.deepEqual({ ...evidenceCounts(db) }, { documents: 1, pages: 2, evidence: 6, batches: 1, observations: 7, renders: 0 });
      // Shared evidence: normalized case/whitespace differences locate the same anchor.
      const o1 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-1' });
      const o1b = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-1b' });
      assert.equal(o1.evidence.evidence_id, o1b.evidence.evidence_id);
      assert.equal(o1.evidence.evidence_id, evidenceIdFor({ docId: sha256Hex(fs.readFileSync(pdfPath)), pageNo: 1, kind: 'text', startOff: o1.evidence.start_off, endOff: o1.evidence.end_off, quoteNorm: o1.evidence.quote_norm }));
      assert.equal(o1.evidence.match_kind, 'exact');
      assert.equal(p1.slice(o1.evidence.start_off, o1.evidence.end_off), 'Peak tack stress was 120 kPa');
      assert.equal(o1.matched_text, 'Peak tack stress was 120 kPa');
      assert.match(o1.context_window, /^Introduction\. Peak tack stress was 120 kPa.*Figure 1 shows the setup\.$/s);
      assert.equal(o1.observation.value_standard, 120000);
      assert.equal(o1.observation.source_verified, 1);
      assert.equal(o1.observation.unit_standard, 'Pa');
      assert.equal(o1.document.status, 'indexed');

      // O-2 was claimed on p.1 but the quote only exists on the adjacent p.2.
      const o2 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-2' });
      assert.equal(o2.evidence.page_no, 2);
      assert.equal(o2.evidence.match_kind, 'exact');
      assert.equal(o2.evidence.locator.page_adjusted_from, 1);
      assert.equal(o2.evidence.locator.original_page, 1);
      assert.equal(o2.observation.page_no, 1, 'the original claimed page stays untouched on the observation');
      // Offsets address the untouched raw page; trailing punctuation stripped by normalization is not part of the span.
      assert.equal(normForMatch(p2.slice(o2.evidence.start_off, o2.evidence.end_off)), o2.evidence.quote_norm);
      assert.equal(p2.slice(o2.evidence.start_off, o2.evidence.end_off), 'Gel content was 95.2 wt');

      const o3 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-3' });
      assert.equal(o3.evidence.match_kind, 'not_found');
      assert.equal(o3.evidence.start_off, null);
      assert.equal(o3.matched_text, null);
      const o4 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-4' });
      assert.equal(o4.evidence.match_kind, 'page_only');
      assert.equal(o4.evidence.evidence_id, evidenceIdFor({ docId: sha256Hex(fs.readFileSync(pdfPath)), pageNo: 1, kind: 'text', startOff: null, endOff: null, quoteNorm: '' }));
      const o5 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-5' });
      assert.equal(o5.evidence.match_kind, 'prefix');
      assert.equal(o5.matched_text, 'tacki');
      assert.equal(o5.evidence.locator.matched_norm, 'tacki');
      const o6 = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-6' });
      assert.equal(o6.evidence.kind, 'figure');
      assert.equal(o6.evidence.match_kind, 'exact');
      assert.equal(o6.evidence.bbox_norm, '[0.05,0.05,0.5,0.3]');
      assert.equal(o6.observation.is_estimated, 1);
      assert.equal(o6.observation.quality_flag, 'figure_read');
      assert.deepEqual(queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-7' }).error, 'observation_not_found');

      const v = verifyEvidenceBatch(db, { batchId: 'B-EV-1' });
      assert.equal(v.observations, 7);
      assert.deepEqual({ ...v.match_kind }, { exact: 4, not_found: 1, page_only: 1, prefix: 1 });
      assert.deepEqual(v.source_verified_mismatches.map((r) => r.observation_id).sort(), ['O-3', 'O-4']);
      assert.deepEqual(v.review_items.map((r) => r.observation_id).sort(), ['O-3', 'O-4', 'O-5']);
      assert.equal(v.documents.length, 1);
      const ov = overviewEvidence(db);
      assert.equal(ov.observations, 7);
      assert.ok(ov.anchors.some((r) => r.kind === 'figure' && r.match_kind === 'exact' && r.n === 1));

      const byProp = findEvidence(db, { property: 'PROBE_TACK', unit: 'pa' });
      assert.deepEqual(byProp.rows.map((r) => r.observation_id), ['O-1']);
      const byDoi = findEvidence(db, { doi: 'https://doi.org/10.1234/evidence.test' });
      assert.equal(byDoi.rows.length, 7);
      const byTitle = findEvidence(db, { title: 'GEL CONTENT' });
      assert.equal(byTitle.rows.length, 7);
      assert.equal(findEvidence(db, { batchId: 'other' }).rows.length, 0);
      assert.equal(findEvidence(db, { limit: 9999 }).limit, 500);

      const found = searchText(db, { query: '"Peak tack stress"', batchId: 'B-EV-1' });
      assert.equal(found.error, undefined);
      assert.equal(found.rows.length, 1);
      assert.equal(found.rows[0].page_no, 1);
      assert.match(found.rows[0].snippet, /\[Peak tack stress\]/);
      assert.equal(searchText(db, { query: 'holding', docId: 'no-such-doc' }).rows.length, 0);
      assert.equal(searchText(db, { query: 'holding' }).rows[0].page_no, 2);
      assert.equal(searchText(db, { query: '' }).error, 'empty_query');
      assert.equal(searchText(db, { query: 'AND OR NOT' }).error, 'fts_query_invalid');
      assert.ok(overviewEvidence(db).documentStatus.some((r) => r.status === 'indexed' && r.n === 1));

      // Same result.json and intact PDFs -> cached, no duplicate rows.
      const cached = await indexBatch(db, { batchDir, outputDir: outDir, now: NOW });
      assert.equal(cached.cached, true);
      assert.equal(cached.observations, 7);
      assert.deepEqual({ ...evidenceCounts(db) }, { documents: 1, pages: 2, evidence: 6, batches: 1, observations: 7, renders: 0 });
      // force ignores cache but keeps stable IDs and counts.
      const forced = await indexBatch(db, { batchDir, outputDir: outDir, pagesByKey, force: true, now: NOW });
      assert.equal(forced.cached, false);
      assert.equal(forced.pagesIndexed, 2);
      assert.equal(forced.anchored, 5);
      assert.deepEqual({ ...evidenceCounts(db) }, { documents: 1, pages: 2, evidence: 6, batches: 1, observations: 7, renders: 0 });

      // Temporarily missing PDF: not served from cache; warn, keep tombstone/mapping.
      const backup = `${pdfPath}.bak`;
      fs.renameSync(pdfPath, backup);
      const missing = await indexBatch(db, { batchDir, outputDir: outDir, now: NOW });
      assert.equal(missing.cached, false);
      assert.equal(missing.observationsIndexed, 0);
      assert.ok(missing.warnings.some((w) => w.includes('PDF 缺失')));
      assert.equal(db.prepare('SELECT status FROM documents').get().status, 'missing_pdf');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM batch_docs').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);

      // Restore original bytes -> rebuild from original PDF, back to indexed.
      fs.renameSync(backup, pdfPath);
      const restored = await indexBatch(db, { batchDir, outputDir: outDir, pagesByKey, now: NOW });
      assert.equal(restored.documentsIndexed, 1);
      assert.equal(restored.pagesIndexed, 2);
      assert.equal(restored.observationsIndexed, 7);
      assert.equal(db.prepare('SELECT status FROM documents').get().status, 'indexed');
      const restoredObs = queryObservationEvidence(db, { batchId: 'B-EV-1', observationId: 'O-1' });
      assert.equal(restoredObs.evidence.match_kind, 'exact');
      assert.equal(restoredObs.matched_text, 'Peak tack stress was 120 kPa');
      // A changed PDF is never silently treated as the indexed document: old row is tombstoned.
      fs.writeFileSync(pdfPath, Buffer.concat([tinyPdf(), Buffer.from('\n% changed bytes\n', 'ascii')]));
      const changed = await indexBatch(db, { batchDir, outputDir: outDir, pagesByKey: new Map([['doc-a', [{ num: 1, text: p1 }, { num: 2, text: p2 }]]]), now: NOW });
      assert.equal(changed.cached, false);
      const statuses = db.prepare('SELECT doc_id,status FROM documents ORDER BY rowid').all();
      assert.equal(statuses.length, 2);
      assert.equal(statuses[0].status, 'hash_changed');
      assert.equal(statuses[1].status, 'indexed');
      assert.equal(changed.anchored, 5);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM batch_docs').get().n, 1);
      assert.ok(changed.warnings.some((w) => w.includes('O-7')));
    } finally { db.close(); }
  } finally { rm(root); }
});

function fakeLlm() {
  return {
    state: { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: 'fake' },
    async complete({ system }) {
      this.state.calls++;
      if (system === SAMPLE_SYSTEM) return { text: JSON.stringify({ samples: [{ sample_label: 'PSA-1', system: 'acrylic', evidence: 'model pressure-sensitive adhesive PSA-1', page: 1 }] }), usage: {} };
      if (system === OBS_SYSTEM) return { text: JSON.stringify({ observations: [{ sample_label: 'PSA-1', property: 'probe_tack', value_original: 120, unit_original: 'kPa', value_standard: 120000, unit_standard: 'Pa', evidence_quote: 'Peak probe tack stress was 120 kPa', page: 1, test_method: 'Probe tack', test_temperature_C: 25 }] }), usage: {} };
      throw new Error(`unexpected model prompt in mock: ${String(system).slice(0, 60)}`);
    },
  };
}

test('extraction auto-review: reviewEnabled=true indexes after saving, false skips; extraction values are unchanged', async () => {
  const root = tmp('ev-auto');
  try {
    const pdfFile = path.join(root, 'evidence-study.pdf');
    fs.writeFileSync(pdfFile, tinyPdf());
    const baseCfg = {
      model: 'fake', llmBackend: 'harness', apiKey: '', chunkChars: 7000, sampleChunkChars: 60000, maxTextChars: 160000,
      concurrency: 3, docConcurrency: 1, cache: false, maxDocs: 0, temperature: 0.1, maxOutputTokens: 8000, timeoutMs: 10000, retries: 0,
      extractFigures: false, figureMaxPages: 10, figureScale: 2.2, figureMaxTokens: 4000, figureBatch: true, skipBackMatter: true,
      outputDir: path.join(root, 'out-on'), reviewEnabled: true,
    };
    const on = await runExtraction({ cfg: baseCfg, args: { paths: [pdfFile], _llm: fakeLlm(), cache: false }, batchOverride: 'EV-AUTO-ON', log: () => {} });
    assert.equal(on.status, 'done');
    assert.equal(on.counts.observations, 1, JSON.stringify({ errors: on.errors, docErrors: on.docs[0]?.errors, docStatus: on.docs[0]?.status, samples: on.counts.samples, llm: on.llm }));
    assert.equal(on.observations[0].value_standard, 120000);
    assert.equal(on.config.reviewEnabled, true);
    assert.equal(on.review.enabled, true);
    assert.equal(on.review.status, 'done', JSON.stringify(on.review));
    assert.equal(on.review.verify.observations, 1);
    assert.equal(on.review.verify.exact, 1);
    assert.equal(on.review.verify.review_items, 0);
    assert.equal(on.review.dbPath, path.join(baseCfg.outputDir, 'psa_evidence.sqlite'));
    assert.ok(fs.existsSync(on.review.dbPath));
    // Explicit evidence DB rows use the stable observation id and real PDF hash.
    const db = openEvidenceDb(on.review.dbPath);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, 1);
      const row = db.prepare('SELECT * FROM batches').get();
      assert.equal(row.batch_id, 'EV-AUTO-ON');
      assert.equal(row.plugin_version, PLUGIN_VERSION);
      const ev = queryObservationEvidence(db, { batchId: 'EV-AUTO-ON', observationId: on.observations[0].observation_id });
      assert.equal(ev.observation.property, 'probe_tack');
      assert.equal(ev.observation.value_standard, 120000);
      assert.equal(ev.evidence.match_kind, 'exact');
      assert.match(ev.matched_text, /Peak probe tack stress was 120 kPa/);
      assert.equal(ev.document.doc_id, sha256Hex(fs.readFileSync(pdfFile)));
    } finally { db.close(); }

    const offDir = path.join(root, 'out-off');
    const off = await runExtraction({ cfg: { ...baseCfg, outputDir: offDir, reviewEnabled: false }, args: { paths: [pdfFile], _llm: fakeLlm(), cache: false }, batchOverride: 'EV-AUTO-OFF', log: () => {} });
    assert.equal(off.status, 'done');
    assert.equal(off.counts.observations, 1);
    assert.deepEqual(off.observations.map((o) => [o.property, o.value_standard, o.unit_standard]), on.observations.map((o) => [o.property, o.value_standard, o.unit_standard]));
    assert.equal(off.config.reviewEnabled, false);
    assert.equal(off.review.enabled, false);
    assert.equal(off.review.status, 'disabled');
    assert.equal(fs.existsSync(path.join(offDir, 'psa_evidence.sqlite')), false, 'disabled review must not create the evidence DB');
    const savedOff = JSON.parse(fs.readFileSync(path.join(off.batchDir, 'result.json'), 'utf8'));
    assert.equal(savedOff.config.reviewEnabled, false);
    assert.equal(savedOff.observations[0].value_standard, 120000);
    assert.equal(savedOff.review.enabled, false);
    assert.equal(savedOff.review.status, 'disabled');
    const savedOn = JSON.parse(fs.readFileSync(path.join(on.batchDir, 'result.json'), 'utf8'));
    assert.equal(savedOn.review.enabled, true);
    assert.equal(savedOn.review.status, 'done');
    assert.equal(savedOn.review.verify.exact, 1);
    assert.deepEqual(savedOn.observations.map((o) => [o.property, o.value_standard, o.unit_standard]), on.observations.map((o) => [o.property, o.value_standard, o.unit_standard]));
    assert.deepEqual(savedOn.observations.map((o) => o.evidence_verified), on.observations.map((o) => o.evidence_verified));
    // The persisted review summary is part of the indexed batch digest, so a later
    // manual index call reuses the evidence DB instead of needlessly re-indexing.
    const dbCheck = openEvidenceDb(on.review.dbPath);
    try {
      const shaBefore = dbCheck.prepare('SELECT result_sha256 FROM batches WHERE batch_id = ?').get('EV-AUTO-ON').result_sha256;
      assert.equal(shaBefore, sha256Hex(fs.readFileSync(path.join(on.batchDir, 'result.json'))));
      const again = await indexBatch(dbCheck, { batchDir: on.batchDir, outputDir: baseCfg.outputDir, now: '2026-12-28T00:00:00.000Z' });
      assert.equal(again.cached, true, JSON.stringify(again));
    } finally { dbCheck.close(); }
    const savedProgress = JSON.parse(fs.readFileSync(path.join(off.batchDir, 'progress.json'), 'utf8'));
    assert.equal(savedProgress.status, 'done');
    // Strict boolean in the extraction layer: strings never enable review.
    const badDir = path.join(root, 'out-str');
    const str = await runExtraction({ cfg: { ...baseCfg, outputDir: badDir, reviewEnabled: 'false' }, args: { paths: [pdfFile], _llm: fakeLlm(), cache: false }, batchOverride: 'EV-AUTO-STR', log: () => {} });
    assert.equal(str.review.enabled, false);
    assert.equal(fs.existsSync(path.join(badDir, 'psa_evidence.sqlite')), false);
  } finally { rm(root); }
});

test('renderEvidence: real page/crop PNG cache, bbox guards, hash guard and safe cache cleanup', async () => {
  const root = tmp('ev-render');
  const outDir = path.join(root, 'out');
  const pdfPath = path.join(root, 'paper.pdf');
  try {
    fs.writeFileSync(pdfPath, tinyPdf());
    const docId = sha256Hex(fs.readFileSync(pdfPath));
    const p1 = 'Peak probe tack stress was 120 kPa for sample PSA-1. Figure 1 shows the probe setup.';
    const result = {
      batchId: 'B-RENDER', status: 'done', pluginVersion: PLUGIN_VERSION,
      docs: [{ key: 'doc-r', file: pdfPath, title: 'Render study', doi: '10.1234/render.test', year: 2026 }],
      observations: [
        { observation_id: 'O-TEXT', source_id: 'doc-r', sample_label: 'PSA-1', property: 'probe_tack', value_standard: 120000, unit_standard: 'Pa', evidence_quote: 'Peak probe tack stress was 120 kPa', page: 1, evidence_verified: true },
        { observation_id: 'O-FIG', source_id: 'doc-r', sample_label: 'PSA-1', property: 'probe_tack_N', value_standard: 1.2, unit_standard: 'N', evidence_quote: 'Figure 1 shows the probe setup', page: 1, evidence_verified: true, evidence_kind: 'figure', bbox_norm: [0.05, 0.05, 0.55, 0.3], is_estimated: true, quality_flag: 'figure_read' },
        { observation_id: 'O-NOBBOX', source_id: 'doc-r', sample_label: 'PSA-1', property: 'probe_tack_N', value_standard: 1.3, unit_standard: 'N', evidence_quote: 'for sample PSA-1', page: 1, evidence_verified: true, evidence_kind: 'figure', is_estimated: true, quality_flag: 'figure_read' },
      ],
    };
    const batchDir = makeBatch(path.join(root, 'batch-r'), pdfPath, result);
    const db = openEvidenceDb(evidenceDbPath(outDir));
    try {
      await indexBatch(db, { batchDir, outputDir: outDir, pagesByKey: new Map([['doc-r', [{ num: 1, text: p1 }]]]), now: NOW });
      const evText = queryObservationEvidence(db, { batchId: 'B-RENDER', observationId: 'O-TEXT' }).evidence;
      const evFig = queryObservationEvidence(db, { batchId: 'B-RENDER', observationId: 'O-FIG' }).evidence;
      const evNoBbox = queryObservationEvidence(db, { batchId: 'B-RENDER', observationId: 'O-NOBBOX' }).evidence;
      assert.equal((await renderEvidence(db, { evidenceId: 'ev_missing', outputDir: outDir })).error, 'no_evidence');
      assert.equal((await renderEvidence(db, { evidenceId: evFig.evidence_id, view: 'bogus', outputDir: outDir })).error, 'invalid_view');
      const noBbox = await renderEvidence(db, { evidenceId: evNoBbox.evidence_id, view: 'crop', outputDir: outDir });
      assert.equal(noBbox.ok, false);
      assert.equal(noBbox.error, 'no_bbox');
      const autoText = await renderEvidence(db, { evidenceId: evText.evidence_id, outputDir: outDir, scale: 1, paddingPx: 12 });
      assert.equal(autoText.ok, true, JSON.stringify(autoText));
      assert.equal(autoText.view, 'page');
      assert.equal(autoText.pageNo, 1);
      assert.ok(fs.existsSync(autoText.pngPath));
      assert.ok(autoText.width > 0 && autoText.height > 0);
      assert.equal(fs.readFileSync(autoText.pngPath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(sha256Hex(fs.readFileSync(autoText.pngPath)), autoText.pngSha256);
      assert.ok(autoText.pngPath.startsWith(path.join(path.resolve(outDir), EVIDENCE_VIEWS_DIRNAME) + path.sep));
      assert.equal(autoText.cacheHit, false);
      assert.equal(autoText.rendererVersion, EVIDENCE_RENDERER_VERSION);
      const hit = await renderEvidence(db, { evidenceId: evText.evidence_id, outputDir: outDir, scale: 1, paddingPx: 12 });
      assert.equal(hit.cacheHit, true);
      assert.equal(hit.pngPath, autoText.pngPath);
      // auto with valid bbox crops; padding and scale are part of the cache key.
      const autoFig = await renderEvidence(db, { evidenceId: evFig.evidence_id, outputDir: outDir, scale: 1, paddingPx: 12 });
      assert.equal(autoFig.ok, true, JSON.stringify(autoFig));
      assert.equal(autoFig.view, 'crop');
      assert.ok(autoFig.width < autoText.width, 'cropped PNG should be narrower than the full page');
      assert.ok(autoFig.height < autoText.height, 'cropped PNG should be shorter than the full page');
      const padded = await renderEvidence(db, { evidenceId: evFig.evidence_id, outputDir: outDir, scale: 1, paddingPx: 24 });
      assert.equal(padded.ok, true, JSON.stringify(padded));
      assert.notEqual(padded.renderId, autoFig.renderId);
      assert.equal(padded.cacheHit, false);
      assert.ok(padded.width > autoFig.width && padded.height > autoFig.height);
      // Missing outputDir is a failure, not a write into cwd.
      assert.equal((await renderEvidence(db, { evidenceId: evText.evidence_id })).error, 'render_failed');
      // A malformed-but-valid JSON bbox is rejected without starting a render.
      db.prepare("UPDATE evidence SET bbox_norm=? WHERE evidence_id=?").run('{"x":1}', evNoBbox.evidence_id);
      const badBBox = await renderEvidence(db, { evidenceId: evNoBbox.evidence_id, view: 'crop', outputDir: outDir });
      assert.equal(badBBox.error, 'render_failed');
      // A registered render pointing outside evidence_views/ must never be deleted.
      const outsideDir = path.join(root, 'outside'); fs.mkdirSync(outsideDir);
      const outsideFile = path.join(outsideDir, 'keep.txt'); fs.writeFileSync(outsideFile, 'keep');
      db.prepare(`INSERT INTO renders(render_id,evidence_id,doc_id,view,scale,renderer_version,png_path,png_sha256,created_at) VALUES('r_outside',?,?,'page',1,'x',?,?,?)`)
        .run(evText.evidence_id, docId, outsideFile, sha256Hex(Buffer.from('keep')), NOW);
      const dry = clearRenderCache(db, {});
      assert.equal(dry.removed, 0);
      assert.equal(dry.removedFiles, 0);
      assert.ok(dry.skippedOutside >= 3);
      assert.equal(fs.existsSync(outsideFile), true);
      const cleared = clearRenderCache(db, { outputDir: outDir });
      assert.equal(cleared.removed, 3);
      assert.equal(cleared.removedFiles, 3);
      assert.equal(cleared.skippedOutside, 1);
      assert.equal(fs.existsSync(autoText.pngPath), false);
      assert.equal(fs.existsSync(autoFig.pngPath), false);
      assert.equal(fs.existsSync(padded.pngPath), false);
      assert.equal(fs.existsSync(outsideFile), true);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM renders').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM renders WHERE render_id=?').get(autoText.renderId).n, 0);
      // PDF bytes no longer match the indexed document -> refuse render.
      fs.appendFileSync(pdfPath, '\n% mutated after indexing\n');
      const changed = await renderEvidence(db, { evidenceId: evText.evidence_id, outputDir: outDir });
      assert.equal(changed.ok, false);
      assert.equal(changed.error, 'hash_changed');
      assert.equal(db.prepare('SELECT status FROM documents WHERE doc_id=?').get(docId).status, 'hash_changed');
      // Missing PDF is reported and marked.
      fs.unlinkSync(pdfPath);
      const missing = await renderEvidence(db, { evidenceId: evText.evidence_id, outputDir: outDir });
      assert.equal(missing.error, 'pdf_missing');
    } finally { db.close(); }
  } finally { rm(root); }
});
