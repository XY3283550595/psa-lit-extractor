// Backtest: compare a new extraction batch against the existing gold library.
// Matching is DOI + property family + unit + peel angle/substrate + tack test type + numeric tolerance.
// One-to-one optimal assignment (max cardinality, then min total relative error); non-physical gold values (negative moduli / molar masses / ...)
// are excluded from the valid denominator (negative Tg/Td are physical and kept).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, toCsv, makeLogger, fmtDate } from './util.js';
import { canonicalProperty, propertyFamily, normalizeUnitString, matchCompatible, convertUnit, inferDimension } from './ontology.js';
import { writeJsonAtomic } from './export.js';
import { fileURLToPath } from 'node:url';

export const BACKTEST_FILES = {
  json: 'backtest_report.json',
  md: 'backtest_report.md',
  matches: 'backtest_matches.csv',
};

const NEGATIVE_IMPOSSIBLE = new Set([
  'Mn', 'Mw', 'PDI', 'Gp', 'Gpp', 'tack', 'peel', 'gel', 'transmittance', 'shear_time',
  'lapshear', 'viscosity', 'coatweight', 'size', 'solid', 'water', 'haze', 'shrink',
  'tensile', 'elongation', 'debonding', 'shear_strength', 'relaxation_time', 'tand', 'sv',
]);

export function normalizeDoi(value) {
  return String(value ?? '').trim().toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '')
    .replace(/[.,;)\]]+$/, '');
}

function findGoldFile(dir, exact, keyword) {
  const p = path.join(dir, exact);
  if (fs.existsSync(p)) return p;
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.csv'));
  const hit = files.find((f) => f.includes(keyword));
  return hit ? path.join(dir, hit) : '';
}

export function loadGold(groundTruthDir) {
  const dir = path.resolve(String(groundTruthDir || ''));
  if (!fs.existsSync(dir)) throw new Error(`金标准目录不存在: ${dir}`);
  const obsPath = findGoldFile(dir, 'PSA_全量整合_性能观测主表.csv', '性能观测');
  const samplePath = findGoldFile(dir, 'PSA_全量整合_样品配方主表.csv', '样品配方');
  if (!obsPath) throw new Error(`未找到性能观测主表（应在 ${dir} 下）`);
  const obsRows = parseCsv(fs.readFileSync(obsPath, 'utf8'));
  const obsCols = obsRows.shift() || [];
  const observations = obsRows.filter((r) => r.length > 1).map((r) => {
    const o = {};
    obsCols.forEach((c, i) => { o[c] = r[i] ?? ''; });
    return o;
  });
  const samples = [];
  if (samplePath) {
    const rows = parseCsv(fs.readFileSync(samplePath, 'utf8'));
    const cols = rows.shift() || [];
    for (const r of rows) {
      if (r.length <= 1) continue;
      const o = {};
      cols.forEach((c, i) => { o[c] = r[i] ?? ''; });
      samples.push({ sample_id: o.sample_id || '', doi: normalizeDoi(o.doi), label: o.sample_label || '', system: o.system || '', data_level: o.data_level || '' });
    }
  }
  return { dir, obsPath, samplePath, observations, samples };
}

function num(v) {
  if (v === '' || v === null || v === undefined) return NaN;
  return Number(v);
}

export function isNonPhysical(gold) {
  const fam = propertyFamily(gold.property || '');
  const v = num(gold.value_standard);
  return Number.isFinite(v) && v < 0 && NEGATIVE_IMPOSSIBLE.has(fam);
}

// tack_N_m / probe tack are width-normalized probe tack; loop_tack*, rolling-ball distance and
// rolling-ball grade are three different tack readouts and must not cross-match one another.
export function tackTestClass(prop) {
  const p = canonicalProperty(prop || '') || String(prop || '');
  if (/^loop_tack/.test(p)) return 'loop';
  if (/^(tack_ball|rolling_ball_number)$/.test(p)) return 'ball';
  if (/^rolling_ball_tack/.test(p)) return 'rolling_distance';
  if (/^tack_N_m$/.test(p) || /^probe_tack/.test(p)) return 'probe_width';
  if (/^tack_N$/.test(p)) return 'probe_force';
  return p;
}

