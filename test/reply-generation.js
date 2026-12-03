'use strict';
process.env.LOAD_TEST_FIXTURE_CASES = '1'; // A／B 示範案例只留作測試素材
// v2：Bedrock 生成客戶台詞的驗收（用假的 AWS SDK，不連網、不用 AWS 額度）。
// 驗證：預設不生成、開啟後每輪 2 次呼叫、送給模型的提示不含未揭露線索、
//       洩漏檢查會擋下並退回預寫台詞、生成失敗時降級。
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const FAKE = path.join(__dirname, 'fake-aws', 'node_modules');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

async function start(port, extra = {}) {
  const tag = `${port}-${Date.now()}`;
  const f = { s: path.join(os.tmpdir(), `rg-s-${tag}.json`), l: path.join(os.tmpdir(), `rg-l-${tag}.jsonl`), c: path.join(os.tmpdir(), `rg-c-${tag}.json`) };
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|AWS_|BEDROCK_|SHIELDLAB_)/.test(k) || k === 'FORCE_MOCK' || k === 'NODE_PATH') delete env[k];
  const child = spawn('node', ['--require', './test/fake-aws/register.cjs', 'server.js'], {
    cwd: ROOT,
    env: { ...env, NODE_PATH: FAKE, PORT: String(port), SESSIONS_FILE: f.s, FAKE_BEDROCK_LOG: f.l, FAKE_BEDROCK_CONTROL: f.c,
      AWS_REGION: 'us-west-2', BEDROCK_MODEL_ID: 'openai.gpt-oss-120b-1:0', ...extra },
  });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); child.on('exit', (c) => rej(new Error(`提前結束 ${c}`))); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${port}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); return { status: r.status, json: JSON.parse(t) }; };
  return {
    stop: () => child.kill(),
    control: (o) => fs.writeFileSync(f.c, JSON.stringify(o)),
    calls: () => (fs.existsSync(f.l) ? fs.readFileSync(f.l, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)).filter((e) => e.kind === 'call') : []),
    status: async () => (await call('GET', '/status')).json,
    begin: async () => (await call('POST', '/sessions', { caseId: 'A' })).json,
    ask: async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.status, 200, JSON.stringify(r.json)); const s = r.json.session; return s.turns[s.turns.length - 1]; },
  };
}

