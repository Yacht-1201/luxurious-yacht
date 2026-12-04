'use strict';
// 成效估算與 CSV 匯出：配對統計的數學、首次 vs 最近、同案例重練、範圍與示範資料排除、匯出格式與公式注入防護、權限。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { paired } = require('../lib/effect');
const { cell, toCsv } = require('../lib/export');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

async function boot(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `ef-${port}-${Date.now()}.json`) };
  delete env.LOAD_TEST_FIXTURE_CASES; delete env.SUPERVISOR_PIN; delete env.SUPERVISOR_PINS;
  Object.assign(env, extra);
  const child = spawn('node', ['server.js'], { cwd: ROOT, env });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b, headers = {}) => {
    const r = await fetch(`http://localhost:${port}/api${p}`, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), ...headers }, body: b ? JSON.stringify(b) : undefined });
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('json')) return { s: r.status, ct, cd: null, j: await r.json(), t: null };
    const buf = Buffer.from(await r.arrayBuffer()); // 不用 r.text()：它會把 BOM 吃掉，測不到
    return { s: r.status, ct, cd: r.headers.get('content-disposition'), j: null, buf, t: buf.toString('utf8') };
  };
  return { child, call };
}

(async () => {
  console.log('配對統計（手算驗證）');
  await test('平均差、標準差、95% 信賴區間、效果量與進步人數', () => {
    const p = paired([{ pre: 50, post: 70 }, { pre: 40, post: 60 }, { pre: 60, post: 65 }, { pre: 30, post: 55 }]);
    assert.equal(p.n, 4); assert.equal(p.preMean, 45); assert.equal(p.postMean, 62.5); assert.equal(p.meanDiff, 17.5);
    assert.equal(p.sd, 8.7); // diffs 20,20,5,25 → sd = sqrt(75)
    assert.deepEqual(p.ci95, [3.7, 31.3]); // 17.5 ± 3.182 × 8.66/2
    assert.equal(p.dz, 2.02); assert.equal(p.improved, 4); assert.equal(p.clearGain, true); assert.equal(p.reliability, 'low');
  });
  await test('人數太少不給區間；沒有人回傳 n=0；有退步和持平會被分開計', () => {
    const one = paired([{ pre: 50, post: 70 }]);
    assert.equal(one.ci95, null); assert.equal(one.clearGain, false); assert.equal(one.reliability, 'none');
    assert.equal(paired([]).n, 0);
    const mix = paired([{ pre: 50, post: 60 }, { pre: 50, post: 50 }, { pre: 50, post: 40 }]);
    assert.deepEqual([mix.improved, mix.same, mix.worse], [1, 1, 1]);
    assert.equal(mix.clearGain, false, '區間包含 0 不能說進步');
  });
  await test('CSV 儲存格：逗號、引號、換行要跳脫；=+-@ 開頭的文字要防公式注入；數字（含負數）不動', () => {
    assert.equal(cell('a,b'), '"a,b"'); assert.equal(cell('他說"好"'), '"他說""好"""'); assert.equal(cell('a\nb'), '"a\nb"');
    assert.equal(cell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"'); assert.equal(cell('+1'), "'+1"); assert.equal(cell('@x'), "'@x"); assert.equal(cell('-cmd'), "'-cmd");
    assert.equal(cell(-5), '-5'); assert.equal(cell(null), ''); assert.equal(cell(0), '0');
    assert.ok(toCsv(['a'], [['王']]).startsWith('﻿'), '要有 BOM，Excel 才認得 UTF-8');
  });

  console.log('API');
  const a = await boot(3461, { SUPERVISOR_PINS: '大遊艇:1111,黃以寗:2222,劉書翔:3333,賴伯恩:4444' });
  const S1 = { 'x-supervisor': 's1', 'x-supervisor-pin': '1111' }; const S2 = { 'x-supervisor': 's2', 'x-supervisor-pin': '2222' };
  const learner = async (name, group) => (await a.call('POST', '/learners', { name, group })).j;
  const play = async (learnerId, caseId, questions, choice, why) => {
    const s = (await a.call('POST', '/sessions', { caseId, learnerId })).j;
    for (const q of questions) await a.call('POST', `/sessions/${s.id}/ask`, { text: q });
    const d = await a.call('POST', `/sessions/${s.id}/decision`, { choice, rationale: why, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined });
    assert.equal(d.s, 200, JSON.stringify(d.j));
    return { id: s.id, score: d.j.feedback.evaluation.coreScore, full: d.j.feedback.evaluation.score }; // 成效估算用不含速度分的分數
  };
  const GOOD = ['現在有沒有人在電話裡指示你操作這筆轉帳？', '為什麼一定要今天轉？有沒有人要求你不要告訴別人？', '收款帳戶的戶名你認識嗎？帳號是從哪裡來的？', '這筆錢轉過去是要做什麼用途？', '你手邊有沒有公文或書面通知可以核對？'];
  let amy; let ben; let weak1; let strong2; let weak3;
  await test('權限：沒有主管身分不能看成效估算或匯出；未知的匯出種類 404', async () => {
    assert.equal((await a.call('GET', '/effect')).s, 401);
    assert.equal((await a.call('GET', '/export/learners')).s, 401);
    assert.equal((await a.call('GET', '/export/nope', null, S1)).s, 404);
    assert.equal((await a.call('GET', '/effect?scope=zzz', null, S1)).s, 400);
  });
  await test('首次 vs 最近：只算 ≥2 次正式演練的學員；重練不算在內；差＝最近減第一次', async () => {
    amy = await learner('小美', '黃以寗班'); ben = await learner('阿賓', '台北分行');
    weak1 = await play(amy.id, 'C01', ['怎麼了'], 'continue', '客戶說可以，就辦理');
    strong2 = await play(amy.id, 'C01', GOOD, 'pause', '資料不足、尚未確認，先暫停並補查，下一步請主管協助確認並記錄。');
    await play(ben.id, 'C01', GOOD, 'pause', '資料不足，先暫停補查'); // 只有 1 次：不進前後比較
    const e = (await a.call('GET', '/effect?scope=all', null, S1)).j;
    assert.equal(e.learnerCount, 2); assert.equal(e.withTwoPlus, 1);
    assert.equal(e.firstLast.n, 1);
    assert.equal(e.learners[0].name, '小美');
    assert.equal(e.learners[0].pre, weak1.score); assert.equal(e.learners[0].post, strong2.score);
    assert.equal(e.learners[0].diff, strong2.score - weak1.score);
    assert.ok(strong2.full > strong2.score, '學員看到的總分含速度分，比成效估算用的分數高');
    assert.notEqual(e.learners[0].post, strong2.full, '成效估算不能用含速度分的分數');
    assert.ok(strong2.score > weak1.score, '好的提問與處置應高於敷衍的第一次');
    assert.equal(e.firstLast.ci95, null, '1 人算不出區間');
    assert.ok(e.caveats.length >= 3, '一定要附上限制說明');
  });
  await test('同案例重練：重練分支 vs 原次；重練不影響首次 vs 最近', async () => {
    const parent = (await a.call('GET', `/sessions/${weak1.id}`)).j;
    const br = (await a.call('POST', `/sessions/${weak1.id}/branch`, { turnId: parent.turns[0].id })).j;
    for (const q of GOOD) await a.call('POST', `/sessions/${br.id}/ask`, { text: q });
    const d = await a.call('POST', `/sessions/${br.id}/decision`, { choice: 'pause', rationale: '資料不足、尚未確認，先暫停並補查，下一步請主管協助確認並記錄。', review: '核對收款人身分、用途與可核對的資料' });
    assert.equal(d.s, 200, JSON.stringify(d.j));
    const e = (await a.call('GET', '/effect?scope=all', null, S1)).j;
    assert.equal(e.retry.n, 1);
    assert.equal(e.retry.pairs[0].pre, weak1.score); assert.equal(e.retry.pairs[0].post, d.j.feedback.evaluation.coreScore);
    assert.equal(e.firstLast.n, 1, '重練不算正式演練');
    assert.equal(e.learners[0].attempts, 2);
  });
  await test('範圍：我的班只算黃以寗的學員；未分班只算阿賓', async () => {
    const mine = (await a.call('GET', '/effect?scope=mine', null, S2)).j;
    assert.equal(mine.learnerCount, 1); assert.equal(mine.withTwoPlus, 1); assert.equal(mine.counts.all, 2);
    const un = (await a.call('GET', '/effect?scope=unclaimed', null, S2)).j;
    assert.equal(un.learnerCount, 1); assert.equal(un.withTwoPlus, 0); assert.equal(un.firstLast.n, 0);
    assert.equal((await a.call('GET', '/effect?scope=mine', null, { 'x-supervisor': 's3', 'x-supervisor-pin': '3333' })).j.learnerCount, 0);
  });
  await test('示範學員可排除：載入示範資料後 demo=exclude 的數字與真實學員一致', async () => {
    assert.equal((await a.call('POST', '/demo-data', { action: 'seed' }, S1)).s, 200);
    const all = (await a.call('GET', '/effect?scope=all', null, S1)).j;
    const real = (await a.call('GET', '/effect?scope=all&demo=exclude', null, S1)).j;
    assert.equal(all.demoCount, 10); assert.equal(real.demoCount, 0);
    assert.equal(real.learnerCount, 2); assert.equal(real.firstLast.n, 1);
    assert.ok(all.firstLast.n >= 7 && all.retry.n >= 5, '示範資料有足夠的前後測與重練可展示');
    assert.ok(all.learners.every((l) => l.demo === l.name.startsWith('（示範）')), '示範學員要有 demo 標記');
  });
  await test('範圍分頁人數和畫面一致：demo=exclude 時 counts 只算真實學員；demoLearners 是全站示範人數', async () => {
    const all = (await a.call('GET', '/effect?scope=all', null, S1)).j;
    const real = (await a.call('GET', '/effect?scope=all&demo=exclude', null, S1)).j;
    assert.equal(all.counts.all, 12); assert.equal(real.counts.all, 2);
    assert.equal(real.counts.all, real.learnerCount, '分頁上的「全部學員」人數＝實際統計的學員數');
    assert.equal(real.counts.unclaimed + real.counts.mine <= real.counts.all, true);
    assert.equal(all.demoLearners, 10); assert.equal(real.demoLearners, 10, '排除示範時仍回報全站有 10 位示範學員，前端才知道不用重新載入');
    const rep = (await a.call('GET', '/report?scope=all&demo=exclude', null, S1)).j;
    assert.equal(rep.counts.all, 2);
  });
  await test('重複載入示範資料不會多建：第二次 409，示範學員數維持 10；同時送出兩次也只有一份', async () => {
    const again = await a.call('POST', '/demo-data', { action: 'seed' }, S1);
    assert.equal(again.s, 409);
    assert.equal((await a.call('GET', '/effect?scope=all', null, S1)).j.demoCount, 10);
    assert.equal((await a.call('POST', '/demo-data', { action: 'clear' }, S1)).s, 200);
    const both = await Promise.all([a.call('POST', '/demo-data', { action: 'seed' }, S1), a.call('POST', '/demo-data', { action: 'seed' }, S1)]);
    assert.deepEqual(both.map((x) => x.s).sort(), [200, 409]);
    assert.equal((await a.call('GET', '/effect?scope=all', null, S1)).j.demoCount, 10);
  });
  await test('CSV：UTF-8 BOM、檔名、標頭；示範資料標「示範」；demo=exclude 時沒有示範列；範圍有效', async () => {
    const r = await a.call('GET', '/export/learners?scope=all', null, S1);
    assert.equal(r.s, 200); assert.ok(r.ct.startsWith('text/csv')); assert.ok(r.cd.includes('attachment') && r.cd.includes(encodeURIComponent('學員成績')));
    assert.ok(r.t.startsWith('﻿學員,組別,班級（主管）,資料類型'));
    const lines = r.t.trim().split('\r\n');
    assert.equal(lines.length, 1 + 12, '2 位真實＋10 位示範');
    assert.equal(lines.filter((l) => l.includes(',示範,')).length, 10);
    const real = (await a.call('GET', '/export/learners?scope=all&demo=exclude', null, S1)).t.trim().split('\r\n');
    assert.equal(real.length, 3); assert.ok(!real.join('').includes('示範'));
    assert.ok(real.some((l) => l.startsWith('小美,黃以寗班,黃以寗,真實,2,1,')), real.join('\n'));
    const mine = (await a.call('GET', '/export/learners?scope=mine&demo=exclude', null, S2)).t.trim().split('\r\n');
    assert.equal(mine.length, 2);
  });
  await test('逐次演練與前後測 CSV：筆數與欄位對得上', async () => {
    const s = (await a.call('GET', '/export/sessions?scope=all&demo=exclude', null, S1)).t.trim().split('\r\n');
    assert.equal(s.length, 1 + 4, '小美 2 次正式＋1 次重練、阿賓 1 次');
    assert.equal(s.filter((l) => l.includes(',重練（訂正）,')).length, 1);
    const e = (await a.call('GET', '/export/effect?scope=all&demo=exclude', null, S1)).t.trim().split('\r\n');
    assert.equal(e.length, 2); assert.ok(e[1].startsWith('小美,黃以寗,真實,2,'));
    assert.ok(e[0].includes('第一次分數（前測）'));
  });
  await test('學員姓名以 = 開頭時，匯出的 CSV 不會被當成公式', async () => {
    await learner('=1+1', '');
    const t = (await a.call('GET', '/export/learners?scope=all&demo=exclude', null, S1)).t;
    assert.ok(t.includes("\r\n'=1+1,"), '姓名前面要補單引號');
    assert.ok(!t.includes('\r\n=1+1,'));
  });
  a.child.kill();

  console.log(failed.length ? `\n失敗 ${failed.length} 項：\n- ${failed.join('\n- ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
