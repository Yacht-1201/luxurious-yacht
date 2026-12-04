'use strict';
// 規則模擬模式：用關鍵字／正規式辨識問題意圖，用案例資料裡的 mockReply 組客戶回覆。
// 這不是 AI，介面上一律標示為「規則模擬」。

function normalize(text) {
  return String(text).normalize('NFKC').replace(/[您妳]/g, '你').replace(/\s+/g, '').toLowerCase();
}

function matchIntent(norm, intent) {
  let s = norm;
  for (const st of intent.strip || []) s = s.replace(new RegExp(st, 'g'), '');
  return (intent.patterns || []).some((p) =>
    Array.isArray(p) ? p.every((r) => new RegExp(r).test(s)) : new RegExp(p).test(s));
}

const VAGUE = /^(怎麼了|怎麼回事|可以說明一下|說明一下|請說明|可以再說清楚|說清楚一點|然後呢|然後|什麼意思|還有嗎|還有呢|可以嗎|好嗎|為什麼呢|為什麼|為何|怎麼|可以說說看|說說看|可以跟我說說|多說一點|請多說明|嗯+|喔+|所以呢|再說一次)[?。.!！,，、…]*$/;
const GREETING = /^(你好|哈囉|嗨|早安|午安|晚安|請問.{0,3}(需要|辦理|辦什麼)|有什麼可以|歡迎光臨|請坐)/;

// 英文提問（英文場次，客戶只聽得懂英文）：用 intent.patternsEn 比對。沒有英文規則的意圖在規則模式下認不出來，
// 這也是英文場次在規則模式只開放有英文版的題型的原因；連上 AI 時由模型辨識，不靠這裡。
const isEnglish = (text) => /[a-z]/i.test(text) && !/[\u3400-\u9fff]/.test(text);
const normalizeEn = (text) => String(text).normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const VAGUE_EN = /^(what|why|how|so|and|then|ok|okay|and then|what do you mean|can you explain|explain|please explain|explain (it|that|more)|tell me more|anything else|is that so|really|sure|is it ok|and\?)$/;
const GREETING_EN = /^(hi|hello|hey|good (morning|afternoon|evening)|welcome|how can i help|how may i help|please (sit|have a seat)|may i help)/;

function classifyEn({ text, intentLibrary }) {
  const norm = normalizeEn(text);
  const intents = intentLibrary.filter((i) => (i.patternsEn || []).some((p) => new RegExp(p).test(norm))).map((i) => i.id);
  let vague = false;
  if (!intents.length) {
    const bare = norm.replace(/[?.!,;:~…]/g, '').trim();
    if (!GREETING_EN.test(bare) && (bare.split(' ').filter(Boolean).length <= 2 || VAGUE_EN.test(bare))) vague = true;
  }
  return { intents, vague };
}

function classify({ text, intentLibrary }) {
  if (isEnglish(text)) return classifyEn({ text, intentLibrary });
  const norm = normalize(text);
  const intents = intentLibrary.filter((i) => matchIntent(norm, i)).map((i) => i.id);
  let vague = false;
  if (!intents.length) {
    const bare = norm.replace(/[?。.!！,，、…~～]/g, '');
    if (!GREETING.test(bare) && (bare.length <= 4 || VAGUE.test(norm))) vague = true;
  }
  return { intents, vague };
}

const random = require('./random');
// 答不上來時的共用台詞（data/reply-lines.json）：依客戶風格與耐心換句，避免一直重複同兩句。
const LINES = require('../data/reply-lines.json');
const CALM_CLARIFY = '嗯…你是想問我哪一部分呢？跟這筆匯款有關的，我都可以回答。';
function stuckLine({ caseDef, mode, turnIndex, persona, situation, turns }) {
  const key = persona && LINES[mode].high[persona.key] ? persona.key : 'calm';
  const low = situation && Number.isFinite(situation.patience) && situation.patience < 50;
  const pool = low ? LINES[mode].low[key]
    : mode === 'fallback' ? [...caseDef.fallbackReplies, ...LINES.fallback.high[key]]
      : [key === 'calm' ? CALM_CLARIFY : persona.clarify, ...LINES.clarify.high[key]];
  // 從這一輪的位置開始輪，跳過這一場已經說過的句子；全部說過才重複
  const said = new Set((turns || []).map((t) => t.reply));
  const start = turnIndex % pool.length;
  for (let i = 0; i < pool.length; i++) { const line = pool[(start + i) % pool.length]; if (!said.has(line)) return line; }
  return pool[start];
}

function reply({ caseDef, plan, mode, turnIndex, persona, variant, situation, turns }) {
  if (mode === 'clarify' || mode === 'fallback') return stuckLine({ caseDef, mode, turnIndex, persona, situation, turns });
  const byId = new Map(caseDef.clues.map((c) => [c.id, c]));
  const parts = [];
  for (const id of plan.newClues) parts.push(byId.get(id).mockReply);
  for (const id of plan.repeated) parts.push(persona && persona.key !== 'calm' ? persona.repeat + byId.get(id).mockReply : (byId.get(id).repeatReply || `這個我剛剛說過了，${byId.get(id).mockReply}`));
  if (!plan.newClues.length) for (const p of plan.probes) parts.push(p.line);
  const text = parts.slice(0, 3).join('');
  // 隨機模式：套上年齡層口吻與投入程度（一般案例 variant 為空，不受影響）
  return variant ? random.decorate(text, { plan, caseDef, variant, moodKey: persona && persona.key, turnIndex }) : text;
}

module.exports = { classify, reply, normalize };
