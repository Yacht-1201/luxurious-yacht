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
// 預設 150 對一般模型綽綽有餘；若用會先「思考」的模型，可用 BEDROCK_CLASSIFY_MAX_TOKENS 調高（例如 800）。
function classifyMaxTokens() {
  const n = Number(process.env.BEDROCK_CLASSIFY_MAX_TOKENS);
  if (Number.isInteger(n) && n >= 50 && n <= 4000) return n;
  // gpt-oss 這類推理模型會先輸出思考區塊，150 token 會被思考用光而沒有文字，預設給 1000。
  return /gpt-oss/i.test(process.env.BEDROCK_MODEL_ID || '') ? 1000 : MAX_TOKENS;
}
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
// 分階段記錄（classify＝語意辨識、reply＝客戶台詞、other＝翻譯／評量／草稿）：每個階段各自記「最近一次」的成敗。
// 只要任一階段最近一次失敗，整體就是 degraded。避免「語意辨識失敗、但客戶台詞呼叫成功」時頁首顯示正常。
const STAGE_LABEL = { classify: '語意辨識', reply: '客戶台詞', other: '翻譯／評量' };
const STAGE_EFFECT = { classify: '語意辨識改用規則模擬', reply: '客戶台詞改用預寫台詞', other: '翻譯／評量改用規則' };
const health = { state: 'configured', errorName: null, lastAt: null, ok: 0, failed: 0, stages: {}, failedStages: [] };
function recompute() {
  const entries = Object.entries(health.stages);
  const bad = entries.filter(([, v]) => v.state === 'degraded').sort((a, b) => b[1].lastAt - a[1].lastAt);
  health.failedStages = bad.map(([stage, v]) => ({ stage, errorName: v.errorName, detail: v.detail }));
  if (bad.length) { health.state = 'degraded'; health.errorName = bad[0][1].errorName; health.lastAt = bad[0][1].lastAt; }
  else if (entries.length) { health.state = 'ok'; health.errorName = null; health.lastAt = Math.max(...entries.map(([, v]) => v.lastAt)); }
}
function markOk(stage = 'other') { health.stages[stage] = { state: 'ok', errorName: null, lastAt: Date.now() }; health.ok++; recompute(); }
function markFailed(e, stage = 'other') { health.stages[stage] = { state: 'degraded', errorName: (e && e.name) || 'Error', detail: (e && e.detail) || undefined, lastAt: Date.now() }; health.failed++; recompute(); }

function status() {
  const c = config();
  const detail = replyEnabled()
    ? '由 Bedrock 辨識提問語意，線索仍由程式依案例規則揭露；客戶台詞由模型只根據「允許揭露的事實」生成，失敗時退回預寫台詞。有事實可回答時每輪最多呼叫 2 次，所有呼叫排隊、間隔至少 1.2 秒。'
    : '由 Bedrock 辨識提問語意；線索由程式依案例規則揭露，客戶台詞為案例預寫。每輪最多呼叫 1 次，所有呼叫排隊、間隔至少 1.2 秒。';
  const base = { mode: 'bedrock', provider: 'bedrock', model: c.modelId, region: c.region, detail, replyGeneration: replyEnabled(), queueDepth: queue.depth };
  if (health.state === 'degraded') {
    const stages = health.failedStages.length ? health.failedStages : [{ stage: 'other', errorName: health.errorName }];
    const what = stages.map((x) => `${STAGE_LABEL[x.stage]}：${x.errorName}`).join('、');
    const effect = stages.map((x) => STAGE_EFFECT[x.stage]).join('、');
    return { ...base, degraded: true, errorName: health.errorName, failedStages: stages.map((x) => ({ ...x, stageLabel: STAGE_LABEL[x.stage] })), label: `Bedrock 呼叫失敗（${what}），目前實際使用：${effect}` };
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

async function converseOnce({ system, user, maxTokens = classifyMaxTokens(), temperature = 0 }) {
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
  if (!text) {
    const blocks = ((res && res.output && res.output.message && res.output.message.content) || []).map((b) => (b && Object.keys(b)[0]) || '空');
    const detail = `stopReason=${(res && res.stopReason) || '未知'}，回應區塊=${blocks.length ? blocks.join('+') : '無'}，maxTokens=${maxTokens}`;
    const e = new Error(`Bedrock 沒有回傳文字（${detail}）`); e.name = 'EmptyResponseError'; e.detail = detail; throw e;
  }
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
      markOk('classify');
      return { ...parsed, engine: 'bedrock', attempts };
    } catch (e) {
      lastErr = e;
      if (!isRetryable(e) || attempts >= maxAttempts) break;
      await sleep(Math.min(4000, 600 * 2 ** (attempts - 1))); // 退避後「重新排隊」，不插隊
    }
  }
  console.warn(`[bedrock.classify] 失敗（${lastErr && lastErr.name}），本輪改用規則模擬`);
  markFailed(lastErr, 'classify');
  return { ...mock.classify({ text, intentLibrary }), engine: 'mock-fallback', attempts, errorName: lastErr && lastErr.name };
}

// v2：客戶台詞是否交給模型生成。需明確設定 BEDROCK_GENERATE_REPLY=1（每輪會多 1 次呼叫）。
function replyEnabled() {
  return process.env.BEDROCK_GENERATE_REPLY === '1' && availability().ok;
}

// 生成一段文字（客戶台詞）。同樣走單一佇列與限速；重試規則與 classify 相同。
// 失敗時丟出錯誤，由呼叫端退回預寫台詞。maxTokens 預留空間給會先「思考」的模型（如 gpt-oss）。
async function generate({ system, user, maxTokens = 800, temperature = 0.2, stage = 'other' }) {
  const c = config();
  const maxAttempts = 1 + c.maxRetries;
  let attempts = 0;
  let lastErr = null;
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const text = await schedule(() => converseOnce({ system, user, maxTokens, temperature }));
      markOk(stage);
      return { text, attempts };
    } catch (e) {
      lastErr = e;
      if (!isRetryable(e) || attempts >= maxAttempts) break;
      await sleep(Math.min(4000, 600 * 2 ** (attempts - 1)));
    }
  }
  markFailed(lastErr, stage);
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
