'use strict';
// 成效估算：用學員自己的練習紀錄做「前後比較」。全部數字來自演練實際紀錄，不經過模型。
// 兩種估計：
//   1. 首次 vs 最近：每位學員（至少 2 次正式演練）第一次與最近一次的分數差。簡單，但兩次案例可能不同。
//   2. 同案例重練：同一個案例「原次」與「重練分支」的分數差。案例相同，比較乾淨，但只有選擇重練的人才有。
// 這是同一批人的前後比較，沒有對照組：練習效應、案例難度、樣本太小都會影響結果，不能證明進步是平台造成的。
const { history } = require('./history');
const { RUBRIC } = require('./coach');
const team = require('./team');

// 雙尾 95% t 臨界值（df → t）；df 超過表就取最近較小的 df（偏保守）
const T95 = { 1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228, 11: 2.201, 12: 2.179, 13: 2.16, 14: 2.145, 15: 2.131, 16: 2.12, 17: 2.11, 18: 2.101, 19: 2.093, 20: 2.086, 25: 2.06, 30: 2.042, 40: 2.021, 60: 2.0, 120: 1.98 };
const tCrit = (df) => { const keys = Object.keys(T95).map(Number).filter((k) => k <= df); return keys.length ? T95[Math.max(...keys)] : 1.96; };
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// 配對差的統計：n、前後平均、平均差、95% 信賴區間、效果量 dz、進步比例。n<3 不給區間（不穩定）。
function paired(pairs) {
  const n = pairs.length;
  if (!n) return { n: 0 };
  const diffs = pairs.map((p) => p.post - p.pre);
  const m = mean(diffs);
  let sd = null; let ci = null; let dz = null;
  if (n >= 2) {
    sd = Math.sqrt(diffs.reduce((t, d) => t + (d - m) ** 2, 0) / (n - 1));
    if (n >= 3) { const half = tCrit(n - 1) * (sd / Math.sqrt(n)); ci = [r1(m - half), r1(m + half)]; }
    if (sd > 0) dz = r2(m / sd);
  }
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  return {
    n, preMean: r1(mean(pairs.map((p) => p.pre))), postMean: r1(mean(pairs.map((p) => p.post))),
    meanDiff: r1(m), median: r1(median), sd: r1(sd), ci95: ci, dz,
    improved: diffs.filter((d) => d > 0).length, same: diffs.filter((d) => d === 0).length, worse: diffs.filter((d) => d < 0).length,
    // 信賴區間完全在 0 以上＝這批資料的平均差距方向一致（只描述分數變化，不等於因果，也不代表不是偶然）
    clearGain: ci ? ci[0] > 0 : false,
    reliability: n < 3 ? 'none' : n < 8 ? 'low' : 'ok',
  };
}

function effect(sup, scope = 'all', demo = 'include') {
  const learners = team.pick(sup, scope, demo);
  const ids = new Set(learners.map((l) => l.id));
  const h = history();
  const byId = new Map(h.sessions.map((x) => [x.id, x]));
  const mine = h.sessions.filter((x) => ids.has(x.learnerId));

  // 1. 首次 vs 最近
  const rows = [];
  const curve = []; // curve[k] = 第 k+1 次演練的分數（只含練到那一次的學員）
  for (const l of learners) {
    const main = mine.filter((x) => x.learnerId === l.id && !x.retry);
    main.forEach((x, k) => { (curve[k] = curve[k] || []).push(x.coreScore); });
    if (main.length < 2) continue;
    const first = main[0]; const last = main[main.length - 1];
    rows.push({
      id: l.id, name: l.name, group: l.group, className: team.ownerName(l), demo: Boolean(l.demo), attempts: main.length,
      pre: first.coreScore, post: last.coreScore, diff: last.coreScore - first.coreScore,
      preCase: first.label, postCase: last.label, sameCase: first.caseId === last.caseId,
      preDims: first.dims, postDims: last.dims,
    });
  }
  const firstLast = paired(rows.map((r) => ({ pre: r.pre, post: r.post })));

  // 五維：每位學員第一次 vs 最近一次的達成率（只算兩次都有五維評分的人）
  const dims = RUBRIC.map(({ key, label, weight }) => {
    const pairs = rows.filter((r) => r.preDims && r.postDims).map((r) => {
      const a = r.preDims.find((d) => d.key === key); const b = r.postDims.find((d) => d.key === key);
      return a && b ? { pre: (a.points / weight) * 100, post: (b.points / weight) * 100 } : null;
    }).filter(Boolean);
    const p = paired(pairs);
    return { key, label, n: p.n, pre: p.preMean, post: p.postMean, diff: p.meanDiff };
  });

  // 2. 同案例重練：重練分支 vs 它的原始演練
  const retryPairs = [];
  for (const x of mine) {
    if (!x.retry || !x.branchOf) continue;
    const parent = byId.get(x.branchOf);
    if (!parent || parent.learnerId !== x.learnerId) continue;
    const l = learners.find((y) => y.id === x.learnerId);
    retryPairs.push({ pre: parent.coreScore, post: x.coreScore, name: l?.name, caseId: x.caseId, label: x.label, demo: Boolean(l?.demo) });
  }
  const retry = paired(retryPairs);

  return {
    scope, demo, counts: team.scopeCounts(sup, demo), demoLearners: team.demoLearnerCount(), supervisor: sup ? { id: sup.id, name: sup.name } : null,
    learnerCount: learners.length, withTwoPlus: rows.length, demoCount: learners.filter((l) => l.demo).length,
    firstLast, retry: { ...retry, pairs: retryPairs.map(({ name, label, pre, post, demo: d }) => ({ name, label, pre, post, diff: post - pre, demo: d })) },
    dims,
    curve: curve.map((scores, k) => ({ attempt: k + 1, n: scores.length, mean: r1(mean(scores)) })).filter((c) => c.n >= 1),
    learners: rows.map(({ preDims, postDims, ...r }) => r).sort((a, b) => b.diff - a.diff),
    caveats: [
      '這是同一批人的前後比較，沒有對照組：練習熟了、案例難易不同、正好遇到簡單案例，都會讓分數變高，不能直接說是平台造成的進步。',
      '成效估算使用「不含速度分」的分數：重練時知道答案、動作變快，不應被算成能力進步；學員看到的最終分數另外含速度分（最多 +10）。',
      '「首次 vs 最近」兩次的案例可能不同；「同案例重練」排除了案例難易的差異，但只有選擇重練的人才有，而且重練前已看過上次回饋，分數變高可能只是記得上次的線索。',
      '樣本小（少於 8 人）時，平均差和信賴區間很不穩定，只能當趨勢參考。',
      '分數來自規則式或模型評分的五維量表，代表這些練習的表現，不代表真實櫃臺工作表現。',
    ],
  };
}

module.exports = { effect, paired };
