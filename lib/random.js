'use strict';
// 隨機模式：從所有案例裡抽一個客戶——可能是被詐騙的人，也可能是完全正常的客人。
// 人物 = 年齡層（年輕人／中年人／長者）× 當下情緒（平緩／緊張）× 對這個案子的「投入程度」（stance）。
// 例如：年輕人碰到感情詐騙更投入（深信不疑），長者碰到同一個詐騙反而很快醒來。
// 人物設定放在 data/random-pool.json，新增人物只要加一筆。
//
// 投入程度（stance）怎麼影響對話（規則由程式決定，AI 只負責把台詞說自然）：
//   open      配合坦白：照實回答。
//   hooked    深信不疑：第一次碰到「關鍵線索」的問題會被擋回來（算「問過但客戶沒答到」）；
//             要先問出至少 2 項其他資訊，或第二次再問，才會鬆口。
//   wavering  半信半疑：照實回答，但關鍵線索會帶著猶豫的口氣。
//   sharp     警覺：被直接問「是不是詐騙」會主動說出關鍵線索，說完常說想先停手。
const fs = require('node:fs');
const path = require('node:path');
const { getCase, allCases } = require('./cases');

const pool = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'random-pool.json'), 'utf8'));
const HOOKED_FREE_AFTER = 2; // 已取得這麼多項其他資訊後，深信不疑的客戶也會鬆口

function validate() {
  const err = (m) => { throw new Error(`隨機模式資料錯誤 (random-pool.json): ${m}`); };
  const total = Object.values(pool.weights).reduce((a, b) => a + b, 0);
  if (!(total > 0)) err('weights 必須有正數');
  for (const [cat, w] of Object.entries(pool.weights)) if (!(w >= 0) || !['risk', 'normal', 'uncertain'].includes(cat)) err(`weights 無效：${cat}`);
  for (const [m, w] of Object.entries(pool.moods)) if (!(w >= 0) || !['calm', 'nervous', 'hurried'].includes(m)) err(`moods 無效：${m}`);
  for (const [k, p] of Object.entries(pool.profiles)) for (const f of ['label', 'age', 'voice']) if (!p[f]) err(`profiles.${k} 缺少 ${f}`);
  for (const [k, st] of Object.entries(pool.stances)) for (const f of ['label', 'desc']) if (!st[f]) err(`stances.${k} 缺少 ${f}`);
  for (const [cid, list] of Object.entries(pool.cases)) {
    if (!getCase(cid)) err(`案例不存在：${cid}`);
    if (!Array.isArray(list) || !list.length) err(`${cid} 需要至少一個人物`);
    for (const v of list) {
      if (!pool.profiles[v.profile]) err(`${cid} 引用了不存在的年齡層 ${v.profile}`);
      if (!pool.stances[v.stance]) err(`${cid} 引用了不存在的投入程度 ${v.stance}`);
      if (!v.who) err(`${cid} 缺少 who`);
    }
  }
  for (const group of ['resist', 'yield', 'hedge', 'awake']) {
    for (const k of Object.keys(pool.profiles)) if (!Array.isArray(pool.lines[group]?.[k]) || !pool.lines[group][k].length) err(`lines.${group}.${k} 缺少台詞`);
  }
  for (const k of Object.keys(pool.profiles)) for (const m of Object.keys(pool.moods)) {
    if (!Array.isArray(pool.lines.lead?.[k]?.[m])) err(`lines.lead.${k}.${m} 缺少台詞`);
  }
}
validate();

function pick(list, rng) { return list[Math.min(list.length - 1, Math.floor(rng() * list.length))]; }
function weighted(weights, rng) {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let r = rng() * total;
  for (const [k, w] of entries) { r -= w; if (r < 0) return k; }
  return entries[entries.length - 1][0];
}

