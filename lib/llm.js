'use strict';
// 模型接法的總入口。供應商優先順序：
//   1. Anthropic Messages API（設了 ANTHROPIC_API_KEY）——主要接法：語意辨識、客戶台詞、翻譯、AI 評量與教材草稿
//   2. Amazon Bedrock（設了 BEDROCK_MODEL_ID 且沒有 ANTHROPIC_API_KEY）——保留的舊接法，不再是預設
//   3. 規則模擬模式（lib/mock.js）——什麼都沒設定時
// 金鑰只從伺服器環境變數讀取，不會送到瀏覽器。
const mock = require('./mock');
const bedrock = require('./bedrock');
const { buildClassifyPrompt, parseClassification, historyText } = require('./prompts');
const random = require('./random');

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const TIMEOUT_MS = 25000;
const STRUCTURED_TIMEOUT_MS = 60000;
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function anthropicConfig() {
  const key = process.env.ANTHROPIC_API_KEY || '';
  return {
    live: Boolean(key),
    key,
    model: process.env.ANTHROPIC_MODEL || DEFAULT_MODEL,
    baseUrl: (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, ''),
  };
}

// 暫時強制規則模擬（產生示範資料用，不碰任何外部模型）
let mockDepth = 0;
async function runMock(fn) {
  mockDepth += 1;
  try { return await fn(); } finally { mockDepth -= 1; }
}

// 目前實際走哪一條路
function provider() {
  if (mockDepth > 0) return { name: 'mock' };
  if (process.env.FORCE_MOCK === '1') return { name: 'mock', note: '已設定 FORCE_MOCK=1，強制使用規則模擬。' };
  if (anthropicConfig().live) return { name: 'anthropic' };
  const b = bedrock.availability();
  if (b.requested) return b.ok ? { name: 'bedrock' } : { name: 'mock', note: b.note };
  return { name: 'mock', note: '沒有設定 ANTHROPIC_API_KEY，所以目前是規則模擬模式。' };
}

function status() {
  const p = provider();
  if (p.name === 'bedrock') return bedrock.status();
  if (p.name === 'anthropic') {
    const c = anthropicConfig();
    return { mode: 'llm', provider: 'anthropic', model: c.model, label: `已接通模型：${c.model}` };
  }
  return { mode: 'mock', provider: 'mock', model: null, label: '規則模擬模式（未接通 AI）', note: p.note || null };
}

// 呼叫 Anthropic Messages API。節流（429）、過載（529）、5xx 與逾時會等一下再試一次；其他錯誤直接拋出。
async function callAnthropic({ system, user, maxTokens, timeoutMs = TIMEOUT_MS }) {
  const c = anthropicConfig();
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${c.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: c.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (attempt === 0) { await sleep(800); continue; }
      throw e;
    }
    if (!res.ok) {
      if (attempt === 0 && RETRY_STATUS.has(res.status)) { await sleep(800); continue; }
      const err = new Error(`模型 API 回應 ${res.status}`);
      err.name = res.status === 401 ? 'InvalidApiKey' : res.status === 429 ? 'RateLimited' : `HTTP${res.status}`;
      throw err;
    }
    const data = await res.json();
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    if (!text) throw new Error('模型沒有回傳文字');
    return text;
  }
}

