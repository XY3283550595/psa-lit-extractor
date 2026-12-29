import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ALL_METRICS, METRIC_GROUPS, normalizeEnabledMetrics, validateEnabledMetrics, metricsPayload } from '../src/metrics.js';
import { ALL_FORMULATION_ASPECTS, normalizeEnabledFormulationAspects } from '../src/formulation_scope.js';
import { createMetricsHandler, isTrustedRequest, registerMetricsRoute, METRICS_ROUTE_PATH } from '../src/settings.js';
import { obsSystemFor, obsUserForEnabled, OBS_SYSTEM } from '../src/prompts.js';
import { figureSystemFor } from '../src/figures.js';
import { PLUGIN_VERSION, BUILD_MARK } from '../src/util.js';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));
const HOST = '127.0.0.1:57858';

function fakeRes() {
  return {
    status: 0, headers: null, body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(data) { if (data !== undefined) this.body += String(data); },
  };
}

async function call(handler, { method = 'GET', headers = { host: HOST }, body, rawBody } = {}) {
  const req = Readable.from(body === undefined && rawBody === undefined ? [] : [Buffer.from(rawBody !== undefined ? rawBody : JSON.stringify(body))]);
  req.method = method;
  req.headers = headers;
  const res = fakeRes();
  await handler(req, res);
  let json = null;
  try { json = res.body ? JSON.parse(res.body) : null; } catch { /* leave null for malformed */ }
  return { status: res.status, headers: res.headers, json, text: res.body };
}

function fixture({ editorError = null, noEditor = false, initial = ALL_METRICS, initialAspects = ALL_FORMULATION_ASPECTS, initialReview = true } = {}) {
  const state = { enabledMetrics: [...initial], enabledFormulationAspects: [...initialAspects], reviewEnabled: initialReview };
  const entry = { options: { id: 'include:psa-lit-extractor' }, marker: true };
  const edits = [];
  const ctx = {
    fiber: { entry },
    get(name) {
      if (name !== 'configEditor' || noEditor) return undefined;
      return {
        async edit(row, change) {
          edits.push({ row, before: structuredClone(state.enabledMetrics) });
          if (editorError) throw editorError;
          const next = change({
              enabledMetrics: state.enabledMetrics.slice(),
              enabledFormulationAspects: state.enabledFormulationAspects.slice(),
              reviewEnabled: state.reviewEnabled,
              apiKey: 'keep-me',
            });
          state.enabledMetrics = next.enabledMetrics.slice();
          state.enabledFormulationAspects = next.enabledFormulationAspects.slice();
          state.reviewEnabled = next.reviewEnabled;
          state.lastConfig = next;
        },
      };
    },
  };
  const getCfg = () => ({
    enabledMetrics: normalizeEnabledMetrics(state.enabledMetrics),
    enabledFormulationAspects: normalizeEnabledFormulationAspects(state.enabledFormulationAspects),
    reviewEnabled: state.reviewEnabled,
  });
  return { state, entry, edits, getCfg, handler: createMetricsHandler({ ctx, getCfg }) };
}

test('metrics catalog exposes the 9 selectable core metrics in three groups and validates saving', () => {
  assert.equal(ALL_METRICS.length, 9);
  assert.deepEqual(METRIC_GROUPS.map((g) => g.label), ['初粘力', '粘接力', '内聚力']);
  assert.deepEqual(METRIC_GROUPS.flatMap((g) => g.items.map((i) => i.name)).sort(), [...ALL_METRICS].sort());
  assert.deepEqual(METRIC_GROUPS.map((g) => g.items.length), [5, 2, 2]);
  assert.deepEqual(METRIC_GROUPS.find((g) => g.key === 'tack').items.map((i) => i.name), [
    'loop_tack', 'probe_tack', 'probe_tack_N', 'rolling_ball_tack', 'rolling_ball_number',
  ]);
  const canonical = (...names) => ALL_METRICS.filter((n) => names.includes(n));
  const payload = metricsPayload(['peel_180', 'loop_tack', 'peel_180']);
  assert.deepEqual(payload.enabled, canonical('loop_tack', 'peel_180'));
  assert.deepEqual(payload.all, ALL_METRICS);
  assert.throws(() => validateEnabledMetrics([]), /至少保留一个/);
  assert.throws(() => validateEnabledMetrics(['not_a_metric']), /未知指标/);
  assert.throws(() => validateEnabledMetrics('nope'), /未知指标/);
  assert.throws(() => validateEnabledMetrics({}), /字符串数组/);
  assert.deepEqual(validateEnabledMetrics(['holding_time', 'probe_tack']), canonical('probe_tack', 'holding_time'));
  // Runtime fallback must never turn an accidental empty/malformed value into a zero-metric run.
  assert.deepEqual(normalizeEnabledMetrics([]), ALL_METRICS);
  assert.deepEqual(normalizeEnabledMetrics(['bogus']), ALL_METRICS);
  assert.deepEqual(normalizeEnabledMetrics(undefined), ALL_METRICS);
});

