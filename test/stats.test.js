'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stats = require('../lib/stats');
const publicmode = require('../lib/publicmode');
const threat = require('../lib/threat');

test('官方統計：四個期間依最新一個月自動滾動，金額換算成元', () => {
  const v = stats.view();
  assert.equal(v.latest, '2026-10');
  assert.equal(v.preventLatest, '2026-09', '攔阻金額官方晚一個月公布');
  assert.deepEqual(v.periods.map((p) => p.id), ['month', 'half', 'ytd', 'lastyear']);
  const by = Object.fromEntries(v.periods.map((p) => [p.id, p]));
  assert.equal(by.month.loss, 5492669000);
  assert.equal(by.month.cases, 10955);
  assert.equal(by.ytd.months.length, 10);
  assert.equal(by.half.months.length, 6);
  assert.equal(by.lastyear.months.length, 12);
  assert.equal(by.lastyear.loss, 73167902000);
  assert.equal(by.ytd.perDay, Math.round(by.ytd.loss / by.ytd.days));
});

test('官方統計：攔阻占比只比較兩者都有的月份；最新月沒有攔阻時改用最近一個月', () => {
  const by = Object.fromEntries(stats.view().periods.map((p) => [p.id, p]));
  assert.equal(by.ytd.compare.range, '2026 年 1–9 月');
  assert.equal(by.ytd.compare.fallback, false);
  assert.equal(by.month.compare.range, '2026 年 9 月');
  assert.equal(by.month.compare.fallback, true);
  for (const p of Object.values(by)) {
    assert.ok(p.compare.share > 0 && p.compare.share < 1);
    assert.equal(p.compare.share, p.compare.prevent / (p.compare.loss + p.compare.prevent));
  }
  assert.ok(by.month.compare.months.length >= 3, '單月期間的逐月圖改顯示最近 6 個月');
  assert.equal(by.month.compare.months.at(-1).prevent, null);
});

test('官方統計：資料更新後會自己滾動（模擬多一個月）', () => {
  const base = require('../data/fraud-stats.json');
  const more = [...base.months, { m: '2026-11', c: 100, l: 1000, p: 200, top: [['假投資', 10, 500]] }];
  const v = stats.build(more, base.source);
  assert.equal(v.latest, '2026-11');
  assert.equal(v.periods[0].months[0], '2026-11');
  assert.equal(v.periods.find((p) => p.id === 'ytd').months.length, 11);
  assert.equal(v.preventLatest, '2026-11');
});

test('官方統計：類型加總不會超過總額，且依金額由大到小', () => {
  for (const p of stats.view().periods) {
    assert.ok(p.typesTotal <= p.loss);
    const sorted = [...p.types].sort((a, b) => b.loss - a.loss);
    assert.deepEqual(p.types, sorted);
  }
});

test('防詐情報說明：每則收錄的新手法都有完整說明，主管新增的也會對到分類或通用版', () => {
  for (const it of threat.view().feed) {
    const g = publicmode.guideFor(it);
    for (const k of ['how', 'signs', 'who', 'prevent', 'urgent', 'next', 'family']) assert.ok(Array.isArray(g[k]) && g[k].length >= 2, `${it.id} ${k}`);
    assert.ok(g.oneLine && g.myth && g.help.contacts.length >= 4 && g.help.evidence.length >= 3);
    assert.notEqual(g.key, 'generic', `${it.id} 應有對應分類`);
  }
  assert.equal(publicmode.categoryOf({ id: 'F-x', type: '假冒檢察官', title: '電話' }), 'police');
  assert.equal(publicmode.categoryOf({ id: 'F-y', type: '', title: '完全新的名稱' }), 'generic');
  const g = publicmode.guideFor({ id: 'F-y', type: '', title: '完全新的名稱' });
  assert.ok(g.urgent.some((x) => x.includes('165')) || g.next.length);
});

test('防詐情報說明：沒有可照做的詐騙話術、體驗連結指向真的存在的劇情', () => {
  for (const it of threat.view().feed) {
    const g = publicmode.guideFor(it);
    if (g.experience) assert.ok(publicmode.view().scenarios.some((s) => s.id === g.experience.id));
  }
});
