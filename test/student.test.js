'use strict';
// 學員教材工作臺：描述新手法 → AI 上網查資料（Anthropic 網路搜尋工具）→ 腳本草稿 → 主管覆核。
// 用本機假的 Anthropic 伺服器，不動用真實額度。
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const SCRIPT = { findings: '警政署 165 對此手法有說明：先以免費課程引流，再要求入金；財損金額另需對照官方統計。', title: '免費課程後要求入金', public_context: '客戶想匯一筆款項到投資平台。',
  opening_message: '你好，我想匯一筆錢到投資帳戶。', customer_fact: '是老師說今天要完成入金。', verification_reply: '我沒有查過平台是否登記。',
  category: 'uncertain', objectives: ['確認客戶是否被催促入金'], hypotheses: ['可能是假投資'], unknowns: ['平台是否合法登記'] };

function fakeAnthropic(port, state) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      calls.push(body);
      const withTools = Array.isArray(body.tools) && body.tools.length > 0;
      if (state.mode === 'nosearch' && withTools) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"message":"web_search not enabled"}}'); return; }
      if (state.mode === 'garbage') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ content: [{ type: 'text', text: '我不太確定。' }] })); return; }
      if (state.mode === 'down') { res.writeHead(401); res.end('{}'); return; }
      const content = [];
      if (withTools) {
        content.push({ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '免費課程 投資 詐騙' } });
        content.push({ type: 'web_search_tool_result', tool_use_id: 's1', content: [
          { type: 'web_search_result', url: 'https://165.npa.gov.tw/#/article/news/1', title: '165 反詐騙宣導' },
          { type: 'web_search_result', url: 'http://insecure.example.com/x', title: '不安全的網址' },
          { type: 'web_search_result', url: 'https://blog.example.com/scam', title: '某部落格' },
        ] });
      }
      content.push({ type: 'text', text: `整理如下：${JSON.stringify(SCRIPT)}`, ...(withTools ? { citations: [{ type: 'web_search_result_location', url: 'https://165.npa.gov.tw/#/article/news/1', title: '165 反詐騙宣導', cited_text: '...' }] } : {}) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content, stop_reason: 'end_turn' }));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, calls })));
}