test('metric scope restricts both text and figure prompts and keeps the all-enabled prompt unchanged', () => {
  const FIGURE_SYSTEM = figureSystemFor(null);
  assert.equal(obsSystemFor(null), OBS_SYSTEM);
  assert.equal(obsSystemFor(ALL_METRICS), OBS_SYSTEM);
  assert.equal(figureSystemFor(ALL_METRICS), FIGURE_SYSTEM);
  const scoped = obsSystemFor(['peel_180']);
  assert.match(scoped, /仅启用以下 1 项：peel_180/);
  assert.match(scoped, /停用的指标即使原文报告.*一律不得输出/);
  assert.ok(scoped.includes('peel_180 (N/mm)'));
  assert.ok(!scoped.includes('loop_tack (N/25mm)'));
  assert.ok(!scoped.includes('holding_time (min)'));
  const user = obsUserForEnabled({ title: 'T' }, { text: 'x' }, 0, 1, ['S1'], '', ['holding_time']);
  assert.match(user, /本次只启用以下性能指标：holding_time/);
  assert.match(user, /请只抽取这些指标/);
  const fig = figureSystemFor(['holding_time']);
  assert.match(fig, /^【本次启用的指标范围（最高优先级）】仅允许输出：holding_time/);
  assert.ok(fig.includes(FIGURE_SYSTEM));
});

test('settings GET returns catalog and current scope without exposing unrelated config', async () => {
  const { handler } = fixture({ initial: ['peel_90', 'holding_displacement'] });
  const r = await call(handler);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.json.pluginVersion, PLUGIN_VERSION);
  assert.deepEqual(r.json.all, ALL_METRICS);
  assert.deepEqual(r.json.enabled, ['peel_90', 'holding_displacement']);
  assert.deepEqual(r.json.formulationAspects.enabled, ALL_FORMULATION_ASPECTS);
  assert.deepEqual(r.json.formulationAspects.all, ALL_FORMULATION_ASPECTS);
  assert.equal(r.json.catalog.length, 3);
  assert.equal(r.json.apiKey, undefined);
  assert.equal(r.json.review.enabled, true);
  assert.equal(r.json.review.default, true);
  assert.equal(r.json.review.label, '抽取后自动复核');
});

