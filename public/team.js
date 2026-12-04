'use strict';
// 學員成果（主管）與我的成績（學員）。全部數字來自 /api/team、/api/learners/:id/summary。
window.shieldTeamViews = function ({ h, api, go, getSup, supLogout }) {
  const C = window.shieldCharts;
  const date = (t) => (t ? new Date(t).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
  const LEVEL_NAME = { fit: '防詐守門員', acceptable: '穩健櫃員', weak: '還需更多證據', unfit: '需重新評估' };
  const STATUS_CHIP = { none: 'kind', few: 'kind', attention: 'unfit', steady: 'fit', growing: 'acceptable' };
  const pct = (r) => (r == null ? null : Math.round(r * 100));
  const card = (title, node, caption, wide) => h('div', { class: `dash-card${wide ? ' wide' : ''}` }, h('h3', null, title), node, caption ? h('p', { class: 'muted small dash-cap' }, caption) : null);
  const tile = (num, cap) => h('div', { class: 'kpi' }, h('strong', null, num), h('span', null, cap));
  const num = (v, unit = '') => (v == null ? '—' : `${v}${unit}`);
  const flat = (d) => d == null || Math.abs(d) < 5; // 小於 5 分的起伏視為持平，避免把雜訊當進退步
  const deltaText = (d) => (d == null ? '—' : flat(d) ? '持平' : d > 0 ? `▲ ${d}` : `▼ ${Math.abs(d)}`);
  const deltaClass = (d) => (flat(d) ? '' : d > 0 ? 'up' : 'down');
  const signedN = (v) => (v == null ? '—' : v > 0 ? `+${v}` : String(v));
  // 訂正（＝重練）：分數是學員在結果頁看到的總分（含速度、耐心加分），不含這些加分的前後比較在「成效估算」
  const corrCell = (c, retries) => {
    if (!c) return h('span', { class: 'muted small' }, retries ? '有重練（原次已不在紀錄）' : '未訂正');
    return h('div', { class: 'corr-cell' },
      h('span', { class: 'chip fit' }, `已訂正 ${c.count} 次`),
      h('span', { class: `chg ${deltaClass(c.last.gain)}`, title: `最近一次：${c.last.label}` }, ` ${c.last.from}→${c.last.to}（${signedN(c.last.gain)}）`),
      c.count > 1 ? h('div', { class: 'muted small' }, `平均 ${signedN(c.avgGain)}，最高 ${c.bestTo} 分`) : null);
  };
  const page = (label, title, sub, ...kids) => h('div', { class: 'page learning-page' },
    h('section', { class: 'workspace-title' }, h('div', { class: 'eyebrow' }, label), h('h1', null, title), h('p', null, sub)), kids);
  const getLearner = () => { try { return JSON.parse(localStorage.getItem('drill.learner') || 'null'); } catch { return null; } };
  // 示範資料：一鍵載入虛構學員與練習紀錄（展示用），可隨時清除；真實學員不受影響
  function demoBar(d) {
    const act = async (action) => {
      if (action === 'clear' && !window.confirm('清除所有「（示範）」學員與他們的練習紀錄？真實學員不受影響。')) return;
      try { await api('/demo-data', { method: 'POST', body: { action } }); go('#/team'); } catch (e) { window.alert(e.message); }
    };
    return d.demoLearners
      ? h('div', { class: 'inline-callout demo-bar' },
        h('strong', null, `目前包含 ${d.demoLearners} 位示範學員`),
        h('span', { class: 'muted small' }, '（虛構資料，姓名前有「（示範）」，只用來展示畫面，不代表真實成果）'),
        h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => act('clear') }, '清除示範資料'))
      : h('div', { class: 'demo-bar plain' },
        h('span', { class: 'muted small' }, '想先看看畫面？載入 10 位虛構學員與約 30 次練習紀錄（可隨時清除）。'),
        h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => act('seed') }, '載入示範資料'));
  }
  // 「只看真實學員」：示範（虛構）學員會讓數字好看，給評審看真實成效時要能一鍵排除。成效估算與匯出共用。
  const realOnly = () => sessionStorage.getItem('sl.real') === '1';
  const demoQs = () => (realOnly() ? '&demo=exclude' : '');
  const realToggle = (d, text = ' 只看真實學員（排除「（示範）」虛構資料）') => (d.demoLearners || d.demoCount || realOnly() ? h('label', { class: 'real-toggle' },
    h('input', { type: 'checkbox', checked: realOnly(), onchange: (e) => { sessionStorage.setItem('sl.real', e.target.checked ? '1' : '0'); go(location.hash); } }),
    text) : null);
  async function downloadCsv(kind, scope) {
    try {
      const blob = await api(`/export/${kind}?scope=${scope}${demoQs()}`, { blob: true });
      const name = { learners: '學員成績', sessions: '逐次演練紀錄', effect: '前後測' }[kind];
      const a = h('a', { href: URL.createObjectURL(blob), download: `ShieldLab-${name}.csv` });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { window.alert(e.message); }
  }
  const exportBar = (scope, kinds) => h('div', { class: 'export-bar' },
    h('span', { class: 'muted small' }, '匯出目前範圍（Excel 可直接開）：'),
    kinds.map(([k, label]) => h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => downloadCsv(k, scope) }, label)));
  const abilityAxes = (list) => list.filter((a) => a.ratio != null).map((a) => ({ label: a.label, value: a.ratio, display: `${pct(a.ratio)}%` }));

  // ───────── 單一學員（主管檢視與學員自看共用）─────────
  function learnerView(d, { supervisor }) {
    const name = d.learner.group ? `${d.learner.name}（${d.learner.group}）` : d.learner.name;
    const classChip = h('span', { class: 'chip kind' }, d.learner.className ? `${d.learner.className} 的班` : '尚未分班');
    const back = supervisor ? h('div', { class: 'work-actions', style: 'margin-bottom:12px' }, h('a', { class: 'btn ghost dark small', href: '#/team' }, '← 回學員總覽'), classChip)
      : h('div', { class: 'work-actions', style: 'margin-bottom:12px' }, classChip);
    if (!d.count) {
      return page(supervisor ? 'Learner Report' : 'My Progress', name, supervisor ? '這位學員還沒有完成任何演練。' : '你還沒有完成任何演練，完成一次後這裡就會出現你的成績圖表。',
        back, h('div', { class: 'card' }, h('p', { style: 'margin:0' }, '到「情境演練」選一個案例開始吧。'),
          h('p', { style: 'margin:8px 0 0' }, h('a', { class: 'btn small', href: '#/' }, '前往演練'))));
    }
    const trend = d.sessions.filter((s) => !s.retry).slice().reverse().slice(-12);
    const trendPts = trend.map((s, i) => ({ y: s.score, color: C.LEVEL_COLOR[s.level] || C.COLOR.navy, tip: `第 ${i + 1} 次・${s.label}・${s.score} 分・${LEVEL_NAME[s.level] || ''}` }));
    const axes = abilityAxes(d.abilities);
    const compare = supervisor && d.teamAbilities ? d.abilities.filter((a) => a.ratio != null).map((a) => (d.teamAbilities.find((t) => t.key === a.key)?.ratio ?? 0)) : null;
    const caseRows = d.cases.slice(0, 8).map((r) => ({
      label: r.label.replace(/^案例\s*/, ''), value: r.average, display: `${r.average} 分・${r.runs} 次`,
      color: r.average >= 80 ? C.COLOR.good : r.average >= 65 ? C.COLOR.teal : r.average >= 40 ? C.COLOR.warn : C.COLOR.bad,
    }));
    const note = d.weakest ? h('div', { class: 'inline-callout' }, h('strong', null, `下一步：加強「${d.weakest.label}」`),
      h('p', { class: 'muted small', style: 'margin:4px 0 0' }, `目前達成 ${pct(d.weakest.ratio)}%，是五維中最低的。${d.recommendation ? `建議練習：${d.recommendation.label}。` : ''}`)) : null;
    const rows = d.sessions.map((s) => h('tr', null,
      h('td', null, date(s.at)), h('td', null, s.label.replace(/^案例\s*/, ''), s.retry ? h('span', { class: 'chip kind', style: 'margin-left:6px' }, '重練（訂正）') : null,
        s.corrected ? h('span', { class: 'chip fit', style: 'margin-left:6px' }, `已訂正→${s.corrected.to} 分`) : null),
      h('td', { class: 'num' }, String(s.score), s.correction ? h('div', { class: `chg ${deltaClass(s.correction.gain)} small` }, `原次 ${s.correction.from}（${signedN(s.correction.gain)}）`) : null), h('td', null, h('span', { class: `chip ${s.level}` }, LEVEL_NAME[s.level] || s.levelLabel)),
      h('td', { class: 'num' }, String(s.turns)), h('td', { class: 'num' }, s.keyTotal ? `${s.keyGot}/${s.keyTotal}` : '—'),
      h('td', null, h('a', { href: `#/s/${s.id}` }, '看回饋'))));
    return page(supervisor ? 'Learner Report' : 'My Progress', name,
      `共 ${d.attempts} 次演練${d.retries ? `（含 ${d.retries} 次重練，重練不計入平均）` : ''}。數字只代表這些練習，不代表工作表現。`,
      back,
      h('section', { class: 'result-dash', 'aria-label': '學員成果' },
        h('div', { class: 'kpi-row six' },
          tile(num(d.average), '平均分數'), tile(num(d.best), '最高分'), tile(num(d.passRate, '%'), '合格率（65 分以上）'),
          tile(num(d.keyRate, '%'), '關鍵資訊取得率'), tile(`${d.coverage.done}/${d.coverage.total}`, '案例覆蓋'),
          h('div', { class: `kpi chg ${deltaClass(d.delta)}` }, h('strong', null, deltaText(d.delta)), h('span', null, '近期 vs 起始'))),
        h('div', { class: 'dash-grid' },
          card('成績趨勢', C.line({ points: trendPts, yMax: 100, width: 560, height: 230, xLabel: '第幾次演練（最近 12 次）', label: '成績趨勢' }), '圓點顏色＝評等；滑過可看案例', true),
          axes.length >= 3 ? card('五維能力', C.radar({ axes, compare, label: '五維能力雷達圖' }), supervisor ? '橘色虛線＝全體學員平均' : '依證據式評量，100% 為滿分') : null,
          card('各案例平均分', C.hbars({ rows: caseRows, max: 100, width: 560, labelW: 190, valueW: 100, label: '各案例平均分' }), '最多顯示 8 個案例', true),
          card('處置評等分布', C.donut({
            label: '處置評等分布', centerText: String(d.count), centerSub: '次演練',
            parts: [
              { label: LEVEL_NAME.fit, value: d.levels.fit, color: C.COLOR.good }, { label: LEVEL_NAME.acceptable, value: d.levels.acceptable, color: C.COLOR.teal },
              { label: LEVEL_NAME.weak, value: d.levels.weak, color: C.COLOR.warn }, { label: LEVEL_NAME.unfit, value: d.levels.unfit, color: C.COLOR.bad },
            ],
          }), '依每次結案的處置評估'))),
      note,
      corrSection(d),
      h('details', { class: 'fold-section', open: d.sessions.length <= 8 }, h('summary', null, `演練紀錄（${d.sessions.length}）`),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table' },
          h('thead', null, h('tr', null, ['時間', '案例', '分數', '評等', '提問輪數', '關鍵資訊', ''].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', null, rows)))));
  }

  // 訂正（重練）紀錄：有沒有訂正、訂正後幾分。學員自己的「我的成績」與主管看到的學員頁共用。
  function corrSection(d) {
    const c = d.corrections;
    if (!c) {
      return h('section', { class: 'card corr-panel', id: 'corr-panel' }, h('h2', null, '訂正（重練）'),
        h('p', { class: 'muted', style: 'margin:4px 0 0' }, d.retries ? '有重練紀錄，但原次演練不在這份資料裡，無法比較分數。' : '還沒有訂正：學員在回饋頁按「從這一輪重練」，重新問完並結案後，原次與訂正後的分數會列在這裡。'));
    }
    const rows = d.correctionPairs.map((p) => h('tr', null,
      h('td', null, date(p.at)), h('td', null, p.label.replace(/^案例\s*/, '')),
      h('td', { class: 'num' }, String(p.from), h('div', { class: 'muted small' }, LEVEL_NAME[p.fromLevel] || p.fromLevelLabel)),
      h('td', { class: 'num' }, String(p.to), h('div', { class: 'muted small' }, LEVEL_NAME[p.level] || p.levelLabel)),
      h('td', { class: `num chg ${deltaClass(p.gain)}` }, signedN(p.gain)),
      h('td', null, h('a', { href: `#/s/${p.id}` }, '看訂正後回饋'))));
    return h('section', { class: 'card corr-panel', id: 'corr-panel' },
      h('div', { class: 'panel-head' }, h('h2', null, '訂正（重練）'),
        h('span', { class: 'chip fit' }, `已訂正 ${c.count} 次`)),
      h('p', { class: 'summary-main', style: 'margin:4px 0 8px' },
        `${c.improved} 次分數提高${c.same ? `、${c.same} 次持平` : ''}${c.worse ? `、${c.worse} 次下降` : ''}；平均 ${signedN(c.avgGain)} 分，訂正後最高 ${c.bestTo} 分。`),
      h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table' },
        h('thead', null, h('tr', null, ['訂正時間', '案例', '原次分數', '訂正後分數', '差', ''].map((x, i) => h('th', { scope: 'col', class: i >= 2 && i <= 4 ? 'num' : null }, x)))),
        h('tbody', null, rows))),
      h('p', { class: 'muted small' }, '分數是學員在結果頁看到的總分（含速度、耐心加分）。重練時已看過上次回饋，所以不計入平均；不含速度與耐心加分的前後比較在「成效估算」。'));
  }

  // ───────── 主管總覽 ─────────
  const SCOPES = [['mine', '我的班'], ['unclaimed', '未分班'], ['all', '全部學員']];
  const getScope = () => { const v = sessionStorage.getItem('sl.scope'); return SCOPES.some(([k]) => k === v) ? v : 'mine'; };
  // 目前登入的主管＋切換；範圍分頁（帶人數）。班級＝這位主管認領的學員，學員填組別＝主管名字也會自動進班。
  function supBar(sup) {
    return h('div', { class: 'sup-bar' },
      h('span', null, '👤 目前主管：', h('strong', null, sup.name), sup.admin ? h('span', { class: 'chip kind', style: 'margin-left:6px' }, '管理員') : null),
      h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => { supLogout(); go(location.hash); } }, '切換主管'));
  }
  // 空狀態的「查看示範成果」：重用示範資料載入（已載入就不重複建立），切到全部學員、取消「只看真實」，直接在本頁重畫
  function demoShowCard(d, msg) {
    const btn = h('button', { class: 'btn small', type: 'button' }, '查看示範成果');
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = '載入中…';
      try {
        if (!d.demoLearners) await api('/demo-data', { method: 'POST', body: { action: 'seed' } });
      } catch (e) {
        if (!/已經載入/.test(e.message)) { window.alert(e.message); btn.disabled = false; btn.textContent = '查看示範成果'; return; }
      }
      sessionStorage.setItem('sl.scope', 'all'); sessionStorage.removeItem('sl.real'); go(location.hash);
    };
    return h('div', { class: 'card demo-show' }, h('p', { style: 'margin:0 0 10px' }, msg),
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, btn,
        h('span', { class: 'muted small' }, d.demoLearners ? '已經有示範資料，不會重複建立。' : '會載入 10 位虛構學員與約 30 次練習紀錄，之後可在「學員成果」清除。')));
  }
  function scopeTabs(d, scope) {
    return h('div', { class: 'seg scope-tabs', role: 'group', 'aria-label': '學員範圍' }, SCOPES.map(([k, label]) =>
      h('button', { type: 'button', class: `seg-btn${k === scope ? ' on' : ''}`, 'aria-pressed': String(k === scope), onclick: () => { sessionStorage.setItem('sl.scope', k); go(location.hash); } },
        `${label}（${d.counts[k]}）`)));
  }
  async function team(learnerId) {
    if (learnerId) return learnerView(await api(`/team/${learnerId}`), { supervisor: true });
    const scope = getScope();
    const d = await api(`/team?scope=${scope}`);
    const sup = getSup();
    const t = d.team;
    const act = async (id, body) => {
      try { await api(`/team/${id}/owner`, { method: 'POST', body }); go('#/team'); } catch (e) { window.alert(e.message); }
    };
    const head = [supBar(sup), scopeTabs(d, scope)];
    if (!d.learners.length) {
      const msg = {
        mine: '你的班還沒有學員。' + (sup.group ? '請同學登入時組別選「' + sup.group + ' 組」會自動加入；' : '') + '或到「未分班」把學員認領過來。',
        unclaimed: '目前每位學員都已經有人帶了。',
        all: '學員在「情境演練」頁輸入姓名後，成績就會記到他名下，這裡會顯示每位學員的量化成果。',
      }[scope];
      return page('Team Progress', '學員成果', '每位學員的練習量、平均分、進步幅度與能力強弱。', ...head, demoBar(d),
        h('div', { class: 'card' }, h('p', { style: 'margin:0' }, msg),
          d.unassigned ? h('p', { class: 'muted small', style: 'margin:8px 0 0' }, `另有 ${d.unassigned} 次沒有指定學員的演練，不會列入下方統計。`) : null));
    }
    let sortKey = 'attention';
    const tbody = h('tbody');
    const order = {
      attention: (a, b) => (b.status === 'attention') - (a.status === 'attention') || (a.average ?? 999) - (b.average ?? 999),
      average: (a, b) => (b.average ?? -1) - (a.average ?? -1),
      recent: (a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0),
      name: (a, b) => a.name.localeCompare(b.name, 'zh-TW'),
    };
    const ownerCell = (l) => {
      const mineRow = l.owner === sup.id;
      const bits = [];
      if (scope === 'all') bits.push(h('span', { class: `chip ${l.owner ? (mineRow ? 'fit' : 'kind') : 'weak'}` }, l.ownerName ? `${l.ownerName} 的班` : '未分班'));
      if (!l.owner) bits.push(h('button', { class: 'btn small', type: 'button', onclick: () => act(l.id, { action: 'claim' }) }, '認領'));
      else if (mineRow || sup.admin) bits.push(h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => act(l.id, { action: 'release' }) }, '放回'));
      if (mineRow || sup.admin || !l.owner) bits.push(h('button', { class: 'btn small ghost dark', type: 'button', 'aria-label': `重設 ${l.name} 的 PIN`, onclick: async () => {
        if (!window.confirm(`重設「${l.name}」的 PIN？他下次登入時要輸入新的 4 位數字。`)) return;
        try { await api(`/team/${l.id}/pin-reset`, { method: 'POST' }); window.alert(`已重設。請${l.name}下次登入時，在 PIN 欄輸入新的 4 位數字。`); } catch (e) { window.alert(e.message); }
      } }, '重設 PIN'));
      if (sup.admin) {
        const pick = h('select', { 'aria-label': `指派 ${l.name}`, onchange: (e) => { if (e.target.value !== '-') act(l.id, { action: 'assign', to: e.target.value }); } },
          h('option', { value: '-' }, '指派…'), d.supervisors.filter((x) => x.id !== l.owner).map((x) => h('option', { value: x.id }, x.name)));
        bits.push(pick);
      }
      return h('div', { class: 'owner-actions' }, bits);
    };
    const draw = () => {
      tbody.replaceChildren(...[...d.learners].sort(order[sortKey]).map((l) => h('tr', null,
        h('th', { scope: 'row' }, h('a', { href: `#/team/${l.id}` }, l.name), l.group ? h('div', { class: 'muted small' }, l.group) : null),
        h('td', { class: 'num' }, `${l.count}${l.retries ? `＋${l.retries}` : ''}`),
        h('td', null, corrCell(l.corrections, l.retries)),
        h('td', { class: 'num' }, num(l.average)),
        h('td', null, l.trend.length >= 2 ? C.spark({ values: l.trend, label: `${l.name} 近期成績走勢` }) : h('span', { class: 'muted small' }, '—')),
        h('td', { class: `num chg ${deltaClass(l.delta)}` }, deltaText(l.delta)),
        h('td', { class: 'num' }, num(l.keyRate, '%')),
        h('td', null, l.weakest ? l.weakest.label : '—'),
        h('td', null, h('span', { class: `chip ${STATUS_CHIP[l.status]}` }, l.statusLabel)),
        h('td', { class: 'owner-cell' }, ownerCell(l)))));
    };
    draw();
    const sortSel = h('select', { 'aria-label': '排序方式', onchange: (e) => { sortKey = e.target.value; draw(); } },
      [['attention', '需關注優先'], ['average', '平均分高→低'], ['recent', '最近練習'], ['name', '姓名']].map(([v, l]) => h('option', { value: v }, l)));
    const heatRows = d.learners.filter((l) => l.count > 0).map((l) => ({
      label: l.name, cells: l.abilities.map((a) => ({ value: a.ratio, text: a.ratio == null ? '—' : `${pct(a.ratio)}` })),
    }));
    const attention = d.learners.filter((l) => l.status === 'attention');
    const teamAxes = abilityAxes(t.abilities);
    const caseRows = t.cases.slice(0, 8).map((r) => ({
      label: r.label.replace(/^案例\s*/, ''), value: r.average, display: `${r.average} 分・${r.runs} 次`,
      color: r.average >= 80 ? C.COLOR.good : r.average >= 65 ? C.COLOR.teal : r.average >= 40 ? C.COLOR.warn : C.COLOR.bad,
    }));
    return page('Team Progress', '學員成果', '每位學員的練習量、平均分、進步幅度與能力強弱。重練分支只計次數、不計入平均；數字只代表這些練習。',
      ...head, demoBar(d), realToggle(d, ' 匯出時只含真實學員（排除「（示範）」）'), exportBar(scope, [['learners', '學員成績 CSV'], ['sessions', '逐次演練 CSV'], ['effect', '前後測 CSV']]),
      d.unassigned ? h('p', { class: 'muted small' }, `另有 ${d.unassigned} 次沒有指定學員的演練，未列入統計。`) : null,
      h('section', { class: 'result-dash', 'aria-label': '團隊總覽' },
        h('div', { class: 'kpi-row five' },
          tile(`${t.active}/${t.learnerCount}`, '已練習學員'), tile(String(t.count), '完成演練（不含重練）'), tile(num(t.average), '團隊平均分'),
          tile(num(t.passRate, '%'), '合格率（65 分以上）'), tile(num(t.keyRate, '%'), '關鍵資訊取得率')),
        attention.length ? h('div', { class: 'inline-callout warn' }, h('strong', null, `需關注：${attention.map((l) => l.name).join('、')}`),
          h('p', { class: 'muted small', style: 'margin:4px 0 0' }, '平均分低於 65，或最近一次低於 50（至少練習 3 次才會標記）。點姓名看個人報告。')) : null,
        h('div', { class: 'dash-grid' },
          heatRows.length ? card('能力熱度圖（達成 %）', C.heatmap({ cols: t.abilities.map((a) => a.label), rows: heatRows, label: '學員能力熱度圖' }), '顏色越綠越強、越紅越弱；格子內為達成百分比', true) : null,
          teamAxes.length >= 3 ? card('全體五維能力', C.radar({ axes: teamAxes, label: '全體五維能力雷達圖' }), '所有學員平均') : null,
          caseRows.length ? card('各案例團隊平均分', C.hbars({ rows: caseRows, max: 100, width: 560, labelW: 190, valueW: 100, label: '各案例團隊平均分' }), '最多顯示 8 個案例', true) : null,
          card('處置評等分布', C.donut({
            label: '全體處置評等分布', centerText: String(t.count), centerSub: '次演練',
            parts: [
              { label: LEVEL_NAME.fit, value: t.levels.fit, color: C.COLOR.good }, { label: LEVEL_NAME.acceptable, value: t.levels.acceptable, color: C.COLOR.teal },
              { label: LEVEL_NAME.weak, value: t.levels.weak, color: C.COLOR.warn }, { label: LEVEL_NAME.unfit, value: t.levels.unfit, color: C.COLOR.bad },
            ],
          }), '全體學員每次結案評估'))),
      h('section', { class: 'card learning-panel' },
        h('div', { class: 'panel-head' }, h('h2', null, '學員成果表'), h('label', { class: 'muted small' }, '排序 ', sortSel)),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table' },
          h('thead', null, h('tr', null, ['學員', '次數', '訂正（重練）', '平均分', '近期走勢', '進步', '關鍵資訊', '最弱能力', '狀態', scope === 'all' ? '班級／操作' : '操作'].map((x) => h('th', { scope: 'col' }, x)))),
          tbody)),
        h('p', { class: 'muted small' }, '次數「3＋1」＝3 次正式演練＋1 次重練。「訂正」欄＝學員重練後的分數：原次→重練（差），用學員在結果頁看到的總分（含速度、耐心加分），所以會比「成效估算」的核心分差略大。進步＝近期 vs 起始（4 次以上比較最近 2 次與最早 2 次，2–3 次比較最後一次與第一次）。')));
  }

  // ───────── 成效估算（前後測）─────────
  const dzLabel = (z) => (z == null ? '—' : Math.abs(z) < 0.2 ? '微小' : Math.abs(z) < 0.5 ? '小' : Math.abs(z) < 0.8 ? '中等' : '大');
  const signed = (v) => (v == null ? '—' : v > 0 ? `+${v}` : String(v));
  // 依資料產生的可靠度說明：直接說有幾位可比較、信賴區間和 0 的關係，不用「樣本數尚可」這種主觀詞
  function reliaOf(p, unit = '位') {
    if (!p.ci95) return ['kind', `只有 ${p.n} ${unit}可比較，人數太少，算不出信賴區間`];
    const [lo, hi] = p.ci95;
    const where = lo > 0 ? '在 0 以上' : hi < 0 ? '在 0 以下' : '包含 0';
    const small = p.n < 8 ? '，樣本少只當趨勢參考' : '';
    return [lo > 0 || hi < 0 ? 'acceptable' : 'weak', `${p.n} ${unit}可比較，95% 信賴區間${where}${small}`];
  }
  // 只描述分數怎麼變，不替「為什麼變」下結論
  function headline(p, what, note = '') {
    if (!p.n) return null;
    const gain = `${p.n} ${what}平均從 ${p.preMean} 分變成 ${p.postMean} 分（${signed(p.meanDiff)} 分），其中 ${p.improved} 個進步、${p.same} 個持平、${p.worse} 個退步。${note}`;
    const ci = p.ci95 ? `95% 信賴區間 ${signed(p.ci95[0])} 到 ${signed(p.ci95[1])} 分，${p.ci95[0] > 0 ? '整段在 0 以上' : p.ci95[1] < 0 ? '整段在 0 以下' : '包含 0'}。` : '人數太少，還算不出信賴區間。';
    return `${gain}${ci}`;
  }
  // 首屏摘要卡：評審一進頁面就看到「主管看得到什麼」。數字全部來自 /api/effect，文字隨資料動態產生。
  function effectSummary(d, scope) {
    const fl = d.firstLast; const rt = d.retry;
    const allDemo = d.demoCount > 0 && d.demoCount === d.learnerCount;
    const retryLine = rt.n
      ? `${rt.n} 組同案例重練｜${rt.improved} 組分數提高${rt.same ? `、${rt.same} 組持平` : ''}、${rt.worse} 組下降`
      : '同案例重練：這個範圍還沒有紀錄';
    const firstLine = fl.n
      ? `首次 vs 最近：${fl.n} 位可比較，平均 ${fl.preMean} → ${fl.postMean} 分（${signed(fl.meanDiff)}），${fl.improved} 位進步、${fl.same} 位持平、${fl.worse} 位退步`
      : '首次 vs 最近：還沒有人完成 2 次以上正式演練，暫時無法比較';
    const jump = h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => { const t = document.getElementById('retry-detail'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, '查看逐筆比較');
    return h('section', { class: `card effect-summary${allDemo ? ' is-demo' : ''}`, 'aria-label': '結果摘要' },
      h('div', { class: 'summary-head' }, h('h2', null, '主管看得到的結果'),
        allDemo ? h('span', { class: 'chip warn' }, '虛構示範資料，不是真實成效') : d.demoCount ? h('span', { class: 'chip weak' }, `含 ${d.demoCount} 位虛構示範`) : null),
      h('p', { class: 'summary-main' }, retryLine, rt.n ? h('span', { class: 'muted small' }, '　重練前已看過上次回饋') : null),
      h('p', { class: 'summary-sub' }, firstLine),
      h('div', { class: 'summary-foot' }, jump,
        h('span', { class: 'muted small scope-line' }, `目前範圍：${SCOPES.find(([k]) => k === scope)[1]}${realOnly() ? '・只看真實學員' : ''}，共 ${d.learnerCount} 位學員，其中 ${d.withTwoPlus} 位練過 2 次以上、可前後比較`)));
  }
  async function effect() {
    const scope = getScope();
    const d = await api(`/effect?scope=${scope}${demoQs()}`);
    const sup = getSup();
    const fl = d.firstLast; const rt = d.retry;
    const head = [supBar(sup), scopeTabs(d, scope)];
    const intro = '用學員自己的練習紀錄做前後比較：前測＝第一次正式演練，後測＝最近一次；另外看「同案例重練」。不是實驗，下方「怎麼看這些數字」說明限制。';
    if (!d.learnerCount) {
      const why = realOnly() ? '「只看真實學員」目前沒有任何學員。' : scope === 'mine' ? '你的班還沒有學員。' : '這個範圍還沒有學員。';
      return page('Effect Estimate', '成效估算', intro, ...head, realToggle(d), demoShowCard(d, `${why}想先看看前後測長什麼樣子，可以直接看示範成果（虛構資料）。`));
    }
    const pairRow = (p) => h('tr', null, h('th', { scope: 'row' }, p.name, p.demo ? h('span', { class: 'chip kind', style: 'margin-left:6px' }, '示範') : null), h('td', null, p.label.replace(/^案例\s*/, '')),
      h('td', { class: 'num' }, String(p.pre)), h('td', { class: 'num' }, String(p.post)), h('td', { class: `num chg ${deltaClass(p.diff)}` }, signed(p.diff)));
    const curvePts = d.curve.map((c) => ({ y: c.mean, color: c.n >= 5 ? C.COLOR.teal : C.COLOR.warn, tip: `第 ${c.attempt} 次・平均 ${c.mean} 分・${c.n} 位學員` }));
    const axes = d.dims.filter((x) => x.n >= 2 && x.post != null).map((x) => ({ label: x.label, value: x.post / 100, display: `${Math.round(x.post)}%` }));
    const comparePre = d.dims.filter((x) => x.n >= 2 && x.post != null).map((x) => x.pre / 100);
    const relia = reliaOf(fl, '位');
    return page('Effect Estimate', '成效估算', intro, ...head, realToggle(d),
      effectSummary(d, scope),
      d.demoCount && d.demoCount !== d.learnerCount ? h('div', { class: 'inline-callout warn' }, h('strong', null, `目前包含 ${d.demoCount} 位示範（虛構）學員`),
        h('p', { class: 'muted small', style: 'margin:4px 0 0' }, '示範資料只用來展示畫面。給評審看真實結果時，請勾選上方「只看真實學員」。')) : null,
      fl.n ? h('section', { class: 'result-dash', 'aria-label': '前後測結果' },
        h('div', { class: 'inline-callout' }, h('strong', null, '首次 vs 最近：'), h('span', null, ` ${headline(fl, '位學員')}`), ' ', h('span', { class: `chip ${relia[0]}` }, relia[1])),
        h('div', { class: 'kpi-row five' },
          tile(`${d.withTwoPlus}/${d.learnerCount}`, '可比較學員（≥2 次）'), tile(`${fl.preMean} → ${fl.postMean}`, '前測 → 後測平均'),
          tile(signed(fl.meanDiff), '平均進步（分）'), tile(`${fl.improved}/${fl.n}`, '進步人數'),
          tile(fl.dz == null ? '—' : `${fl.dz}`, `效果量 dz（${dzLabel(fl.dz)}）`)),
        h('div', { class: 'dash-grid' },
          card('第幾次演練的平均分', C.line({ points: curvePts, yMax: 100, width: 560, height: 230, xLabel: '第幾次正式演練', label: '學習曲線' }), '橘點＝練到該次的學員少於 5 位，參考性低；每次的案例不同，曲線會上下跳', true),
          axes.length >= 3 ? card('五維能力：前測 vs 後測', C.radar({ axes, compare: comparePre, label: '五維前後測' }), '實線＝最近一次，虛線＝第一次（兩次都有五維評分的學員平均）') : null,
          card('五維平均變化（達成 %）', h('table', { class: 'metrics' },
            h('thead', null, h('tr', null, ['能力', '前測', '後測', '變化'].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', null, d.dims.map((x) => h('tr', null, h('th', { scope: 'row' }, x.label), h('td', { class: 'num' }, x.pre == null ? '—' : String(x.pre)), h('td', { class: 'num' }, x.post == null ? '—' : String(x.post)),
              h('td', { class: `num chg ${deltaClass(x.diff)}` }, signed(x.diff)))))), '每位學員第一次與最近一次的五維達成率平均')))
        : h('div', { class: 'card' }, h('p', { style: 'margin:0' }, '還沒有人完成 2 次以上正式演練，暫時無法比較前後。請學員多練幾個案例。')),
      h('section', { class: 'card learning-panel', id: 'retry-detail' },
        h('div', { class: 'panel-head' }, h('h2', null, '同案例重練')),
        rt.n ? [h('p', null, headline(rt, '次重練', '重練前已看過上次回饋。'), ' ', h('span', { class: `chip ${reliaOf(rt, '組')[0]}` }, reliaOf(rt, '組')[1])),
          h('p', { class: 'muted small' }, h('strong', null, '同一學員、同一案例，重練前已看過上次回饋。'), '原次演練 vs 重練分支；案例相同所以難易不影響差距，但只有選擇重練的人才有，差距也可能只是記得上次的線索。'),
          h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table' },
            h('thead', null, h('tr', null, ['學員', '案例', '原次', '重練', '差'].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', null, rt.pairs.map(pairRow))))]
          : h('p', { class: 'muted' }, '這個範圍還沒有重練紀錄。學員在回饋頁按「從這一輪重練」後，這裡就會出現同案例的前後比較。')),
      d.learners.length ? h('section', { class: 'card learning-panel' },
        h('div', { class: 'panel-head' }, h('h2', null, '每位學員的前後測')),
        exportBar(scope, [['effect', '前後測 CSV'], ['learners', '學員成績 CSV'], ['sessions', '逐次演練 CSV']]),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table' },
          h('thead', null, h('tr', null, ['學員', '次數', '前測', '後測', '差', '兩次案例'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', null, d.learners.map((l) => h('tr', null,
            h('th', { scope: 'row' }, h('a', { href: `#/team/${l.id}` }, l.name), l.className ? h('div', { class: 'muted small' }, `${l.className} 的班`) : null),
            h('td', { class: 'num' }, String(l.attempts)), h('td', { class: 'num' }, String(l.pre)), h('td', { class: 'num' }, String(l.post)),
            h('td', { class: `num chg ${deltaClass(l.diff)}` }, signed(l.diff)), h('td', null, l.sameCase ? '同案例' : '不同案例')))))) ) : null,
      h('details', { class: 'fold-section' }, h('summary', null, '怎麼看這些數字'),
        h('ul', { class: 'caveats' }, d.caveats.map((c) => h('li', null, c)),
          h('li', null, '效果量 dz＝平均進步 ÷ 進步幅度的標準差（<0.2 微小、0.5 中等、0.8 以上大），人數少時會被高估。'),
          h('li', null, '95% 信賴區間用配對 t 分布計算；進步分數不是常態分布、人數又少時，只是粗略參考。'))));
  }


  // ───────── 班級週報 ─────────
  const PERIOD_OPTS = [[7, '近 7 天'], [14, '近 14 天'], [30, '近 30 天'], [0, '全部']];
  const getDays = () => { const v = Number(sessionStorage.getItem('sl.days')); return PERIOD_OPTS.some(([k]) => k === v) && sessionStorage.getItem('sl.days') != null ? v : 7; };
  async function report() {
    const scope = getScope();
    const days = getDays();
    const d = await api(`/report?scope=${scope}&days=${days}${demoQs()}`);
    const sup = getSup();
    const head = [supBar(sup), scopeTabs(d, scope)];
    const intro = '一鍵看這班這段時間最需要什麼：最弱的能力、建議加練的案例、該提醒的學員。數字全部來自演練紀錄，建議是規則式（最弱能力 → 對應案例）。';
    const periodTabs = h('div', { class: 'seg', role: 'group', 'aria-label': '統計期間' }, PERIOD_OPTS.map(([k, label]) =>
      h('button', { type: 'button', class: `seg-btn${k === days ? ' on' : ''}`, 'aria-pressed': String(k === days), onclick: () => { sessionStorage.setItem('sl.days', String(k)); go(location.hash); } }, label)));
    const copy = async (btn) => {
      try { await navigator.clipboard.writeText(d.text); btn.textContent = '已複製'; } catch { window.prompt('請手動複製：', d.text); }
      setTimeout(() => { btn.textContent = '複製成文字'; }, 1800);
    };
    const bar = h('div', { class: 'export-bar no-print' }, periodTabs,
      h('button', { class: 'btn small ghost dark', type: 'button', onclick: (e) => copy(e.currentTarget) }, '複製成文字'),
      h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => window.print() }, '列印／存成 PDF'));
    const noprint = (n) => h('div', { class: 'no-print' }, n);
    if (!d.learnerCount) return page('Class Report', '班級週報', intro, ...head, noprint(realToggle(d)), demoShowCard(d, `${realOnly() ? '「只看真實學員」目前沒有任何學員。' : '這個範圍還沒有學員。'}想先看看週報長什麼樣子，可以直接看示範成果（虛構資料）；也可以到「學員成果」認領學員。`));
    const nameOf = (x) => h('a', { href: `#/team/${x.id}` }, x.name);
    const list = (items, render, empty) => (items.length ? h('ul', { class: 'report-list' }, items.map(render)) : h('p', { class: 'muted small', style: 'margin:0' }, empty));
    const abilityRows = d.abilities.filter((a) => a.percent != null).map((a) => ({ label: a.label, value: a.percent / 100, display: `${a.percent}%` }));
    return page('Class Report', `班級週報・${d.className}`, `${d.periodLabel}${d.from ? `（${new Date(d.from).toLocaleDateString('sv-SE')} ～ ${new Date(d.to).toLocaleDateString('sv-SE')}）` : ''}。${intro}`,
      ...head, noprint(realToggle(d)), bar,
      d.demoCount ? h('div', { class: 'inline-callout warn' }, h('strong', null, `目前包含 ${d.demoCount} 位示範（虛構）學員`),
        h('p', { class: 'muted small', style: 'margin:4px 0 0' }, '示範資料只用來展示畫面。給評審看真實週報時，請勾選「只看真實學員」。')) : null,
      h('div', { class: 'kpi-row five' },
        tile(`${d.activeCount}/${d.learnerCount}`, '有練習的學員'), tile(String(d.sessions), `正式演練次數${d.retries ? `（另重練 ${d.retries}）` : ''}`),
        tile(d.average == null ? '—' : String(d.average), d.change == null ? '平均分' : `平均分（前一期 ${d.change >= 0 ? '+' : ''}${d.change}）`),
        tile(d.passRate == null ? '—' : `${d.passRate}%`, '合格率（65 分以上）'), tile(String(d.idleTotal), '期間內沒練習')),
      h('section', { class: 'card learning-panel' }, h('div', { class: 'panel-head' }, h('h2', null, '本週可以做的事')),
        d.actions.length ? h('ol', { class: 'report-list' }, d.actions.map((a) => h('li', null, a))) : h('p', { class: 'muted', style: 'margin:0' }, '目前資料不足以給建議。')),
      h('div', { class: 'dash-grid' },
        d.sessions ? card('全班五維達成率', C.hbars({ rows: abilityRows.map((r) => ({ ...r, color: r.value >= 0.8 ? C.COLOR.good : r.value >= 0.65 ? C.COLOR.teal : r.value >= 0.4 ? C.COLOR.warn : C.COLOR.bad })), max: 1, width: 560, labelW: 130, valueW: 70, label: '全班五維達成率' }), '只算期間內的正式演練') : null,
        d.focus.length ? card('最需要加強', h('div', null, d.focus.map((f) => h('div', { class: 'report-focus' },
          h('strong', null, `${f.label}　${f.percent}%`),
          f.cases.length ? h('ul', { class: 'report-list' }, f.cases.map((c) => h('li', null, '建議加練：', h('strong', null, c.label.replace(/^案例\s*/, '')), h('span', { class: 'muted small' }, `（${c.reason}）`)))) : null))), '建議的案例會優先挑全班還沒人練過的') : null),
      h('div', { class: 'dash-grid' },
        card('需要關心的學員', list(d.attention, (x) => h('li', null, nameOf(x), h('span', { class: 'muted small' }, `　平均 ${x.average}、最近 ${x.last}${x.weakest ? `、最弱：${x.weakest}` : ''}`)), '目前沒有人落在「需關注」。')),
        card(`${d.periodLabel}沒練習（${d.idleTotal}）`, list(d.idle, (x) => h('li', null, nameOf(x), h('span', { class: 'muted small' }, `　${x.reason}`)), '大家都有練習。'), d.idleTotal > d.idle.length ? `只列前 ${d.idle.length} 位` : null),
        card('進步最多', list(d.improvers, (x) => h('li', null, nameOf(x), h('span', { class: 'muted small' }, `　${x.from} → ${x.to}（${x.diff > 0 ? '+' : ''}${x.diff}，${x.attempts} 次）`)), '期間內還沒有人連續練兩次以上而且進步。')),
        card('最難的案例', list(d.hardest, (x) => h('li', null, x.label.replace(/^案例\s*/, ''), h('span', { class: 'muted small' }, `　平均 ${x.average} 分・${x.runs} 次`)), '期間內沒有被練 2 次以上的案例。'))),
      h('p', { class: 'muted small' }, `產生時間 ${new Date(d.generatedAt).toLocaleString('sv-SE').slice(0, 16)}。這是整理過的紀錄，不是對個人的評價；小樣本（少於 8 位）只看趨勢。`));
  }

  // ───────── 學員自己的成績 ─────────
  async function me() {
    const learner = getLearner();
    if (!learner) {
      return page('My Progress', '我的成績', '先在「情境演練」頁輸入你的名字，完成演練後，這裡會顯示你的成績圖表。',
        h('div', { class: 'card' }, h('a', { class: 'btn small', href: '#/' }, '前往輸入姓名')));
    }
    try { return learnerView(await api(`/learners/${learner.id}/summary`), { supervisor: false }); } catch (e) {
      localStorage.removeItem('drill.learner');
      return page('My Progress', '我的成績', e.message, h('div', { class: 'card' }, h('a', { class: 'btn small', href: '#/' }, '回到演練重新輸入姓名')));
    }
  }

  // ───────── 能力成長統計表 ─────────
  // 依練習次數看平均分、合格率、五維達成率怎麼變，以及每位學員第一次 vs 最近一次。數字全部來自 /api/growth。
  async function growth() {
    const scope = getScope();
    const d = await api(`/growth?scope=${scope}${demoQs()}`);
    const sup = getSup();
    const head = [supBar(sup), scopeTabs(d, scope)];
    const intro = '學員每練一次，防詐能力有沒有變強？依「第幾次練習」整理平均分、合格率與五維能力達成率，並列出每位學員第一次與最近一次的比較。';
    const sm = d.summary;
    if (!sm.practiced) {
      const why = realOnly() ? '「只看真實學員」目前沒有練習紀錄。' : scope === 'mine' ? '你的班還沒有練習紀錄。' : '這個範圍還沒有練習紀錄。';
      return page('Growth', '能力成長', intro, ...head, realToggle(d), demoShowCard(d, `${why}想先看看成長統計表的樣子，可以直接看示範成果（虛構資料）。`));
    }
    const pctCell = (v, strong) => h('td', { class: 'num' }, v == null ? '—' : strong ? h('strong', null, `${Math.round(v)}%`) : `${Math.round(v)}%`);
    const gainCell = (v) => h('td', { class: `num chg ${deltaClass(v)}` }, v == null ? '—' : signed(v));
    const few = (n) => n < 5;
    const attemptRows = d.byAttempt.map((a) => h('tr', { class: few(a.n) ? 'few' : null },
      h('th', { scope: 'row' }, `第 ${a.attempt} 次`, few(a.n) ? h('span', { class: 'muted small' }, '（人數少）') : null),
      h('td', { class: 'num' }, String(a.n)), h('td', { class: 'num' }, h('strong', null, String(a.mean))), gainCell(a.change),
      h('td', { class: 'num' }, `${a.passRate}%`),
      d.rubric.map((r) => pctCell(a.dims[r.key]))));
    const dimRows = d.dimChange.map((x) => h('tr', null, h('th', { scope: 'row' }, x.label),
      pctCell(x.first), pctCell(x.latest, true), gainCell(x.change), h('td', { class: 'num muted' }, String(x.n))));
    const bestGain = (l) => {
      const g = l.dims.filter((x) => x.first != null && x.latest != null).map((x) => ({ label: x.label, g: x.latest - x.first })).sort((a, b) => b.g - a.g)[0];
      return l.attempts >= 2 && g && g.g > 0 ? `${g.label} +${g.g}%` : '—';
    };
    const learnerRows = d.learners.map((l) => h('tr', null,
      h('th', { scope: 'row' }, h('a', { href: `#/team/${l.id}` }, l.name), l.demo ? h('span', { class: 'chip kind', style: 'margin-left:6px' }, '示範') : null,
        l.className ? h('div', { class: 'muted small' }, `${l.className} 的班`) : null),
      h('td', { class: 'num' }, String(l.attempts)), h('td', { class: 'num' }, String(l.first)), h('td', { class: 'num' }, String(l.latest)),
      h('td', { class: 'num' }, String(l.best)), gainCell(l.change),
      h('td', null, l.trend.length >= 2 ? C.spark({ values: l.trend, label: `${l.name} 歷次分數` }) : h('span', { class: 'muted small' }, '—')),
      h('td', null, bestGain(l))));
    const curvePts = d.byAttempt.map((a) => ({ y: a.mean, color: few(a.n) ? C.COLOR.warn : C.COLOR.teal, tip: `第 ${a.attempt} 次・平均 ${a.mean} 分・${a.n} 位學員` }));
    const allDemo = d.demoCount > 0 && d.demoCount === sm.learnerCount;
    return page('Growth', '能力成長', intro, ...head, realToggle(d),
      allDemo ? h('div', { class: 'inline-callout warn' }, h('strong', null, '目前是虛構示範資料，不是真實成效。'), h('span', { class: 'muted small' }, ' 給評審看真實結果時，請勾選上方「只看真實學員」。')) : null,
      h('section', { class: 'result-dash', 'aria-label': '能力成長摘要' },
        h('div', { class: 'kpi-row five' },
          tile(`${sm.withTwoPlus}/${sm.learnerCount}`, '練過 2 次以上的學員'),
          tile(sm.firstMean == null ? '—' : `${sm.firstMean} → ${sm.latestMean}`, '第一次 → 最近平均分'),
          tile(sm.change == null ? '—' : signed(sm.change), '平均成長（分）'),
          tile(sm.firstPass == null ? '—' : `${sm.firstPass}% → ${sm.latestPass}%`, `合格率（${d.pass} 分以上）`),
          tile(sm.withTwoPlus ? `${sm.improved}/${sm.withTwoPlus}` : '—', '分數進步的學員')),
        curvePts.length >= 2 ? h('div', { class: 'dash-grid' }, card('第幾次練習的平均分', C.line({ points: curvePts, yMax: 100, width: 560, height: 220, threshold: { y: d.pass, label: `合格 ${d.pass}` }, xLabel: '第幾次正式練習', label: '能力成長曲線' }), `虛線＝合格線 ${d.pass} 分；橘點＝練到該次的學員少於 5 位`, true)) : null),
      h('section', { class: 'card learning-panel' },
        h('div', { class: 'panel-head' }, h('h2', null, '防詐能力成長統計表')),
        h('p', { class: 'muted small' }, `平均分為核心分（滿分 100）；「較第 1 次」＝該次平均減第 1 次平均；五維欄位為達成率。共 ${sm.sessions} 次正式練習。`),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table growth-table' },
          h('thead', null, h('tr', null, ['練習次序', '學員數', '平均分', '較第 1 次', '合格率', ...d.rubric.map((r) => r.label)].map((t, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t)))),
          h('tbody', null, attemptRows)))),
      sm.withTwoPlus ? h('section', { class: 'card learning-panel' },
        h('div', { class: 'panel-head' }, h('h2', null, '五維能力：第一次 → 最近一次')),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table growth-table' },
          h('thead', null, h('tr', null, ['能力', '第一次', '最近一次', '變化', '人數'].map((t, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t)))),
          h('tbody', null, dimRows))),
        h('p', { class: 'muted small' }, '只含練過 2 次以上、兩次都有五維評分的學員。')) : null,
      h('section', { class: 'card learning-panel' },
        h('div', { class: 'panel-head' }, h('h2', null, '每位學員的成長')),
        h('div', { class: 'table-wrap' }, h('table', { class: 'metrics learner-table growth-table' },
          h('thead', null, h('tr', null, ['學員', '次數', '第一次', '最近', '最佳', '成長', '歷次分數', '進步最多的能力'].map((t, i) => h('th', { scope: 'col', class: i >= 1 && i <= 5 ? 'num' : null }, t)))),
          h('tbody', null, learnerRows)))),
      h('details', { class: 'fold-section' }, h('summary', null, '怎麼看這些數字'), h('ul', { class: 'caveats' }, d.notes.map((n) => h('li', null, n)))));
  }

  return { team, me, effect, report, growth };
};
