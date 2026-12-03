'use strict';

window.shieldLabViews = function ({ h, api, go, startCase, getLearner }) {
  const detail = (text) => h('p', { class: 'muted small' }, text);
  const button = (label, action, className = 'btn') => h('button', { class: className, type: 'button', onclick: action }, label);
  const date = (time) => new Date(time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
  const modes = { mock: '規則演練', bedrock: 'Bedrock 語意辨識', llm: 'AI 演練', mixed: '混合模式', 'no-dialogue': '無對話' };
  const draftStates = { pending: '待覆核', returned: '已退回', published: '已發布' };
  const panel = (title, ...elements) => h('section', { class: 'card learning-panel' }, h('h2', null, title), elements);
  const list = (items) => h('ul', { class: 'learning-list' }, items.map((item) => h('li', null, item)));
  const link = (href, label) => h('a', { class: 'btn ghost dark', href }, label);
  const draftFacts = (draft) => [
    h('h3', null, '已知事實（摘要所述）'), list(draft.knownFacts),
    h('h3', null, '待驗證根因假設'), list(draft.hypotheses),
    h('h3', null, '未知事項'), list(draft.unknowns),
  ];

  async function action(control, feedback, work) {
    if (control.disabled) return;
    control.disabled = true;
    control.setAttribute('aria-busy', 'true');
    feedback.textContent = '處理中…';
    try {
      await work();
      feedback.textContent = '';
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      control.disabled = false;
      control.removeAttribute('aria-busy');
    }
  }

  const status = () => h('div', { class: 'form-err', role: 'status' });
  const page = (label, title, subtitle, ...contents) => h('div', { class: 'page learning-page' },
    h('section', { class: 'workspace-title' }, h('div', { class: 'eyebrow' }, label), h('h1', null, title),
      h('p', null, subtitle)), contents);

  // ───────── 歷史總結圖表（少字、看趨勢）─────────
  const LEVEL_NAME = { fit: '防詐守門員', acceptable: '穩健櫃員', weak: '還需更多證據', unfit: '需重新評估' };
  const dashCard = (title, node, caption, wide) => h('div', { class: `dash-card${wide ? ' wide' : ''}` },
    h('h3', null, title), node, caption ? h('p', { class: 'muted small dash-cap' }, caption) : null);

  function historyDashboard(hist) {
    const C = window.shieldCharts;
    const tile = (num, cap) => h('div', { class: 'kpi' }, h('strong', null, num), h('span', null, cap));
    const trend = hist.sessions.map((x) => ({
      y: x.score, color: C.LEVEL_COLOR[x.level] || C.COLOR.navy,
      tip: `第 ${hist.sessions.indexOf(x) + 1} 次・${x.label}・${x.score} 分・${LEVEL_NAME[x.level] || ''}${x.retry ? '（重練）' : ''}`,
    }));
    const abilities = hist.abilities.filter((a) => a.ratio != null);
    const caseRows = hist.cases.slice(0, 8).map((r) => ({
      label: r.label.replace(/^案例\s*/, ''), value: r.average, display: `${r.average} 分・${r.runs} 次`, color: r.average >= 80 ? C.COLOR.good : r.average >= 65 ? C.COLOR.teal : r.average >= 40 ? C.COLOR.warn : C.COLOR.bad,
    }));
    const weakest = abilities.length ? abilities.reduce((a, b) => (a.ratio <= b.ratio ? a : b)) : null;
    return h('section', { class: 'result-dash history-dash', 'aria-label': '歷史圖表' },
      h('div', { class: 'kpi-row five' },
        tile(String(hist.count), '完成演練'),
        tile(hist.averageScore == null ? '—' : String(hist.averageScore), '平均分數'),
        tile(hist.bestScore == null ? '—' : String(hist.bestScore), '最高分'),
        tile(hist.keyRate == null ? '—' : `${hist.keyRate}%`, '關鍵資訊取得率'),
        tile(hist.averageTurns == null ? '—' : String(hist.averageTurns), '平均提問輪數')),
      h('div', { class: 'dash-grid' },
        dashCard('成績趨勢', C.line({ points: trend, yMax: 100, width: 560, height: 230, xLabel: '第幾次演練', label: '成績趨勢' }), '圓點顏色＝評等；滑過可看案例', true),
        dashCard('處置評等分布', C.donut({
          label: '處置評等分布', centerText: String(hist.count), centerSub: '次演練',
          parts: [
            { label: LEVEL_NAME.fit, value: hist.levels.fit, color: C.COLOR.good }, { label: LEVEL_NAME.acceptable, value: hist.levels.acceptable, color: C.COLOR.teal },
            { label: LEVEL_NAME.weak, value: hist.levels.weak, color: C.COLOR.warn }, { label: LEVEL_NAME.unfit, value: hist.levels.unfit, color: C.COLOR.bad },
          ],
        }), '依每次結案的處置評估'),
        dashCard('各案例平均分', C.hbars({ rows: caseRows, max: 100, width: 560, labelW: 190, valueW: 100, label: '各案例平均分' }), '最多顯示 8 個案例', true),
        abilities.length ? dashCard('五維能力', C.radar({
          label: '五維能力雷達圖',
          axes: abilities.map((a) => ({ label: a.label, value: a.ratio, display: `${a.mean}/${a.weight}` })),
        }), weakest ? `相對最弱：${weakest.label}（${abilities[0] ? `依 ${weakest.samples} 份評量` : ''}）` : '') : null));
  }

  async function organization() {
    const [data, hist] = await Promise.all([api('/analytics'), api('/history')]);
    const taskCards = data.tasks.map((task) => {
      const feedback = status();
      const stage = (label, value, href) => h('li', null, h('strong', null, label),
        href ? h('a', { href }, value) : h('span', null, value));
      const version = task.sourceCaseVersion ? ` v${task.sourceCaseVersion}` : '';
      const runLabel = { ready: '待演練', active: '演練中', finished: '待產出評量', evaluated: '已完成評量' }[task.runStatus];
      const draftLabel = task.draft ? (task.draft.status === 'published'
        ? `${task.draft.id} v${task.draft.version} · 已發布` : `${task.draft.id} · 待覆核`)
        : `建議教材 ${task.caseId} v${task.caseVersion}`;
      return h('article', { class: 'task-row' },
        h('p', { class: 'task-reference' }, `再練習任務 ${task.id}`),
        h('ol', { class: 'learning-lineage', 'aria-label': '學習閉環紀錄' },
          stage('案例演練與評量', `${task.sourceCaseId}${version}`, task.sourceSessionId && `#/s/${task.sourceSessionId}`),
          stage('主管能力缺口', task.objective),
          stage('教材與人工覆核', draftLabel, task.draft && `#/learning/${task.id}`),
          stage('再次演練與評量', runLabel, task.retrainSessionId && `#/s/${task.retrainSessionId}`)),
        h('div', { class: 'work-actions' },
          !task.retrainSessionId && !task.draft && link(`#/learning/${task.id}`, '生成延伸教材'),
          task.draft?.status === 'pending' ? detail('先覆核發布這份教材，再從這個任務開始演練。') : button(task.retrainSessionId ? '開啟演練' : '開始再練習', (event) => action(event.currentTarget, feedback, async () => {
            if (task.retrainSessionId) go(`#/s/${task.retrainSessionId}`);
            else await startCase(task.caseId, 'calm', task.id);
          }))), feedback);
    });
    const groups = data.groups.map((group) => {
      const feedback = status();
      const rubricLabel = group.rubricVersion === '1.0' ? ' · 舊規準 v1.0' : '';
      return panel(`${{ rules: '規則評量', llm: 'AI 評量', bedrock: 'Bedrock 評量' }[group.reportMode] || group.reportMode} · ${modes[group.simulationMode]}${rubricLabel}`,
        h('div', { class: 'metric-strip' },
          [['已完成評量', group.count], ['納入均分', group.scored], ['待人工覆核', group.pending]].map(([label, value]) =>
            h('div', null, h('strong', null, value), h('span', null, label)))),
        detail(`${date(group.start)} ～ ${date(group.end)}｜案例版本 ${group.cases.join('、')}`),
        group.scored ? h('details', { class: 'fold' }, h('summary', null, '各能力均分明細'), h('table', { class: 'metrics' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '能力'), h('th', { scope: 'col' }, '均分'), h('th', { scope: 'col' }, '達成比例'))),
          h('tbody', null, group.averages.map((d) => h('tr', null, h('th', { scope: 'row' }, d.label), h('td', null, `${d.mean} / ${d.weight}`),
            h('td', null, h('meter', { min: 0, max: d.weight, value: d.mean, 'aria-label': d.label }))))))) :
          detail('目前沒有可納入均分的評量。請先完成有效對話或覆核待確認報告。'),
        group.pendingReports?.length > 0 && h('ul', { class: 'learning-list' }, group.pendingReports.map((report) =>
          h('li', null, h('a', { href: `#/s/${report.id}` }, `覆核 ${report.caseId} v${report.caseVersion} 的評量`)))),
        group.weakest && h('div', { class: 'inline-callout' }, h('strong', null, `優先練習 · ${group.weakest.label}`),
          detail(`建議不同案例「${group.recommendation?.label}」。這項建議依目前樣本的相對平均得分產生。`),
          button('建立再練習任務', (event) => action(event.currentTarget, feedback, async () => {
            await api('/tasks', { method: 'POST', body: { reportMode: group.reportMode, simulationMode: group.simulationMode, rubricVersion: group.rubricVersion } });
            go('#/organization');
          })), feedback));
    });
    return page('Organization Intelligence', '組織能力', '以本機合成演練報告彙整學習需求。資料只代表這些練習，無法推論個人或分行表現。',
      hist.count ? historyDashboard(hist) : null,
      groups.length ? h('div', { class: 'learning-grid' }, groups) :
        panel('尚無評量', detail('完成一次演練並產出評量後，這裡會顯示本次資料。'), link('#/', '前往演練')),
      panel('再練習任務', taskCards.length ? taskCards : detail('完成評量後，可依能力缺口建立任務。')));
  }

  const SOURCE_KIND = { official: ['官方來源', 'fit'], news: ['新聞媒體', 'kind'], other: ['其他網站：未驗證', 'weak'] };
  // AI 查到的資料：查證摘要、來源（標出官方／新聞／其他）、以及沒有上網查證時的警語
  function researchBlock(research, { open = false } = {}) {
    if (!research) return null;
    return h('details', { class: 'fold research-block', open: open ? true : null }, h('summary', null, research.searched ? 'AI 查到的資料與來源' : 'AI 整理說明（沒有上網查證）'),
      research.note ? h('div', { class: 'inline-callout warn' }, research.note) : null,
      research.findings ? h('p', null, research.findings) : null,
      research.sources && research.sources.length ? h('ul', { class: 'learning-list research-sources' }, research.sources.map((s) => {
        const [label, cls] = SOURCE_KIND[s.kind] || SOURCE_KIND.other;
        return h('li', null, h('span', { class: `chip ${cls}`, style: 'margin-right:6px' }, label), h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url));
      })) : (research.searched ? detail('搜尋沒有留下可引用的來源。') : null),
      detail('AI 的整理可能有誤，請對照來源。官方來源以 165 與政府網站為準。'));
  }

  function draftEditor(draft, returnRoute) {
    const feedback = status();
    const el = (label, name, max, multiline = false) => {
      const value = Array.isArray(draft[name]) ? draft[name].join('\n') : draft[name];
      const input = multiline ? h('textarea', { rows: 2, maxlength: max, name }, value)
        : h('input', { value, name, maxlength: max });
      return h('label', { class: 'work-field' }, label, input);
    };
    const category = h('select', { name: 'category' }, Object.entries({ uncertain: '資訊不足', normal: '正常業務', risk: '有風險訊號' })
      .map(([value, label]) => h('option', { value, selected: draft.category === value }, label)));
    const form = h('form', { class: 'work-form' }, el('教材標題', 'title', 65), el('學員可見情境', 'public_context', 300, true),
      el('客戶開場白', 'opening_message', 220, true),
      el('被問到需求時的回答', 'customer_fact', 240, true),
      el('被問到查證時的回答', 'verification_reply', 240, true),
      h('label', { class: 'work-checkbox' }, h('input', { type: 'checkbox', name: 'corroborated', checked: draft.corroborated }), '正常業務且回答中有可核對的合成佐證'),
      h('label', { class: 'work-field' }, '情境分類', category),
      el('學習目標（每行一項）', 'objectives', 329, true), el('待驗證假設（每行一項）', 'hypotheses', 1204, true),
      el('未知事項（每行一項）', 'unknowns', 1204, true));
    const note = h('textarea', { rows: 2, maxlength: 300, placeholder: '說明核准或退回的理由', 'aria-label': '教材覆核理由' });
    async function update(kind, control) {
      return action(control, feedback, async () => {
        const body = { action: kind, revision: draft.revision, note: note.value };
        const content = Object.fromEntries([...new FormData(form)].filter(([key]) => key !== 'corroborated').map(([key, value]) =>
          [key, ['objectives', 'hypotheses', 'unknowns'].includes(key) ? value.split('\n').map((line) => line.trim()).filter(Boolean) : value.trim()]));
        content.corroborated = form.elements.corroborated.checked;
        if (kind === 'edit') Object.assign(body, content);
        if (kind === 'publish' && Object.entries(content).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(draft[key] ??
          (key === 'corroborated' ? false : '')))) throw new Error('請先儲存修改，再覆核發布。');
        await api(`/drafts/${draft.id}`, { method: 'PATCH', body });
        go(returnRoute);
      });
    }
    return panel(draft.title, detail(`${draftStates[draft.status]} · 版本 ${draft.version} · 修訂 ${draft.revision} · ${{ llm: 'AI 草稿', bedrock: 'Bedrock 草稿' }[draft.mode] || '離線範本'} · ${draft.source_ref}`),
      draft.submittedBy && h('p', { class: 'student-by' }, h('span', { class: 'chip kind' }, '學員投稿'), ` ${draft.submittedBy.name}${draft.submittedBy.group ? `（${draft.submittedBy.group}）` : ''}`),
      draft.sourceUrl && h('a', { href: draft.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, '開啟公開來源'),
      researchBlock(draft.research, { open: draft.status === 'pending' }),
      draft.status === 'published' ? draftFacts(draft) : [h('h3', null, '已知事實（摘要所述）'), list(draft.knownFacts)],
      detail('以下為教材設計與待驗證假設。請確認來源、匿名性及情境一致性。'),
      draft.status === 'published' ? [detail(draft.public_context), h('h3', null, '學習目標'), list(draft.objectives),
        button('演練這份教材', (event) => action(event.currentTarget, feedback, () => startCase(draft.id))), feedback]
        : [form, h('label', { class: 'work-field' }, '覆核理由', note),
          h('div', { class: 'work-actions' },
            button('儲存編修', (event) => update('edit', event.currentTarget), 'btn ghost dark'),
            draft.status === 'pending' && button('退回草稿', (event) => update('return', event.currentTarget), 'btn ghost dark'),
            draft.status === 'pending' && button('覆核並發布', (event) => update('publish', event.currentTarget))), feedback],
      draft.review && detail(`覆核紀錄 · ${draft.review.note} · ${date(draft.review.at)}`));
  }

  async function learning(contextId, aiEnabled, caseId) {
    const taskId = contextId === 'case' ? null : contextId;
    const originId = contextId === 'case' ? caseId : null;
    const returnRoute = taskId ? `#/learning/${taskId}` : originId ? `#/learning/case/${originId}` : '#/learning';
    const data = await api('/research');
    const summary = h('textarea', { maxlength: 1200, rows: 4, placeholder: '例如：一位客戶詢問某則金融通知，卻還無法確認通知來源。' });
    const source = h('input', { type: 'url', maxlength: 600, placeholder: 'https://…' });
    const feedback = status();
    const generate = (offline, control) => action(control, feedback, async () => {
      await api('/drafts', { method: 'POST', body: { summary: summary.value, sourceUrl: source.value.trim(), taskId, originId, offline } });
      go(returnRoute);
    });
    const drafts = [...data.drafts].reverse().filter((draft) => !taskId || draft.taskId === taskId);
    const studentDrafts = drafts.filter((d) => d.submittedBy);
    const ownDrafts = (taskId || originId) ? drafts : drafts.filter((d) => !d.submittedBy);
    const resetFeedback = status();
    const studentQueue = !taskId && !originId && studentDrafts.length ? h('section', { class: 'student-queue', id: 'student-queue' },
        h('h2', null, '學員投稿', h('span', { class: 'count' }, `${studentDrafts.filter((d) => d.status === 'pending').length} 待覆核 / 共 ${studentDrafts.length}`)),
        detail('學員描述新手法，AI 查資料後整理的腳本草稿。請對照來源、確認匿名與內容後再發布，發布前學員看不到也練不到。'),
        h('div', { class: 'learning-grid' }, studentDrafts.map((draft) => draftEditor(draft, returnRoute)))) : null;
    return page('Learning Loop', '教材工作臺', '教材依摘要或能力缺口建立。發布前可編修、退回或由人員覆核。',
      studentQueue,
      !(taskId && drafts.some((draft) => draft.status !== 'returned')) && panel(taskId ? '依能力缺口生成延伸教材' : originId ? `從案例 ${originId} 建立教材` : '從匿名事件建立教材',
        (taskId || originId) && detail('草稿會連結來源案例。摘要未填時，以來源案例作為延伸練習的起點。'),
        h('div', { class: 'work-form' }, h('label', { class: 'work-field' }, '匿名事件摘要', summary),
          h('label', { class: 'work-field' }, '公開來源網址（選填）', source)),
        h('div', { class: 'work-actions' }, button(aiEnabled ? '以 AI 生成草稿' : '產生離線草稿', (event) => generate(false, event.currentTarget)),
          aiEnabled && button('改用離線範本', (event) => generate(true, event.currentTarget), 'btn ghost dark')), feedback),
      ownDrafts.length ? h('div', { class: 'learning-grid' }, ownDrafts.map((draft) => draftEditor(draft, returnRoute))) : (studentDrafts.length && !taskId && !originId ? null : panel('尚無草稿', detail('建立草稿後可在這裡覆核。'))),
      h('details', { class: 'learning-panel' }, h('summary', null, '本機示範資料'),
        detail('清除本機演練、報告、草稿與學習任務。內建案例會保留。'),
        button('清除本機示範資料', (event) => {
          if (!confirm('確定清除本機演練、報告、草稿及任務？')) return;
          action(event.currentTarget, resetFeedback, async () => {
            await api('/reset-demo', { method: 'POST', body: { confirm: 'RESET' } });
            localStorage.removeItem('drill.session');
            for (const k of Object.keys(sessionStorage)) if (k.startsWith('revealed.')) sessionStorage.removeItem(k);
            go('#/learning');
          });
        }, 'btn ghost dark'), resetFeedback));
  }

  async function research() {
    const { cases, drafts } = await api('/research');
    return page('Case Intelligence', '案例研究', '訓練主管可檢視案例來源、版本與學習目標。學員選案畫面會隱藏情境分類。',
      h('div', { class: 'work-actions' }, link('#/learning', '新增匿名案例')),
      h('div', { class: 'research-grid' }, cases.map((record) => {
        const draft = drafts.find((entry) => entry.id === record.id);
        return panel(record.label, detail(`${record.id} v${record.version} · 已發布 · ${record.category}`),
          detail(record.sourceRef), h('h3', null, '學習目標'), list(record.objectives), link(`#/learning/case/${record.id}`, '建立延伸教材'),
          draft && h('details', null, h('summary', null, '查看案例分析'), draftFacts(draft),
            draft.sourceUrl && h('a', { href: draft.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, '查看公開來源')));
      })));
  }

  function coach(session, aiEnabled) {
    const root = panel('五維證據式評量');
    const content = h('div', { class: 'coach-body' });
    root.append(content);
    const path = `/sessions/${session.id}/coach`;
    let loaded = false;
    const modelLabel = { rules: '離線規則評量', llm: 'AI 評量', bedrock: 'Bedrock 評量' };
    const update = (report) => {
      content.replaceChildren();
      const feedback = status();
      if (!report) {
        const make = (offline, control) => action(control, feedback, async () => {
          update((await api(path, { method: 'POST', body: { offline } })).report);
        });
        content.append(detail('結案對話已儲存，可產出五維報告。'),
          h('div', { class: 'work-actions' },
            button(aiEnabled ? '以 AI 產出評量' : '產出規則評量', (event) => make(false, event.currentTarget)),
            aiEnabled && button('改用離線評量', (event) => make(true, event.currentTarget), 'btn ghost dark')), feedback);
        return;
      }
      const shown = report.review || report;
      const result = (d) => h('article', { class: 'coach-dimension' }, h('div', { class: 'row' },
          h('h3', null, d.label), h('strong', null, `第 ${d.level} 級 · ${d.points} / ${d.weight}`)),
        d.evidenceReview && h('p', { class: 'evidence-review' }, `模型原建議 ${d.modelLevel} 級。 ${d.evidenceReview}`),
        detail(d.rationale), d.evidence.length ? d.evidence.map((evidence) => h('blockquote', null,
          h('span', null, evidence.message_id === 'decision' ? '處置理由' : `第 ${evidence.message_id.slice(1)} 輪`), evidence.quote))
          : detail('未取得可核對的逐字證據。'),
        h('p', null, '改進建議 · ', d.improvement));
      content.append(h('div', { class: 'coach-head' }, h('strong', null, `${shown.score} / 100`),
        detail(`${modelLabel[report.mode]} · 規準 v${report.rubricVersion} · 案例 v${report.caseVersion} · ${report.review ? '已人工覆核' : report.reviewRequired ? '待人工覆核' : '可人工覆核'}`)),
        h('details', { class: 'fold' }, h('summary', null, '展開五維逐字證據與改進建議'), h('div', { 'aria-label': '目前評量分級' }, shown.dimensions.map(result))));
      if (report.review) content.append(detail(`覆核理由 · ${report.review.note}`),
        h('details', { class: 'coach-review' }, h('summary', null, `查看原始評量 · ${report.score} 分`),
          h('div', { 'aria-label': '原始評量分級' }, report.dimensions.map(result))));
      else {
        const levels = new Map(report.dimensions.map((d) => [d.key,
          h('input', { type: 'number', min: 0, max: d.evidence.length ? 4 : 0, value: d.level, required: true })]));
        const note = h('textarea', { maxlength: 500, rows: 2, 'aria-label': '評量覆核理由', placeholder: '請描述本次覆核的理由' });
        const form = h('form', { class: 'work-form' },
          h('div', { class: 'review-inputs' }, report.dimensions.map((d) => h('label', { class: 'work-field' }, d.label, levels.get(d.key)))),
          h('label', { class: 'work-field' }, '評量覆核理由', note), h('button', { class: 'btn', type: 'submit' }, '儲存人工覆核'), feedback);
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          action(form.querySelector('button'), feedback, async () => update((await api(`${path}/review`, {
            method: 'POST', body: { note: note.value, levels: Object.fromEntries([...levels].map(([key, control]) => [key, control.valueAsNumber])) },
          })).report));
        });
        content.append(h('details', { class: 'coach-review' }, h('summary', null, '人工覆核與調整分級'), form));
      }
      content.append(h('div', { class: 'work-actions' }, link('#/organization', '查看能力缺口與再練習')));
    };
    return { root, load: async () => {
      if (loaded) return;
      loaded = true;
      content.replaceChildren(detail('載入評量中…'));
      try { update((await api(path)).report); } catch (error) {
        loaded = false;
        content.replaceChildren(detail(error.message), button('重試', () => apiRetry()));
      }
    } };
    async function apiRetry() {
      try { update((await api(path)).report); } catch (error) { content.prepend(detail(error.message)); }
    }
  }

  // ───────── 學員版教材工作臺：描述新手法 → AI 查資料 → 腳本草稿 → 主管審核 ─────────
  const STUDENT_STATUS = { pending: ['待主管審核', 'kind'], returned: ['已退回，可修改後再投', 'weak'], published: ['已發布，可以演練', 'fit'] };
  async function studentWorkshop(_ctx, aiEnabled) {
    const learner = getLearner && getLearner();
    if (!learner) return page('Student Workshop', '教材工作臺', '請先登入學員身分。', panel('需要登入', detail('右上角可以登入。')));
    const desc = h('textarea', { id: 'sw-desc', rows: 5, maxlength: 800, placeholder: '例如：對方說是知名老師，加我進 LINE 群組帶單，先讓我小額提領成功，再要我加碼，最後說提領要先付保證金。' });
    const feedback = status();
    const progress = h('p', { class: 'muted small', role: 'status' });
    const resultBox = h('div', { id: 'sw-result' });
    const listBox = h('div', { id: 'sw-list' });
    const submit = (offline, control) => action(control, feedback, async () => {
      resultBox.replaceChildren();
      progress.textContent = aiEnabled && !offline ? 'AI 正在上網查資料並整理腳本，通常需要 20～60 秒，請不要關閉這個頁面。' : '正在整理…';
      try {
        const d = await api('/student-drafts', { method: 'POST', body: { learnerId: learner.id, description: desc.value, offline } });
        desc.value = '';
        resultBox.replaceChildren(h('section', { class: 'card learning-panel sw-done' },
          h('h2', null, '已送出給主管審核'), h('p', null, h('strong', null, d.title)),
          researchBlock(d.research, { open: true }),
          h('h3', null, '腳本草稿重點'), detail(d.public_context), detail(`客戶開場白：「${d.opening_message}」`), list(d.objectives || []),
          detail('主管審核通過並發布後，你和其他學員就能演練這份教材。審核結果會顯示在下方「我的投稿」。')));
        await loadList();
      } finally { progress.textContent = ''; }
    });
    async function loadList() {
      const { drafts } = await api(`/student-drafts?learnerId=${learner.id}`);
      listBox.replaceChildren(drafts.length ? h('div', { class: 'learning-grid' }, drafts.map((d) => {
        const [label, cls] = STUDENT_STATUS[d.status] || ['', 'kind'];
        const fb = status();
        return panel(d.title, h('p', { class: 'muted small' }, h('span', { class: `chip ${cls}` }, label), ` ${date(d.createdAt)}`),
          detail(`你的描述：${d.summary}`),
          d.review ? h('div', { class: 'inline-callout' }, h('strong', null, '主管回覆'), detail(d.review.note)) : null,
          researchBlock(d.research),
          d.status === 'published' ? [button('演練這份教材', (event) => action(event.currentTarget, fb, () => startCase(d.id))), fb] : null);
      })) : detail('還沒有投稿。'));
    }
    await loadList();
    return page('Student Workshop', '教材工作臺', '遇到新的詐騙手法？描述給我們，AI 會上網查資料、整理成演練腳本，交給主管審核。審核通過後，大家都能練。',
      !aiEnabled ? h('div', { class: 'inline-callout warn' }, '目前沒有接通 AI：只會產生離線範本，不會上網查資料，主管需要自己補充內容。') : null,
      panel('描述你遇到的新興手法',
        h('div', { class: 'work-form' }, h('label', { class: 'work-field' }, '發生了什麼事？（請去掉姓名、電話、帳號、身分證字號）', desc)),
        detail('寫得越具體越好：對方怎麼接觸、說了什麼、要求做什麼、有沒有催促或要求保密。AI 會用它查官方（165、警政署）與新聞的說明，但整理結果可能有誤，由主管審核把關。'),
        h('div', { class: 'work-actions' }, button(aiEnabled ? '請 AI 查資料並整理成腳本' : '整理成腳本草稿', (event) => submit(false, event.currentTarget))),
        progress, feedback),
      resultBox,
      h('h2', { style: 'margin-top:28px' }, '我的投稿'), listBox);
  }

  return { research, learning, organization, coach, studentWorkshop };
};
