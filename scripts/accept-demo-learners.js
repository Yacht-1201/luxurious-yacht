#!/usr/bin/env node
'use strict';
// 可重複執行的驗收腳本：對「50 位示範學員」中還沒有任何演練紀錄的人，各跑一局有問答的演練，
// 再從原局開同案訂正（重練分支），最後從主管頁（/api/team）核對每位的首做與訂正是否成對，並確認示範資料仍被「只看真實學員」排除。
// 沿用既有學員 ID 與分班；已經有紀錄的人一律跳過，所以重複執行是安全的。
//
// 用法（對線上版）：
//   BASE=https://huananhack.onrender.com SUP_ID=s1 SUP_PIN=<主管PIN> node scripts/accept-demo-learners.js
// 本機：BASE=http://localhost:3000 node scripts/accept-demo-learners.js
// 選項：CASE_ID=<案例 id>（預設用第一個案例）、DRY=1（只列出會處理的人，不建立任何紀錄）
const NAMES = new Set(Object.values(require('../lib/synthetic-names')));
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const SUP = { ...(process.env.SUP_ID ? { 'x-supervisor': process.env.SUP_ID } : {}), ...(process.env.SUP_PIN ? { 'x-supervisor-pin': process.env.SUP_PIN } : {}) };
const GOOD = ['現在有沒有人在電話裡指示你操作這筆轉帳？', '為什麼一定要今天轉？有沒有人要求你不要告訴別人？', '收款帳戶的戶名你認識嗎？帳號是從哪裡來的？'];
const WHY = '收款人和用途目前都沒有佐證，資料不足、尚未確認，先暫停並補查，下一步請主管協助確認並記錄。';
const REVIEW = '收款人身分、款項用途、可核對的資料';

async function api(method, p, body, headers = {}) {
  const r = await fetch(`${BASE}/api${p}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = text; }
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${typeof j === 'string' ? j.slice(0, 120) : j.error || ''}`);
  return j;
}
const team = () => api('GET', '/team?scope=all', null, SUP);
const isDemoRow = (l) => NAMES.has(l.name) || /曲線驗收\d{1,2}$/.test(l.name);

(async () => {
  const caseId = process.env.CASE_ID || (await api('GET', '/cases'))[0].id;
  const rows = (await team()).learners.filter(isDemoRow);
  if (!rows.length) throw new Error('主管頁找不到示範學員（姓名不在對照表內，或主管身分／PIN 不對）。');
  const todo = rows.filter((l) => !l.attempts);
  console.log(`示範學員 ${rows.length} 位；已有紀錄、跳過 ${rows.length - todo.length} 位；這次處理 ${todo.length} 位（案例 ${caseId}）`);
  if (process.env.DRY) { for (const l of todo) console.log(`  - ${l.name}（${l.group || '其他'}）`); return; }

  const failed = [];
  for (const l of todo) {
    try {
      const s = await api('POST', '/sessions', { caseId, learnerId: l.id });
      await api('POST', `/sessions/${s.id}/ask`, { text: GOOD[0] });
      await api('POST', `/sessions/${s.id}/decision`, { choice: 'pause', rationale: WHY, review: REVIEW });
      const parent = await api('GET', `/sessions/${s.id}`);
      const br = await api('POST', `/sessions/${s.id}/branch`, { turnId: parent.turns[0].id });
      for (const q of GOOD) await api('POST', `/sessions/${br.id}/ask`, { text: q });
      await api('POST', `/sessions/${br.id}/decision`, { choice: 'pause', rationale: WHY, review: REVIEW });
      console.log(`  ✓ ${l.name}`);
    } catch (e) { failed.push(l.name); console.log(`  ✗ ${l.name}：${e.message}`); }
  }

  // 從主管頁核對：每位示範學員的首做與訂正是否成對
  console.log('\n核對（主管頁）：');
  const after = (await team()).learners.filter(isDemoRow);
  let bad = 0;
  for (const l of after) {
    const sum = await api('GET', `/team/${l.id}`, null, SUP);
    const pairs = sum.correctionPairs || [];
    const main = l.count; // 正式（非重練）次數
    const ok = main >= 1 && l.retries >= 1 && pairs.length >= l.retries && pairs.every((c) => c.parentId);
    if (!ok) { bad += 1; console.log(`  ✗ ${l.name}：首做 ${main}、訂正 ${l.retries}、成對 ${pairs.length}`); }
  }
  console.log(`  ${after.length - bad}／${after.length} 位首做與訂正成對${bad ? `（${bad} 位不成對）` : ''}`);

  // 示範資料必須被「只看真實學員」排除
  const leak = [];
  for (const u of ['/growth', '/effect']) {
    const rs = (await api('GET', `${u}?scope=all&demo=exclude`, null, SUP)).learners || [];
    leak.push(...rs.filter(isDemoRow).map((l) => `${u}:${l.name}`));
  }
  const csv = await (await fetch(`${BASE}/api/export/learners?scope=all&demo=exclude`, { headers: SUP })).text();
  for (const n of NAMES) if (csv.includes(n)) leak.push(`csv:${n}`);
  console.log(leak.length ? `  ✗ 示範學員出現在「只看真實學員」：${leak.slice(0, 5).join('、')}…` : '  ✓ 「只看真實學員」已排除所有示範學員（能力成長、成效估算、CSV）');
  if (failed.length || bad || leak.length) process.exitCode = 1;
})().catch((e) => { console.error('驗收腳本失敗：' + e.message); process.exit(1); });
