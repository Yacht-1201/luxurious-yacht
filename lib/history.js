'use strict';
// 歷史總結：把所有已結案演練整理成圖表用的數字。全部來自演練實際紀錄，不經過模型。
const store = require('./store');
const engine = require('./engine');
const { getCase } = require('./cases');
const { RUBRIC } = require('./coach');

function dimsOf(coach) {
  if (!coach || (coach.reviewRequired && !coach.review) || coach.simulationMode === 'no-dialogue') return null;
  const dims = coach.review?.dimensions || coach.dimensions;
  return Array.isArray(dims) ? dims.map((d) => ({ key: d.key, points: d.points, weight: d.weight })) : null;
}

function history() {
  const finished = store.all().filter((s) => s.status === 'finished' && s.decision && !s.public)
    .sort((a, b) => (a.decision.at || a.createdAt) - (b.decision.at || b.createdAt));
  const sessions = [];
  for (const s of finished) {
    let fb;
    try { fb = engine.buildFeedback(s); } catch { continue; }
    const caseDef = getCase(s.caseId);
    const ev = fb.evaluation;
    const keyGot = fb.obtained.filter((o) => o.key).length;
    const keyTotal = keyGot + fb.pending.filter((p) => p.key).length;
    sessions.push({
      id: s.id, learnerId: s.learnerId || null, caseId: s.caseId, label: fb.caseLabel, category: caseDef?.category || null,
      at: s.decision.at || s.createdAt, retry: Boolean(s.branchOf), branchOf: s.branchOf || null, turns: fb.turnCount,
      score: ev.score, coreScore: ev.coreScore, seconds: ev.speed ? ev.speed.seconds : null, stars: ev.stars, level: ev.level, levelLabel: ev.levelLabel, rank: ev.rank,
      keyGot, keyTotal, dims: dimsOf(s.coach),
    });
  }
  const scored = sessions.filter((x) => x.dims);
  const abilities = RUBRIC.map(({ key, label, weight }) => {
    const rows = scored.map((x) => x.dims.find((d) => d.key === key)).filter(Boolean);
    const mean = rows.length ? rows.reduce((n, d) => n + d.points, 0) / rows.length : null;
    return { key, label, weight, mean: mean == null ? null : Math.round(mean * 10) / 10, ratio: mean == null ? null : mean / weight, samples: rows.length };
  });
  const byCase = new Map();
  for (const x of sessions) {
    const row = byCase.get(x.caseId) || { caseId: x.caseId, label: x.label, runs: 0, total: 0, best: 0 };
    row.runs += 1; row.total += x.score; row.best = Math.max(row.best, x.score);
    byCase.set(x.caseId, row);
  }
  const levels = { fit: 0, acceptable: 0, weak: 0, unfit: 0 };
  for (const x of sessions) if (x.level in levels) levels[x.level] += 1;
  const n = sessions.length;
  return {
    count: n,
    averageScore: n ? Math.round(sessions.reduce((t, x) => t + x.score, 0) / n) : null,
    bestScore: n ? Math.max(...sessions.map((x) => x.score)) : null,
    averageTurns: n ? Math.round(sessions.reduce((t, x) => t + x.turns, 0) / n * 10) / 10 : null,
    keyRate: sessions.some((x) => x.keyTotal) ? Math.round(sessions.reduce((t, x) => t + x.keyGot, 0) / Math.max(1, sessions.reduce((t, x) => t + x.keyTotal, 0)) * 100) : null,
    sessions, abilities, levels,
    cases: [...byCase.values()].map((r) => ({ ...r, average: Math.round(r.total / r.runs) })).sort((a, b) => b.runs - a.runs || b.average - a.average),
  };
}

module.exports = { history };
