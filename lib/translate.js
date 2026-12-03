'use strict';
// 客戶台詞的語言版本：客戶用英文或台語說話，畫面同時顯示中文翻譯字幕。
//
// 原則：
//  • 客戶台詞一律先以國語產生（預寫或模型），經過原本的「不洩漏案情」檢查；語言版本只是把這句話翻譯出來，
//    不增加任何資訊，也不影響評分、教練報告（它們一律用國語原句）。
//  • 翻譯來源有兩種：案例資料裡人工寫好的對照表（translations，離線可用），或連上 AI 後的即時翻譯。
//  • 英文可以朗讀；台語瀏覽器沒有語音，只顯示文字，用字僅供參考。
const fs = require('node:fs');
const path = require('node:path');
const llm = require('./llm');

const LANGS = {
  zh: { label: '國語', speech: 'zh-TW' },
  en: { label: 'English', speech: 'en-US' },
  tw: { label: '台語', speech: null },
};
const FOREIGN = ['en', 'tw'];
const common = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'translations-common.json'), 'utf8'));

const OPEN = '';
const CLOSE = '';
const SENTINEL = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g');
const PUNCT = /[\s，。、！？：；,.!?…「」『』（）()—~～-]/g;

// 一句國語台詞可能是好幾段預寫句子接起來（含客戶風格的前綴），所以用「最長片段優先」逐段換成譯文；
// 只要還有任何一段沒對到，就視為這句沒有完整譯文，回傳 null（交給 AI 翻譯，或不顯示外語）。
function viaDictionary(text, lang, caseDef) {
  const table = { ...(common[lang] || {}), ...(caseDef?.translations?.[lang] || {}) };
  const keys = Object.keys(table).filter((k) => k && !k.startsWith('_')).sort((a, b) => b.length - a.length);
  let work = String(text);
  const picked = [];
  for (const k of keys) {
    if (!work.includes(k)) continue;
    work = work.replaceAll(k, () => { picked.push(table[k]); return `${OPEN}${picked.length - 1}${CLOSE}`; });
  }
  if (!picked.length) return null;
  if (work.replace(SENTINEL, '').replace(PUNCT, '') !== '') return null;
  const parts = [...work.matchAll(SENTINEL)].map((m) => picked[Number(m[1])]);
  const out = parts.join(lang === 'en' ? ' ' : '').replace(/\s+/g, ' ').trim();
  return out || null;
}

// 這個案例目前能用哪些語言：有人工對照表，或已連上 AI 能即時翻譯。
function langsFor(caseDef) {
  const out = ['zh'];
  for (const l of FOREIGN) if (caseDef?.translations?.[l] || llm.canTranslate()) out.push(l);
  return out;
}

async function toLang(text, lang, caseDef) {
  if (!FOREIGN.includes(lang)) return null;
  const d = viaDictionary(text, lang, caseDef);
  if (d) return { text: d, engine: 'dict' };
  const t = await llm.translate(text, lang);
  return t ? { text: t, engine: 'llm' } : null;
}

module.exports = { LANGS, FOREIGN, langsFor, toLang, viaDictionary };
