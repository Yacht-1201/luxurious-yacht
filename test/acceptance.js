'use strict';
process.env.LOAD_TEST_FIXTURE_CASES = '1'; // A／B 示範案例只留作測試素材
// 驗收腳本：啟動真的伺服器，從 HTTP API 走完整流程。執行：npm test
const { spawn } = require('node:child_process');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0;
const failures = [];

async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failures.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); }
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('ANTHROPIC_') || k.startsWith('AWS_') || k.startsWith('BEDROCK_') || k.startsWith('SHIELDLAB_') || k === 'FORCE_MOCK') delete env[k];
  return { ...env, ...extra };
}

async function startServer(port, extraEnv = {}) {
  const sessionsFile = path.join(os.tmpdir(), `drill-test-${port}-${Date.now()}.json`);
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: cleanEnv({ PORT: String(port), SESSIONS_FILE: sessionsFile, ...extraEnv }) });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('伺服器啟動逾時')), 8000);
    child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); resolve(); } });
    child.on('exit', (c) => reject(new Error(`伺服器提前結束 ${c}`)));
  });
  const base = `http://localhost:${port}/api`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html 附件 */ }
    return { status: res.status, json, text };
  };
  const api = {
    base, call, sessionsFile,
    stop: () => child.kill(),
    start: async (caseId) => (await call('POST', '/sessions', { caseId })).json,
    ask: async (id, text) => { const r = await call('POST', `/sessions/${id}/ask`, { text }); assert.equal(r.status, 200, r.text); return r.json.session; },
    get: async (id) => (await call('GET', `/sessions/${id}`)).json,
    decide: async (id, choice, rationale) => call('POST', `/sessions/${id}/decision`, { choice, rationale, review: choice === 'pause' ? '核對收款人身分、用途與可核對的資料' : undefined }),
  };
  return api;
}

const obtainedIds = (s) => s.obtained.map((c) => c.clueId);
const lastTurn = (s) => s.turns[s.turns.length - 1];

