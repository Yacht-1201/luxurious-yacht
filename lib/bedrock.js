'use strict';
// Amazon Bedrock（Converse API）轉接層 — 赴賽版。
//
// 規則：
//  • 只用 Bedrock 辨識櫃員提問的語意；線索揭露與客戶台詞由程式依案例資料決定。
//  • 每一輪提問最多一次「邏輯呼叫」。遇到節流等暫時性錯誤才會重試（預設最多 2 次，可用
//    BEDROCK_MAX_RETRIES=0 完全關閉），且重試也要排進同一個佇列。
//  • 後端所有 Bedrock 呼叫（含重試）串成單一佇列，任兩次呼叫的開始時間至少相隔 1.2 秒。
//  • AWS SDK 內建重試已關閉（maxAttempts: 1），以免在佇列之外偷偷多打。
//  • 區域與憑證由 AWS SDK 讀取終端機環境變數／預設憑證鏈，程式碼不碰任何金鑰。
const mock = require('./mock');
const { buildClassifyPrompt, parseClassification } = require('./prompts');

const MIN_GAP_MS = 1200;
const ATTEMPT_TIMEOUT_MS = 12000;
const MAX_TOKENS = 150;
const RETRYABLE_NAMES = new Set([
  'ThrottlingException', 'ServiceUnavailableException', 'InternalServerException',
  'ModelTimeoutException', 'ModelNotReadyException', 'TimeoutError', 'AbortError',
]);
const RETRYABLE_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── 設定 ─────────
function config() {
  const modelId = (process.env.BEDROCK_MODEL_ID || '').trim();
  const region = (process.env.AWS_REGION || '').trim();
  const raw = process.env.BEDROCK_MAX_RETRIES;
  const n = raw === undefined || raw === '' ? 2 : Number(raw);
  const maxRetries = Number.isInteger(n) && n >= 0 && n <= 5 ? n : 2;
  return { requested: Boolean(modelId), modelId, region, maxRetries };
}

let sdk = null;
let sdkError = null;
function loadSdk() {
  if (sdk || sdkError) return sdk;
  try { sdk = require('@aws-sdk/client-bedrock-runtime'); } catch (e) { sdkError = e; }
  return sdk;
}

// 可不可以用 Bedrock；不行時給一句人看得懂的原因（會顯示在畫面上）
function availability() {
  const c = config();
  if (!c.requested) return { requested: false, ok: false };
  if (!c.region) return { requested: true, ok: false, note: '已設定 BEDROCK_MODEL_ID，但缺少 AWS_REGION，所以目前是規則模擬模式。' };
  if (!loadSdk()) return { requested: true, ok: false, note: '找不到 @aws-sdk/client-bedrock-runtime，請先在專案資料夾執行 npm install。目前是規則模擬模式。' };
  return { requested: true, ok: true };
}

let client = null;
let clientKey = '';
function getClient() {
  const c = config();
  const key = `${c.region}`;
  if (!client || clientKey !== key) {
    const { BedrockRuntimeClient } = loadSdk();
    // region 明確傳入；憑證不傳，交給 SDK 預設憑證鏈（環境變數、AWS_PROFILE、SSO…）
    client = new BedrockRuntimeClient({ region: c.region, maxAttempts: 1 });
    clientKey = key;
  }
  return client;
}

// ───────── 單一佇列：所有呼叫與重試串行，開始時間至少間隔 MIN_GAP_MS ─────────
const queue = { tail: Promise.resolve(), last: 0, depth: 0 };
function schedule(fn) {
  if (queue.depth >= 4) {
    const error = new Error('模型佇列已滿');
    error.name = 'QueueFullError';
    return Promise.reject(error);
  }
  queue.depth++;
  const run = queue.tail.then(async () => {
    for (;;) {
      const wait = queue.last + MIN_GAP_MS - Date.now();
      if (wait <= 0) break;
      await sleep(wait);
    }
    try {
      return await fn();
    } finally {
      queue.last = Date.now();
      queue.depth--;
    }
  });
  queue.tail = run.catch(() => {});
  return run;
}

// ───────── 健康狀態：只反映「實際呼叫」的結果，不做啟動時的探測呼叫 ─────────
const health = { state: 'configured', errorName: null, lastAt: null, ok: 0, failed: 0 };
function markOk() { health.state = 'ok'; health.errorName = null; health.lastAt = Date.now(); health.ok++; }
function markFailed(e) { health.state = 'degraded'; health.errorName = (e && e.name) || 'Error'; health.lastAt = Date.now(); health.failed++; }

