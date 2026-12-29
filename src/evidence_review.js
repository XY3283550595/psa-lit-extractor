// Post-extraction evidence review: index this batch into the local evidence DB and
// re-check anchors against the ORIGINAL PDF page text. Never changes extracted values.
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './export.js';
import {
  openEvidenceDb, evidenceDbPath, sha256Hex, indexBatch, verifyEvidenceBatch,
} from './evidence_db.js';

function compactVerify(v) {
  const kinds = v.match_kind || {};
  return {
    observations: v.observations,
    match_kind: kinds,
    exact: Number(kinds.exact || 0),
    partial: Number(kinds.partial || 0),
    prefix: Number(kinds.prefix || 0),
    not_found: Number(kinds.not_found || 0),
    page_only: Number(kinds.page_only || 0),
    no_anchor: Number(kinds.no_anchor || 0),
    source_verified_mismatches: (v.source_verified_mismatches || []).length,
    review_items: (v.review_items || []).length,
  };
}

/**
 * Run automatic review for a just-completed extraction. Returns a serializable summary;
 * failures are reported as status='error' and must not invalidate the extracted batch.
 */
export async function autoReviewBatch({ batchDir, outputDir, result = null, finalResult = null, log = null, now = null } = {}) {
  let db = null;
  let review;
  try {
    const dbPath = evidenceDbPath(outputDir);
    db = openEvidenceDb(dbPath);
    const pagesByKey = new Map();
    for (const d of (result?.docs || [])) {
      if (d?.key && Array.isArray(d.pages) && d.pages.length) {
        pagesByKey.set(String(d.key), d.pages.map((p, i) => ({ num: Number(p.num ?? p.page ?? i + 1), text: String(p.text || '') })));
      }
    }
    if (log) log('自动复核: 正在写入本地证据库并重新定位原文锚点…');
    const index = await indexBatch(db, { batchDir, outputDir, log, now, pagesByKey });
    if (index.skipped) {
      review = { enabled: true, status: 'skipped', dbPath: path.resolve(dbPath), message: (index.warnings || []).join('; ') || '批次未完成或无法建库' };
    } else {
      const verified = verifyEvidenceBatch(db, { batchId: index.batchId });
      const summary = compactVerify(verified);
      const warnings = index.warnings || [];
      review = {
        enabled: true,
        status: warnings.length ? 'done_with_warnings' : 'done',
        dbPath: path.resolve(dbPath),
        batchId: index.batchId,
        cached: !!index.cached,
        documentsIndexed: index.documentsIndexed ?? 0,
        pagesIndexed: index.pagesIndexed ?? 0,
        observationsIndexed: index.observationsIndexed ?? summary.observations,
        anchored: index.anchored ?? (summary.observations - summary.no_anchor),
        verify: summary,
        warnings,
        note: '自动复核只把观测锚点重新定位到原始 PDF 文本并写入独立证据库；不修改抽取值，不判断实验语义真值，也不代表导出数值已正确。partial/prefix/not_found/page_only 或无锚点项建议人工复核。',
      };
    }
  } catch (err) {
    review = { enabled: true, status: 'error', dbPath: evidenceDbPath(outputDir), error: String(err?.message || err), note: '自动复核失败不影响已保存的抽取结果；可稍后调用 psa_evidence(action=index/verify) 重试。' };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
  // Persist only the compact review summary with the batch. The batch's observations,
  // evidence flags and all exported data files are left byte-for-byte as extracted.
  // If the digest refresh below fails, a later manual index simply re-indexes this batch.
  if (finalResult) {
    try {
      finalResult.review = review;
      const resultPath = path.join(path.resolve(batchDir), 'result.json');
      writeJsonAtomic(resultPath, finalResult);
      if (review.status !== 'error' && review.status !== 'skipped') {
        let digestDb = null;
        try {
          digestDb = openEvidenceDb(evidenceDbPath(outputDir));
          digestDb.prepare('UPDATE batches SET result_sha256 = ? WHERE batch_id = ?')
            .run(sha256Hex(fs.readFileSync(resultPath)), String(review.batchId || finalResult.batchId));
        } finally { try { digestDb?.close(); } catch { /* ignore */ } }
      }
    } catch (err) {
      if (log) { try { log(`自动复核摘要写入失败（抽取结果不受影响）: ${err?.message || err}`); } catch { /* ignore */ } }
    }
  }
  return review;
}
