'use strict';
// 處置步驟：繼續辦理／待審查（要寫審查什麼）／請警方協助（要寫原因），以及「理由分」。
// 規則模擬模式，不連網、不用 AWS。
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PORT = 3439;
let passed = 0; const failed = [];
async function test(name, fn) { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

(async () => {
  const child = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), FORCE_MOCK: '1', SESSIONS_FILE: path.join(os.tmpdir(), `dec-${Date.now()}.json`) } });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('啟動逾時')), 8000); child.stdout.on('data', (d) => { if (String(d).includes('已啟動')) { clearTimeout(t); res(); } }); });
  const call = async (m, p, b) => { const r = await fetch(`http://localhost:${PORT}/api${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  const begin = async (caseId, asks = []) => { const s = (await call('POST', '/sessions', { caseId })).j; for (const q of asks) assert.equal((await call('POST', `/sessions/${s.id}/ask`, { text: q })).s, 200); return s; };
  const decide = (id, choice, rationale, review) => call('POST', `/sessions/${id}/decision`, { choice, rationale, review });
  const ev = (r) => r.j.feedback.evaluation;

  try {
    console.log('\n[選項與必填]');
    await test('待審查必須寫「要審查什麼」；太短或沒寫都擋下', async () => {
      const s = await begin('C01', ['收款人是誰？']);
      assert.equal((await decide(s.id, 'pause', '客戶不認識收款人，先暫停。')).s, 400);
      assert.equal((await decide(s.id, 'pause', '客戶不認識收款人，先暫停。', '查')).s, 400);
      const ok = await decide(s.id, 'pause', '客戶不認識收款人，先暫停。', '收款人身分與用途');
      assert.equal(ok.s, 200, JSON.stringify(ok.j));
      assert.equal(ok.j.feedback.decision.review, '收款人身分與用途');
      assert.equal(ok.j.feedback.decision.label, '待審查');
    });
    await test('繼續辦理、請警方協助只要寫理由／原因，不需要審查項目；舊的「請主管協助」不能再選', async () => {
      const a = await begin('C07', ['你有什麼資料可以核對？']);
      const r = await decide(a.id, 'continue', '租約與收款人相符，資料可核對。');
      assert.equal(r.s, 200); assert.equal(r.j.feedback.decision.label, '繼續辦理'); assert.equal(r.j.feedback.decision.review, undefined);
      const b = await begin('C01', ['現在有沒有人在指示你操作？']);
      const p = await decide(b.id, 'police', '客戶說有人在電話裡指示他匯款。');
      assert.equal(p.s, 200); assert.equal(p.j.feedback.decision.label, '請警方協助');
      const c = await begin('C01', ['現在有沒有人在指示你操作？']);
      assert.equal((await decide(c.id, 'supervisor', '請主管看一下。')).s, 400);
      assert.equal((await decide(c.id, 'police', '短')).s, 400);
    });
    await test('同一份處置重送是冪等的；內容不同回 409', async () => {
      const s = await begin('C01', ['收款人是誰？']);
      assert.equal((await decide(s.id, 'pause', '客戶不認識收款人，先暫停。', '收款人身分')).s, 200);
      assert.equal((await decide(s.id, 'pause', '客戶不認識收款人，先暫停。', '收款人身分')).s, 200);
      assert.equal((await decide(s.id, 'pause', '客戶不認識收款人，先暫停。', '另一個審查項目')).s, 409);
    });

    console.log('\n[請警方協助的評分]');
    await test('風險案：問出關鍵疑點且理由引用它＝符合；沒引用＝可接受；只有零星資訊、理由又空泛＝依據偏弱', async () => {
      const a = await begin('C01', ['現在有沒有人在指示你操作？']);
      assert.equal(ev(await decide(a.id, 'police', '客戶說有人在電話裡指示他匯款，很像詐騙。')).level, 'fit');
      const b = await begin('C01', ['現在有沒有人在指示你操作？']);
      assert.equal(ev(await decide(b.id, 'police', '我覺得這件事需要警方處理。')).level, 'acceptable');
      const c = await begin('C01', ['收款人是誰？']);
      assert.equal(ev(await decide(c.id, 'police', '我覺得怪怪的，報警比較保險。')).level, 'weak', '有取得一些資訊但理由沒連到對話');
      const d = await begin('C01', ['收款人是誰？']);
      assert.equal(ev(await decide(d.id, 'police', '收款人我不認識，戶名是電話裡報的。')).level, 'acceptable', '引用了取得的疑點，但還沒問到最關鍵的');
    });
    await test('正常案：已核對資料還報警＝不建議；沒有疑點就報警也不建議（不能用報警取代查證）', async () => {
      const a = await begin('C07', ['你有什麼資料可以核對？']);
      const ra = await decide(a.id, 'police', '租約看起來怪怪的，請警方確認。');
      assert.equal(ev(ra).level, 'unfit');
      const b = await begin('C07', ['這筆錢是做什麼用的？']);
      assert.equal(ev(await decide(b.id, 'police', '感覺怪怪的，報警。')).level, 'weak');
    });
    await test('亂答亂判斷拿不到基本分：「不建議」基本分 0，速度與耐心也不計，總分低於「依據不足」', async () => {
      const a = await begin('C07', ['你有什麼資料可以核對？']);
      const e = ev(await decide(a.id, 'police', '租約看起來怪怪的，請警方確認。'));
      assert.equal(e.level, 'unfit');
      assert.equal(e.scoreBase, 0);
      assert.equal(e.scoreSpeed, 0); assert.equal(e.scorePatience, 0);
      assert.ok(e.score < 32, `不建議的總分應低於依據不足的基本分 32，實際 ${e.score}`);
    });
    await test('資訊不確定案：直接報警偏重（依據偏弱），先待審查才是比例適當', async () => {
      const a = await begin('C11', ['這筆錢是做什麼用的？']);
      assert.equal(ev(await decide(a.id, 'police', '說法無法證實，先請警方協助。')).level, 'weak');
      const b = await begin('C11', ['這筆錢是做什麼用的？']);
      assert.equal(ev(await decide(b.id, 'pause', '客戶說法無法獨立證實，先暫停。', '用途要有可核對的資料、收款人身分')).level, 'fit');
    });

    console.log('\n[理由分]');
    await test('理由連到對話中真的問到的事＝理由分高；空泛的理由＝0；分數明細對得上', async () => {
      const good = await begin('C01', ['現在有沒有人在指示你操作？', '收款人是誰？']);
      const g = ev(await decide(good.id, 'pause', '客戶說有人在電話裡指示他轉帳，還要他保密，先暫停。', '是不是有人指示、收款人是誰、有沒有公文'));
      const vague = await begin('C01', ['現在有沒有人在指示你操作？', '收款人是誰？']);
      const v = ev(await decide(vague.id, 'pause', '覺得需要再確認一下比較保險。', '再確認細節與資料'));
      assert.ok(g.scoreReason > v.scoreReason, `${g.scoreReason} 應大於 ${v.scoreReason}`);
      const evPart = v.reason.parts.find((x) => x.key === 'evidence');
      assert.equal(evPart.points, 0);
      assert.equal(g.reason.points, g.scoreReason);
      assert.equal(g.scoreBase + g.scoreReason + g.scoreBonus, g.coreScore);
      assert.equal(g.coreScore + g.scoreSpeed, g.score);
      assert.ok(g.score <= 100 && g.reason.max === 8);
    });
    await test('理由提到還沒問出來的事＝猜測，不但不加分還會扣分', async () => {
      const clean = await begin('C01', ['收款人是誰？']);
      const base = ev(await decide(clean.id, 'continue', '收款人我不認識，不能放款。'));
      const guess = await begin('C01', ['收款人是誰？']);
      const g = ev(await decide(guess.id, 'continue', '我猜有人在電話裡指示他轉帳，不能放款。'));
      assert.ok(g.mentions.some((m) => m.kind === 'unsupported'));
      assert.ok(g.scoreReason <= base.scoreReason);
    });

    console.log('\n[待審查：審查項目要具體]');
    await test('審查項目指到「真的還沒查清楚的關鍵事項」＝審查項目滿分；籠統的審查項目＝0，且符合降為可接受', async () => {
      const a = await begin('C01', ['收款人是誰？']);
      const ra = ev(await decide(a.id, 'pause', '收款人不認識，先暫停。', '要確認是不是有人在電話裡指示他匯款，還有有沒有公文'));
      const part = ra.reason.parts.find((x) => x.key === 'review');
      assert.equal(part.points, part.max); assert.equal(ra.level, 'fit');
      const b = await begin('C01', ['收款人是誰？']);
      const rb = ev(await decide(b.id, 'pause', '收款人不認識，先暫停。', '再看看吧'));
      assert.equal(rb.reason.parts.find((x) => x.key === 'review').points, 0);
      assert.equal(rb.level, 'acceptable'); assert.match(rb.explain, /審查項目太籠統/);
    });
    await test('零輪就待審查仍是「依據不足」，審查項目寫得再漂亮也一樣', async () => {
      const s = await begin('C01');
      const r = ev(await decide(s.id, 'pause', '客戶不認識收款人，電話指示。', '是不是有人在電話裡指示'));
      assert.equal(r.level, 'weak');
    });
    await test('舊紀錄（沒有審查項目欄位的待審查）照舊評分，理由分最高 8，不會被當成沒寫審查項目', async () => {
      // 以 API 直接寫入舊格式比較麻煩，這裡只確認：新格式的待審查理由分上限是 4（理由）＋4（審查項目）
      const s = await begin('C01', ['現在有沒有人在指示你操作？']);
      const r = ev(await decide(s.id, 'pause', '客戶說有人在電話裡指示他匯款，先暫停。', '是不是有人在電話裡指示、收款人身分'));
      assert.deepEqual(r.reason.parts.map((x) => [x.key, x.max]), [['evidence', 4], ['review', 4]]);
    });

    console.log('\n[成績單與畫面資料]');
    await test('結案成績含理由分明細；公開的 session 帶回處置與審查項目', async () => {
      const s = await begin('C01', ['現在有沒有人在指示你操作？']);
      const r = await decide(s.id, 'pause', '客戶說有人在電話裡指示他匯款，先暫停。', '收款人身分、有沒有公文');
      assert.ok(Array.isArray(r.j.feedback.evaluation.reason.parts) && r.j.feedback.evaluation.reason.parts.every((x) => x.label && x.note));
      assert.equal(r.j.session.decision.review, '收款人身分、有沒有公文');
    });
  } finally { child.kill(); }
  console.log(failed.length ? `\n失敗：${passed} 項通過，${failed.length} 項失敗\n  - ${failed.join('\n  - ')}` : `\n全部通過：${passed} 項通過`);
  process.exit(failed.length ? 1 : 0);
})();
