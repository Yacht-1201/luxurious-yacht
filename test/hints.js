'use strict';
// 卡住時的具體提示：客戶沒能回答（太模糊／問到案情之外）時，給「還沒問到的方向＋一句問法」；
// 提示不能洩漏案情事實。規則模擬模式，不連網、不用 AWS。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PORT = 3437;
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

(async () => {
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `hint-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  const begin = async (caseId) => (await call('POST', '/sessions', { caseId })).j;
  const ask = async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j.session; };
  const last = (s) => s.turns[s.turns.length - 1];

  try {
    await test('問得太模糊：標示 clarify，只附一個還沒問到的方向（不附現成問法）', async () => {
      const { id } = await begin('C01');
      const t = last(await ask(id, '怎麼了'));
      assert.equal(t.mode, 'clarify');
      assert.ok(t.nudge && t.nudge.topic, '要有提示');
      assert.deepEqual(Object.keys(t.nudge), ['topic'], '提示只給方向，不給現成問法');
    });
    await test('照提示框的方向原文問（含「請問…嗎？」），每個案例的每個方向都一定算問到、從提示框消失', async () => {
      const list = (await call('GET', '/cases')).j; const ids = (list.cases || list).map((c) => c.id);
      assert.ok(ids.length >= 13, `案例太少：${ids.length}`);
      const stuck = []; let total = 0;
      for (const cid of ids) {
        let s = await begin(cid); const asked = new Set();
        for (let i = 0; i < 12; i++) {
          const topic = (s.hints || []).map((h) => h.topic).find((t) => !asked.has(t));
          if (!topic) break;
          asked.add(topic); total++;
          s = await ask(s.id, i % 2 ? `請問${topic}嗎？` : topic);
          if ((s.hints || []).some((h) => h.topic === topic)) stuck.push(`${cid}：${topic}`);
        }
      }
      assert.ok(total >= 60, `只測了 ${total} 個方向`);
      assert.deepEqual(stuck, [], `貼上方向卻沒算問到：\n${stuck.join('\n')}`);
    });
    await test('提示會看客戶說過的話：開場已講完的不再提示、只講表面的改成往深一層問；開局至少 3 個方向', async () => {
      const { getCase } = require('../lib/cases');
      const list = (await call('GET', '/cases')).j; const ids = (list.cases || list).map((c) => c.id);
      const few = [];
      for (const cid of ids) {
        const s = await begin(cid); const topics = (s.hints || []).map((h) => h.topic);
        if (topics.length < Math.min(3, getCase(cid).clues.length)) few.push(`${cid}（${topics.length} 個）`);
        for (const c of getCase(cid).clues) {
          const full = (c.said && c.said.full) || [];
          if (full.some((w) => getCase(cid).opening.includes(w))) assert.ok(!topics.includes(c.pendingTitle || c.title), `${cid} 開場已講完「${c.title}」卻還在提示`);
        }
      }
      assert.deepEqual(few, [], `開局提示太少：${few.join('、')}`);
      const c10 = (await begin('C10')).hints.map((h) => h.topic);
      assert.ok(!c10.includes('匯款用途為何'), `C10 開場已說是頭期款：${c10.join('｜')}`);
      const c02 = (await begin('C02')).hints.map((h) => h.topic);
      assert.ok(c02.includes('用途的細節：錢匯過去之後會怎麼樣') && !c02.includes('匯款用途為何'), `C02 開場只說「投資」，要改成追問細節：${c02.join('｜')}`);
      const c01 = (await begin('C01')).hints.map((h) => h.topic);
      assert.ok(c01.includes('匯款用途為何'), 'C01 開場沒說用途，維持原本的提示');
    });
    await test('每個案例、每個處置結案後都有「你的決定帶來的結局」，好壞依案例類型而定', async () => {
      const { getCase } = require('../lib/cases');
      const list = (await call('GET', '/cases')).j; const ids = (list.cases || list).map((c) => c.id);
      const expect = { risk: { continue: 'bad', pause: 'good', police: 'good' }, normal: { continue: 'good', pause: 'warn', police: 'warn' }, uncertain: { continue: 'warn', pause: 'good', police: 'warn' } };
      const wrong = [];
      for (const cid of ids) {
        const kind = getCase(cid).category;
        for (const choice of ['continue', 'pause', 'police']) {
          const s = await begin(cid);
          await ask(s.id, '請問這筆錢是做什麼用的？');
          const body = { choice, rationale: '依目前問到的資訊做判斷。' }; if (choice === 'pause') body.review = '收款人身分與可核對的資料';
          const r = await call('POST', `/sessions/${s.id}/decision`, body);
          const am = r.j.feedback && r.j.feedback.aftermath;
          if (!am || !am.steps || !am.steps.length || !am.ending) { wrong.push(`${cid}/${choice} 沒有結局`); continue; }
          if (expect[kind] && am.tone !== expect[kind][choice]) wrong.push(`${cid}（${kind}）/${choice} 是 ${am.tone}，應為 ${expect[kind][choice]}`);
        }
      }
      assert.deepEqual(wrong, []);
    });
    await test('問到案情之外：標示 fallback，連續卡住時換不同方向', async () => {
      const { id } = await begin('C01');
      const a = last(await ask(id, '你今天有吃飯嗎')); const b = last(await ask(id, '你最喜歡什麼顏色'));
      assert.equal(a.mode, 'fallback'); assert.equal(b.mode, 'fallback');
      assert.notEqual(a.nudge.topic, b.nudge.topic);
    });
    await test('客戶有回答時不附提示', async () => {
      const { id } = await begin('C01');
      const t = last(await ask(id, '收款人是誰？'));
      assert.equal(t.mode, 'answer'); assert.equal(t.nudge, null);
    });
    await test('提示只列「還沒取得」的方向：問過的不會再出現', async () => {
      const { id } = await begin('C01');
      const s0 = (await call('GET', `/sessions/${id}`)).j;
      const before = (s0.session || s0).hints.map((h) => h.topic);
      const s1 = await ask(id, '現在有沒有人指示你操作？');
      assert.ok(s1.hints.length < before.length, '取得線索後，待問方向要減少');
      const got = s1.obtained.map((o) => o.title);
      assert.ok(!s1.hints.some((h) => got.includes(h.topic)));
    });
    await test('每個案例的提示都不含案情事實（客戶揭露內容的關鍵字詞）', async () => {
      const list = (await call('GET', '/cases')).j; const cases = list.cases || list;
      assert.ok(cases.length >= 13);
      for (const c of cases) {
        const { id, hints } = await begin(c.id);
        const full = (await call('GET', `/sessions/${id}`)).j; const hs = (full.session || full).hints || hints;
        assert.ok(hs.length >= 1, `${c.id} 要有提示`);
        const text = JSON.stringify(hs.map((h) => h.topic));
        // 方向必須是案例自己寫好的「待確認事項」標題（疑問句，不含答案）；案情中的具體名稱與數字也不能出現在提示裡
        const file = path.join(ROOT, 'data', 'cases', `case-${c.id.toLowerCase()}.json`);
        if (!require('node:fs').existsSync(file)) continue; // 種子案例沒有獨立檔案，只做上面的通用檢查
        const def = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
        const titles = new Set(def.clues.flatMap((k) => [k.pendingTitle || k.title, k.said && k.said.deeper].filter(Boolean)));
        for (const h of hs) { assert.ok(titles.has(h.topic), `${c.id} 方向不是案例的待確認標題：${h.topic}`); assert.match(h.topic, /是否|為何|為什麼|是誰|能否|有無|怎麼|為什麼/, `${c.id} 方向要是疑問句：${h.topic}`); }
        for (const clue of def.clues) {
          const specifics = [...String(clue.disclosure).matchAll(/「([^」]+)」|([0-9一二三四五六七八九十百千萬]{2,}[元萬期天日%])/g)].map((m) => m[1] || m[2]);
          for (const sp of specifics) assert.ok(!text.includes(sp), `${c.id} 提示洩漏案情細節「${sp}」`);
        }
        assert.ok(hs.every((h) => Object.keys(h).join() === 'topic'), '提示只能有 topic：只給大方向，不給現成問法');
      }
    });
    await test('結案後不再給提示', async () => {
      const { id } = await begin('C01');
      await ask(id, '收款人是誰？');
      const r = await call('POST', `/sessions/${id}/decision`, { choice: 'pause', rationale: '客戶自述有人指示，先暫停並請主管確認，資料尚未核對。', review: '核對收款人身分、用途與可核對的資料' });
      assert.equal(r.s, 200, JSON.stringify(r.j));
      const full = (await call('GET', `/sessions/${id}`)).j;
      assert.deepEqual((full.session || full).hints, []);
    });
  } finally { child.kill(); }
  console.log(failed.length ? `\n失敗 ${failed.length} 項：${failed.join('、')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
