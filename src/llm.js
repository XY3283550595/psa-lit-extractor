// Model calls: direct DeepSeek API (preferred when a key exists) or the harness llm service as fallback.
import { sleep, makeLogger, salvageJsonText } from './util.js';

export class ModelCallError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.name = 'ModelCallError';
    this.status = status;
    this.retryable = retryable;
  }
}

function backendFor(cfg) {
  if (cfg.llmBackend === 'api') return 'api';
  if (cfg.llmBackend === 'harness') return 'harness';
  const key = cfg.apiKey || process.env.DEEPSEEK_API_KEY || '';
  return key ? 'api' : 'harness';
}

async function directChat(cfg, { system, user, json, maxTokens, images }) {
  const apiKey = cfg.apiKey || process.env.DEEPSEEK_API_KEY || '';
  if (!apiKey) throw new ModelCallError('DeepSeek API Key 未配置');
  const url = `${String(cfg.apiBase || 'https://api.deepseek.com').replace(/\/+$/, '')}/chat/completions`;
  const userContent = images && images.length
    ? [
        { type: 'text', text: user },
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mediaType || 'image/png'};base64,${Buffer.from(img.data).toString('base64')}` },
        })),
      ]
    : user;
  const body = {
    model: cfg.model || 'deepseek-chat',
    messages: [
      { role: 'system', content: system || 'You are a careful scientific data extraction assistant. Reply with JSON only.' },
      { role: 'user', content: userContent },
    ],
    temperature: Number.isFinite(Number(cfg.temperature)) ? Number(cfg.temperature) : 0.1,
    max_tokens: maxTokens || cfg.maxOutputTokens || 8000,
    stream: false,
  };
  if (json) body.response_format = { type: 'json_object' };
  const signal = AbortSignal.timeout(Math.max(10000, Number(cfg.timeoutMs) || 180000));
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new ModelCallError(`DeepSeek API request failed: ${err?.message || err}`, { retryable: true });
  }
  const raw = await res.text();
  if (!res.ok) {
    let message = raw.slice(0, 800);
    try { const j = JSON.parse(raw); message = j?.error?.message || message; } catch { /* ignore */ }
    // Some OpenAI-compatible gateways reject response_format; caller retries without it.
    if (res.status === 400 && json && /response_format|json_object/i.test(message)) {
      throw new ModelCallError(`unsupported response_format: ${message}`, { status: res.status, retryable: false });
    }
    throw new ModelCallError(`DeepSeek API ${res.status}: ${message}`, {
      status: res.status,
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  let data;
  try { data = JSON.parse(raw); } catch { throw new ModelCallError(`DeepSeek API returned non-JSON: ${raw.slice(0, 300)}`, { retryable: true }); }
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ModelCallError(`DeepSeek API returned empty content (finish_reason=${choice?.finish_reason || '?'})`, { retryable: false });
  }
  if (choice?.finish_reason === 'length') {
    const salvaged = salvageJsonText(content);
    if (salvaged) return { text: salvaged, usage: data?.usage ?? null, provider: 'deepseek-api', model: body.model, truncated: true };
  }
  return { text: content, usage: data?.usage ?? null, provider: 'deepseek-api', model: body.model };
}

function plainMessage(role, text, extraBlocks = []) {
  return { role, content: [{ type: 'text', text }, ...extraBlocks] };
}

async function harnessChat(ctx, cfg, { system, user, maxTokens, images }) {
  const llm = ctx?.get?.('llm') ?? ctx?.llm;
  if (!llm || typeof llm.stream !== 'function') throw new ModelCallError('当前 harness 未提供 llm 服务；请改用 DeepSeek API Key（在插件设置里填写）');
  const adm = ctx?.get?.('agentDefaultModel') ?? ctx?.agentDefaultModel;
  let selection = {};
  try { selection = adm?.currentSelection?.() ?? {}; } catch { selection = {}; }
  const provider = cfg.harnessProvider || selection.provider;
  const model = cfg.harnessModel || selection.model;
  if (!provider || !model) throw new ModelCallError('无法确定当前对话模型；请在插件设置里填写 DeepSeek API Key，或在 harnessProvider / harnessModel 指定模型');
  // Image inputs (figure reading): save each PNG as a host attachment and attach it as an image block.
  const imageBlocks = [];
  if (images && images.length) {
    const attachments = ctx?.get?.('attachments');
    if (!attachments || typeof attachments.saveImage !== 'function') {
      throw new ModelCallError('当前 harness 不支持图片附件（无法读图）；请在插件设置里配置支持视觉输入的模型/API');
    }
    const limits = attachments.imageLimits || {};
    const maxBytes = Math.min(Number(limits.maxImageBytes) || Infinity, Number(limits.maxMessageImageBytes) || Infinity);
    for (const img of images) {
      if (img.data?.length > maxBytes) {
        throw new ModelCallError(`图片 ${img.name || ''} 超过 host 限制（${img.data.length} > ${maxBytes} bytes）；请调小 figureScale`);
      }
      const ref = await attachments.saveImage({
        data: new Uint8Array(img.data),
        mediaType: img.mediaType || 'image/png',
        name: img.name || 'figure-page.png',
      });
      imageBlocks.push({ type: 'image', attachment: ref });
    }
  }
  const messages = [];
  if (system) messages.push(plainMessage('system', system));
  messages.push(plainMessage('user', user, imageBlocks));
  const runStream = async (extra) => {
    const options = {
      provider,
      model,
      messages,
      temperature: Number.isFinite(Number(cfg.temperature)) ? Number(cfg.temperature) : 0.1,
      maxTokens: maxTokens || cfg.maxOutputTokens || 8000,
      signal: AbortSignal.timeout(Math.max(10000, Number(cfg.timeoutMs) || 180000)),
      ...extra,
    };
    let text = '';
    let finish = null;
    for await (const chunk of llm.stream(options)) {
      if (!chunk) continue;
      if (chunk.type === 'text-delta') text += chunk.text ?? '';
      else if (chunk.type === 'finish') finish = chunk.reason ?? null;
    }
    return { text, finish };
  };
  let text = '';
  let finish = null;
  try {
    // Extraction is a copy-and-format task: turn model-side thinking off so the
    // whole output budget goes to the JSON (reasoning models otherwise truncate
    // long formulation tables as "max-tokens"). Fall back if unsupported.
    try {
      ({ text, finish } = await runStream({ reasoningEffort: 'off' }));
    } catch (err) {
      if (!/reasoning effort|UNSUPPORTED_REASONING_EFFORT/i.test(err?.message || '')) throw err;
      ({ text, finish } = await runStream({}));
    }
  } catch (err) {
    throw new ModelCallError(`harness model call failed (${provider}/${model}): ${err?.message || err}`, { retryable: true });
  }
  if (finish && finish.kind === 'max-tokens' && text.trim()) {
    const salvaged = salvageJsonText(text);
    if (salvaged) return { text: salvaged, usage: null, provider: `harness:${provider}`, model, truncated: true };
  }
  if (finish && typeof finish === 'object' && finish.kind && finish.kind !== 'stop' && finish.kind !== 'length') {
    const failure = finish.failure ?? finish.error;
    const detail = failure?.message || failure?.code || JSON.stringify(failure || finish).slice(0, 300);
    throw new ModelCallError(`harness model call ${finish.kind} (${provider}/${model}): ${detail}`, { retryable: finish.kind === 'error' });
  }
  if (!text.trim()) throw new ModelCallError(`harness model returned empty text (${provider}/${model})`, { retryable: true });
  return { text, usage: null, provider: `harness:${provider}`, model };
}

export function createLlm(ctx, cfg, log = makeLogger()) {
  const state = { calls: 0, promptTokens: 0, completionTokens: 0, lastBackend: '' };
  async function complete({ system, user, json = true, maxTokens, label = '', images = null }) {
    const backend = backendFor(cfg);
    let lastErr;
    const attempts = 1 + Math.max(0, Number(cfg.retries) || 0);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        state.calls++;
        const started = Date.now();
        let result;
        if (backend === 'api') {
          try {
            result = await directChat(cfg, { system, user, json, maxTokens, images });
          } catch (err) {
            if (json && err instanceof ModelCallError && /unsupported response_format/i.test(err.message)) {
              result = await directChat({ ...cfg }, { system, user, json: false, maxTokens, images });
            } else throw err;
          }
        } else {
          result = await harnessChat(ctx, cfg, { system, user, maxTokens, images });
        }
        state.lastBackend = result.provider + '/' + result.model;
        if (result.usage) {
          state.promptTokens += Number(result.usage.prompt_tokens || 0);
          state.completionTokens += Number(result.usage.completion_tokens || 0);
        }
        log(`${label || 'llm'} ok in ${((Date.now() - started) / 1000).toFixed(1)}s via ${result.provider}/${result.model} (${result.text.length} chars)`);
        return result;
      } catch (err) {
        lastErr = err;
        const retryable = !(err instanceof ModelCallError) || err.retryable;
        log(`${label || 'llm'} failed (attempt ${attempt}/${attempts}): ${err?.message || err}`, 'warn');
        if (attempt < attempts && retryable) await sleep(1500 * attempt);
        else break;
      }
    }
    throw lastErr;
  }
  return { complete, state, backend: () => backendFor(cfg) };
}
