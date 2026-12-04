// 民眾體驗「情境劇情」的動畫舞台：角色圖案（純裝飾 SVG）＋依序跳出的對話框。
// 每個劇情在 data/public-scenarios.json 用 setting（場景）與 actors（誰是誰、自稱什麼）描述；
// 這裡只負責畫。沒有任何使用者輸入；台詞與說明一律用 textContent 放入，不經 innerHTML。
// 動畫全部是 CSS（animation-delay 排時間），台詞一開始就在畫面結構裡（讀螢幕軟體讀得到）；
// 系統設定「減少動態」時，style.css 會讓一切直接顯示。
(function () {
  const SK = '#f0c4a0';
  const head = (skin = SK) => `<circle cx="60" cy="52" r="28" fill="${skin}"/><circle cx="32" cy="55" r="5" fill="${skin}"/><circle cx="88" cy="55" r="5" fill="${skin}"/><rect x="52" y="76" width="16" height="14" fill="${skin}"/>`;
  const eyes = (y = 50, c = '#1b2a35') => `<circle cx="49" cy="${y}" r="2.8" fill="${c}"/><circle cx="71" cy="${y}" r="2.8" fill="${c}"/>`;
  const MOUTH = '#8a4b3a';
  const smile = `<path d="M50 63 Q60 73 70 63" stroke="${MOUTH}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  const grin = `<path d="M46 62 Q60 80 74 62 Z" fill="#fff" stroke="${MOUTH}" stroke-width="2" stroke-linejoin="round"/>`;
  const flat = `<path d="M52 66 H68" stroke="${MOUTH}" stroke-width="2.6" stroke-linecap="round"/>`;
  const suit = (c, shirt = '#fff') => `<path d="M12 140 Q12 94 44 86 L76 86 Q108 94 108 140Z" fill="${c}"/><path d="M47 86 L60 110 L73 86Z" fill="${shirt}"/>`;
  const AV = {
    teacher: `<g class="ps-float"><path d="M92 30 l9 -9 l7 6 l11 -14" stroke="#19a34a" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M122 13 l-1 8 l-8 -2" stroke="#19a34a" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
      ${suit('#24324a')}<path d="M60 102 L55 114 L60 134 L65 114Z" fill="#d9a21b"/><path d="M44 90 L52 130 M76 90 L68 130" stroke="#00000030" stroke-width="2"/>
      <circle cx="87" cy="104" r="6" fill="#e8b92c" stroke="#b88a1a" stroke-width="1.4"/><text x="87" y="108" text-anchor="middle" font-size="9" font-weight="800" fill="#7a5a00" font-family="sans-serif">師</text>
      ${head()}<path d="M31 48 Q28 18 60 18 Q92 18 89 48 Q84 31 60 31 Q36 31 31 48Z" fill="#3a3a44"/><path d="M31 48 Q30 40 34 36 M89 48 Q90 40 86 36" stroke="#cfd4d9" stroke-width="3" fill="none"/>
      ${eyes()}<g stroke="#b88a1a" stroke-width="2" fill="#ffffff22"><circle cx="49" cy="50" r="9"/><circle cx="71" cy="50" r="9"/><path d="M58 50 H62"/></g>${grin}`,
    assistant: `${suit('#e0644f', '#f6e7e2')}<rect x="76" y="98" width="20" height="12" rx="3" fill="#fff"/><path d="M80 104 h12" stroke="#b9c3cb" stroke-width="2"/>
      <path d="M86 36 Q116 40 104 88 Q98 62 84 48Z" fill="#6a3d2a"/>${head()}<path d="M31 50 Q28 18 60 18 Q92 18 89 50 Q80 32 60 32 Q40 32 31 50Z" fill="#6a3d2a"/>
      <circle cx="100" cy="42" r="5" fill="#e0644f"/>${eyes()}<path d="M40 56 q-3 0 -3 3 M80 56 q3 0 3 3" stroke="none"/>${smile}
      <path d="M29 56 Q26 14 60 14 Q94 14 91 56" stroke="#222831" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="24" y="50" width="9" height="15" rx="4" fill="#222831"/><path d="M28 66 Q30 76 44 74" stroke="#222831" stroke-width="2.4" fill="none"/><circle cx="46" cy="74" r="3" fill="#222831"/>`,
    service: `<g class="ps-float"><circle cx="104" cy="30" r="13" fill="#2f8f83"/><path d="M98 25 q-1 -3 2 -3 l3 4 q1 2 -2 3 q1 4 5 5 q2 -3 4 -1 l3 3 q0 3 -3 3 q-10 -1 -12 -11z" fill="#fff"/></g>
      ${suit('#2f8f83', '#e6f4f1')}<path d="M54 92 L60 100 L66 92" stroke="#00000030" stroke-width="2" fill="none"/>${head()}<path d="M31 50 Q29 20 60 20 Q91 20 89 50 Q82 34 60 34 Q38 34 31 50Z" fill="#2b2a33"/>
      ${eyes()}${smile}<path d="M29 56 Q26 14 60 14 Q94 14 91 56" stroke="#222831" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="24" y="50" width="9" height="15" rx="4" fill="#222831"/><path d="M28 66 Q30 76 44 74" stroke="#222831" stroke-width="2.4" fill="none"/><circle cx="46" cy="74" r="3" fill="#222831"/>`,
    bank: `${suit('#3b5b86', '#fff')}<path d="M36 90 L44 140 M84 90 L76 140" stroke="#2a4468" stroke-width="3"/><path d="M52 90 L60 100 L68 90" stroke="#0e2a3d" stroke-width="2" fill="none"/>
      <path d="M60 100 V114" stroke="#c0503f" stroke-width="2"/><rect x="66" y="108" width="22" height="14" rx="3" fill="#fff" stroke="#b9c3cb"/><path d="M70 114 h14 M70 118 h9" stroke="#8aa0b0" stroke-width="2"/>
      ${head()}<path d="M31 48 Q30 22 60 22 Q90 22 89 48 Q84 34 60 34 Q36 34 31 48Z" fill="#2b2a33"/>${eyes()}${smile}`,
    official: `${suit('#1f2630', '#f2f4f6')}<path d="M60 100 L56 112 L60 132 L64 112Z" fill="#8a2b2b"/><path d="M82 100 l7 -3 l7 3 v8 q0 6 -7 9 q-7 -3 -7 -9z" fill="#d9a21b" stroke="#a87a10" stroke-width="1.2"/>
      ${head()}<path d="M31 46 Q29 20 60 20 Q91 20 89 46 Q82 30 60 30 Q38 30 31 46Z" fill="#1b1b22"/>${eyes(51)}<path d="M40 41 L56 46 M80 41 L64 46" stroke="#1b1b22" stroke-width="3" stroke-linecap="round"/>${flat}`,
    agent: `${suit('#586577', '#eef1f4')}<rect x="52" y="96" width="16" height="24" rx="2" fill="#8aa0b0"/><rect x="74" y="104" width="24" height="17" rx="3" fill="#fff" stroke="#b9c3cb"/><path d="M79 110 h14 M79 115 h9" stroke="#8aa0b0" stroke-width="2"/>
      ${head()}<path d="M31 46 Q29 20 60 20 Q91 20 89 46 Q82 30 60 30 Q38 30 31 46Z" fill="#4a3a30"/>${eyes(51)}<g stroke="#2b2a33" stroke-width="2" fill="#ffffff22"><circle cx="49" cy="51" r="8"/><circle cx="71" cy="51" r="8"/><path d="M57 51 H63"/></g>${flat}`,
    date: `<g class="ps-float"><path d="M98 32 q-6 -8 -12 -2 q-4 6 12 18 q16 -12 12 -18 q-6 -6 -12 2z" fill="#e0527a"/></g>
      ${suit('#7a5c8a', '#f3ecf7')}${head('#f3cfb0')}<path d="M30 52 Q24 16 60 16 Q96 16 90 52 Q92 34 76 28 Q62 38 44 28 Q28 34 30 52Z" fill="#5a3b2a"/>
      ${eyes()}<circle cx="42" cy="62" r="5" fill="#e0684f" opacity=".3"/><circle cx="78" cy="62" r="5" fill="#e0684f" opacity=".3"/>${smile}`,
  };

  const SETTINGS = {
    line: ['💬', '投資群組聊天室'],
    call: ['📞', '來電中…'],
    dating: ['💗', '交友軟體・聊天中'],
    bank: ['🏦', '銀行櫃檯'],
    friend: ['🙂', '朋友關心你'],
    story: ['📖', '情境'],
  };
  const TYPING = 0.8; // 「…」輸入中的秒數
  const GAP = 0.9; // 一句講完到下一句開始的間隔
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  // build({ setting, actors, scene }) → { el, wait }：wait＝所有台詞演完要幾秒（題目與選項在這之後才淡入）
  function build({ setting, actors, scene }) {
    const key = SETTINGS[setting] ? setting : 'story';
    const root = el('section', `pstage set-${key}`);
    root.setAttribute('role', 'group'); root.setAttribute('aria-label', '情境畫面');
    const bar = el('div', 'ps-bar'); bar.append(el('span', 'ps-bar-ico', SETTINGS[key][0]), el('span', null, SETTINGS[key][1]));
    const body = el('div', 'ps-body');
    const narr = (scene || []).filter((m) => m.who === '情境');
    if (narr.length) { const n = el('div', 'ps-narr'); narr.forEach((m) => n.append(el('p', null, m.text))); body.append(n); }
    let t = narr.length ? 0.5 : 0.2;
    (scene || []).filter((m) => m.who !== '情境').forEach((m) => {
      const a = (actors && actors[m.who]) || { avatar: 'agent', name: m.who, caption: '' };
      const svgMarkup = AV[a.avatar] || AV.agent;
      const row = el('div', 'ps-row'); row.style.setProperty('--d', `${t.toFixed(2)}s`); row.style.setProperty('--say', `${(t + TYPING).toFixed(2)}s`);
      const who = el('div', 'ps-who');
      const fig = el('div', 'ps-fig'); fig.setAttribute('aria-hidden', 'true');
      fig.innerHTML = `<svg viewBox="-6 0 140 140" xmlns="http://www.w3.org/2000/svg">${svgMarkup}</svg>`; // 固定模板
      const plate = el('div', 'ps-plate'); plate.append(el('b', null, a.name || m.who)); if (a.caption) plate.append(el('span', null, a.caption));
      who.append(fig, plate);
      const wrap = el('div', 'ps-say');
      const typing = el('div', 'ps-typing'); typing.setAttribute('aria-hidden', 'true'); typing.append(el('i'), el('i'), el('i'));
      wrap.append(typing, el('div', 'ps-bubble', m.text));
      row.append(who, wrap); body.append(row);
      t += TYPING + GAP + Math.min(1.2, m.text.length / 60); // 字多的句子多停一下
    });
    root.append(bar, body);
    return { el: root, wait: t + 0.1 };
  }
  // 話術辨識（只在民眾作答後顯示，避免提前給答案）：依台詞關鍵字標出常見詐騙手法
  const TACTICS = [
    [/保證|穩賺|獲利|翻倍|報酬|老師帶/, '保證獲利話術'],
    [/不要告訴|保密|別跟|不能說|偵查不公開/, '要求保密'],
    [/馬上|立刻|今天|限時|來不及|最後|快點|現在就/, '製造急迫'],
    [/檢察官|法院|警察|監管|凍結|洗錢|涉案|通緝/, '假冒公權力'],
    [/匯款|轉帳|匯到|轉到|點數|代墊|保證金|手續費|解凍/, '要求付款'],
    [/點連結|下載|APP|驗證碼|密碼|帳號/, '騙取資料'],
  ];
  // mountScrollStage(root)：捲動時舞台微幅 3D 轉場、台詞依序聚焦；民眾作答（.pub-fb 出現）後，浮現話術警示標籤。
  function mountScrollStage(root) {
    if (!root || root.dataset.scrollStage) return;
    root.dataset.scrollStage = '1';
    const M = window.ShieldMotion; const gsap = window.gsap; const ST = window.ScrollTrigger;
    const rows = [...root.querySelectorAll('.ps-row')];
    for (const row of rows) {
      const bubble = row.querySelector('.ps-bubble'); if (!bubble) continue;
      const hit = TACTICS.find(([re]) => re.test(bubble.textContent || ''));
      if (!hit) continue;
      const pill = el('span', 'ps-callout', `⚠ ${hit[1]}`); pill.hidden = true;
      row.querySelector('.ps-say').append(pill);
    }
    const reveal = () => {
      const pills = [...root.querySelectorAll('.ps-callout')];
      if (!pills.length || !pills[0].hidden) return;
      pills.forEach((p) => { p.hidden = false; });
      if (M && M.enabled && gsap) gsap.from(pills, { z: -60, rotateX: -35, opacity: 0, y: 8, duration: 0.6, stagger: 0.12, ease: 'back.out(1.7)', clearProps: 'transform,opacity' });
    };
    const host = root.parentElement;
    if (host) {
      const check = () => { const fb = host.querySelector('.pub-fb'); if (fb && !fb.hidden) reveal(); };
      new MutationObserver(check).observe(host, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    }
    if (!M || !M.enabled || !gsap) return;
    try {
      root.classList.add('ps-3d');
      if (ST) {
        gsap.fromTo(root, { rotateX: 9, rotateY: -4, scale: 0.97 }, { rotateX: 0, rotateY: 0, scale: 1, ease: 'none', scrollTrigger: { trigger: root, start: 'top 95%', end: 'top 35%', scrub: 0.6 } });
        for (const row of rows) {
          ST.create({ trigger: row, start: 'top 70%', end: 'bottom 40%', toggleClass: 'ps-focus' });
        }
      }
    } catch { /* 捲動敘事失敗不影響劇情 */ }
  }
  window.PubStage = { build, mountScrollStage, SETTINGS, AVATARS: Object.keys(AV) };
})();
