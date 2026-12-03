'use strict';
// 班級週報：把一段期間（預設近 7 天）的演練紀錄整理成「這班現在最需要什麼」。
// 全部數字來自演練實際紀錄，不經過模型；建議是規則式（最弱的能力 → 練到該能力的案例、還沒人練的優先）。
const HttpError = require('./http-error');
const { history } = require('./history');
const { allCases } = require('./cases');
const { RUBRIC } = require('./coach');
const team = require('./team');

const DAY = 86400000;
const PERIODS = { 7: '近 7 天', 14: '近 14 天', 30: '近 30 天', 0: '全部期間' };
const PASS = new Set(['fit', 'acceptable']);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const pct = (r) => (r == null ? null : Math.round(r * 100));
const dayText = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });

function abilitiesOf(rows) {
  return RUBRIC.map(({ key, label, weight }) => {
    const v = rows.map((x) => x.dims?.find((d) => d.key === key)).filter(Boolean).map((d) => d.points / d.weight);
    return { key, label, weight, ratio: v.length ? avg(v) : null, samples: v.length };
  });
}

// days：7／14／30，0＝全部期間。now 可注入，方便測試。
function report(sup, scope = 'all', demo = 'include', days = 7, now = Date.now()) {
  if (!(days in PERIODS)) throw new HttpError(400, '期間只能是 7、14、30 或 0（全部）。');
  const learners = team.pick(sup, scope, demo);
  const ids = new Set(learners.map((l) => l.id));
  const all = history().sessions.filter((x) => ids.has(x.learnerId));
  const since = days ? now - days * DAY : 0;
  const prevSince = days ? since - days * DAY : 0;
  const inPeriod = all.filter((x) => x.at >= since && x.at <= now);
  const inPrev = days ? all.filter((x) => x.at >= prevSince && x.at < since) : [];
  const main = inPeriod.filter((x) => !x.retry);
  const prevMain = inPrev.filter((x) => !x.retry);
  const totalCases = allCases().length;

  const avgNow = avg(main.map((x) => x.score));
  const avgPrev = avg(prevMain.map((x) => x.score));
  const abilities = abilitiesOf(main);
  const rated = abilities.filter((a) => a.ratio != null).sort((a, b) => a.ratio - b.ratio);
  const weakest = rated.slice(0, 2);
  const strongest = rated.length > 2 ? rated[rated.length - 1] : null;

  // 全班各案例的練習次數（全部期間）：沒人練過的案例優先推薦
  const runsByCase = new Map();
  for (const x of all.filter((y) => !y.retry)) runsByCase.set(x.caseId, (runsByCase.get(x.caseId) || 0) + 1);
  const recommend = (key) => allCases().filter((c) => c.skills?.includes(key))
    .map((c) => ({ id: c.id, label: c.label, runs: runsByCase.get(c.id) || 0 }))
    .sort((a, b) => a.runs - b.runs || a.label.localeCompare(b.label)).slice(0, 2)
    .map((c) => ({ ...c, reason: c.runs ? `全班練過 ${c.runs} 次` : '全班還沒人練過' }));
  const focus = weakest.map((a) => ({ key: a.key, label: a.label, percent: pct(a.ratio), samples: a.samples, cases: recommend(a.key) }));

  // 每位學員（這個範圍）：期間內的狀況
  const rows = learners.map((l) => {
    const mine = all.filter((x) => x.learnerId === l.id);
    const mineMain = mine.filter((x) => !x.retry);
    const inP = main.filter((x) => x.learnerId === l.id);
    const st = team.statsOf(mine, totalCases);
    return { l, st, mineMain, inP, last: mine.length ? mine[mine.length - 1].at : null };
  });
  const active = rows.filter((r) => r.inP.length);
  const view = (r) => ({ id: r.l.id, name: r.l.name, group: r.l.group, demo: Boolean(r.l.demo) });

  // 需要關心：整體表現需關注（平均低於 65 或最近一次低於 50）／期間內沒練習
  const attention = rows.filter((r) => r.st.status === 'attention')
    .map((r) => ({ ...view(r), average: r.st.average, last: r.st.last, weakest: r.st.weakest?.label || null, reason: '整體表現需關注' }))
    .sort((a, b) => a.average - b.average).slice(0, 8);
  const idle = rows.filter((r) => !r.inP.length)
    .map((r) => ({ ...view(r), reason: r.mineMain.length ? `上次練習 ${dayText(r.last)}` : '還沒開始練習', never: !r.mineMain.length }))
    .sort((a, b) => Number(a.never) - Number(b.never) || a.name.localeCompare(b.name, 'zh-TW'));

  // 進步最多：期間內至少 2 次正式演練，最後一次減第一次
  const improvers = active.filter((r) => r.inP.length >= 2)
    .map((r) => ({ ...view(r), attempts: r.inP.length, from: r.inP[0].coreScore, to: r.inP[r.inP.length - 1].coreScore, diff: r.inP[r.inP.length - 1].coreScore - r.inP[0].coreScore }))
    .filter((r) => r.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, 3);

  // 最難的案例：期間內被練 ≥2 次，平均最低
  const byCase = new Map();
  for (const x of main) { const c = byCase.get(x.caseId) || { caseId: x.caseId, label: x.label, runs: 0, total: 0 }; c.runs += 1; c.total += x.score; byCase.set(x.caseId, c); }
  const hardest = [...byCase.values()].filter((c) => c.runs >= 2).map((c) => ({ caseId: c.caseId, label: c.label, runs: c.runs, average: Math.round(c.total / c.runs) }))
    .sort((a, b) => a.average - b.average).slice(0, 3);

  const passRate = main.length ? Math.round((main.filter((x) => PASS.has(x.level)).length / main.length) * 100) : null;
  const cls = scope === 'mine' && sup ? `${sup.name} 的班` : scope === 'unclaimed' ? '尚未分班的學員' : '全部學員';
  const out = {
    scope, demo, days, periodLabel: PERIODS[days], className: cls, generatedAt: now,
    from: days ? since : null, to: now, counts: team.scopeCounts(sup, demo), demoLearners: team.demoLearnerCount(), supervisor: sup ? { id: sup.id, name: sup.name } : null,
    demoCount: learners.filter((l) => l.demo).length,
    learnerCount: learners.length, activeCount: active.length, idleCount: idle.length,
    sessions: main.length, retries: inPeriod.length - main.length,
    average: r1(avgNow), previousAverage: r1(avgPrev), change: avgNow != null && avgPrev != null ? r1(avgNow - avgPrev) : null,
    passRate, abilities: abilities.map((a) => ({ key: a.key, label: a.label, percent: pct(a.ratio), samples: a.samples })),
    strongest: strongest ? { key: strongest.key, label: strongest.label, percent: pct(strongest.ratio) } : null,
    focus, attention, idle: idle.slice(0, 12), idleTotal: idle.length, improvers, hardest,
  };
  out.actions = actionsOf(out);
  out.text = textOf(out);
  return out;
}