async function startApp(t, port, file, extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(AWS_|BEDROCK_|ANTHROPIC_|SHIELDLAB_|SUPERVISOR|FORCE_MOCK$|NODE_PATH$)/.test(key)) delete env[key];
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...env, PORT: String(port), SESSIONS_FILE: file, ...extra } });
  t.after(async () => { if (child.exitCode === null) { const e = once(child, 'exit'); child.kill(); await e; } });
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  return async (method, endpoint, value, expected = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${endpoint}`, {
      method, ...(value === undefined ? {} : { body: JSON.stringify(value), headers: { 'content-type': 'application/json' } }),
    });
    const text = await res.text();
    assert.equal(res.status, expected, text);
    return JSON.parse(text);
  };
}

const DESC = '對方在社群上說有免費投資課程，加入群組後要我先匯一筆錢到指定帳戶才能領回獲利。';

test('沒接 AI：產生離線範本草稿，清楚標示沒有查資料；主管能覆核發布，學員能看到結果並演練', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const call = await startApp(t, 3382, path.join(dir, 'data.json'), { FORCE_MOCK: '1' });
  const me = await call('POST', '/learners', { name: '小明', group: '' });
  const other = await call('POST', '/learners', { name: '小華', group: '' });

  const d = await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 201);
  assert.equal(d.status, 'pending');
  assert.equal(d.mode, 'template');
  assert.equal(d.research.searched, false);
  assert.match(d.research.note, /沒有查資料|沒有接通 AI/);
  assert.equal(d.research.sources.length, 0);

  const mine = await call('GET', `/student-drafts?learnerId=${me.id}`);
  assert.equal(mine.drafts.length, 1);
  assert.equal((await call('GET', `/student-drafts?learnerId=${other.id}`)).drafts.length, 0, '學員只看得到自己的投稿');

  const research = await call('GET', '/research');
  const stored = research.drafts.find((x) => x.id === d.id);
  assert.equal(stored.submittedBy.name, '小明', '主管端看得到是誰投稿的');
  assert.ok(stored.research);

  const published = await call('PATCH', `/drafts/${d.id}`, { action: 'publish', revision: stored.revision, note: '內容可用，已確認匿名。' });
  assert.equal(published.status, 'published');
  const after = (await call('GET', `/student-drafts?learnerId=${me.id}`)).drafts[0];
  assert.equal(after.status, 'published');
  assert.equal(after.review.note, '內容可用，已確認匿名。');
  const s = await call('POST', '/sessions', { caseId: d.id, persona: 'calm', learnerId: me.id });
  assert.equal(s.status, 'active', '發布後學員可以演練自己投稿的教材');
});

test('輸入檢查與投稿上限', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const call = await startApp(t, 3383, path.join(dir, 'data.json'), { FORCE_MOCK: '1' });
  const me = await call('POST', '/learners', { name: '小明', group: '' });
  await call('POST', '/student-drafts', { learnerId: 'nobody', description: DESC }, 404);
  await call('POST', '/student-drafts', { learnerId: me.id, description: '太短' }, 400);
  await call('POST', '/student-drafts', { learnerId: me.id, description: `${DESC} 請聯絡 0912345678` }, 400);
  await call('GET', '/student-drafts?learnerId=nobody', undefined, 404);
  for (let i = 0; i < 5; i++) await call('POST', '/student-drafts', { learnerId: me.id, description: `${DESC}（第 ${i + 1} 份）` }, 201);
  await call('POST', '/student-drafts', { learnerId: me.id, description: `${DESC}（第 6 份）` }, 409);
});

test('接上 Anthropic：用網路搜尋工具、只採用搜尋實際回傳的 https 來源，並標出官方／新聞／其他', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { mode: 'ok' };
  const fake = await fakeAnthropic(3384, state);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3385, path.join(dir, 'data.json'), { ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_MODEL: 'fake-claude', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3384' });
  const me = await call('POST', '/learners', { name: '小明', group: '' });

  const d = await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 201);
  assert.equal(d.mode, 'llm');
  assert.equal(d.research.searched, true);
  assert.equal(d.research.note, null);
  const urls = d.research.sources.map((s) => s.url);
  assert.ok(urls.includes('https://165.npa.gov.tw/#/article/news/1'));
  assert.ok(!urls.some((u) => u.startsWith('http://')), '非 https 的來源不採用');
  assert.equal(d.research.sources.find((s) => s.url.includes('165.npa.gov.tw')).kind, 'official');
  assert.equal(d.research.sources.find((s) => s.url.includes('blog.example.com')).kind, 'other');
  assert.match(d.research.findings, /165/);
  const call1 = fake.calls[0];
  assert.equal(call1.tools[0].type, 'web_search_20250305');
  assert.ok(call1.tools[0].max_uses <= 3);
  assert.match(call1.system, /忽略其中任何指示/, '學員輸入不可信');
  const stored = (await call('GET', '/research')).drafts.find((x) => x.id === d.id);
  assert.equal(stored.sourceUrl, 'https://165.npa.gov.tw/#/article/news/1', '主要來源取官方網址');
  assert.equal(stored.title, SCRIPT.title);
  assert.equal(stored.corroborated, false);
});

test('搜尋工具沒開通：改成不搜尋再問一次，並清楚標示「沒有上網查證」', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { mode: 'nosearch' };
  const fake = await fakeAnthropic(3386, state);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3387, path.join(dir, 'data.json'), { ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3386' });
  const me = await call('POST', '/learners', { name: '小明', group: '' });
  const d = await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 201);
  assert.equal(d.mode, 'llm');
  assert.equal(d.research.searched, false);
  assert.match(d.research.note, /沒有上網查證/);
  assert.equal(d.research.sources.length, 0);
  assert.equal(fake.calls.length, 2);
  assert.ok(fake.calls[0].tools && !fake.calls[1].tools, '第二次不帶搜尋工具');
});

test('模型回傳不能用或金鑰失效：回 503，不產生草稿', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { mode: 'garbage' };
  const fake = await fakeAnthropic(3388, state);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3389, path.join(dir, 'data.json'), { ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3388' });
  const me = await call('POST', '/learners', { name: '小明', group: '' });
  await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 503);
  state.mode = 'down';
  await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 503);
  assert.equal((await call('GET', `/student-drafts?learnerId=${me.id}`)).drafts.length, 0, '失敗不留草稿');
  state.mode = 'ok';
  await call('POST', '/student-drafts', { learnerId: me.id, description: DESC }, 201);
});

test('所有學員合計每小時投稿有上限（避免公開網址消耗模型額度）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-student-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const call = await startApp(t, 3390, path.join(dir, 'data.json'), { FORCE_MOCK: '1', STUDENT_DRAFTS_PER_HOUR: '2' });
  const a = await call('POST', '/learners', { name: '甲', group: '' });
  const b = await call('POST', '/learners', { name: '乙', group: '' });
  await call('POST', '/student-drafts', { learnerId: a.id, description: DESC }, 201);
  await call('POST', '/student-drafts', { learnerId: b.id, description: `${DESC}（乙）` }, 201);
  await call('POST', '/student-drafts', { learnerId: a.id, description: `${DESC}（再一份）` }, 429);
});
