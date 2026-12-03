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

function classify({ text, intentLibrary }) {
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

function reply({ caseDef, plan, mode, turnIndex, persona, variant }) {
  if (mode === 'clarify') return persona && persona.key !== 'calm' ? persona.clarify : '嗯…你是想問我哪一部分呢？跟這筆匯款有關的，我都可以回答。';
  if (mode === 'fallback') return caseDef.fallbackReplies[turnIndex % caseDef.fallbackReplies.length];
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
