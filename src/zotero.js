// Read-only Zotero library access (sqlite DB + storage attachments).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function openDb(dbPath) {
  // node:sqlite is available in Node >= 22.5; imported lazily so the rest of the plugin still loads on older runtimes.
  const sqlite = requireSqlite();
  const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA busy_timeout = 3000'); } catch { /* ignore */ }
  return db;
}

let sqliteMod;
function requireSqlite() {
  if (sqliteMod !== undefined) return sqliteMod;
  try {
    // eslint-disable-next-line
    sqliteMod = process.getBuiltinModule ? process.getBuiltinModule('node:sqlite') : null;
    if (!sqliteMod) {
      const { createRequire } = { createRequire: null };
      sqliteMod = null;
    }
  } catch { sqliteMod = null; }
  if (!sqliteMod) throw new Error('node:sqlite is not available in this runtime (Node >= 22.5 required for Zotero access)');
  return sqliteMod;
}

export function isZoteroDir(dir) {
  try { return fs.existsSync(path.join(dir, 'zotero.sqlite')); } catch { return false; }
}

function isDbLocked(err) {
  return /locked|busy/i.test(String(err?.message || err));
}

// Zotero 10 opens its SQLite database in EXCLUSIVE locking mode, so a second
// process cannot read it while Zotero is running. Fall back to Zotero's local
// HTTP API (127.0.0.1:23119) in that case; reading the DB directly stays the
// primary path and keeps working when Zotero is closed.
export async function readZoteroItems(dataDir, opts = {}) {
  const { withPdfsOnly = true } = opts;
  const dbPath = path.join(dataDir, 'zotero.sqlite');
  if (!fs.existsSync(dbPath)) throw new Error(`Zotero database not found: ${dbPath}`);
  try {
    return readZoteroItemsSqlite(dataDir, opts);
  } catch (err) {
    if (!isDbLocked(err)) throw err;
    try {
      return await readZoteroItemsLocalApi(dataDir, { withPdfsOnly });
    } catch (apiErr) {
      throw new Error(`Zotero database is locked (${dataDir}), and the local API fallback failed: ${apiErr?.message || apiErr}`);
    }
  }
}