test('settings POST validates, canonicalizes, persists through configEditor and preserves other config', async () => {
  const f = fixture();
  const expected = ALL_METRICS.filter((n) => ['peel_180', 'loop_tack'].includes(n));
  const r = await call(f.handler, {
    method: 'POST', headers: { host: HOST, origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: { enabledMetrics: ['peel_180', 'loop_tack', 'peel_180'] },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.enabled, expected);
  assert.deepEqual(r.json.formulationAspects.enabled, ALL_FORMULATION_ASPECTS);
  assert.equal(f.edits.length, 1);
  assert.equal(f.edits[0].row, f.entry);
  assert.deepEqual(f.state.enabledMetrics, expected);
  assert.equal(f.state.lastConfig.apiKey, 'keep-me');
  const after = await call(f.handler);
  assert.deepEqual(after.json.enabled, expected);
});

test('settings POST rejects invalid input before touching configEditor', async () => {
  const f = fixture();
  for (const [body, pattern] of [
    [{}, /缺少 enabledMetrics/],
    [{ enabledMetrics: [] }, /至少保留一个/],
    [{ enabledMetrics: ['unknown'] }, /未知指标/],
    [{ enabledMetrics: 'all' }, /未知指标/],
    [{ enabledMetrics: [{}] }, /至少保留一个|未知指标/],
  ]) {
    const r = await call(f.handler, { method: 'POST', body });
    assert.equal(r.status, 400);
    assert.match(r.json.error, pattern);
  }
  assert.equal(f.edits.length, 0);
  assert.equal((await call(f.handler, { method: 'POST', rawBody: '{bad' })).status, 400);
  assert.equal((await call(f.handler, { method: 'POST', body: [] })).status, 400);
  assert.equal((await call(f.handler, { method: 'POST', rawBody: '   ' })).status, 400);
});

test('settings route fences cross-origin/non-loopback requests and reports method/body/editor failures', async () => {
  assert.equal(isTrustedRequest({ headers: { host: HOST } }), true);
  assert.equal(isTrustedRequest({ headers: { host: 'localhost:57858', origin: 'http://localhost:57858' } }), true);
  assert.equal(isTrustedRequest({ headers: { host: '127.0.0.1:1', origin: 'http://evil.example' } }), false);
  assert.equal(isTrustedRequest({ headers: { host: '192.168.1.5:57858' } }), false);
  assert.equal(isTrustedRequest({ headers: { host: HOST, 'sec-fetch-site': 'cross-site' } }), false);
  assert.equal(isTrustedRequest({ headers: {} }), false);

  const f = fixture();
  assert.equal((await call(f.handler, { headers: { host: HOST, origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(f.handler, { headers: { host: '10.0.0.2:57858' } })).status, 403);
  const notAllowed = await call(f.handler, { method: 'PUT' });
  assert.equal(notAllowed.status, 405);
  assert.equal(notAllowed.headers.allow, 'GET, POST');
  const small = createMetricsHandler({ ctx: { fiber: { entry: {} }, get: () => ({ edit: async () => {} }) }, getCfg: () => ({ enabledMetrics: ALL_METRICS }), maxBytes: 32 });
  const tooBig = await call(small, { method: 'POST', body: { enabledMetrics: ALL_METRICS, padding: 'x'.repeat(100) } });
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.json.error, /过大/);

  const missing = fixture({ noEditor: true });
  const noEditor = await call(missing.handler, { method: 'POST', body: { enabledMetrics: ['peel_180'] } });
  assert.equal(noEditor.status, 503);
  assert.match(noEditor.json.error, /configEditor/);
  assert.equal(missing.edits.length, 0);

  const failing = fixture({ editorError: new Error('higher layer overrides enabledMetrics') });
  const fail = await call(failing.handler, { method: 'POST', body: { enabledMetrics: ['peel_180'] } });
  assert.equal(fail.status, 409);
  assert.match(fail.json.error, /higher layer overrides/);
  assert.deepEqual(failing.state.enabledMetrics, ALL_METRICS, 'failed save must not look applied');
});

test('client bundle registers a React card on plugins.bundle.config for this package', () => {
  assert.equal(pkg.exports['./client'], './client.js');
  assert.ok(pkg.files.includes('client.js'));
  assert.deepEqual(pkg.dsh.client, { inject: [], platform: 'web', immediately: true });
  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.equal(BUILD_MARK, 'evidence-review-v1');
  let captured = null;
  const window = { __ModuleLoader__: { load(def) { captured = def; } } };
  vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'client.js'), 'utf8'), { window, console });
  assert.equal(captured.id, '@local/psa-lit-extractor');
  assert.equal(typeof captured.factory, 'function');
  const fakeReact = { createElement() { return null; }, useState() {}, useEffect() {} };
  const exp = captured.factory((name) => { assert.equal(name, 'react'); return fakeReact; });
  assert.equal(typeof exp.apply, 'function');
  assert.equal(Array.isArray(exp.inject) && exp.inject.length, 0);
  assert.equal(typeof exp.__card.makeCard(fakeReact), 'function');
  assert.equal(typeof exp.__card.makeQuickEntry(fakeReact), 'function');
  assert.equal(exp.__card.sameSet(['a', 'b'], ['b', 'a']), true);
  assert.equal(exp.__card.sameSet(['a'], ['a', 'b']), false);

  const registered = [];
  const scope = {
    slots: {
      inject(name, generator) {
        assert.ok(['plugins.bundle.config', 'sidebar.footer.action'].includes(name), 'unexpected slot ' + name);
        const it = generator();
        it.next();
      },
      register(spec, card) { registered.push({ spec, card }); return () => {}; },
    },
  };
  exp.apply({ inject(services, cb) { assert.equal(services.length, 1); assert.equal(services[0], 'slots'); cb(scope); } });
  assert.equal(registered.length, 2, 'the card stays on the plugin page and a quick entry joins the sidebar footer');
  const cardReg = registered.find((r) => r.spec.name === 'plugins.bundle.config');
  assert.equal(cardReg.spec.key, '@local/psa-lit-extractor');
  assert.equal(typeof cardReg.card, 'function');
  const quickReg = registered.find((r) => r.spec.name === 'sidebar.footer.action');
  assert.equal(quickReg.spec.id, 'psa-lit-extractor-metrics');
  assert.equal(quickReg.spec.label, '压敏胶指标');
  assert.equal(quickReg.spec.order, 20);
  assert.equal(typeof quickReg.card, 'function');
  assert.equal(METRICS_ROUTE_PATH, '/psa-lit-extractor/metrics');
  const source = fs.readFileSync(path.join(pluginRoot, 'client.js'), 'utf8');
  assert.match(source, /background: disabled \? C\.layer3 : C\.accent/, 'enabled save button uses a dedicated accent, not a label color');
  assert.match(source, /color: disabled \? C\.tertiary : '#ffffff'/, 'enabled save button keeps white text on the accent');
  assert.match(source, /data-psa-metrics-entry/, 'quick entry has a stable DOM marker');
  assert.match(source, /'aria-haspopup': 'dialog'/);
  assert.match(source, /'aria-expanded': open/);
  assert.match(source, /'aria-controls': PANEL_ID/);
  assert.match(source, /role: 'dialog'/);
  assert.match(source, /function closeAndFocus\(\)/);
  assert.match(source, /closest\('\[data-slot="sidebar\.footer\.action"\]'\)/, 'footer actions are stacked so both the shipped entry and ours fit');
  assert.match(source, /minmax\(' \+ \(compact \? 190 : 230\)/, 'compact panel uses a denser two-column grid');
  assert.match(source, /var maxHeight = Math\.max\(120, Math\.min\(720, Math\.round\(vh \* 0\.82\), Math\.round\(rect\.top - 20\)\)\)/, 'popup height is capped to the space above the footer entry so its header is not clipped');
  assert.match(source, /maxHeight: anchor\.maxHeight/);
  assert.match(source, /background: 'var\(--dsw-alias-bg-layer-1, #ffffff\)'/, 'quick panel uses an opaque theme surface so content behind it cannot show through');
  assert.match(source, /body\.formulationAspects/);
  assert.match(source, /nextAspects\.enabled/);
  assert.match(source, /function toggleAspect\(name\)/);
  assert.match(source, /function toggleAspectGroup\(group\)/);
  assert.match(source, /function renderGroup\(group, selected, onToggle, onToggleGroup\)/);
  assert.match(source, /enabledFormulationAspects: sentAspects/);
  assert.match(source, /'配方 ' \+ aspectsDraft\.length/, 'quick entry and panel show the formulation aspect count alongside the metric count');
  assert.match(source, /body\.review\.enabled !== false/, 'the switch defaults to on for hosts that do not yet send a review field');
  assert.match(source, /reviewDraft !== reviewBase/, 'the review switch contributes to the unsaved indicator');
  assert.match(source, /reviewEnabled: sentReview/, 'saving the card persists the review switch together with extraction scope');
  assert.match(source, /'data-psa-review-toggle': 'true'/, 'card renders a dedicated review switch');
  assert.match(source, /'data-psa-review-state': reviewDraft \? 'on' : 'off'/, 'switch exposes its saved/draft on-off state');
  assert.match(source, /setReviewBase\(nextReview\.enabled\);/, 'a successful save resets the saved review baseline');
  assert.match(source, /setReviewDraft\(reviewBase\)/, 'restoring saved settings also restores the review switch');
});

test('review switch is exposed by GET, validated strictly, and saved independently or together with extraction scope', async () => {
  const f = fixture();
  let r = await call(f.handler, { method: 'POST', body: { reviewEnabled: false } });
  assert.equal(r.status, 200);
  assert.equal(r.json.review.enabled, false);
  assert.deepEqual(f.state.enabledMetrics, ALL_METRICS);
  assert.deepEqual(f.state.enabledFormulationAspects, ALL_FORMULATION_ASPECTS);
  assert.equal(f.edits.length, 1);
  assert.equal(f.state.reviewEnabled, false);
  assert.equal(f.state.lastConfig.enabledMetrics.length, ALL_METRICS.length);
  assert.equal(f.state.lastConfig.enabledFormulationAspects.length, ALL_FORMULATION_ASPECTS.length);
  // The next extraction reads the persisted value through getCfg.
  r = await call(f.handler);
  assert.equal(r.json.review.enabled, false);
  assert.equal(r.json.all.length, 9);
  assert.equal(r.json.formulationAspects.all.length, 3);
  // Turning it back on must not reset enabled metrics or formulation aspects.
  r = await call(f.handler, { method: 'POST', body: { enabledMetrics: ['peel_180'], reviewEnabled: true } });
  assert.equal(r.status, 200);
  assert.equal(r.json.review.enabled, true);
  assert.deepEqual(r.json.enabled, ['peel_180']);
  assert.deepEqual(f.state.enabledFormulationAspects, ALL_FORMULATION_ASPECTS);
  assert.equal(f.state.lastConfig.apiKey, 'keep-me');

  // All invalid shapes/types are rejected before configEditor is touched.
  const g = fixture({ initialReview: false });
  for (const body of [{ reviewEnabled: 'false' }, { reviewEnabled: 0 }, { reviewEnabled: null }, { reviewEnabled: [] }, { reviewEnabled: 'true' }, { reviewEnabled: 'on' }]) {
    const bad = await call(g.handler, { method: 'POST', body });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /reviewEnabled.*布尔值/);
  }
  assert.equal(g.edits.length, 0);
  assert.equal(g.state.reviewEnabled, false, 'invalid saves must not look applied');
  const noFields = await call(g.handler, { method: 'POST', body: { unrelated: true } });
  assert.equal(noFields.status, 400);
});

test('web host registers the exact metrics route and cleans it up with the plugin scope', async () => {
  let registered = null;
  let disposeCalls = 0;
  let effectDisposer = null;
  let injected = null;
  const state = { enabledMetrics: [...ALL_METRICS] };
  const getCfg = () => ({ enabledMetrics: state.enabledMetrics });
  const scope = {
    effect(callback, label) {
      assert.match(label, /psa-lit-extractor/);
      effectDisposer = callback();
    },
    webServer: {
      register(route) {
        assert.equal(registered, null, 'route is registered once, inside the effect');
        registered = route;
        return () => { disposeCalls += 1; };
      },
    },
  };
  registerMetricsRoute({
    inject(services, callback) {
      assert.deepEqual(services, ['webServer']);
      injected = callback;
    },
  }, getCfg);
  assert.equal(typeof injected, 'function');
  assert.equal(registered, null, 'route is not registered before the web server service is ready');
  injected(scope);
  assert.equal(typeof effectDisposer, 'function');
  assert.equal(registered.name, 'psa-lit-extractor-metrics');
  assert.equal(registered.kind, 'exact');
  assert.equal(registered.path, '/psa-lit-extractor/metrics');
  assert.equal('auth' in registered, false, 'inherit the host web server default (login required)');
  assert.equal(typeof registered.handler, 'function');

  const got = await call(registered.handler, {});
  assert.equal(got.status, 200);
  assert.equal(got.json.enabled.length, ALL_METRICS.length);
  assert.equal(got.json.pluginVersion, pkg.version);
  assert.equal(disposeCalls, 0);
  effectDisposer();
  assert.equal(disposeCalls, 1);

  const withoutEffect = { webServer: { register() { return () => {}; } } };
  assert.doesNotThrow(() => injected(withoutEffect), 'plain hosts without scope.effect still register the route');
});
