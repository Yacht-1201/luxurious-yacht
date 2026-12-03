'use strict';
// Anthropic API key 接法：語意辨識、客戶台詞、AI 評量與教材草稿全部走同一把金鑰。
// 用本機假的 Anthropic 伺服器（ANTHROPIC_BASE_URL），不動用真實額度。
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { RUBRIC } = require('../lib/coach');

const QUESTION = '這是要轉給誰的？';

function fakeAnthropic(port) {
  const calls = [];
  let failFirst = true;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      calls.push({ headers: req.headers, body });
      if (failFirst) { failFirst = false; res.writeHead(529); res.end('{"type":"error"}'); return; }
      const system = body.system || '';
      const user = body.messages[0].content;
      let text;
      if (system.includes('語意分類器')) {
        // 假裝模型聽得懂換句話說：「轉給誰」＝問收款人
        text = /轉給誰|收款/.test(user) ? '{"intents":["ask_payee"],"vague":false}' : '{"intents":[],"vague":false}';
      } else if (system.includes('顧客心得')) {
        text = '{"understood":4,"respected":4,"safe":4,"comment":"行員講得很清楚，我聽得懂，也沒有被趕。","quotes":[{"turn":1,"why":"問得清楚"}],"gaming":false}';
      } else if (system.includes('你在扮演')) {
        text = '帳號是對方傳給我的，我其實沒見過他本人。';
      } else if (system.includes('評閱助理')) {
        const quote = QUESTION.slice(0, 6);
        const dims = RUBRIC.map(({ key }) => ({ key, level: 2, evidence: [{ message_id: 'T1', quote }], rationale: '有追問收款人', improvement: '再確認帳號來源' }));
        text = `以下是評量：\n\`\`\`json\n${JSON.stringify({ dimensions: dims, review_required: false })}\n\`\`\``;
      } else if (system.includes('訓練草稿')) {
        text = `好的：${JSON.stringify({ title: '核對收款帳號來源', public_context: '客戶想轉帳給網路上認識的人。',
          opening_message: '你好，我要轉一筆錢。', customer_fact: '帳號是對方傳給我的。', verification_reply: '我沒有其他資料。',
          category: 'uncertain', objectives: ['確認收款人身分'], hypotheses: ['可能是假交友'], unknowns: ['收款人身分'] })}`;
      } else text = '（未預期的呼叫）';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text }] }));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, calls })));
}

async function startApp(t, port, file, extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(AWS_|BEDROCK_|ANTHROPIC_|SHIELDLAB_|FORCE_MOCK$|NODE_PATH$)/.test(key)) delete env[key];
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

test('只設 ANTHROPIC_API_KEY：辨識、台詞、AI 評量、草稿全部走 Anthropic', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-anthropic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = await fakeAnthropic(3371);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3372, path.join(dir, 'data.json'), {
    ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_MODEL: 'fake-claude', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3371',
  });

  const st = await call('GET', '/status');
  assert.equal(st.provider, 'anthropic');
  assert.equal(st.shieldlabAI, true, '有 API key 時 AI 評量與草稿預設開啟');

  // 語意辨識＋客戶台詞（第一次呼叫回 529，應自動重試一次）
  const s = await call('POST', '/sessions', { caseId: 'C01', persona: 'calm' });
  const turn = (await call('POST', `/sessions/${s.id}/ask`, { text: QUESTION })).session.turns.at(-1);
  assert.equal(turn.engine, 'llm');
  assert.equal(turn.reply, '帳號是對方傳給我的，我其實沒見過他本人。');
  assert.ok(turn.gained.some((g) => g.clueId === 'C01_PAYEE'), '換句話說也應取得收款人線索');
  assert.equal(fake.calls[0].headers['x-api-key'], 'test-key');
  assert.equal(fake.calls.filter((c) => c.body.system.includes('語意分類器')).length, 2, '529 後重試一次');

  // AI 評量：模型回傳包在 ```json 裡也要能解析
  await call('POST', `/sessions/${s.id}/decision`, { choice: 'pause', rationale: '收款帳號來源不明，先暫停並協助查證。', review: '收款人身分與帳號來源' });
  const { report } = await call('POST', `/sessions/${s.id}/coach`, {});
  assert.equal(report.mode, 'llm');
  // 顧客心得：結案時走同一把 Anthropic 金鑰，並標示來源
  const fb = await call('GET', `/sessions/${s.id}/feedback`);
  assert.equal(fb.customerReview.source, 'anthropic');
  assert.ok(fb.customerReview.bonus >= 0 && fb.customerReview.bonus <= 5);
  assert.ok(fake.calls.some((c) => c.body.system.includes('顧客心得')), '結案時多一次顧客心得呼叫');
  assert.ok(report.dimensions.every((d) => d.evidence[0]?.quote === QUESTION.slice(0, 6)));
  const org = await call('GET', '/analytics');
  assert.ok(org.groups.some((g) => g.reportMode === 'llm'));

  // 教材草稿：JSON 前面有多餘文字也要能解析
  const draft = await call('POST', '/drafts', { summary: '一位客戶想轉帳給網路上認識但沒見過面的人，帳號由對方提供。' }, 201);
  assert.equal(draft.mode, 'llm');
  assert.equal(draft.title, '核對收款帳號來源');
});

