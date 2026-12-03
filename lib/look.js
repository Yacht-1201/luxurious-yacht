'use strict';
// 櫃台畫面上「這位客戶長什麼樣子」：只回傳外表（年齡層、性別、小孩同行、外觀亂數種子）。
// 一般案例從案例的人物描述判讀；隨機客戶從抽到的人物描述判讀。
// 外表本來就是櫃員看得到的資訊，這裡不回傳任何案情或態度。
const BANDS = ['youth', 'middle', 'senior'];

function hashSeed(text) {
  let h = 2166136261;
  for (const ch of String(text || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 2147483647;
}
const bandOfAge = (age) => (age < 33 ? 'youth' : age < 58 ? 'middle' : 'senior');

function lookOf(session, caseDef, profileBand) {
  const text = session && session.random ? (session.who || '') : ((caseDef && caseDef.persona) || '');
  const seed = hashSeed(session && session.id);
  const m = /(\d{2})\s*歲/.exec(text);
  let band = m ? bandOfAge(Number(m[1])) : (BANDS.includes(profileBand) ? profileBand : 'middle');
  if (!m && /退休|長輩|阿嬤|阿公|奶奶|爺爺/.test(text)) band = 'senior';
  let gender = /女|媽媽|太太|小姐|阿嬤|奶奶/.test(text) ? 'f' : /男|先生|老闆|爸爸|阿公|爺爺/.test(text) ? 'm' : null;
  if (!gender) gender = seed % 2 ? 'f' : 'm';
  return { band, gender, child: /帶著小孩|帶小孩|帶著孩子/.test(text), seed };
}
module.exports = { lookOf, hashSeed };