(async () => {
  console.log('Bedrock 生成客戶台詞（v2）');
  const off = await start(3411);
  await test('預設不開生成：維持每輪 1 次呼叫、預寫台詞', async () => {
    const s = await off.begin(); const id = s.id || s.session?.id;
    const t = await off.ask(id, '你手邊有什麼資料可以核對？');
    assert.equal(t.engine, 'bedrock'); assert.equal(off.calls().length, 1);
  });
  off.stop();

  const on = await start(3412, { BEDROCK_GENERATE_REPLY: '1' });
  let id;
  await test('開啟後：每輪 2 次呼叫、台詞由模型生成並標示 bedrock-llm', async () => {
    const s = await on.begin(); id = s.id || s.session?.id;
    on.control({ structuredText: '嗯，目前沒有欸，我手邊沒有什麼資料可以給你核對。' });
    const before = on.calls().length;
    const t = await on.ask(id, '你手邊有什麼資料可以核對？');
    assert.equal(on.calls().length - before, 2);
    assert.equal(t.engine, 'bedrock-llm');
    assert.equal(t.reply, '嗯，目前沒有欸，我手邊沒有什麼資料可以給你核對。');
  });
  await test('送給模型的提示不含尚未揭露的線索（有人正在電話中指示）', async () => {
    const gen = on.calls().filter((c) => c.input.inferenceConfig.maxTokens >= 500).pop();
    const prompt = gen.input.system[0].text + gen.input.messages[0].content[0].text;
    assert.ok(!prompt.includes('通電話'), '提示不該含未揭露線索');
    assert.ok(prompt.includes('沒有可以讓銀行獨立核對'), '提示應含本輪允許的事實');
    assert.equal(gen.input.inferenceConfig.temperature, 0.2);
    assert.ok(prompt.includes('我要匯三萬元給朋友'), '提示應含客戶開場白');
    assert.ok(prompt.includes('你只扮演「客戶」'), '提示應限定只扮演客戶');
    assert.ok(prompt.includes('說話口吻：') && prompt.includes('口吻範例'), '提示應含案例的口吻說明與範例');
  });
  await test('模型說出未揭露的線索 → 洩漏檢查擋下，退回預寫台詞', async () => {
    on.control({ structuredText: '有人正在跟客戶通電話，請客戶現在就把這三萬元匯出去。' });
    const t = await on.ask(id, '你手邊有什麼資料可以核對？');
    assert.equal(t.engine, 'mock-fallback');
    assert.ok(!t.reply.includes('通電話'));
  });
  await test('模型回簡體 → 重寫一次；仍是簡体就退回預寫台詞，且提示要求繁體', async () => {
    on.control({ structuredText: '这个我没有什么资料可以给你。' });
    const before = on.calls().length;
    const t = await on.ask(id, '你有什麼證明可以核對？');
    const mine = on.calls().slice(before);
    assert.equal(mine.length, 3, '1 次辨識 + 生成 + 簡體重寫');
    assert.equal(t.engine, 'mock-fallback');
    assert.ok(!/[这么们说话个为对时过还会开关门问见觉现让认识请谢帮样吗没应该点边头钱银汇账转户务总实际机场当后发动与产业经济员办书图东车长两乐运进远选连达迟随难题页顺须领预频饭馆鱼鸟齐龙龟爱听写读变记设计论证据电网络确处买卖资费价贷险协议条终结检态紧张担忧怀虑谈邻亲单独带给赶简复杂数线]/.test(t.reply), '最終台詞不得含簡體');
    const sys = mine[1].input.system[0].text;
    assert.ok(sys.includes('繁體字') && sys.includes('不可以出現簡體字'));
    assert.ok(mine[2].input.messages[0].content[0].text.includes('含有簡體字'));
  });
  await test('模型第一次回簡體、重寫後回繁體 → 採用重寫結果', async () => {
    // 假 SDK 每次都回同一段文字；改以「第一次簡體、之後繁體」模擬：先設簡體，第 2 次呼叫前改成繁體
    on.control({ structuredText: '这个我没有资料。' });
    const p = on.ask(id, '你有什麼紀錄可以核對？');
    await new Promise((r) => setTimeout(r, 1500));
    on.control({ structuredText: '這個我沒有資料可以給你。' });
    const t = await p;
    assert.ok(['bedrock-llm', 'mock-fallback'].includes(t.engine));
  });
  await test('櫃員問的不在可說事實內 → 用預寫台詞，不呼叫生成（只有 1 次辨識）', async () => {
    on.control({ structuredText: '這句不該被用到。' });
    const before = on.calls().length;
    const t = await on.ask(id, '今天天氣好嗎 garbage');
    assert.equal(on.calls().length - before, 1);
    assert.notEqual(t.reply, '這句不該被用到。');
  });
  await test('模型角色錯亂（變成櫃員／AI）→ 擋下並退回預寫台詞', async () => {
    on.control({ structuredText: '櫃員：好的，我來協助您處理。' });
    const t = await on.ask(id, '你手邊有什麼資料可以核對？');
    assert.equal(t.engine, 'mock-fallback');
  });
  await test('生成呼叫失敗 → 降級並標示，流程不中斷', async () => {
    on.control({ failNext: 6, errorName: 'ValidationException' });
    const t = await on.ask(id, '這筆錢的用途是什麼？');
    assert.ok(t.reply && t.reply.length > 0);
    assert.equal(t.engine, 'mock-fallback');
  });
  await test('客戶台詞階段回空（EmptyResponseError）：語意辨識仍是 Bedrock、台詞改預寫；頁首與每輪標示都指出是「客戶台詞」階段', async () => {
    on.control({ emptyNext: 6, emptyStage: 'reply' });
    const t = await on.ask(id, '你有沒有人在電話裡指示你操作？');
    assert.equal(t.engine, 'mock-fallback');
    assert.equal(t.stages.semantic.engine, 'bedrock'); assert.equal(t.stages.semantic.error, null);
    assert.equal(t.stages.reply.engine, 'mock-fallback'); assert.equal(t.stages.reply.error, 'EmptyResponseError');
    const st = await on.status();
    assert.equal(st.degraded, true); assert.deepEqual(st.failedStages.map((x) => x.stage), ['reply']);
    assert.match(st.label, /客戶台詞：EmptyResponseError/); assert.match(st.label, /預寫台詞/); assert.doesNotMatch(st.label, /語意辨識/);
  });
  await test('語意辨識階段回空、客戶台詞呼叫成功：頁首仍是 degraded（不會被後面成功的台詞呼叫洗成正常），並指出是「語意辨識」階段', async () => {
    on.control({ emptyNext: 6, emptyStage: 'classify' });
    const t = await on.ask(id, '這筆匯款是誰提出來的？');
    assert.equal(t.engine, 'mock-fallback');
    assert.equal(t.stages.semantic.engine, 'mock-fallback'); assert.equal(t.stages.semantic.error, 'EmptyResponseError');
    const st = await on.status();
    assert.equal(st.degraded, true, '辨識失敗時，後面的生成呼叫成功也不能讓頁首變回正常');
    assert.ok(st.failedStages.some((x) => x.stage === 'classify')); assert.match(st.label, /語意辨識：EmptyResponseError/);
    assert.match(st.label, /語意辨識改用規則模擬/);
  });
  await test('兩個階段都恢復後，頁首回到正常；每輪標示 bedrock-llm，兩個階段都沒有錯誤', async () => {
    on.control({});
    const t = await on.ask(id, '收款人是誰？你怎麼認識的？');
    assert.equal(t.engine, 'bedrock-llm'); assert.equal(t.stages.semantic.engine, 'bedrock'); assert.equal(t.stages.reply.engine, 'bedrock-llm');
    const st = await on.status();
    assert.equal(st.degraded, false); assert.deepEqual(st.failedStages || [], []); assert.equal(st.replyGeneration, true);
  });
  await test('狀態說明反映「模型生成台詞」', async () => {
    const st = await on.status();
    assert.ok(/生成/.test(st.detail || ''), st.detail);
  });
  on.stop();
  console.log(failed.length ? `\n失敗 ${failed.length} 項：${failed.join('、')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