// ---- 帶網路搜尋的研究任務（學員教材工作臺）----
// 用 Anthropic 的網路搜尋工具（web_search）查資料。搜尋工具要在 Anthropic 後台開通；沒開通或這個模型不支援時，
// 回應會是 4xx：此時改成不搜尋再問一次，並回報 searched:false，讓呼叫端清楚標示「沒有上網查」。
// 來源網址只取搜尋工具實際回傳的結果（含引用），不採用模型自己寫的網址。
const RESEARCH_TIMEOUT_MS = 80000;
function collectSources(content) {
  const cited = []; const found = [];
  const add = (list, url, title) => {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'https:' || u.username || u.password) return;
      if (!list.some((x) => x.url === u.href)) list.push({ url: u.href, title: String(title || u.hostname).slice(0, 120) });
    } catch { /* 不是合法網址就略過 */ }
  };
  for (const b of content || []) {
    if (b.type === 'text') for (const ci of b.citations || []) add(cited, ci.url, ci.title);
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content) if (r.type === 'web_search_result') add(found, r.url, r.title);
  }
  const out = [...cited];
  for (const f of found) if (!out.some((x) => x.url === f.url)) out.push(f);
  return out.slice(0, 8);
}
async function postMessages(body, timeoutMs) {
  const c = anthropicConfig();
  const res = await fetch(`${c.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: c.model, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`模型 API 回應 ${res.status}`);
    err.status = res.status;
    err.name = res.status === 401 ? 'InvalidApiKey' : res.status === 429 ? 'RateLimited' : `HTTP${res.status}`;
    throw err;
  }
  return res.json();
}
async function research({ system, user, maxTokens = 2000, maxSearches = 3 }) {
  if (provider().name !== 'anthropic') throw new Error('沒有可用的模型');
  const run = async (withSearch) => {
    const messages = [{ role: 'user', content: user }];
    let text = ''; let sources = [];
    for (let step = 0; step < 3; step++) {
      const data = await postMessages({ max_tokens: maxTokens, system, messages, ...(withSearch ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxSearches }] } : {}) }, RESEARCH_TIMEOUT_MS);
      text += (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      sources = [...sources, ...collectSources(data.content).filter((s) => !sources.some((x) => x.url === s.url))];
      if (data.stop_reason !== 'pause_turn') break; // 搜尋工具太久時會暫停，把內容帶回去繼續
      messages.push({ role: 'assistant', content: data.content });
    }
    if (!text.trim()) throw new Error('模型沒有回傳文字');
    return { text: text.trim(), sources: sources.slice(0, 8) };
  };
  try {
    return { ...(await run(true)), searched: true };
  } catch (e) {
    // 搜尋工具沒開通／不支援（400、403、404）：不搜尋再試一次；金鑰錯誤、節流、逾時等直接往上拋
    if (![400, 403, 404].includes(e.status)) throw e;
    console.warn('[llm.research] 搜尋工具無法使用，改為不搜尋：', e.message);
    return { ...(await run(false)), searched: false, searchError: e.name };
  }
}

// 從模型輸出取出 JSON 物件（容許 ```json 區塊或前後多餘文字）
function parseJsonObject(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* 往下找第一個完整物件 */ }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型沒有回傳 JSON');
  return JSON.parse(t.slice(start, end + 1));
}

// ---- 結構化任務（AI 評量、教材草稿）：要求模型只輸出 JSON ----
// 回傳 { name }：'llm'（Anthropic）、'bedrock'，或 null（沒有可用的模型）
function structuredProvider() {
  const p = provider();
  return p.name === 'anthropic' ? 'llm' : p.name === 'bedrock' ? 'bedrock' : null;
}

async function structured({ system, user, maxTokens }) {
  const p = structuredProvider();
  if (p === 'bedrock') return bedrock.structured({ system, user, maxTokens });
  if (p !== 'llm') throw new Error('沒有可用的模型');
  // 格式不對時再要一次；仍不對就拋出，由呼叫端決定是否改用離線版本
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await callAnthropic({ system, user: attempt ? `${user}\n\n（上一次的輸出不是合法 JSON。請只輸出一個 JSON 物件，不要任何其他文字或程式碼區塊。）` : user, maxTokens, timeoutMs: STRUCTURED_TIMEOUT_MS });
    try { return parseJsonObject(out); } catch (e) { if (attempt) throw e; }
  }
}

// ---- 1. 語意辨識：只拿意圖定義，不拿任何案情 ----
async function classify({ text, turns, intentLibrary, rulesOnly = false }) {
  const p = rulesOnly ? { name: 'mock' } : provider(); // rulesOnly：民眾體驗一律規則模式，不呼叫模型
  if (p.name === 'bedrock') return bedrock.classify({ text, turns, intentLibrary });
  if (p.name === 'mock') return { ...mock.classify({ text, intentLibrary }), engine: 'mock' };
  try {
    const { system, user } = buildClassifyPrompt({ text, turns, intentLibrary });
    const out = await callAnthropic({ system, user, maxTokens: 200 });
    return { ...parseClassification(out, intentLibrary), engine: 'llm' };
  } catch (e) {
    console.warn('[llm.classify] 失敗，改用規則模擬：', e.message);
    return { ...mock.classify({ text, intentLibrary }), engine: 'mock-fallback', errorName: e.name };
  }
}

