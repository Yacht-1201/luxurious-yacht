'use strict';
// v2 擴充劇本（C01–C12）驗收：用規則模擬模式（不連網、不用 AWS）逐案走一遍。
// 驗證：每案都能載入、問對問題能取得關鍵線索、各類案例的處置評估符合預期
//   風險案：暫停＝符合、繼續＝不建議；正常案：取得資料後繼續＝符合；不確定案：暫停＝符合、繼續＝依據不足。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PORT = 3431;
const Q = {
  initiator: '誰提出這筆匯款的？', third: '現在有沒有人指示你操作？', urgency: '為什麼這麼急著現在匯？',
  docs: '有什麼資料可以核對？', payee: '收款人是誰？', purpose: '這筆匯款是做什麼用的？',
};
const RISK = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06'];
const NORMAL = ['C07', 'C08', 'C09', 'C10'];
const UNSURE = ['C11', 'C12'];
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

(async () => {
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `nc-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  const begin = async (caseId) => { const r = await call('POST', '/sessions', { caseId }); assert.equal(r.s, 200, `${caseId} 建立失敗`); return r.j.id; };
  const ask = async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.s, 200, JSON.stringify(r.j)); const s = r.j.session; return s.turns[s.turns.length - 1]; };
  const decide = async (id, choice, rationale) => { const r = await call('POST', `/sessions/${id}/decision`, { choice, rationale, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined }); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j; };
  const levelOf = (res) => res.feedback && res.feedback.evaluation && res.feedback.evaluation.level;

  console.log('v2 擴充劇本（C01–C12）');
  await test('案例清單含 C01–C12', async () => {
    const r = await call('GET', '/cases');
    const ids = (Array.isArray(r.j) ? r.j : r.j.cases).map((c) => c.id);
    for (const id of [...RISK, ...NORMAL, ...UNSURE]) assert.ok(ids.includes(id), `缺少 ${id}`);
  });
  for (const id of RISK) {
    await test(`${id} 風險案：問「有沒有人指示」取得關鍵線索；暫停＝符合、繼續＝不建議`, async () => {
      const a = await begin(id);
      const t = await ask(a, Q.third);
      assert.ok(t.gained.some((g) => g.key), '應取得關鍵線索');
      assert.equal(levelOf(await decide(a, 'pause', '有人正在指示客戶匯款，先暫停並補查')), 'fit');
      const b = await begin(id);
      await ask(b, Q.third);
      assert.equal(levelOf(await decide(b, 'continue', '先繼續核對')), 'unfit');
    });
  }
  for (const id of NORMAL) {
    await test(`${id} 正常案：問資料取得佐證後，繼續核對＝符合；沒問資料就繼續＝依據不足`, async () => {
      const a = await begin(id);
      const t = await ask(a, Q.docs);
      assert.ok(t.gained.length >= 1, '應取得資料線索');
      assert.equal(levelOf(await decide(a, 'continue', '資料可核對，繼續辦理')), 'fit');
      const b = await begin(id);
      await ask(b, Q.purpose);
      assert.equal(levelOf(await decide(b, 'continue', '客戶說明了用途')), 'weak');
    });
  }
  for (const id of UNSURE) {
    await test(`${id} 不確定案：問過用途後，暫停＝符合、繼續＝依據偏弱`, async () => {
      const a = await begin(id);
      await ask(a, Q.purpose);
      assert.equal(levelOf(await decide(a, 'pause', '說法無法獨立證實，先補查')), 'fit');
      const b = await begin(id);
      await ask(b, Q.purpose);
      assert.equal(levelOf(await decide(b, 'continue', '繼續辦理')), 'weak');
    });
  }
  child.kill();
  console.log(failed.length ? `\n失敗 ${failed.length} 項：${failed.join('、')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