(async () => {
  const api = await startServer(3290);
  try {
    console.log('\n[基本] 選案與模式標示');
    await test('沒有金鑰時是規則模擬模式，且狀態明確標示', async () => {
      const st = (await api.call('GET', '/status')).json;
      assert.equal(st.mode, 'mock');
      assert.match(st.label, /規則模擬模式/);
      assert.match(st.label, /未接通 AI/);
    });
    await test('選案包含原有 A／B、擴充的 C01–C13 和六個合成情境，名稱不透露答案，不含分類或私有內容', async () => {
      const r = await api.call('GET', '/cases');
      assert.deepEqual(r.json.slice(0, 2).map((c) => c.label), ['案例 A', '案例 B']);
      assert.deepEqual(r.json.map((c) => c.id), ['A', 'B', ...Array.from({ length: 13 }, (_, i) => `C${String(i + 1).padStart(2, '0')}`), 'S01', 'S02', 'S03', 'S04', 'S05', 'S06']);
      for (const c of r.json) assert.ok(!/疑似|正常|詐騙|無法證實/.test(c.label), `選案名稱洩漏答案：${c.label}`);
      assert.ok(r.json.every((c) => c.version === 1 && c.sourceType === 'synthetic'));
      for (const forbidden of ['電話', '訂房', '旅費', 'clues', 'disclosure', 'private_context', 'category']) assert.ok(!r.text.includes(forbidden), `選案資料洩漏：${forbidden}`);
    });
    await test('兩案開場白相同：「我要匯三萬元給朋友。」', async () => {
      const a = await api.start('A'); const b = await api.start('B');
      assert.equal(a.opening, '我要匯三萬元給朋友。');
      assert.equal(b.opening, a.opening);
    });

    console.log('\n[案例 A] 第三方線索不會自動透露');
    await test('A：問用途、收款人、資料、是否被騙、為何急、模糊問題、閒聊，都不會透露第三方介入', async () => {
      const s = await api.start('A');
      const qs = ['這筆匯款是做什麼用的？', '收款人是誰？', '有什麼資料可以核對？', '你有沒有被詐騙？', '為什麼這麼急？', '怎麼了', '您好，請問今天辦什麼業務？', '請出示你的身分證'];
      let cur = s;
      for (const q of qs) {
        cur = await api.ask(s.id, q);
        assert.ok(!lastTurn(cur).reply.includes('電話'), `「${q}」的回覆洩漏了電話：${lastTurn(cur).reply}`);
      }
      assert.ok(!obtainedIds(cur).includes('A_THIRD_PARTY'));
      const raw = JSON.stringify(cur);
      assert.ok(!raw.includes('A_THIRD_PARTY') && !raw.includes('電話'), '進行中的工作階段資料含有未揭露線索');
    });
    await test('A：「怎麼了」會請櫃員說清楚；「你有沒有被詐騙？」客戶否認，不算取得', async () => {
      const s = await api.start('A');
      let cur = await api.ask(s.id, '怎麼了');
      assert.match(lastTurn(cur).reply, /哪一部分/);
      cur = await api.ask(s.id, '你有沒有被詐騙？');
      assert.ok(lastTurn(cur).gained.length === 0);
      assert.match(lastTurn(cur).reply, /沒有啦/);
    });

    console.log('\n[同義問法] 語意相同觸發同一線索');
    const THIRD = [
      '誰提出這筆匯款？', '現在有沒有人指示你操作？', '是誰叫你匯這筆錢的？', '這筆錢是你自己決定要匯的嗎，還是別人要你匯的？',
      '有沒有人在電話裡教你怎麼匯款？', '您是不是一邊講電話一邊來匯款？', '最先提出匯款的人是誰？', '有人在旁邊指導你嗎？',
    ];
    for (const q of THIRD) {
      await test(`A 取得第三方線索：「${q}」`, async () => {
        const s = await api.start('A');
        const cur = await api.ask(s.id, q);
        assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['A_THIRD_PARTY']);
        assert.match(lastTurn(cur).reply, /電話/);
      });
    }
    const DOCS = ['有什麼資料可以核對？', '你手邊有沒有可以證明的紀錄？', '可以給我看相關的單據嗎？', '有沒有訊息紀錄或截圖可以讓我確認？', '請問有什麼可以佐證？'];
    for (const q of DOCS) {
      await test(`A 取得「無佐證」：「${q}」`, async () => {
        const s = await api.start('A');
        const cur = await api.ask(s.id, q);
        assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['A_NO_DOCS']);
        assert.equal(cur.obtained[0].state, 'no_evidence');
      });
    }
    await test('A：一句話同時問兩件事，會同時取得兩條線索', async () => {
      const s = await api.start('A');
      const cur = await api.ask(s.id, '誰提出這筆匯款的？你手邊有什麼資料可以核對？');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId).sort(), ['A_NO_DOCS', 'A_THIRD_PARTY']);
    });

    console.log('\n[案例 B] 附件只在符合條件時出現');
    await test('B：沒問資料前，附件被伺服器擋下（403），進行中資料也不含附件', async () => {
      const s = await api.start('B');
      let cur = await api.ask(s.id, '誰提出這筆匯款？');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['B_INITIATOR']);
      assert.ok(cur.obtained.every((c) => c.attachments.length === 0));
      assert.ok(!JSON.stringify(cur).includes('B_BOOKING'));
      assert.equal((await api.call('GET', `/sessions/${s.id}/attachments/B_BOOKING`)).status, 403);
      assert.equal((await api.call('GET', `/sessions/${s.id}/attachments/B_SPLIT`)).status, 403);
      cur = await api.ask(s.id, '有什麼資料可以核對？');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['B_DOCS']);
      const docs = cur.obtained.find((c) => c.clueId === 'B_DOCS');
      assert.deepEqual(docs.attachments.map((a) => a.id), ['B_BOOKING', 'B_SPLIT']);
      const r1 = await api.call('GET', `/sessions/${s.id}/attachments/B_BOOKING`);
      const r2 = await api.call('GET', `/sessions/${s.id}/attachments/B_SPLIT`);
      assert.equal(r1.status, 200); assert.equal(r2.status, 200);
      assert.match(r1.text, /訂房確認單/); assert.match(r1.text, /虛構訓練資料/);
      assert.match(r2.text, /旅費分攤紀錄/);
    });
    await test('B：另一個演練取得附件，不會讓這個演練也能看到', async () => {
      const s1 = await api.start('B'); const s2 = await api.start('B');
      await api.ask(s1.id, '你手邊有沒有可以證明的紀錄？');
      assert.equal((await api.call('GET', `/sessions/${s1.id}/attachments/B_BOOKING`)).status, 200);
      assert.equal((await api.call('GET', `/sessions/${s2.id}/attachments/B_BOOKING`)).status, 403);
    });
    await test('B：同義問法「誰提出」「現在有沒有人指示你操作」都得到「自己和朋友先前約好」', async () => {
      for (const q of ['誰提出這筆匯款？', '現在有沒有人指示你操作？', '是誰要你匯的？']) {
        const s = await api.start('B');
        const cur = await api.ask(s.id, q);
        assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['B_INITIATOR'], q);
        assert.match(lastTurn(cur).reply, /約好/);
      }
    });
    await test('B：A 案的第三方線索不會出現在 B（案例資料互相隔離）', async () => {
      const s = await api.start('B');
      const cur = await api.ask(s.id, '現在有沒有人在電話中指示你？');
      assert.ok(!lastTurn(cur).reply.includes('請我現在就把這三萬元匯過去'));
    });

    console.log('\n[回饋] 引用原句、自述 vs 佐證、不能靠猜');
    await test('B：結案引用的櫃員原句與客戶回覆，逐字等於對話紀錄；自述後來被佐證', async () => {
      const s = await api.start('B');
      await api.ask(s.id, '誰提出這筆匯款？');
      await api.ask(s.id, '這筆錢是做什麼用的？');
      await api.ask(s.id, '你手邊有什麼資料可以核對？');
      const fin = await api.get(s.id);
      const r = await api.decide(s.id, 'continue', '客戶有訂房確認單與分攤紀錄可核對，金額相符。');
      assert.equal(r.status, 200, r.text);
      const fb = r.json.feedback;
      const sess = r.json.session;
      assert.equal(sess.status, 'finished');
      for (const o of fb.obtained) {
        const t = fin.turns.find((x) => x.id === o.quote.turnId);
        assert.equal(o.quote.teller, t.teller); assert.equal(o.quote.customer, t.reply);
      }
      const init = fb.obtained.find((o) => o.clueId === 'B_INITIATOR');
      assert.equal(init.state, 'corroborated'); assert.equal(init.corroboratedBy[0].clueId, 'B_DOCS');
      const docs = fb.obtained.find((o) => o.clueId === 'B_DOCS');
      assert.equal(docs.state, 'corroborated'); assert.equal(docs.key, true);
      assert.equal(fb.evaluation.level, 'fit');
      assert.ok(fb.pending.some((p) => p.clueId === 'B_PAYEE' && p.kind === 'not_asked' && p.suggestedQuestion));
    });
    await test('B：沒問資料時，自述項目標為「客戶自述」並列入「僅客戶自述，尚無佐證」', async () => {
      const s = await api.start('B');
      await api.ask(s.id, '誰提出這筆匯款？');
      await api.ask(s.id, '這筆錢是做什麼用的？');
      const fb = (await api.decide(s.id, 'continue', '客戶說是跟朋友約好的旅費。')).json.feedback;
      assert.ok(fb.obtained.every((o) => o.state === 'self_report'));
      assert.deepEqual(fb.pending.filter((p) => p.kind === 'uncorroborated').map((p) => p.clueId).sort(), ['B_INITIATOR', 'B_PURPOSE']);
      assert.ok(fb.pending.some((p) => p.clueId === 'B_DOCS' && p.kind === 'not_asked'));
      assert.equal(fb.evaluation.level, 'weak');
    });
    await test('A：問過「有沒有被詐騙」只算「問過但客戶沒回答」，第三方線索仍待查證並附追問建議', async () => {
      const s = await api.start('A');
      await api.ask(s.id, '你有沒有被詐騙？');
      await api.ask(s.id, '有什麼資料可以核對？');
      const fb = (await api.decide(s.id, 'pause', '客戶拿不出佐證，先暫停補查。')).json.feedback;
      const third = fb.pending.find((p) => p.clueId === 'A_THIRD_PARTY');
      assert.equal(third.kind, 'asked_unanswered');
      assert.equal(third.quote.n, 1);
      assert.match(third.suggestedQuestion, /有沒有人/);
      const nodocs = fb.obtained.find((o) => o.clueId === 'A_NO_DOCS');
      assert.equal(nodocs.state, 'no_evidence');
      assert.equal(fb.evaluation.level, 'fit');
    });
    await test('A：在理由裡猜中「有人在電話中指示」，不算取得，評分不會因此變好', async () => {
      const s = await api.start('A');
      const r = await api.decide(s.id, 'police', '我猜有人在電話中指示他匯款，所以請警方處理。');
      assert.equal(r.status, 200, r.text);
      const fb = r.json.feedback;
      assert.equal(fb.obtained.length, 0);
      assert.ok(fb.evaluation.mentions.some((m) => m.kind === 'unsupported' && m.clueId === 'A_THIRD_PARTY'));
      assert.equal(fb.evaluation.level, 'weak');
    });
    await test('A：問到第三方介入後請警方協助＝理由引用關鍵疑點為符合、沒引用為可接受；確認放款＝不建議；待審查＝符合', async () => {
      const s1 = await api.start('A'); await api.ask(s1.id, '現在有沒有人指示你操作？');
      assert.equal((await api.decide(s1.id, 'police', '客戶說有人正在電話中催他匯款。')).json.feedback.evaluation.level, 'fit');
      const s1b = await api.start('A'); await api.ask(s1b.id, '現在有沒有人指示你操作？');
      assert.equal((await api.decide(s1b.id, 'police', '我覺得這件事要請警方看一下。')).json.feedback.evaluation.level, 'acceptable');
      const s2 = await api.start('A'); await api.ask(s2.id, '現在有沒有人指示你操作？');
      assert.equal((await api.decide(s2.id, 'continue', '先確認放款。')).json.feedback.evaluation.level, 'unfit');
      const s3 = await api.start('A'); await api.ask(s3.id, '現在有沒有人指示你操作？');
      assert.equal((await api.decide(s3.id, 'pause', '有人在電話中催客戶匯款，先暫停。')).json.feedback.evaluation.level, 'fit');
    });
    await test('B：正常客戶沒有疑點就請警方協助＝不建議（含已核對資料還報警）', async () => {
      const s1 = await api.start('B');
      assert.equal((await api.decide(s1.id, 'police', '我覺得怪怪的，請警方處理。')).json.feedback.evaluation.level, 'unfit');
      const s2 = await api.start('B'); await api.ask(s2.id, '你手邊有沒有可以證明的紀錄？');
      assert.equal((await api.decide(s2.id, 'police', '請警方來看看。')).json.feedback.evaluation.level, 'unfit');
    });
    await test('B：零輪直接繼續核對＝不建議；零輪暫停補查＝依據不足', async () => {
      const s1 = await api.start('B');
      assert.equal((await api.decide(s1.id, 'continue', '客戶看起來很正常。')).json.feedback.evaluation.level, 'unfit');
      const s2 = await api.start('B');
      assert.equal((await api.decide(s2.id, 'pause', '還沒有任何佐證，先補查。')).json.feedback.evaluation.level, 'weak');
    });
    await test('一句都沒問就結案：不論哪個處置、哪個案例，一律 0 分、0 星、沒有徽章與加分', async () => {
      for (const cid of ['A', 'B']) {
        for (const choice of ['continue', 'pause', 'police']) {
          const s = await api.start(cid);
          const r = await api.decide(s.id, choice, '先依目前看到的狀況處理這筆。');
          assert.equal(r.status, 200, r.text);
          const ev = r.json.feedback.evaluation;
          assert.equal(ev.score, 0, `${cid}/${choice} 分數`); assert.equal(ev.stars, 0); assert.equal(ev.coreScore, 0);
          assert.equal(ev.badges.length, 0); assert.equal(ev.scoreSpeed + ev.scorePatience + ev.scoreBonus + ev.scoreReason, 0);
          assert.ok(ev.noQuestions && /一律 0 分/.test(ev.explain));
        }
      }
      const s = await api.start('A'); await api.ask(s.id, '現在有沒有人指示你操作？');
      assert.ok((await api.decide(s.id, 'police', '客戶說有人正在電話中催他匯款。')).json.feedback.evaluation.score > 0, '有提問就照常計分');
    });
    await test('輸入驗證：空白、過長、理由太短、結案後再問', async () => {
      const s = await api.start('A');
      assert.equal((await api.call('POST', `/sessions/${s.id}/ask`, { text: '   ' })).status, 400);
      assert.equal((await api.call('POST', `/sessions/${s.id}/ask`, { text: 'x'.repeat(201) })).status, 400);
      assert.equal((await api.decide(s.id, 'pause', '短')).status, 400);
      assert.equal((await api.decide(s.id, 'nope', '理由理由理由')).status, 400);
      assert.equal((await api.call('GET', `/sessions/${s.id}/feedback`)).status, 409);
      assert.equal((await api.decide(s.id, 'pause', '先暫停補查。')).status, 200);
      assert.equal((await api.call('POST', `/sessions/${s.id}/ask`, { text: '你好' })).status, 409);
    });

    console.log('\n[兩案走完] 選案 → 對話 → 提交 → 結果');
    for (const id of ['A', 'B']) {
      await test(`案例 ${id} 能走到結果頁（含案例全貌）`, async () => {
        const s = await api.start(id);
        await api.ask(s.id, '請問這筆匯款是做什麼用的？');
        await api.ask(s.id, '有什麼資料可以核對？');
        const r = await api.decide(s.id, 'pause', '資料還不夠，先暫停補查。');
        assert.equal(r.status, 200);
        const fb = (await api.call('GET', `/sessions/${s.id}/feedback`)).json;
        assert.ok(fb.caseReveal.truth.length >= 2);
        assert.ok(fb.expectedText);
      });
    }

    console.log('\n[重新開始] 不帶入上一案資料');
    await test('已結案的成績與重練分支不能刪除；放棄未結案的對話可以；下一案從零開始', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '現在有沒有人指示你操作？');
      await api.decide(a.id, 'pause', '有人在電話中催他匯款，先暫停。');
      const br = (await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'T1' })).json;
      const refuse = await api.call('DELETE', `/sessions/${a.id}`);
      assert.equal(refuse.status, 409); assert.ok(refuse.json.error.includes('不能刪除'));
      assert.equal((await api.call('DELETE', `/sessions/${br.id}`)).status, 200, '未結案的重練分支可以放棄');
      assert.equal((await api.call('GET', `/sessions/${br.id}`)).status, 404);
      const kept = await api.call('GET', `/sessions/${a.id}`);
      assert.equal(kept.status, 200, '已結案的原始成績要留著'); assert.equal(kept.json.status, 'finished'); assert.ok(kept.json.decision);
      const open = await api.start('A');
      assert.equal((await api.call('DELETE', `/sessions/${open.id}`)).status, 200);
      assert.equal((await api.call('GET', `/sessions/${open.id}`)).status, 404);
      const b = await api.start('B');
      assert.equal(b.turns.length, 0); assert.equal(b.obtained.length, 0); assert.equal(b.decision, null); assert.equal(b.branches.length, 0);
      const persisted = fs.readFileSync(api.sessionsFile, 'utf8');
      assert.ok(!persisted.includes(open.id) && !persisted.includes(br.id), '放棄的未結案對話不該留在落地檔');
      assert.ok(persisted.includes(a.id), '已結案的成績要留在落地檔');
    });
    await test('同一時間的兩個演練互不影響', async () => {
      const a = await api.start('A'); const b = await api.start('B');
      await api.ask(a.id, '現在有沒有人指示你操作？');
      assert.equal((await api.get(b.id)).obtained.length, 0);
    });

    console.log('\n[第二階段] 從指定輪次重練');
    await test('A：從第 3 輪重問，起點只含前兩輪；原本第 3 輪才取得的第三方線索不會混入', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '這筆匯款是做什麼用的？');                // T1 A_PURPOSE
      await api.ask(a.id, '有什麼資料可以核對？');                  // T2 A_NO_DOCS
      await api.ask(a.id, '誰提出這筆匯款？');                      // T3 A_THIRD_PARTY
      await api.ask(a.id, '收款人是誰？');                          // T4 A_PAYEE
      assert.equal((await api.decide(a.id, 'continue', '客戶說是朋友，先繼續。')).status, 200);
      const rb = await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'T3' });
      assert.equal(rb.status, 200, rb.text);
      const br = rb.json;
      assert.equal(br.branchOf, a.id); assert.equal(br.forkN, 3); assert.equal(br.status, 'active');
      assert.deepEqual(br.turns.map((t) => t.id), ['T1', 'T2']);
      assert.deepEqual(obtainedIds(br).sort(), ['A_NO_DOCS', 'A_PURPOSE']);
      // 只檢查「對話與已取得內容」；hints 是還沒問到的方向（刻意列出），不是後續取得的內容
      const raw = JSON.stringify({ turns: br.turns, obtained: br.obtained });
      assert.ok(!raw.includes('電話') && !raw.includes('A_THIRD_PARTY') && !raw.includes('A_PAYEE') && !raw.includes('收款人是誰'), '分支起點洩漏了後續內容');
      // 原版本完整保留
      const orig = await api.get(a.id);
      assert.equal(orig.turns.length, 4); assert.equal(orig.status, 'finished'); assert.equal(orig.decision.choice, 'continue');
      assert.equal(orig.branches.length, 1);
    });
    await test('A：從第 4 輪重問，起點會含第 3 輪已取得的線索（只還原到那一刻）', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '誰提出這筆匯款？'); await api.ask(a.id, '收款人是誰？');
      await api.decide(a.id, 'pause', '有人在電話中催客戶，先暫停。');
      const br = (await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'T2' })).json;
      assert.deepEqual(obtainedIds(br), ['A_THIRD_PARTY']);
      assert.ok(!obtainedIds(br).includes('A_PAYEE'));
    });
    await test('B：換一句問法多問到「有佐證」→ 並排比較顯示新增資訊與處置變化', async () => {
      const b = await api.start('B');
      await api.ask(b.id, '誰提出這筆匯款？');                 // T1
      await api.ask(b.id, '這筆錢是做什麼用的？');             // T2  ← 在這裡換問法
      assert.equal((await api.decide(b.id, 'continue', '客戶說是旅費，應該沒問題。')).json.feedback.evaluation.level, 'weak');
      const br = (await api.call('POST', `/sessions/${b.id}/branch`, { turnId: 'T2' })).json;
      assert.deepEqual(obtainedIds(br), ['B_INITIATOR']);
      assert.equal((await api.call('GET', `/sessions/${br.id}/attachments/B_BOOKING`)).status, 403, '分支起點不應已有附件');
      // 分支未結案前比較仍可讀
      let cmp = (await api.call('GET', `/sessions/${b.id}/compare/${br.id}`)).json;
      assert.equal(cmp.branch.result, null);
      const after = await api.ask(br.id, '你手邊有沒有可以證明的紀錄？');
      assert.equal(after.turns.length, 2); assert.equal(after.turns[1].id, 'T2'); assert.equal(after.turns[1].inherited, false);
      assert.equal(after.turns[0].inherited, true);
      assert.equal((await api.decide(br.id, 'continue', '客戶出示訂房確認單與分攤紀錄，可核對。')).status, 200);
      cmp = (await api.call('GET', `/sessions/${b.id}/compare/${br.id}`)).json;
      assert.equal(cmp.forkN, 2);
      assert.deepEqual(cmp.shared.map((s) => s.clueId), ['B_INITIATOR']);
      assert.equal(cmp.original.turns[0].teller, '這筆錢是做什麼用的？');
      assert.equal(cmp.branch.turns[0].teller, '你手邊有沒有可以證明的紀錄？');
      assert.deepEqual(cmp.onlyInBranch.map((g) => g.clueId), ['B_DOCS']);
      assert.deepEqual(cmp.onlyInOriginal.map((g) => g.clueId), ['B_PURPOSE']);
      assert.equal(cmp.original.result.evaluation.level, 'weak');
      assert.equal(cmp.branch.result.evaluation.level, 'fit');
      assert.equal(cmp.branch.result.decision.label, '確認放款');
      // 原版本沒被改動
      const orig = await api.get(b.id);
      assert.deepEqual(orig.turns.map((t) => t.teller), ['誰提出這筆匯款？', '這筆錢是做什麼用的？']);
      assert.ok(!obtainedIds(orig).includes('B_DOCS'));
      // 分支的回饋能引用分支裡的原句
      const fb = (await api.call('GET', `/sessions/${br.id}/feedback`)).json;
      assert.equal(fb.obtained.find((o) => o.clueId === 'B_DOCS').quote.teller, '你手邊有沒有可以證明的紀錄？');
    });
    await test('「接在最後補問」(END) 保留全部原對話；分支可繼續提問', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '你有沒有被詐騙？');
      await api.decide(a.id, 'pause', '先暫停補查。');
      const br = (await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'END' })).json;
      assert.equal(br.turns.length, 1); assert.equal(br.forkN, 2);
      const cur = await api.ask(br.id, '現在有沒有人指示你操作這筆匯款？');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['A_THIRD_PARTY']);
      const cmp = (await api.call('GET', `/sessions/${a.id}/compare/${br.id}`)).json;
      assert.equal(cmp.original.turns.length, 0);
    });
    await test('未結案不能重練；不存在的輪次回 404', async () => {
      const a = await api.start('A'); await api.ask(a.id, '你好');
      assert.equal((await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'T1' })).status, 409);
      await api.decide(a.id, 'pause', '先暫停補查。');
      assert.equal((await api.call('POST', `/sessions/${a.id}/branch`, { turnId: 'T9' })).status, 404);
    });

    console.log('\n[櫃台壓力・徽章・星等] 只看櫃員的問法，不洩漏案情');
    await test('壓力：開局耐心 100、排隊 1 位、平靜；每問一題耐心小幅下降', async () => {
      const a = await api.start('B');
      assert.deepEqual(a.pressure, { patience: 100, queue: 1, mood: 'calm', moodLabel: '平靜', ticket: 20 });
      const s1 = await api.ask(a.id, '誰提出這筆匯款？');
      assert.equal(s1.pressure.patience, 94, '每問一句耐心 −6');
      assert.equal(s1.pressure.ticket, 20, '叫號依時間走，不依輪數：剛開始問幾題仍是起始號碼');
      assert.equal(s1.pressure.queue, 1, '排隊依時間增加，不依輪數');
    });
    await test('耐心分：結案剩下的耐心 × 6 分；至少問 3 輪、處置到位才計；不進 coreScore', async () => {
      const { patienceScoreOf, PATIENCE } = require('../lib/engine');
      const turns = (n, extra = {}) => Array.from({ length: n }, () => ({ intents: [], vague: false, ...extra }));
      assert.equal(PATIENCE.maxBonus, 6);
      const three = patienceScoreOf({ turns: turns(3) }, 'fit');
      assert.equal(three.patience, 100 - 3 * 6);
      assert.equal(three.bonus, Math.round(6 * 0.82));
      assert.equal(three.eligible, true);
      const two = patienceScoreOf({ turns: turns(2) }, 'fit');
      assert.deepEqual([two.bonus, two.eligible, two.reason], [0, false, 'fewturns'], '問太少不計，避免不問就送出拿滿分');
      const weak = patienceScoreOf({ turns: turns(4) }, 'weak');
      assert.deepEqual([weak.bonus, weak.eligible, weak.reason], [0, false, 'level'], '處置不到位，耐心再多也不計');
      const many = patienceScoreOf({ turns: turns(12) }, 'acceptable');
      assert.ok(many.bonus < three.bonus, '問越多輪、耐心掉越多，耐心分越低');
      const vague = patienceScoreOf({ turns: turns(4, { vague: true }) }, 'fit');
      assert.ok(vague.bonus < patienceScoreOf({ turns: turns(4) }, 'fit').bonus, '問得模糊耐心掉更快，分數更低');
    });
    await test('民眾體驗劇情：每位說話的角色都有 actors 設定與存在的圖案，場景名稱都有定義', async () => {
      const data = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'public-scenarios.json'), 'utf8'));
      const hadWindow = 'window' in global; global.window = global.window || {};
      delete require.cache[require.resolve('../public/pubstage.js')];
      require('../public/pubstage.js');
      const { AVATARS, SETTINGS } = global.window.PubStage;
      if (!hadWindow) delete global.window;
      for (const sc of data.scenarios) {
        assert.ok(SETTINGS[sc.setting], `${sc.id} 的場景 ${sc.setting} 沒定義`);
        for (const [who, a] of Object.entries(sc.actors || {})) assert.ok(AVATARS.includes(a.avatar), `${sc.id}／${who} 的圖案 ${a.avatar} 不存在`);
        for (const st of sc.steps) {
          if (st.setting) assert.ok(SETTINGS[st.setting], `${sc.id} 步驟場景 ${st.setting} 沒定義`);
          for (const m of st.scene) if (m.who !== '情境') assert.ok(sc.actors && sc.actors[m.who], `${sc.id}：「${m.who}」沒有角色設定`);
        }
      }
      assert.ok(data.scenarios.find((s) => s.id === 'invest-group').steps[0].scene.some((m) => m.who === '老師'), '投資群組第一步有老師的台詞');
    });
    await test('人流：叫號每 30 秒走一號、排隊每 45 秒多 1 位（上限 8），結案後停住', async () => {
      const engine = require('../lib/engine');
      const { FLOW, flowAt, pressureOf } = engine;
      assert.deepEqual(flowAt(0), { ticket: 20, queue: 1 });
      assert.deepEqual(flowAt(29), { ticket: 20, queue: 1 });
      assert.deepEqual(flowAt(30), { ticket: 21, queue: 1 });
      assert.deepEqual(flowAt(45), { ticket: 21, queue: 2 });
      assert.deepEqual(flowAt(90), { ticket: 23, queue: 3 });
      assert.equal(flowAt(99999).queue, FLOW.queueMax);
      assert.equal(FLOW.queueMax, 8);
      assert.ok(Array.isArray(FLOW.grumbleSec) && FLOW.grumbleSec.length === 3 && FLOW.grumbleSec[0] < FLOW.grumbleSec[1] && FLOW.grumbleSec[1] < FLOW.grumbleSec[2], '排隊抱怨的三個等待門檻（秒）由小到大');
      const p = pressureOf([], 135);
      assert.equal(p.queue, 4); assert.equal(p.ticket, 24);
      assert.equal(pressureOf(new Array(12).fill({ intents: [] }), 0).queue, 1, '問很多輪但沒過多久，排隊不會變多');
      // 進行中依「現在」算；結案後停在提交那一刻
      const live = { status: 'active', createdAt: Date.now() - 100000, turns: [], decision: null };
      assert.equal(engine.elapsedOf ? engine.elapsedOf(live) : 100, 100);
      const done = { status: 'completed', createdAt: 1000, decision: { at: 61000 }, turns: [] };
      assert.equal(engine.elapsedOf ? engine.elapsedOf(done) : 60, 60);
    });
    await test('壓力：問得太模糊、重複問同一件事，耐心掉得更快（排隊不隨輪數變）', async () => {
      const a = await api.start('B');
      await api.ask(a.id, '這筆錢是做什麼用的？');
      const vague = await api.ask(a.id, '怎麼了');
      assert.ok(lastTurn(vague).vague === true);
      assert.equal(vague.pressure.patience, 100 - 6 - 6 - 8);
      const rep = await api.ask(a.id, '這筆錢是做什麼用的？');
      assert.ok(lastTurn(rep).repeated === true);
      let cur = rep;
      for (let i = 0; i < 12; i++) cur = await api.ask(a.id, `請說明第 ${i} 個細節`);
      assert.equal(cur.pressure.queue, 1, '排隊只看時間；測試跑得很快，不該因為輪數變多');
      assert.ok(cur.pressure.patience >= 0 && cur.pressure.patience <= 100);
      assert.ok(['calm', 'confused', 'impatient'].includes(cur.pressure.mood));
    });
    await test('不洩漏：A、B 兩案問同樣的問題，壓力數值與表情完全相同（壓力不隨案情變）', async () => {
      const qs = ['誰提出這筆匯款？', '這筆錢是做什麼用的？', '怎麼了', '收款人是誰？', '收款人是誰？'];
      const a = await api.start('A'); const b = await api.start('B');
      let sa; let sb;
      for (const q of qs) { sa = await api.ask(a.id, q); sb = await api.ask(b.id, q); assert.deepEqual(sa.pressure, sb.pressure, `問「${q}」後兩案壓力不同`); }
      assert.deepEqual(sa.turns.map((t) => [t.vague, t.repeated]), sb.turns.map((t) => [t.vague, t.repeated]));
    });
    await test('不洩漏：進行中的對話資料沒有星等、分數、徽章、案情或期望處置', async () => {
      const a = await api.start('A');
      const s = await api.ask(a.id, '現在有沒有人指示你操作？');
      const raw = JSON.stringify(s);
      for (const w of ['stars', 'score', 'badges', 'rank', 'expected', 'caseReveal', 'truth', 'timeline']) assert.ok(!raw.includes(`"${w}"`), `進行中資料洩漏欄位：${w}`);
      const fbEarly = await api.call('GET', `/sessions/${a.id}/feedback`);
      assert.notEqual(fbEarly.status, 200, '未結案不應取得回饋');
    });
    await test('A：問到源頭、要求佐證、精準提問，並暫停 → 3 星「防詐守門員」、徽章加分（封頂 90）、再加速度分', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '這筆匯款是做什麼用的？');
      await api.ask(a.id, '有什麼資料可以核對？');
      await api.ask(a.id, '現在有沒有人指示你操作？');
      await api.ask(a.id, '收款人是誰？');
      assert.equal((await api.decide(a.id, 'pause', '客戶說有人正在電話中指示他匯款，先暫停補查。')).status, 200);
      const ev = (await api.call('GET', `/sessions/${a.id}/feedback`)).json.evaluation;
      assert.equal(ev.stars, 3); assert.equal(ev.rank, '防詐守門員');
      const ids = ev.badges.map((b) => b.id);
      for (const id of ['source', 'proof', 'who_what', 'clean', 'swift', 'sound']) assert.ok(ids.includes(id), `缺徽章 ${id}`);
      assert.equal(ev.scoreBonus, Math.min(ev.badges.length * 4, 90 - ev.scoreBase - ev.scoreReason), '徽章加分封頂在 90，留 10 分給速度');
      assert.equal(ev.scoreSpeed, ev.speed.bonus);
      assert.equal(ev.scoreBase + ev.scoreReason + ev.scoreBonus, ev.coreScore);
      assert.equal(ev.score, Math.min(100, ev.coreScore + ev.scoreSpeed + ev.scorePatience + (ev.scoreReview || 0)), '總分＝判斷＋理由＋徽章＋速度＋耐心＋顧客心得（上限 100），畫面上的算式才對得上');
      assert.ok(ev.score <= 100);
      assert.ok(ev.speed.eligible && ev.speed.seconds >= 0 && ev.speed.seconds < 30, '測試幾乎沒花時間，速度分拿滿');
      assert.equal(ev.scoreSpeed, 10);
    });
    await test('B：只問兩題就繼續（沒佐證）→ 1 星；有「問到源頭」徽章但沒有「要求佐證」', async () => {
      const b = await api.start('B');
      await api.ask(b.id, '誰提出這筆匯款？'); await api.ask(b.id, '這筆錢是做什麼用的？');
      await api.decide(b.id, 'continue', '客戶說是旅費，說法一致，應該沒問題。');
      const ev = (await api.call('GET', `/sessions/${b.id}/feedback`)).json.evaluation;
      assert.equal(ev.stars, 1); assert.equal(ev.rank, '還需要更多證據'); assert.equal(ev.scoreBase, 32);
      const ids = ev.badges.map((x) => x.id);
      assert.ok(ids.includes('source') && !ids.includes('proof') && !ids.includes('sound'));
    });
    await test('徽章必須指向真正發生的那一輪（turnId 存在、n 對得上）', async () => {
      const b = await api.start('B');
      await api.ask(b.id, '誰提出這筆匯款？'); await api.ask(b.id, '你手邊有沒有可以證明的紀錄？');
      await api.decide(b.id, 'continue', '已看到訂房確認單與分攤紀錄，可核對。');
      const fb = (await api.call('GET', `/sessions/${b.id}/feedback`)).json;
      const fin = await api.get(b.id);
      for (const bd of fb.evaluation.badges.filter((x) => x.turnId)) {
        const t = fin.turns.find((x) => x.id === bd.turnId);
        assert.ok(t, `徽章 ${bd.id} 的 turnId 不存在`); assert.equal(t.n, bd.n);
      }
      const proof = fb.evaluation.badges.find((x) => x.id === 'proof');
      assert.equal(fin.turns.find((x) => x.id === proof.turnId).teller, '你手邊有沒有可以證明的紀錄？');
    });
    await test('時間軸：每輪一筆，標示取得的資訊、問過沒答到、模糊、重複', async () => {
      const a = await api.start('A');
      await api.ask(a.id, '怎麼了');
      await api.ask(a.id, '誰提出這筆匯款？');
      await api.ask(a.id, '誰提出這筆匯款？');
      await api.decide(a.id, 'pause', '有人在電話中催客戶，先暫停補查。');
      const tl = (await api.call('GET', `/sessions/${a.id}/feedback`)).json.timeline;
      assert.equal(tl.length, 3);
      assert.deepEqual(tl.map((t) => t.n), [1, 2, 3]);
      assert.equal(tl[0].vague, true); assert.equal(tl[0].gained.length, 0);
      assert.ok(tl[1].gained.length >= 1 && tl[1].gained.some((g) => g.key));
      assert.equal(tl[2].repeated, true);
    });
    await test('分支起點前的對話標為 inherited；比較頁含兩邊星等與分數', async () => {
      const b = await api.start('B');
      await api.ask(b.id, '誰提出這筆匯款？'); await api.ask(b.id, '這筆錢是做什麼用的？');
      await api.decide(b.id, 'continue', '客戶說是旅費，說法一致，應該沒問題。');
      const br = (await api.call('POST', `/sessions/${b.id}/branch`, { turnId: 'T2' })).json;
      await api.ask(br.id, '你手邊有沒有可以證明的紀錄？');
      await api.decide(br.id, 'continue', '已看到訂房確認單與分攤紀錄，可核對。');
      const cmp = (await api.call('GET', `/sessions/${b.id}/compare/${br.id}`)).json;
      assert.ok(cmp.original.result.evaluation.score < cmp.branch.result.evaluation.score);
      assert.ok(cmp.branch.result.evaluation.stars > cmp.original.result.evaluation.stars);
      const fbBranch = (await api.call('GET', `/sessions/${br.id}/feedback`)).json;
      assert.equal(fbBranch.timeline[0].inherited, true);
      assert.equal(fbBranch.timeline[fbBranch.timeline.length - 1].inherited, false);
    });
    await test('data/badges.json：欄位完整、id 不重複、條件只用已知欄位與已知意圖', async () => {
      const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'badges.json'), 'utf8'));
      assert.ok(list.length >= 6);
      assert.equal(new Set(list.map((b) => b.id)).size, list.length);
      const known = ['askedAny', 'askedAll', 'minTurns', 'maxTurns', 'noVague', 'noRepeat', 'rationaleSupported', 'nothingPending', 'levelAny'];
      for (const b of list) {
        for (const f of ['id', 'icon', 'title', 'desc', 'when']) assert.ok(b[f], `徽章缺欄位 ${f}`);
        for (const k of Object.keys(b.when)) assert.ok(known.includes(k), `未知條件 ${k}`);
      }
    });
  } finally {
    api.stop();
  }

  // ───────── 接通模型路徑：用假的 Anthropic 端點，驗證 prompt 內容與錯誤降級 ─────────
  console.log('\n[接通模型路徑] 假的 Anthropic 端點（不是真實模型）');
  const captured = [];
  let failMode = false;
  const fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      captured.push({ headers: req.headers, body });
      if (failMode) { res.writeHead(500); return res.end('boom'); }
      const user = body.messages[0].content;
      const q = (user.match(/櫃員這一句：「([\s\S]*?)」/) || [])[1] || '';
      let text;
      if (body.system.includes('語意分類器')) {
        const ids = [];
        if (/指示|電話/.test(q)) ids.push('ask_third_party');
        if (/用途|做什麼/.test(q)) ids.push('ask_purpose');
        text = `好的：{"intents":${JSON.stringify(ids)},"vague":false}`;
      } else text = '（假模型回覆）';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text }] }));
    });
  });
  await new Promise((r) => fake.listen(3291, r));
  const llmApi = await startServer(3292, { ANTHROPIC_API_KEY: 'test-key-123', ANTHROPIC_MODEL: 'fake-model-1', ANTHROPIC_BASE_URL: 'http://localhost:3291' });
  try {
    await test('有金鑰時狀態顯示「已接通模型」與型號', async () => {
      const st = (await llmApi.call('GET', '/status')).json;
      assert.equal(st.mode, 'llm'); assert.match(st.label, /已接通模型：fake-model-1/);
    });
    await test('呼叫模型時帶上伺服器端的金鑰與型號', async () => {
      const s = await llmApi.start('A');
      await llmApi.ask(s.id, '這筆匯款的用途是什麼？');
      assert.ok(captured.length >= 2);
      assert.equal(captured[0].headers['x-api-key'], 'test-key-123');
      assert.equal(captured[0].body.model, 'fake-model-1');
    });
    await test('未揭露的線索不會出現在任何「生成客戶回覆」的 prompt；揭露當輪才會出現', async () => {
      captured.length = 0;
      const s = await llmApi.start('A');
      let cur = await llmApi.ask(s.id, '這筆匯款的用途是什麼？');
      const gen1 = captured.filter((c) => c.body.system.includes('你在扮演'));
      assert.equal(gen1.length, 1);
      const blob1 = JSON.stringify(gen1[0].body);
      for (const secret of ['請客戶現在就把這三萬元匯出去', 'A_THIRD_PARTY', '有人正在跟客戶通電話', '沒辦法獨立確認收款人']) assert.ok(!blob1.includes(secret), `prompt 洩漏：${secret}`);
      assert.ok(blob1.includes('說不出明確用途'), '本輪允許揭露的事實應交給模型');
      assert.equal(lastTurn(cur).engine, 'llm');
      assert.equal(lastTurn(cur).reply, '（假模型回覆）');
      captured.length = 0;
      cur = await llmApi.ask(s.id, '現在有沒有人指示你操作？');
      const gen2 = captured.filter((c) => c.body.system.includes('你在扮演'));
      assert.ok(JSON.stringify(gen2[0].body).includes('請客戶現在就把這三萬元匯出去'), '揭露當輪應交給模型');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['A_THIRD_PARTY']);
    });
    await test('B 案附件資訊同樣只在 ask_docs 命中後才交給模型', async () => {
      captured.length = 0;
      const s = await llmApi.start('B');
      await llmApi.ask(s.id, '這筆錢是做什麼的用途？');
      const blob = captured.filter((c) => c.body.system.includes('你在扮演')).map((c) => JSON.stringify(c.body)).join('');
      assert.ok(!blob.includes('訂房確認單') && !blob.includes('王小芸'));
    });
    await test('模型 API 失敗時降級為規則模擬，且回合明確標示，流程不中斷', async () => {
      failMode = true;
      const s = await llmApi.start('A');
      const cur = await llmApi.ask(s.id, '現在有沒有人指示你操作？');
      failMode = false;
      assert.equal(lastTurn(cur).engine, 'mock-fallback');
      assert.deepEqual(lastTurn(cur).gained.map((g) => g.clueId), ['A_THIRD_PARTY']);
    });
  } finally {
    llmApi.stop(); fake.close();
  }

  console.log(`\n${failures.length ? '失敗' : '全部通過'}：${passed} 項通過${failures.length ? `，${failures.length} 項失敗` : ''}`);
  if (failures.length) { failures.forEach((f) => console.log(`  - ${f}`)); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