// Stricter compatibility than matchCompatible: separates contact-angle substrates and tack test types.
// Soft data-level preference: gold "图像估值/表格级/正文" vs ours "figure/table/text".
// Used only as a tie-breaker inside the one-to-one assignment, never as a hard filter.
function dataLevelClass(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (/图像|图估|image|figure|fig\b|chart|digit/.test(s)) return 'figure';
  if (/表格|table|tab\b/.test(s)) return 'table';
  if (/正文|text|prose|body|narrative/.test(s)) return 'text';
  return '';
}

export function backtestCompatible(gold, ours) {
  const base = matchCompatible(gold, ours);
  if (!base.compatible) return base;
  const gProp = canonicalProperty(gold.property || '') || String(gold.property || '');
  const oProp = canonicalProperty(ours.property || '') || String(ours.property || '');
  const fam = propertyFamily(gold.property || '');
  if (fam === 'contact_angle') {
    const oSub = String(ours.substrate || '').toLowerCase();
    const steel = /steel|stainless|不锈钢|钢|\bss\b|\bsus\b/.test(oSub);
    if (gProp === 'contact_SS_deg' && !(oProp === 'contact_SS_deg' || steel)) {
      return { compatible: false, reason: 'gold contact_SS_deg requires ours contact_SS_deg or steel substrate' };
    }
    if (gProp !== 'contact_SS_deg' && (oProp === 'contact_SS_deg' || (steel && oProp === 'contact_deg'))) {
      return { compatible: false, reason: 'generic gold contact_deg vs steel-substrate ours' };
    }
  }
  const genericTack = /^(tack|tack_strength|tack_adhesion|tack_force)$/.test(gProp);
  if (fam === 'tack' && !genericTack && tackTestClass(gProp) !== tackTestClass(oProp)) {
    // Gold often reports a test-specific tack (e.g. loop_tack) in force units (N). Any
    // force-reporting tack representation is then acceptable as long as value/unit match.
    const gUnitTxt = String(gold.unit_standard || gold.unit || '').trim().toLowerCase();
    const goldForce = /^(n|kn|mn|gf|kgf|n\/25\s*mm|n\/25mm|n\/m|mn\/m)$/.test(gUnitTxt);
    if (!goldForce) {
      return { compatible: false, reason: `tack test ${tackTestClass(gProp)} != ${tackTestClass(oProp)}` };
    }
  }
  return { compatible: true, reason: 'ok' };
}

export function findBatchDirs(outputDir) {
  const dir = path.resolve(String(outputDir || ''));
  if (!fs.existsSync(dir)) return [];
  const stamp = (p) => {
    for (const f of ['result.json', 'progress.json']) {
      try { return fs.statSync(path.join(p, f)).mtimeMs; } catch { /* next */ }
    }
    return 0;
  };
  return fs.readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter((p) => { try {
      return fs.statSync(p).isDirectory()
        && (fs.existsSync(path.join(p, 'result.json')) || fs.existsSync(path.join(p, 'progress.json')));
    } catch { return false; } })
    .sort((a, b) => stamp(b) - stamp(a));
}

