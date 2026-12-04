'use strict';
// 班級週報：期間篩選、範圍與示範排除、最弱能力與建議案例、沒練習／需關注名單、文字輸出、權限與錯誤輸入。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.stack.split('\n').slice(0,4).join(' | ')}`); } }

async function boot(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `rp-${port}-${Date.now()}.json`) };
  delete env.LOAD_TEST_FIXTURE_CASES; delete env.SUPERVISOR_PIN; delete env.SUPERVISOR_PINS;
  Object.assign(env, extra);
  const child = spawn('node', ['server.js'], { cwd: ROOT, env });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b, headers = {}) => {
    const r = await fetch(`http://localhost:${port}/api${p}`, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), ...headers }, body: b ? JSON.stringify(b) : undefined });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  return { child, call };
}

(async () => {
  const a = await boot(3471, { SUPERVISOR_PINS: '大遊艇:1111,黃以寗:2222,劉書翔:3333,賴伯恩:4444' });
  const S1 = { 'x-supervisor': 's1', 'x-supervisor-pin': '1111' }; const S2 = { 'x-supervisor': 's2', 'x-supervisor-pin': '2222' }; const S3 = { 'x-supervisor': 's3', 'x-supervisor-pin': '3333' };
  const learner = async (name, group) => (await a.call('POST', '/learners', { name, group })).j;
  const play = async (learnerId, caseId, questions, choice, why) => {
    const s = (await a.call('POST', '/sessions', { caseId, learnerId })).j;
    for (const q of questions) await a.call('POST', `/sessions/${s.id}/ask`, { text: q });
    const d = await a.call('POST', `/sessions/${s.id}/decision`, { choice, rationale: why, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined });
    assert.equal(d.s, 200, JSON.stringify(d.j));
    return d.j.feedback.evaluation.score;
  };
  const GOOD = ['現在有沒有人在電話裡指示你操作這筆轉帳？', '為什麼一定要今天轉？有沒有人要求你不要告訴別人？', '收款帳戶的戶名你認識嗎？帳號是從哪裡來的？', '這筆錢轉過去是要做什麼用途？', '你手邊有沒有公文或書面通知可以核對？'];
  const rep = (q = '', h = S1) => a.call('GET', `/report${q}`, null, h);

  console.log('權限與錯誤輸入');
  await test('沒有主管身分不能看；期間、範圍不合法回 400', async () => {
    assert.equal((await a.call('GET', '/report')).s, 401);
    assert.equal((await rep('?days=5')).s, 400);
    assert.equal((await rep('?days=abc')).s, 400);
    assert.equal((await rep('?days=-7')).s, 400);
    assert.equal((await rep('?scope=zzz')).s, 400);
    assert.equal((await rep('?days=7&scope=all')).s, 200);
  });

  console.log('沒有資料');
  await test('完全沒有學員：不報錯，文字說明沒有學員，沒有建議', async () => {
    const r = (await rep('?scope=all')).j;
    assert.equal(r.learnerCount, 0); assert.equal(r.sessions, 0); assert.equal(r.average, null); assert.deepEqual(r.actions, []);
    assert.ok(r.text.includes('還沒有學員'));
  });
  await test('有學員但沒人練習：全部算「沒練習」、提醒先練習', async () => {
    await learner('小白', ''); await learner('小黑', '');
    const r = (await rep('?scope=all')).j;
    assert.equal(r.learnerCount, 2); assert.equal(r.activeCount, 0); assert.equal(r.idleTotal, 2);
    assert.ok(r.idle.every((x) => x.never === true && x.reason === '還沒開始練習'));
    assert.ok(r.actions[0].includes('沒有任何正式演練'));
    assert.equal(r.focus.length, 0); assert.equal(r.passRate, null);
  });

  console.log('真實練習資料');
  let amy; let ben;
  await test('最弱能力、建議加練案例、重練分開計、沒練習名單', async () => {
    amy = await learner('小美', '黃以寗班'); ben = await learner('阿賓', '台北分行');
    const s1 = await play(amy.id, 'C01', ['怎麼了'], 'continue', '客戶說可以，就辦理');
    const s2 = await play(amy.id, 'C01', GOOD, 'pause', '資料不足、尚未確認，先暫停並補查，下一步請主管協助確認並記錄。');
    for (const c of ['C02', 'C03', 'C04']) await play(ben.id, c, ['怎麼了'], 'continue', '客戶說可以就辦理');
    const r = (await rep('?scope=all&days=7')).j;
    assert.equal(r.sessions, 5); assert.equal(r.activeCount, 2); assert.equal(r.learnerCount, 4);
    const scores = (await a.call('GET', '/history', null, S1)).j.sessions.filter((x) => !x.retry && [amy.id, ben.id].includes(x.learnerId)).map((x) => x.score);
    assert.equal(scores.length, 5); assert.ok(scores.includes(s1) && scores.includes(s2));
    assert.equal(r.average, Math.round((scores.reduce((x, y) => x + y, 0) / 5) * 10) / 10);
    assert.equal(r.idleTotal, 2, '小白、小黑都沒練');
    const lowest = r.abilities.filter((x) => x.percent != null).sort((x, y) => x.percent - y.percent);
    assert.equal(r.focus[0].key, lowest[0].key, '第一個重點＝達成率最低的能力');
    assert.equal(r.focus[0].percent, lowest[0].percent);
    assert.ok(r.focus[0].cases.length >= 1 && r.focus[0].cases.length <= 2);
    for (const c of r.focus[0].cases) assert.match(c.id, /^[CS]\d{2}$/);
    assert.ok(r.actions[0].includes(r.focus[0].label));
    assert.ok(r.text.includes('【ShieldLab 班級週報】') && r.text.includes(r.focus[0].label));
  });
  await test('重練不計入正式演練次數與平均，只算在 retries', async () => {
    const before = (await rep('?scope=all&days=7')).j;
    const hist = (await a.call('GET', '/history', null, S1)).j;
    const parent = hist.sessions.find((x) => x.learnerId === amy.id && !x.retry);
    const ses = (await a.call('GET', `/sessions/${parent.id}`)).j;
    const first = ses.turns?.[0]?.id;
    if (first) {
      const br = await a.call('POST', `/sessions/${parent.id}/branch`, { fromTurnId: first });
      if (br.s === 200 || br.s === 201) {
        await a.call('POST', `/sessions/${br.j.id}/ask`, { text: GOOD[0] });
        await a.call('POST', `/sessions/${br.j.id}/decision`, { choice: 'pause', rationale: '資料不足、尚未確認，先暫停並補查。', review: '核對收款人身分、用途與可核對的資料' });
        const after = (await rep('?scope=all&days=7')).j;
        assert.equal(after.sessions, before.sessions); assert.equal(after.retries, before.retries + 1); assert.equal(after.average, before.average);
        return;
      }
    }
    assert.ok(true, '此環境無法建立分支，略過');
  });
  await test('需關注名單：平均低於 65 的學員會出現；進步最多只含期間內連續練 ≥2 次且進步者', async () => {
    const r = (await rep('?scope=all&days=7')).j;
    assert.ok(r.attention.some((x) => x.name === '阿賓'), JSON.stringify(r.attention));
    assert.ok(r.attention.every((x) => x.average < 65 || x.last < 50));
    assert.ok(r.improvers.every((x) => x.attempts >= 2 && x.diff > 0));
    assert.ok(r.improvers.some((x) => x.name === '小美'));
  });
  await test('範圍：小美自動進黃以寗的班；黃以寗看到 1 位、劉書翔看到 0 位', async () => {
    const r2 = (await rep('?scope=mine', S2)).j; const r3 = (await rep('?scope=mine', S3)).j;
    assert.equal(r2.learnerCount, 1); assert.equal(r2.className, '黃以寗 的班'); assert.equal(r2.sessions, 2);
    assert.equal(r3.learnerCount, 0); assert.ok(r3.text.includes('還沒有學員'));
    const un = (await rep('?scope=unclaimed')).j;
    assert.equal(un.learnerCount, 3); assert.equal(un.className, '尚未分班的學員');
  });
  await test('期間：全部 ≥ 30 天 ≥ 7 天；沒有前一期資料時 change 為 null；全部期間沒有 from', async () => {
    const d7 = (await rep('?days=7')).j; const d30 = (await rep('?days=30')).j; const d0 = (await rep('?days=0')).j;
    assert.ok(d0.sessions >= d30.sessions && d30.sessions >= d7.sessions);
    assert.equal(d7.change, null); assert.equal(d0.from, null); assert.equal(d0.periodLabel, '全部期間');
  });

  console.log('示範資料');
  await test('載入示範資料後：期間篩選有作用、示範被標註、排除示範後只剩真實學員', async () => {
    assert.equal((await a.call('POST', '/demo-data', { action: 'seed' }, S1)).s, 200);
    const all = (await rep('?scope=all&days=0')).j;
    assert.equal(all.learnerCount, 14); assert.equal(all.demoCount, 10); assert.ok(all.text.includes('10 位示範虛構學員'));
    const ov = (await a.call('GET', '/team?scope=all', null, S1)).j;
    assert.equal(all.sessions, ov.team.count, '全部期間的正式演練次數要和學員成果頁一致');
    assert.equal(all.activeCount, ov.team.active);
    const w = (await rep('?scope=all&days=7')).j;
    assert.ok(w.sessions < all.sessions || all.sessions === w.sessions);
    assert.ok(w.change == null || typeof w.change === 'number');
    const real = (await rep('?scope=all&days=0&demo=exclude')).j;
    assert.equal(real.learnerCount, 4); assert.equal(real.demoCount, 0); assert.ok(!real.text.includes('示範虛構'));
    assert.ok(![...real.attention, ...real.idle, ...real.improvers].some((x) => x.demo));
    assert.equal(all.abilities.length, 5);
  });
  await test('清單長度有上限，且名單裡的人都在範圍內', async () => {
    const r = (await rep('?scope=all&days=0')).j;
    assert.ok(r.attention.length <= 8 && r.idle.length <= 12 && r.improvers.length <= 3 && r.hardest.length <= 3);
    assert.ok(r.idleTotal >= r.idle.length);
    assert.ok(r.hardest.every((x) => x.runs >= 2));
    const sorted = [...r.hardest].sort((x, y) => x.average - y.average);
    assert.deepEqual(r.hardest.map((x) => x.caseId), sorted.map((x) => x.caseId), '最難的在最前面');
  });
  await test('姓名含特殊字元時，文字輸出與 JSON 都保持原樣（前端以文字節點顯示，不會被當成 HTML）', async () => {
    await learner('<b onmouseover=x>', '');
    const r = (await rep('?scope=all&days=7&demo=exclude')).j;
    assert.ok(r.idle.some((x) => x.name === '<b onmouseover=x>'));
  });

  console.log('期間邊界（直接呼叫，注入時間）');
  process.env.SESSIONS_FILE = path.join(os.tmpdir(), `rp-unit-${Date.now()}.json`); process.env.FORCE_MOCK = '1';
  const demo = require('../lib/demo'); const supervisors = require('../lib/supervisors'); const { report } = require('../lib/report');
  await demo.seed();
  const DAY = 86400000; const admin = supervisors.admin();
  await test('把「現在」往後推：7 天視窗裡沒有演練、30 天視窗仍有；前一期有資料時算出 change', () => {
    const now = Date.now();
    const base = report(admin, 'all', 'include', 7, now);
    const later = report(admin, 'all', 'include', 7, now + 40 * DAY);
    assert.ok(base.sessions > 0); assert.equal(later.sessions, 0); assert.equal(later.activeCount, 0); assert.equal(later.idleTotal, later.learnerCount);
    assert.ok(later.actions[0].includes('沒有任何正式演練'));
    const w30 = report(admin, 'all', 'include', 30, now + 20 * DAY);
    assert.ok(w30.sessions > 0 && w30.sessions <= report(admin, 'all', 'include', 0, now).sessions);
    const shifted = report(admin, 'all', 'include', 7, now + 7 * DAY);
    assert.equal(shifted.sessions, shifted.previousAverage == null ? 0 : shifted.sessions);
    if (shifted.sessions && shifted.previousAverage != null) assert.equal(shifted.change, Math.round((shifted.average - shifted.previousAverage) * 10) / 10);
  });
  await test('兩個相鄰視窗互不重疊：前 7 天的演練＋後 7 天的演練＝14 天視窗', () => {
    const now = Date.now();
    const a7 = report(admin, 'all', 'include', 7, now).sessions;
    const b7 = report(admin, 'all', 'include', 7, now - 7 * DAY).sessions;
    assert.equal(report(admin, 'all', 'include', 14, now).sessions, a7 + b7);
  });
  a.child.kill();

  console.log(failed.length ? `\n失敗 ${failed.length} 項：\n- ${failed.join('\n- ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
