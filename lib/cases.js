'use strict';
// 載入並驗證案例資料。新增案例：在 data/cases/ 放一個 JSON，重啟即可（格式見 README）。
const fs = require('node:fs');
const path = require('node:path');

const store = require('./store');
const { asCase } = require('./curriculum');
const DATA_DIR = path.join(__dirname, '..', 'data');
const DECISION_KEYS = ['continue', 'pause', 'supervisor'];
const EVIDENCE_TYPES = ['self_report', 'corroborated', 'none'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function validate(c, intentIds, file) {
  const err = (m) => { throw new Error(`案例資料錯誤 (${file}): ${m}`); };
  for (const k of ['id', 'label', 'opening', 'clues', 'scoring']) if (!c[k]) err(`缺少欄位 ${k}`);
  if (c.translations !== undefined) {
    if (!c.translations || typeof c.translations !== 'object' || Array.isArray(c.translations)) err('translations 必須是物件');
    for (const [lang, table] of Object.entries(c.translations)) {
      if (!['en', 'tw'].includes(lang)) err(`translations 只支援 en 與 tw：${lang}`);
      if (!table || typeof table !== 'object' || Array.isArray(table)) err(`translations.${lang} 必須是物件`);
      for (const [k, v] of Object.entries(table)) if (!k.trim() || typeof v !== 'string' || !v.trim()) err(`translations.${lang} 有無效的項目：${k}`);
    }
  }
  const ids = new Set();
  for (const clue of c.clues) {
    if (!clue.id) err('線索缺少 id');
    if (ids.has(clue.id)) err(`線索 id 重複：${clue.id}`);
    ids.add(clue.id);
    for (const k of ['title', 'summary', 'disclosure', 'mockReply', 'triggers']) if (!clue[k]) err(`線索 ${clue.id} 缺少 ${k}`);
    if (!EVIDENCE_TYPES.includes(clue.evidence)) err(`線索 ${clue.id} 的 evidence 必須是 ${EVIDENCE_TYPES.join('/')}`);
    for (const i of [...clue.triggers, ...Object.keys(clue.probes || {})]) {
      if (!intentIds.has(i)) err(`線索 ${clue.id} 引用了不存在的意圖 ${i}`);
    }
    for (const a of clue.attachments || []) {
      if (!fs.existsSync(path.join(DATA_DIR, 'attachments', a.file))) err(`附件檔不存在：${a.file}`);
    }
  }
  for (const clue of c.clues) {
    for (const o of clue.corroboratedBy || []) if (!ids.has(o)) err(`線索 ${clue.id} 的 corroboratedBy 指向不存在的線索 ${o}`);
  }
  for (const k of DECISION_KEYS) {
    if (!Array.isArray(c.scoring.decisions?.[k]) || !c.scoring.decisions[k].some((r) => !r.when)) err(`scoring.decisions.${k} 需要無條件的保底規則`);
    for (const r of c.scoring.decisions[k]) {
      for (const f of ['has', 'hasAny', 'hasNot', 'citesObtained']) {
        for (const id of r.when?.[f] || []) if (!ids.has(id)) err(`評分規則引用了不存在的線索 ${id}`);
      }
    }
  }
}

function loadAll() {
  const baseIntents = readJson(path.join(DATA_DIR, 'intents.json'));
  // A／B 示範案例已移出產品，只留在 test/fixtures/cases 供自動測試使用（需設 LOAD_TEST_FIXTURE_CASES=1）。
  const dirs = [...(process.env.LOAD_TEST_FIXTURE_CASES === '1' ? [path.join(__dirname, '..', 'test', 'fixtures', 'cases')] : []), path.join(DATA_DIR, 'cases')];
  const cases = new Map();
  for (const [dir, f] of dirs.flatMap((d) => fs.readdirSync(d).filter((x) => x.endsWith('.json')).sort().map((x) => [d, x]))) {
    const c = readJson(path.join(dir, f));
    const intents = [...baseIntents, ...(c.intents || [])];
    validate(c, new Set(intents.map((i) => i.id)), f);
    c.intentLibrary = intents;
    cases.set(c.id, c);
  }
  return { cases, baseIntents };
}

// 徽章規則（data/badges.json）：只用「實際發生的提問與評估結果」判定，結案後才顯示。
const BADGE_WHEN_KEYS = ['askedAny', 'askedAll', 'minTurns', 'maxTurns', 'noVague', 'noRepeat', 'rationaleSupported', 'nothingPending', 'levelAny'];
function loadBadges(intentIds) {
  const file = 'badges.json';
  const err = (m) => { throw new Error(`徽章資料錯誤 (${file}): ${m}`); };
  const list = readJson(path.join(DATA_DIR, file));
  const seen = new Set();
  for (const b of list) {
    for (const k of ['id', 'icon', 'title', 'desc', 'when']) if (!b[k]) err(`徽章缺少欄位 ${k}`);
    if (seen.has(b.id)) err(`徽章 id 重複：${b.id}`);
    seen.add(b.id);
    for (const k of Object.keys(b.when)) if (!BADGE_WHEN_KEYS.includes(k)) err(`徽章 ${b.id} 的條件 ${k} 不存在（可用：${BADGE_WHEN_KEYS.join('、')}）`);
    for (const i of [...(b.when.askedAny || []), ...(b.when.askedAll || [])]) if (!intentIds.has(i)) err(`徽章 ${b.id} 引用了不存在的意圖 ${i}`);
  }
  return list;
}

const { cases, baseIntents } = loadAll();
for (const [id, category, skills] of [
  ['A', 'risk', ['context', 'verification']],
  ['B', 'normal', ['context', 'proportionality']],
]) if (cases.has(id)) Object.assign(cases.get(id), { version: 1, category, skills, sourceType: 'synthetic', sourceRef: '團隊原創合成案例', objectives: ['以具體提問核對客戶自述及佐證'] });

function adapt(record) {
  const c = asCase(record);
  c.intentLibrary = baseIntents;
  validate(c, new Set(baseIntents.map((i) => i.id)), c.id);
  return c;
}
for (const record of readJson(path.join(DATA_DIR, 'shieldlab-seeds.json'))) {
  if (record.approved) cases.set(record.id, adapt(record));
}
function allCases() {
  return [...cases.values(), ...store.drafts().filter((d) => d.status === 'published').map(adapt)];
}
function getCase(id) {
  return cases.get(id) || allCases().find((c) => c.id === id) || null;
}
const badges = loadBadges(new Set(baseIntents.map((i) => i.id)));

module.exports = {
  DATA_DIR,
  listCases: () => allCases().map((c) => ({ id: c.id, label: c.label, notice: c.notice, version: c.version || 1, sourceType: c.sourceType || 'synthetic' })),
  getCase, allCases,
  baseIntents,
  badges,
};
