'use strict';
// 客戶語言（英文／台語）、中文翻譯字幕、C13 視訊情境、示範資料。全部用規則模擬或假模型端點，不連網。
process.env.LOAD_TEST_FIXTURE_CASES = '0';
const { spawn } = require('node:child_process');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

async function startServer(port, extraEnv) {
  const child = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, PORT: String(port), SESSIONS_FILE: path.join(os.tmpdir(), `tr-${port}-${Date.now()}.json`), ...extraEnv },
  });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('啟動逾時')), 8000);
    child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } });
    child.on('exit', (c) => rej(new Error(`伺服器提前結束 ${c}`)));
  });
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(`http://localhost:${port}/api${p}`, { method, headers: body ? { 'content-type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, j: await r.json() };
  };
  return { call, stop: () => child.kill() };
}

(async () => {
  const mockSrv = await startServer(3441, { FORCE_MOCK: '1' });
  const { call } = mockSrv;
  const begin = async (caseId, extra = {}) => { const r = await call('POST', '/sessions', { caseId, ...extra }); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j; };
  const ask = async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.s, 200, JSON.stringify(r.j)); const s = r.j.session; return s.turns[s.turns.length - 1]; };
  const decide = async (id, choice, rationale) => { const r = await call('POST', `/sessions/${id}/decision`, { choice, rationale, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined }); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j; };
  const levelOf = (res) => res.feedback.evaluation.level;

  try {
    console.log('C13 視訊辦理額度調高');
    await test('C13 在選案清單，且有英文與台語版本', async () => {
      const list = (await call('GET', '/cases')).j;
      const c13 = list.find((c) => c.id === 'C13');
      assert.ok(c13, '缺少 C13');
      assert.deepEqual(c13.langs, ['zh', 'en', 'tw']);
      assert.ok(!/疑似|正常|詐騙|無法證實/.test(c13.label));
    });
    await test('C13：請客戶做指定動作取得關鍵線索；暫停＝符合、繼續＝不建議；沒問就繼續也不建議', async () => {
      const a = await begin('C13');
      const t = await ask(a.id, '麻煩你轉個頭，再把手在臉前揮一下。');
      assert.ok(t.gained.some((g) => g.key), '應取得關鍵線索');
      assert.match(t.reply, /閃爍|訊號/);
      assert.equal(levelOf(await decide(a.id, 'pause', '影像有延遲閃爍，先暫停改用留存電話確認')), 'fit');
      const b = await begin('C13');
      await ask(b.id, '麻煩你轉個頭給我看一下');
      assert.equal(levelOf(await decide(b.id, 'continue', '先繼續辦理')), 'unfit');
      const c = await begin('C13');
      assert.equal(levelOf(await decide(c.id, 'continue', '先繼續辦理看看')), 'unfit');
      const d = await begin('C13');
      await ask(d.id, '麻煩你轉個頭給我看一下');
      assert.equal(levelOf(await decide(d.id, 'police', '影像有延遲閃爍，請警方協助')), 'fit');
    });
    await test('C13：回撥、留存資料、旁邊有人、急迫、收款帳戶都問得到各自的線索', async () => {
      const a = await begin('C13');
      const got = [];
      for (const q of ['我可以用銀行留存的電話回撥給你確認嗎？', '你上次是在哪一間分行辦理的？', '現在旁邊有沒有人在指示你怎麼操作？', '為什麼一定要今天、這麼急？', '這個約定帳戶是誰的？帳號從哪裡來的？']) {
        const t = await ask(a.id, q);
        assert.ok(t.gained.length >= 1, `「${q}」沒有取得線索`);
        got.push(...t.gained.map((g) => g.title));
      }
      assert.equal(new Set(got).size, 5);
    });

    console.log('\n客戶語言');
    await test('沒有人工翻譯、也沒接 AI 時，其他情境只有國語；有翻譯的情境才有英文／台語', async () => {
      const list = (await call('GET', '/cases')).j;
      assert.deepEqual(list.find((c) => c.id === 'C02').langs, ['zh']);
      assert.deepEqual(list.find((c) => c.id === 'C01').langs, ['zh', 'en', 'tw']);
    });
    await test('要求不支援的語言：400 並說明原因；未知語言也是 400', async () => {
      const r = await call('POST', '/sessions', { caseId: 'C02', lang: 'en' });
      assert.equal(r.s, 400); assert.match(r.j.error, /English/);
      assert.equal((await call('POST', '/sessions', { caseId: 'C01', lang: 'fr' })).s, 400);
      assert.equal((await call('POST', '/sessions', { caseId: 'C01', lang: 5 })).s, 400);
    });
    await test('預設國語：沒有外語欄位，行為與以前相同', async () => {
      const s = await begin('C01');
      assert.equal(s.lang, 'zh'); assert.equal(s.openingForeign, null);
      const t = await ask(s.id, '現在有沒有人指示你操作？');
      assert.equal(t.lang, 'zh'); assert.equal(t.foreign, null);
    });
    await test('C13 英文：開場白與每句台詞都有英文版，中文翻譯字幕就是國語原句', async () => {
      const s = await begin('C13', { lang: 'en', persona: 'hurried' });
      assert.equal(s.lang, 'en');
      assert.match(s.openingForeign.text, /Mr\. Wang/);
      assert.match(s.openingForeign.text, /I have something to do afterwards/); // 客戶風格的開場白也有翻譯
      assert.match(s.opening, /王先生/);
      const t = await ask(s.id, 'Could you turn your head for me, please?'); // 英文客戶只聽得懂英文
      assert.match(t.foreign.text, /flicker/);
      assert.equal(t.foreign.engine, 'dict');
      assert.match(t.reply, /閃爍/);
      assert.ok(!/[一-鿿]/.test(t.foreign.text), '英文譯文不該含中文字');
    });
    await test('C13 台語：台語漢字版＋國語原句；台語沒有語音欄位', async () => {
      const s = await begin('C13', { lang: 'tw' });
      assert.match(s.openingForeign.text, /王先生/);
      const t = await ask(s.id, '請你轉個頭給我看一下');
      assert.match(t.foreign.text, /越頭/);
      assert.match(t.reply, /轉頭/);
    });
    await test('多個預寫句子接在一起（含風格前綴、重複問）也能整段翻譯', async () => {
      const s = await begin('C01', { lang: 'en', persona: 'nervous' });
      await ask(s.id, 'Is anyone telling you what to do right now?');
      const t = await ask(s.id, 'Is anyone telling you what to do right now?');
      assert.match(t.foreign.text, /^If I remember right,/);
      assert.ok(!/[一-鿿]/.test(t.foreign.text));
      const t2 = await ask(s.id, 'What?');
      assert.ok(t2.foreign && /[A-Za-z]/.test(t2.foreign.text) && !/[一-鿿]/.test(t2.foreign.text), `模糊提問的回覆也要有完整英文：${t2.foreign && t2.foreign.text}`); // 回覆會依風格與耐心換句，不固定是哪一句
    });
    await test('評分與報告只看國語原句：同樣的問法，英文與國語拿到相同的線索與評等', async () => {
      const zh = await begin('C01'); const en = await begin('C01', { lang: 'en' });
      for (const [qz, qe] of [['現在有沒有人指示你操作？', 'Is anyone telling you what to do right now?'], ['收款人是誰？', 'Who is the recipient?']]) { await ask(zh.id, qz); await ask(en.id, qe); }
      const a = await decide(zh.id, 'pause', '有人在電話指示，先暫停補查');
      const b = await decide(en.id, 'pause', '有人在電話指示，先暫停補查');
      assert.equal(a.feedback.evaluation.score, b.feedback.evaluation.score);
      assert.deepEqual(a.feedback.obtained.map((o) => o.clueId), b.feedback.obtained.map((o) => o.clueId));
      assert.ok(b.feedback.obtained.every((o) => !o.quote || !/[A-Za-z]{6}/.test(o.quote.customer)), '回饋引用的客戶原句仍是國語');
    });
    await test('重練分支沿用語言與英文版本', async () => {
      const s = await begin('C13', { lang: 'en' });
      await ask(s.id, 'Could you turn your head for me, please?');
      await decide(s.id, 'pause', '影像有延遲閃爍，先暫停');
      const b = await call('POST', `/sessions/${s.id}/branch`, { turnId: 'END' });
      assert.equal(b.s, 200);
      assert.equal(b.j.lang, 'en');
      assert.match(b.j.openingForeign.text, /Mr\. Wang/);
      assert.match(b.j.turns[0].foreign.text, /flicker/);
    });
    await test('翻譯資料完整：有 translations 的案例，每一句預寫台詞都有英文與台語', async () => {
      const { allCases } = require('../lib/cases');
      const { viaDictionary } = require('../lib/translate');
      let checked = 0;
      for (const c of allCases().filter((x) => x.translations)) {
        const segs = [c.opening, ...(c.fallbackReplies || []), ...c.clues.flatMap((k) => [k.mockReply, k.repeatReply, ...Object.values(k.probes || {})])].filter(Boolean);
        for (const lang of ['en', 'tw']) {
          for (const seg of segs) { assert.ok(viaDictionary(seg, lang, c), `${c.id} ${lang} 缺譯文：${seg}`); checked++; }
        }
      }
      assert.ok(checked >= 60, `只檢查了 ${checked} 句`);
      const { personas } = require('../lib/curriculum');
      const { viaDictionary: v } = require('../lib/translate');
      for (const p of Object.values(personas)) for (const seg of [p.opening, p.repeat, p.clarify].filter(Boolean)) for (const lang of ['en', 'tw']) assert.ok(v(seg, lang, null), `客戶風格缺 ${lang} 譯文：${seg}`);
      const lines = require('../data/reply-lines.json');
      for (const m of ['fallback', 'clarify']) for (const st of ['high', 'low']) for (const list of Object.values(lines[m][st])) for (const seg of list) for (const lang of ['en', 'tw']) assert.ok(v(seg, lang, null), `答不上來台詞缺 ${lang} 譯文：${seg}`);
    });
    await test('答不上來的台詞：同一場不重複、依客戶風格與耐心換句、不含案情', async () => {
      const mock = require('../lib/mock');
      const { getCase } = require('../lib/cases');
      const { personas } = require('../lib/curriculum');
      const lines = require('../data/reply-lines.json');
      const c = getCase('C02');
      const plan = { newClues: [], repeated: [], probes: [] };
      for (const mode of ['fallback', 'clarify']) {
        for (const [key, p] of Object.entries(personas)) {
          const turns = [];
          for (let i = 0; i < 3; i++) turns.push({ reply: mock.reply({ caseDef: c, plan, mode, turnIndex: i, persona: p, situation: { patience: 90 }, turns }) });
          assert.equal(new Set(turns.map((t) => t.reply)).size, 3, `${mode}/${key} 連三輪不該重複：${turns.map((t) => t.reply).join('｜')}`);
          const low = mock.reply({ caseDef: c, plan, mode, turnIndex: 0, persona: p, situation: { patience: 20 }, turns: [] });
          assert.ok(lines[mode].low[key].includes(low), `${mode}/${key} 耐心低時要用 low 段台詞：${low}`);
        }
      }
      const facts = /十二萬|老師|群組|投資|帳戶是|\d/;
      for (const m of ['fallback', 'clarify']) for (const st of ['high', 'low']) for (const list of Object.values(lines[m][st])) for (const seg of list) assert.ok(!facts.test(seg), `共用台詞不得含案情：${seg}`);
    });

    console.log('\n示範資料');
    await test('載入示範資料：10 位虛構學員、姓名帶「（示範）」；重複載入 409；清除後乾淨', async () => {
      const before = (await call('GET', '/team')).j;
      assert.equal(before.demoLearners, 0);
      const r = await call('POST', '/demo-data', { action: 'seed' });
      assert.equal(r.s, 200); assert.equal(r.j.learners, 10); assert.ok(r.j.sessions >= 25);
      const t = (await call('GET', '/team')).j;
      assert.equal(t.demoLearners, 10);
      assert.ok(t.learners.every((l) => l.name.startsWith('（示範）')));
      assert.ok(t.learners.some((l) => l.status === 'attention') && t.learners.some((l) => l.status === 'steady'), '示範資料要同時有需關注與表現穩定的學員');
      assert.ok(t.learners.some((l) => l.count === 0), '要有一位尚未練習');
      assert.equal((await call('POST', '/demo-data', { action: 'seed' })).s, 409);
      const detail = await call('GET', `/team/${t.learners.find((l) => l.count >= 4).id}`);
      assert.equal(detail.s, 200); assert.ok(detail.j.sessions.length >= 4);
      const c = await call('POST', '/demo-data', { action: 'clear' });
      assert.equal(c.j.learners, 10);
      const after = (await call('GET', '/team')).j;
      assert.equal(after.learners.length, 0); assert.equal(after.demoLearners, 0);
      assert.equal((await call('POST', '/demo-data', { action: 'bogus' })).s, 400);
    });
    await test('清除示範資料不會動到真實學員', async () => {
      const real = (await call('POST', '/learners', { name: '真實學員', group: '測試組' })).j;
      const rs = await begin('C01', { });
      assert.ok(rs.id);
      await call('POST', '/demo-data', { action: 'seed' });
      await call('POST', '/demo-data', { action: 'clear' });
      const t = (await call('GET', '/team')).j;
      assert.deepEqual(t.learners.map((l) => l.id), [real.id]);
    });
  } finally { mockSrv.stop(); }

  console.log('\n接通模型時的即時翻譯（假的 Anthropic 端點）');
  const fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const user = body.messages[0].content;
      let text;
      if (body.system.includes('語意分類器')) text = '{"intents":["ask_purpose"],"vague":false}';
      else if (body.system.includes('口譯員')) {
        if (user.includes('壞譯文')) text = body.system.includes('美式英文') ? '這是中文，不是英文' : 'wrong';
        else text = body.system.includes('美式英文') ? 'Um, I would like to get this done first.' : '我想欲先共這件辦好。';
      } else text = /壞譯文/.test(user) ? '壞譯文測試。' : '嗯，我想先把這件事辦好。';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text }] }));
    });
  });
  await new Promise((r) => fake.listen(3442, r));
  const llm = await startServer(3443, { ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'http://localhost:3442' });
  try {
    await test('接通模型後，所有情境都能選英文與台語', async () => {
      const list = (await llm.call('GET', '/cases')).j;
      assert.ok(list.every((c) => c.langs.length === 3), '每個情境都應有 zh/en/tw');
    });
    await test('模型即時翻譯：英文與台語都附上譯文，標示 engine=llm', async () => {
      for (const [lang, want] of [['en', /get this done first/], ['tw', /欲先共/]]) {
        const s = (await llm.call('POST', '/sessions', { caseId: 'C02', lang })).j;
        assert.ok(s.openingForeign && s.openingForeign.engine === 'llm');
        const r = await llm.call('POST', `/sessions/${s.id}/ask`, { text: lang === 'en' ? 'What is the purpose of this transfer?' : '這筆錢的用途是什麼？' });
        const t = r.j.session.turns[0];
        assert.match(t.foreign.text, want);
        assert.equal(t.foreign.engine, 'llm');
        assert.equal(t.reply, '嗯，我想先把這件事辦好。');
      }
    });
    await test('模型譯文不合格（英文含中文字／台語沒有漢字）：不顯示外語，國語照常，流程不中斷', async () => {
      for (const lang of ['en', 'tw']) {
        const s = (await llm.call('POST', '/sessions', { caseId: 'C02', lang })).j;
        const r = await llm.call('POST', `/sessions/${s.id}/ask`, { text: lang === 'en' ? 'Bad translation test 壞譯文' : '壞譯文' });
        assert.equal(r.s, 200);
        const t = r.j.session.turns[0];
        assert.equal(t.foreign, null);
        assert.equal(t.reply, '壞譯文測試。');
      }
    });
  } finally { llm.stop(); fake.close(); }

  console.log('\n主管 PIN 也保護示範資料');
  const pinSrv = await startServer(3444, { FORCE_MOCK: '1', SUPERVISOR_PIN: 'sekret' });
  try {
    await test('沒有 PIN 不能載入或清除示範資料；有 PIN 才行', async () => {
      assert.equal((await pinSrv.call('POST', '/demo-data', { action: 'seed' })).s, 401);
      assert.equal((await pinSrv.call('POST', '/demo-data', { action: 'clear' })).s, 401);
      assert.equal((await pinSrv.call('POST', '/demo-data', { action: 'seed' }, { 'x-supervisor-pin': 'sekret' })).s, 200);
    });
  } finally { pinSrv.stop(); }

  console.log(failed.length ? `\n失敗：${passed} 項通過，${failed.length} 項失敗\n  - ${failed.join('\n  - ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
