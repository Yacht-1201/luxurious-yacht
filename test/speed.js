'use strict';
// 計時評分：速度分只算「你自己花的時間」、最多 +10、處置要到位才計；客戶耐心每問 −6。
// 純函式測試（不啟動伺服器、不連網）。
const assert = require('node:assert/strict');
const engine = require('../lib/engine');
const { SPEED, PATIENCE } = engine;

let passed = 0; const failed = [];
function test(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }
const S = 1000;
const sess = (turns, decisionAt, extra = {}) => ({ createdAt: 0, status: 'finished', turns, decision: { at: decisionAt * S }, ...extra });
const turn = (askedAt, at, extra = {}) => ({ askedAt: askedAt * S, at: at * S, ...extra });

console.log('\n[作答時間] 只算你自己花的時間');
test('系統回覆等待不算：開始→第一問、回覆後→下一問、最後回覆→提交', () => {
  // 第一問 20 秒送出，系統花 40 秒才回完（不算）；回覆後 20 秒再問；5 秒回完；15 秒後提交
  const s = sess([turn(20, 60), turn(80, 85)], 100);
  assert.equal(engine.activeSeconds(s), 20 + 20 + 15);
});
test('每一段最多算 180 秒：離開座位 20 分鐘不會無限扣', () => {
  const s = sess([turn(1200, 1203)], 1210);
  assert.equal(engine.activeSeconds(s), 180 + 7);
});
test('重練分支：繼承的輪次不算，從分支建立開始計', () => {
  const s = sess([{ inherited: true, askedAt: -9999 * S, at: -9990 * S }, turn(30, 33)], 50, { createdAt: 0 });
  assert.equal(engine.activeSeconds(s), 30 + 17);
});
test('舊資料沒有計時欄位 → null（不扣分也不加分）', () => {
  const s = sess([{ at: 5 * S }, { at: 9 * S }], 20);
  assert.equal(engine.activeSeconds(s), null);
  const sp = engine.speedOf(s, 'fit');
  assert.equal(sp.seconds, null); assert.equal(sp.bonus, 0); assert.equal(sp.reason, 'nodata');
});

console.log('\n[速度分] 越快越高、最多 +10、處置要到位');
const three = (decisionAt) => sess([turn(10, 11), turn(20, 21), turn(30, 31)], decisionAt);
test('≤ 120 秒拿滿 10 分；≥ 420 秒是 0；中間線性', () => {
  assert.equal(engine.speedOf(three(60), 'fit').bonus, SPEED.max);
  assert.equal(engine.speedOf(sess([turn(100, 101), turn(110, 111), turn(120, 121)], 130), 'fit').bonus, 10); // 約 109 秒
  const mid = sess([turn(100, 101), turn(200, 201), turn(250, 251)], 270); // 100+99+49+19=267 秒
  assert.equal(engine.activeSeconds(mid), 267);
  assert.equal(engine.speedOf(mid, 'fit').bonus, Math.round(10 * (420 - 267) / 300));
  const slow = sess([turn(170, 171), turn(340, 341), turn(500, 501)], 800);
  assert.equal(engine.speedOf(slow, 'fit').bonus, 0);
});
test('時間越短分數不會更低（單調）', () => {
  let prev = Infinity;
  const bonus = [60, 120, 180, 240, 300, 360, 420, 480].map((sec) => {
    const s = sess([turn(sec / 3, sec / 3 + 1), turn(sec / 1.5, sec / 1.5 + 1), turn(sec - 1, sec)], sec);
    return engine.speedOf(s, 'fit').bonus;
  });
  for (const b of bonus) { assert.ok(b <= prev); prev = b; }
});
test('處置沒到位（弱／不適任）不計速度分，只說明原因', () => {
  for (const level of ['weak', 'unfit']) { const sp = engine.speedOf(three(40), level); assert.equal(sp.bonus, 0); assert.equal(sp.reason, 'level'); assert.ok(sp.potential > 0); }
  assert.equal(engine.speedOf(three(40), 'acceptable').bonus, SPEED.max);
});
test('少於 3 輪不計速度分：不能亂問兩句就趕快送出求快', () => {
  const sp = engine.speedOf(sess([turn(5, 6), turn(8, 9)], 12), 'fit');
  assert.equal(sp.bonus, 0); assert.equal(sp.reason, 'fewturns');
});

console.log('\n[客戶耐心] 每問一句 −6');
test('每輪 −6；模糊或重複再各 −8；不低於 0', () => {
  assert.equal(PATIENCE.perTurn, 6);
  const mk = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `T${i + 1}`, n: i + 1, intents: [`i${i}`], vague: false, ...extra }));
  assert.equal(engine.pressureOf(mk(1)).patience, 94);
  assert.equal(engine.pressureOf(mk(5)).patience, 70);
  assert.equal(engine.pressureOf([{ id: 'T1', n: 1, intents: [], vague: true }]).patience, 100 - 6 - 8);
  assert.equal(engine.pressureOf(mk(40)).patience, 0);
});

console.log(failed.length ? `\n失敗 ${failed.length} 項：${failed.join('、')}` : `\n全部通過：${passed} 項通過`);
process.exit(failed.length ? 1 : 0);