export function resolveBatchDir(outputDir, batch = 'latest') {
  const b = String(batch || 'latest').trim();
  if (b && b !== 'latest') {
    const isBatchDir = (p) => fs.existsSync(path.join(p, 'result.json')) || fs.existsSync(path.join(p, 'progress.json'));
    const direct = path.resolve(b);
    if (isBatchDir(direct)) return direct;
    const base = path.resolve(String(outputDir || ''));
    const under = path.join(base, b);
    if (isBatchDir(under)) return under;
    // v0.11.1: folders are named by extraction time, while batchId stays a logical label.
    // Resolve it through result.json / progress.json metadata, newest batch folder first.
    for (const d of findBatchDirs(base)) {
      for (const f of ['result.json', 'progress.json']) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
          if (String(meta?.batchId || '') === b) return d;
        } catch { /* try next file */ }
      }
    }
    throw new Error(`找不到批次: ${batch}`);
  }
  const dirs = findBatchDirs(outputDir);
  if (!dirs.length) throw new Error(`输出目录 ${outputDir} 下没有已完成批次（result.json）`);
  return dirs[0];
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function truncate(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ');
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function pct(n, d) {
  return d > 0 ? `${(100 * n / d).toFixed(1)}%` : '—';
}

/**
 * Run the backtest for one batch.
 * @param {object} opts {batchDir, outputDir, groundTruthDir, relTol, absTol, all, write}
 */
export function runBacktest(opts = {}) {
  const log = opts.log || makeLogger();
  const dir = opts.batchDir || resolveBatchDir(opts.outputDir, opts.batch || 'latest');
  const relTol = Number.isFinite(Number(opts.relTol)) ? Number(opts.relTol) : 0.02;
  const absTol = Number.isFinite(Number(opts.absTol)) ? Number(opts.absTol) : 0.01;
  const resultFile = path.join(dir, 'result.json');
  if (!fs.existsSync(resultFile)) throw new Error(`批次缺少 result.json: ${dir}`);
  const result = readJson(resultFile);
  const goldData = loadGold(opts.groundTruthDir);
  const notes = [];
  const errors = [];

  // Batch observations: prefer result.json's flattened tables; fall back to observations.csv.
  let oursObs = Array.isArray(result.observations) ? result.observations : [];
  let oursSamples = Array.isArray(result.samples) ? result.samples : [];
  if (!oursObs.length) {
    const csvFile = path.join(dir, 'observations.csv');
    if (fs.existsSync(csvFile)) {
      const rows = parseCsv(fs.readFileSync(csvFile, 'utf8'));
      const cols = rows.shift() || [];
      oursObs = rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ''])));
    }
  }
  if (!oursSamples.length) {
    const csvFile = path.join(dir, 'samples.csv');
    if (fs.existsSync(csvFile)) {
      const rows = parseCsv(fs.readFileSync(csvFile, 'utf8'));
      const cols = rows.shift() || [];
      oursSamples = rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ''])));
    }
  }
  if (!oursObs.length) notes.push('批次中没有任何抽取观测；命中率将全部为 0。');

  const batchDois = new Set((result.docs || []).map((d) => normalizeDoi(d.doi)).filter(Boolean));
  for (const o of oursObs) { const d = normalizeDoi(o.doi); if (d) batchDois.add(d); }
  let goldRows = goldData.observations.filter((g) => g.value_standard !== '' && g.property);
  const useAll = opts.all === true || batchDois.size === 0;
  if (useAll) {
    notes.push(batchDois.size === 0 ? '批次文献无法识别 DOI；回测改用金标准全量观测（命中率会偏低且不代表真实召回）。' : '按 all=true 使用金标准全量观测。');
  } else {
    const before = goldRows.length;
    goldRows = goldRows.filter((g) => batchDois.has(normalizeDoi(g.doi)));
    notes.push(`金标准按批次 DOI 过滤：${batchDois.size} 个 DOI，匹配 ${goldRows.length}/${before} 条金标准观测。`);
  }
  const goldDois = new Set(goldRows.map((g) => normalizeDoi(g.doi)));
  const docsWithoutGold = [...batchDois].filter((d) => !goldDois.has(d));
  if (docsWithoutGold.length) notes.push(`以下批次 DOI 在金标准中无观测（不计入分母）：${docsWithoutGold.join(', ')}`);

  // ---- candidate pair generation ----
  const obsByDoi = new Map();
  for (const o of oursObs) {
    const d = normalizeDoi(o.doi);
    if (!obsByDoi.has(d)) obsByDoi.set(d, []);
    obsByDoi.get(d).push(o);
  }
  const excluded = [];
  const candidates = [];
  const goldValid = [];
  for (const g of goldRows) {
    const gv = num(g.value_standard);
    if (!Number.isFinite(gv)) { excluded.push({ g, reason: 'gold value not numeric' }); continue; }
    if (isNonPhysical(g)) { excluded.push({ g, reason: `non-physical negative value for ${propertyFamily(g.property)}` }); continue; }
    goldValid.push(g);
    const oList = obsByDoi.get(normalizeDoi(g.doi)) || [];
    for (const o of oList) {
      let ov = num(o.value_standard);
      if (!Number.isFinite(ov)) continue;
      const c = backtestCompatible(g, o);
      if (!c.compatible) continue;
      // Compare in the gold unit when the two units share a dimension (e.g. ours holding_time min vs gold shear_h h).
      const gU = normalizeUnitString(g.unit_standard || g.unit || '');
      const oU = normalizeUnitString(o.unit_standard || o.unit || '');
      if (gU && oU && gU !== oU) {
        const dim = inferDimension(oU);
        const conv = dim ? convertUnit(ov, oU, gU, dim) : null;
        if (conv) ov = conv.value;
      }
      const diff = Math.abs(ov - gv);
      const tol = Math.max(absTol, relTol * Math.abs(gv));
      if (diff > tol) continue;
      const gl = dataLevelClass(g.data_level), ol = dataLevelClass(o.data_level);
      // Prefer same-level pairings (figure↔figure, table↔table, text↔text) when several
      // gold rows compete for the same observation; a wrong-level match is still allowed.
      const levelPenalty = gl && ol && gl !== ol ? Math.max(relTol, 0.05) : 0;
      candidates.push({ g, o, diff, rel: diff / Math.max(Math.abs(gv), 1e-9), tol, score: diff / Math.max(Math.abs(gv), 1e-9) + levelPenalty });
    }
  }
  // Optimal one-to-one assignment per DOI: maximize the number of matched gold rows, then
  // minimize total relative error. A plain greedy pass can steal the only candidate of
  // another gold row (e.g. two gold rows near the same value), understating recall.
  const matches = [];
  const candByDoi = new Map();
  for (const c of candidates) {
    const k = normalizeDoi(c.g.doi);
    if (!candByDoi.has(k)) candByDoi.set(k, []);
    candByDoi.get(k).push(c);
  }
  const BIG = 1e6;
  for (const list of candByDoi.values()) {
    const gList = [...new Set(list.map((c) => c.g))];
    const oList = [...new Set(list.map((c) => c.o))];
    const gi = new Map(gList.map((g, i) => [g, i]));
    const oi = new Map(oList.map((o, i) => [o, i]));
    const n = Math.max(gList.length, oList.length);
    const cost = Array.from({ length: n }, () => new Array(n).fill(BIG));
    const pair = new Map();
    for (const c of list) {
      const i = gi.get(c.g), j = oi.get(c.o);
      const key = i * n + j;
      if (!pair.has(key) || c.score < pair.get(key).c.score) pair.set(key, { c, i, j });
    }
    for (const { c, i, j } of pair.values()) cost[i][j] = c.score;
    // Hungarian algorithm (min-cost assignment) on the padded square matrix; BIG = forbidden.
    const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      const minv = new Array(n + 1).fill(Infinity);
      const used = new Array(n + 1).fill(false);
      do {
        used[j0] = true;
        const i0 = p[j0];
        let delta = Infinity, j1 = 0;
        for (let j = 1; j <= n; j++) if (!used[j]) {
          const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
        for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    for (let j = 1; j <= n; j++) {
      const i = p[j] - 1, o = j - 1;
      if (i < 0 || i >= gList.length || o >= oList.length) continue;
      if (cost[i][o] >= BIG) continue;
      const c = pair.get(i * n + o);
      if (c) matches.push(c.c);
    }
  }
  matches.sort((a, b) => a.rel - b.rel || a.diff - b.diff);
  const matchedGold = new Set(matches.map((m) => m.g));

  // ---- metrics ----
  const byProperty = new Map();
  const byDoi = new Map();
  const bump = (map, key, kind) => {
    if (!map.has(key)) map.set(key, { key, gold: 0, valid: 0, matched: 0, excluded: 0, ours: 0 });
    const e = map.get(key);
    if (kind === 'gold') e.gold++;
    else if (kind === 'valid') e.valid++;
    else if (kind === 'matched') e.matched++;
    else if (kind === 'excluded') e.excluded++;
    else if (kind === 'ours') e.ours++;
  };
  for (const g of goldRows) {
    bump(byProperty, propertyFamily(g.property), 'gold');
    bump(byDoi, normalizeDoi(g.doi), 'gold');
  }
  for (const g of goldValid) {
    bump(byProperty, propertyFamily(g.property), 'valid');
    bump(byDoi, normalizeDoi(g.doi), 'valid');
  }
  for (const g of excluded) {
    bump(byProperty, propertyFamily(g.g.property), 'excluded');
    bump(byDoi, normalizeDoi(g.g.doi), 'excluded');
  }
  for (const o of oursObs) {
    bump(byProperty, propertyFamily(o.property), 'ours');
    bump(byDoi, normalizeDoi(o.doi), 'ours');
  }
  for (const m of matches) {
    bump(byProperty, propertyFamily(m.g.property), 'matched');
    bump(byDoi, normalizeDoi(m.g.doi), 'matched');
  }

  const rowsByProperty = [...byProperty.values()]
    .map((e) => ({ family: e.key, gold: e.gold, valid: e.valid, matched: e.matched, hitRateValid: e.valid ? +(e.matched / e.valid).toFixed(4) : null, excluded: e.excluded, ours: e.ours }))
    .sort((a, b) => b.gold - a.gold || a.family.localeCompare(b.family));
  const rowsByDoi = [...byDoi.values()]
    .map((e) => ({ doi: e.key, gold: e.gold, valid: e.valid, matched: e.matched, hitRateValid: e.valid ? +(e.matched / e.valid).toFixed(4) : null, excluded: e.excluded, ours: e.ours }))
    .sort((a, b) => b.gold - a.gold || a.doi.localeCompare(b.doi));

  // sample-level (indirect): a gold sample counts as hit if any of its valid observations matched.
  const goldSamples = goldData.samples.filter((s) => useAll || batchDois.has(s.doi));
  const hitGoldSampleIds = new Set();
  for (const m of matches) if (m.g.sample_id) hitGoldSampleIds.add(m.g.sample_id);
  const sampleHit = goldSamples.filter((s) => hitGoldSampleIds.has(s.sample_id)).length;

  const goldTotal = goldRows.length;
  const goldValidCount = goldValid.length;
  const matchedCount = matches.length;
  const oursEvidenceTotal = oursObs.length;
  const oursEvidenceVerified = oursObs.filter((o) => String(o.evidence_verified).toLowerCase() === 'true' || o.evidence_verified === true).length;
  const oursEstimated = oursObs.filter((o) => String(o.is_estimated).toLowerCase() === 'true' || o.is_estimated === true).length;
  const summary = {
    goldTotal,
    goldValid: goldValidCount,
    excludedNonPhysical: excluded.length,
    matched: matchedCount,
    hitRateValid: goldValidCount ? +(matchedCount / goldValidCount).toFixed(4) : 0,
    hitRateAll: goldTotal ? +(matchedCount / goldTotal).toFixed(4) : 0,
    oursObservations: oursObs.length,
    oursSamples: oursSamples.length,
    oursEvidenceVerified,
    oursEvidenceVerifiedRate: oursEvidenceTotal ? +(oursEvidenceVerified / oursEvidenceTotal).toFixed(4) : 0,
    oursModelPredictions: oursEstimated,
    extraObservations: oursObs.length - matchedCount,
    goldSamples: goldSamples.length,
    goldSamplesHit: sampleHit,
    goldSampleHitRate: goldSamples.length ? +(sampleHit / goldSamples.length).toFixed(4) : 0,
    docs: (result.docs || []).length,
  };

  const matchRows = matches.map((m) => ({
    gold_observation_id: m.g.observation_id || '',
    gold_sample_id: m.g.sample_id || '',
    gold_sample_label: m.g.sample_label || '',
    gold_doi: normalizeDoi(m.g.doi),
    gold_property: m.g.property || '',
    gold_value: num(m.g.value_standard),
    gold_unit: m.g.unit_standard || '',
    gold_evidence: truncate(m.g.evidence, 200),
    ours_observation_id: m.o.observation_id || '',
    ours_sample_id: m.o.sample_id || '',
    ours_sample_label: m.o.sample_label || '',
    ours_property: m.o.property || '',
    ours_value: num(m.o.value_standard),
    ours_unit: m.o.unit_standard || '',
    abs_diff: +m.diff.toFixed(6),
    rel_diff: +m.rel.toFixed(6),
    tolerance: +m.tol.toFixed(6),
    ours_evidence_verified: String(m.o.evidence_verified),
    ours_is_estimated: String(m.o.is_estimated),
    ours_page: String(m.o.page ?? ''),
    ours_sample_label_source: m.o.sample_label ? 'model' : 'none',
    ours_evidence_quote: truncate(m.o.evidence_quote, 200),
  }));

  const misses = goldValid.filter((g) => !matchedGold.has(g)).map((g) => {
    const best = candidates.filter((c) => c.g === g).sort((a, b) => a.rel - b.rel)[0];
    let reason = 'no same-DOI extracted observation';
    if (best) {
      reason = 'closest candidate already matched to another gold row (one-to-one)';
    } else {
      const oList = obsByDoi.get(normalizeDoi(g.doi)) || [];
      if (oList.length && oList.some((o) => propertyFamily(o.property) === propertyFamily(g.property))) {
        reason = 'same-family observation exists but value/unit/condition mismatch';
      }
    }
    return {
      gold_observation_id: g.observation_id || '',
      gold_sample_id: g.sample_id || '',
      gold_sample_label: g.sample_label || '',
      doi: normalizeDoi(g.doi),
      property: g.property || '',
      value_standard: num(g.value_standard),
      unit_standard: g.unit_standard || '',
      peel_angle: g.peel_angle || '',
      substrate: g.substrate || '',
      sample_role: g.sample_role || '',
      data_level: g.data_level || '',
      reason,
    };
  });

  const report = {
    generatedAt: fmtDate(),
    batchId: result.batchId || path.basename(dir),
    batchDir: dir,
    groundTruthDir: goldData.dir,
    relTol,
    absTol,
    summary,
    byProperty: rowsByProperty,
    byDoi: rowsByDoi,
    notes,
    errors,
    matches: matchRows,
    misses,
    excludedGold: excluded.map((e) => ({ gold_observation_id: e.g.observation_id || '', gold_sample_label: e.g.sample_label || '', property: e.g.property || '', value_standard: e.g.value_standard || '', unit: e.g.unit_standard || '', reason: e.reason })),
    files: {},
  };

  report.summary.byProperty = rowsByProperty;
  report.summary.byDoi = rowsByDoi;
  report.summary.misses = misses;
  report.summary.notes = notes;

  if (opts.write !== false) {
    writeJsonAtomic(path.join(dir, BACKTEST_FILES.json), report);
    if (matchRows.length) fs.writeFileSync(path.join(dir, BACKTEST_FILES.matches), toCsv(matchRows, Object.keys(matchRows[0])), 'utf8');
    else fs.writeFileSync(path.join(dir, BACKTEST_FILES.matches), 'gold_observation_id,ours_observation_id\n', 'utf8');
    fs.writeFileSync(path.join(dir, BACKTEST_FILES.md), buildBacktestMarkdown(report), 'utf8');
    report.files = {
      json: path.join(dir, BACKTEST_FILES.json),
      markdown: path.join(dir, BACKTEST_FILES.md),
      matches: path.join(dir, BACKTEST_FILES.matches),
    };
    writeJsonAtomic(path.join(dir, BACKTEST_FILES.json), report);
  }
  return report;
}

export function buildBacktestMarkdown(r) {
  const s = r.summary;
  const L = [];
  L.push(`# 回测报告：${r.batchId}`);
  L.push('');
  L.push(`- 生成时间：${r.generatedAt}`);
  L.push(`- 批次目录：${r.batchDir}`);
  L.push(`- 金标准目录：${r.groundTruthDir}`);
  L.push(`- 数值容差：相对 ±${(r.relTol * 100).toFixed(1)}%，或绝对 ±${r.absTol}`);
  L.push('');
  L.push('## 总览');
  L.push('');
  L.push('| 指标 | 值 |');
  L.push('| --- | --- |');
  L.push(`| 金标准观测（本批次 DOI） | ${s.goldTotal} |`);
  L.push(`| 有效金标准（剔除非物理负值 ${s.excludedNonPhysical} 条） | ${s.goldValid} |`);
  L.push(`| 命中观测 | ${s.matched} |`);
  L.push(`| 命中率（有效口径） | ${s.matched} / ${s.goldValid} = **${pct(s.matched, s.goldValid)}** |`);
  L.push(`| 命中率（全部口径） | ${s.matched} / ${s.goldTotal} = ${pct(s.matched, s.goldTotal)} |`);
  L.push(`| 抽取观测 / 样品 | ${s.oursObservations} / ${s.oursSamples} |`);
  L.push(`| 证据原文核验通过率 | ${s.oursEvidenceVerified} / ${s.oursObservations} = ${pct(s.oursEvidenceVerified, s.oursObservations)} |`);
  L.push(`| 模型预测/估计值标记条数 | ${s.oursModelPredictions} |`);
  L.push(`| 未命中金标准的额外观测 | ${s.extraObservations} |`);
  L.push(`| 样品级命中（命中任一有效观测的样品） | ${s.goldSamplesHit} / ${s.goldSamples} = ${pct(s.goldSamplesHit, s.goldSamples)} |`);
  L.push('');
  L.push('## 按指标族');
  L.push('');
  L.push('| 指标族 | 金标准 | 有效 | 命中 | 命中率 | 剔除负值 | 我方抽取 |');
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of s.byProperty) L.push(`| ${row.family} | ${row.gold} | ${row.valid} | ${row.matched} | ${pct(row.matched, row.valid)} | ${row.excluded} | ${row.ours} |`);
  L.push('');
  L.push('## 按文献 DOI');
  L.push('');
  L.push('| DOI | 金标准 | 有效 | 命中 | 命中率 | 我方抽取 |');
  L.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const row of s.byDoi) L.push(`| ${row.doi} | ${row.gold} | ${row.valid} | ${row.matched} | ${pct(row.matched, row.valid)} | ${row.ours} |`);
  if (s.notes.length) {
    L.push('');
    L.push('## 备注');
    for (const n of s.notes) L.push(`- ${n}`);
  }
  L.push('');
  L.push(`## 未命中金标准（${s.misses.length} 条）`);
  if (!s.misses.length) L.push('（无）');
  else {
    L.push('');
    L.push('| 金标准样品 | 指标 | 值 | 单位 | 角度 | 基材 | 原因 |');
    L.push('| --- | --- | ---: | --- | --- | --- | --- |');
    for (const m of s.misses) L.push(`| ${m.gold_sample_label} | ${m.property} | ${m.value_standard} | ${m.unit_standard} | ${m.peel_angle || ''} | ${m.substrate || ''} | ${m.reason} |`);
  }
  L.push('');
  L.push('> 说明：命中=同 DOI、同指标族、单位一致、剥离角度/基材/初粘测试类型兼容且数值在容差内；一对一贪心匹配。未命中的额外抽取不扣分。');
  return L.join('\n');
}

// CLI: node src/backtest.js <batchDir|latest> [groundTruthDir] [--all] [--rel 0.02]
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const pos = argv.filter((a) => !a.startsWith('--'));
  const relIdx = argv.findIndex((a) => a === '--rel');
  const allIdx = argv.findIndex((a) => a === '--all');
  const batch = pos[0] || 'latest';
  const gt = pos[1] || process.env.PSA_GROUND_TRUTH_DIR || '';
  if (!gt) {
    console.error('用法: node src/backtest.js <batchDir|latest> <groundTruthDir> [--all] [--rel 0.02]');
    process.exit(2);
  }
  const outDir = process.env.PSA_OUTPUT_DIR || path.join(os.homedir(), 'psa_extract_out');
  const batchDir = resolveBatchDir(outDir, batch);
  const rep = runBacktest({
    batchDir, groundTruthDir: gt, all: flags.has('--all'),
    relTol: relIdx >= 0 ? Number(argv[relIdx + 1]) : 0.02,
    write: true,
  });
  console.log(buildBacktestMarkdown(rep));
  console.log('\nFiles:', rep.files.json, '|', rep.files.markdown, '|', rep.files.matches);
}
