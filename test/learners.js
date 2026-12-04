'use strict';
// 學員系統驗收：A／B 已移出產品、學員登入、成績歸屬、主管總覽、個人報告、重練不計入平均、主管 PIN。
// 注意：這支測試「不」載入 test fixture 案例，驗證預設產品只有 C01–C13 和 S01–S06。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

async function boot(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `ln-${port}-${Date.now()}.json`), ...extra };
  delete env.LOAD_TEST_FIXTURE_CASES;
  const child = spawn('node', ['server.js'], { cwd: ROOT, env });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b, headers = {}) => {
    const r = await fetch(`http://localhost:${port}/api${p}`, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), ...headers }, body: b ? JSON.stringify(b) : undefined });
    return { s: r.status, j: await r.json() };
  };
  return { child, call, file: env.SESSIONS_FILE };
}

(async () => {
  const { child, call, file } = await boot(3433);
  const play = async (learnerId, caseId, choice, why, questions = ['現在有沒有人指示你操作？']) => {
    const s = (await call('POST', '/sessions', { caseId, learnerId })).j;
    for (const q of questions) await call('POST', `/sessions/${s.id}/ask`, { text: q });
    const d = await call('POST', `/sessions/${s.id}/decision`, { choice, rationale: why, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined });
    assert.equal(d.s, 200, JSON.stringify(d.j));
    return s.id;
  };

  console.log('學員系統');
  await test('預設產品已沒有 A／B 示範案例，只剩 C01–C13 與 S01–S06', async () => {
    const ids = (await call('GET', '/cases')).j.map((c) => c.id);
    assert.ok(!ids.includes('A') && !ids.includes('B'));
    assert.equal(ids.length, 19);
    assert.equal((await call('POST', '/sessions', { caseId: 'A' })).s, 404);
  });
  let amy; let ben;
  await test('學員登入：同名同組別是同一人、不同組別是不同人；姓名驗證', async () => {
    amy = (await call('POST', '/learners', { name: '王小美', group: '板橋分行' })).j;
    const again = (await call('POST', '/learners', { name: ' 王小美 ', group: '板橋分行' })).j;
    assert.equal(again.id, amy.id);
    const other = (await call('POST', '/learners', { name: '王小美', group: '樹林分行' })).j;
    assert.notEqual(other.id, amy.id);
    ben = (await call('POST', '/learners', { name: '陳大文' })).j;
    assert.equal((await call('POST', '/learners', { name: '   ' })).s, 400);
    assert.equal((await call('POST', '/learners', { name: 'x'.repeat(21) })).s, 400);
  });
  await test('不存在的學員不能開始演練', async () => {
    assert.equal((await call('POST', '/sessions', { caseId: 'C01', learnerId: 'nope' })).s, 404);
  });
  let ids;
  await test('成績歸屬：每位學員只看到自己的紀錄與平均', async () => {
    ids = [
      await play(amy.id, 'C01', 'pause', '有人指示客戶匯款，先暫停並補查，使用官方管道核對'),
      await play(amy.id, 'C07', 'continue', '資料相符，繼續辦理', ['有什麼資料可以核對？']),
      await play(ben.id, 'C01', 'continue', '先繼續核對這一筆'),
    ];
    const a = (await call('GET', `/learners/${amy.id}/summary`)).j;
    const b = (await call('GET', `/learners/${ben.id}/summary`)).j;
    assert.equal(a.count, 2); assert.equal(b.count, 1);
    assert.equal(a.sessions.length, 2);
    assert.ok(a.average > b.average, `美 ${a.average} 應高於文 ${b.average}`);
    assert.equal(a.teamAbilities, undefined, '學員自看不應含全體資料');
    assert.equal(a.coverage.done, 2);
    assert.ok(a.passRate >= 0 && a.passRate <= 100);
    assert.equal(a.abilities.length, 5);
  });
  await test('主管總覽：列出每位學員的次數、平均、走勢、最弱能力與狀態；沒練習的標為尚未練習', async () => {
    const t = (await call('GET', '/team')).j;
    const row = (id) => t.learners.find((l) => l.id === id);
    assert.equal(row(amy.id).count, 2);
    assert.equal(row(ben.id).count, 1);
    assert.equal(row(ben.id).status, 'few');
    assert.equal(t.learners.filter((l) => l.status === 'none').length, 1);
    assert.equal(t.team.count, 3);
    assert.ok(row(amy.id).trend.length === 2);
    assert.ok(row(amy.id).weakest && row(amy.id).weakest.label);
    assert.equal(t.unassigned, 0);
  });
  await test('個人報告（主管）含全體平均供對照；未知學員 404', async () => {
    const d = (await call('GET', `/team/${amy.id}`)).j;
    assert.equal(d.teamAbilities.length, 5);
    assert.equal(d.learner.name, '王小美');
    assert.equal((await call('GET', '/team/zzz')).s, 404);
  });
  await test('沒指定學員的演練只計入「未指定」，不混進任何人的成績', async () => {
    await play(undefined, 'C02', 'pause', '先暫停並補查這筆匯款');
    const t = (await call('GET', '/team')).j;
    assert.equal(t.unassigned, 1);
    assert.equal(t.team.count, 3);
  });
  await test('重練分支繼承學員、只計次數不計入平均', async () => {
    const b = (await call('POST', `/sessions/${ids[0]}/branch`, { turnId: 'END' })).j;
    await call('POST', `/sessions/${b.id}/ask`, { text: '這筆匯款是做什麼用的？' });
    const d = await call('POST', `/sessions/${b.id}/decision`, { choice: 'pause', rationale: '先暫停並補查確認用途', review: '核對收款人身分、用途與可核對的資料' });
    assert.equal(d.s, 200, JSON.stringify(d.j));
    const a = (await call('GET', `/learners/${amy.id}/summary`)).j;
    assert.equal(a.count, 2, '重練不計入正式次數');
    assert.equal(a.retries, 1);
    assert.equal(a.attempts, 3);
  });
  await test('主管看得到訂正：是否訂正、原次→訂正後分數與差（總覽、個人頁、逐次紀錄）', async () => {
    const sum = (await call('GET', `/learners/${amy.id}/summary`)).j;
    const c = sum.corrections;
    assert.ok(c, '有訂正統計');
    assert.equal(c.count, 1);
    const pair = sum.correctionPairs[0];
    assert.equal(pair.parentId, ids[0]);
    assert.equal(pair.gain, pair.to - pair.from);
    assert.equal(c.last.from, pair.from); assert.equal(c.last.to, pair.to); assert.equal(c.avgGain, pair.gain);
    assert.equal(c.improved + c.same + c.worse, 1);
    const retryRow = sum.sessions.find((x) => x.retry);
    assert.equal(retryRow.correction.from, pair.from, '重練那一列標出原次分數');
    const origRow = sum.sessions.find((x) => x.id === ids[0]);
    assert.equal(origRow.corrected.count, 1); assert.equal(origRow.corrected.to, pair.to, '被訂正過的原次標出訂正後分數');
    assert.equal(sum.sessions.find((x) => x.id === ids[1]).corrected, null, '沒重練的案例不標訂正');
    const ov = (await call('GET', '/team')).j;
    const me = ov.learners.find((l) => l.id === amy.id);
    assert.equal(me.corrections.count, 1);
    assert.equal(ov.learners.find((l) => l.id === ben.id).corrections, null, '沒重練的學員 corrections 為 null');
    const csv = await (await fetch(`http://localhost:3433/api/export/sessions`)).text();
    assert.ok(csv.includes('重練（訂正）') && csv.includes('原次分數'), '逐次 CSV 有訂正欄位');
    const lcsv = await (await fetch(`http://localhost:3433/api/export/learners`)).text();
    assert.ok(lcsv.includes('訂正平均進步') && lcsv.includes('最近一次訂正後分數'), '學員 CSV 有訂正欄位');
  });
  await test('註冊／登入分開：同名不能重複註冊、已註冊用姓名＋PIN、沒註冊過不會自動建立', async () => {
    const reg = (name, group, pin = '1234') => call('POST', '/learners', { action: 'register', name, group, pin });
    const login = (name, pin = '1234', group) => call('POST', '/learners', { action: 'login', name, group, pin });
    assert.equal((await login('林新生')).s, 404, '沒註冊過不能用已有帳號登入');
    assert.equal((await reg('林新生', '')).s, 400, '註冊要選組別');
    assert.equal((await reg('林新生', 'A', '12')).s, 400, 'PIN 要 4 位數字');
    assert.equal((await reg('林新生', 'A', 'abcd')).s, 400, 'PIN 要是數字');
    const a = await reg('林新生', 'A');
    assert.equal(a.s, 200); assert.equal(a.j.group, 'A'); assert.equal(a.j.pin, undefined, '回應不含 PIN');
    const dup = await reg(' 林　新生 ', '其他');
    assert.equal(dup.s, 409, '同名（忽略空白、全形空白）不能再用別的組別註冊'); assert.ok(dup.j.error.includes('已有帳號'));
    const again = await login('林新生');
    assert.equal(again.s, 200); assert.equal(again.j.id, a.j.id); assert.equal(again.j.group, 'A', '組別沿用註冊時的');
    assert.equal((await login('ＬＩＮ新生')).s, 404);
    assert.equal((await login('林 新生')).j.id, a.j.id, '忽略空白');
    assert.equal(new Set((await call('GET', '/team?scope=all&demo=exclude')).j.learners.filter((l) => l.name === '林新生').map((l) => l.id)).size, 1, '只有一位林新生');
  });
  await test('PIN：輸錯被擋、輸錯 5 次鎖定、不會把 PIN 明碼存起來、舊同名帳號也要 PIN', async () => {
    const reg = (name, group, pin) => call('POST', '/learners', { action: 'register', name, group, pin });
    const login = (name, pin, group) => call('POST', '/learners', { action: 'login', name, group, pin });
    const a = (await reg('陳密碼', 'A', '4321')).j;
    assert.equal((await login('陳密碼', '0000')).s, 401, 'PIN 錯誤');
    assert.equal((await login('陳密碼', '')).s, 401, '沒填 PIN');
    assert.equal((await login('陳密碼', '4321')).j.id, a.id);
    for (let i = 0; i < 5; i += 1) await login('陳密碼', '9999');
    const locked = await login('陳密碼', '4321');
    assert.equal(locked.s, 429, '連續輸錯 5 次後，連正確 PIN 也暫時不能登入');
    const raw = require('fs').readFileSync(file, 'utf8');
    assert.ok(!raw.includes('4321'), '資料檔不存 PIN 明碼');
    // 舊帳號（沒有 PIN）：第一次登入要設 PIN；設完之後同樣要 PIN
    const old = (await call('POST', '/learners', { name: '舊帳號', group: 'A' })).j;
    const ask = await call('POST', '/learners', { action: 'login', name: '舊帳號' });
    assert.equal(ask.s, 409); assert.ok(ask.j.error.includes('還沒設定 PIN'));
    assert.equal((await login('舊帳號', '5566')).j.id, old.id, '第一次登入就設定 PIN');
    assert.equal((await login('舊帳號', '1111')).s, 401);
    assert.equal((await login('舊帳號', '5566')).j.id, old.id);
    assert.equal((await call('POST', '/learners', { name: '舊帳號', group: 'A' })).s, 401, '舊的免 PIN 登入方式也不能冒用有 PIN 的帳號');
    // 主管重設
    const rs = await call('POST', `/team/${old.id}/pin-reset`);
    assert.equal(rs.s, 200);
    assert.equal((await login('舊帳號', '5566')).s, 200, '重設後輸入的 4 位數成為新 PIN');
    assert.equal((await login('舊帳號', '5566')).s, 200); assert.equal((await login('舊帳號', '7788')).s, 401);
    assert.equal((await call('POST', '/team/nope/pin-reset')).s, 404);
  });
  await test('舊資料有同名不同組：要選組別（並輸入 PIN）', async () => {
    const x = (await call('POST', '/learners', { name: '同名舊', group: 'A' })).j;
    const y = (await call('POST', '/learners', { name: '同名舊', group: '其他' })).j;
    assert.notEqual(x.id, y.id, '舊的（沒帶 action）行為仍會建出兩位');
    const ask = await call('POST', '/learners', { action: 'login', name: '同名舊', pin: '1234' });
    assert.equal(ask.s, 200); assert.deepEqual([...ask.j.choose].sort(), ['A', '其他']);
    assert.equal((await call('POST', '/learners', { action: 'login', name: '同名舊', group: '其他', pin: '1234' })).j.id, y.id);
    assert.equal((await call('POST', '/learners', { action: 'login', name: '同名舊', group: 'A', pin: '1234' })).j.id, x.id);
  });
  child.kill();

  console.log('合成（示範）學員標記');
  await test('漏標 demo 的「（示範）」學員：啟動補標、「只看真實學員」全部排除；管理員可用 ID 補標；真實學員不能用這個開頭', async () => {
    const fs = require('fs');
    const file = path.join(os.tmpdir(), `syn-${Date.now()}.json`);
    // 第一次啟動：建立學員並各玩三次，再把 demo 標記拿掉，模擬「已存在、漏標」的舊資料
    let s = await boot(3435, { SESSIONS_FILE: file });
    const ids = {};
    const caseId = (await s.call('GET', '/cases')).j[0].id;
    const play = async (learnerId) => { const r = (await s.call('POST', '/sessions', { caseId, learnerId })).j; await s.call('POST', `/sessions/${r.id}/ask`, { text: '現在有沒有人在電話裡指示你操作這筆轉帳？' }); const d = await s.call('POST', `/sessions/${r.id}/decision`, { choice: 'pause', rationale: '資料不足先暫停補查', review: '核對收款人身分、用途與可核對的資料' }); assert.equal(d.s, 200); };
    for (const n of ['（示範）曲線驗收09', '（示範）曲線驗收10', '沒有前綴的合成', '真實同學']) {
      ids[n] = (await s.call('POST', '/learners', { name: n, group: '其他' })).j.id;
      for (let i = 0; i < (n === '（示範）曲線驗收09' ? 3 : 1); i += 1) await play(ids[n]);
    }
    await new Promise((r) => setTimeout(r, 500));
    s.child.kill(); await new Promise((r) => setTimeout(r, 300));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.learners = raw.learners.map(({ demo, ...rest }) => rest); // 全部拿掉標記
    fs.writeFileSync(file, JSON.stringify(raw));
    s = await boot(3435, { SESSIONS_FILE: file });
    try {
      const rows = async (u) => (await s.call('GET', u)).j.learners;
      const names = async (u) => (await rows(u)).map((l) => l.name);
      const row09 = (await rows('/growth?scope=all&demo=include')).find((l) => l.name === '劉采蓁');
      assert.ok(row09 && row09.attempts === 3 && row09.demo === true, '不勾選：看得到 09（顯示為劉采蓁）的三筆紀錄，且標示為示範');
      assert.ok((await rows('/effect?scope=all&demo=include')).some((l) => l.name === '劉采蓁'), '成效估算不勾選：看得到 09');
      const real = await names('/growth?scope=all&demo=exclude');
      assert.deepEqual([...real].sort(), ['沒有前綴的合成', '真實同學'].sort(), '勾選後：學員列排除所有（示範）學員');
      const g = (await s.call('GET', '/growth?scope=all&demo=exclude')).j;
      assert.equal(g.counts.all, 2); assert.equal(g.demoCount, 0);
      assert.equal(g.byAttempt[0].n, 2, '統計（第 1 次）只算 2 位真實學員');
      assert.ok(!g.byAttempt[1], '09 的第 2、3 次不再計入統計');
      const e = (await s.call('GET', '/effect?scope=all&demo=exclude')).j;
      assert.ok(!e.learners.some((l) => /示範/.test(l.name)) && e.demoCount === 0);
      const csv = async (q) => (await fetch(`http://localhost:3435/api/export/learners?scope=all&demo=${q}`)).text();
      const csvExc = await csv('exclude');
      assert.ok(!(csvExc.includes('曲線驗收') || csvExc.includes('劉采蓁') || csvExc.includes('楊柏叡')), 'CSV 勾選後排除');
      const csvInc = await csv('include');
      assert.ok(csvInc.includes('劉采蓁') && csvInc.includes('示範'), 'CSV 不勾選：看得到，且標示「示範」');
      // 管理員用 ID 補標（沒有前綴的那位）
      const r = await s.call('POST', '/demo-data', { action: 'mark', ids: [ids['沒有前綴的合成'], 'L-nope'] });
      assert.equal(r.s, 200); assert.deepEqual(r.j.unknown, ['L-nope']);
      assert.deepEqual(await names('/growth?scope=all&demo=exclude'), ['真實同學']);
      // 新建：真實註冊不能用這個開頭；舊式建立會自動帶 demo
      assert.equal((await s.call('POST', '/learners', { action: 'register', name: '（示範）假冒', group: 'A', pin: '1234' })).s, 400);
      const n12 = (await s.call('POST', '/learners', { name: '（示範）曲線驗收12', group: 'A' })).j.id; await play(n12);
      assert.ok(!(await names('/growth?scope=all&demo=exclude')).includes('（示範）曲線驗收12'), '新建的（示範）學員自動標 demo');
    } finally { s.child.kill(); }
  });

  await test('合成示範學員改虛構顯示姓名：原登入姓名＋PIN 仍可登入（含 19、20），ID／分班／PIN 不變，仍從真實統計排除', async () => {
    const fs = require('fs'); const crypto = require('crypto');
    const hash = (pin) => { const salt = 'ab12cd34'; return `${salt}$${crypto.scryptSync(pin, salt, 16).toString('hex')}`; };
    const file = path.join(os.tmpdir(), `dn-${Date.now()}.json`);
    const mk = (id, name, extra = {}) => ({ id, name, group: '賴伯恩班', createdAt: Date.now(), ...extra });
    fs.writeFileSync(file, JSON.stringify({ sessions: [], drafts: [], tasks: [], audit: [], feed: [], learners: [
      mk('L19', '（示範）曲線驗收19', { demo: true, pin: hash('1919'), group: '黃以寗班' }), mk('L20', '（示範）曲線驗收20', { pin: hash('2020') }),
      mk('L21', '（示範）曲線驗收21', { demo: true }), mk('LR', '真實同學', { pin: hash('0001') })] }));
    const s = await boot(3436, { SESSIONS_FILE: file });
    try {
      const team = (await s.call('GET', '/team?scope=all')).j.learners;
      const by = (id) => team.find((l) => l.id === id);
      assert.equal(by('L19').name, '賴宥甯'); assert.equal(by('L20').name, '徐嘉禾'); assert.equal(by('L21').name, '何宜蓁'); assert.equal(by('LR').name, '真實同學');
      assert.equal(by('L19').group, '黃以寗班', '分班不變');
      const login = (name, pin, group) => s.call('POST', '/learners', { action: 'login', name, pin, group });
      const a = await login('（示範）曲線驗收19', '1919');
      assert.equal(a.s, 200, JSON.stringify(a.j)); assert.equal(a.j.id, 'L19'); assert.equal(a.j.name, '賴宥甯'); assert.equal(a.j.group, '黃以寗班');
      assert.equal((await login('（示範）曲線驗收20', '2020')).j.id, 'L20', '20 也能登入');
      assert.equal((await login('（示範）曲線驗收19', '0000')).s, 401, 'PIN 仍要驗證');
      assert.equal((await login('賴宥甯', '1919')).s, 404, '顯示姓名不是登入姓名');
      assert.equal((await login('（示範）曲線驗收21', '1234')).s, 404, '沒有 PIN 的示範學員不能登入');
      assert.equal((await login('真實同學', '0001')).j.id, 'LR');
      const csv = async (q) => (await fetch(`http://localhost:3436/api/export/learners?scope=all&demo=${q}`)).text();
      const exc = await csv('exclude'); const inc = await csv('include');
      assert.ok(!exc.includes('賴宥甯') && !exc.includes('徐嘉禾') && exc.includes('真實同學'), '勾選後排除合成學員（含顯示姓名）');
      assert.ok(inc.includes('賴宥甯') && inc.includes('示範'), '不勾選看得到，標示示範');
    } finally { s.child.kill(); }
    // 重新啟動（已改名的資料）：不會再變，登入姓名仍是原本的
    const s2 = await boot(3436, { SESSIONS_FILE: file });
    try {
      const r = await s2.call('POST', '/learners', { action: 'login', name: '（示範）曲線驗收19', pin: '1919' });
      assert.equal(r.j.id, 'L19'); assert.equal(r.j.name, '賴宥甯');
    } finally { s2.child.kill(); }
  });

  console.log('主管 PIN');
  const g = await boot(3434, { SUPERVISOR_PIN: 'sesame-9' });
  await test('設定 PIN 後：主管功能需要正確 PIN，學員功能不受影響', async () => {
    assert.equal((await g.call('GET', '/team')).s, 401);
    assert.equal((await g.call('GET', '/analytics')).s, 401);
    assert.equal((await g.call('GET', '/team', null, { 'x-supervisor-pin': 'wrong' })).s, 401);
    assert.equal((await g.call('GET', '/team', null, { 'x-supervisor-pin': 'sesame-9' })).s, 200);
    assert.equal((await g.call('POST', '/drafts', { summary: '一位客戶詢問一則金融通知' })).s, 401);
    assert.equal((await g.call('POST', '/threat-feed', {})).s, 401);
    assert.equal((await g.call('GET', '/cases')).s, 200);
    assert.equal((await g.call('GET', '/threat-intel')).s, 200);
    const me = await g.call('POST', '/learners', { name: '測試學員' });
    assert.equal(me.s, 200);
    assert.equal((await g.call('POST', '/sessions', { caseId: 'C01', learnerId: me.j.id })).s, 200);
    assert.equal((await g.call('GET', `/learners/${me.j.id}/summary`)).s, 200);
  });
  g.child.kill();

  console.log(`\n通過 ${passed}／失敗 ${failed.length}`);
  if (failed.length) { console.log(failed.join('\n')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