// 抽一個客戶。rng 可注入（測試用）；mood 有指定就不抽情緒。
function draw({ rng = Math.random, mood = null, allow = null } = {}) {
  const byCat = {};
  for (const cid of Object.keys(pool.cases)) {
    const c = getCase(cid);
    if (!c || (allow && !allow(c))) continue;
    (byCat[c.category || 'risk'] ||= []).push(cid);
  }
  const weights = Object.fromEntries(Object.entries(pool.weights).filter(([cat]) => (byCat[cat] || []).length));
  if (!Object.keys(weights).length) return null; // 沒有任何題型符合條件（例如這個語言沒有版本）
  const category = weighted(weights, rng);
  const caseId = pick(byCat[category], rng);
  const v = pick(pool.cases[caseId], rng);
  return { caseId, profile: v.profile, stance: v.stance, who: v.who, persona: mood || weighted(pool.moods, rng) };
}

const pickMood = (rng = Math.random) => weighted(pool.moods, rng);
const profileOf = (key) => pool.profiles[key] || null;
const stanceOf = (key) => pool.stances[key] || pool.stances.open;

// 給畫面：外表看得到的資訊（年齡層與情緒），不含任何案情或投入程度
function appearance(session, moodLabel) {
  const p = profileOf(session.profile);
  return p ? { ageLabel: p.label, age: p.age, moodLabel } : null;
}
// 結案後才給：這位客戶的完整設定
function reveal(session, moodLabel) {
  const p = profileOf(session.profile);
  if (!p) return null;
  const st = stanceOf(session.stance);
  return { profile: p.label, age: p.age, mood: moodLabel, stance: session.stance, stanceLabel: st.label, stanceDesc: st.desc, who: session.who || null };
}

// 沒有「這個人格」的客戶時，回傳 null
function variantOf(session) {
  if (!session || !session.profile) return null;
  return { profile: session.profile, stance: session.stance || 'open', who: session.who || null };
}

const LINE_PICK = (list, n) => list[((n % list.length) + list.length) % list.length];

// 深信不疑的擋回台詞
function resistLine(variant, turnIndex) {
  return LINE_PICK(pool.lines.resist[variant.profile], turnIndex);
}

// 規則模式：把一般客戶台詞套上年齡層口吻與投入程度。只用在 mode === 'answer'。
function decorate(text, { plan, caseDef, variant, moodKey, turnIndex }) {
  if (!variant || !plan.newClues.length) return text;
  const byId = new Map(caseDef.clues.map((c) => [c.id, c]));
  const keyNow = plan.newClues.some((id) => byId.get(id)?.keyClue);
  let head = '';
  let tail = '';
  if (keyNow && variant.stance === 'hooked' && (plan.softened || []).length) head = LINE_PICK(pool.lines.yield[variant.profile], turnIndex);
  else if (keyNow && variant.stance === 'wavering') head = LINE_PICK(pool.lines.hedge[variant.profile], turnIndex);
  else if (turnIndex % 2 === 0) head = LINE_PICK(pool.lines.lead[variant.profile][moodKey === 'nervous' ? 'nervous' : 'calm'], turnIndex);
  if (keyNow && variant.stance === 'sharp') tail = LINE_PICK(pool.lines.awake[variant.profile], turnIndex);
  return `${head}${text}${tail}`;
}

// 給 AI 客戶的人物提示（取代案例原本的固定人設，其餘事實限制不變）
function promptFor(variant, caseDef) {
  if (!variant) return null;
  const p = profileOf(variant.profile);
  const st = stanceOf(variant.stance);
  return {
    who: variant.who || caseDef.persona,
    voice: p.voice,
    examples: p.examples || [],
    stance: st.llm || '',
  };
}

module.exports = {
  pool, draw, pickMood, profileOf, stanceOf, appearance, reveal, variantOf, resistLine, decorate, promptFor,
  HOOKED_FREE_AFTER, caseIds: () => Object.keys(pool.cases),
  hasPool: () => allCases().some((c) => pool.cases[c.id]),
};
