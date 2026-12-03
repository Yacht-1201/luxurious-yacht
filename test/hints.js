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
    await test('問得太模糊：標示 clarify，附一個還沒問到的方向與一句問法', async () => {
      const { id } = await begin('C01');
      const t = last(await ask(id, '怎麼了'));
      assert.equal(t.mode, 'clarify');
      assert.ok(t.nudge && t.nudge.topic && t.nudge.ask, '要有提示');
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
        const titles = new Set(def.clues.map((k) => k.pendingTitle || k.title));
        for (const h of hs) { assert.ok(titles.has(h.topic), `${c.id} 方向不是案例的待確認標題：${h.topic}`); assert.match(h.topic, /是否|為何|為什麼|是誰|能否|有無|怎麼|為什麼/, `${c.id} 方向要是疑問句：${h.topic}`); }
        for (const clue of def.clues) {
          const specifics = [...String(clue.disclosure).matchAll(/「([^」]+)」|([0-9一二三四五六七八九十百千萬]{2,}[元萬期天日%])/g)].map((m) => m[1] || m[2]);
          for (const sp of specifics) assert.ok(!text.includes(sp), `${c.id} 提示洩漏案情細節「${sp}」`);
        }
        assert.ok(hs.every((h) => Object.keys(h).sort().join() === 'ask,asks,topic'), '提示只能有 topic、ask、asks');
        // 問法必須是通用意圖庫的範例句（各案相同、不是案情），不能是案例專屬的問句
        const generic = new Set([...JSON.parse(require('node:fs').readFileSync(path.join(ROOT, 'data', 'intents.json'), 'utf8')), ...((() => { const f = path.join(ROOT, 'data', 'cases', `case-${c.id.toLowerCase()}.json`); return require('node:fs').existsSync(f) ? (JSON.parse(require('node:fs').readFileSync(f, 'utf8')).intents || []) : []; })())].flatMap((i) => i.examples || []));
        for (const h of hs) for (const q of h.asks) assert.ok(generic.has(q), `${c.id} 提示問法不是通用範例：${q}`);
        assert.ok(hs.every((h) => h.asks.length >= 1 && h.asks[0] === h.ask));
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
