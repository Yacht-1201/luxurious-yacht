'use strict';
// 多主管帳號與學員認領（分班）：登入驗證、依組別自動分班、認領／放回／指派、依範圍統計、管理員限定功能。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

async function boot(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `sv-${port}-${Date.now()}.json`), ...extra };
  delete env.LOAD_TEST_FIXTURE_CASES; delete env.SUPERVISOR_PIN; delete env.SUPERVISOR_PINS;
  Object.assign(env, extra);
  const child = spawn('node', ['server.js'], { cwd: ROOT, env });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b, headers = {}) => {
    const r = await fetch(`http://localhost:${port}/api${p}`, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), ...headers }, body: b ? JSON.stringify(b) : undefined });
    return { s: r.status, j: await r.json() };
  };
  return { child, call };
}
const as = (id, pin) => ({ 'x-supervisor': id, ...(pin ? { 'x-supervisor-pin': pin } : {}) });

(async () => {
  console.log('四隻主管帳號（各自 PIN）');
  const a = await boot(3451, { SUPERVISOR_PINS: '大遊艇:1111,黃以寗:2222,劉書翔:3333,賴伯恩:4444', SUPERVISOR_PIN: 'master-0' });
  const mk = async (name, group) => (await a.call('POST', '/learners', { name, group })).j;

  await test('主管名單公開、不含 PIN；標示需要 PIN', async () => {
    const r = await a.call('GET', '/supervisors');
    assert.equal(r.s, 200);
    assert.deepEqual(r.j.supervisors.map((x) => x.name), ['大遊艇', '黃以寗', '劉書翔', '賴伯恩']);
    assert.equal(r.j.pinRequired, true);
    assert.ok(!JSON.stringify(r.j).includes('1111'));
    assert.equal(r.j.supervisors.filter((x) => x.admin).length, 1);
  });
  await test('各自的 PIN 只能登入自己；錯的、別人的、沒帶的都被擋', async () => {
    assert.equal((await a.call('GET', '/supervisor/me')).s, 401);
    assert.equal((await a.call('GET', '/supervisor/me', null, as('s2', '1111'))).s, 401);
    assert.equal((await a.call('GET', '/supervisor/me', null, as('s2', 'xxxx'))).s, 401);
    const ok = await a.call('GET', '/supervisor/me', null, as('s2', '2222'));
    assert.equal(ok.s, 200); assert.equal(ok.j.name, '黃以寗'); assert.equal(ok.j.admin, false);
    assert.equal((await a.call('GET', '/team', null, as('s4', '4444'))).s, 200);
    assert.equal((await a.call('GET', '/cases')).s, 200, '學員功能不需要 PIN');
  });
  await test('總管 PIN 可代表任何主管；沒指定時是管理員', async () => {
    assert.equal((await a.call('GET', '/supervisor/me', null, as('s3', 'master-0'))).j.name, '劉書翔');
    const me = await a.call('GET', '/supervisor/me', null, { 'x-supervisor-pin': 'master-0' });
    assert.equal(me.j.name, '大遊艇'); assert.equal(me.j.admin, true);
  });

  console.log('分班');
  let amy; let ben; let cat;
  await test('組別填主管姓名（可加班／組）會自動分到那位主管的班；其他組別維持未分班', async () => {
    amy = await mk('小美', '黃以寗班'); ben = await mk('阿賓', '賴伯恩'); cat = await mk('小貓', '台北分行');
    assert.equal(amy.className, '黃以寗'); assert.equal(ben.className, '賴伯恩'); assert.equal(cat.className, null);
    assert.equal((await mk('小美', '黃以寗班')).id, amy.id, '同名同組別是同一人');
  });
  await test('組別選 A–D 分到對應主管的班（不分大小寫）；「其他」維持未分班', async () => {
    const z = await boot(3457); // 另開一台，不影響後面依範圍計數的測試
    try {
      const mkz = async (name, group) => (await z.call('POST', '/learners', { name, group })).j;
      const pairs = [['A', '黃以寗'], ['b', '劉書翔'], ['C', '賴伯恩'], ['D', '大遊艇']];
      for (const [g, owner] of pairs) assert.equal((await mkz('代號' + g, g)).className, owner, `組別 ${g}`);
      assert.equal((await mkz('代號其他', '其他')).className, null);
      const list = (await z.call('GET', '/supervisors')).j.supervisors;
      assert.deepEqual(list.map((x) => x.group), ['D', 'A', 'B', 'C']);
      // 同名＋同一位主管＝同一人：組別寫法不同、名字多空白或全形，都要認得
      const wang = await mkz('王小明', 'A');
      assert.equal((await mkz('王小明', 'a')).id, wang.id, '組別大小寫');
      assert.equal((await mkz('王 小明', 'A')).id, wang.id, '名字中間多空白');
      assert.equal((await mkz('王小明', '黃以寗班')).id, wang.id, '舊版用主管姓名當組別');
      assert.notEqual((await mkz('王小明', 'B')).id, wang.id, '不同主管是不同人');
      assert.notEqual((await mkz('王小明', '其他')).id, wang.id, '選「其他」且沒分班的是另一位');
      // 先選「其他」、被主管認領後，下次選那位主管的班登入，仍是同一人
      const lee = await mkz('李小華', '其他');
      assert.equal((await z.call('POST', `/team/${lee.id}/owner`, { action: 'claim' }, as('s3'))).s, 200);
      assert.equal((await mkz('李小華', 'B')).id, lee.id, '被認領後選該主管的班');
      assert.equal((await mkz('李小華', '其他')).id, lee.id, '仍可用原本的組別登入');
    } finally { z.child.kill(); }
  });
  await test('依範圍檢視：我的班／未分班／全部，數字與名單一致', async () => {
    const mine = (await a.call('GET', '/team?scope=mine', null, as('s2', '2222'))).j;
    assert.deepEqual(mine.learners.map((l) => l.name), ['小美']);
    assert.deepEqual(mine.counts, { mine: 1, unclaimed: 1, all: 3 });
    assert.deepEqual((await a.call('GET', '/team?scope=unclaimed', null, as('s2', '2222'))).j.learners.map((l) => l.name), ['小貓']);
    const all = (await a.call('GET', '/team?scope=all', null, as('s2', '2222'))).j;
    assert.equal(all.learners.length, 3);
    assert.equal(all.learners.find((l) => l.name === '阿賓').ownerName, '賴伯恩');
    assert.equal((await a.call('GET', '/team', null, as('s2', '2222'))).j.learners.length, 3, '沒指定範圍＝全部');
    assert.equal((await a.call('GET', '/team?scope=zzz', null, as('s2', '2222'))).s, 400);
    assert.deepEqual((await a.call('GET', '/team?scope=mine', null, as('s3', '3333'))).j.learners, [], '劉書翔還沒有學員');
  });
  await test('認領：只能認領沒人帶的；別人帶的回 409；放回後可被別人認領', async () => {
    const claim = await a.call('POST', `/team/${cat.id}/owner`, { action: 'claim' }, as('s3', '3333'));
    assert.equal(claim.s, 200); assert.equal(claim.j.ownerName, '劉書翔');
    const steal = await a.call('POST', `/team/${cat.id}/owner`, { action: 'claim' }, as('s4', '4444'));
    assert.equal(steal.s, 409); assert.ok(steal.j.error.includes('劉書翔'));
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'release' }, as('s4', '4444'))).s, 403, '別人不能放回你的學員');
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'release' }, as('s3', '3333'))).s, 200);
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'claim' }, as('s4', '4444'))).j.ownerName, '賴伯恩');
    assert.equal((await a.call('POST', '/team/nope/owner', { action: 'claim' }, as('s4', '4444'))).s, 404);
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'dance' }, as('s4', '4444'))).s, 400);
  });
  await test('指派與強制放回限管理員；非管理員被擋', async () => {
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'assign', to: 's2' }, as('s2', '2222'))).s, 403);
    const r = await a.call('POST', `/team/${cat.id}/owner`, { action: 'assign', to: 's2' }, as('s1', '1111'));
    assert.equal(r.s, 200); assert.equal(r.j.ownerName, '黃以寗');
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'assign', to: 's9' }, as('s1', '1111'))).s, 400);
    assert.equal((await a.call('POST', `/team/${cat.id}/owner`, { action: 'release' }, as('s1', '1111'))).s, 200, '管理員可放回別人的學員');
    assert.equal((await a.call('GET', '/team?scope=unclaimed', null, as('s1', '1111'))).j.learners.length, 1);
  });
  await test('分班後的成績歸屬不變：學員的練習只計在他名下，統計只算選到的那一班', async () => {
    const s = (await a.call('POST', '/sessions', { caseId: 'C01', learnerId: amy.id })).j;
    await a.call('POST', `/sessions/${s.id}/ask`, { text: '現在有沒有人指示你操作？' });
    assert.equal((await a.call('POST', `/sessions/${s.id}/decision`, { choice: 'pause', rationale: '資料不足，先暫停補查', review: '核對收款人身分、用途與可核對的資料' })).s, 200);
    const mine = (await a.call('GET', '/team?scope=mine', null, as('s2', '2222'))).j;
    assert.equal(mine.team.count, 1);
    assert.equal((await a.call('GET', '/team?scope=mine', null, as('s4', '4444'))).j.team.count, 0, '賴伯恩的班沒有這筆');
    assert.equal((await a.call('GET', '/team?scope=all', null, as('s4', '4444'))).j.team.count, 1);
    const sum = (await a.call('GET', `/learners/${amy.id}/summary`)).j;
    assert.equal(sum.learner.className, '黃以寗');
  });
  await test('清除全部資料只有管理員能做', async () => {
    assert.equal((await a.call('POST', '/reset-demo', { confirm: 'RESET' }, as('s2', '2222'))).s, 403);
    assert.equal((await a.call('GET', '/team', null, as('s2', '2222'))).j.learners.length, 3, '資料還在');
  });
  a.child.kill();

  console.log('本機展示模式（沒設 PIN）');
  const n = await boot(3452);
  await test('不驗證 PIN，主管身分以選的名字為準；沒指定是管理員', async () => {
    assert.equal((await n.call('GET', '/supervisors')).j.pinRequired, false);
    assert.equal((await n.call('GET', '/supervisor/me', null, as('s3'))).j.name, '劉書翔');
    assert.equal((await n.call('GET', '/supervisor/me')).j.name, '大遊艇');
    const l = (await n.call('POST', '/learners', { name: '阿志', group: '劉書翔組' })).j;
    assert.equal(l.className, '劉書翔');
    assert.equal((await n.call('GET', '/team?scope=mine', null, as('s3'))).j.learners.length, 1);
    assert.equal((await n.call('GET', '/team?scope=mine', null, as('s2'))).j.learners.length, 0);
  });
  n.child.kill();

  console.log('設定與防護');
  await test('亂猜 PIN 只會鎖到猜的人，不會讓正確的主管登不進去；猜的人自己被鎖', async () => {
    const g = await boot(3453, { SUPERVISOR_PINS: '大遊艇:1111' });
    const evil = { 'cf-connecting-ip': '9.9.9.9' };
    for (let i = 0; i < 10; i += 1) await g.call('GET', '/supervisor/me', null, { ...as('s1', `bad${i}`), ...evil });
    assert.equal((await g.call('GET', '/supervisor/me', null, { ...as('s1', '1111'), 'cf-connecting-ip': '1.2.3.4' })).s, 200, '另一個來源的正確主管不受影響');
    assert.equal((await g.call('GET', '/supervisor/me', null, { ...as('s1', '1111'), ...evil })).s, 429, '亂猜的來源被鎖');
    g.child.kill();
  });
  await test('全形逗號冒號也能設定；設定寫錯時不會默默變成無驗證', async () => {
    const f = await boot(3454, { SUPERVISOR_PINS: '大遊艇：1111，黃以寗：2222' });
    assert.equal((await f.call('GET', '/supervisor/me', null, as('s2', '2222'))).j.name, '黃以寗');
    f.child.kill();
    const w = await boot(3455, { SUPERVISOR_PINS: '大遊艇=1111' }); // 寫成等號：解析不出任何人
    assert.equal((await w.call('GET', '/supervisors')).j.pinRequired, true);
    assert.equal((await w.call('GET', '/team')).s, 401, '寧可沒人能登入，也不能變成不驗證');
    w.child.kill();
  });
  await test('沒設 PIN 的主管不能用空 PIN 登入；只帶 PIN 不帶身分不能冒用別人的', async () => {
    const g = await boot(3456, { SUPERVISOR_PINS: '大遊艇:1111,黃以寗:2222' });
    assert.equal((await g.call('GET', '/supervisor/me', null, as('s3', ''))).s, 401);
    assert.equal((await g.call('GET', '/supervisor/me', null, as('s3', '1111'))).s, 401);
    assert.equal((await g.call('GET', '/supervisor/me', null, { 'x-supervisor-pin': '1111', 'cf-connecting-ip': '5.5.5.5' })).s, 401, '沒指定身分時，不能把別人的 PIN 當成管理員');
    g.child.kill();
  });

  console.log(failed.length ? `\n失敗 ${failed.length} 項：\n- ${failed.join('\n- ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
