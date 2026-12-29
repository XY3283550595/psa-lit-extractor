// Web-host route behind the "压敏胶抓取指标" quick entry and plugin card.
// GET returns both scope catalogs + current selections; POST validates and persists a new
// performance and/or formulation scope through DSH's configEditor so the profile patch stays
// owned by the harness.
import { metricsPayload, validateEnabledMetrics, normalizeEnabledMetrics } from './metrics.js';
import {
  formulationAspectsPayload, validateEnabledFormulationAspects, normalizeEnabledFormulationAspects,
} from './formulation_scope.js';
import { PLUGIN_VERSION } from './util.js';

export const METRICS_ROUTE_PATH = '/psa-lit-extractor/metrics';
const MAX_BODY_BYTES = 64 * 1024;
export const REVIEW_DEFAULT = true;

export function normalizeReviewEnabled(value) {
  // Only an explicit boolean false disables review; omitted settings keep the default-on behavior.
  return value === false ? false : REVIEW_DEFAULT;
}

export function validateReviewEnabled(value) {
  if (value !== true && value !== false) throw new Error('reviewEnabled 必须是布尔值 true 或 false');
  return value;
}

export function reviewPayload(value) {
  return {
    enabled: normalizeReviewEnabled(value),
    default: REVIEW_DEFAULT,
    label: '抽取后自动复核',
    description: '开启：新抽取完成后自动写入本地证据库，复核原文锚点并显示统计。关闭：只跳过自动复核，不改变抽取内容或导出；仍可手动使用 psa_evidence。仅对下一次新抽取生效。',
  };
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(h);
}

// Same-origin fence for a loopback-only settings route: reject cross-site browser
// requests and mismatched Origin headers before reading or changing anything.
export function isTrustedRequest(req) {
  const host = req?.headers?.host;
  if (typeof host !== 'string' || host === '') return false;
  let hostUrl;
  try { hostUrl = new URL(`http://${host}`); } catch { return false; }
  if (!isLoopbackHost(hostUrl.hostname)) return false;
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers?.origin;
  if (origin === undefined) return true;
  try { return new URL(origin).host === hostUrl.host; } catch { return false; }
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error('请求内容过大');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    const err = new Error('请求体不能为空');
    err.statusCode = 400;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error('请求体不是有效的 JSON');
    err.statusCode = 400;
    throw err;
  }
}

function settingsPayload(getCfg, pluginVersion = PLUGIN_VERSION) {
  const cfg = getCfg();
  return {
    ...metricsPayload(cfg.enabledMetrics),
    formulationAspects: formulationAspectsPayload(cfg.enabledFormulationAspects),
    review: reviewPayload(cfg.reviewEnabled),
    pluginVersion,
  };
}

/**
 * Build the HTTP handler. `ctx` is the plugin's own Cordis context (it carries `fiber.entry`
 * and can resolve `configEditor`), while `getCfg` returns the live normalized config.
 */
export function createMetricsHandler({ ctx, getCfg, pluginVersion = PLUGIN_VERSION, maxBytes = MAX_BODY_BYTES }) {
  return async function metricsHandler(req, res) {
    if (!isTrustedRequest(req)) {
      sendJson(res, 403, { error: '仅允许本机同源请求修改抓取范围' });
      return;
    }
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET') {
      try {
        sendJson(res, 200, settingsPayload(getCfg, pluginVersion));
      } catch (err) {
        sendJson(res, 500, { error: `读取抓取设置失败：${String(err?.message || err)}` });
      }
      return;
    }
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' }, { allow: 'GET, POST' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req, maxBytes);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { error: String(err?.message || err) });
      return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
      return;
    }
    const hasMetrics = Object.prototype.hasOwnProperty.call(body, 'enabledMetrics');
    const hasAspects = Object.prototype.hasOwnProperty.call(body, 'enabledFormulationAspects');
    const hasReview = Object.prototype.hasOwnProperty.call(body, 'reviewEnabled');
    if (!hasMetrics && !hasAspects && !hasReview) {
      sendJson(res, 400, { error: '缺少 enabledMetrics 或 enabledFormulationAspects 字段' });
      return;
    }
    let nextMetrics = null;
    let nextAspects = null;
    let nextReview = null;
    try {
      if (hasMetrics) nextMetrics = validateEnabledMetrics(body.enabledMetrics);
      if (hasAspects) nextAspects = validateEnabledFormulationAspects(body.enabledFormulationAspects);
      if (hasReview) nextReview = validateReviewEnabled(body.reviewEnabled);
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
      return;
    }
    const entry = ctx?.fiber?.entry;
    let editor = null;
    try { editor = typeof ctx?.get === 'function' ? ctx.get('configEditor') : ctx?.configEditor; } catch { editor = null; }
    if (!entry || !editor || typeof editor.edit !== 'function') {
      sendJson(res, 503, { error: '当前 DSH 配置环境不支持保存插件设置（缺少 configEditor 或插件条目）' });
      return;
    }
    try {
      await editor.edit(entry, (current) => {
        const patch = { ...(current || {}) };
        if (hasMetrics) patch.enabledMetrics = nextMetrics;
        if (hasAspects) patch.enabledFormulationAspects = nextAspects;
        if (hasReview) patch.reviewEnabled = nextReview;
        return patch;
      });
    } catch (err) {
      sendJson(res, 409, { error: String(err?.message || err) });
      return;
    }
    let effectiveMetrics = hasMetrics ? nextMetrics : null;
    let effectiveAspects = hasAspects ? nextAspects : null;
    let effectiveReview = hasReview ? nextReview : null;
    try {
      const current = getCfg();
      effectiveMetrics = normalizeEnabledMetrics(current.enabledMetrics);
      effectiveAspects = normalizeEnabledFormulationAspects(current.enabledFormulationAspects);
      effectiveReview = normalizeReviewEnabled(current.reviewEnabled);
    } catch { /* keep acknowledged values */ }
    if (effectiveMetrics === null) effectiveMetrics = normalizeEnabledMetrics(undefined);
    if (effectiveAspects === null) effectiveAspects = normalizeEnabledFormulationAspects(undefined);
    if (effectiveReview === null) effectiveReview = hasReview ? nextReview : REVIEW_DEFAULT;
    sendJson(res, 200, {
      ...metricsPayload(effectiveMetrics),
      formulationAspects: formulationAspectsPayload(effectiveAspects),
      review: reviewPayload(effectiveReview),
      pluginVersion,
    });
  };
}

/** Register the optional web route. Headless hosts simply never run the closure. */
export function registerMetricsRoute(ctx, getCfg) {
  if (!ctx || typeof ctx.inject !== 'function') return;
  ctx.inject(['webServer'], (scope) => {
    try {
      const route = {
        name: 'psa-lit-extractor-metrics',
        kind: 'exact',
        path: METRICS_ROUTE_PATH,
        handler: createMetricsHandler({ ctx, getCfg }),
      };
      if (typeof scope.effect === 'function') {
        scope.effect(() => scope.webServer.register(route), 'psa-lit-extractor: metrics route');
      } else {
        scope.webServer.register(route);
      }
    } catch (err) {
      console.error(`[psa-lit-extractor] metrics route skipped: ${err?.message || err}`);
    }
  });
}