// ---- 2. 客戶回覆 ----
// 規則模擬：由程式依案例資料組出台詞，不呼叫模型。
// Anthropic，或 Bedrock 且設了 BEDROCK_GENERATE_REPLY=1（v2）：
//   只把「已揭露」與「本輪允許揭露」的事實交給模型生成；
//   生成後再檢查有沒有出現不該揭露的數字，有就退回預寫台詞。
// Bedrock 未開生成：維持赴賽版行為，台詞一律預寫。
// 客戶「當下的狀態」：由耐心、後方排隊與連續答非所問的次數決定語氣，讓回覆有情緒起伏，而不是每次都一樣客氣。
// 只影響語氣與態度，不新增任何案情事實。
function emotionLines(sit) {
  if (!sit) return [];
  const p = Number.isFinite(sit.patience) ? sit.patience : 100;
  const band = p >= 75 ? '耐心還很充足：態度自然、願意配合。'
    : p >= 55 ? '耐心開始下降：偶爾露出一點不耐煩，語氣略短，可能順口抱怨一句像「還要確認喔」這類的話（請用自己的話說）。'
      : p >= 35 ? '明顯不耐煩：語氣變短變硬，會嘆氣、反問「到底還要問什麼」，但跟匯款有關的問題還是會回答。'
        : '快失去耐心：很不高興，可能直接說想快點辦完、甚至不想辦了；句子短、語氣衝，但不罵髒話、不人身攻擊。';
  const out = ['【你現在的狀態】', `- 這是櫃員問你的第 ${sit.turnNo || 1} 個問題。`, `- ${band}`];
  if (sit.queue >= 3) out.push(`- 你後面已經排了 ${sit.queue} 位客人，你有點在意被人看著或拖到別人（可以自然提到，不必每次都提）。`);
  if (sit.oddStreak >= 2) out.push(`- 櫃員已經連續 ${sit.oddStreak} 次沒有問到正題，你的反應要比上一次更明顯，不要重複上一次的說法。`);
  if (sit.repeatedNow) out.push('- 這個問題他前面問過了，你可以表現出「不是說過了嗎」的感覺。');
  return out;
}

const ODD_GUIDE = [
  '櫃員這句話跟這筆匯款的事實無關，或問的是你不知道的事。請像真人一樣有反應：先判斷這句話屬於哪一種，再用符合你個性、態度與當下情緒的方式回應。',
  '・閒聊或不相干的問題（天氣、吃飯、私人喜好、你是誰…）：愣一下、覺得莫名其妙，可以反問「這跟匯款有關嗎？」，或簡短帶過再把話拉回來。',
  '・質疑、指控或冒犯（說你被騙、說你說謊、語氣很衝）：要有情緒，像是被冒犯、委屈、辯解或反嗆；程度依你的個性與態度決定。不要順著承認任何清單以外的事。',
  '・要你交出密碼、驗證碼、金融卡或過多個資：起疑、拒絕，反問為什麼需要。',
  '・問你真的不知道的細節：坦白說不知道或沒注意，但不要編出理由或新資訊，也不要只回「我不太清楚」就結束，要帶出你自己的反應。',
  '・亂開玩笑或莫名其妙的話：傻眼、無奈或笑一下，覺得櫃員不太認真。',
  '不要拿「我不太清楚」「我聽不太懂」「不太確定你的意思」當萬用回答（口頭禪偶爾帶一下可以，但整句不能只靠它）；不要像客服一樣有禮貌地說明；每次的句型都要不一樣。',
].join('\n');