// 規則式的「這週可以做什麼」，每一條都有資料依據
function actionsOf(r) {
  const list = [];
  if (!r.learnerCount) return list;
  if (!r.sessions) { list.push(`${r.periodLabel}沒有任何正式演練。先提醒大家練習，或指定一個案例當本週作業。`); return list; }
  const f = r.focus[0];
  if (f) {
    const c = f.cases[0];
    list.push(`全班最弱的是「${f.label}」（達成 ${f.percent}%）${c ? `，建議本週加練 ${c.label.replace(/^案例\s*/, '')}（${c.reason}）` : ''}。`);
  }
  if (r.focus[1] && r.focus[1].percent < 70) list.push(`第二弱是「${r.focus[1].label}」（${r.focus[1].percent}%），可在課堂上用一個案例示範。`);
  if (r.idleTotal) list.push(`${r.idleTotal} 位學員${r.periodLabel}沒有練習，建議提醒${r.idle.slice(0, 3).map((x) => x.name.replace(/^（示範）/, '')).join('、')}${r.idleTotal > 3 ? ' 等人' : ''}。`);
  if (r.attention.length) list.push(`${r.attention.length} 位學員整體表現需關注（平均低於 65 或最近一次低於 50），建議個別帶一次回饋。`);
  if (r.change != null && r.change <= -3) list.push(`平均分比前一期下降 ${Math.abs(r.change)} 分，可能是練到較難的案例，先看「最難的案例」。`);
  if (r.improvers[0]) list.push(`${r.improvers[0].name.replace(/^（示範）/, '')} 進步最多（${r.improvers[0].from} → ${r.improvers[0].to}），可請他分享怎麼問。`);
  return list;
}

function textOf(r) {
  const L = [];
  L.push(`【ShieldLab 班級週報】${r.className}・${r.periodLabel}${r.from ? `（${dayText(r.from)} ～ ${dayText(r.to)}）` : ''}`);
  if (!r.learnerCount) { L.push('這個範圍還沒有學員。'); return L.join('\n'); }
  L.push(`學員 ${r.learnerCount} 位，其中 ${r.activeCount} 位有練習；正式演練 ${r.sessions} 次${r.retries ? `（另有重練 ${r.retries} 次）` : ''}。`);
  if (r.average != null) L.push(`平均 ${r.average} 分${r.change != null ? `（比前一期${r.change >= 0 ? '高' : '低'} ${Math.abs(r.change)} 分）` : ''}，合格率 ${r.passRate}%（65 分以上）。`);
  if (r.focus.length) {
    L.push('', '最需要加強：');
    for (const f of r.focus) L.push(`・${f.label} ${f.percent}%${f.cases.length ? `　建議加練：${f.cases.map((c) => c.label.replace(/^案例\s*/, '')).join('、')}` : ''}`);
  }
  if (r.actions.length) { L.push('', '本週建議：'); r.actions.forEach((a, i) => L.push(`${i + 1}. ${a}`)); }
  if (r.demoCount) L.push('', `（註：包含 ${r.demoCount} 位示範虛構學員，不代表真實成效。）`);
  return L.join('\n');
}

module.exports = { report, PERIODS };
