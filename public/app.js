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
  // 主管身分：登入後存在 sessionStorage（關閉分頁就登出）。主管功能的路徑在第一次呼叫前先要求選名字（和 PIN）。
  const SUP_PATH = /^\/(growth|team|analytics|history|research|drafts|tasks|reset-demo|threat-feed|demo-data|supervisor|effect|report|export)(\/|\?|$)/;
  const getSup = () => { try { return JSON.parse(sessionStorage.getItem('sl.sup') || 'null'); } catch { return null; } };
  const supLogout = () => { sessionStorage.removeItem('sl.sup'); sessionStorage.removeItem('sl.pin'); if (sessionStorage.getItem('sl.role') === 'supervisor') sessionStorage.removeItem('sl.role'); };
  let supPrompt = null;
  function supervisorLogin(message) {
    if (supPrompt) return supPrompt; // 同時多個請求只彈一次
    supPrompt = (async () => {
      let info;
      try { info = await (await fetch('/api/supervisors')).json(); } catch { throw new Error('無法取得主管名單。'); }
      return new Promise((resolve, reject) => {
        const prev = getSup();
        const select = h('select', { 'aria-label': '主管', id: 'sup-select' }, info.supervisors.map((x) => h('option', { value: x.id, selected: prev && prev.id === x.id }, x.admin ? `${x.name}（管理員）` : x.name)));
        const pin = h('input', { type: 'password', id: 'sup-pin', autocomplete: 'off', placeholder: '主管 PIN', 'aria-label': '主管 PIN' });
        const err = h('p', { class: 'sup-err', role: 'alert' }, message || '');
        const close = (fn, v) => { overlay.remove(); supPrompt = null; fn(v); };
        const form = h('form', { class: 'sup-card', 'aria-label': '主管登入' },
          h('h2', null, '主管登入'),
          h('p', { class: 'muted small' }, info.pinRequired ? '選你的名字並輸入你自己的 PIN。學員成果會依「我的班」分開看。' : '本機展示模式：選你的名字即可（沒有設定 PIN）。'),
          h('label', null, '我是 ', select), info.pinRequired ? h('label', null, 'PIN ', pin) : null, err,
          h('div', { class: 'sup-actions' },
            h('button', { class: 'btn', type: 'submit' }, '登入'),
            h('button', { class: 'btn ghost dark', type: 'button', onclick: () => close(reject, new Error('需要主管登入才能使用這個功能。')) }, '取消')));
        const overlay = h('div', { class: 'sup-overlay' }, form);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const id = select.value;
          if (info.pinRequired && !/^[\x21-\x7e]+$/.test(pin.value.trim())) { err.textContent = 'PIN 只能用英文字母、數字和半形符號（不能有中文或空白）。'; pin.focus(); return; }
          const headers = { 'x-supervisor': id };
          if (info.pinRequired) headers['x-supervisor-pin'] = pin.value.trim();
          try {
            const r = await fetch('/api/supervisor/me', { headers });
            const me = await r.json().catch(() => ({}));
            if (!r.ok) { err.textContent = r.status === 401 ? 'PIN 不正確。' : (me.error || `登入失敗（${r.status}）`); pin.value = ''; pin.focus(); return; }
            sessionStorage.setItem('sl.sup', JSON.stringify({ id: me.id, name: me.name, admin: me.admin }));
            sessionStorage.setItem('sl.role', 'supervisor');
            if (info.pinRequired) sessionStorage.setItem('sl.pin', pin.value.trim()); else sessionStorage.removeItem('sl.pin');
            close(resolve, me);
            if (typeof refreshChrome === 'function') refreshChrome();
          } catch { err.textContent = '連線失敗，請再試一次。'; }
        });
        overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(reject, new Error('需要主管登入才能使用這個功能。')); });
        document.body.append(overlay);
        (info.pinRequired ? pin : select).focus();
      });
    })().finally(() => { supPrompt = null; });
    return supPrompt;
  }
  async function api(path, opts = {}, retried = false) {
    const isSup = SUP_PATH.test(path);
    if (isSup && !getSup()) await supervisorLogin();
    const pin = sessionStorage.getItem('sl.pin');
    const sup = getSup();
    const headers = {};
    if (opts.body) headers['content-type'] = 'application/json';
    if (isSup && sup) headers['x-supervisor'] = sup.id;
    if (isSup && pin && /^[\x21-\x7e]+$/.test(pin)) headers['x-supervisor-pin'] = pin; // 標頭只能放半形字元；其他視為失效，讓伺服器回 401 重新登入
    const res = await fetch(`/api${path}`, {
      signal: AbortSignal.timeout(90000),
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (opts.blob && res.ok) return res.blob(); // 檔案下載（CSV）
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (res.status === 401 && isSup) {
      supLogout();
      if (!retried) { await supervisorLogin('登入已失效或 PIN 不正確，請重新登入。'); return api(path, opts, true); }
      throw new Error('需要正確的主管 PIN 才能使用這個功能。');
    }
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
    llm: 'AI 辨識・AI 生成台詞',
    mock: '規則模擬',
    'mock-fallback': '模型連線失敗，本輪改用規則模擬',
    guarded: '超出演練範圍',
    language: '客戶聽不懂這句（語言不通），沒有辨識',
  };

  // 這一輪實際走了什麼：失敗時講清楚是哪一階段、為什麼，不要只說「改用規則模擬」
  function engineTag(t) {
    const st = t.stages;
    if (t.engine === 'mock-fallback' && st) {
      const parts = [];
      if (st.semantic && st.semantic.engine === 'mock-fallback') parts.push(`語意辨識失敗${st.semantic.error ? `（${st.semantic.error}）` : ''}，改用規則`);
      if (st.reply && st.reply.engine === 'mock-fallback') parts.push(`客戶台詞生成失敗${st.reply.error ? `（${st.reply.error}）` : ''}，改用預寫台詞`);
      if (parts.length) return parts.join('；');
    }
    return ENGINE_TAG[t.engine] || null;
  }

  // ───────── 客戶語言與語音 ─────────
  // 目前只開放國語與 English；台語先隱藏（後端與既有紀錄仍支援，之後要開只要把 tw 加回 LANGS）
  const LANGS = { zh: '國語', en: 'English' };
  const LANG_LABEL = { zh: '國語', en: 'English', tw: '台語' };
  const PERSONAS = [['calm', '平緩'], ['hurried', '趕時間'], ['nervous', '緊張'], ['random', '隨機']];
  const RANDOM_LABEL = '🎲 隨機客戶（可能是正常客人）';
  const speech = window.shieldSpeech || { canSpeak: false, canListen: false, speakable: () => false, speak() {}, stop() {}, listen: () => null, hasVoice: () => false };
  const getLang = () => { const v = localStorage.getItem('drill.lang'); return LANGS[v] ? v : 'zh'; };
  const autoSpeakOn = () => localStorage.getItem('drill.tts') === '1';

  // 括號裡的動作描述（例如（他看向旁邊））用淡色斜體顯示，朗讀時略過
  function speechNodes(text) {
    return String(text).split(/([（(][^）)]*[）)])/).filter(Boolean)
      .map((part) => (/^[（(]/.test(part) ? h('em', { class: 'act-note' }, part) : part));
  }
  function speakBtn(text, lang, mood) {
    if (!speech.speakable(lang)) return null;
    return h('button', {
      class: 'speak-btn', type: 'button', title: '朗讀這句話', 'aria-label': '朗讀這句話',
      onclick: () => {
        if (!speech.hasVoice(lang)) toast(`這台裝置找不到${LANG_LABEL[lang]}語音，可能沒有聲音，請改用文字閱讀。`);
        speech.speak(text, lang, mood);
      },
    }, '🔊');
  }
  // 客戶說的一句話：說外語時，外語在上、中文翻譯字幕在下；國語就直接顯示
  function customerBubble(reply, foreign, lang, mood) {
    if (foreign) {
      return h('div', { class: 'bubble foreign-bubble' },
        h('div', { class: 'say', lang: lang === 'tw' ? 'nan-TW' : 'en' }, speechNodes(foreign.text), ' ', speakBtn(foreign.text, lang, mood)),
        h('div', { class: 'subtitle' }, h('span', { class: 'sub-tag' }, '中文翻譯'), speechNodes(reply)));
    }
    return h('div', { class: 'bubble' },
      h('div', { class: 'say' }, speechNodes(reply), ' ', speakBtn(reply, 'zh', mood)),
      lang && lang !== 'zh' ? h('div', { class: 'subtitle' }, `（這句暫時沒有${LANG_LABEL[lang]}版本，先用國語顯示）`) : null);
  }
  // 朗讀客戶剛說的這一句（外語版優先；台語沒有語音就不念）
  function speakTurn(t, mood) {
    const lang = t.foreign ? t.lang : 'zh';
    speech.speak(t.foreign ? t.foreign.text : t.reply, lang, mood);
  }

  function stateChip(state, label) { return h('span', { class: `chip ${state}` }, label); }
  function keyChip() { return h('span', { class: 'chip key' }, '★ 關鍵資訊'); }

  function openDoc(att) {
    const d = document.getElementById('doc-dialog');
    document.getElementById('doc-title').textContent = att.title;
    document.getElementById('doc-frame').src = att.url;
    d.showModal();
    if (window.ShieldMotion) window.ShieldMotion.xray(d); // 純視覺 HUD，不碰 sandbox 的 iframe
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

  // ───────── 櫃台場景：畫法在 scene.js（客戶外觀依年齡層／性別，表情與排隊人群依耐心值變化）─────────
  const sceneSvg = (o) => window.Scene.svg(o);
  function sceneEl(opts) {
    const d = h('div', { class: `scene${window.Scene.levelOf(opts.patience, opts.wait, opts.grumble) >= 2 || opts.mood === 'impatient' ? ' hurry' : ''}`, 'aria-hidden': 'true' });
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
  const dashCard = (title, node, caption) => h('div', { class: 'dash-card' },
    h('h3', null, title), node, caption ? h('p', { class: 'muted small dash-cap' }, caption) : null);

  // ───────── 官方統計儀表（財損、類型、攔阻對比）─────────
  const yiText = (yuan, d = 1) => `${(yuan / 1e8).toFixed(d)} 億`;
  const reducedMotion = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function statCountUp(el, to, fmt) {
    if (el._raf) cancelAnimationFrame(el._raf);
    const from = Number.isFinite(el._v) ? el._v : 0;
    if (reducedMotion() || from === to) { el._v = to; el.textContent = fmt(to); return; }
    const t0 = performance.now(); const dur = 1100;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur); const e = 1 - (1 - k) ** 3;
      el._v = from + (to - from) * e; el.textContent = fmt(el._v);
      if (k < 1) el._raf = requestAnimationFrame(step); else { el._v = to; el.textContent = fmt(to); }
    };
    el._raf = requestAnimationFrame(step);
  }
  const grouped = (n) => Math.round(n).toLocaleString('en-US');

  function statsPanel(stats) {
    if (!stats || !stats.periods || !stats.periods.length) return h('div', { class: 'card' }, '目前取不到官方統計。');
    let cur = stats.periods.find((p) => p.id === 'ytd') || stats.periods[0];
    const sel = h('select', { id: 'stat-period', 'aria-label': '統計期間', class: 'stat-select' },
      stats.periods.map((p) => h('option', { value: p.id }, `${p.label}（${p.range}）`)));
    sel.value = cur.id;
    const total = h('span', { class: 'stat-num', id: 'stat-total' }, '0');
    const cases = h('span', { class: 'stat-num sm', id: 'stat-cases' }, '0');
    const perDay = h('span', { class: 'stat-num sm', id: 'stat-perday' }, '');
    const ticker = h('span', { class: 'stat-num sm amber', id: 'stat-ticker' }, '0');
    const rangeEl = h('span', { class: 'stat-range', id: 'stat-range' });
    const bars = h('div', { class: 'stat-bars', id: 'stat-bars' });
    const cols = h('div', { class: 'stat-cols', id: 'stat-cols' });
    const ratio = h('div', { class: 'stat-ratio', id: 'stat-ratio' });
    const compareNote = h('p', { class: 'stat-note', id: 'stat-compare-note' });
    let t0 = Date.now(); let tickTimer = null;

    function draw() {
      const p = cur;
      rangeEl.textContent = `${p.label}・${p.range}`;
      statCountUp(total, p.loss, grouped);
      statCountUp(cases, p.cases, grouped);
      perDay.textContent = `${(p.perDay / 1e8).toFixed(2)} 億元`;
      t0 = Date.now();
      // 長條圖：各類型財損（動畫展開）
      clear(bars);
      const maxT = Math.max(...p.types.map((t) => t.loss), 1);
      for (const t of p.types) {
        const fill = h('span', { class: 'stat-fill' });
        bars.append(h('div', { class: 'stat-bar-row', 'data-type': t.name },
          h('span', { class: 'stat-bar-label' }, t.name),
          h('span', { class: 'stat-track' }, fill),
          h('span', { class: 'stat-bar-val' }, `${yiText(t.loss)}・${((t.loss / p.loss) * 100).toFixed(0)}%`)));
        requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${Math.max(2, (t.loss / maxT) * 100)}%`; }));
      }
      // 被騙 vs 攔阻：各月並排
      clear(cols);
      const months = p.compare.months;
      const maxM = Math.max(...months.map((m) => Math.max(m.loss, m.prevent || 0)), 1);
      for (const m of months) {
        const l = h('span', { class: 'stat-col loss', title: `${m.label} 被騙 ${yiText(m.loss, 2)}` });
        const a = m.prevent === null ? h('span', { class: 'stat-col none', title: `${m.label} 攔阻金額官方尚未公布` }) : h('span', { class: 'stat-col stop', title: `${m.label} 攔阻 ${yiText(m.prevent, 2)}` });
        cols.append(h('div', { class: 'stat-month', 'data-m': m.label },
          h('div', { class: 'stat-pair' }, l, a),
          h('span', { class: 'stat-mlabel' }, m.label)));
        requestAnimationFrame(() => requestAnimationFrame(() => {
          l.style.height = `${Math.max(3, (m.loss / maxM) * 100)}%`;
          if (m.prevent !== null) a.style.height = `${Math.max(3, (m.prevent / maxM) * 100)}%`;
          else a.style.height = '100%';
        }));
      }
      // 攔阻占比
      const c = p.compare;
      const pct = c.share === null ? 0 : c.share * 100;
      clear(ratio);
      const pctEl = h('span', { class: 'stat-pct', id: 'stat-pct' }, '0');
      ratio.append(h('div', { class: 'stat-donut', style: `--pct:0` }, h('div', { class: 'stat-donut-in' }, pctEl, h('span', { class: 'stat-pct-u' }, '%'))),
        h('div', { class: 'stat-ratio-txt' },
          h('strong', null, `每 100 元詐騙金額，約有 ${pct.toFixed(0)} 元被攔下`),
          h('span', { class: 'muted small' }, `${c.range}：被騙 ${yiText(c.loss)}、攔阻 ${yiText(c.prevent)}`)));
      const donut = ratio.querySelector('.stat-donut');
      statCountUp(pctEl, pct, (v) => v.toFixed(0));
      requestAnimationFrame(() => requestAnimationFrame(() => { donut.style.setProperty('--pct', pct.toFixed(1)); }));
      compareNote.textContent = c.fallback
        ? `這個期間最新一個月的攔阻金額官方還沒公布，所以改用最近一個兩者都有的月份（${c.range}）來比。占比 = 攔阻 ÷（被騙＋攔阻）。`
        : `只比較兩者都有公布的月份（${c.range}）。占比 = 攔阻 ÷（被騙＋攔阻）。`;
    }
    sel.addEventListener('change', () => { cur = stats.periods.find((p) => p.id === sel.value) || cur; draw(); });
    // 推估跳動：用這段期間的平均速度，換算「打開頁面之後」大約又被騙多少；明確標示為推估
    tickTimer = setInterval(() => {
      if (!document.body.contains(ticker)) { clearInterval(tickTimer); return; }
      ticker.textContent = grouped(cur.perSecond * ((Date.now() - t0) / 1000));
    }, 100);
    const panel = h('section', { class: 'section rank-panel stats-panel', 'aria-label': '官方詐騙統計' },
      h('div', { class: 'stat-head' },
        h('div', null, h('h2', null, '官方統計：被騙多少、攔下多少'), rangeEl),
        h('label', { class: 'stat-pick' }, '統計期間', sel)),
      h('div', { class: 'stat-hero' },
        h('div', { class: 'stat-hero-main' },
          h('span', { class: 'stat-cap' }, '這段期間，全台電信網路詐欺被騙走的總金額'),
          h('div', { class: 'stat-big' }, total, h('span', { class: 'stat-unit' }, '元')),
          h('span', { class: 'stat-sub' }, '依官方月統計加總')),
        h('div', { class: 'stat-kpis' },
          h('div', { class: 'stat-kpi' }, h('span', { class: 'stat-cap' }, '受理件數'), h('div', null, cases, h('span', { class: 'stat-unit sm' }, '件'))),
          h('div', { class: 'stat-kpi' }, h('span', { class: 'stat-cap' }, '平均每天被騙'), h('div', null, perDay)),
          h('div', { class: 'stat-kpi' }, h('span', { class: 'stat-cap' }, '推估：打開頁面後又被騙'), h('div', null, ticker, h('span', { class: 'stat-unit sm' }, '元')), h('span', { class: 'stat-sub' }, '用平均速度推算，不是即時通報')))),
      h('div', { class: 'stat-grid' },
        h('div', { class: 'stat-card' }, h('h3', null, '各類型被騙金額'), bars, h('p', { class: 'stat-note' }, '各月前五名類型的金額加總；類型當月沒進前五名就不計入，所以加總會略低於總額。')),
        h('div', { class: 'stat-card' }, h('h3', null, '被騙金額 vs 攔阻金額（逐月）'),
          h('div', { class: 'stat-legend' }, h('span', { class: 'lg loss' }, '被騙'), h('span', { class: 'lg stop' }, '攔阻')),
          cols, ratio, compareNote)),
      h('p', { class: 'stat-note foot' }, '資料來源：',
        h('a', { href: stats.source.url, target: '_blank', rel: 'noopener noreferrer' }, `${stats.source.publisher}「${stats.source.name}」`),
        `（收錄日 ${stats.source.retrievedAt}）。${stats.source.lossScope}${stats.source.preventScope}`));
    draw();
    return panel;
  }

  function feedPanel(intel, personaOf = () => 'calm') {
    const todayCount = intel.feed.filter((i) => i.date === intel.today).length;
    const canEdit = role() === 'supervisor';
    const itemEl = (it) => {
      let act;
      if (!it.draft && !canEdit) {
        act = null;
      } else if (!it.draft) {
        act = h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true; b.textContent = '生成中…';
          try {
            await api('/drafts', { method: 'POST', body: { summary: it.summary, sourceUrl: it.sourceUrl } });
            toast('已產生教材草稿，請到「教材工作臺」覆核後發布。');
            route();
          } catch (err) { toast(err.message); b.disabled = false; b.textContent = '轉成演練草稿'; }
        } }, '轉成演練草稿');
      } else if (it.draft.status === 'published') {
        act = h('button', { class: 'btn small accent', type: 'button', onclick: () => startCase(it.draft.id, personaOf(), null, true) }, '開始演練 →');
      } else if (canEdit) {
        act = h('a', { class: 'btn small ghost dark', href: '#/learning' }, '草稿待覆核 → 前往發布');
      } else {
        act = null;
      }
      return h('article', { class: `feed-item${it.date === intel.today ? ' today' : ''}` },
        h('div', { class: 'feed-top' },
          h('span', { class: 'chip kind' }, it.date === intel.today ? `今日 ${it.date}` : it.date),
          it.type ? h('span', { class: 'chip key' }, it.type) : null,
          h('span', { class: `chip ${it.sourceKind === 'news' ? 'weak' : 'fit'}` }, it.sourceKind === 'news' ? '新聞來源' : '官方來源'),
          it.draft ? h('span', { class: `chip ${it.draft.status === 'published' ? 'fit' : 'weak'}` }, it.draft.status === 'published' ? '已上架' : '待覆核') : null),
        h('strong', null, it.title),
        h('p', { class: 'muted small feed-sum' }, it.summary),
        h('div', { class: 'feed-act' },
          h('a', { class: 'small', href: it.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, listSourceLabel(it)),
          h('a', { class: 'small', href: `#/intel/${it.id}`, 'data-detail': it.id }, '怎麼防範 →'), act));
    };

    const form = h('form', { class: 'work-form feed-form' });
    const inp = (label, name, props) => h('label', { class: 'work-field' }, label, h(props.tag || 'input', { name, ...props.attrs }));
    form.append(
      inp('標題', 'title', { attrs: { maxlength: 60, required: true, placeholder: '例如：假客服結合釣魚連結' } }),
      inp('手法類型（選填）', 'type', { attrs: { maxlength: 30, placeholder: '例如：網路購物' } }),
      inp('收錄日期', 'date', { attrs: { type: 'date', value: intel.today } }),
      inp('來源網址（官方或新聞媒體）', 'sourceUrl', { attrs: { type: 'url', required: true, maxlength: 600, placeholder: 'https://… 官方 .gov.tw 或主要新聞媒體' } }),
      inp('資料期間（選填）', 'period', { attrs: { maxlength: 40, placeholder: '例如：2026 年 11 月統計' } }),
      inp('匿名事實摘要', 'summary', { tag: 'textarea', attrs: { rows: 3, maxlength: 1200, required: true, placeholder: '用自己的話摘要手法與受害情境。不要貼詐騙話術原文、也不要放個資。' } }),
      h('div', { class: 'work-actions' }, h('button', { class: 'btn', type: 'submit' }, '收錄這則新手法')),
      h('p', { class: 'muted small' }, '收錄後仍須按「轉成演練草稿」，並由你在教材工作臺覆核發布，學員才看得到演練。'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        await api('/threat-feed', { method: 'POST', body: Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()])) });
        toast('已收錄。');
        route();
      } catch (err) { toast(err.message); btn.disabled = false; }
    });

    const shown = intel.feed.slice(0, 6);
    const rest = intel.feed.slice(6);
    return h('section', { class: 'section feed-panel', 'aria-label': '近期新型手法' },
      h('div', { class: 'panel-head' },
        h('h2', null, '近期新型手法', h('span', { class: 'count' }, todayCount ? `今日新增 ${todayCount}` : `共 ${intel.feed.length} 則`)),
        h('span', { class: 'muted small' }, `最近收錄 ${intel.feed[0]?.date || intel.today}`)),
      h('p', { class: 'muted small', style: 'margin:-6px 0 12px' }, canEdit ? '來源限官方（165 儀錶板、.gov.tw）或主要新聞媒體；新聞只當線索，請自己改寫成匿名摘要並對照官方。每一則都要經你覆核發布，才會變成可演練的案例。' : '來源限官方（165 儀錶板、.gov.tw）或主要新聞媒體。點「怎麼防範」可以看這類手法怎麼運作、誰容易上當、怎麼預防與萬一遇到怎麼辦。新手法要經主管覆核發布，才會變成可演練的案例。'),
      h('div', { class: 'feed-grid' }, shown.map(itemEl)),
      rest.length ? h('details', { class: 'feed-more' }, h('summary', null, `更早的 ${rest.length} 則`), h('div', { class: 'feed-grid' }, rest.map(itemEl))) : null,
      canEdit ? h('details', { class: 'feed-add' }, h('summary', null, '＋ 收錄今天的新手法'), form) : null);
  }

  const getLearner = () => { try { return JSON.parse(localStorage.getItem('drill.learner') || 'null'); } catch { return null; } };
  // 組別下拉：A–D 對應各主管的班（名單來自公開的 /api/supervisors），另有「其他」＝未分班，之後主管可認領
  function groupSelect(id) {
    const other = h('option', { value: '其他' }, '其他（未分班）');
    const sel = h('select', { id, required: true, 'aria-label': '組別' },
      h('option', { value: '', disabled: true, selected: true }, '選擇組別'), other);
    api('/supervisors').then((r) => {
      const opts = r.supervisors.filter((x) => x.group).sort((a, b) => a.group.localeCompare(b.group))
        .map((x) => h('option', { value: x.group }, `${x.group} 組（${x.name}的班）`));
      sel.insertBefore(h('optgroup', { label: '主管的班' }, opts), other);
    }).catch(() => {});
    return sel;
  }
  // 學員登入／註冊：兩種模式。「已有帳號」只要輸入姓名；「第一次使用，註冊」要姓名＋組別。
  // 同名不能重複註冊（伺服器擋），所以同一個名字不會出現不同組別。
  function learnerAuthForm({ prefix, label, onDone, cancel }) {
    let mode = 'login';
    const wrap = h('div', { class: 'auth-wrap' });
    async function render() {
      const reg = mode === 'register';
      const name = h('input', { id: `${prefix}-name`, maxlength: 20, required: true, placeholder: '你的姓名', 'aria-label': '姓名', autocomplete: 'off' });
      const group = reg ? groupSelect(`${prefix}-group`) : null;
      const pin = h('input', { id: `${prefix}-pin`, type: 'password', inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: 4, required: true, placeholder: '4 位數字', 'aria-label': reg ? '設定 4 位數 PIN' : 'PIN', autocomplete: reg ? 'new-password' : 'current-password' });
      const err = h('p', { class: 'sup-err', role: 'alert' });
      const pickBox = h('div', { class: 'auth-pick', hidden: true });
      const modes = h('div', { class: 'auth-modes', role: 'tablist', 'aria-label': '有沒有註冊過' },
        ...[['login', '已有帳號'], ['register', '第一次使用，註冊']].map(([k, t]) => h('button', {
          type: 'button', role: 'tab', id: `${prefix}-mode-${k}`, class: `auth-mode${mode === k ? ' on' : ''}`, 'aria-selected': mode === k ? 'true' : 'false',
          onclick: () => { mode = k; render(); } }, t)));
      const hint = h('p', { class: 'muted small', style: 'margin:0' }, reg
        ? '第一次使用請輸入姓名、選組別（請根據你的主管選擇），並設定一組 4 位數 PIN。下次用姓名＋PIN 就能登入；同一個姓名只能註冊一次。'
        : '已經註冊過的話，輸入姓名和你的 4 位數 PIN 就能登入。舊帳號第一次登入：在 PIN 欄輸入你想用的 4 位數字，就會設定好。忘記 PIN 請主管幫你重設。');
      const submit = h('button', { class: 'btn', type: 'submit', id: `${prefix}-submit` }, reg ? '註冊並開始' : label);
      const form = h('form', { class: 'login-form', 'aria-label': reg ? '學員註冊' : '學員登入' }, modes, hint,
        h('label', null, '姓名 ', name), reg ? h('label', null, '組別 ', group) : null, h('label', null, reg ? '設定 PIN ' : 'PIN ', pin), pickBox, err,
        h('div', { class: 'sup-actions' }, submit, cancel || null));
      async function send(extraGroup) {
        const body = reg ? { action: 'register', name: name.value, group: group.value, pin: pin.value } : { action: 'login', name: name.value, group: extraGroup, pin: pin.value };
        const me = await api('/learners', { method: 'POST', body });
        if (me.choose) {
          // 舊資料裡有同名不同組的人：請他再選自己的組別
          const sel = h('select', { id: `${prefix}-pick`, 'aria-label': '你的組別' }, h('option', { value: '', disabled: true, selected: true }, '選擇你的組別'),
            ...me.choose.map((g) => h('option', { value: g }, g === '其他' ? '其他（未分班）' : `${g} 組`)));
          pickBox.hidden = false;
          pickBox.replaceChildren(h('p', { class: 'muted small', style: 'margin:0 0 4px' }, '有不只一位同名的學員，請選你的組別，再按一次登入。'), sel);
          sel.addEventListener('change', () => { submit.click(); });
          return null;
        }
        return me;
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault(); err.textContent = '';
        if (reg && !group.value) { err.textContent = '請選擇組別。'; return; }
        submit.disabled = true;
        try {
          const picked = pickBox.hidden ? undefined : (pickBox.querySelector('select') || {}).value || undefined;
          const me = await send(picked);
          if (me) { onDone(me); return; }
        } catch (ex) { err.textContent = ex.message; }
        submit.disabled = false;
      });
      wrap.replaceChildren(form);
    }
    render();
    return wrap;
  }
  function learnerCard() {
    const l = getLearner();
    if (l) {
      return h('div', { class: 'learner-bar' },
        h('span', null, '👤 學員：', h('strong', null, l.name), l.group ? `（${l.group}）` : '', l.className ? h('span', { class: 'chip kind', style: 'margin-left:8px' }, `${l.className} 的班`) : null),
        h('span', null, h('a', { class: 'btn small ghost dark', href: '#/me' }, '我的成績'), ' ',
          h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => { localStorage.removeItem('drill.learner'); localStorage.removeItem(LS_KEY); route(); } }, '切換學員')));
    }
    return h('div', { class: 'learner-form' },
      h('strong', null, '先告訴我你是誰'),
      h('p', { class: 'muted small', style: 'margin:2px 0 8px' }, '成績會記在你的名下，主管可以看到每位學員的練習成果。資料只存在這台電腦，沒有密碼。'),
      learnerAuthForm({ prefix: 'learner', label: '登入並開始練習', onDone: (me) => {
        localStorage.setItem('drill.learner', JSON.stringify(me));
        localStorage.removeItem(LS_KEY);
        route();
      } }));
  }

  async function renderSelect(seq) {
    const [cases, intel] = await Promise.all([api('/cases'), api('/threat-intel').catch(() => null)]);
    const last = localStorage.getItem(LS_KEY);
    let resume = null;
    if (last) {
      try {
        const s = await api(`/sessions/${last}`);
        if (s.public) throw new Error('public');
        resume = h('div', { class: 'resume' },
          h('span', null, `你有一個${s.status === 'finished' ? '已結案' : '進行中'}的演練（${s.caseLabel}${s.branchOf ? '・重練分支' : ''}）。`),
          h('span', null,
            h('button', { class: 'btn small', type: 'button', onclick: () => go(`#/s/${s.id}`) }, s.status === 'finished' ? '查看結果' : '繼續演練'), ' ',
            h('button', { class: 'btn small ghost dark', type: 'button', onclick: restart }, '重新開始')));
      } catch { localStorage.removeItem(LS_KEY); }
    }
    if (seq !== routeSeq) return;
    clear($app);
    // 個案練習：所有固定情境合成一個入口，先照官方受害排行的順序挑第一個；進去後用上方「題型」下拉選單換任何情境。
    const byId = new Map(cases.map((c) => [c.id, c]));
    const ordered = [];
    if (intel) for (const g of intel.groups) for (const id of g.caseIds) { const c = byId.get(id); if (c && !ordered.includes(c)) ordered.push(c); }
    for (const c of cases) if (!ordered.includes(c)) ordered.push(c);
    const first = ordered[0];
    const groupTitles = intel ? intel.groups.filter((g) => g.caseIds.some((id) => byId.has(id))).map((g) => g.title) : [];
    const caseMode = h('button', { class: 'case-card mode-card', type: 'button', id: 'case-start', disabled: first ? null : true,
      onclick: () => first && startCase(first.id, 'calm', null, true) },
      h('div', { class: 'tag' }, '個案練習模式'),
      h('strong', null, `📚 個案練習：${cases.length} 個固定情境，挑一個練`),
      h('p', null, groupTitles.length ? `涵蓋${groupTitles.join('、')}等。每個情境都可能混有正常業務或資訊不足的客人，靠提問判斷，不是每個都是詐騙。` : '每個情境都可能混有正常業務或資訊不足的客人，靠提問判斷，不是每個都是詐騙。'),
      h('p', { class: 'muted small' }, '進入後，用對話頁上方的下拉選單切換情境、客戶狀態與語言（客戶說英文時，要用英文問）。'),
      h('span', { class: 'go' }, '開始個案練習 →'));
    const randomMode = h('button', { class: 'case-card random-card mode-card', type: 'button', id: 'random-start', onclick: () => startCase('RANDOM', 'random', null, true) },
      h('div', { class: 'tag' }, '隨機模式'),
      h('strong', null, '🎲 隨機客戶：這位客人可能被騙，也可能完全正常'),
      h('p', null, '系統隨機抽出客戶的年齡層、當下情緒和案情。年輕人、中年人與長者碰到同一種詐騙，反應不一樣：有人深信不疑、要換個角度再問，有人一被點到就醒。進行中看不到案情，結案才揭曉。'),
      h('span', { class: 'go' }, '開始隨機演練 →'));
    put(h('div', { class: 'page' },
      resume,
      learnerCard(),
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'eyebrow' }, 'Simulation Lab'),
        h('h1', null, '以真實事件模擬，讓華南銀行成為銀行反詐重鎮。'),
        h('p', null, 'ShieldLab 是受控式 AI 防詐組織學習平台。從案例演練的逐字證據找出能力缺口，再由主管覆核新教材並安排再練。')),
      h('section', { class: 'section how-to-play', id: 'how-to-play' },
        h('h2', null, '怎麼玩'),
        h('div', { class: 'steps' },
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '💬'), h('b', null, '自然發問'), h('p', null, '詢問匯款的對象、原因、背景；以及手邊相關資料。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '📊'), h('b', null, '資訊欄參考'), h('p', null, '右側會記錄你取得的資訊，標示是「客戶自述」、「客戶已提供證據」，還是「客戶無證據」。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '⏱️'), h('b', null, '留意櫃台壓力'), h('p', null, '模擬實際銀行排隊情形，客戶耐心值會由 100 遞減，問題太模糊就減得越快；若對話完成有效率，則會獲得額外加分。')),
          h('div', { class: 'step' }, h('div', { class: 'ico' }, '⚖️'), h('b', null, '做出判斷'), h('p', null, '獲得全部重要資訊後決定如何處置，系統將根據完成度給分。'))),
        h('h3', { class: 'actions3-title' }, '處置方式'),
        h('p', { class: 'muted small', style: 'margin:0' }, '問完之後，從下面三種處置選一種結案，並寫下理由。'),
        h('div', { class: 'actions3' },
          h('div', { class: 'act-continue' }, h('b', null, '✅ 繼續辦理'), '資訊足夠、沒有疑點，讓客戶完成這筆匯款。'),
          h('div', { class: 'act-pause' }, h('b', null, '⏸ 待審查'), '先暫緩辦理，並寫下要審查什麼（收款人、用途、文件…）。'),
          h('div', { class: 'act-police' }, h('b', null, '🚓 請警方協助'), '發現具體的詐騙跡象，報請警方協助，並寫下原因。'))),
      h('div', { class: 'exercise-head' }, h('h2', null, '選擇練習模式')),
      h('div', { class: 'mode-grid' }, caseMode, randomMode),
      h('p', { class: 'muted small', style: 'margin:4px 0 0' }, '想看最新的詐騙統計與近期新型手法？到 ', h('a', { href: '#/intel' }, '防詐情報'), '。'),
      h('p', { class: 'muted small', style: 'margin-top:18px' }, '本系統所有人物、單據與情境均為虛構，僅供防詐教育訓練。')));
  }

  // ───────── 民眾版防詐情報：只有近期新型手法；點進去看怎麼防範 ─────────
  const bullets = (list, cls = 'pub-tips') => h('ul', { class: cls }, list.map((t) => h('li', null, t)));
  const steps = (list) => h('ol', { class: 'guide-steps' }, list.map((t) => h('li', null, t)));

  // 求助與通報管道（電話、網址都來自官方公開資訊；沒有的就不寫）
  const HELP_GROUPS = [
    { id: 'urgent', title: '已經匯款，或正在被逼著匯款', tone: 'urgent', items: [
      { name: '110 報警', how: '撥 110，或到最近的警察局、派出所', use: '已經匯款、被威脅，或有人要上門收錢、收提款卡。到派出所做筆錄，才算正式報案。', tel: '110' },
      { name: '你的銀行或郵局客服', how: '用金融卡背面或官網上的電話，不要回撥簡訊裡的號碼', use: '請對方協助通報警示帳戶、攔阻款項、停卡或凍結網銀。越快打，攔下來的機會越大。' },
      { name: '165 反詐騙諮詢專線', how: '撥 165（24 小時）', use: '不確定是不是被騙、不知道下一步要做什麼，先問專人。', tel: '165' },
    ] },
    { id: 'report', title: '想檢舉詐騙、問清楚是不是詐騙', tone: '', items: [
      { name: '165 全民防騙網', how: '165.npa.gov.tw', use: '網站有「我要檢舉」，可以附上截圖檢舉詐騙訊息、網站、廣告；也能查詢可疑的 LINE ID 或網址。', url: 'https://165.npa.gov.tw' },
      { name: '165 防騙宣導 LINE 官方帳號', how: 'LINE 搜尋「165」，或搜尋 ID：@tw165', use: '收最新的防詐宣導與提醒。', },
      { name: '165 反詐騙宣導臉書', how: 'facebook.com/165bear', use: '每週公布的詐騙手法與可疑網站。', url: 'https://www.facebook.com/165bear' },
      { name: '警政服務 App', how: 'App Store 或 Google Play 搜尋「警政服務」', use: '手機上查詢、報案與檢舉的入口。' },
    ] },
    { id: 'case', title: '遇到特定狀況時', tone: '', items: [
      { name: 'LINE 帳號被盜用', how: 'contact.line.me（LINE 客服）', use: '填「問題反映表」向 LINE 公司通報、取回帳號。同時告知親友「這陣子的借錢訊息不是我」。', url: 'https://contact.line.me' },
      { name: '網購被騙、一頁式廣告、貨到付款', how: '撥 1950 全國消費者服務專線', use: '上班時間可轉接各縣市消費者服務中心，詢問申訴與調解。超商取貨付款的，也可向取貨的超商客服立案。', tel: '1950' },
      { name: '假冒郵局的電話或簡訊', how: '撥 0800-700-365（手機：04-2354-2030）', use: '向中華郵政客服確認通知是不是真的。郵局不會打電話要你提供身分證、帳戶等資料。' },
    ] },
    { id: 'support', title: '被騙之後，需要有人陪你或幫忙', tone: '', items: [
      { name: '1925 安心專線', how: '撥 1925（24 小時）', use: '心情很差、睡不著，想找人聊聊。受騙不代表你不夠聰明。', tel: '1925' },
      { name: '1957 福利諮詢專線', how: '撥 1957', use: '被騙後生活出現困難，詢問可以申請的社會救助。', tel: '1957' },
      { name: '法律扶助基金會', how: '撥 412-8518 轉 2', use: '想了解怎麼走法律程序、請求扶助。' },
    ] },
  ];

  function helpChannels() {
    const item = (c) => h('div', { class: 'help-item' },
      h('strong', null, c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.name + ' ↗') : c.name),
      h('span', { class: 'help-how' }, c.tel ? h('a', { href: `tel:${c.tel}` }, c.how) : c.how),
      h('span', { class: 'muted small' }, c.use));
    return h('section', { class: 'section help-channels', id: 'help-channels', 'aria-label': '求助與通報管道' },
      h('div', { class: 'panel-head' }, h('h2', null, '求助與通報管道'), h('span', { class: 'muted small' }, '依你現在的狀況挑一個')),
      h('div', { class: 'card help-warn' }, h('strong', null, '小心假的 165：'),
        ' 如果對方要你「不要掛電話，直接按 165 查證」，那通電話就是詐騙。請先自己掛斷，再重新撥打 165。'),
      h('div', { class: 'help-grid' }, HELP_GROUPS.map((g) => h('article', { class: `card help-group ${g.tone}`, 'data-group': g.id },
        h('h3', null, g.title), g.items.map(item)))),
      h('p', { class: 'muted small' }, '專線電話以官方公開資訊為準；上班時間才有人接的專線（如 1950）請在上班時間撥打。'));
  }

  async function renderPublicIntel(seq) {
    const intel = await api('/threat-intel');
    if (seq !== routeSeq) return;
    clear($app);
    const card = (it) => h('article', { class: `feed-item${it.date === intel.today ? ' today' : ''}`, 'data-id': it.id },
      h('div', { class: 'feed-top' },
        h('span', { class: 'chip kind' }, it.date === intel.today ? `今日 ${it.date}` : it.date),
        it.type ? h('span', { class: 'chip key' }, it.type) : null,
        h('span', { class: `chip ${it.sourceKind === 'news' ? 'weak' : 'fit'}` }, it.sourceKind === 'news' ? '新聞來源' : '官方來源')),
      h('strong', null, it.title),
      h('p', { class: 'muted small feed-sum' }, it.summary),
      h('div', { class: 'feed-act' },
        h('a', { class: 'small', href: it.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, listSourceLabel(it)),
        h('a', { class: 'btn small accent', href: `#/intel/${it.id}`, 'data-detail': it.id }, '怎麼防範 →')));
    const shown = intel.feed.slice(0, 6);
    const rest = intel.feed.slice(6);
    const todayCount = intel.feed.filter((i) => i.date === intel.today).length;
    put(h('div', { class: 'page pub-intel' },
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'eyebrow' }, 'Daily Scam Alerts'),
        h('h1', null, '防詐情報：近期新型手法'),
        h('p', null, '最近流行的詐騙手法。點進去可以看這類手法怎麼運作、哪些人容易上當、怎麼預防，萬一不幸遇到又該怎麼辦。')),
      h('section', { class: 'section feed-panel', 'aria-label': '近期新型手法' },
        h('div', { class: 'panel-head' },
          h('h2', null, '近期新型手法', h('span', { class: 'count' }, todayCount ? `今日新增 ${todayCount}` : `共 ${intel.feed.length} 則`)),
          h('span', { class: 'muted small' }, `最近收錄 ${intel.feed[0]?.date || intel.today}`)),
        h('div', { class: 'feed-grid' }, shown.map(card)),
        rest.length ? h('details', { class: 'feed-more' }, h('summary', null, `更早的 ${rest.length} 則`), h('div', { class: 'feed-grid' }, rest.map(card))) : null),
      h('div', { class: 'card pub-hotline' }, h('strong', null, '遇到可疑訊息或電話，先撥 165 反詐騙諮詢專線（24 小時）。'), h('span', { class: 'muted small' }, ' 不確定時先掛電話，自己查證。')),
      helpChannels(),
      h('p', { class: 'muted small', style: 'margin-top:14px' }, '本頁整理自官方與主要新聞來源，人物與情境均為匿名摘要，僅供防詐教育。')));
  }

  const listSourceLabel = (it) => (isSiteHome(it.sourceUrl) ? `${it.period ? `${it.period}・` : ''}官方網站首頁 ↗` : (it.period ? `${it.period} ↗` : '查看來源 ↗'));
  const isSiteHome = (url) => { try { return new URL(url).pathname.replace(/\/+$/, '') === ''; } catch { return false; } };
  const sourceLabel = (item) => {
    const home = isSiteHome(item.sourceUrl);
    const base = home ? '前往官方網站首頁' : '看原始來源';
    return item.period ? `${item.period}・${base} ↗` : `${base} ↗`;
  };
  async function renderIntelDetail(seq, id) {
    const data = await api(`/public/threat/${encodeURIComponent(id)}`);
    if (seq !== routeSeq) return;
    clear($app);
    const { item, guide: g } = data;
    const sec = (title, ...body) => h('section', { class: 'card guide-sec' }, h('h2', null, title), ...body);
    put(h('div', { class: 'page guide-page' },
      h('a', { class: 'btn ghost dark small', href: '#/intel', id: 'guide-back' }, '← 回防詐情報'),
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'feed-top' },
          h('span', { class: 'chip kind' }, item.date),
          h('span', { class: 'chip key' }, g.name),
          h('span', { class: `chip ${item.sourceKind === 'news' ? 'weak' : 'fit'}` }, item.sourceKind === 'news' ? '新聞來源' : '官方來源')),
        h('h1', null, item.title),
        h('p', null, item.summary),
        h('a', { class: 'small', href: item.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, sourceLabel(item)),
        isSiteHome(item.sourceUrl) ? h('p', { class: 'muted small', style: 'margin:4px 0 0' }, '這個連結是官方網站首頁，不是這一則的單篇文章；案例內容整理自該站公布的案例，細節請在站內查找。') : null),
      h('div', { class: 'card guide-key', id: 'guide-key' }, h('span', { class: 'tag' }, '一句話重點'), h('strong', null, g.oneLine),
        g.caseNote ? h('p', { class: 'muted' }, h('b', null, '這則案例：'), g.caseNote) : null),
      h('p', { class: 'muted small guide-scope', id: 'guide-scope' }, `下面的運作方式、警訊、預防與求助，是「${g.name}」這一大類手法的通用整理，不一定每一項都出現在上面這則案例；本案的事實以「這則案例」那段為準。`),
      sec('這種手法是怎麼運作的（同類手法的一般流程）', steps(g.how)),
      sec('常見警訊，出現就先停下來', bullets(g.signs)),
      sec('哪些人比較容易上當', h('div', { class: 'guide-who' }, g.who.map((w) => h('div', { class: 'guide-who-item' }, h('strong', null, w.who), h('span', { class: 'muted small' }, w.why))))),
      sec('怎麼預防', bullets(g.prevent)),
      h('section', { class: 'card guide-sec guide-urgent', id: 'guide-urgent' },
        h('h2', null, '萬一不幸發生了，怎麼辦？'),
        h('h3', null, '馬上做（越快越好）'), steps(g.urgent),
        h('h3', null, '接下來'), bullets(g.next),
        h('h3', null, '保存這些證據，不要刪除'), bullets(g.help.evidence),
        h('p', { class: 'muted' }, g.help.reminder)),
      sec('可以向誰求助', h('div', { class: 'guide-help' }, g.help.contacts.map((c) => h('div', { class: 'guide-help-item' },
        h('strong', null, c.name), h('span', { class: 'guide-how' }, c.how), h('span', { class: 'muted small' }, c.use))))),
      sec('給家人與朋友的小提醒', bullets(g.family),
        g.myth ? h('div', { class: 'guide-myth' }, h('span', { class: 'tag' }, '常見迷思'), h('strong', null, g.myth.myth), h('span', null, g.myth.fact)) : null),
      role() === 'public' && g.experience ? h('div', { class: 'work-actions' },
        h('a', { class: 'btn', href: `#/public/${g.experience.id}`, id: 'guide-try' }, `親身體驗一次：${g.experience.title}`)) : null,
      h('p', { class: 'muted small' }, '以上是教育用的整理，不是法律意見。實際處理請以 165、警察機關與你的銀行的指示為準。')));
  }

  // 防詐情報：官方統計、近期新型手法，以及依官方排行分組的手法分類（每類可直接練習）。
  async function renderIntel(seq, itemId) {
    if (itemId) { await renderIntelDetail(seq, itemId); return; }
    if (role() === 'public') { await renderPublicIntel(seq); return; }
    const [cases, intel] = await Promise.all([api('/cases'), api('/threat-intel').catch(() => null)]);
    if (seq !== routeSeq) return;
    clear($app);
    const byId = new Map(cases.map((c) => [c.id, c]));
    const todayCount = intel ? intel.feed.filter((i) => i.date === intel.today).length : 0;
    const published = intel ? intel.feed.filter((i) => i.draft && i.draft.status === 'published').length : 0;
    const groupCards = intel ? intel.groups.map((g) => {
      const list = g.caseIds.map((id) => byId.get(id)).filter(Boolean);
      if (!list.length) return null;
      return h('article', { class: 'intel-group' },
        h('h3', null, g.title),
        h('div', { class: 'rank-chips' }, g.ranks.map((r) => h('span', { class: 'chip kind' }, /非官方/.test(r) ? r : `官方 ${r}`))),
        h('p', { class: 'muted small' }, g.blurb),
        h('button', { class: 'btn small', type: 'button', onclick: () => startCase(list[0].id, 'calm', null, true) }, `練習這一類（${list.length} 個情境）→`));
    }).filter(Boolean) : [];
    put(h('div', { class: 'page' },
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'eyebrow' }, 'Threat Intelligence'),
        h('h1', null, '防詐情報'),
        h('p', null, '官方受害統計與近期新型手法。先看詐騙集團最近在做什麼，再回到「情境演練」練習怎麼問。')),
      intel ? h('div', { class: 'intel-kpis' },
        h('span', { class: 'chip kind' }, `統計收錄日 ${(intel.stats && intel.stats.source.retrievedAt) || intel.source.retrievedAt}`),
        h('span', { class: 'chip key' }, todayCount ? `今日新增 ${todayCount} 則` : `共 ${intel.feed.length} 則新型手法`),
        h('span', { class: 'chip fit' }, `已轉成演練 ${published} 則`)) : null,
      intel ? statsPanel(intel.stats) : h('div', { class: 'card' }, '目前取不到官方統計。'),
      intel ? feedPanel(intel) : null,
      groupCards.length ? h('section', { class: 'section', 'aria-label': '手法分類' },
        h('div', { class: 'panel-head' }, h('h2', null, '手法分類與對應演練')),
        h('p', { class: 'muted small', style: 'margin:-6px 0 12px' }, '依官方受害排行分組。每一類都可能混有正常業務或資訊不足的情境，靠提問判斷，不是每個都是詐騙。'),
        h('div', { class: 'intel-groups' }, groupCards)) : null,
      h('p', { class: 'muted small', style: 'margin-top:18px' }, '本系統所有人物、單據與情境均為虛構，僅供防詐教育訓練。')));
  }

  // ───────── 身分與導覽列：民眾（未登入）／學員／主管 ─────────
  // 民眾：民眾體驗（登入前的首頁）、防詐情報；學員多「情境演練」「我的成績」「教材工作臺」；主管多班級與教材審核相關頁面。
  // 主管身分存在這個分頁（sessionStorage，關閉分頁就登出）；學員身分記在這台電腦（localStorage）。
  function role() {
    const r = sessionStorage.getItem('sl.role');
    if (r === 'supervisor' && getSup()) return 'supervisor';
    if (r === 'learner' && getLearner()) return 'learner';
    if (!r && getLearner()) return 'learner';
    return 'public';
  }
  const ALL_ROLES = ['public', 'learner', 'supervisor'];
  const NAV = [
    ['#/public', '民眾體驗', ['public']], ['#/intel', '防詐情報', ALL_ROLES],
    ['#/', '情境演練', ['learner']], ['#/me', '我的成績', ['learner']],
    ['#/team', '學員成果', ['supervisor']], ['#/growth', '能力成長', ['supervisor']], ['#/effect', '成效估算', ['supervisor']], ['#/report', '班級週報', ['supervisor']],
    ['#/organization', '組織能力', ['supervisor']],
    ['#/learning', '教材工作臺', ['learner', 'supervisor']],
  ];
  const ROLE_NAME = { public: '民眾', learner: '學員', supervisor: '主管' };
  const NEED = { me: ['learner'], team: ['supervisor'], effect: ['supervisor'], growth: ['supervisor'], report: ['supervisor'], organization: ['supervisor'], learning: ['learner', 'supervisor'] };
  function renderNav() {
    const r = role();
    const wrap = document.querySelector('.work-nav .wrap');
    if (!wrap) return;
    for (const a of [...wrap.querySelectorAll('a')]) a.remove();
    const tail = wrap.querySelector('span');
    for (const [href, label, roles] of NAV) {
      if (!roles.includes(r)) continue;
      const a = h('a', { href }, label);
      if (tail) wrap.insertBefore(a, tail); else wrap.append(a);
    }
  }
  function logout() {
    const r = role();
    if (r === 'learner') { localStorage.removeItem('drill.learner'); localStorage.removeItem(LS_KEY); }
    if (r === 'supervisor') supLogout();
    sessionStorage.removeItem('sl.role');
    refreshChrome();
    go('#/public');
  }
  function renderAuth() {
    const box = document.getElementById('auth-box');
    if (!box) return;
    clear(box);
    const r = role();
    const restartBtn = document.getElementById('restart-btn');
    if (restartBtn) restartBtn.hidden = r === 'supervisor';
    if (r === 'public') { box.append(h('button', { class: 'btn accent small', type: 'button', id: 'login-btn', onclick: () => openLogin('learner') }, '主管/學員登入')); return; }
    box.append(h('button', { class: 'btn ghost small', type: 'button', id: 'logout-btn', onclick: logout }, '登出'));
  }
  function refreshChrome() { renderNav(); renderAuth(); }

  function openLogin(initialTab = 'learner') {
    if (document.querySelector('.sup-overlay')) return;
    let tab = initialTab;
    const overlay = h('div', { class: 'sup-overlay' });
    const body = h('div', { class: 'login-body' });
    const tabs = h('div', { class: 'login-tabs', role: 'tablist' });
    const close = () => overlay.remove();
    const done = (to) => { close(); refreshChrome(); go(to); if (location.hash === to) route(); };
    async function learnerPane() {
      return learnerAuthForm({ prefix: 'login', label: '以學員身分登入', cancel: h('button', { class: 'btn ghost dark', type: 'button', onclick: close }, '取消'), onDone: (me) => {
        localStorage.setItem('drill.learner', JSON.stringify(me));
        localStorage.removeItem(LS_KEY);
        supLogout();
        sessionStorage.setItem('sl.role', 'learner');
        done('#/');
      } });
    }
    async function supervisorPane() {
      let info;
      try { info = await (await fetch('/api/supervisors')).json(); } catch { return h('p', { class: 'sup-err' }, '無法取得主管名單。'); }
      const prev = getSup();
      const select = h('select', { 'aria-label': '主管', id: 'login-sup' }, info.supervisors.map((x) => h('option', { value: x.id, selected: prev && prev.id === x.id ? true : null }, x.admin ? `${x.name}（管理員）` : x.name)));
      const pin = h('input', { type: 'password', id: 'login-pin', autocomplete: 'off', placeholder: '主管 PIN', 'aria-label': '主管 PIN' });
      const err = h('p', { class: 'sup-err', role: 'alert' });
      const form = h('form', { class: 'login-form', 'aria-label': '主管登入' },
        h('p', { class: 'muted small', style: 'margin:0' }, '查看本班學員學習成果。'),
        h('label', null, '我是 ', select), info.pinRequired ? h('label', null, 'PIN ', pin) : null, err,
        h('div', { class: 'sup-actions' }, h('button', { class: 'btn', type: 'submit' }, '以主管身分登入'), h('button', { class: 'btn ghost dark', type: 'button', onclick: close }, '取消')));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (info.pinRequired && !/^[\x21-\x7e]+$/.test(pin.value.trim())) { err.textContent = 'PIN 只能用英文字母、數字和半形符號（不能有中文或空白）。'; pin.focus(); return; }
        const headers = { 'x-supervisor': select.value };
        if (info.pinRequired) headers['x-supervisor-pin'] = pin.value.trim();
        try {
          const r = await fetch('/api/supervisor/me', { headers });
          const me = await r.json().catch(() => ({}));
          if (!r.ok) { err.textContent = r.status === 401 ? 'PIN 不正確。' : (me.error || `登入失敗（${r.status}）`); pin.value = ''; pin.focus(); return; }
          sessionStorage.setItem('sl.sup', JSON.stringify({ id: me.id, name: me.name, admin: me.admin }));
          if (info.pinRequired) sessionStorage.setItem('sl.pin', pin.value.trim()); else sessionStorage.removeItem('sl.pin');
          sessionStorage.setItem('sl.role', 'supervisor');
          done('#/team');
        } catch { err.textContent = '連線失敗，請再試一次。'; }
      });
      if (info.pinRequired) setTimeout(() => pin.focus(), 0);
      return form;
    }
    async function show(next) {
      tab = next;
      clear(tabs);
      for (const [key, label] of [['learner', '我是學員'], ['supervisor', '我是主管']]) {
        tabs.append(h('button', { type: 'button', role: 'tab', class: `login-tab${tab === key ? ' on' : ''}`, 'aria-selected': tab === key ? 'true' : 'false', id: `login-tab-${key}`, onclick: () => show(key) }, label));
      }
      clear(body);
      body.append(await (tab === 'learner' ? learnerPane() : supervisorPane()));
    }
    overlay.append(h('div', { class: 'sup-card login-card', role: 'dialog', 'aria-label': '登入' },
      h('h2', null, '登入'), h('p', { class: 'muted small', style: 'margin:0' }, '不登入也能看「防詐情報」和「民眾體驗」。'), tabs, body));
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.body.append(overlay);
    show(tab);
  }

  // 沒登入或身分不符時顯示，不會偷偷導走：講清楚需要什麼身分
  function renderGate(need) {
    const names = need.map((x) => ROLE_NAME[x]).join('或');
    clear($app);
    put(h('div', { class: 'page' },
      h('div', { class: 'card gate' },
        h('h2', null, `這個頁面要用${names}身分登入`),
        h('p', { class: 'muted' }, role() === 'public' ? '右上角可以登入。不登入也能使用「防詐情報」和「民眾體驗」。' : `你目前是${ROLE_NAME[role()]}身分，這個頁面不開放。請先登出，再用${names}身分登入。`),
        h('div', { class: 'work-actions' },
          h('button', { class: 'btn', type: 'button', id: 'gate-login', onclick: () => openLogin(need.includes('learner') ? 'learner' : 'supervisor') }, `用${names}身分登入`),
          h('a', { class: 'btn ghost dark', href: '#/intel' }, '先看防詐情報')))));
  }

  // ───────── 民眾體驗（不需要登入）─────────
  let publicDataP = null;
  const loadPublic = () => { publicDataP = publicDataP || api('/public/scenarios'); publicDataP.catch(() => { publicDataP = null; }); return publicDataP; };
  async function startPublic(caseId) {
    if (starting) return;
    starting = true;
    try {
      const s = await api('/public/sessions', { method: 'POST', body: { caseId } });
      localStorage.setItem(LS_KEY, s.id);
      go(`#/s/${s.id}`);
    } catch (e) { toast(e.message); } finally { starting = false; }
  }
  const tipList = (tips) => h('ul', { class: 'pub-tips' }, tips.map((t) => h('li', null, t)));
  const VERDICT = { good: ['✅ 很好', 'good'], ok: ['⚠️ 還可以更小心', 'ok'], bad: ['❌ 這樣有風險', 'bad'] };
  const POINTS = { good: 2, ok: 1, bad: 0 };

  function storyView(data, sc) {
    let i = 0; let score = 0; const picks = [];
    const root = h('div', { class: 'page pub-story' });
    const max = sc.steps.length * 2;
    function head(extra) {
      return h('section', { class: 'workspace-title' }, h('div', { class: 'eyebrow' }, `情境劇情・${sc.tag}`), h('h1', null, sc.title), extra || h('p', null, sc.blurb));
    }
    function stepScreen() {
      const st = sc.steps[i];
      clear(root);
      const fb = h('div', { class: 'pub-fb', hidden: true, role: 'status' });
      const next = h('button', { class: 'btn', type: 'button', hidden: true, id: 'pub-next', onclick: () => { i += 1; if (i < sc.steps.length) stepScreen(); else endScreen(); } }, i === sc.steps.length - 1 ? '看結果與防範重點' : '下一步');
      const opts = st.options.map((o, k) => h('button', { class: 'pub-opt', type: 'button', 'data-verdict': o.verdict, onclick: (ev) => {
        if (picks[i] !== undefined) return;
        picks[i] = k; score += POINTS[o.verdict];
        const [label, cls] = VERDICT[o.verdict];
        for (const b of root.querySelectorAll('.pub-opt')) { b.disabled = true; b.classList.toggle('picked', b === ev.currentTarget); }
        fb.hidden = false; fb.className = `pub-fb ${cls}`; fb.replaceChildren(h('strong', null, label), h('p', null, o.feedback));
        next.hidden = false; next.focus();
      } }, o.text));
      // 動畫舞台（pubstage.js）：角色依序說話；題目與選項等台詞演完才淡入（選項本來就在畫面結構裡，不會卡住）
      const stage = window.PubStage ? window.PubStage.build({ setting: st.setting || sc.setting, actors: sc.actors, scene: st.scene }) : null;
      const waitStyle = `--ps-wait:${stage ? stage.wait.toFixed(2) : 0}s`;
      root.append(head(h('p', { class: 'muted' }, `第 ${i + 1} / ${sc.steps.length} 步`)),
        stage ? stage.el : h('div', { class: 'pub-scene card' }, st.scene.map((m) => h('div', { class: `pub-msg ${m.who === '情境' ? 'narr' : 'them'}` }, m.who === '情境' ? null : h('b', null, `${m.who}：`), m.text))),
        h('h2', { class: 'pub-ask pub-reveal', style: waitStyle }, st.ask), h('div', { class: 'pub-opts pub-reveal', style: waitStyle }, opts), fb, h('div', { class: 'work-actions' }, next,
          h('a', { class: 'btn ghost dark', href: '#/public' }, '離開')));
    }
    // 被騙危險指數：依這次每一步的選擇估算（選「很好」不扣、「還可以更小心」扣一半、「有風險」全扣），0＝警覺心很高、100＝每一步都有風險。
    // 只是教育用的估算，不代表真的會被騙，也不是正式評量。
    const DANGER_LEVELS = [
      { max: 20, name: '低', cls: 'lv1', say: '多數關鍵時刻你都停得下來，繼續保持。' },
      { max: 50, name: '中等', cls: 'lv2', say: '有些地方做得不錯，也有幾步可以更小心。' },
      { max: 75, name: '偏高', cls: 'lv3', say: '好幾個關鍵時刻容易被帶著走，下面的警訊值得多看幾遍。' },
      { max: 100, name: '高', cls: 'lv4', say: '這種手法很會讓人一步步陷進去，不是你不夠聰明，看看下面的警訊就好。' },
    ];
    const dangerOf = (sc_, mx) => Math.round((1 - sc_ / mx) * 100);
    function dangerCard() {
      const danger = dangerOf(score, max);
      const lv = DANGER_LEVELS.find((l) => danger <= l.max);
      const tally = { good: 0, ok: 0, bad: 0 };
      sc.steps.forEach((st, k) => { const o = st.options[picks[k]]; if (o) tally[o.verdict] += 1; });
      // 漸層長條由左往右「揭開」：右側的白色遮罩從 100% 縮到 (100 − 指數)%
      const fill = h('i', { style: `width:${reduceMotion ? 100 - danger : 100}%` });
      if (!reduceMotion) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${100 - danger}%`; }));
      return h('div', { class: `pub-danger ${lv.cls}`, id: 'pub-danger', 'data-danger': String(danger) },
        h('div', { class: 'pd-top' },
          h('span', { class: 'pd-cap' }, '被騙危險指數'),
          h('span', { class: 'pd-lv' }, `${lv.name}風險`)),
        h('div', { class: 'pd-num' }, h('b', null, String(danger)), h('small', null, ' / 100')),
        h('div', { class: 'pd-bar', role: 'img', 'aria-label': `被騙危險指數 ${danger}，${lv.name}風險` }, fill, h('span', { class: 'pd-tick', style: `left:${danger}%` })),
        h('div', { class: 'pd-scale' }, h('span', null, '0 警覺心高'), h('span', null, '100 步步中計')),
        h('p', { class: 'pd-say' }, lv.say),
        h('p', { class: 'pd-tally muted small' }, `你的選擇：很好 ${tally.good} 步、還可以更小心 ${tally.ok} 步、有風險 ${tally.bad} 步（共 ${sc.steps.length} 步）。指數 = 把「有風險」算 1、「還可以更小心」算 0.5，除以總步數。`));
    }
    function endScreen() {
      clear(root);
      root.append(head(h('p', { class: 'muted' }, '體驗結束')),
        h('div', { class: 'card pub-result' }, dangerCard(), h('div', { class: 'pub-score' }, `${score} / ${max}`, h('small', { class: 'muted' }, ' 分（很好 2、還可以更小心 1、有風險 0，逐步加總）')),
          h('p', { class: 'muted small' }, '這只是教育用的互動體驗，指數是依你這次的選擇估算，不代表你真的會被騙，也不是正式評量。')),
        h('section', { class: 'section' }, h('h2', null, '這種手法的警訊'), tipList(sc.redFlags)),
        h('section', { class: 'section' }, h('h2', null, '怎麼預防'), tipList(sc.tips)),
        h('div', { class: 'card pub-hotline' }, h('strong', null, `遇到可疑狀況，撥打 ${data.hotline}。`), h('span', { class: 'muted small' }, ' 不確定時先掛電話，自己查證。')),
        h('div', { class: 'work-actions' },
          h('button', { class: 'btn', type: 'button', id: 'pub-again', onclick: () => { i = 0; score = 0; picks.length = 0; stepScreen(); } }, '再玩一次'),
          h('a', { class: 'btn ghost dark', href: '#/public' }, '回民眾體驗')));
      window.scrollTo(0, 0);
    }
    stepScreen();
    return root;
  }

  async function renderPublic(seq, scenarioId) {
    const data = await loadPublic();
    if (seq !== routeSeq) return;
    clear($app);
    if (scenarioId) {
      const sc = data.scenarios.find((x) => x.id === scenarioId);
      if (sc) { put(storyView(data, sc)); return; }
    }
    put(h('div', { class: 'page pub-home' },
      h('section', { class: 'workspace-title work-home' },
        h('div', { class: 'eyebrow' }, 'Public Experience'),
        h('h1', null, '民眾防詐體驗'),
        h('p', null, '不用登入——親身體會詐騙是怎麼一步一步靠近的，也看看銀行櫃員是怎麼在櫃檯幫你擋下來。所有人物與情境都是虛構的。')),
      h('div', { class: 'mode-grid' },
        h('section', { class: 'card pub-card', id: 'pub-story-card' },
          h('div', { class: 'tag' }, '體驗一'), h('h2', null, '🎭 如果是你，會怎麼做？'),
          h('p', null, '你會接收到文字訊息、電話語音，嘗試在與虛擬人物互動過程中找出詐騙的蛛絲馬跡。'),
          h('div', { class: 'pub-list' }, data.scenarios.map((sc) => h('a', { class: 'pub-item', href: `#/public/${sc.id}`, 'data-id': sc.id }, h('strong', null, sc.title), h('span', { class: 'muted small' }, sc.tag))))),
        h('section', { class: 'card pub-card', id: 'pub-teller-card' },
          h('div', { class: 'tag' }, '體驗二'), h('h2', null, '🏦 換你當銀行櫃員'),
          h('p', null, '民眾向你辦理臨櫃轉帳，你負責挖掘潛在詐騙風險。試著成為客戶的最後一道防線。'),
          h('div', { class: 'pub-list' },
            h('button', { class: 'pub-item', type: 'button', id: 'pub-random', onclick: () => startPublic('RANDOM') }, h('strong', null, '🎲 隨機客戶'), h('span', { class: 'muted small' }, '系統隨機抽一位客人')),
            data.tellerCases.map((c) => h('button', { class: 'pub-item', type: 'button', 'data-case': c.id, onclick: () => startPublic(c.id) }, h('strong', null, c.label.replace(/^案例 C\d+：/, '')), h('span', { class: 'muted small' }, '固定情境')))),
          h('p', { class: 'muted small' }, '民眾體驗全程使用固定規則（沒有 AI）模擬客人的回答，不需要登入，也不會記錄成績。櫃員演練是另一個功能，用的是哪種模式會標示在演練頁最上方。'))),
      h('section', { class: 'section' }, h('h2', null, '記住這幾件事'), tipList(data.universalTips),
        h('div', { class: 'card pub-hotline' }, h('strong', null, `${data.hotline}：遇到可疑訊息或電話，先撥 165 問。`))),
      h('p', { class: 'muted small' }, '想了解最近流行的詐騙手法與官方統計，請看 ', h('a', { href: '#/intel' }, '防詐情報'), '。')));
  }

  let starting = false;
  async function startCase(caseId, persona = 'calm', taskId = null, reportByToast = false) {
    if (starting) return;
    const learner = getLearner();
    if (!learner && !taskId) {
      toast('請先在上方輸入你的名字，成績才會記到你名下。');
      const box = document.getElementById('learner-name');
      if (box) { box.scrollIntoView({ block: 'center' }); box.focus(); }
      return;
    }
    starting = true;
    try {
      const s = await api('/sessions', { method: 'POST', body: { caseId, persona, taskId, learnerId: learner ? learner.id : undefined, lang: taskId ? 'zh' : getLang() } });
      localStorage.setItem(LS_KEY, s.id);
      go(`#/s/${s.id}`);
    } catch (e) {
      if (/找不到這位學員/.test(e.message)) { localStorage.removeItem('drill.learner'); route(); }
      if (reportByToast) toast(e.message);
      else throw e;
    } finally { starting = false; }
  }
  const views = window.shieldLabViews({ h, api, go, startCase, getLearner });
  const teamViews = window.shieldTeamViews({ h, api, go, getSup, supLogout, supervisorLogin });

  // 重新開始／選擇下一個情境：只是回到選案頁，不會刪除任何已結案的成績與重練紀錄。
  // 只有「還沒結案」的對話會被放棄（結案前本來就沒有成績）。
  async function restart() {
    const id = (location.hash.match(/^#\/s\/([^/?]+)/) || [])[1] || localStorage.getItem(LS_KEY);
    if (id) {
      let s = null;
      try { s = await api(`/sessions/${id}`); } catch { /* 找不到就當作已經沒有 */ }
      if (s && s.status !== 'finished') {
        if (!confirm('這一場還沒結案，重新開始會放棄目前的對話（已結案的成績不受影響）。確定嗎？')) return;
        try { await api(`/sessions/${s.id}`, { method: 'DELETE' }); }
        catch (error) { if (!/找不到|已結案/.test(error.message)) { toast(error.message); return; } }
      }
    }
    localStorage.removeItem(LS_KEY);
    const home = role() === 'public' ? '#/public' : '#/';
    if (location.hash === home || (home === '#/' && location.hash === '')) route(); else location.hash = home;
  }
  document.getElementById('restart-btn').addEventListener('click', restart);

  // ───────── 對話 ─────────
  function msgEl(role, { id, who, bubble, extra, inherited } = {}) {
    return h('div', { class: `msg ${role}${inherited ? ' inherited' : ''}`, id },
      h('div', { class: 'avatar', 'aria-hidden': 'true' }, role === 'teller' ? '櫃' : '客'),
      who, bubble, extra);
  }

  function turnEl(t, { withFork = false, onFork, isNew = false, mood } = {}) {
    const frag = document.createDocumentFragment();
    frag.append(
      msgEl('teller', {
        id: `turn-${t.id}`, inherited: t.inherited,
        who: h('div', { class: 'who' }, `第 ${t.n} 輪・你（櫃員）`, t.inherited ? h('span', { class: 'chip engine' }, '分支起點前的對話') : null),
        bubble: h('div', { class: 'bubble' }, t.teller),
      }),
      msgEl('customer', {
        id: `reply-${t.id}`, inherited: t.inherited,
        who: h('div', { class: 'who' }, '客戶', engineTag(t) ? h('span', { class: 'chip engine' }, engineTag(t)) : null),
        bubble: customerBubble(t.reply, t.foreign, t.lang, mood),
        extra: [
          t.gained.length ? h('div', { class: `gain${isNew ? ' new' : ''}` }, h('span', { class: 'muted' }, '本輪新取得：'),
            t.gained.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}` }, `${g.key ? '★ ' : ''}${g.title}`))) : null,
          t.mode === 'language' ? h('div', { class: 'nudge' }, h('span', { class: 'nudge-ico' }, '🌐'),
            h('span', null, '這位客戶只聽得懂英文，沒聽懂你這句中文，所以什麼資訊都沒問到，還讓他更不耐煩。請改用英文提問。')) : null,
          t.nudge ? h('div', { class: 'nudge' }, h('span', { class: 'nudge-ico' }, '💡'),
            h('span', null, t.mode === 'clarify' ? '這句話比較模糊，客戶不知道你要問什麼。' : '這句話問到的事，客戶沒辦法回答。', ' 還沒問到的方向：', h('b', null, t.nudge.topic), '。要怎麼問，由你決定。')) : null,
          withFork ? h('div', { class: 'turn-actions' },
            h('button', { class: 'btn small ghost dark', type: 'button', onclick: () => onFork(t) }, '↩ 從這一輪重問')) : null,
        ],
      }));
    return frag;
  }

  // 「不知道怎麼問？」：只列出這個案例「還沒問到的大方向」，不給現成問法——要問什麼、怎麼問，由櫃員自己想。
  // 內容來自尚未取得的項目標題（疑問句，不含案情事實）與各案通用的方向；看提示不影響評分。
  function hintBox(s) {
    const hints = s.hints;
    const stale = !Array.isArray(hints); // 伺服器是舊版（沒重啟）
    const SHOW = 3;
    const body = h('div', { class: 'hint-list' });
    let all = false;
    function paint() {
      const list = all ? hints : hints.slice(0, SHOW);
      // replaceChildren 會把 null 當成文字「null」顯示，所以先濾掉
      body.replaceChildren(...[...list.map((x, i) => h('div', { class: 'hint-item' },
        h('div', { class: 'hint-topic' }, h('b', null, `${i + 1}. ${x.topic}`)))),
      hints.length > SHOW && !all ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => { all = true; paint(); } }, `再看其餘 ${hints.length - SHOW} 個方向`) : null].filter(Boolean));
    }
    if (!stale) paint();
    return h('details', { class: 'hint-box', open: !stale && hints.length ? true : null },
      h('summary', null, '不知道怎麼問？看這些還沒問到的方向'),
      stale ? h('p', { class: 'banner mock' }, '提示需要新版伺服器：請在終端機按 Ctrl+C 後重新執行 npm start。')
        : hints.length ? h('p', { class: 'muted small' }, '這只是大方向，不會給現成問法。請用自己的話問，每次只問一件事。')
          : h('p', { class: 'muted small' }, '這個案例的方向你都問過了，可以提交判斷了。'),
      body);
  }

  function openingEl(s) {
    return msgEl('customer', { who: h('div', { class: 'who' }, '客戶'), bubble: customerBubble(s.opening, s.openingForeign, s.lang, s.persona) });
  }

  const inheritedCount = (s) => s.turns.filter((t) => t.inherited).length;

  // 已取得資訊的資訊欄：只統計「已經取得」的項目，不會透露還有幾項沒問到
  function meterEl(obtained) {
    const c = { corroborated: 0, self_report: 0, no_evidence: 0 };
    obtained.forEach((o) => { c[o.state] += 1; });
    const label = `客戶已提供證據 ${c.corroborated}、客戶自述 ${c.self_report}、客戶無證據 ${c.no_evidence}`;
    return h('div', null,
      h('div', { class: 'meter', role: 'img', 'aria-label': obtained.length ? label : '還沒有資料' },
        ['corroborated', 'self_report', 'no_evidence'].filter((k) => c[k] > 0).map((k) => h('div', { class: `seg ${k}`, style: `flex:${c[k]} 1 0` }))),
      h('div', { class: 'legend' },
        h('span', { class: 'corroborated' }, h('i'), `客戶已提供證據 ${c.corroborated}`),
        h('span', { class: 'self_report' }, h('i'), `客戶自述 ${c.self_report}`),
        h('span', { class: 'no_evidence' }, h('i'), `客戶無證據 ${c.no_evidence}`)));
  }

  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  // 分數算式：判斷＋徽章＋速度
  const scoreFormula = (ev) => `判斷 ${ev.scoreBase} 分${ev.scoreReason ? ` ＋ 理由 ${ev.scoreReason}` : ''}${ev.scoreBonus ? ` ＋ 徽章 ${ev.scoreBonus}` : ''}${ev.scoreSpeed ? ` ＋ 速度 ${ev.scoreSpeed}` : ''}${ev.scorePatience ? ` ＋ 耐心 ${ev.scorePatience}` : ''}${ev.scoreReview ? ` ＋ 顧客心得 ${ev.scoreReview}` : ''}`;
  function speedNote(ev) {
    const sp = ev.speed;
    if (!sp || sp.seconds === null) return '這次沒有計時資料';
    const t = `作答時間 ${mmss(sp.seconds)}`;
    if (sp.eligible) return `${t}，速度分 +${sp.bonus}（越快越高，最多 +${sp.max}）`;
    if (sp.reason === 'fewturns') return `${t}；至少問 ${sp.minTurns} 輪才計速度分`;
    return `${t}；處置要到位（穩健以上）才計速度分`;
  }
  function patienceNote(ev) {
    const ps = ev.patienceScore;
    if (!ps) return '';
    const t = `結案時客戶耐心 ${ps.patience}%`;
    if (ps.eligible) return `${t}，耐心分 +${ps.bonus}（問得精準、不繞圈子，耐心剩得越多越高，最多 +${ps.max}）`;
    if (ps.reason === 'fewturns') return `${t}；至少問 ${ps.minTurns} 輪才計耐心分`;
    return `${t}；處置要到位（穩健以上）才計耐心分`;
  }
  // 作答計時：只是畫面上的跳動時鐘，正式秒數以伺服器紀錄為準（不含系統回覆等待）
  let timerId = null;
  function timerCell(s) {
    const t = s.timer;
    if (!t || s.status !== 'active') return null;
    const offset = t.now - Date.now(); // 伺服器與瀏覽器時鐘的差
    const clock = h('b', null, '0:00');
    const note = h('span', { class: 'muted small' });
    const tick = () => {
      if (!clock.isConnected) { clearInterval(timerId); timerId = null; return; }
      const sec = Math.max(0, Math.round((Date.now() + offset - t.startedAt) / 1000));
      clock.textContent = mmss(sec);
      const bonus = Math.round(t.maxBonus * Math.min(1, Math.max(0, (t.slowSec - sec) / (t.slowSec - t.fastSec))));
      note.textContent = `速度分約 +${bonus}`;
    };
    if (timerId) clearInterval(timerId);
    timerId = setInterval(tick, 1000);
    queueMicrotask(tick);
    return h('div', { class: 'cell', title: `越快完成，最後分數越高（最多 +${t.maxBonus}）。只計你自己思考與輸入的時間；處置到位且至少問 3 輪才計。` },
      h('span', { class: 'lab' }, '⏱ 作答時間'), clock, note);
  }

  function stripEl(s) {
    const p = s.pressure || { patience: 100, queue: 1 };
    const level = p.patience < 35 ? 'bad' : p.patience < 60 ? 'warn' : '';
    return h('div', { class: 'strip', title: '排隊與叫號依時間變化、耐心依你的問法變化，都是情境壓力，不代表案情；結案時剩下的耐心會換成耐心分（最多 +6）。' },
      h('div', { class: 'cell qcell' }, h('span', { class: 'lab' }, '後方排隊'),
        h('span', { class: 'qdots', 'aria-hidden': 'true' }, Array.from({ length: p.queue }, () => h('i'))), h('b', null, `${p.queue} 位`)),
      h('div', { class: 'cell' }, h('span', { class: 'lab' }, '客戶耐心'),
        h('div', { class: `pbar ${level}`, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p.patience), 'aria-label': '客戶耐心' },
          h('i', { style: `width:${p.patience}%` })), h('b', null, `${p.patience}%`)),
      h('div', { class: 'cell' }, h('span', { class: 'lab' }, '對話'), h('b', null, `${s.turns.length} / ${s.maxTurns} 輪`)),
      timerCell(s));
  }

  // 演練中的設定列：題型／客戶狀態／客戶語言（下拉選單）。案例、客戶狀態與語言都是一場開始時就定好的，
  // 所以換設定＝用新設定重新開一場（有對話時先確認）。重練分支與教材任務的設定固定，不顯示。
  let casesCache = null;
  const loadCases = () => { casesCache = casesCache || Promise.all([api('/cases'), api('/threat-intel').catch(() => null)]); casesCache.catch(() => { casesCache = null; }); return casesCache; };
  function drillOptions(s) {
    if (s.status !== 'active' || s.branchOf || s.taskId || s.public) return null;
    const caseSel = h('select', { id: 'opt-case', 'aria-label': '題型', disabled: s.random ? true : null }, h('option', { value: s.caseId }, s.random && s.caseId === 'RANDOM' ? RANDOM_LABEL : s.caseLabel));
    // 隨機客戶：題型與客戶狀態（趕時間／緊張／平緩）一進來就抽好、不能改；只有客戶語言可以換（想換一位就按「再抽一位」）
    const locked = Boolean(s.random);
    const personaSel = h('select', { id: 'opt-persona', 'aria-label': '客戶狀態', disabled: locked ? true : null },
      PERSONAS.filter(([v]) => !locked || v !== 'random').map(([v, l]) => h('option', { value: v, selected: v === s.personaKey ? true : null }, l)));
    const langEntries = [...Object.entries(LANGS), ...(LANGS[s.lang] ? [] : [[s.lang, `${LANG_LABEL[s.lang] || s.lang}（這一場）`]])];
    const langSel = h('select', { id: 'opt-lang', 'aria-label': '客戶語言' },
      langEntries.map(([v, l]) => h('option', { value: v, selected: v === s.lang ? true : null }, l)));
    const all = locked ? [langSel] : [caseSel, personaSel, langSel]; // 鎖住的下拉不參與啟用／停用
    let caseList = [];
    let busy = false;
    const revert = () => { caseSel.value = s.caseId; personaSel.value = s.personaKey; langSel.value = s.lang; syncLang(); };
    // 這個題型目前沒有的語言（沒連上 AI 時，英文只有部分題型有）→ 反灰並註明
    function syncLang() {
      const c = caseList.find((x) => x.id === caseSel.value);
      const randomNoAi = caseSel.value === 'RANDOM' && status && status.mode === 'mock';
      for (const o of langSel.options) {
        const base = LANG_LABEL[o.value] || o.value;
        const missing = Boolean(c) && o.value !== s.lang && !(c.langs || ['zh']).includes(o.value);
        o.disabled = missing;
        o.textContent = missing ? `${base}（此題需連上 AI）`
          : randomNoAi && o.value !== 'zh' ? `${base}（未連 AI：只抽到部分題型）`
            : (o.value === s.lang && !LANGS[s.lang] ? `${base}（這一場）` : base);
      }
    }
    if (locked) syncLang(); // 隨機客戶不需要題型清單
    else loadCases().then(([cases, intel]) => {
      caseList = cases;
      const byId = new Map(cases.map((c) => [c.id, c]));
      const opt = (c) => h('option', { value: c.id, selected: c.id === s.caseId ? true : null }, c.label);
      const used = new Set(); const groups = [];
      for (const g of (intel ? intel.groups : [])) {
        const list = g.caseIds.map((id) => byId.get(id)).filter(Boolean);
        if (!list.length) continue;
        list.forEach((c) => used.add(c.id));
        groups.push(h('optgroup', { label: g.title }, list.map(opt)));
      }
      const rest = cases.filter((c) => !used.has(c.id));
      if (rest.length) groups.push(h('optgroup', { label: intel ? '其他情境' : '情境' }, rest.map(opt)));
      if (s.caseId !== 'RANDOM' && !byId.has(s.caseId)) groups.unshift(h('option', { value: s.caseId, selected: true }, s.caseLabel));
      groups.unshift(h('option', { value: 'RANDOM', selected: s.caseId === 'RANDOM' ? true : null }, RANDOM_LABEL));
      caseSel.replaceChildren(...groups);
      caseSel.value = s.caseId;
      syncLang();
    }).catch(() => { /* 取不到題型清單時，下拉只顯示目前這一題 */ });
    async function apply() {
      if (busy) return;
      const next = locked ? { caseId: 'RANDOM', persona: 'random', lang: langSel.value } : { caseId: caseSel.value, persona: personaSel.value, lang: langSel.value };
      const c = caseList.find((x) => x.id === next.caseId);
      if (c && !(c.langs || ['zh']).includes(next.lang)) { next.lang = 'zh'; toast(`「${c.label}」目前沒有${LANG_LABEL[langSel.value]}版本，改用國語。`); }
      if (next.lang === s.lang && (locked || (next.caseId === s.caseId && next.persona === s.personaKey))) { syncLang(); return; }
      if (s.turns.length > 0 && !confirm(locked ? '換客戶語言會重抽一位客戶、重新開始這一場，目前的對話會被清除。確定嗎？' : '更換設定會用新設定重新開始這一場，目前的對話會被清除。確定嗎？')) { revert(); return; }
      busy = true; all.forEach((x) => { x.disabled = true; });
      try {
        localStorage.setItem('drill.lang', next.lang);
        await startCase(next.caseId, next.persona, null, true);
        if (localStorage.getItem(LS_KEY) !== s.id) { api(`/sessions/${s.id}`, { method: 'DELETE' }).catch(() => {}); return; } // 新的一場已開好，清掉舊的
        revert(); // 沒開成功：留在這一場
      } finally { busy = false; all.forEach((x) => { x.disabled = false; }); }
    }
    // 換到「隨機客戶」時，客戶狀態也一起隨機（之後還是可以手動改）
    caseSel.addEventListener('change', () => { if (caseSel.value === 'RANDOM' && s.caseId !== 'RANDOM') personaSel.value = 'random'; });
    all.forEach((x) => x.addEventListener('change', apply));
    caseSel.addEventListener('change', syncLang);
    const reroll = h('button', { class: 'btn small ghost dark reroll', type: 'button', id: 'opt-reroll', title: '重新抽一位隨機客戶（案情、年齡層、情緒都重抽）' }, '🎲 再抽一位');
    reroll.addEventListener('click', async () => {
      if (busy) return;
      if (s.turns.length > 0 && !confirm('再抽一位會重新開始這一場，目前的對話會被清除。確定嗎？')) return;
      busy = true; all.concat(reroll).forEach((x) => { x.disabled = true; });
      try {
        await startCase('RANDOM', 'random', null, true);
        if (localStorage.getItem(LS_KEY) !== s.id) { api(`/sessions/${s.id}`, { method: 'DELETE' }).catch(() => {}); return; }
      } finally { busy = false; all.concat(reroll).forEach((x) => { x.disabled = false; }); }
    });
    const el = h('div', { class: 'drill-opts', role: 'group', 'aria-label': '演練設定' },
      h('label', null, '題型', caseSel), h('label', null, '客戶狀態', personaSel), h('label', null, '客戶語言', langSel),
      s.random ? reroll : null,
      locked ? h('p', { class: 'opts-note muted small', id: 'opts-locked-note' }, '隨機客戶的題型與客戶狀態在你進來時就抽好了，不能更改；想換一位客戶，按「再抽一位」。') : null);
    el.setBusy = (b) => { all.concat(reroll).forEach((x) => { x.disabled = b || busy; }); };
    return el;
  }

  // 上一次畫的對話：同一場、輪數只多一輪 → 視為增量重畫，只讓新東西動
  let lastChat = { id: null, turns: 0, clues: new Set() };
  function renderChat(s) {
    clear($app);
    const incremental = lastChat.id === s.id && s.turns.length >= lastChat.turns && s.turns.length - lastChat.turns <= 1;
    const prevClues = incremental ? lastChat.clues : new Set();
    lastChat = { id: s.id, turns: s.turns.length, clues: new Set(s.obtained.map((c) => c.title)) };
    const p = s.pressure || { mood: 'calm', moodLabel: '平靜', queue: 1, ticket: 20 };
    // 排隊的人會依「已經等了多久」抱怨：等待秒數用伺服器給的開始時間與時鐘差算（同叫號與排隊的算法）
    const flowOff = s.timer ? s.timer.now - Date.now() : 0;
    const waitSec = () => (s.status === 'active' && s.timer ? Math.max(0, (Date.now() + flowOff - s.timer.startedAt) / 1000) : 0);
    const sceneOpts = { mood: p.mood, queue: p.queue, ticket: p.ticket, patience: p.patience, look: s.look, wait: waitSec(), grumble: s.timer && s.timer.flow ? s.timer.flow.grumbleSec : null };
    const expr = window.Scene.expressionOf(p.mood, p.patience);
    const scene = sceneEl(sceneOpts);
    if (window.Scene.enhance) window.Scene.enhance(scene, { expression: expr, patience: p.patience });
    const moodTag = h('span', { class: `mood-tag ${expr}` }, `客戶看起來：${window.Scene.label(expr)}`);
    const opts = drillOptions(s);

    const log = h('div', { class: 'chat-log', id: 'chat-log', role: 'log', 'aria-label': '對話紀錄' });
    log.append(openingEl(s));
    s.turns.forEach((t, i) => log.append(turnEl(t, { isNew: incremental && i === s.turns.length - 1, mood: s.persona })));

    const input = h('textarea', {
      id: 'q-input', maxlength: '200', rows: '2', 'aria-label': '你要問客戶的話',
      placeholder: s.lang === 'en' ? '這位客戶只聽得懂英文，請用英文提問…（Enter 送出，Shift+Enter 換行）' : '請輸入你要問客戶的話…（Enter 送出，Shift+Enter 換行）',
    });
    const sendBtn = h('button', { class: 'btn accent', type: 'submit' }, '送出提問');
    const counter = h('span', { class: 'muted small' }, `已問 ${s.turns.length - inheritedCount(s)} 輪（可問到 ${s.maxTurns} 輪）`);
    // 語音輸入（櫃員用講的，辨識國語）與自動朗讀客戶；瀏覽器不支援時整列不顯示
    const MIC_ERR = {
      'not-allowed': '瀏覽器沒有麥克風權限，請在網址列允許麥克風，或改用打字。',
      'service-not-allowed': '瀏覽器沒有麥克風權限，請在網址列允許麥克風，或改用打字。',
      'audio-capture': '找不到麥克風，請改用打字。',
      network: '語音辨識需要連網，請改用打字。',
    };
    let rec = null;
    const mic = speech.canListen ? h('button', {
      class: 'btn small ghost dark mic-btn', type: 'button', 'aria-pressed': 'false',
      title: `用講的提問（辨識${s.lang === 'en' ? '英文' : '國語'}）。Chrome 會把聲音送到 Google 辨識；演練內容皆為虛構。`,
    }, '🎤 用講的') : null;
    function stopMic() {
      const r = rec; rec = null;
      if (r) { try { r.stop(); } catch { /* 已停止 */ } }
      if (mic) { mic.classList.remove('on'); mic.setAttribute('aria-pressed', 'false'); mic.textContent = '🎤 用講的'; }
    }
    if (mic) {
      mic.addEventListener('click', () => {
        if (rec) { stopMic(); return; }
        if (input.disabled) return;
        speech.stop();
        const base = input.value.trim();
        mic.classList.add('on'); mic.setAttribute('aria-pressed', 'true'); mic.textContent = '⏺ 聆聽中…（再按一次停止）';
        rec = speech.listen({
          lang: s.lang === 'en' ? 'en-US' : 'zh-TW',
          onText: (text) => { input.value = ((base ? `${base} ` : '') + text).slice(0, 200); },
          onEnd: (err) => {
            stopMic();
            if (err && err !== 'no-speech' && err !== 'aborted') toast(MIC_ERR[err] || '語音辨識沒有成功，請改用打字。');
            input.focus();
          },
        });
        if (!rec) stopMic();
      });
    }
    const autoSpeak = speech.canSpeak ? h('label', { class: 'auto-speak' },
      h('input', {
        type: 'checkbox', checked: autoSpeakOn() ? true : null,
        onchange: (e) => { localStorage.setItem('drill.tts', e.target.checked ? '1' : '0'); if (!e.target.checked) speech.stop(); },
      }), ' 自動朗讀客戶') : null;
    const voiceBar = mic || autoSpeak ? h('div', { class: 'voice-bar' }, mic, autoSpeak,
      h('span', { class: 'muted small' }, s.lang === 'tw' ? '台語沒有語音，只顯示文字。' : '')) : null;
    const form = h('form', { class: 'composer' },
      input,
      voiceBar,
      h('div', { class: 'composer-row' },
        hintBox(s, input),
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
      stopMic(); speech.stop();
      sendBtn.disabled = true; input.disabled = true; if (opts) opts.setBusy(true);
      log.append(msgEl('teller', { id: 'pending-q', who: h('div', { class: 'who' }, '你（櫃員）'), bubble: h('div', { class: 'bubble' }, text) }));
      const waitLabel = h('span', { class: 'tl' }, '客戶思考中…');
      log.append(msgEl('customer', {
        id: 'pending-a', who: h('div', { class: 'who' }, '客戶'),
        bubble: h('div', { class: 'bubble typing' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), waitLabel),
      }));
      scene.innerHTML = sceneSvg({ ...sceneOpts, mood: 'thinking' });
      moodTag.className = 'mood-tag thinking';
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
        scene.innerHTML = sceneSvg(sceneOpts);
        moodTag.className = `mood-tag ${expr}`;
        moodTag.textContent = `客戶看起來：${window.Scene.label(expr)}`;
        sendBtn.disabled = false; input.disabled = false; if (opts) opts.setBusy(false); input.focus();
      }
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); submitQuestion(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); form.requestSubmit(); }
    });

    // 叫號與排隊依時間變：每秒用伺服器給的同一組參數算一次，有變才重畫場景與排隊欄
    if (s.status === 'active' && s.timer && s.timer.flow) {
      const F = s.timer.flow; const off = s.timer.now - Date.now();
      let tickId = null;
      const tickFlow = () => {
        if (!scene.isConnected) { clearInterval(tickId); return; }
        const sec = Math.max(0, (Date.now() + off - s.timer.startedAt) / 1000);
        const ticket = F.ticketBase + Math.floor(sec / F.ticketEverySec);
        const queue = Math.min(F.queueMax, 1 + Math.floor(sec / F.queueEverySec));
        const level = window.Scene.levelOf(sceneOpts.patience, sec, F.grumbleSec);
        const prevLevel = window.Scene.levelOf(sceneOpts.patience, sceneOpts.wait, F.grumbleSec);
        sceneOpts.wait = sec;
        if (ticket === sceneOpts.ticket && queue === sceneOpts.queue && level === prevLevel) return;
        sceneOpts.ticket = ticket; sceneOpts.queue = queue;
        scene.classList.toggle('hurry', level >= 2 || p.mood === 'impatient');
        if (!document.getElementById('pending-q')) scene.innerHTML = sceneSvg(sceneOpts); // 客戶思考中不打斷「思考」畫面
        const qc = document.querySelector('.strip .qcell');
        if (qc) { qc.querySelector('.qdots').replaceChildren(...Array.from({ length: queue }, () => h('i'))); qc.querySelector('b').textContent = `${queue} 位`; }
      };
      tickId = setInterval(tickFlow, 1000);
    }

    const chatCard = h('section', { class: 'card chat-card', 'aria-label': '與客戶對話' },
      h('div', { class: 'scene-wrap' }, scene, moodTag),
      stripEl(s),
      opts,
      h('div', { class: 'chat-head' },
        h('strong', null, `${s.caseLabel}${s.branchOf ? '・重練分支' : ''}`),
        h('span', { class: 'muted small' }, s.random && s.appearance ? `${s.appearance.ageLabel}（${s.appearance.age}）· 客戶狀態 ${s.persona}` : `v${s.caseVersion} · 客戶狀態 ${s.persona}`),
        s.lang !== 'zh' ? h('span', { class: 'chip kind' }, s.lang === 'en' ? 'English・附中文翻譯・客戶聽不懂中文' : '台語・附中文翻譯，用字僅供參考') : null),
      s.introduction && h('p', { class: 'chat-context' }, s.introduction),
      log, form);
    // 這一輪是剛問完的新回覆，而且學員有開自動朗讀：念出來（台語沒有語音，不念）
    if (incremental && autoSpeakOn()) {
      const last = s.turns[s.turns.length - 1];
      if (last && !last.inherited) speakTurn(last, s.persona);
    }

    // 側欄：資訊欄 + 已取得資訊 + 提交判斷
    const clueList = s.obtained.length
      ? h('ul', { class: 'clue-list' }, s.obtained.map((c) =>
        h('li', { class: incremental && !prevClues.has(c.title) ? 'new' : null },
          h('div', null, c.title),
          h('div', { class: 'chips' }, c.key ? keyChip() : null, stateChip(c.state, c.stateLabel)),
          attachButtons(c.attachments))))
      : h('p', { class: 'empty' }, '還沒有取得任何資訊。向客戶發問後，取得的資訊會出現在這裡。');

    const choices = [
      ['continue', '繼續辦理', '資料足夠、沒有疑點，讓客戶完成這筆匯款。'],
      ['pause', '待審查', '先暫緩辦理，並寫下你要審查什麼（收款人、用途、文件…）。'],
      ['police', '請警方協助', '發現具體的詐騙跡象，報請警方協助，並寫下原因。'],
    ];
    const review = h('textarea', { id: 'review', maxlength: '200', rows: '2', placeholder: '要審查什麼？例如：收款人是誰、款項用途、有沒有可核對的文件或公文…', 'aria-label': '要審查的項目' });
    const reviewBox = h('label', { class: 'review-box', hidden: true }, h('span', null, '要審查什麼（必填）'), review);
    const rationale = h('textarea', { id: 'rationale', maxlength: '200', rows: '3', placeholder: '用一句話寫下你的理由，盡量引用客戶說過的事…', 'aria-label': '處置理由' });
    const rationaleLabel = h('span', null, '你的理由');
    const rationaleBox = h('label', { class: 'review-box' }, rationaleLabel, rationale);
    const err = h('div', { class: 'form-err', role: 'alert' });
    const decisionForm = h('form', null,
      h('div', { class: 'choices', role: 'radiogroup', 'aria-label': '處置選項' }, choices.map(([v, label, desc]) =>
        h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'choice', value: v }), h('div', null, h('b', null, label), h('span', null, desc))))),
      reviewBox, rationaleBox, err,
      h('p', { class: 'muted small', style: 'margin:6px 0 10px' }, '評分會看你寫的理由有沒有連到對話中真的問到的事；待審查還會看審查項目夠不夠具體。'),
      h('button', { class: 'btn accent', type: 'submit', style: 'width:100%' }, '提交判斷並結案'));
    decisionForm.addEventListener('change', (e) => {
      if (e.target.name !== 'choice') return;
      reviewBox.hidden = e.target.value !== 'pause';
      err.textContent = '';
      const police = e.target.value === 'police';
      rationaleLabel.textContent = police ? '報請警方的原因（必填）' : '你的理由';
      rationale.placeholder = police ? '寫下你看到哪些具體疑點，例如客戶說過的哪一句話…' : '用一句話寫下你的理由，盡量引用客戶說過的事…';
    });
    decisionForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = decisionForm.querySelector('button[type=submit]');
      if (submit.disabled || (sendBtn.disabled && s.canAsk)) return;
      const activeRoute = routeSeq;
      const choice = decisionForm.querySelector('input[name=choice]:checked')?.value;
      if (!choice) { err.textContent = '請選擇一個處置。'; return; }
      if (choice === 'pause' && review.value.trim().length < 4) { err.textContent = '選擇「待審查」要寫下你打算審查什麼（至少 4 個字）。'; review.focus(); return; }
      if (rationale.value.trim().length < 4) { err.textContent = `請用一句話寫下你的${choice === 'police' ? '原因' : '理由'}（至少 4 個字）。`; rationale.focus(); return; }
      if (!confirm('提交後就不能再向客戶發問，確定要結案嗎？')) return;
      err.textContent = '';
      submit.disabled = true;
      try {
        await api(`/sessions/${s.id}/decision`, { method: 'POST', body: { choice, rationale: rationale.value, review: choice === 'pause' ? review.value : undefined } });
        if (window.ShieldMotion) window.ShieldMotion.emit('shield:shockwave', { choice });
        if (activeRoute !== routeSeq) return;
        if (s.branchOf) go(`#/compare/${s.branchOf}/${s.id}`); else go(`#/s/${s.id}`);
      } catch (ex) { err.textContent = ex.message; } finally { submit.disabled = false; }
    });

    const side = h('aside', { class: 'side' },
      h('section', { class: 'card', 'aria-label': '資訊欄' }, h('h2', null, '資訊欄'), meterEl(s.obtained)),
      h('section', { class: 'card', 'aria-label': '已取得資訊' }, h('h2', null, '已取得的資訊'), clueList),
      h('section', { class: 'card', 'aria-label': '提交判斷' }, h('h2', null, '提交判斷'),
        h('p', { class: 'muted small', style: 'margin:0' }, '覺得資訊足夠了，就選擇下一步並寫一句理由。'), decisionForm));

    const banners = [];
    if (status && status.mode === 'mock') {
      banners.push(h('div', { class: 'banner mock' }, h('strong', null, '目前是規則模擬模式，不是 AI。'),
        ' 系統以關鍵字規則辨識你的問法，客戶回覆是預先寫好的台詞，用來先走完流程。',
        status.note ? ` ${status.note}` : ' 設定 ANTHROPIC_API_KEY 後才會接通 AI。'));
    } else if (status && status.mode === 'llm') {
      banners.push(h('div', { class: 'banner bedrock' }, h('strong', null, `AI（${status.model}）負責辨識你的問法，並生成客戶台詞。`),
        ' 要揭露哪些線索由程式依案例規則決定；模型只拿到「允許揭露的事實」，檢查不過或連線失敗時會退回預寫台詞，並在該輪標示。'));
    } else if (status && status.mode === 'bedrock' && status.degraded) {
      banners.push(h('div', { class: 'banner mock' }, h('strong', null, `${status.label}。`),
        ' 每一輪的標籤會寫明哪一階段用了 Bedrock、哪一階段改用規則；Bedrock 恢復後會自動切回。'));
    } else if (status && status.mode === 'bedrock') {
      banners.push(h('div', { class: 'banner bedrock' }, h('strong', null, `Amazon Bedrock（${status.model}）負責辨識你的問法${status.replyGeneration ? '，並生成客戶台詞' : ''}。`),
        status.replyGeneration
          ? ' 要揭露哪些線索由程式依案例規則決定；客戶台詞由模型只根據「允許揭露的事實」生成，沒有事實可回答或檢查不過時，會退回預寫台詞並在該輪標示。'
          : ' 要揭露哪些線索由程式依案例規則決定，客戶的台詞是案例預先寫好的，不是模型生成。'));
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
    const fold = el.closest('details');
    if (fold) fold.open = true;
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
    text(`${fb.random ? '隨機客戶' : fb.caseLabel}・結案成績`, W / 2, 214, 34, '#a9c0cf', '500');
    for (let i = 0; i < 3; i++) text('★', W / 2 + (i - 1) * 150, 400, 150, i < ev.stars ? '#f5a524' : 'rgba(255,255,255,.2)', '700');
    text(ev.rank, W / 2, 510, 72, '#f5a524');
    text(String(ev.score), W / 2 - 40, 730, 230, '#ffffff', '800');
    text('分', W / 2 + 150, 730, 56, '#a9c0cf', '600', 'left');
    text(scoreFormula(ev), W / 2, 800, 32, '#a9c0cf', '500');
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
    text(`提問 ${fb.turnCount} 輪｜取得資訊 ${fb.obtained.length} 項｜已提供證據 ${corro} 項`, W / 2, 1270, 30, '#c4d5e0', '500');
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

  // ───────── 結算儀表（圖表，少字）─────────
  function resultDashboard(fb, s) {
    const C = window.shieldCharts;
    const ev = fb.evaluation;
    const col = C.LEVEL_COLOR[ev.level] || C.COLOR.teal;
    const keyGot = fb.obtained.filter((o) => o.key).length;
    const keyTotal = keyGot + fb.pending.filter((p) => p.key).length;
    const otherGot = fb.obtained.length - keyGot;
    const otherTotal = otherGot + fb.pending.filter((p) => !p.key).length;
    const tl = fb.timeline;
    const count = { key: 0, gain: 0, missed: 0, flag: 0, none: 0 };
    for (const t of tl) {
      if (t.gained.some((g) => g.key)) count.key += 1;
      else if (t.gained.length) count.gain += 1;
      else if (t.missed) count.missed += 1;
      else if (t.vague || t.repeated) count.flag += 1;
      else count.none += 1;
    }
    // 客戶耐心走勢：伺服器逐輪算好的數值（與演練中壓力條同一套規則）
    let patience = 100;
    const pts = tl.map((t) => {
      patience = t.patience;
      const flagged = t.vague || t.repeated;
      return { y: patience, color: flagged ? C.COLOR.warn : C.COLOR.navy, tip: `第 ${t.n} 輪：耐心 ${patience}${t.vague ? '（問得模糊）' : ''}${t.repeated ? '（重複問）' : ''}` };
    });
    const pct = (got, total) => (total ? (got / total) * 100 : 0);
    const bars = [];
    if (keyTotal) bars.push({ label: '關鍵資訊', value: pct(keyGot, keyTotal), display: `${keyGot} / ${keyTotal}`, color: C.COLOR.accent });
    if (otherTotal) bars.push({ label: '一般資訊', value: pct(otherGot, otherTotal), display: `${otherGot} / ${otherTotal}`, color: C.COLOR.teal });

    const tile = (num, cap) => h('div', { class: 'kpi' }, h('strong', null, num), h('span', null, cap));
    const radarHost = h('div', { class: 'radar-host' }, h('p', { class: 'muted small' }, '能力評量載入中…'));
    async function load() {
      try {
        const { report } = await api(`/sessions/${s.id}/coach`);
        if (!report) {
          radarHost.replaceChildren(h('p', { class: 'muted small' }, '產出五維評量後，這裡會出現能力雷達圖。'),
            h('button', { class: 'btn small ghost dark', type: 'button', onclick: load }, '重新整理'));
          return;
        }
        const dims = (report.review || report).dimensions;
        radarHost.replaceChildren(C.radar({
          label: '五維能力雷達圖', color: col,
          axes: dims.map((d) => ({ label: d.label, value: d.weight ? d.points / d.weight : 0, display: `${Math.round(d.points * 10) / 10}/${d.weight}` })),
        }));
      } catch (e) { radarHost.replaceChildren(h('p', { class: 'muted small' }, e.message)); }
    }
    const root = h('section', { class: 'section result-dash', 'aria-label': '成績圖表' },
      h('div', { class: 'kpi-row four' },
        tile(String(tl.length), '提問輪數'),
        tile(keyTotal ? `${keyGot}/${keyTotal}` : '—', '關鍵資訊取得'),
        tile(tl.length ? String(patience) : '—', '結案時客戶耐心'),
        tile(ev.speed && ev.speed.seconds !== null ? mmss(ev.speed.seconds) : '—', '作答時間')),
      h('div', { class: 'dash-grid' },
        dashCard('綜合分數', C.gauge({ value: ev.score, base: ev.scoreBase, color: col, label: '綜合分數' }),
          scoreFormula(ev)),
        dashCard('資訊取得率', bars.length ? C.hbars({ rows: bars, max: 100, width: 420, labelW: 92, valueW: 64, label: '資訊取得率' })
          : h('p', { class: 'muted small' }, '這個案例沒有可統計的資訊。'), '取得數 / 全部數'),
        dashCard('每輪提問品質', tl.length ? C.stackbar({
          width: 420, label: '每輪提問品質',
          parts: [
            { label: '取得關鍵', value: count.key, color: C.COLOR.accent }, { label: '取得資訊', value: count.gain, color: C.COLOR.teal },
            { label: '沒答到', value: count.missed, color: C.COLOR.bad }, { label: '模糊／重複', value: count.flag, color: C.COLOR.warn },
            { label: '無收穫', value: count.none, color: C.COLOR.soft },
          ],
        }) : h('p', { class: 'muted small' }, '沒有提問紀錄。'), '每一輪歸入一類'),
        dashCard('客戶耐心走勢', pts.length ? C.line({ points: pts, yMax: 100, width: 420, height: 190, threshold: { y: 35, label: '不耐煩線' }, xLabel: '提問輪次', label: '客戶耐心走勢' })
          : h('p', { class: 'muted small' }, '沒有提問紀錄。'), '橘點＝問得模糊或重複'),
        dashCard('五維能力', radarHost, '依證據式評量，滿分為各維度權重')));
    return { root, load };
  }

  // 民眾演練結案後：一般人怎麼預防（來自 /api/public/scenarios 的固定內容）
  function publicTipsCard() {
    const box = h('section', { class: 'section', id: 'pub-result-tips' }, h('h2', null, '一般人怎麼預防'));
    loadPublic().then((d) => { box.append(tipList(d.universalTips), h('div', { class: 'card pub-hotline' }, h('strong', null, `遇到可疑狀況，撥打 ${d.hotline}。`)),
      h('div', { class: 'work-actions' }, h('a', { class: 'btn', href: '#/public' }, '回民眾體驗，再試一個'))); }).catch(() => { box.append(h('p', { class: 'muted' }, '防範要點暫時載入失敗，請稍後再試。')); });
    return box;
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
      fb.decision.review ? h('div', { class: 'rationale' }, `要審查：「${fb.decision.review}」`) : null,
      h('div', { class: 'rationale' }, `${fb.decision.choice === 'police' ? '原因' : '理由'}：「${fb.decision.rationale}」`),
      suspense, revealBtn);

    // 二、揭曉後才出現的內容
    const scoreNum = h('span', { class: 'num', 'aria-label': `${ev.score} 分` }, reduceMotion ? String(ev.score) : '0');
    const hero = h('section', { class: 'hero-result', 'aria-label': '你的成績' },
      h('div', { class: 'rank-box' },
        starsEl(ev.stars),
        h('div', { class: 'rank' }, ev.rank),
        h('div', { class: 'score' }, scoreNum, h('small', null, '分')),
        h('div', { class: 'score-note' }, scoreFormula(ev)), h('div', { class: 'score-note' }, speedNote(ev)), h('div', { class: 'score-note' }, patienceNote(ev))),
      h('div', null,
        h('h2', { style: 'margin:0 0 10px;color:#fff' }, `獲得徽章 ${ev.badges.length} 枚`),
        ev.badges.length ? h('div', { class: 'badge-row' }, ev.badges.map(badgeEl))
          : h('p', { class: 'no-badge' }, '這一局還沒有拿到徽章。多問幾個具體的問題、請客戶提供證據，再試一次。')));

    const truth = h('section', { class: 'card truth-card', 'aria-label': '案情真相' },
      h('h3', null, `案情真相：${fb.caseReveal.title}`),
      h('p', { style: 'margin:0 0 8px' }, fb.caseReveal.overview),
      h('ul', { class: 'truth' }, fb.caseReveal.truth.map((t) => h('li', null, t))),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, `演練預期：${fb.expectedText}　以上為虛構訓練情境。`));

    // 你的決定帶來的結局（虛構短劇，揭曉後第一個出現）
    const am = fb.aftermath;
    const aftermathCard = am ? h('section', { class: `card aftermath tone-${am.tone || 'neutral'}`, 'aria-label': '你的決定帶來的結局' },
      h('div', { class: 'aftermath-cap' }, '你的決定，帶來的結局'),
      h('h2', null, am.title),
      h('ol', { class: 'aftermath-steps' }, am.steps.map((st, i) => h('li', { style: `--d:${i}` }, h('span', { class: 'when' }, st.when), h('span', { class: 'what' }, st.text)))),
      h('p', { class: 'aftermath-end', style: `--d:${am.steps.length}` }, am.ending),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, '以上為虛構情境，用來想像不同決定的後果。')) : null;

    const rr = fb.randomReveal;
    const randomCard = rr ? h('section', { class: 'card truth-card random-reveal', 'aria-label': '這位客戶的設定' },
      h('h3', null, '🎲 這位隨機客戶的設定'),
      h('ul', { class: 'truth' },
        h('li', null, h('b', null, '年齡層：'), `${rr.profile}（${rr.age}）`),
        h('li', null, h('b', null, '當下情緒：'), rr.mood),
        h('li', null, h('b', null, '對這件事的態度：'), `${rr.stanceLabel}。${rr.stanceDesc}`),
        rr.who ? h('li', null, h('b', null, '人物背景：'), rr.who) : null),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, '同一種詐騙，換一個人、換一種態度，問法就要跟著調整；情緒緊張的人也可能是完全正常的客戶。')) : null;

    // 顧客心得：扮演客戶的人寫的溝通感受（最多加 5 分）
    const cr = fb.customerReview;
    const reviewCard = cr ? h('section', { class: 'card customer-review', 'aria-label': '顧客心得' },
      h('h3', null, '💬 顧客心得', h('span', { class: 'chip kind' }, cr.sourceLabel)),
      h('p', { class: 'cr-comment' }, `「${cr.comment}」`, h('span', { class: 'muted small' }, `——${cr.from}客戶`)),
      h('div', { class: 'cr-stars' }, cr.ratings.map((r) => h('span', { class: 'cr-star' }, h('b', null, r.label), h('i', { 'aria-label': `${r.stars} 顆星` }, '★'.repeat(r.stars) + '☆'.repeat(5 - r.stars))))),
      cr.quotes.length ? h('ul', { class: 'cr-quotes' }, cr.quotes.map((q) => h('li', null, h('span', { class: 'muted small' }, `第 ${q.n} 輪｜${q.why}`), h('div', null, `你說：「${q.teller}」`)))) : null,
      h('p', { class: 'muted small', style: 'margin:8px 0 0' },
        cr.flagged ? cr.note : `加分 +${cr.bonus}（最多 +${cr.max}）。只評你的溝通方式（聽得懂、被尊重、有安全感），不評該不該放款；客戶不知道案情。${cr.note ? ' ' + cr.note : ''}`)) : null;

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
      ] : [h('h3', null, '沒有留下待查證的事'), h('p', { class: 'muted small', style: 'margin:0' }, '該問的都問到了，也都有證據。')]);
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
      fb.decision.review ? h('div', { class: 'quote' }, h('div', { class: 'q-line' }, h('b', null, '要審查'), h('span', null, `「${fb.decision.review}」`))) : null,
      h('div', { class: 'quote' }, h('div', { class: 'q-line' }, h('b', null, fb.decision.choice === 'police' ? '你的原因' : '你的理由'), h('span', null, `「${fb.decision.rationale}」`))),
      ev.reason ? h('div', { class: 'reason-box' },
        h('strong', null, `理由分 ${ev.reason.points} / ${ev.reason.max}`),
        h('ul', { class: 'note-list' }, ev.reason.parts.map((x) => h('li', null, h('b', null, `${x.label} ${x.points}/${x.max}：`), x.note)))) : null,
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
          h('div', { class: 'small muted', style: 'margin-top:8px' }, `之後由「${c.title}」提供證據：`), quoteBox(c.quote, { label: '看證據原句' }))),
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
      [h('p', { class: 'empty' }, '所有項目都已問到，也都有證據。')];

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
    s.turns.forEach((t) => transcript.append(turnEl(t, { withFork: true, onFork: (turn) => forkFrom(s, turn.id), mood: s.persona })));

    const parentLink = s.branchOf ? h('div', { class: 'banner branch' }, '這是重練分支的回饋。',
      ' ', h('a', { href: `#/compare/${s.branchOf}/${s.id}` }, '與原版本並排比較'), '　', h('a', { href: `#/s/${s.branchOf}` }, '回原版本')) : null;

    const coach = s.public ? { root: null, load() {} } : views.coach(s, status?.shieldlabAI);
    const dash = resultDashboard(fb, s);
    const zoneKids = [
      aftermathCard,
      hero,
      dash.root,
      truth,
      randomCard,
      reviewCard,
      h('section', { class: 'section', style: 'margin-top:0' }, h('h2', null, '關鍵時刻'), moments),
      h('section', { class: 'section', style: 'margin-top:0' }, timeline),
      summary, s.public ? null : coach.root, s.public ? publicTipsCard() : null,
      h('section', { class: 'section' }, h('h2', null, '你取得的資訊', h('span', { class: 'count' }, fb.obtained.length)),
        h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, '「客戶自述」只是客戶嘴巴說的；「客戶已提供證據」代表有資料可以對照；「客戶無證據」代表客戶說拿不出資料。問了但客戶沒回答，或只在理由裡猜到，都不算取得。'),
        h('div', { class: 'fb-grid' }, gotList)),
      h('section', { class: 'section' }, h('h2', null, '仍待查證', h('span', { class: 'count' }, fb.pending.length)),
        h('div', { class: 'fb-grid' }, pendList)),
      branchSec,
      h('details', { class: 'section fold-section' }, h('summary', null, '完整對話（點開查看）'),
        h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, lastN
          ? '想知道換一句問法會怎樣？在任何一輪點「從這一輪重問」，會回到那一輪發問前的狀態。' : '這一輪沒有對話。'),
        transcript),
      h('div', { class: 'share-row' },
        h('button', { class: 'btn accent', type: 'button', id: 'card-btn', onclick: () => downloadCard(fb) }, '⬇ 下載成績卡（PNG）'),
        h('button', { class: 'btn ghost dark', type: 'button', onclick: restart }, '選擇下一個情境')),
    ].filter(Boolean);
    zoneKids.forEach((k, i) => k.style.setProperty('--i', String(i)));
    const zone = h('div', { class: 'reveal-zone', hidden: true }, zoneKids);

    function doReveal({ animate }) {
      zone.hidden = false;
      // 案情已揭曉：這時才把案例的真實風險送給背景（進行中不洩漏）
      if (window.ShieldMotion) window.ShieldMotion.emit('shield:risk', { level: { risk: 0.95, uncertain: 0.55, normal: 0.12 }[fb.category] ?? 0.3 });
      if (!s.public) coach.load();
      dash.load();
      revealBtn.hidden = true;
      suspense.textContent = '案情已揭曉。';
      if (animate) {
        zone.classList.add('reveal-in');
        countUp(scoreNum, ev.score);
        if (ev.level === 'fit' && !ev.noQuestions) burst(hero);
        (aftermathCard || hero).scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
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
      engineTag(t) ? h('div', { class: 'muted small' }, engineTag(t)) : null,
      t.gained.length ? h('div', { class: 'gain' }, t.gained.map((g) => h('span', { class: `chip ${g.key ? 'key' : 'kind'}` }, `${g.key ? '★ ' : ''}新增：${g.title}`))) : null));
  }
  function resultCard(res, emptyText, onContinue) {
    if (!res) return h('div', { class: 'turn-card empty-card' }, emptyText, onContinue ? h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn small', type: 'button', onclick: onContinue }, '繼續作答')) : null);
    return h('div', { class: `card summary ${res.evaluation.level}` },
      h('div', { class: 'row' }, h('strong', null, `處置：${res.decision.label}`), h('span', { class: `chip ${res.evaluation.level}` }, res.evaluation.levelLabel)),
      h('p', { style: 'margin:0 0 8px' }, res.evaluation.explain),
      res.decision.review ? h('div', { class: 'quote' }, h('div', { class: 'q-line' }, h('b', null, '要審查'), h('span', null, `「${res.decision.review}」`))) : null,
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
    const mine = routeSeq + 1;
    await routeCore();
    if (mine === routeSeq && window.ShieldMotion) window.ShieldMotion.afterRender();
    // 保險：任何分支若沒畫出東西，不要留下空白頁
    if (mine === routeSeq && !$app.firstChild) {
      put(h('div', { class: 'card' }, h('h2', null, '這個頁面沒有顯示內容'), h('p', null, '請按「重新載入」。若仍然空白，請把網址和你目前的身分（民眾、學員或主管）告訴負責人。'),
        h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, '重新載入')));
    }
  }
  async function routeCore() {
    const seq = ++routeSeq;
    if (window.ShieldMotion) window.ShieldMotion.emit('shield:route', { hash: location.hash });
    speech.stop();
    clear($app);
    put(h('div', { class: 'loading' }, '載入中…'));
    window.scrollTo(0, 0);
    try {
      const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
      const active = ['organization', 'learning', 'team', 'effect', 'growth', 'report', 'me'].includes(parts[0]) ? parts[0] : '';
      refreshChrome();
      const navKey = parts[0] === 'intel' ? 'intel' : parts[0] === 'public' ? 'public' : active || (parts[0] === '' ? '' : '');
      for (const link of document.querySelectorAll('.work-nav a')) {
        if (link.getAttribute('href') === `#/${navKey}`) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      const r = role();
      const need = NEED[parts[0]];
      if (need && !need.includes(r)) { renderGate(need); return; }
      if (parts[0] === 'research') { go(r === 'supervisor' ? '#/learning' : '#/'); return; } // 案例研究已移除（舊書籤導向教材工作臺）
      if (parts[0] === 'intel') { await renderIntel(seq, parts[1]); return; }
      if (parts[0] === 'public') {
        if (r !== 'public') { go(r === 'supervisor' ? '#/team' : '#/'); return; } // 民眾體驗只在登入前的首頁；學員、主管登入後不顯示
        await renderPublic(seq, parts[1]); return;
      }
      if (!parts[0] && r !== 'learner') { go(r === 'supervisor' ? '#/team' : '#/public'); return; }
      if (active) {
        const view = await ((active === 'learning' && r === 'learner' && views.studentWorkshop ? views.studentWorkshop : (views[active] || teamViews[active])))(parts[1], status?.shieldlabAI, parts[2]);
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
        h('button', { class: 'btn', type: 'button', onclick: () => (role() === 'public' ? route() : go('#/')) }, role() === 'public' ? '重新載入' : '回到選案')));
    }
  }

  window.addEventListener('hashchange', route);
  refreshChrome();
  loadStatus().then(route);
})();