function buildReplyPrompt({ caseDef, text, turns, plan, mode, revealed, persona, variant, situation }) {
  const vp = variant ? random.promptFor(variant, caseDef) : null;
  const speakable = caseDef.fixedFacts.filter((f) => f.speakable).map((f) => f.text);
  const lines = [];
  const allowed = [...speakable, ...revealed];
  lines.push('【一律可以說的事實】', ...speakable.map((s) => `- ${s}`));
  lines.push('【先前已經說過的事實（可延續，但不要改口）】', ...(revealed.length ? revealed.map((s) => `- ${s}`) : ['- （無）']));
  if (mode === 'answer') {
    const byId = new Map(caseDef.clues.map((x) => [x.id, x]));
    const now = plan.newClues.map((id) => byId.get(id).disclosure);
    const again = plan.repeated.map((id) => byId.get(id).disclosure);
    const deflect = !plan.newClues.length ? plan.probes.map((x) => x.line) : [];
    allowed.push(...now, ...again, ...deflect);
    if (now.length) lines.push('【本輪要自然地說出的事實（必須回答到）】', ...now.map((s) => `- ${s}`));
    if (again.length) lines.push('【本輪被再問一次的事實（簡短重述即可）】', ...again.map((s) => `- ${s}`));
    if (deflect.length) lines.push('【針對這個問題，客戶的反應方向（可用自己的話改寫，不得多透露）】', ...deflect.map((s) => `- ${s}`));
  }
  const task = {
    answer: '請依上面事實回答櫃員這一句。回答要有人味：可以有語氣詞、停頓（…）、說到一半改口、順口帶一句情緒，不必每句都完整整齊；不要像在念資料，也不要每次都用同樣的詞開頭。',
    clarify: '櫃員這句話太模糊。請像真人一樣直接反應：可能愣一下、反問「什麼？你是說匯款的事嗎？」或請他講清楚，語氣依你當下的情緒而不同；不要猜測、不要提示任何案情，也不要說「我不太確定你的意思」這種制式句。',
    fallback: ODD_GUIDE,
  }[mode];
  const prior = turns.slice(-6).map((t) => t.reply).filter(Boolean);
  const system = [
    `你在扮演一位在銀行櫃檯辦匯款的客戶。${vp ? vp.who : caseDef.persona} 客戶說話風格：${persona?.label || '平緩'}。`,
    ...(vp && vp.stance ? [`你對這件事的態度：${vp.stance}（只影響語氣與態度，不能因此說出下面清單以外的事實）`] : []),
    `你一進銀行就對櫃員說過：「${[caseDef.opening, persona?.opening].filter(Boolean).join('')}」`,
    ...((vp ? vp.voice : caseDef.voice) ? [`說話口吻：${vp ? vp.voice : caseDef.voice}`] : []),
    ...(() => { const ex = vp ? vp.examples : caseDef.voiceExamples; return Array.isArray(ex) && ex.length
      ? ['口吻範例（只學說話的語氣和用字，不要照抄，也不要把範例當成事實）：', ...ex.map((x) => `- ${x}`)] : []; })(),
    '你只扮演「客戶」，對話對象是銀行櫃員。你不是櫃員、不是助理，也不是 AI：不要給建議、不要教櫃員怎麼做、不要說明規則、不要自稱模型，也不要主動聊跟這次匯款無關的事。',
    '規則：',
    '1. 案情只能使用下面列出的事實；沒列出的案情、姓名、金額、日期、電話、帳號、對方的身分或理由一律不知道，不要編造，也不要暗示還有別的事。',
    '2. 情緒、態度、口頭禪、抱怨和反問是你自己的，可以自由發揮，讓你像真人：被問到奇怪的問題會有情緒，被質疑會不高興，被重複問會不耐煩。但這些都不能變成新的案情。',
    '3. 用自然的台灣繁體中文口語，通常 1 到 3 句（生氣或不耐煩時一句也可以），不要條列，不要加引號或「客戶：」前綴。一律使用繁體字，絕對不可以出現簡體字。',
    '4. 只回答櫃員問到的，不主動多說案情。',
    '5. 不要重複自己：前面說過的話，開頭、口頭禪、句型都要換，不要連續用同樣的句子。',
    '6. 語助詞要節制：「欸」「啦」「喔」「耶」「嘛」「蛤」「呃」這類詞，一次回覆最多用一個，大約一半的回覆完全不用。說話口吻裡提到的口頭禪只是偶爾點綴，不是每句都要。',
    '7. 大約每三次回覆，有一次用比較理性、有條理的方式說：語氣平穩，先直接回答重點，句子完整，像一般成年人在跟行員把事情講清楚。理性不代表多說：仍然只能用下面列出的事實，不可以為了講道理而補充新的案情或理由。',
    '',
    ...emotionLines(situation),
    ...(prior.length ? ['', '【你前面已經說過的話（這一次不要用同樣的開頭或句型）】', ...prior.map((r) => `- ${r}`)] : []),
    '',
    ...lines,
  ].join('\n');
  const user = `最近對話：\n${historyText(turns, 6)}\n\n櫃員這一句：「${text}」\n\n${task}\n（請用台灣繁體中文回答，不要使用簡體字。）`;
  // 不該在這一輪出現的線索內容（尚未揭露、本輪也不允許揭露）
  const known = new Set(allowed);
  const withheld = caseDef.clues.map((c) => c.disclosure).filter((d) => d && !known.has(d));
  return { system, user, allowed: allowed.join('\n'), withheld };
}

