'use strict';
// 客戶外觀：依案例人物描述／隨機人物判讀年齡層與性別，同一場穩定，且不外洩案情。
const os = require('node:os'); const path = require('node:path'); const assert = require('node:assert/strict');
process.env.FORCE_MOCK = '1';
process.env.SESSIONS_FILE = path.join(os.tmpdir(), `look-${Date.now()}.json`);
const engine = require('../lib/engine');
const { lookOf } = require('../lib/look');
let passed = 0; const failed = [];
const test = (name, fn) => { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } };
const look = (caseId) => engine.publicSession(engine.create(caseId, 'calm', null, null, 'zh')).look;

test('一般案例：照人物描述的年齡與性別（C05 長者男、C01 長者女、C02 年輕人、C04 中年男）', () => {
  assert.deepEqual([look('C05').band, look('C05').gender], ['senior', 'm']);
  assert.deepEqual([look('C01').band, look('C01').gender], ['senior', 'f']);
  assert.equal(look('C02').band, 'youth');
  assert.deepEqual([look('C04').band, look('C04').gender], ['middle', 'm']);
});
test('C03 帶著小孩 → 畫面上有小孩同行；其他案例沒有', () => {
  assert.equal(look('C03').child, true); assert.equal(look('C04').child, false);
});
test('同一場的外觀穩定（種子來自場次編號），不同場次種子不同', () => {
  const s = engine.create('C04', 'calm', null, null, 'zh');
  assert.deepEqual(engine.publicSession(s).look, engine.publicSession(s).look);
  assert.notEqual(look('C04').seed, look('C04').seed);
});
test('隨機客戶：外觀來自抽到的人物，只有 band／gender／child／seed 四個欄位', () => {
  const s = engine.create('C04', 'calm', null, null, 'zh', { random: true, profile: 'senior', stance: 'sharp', who: '71歲退休男性，獨居' });
  const l = engine.publicSession(s).look;
  assert.deepEqual(Object.keys(l).sort(), ['band', 'child', 'gender', 'seed']);
  assert.equal(l.band, 'senior'); assert.equal(l.gender, 'm');
  assert.ok(!/C04|sharp|71歲|獨居/.test(JSON.stringify(l)));
});
test('抓不到年齡或性別時：用年齡層設定與場次種子補上，不報錯', () => {
  const l = lookOf({ id: 'x1', random: true, who: '' }, null, 'youth');
  assert.equal(l.band, 'youth'); assert.ok(['m', 'f'].includes(l.gender));
  assert.equal(lookOf(null, null, null).band, 'middle');
});
test('13 個案例與 37 位隨機人物都畫得出外觀（年齡層一定落在三種內）', () => {
  const random = require('../lib/random');
  for (const id of ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13']) assert.ok(['youth', 'middle', 'senior'].includes(look(id).band), id);
  for (const [cid, list] of Object.entries(random.pool.cases)) for (const v of list) {
    const s = engine.create(cid, 'calm', null, null, 'zh', { random: true, profile: v.profile, stance: v.stance, who: v.who });
    const l = engine.publicSession(s).look; assert.ok(['youth', 'middle', 'senior'].includes(l.band) && ['m', 'f'].includes(l.gender), `${cid} ${v.who}`);
  }
});
require('node:fs').rmSync(process.env.SESSIONS_FILE, { force: true });
console.log(failed.length ? `\n失敗：${passed} 項通過，${failed.length} 項失敗` : `\n全部通過：${passed} 項通過`);
process.exit(failed.length ? 1 : 0);
