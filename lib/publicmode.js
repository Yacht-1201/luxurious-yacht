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

module.exports = { view, allowedCase };
