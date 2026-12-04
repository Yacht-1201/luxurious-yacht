'use strict';
// 官方排行、近期新型手法收錄、歷史統計 API 驗收（規則模擬模式，不連網）。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PORT = 3432;
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

(async () => {
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `ti-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  const goodItem = (n) => ({ title: `測試手法 ${n}`, summary: `匿名摘要：民眾接到自稱客服的來電，被要求操作自動提款機，這是第 ${n} 則測試情境。`, sourceUrl: 'https://165.npa.gov.tw/#/article/news/1', date: '2026-12-03', type: '測試' });

  console.log('官方排行與近期新型手法');
  await test('threat-intel：兩個統計期間、各五名，來源與分組齊全', async () => {
    const r = await call('GET', '/threat-intel');
    assert.equal(r.s, 200);
    assert.ok(r.j.periods.length >= 2);
    for (const p of r.j.periods) { assert.equal(p.byCount.length, 5); assert.equal(p.byLoss.length, 5); }
    assert.match(r.j.source.url, /^https:\/\//);
    const ids = r.j.groups.flatMap((g) => g.caseIds);
    for (const id of ['C01', 'C02', 'C06', 'C10']) assert.ok(ids.includes(id), `分組缺 ${id}`);
    assert.equal(new Set(ids).size, ids.length, '案例不應重複出現在兩個分組');
    assert.ok(r.j.feed.length >= 1);
    assert.ok(r.j.feed.every((i) => /^https:\/\//.test(i.sourceUrl) && ['official', 'news'].includes(i.sourceKind)), '每一則都要有來源與來源類型');
    assert.ok(r.j.feed.length >= 7);
  });
  await test('分組不外洩案情：分組標題不含詐騙手法名稱', async () => {
    const r = await call('GET', '/threat-intel');
    for (const g of r.j.groups) assert.doesNotMatch(g.title, /詐騙|假檢警|假投資|釣魚/, g.title);
  });
  await test('收錄：非官方網址、個資、過短摘要都被擋下', async () => {
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), sourceUrl: 'https://example.com/a' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), sourceUrl: 'http://165.npa.gov.tw/a' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), sourceUrl: 'https://evil.gov.tw.example.com/a' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), summary: '請撥打 0912345678 聯絡這位客戶處理問題' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), summary: '太短' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(1), date: '12/03' })).s, 400);
  });
  await test('新聞媒體網址可收錄並標為新聞來源；非白名單網站仍被擋', async () => {
    const ok = await call('POST', '/threat-feed', { ...goodItem(9), sourceUrl: 'https://www.cna.com.tw/news/asoc/202501070346.aspx', period: '2026 年測試' });
    assert.equal(ok.s, 201, JSON.stringify(ok.j));
    assert.equal(ok.j.sourceKind, 'news');
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(10), sourceUrl: 'https://blog.example.com/a' })).s, 400);
    assert.equal((await call('POST', '/threat-feed', { ...goodItem(11), sourceUrl: 'https://cna.com.tw.evil.com/a' })).s, 400);
  });
  await test('收錄成功後出現在 feed 最前面，重複摘要回 409', async () => {
    // 日期用伺服器的「今天」：同一天內以收錄先後排序，新收錄的排最前面（不寫死日期，避免新增種子資料後失效）
    const today = (await call('GET', '/threat-intel')).j.today;
    const r = await call('POST', '/threat-feed', { ...goodItem(2), date: today });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    assert.equal(r.j.draft, null);
    const v = await call('GET', '/threat-intel');
    assert.equal(v.j.feed[0].title, '測試手法 2');
    assert.equal((await call('POST', '/threat-feed', goodItem(2))).s, 409);
  });
  let draftId;
  await test('轉成草稿 → 待覆核 → 發布後才出現在案例清單', async () => {
    const item = (await call('GET', '/threat-intel')).j.feed.find((i) => i.title === '測試手法 2');
    const d = await call('POST', '/drafts', { summary: item.summary, sourceUrl: item.sourceUrl });
    assert.equal(d.s, 201, JSON.stringify(d.j));
    draftId = d.j.id;
    let feed = (await call('GET', '/threat-intel')).j.feed.find((i) => i.title === '測試手法 2');
    assert.equal(feed.draft.status, 'pending');
    assert.ok(!(await call('GET', '/cases')).j.some((c) => c.id === draftId), '未覆核前不可上架');
    const pub = await call('PATCH', `/drafts/${draftId}`, { action: 'publish', revision: d.j.revision, note: '已覆核：內容匿名且與來源一致' });
    assert.equal(pub.s, 200, JSON.stringify(pub.j));
    feed = (await call('GET', '/threat-intel')).j.feed.find((i) => i.title === '測試手法 2');
    assert.equal(feed.draft.status, 'published');
    assert.ok((await call('GET', '/cases')).j.some((c) => c.id === draftId), '覆核發布後應可演練');
  });

  console.log('歷史統計');
  await test('沒有演練時 history 為空且不出錯', async () => {
    const r = await call('GET', '/history');
    assert.equal(r.s, 200);
    assert.equal(r.j.count, 0);
    assert.equal(r.j.averageScore, null);
  });
  await test('完成兩場演練後 history 有分數、評等分布、各案例平均與五維均分', async () => {
    for (const [caseId, choice, why] of [['C01', 'pause', '有人指示客戶匯款，先暫停補查'], ['C07', 'continue', '先繼續核對']]) {
      const s = (await call('POST', '/sessions', { caseId })).j;
      await call('POST', `/sessions/${s.id}/ask`, { text: '現在有沒有人指示你操作？' });
      const d = await call('POST', `/sessions/${s.id}/decision`, { choice, rationale: why, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined });
      assert.equal(d.s, 200, JSON.stringify(d.j));
    }
    const r = (await call('GET', '/history')).j;
    assert.equal(r.count, 2);
    assert.ok(r.sessions.every((x) => x.score >= 0 && x.score <= 100));
    assert.equal(Object.values(r.levels).reduce((a, b) => a + b, 0), 2);
    assert.equal(r.cases.length, 2);
    assert.equal(r.abilities.length, 5);
    assert.ok(r.abilities.every((a) => a.ratio == null || (a.ratio >= 0 && a.ratio <= 1)));
    assert.ok(r.keyRate == null || (r.keyRate >= 0 && r.keyRate <= 100));
  });

  child.kill();
  console.log(`\n通過 ${passed}／失敗 ${failed.length}`);
  if (failed.length) { console.log(failed.join('\n')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