// 盡力而為的洩漏檢查（主要防線是：不該揭露的事實根本不會送進模型）。
// 輸出若含「不該揭露的事實」裡獨有的數字（3 位數以上）或連續 6 個字，就視為洩漏。
const norm = (t) => String(t).replace(/[\s，。、！？：；「」『』（）()「」,.!?:;"'…—-]/g, '');
function leaksWithheld(out, allowed, withheld) {
  const nums = (t) => String(t).match(/\d{3,}/g) || [];
  const okNums = new Set(nums(allowed));
  const bannedNums = new Set(withheld.flatMap(nums).filter((n) => !okNums.has(n)));
  if (nums(out).some((n) => bannedNums.has(n))) return true;
  const okText = norm(allowed);
  const o = norm(out);
  const N = 6;
  for (const d of withheld) {
    const t = norm(d);
    for (let k = 0; k + N <= t.length; k++) {
      const g = t.slice(k, k + N);
      if (!okText.includes(g) && o.includes(g)) return true;
    }
  }
  return false;
}

// 簡體字偵測：只收「簡體獨有」的常見字（與繁體共用的字不列入）。
const SIMPLIFIED = new Set(Array.from('这么们说话个为对时过还会开关门问见觉现让认识请谢帮样吗没应该点边头钱银汇账转户务总实际机场当后发动与产业经济员办书图东车长两乐运进远选连达迟随难题页顺须领预频饭馆鱼鸟齐龙龟爱听写读变记设计论证据电网络确处买卖资费价贷险协议条终结检态紧张担忧怀虑谈邻亲单独带给赶简复杂数线'));
function hasSimplified(t) { for (const ch of String(t)) if (SIMPLIFIED.has(ch)) return true; return false; }

async function customerReply(args) {
  const { caseDef, plan, mode, turnIndex, persona, variant, situation, turns, rulesOnly = false } = args;
  const p = rulesOnly ? { name: 'mock' } : provider();
  const scripted = (engine) => ({ text: mock.reply({ caseDef, plan, mode, turnIndex, persona, variant, situation, turns }), engine });
  const viaBedrock = p.name === 'bedrock' && bedrock.replyEnabled();
  if (p.name !== 'anthropic' && !viaBedrock) return scripted('scripted');
  // 櫃員問的不在可說的事實內（要求澄清或超出範圍）：沒有事實可生成，模型最容易亂編，直接用預寫台詞，也省一次呼叫。
  if (viaBedrock && mode !== 'answer') return scripted('scripted');
  try {
    const { system, user, allowed, withheld } = buildReplyPrompt(args);
    const gen = async (u) => (viaBedrock
      ? (await bedrock.generate({ system, user: u, stage: 'reply' })).text
      : callAnthropic({ system, user: u, maxTokens: 300 }));
    const clean = (t) => t.replace(/^(客戶|顧客)[:：]\s*/, '').replace(/^[「"]|[」"]$/g, '').trim();
    let out = clean(await gen(user));
    // 模型偶爾滑回簡體：重寫一次；仍是簡體就退回預寫台詞（預寫台詞一律是繁體）
    if (hasSimplified(out)) {
      out = clean(await gen(`${user}\n（重要：上一次的回答含有簡體字。請完全改用台灣繁體字，重新回答。）`));
      if (hasSimplified(out)) throw new Error('回覆含有簡體字');
    }
    if (!out || out.length > 300) throw new Error('回覆長度不合理');
    if (/(?:^|\n)\s*(?:櫃員|行員|客戶|顧客|assistant|user)\s*[:：]/i.test(out) || /(?:作為|身為|我是).{0,6}(?:AI|人工智慧|語言模型|助理)/i.test(out)) throw new Error('回覆角色錯亂');
    if (leaksWithheld(out, allowed, withheld)) throw new Error('回覆含有尚未允許揭露的內容');
    return { text: out, engine: viaBedrock ? 'bedrock-llm' : 'llm' };
  } catch (e) {
    console.warn('[llm.customerReply] 失敗，改用預寫台詞：', e.name, e.message);
    return { ...scripted('mock-fallback'), error: e.name === 'Error' ? e.message : e.name };
  }
}

// ---- 3. 台詞翻譯（英文／台語）：只翻譯已經通過檢查的國語台詞，不增減資訊 ----
// 需要連上 AI：Anthropic，或 Bedrock 且設了 BEDROCK_GENERATE_REPLY=1。失敗回傳 null，畫面就只顯示國語。
function canTranslate() {
  const p = provider();
  return (p.name === 'bedrock' && bedrock.replyEnabled()) || p.name === 'anthropic';
}

async function translate(text, lang) {
  if (!canTranslate()) return null;
  const target = lang === 'en'
    ? '自然、口語的美式英文'
    : '台灣閩南語（台語），用台語漢字書寫（例如「我欲」「佇」「無」「啥物」「予」「共」「袂」），語氣口語自然，不要寫成國語的字詞';
  const system = [
    `你是口譯員。使用者會給你一句銀行客戶說的台灣國語口語，請翻成${target}。`,
    '規則：只輸出譯文；不要解釋、不要加引號、不要加註；括號裡的動作描述（例如（他看向旁邊））也要一併翻譯並保留括號；',
    '不得增加、刪減或改變原句的任何資訊，不得加入原句沒有的數字、人名或事實。',
    lang === 'tw' ? '一律使用繁體字，不要使用簡體字。' : '',
  ].filter(Boolean).join('\n');
  const user = `原句：${text}`;
  try {
    const raw = provider().name === 'bedrock'
      ? (await bedrock.generate({ system, user, maxTokens: 600, temperature: 0.1 })).text
      : await callAnthropic({ system, user, maxTokens: 400 });
    const out = String(raw).trim().replace(/^(譯文|翻譯)[:：]\s*/, '').replace(/^["「『]|["」』]$/g, '').trim();
    if (!out || out.length > 600) throw new Error('譯文長度不合理');
    if (lang === 'en' && (!/[A-Za-z]/.test(out) || /[一-鿿]/.test(out))) throw new Error('英文譯文含有中文字或沒有英文');
    if (lang === 'tw' && (!/[一-鿿]/.test(out) || hasSimplified(out))) throw new Error('台語譯文含簡體字或沒有漢字');
    const nums = (t) => String(t).match(/\d{3,}/g) || [];
    const okNums = new Set(nums(text));
    if (nums(out).some((n) => !okNums.has(n))) throw new Error('譯文出現原句沒有的數字');
    return out;
  } catch (e) {
    console.warn('[llm.translate] 失敗，只顯示國語：', e.message);
    return null;
  }
}

// ---- 4. 一般文字生成（顧客心得）：Anthropic 金鑰或 Bedrock 可用才回傳引擎名稱，否則 null ----
// 結案時多 1 次呼叫；BEDROCK_CUSTOMER_REVIEW=0 可關掉（Anthropic、Bedrock 都適用，沿用舊名稱）。
function generateAvailable() {
  if (process.env.BEDROCK_CUSTOMER_REVIEW === '0') return null;
  const p = provider();
  if (p.name === 'anthropic') return 'anthropic';
  if (p.name === 'bedrock') return 'bedrock';
  return null;
}
async function generateText({ system, user, maxTokens = 600, stage = 'other' }) {
  const p = provider();
  if (p.name === 'anthropic') return callAnthropic({ system, user, maxTokens, timeoutMs: STRUCTURED_TIMEOUT_MS });
  if (p.name === 'bedrock') return (await bedrock.generate({ system, user, stage, maxTokens })).text;
  throw new Error('沒有可用的模型');
}

module.exports = {
  _test: { buildReplyPrompt },
  research, status, classify, customerReply, canTranslate, translate, runMock, structured, structuredProvider, parseJsonObject, generateAvailable, generateText };