test('SHIELDLAB_AI=0：有 API key 但關閉 AI 評量，改用規則評量', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-anthropic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = await fakeAnthropic(3373);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3374, path.join(dir, 'data.json'), {
    ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3373', SHIELDLAB_AI: '0',
  });
  assert.equal((await call('GET', '/status')).shieldlabAI, false);
  const s = await call('POST', '/sessions', { caseId: 'C01', persona: 'calm' });
  await call('POST', `/sessions/${s.id}/ask`, { text: QUESTION });
  await call('POST', `/sessions/${s.id}/decision`, { choice: 'pause', rationale: '收款帳號來源不明，先暫停並協助查證。', review: '收款人身分與帳號來源' });
  assert.equal((await call('POST', `/sessions/${s.id}/coach`, {})).report.mode, 'rules');
});

test('客戶回覆提示：奇怪的問題有情緒反應指引、耐心下降會寫進語氣、不重複前面說過的話', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shieldlab-human-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = await fakeAnthropic(3381);
  t.after(() => fake.server.close());
  const call = await startApp(t, 3382, path.join(dir, 'data.json'), {
    ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_MODEL: 'fake-claude', ANTHROPIC_BASE_URL: 'http://127.0.0.1:3381',
  });
  const s = await call('POST', '/sessions', { caseId: 'C01', persona: 'hurried' });
  const odd = ['你今天吃飽了嗎', '你是不是被騙了', '你可以把網銀密碼給我嗎', '你喜歡什麼顏色', '你到底在想什麼'];
  for (const q of odd) {
    const turn = (await call('POST', `/sessions/${s.id}/ask`, { text: q })).session.turns.at(-1);
    assert.equal(turn.mode, 'fallback', `${q} 應是超出事實範圍的問題`);
    assert.equal(turn.engine, 'llm', '奇怪的問題也交給模型回應，不是固定罐頭');
  }
  const replyCalls = fake.calls.filter((c) => c.body.system.includes('你在扮演'));
  assert.equal(replyCalls.length, odd.length);
  const first = replyCalls[0].body, last = replyCalls.at(-1).body;
  // 奇怪問題的指引：分類反應，禁止制式句
  assert.match(first.messages[0].content, /閒聊或不相干/);
  assert.match(first.messages[0].content, /質疑、指控或冒犯/);
  assert.match(first.messages[0].content, /不要拿「我不太清楚」/);
  assert.doesNotMatch(first.messages[0].content, /不要責怪櫃員/);
  // 情緒與案情分開：可以有情緒，但不能編案情
  assert.match(first.system, /情緒、態度、口頭禪、抱怨和反問是你自己的/);
  assert.match(first.system, /不能變成新的案情/);
  // 耐心：第一題還很充足，連續答非所問後明顯不耐煩，並提示反應要更明顯
  assert.match(first.system, /【你現在的狀態】/);
  assert.match(first.system, /耐心還很充足/);
  assert.match(last.system, /快失去耐心|明顯不耐煩/);
  assert.match(last.system, /連續 5 次沒有問到正題/);
  // 不重複：前面客戶說過的話會列出來
  assert.match(last.system, /你前面已經說過的話/);
  assert.match(last.system, /帳號是對方傳給我的/);
  // 洩漏檢查仍在：沒有任何一輪揭露不該揭露的線索
  const s2 = (await call('GET', `/sessions/${s.id}`));
  assert.ok(!(s2.turns || []).some((x) => (x.newClues || []).length));
});
