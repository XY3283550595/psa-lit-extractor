// Lazy, reproducible PNG views of evidence anchors. These are derived views, not raw measurements.
import fs from 'node:fs';
import path from 'node:path';
import { renderPdfPages, loadCanvas } from './pdf.js';
import { sha256Hex, renderIdFor, EVIDENCE_RENDERER_VERSION, EVIDENCE_VIEWS_DIRNAME } from './evidence_db.js';

const VIEW_NOTE = '按证据锚点渲染的派生证据视图，可重建，不是原始测量数据；截图存在不代表数值或语义归属已获验证。';

function parseBbox(text) {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(Number(n)))) return v.map(Number);
  } catch { /* ignore */ }
  return null;
}

function fail(error, message, extra = {}) { return { ok: false, error, message, ...extra }; }

/**
 * Render one evidence anchor to a cached PNG. `view='auto'` crops only figure/table anchors
 * with a valid bbox; everything else falls back to a full-page image with an explicit note.
 */
export async function renderEvidence(db, { evidenceId = '', batchId = '', observationId = '', view = 'auto', scale = 2.0,
  paddingPx = 12, outputDir, rendererVersion = EVIDENCE_RENDERER_VERSION } = {}) {
  let ev = null;
  if (evidenceId) ev = db.prepare('SELECT * FROM evidence WHERE evidence_id = ?').get(String(evidenceId));
  else if (batchId && observationId) {
    const obs = db.prepare('SELECT evidence_id FROM observations WHERE batch_id = ? AND observation_id = ?').get(String(batchId), String(observationId));
    if (obs?.evidence_id) ev = db.prepare('SELECT * FROM evidence WHERE evidence_id = ?').get(obs.evidence_id);
  }
  if (!ev) return fail('no_evidence', '未找到证据锚点：请提供有效的 evidenceId 或已建库的 batchId + observationId');
  const doc = db.prepare('SELECT * FROM documents WHERE doc_id = ?').get(ev.doc_id);
  if (!doc) return fail('no_document', '证据锚点关联的文档不存在');
  const pdfPath = String(doc.file_path || '');
  if (!pdfPath || !fs.existsSync(pdfPath) || !fs.statSync(pdfPath).isFile()) {
    db.prepare("UPDATE documents SET status='missing_pdf' WHERE doc_id=?").run(doc.doc_id);
    return fail('pdf_missing', '原始 PDF 不存在，无法渲染。恢复 PDF 到登记路径后重建索引。', { docId: doc.doc_id, filePath: pdfPath || null });
  }
  let pdfBytes;
  try { pdfBytes = fs.readFileSync(pdfPath); } catch (err) { return fail('pdf_missing', `原始 PDF 无法读取: ${err?.message || err}`); }
  if (sha256Hex(pdfBytes) !== doc.doc_id) {
    db.prepare("UPDATE documents SET status='hash_changed' WHERE doc_id=?").run(doc.doc_id);
    return fail('hash_changed', 'PDF 字节哈希与建库时不一致，拒绝渲染可能错误的原文；请核对文件后重建索引。', { docId: doc.doc_id });
  }
  if (doc.status === 'no_text_layer' && view !== 'page') {
    // A scanned page can still be rendered for human review, but no text anchor was forged.
  }
  if (!['auto', 'page', 'crop'].includes(view)) return fail('invalid_view', 'view 只能是 auto、page 或 crop');
  const bboxText = parseBbox(ev.bbox_norm) ? ev.bbox_norm : null;
  const canCrop = !!bboxText && (ev.kind === 'figure' || ev.kind === 'table');
  let resolvedView;
  let note = VIEW_NOTE;
  if (view === 'crop') {
    if (!ev.bbox_norm) return fail('no_bbox', '该锚点没有 bbox_norm，不能裁剪；可改用 view=page 或 auto 查看整页', { evidenceId: ev.evidence_id, view: 'crop' });
    if (!bboxText) return fail('render_failed', 'bbox_norm 不是合法的归一化坐标 JSON 数组 [x0,y0,x1,y1]');
    resolvedView = 'crop';
  } else if (view === 'auto') {
    if (ev.kind === 'figure' || ev.kind === 'table') {
      if (canCrop) resolvedView = 'crop';
      else { resolvedView = 'page'; note += ' 该图表锚点未提供可信 bbox，已回退为整页渲染。'; }
    } else resolvedView = 'page';
  } else resolvedView = 'page';
  // Keep the cache key identical to the scale actually used by pdf.js (which clamps to 1..5).
  const s = Math.max(1, Math.min(5, Number(scale) || 2.0));
  const pad = Math.max(0, Math.min(500, Math.round(Number(paddingPx) || 0)));
  const bbox = resolvedView === 'crop' ? parseBbox(bboxText) : null;
  const bboxCanonical = resolvedView === 'crop' && bbox ? JSON.stringify(bbox) : '';
  const renderId = renderIdFor({ evidenceId: ev.evidence_id, view: resolvedView, scale: s, paddingPx: pad, bboxNorm: bboxCanonical, rendererVersion });
  const outBase = outputDir ? path.resolve(String(outputDir)) : '';
  if (!outBase) return fail('render_failed', '缺少 outputDir，无法确定派生 PNG 的缓存目录');
  let cached = db.prepare('SELECT * FROM renders WHERE render_id = ?').get(renderId);
  if (cached && cached.png_path && fs.existsSync(cached.png_path)) {
    try {
      if (sha256Hex(fs.readFileSync(cached.png_path)) === cached.png_sha256) {
        return { ok: true, evidenceId: ev.evidence_id, renderId, docId: ev.doc_id, pageNo: ev.page_no, view: resolvedView,
          pngPath: cached.png_path, pngSha256: cached.png_sha256, scale: cached.scale, bboxNorm: cached.bbox_norm || null,
          cacheHit: true, rendererVersion: cached.renderer_version, note };
      }
    } catch { /* damaged/unreadable cache: rebuild below */ }
  }
  try {
    const rendered = await renderPdfPages(pdfPath, [ev.page_no], s);
    const pageImg = rendered && rendered[0];
    if (!pageImg || !Buffer.isBuffer(pageImg.png)) return fail('render_failed', 'PDF 渲染未返回 PNG 数据');
    let png = pageImg.png;
    let outW = pageImg.width, outH = pageImg.height;
    if (resolvedView === 'crop') {
      const canvasMod = await loadCanvas();
      const img = await canvasMod.loadImage(png);
      const [x0n, y0n, x1n, y1n] = bbox;
      let left = Math.max(0, Math.floor(x0n * pageImg.width) - pad);
      let top = Math.max(0, Math.floor(y0n * pageImg.height) - pad);
      let right = Math.min(pageImg.width, Math.ceil(x1n * pageImg.width) + pad);
      let bottom = Math.min(pageImg.height, Math.ceil(y1n * pageImg.height) + pad);
      const cw = right - left, ch = bottom - top;
      if (!(cw > 0 && ch > 0)) return fail('render_failed', 'bbox 与整页像素尺寸换算后裁剪区域为空');
      const canvas = canvasMod.createCanvas(cw, ch);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, left, top, cw, ch, 0, 0, cw, ch);
      png = canvas.toBuffer('image/png');
      outW = cw; outH = ch;
    }
    const dir = path.join(outBase, EVIDENCE_VIEWS_DIRNAME, String(ev.doc_id).slice(0, 8));
    fs.mkdirSync(dir, { recursive: true });
    const pngPath = path.join(dir, `p${String(ev.page_no).padStart(4, '0')}_${renderId}.png`);
    fs.writeFileSync(pngPath, png);
    const pngSha = sha256Hex(png);
    const createdAt = new Date().toISOString();
    db.prepare(`INSERT OR REPLACE INTO renders(render_id,evidence_id,doc_id,view,scale,bbox_norm,renderer_version,png_path,png_sha256,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(renderId, ev.evidence_id, ev.doc_id, resolvedView, s, bboxCanonical || null, rendererVersion, pngPath, pngSha, createdAt);
    return { ok: true, evidenceId: ev.evidence_id, renderId, docId: ev.doc_id, pageNo: ev.page_no, view: resolvedView,
      pngPath, pngSha256: pngSha, width: outW, height: outH, scale: s, bboxNorm: bboxCanonical || null,
      cacheHit: false, rendererVersion, note };
  } catch (err) {
    if (view === 'auto' && resolvedView === 'crop') {
      const fallback = await renderEvidence(db, { evidenceId: ev.evidence_id, view: 'page', scale: s, paddingPx: pad, outputDir: outBase, rendererVersion });
      if (fallback.ok) return { ...fallback, fallbackFrom: 'crop', note: `${fallback.note} 裁剪失败，已自动回退整页渲染：${String(err?.message || err).slice(0, 160)}` };
    }
    return fail('render_failed', `渲染失败: ${err?.message || err}`, { evidenceId: ev.evidence_id, pageNo: ev.page_no, view: resolvedView });
  }
}

/** Delete only derived PNGs registered in this database and their ledger rows. */
export function clearRenderCache(db, { outputDir = '', docId = '', olderThanDays = null, now = new Date() } = {}) {
  const where = [], params = [];
  if (docId) { where.push('doc_id = ?'); params.push(String(docId)); }
  let rows = db.prepare(`SELECT render_id,png_path,created_at FROM renders ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).all(...params);
  if (olderThanDays !== null && olderThanDays !== undefined && Number.isFinite(Number(olderThanDays))) {
    const cutoff = now.getTime() - Math.max(0, Number(olderThanDays)) * 86400000;
    rows = rows.filter((r) => new Date(r.created_at).getTime() < cutoff);
  }
  let removedFiles = 0, skippedOutside = 0;
  const removedIds = [];
  let root = '';
  if (outputDir) root = path.resolve(String(outputDir), EVIDENCE_VIEWS_DIRNAME) + path.sep;
  for (const r of rows) {
    const p = path.resolve(String(r.png_path || ''));
    const inside = root && p.startsWith(root);
    if (!inside) { skippedOutside++; continue; }
    try { if (fs.existsSync(p)) { fs.unlinkSync(p); removedFiles++; } } catch { skippedOutside++; continue; }
    db.prepare('DELETE FROM renders WHERE render_id = ?').run(r.render_id);
    removedIds.push(r.render_id);
  }
  return { ok: true, removed: removedIds.length, removedFiles, skippedOutside, removedRenderIds: removedIds,
    note: outputDir ? '仅清理本库登记且位于 evidence_views/ 下的派生 PNG 与 renders 行；原始 PDF、批次和数据库未删除。' : '未提供 outputDir，出于安全未删除任何文件。' };
}

export { VIEW_NOTE };