function readZoteroItemsSqlite(dataDir, { withPdfsOnly = true } = {}) {
  const dbPath = path.join(dataDir, 'zotero.sqlite');
  if (!fs.existsSync(dbPath)) throw new Error(`Zotero database not found: ${dbPath}`);
  const db = openDb(dbPath);
  try {
    const rows = db.prepare(`
      SELECT i.itemID, i.key AS itemKey, it.typeName AS itemType,
        (SELECT v.value FROM itemData id JOIN fields f ON f.fieldID = id.fieldID JOIN itemDataValues v ON v.valueID = id.valueID WHERE id.itemID = i.itemID AND f.fieldName = 'title') AS title,
        (SELECT v.value FROM itemData id JOIN fields f ON f.fieldID = id.fieldID JOIN itemDataValues v ON v.valueID = id.valueID WHERE id.itemID = i.itemID AND f.fieldName = 'DOI') AS doi,
        (SELECT v.value FROM itemData id JOIN fields f ON f.fieldID = id.fieldID JOIN itemDataValues v ON v.valueID = id.valueID WHERE id.itemID = i.itemID AND f.fieldName = 'date') AS date,
        (SELECT v.value FROM itemData id JOIN fields f ON f.fieldID = id.fieldID JOIN itemDataValues v ON v.valueID = id.valueID WHERE id.itemID = i.itemID AND f.fieldName = 'publicationTitle') AS publication
      FROM items i JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
      WHERE it.typeName NOT IN ('attachment','note','annotation')
      ORDER BY i.itemID
    `).all();
    const attachments = db.prepare(`
      SELECT ia.itemID, ia.parentItemID, ia.linkMode, ia.contentType, ia.path, i.key AS attachmentKey
      FROM itemAttachments ia JOIN items i ON i.itemID = ia.itemID
      WHERE ia.parentItemID IS NOT NULL AND (ia.contentType = 'application/pdf' OR lower(ia.path) LIKE '%.pdf' OR ia.path LIKE 'storage:%')
    `).all();
    const byParent = new Map();
    for (const att of attachments) {
      const list = byParent.get(att.parentItemID) ?? [];
      let pdfPath = '';
      if (att.path) {
        if (att.path.startsWith('storage:')) {
          const file = att.path.slice('storage:'.length);
          pdfPath = path.join(dataDir, 'storage', att.attachmentKey, file);
        } else if (att.linkMode === 2 || path.isAbsolute(att.path)) {
          pdfPath = att.path;
        }
      }
      const exists = pdfPath && fs.existsSync(pdfPath);
      list.push({
        attachmentId: att.itemID,
        key: att.attachmentKey,
        contentType: att.contentType || '',
        path: pdfPath,
        exists: !!exists,
      });
      byParent.set(att.parentItemID, list);
    }
    const items = rows.map((row) => {
      const atts = byParent.get(row.itemID) ?? [];
      const pdfs = atts.filter((a) => a.exists && (/pdf/i.test(a.contentType) || /\.pdf$/i.test(a.path)));
      let year = null;
      const ym = String(row.date ?? '').match(/(19|20)\d{2}/);
      if (ym) year = Number(ym[0]);
      return {
        itemId: row.itemID,
        key: row.itemKey,
        itemType: row.itemType,
        title: row.title || '',
        doi: row.doi || '',
        year,
        publication: row.publication || '',
        pdfs: pdfs.map((p) => p.path),
        attachments: atts,
      };
    });
    return withPdfsOnly ? items.filter((it) => it.pdfs.length > 0) : items;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

async function readZoteroItemsLocalApi(dataDir, { withPdfsOnly = true } = {}) {
  const base = (process.env.ZOTERO_LOCAL_API || 'http://127.0.0.1:23119').replace(/\/+$/, '');
  const api = `${base}/api/users/0`;
  const all = [];
  const seenKeys = new Set();
  for (let start = 0; start < 100000; start += 100) {
    const res = await fetch(`${api}/items?limit=100&start=${start}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Zotero local API returned HTTP ${res.status}`);
    const page = await res.json();
    if (!Array.isArray(page)) throw new Error('Zotero local API returned an unexpected items payload');
    let fresh = 0;
    for (const entry of page) {
      const key = entry?.key || entry?.data?.key;
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);
      all.push(entry);
      fresh++;
    }
    if (page.length < 100 || fresh === 0) break;
  }
  const nonDeleted = all.filter((entry) => entry?.data && !entry.data.deleted);
  const byParent = new Map();
  for (const entry of nonDeleted) {
    const d = entry.data;
    if (d.itemType !== 'attachment' || !d.parentItem) continue;
    const rawPath = d.path || '';
    let pdfPath = '';
    if (rawPath.startsWith('storage:')) {
      pdfPath = path.join(dataDir, 'storage', entry.key, rawPath.slice('storage:'.length));
    } else if (path.isAbsolute(rawPath)) {
      pdfPath = rawPath;
    } else if (rawPath.startsWith('file://')) {
      try { pdfPath = fileURLToPath(rawPath); } catch { /* ignore */ }
    }
    if (!pdfPath && entry.links?.enclosure?.href) {
      try {
        const u = new URL(entry.links.enclosure.href);
        if (u.protocol === 'file:') pdfPath = fileURLToPath(u);
      } catch { /* ignore */ }
    }
    const exists = pdfPath && fs.existsSync(pdfPath);
    const list = byParent.get(d.parentItem) ?? [];
    list.push({
      attachmentId: null,
      key: entry.key,
      contentType: d.contentType || '',
      path: pdfPath,
      exists: !!exists,
    });
    byParent.set(d.parentItem, list);
  }
  const items = nonDeleted
    .filter((entry) => !entry.data.parentItem && !['attachment', 'note', 'annotation'].includes(entry.data.itemType))
    .map((entry) => {
      const d = entry.data;
      const atts = byParent.get(entry.key) ?? [];
      const pdfs = atts.filter((a) => a.exists && (/pdf/i.test(a.contentType) || /\.pdf$/i.test(a.path)));
      const yearMatch = String(d.date ?? '').match(/(19|20)\d{2}/);
      return {
        itemId: null,
        key: entry.key,
        itemType: d.itemType || '',
        title: d.title || '',
        doi: d.DOI || '',
        year: yearMatch ? Number(yearMatch[0]) : null,
        publication: d.publicationTitle || '',
        pdfs: pdfs.map((p) => p.path),
        attachments: atts,
      };
    });
  return withPdfsOnly ? items.filter((it) => it.pdfs.length > 0) : items;
}

export function listPdfs(dir, { recursive = true, maxDepth = 3 } = {}) {
  const out = [];
  const walk = (current, depth) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (recursive && depth < maxDepth) walk(full, depth + 1);
      } else if (/\.pdf$/i.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out.sort();
}
