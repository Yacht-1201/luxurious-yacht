'use strict';
// 動態核心（單一時鐘架構）：GSAP ticker 統一驅動 Lenis 平滑捲動與 WebGL 背景（ShieldGL），並維護全站共用的動態狀態。
// 套件由 CDN 載入（index.html）；載不到、系統設定減少動態、自動化測試（navigator.webdriver）或網址帶 ?motion=off 時，
// 一律安靜退回原生捲動、無動畫，不拋任何錯誤，業務腳本照常執行。
// 防洩漏：演練進行中只依「公開的互動狀態」（客戶表情／耐心、對話輪數）調整動態；真實風險只在結案揭曉、威脅情資、民眾體驗時使用。
(function () {
  const qs = new URLSearchParams(location.search);
  let reduced = false;
  try {
    reduced = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      || navigator.webdriver === true || qs.get('motion') === 'off';
  } catch { reduced = true; }
  const hasGsap = typeof window.gsap !== 'undefined';
  const hasLenis = typeof window.Lenis !== 'undefined';
  const gsap = hasGsap ? window.gsap : null;
  const ST = hasGsap && typeof window.ScrollTrigger !== 'undefined' ? window.ScrollTrigger : null;
  const Flip = hasGsap && typeof window.Flip !== 'undefined' ? window.Flip : null;
  const animated = Boolean(gsap) && !reduced; // 只有這個為真才跑任何補間動畫

  const state = { scroll: 0, velocity: 0, tension: 0, riskLevel: 0, audioEnergy: 0, shockwave: 0, pointerX: 0.5, pointerY: 0.5, mode: 'idle' };
  const safe = (fn) => { try { return fn(); } catch { return undefined; } };

  if (gsap) safe(() => { gsap.registerPlugin(...[ST, Flip].filter(Boolean)); });
  if (gsap && reduced) safe(() => { gsap.globalTimeline.timeScale(1000); gsap.defaults({ duration: 0 }); });

  // 平滑補間某個狀態值（沒有 GSAP 時直接設定）
  function tweenTo(key, value, duration = 0.8, ease = 'power2.out') {
    if (!Number.isFinite(value)) return;
    if (animated) gsap.to(state, { [key]: value, duration, ease, overwrite: 'auto' });
    else state[key] = value;
  }

  // ── Lenis 平滑捲動（autoRaf: false，由 GSAP ticker 驅動）
  let lenis = null;
  if (animated && hasLenis) {
    safe(() => {
      lenis = new window.Lenis({ autoRaf: false, lerp: 0.11, smoothWheel: true, syncTouch: false });
      if (ST) lenis.on('scroll', ST.update);
      lenis.on('scroll', (e) => { state.scroll = e.scroll || window.scrollY; state.velocity = Math.max(-1, Math.min(1, (e.velocity || 0) / 40)); });
    });
  }

  // ── 單一時鐘
  let lastShock = 0;
  if (gsap) {
    safe(() => {
      gsap.ticker.add((time) => {
        if (lenis) lenis.raf(time * 1000);
        if (!lenis) { state.scroll = window.scrollY; }
        state.velocity *= 0.92;
        if (window.ShieldGL) window.ShieldGL.render(time, state);
      });
      gsap.ticker.lagSmoothing(0);
    });
  } else {
    // CDN 沒載到：WebGL 可用時以單一受控 requestAnimationFrame 驅動；減少動態時只畫靜態一格
    let started = false;
    const loop = (t) => {
      if (window.ShieldGL) window.ShieldGL.render(t / 1000, state);
      if (!reduced) requestAnimationFrame(loop);
    };
    window.addEventListener('shield:gl-ready', () => { if (!started) { started = true; requestAnimationFrame(loop); } });
  }

  // ── 事件橋接
  const TENSION = { calm: 0.05, thinking: 0.2, confused: 0.3, uneasy: 0.38, irritated: 0.68, furious: 1 };
  const on = (name, fn) => window.addEventListener(name, (e) => safe(() => fn(e.detail || {})));
  on('shield:tension', (d) => {
    let v = d.value;
    if (!Number.isFinite(v)) v = TENSION[d.expression] ?? (Number.isFinite(d.patience) ? 1 - Math.max(0, Math.min(100, d.patience)) / 100 : 0);
    tweenTo('tension', Math.max(0, Math.min(1, v)), 1.2);
  });
  on('shield:risk', (d) => tweenTo('riskLevel', Math.max(0, Math.min(1, Number(d.level) || 0)), 1.4));
  on('shield:speech', (d) => {
    const v = Math.max(0, Math.min(1, Number(d.energy) || 0));
    if (animated) gsap.to(state, { audioEnergy: v, duration: d.release ? 0.6 : 0.12, ease: 'power1.out', overwrite: 'auto' });
    else state.audioEnergy = v;
  });
  on('shield:shockwave', () => {
    const now = Date.now();
    if (now - lastShock < 400) return;
    lastShock = now;
    if (animated) gsap.fromTo(state, { shockwave: 1 }, { shockwave: 0, duration: 1.8, ease: 'power2.out', overwrite: 'auto' });
  });
  on('shield:route', (d) => {
    const hash = String(d.hash || location.hash || '');
    const mode = /^#\/public/.test(hash) ? 'public' : /^#\/intel/.test(hash) ? 'intel' : /^#\/s\//.test(hash) ? 'drill' : 'idle';
    state.mode = mode;
    document.documentElement.dataset.motionMode = mode;
    // 進入新頁先歸零；演練頁的緊張度由櫃台場景自己回報，結案揭曉才會送出風險
    tweenTo('tension', 0, 0.8);
    tweenTo('riskLevel', mode === 'intel' ? 0.55 : mode === 'public' ? 0.3 : 0, 1.2);
    if (lenis) safe(() => lenis.scrollTo(0, { immediate: true }));
  });
  window.addEventListener('pointermove', (e) => {
    const x = e.clientX / Math.max(1, window.innerWidth); const y = 1 - e.clientY / Math.max(1, window.innerHeight);
    if (animated) gsap.to(state, { pointerX: x, pointerY: y, duration: 0.9, ease: 'power3.out', overwrite: 'auto' });
  }, { passive: true });

  // ── 巢狀捲動防衝突：內部捲動容器不讓外層 Lenis 攔截
  const SCROLLERS = '.chat-log, .table-wrap, .timeline, .stat-cols, #doc-dialog, .sup-overlay, .login-card, textarea, select';
  function refreshScrollContainers(root = document) {
    safe(() => { for (const n of root.querySelectorAll(SCROLLERS)) n.setAttribute('data-lenis-prevent', ''); });
    if (ST) safe(() => ST.refresh());
  }
  const dlg = document.getElementById('doc-dialog');
  if (dlg) {
    dlg.setAttribute('data-lenis-prevent', '');
    new MutationObserver(() => safe(() => { if (lenis) { if (dlg.open) lenis.stop(); else lenis.start(); } })).observe(dlg, { attributes: true, attributeFilter: ['open'] });
  }

  // ── 解碼進場：0.35 秒內收斂為原字串；減少動態時不做
  const GLYPHS = '01#$%&*+=<>/\\▓▒░';
  function decode(node, duration = 0.32) {
    if (!animated || !node || node.dataset.decoded) return;
    node.dataset.decoded = '1';
    const final = node.textContent;
    if (!final || final.length > 40 || node.children.length) return;
    const obj = { p: 0 };
    gsap.to(obj, {
      p: 1, duration: Math.min(0.35, duration), ease: 'none',
      onUpdate: () => {
        const n = Math.floor(obj.p * final.length);
        let out = final.slice(0, n);
        for (let i = n; i < final.length; i++) out += /\s/.test(final[i]) ? final[i] : GLYPHS[(Math.random() * GLYPHS.length) | 0];
        node.textContent = out;
      },
      onComplete: () => { node.textContent = final; },
    });
  }

  // ── 磁吸按鈕（±4px）
  function magnet(btn) {
    if (!animated || !btn || btn.dataset.magnet) return;
    btn.dataset.magnet = '1';
    const xTo = gsap.quickTo(btn, 'x', { duration: 0.35, ease: 'power3.out' });
    const yTo = gsap.quickTo(btn, 'y', { duration: 0.35, ease: 'power3.out' });
    btn.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      xTo(((e.clientX - r.left) / r.width - 0.5) * 8);
      yTo(((e.clientY - r.top) / r.height - 0.5) * 8);
    });
    btn.addEventListener('pointerleave', () => { gsap.to(btn, { x: 0, y: 0, duration: 0.7, ease: 'elastic.out(1, 0.4)', overwrite: 'auto' }); });
  }

  // ── 附件鑑識掃描（X 光）：純視覺 HUD，不碰 #doc-frame（sandbox=""）
  let hud = null;
  function xray(dialog = dlg) {
    if (!dialog) return;
    safe(() => {
      if (!hud) {
        hud = document.createElement('div');
        hud.className = 'xray-hud'; hud.setAttribute('aria-hidden', 'true');
        const beam = document.createElement('i'); beam.className = 'xray-beam';
        const reticle = document.createElement('i'); reticle.className = 'xray-reticle';
        const grid = document.createElement('i'); grid.className = 'xray-grid';
        hud.append(grid, beam, reticle);
        const head = dialog.querySelector('.doc-head');
        const toggle = document.createElement('label'); toggle.className = 'xray-toggle';
        const box = document.createElement('input'); box.type = 'checkbox'; box.id = 'xray-toggle'; box.checked = true;
        toggle.append(box, document.createTextNode(' 鑑識掃描視角'));
        box.addEventListener('change', () => { dialog.classList.toggle('xray-on', box.checked); if (box.checked) scan(); });
        if (head) head.insertBefore(toggle, head.lastElementChild);
        dialog.append(hud);
        dialog.addEventListener('pointermove', (e) => {
          const r = dialog.getBoundingClientRect();
          hud.style.setProperty('--rx', `${e.clientX - r.left}px`); hud.style.setProperty('--ry', `${e.clientY - r.top}px`);
        });
      }
      const box = dialog.querySelector('#xray-toggle');
      dialog.classList.toggle('xray-on', !box || box.checked);
      scan();
    });
    function scan() {
      if (!animated || !hud) return;
      const beam = hud.querySelector('.xray-beam');
      gsap.fromTo(beam, { top: '8%', opacity: 0.95 }, { top: '96%', opacity: 0.2, duration: 1.6, ease: 'power1.inOut', repeat: 1, yoyo: true });
    }
  }

  // ── 視圖進場（Flip 共享版面 + 卡片進場）
  let lastHash = location.hash;
  function navFlip() {
    if (!animated || !Flip) return;
    safe(() => {
      const nav = document.querySelector('.work-nav .wrap');
      if (!nav) return;
      let bar = nav.querySelector('.nav-ink');
      const cur = nav.querySelector('a[aria-current="page"]');
      if (!cur) { if (bar) bar.style.opacity = '0'; return; }
      if (!bar) { bar = document.createElement('i'); bar.className = 'nav-ink'; bar.setAttribute('aria-hidden', 'true'); nav.append(bar); }
      const fromState = Flip.getState(bar);
      const nr = nav.getBoundingClientRect(); const cr = cur.getBoundingClientRect();
      Object.assign(bar.style, { opacity: '1', left: `${cr.left - nr.left}px`, width: `${cr.width}px` });
      Flip.from(fromState, { duration: 0.45, ease: 'power3.inOut' });
    });
  }
  function enterView(root) {
    if (!animated || !root) return;
    safe(() => {
      const cards = [...root.querySelectorAll('.case-card, .card, .dash-card, .kpi, .learning-panel, .task-row')].slice(0, 24);
      if (cards.length) gsap.from(cards, { y: 16, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.035, clearProps: 'transform,opacity' });
      for (const t of root.querySelectorAll('.workspace-title h1, .pub-hero h1, .stage .decision, .mode-badge')) decode(t);
    });
  }

  // ── 學習閉環（決策溯源）2.5D 光流連線
  function lineage(list) {
    if (!list || list.dataset.flow) return;
    list.dataset.flow = '1';
    list.classList.add('lineage-3d');
    if (!animated) return;
    safe(() => {
      const items = [...list.children];
      gsap.from(items, { rotateY: -18, z: -40, opacity: 0, duration: 0.6, stagger: 0.08, ease: 'power3.out', clearProps: 'transform,opacity' });
      const pulse = document.createElement('i'); pulse.className = 'lineage-pulse'; pulse.setAttribute('aria-hidden', 'true');
      list.append(pulse);
      gsap.fromTo(pulse, { left: '0%', opacity: 0 }, { left: '100%', opacity: 1, duration: 2.4, ease: 'none', repeat: -1, repeatDelay: 0.6 });
      for (const li of items) {
        li.addEventListener('pointerenter', () => { list.classList.add('focusing'); li.classList.add('lit'); });
        li.addEventListener('pointerleave', () => { list.classList.remove('focusing'); li.classList.remove('lit'); });
      }
    });
  }

  // ── 語音聲波 HUD（輸入框旁）
  function equalizer(input) {
    if (!input || input.dataset.eq) return;
    input.dataset.eq = '1';
    safe(() => {
      const eq = document.createElement('span'); eq.className = 'hud-eq'; eq.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 5; i++) eq.append(document.createElement('i'));
      input.insertAdjacentElement('afterend', eq);
      if (!gsap || reduced) return;
      const bars = [...eq.children];
      const tick = () => {
        if (!eq.isConnected) { gsap.ticker.remove(tick); return; }
        const e = state.audioEnergy;
        eq.classList.toggle('live', e > 0.04);
        bars.forEach((b, i) => { b.style.transform = `scaleY(${(0.15 + e * (0.5 + 0.5 * Math.abs(Math.sin(performance.now() / (120 + i * 37) + i))))})`; });
      };
      gsap.ticker.add(tick);
    });
  }

  // ── 重新渲染後的統一處理（app.js 每次換頁、MutationObserver 新增節點時）
  function enhance(root) {
    if (!root || root.nodeType !== 1) return;
    safe(() => {
      for (const s of root.querySelectorAll('svg.chart, svg.spark')) if (window.shieldCharts && window.shieldCharts.animate) window.shieldCharts.animate(s);
      for (const p of root.querySelectorAll('.pstage')) if (window.PubStage && window.PubStage.mountScrollStage) window.PubStage.mountScrollStage(p);
      for (const l of root.querySelectorAll('.learning-lineage')) lineage(l);
      for (const b of root.querySelectorAll('#case-start, #random-start, .btn.accent, .btn.big, button[type="submit"]')) magnet(b);
      const q = root.querySelector('#q-input'); if (q) equalizer(q);
    });
  }
  function afterRender() {
    const app = document.getElementById('app');
    refreshScrollContainers(document);
    if (location.hash !== lastHash) { lastHash = location.hash; enterView(app); }
    navFlip();
  }
  const app = document.getElementById('app');
  if (app && 'MutationObserver' in window) {
    let pending = new Set(); let queued = false;
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) pending.add(n);
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => {
        queued = false;
        const nodes = pending; pending = new Set();
        for (const n of nodes) if (n.isConnected) { enhance(n); if (n.matches && (n.matches('svg.chart, svg.spark, .pstage, .learning-lineage') )) enhance(n.parentElement); }
        refreshScrollContainers(app);
      });
    }).observe(app, { childList: true, subtree: true });
  }

  document.documentElement.classList.toggle('motion-on', animated);
  document.documentElement.classList.toggle('motion-off', !animated);

  window.ShieldMotion = {
    enabled: animated, reduced, hasGsap, hasLenis: Boolean(lenis), state, lenis,
    emit: (name, detail) => safe(() => window.dispatchEvent(new CustomEvent(name, { detail }))),
    tweenTo, refreshScrollContainers, afterRender, enhance, decode, magnet, xray, lineage, enterView,
  };
})();
