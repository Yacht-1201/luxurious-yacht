'use strict';
// 客戶語言：設成英文時，客戶只聽得懂英文。用中文問 → 客戶聽不懂，不揭露任何資訊、耐心下降；改用英文才答得出來。
// 規則模擬模式，不連網。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spokenLanguageMismatch } = require('../lib/engine');

const ROOT = path.join(__dirname, '..');
const PORT = 3447;
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

(async () => {
  console.log('\n[判斷] 提問是不是客戶聽得懂的語言');
  await test('英文客戶：純中文、中英夾雜（中文為主）算聽不懂；純英文、英文句夾一個中文名詞算聽得懂', async () => {
    assert.equal(spokenLanguageMismatch('收款人是誰？', 'en'), true);
    assert.equal(spokenLanguageMismatch('Who 是 the 收款人?', 'en'), true);
    assert.equal(spokenLanguageMismatch('Who is the payee of this transfer?', 'en'), false);
    assert.equal(spokenLanguageMismatch('Could you tell me who the 收款人 is for this transfer today?', 'en'), false);
    assert.equal(spokenLanguageMismatch('5000', 'en'), false);
  });
  await test('國語客戶不受影響（說英文也照常處理，不在這一層擋）', async () => {
    assert.equal(spokenLanguageMismatch('收款人是誰？', 'zh'), false);
    assert.equal(spokenLanguageMismatch('Who is the payee?', 'zh'), false);
  });


  console.log('\n[規則模式英文辨識] 英文提問要認得出意圖');
  await test('每個意圖至少三種英文問法都辨識得出來（含 C13 專屬意圖）', async () => {
    const fs = require('node:fs');
    const mock = require('../lib/mock');
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'intents.json'), 'utf8'));
    const c13 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'cases', 'case-c13.json'), 'utf8')).intents;
    const lib = [...base, ...c13];
    const cases = {
      ask_initiator: ['Who suggested this transfer?', 'Was it your own decision to send this money?', 'Did someone ask you to do this?'],
      ask_third_party: ['Is anyone telling you what to do right now?', 'Are you on the phone with someone?', 'Is somebody guiding you through this transfer?'],
      ask_scam_direct: ['Do you think this could be a scam?', 'Have you been tricked by anyone?', 'This looks like fraud to me, are you sure?'],
      ask_urgency: ['Why is it so urgent?', 'Why do you need to send it today?', 'Could this wait until tomorrow?'],
      ask_docs: ['Do you have any documents I can check?', 'Can you show me a screenshot or receipt?', 'Is there any proof of this arrangement?'],
      ask_payee: ['Who is the recipient?', 'What is the name of your friend?', 'How did you meet this person?'],
      ask_purpose: ['What is this transfer for?', 'What is the purpose of the payment?', 'Why are you sending this money?'],
      ask_liveness: ['Could you turn your head for me?', 'Please wave your hand in front of your face.', 'Can you hold your ID close to the camera?'],
      ask_callback: ['May I call you back on the number we have on file?', 'Could you come to the branch in person?', 'Let me call back to your registered number.'],
      ask_identity_info: ['Which branch did you visit last time?', 'What is your date of birth on file?', 'Can you tell me the phone number we have registered?'],
    };
    for (const [id, qs] of Object.entries(cases)) {
      assert.ok(lib.some((i) => i.id === id), `意圖 ${id} 不存在`);
      for (const q of qs) assert.ok(mock.classify({ text: q, intentLibrary: lib }).intents.includes(id), `「${q}」應辨識為 ${id}`);
    }
  });
  await test('英文寒暄不算模糊；太短或空泛的英文算模糊', async () => {
    const mock = require('../lib/mock');
    const lib = JSON.parse(require('node:fs').readFileSync(path.join(ROOT, 'data', 'intents.json'), 'utf8'));
    assert.equal(mock.classify({ text: 'Hello, how can I help you today?', intentLibrary: lib }).vague, false);
    assert.equal(mock.classify({ text: 'What?', intentLibrary: lib }).vague, true);
    assert.equal(mock.classify({ text: 'Tell me more', intentLibrary: lib }).vague, true);
  });

  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `lang-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); child.on('exit', (c) => rej(new Error(`伺服器提前結束 ${c}`))); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* */ } return { s: r.status, j }; };
  const ask = async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j.session; };
  const last = (s) => s.turns[s.turns.length - 1];
  const start = async (lang) => (await call('POST', '/sessions', { caseId: 'C01', persona: 'calm', lang })).j;

  try {
    console.log('\n[英文客戶] 用中文問');
    await test('中文提問：客戶用英文說聽不懂，附中文字幕；沒有取得任何資訊', async () => {
      const a = await start('en');
      assert.equal(a.lang, 'en');
      const s1 = await ask(a.id, '收款人是誰？');
      const t = last(s1);
      assert.equal(t.mode, 'language');
      assert.equal(t.engine, 'language');
      assert.equal(t.lang, 'en');
      assert.match(t.foreign.text, /understand|speak English/i);
      assert.match(t.reply, /聽不懂|英文/);
      assert.equal(t.gained.length, 0);
      assert.equal(s1.obtained.length, 0, '客戶聽不懂，不能因此揭露任何資訊');
      assert.equal(t.nudge, null);
    });
    await test('聽不懂也要付出代價：算一輪、耐心掉得比一般問題多', async () => {
      const a = await start('en');
      const s1 = await ask(a.id, '收款人是誰？');
      assert.equal(s1.turns.length, 1);
      assert.equal(s1.pressure.patience, 100 - 6 - 8, '每輪 −6，沒聽懂再 −8');
    });
    await test('再用中文，語氣一次比一次急（三種說法輪流）', async () => {
      const a = await start('en');
      const texts = [];
      for (const q of ['收款人是誰？', '這筆錢要做什麼？', '有沒有人叫你匯？']) texts.push(last(await ask(a.id, q)).foreign.text);
      assert.equal(new Set(texts).size, 3);
      assert.match(texts[2], /hurry/i);
    });
    await test('改用英文提問：客戶正常回答、取得線索', async () => {
      const a = await start('en');
      await ask(a.id, '收款人是誰？');
      const s2 = await ask(a.id, 'Who is the payee of this transfer?');
      const t = last(s2);
      assert.notEqual(t.mode, 'language');
      assert.ok(t.gained.length >= 1 || t.mode === 'answer', '英文提問應被辨識');
    });

    console.log('\n[國語客戶] 不受影響');
    await test('國語客戶用中文問照常回答', async () => {
      const a = await start('zh');
      const t = last(await ask(a.id, '收款人是誰？'));
      assert.equal(t.mode, 'answer');
    });
  } finally { child.kill(); }
  console.log(failed.length ? `\n失敗 ${failed.length} 項：${failed.join('、')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
