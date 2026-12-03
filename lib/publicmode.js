'use strict';
// 民眾體驗：不需要登入。內容是固定腳本（受騙對象的分支劇情）與少數幾個簡單的櫃員情境；
// 民眾的演練一律規則模式、不呼叫模型、不進任何學員或主管端統計。
const fs = require('node:fs');
const path = require('node:path');
const { getCase } = require('./cases');

const DATA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'public-scenarios.json'), 'utf8'));

function view() {
  return {
    hotline: DATA.hotline,
    universalTips: DATA.universalTips,
    tellerCases: DATA.tellerCases.map((id) => getCase(id)).filter(Boolean).map((c) => ({ id: c.id, label: c.label })),
    scenarios: DATA.scenarios,
  };
}

const allowedCase = (id) => id === 'RANDOM' || DATA.tellerCases.includes(id);

// 每日新型手法的「怎麼辦」說明：固定的編輯內容（data/public-guides.json），不呼叫模型。
// 依條目 id 指定分類；主管自己收錄的新條目，用手法類型與標題的關鍵字對應分類，對不上就用通用版。
const GUIDES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'public-guides.json'), 'utf8'));
const RULES = GUIDES.rules.map((r) => ({ category: r.category, re: new RegExp(r.match, 'i') }));

function categoryOf(item) {
  const fixed = GUIDES.items[item.id];
  if (fixed && GUIDES.categories[fixed.category]) return fixed.category;
  const text = `${item.type || ''} ${item.title || ''}`;
  const hit = RULES.find((r) => r.re.test(text));
  return hit && GUIDES.categories[hit.category] ? hit.category : 'generic';
}

function guideFor(item) {
  const key = categoryOf(item);
  const cat = key === 'generic' ? GUIDES.generic : GUIDES.categories[key];
  const fixed = GUIDES.items[item.id] || {};
  const sc = DATA.scenarios.find((x) => x.id === cat.experience);
  return {
    key,
    name: cat.name,
    oneLine: fixed.oneLine || cat.oneLine,
    caseNote: fixed.caseNote || '',
    how: cat.how,
    signs: cat.signs,
    who: cat.who,
    prevent: cat.prevent,
    urgent: cat.urgent,
    next: cat.next,
    family: cat.family,
    myth: cat.myth,
    experience: sc ? { id: sc.id, title: sc.title } : null,
    help: GUIDES.help,
  };
}

module.exports = { view, allowedCase, guideFor, categoryOf };
