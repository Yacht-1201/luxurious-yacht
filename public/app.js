'use strict';
(() => {
  const $app = document.getElementById('app');
  const $badge = document.getElementById('mode-badge');
  const $toast = document.getElementById('toast');
  const LS_KEY = 'drill.session';
  const reduceMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let status = null;

  // ───────── 小工具 ─────────
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return e;
  }
  async function api(path, opts = {}) {
    const res = await fetch(`/api${path}`, {
      signal: AbortSignal.timeout(90000),
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error((data && data.error) || `請求失敗（${res.status}）`);
    return data;
  }
  let toastTimer;
  function toast(msg) {
    $toast.textContent = msg;
    $toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $toast.hidden = true; }, 4200);
  }
  const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); };
  // 原生 append(null) 會輸出文字 "null"，所以一律先過濾空值
  const put = (...nodes) => $app.append(...nodes.flat(Infinity).filter(Boolean));
  const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

  // 每一輪實際用了什麼（來自伺服器紀錄，不是推測）
  const ENGINE_TAG = {
    bedrock: 'Bedrock 辨識・預寫台詞',
    'bedrock-llm': 'Bedrock 辨識・AI 生成台詞',
    mock: '規則模擬',
    'mock-fallback': '模型連線失敗，本輪改用規則模擬',
    guarded: '超出演練範圍',
  };

  function stateChip(state, label) { return h('span', { class: `chip ${state}` }, label); }
  function keyChip() { return h('span', { class: 'chip key' }, '★ 關鍵資訊'); }

  function openDoc(att) {
    const d = document.getElementById('doc-dialog');
    document.getElementById('doc-title').textContent = att.title;
    document.getElementById('doc-frame').src = att.url;
    d.showModal();
  }
  document.getElementById('doc-close').addEventListener('click', () => document.getElementById('doc-dialog').close());
  document.getElementById('doc-dialog').addEventListener('close', () => { document.getElementById('doc-frame').src = 'about:blank'; });

  function attachButtons(atts) {
    if (!atts || !atts.length) return null;
    return h('div', { class: 'attach-row' }, atts.map((a) =>
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => openDoc(a) }, `📄 查看${a.title}`)));
  }

  // ───────── 模式標示 ─────────
  async function loadStatus() {
    try {
      status = await api('/status');
      $badge.textContent = status.label;
      const usingModel = status.mode !== 'mock' && !status.degraded;
      $badge.className = `mode-badge ${usingModel ? 'llm' : 'mock'}`;
      if (status.mode === 'bedrock') {
        $badge.title = status.degraded
          ? 'Bedrock 剛才呼叫失敗，目前每一輪都是規則模擬。恢復後會自動切回。'
          : `${status.detail}（區域 ${status.region}）`;
      } else if (status.mode === 'llm') {
        $badge.title = '客戶回覆與語意辨識由模型產生';
      } else {
        $badge.title = status.note || '沒有設定模型：問題以關鍵字規則辨識、客戶回覆是預先寫好的台詞，並非 AI';
      }
    } catch {
      $badge.textContent = '無法連線到伺服器';
      $badge.className = 'mode-badge mock';
    }
  }

  // ───────── 櫃台場景（純裝飾的 SVG；表情只依櫃員的問法，不依案情）─────────
  const FACES = {
    calm: `<g class="blink"><circle cx="-9" cy="-3" r="2.8" fill="#1b2a35"/><circle cx="9" cy="-3" r="2.8" fill="#1b2a35"/></g>
      <path d="M-14 -11 Q-9 -14 -4 -11 M4 -11 Q9 -14 14 -11" stroke="#2b2a33" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M-7 11 Q0 17 7 11" stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
    confused: `<g class="blink"><circle cx="-9" cy="-3" r="2.8" fill="#1b2a35"/><circle cx="9" cy="-3" r="2.8" fill="#1b2a35"/></g>
      <path d="M-14 -15 Q-9 -19 -4 -14 M4 -9 L14 -11" stroke="#2b2a33" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M-7 13 Q-3 10 1 13 Q5 16 8 12" stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <text class="floaty" x="30" y="-34" font-size="28" font-weight="800" fill="#e0a21a" font-family="sans-serif">?</text>`,
    impatient: `<g class="blink"><circle cx="-9" cy="-2" r="2.8" fill="#1b2a35"/><circle cx="9" cy="-2" r="2.8" fill="#1b2a35"/></g>
      <path d="M-15 -14 L-4 -9 M15 -14 L4 -9" stroke="#2b2a33" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <path d="M-8 16 Q0 10 8 16" stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <path d="M30 -16 q-6 9 0 13 q6 -4 0 -13z" fill="#6ec6ff"/>`,
    thinking: `<g class="blink"><circle cx="-9" cy="-6" r="2.8" fill="#1b2a35"/><circle cx="9" cy="-6" r="2.8" fill="#1b2a35"/></g>
      <path d="M-14 -13 Q-9 -16 -4 -13 M4 -13 Q9 -16 14 -13" stroke="#2b2a33" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M-6 13 H6" stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <g><circle class="dot" cx="34" cy="-30" r="3" fill="#5d6f7b"/><circle class="dot" cx="43" cy="-38" r="4" fill="#5d6f7b"/><circle class="dot" cx="55" cy="-48" r="6" fill="#5d6f7b"/></g>`,
  };
  const QUEUE_COLORS = ['#8fa6b6', '#b3a08f', '#86a99b', '#ab98b8', '#a2b296', '#bf9f92'];

  function sceneSvg({ mood = 'calm', queue = 1, ticket = 21 }) {
    const face = FACES[mood] || FACES.calm;
    const people = [];
    for (let i = 0; i < queue; i++) {
      const x = 76 + i * 30;
      const c = QUEUE_COLORS[i % QUEUE_COLORS.length];
      people.push(`<g class="qp" style="animation-delay:${(i * 0.37).toFixed(2)}s" transform="translate(${x} 130)"><circle cy="-38" r="9" fill="${c}"/><path d="M-12 2 Q-12 -26 0 -26 Q12 -26 12 2 Z" fill="${c}"/></g>`);
    }
    const no = String(Math.max(0, Number(ticket) || 0)).padStart(3, '0');
    return `<svg viewBox="0 0 640 200" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMax slice">
  <defs>
    <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3edf3"/><stop offset="1" stop-color="#c5d6e1"/></linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".38"/><stop offset="1" stop-color="#ffffff" stop-opacity=".05"/></linearGradient>
  </defs>
  <rect width="640" height="200" fill="url(#wall)"/>
  <rect y="128" width="640" height="72" fill="#b4c5d1"/>
  <rect y="126" width="640" height="3" fill="#a3b5c2"/>
  <rect x="36" y="22" width="104" height="28" rx="6" fill="#ffffff" opacity=".85"/>
  <text x="88" y="41" text-anchor="middle" font-size="13" font-weight="700" fill="#17415c" font-family="sans-serif">臨櫃服務</text>
  <rect x="246" y="12" width="100" height="40" rx="7" fill="#0e2a3d"/>
  <text x="296" y="26" text-anchor="middle" font-size="10" fill="#a9c0cf" font-family="sans-serif">叫號</text>
  <text x="296" y="46" text-anchor="middle" font-size="20" font-weight="800" fill="#f5a524" font-family="monospace">${no}</text>
  <circle cx="590" cy="40" r="20" fill="#fff" stroke="#0e2a3d" stroke-width="3"/>
  <path d="M590 40 V28 M590 40 L598 44" stroke="#0e2a3d" stroke-width="2.4" stroke-linecap="round"/>
  <rect x="52" y="92" width="4" height="38" rx="2" fill="#6b7f8d"/><rect x="${76 + Math.max(queue, 3) * 30 + 6}" y="92" width="4" height="38" rx="2" fill="#6b7f8d"/>
  <path d="M54 96 Q${(54 + 76 + Math.max(queue, 3) * 30 + 8) / 2} 110 ${78 + Math.max(queue, 3) * 30 + 6} 96" stroke="#c0503f" stroke-width="3" fill="none"/>
  ${people.join('')}
  <g transform="translate(450 108)"><g class="breathe">
    <path d="M-52 96 Q-52 34 -22 28 L22 28 Q52 34 52 96 Z" fill="#2f7aa1"/>
    <rect x="-8" y="18" width="16" height="14" fill="#e3b08a"/>
    <path d="M-11 28 L0 42 L11 28" fill="#fff"/>
    <circle cx="-26" cy="2" r="4.5" fill="#f0c4a0"/><circle cx="26" cy="2" r="4.5" fill="#f0c4a0"/>
    <circle r="26" fill="#f0c4a0"/>
    <path d="M-27 -3 Q-30 -34 0 -34 Q30 -34 27 -3 Q22 -19 0 -19 Q-22 -19 -27 -3Z" fill="#2b2a33"/>
    ${face}
  </g></g>
  <rect x="330" y="30" width="236" height="112" fill="url(#glass)"/>
  <path d="M350 142 L398 30 M392 142 L432 30" stroke="#fff" stroke-opacity=".28" stroke-width="10"/>
  <rect y="140" width="640" height="60" fill="#0e2a3d"/>
  <rect y="140" width="640" height="6" fill="#235a7d"/>
  <rect x="500" y="130" width="52" height="10" rx="2" fill="#f4f7f9"/><rect x="506" y="124" width="46" height="8" rx="2" fill="#dfe8ee"/>
  <rect x="300" y="156" width="100" height="26" rx="5" fill="#f5a524"/>
  <text x="350" y="174" text-anchor="middle" font-size="13" font-weight="700" fill="#3b2600" font-family="sans-serif">櫃員（你）</text>
</svg>`;
  }
  function sceneEl(opts) {
    const d = h('div', { class: `scene${opts.mood === 'impatient' ? ' hurry' : ''}`, 'aria-hidden': 'true' });
    d.innerHTML = sceneSvg(opts); // 只含固定模板與數字，沒有任何使用者輸入
    return d;
  }

  function burst(host) {
    if (reduceMotion || !host) return;
    const colors = ['#f5a524', '#12877f', '#26609f', '#b03a2e', '#ffffff'];
    const box = h('div', { class: 'confetti', 'aria-hidden': 'true' });
    for (let i = 0; i < 34; i++) {
      box.append(h('i', { style: `left:${Math.round(Math.random() * 100)}%;background:${colors[i % colors.length]};animation-delay:${(Math.random() * 0.6).toFixed(2)}s` }));
    }
    host.append(box);
    setTimeout(() => box.remove(), 3400);
  }
  function countUp(el, to) {
    if (reduceMotion || !to) { el.textContent = String(to); return; }
    const t0 = performance.now();
    const dur = 1100;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      el.textContent = String(Math.round(to * (1 - (1 - p) ** 3)));
      if (p < 1) requestAnimationFrame(tick); else el.textContent = String(to);
    };
    requestAnimationFrame(tick);
  }
  function starsEl(n, { delay = true } = {}) {
    return h('div', { class: 'stars', role: 'img', 'aria-label': `${n} 顆星（滿分 3 顆）` },
      [0, 1, 2].map((i) => h('span', { class: `star${i < n ? ' on' : ''}`, style: delay ? `animation-delay:${(0.25 + i * 0.25).toFixed(2)}s` : null }, '★')));
  }

  // ───────── 選案 ─────────
  async function renderSelect(seq) {
    const cases = await api('/cases');
    const last = localStorage.getItem(LS_KEY);
    let resume = null;
    if (last) {
      try {
        const s = await api(`/sessions/${last}`);
        resume = h('div', { class: 'resume' },
          h('span', null, `你有一個${s.status === 'finished' ? '已結案' : '進行中'}的演練（${s.caseLabel}${s.branchOf ? '・重練分支' : ''}）。`),
          h('span', null,
            h('button', { class: 'btn small', type: 'button', onclick: () => go(`#/s/${s.id}`) }, s.status === 'finished' ? '查看結果' : '繼續演練'), ' ',
            h('button', { class: 'btn small ghost dark', type: 'button', onclick: restart }, '清除並重新開始')));
      } catch { localStorage.removeItem(LS_KEY); }
    }
    if (seq !== routeSeq) return;
    clear($app);
    const persona = h('select', { id: 'persona-select' },
      [['calm', '沉穩'], ['hurried', '趕時間'], ['nervous', '緊張']].map(([value, label]) => h('option', { value }, label)));
    put(h('div', { class: 'page' },
      resume,
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'eyebrow' }, 'Simulation Lab'),
        h('h1', null, '讓每一次防詐事件，成為整家銀行的下一堂課。'),
        h('p', null, 'ShieldLab 是受控式 AI 防詐組織學習平台。從案例演練的逐字證據找出能力缺口，再由主管覆核新教材並安排再練。')),
      h('div', { class: 'exercise-head' }, h('h2', null, '選擇訓練案例'),
        h('label', { for: 'persona-select' }, '客戶風格', persona)),
      h('div', { class: 'case-grid' }, cases.map((c) =>
        h('button', { class: 'case-card', type: 'button', onclick: () => startCase(c.id, persona.value, null, true) },
          h('div', { class: 'tag' }, `合成情境 · v${c.version}`),
          h('strong', null, c.label),
          h('span', { class: 'go' }, '開始演練 →')))),
      h('section', { class: 'section', style: 'margin-top:8px' },
        h('h2', null, '怎麼玩'),
        h('div', { class: 'steps' },
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '💬'), h('b', null, '自然地發問'), h('p', null, '像平常臨櫃一樣用口語問：匯款的對象、原因、背景，還有手邊有什麼資料可以核對。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '📊'), h('b', null, '看證據儀表'), h('p', null, '右側會記錄你取得的資訊，標示是「客戶自述」、「有佐證可核對」，還是「客戶表示無佐證」。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '⏱️'), h('b', null, '留意櫃台壓力'), h('p', null, '後方排隊會越來越長，客戶的耐心會下降；問得模糊或重複，耐心掉得更快。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '⚖️'), h('b', null, '做出判斷'), h('p', null, '覺得足夠就提交處置並寫一句理由。結案後揭曉案情，給你星等與徽章。'))),
        h('div', { class: 'actions3' },
          h('div', null, h('b', null, '繼續核對'), '資訊足夠，進行後續核對與匯款作業。'),
          h('div', null, h('b', null, '暫停並補查'), '先不處理這筆匯款，補問或補查資訊。'),
          h('div', null, h('b', null, '請主管協助'), '交由主管判斷，或請主管介入處理。'))),
      h('p', { class: 'muted small', style: 'margin-top:18px' }, '本系統所有人物、單據與情境均為虛構，僅供防詐教育訓練。')));
  }

  let starting = false;
  async function startCase(caseId, persona = 'calm', taskId = null, reportByToast = false) {
    if (starting) return;
    starting = true;
    try {
      const s = await api('/sessions', { method: 'POST', body: { caseId, persona, taskId } });
      localStorage.setItem(LS_KEY, s.id);
      go(`#/s/${s.id}`);
    } catch (e) {
      if (reportByToast) toast(e.message);
      else throw e;
    } finally { starting = false; }
  }
  const views = window.shieldLabViews({ h, api, go, startCase });

  async function restart() {
    const id = localStorage.getItem(LS_KEY);
    const hasSession = Boolean(id);
    if (hasSession && !confirm('重新開始會清除目前的對話、已取得的資訊、處置，以及所有重練分支。確定嗎？')) return;
    if (id) {
      try { await api(`/sessions/${id}`, { method: 'DELETE' }); }
      catch (error) { if (!error.message.includes('找不到')) { toast(error.message); return; } }
    }
    localStorage.removeItem(LS_KEY);
    sessionStorage.clear();
    if (location.hash === '#/' || location.hash === '') route(); else location.hash = '#/';
  }
  document.getElementById('restart-btn').addEventListener('click', restart);

  // ───────── 對話 ─────────
  function msgEl(role, { id, who, bubble, extra, inherited } = {}) {
    return h('div', { class: `msg ${role}${inherited ? ' inherited' : ''}`, id },
      h('div', { class: 'avatar', 'aria-hidden': 'true' }, role === 'teller' ? '櫃' : '客'),
      who, bubble, extra);
  }

  function turnEl(t, { withFork = false, onFork, isNew = false } = {}) {
    const frag = document.createDocumentFragment();
    frag.append(
      msgEl('teller', {
        id: `turn-${t.id}`, inherited: t.inherited,
        who: h('div', { class: 'who' }, `第 ${t.n} 輪・你（櫃員）`, t.inherited ? h('span', { class: 'chip engine' }, '分支起點前的對話') : null),
        bubble: h('div', { class: 'bubble' }, t.teller),
      }),
      msgEl('customer', {
        id: `reply-${t.id}`, inherited: t.inherited,
        who: h('div', { class: 'who' }, '客戶', ENGINE_TAG[t.engine] ? h('span', { class: 'chip engine' }, ENGINE_TAG[t.engine]) : null),
        bubble: h('div', { class: 'bubble' }, t.reply),
        extra: [
          t.gained.length ? h('div', { class: `gain${isNew ? ' new' : ''}` }, h('span', { class: 'muted' }, '本輪新取得：'),
            t.gained.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}` }, `${g.key ? '★ ' : ''}${g.title}`))) : null,
          withFork ? h('div', { class: 'turn-actions' },
            h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => onFork(t) }, '↩ 從這一輪重問')) : null,
        ],
      }));
    return frag;
  }

  function openingEl(s) {
    return msgEl('customer', { who: h('div', { class: 'who' }, '客戶'), bubble: h('div', { class: 'bubble' }, s.opening) });
  }

  const inheritedCount = (s) => s.turns.filter((t) => t.inherited).length;

  // 已取得資訊的證據儀表：只統計「已經取得」的項目，不會透露還有幾項沒問到
  function meterEl(obtained) {
    const c = { corroborated: 0, self_report: 0, no_evidence: 0 };
    obtained.forEach((o) => { c[o.state] += 1; });
    const label = `有佐證 ${c.corroborated}、客戶自述 ${c.self_report}、客戶表示無佐證 ${c.no_evidence}`;
    return h('div', null,
      h('div', { class: 'meter', role: 'img', 'aria-label': obtained.length ? label : '還沒有資料' },
        ['corroborated', 'self_report', 'no_evidence'].filter((k) => c[k] > 0).map((k) => h('div', { class: `seg ${k}`, style: `flex:${c[k]} 1 0` }))),
      h('div', { class: 'legend' },
        h('span', { class: 'corroborated' }, h('i'), `有佐證 ${c.corroborated}`),
        h('span', { class: 'self_report' }, h('i'), `客戶自述 ${c.self_report}`),
        h('span', { class: 'no_evidence' }, h('i'), `無佐證 ${c.no_evidence}`)));
  }

  function stripEl(s) {
    const p = s.pressure || { patience: 100, queue: 1 };
    const level = p.patience < 35 ? 'bad' : p.patience < 60 ? 'warn' : '';
    return h('div', { class: 'strip', title: '排隊與耐心是情境壓力，依你的問法與輪數變化，不代表案情。' },
      h('div', { class: 'cell' }, h('span', { class: 'lab' }, '後方排隊'),
        h('span', { class: 'qdots', 'aria-hidden': 'true' }, Array.from({ length: p.queue }, () => h('i'))), h('b', null, `${p.queue} 位`)),
      h('div', { class: 'cell' }, h('span', { class: 'lab' }, '客戶耐心'),
        h('div', { class: `pbar ${level}`, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p.patience), 'aria-label': '客戶耐心' },
          h('i', { style: `width:${p.patience}%` })), h('b', null, `${p.patience}%`)),
      h('div', { class: 'cell' }, h('span', { class: 'lab' }, '對話'), h('b', null, `${s.turns.length} / ${s.maxTurns} 輪`)));
  }

  // 上一次畫的對話：同一場、輪數只多一輪 → 視為增量重畫，只讓新東西動
  let lastChat = { id: null, turns: 0, clues: new Set() };
  function renderChat(s) {
    clear($app);
    const incremental = lastChat.id === s.id && s.turns.length >= lastChat.turns && s.turns.length - lastChat.turns <= 1;
    const prevClues = incremental ? lastChat.clues : new Set();
    lastChat = { id: s.id, turns: s.turns.length, clues: new Set(s.obtained.map((c) => c.title)) };
    const p = s.pressure || { mood: 'calm', moodLabel: '平靜', queue: 1, ticket: 21 };
    const scene = sceneEl({ mood: p.mood, queue: p.queue, ticket: p.ticket });
    const moodTag = h('span', { class: `mood-tag ${p.mood}` }, `客戶看起來：${p.moodLabel}`);

    const log = h('div', { class: 'chat-log', id: 'chat-log', role: 'log', 'aria-label': '對話紀錄' });
    log.append(openingEl(s));
    s.turns.forEach((t, i) => log.append(turnEl(t, { isNew: incremental && i === s.turns.length - 1 })));

    const input = h('textarea', {
      id: 'q-input', maxlength: '200', rows: '2', 'aria-label': '你要問客戶的話',
      placeholder: '請輸入你要問客戶的話…（Enter 送出，Shift+Enter 換行）',
    });
    const sendBtn = h('button', { class: 'btn accent', type: 'submit' }, '送出提問');
    const counter = h('span', { class: 'muted small' }, `已問 ${s.turns.length - inheritedCount(s)} 輪（可問到 ${s.maxTurns} 輪）`);
    const form = h('form', { class: 'composer' },
      input,
      h('div', { class: 'composer-row' },
        h('details', { class: 'hint-box' },
          h('summary', null, '不知道怎麼問？'),
          h('p', null, '像平常臨櫃一樣自然地問就可以。一次問一件事，客戶會回答得比較清楚；如果問得太模糊，客戶會請你說具體一點；重複問同一件事，客戶會不耐煩。')),
        h('span', null, counter, ' ', sendBtn)));
    const prefill = sessionStorage.getItem(`prefill.${s.id}`);
    if (prefill) { input.value = prefill; sessionStorage.removeItem(`prefill.${s.id}`); }

    let lastRequest = null;
    async function submitQuestion() {
      if (sendBtn.disabled) return;
      const activeRoute = routeSeq;
      const text = input.value.trim();
      if (!text) { toast('請先輸入問題。'); input.focus(); return; }
      if (lastRequest?.text !== text) lastRequest = { text, clientMessageId: globalThis.crypto.randomUUID() };
      sendBtn.disabled = true; input.disabled = true;
      log.append(msgEl('teller', { id: 'pending-q', who: h('div', { class: 'who' }, '你（櫃員）'), bubble: h('div', { class: 'bubble' }, text) }));
      const waitLabel = h('span', { class: 'tl' }, '客戶思考中…');
      log.append(msgEl('customer', {
        id: 'pending-a', who: h('div', { class: 'who' }, '客戶'),
        bubble: h('div', { class: 'bubble typing' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), waitLabel),
      }));
      scene.innerHTML = sceneSvg({ mood: 'thinking', queue: p.queue, ticket: p.ticket });
      moodTag.className = 'mood-tag';
      moodTag.textContent = '客戶看起來：思考中';
      log.scrollTop = log.scrollHeight;
      try {
        const waitNote = setTimeout(() => { waitLabel.textContent = '客戶思考中…（目前使用人數較多，正在排隊）'; }, 3000);
        let fresh;
        try {
          ({ session: fresh } = await api(`/sessions/${s.id}/ask`, { method: 'POST', body: lastRequest }));
        } finally { clearTimeout(waitNote); }
        if (activeRoute !== routeSeq) return;
        input.value = '';
        await loadStatus(); // 徽章反映「剛剛實際發生的事」（例如 Bedrock 失敗後改用規則模擬）
        if (activeRoute !== routeSeq) return;
        renderChat(fresh);
        const l = document.getElementById('chat-log');
        l.scrollTop = l.scrollHeight;
        document.getElementById('q-input').focus();
      } catch (e) {
        if (activeRoute !== routeSeq) return;
        toast(e.message);
        document.getElementById('pending-q')?.remove();
        document.getElementById('pending-a')?.remove();
        scene.innerHTML = sceneSvg({ mood: p.mood, queue: p.queue, ticket: p.ticket });
        moodTag.className = `mood-tag ${p.mood}`;
        moodTag.textContent = `客戶看起來：${p.moodLabel}`;
        sendBtn.disabled = false; input.disabled = false; input.focus();
      }
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); submitQuestion(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); form.requestSubmit(); }
    });

    const chatCard = h('section', { class: 'card chat-card', 'aria-label': '與客戶對話' },
      h('div', { class: 'scene-wrap' }, scene, moodTag),
      stripEl(s),
      h('div', { class: 'chat-head' },
        h('strong', null, `${s.caseLabel}${s.branchOf ? '・重練分支' : ''}`),
        h('span', { class: 'muted small' }, `v${s.caseVersion} · 客戶風格 ${s.persona}`)),
      s.introduction && h('p', { class: 'chat-context' }, s.introduction),
      log, form);

    // 側欄：證據儀表 + 已取得資訊 + 提交判斷
    const clueList = s.obtained.length
      ? h('ul', { class: 'clue-list' }, s.obtained.map((c) =>
        h('li', { class: incremental && !prevClues.has(c.title) ? 'new' : null },
          h('div', null, c.title),
          h('div', { class: 'chips' }, c.key ? keyChip() : null, stateChip(c.state, c.stateLabel)),
          attachButtons(c.attachments))))
      : h('p', { class: 'empty' }, '還沒有取得任何資訊。向客戶發問後，取得的資訊會出現在這裡。');

    const choices = [
      ['continue', '繼續核對', '目前資訊足夠，繼續進行後續核對與匯款作業。'],
      ['pause', '暫停並補查', '先不處理這筆匯款，補問或補查資訊。'],
      ['supervisor', '請主管協助', '交由主管判斷，或請主管介入處理。'],
    ];
    const rationale = h('textarea', { id: 'rationale', maxlength: '200', rows: '3', placeholder: '用一句話寫下你的理由…', 'aria-label': '處置理由' });
    const err = h('div', { class: 'form-err', role: 'alert' });
    const decisionForm = h('form', null,
      h('div', { class: 'choices', role: 'radiogroup', 'aria-label': '處置選項' }, choices.map(([v, label, desc]) =>
        h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'choice', value: v }), h('div', null, h('b', null, label), h('span', null, desc))))),
      rationale, err,
      h('button', { class: 'btn accent', type: 'submit', style: 'width:100%' }, '提交判斷並結案'));
    decisionForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = decisionForm.querySelector('button[type=submit]');
      if (submit.disabled || (sendBtn.disabled && s.canAsk)) return;
      const activeRoute = routeSeq;
      const choice = decisionForm.querySelector('input[name=choice]:checked')?.value;
      if (!choice) { err.textContent = '請選擇一個處置。'; return; }
      if (rationale.value.trim().length < 4) { err.textContent = '請用一句話寫下你的理由（至少 4 個字）。'; rationale.focus(); return; }
      if (!confirm('提交後就不能再向客戶發問，確定要結案嗎？')) return;
      err.textContent = '';
      submit.disabled = true;
      try {
        await api(`/sessions/${s.id}/decision`, { method: 'POST', body: { choice, rationale: rationale.value } });
        if (activeRoute !== routeSeq) return;
        if (s.branchOf) go(`#/compare/${s.branchOf}/${s.id}`); else go(`#/s/${s.id}`);
      } catch (ex) { err.textContent = ex.message; } finally { submit.disabled = false; }
    });

    const side = h('aside', { class: 'side' },
      h('section', { class: 'card', 'aria-label': '證據儀表' }, h('h2', null, '證據儀表'), meterEl(s.obtained)),
      h('section', { class: 'card', 'aria-label': '已取得資訊' }, h('h2', null, '已取得的資訊'), clueList),
      h('section', { class: 'card', 'aria-label': '提交判斷' }, h('h2', null, '提交判斷'),
        h('p', { class: 'muted small', style: 'margin:0' }, '覺得資訊足夠了，就選擇下一步並寫一句理由。'), decisionForm));

    const banners = [];
    if (status && status.mode === 'mock') {
      banners.push(h('div', { class: 'banner mock' }, h('strong', null, '目前是規則模擬模式，不是 AI。'),
        ' 系統以關鍵字規則辨識你的問法，客戶回覆是預先寫好的台詞，用來先走完流程。',
        status.note ? ` ${status.note}` : ' 設定 BEDROCK_MODEL_ID 與 AWS_REGION（或 ANTHROPIC_API_KEY）後才會接通模型。'));
    } else if (status && status.mode === 'bedrock' && status.degraded) {
      banners.push(h('div', { class: 'banner mock' }, h('strong', null, `Bedrock 剛才呼叫失敗（${status.errorName}），目前實際使用規則模擬。`),
        ' 每一輪的標籤會寫明是 Bedrock 還是規則模擬；Bedrock 恢復後會自動切回。'));
    } else if (status && status.mode === 'bedrock') {
      banners.push(h('div', { class: 'banner bedrock' }, h('strong', null, `Amazon Bedrock（${status.model}）負責辨識你的問法。`),
        ' 要揭露哪些線索由程式依案例規則決定，客戶的台詞是案例預先寫好的，不是模型生成。'));
    }
    if (s.branchOf) {
      banners.push(h('div', { class: 'banner branch' },
        h('strong', null, `重練分支：已回到第 ${s.forkN} 輪發問前。`),
        ' 下方只保留那一刻之前的對話與資訊，原版本完整保留。', ' ',
        h('a', { href: `#/s/${s.branchOf}` }, '回原版本結果')));
    }
    put(h('div', { class: `page${incremental ? ' static' : ''}` }, ...banners, h('div', { class: 'session' }, chatCard, side)));
    input.focus();
    log.scrollTop = log.scrollHeight;
  }

  // ───────── 結案回饋 ─────────
  function quoteBox(q, { label = '看對話原句' } = {}) {
    if (!q) return null;
    return h('div', { class: 'quote' },
      h('div', { class: 'q-line' }, h('b', null, '櫃員'), h('span', null, `「${q.teller}」`)),
      h('div', { class: 'q-line' }, h('b', null, '客戶'), h('span', null, `「${q.customer}」`)),
      h('div', { class: 'cite' }, h('button', { class: 'linklike', type: 'button', onclick: () => jumpTo(q.turnId) }, `${label}・第 ${q.n} 輪 →`)));
  }
  function jumpTo(turnId) {
    const el = document.getElementById(`turn-${turnId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const id of [`turn-${turnId}`, `reply-${turnId}`]) {
      const n = document.getElementById(id);
      if (!n) continue;
      n.classList.remove('flash'); void n.offsetWidth; n.classList.add('flash');
    }
  }

  async function forkFrom(s, turnId, prefill) {
    try {
      const b = await api(`/sessions/${s.id}/branch`, { method: 'POST', body: { turnId } });
      if (prefill) sessionStorage.setItem(`prefill.${b.id}`, prefill);
      go(`#/s/${b.id}`);
    } catch (e) { toast(e.message); }
  }

  function badgeEl(b) {
    const inner = [h('span', { class: 'ico', 'aria-hidden': 'true' }, b.icon), h('b', null, b.title), h('span', null, b.desc)];
    return b.turnId
      ? h('button', { class: 'badge btn-like', type: 'button', title: `看第 ${b.n} 輪的對話`, onclick: () => jumpTo(b.turnId) }, inner)
      : h('div', { class: 'badge' }, inner);
  }

  // 成績卡 PNG（只畫決定、星等、分數、徽章與統計；不含案情與對話內容，所以分享不會劇透）
  function downloadCard(fb) {
    const ev = fb.evaluation;
    const W = 1080;
    const H = 1350;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0e2a3d'); bg.addColorStop(1, '#235a7d');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    const F = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';
    const text = (str, x, y, size, color, weight = '700', align = 'center') => {
      g.font = `${weight} ${size}px ${F}`; g.fillStyle = color; g.textAlign = align; g.fillText(str, x, y);
    };
    g.fillStyle = 'rgba(255,255,255,.06)';
    g.beginPath(); g.arc(W - 120, 140, 260, 0, Math.PI * 2); g.fill();
    text('銀行臨櫃防詐演練', W / 2, 150, 56, '#ffffff');
    text(`${fb.caseLabel}・結案成績`, W / 2, 214, 34, '#a9c0cf', '500');
    for (let i = 0; i < 3; i++) text('★', W / 2 + (i - 1) * 150, 400, 150, i < ev.stars ? '#f5a524' : 'rgba(255,255,255,.2)', '700');
    text(ev.rank, W / 2, 510, 72, '#f5a524');
    text(String(ev.score), W / 2 - 40, 730, 230, '#ffffff', '800');
    text('分', W / 2 + 150, 730, 56, '#a9c0cf', '600', 'left');
    text(`判斷 ${ev.scoreBase} 分${ev.scoreBonus ? `＋徽章 ${ev.scoreBonus} 分` : ''}`, W / 2, 800, 32, '#a9c0cf', '500');
    text(`處置：${fb.decision.label}`, W / 2, 890, 44, '#ffffff');
    const badges = ev.badges.slice(0, 8);
    if (badges.length) {
      text(`獲得徽章 ${ev.badges.length} 枚`, W / 2, 970, 32, '#a9c0cf', '600');
      badges.forEach((b, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        text(`${b.icon} ${b.title}`, col ? W / 2 + 40 : W / 2 - 40, 1030 + row * 56, 36, '#ffffff', '600', col ? 'left' : 'right');
      });
    }
    const corro = fb.obtained.filter((o) => o.state === 'corroborated').length;
    text(`提問 ${fb.turnCount} 輪｜取得資訊 ${fb.obtained.length} 項｜有佐證 ${corro} 項`, W / 2, 1270, 30, '#c4d5e0', '500');
    text('虛構訓練情境｜臺大 × 華南金融科技黑客松', W / 2, 1315, 24, '#7f9bb0', '500');
    c.toBlob((blob) => {
      if (!blob) { toast('產生成績卡失敗，請再試一次。'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `防詐演練成績卡-${fb.caseLabel}.png`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    }, 'image/png');
  }

  async function renderResults(s) {
    clear($app);
    const fb = await api(`/sessions/${s.id}/feedback`);
    const ev = fb.evaluation;
    const unsupported = ev.mentions.filter((m) => m.kind === 'unsupported');
    const supported = ev.mentions.filter((m) => m.kind === 'supported');
    const revealKey = `revealed.${s.id}`;

    // 一、你的決定（先停在這裡，等你按「揭曉案情」）
    const suspense = h('p', { class: 'suspense' }, '這個決定對不對？案情真相，馬上揭曉。');
    const revealBtn = h('button', { class: 'btn accent big', type: 'button', id: 'reveal-btn' }, '🎭 揭曉案情');
    const stage = h('section', { class: 'stage', 'aria-label': '你的決定' },
      h('div', { class: 'label' }, '你的決定'),
      h('div', { class: 'decision' }, fb.decision.label),
      h('div', { class: 'rationale' }, `「${fb.decision.rationale}」`),
      suspense, revealBtn);

    // 二、揭曉後才出現的內容
    const scoreNum = h('span', { class: 'num', 'aria-label': `${ev.score} 分` }, reduceMotion ? String(ev.score) : '0');
    const hero = h('section', { class: 'hero-result', 'aria-label': '你的成績' },
      h('div', { class: 'rank-box' },
        starsEl(ev.stars),
        h('div', { class: 'rank' }, ev.rank),
        h('div', { class: 'score' }, scoreNum, h('small', null, '分')),
        h('div', { class: 'score-note' }, `判斷 ${ev.scoreBase} 分${ev.scoreBonus ? ` ＋ 徽章 ${ev.scoreBonus} 分` : ''}`)),
      h('div', null,
        h('h2', { style: 'margin:0 0 10px;color:#fff' }, `獲得徽章 ${ev.badges.length} 枚`),
        ev.badges.length ? h('div', { class: 'badge-row' }, ev.badges.map(badgeEl))
          : h('p', { class: 'no-badge' }, '這一局還沒有拿到徽章。多問幾個具體的問題、要求佐證，再試一次。')));

    const truth = h('section', { class: 'card truth-card', 'aria-label': '案情真相' },
      h('h3', null, `案情真相：${fb.caseReveal.title}`),
      h('p', { style: 'margin:0 0 8px' }, fb.caseReveal.overview),
      h('ul', { class: 'truth' }, fb.caseReveal.truth.map((t) => h('li', null, t))),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, `演練預期：${fb.expectedText}　以上為虛構訓練情境。`));

    // 關鍵時刻
    const bestTurn = fb.timeline.find((t) => t.gained.some((g) => g.key)) || fb.timeline.find((t) => t.gained.length);
    const best = h('div', { class: 'moment best' },
      h('div', { class: 'cap' }, '最有價值的一問'),
      bestTurn ? [
        h('h3', null, `「${bestTurn.teller}」`),
        h('div', { class: 'gain' }, bestTurn.gained.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}` }, `${g.key ? '★ ' : ''}${g.title}`))),
        h('div', { style: 'margin-top:6px' }, h('button', { class: 'linklike', type: 'button', onclick: () => jumpTo(bestTurn.turnId) }, `看對話原句・第 ${bestTurn.n} 輪 →`)),
      ] : [h('h3', null, '還沒有問出任何資訊'), h('p', { class: 'muted small', style: 'margin:0' }, '結案前多問幾個具體的問題，客戶才會把背景說出來。')]);
    const regretPick = fb.pending.find((p) => p.key && p.quote) || fb.pending.find((p) => p.key) || fb.pending.find((p) => p.quote) || fb.pending[0];
    const regret = h('div', { class: 'moment regret' },
      h('div', { class: 'cap' }, '最可惜的一刻'),
      regretPick ? [
        h('h3', null, regretPick.title),
        h('p', { class: 'muted small', style: 'margin:0 0 6px' }, regretPick.why),
        h('div', { class: 'suggest' },
          h('span', null, '可以這樣問：', h('q', null, regretPick.suggestedQuestion)),
          h('button', { class: 'btn small', type: 'button', onclick: () => forkFrom(s, 'END', regretPick.suggestedQuestion) }, '用這句補問，看看結果')),
        regretPick.quote ? h('div', { style: 'margin-top:6px' }, h('button', { class: 'linklike', type: 'button', onclick: () => forkFrom(s, regretPick.quote.turnId) }, `回到第 ${regretPick.quote.n} 輪，換個問法重問 →`)) : null,
      ] : [h('h3', null, '沒有留下待查證的事'), h('p', { class: 'muted small', style: 'margin:0' }, '該問的都問到了，也都有佐證。')]);
    const moments = h('div', { class: 'moments' }, best, regret);

    // 回放時間軸
    const caption = (t) => (t.gained.some((g) => g.key) ? '關鍵' : t.gained.length ? '有收穫' : t.missed ? '沒答到' : t.vague ? '太模糊' : t.repeated ? '重複問' : '—');
    const cls = (t) => (t.gained.some((g) => g.key) ? 'key' : t.gained.length ? 'gain' : t.missed ? 'missed' : (t.vague || t.repeated) ? 'flag' : '');
    const timeline = h('section', { class: 'card', 'aria-label': '這一局回放' },
      h('h2', null, '這一局回放'),
      h('div', { class: 'timeline', role: 'list' },
        fb.timeline.map((t) => h('div', { class: 'tl-item', role: 'listitem' },
          h('button', { class: `node ${cls(t)}`, type: 'button', title: `第 ${t.n} 輪：${t.teller}`, 'aria-label': `第 ${t.n} 輪，${caption(t)}`, onclick: () => jumpTo(t.turnId) }, String(t.n)),
          h('div', { class: 'tl-cap' }, caption(t)))),
        h('div', { class: 'tl-item', role: 'listitem' }, h('div', { class: 'node end', 'aria-label': '結案' }, '✔'), h('div', { class: 'tl-cap' }, '決定'))),
      h('div', { class: 'tl-legend' },
        h('span', null, h('i', { style: 'background:#f5a524' }), '取得關鍵資訊'), h('span', null, h('i', { style: 'background:#12877f' }), '取得資訊'),
        h('span', null, h('i', { style: 'background:#b03a2e' }), '問過但客戶沒答到'), h('span', null, h('i', { style: 'background:#cf8a1a' }), '太模糊或重複問'), h('span', null, h('i', { style: 'background:#c4d2dc' }), '沒有收穫'),
        h('span', { class: 'muted' }, '（點圓點跳回那一輪的對話）')));

    const summary = h('section', { class: `card summary ${ev.level}`, 'aria-label': '處置評估' },
      h('div', { class: 'row' },
        h('h2', { style: 'margin:0' }, `你的處置：${fb.decision.label}`),
        h('span', { class: `chip ${ev.level}` }, ev.levelLabel)),
      h('p', { style: 'margin:0 0 8px' }, ev.explain),
      h('div', { class: 'quote' }, h('div', { class: 'q-line' }, h('b', null, '你的理由'), h('span', null, `「${fb.decision.rationale}」`))),
      (supported.length || unsupported.length) ? h('ul', { class: 'note-list' },
        supported.map((m) => h('li', null, `理由提到「${m.title}」，對話中確實取得了這項資訊。`, ' ',
          h('button', { class: 'linklike', type: 'button', onclick: () => jumpTo(m.turnId) }, '看原句 →'))),
        unsupported.map((m) => h('li', null, `理由提到「${m.title}」，但對話中客戶並沒有提供這項資訊，這是推測，不算已取得的證據。`, ' ',
          m.turnId ? h('button', { class: 'linklike', type: 'button', onclick: () => jumpTo(m.turnId) }, '看你當時的提問 →') : null))) : null);

    const gotList = fb.obtained.length ? fb.obtained.map((o) =>
      h('div', { class: `fb-item${o.key ? ' key' : ''}` },
        h('div', { class: 'head' }, o.key ? keyChip() : null, stateChip(o.state, o.stateLabel), h('strong', null, o.title)),
        h('div', { class: 'muted small' }, o.summary),
        quoteBox(o.quote),
        o.corroboratedBy.map((c) => h('div', null,
          h('div', { class: 'small muted', style: 'margin-top:8px' }, `之後由「${c.title}」提供佐證：`), quoteBox(c.quote, { label: '看佐證原句' }))),
        attachButtons(o.attachments))) : [h('p', { class: 'empty' }, '你沒有向客戶問到任何資訊就提交了判斷。')];

    const lastN = s.turns.length;
    const pendList = fb.pending.length ? fb.pending.map((p) =>
      h('div', { class: `fb-item${p.key ? ' key' : ''}` },
        h('div', { class: 'head' }, p.key ? keyChip() : null, h('span', { class: 'chip kind' }, p.kindLabel), h('strong', null, p.title)),
        h('div', { class: 'muted small' }, p.why),
        quoteBox(p.quote, { label: p.kind === 'uncorroborated' ? '看客戶自述原句' : '看你當時的提問' }),
        h('div', { class: 'suggest' },
          h('span', null, '可以追問：', h('q', null, p.suggestedQuestion)),
          h('button', { class: 'btn small', type: 'button', onclick: () => forkFrom(s, 'END', p.suggestedQuestion) }, '用這句補問，看看結果')))) :
      [h('p', { class: 'empty' }, '所有項目都已問到並取得佐證。')];

    const branchSec = s.branches.length ? h('section', { class: 'section' },
      h('h2', null, '重練分支', h('span', { class: 'count' }, s.branches.length)),
      s.branches.map((b) => h('div', { class: 'card branch-card' },
        h('div', null, h('strong', null, `從第 ${b.forkN} 輪重問`), h('div', { class: 'muted small' },
          b.status === 'finished' ? `已結案・處置：${b.decision}` : '尚未結案')),
        h('div', null,
          b.status === 'finished'
            ? h('button', { class: 'btn small', type: 'button', onclick: () => go(`#/compare/${s.id}/${b.id}`) }, '並排比較')
            : h('button', { class: 'btn small', type: 'button', onclick: () => go(`#/s/${b.id}`) }, '繼續作答'))))) : null;

    const transcript = h('div', { class: 'card transcript', 'aria-label': '完整對話' });
    transcript.append(openingEl(s));
    s.turns.forEach((t) => transcript.append(turnEl(t, { withFork: true, onFork: (turn) => forkFrom(s, turn.id) })));

    const parentLink = s.branchOf ? h('div', { class: 'banner branch' }, '這是重練分支的回饋。',
      ' ', h('a', { href: `#/compare/${s.branchOf}/${s.id}` }, '與原版本並排比較'), '　', h('a', { href: `#/s/${s.branchOf}` }, '回原版本')) : null;

    const coach = views.coach(s, status?.shieldlabAI);
    const zoneKids = [
      hero,
      truth,
      h('section', { class: 'section', style: 'margin-top:0' }, h('h2', null, '關鍵時刻'), moments),
      h('section', { class: 'section', style: 'margin-top:0' }, timeline),
      summary, coach.root,
      h('section', { class: 'section' }, h('h2', null, '你取得的資訊', h('span', { class: 'count' }, fb.obtained.length)),
        h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, '「客戶自述」只是客戶說的；「有佐證可核對」代表有資料可以對照。櫃員問過，或只在理由裡猜到，都不算取得。'),
        h('div', { class: 'fb-grid' }, gotList)),
      h('section', { class: 'section' }, h('h2', null, '仍待查證', h('span', { class: 'count' }, fb.pending.length)),
        h('div', { class: 'fb-grid' }, pendList)),
      branchSec,
      h('section', { class: 'section' }, h('h2', null, '完整對話'),
        h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, lastN
          ? '想知道換一句問法會怎樣？在任何一輪點「從這一輪重問」，會回到那一輪發問前的狀態。' : '這一輪沒有對話。'),
        transcript),
      h('div', { class: 'share-row' },
        h('button', { class: 'btn accent', type: 'button', id: 'card-btn', onclick: () => downloadCard(fb) }, '⬇ 下載成績卡（PNG）'),
        h('button', { class: 'btn ghost dark', type: 'button', onclick: restart }, '重新開始，選另一個案例')),
    ].filter(Boolean);
    zoneKids.forEach((k, i) => k.style.setProperty('--i', String(i)));
    const zone = h('div', { class: 'reveal-zone', hidden: true }, zoneKids);

    function doReveal({ animate }) {
      zone.hidden = false;
      coach.load();
      revealBtn.hidden = true;
      suspense.textContent = '案情已揭曉。';
      if (animate) {
        zone.classList.add('reveal-in');
        countUp(scoreNum, ev.score);
        if (ev.level === 'fit') burst(hero);
        hero.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      } else {
        scoreNum.textContent = String(ev.score);
      }
    }
    revealBtn.addEventListener('click', () => { sessionStorage.setItem(revealKey, '1'); doReveal({ animate: true }); });

    put(h('div', { class: 'page' },
      h('h1', null, `${fb.caseLabel}・結案回饋`),
      parentLink, stage, h('div', { style: 'margin-top:18px' }, zone)));
    if (sessionStorage.getItem(revealKey)) doReveal({ animate: false });
  }

  // ───────── 並排比較 ─────────
  function colTurns(turns, emptyText) {
    if (!turns.length) return [h('div', { class: 'turn-card empty-card' }, emptyText)];
    return turns.map((t) => h('div', { class: 'turn-card' },
      h('div', { class: 'n' }, `第 ${t.n} 輪`),
      h('div', null, h('b', null, '問：'), t.teller),
      h('div', { style: 'margin-top:4px' }, h('b', null, '客戶：'), t.reply),
      ENGINE_TAG[t.engine] ? h('div', { class: 'muted small' }, ENGINE_TAG[t.engine]) : null,
      t.gained.length ? h('div', { class: 'gain' }, t.gained.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}` }, `${g.key ? '★ ' : ''}新增：${g.title}`))) : null));
  }
  function resultCard(res, emptyText, onContinue) {
    if (!res) return h('div', { class: 'turn-card empty-card' }, emptyText, onContinue ? h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn small', type: 'button', onclick: onContinue }, '繼續作答')) : null);
    return h('div', { class: `card summary ${res.evaluation.level}` },
      h('div', { class: 'row' }, h('strong', null, `處置：${res.decision.label}`), h('span', { class: `chip ${res.evaluation.level}` }, res.evaluation.levelLabel)),
      h('p', { style: 'margin:0 0 8px' }, res.evaluation.explain),
      h('div', { class: 'quote' }, h('div', { class: 'q-line' }, h('b', null, '理由'), h('span', null, `「${res.decision.rationale}」`))),
      res.evaluation.mentions.filter((m) => m.kind === 'unsupported').map((m) =>
        h('div', { class: 'muted small', style: 'margin-top:6px' }, `※ 理由提到「${m.title}」，但對話中沒有取得，屬推測。`)));
  }
  function scoreCol(cap, res, extraClass) {
    const e = res.evaluation;
    return h('div', { class: `sb-col ${extraClass || ''}` },
      h('div', { class: 'cap' }, cap),
      starsEl(e.stars, { delay: false }),
      h('div', { class: 'big-score' }, `${e.score}`, h('small', { class: 'muted' }, ' 分')),
      h('div', { class: 'small' }, e.rank),
      h('div', { class: 'small muted' }, `徽章 ${e.badges.length} 枚`));
  }

  async function renderCompare(parentId, branchId) {
    clear($app);
    const c = await api(`/sessions/${parentId}/compare/${branchId}`);
    const o = c.original;
    const b = c.branch;
    const diffs = [];
    if (c.onlyInBranch.length) diffs.push(h('li', null, h('strong', null, '重練多問到了：'),
      c.onlyInBranch.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}`, style: 'margin-left:6px' }, `${g.key ? '★ ' : ''}${g.title}（${g.stateLabel}）`))));
    if (c.onlyInOriginal.length) diffs.push(h('li', null, h('strong', null, '原版本取得、但重練沒有再問到：'),
      c.onlyInOriginal.map((g) => h('span', { class: 'chip kind', style: 'margin-left:6px' }, g.title))));
    if (!c.onlyInBranch.length && !c.onlyInOriginal.length) diffs.push(h('li', null, '兩次取得的資訊相同。'));
    if (o.result && b.result) {
      diffs.push(h('li', null, h('strong', null, '處置：'),
        ` 原本「${o.result.decision.label}」`, h('span', { class: `chip ${o.result.evaluation.level}`, style: 'margin:0 6px' }, o.result.evaluation.levelLabel),
        `→ 重練「${b.result.decision.label}」`, h('span', { class: `chip ${b.result.evaluation.level}`, style: 'margin-left:6px' }, b.result.evaluation.levelLabel)));
    } else if (!b.result) diffs.push(h('li', null, '重練分支還沒有提交判斷。'));

    let scoreboard = null;
    if (o.result && b.result) {
      const delta = b.result.evaluation.score - o.result.evaluation.score;
      scoreboard = h('div', { class: 'scoreboard', style: 'position:relative', 'aria-label': '成績比較' },
        scoreCol('原版本', o.result),
        h('div', { class: 'sb-mid' }, h('span', { class: `delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}` }, delta > 0 ? `＋${delta} 分` : delta < 0 ? `${delta} 分` : '分數不變')),
        scoreCol('重練', b.result, 'branch'));
      if (delta > 0) setTimeout(() => burst(scoreboard), 250);
    }

    put(h('div', { class: 'page' },
      h('p', { class: 'small' }, h('a', { href: `#/s/${o.sessionId}` }, '← 回原版本結果')),
      h('h1', null, `${c.caseLabel}・從第 ${c.forkN} 輪重問`),
      h('p', { class: 'lead' }, '兩邊的起點完全相同；從這一輪開始，左邊是原本的問法，右邊是你換的問法。'),
      scoreboard,
      h('div', { class: 'diff-banner', 'aria-label': '差異摘要' }, h('h3', null, '差異摘要'), h('ul', null, diffs)),
      h('div', { class: 'card', style: 'margin-top:14px' },
        h('h3', null, `共同起點（第 ${c.forkN} 輪發問前已知）`),
        c.shared.length ? h('div', { class: 'shared' }, c.shared.map((s) => h('span', { class: 'chip' }, s.title))) : h('p', { class: 'empty' }, '當時還沒有取得任何資訊。')),
      h('div', { class: 'compare' },
        h('div', { class: 'col orig' }, h('h2', null, '原版本', h('span', { class: 'tag' }, '第一次對話')),
          h('div', { class: 'stack' }, colTurns(o.turns, '原版本在這一輪之後沒有再發問。'),
            h('h3', { style: 'margin:6px 0 0' }, '處置結果'), resultCard(o.result, '尚未結案'))),
        h('div', { class: 'col branch' }, h('h2', null, '重練分支', h('span', { class: 'tag' }, `第 ${c.forkN} 輪起`)),
          h('div', { class: 'stack' }, colTurns(b.turns, '重練分支還沒有發問。'),
            h('h3', { style: 'margin:6px 0 0' }, '處置結果'), resultCard(b.result, '尚未提交判斷', () => go(`#/s/${b.sessionId}`))))),
      h('div', { style: 'margin-top:24px; display:flex; gap:10px; flex-wrap:wrap' },
        b.result ? h('button', { class: 'btn ghost dark', type: 'button', onclick: () => go(`#/s/${b.sessionId}`) }, '看重練分支的完整回饋') : null,
        h('button', { class: 'btn ghost dark', type: 'button', onclick: () => go(`#/s/${o.sessionId}`) }, '再從別的輪次重問'))));
  }

  // ───────── 路由 ─────────
  let routeSeq = 0;
  async function route() {
    const seq = ++routeSeq;
    clear($app);
    put(h('div', { class: 'loading' }, '載入中…'));
    window.scrollTo(0, 0);
    try {
      const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
      const active = ['research', 'organization', 'learning'].includes(parts[0]) ? parts[0] : '';
      for (const link of document.querySelectorAll('.work-nav a')) {
        if (link.getAttribute('href') === `#/${active}`) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      if (active) {
        const view = await views[active](parts[1], status?.shieldlabAI, parts[2]);
        if (seq === routeSeq) { clear($app); put(view); }
        return;
      }
      if (parts[0] === 's' && parts[1]) {
        const s = await api(`/sessions/${parts[1]}`);
        if (seq !== routeSeq) return;
        // 只記錄「原始」演練 id；分支掛在它底下，重新開始時一起清掉
        localStorage.setItem(LS_KEY, s.branchOf || s.id);
        return s.status === 'finished' ? await renderResults(s) : renderChat(s);
      }
      if (parts[0] === 'compare' && parts[1] && parts[2]) {
        await renderCompare(parts[1], parts[2]);
        return;
      }
      await renderSelect(seq);
    } catch (e) {
      if (seq !== routeSeq) return;
      clear($app);
      localStorage.removeItem(LS_KEY);
      put(h('div', { class: 'card' }, h('h2', null, '目前無法載入'), h('p', null, e.message),
        h('button', { class: 'btn', type: 'button', onclick: () => go('#/') }, '回到選案')));
    }
  }

  window.addEventListener('hashchange', route);
  loadStatus().then(route);
})();
