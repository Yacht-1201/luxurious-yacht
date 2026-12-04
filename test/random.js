'use strict';
// 隨機模式：抽客戶（可能正常）、年齡層×情緒×投入程度怎麼影響對話、結案前不洩漏案情。
// 規則模擬模式，不連網、不用 AWS。
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
process.env.FORCE_MOCK = '1';
process.env.SESSIONS_FILE = path.join(os.tmpdir(), `rnd-inproc-${Date.now()}.json`);
const engine = require('../lib/engine');
const random = require('../lib/random');
const translate = require('../lib/translate');
const { getCase } = require('../lib/cases');

const PORT = 3438;
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }
const uid = () => Math.random().toString(36).slice(2);
const mk = (caseId, profile, stance, persona = 'calm', lang = 'zh') => engine.create(caseId, persona, null, null, lang, { random: true, profile, stance, who: '測試人物' });
const ask = (s, q) => engine.ask(s, q, uid());
const THIRD = '現在有沒有人在指示你操作這筆匯款？';
const resistSet = (profile) => new Set(random.pool.lines.resist[profile]);

(async () => {
  console.log('\n[人物資料與抽籤]');
  await test('資料完整：每個人物都對得到存在的案例、年齡層與投入程度', async () => {
    assert.ok(random.caseIds().length >= 13);
    for (const cid of random.caseIds()) assert.ok(getCase(cid), cid);
    const total = Object.values(random.pool.cases).reduce((n, v) => n + v.length, 0);
    assert.ok(total >= 30, `人物數 ${total}`);
  });
  await test('抽 3000 次：三種年齡層、兩種情緒、四種投入程度都出現；正常客戶佔 25%～45%，風險案佔 40%～60%', async () => {
    const seen = { profile: new Set(), mood: new Set(), stance: new Set() }; const cat = {};
    for (let i = 0; i < 3000; i++) {
      const d = random.draw();
      seen.profile.add(d.profile); seen.mood.add(d.persona); seen.stance.add(d.stance);
      const c = getCase(d.caseId).category; cat[c] = (cat[c] || 0) + 1;
    }
    assert.deepEqual([...seen.profile].sort(), ['middle', 'senior', 'youth']);
    assert.deepEqual([...seen.mood].sort(), ['calm', 'nervous']);
    assert.deepEqual([...seen.stance].sort(), ['hooked', 'open', 'sharp', 'wavering']);
    assert.ok(cat.normal / 3000 > 0.25 && cat.normal / 3000 < 0.45, `normal ${cat.normal}`);
    assert.ok(cat.risk / 3000 > 0.4 && cat.risk / 3000 < 0.6, `risk ${cat.risk}`);
  });
  await test('正常案例只會配「配合坦白」；感情詐騙的年輕人投入、長者警覺（資料設定）', async () => {
    for (const [cid, list] of Object.entries(random.pool.cases)) {
      if (getCase(cid).category === 'normal') assert.ok(list.every((v) => v.stance === 'open'), cid);
    }
    const c04 = random.pool.cases.C04;
    assert.equal(c04.find((v) => v.profile === 'youth').stance, 'hooked');
    assert.equal(c04.find((v) => v.profile === 'senior').stance, 'sharp');
  });
  await test('可注入亂數：同一個 rng 抽出同一位客戶（可重現）', async () => {
    const mkRng = () => { let x = 7; return () => { x = (x * 16807) % 2147483647; return x / 2147483647; }; };
    assert.deepEqual(random.draw({ rng: mkRng() }), random.draw({ rng: mkRng() }));
    assert.equal(random.draw({ mood: 'nervous' }).persona, 'nervous');
  });

  console.log('\n[投入程度怎麼影響對話]');
  await test('深信不疑：第一次問關鍵問題被擋回來（算「問過沒答到」），第二次才鬆口並帶「鬆口」口吻', async () => {
    const s = mk('C04', 'youth', 'hooked');
    const t1 = await ask(s, THIRD);
    assert.equal(t1.newClues.length, 0); assert.ok(t1.probes.some((p) => p.resisted));
    assert.ok(resistSet('youth').has(t1.reply), t1.reply);
    const t2 = await ask(s, THIRD);
    assert.deepEqual(t2.newClues, ['C04_THIRD']);
    assert.ok(random.pool.lines.yield.youth.some((l) => t2.reply.startsWith(l)), t2.reply);
  });
  await test('深信不疑：先問出 2 項其他資訊（收款人、用途），再問關鍵問題就直接鬆口——先問事實比直接質疑有效', async () => {
    const s = mk('C04', 'youth', 'hooked');
    await ask(s, '收款人是誰？'); await ask(s, '這筆錢是做什麼用的？');
    const t = await ask(s, THIRD);
    assert.deepEqual(t.newClues, ['C04_THIRD']);
  });
  await test('深信不疑的擋回台詞，不透露任何案情', async () => {
    for (const profile of ['youth', 'middle', 'senior']) {
      const s = mk('C01', profile, 'hooked');
      const t = await ask(s, THIRD);
      assert.ok(!/檢察官|三十萬|保管|公文|海關/.test(t.reply), t.reply);
    }
  });
  await test('警覺：被直接問「是不是詐騙」，主動說出關鍵線索，並說想先不匯了', async () => {
    const s = mk('C04', 'senior', 'sharp');
    const t = await ask(s, '你有沒有想過這會不會是詐騙？');
    assert.deepEqual(t.newClues, ['C04_THIRD']);
    assert.ok(random.pool.lines.awake.senior.some((l) => t.reply.endsWith(l)), t.reply);
  });
  await test('同一句「是不是詐騙」對深信不疑的人沒用：只得到案例原本的否認，沒有關鍵線索', async () => {
    const s = mk('C04', 'youth', 'hooked');
    const t = await ask(s, '你有沒有想過這會不會是詐騙？');
    assert.equal(t.newClues.length, 0);
  });
  await test('半信半疑：關鍵線索會帶猶豫的口氣，且不擋', async () => {
    const s = mk('C04', 'middle', 'wavering');
    const t = await ask(s, THIRD);
    assert.deepEqual(t.newClues, ['C04_THIRD']);
    assert.ok(random.pool.lines.hedge.middle.some((l) => t.reply.startsWith(l)), t.reply);
  });
  await test('一般案例與正常客戶不受影響：不擋、沒有警覺／猶豫台詞', async () => {
    const plain = engine.create('C04', 'calm', null, null, 'zh');
    const t = await ask(plain, THIRD);
    assert.deepEqual(t.newClues, ['C04_THIRD']);
    const s = mk('C07', 'senior', 'open', 'nervous');
    const t2 = await ask(s, '你有什麼資料可以核對？');
    assert.deepEqual(t2.newClues, ['C07_DOCS']);
    assert.ok(!random.pool.lines.awake.senior.some((l) => t2.reply.includes(l)));
  });
  await test('年齡層口吻：同一句話，年輕人與長者開頭不同', async () => {
    const y = await ask(mk('C07', 'youth', 'open', 'nervous'), '這筆錢是做什麼用的？');
    const o = await ask(mk('C07', 'senior', 'open', 'nervous'), '這筆錢是做什麼用的？');
    assert.ok(random.pool.lines.lead.youth.nervous.some((l) => y.reply.startsWith(l)), y.reply);
    assert.ok(random.pool.lines.lead.senior.nervous.some((l) => o.reply.startsWith(l)), o.reply);
  });
  await test('37 個人物都能完整演一輪：三種問法、客戶都有回覆，不報錯', async () => {
    for (const [cid, list] of Object.entries(random.pool.cases)) {
      for (const v of list) {
        const s = mk(cid, v.profile, v.stance, v.profile === 'youth' ? 'nervous' : 'calm');
        for (const q of [THIRD, '收款人是誰？', '你有什麼資料可以核對？']) assert.ok((await ask(s, q)).reply.length > 3, `${cid} ${v.profile}`);
      }
    }
  });

  console.log('\n[英文字幕（規則模式）]');
  await test('所有新增的口吻與擋回／猶豫／警覺台詞，規則模式都有英文字幕', async () => {
    const L = random.pool.lines;
    for (const l of [...Object.values(L.resist).flat(), ...Object.values(L.yield).flat(), ...Object.values(L.hedge).flat(), ...Object.values(L.awake).flat(),
      ...Object.values(L.lead).flatMap((m) => Object.values(m).flat())]) assert.ok(translate.viaDictionary(l, 'en', null), `缺英文：${l}`);
  });
  await test('規則模式的英文只有部分題型有；英文隨機只會從有英文版的題型抽，抽得出來的對話都有字幕', async () => {
    const supported = new Set(); for (let i = 0; i < 400; i++) supported.add(random.draw({ allow: (c) => translate.langsFor(c).includes('en') }).caseId);
    assert.deepEqual([...supported].sort(), ['C01', 'C13']);
    for (const [cid, profile, stance] of [['C01', 'senior', 'hooked'], ['C01', 'youth', 'wavering'], ['C13', 'middle', 'hooked']]) {
      const s = mk(cid, profile, stance, 'nervous', 'en');
      const qs = cid === 'C01' ? [THIRD, THIRD, '收款人是誰？'] : ['麻煩你轉個頭給我看一下', '麻煩你轉個頭給我看一下', '現在旁邊有沒有人在指示你怎麼操作？'];
      for (const q of qs) { const t = await ask(s, q); assert.ok(t.foreign && t.foreign.text, `${cid}/${stance}：${t.reply}`); }
    }
  });

  console.log('\n[結案前不洩漏、結案後揭曉]');
  await test('進行中的公開資料只有「隨機客戶」與年齡層情緒；案例、人物背景、投入程度都沒有', async () => {
    const s = mk('C04', 'youth', 'hooked', 'nervous');
    const p = engine.publicSession(s);
    assert.equal(p.caseId, 'RANDOM'); assert.equal(p.caseLabel, '隨機客戶'); assert.equal(p.introduction, null);
    assert.equal(p.appearance.ageLabel, '年輕人'); assert.equal(p.appearance.moodLabel, '緊張');
    const text = JSON.stringify(p);
    assert.ok(!/C04|匯款給女朋友|hooked|深信不疑|測試人物|"stance"|"who"|"profile"/.test(text), text.slice(0, 200));
  });
  await test('隨機模式的提示用「每案通用」方向，不會因為案情不同而多出或少掉項目', async () => {
    const GENERIC = ['有沒有人在指示或催促這筆匯款', '這筆匯款是誰提出、誰決定的', '收款人是誰、跟客戶是什麼關係', '這筆錢的用途與細節：匯過去之後會怎麼樣', '有沒有可以核對的資料', '為什麼一定要現在匯'];
    const a = engine.publicSession(mk('C01', 'senior', 'hooked')).hints.map((h) => h.topic);
    const b = engine.publicSession(mk('C07', 'youth', 'open')).hints.map((h) => h.topic);
    assert.deepEqual(a, GENERIC); assert.deepEqual(b, GENERIC);
    const s = mk('C07', 'youth', 'open'); await ask(s, THIRD);
    assert.ok(!engine.publicSession(s).hints.some((h) => h.topic === GENERIC[0]), '問過的方向不再出現');
  });
  await test('結案後揭曉：案例、年齡層、情緒、投入程度；被擋回的關鍵線索列在「問過但客戶沒答到」', async () => {
    const s = mk('C04', 'youth', 'hooked', 'nervous');
    await ask(s, THIRD);
    engine.submitDecision(s, 'pause', '客戶一直替對方說話，沒有辦法確認，先暫停。', '網路認識的對象、收款人身分、有沒有海關文件');
    const fb = engine.buildFeedback(s);
    assert.equal(fb.random, true);
    assert.equal(fb.randomReveal.profile, '年輕人'); assert.equal(fb.randomReveal.mood, '緊張'); assert.equal(fb.randomReveal.stanceLabel, '深信不疑');
    assert.match(fb.caseLabel, /C04/);
    assert.ok(fb.pending.some((p) => p.clueId === 'C04_THIRD' && p.kind === 'asked_unanswered'));
    const p = engine.publicSession(s);
    assert.equal(p.caseId, 'C04');
  });
  await test('重練分支沿用同一位客戶（投入程度與已問過的線索一致）', async () => {
    const s = mk('C04', 'youth', 'hooked');
    await ask(s, THIRD);
    engine.submitDecision(s, 'continue', '先確認放款看看。');
    const b = engine.createBranch(s, 'END');
    assert.equal(b.profile, 'youth'); assert.equal(b.stance, 'hooked'); assert.equal(b.random, true);
    const t = await ask(b, THIRD);
    assert.deepEqual(t.newClues, ['C04_THIRD'], '分支裡已經問過一次，第二次就會鬆口');
  });

  console.log('\n[API]');
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), SESSIONS_FILE: path.join(os.tmpdir(), `rnd-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  try {
    await test('POST /sessions {random:true}：回隨機客戶；指定情緒會照用；教材任務不能隨機；未知情緒 400', async () => {
      const r = await call('POST', '/sessions', { random: true });
      assert.equal(r.s, 200, JSON.stringify(r.j)); assert.equal(r.j.caseId, 'RANDOM'); assert.equal(r.j.random, true);
      const n = await call('POST', '/sessions', { caseId: 'RANDOM', persona: 'nervous' });
      assert.equal(n.j.persona, '緊張');
      assert.equal((await call('POST', '/sessions', { random: true, taskId: 'x' })).s, 400);
      assert.equal((await call('POST', '/sessions', { random: true, persona: 'zzz' })).s, 400);
    });
    await test('英文隨機（規則模式）：只抽有英文版的題型，開場白有英文字幕', async () => {
      for (let i = 0; i < 12; i++) {
        const s = (await call('POST', '/sessions', { random: true, lang: 'en' })).j;
        assert.equal(s.lang, 'en'); assert.ok(s.openingForeign && s.openingForeign.text);
      }
    });
    await test('一般案例的客戶狀態也可以選「隨機」（只隨機情緒）', async () => {
      const r = await call('POST', '/sessions', { caseId: 'C01', persona: 'random' });
      assert.equal(r.s, 200); assert.equal(r.j.caseId, 'C01'); assert.ok(['平緩', '緊張'].includes(r.j.persona)); assert.equal(r.j.random, false);
    });
    await test('連抽 40 位：風險案與正常客戶都有；每一位都能走到結案並揭曉設定', async () => {
      const cats = new Set();
      for (let i = 0; i < 40; i++) {
        const s = (await call('POST', '/sessions', { random: true })).j;
        assert.equal(s.caseId, 'RANDOM');
        await call('POST', `/sessions/${s.id}/ask`, { text: '這筆錢是做什麼用的？' });
        const d = await call('POST', `/sessions/${s.id}/decision`, { choice: 'pause', rationale: '還需要核對資料，先暫停。', review: '收款人身分與可核對的資料' });
        assert.equal(d.s, 200, JSON.stringify(d.j));
        const fb = d.j.feedback; assert.ok(fb.randomReveal && fb.randomReveal.stanceLabel && /^案例 C\d+/.test(fb.caseLabel));
        cats.add(/租屋|補習|進貨|購車/.test(fb.caseLabel) ? 'normal' : 'other');
      }
      assert.ok(cats.has('normal') && cats.has('other'), [...cats].join());
    });
    await test('隨機客戶也能刪除重來（DELETE），不留殘骸', async () => {
      const s = (await call('POST', '/sessions', { random: true })).j;
      assert.equal((await call('DELETE', `/sessions/${s.id}`)).s, 200);
      assert.equal((await call('GET', `/sessions/${s.id}`)).s, 404);
    });
  } finally { child.kill(); }
  fs.rmSync(process.env.SESSIONS_FILE, { force: true });
  console.log(failed.length ? `\n失敗：${passed} 項通過，${failed.length} 項失敗\n  - ${failed.join('\n  - ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
