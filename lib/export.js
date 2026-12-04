'use strict';
// CSV 匯出（給評審或主管用 Excel 打開）：學員彙總、逐次演練、前後測。
// 數字全部來自演練紀錄；示範（虛構）學員一律標示「示範」，避免被當成真實成效。
const store = require('./store');
const { history } = require('./history');
const { allCases } = require('./cases');
const { RUBRIC } = require('./coach');
const team = require('./team');
const { effect } = require('./effect');

// 以 = + - @ 開頭的文字，Excel 會當成公式執行（CSV 注入）；前面補單引號讓它只是文字
function cell(v) {
  if (v == null) return '';
  let t = typeof v === 'number' ? String(v) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
// BOM 讓 Excel 正確辨識 UTF-8 中文
const toCsv = (header, rows) => `﻿${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
const when = (t) => (t ? new Date(t).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16) : '');
const kind = (l) => (l.demo ? '示範' : '真實');
const pct = (r) => (r == null ? '' : Math.round(r * 100));

function learnersCsv(sup, scope, demo) {
  const h = history();
  const totalCases = allCases().length;
  const rows = team.pick(sup, scope, demo).map((l) => {
    const st = team.statsOf(h.sessions.filter((x) => x.learnerId === l.id), totalCases);
    const c = st.corrections;
    return [l.name, l.group, team.ownerName(l) || '未分班', kind(l), st.count, st.retries, c ? c.avgGain : '', c ? c.last.to : '', st.average, st.best, st.last, st.delta, st.passRate, st.keyRate,
      ...RUBRIC.map((r) => pct(st.abilities.find((a) => a.key === r.key)?.ratio)), st.weakest ? st.weakest.label : '', st.statusLabel, `${st.coverage.done}/${st.coverage.total}`, when(st.lastAt)];
  });
  return toCsv(['學員', '組別', '班級（主管）', '資料類型', '正式演練次數', '重練（訂正）次數', '訂正平均進步（分）', '最近一次訂正後分數', '平均分', '最高分', '最近一次分數', '進步（近期減起始）', '合格率%（65分以上）', '關鍵資訊取得率%',
    ...RUBRIC.map((r) => `${r.label}達成%`), '最弱能力', '狀態', '案例覆蓋', '最近練習時間'], rows);
}

function sessionsCsv(sup, scope, demo) {
  const picked = team.pick(sup, scope, demo);
  const byId = new Map(picked.map((l) => [l.id, l]));
  const all = history().sessions;
  const scoreOf = new Map(all.map((x) => [x.id, x.score]));
  const rows = all.filter((x) => byId.has(x.learnerId)).map((x) => {
    const l = byId.get(x.learnerId);
    const from = x.retry && scoreOf.has(x.branchOf) ? scoreOf.get(x.branchOf) : '';
    return [l.name, team.ownerName(l) || '未分班', kind(l), when(x.at), x.label, x.score, x.levelLabel, x.turns, x.keyGot, x.keyTotal, x.retry ? '重練（訂正）' : '正式', from, from === '' ? '' : x.score - from];
  });
  return toCsv(['學員', '班級（主管）', '資料類型', '時間', '案例', '分數', '評等', '提問輪數', '取得關鍵資訊', '關鍵資訊總數', '類型', '原次分數（重練列才有）', '與原次分數差'], rows);
}

function effectCsv(sup, scope, demo) {
  const e = effect(sup, scope, demo);
  const rows = e.learners.map((l) => [l.name, l.className || '未分班', l.demo ? '示範' : '真實', l.attempts, l.pre, l.post, l.diff, l.preCase, l.postCase, l.sameCase ? '同案例' : '不同案例']);
  return toCsv(['學員', '班級（主管）', '資料類型', '正式演練次數', '第一次分數（前測）', '最近一次分數（後測）', '分數差', '第一次案例', '最近一次案例', '案例是否相同'], rows);
}

const KINDS = { learners: learnersCsv, sessions: sessionsCsv, effect: effectCsv };
module.exports = { KINDS, cell, toCsv, store };
