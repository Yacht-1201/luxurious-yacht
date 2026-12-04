'use strict';
// 能力成長統計表：用學員自己的正式演練（不含重練分支），看「第 1 次、第 2 次…」平均分與五維達成率怎麼變，
// 以及每位學員第一次 vs 最近一次。分數用核心分（不含速度、耐心、顧客心得加分），和成效估算一致。全部來自演練紀錄，不經過模型。
const { history } = require('./history');
const { RUBRIC } = require('./coach');
const team = require('./team');

const PASS = 65;
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const dimPct = (x, key, weight) => {
  const d = x.dims && x.dims.find((y) => y.key === key);
  return d ? (d.points / weight) * 100 : null;
};
const dimMeans = (list) => Object.fromEntries(RUBRIC.map(({ key, weight }) => {
  const vals = list.map((x) => dimPct(x, key, weight)).filter((v) => v != null);
  return [key, vals.length ? r1(mean(vals)) : null];
}));

function growth(sup, scope = 'all', demo = 'include', maxAttempts = 8) {
  const learners = team.pick(sup, scope, demo);
  const ids = new Set(learners.map((l) => l.id));
  const all = history().sessions.filter((x) => ids.has(x.learnerId) && !x.retry);

  // 每位學員依時間排序（history 已依結案時間排序）
  const byLearner = new Map();
  for (const x of all) (byLearner.get(x.learnerId) || byLearner.set(x.learnerId, []).get(x.learnerId)).push(x);

  // 1. 依練習次數：第 k 次的學員數、平均分、合格率、五維達成率
  const buckets = [];
  for (const list of byLearner.values()) list.forEach((x, k) => { if (k < maxAttempts) (buckets[k] = buckets[k] || []).push(x); });
  const first = buckets[0] ? r1(mean(buckets[0].map((x) => x.coreScore))) : null;
  const byAttempt = buckets.map((list, k) => {
    const m = r1(mean(list.map((x) => x.coreScore)));
    return {
      attempt: k + 1, n: list.length, mean: m, change: first == null || k === 0 ? null : r1(m - first),
      passRate: Math.round((list.filter((x) => x.coreScore >= PASS).length / list.length) * 100),
      dims: dimMeans(list),
    };
  });

  // 2. 每位學員：第一次 vs 最近一次
  const rows = learners.map((l) => {
    const list = byLearner.get(l.id) || [];
    if (!list.length) return null;
    const a = list[0]; const b = list[list.length - 1];
    return {
      id: l.id, name: l.name, group: l.group || null, className: team.ownerName(l), demo: Boolean(l.demo),
      attempts: list.length, first: a.coreScore, latest: b.coreScore, best: Math.max(...list.map((x) => x.coreScore)),
      change: list.length >= 2 ? b.coreScore - a.coreScore : null,
      trend: list.map((x) => x.coreScore),
      dims: RUBRIC.map(({ key, label, weight }) => {
        const pre = dimPct(a, key, weight); const post = dimPct(b, key, weight);
        return { key, label, first: pre == null ? null : Math.round(pre), latest: post == null ? null : Math.round(post) };
      }),
    };
  }).filter(Boolean).sort((x, y) => (y.change ?? -999) - (x.change ?? -999) || y.attempts - x.attempts);

  // 3. 摘要：練過 2 次以上的學員，第一次 vs 最近一次
  const two = rows.filter((r) => r.attempts >= 2);
  const firstMean = r1(mean(two.map((r) => r.first)));
  const latestMean = r1(mean(two.map((r) => r.latest)));
  const dimChange = RUBRIC.map(({ key, label }) => {
    const pairs = two.map((r) => r.dims.find((d) => d.key === key)).filter((d) => d && d.first != null && d.latest != null);
    const pre = r1(mean(pairs.map((d) => d.first))); const post = r1(mean(pairs.map((d) => d.latest)));
    return { key, label, n: pairs.length, first: pre, latest: post, change: pre == null || post == null ? null : r1(post - pre) };
  });

  return {
    scope, demo, pass: PASS, counts: team.scopeCounts(sup, demo), demoLearners: team.demoLearnerCount(),
    demoCount: learners.filter((l) => l.demo).length,
    rubric: RUBRIC.map(({ key, label }) => ({ key, label })),
    summary: {
      learnerCount: learners.length, practiced: rows.length, withTwoPlus: two.length, sessions: all.length,
      firstMean, latestMean, change: firstMean == null ? null : r1(latestMean - firstMean),
      improved: two.filter((r) => r.change > 0).length, same: two.filter((r) => r.change === 0).length, worse: two.filter((r) => r.change < 0).length,
      firstPass: two.length ? Math.round((two.filter((r) => r.first >= PASS).length / two.length) * 100) : null,
      latestPass: two.length ? Math.round((two.filter((r) => r.latest >= PASS).length / two.length) * 100) : null,
    },
    byAttempt, dimChange, learners: rows,
    notes: [
      '分數為核心分（滿分 100，不含速度、耐心與顧客心得加分），與成效估算相同；重練分支不計入。',
      `合格＝核心分 ${PASS} 分以上。五維達成率＝該能力得分 ÷ 該能力滿分。`,
      '每次練習的案例可能不同，第 k 次的平均也只含練到第 k 次的學員；人數少（少於 5 位）時只當趨勢參考。',
      '這是同一批人的前後比較，沒有對照組，不能直接證明進步是平台造成的。',
    ],
  };
}

module.exports = { growth };