function status() {
  const c = config();
  const detail = replyEnabled()
    ? '由 Bedrock 辨識提問語意，線索仍由程式依案例規則揭露；客戶台詞由模型只根據「允許揭露的事實」生成，失敗時退回預寫台詞。有事實可回答時每輪最多呼叫 2 次，所有呼叫排隊、間隔至少 1.2 秒。'
    : '由 Bedrock 辨識提問語意；線索由程式依案例規則揭露，客戶台詞為案例預寫。每輪最多呼叫 1 次，所有呼叫排隊、間隔至少 1.2 秒。';
  const base = { mode: 'bedrock', provider: 'bedrock', model: c.modelId, region: c.region, detail, queueDepth: queue.depth };
  if (health.state === 'degraded') {
    return { ...base, degraded: true, errorName: health.errorName, label: `Bedrock 呼叫失敗（${health.errorName}），目前實際使用規則模擬` };
  }
  return {
    ...base,
    degraded: false,
    label: health.state === 'ok' ? `Amazon Bedrock：${c.modelId}` : `Amazon Bedrock：${c.modelId}（尚未呼叫）`,
  };
}

// ───────── 實際呼叫 ─────────
function isRetryable(e) {
  if (!e) return false;
  if (RETRYABLE_NAMES.has(e.name) || RETRYABLE_CODES.has(e.code)) return true;
  const http = e.$metadata && e.$metadata.httpStatusCode;
  return http === 429 || (http >= 500 && http < 600);
}

async function converseOnce({ system, user, maxTokens = MAX_TOKENS, temperature = 0 }) {
  const c = config();
  const { ConverseCommand } = loadSdk();
  const res = await getClient().send(new ConverseCommand({
    modelId: c.modelId,
    system: [{ text: system }],
    messages: [{ role: 'user', content: [{ text: user }] }],
    inferenceConfig: { maxTokens, temperature },
  }), { abortSignal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS) });
  const text = ((res && res.output && res.output.message && res.output.message.content) || [])
    .map((b) => b && b.text).filter(Boolean).join('').trim();
  if (!text) { const e = new Error('Bedrock 沒有回傳文字'); e.name = 'EmptyResponseError'; throw e; }
  return text;
}

// 辨識一句提問。回傳 { intents, vague, engine, attempts }。
// 成功 → engine: 'bedrock'；失敗（含重試用盡）→ 改用規則模擬，engine: 'mock-fallback'，畫面會標示。
async function classify({ text, turns, intentLibrary }) {
  const c = config();
  const prompt = buildClassifyPrompt({ text, turns, intentLibrary });
  const maxAttempts = 1 + c.maxRetries;
  let attempts = 0;
  let lastErr = null;
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const out = await schedule(() => converseOnce(prompt));
      const parsed = parseClassification(out, intentLibrary);
      markOk();
      return { ...parsed, engine: 'bedrock', attempts };
    } catch (e) {
      lastErr = e;
      if (!isRetryable(e) || attempts >= maxAttempts) break;
      await sleep(Math.min(4000, 600 * 2 ** (attempts - 1))); // 退避後「重新排隊」，不插隊
    }
  }
  console.warn(`[bedrock.classify] 失敗（${lastErr && lastErr.name}），本輪改用規則模擬`);
  markFailed(lastErr);
  return { ...mock.classify({ text, intentLibrary }), engine: 'mock-fallback', attempts, errorName: lastErr && lastErr.name };
}

// v2：客戶台詞是否交給模型生成。需明確設定 BEDROCK_GENERATE_REPLY=1（每輪會多 1 次呼叫）。
function replyEnabled() {
  return process.env.BEDROCK_GENERATE_REPLY === '1' && availability().ok;
}

// 生成一段文字（客戶台詞）。同樣走單一佇列與限速；重試規則與 classify 相同。
// 失敗時丟出錯誤，由呼叫端退回預寫台詞。maxTokens 預留空間給會先「思考」的模型（如 gpt-oss）。
async function generate({ system, user, maxTokens = 800, temperature = 0.2 }) {
  const c = config();
  const maxAttempts = 1 + c.maxRetries;
  let attempts = 0;
  let lastErr = null;
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const text = await schedule(() => converseOnce({ system, user, maxTokens, temperature }));
      markOk();
      return { text, attempts };
    } catch (e) {
      lastErr = e;
      if (!isRetryable(e) || attempts >= maxAttempts) break;
      await sleep(Math.min(4000, 600 * 2 ** (attempts - 1)));
    }
  }
  markFailed(lastErr);
  throw lastErr;
}

async function structured(prompt) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return JSON.parse(await schedule(() => converseOnce(prompt)));
    } catch (error) {
      if (attempt || !isRetryable(error) || config().maxRetries === 0) throw error;
      await sleep(600);
    }
  }
}

module.exports = { availability, status, classify, structured, generate, replyEnabled, config, MIN_GAP_MS };
