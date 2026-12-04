// 櫃台場景（純裝飾的 SVG）：客戶外觀依年齡層／性別換人，表情依「耐心值」分階段變化，後方排隊的人也跟著不耐煩。
// 表情只看櫃員怎麼問（耐心、模糊、重複），不依案情，所以不會洩漏任何未揭露的事。
// 輸入只有固定模板、數字與白名單字串，沒有任何使用者輸入。
(function () {
  const SKIN = ['#f0c4a0', '#e8b48c', '#d99f78', '#f5d0b0'];
  const HAIR = ['#2b2a33', '#3a2a22', '#5a3b2a', '#1f2430'];
  const CLOTH = {
    youth: ['#e0644f', '#3c8d6e', '#6a5acd', '#d9942a'],
    middle: ['#2f7aa1', '#46536b', '#7a5c8a', '#3f7f6e'],
    senior: ['#8a6a4f', '#6f7f5a', '#7a4f5a', '#4f6a7a'],
  };
  const QUEUE_COLORS = ['#6f8fa6', '#a78b72', '#6c9a88', '#9d84b0', '#8fa676', '#bb8577'];
  const pick = (arr, seed, shift) => arr[Math.floor(seed / shift) % arr.length];

  // ── 表情：calm 平靜 → uneasy 有點不安 → irritated 不耐煩 → furious 快要發火；confused／thinking 是情境表情
  const EYE = (y = -3) => `<g class="blink"><circle cx="-9" cy="${y}" r="2.8" fill="#1b2a35"/><circle cx="9" cy="${y}" r="2.8" fill="#1b2a35"/></g>`;
  const BROW = 'stroke="#2b2a33" stroke-width="2" fill="none" stroke-linecap="round"';
  const MOUTH = 'stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"';
  const FACES = {
    calm: `${EYE()}<path d="M-14 -11 Q-9 -14 -4 -11 M4 -11 Q9 -14 14 -11" ${BROW}/><path d="M-7 11 Q0 17 7 11" ${MOUTH}/>`,
    uneasy: `${EYE()}<path d="M-14 -10 Q-9 -14 -4 -12 M4 -12 Q9 -14 14 -10" ${BROW}/><path d="M-6 13 Q0 11 6 13" ${MOUTH}/>
      <path d="M24 -14 q-4 7 0 10 q4 -3 0 -10z" fill="#6ec6ff" opacity=".85"/>`,
    irritated: `${EYE(-2)}<path d="M-15 -14 L-4 -9 M15 -14 L4 -9" stroke="#2b2a33" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <path d="M-8 16 Q0 10 8 16" ${MOUTH}/><path d="M30 -16 q-6 9 0 13 q6 -4 0 -13z" fill="#6ec6ff"/>
      <circle cx="-17" cy="6" r="5" fill="#e0684f" opacity=".28"/><circle cx="17" cy="6" r="5" fill="#e0684f" opacity=".28"/>`,
    furious: `<g><path d="M-14 -3 L-5 -1 M14 -3 L5 -1" stroke="#1b2a35" stroke-width="3" stroke-linecap="round"/></g>
      <path d="M-16 -15 L-4 -8 M16 -15 L4 -8" stroke="#2b2a33" stroke-width="3" fill="none" stroke-linecap="round"/>
      <path d="M-8 17 Q0 8 8 17 Q0 14 -8 17Z" fill="#7a2a22" stroke="#7a2a22" stroke-width="1.5" stroke-linejoin="round"/>
      <circle cx="-17" cy="6" r="6" fill="#e0402f" opacity=".42"/><circle cx="17" cy="6" r="6" fill="#e0402f" opacity=".42"/>
      <g class="floaty"><path d="M26 -34 l6 6 M32 -34 l-6 6 M34 -30 h-9" stroke="#d63a2a" stroke-width="3" stroke-linecap="round"/></g>
      <g class="steam"><circle cx="-20" cy="-34" r="4" fill="#fff" opacity=".8"/><circle cx="-27" cy="-43" r="5" fill="#fff" opacity=".6"/></g>`,
    confused: `${EYE()}<path d="M-14 -15 Q-9 -19 -4 -14 M4 -9 L14 -11" ${BROW}/><path d="M-7 13 Q-3 10 1 13 Q5 16 8 12" ${MOUTH}/>
      <text class="floaty" x="30" y="-34" font-size="28" font-weight="800" fill="#e0a21a" font-family="sans-serif">?</text>`,
    thinking: `${EYE(-6)}<path d="M-14 -13 Q-9 -16 -4 -13 M4 -13 Q9 -16 14 -13" ${BROW}/><path d="M-6 13 H6" stroke="#8a4b3a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      <g><circle class="dot" cx="34" cy="-30" r="3" fill="#5d6f7b"/><circle class="dot" cx="43" cy="-38" r="4" fill="#5d6f7b"/><circle class="dot" cx="55" cy="-48" r="6" fill="#5d6f7b"/></g>`,
  };
  const LABEL = { calm: '平靜', uneasy: '有點不安', irritated: '不耐煩', furious: '快要發火', confused: '有點困惑', thinking: '思考中' };

  function expressionOf(mood, patience) {
    const p = Number.isFinite(Number(patience)) ? Number(patience) : 100;
    if (mood === 'thinking') return mood;
    if (mood === 'confused' && p >= 40) return mood; // 耐心已經很低時，生氣比困惑明顯
    if (p < 20) return 'furious';
    if (p < 40 || mood === 'impatient') return 'irritated';
    if (p < 65) return 'uneasy';
    return 'calm';
  }

  // ── 客戶本人：年齡層（頭髮、服裝、配件）× 性別 × 種子（膚色、髮色、衣服顏色）
  function hairSvg(band, g, color) {
    const cap = (c) => `<path d="M-27 -3 Q-30 -34 0 -34 Q30 -34 27 -3 Q22 -19 0 -19 Q-22 -19 -27 -3Z" fill="${c}"/>`;
    if (band === 'youth') {
      return g === 'f'
        ? `${cap(color)}<path d="M25 -12 Q46 -8 40 24 Q36 8 24 2Z" fill="${color}"/><circle cx="27" cy="-10" r="4" fill="#e0644f"/>`
        : `<path d="M-27 -3 Q-32 -37 0 -37 Q32 -37 27 -3 Q24 -18 9 -22 Q1 -13 -9 -21 Q-23 -17 -27 -3Z" fill="${color}"/>`;
    }
    if (band === 'senior') {
      const gray = '#cfd4d9';
      return g === 'f'
        ? `${cap(gray)}<circle cx="0" cy="-37" r="9" fill="${gray}"/>`
        : `<path d="M-27 -3 Q-29 -20 -13 -27 Q0 -21 13 -27 Q29 -20 27 -3 Q23 -12 0 -12 Q-23 -12 -27 -3Z" fill="${gray}"/>`;
    }
    return g === 'f'
      ? `${cap(color)}<path d="M-27 -3 Q-35 20 -24 30 L-19 6Z M27 -3 Q35 20 24 30 L19 6Z" fill="${color}"/>`
      : cap(color);
  }
  function bodySvg(band, g, cloth) {
    const dark = '#00000026';
    if (band === 'youth') {
      return `<path d="M-52 96 Q-52 34 -22 28 L22 28 Q52 34 52 96 Z" fill="${cloth}"/>
        <path d="M-22 28 Q0 46 22 28 Q14 22 0 22 Q-14 22 -22 28Z" fill="${cloth}"/><path d="M-22 28 Q0 46 22 28" stroke="${dark}" stroke-width="3" fill="none"/>
        <path d="M-6 38 V52 M6 38 V52" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
        <path d="M-30 40 L-18 96" stroke="#222831" stroke-width="7" stroke-linecap="round"/>`;
    }
    if (band === 'senior') {
      return `<path d="M-52 96 Q-52 34 -22 28 L22 28 Q52 34 52 96 Z" fill="${cloth}"/>
        <path d="M-11 28 L0 42 L11 28 L0 96 Z" fill="#f2efe6"/><path d="M0 42 V96" stroke="${dark}" stroke-width="2"/>
        <circle cx="-4" cy="56" r="2.2" fill="#f2efe6"/><circle cx="-4" cy="70" r="2.2" fill="#f2efe6"/><circle cx="-4" cy="84" r="2.2" fill="#f2efe6"/>
        <path d="M62 96 L68 50 Q69 38 59 40" stroke="#6b4b2a" stroke-width="4.5" fill="none" stroke-linecap="round"/>`;
    }
    return g === 'f'
      ? `<path d="M-52 96 Q-52 34 -22 28 L22 28 Q52 34 52 96 Z" fill="${cloth}"/><path d="M-14 28 L0 50 L14 28Z" fill="#f2efe6"/>
        <path d="M30 34 L-30 96" stroke="#7a5a3a" stroke-width="5" stroke-linecap="round"/><rect x="-46" y="78" width="26" height="18" rx="4" fill="#8a6644"/>`
      : `<path d="M-52 96 Q-52 34 -22 28 L22 28 Q52 34 52 96 Z" fill="${cloth}"/>
        <path d="M-11 28 L0 42 L11 28" fill="#fff"/><path d="M0 42 L-4 54 L0 82 L4 54Z" fill="#a8362f"/>`;
  }
  function personSvg(look, expr, patience) {
    const L = look || { band: 'middle', gender: 'm', seed: 7, child: false };
    const band = ['youth', 'middle', 'senior'].includes(L.band) ? L.band : 'middle';
    const g = L.gender === 'f' ? 'f' : 'm';
    const seed = Math.abs(Number(L.seed) || 0);
    const skin = pick(SKIN, seed, 3);
    const hair = pick(HAIR, seed, 7);
    const cloth = pick(CLOTH[band], seed, 11);
    const glasses = band === 'senior' || (band === 'middle' && seed % 3 === 0) || (band === 'youth' && seed % 5 === 0);
    const wrinkles = band === 'senior' ? `<path d="M-14 -17 q14 -4 28 0 M-18 3 l-4 2 M18 3 l4 2" stroke="#00000030" stroke-width="1.4" fill="none" stroke-linecap="round"/>` : '';
    const specs = glasses ? `<g stroke="#3b3b44" stroke-width="1.8" fill="#ffffff22"><circle cx="-9" cy="-3" r="7"/><circle cx="9" cy="-3" r="7"/><path d="M-2 -3 H2"/></g>` : '';
    const phones = band === 'youth' && seed % 2 === 0 ? `<path d="M-28 -4 Q0 -48 28 -4" stroke="#222831" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="-33" y="-8" width="9" height="15" rx="4" fill="#222831"/><rect x="24" y="-8" width="9" height="15" rx="4" fill="#222831"/>` : '';
    const child = L.child ? `<g transform="translate(-74 22)"><path d="M-14 40 Q-14 8 0 8 Q14 8 14 40Z" fill="#e9a23b"/><circle r="11" cy="-2" fill="${skin}"/><path d="M-11 -4 Q-10 -15 0 -15 Q10 -15 11 -4 Q5 -9 0 -9 Q-5 -9 -11 -4Z" fill="#2b2a33"/><circle cx="-4" cy="-2" r="1.6" fill="#1b2a35"/><circle cx="4" cy="-2" r="1.6" fill="#1b2a35"/><path d="M-3 4 Q0 6 3 4" stroke="#8a4b3a" stroke-width="1.4" fill="none"/></g>` : '';
    const cls = expr === 'furious' ? 'shake' : expr === 'irritated' ? 'fidget' : '';
    return `<g transform="translate(450 96)">${child}<g class="breathe"><g class="${cls}">
      ${bodySvg(band, g, cloth)}
      <rect x="-8" y="18" width="16" height="14" fill="${skin}"/>
      <circle cx="-26" cy="2" r="4.5" fill="${skin}"/><circle cx="26" cy="2" r="4.5" fill="${skin}"/>
      <circle r="26" fill="${skin}"/>
      ${hairSvg(band, g, hair)}${phones}${wrinkles}
      ${FACES[expr] || FACES.calm}${specs}
    </g></g></g>`;
  }

  // ── 後方排隊：N 位就畫 N 個人（最多 8），越多越擠；等越久、耐心越低，隊伍越不耐煩：看手錶、嘆氣、
  // 輪流抱怨（一次最多三個人開口，每個人的台詞會輪著換）。「等待階段」＝耐心階段與等待時間階段取較高者。
  // 注意：人物的位置只能寫在外層 <g transform>，內層 .qp 才放搖晃動畫——CSS 動畫的 transform 會整個蓋掉屬性裡的 transform，
  // 以前就是這樣讓排隊的人一畫出來就被搬走（只在重畫的瞬間閃現）。
  const WAIT_STEPS = [75, 150, 270]; // 等了幾秒進入 輕微不耐／明顯不耐／快發火（伺服器 FLOW.grumbleSec 會傳進來，這裡是預設）
  const GRUMBLE = {
    1: ['…', '怎麼這麼久喔', '前面還要多久？'],
    2: ['還要多久啊？', '到底好了沒啊？', '我也要辦事耶', '怎麼那麼慢…'],
    3: ['到底好了沒！！', '喂～我趕時間！', '要等到什麼時候！', '你們在辦什麼啊！'],
  };
  const Q0 = 104, QSTEP = 29, QSCALE = 1.2, QFLOOR = 130;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  function waitLevel(sec, steps) {
    const s = num(sec, 0); const w = Array.isArray(steps) && steps.length === 3 ? steps : WAIT_STEPS;
    return s >= w[2] ? 3 : s >= w[1] ? 2 : s >= w[0] ? 1 : 0;
  }
  function levelOf(patience, sec, steps) {
    const p = num(patience, 100);
    return Math.max(p < 20 ? 3 : p < 40 ? 2 : p < 65 ? 1 : 0, waitLevel(sec, steps));
  }
  function queueSvg(queue, level) {
    const n = Math.max(0, Math.min(8, Math.floor(num(queue, 0))));
    const out = [];
    for (let i = 0; i < n; i++) {
      const x = Q0 + i * QSTEP;
      const c = QUEUE_COLORS[i % QUEUE_COLORS.length];
      const tall = [0, 5, -3][i % 3];
      const hair = HAIR[(i * 3 + 1) % HAIR.length];
      const edge = 'stroke="#0e2a3d" stroke-opacity=".35" stroke-width="1"';
      const hat = i % 4 === 1 ? `<path d="M-10 ${-44 + tall} Q0 ${-54 + tall} 10 ${-44 + tall}Z" fill="#4b5d6b"/>` : '';
      const headHair = i % 4 === 1 ? '' : `<path d="M-9 ${-39 + tall} Q0 ${-50 + tall} 9 ${-39 + tall} Q0 ${-43 + tall} -9 ${-39 + tall}Z" fill="${hair}"/>`;
      const phone = level === 0 && i % 3 === 0 ? `<rect x="-3" y="-20" width="7" height="11" rx="1.5" fill="#26313a"/>` : '';
      const arms = level >= 2 && i % 2 === 0 ? `<path d="M-11 -12 Q0 -4 11 -13" stroke="#00000040" stroke-width="3" fill="none" stroke-linecap="round"/>` : '';
      const watch = level >= 1 && i % 3 === 1 ? `<path d="M10 -14 l5 -8" stroke="#00000040" stroke-width="3" stroke-linecap="round"/><circle cx="16" cy="-24" r="3.2" fill="#fff" stroke="#0e2a3d" stroke-width="1.4"/>` : '';
      const sweat = level >= 2 && i % 3 === 2 ? `<path d="M11 ${-46 + tall} q-3 5 0 7 q3 -2 0 -7z" fill="#6ec6ff"/>` : '';
      const anger = level === 3 && i % 3 === 0 ? `<g class="floaty"><path d="M9 ${-56 + tall} l5 5 M14 ${-56 + tall} l-5 5" stroke="#d63a2a" stroke-width="2.6" stroke-linecap="round"/></g>` : '';
      out.push(`<g class="qslot" data-i="${i}" transform="translate(${x} ${QFLOOR}) scale(${QSCALE})"><g class="qp" style="animation-delay:${(i * 0.37).toFixed(2)}s"><circle cy="${-38 + tall}" r="9" fill="${c}" ${edge}/>${headHair}${hat}<path d="M-12 2 Q-12 ${-26 + tall} 0 ${-26 + tall} Q12 ${-26 + tall} 12 2 Z" fill="${c}" ${edge}/>${phone}${arms}${watch}${sweat}${anger}</g></g>`);
    }
    // 抱怨：離櫃台最近的人（最後一位）先開口；等越久、開口的人越多（間隔 5 位，對話框不會疊在一起）
    let bubble = '';
    if (n > 0 && level > 0) {
      const speakers = [];
      for (let k = 0, idx = n - 1; k < level && idx >= 0; k++, idx -= 5) speakers.push(idx);
      const pool = GRUMBLE[level];
      const edgeColor = level === 3 ? '#d63a2a' : '#8fa6b6';
      const textColor = level === 3 ? '#b03a2e' : '#4d6070';
      const SLOT = 3.4; const CYCLE = SLOT * 3;
      speakers.forEach((idx, k) => {
        const bx = Math.max(76, Q0 + idx * QSTEP);
        const lines = [0, 1, 2].map((j) => pool[(k * 2 + j) % pool.length]); // 不同的人說不同的話
        lines.forEach((text, j) => {
          const w = text.length * 12.5 + 18;
          bubble += `<g transform="translate(${bx} 46)"><g class="qsay${j === 0 ? ' first' : ''}" data-speaker="${idx}" style="animation-duration:${CYCLE}s;animation-delay:${(k * 1.7 + j * SLOT).toFixed(2)}s"><rect x="${-w / 2}" y="-15" width="${w}" height="22" rx="9" fill="#fff" stroke="${edgeColor}" stroke-width="1.6"/><path d="M-4 7 L0 14 L5 7Z" fill="#fff" stroke="${edgeColor}" stroke-width="1.6" stroke-linejoin="round"/><rect x="-6" y="5" width="12" height="3" fill="#fff"/><text y="1" text-anchor="middle" font-size="12" font-weight="700" fill="${textColor}" font-family="sans-serif">${text}</text></g></g>`;
        });
      });
    }
    return { people: out.join(''), bubble, level };
  }

  function svg({ mood = 'calm', queue = 1, ticket = 21, patience = 100, look = null, wait = 0, grumble = null }) {
    const expr = expressionOf(mood, patience);
    const level = levelOf(patience, wait, grumble);
    const q = queueSvg(queue, level);
    const no = String(Math.max(0, Number(ticket) || 0)).padStart(3, '0');
    const span = Math.max(Math.min(8, num(queue, 0)), 3);
    const postR = Q0 + (span - 1) * QSTEP + 24;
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
  <path d="M590 40 V28 M590 40 L${q.level >= 2 ? '584 50' : '598 44'}" stroke="#0e2a3d" stroke-width="2.4" stroke-linecap="round"/>
  <rect x="${Q0 - 28}" y="92" width="4" height="38" rx="2" fill="#6b7f8d"/><rect x="${postR}" y="92" width="4" height="38" rx="2" fill="#6b7f8d"/>
  <path d="M${Q0 - 26} 96 Q${(Q0 - 26 + postR + 2) / 2} 110 ${postR + 2} 96" stroke="#c0503f" stroke-width="3" fill="none"/>
  <g class="sc-queue">${q.people}</g>
  <g class="sc-cust">${personSvg(look, expr, patience)}</g>
  <g class="sc-glass"><rect x="330" y="30" width="236" height="112" fill="url(#glass)"/>
  <path d="M350 142 L398 30 M392 142 L432 30" stroke="#fff" stroke-opacity=".28" stroke-width="10"/></g>
  <g class="sc-front"><rect y="140" width="640" height="60" fill="#0e2a3d"/>
  <rect y="140" width="640" height="6" fill="#235a7d"/>
  <rect x="500" y="130" width="52" height="10" rx="2" fill="#f4f7f9"/><rect x="506" y="124" width="46" height="8" rx="2" fill="#dfe8ee"/>
  <rect x="300" y="156" width="100" height="26" rx="5" fill="#f5a524"/>
  <text x="350" y="174" text-anchor="middle" font-size="13" font-weight="700" fill="#3b2600" font-family="sans-serif">櫃員（你）</text>
  </g>
  ${q.bubble}
</svg>`;
  }
  // enhance(container, { expression, patience })：滑鼠微視差（排隊人群、玻璃反光、櫃台前景分層移動），
  // 表情改變時把緊張度送給 WebGL 背景（只用公開的表情與耐心值，不碰案情），並讓怒氣符號、氣泡彈出。
  // SVG 之後被重畫（innerHTML）也沒關係：視差用容器上的 CSS 變數，分層由 style.css 套用。
  function enhance(container, state = {}) {
    if (!container) return;
    const M = window.ShieldMotion; const gsap = window.gsap;
    const prev = container.dataset.expr;
    container.dataset.expr = state.expression || '';
    try { window.dispatchEvent(new CustomEvent('shield:tension', { detail: { expression: state.expression, patience: state.patience } })); } catch { /* 無 CustomEvent 也不影響 */ }
    if (!M || !M.enabled || !gsap) return;
    if (!container.dataset.parallax) {
      container.dataset.parallax = '1';
      const p = { x: 0, y: 0 };
      const apply = () => { container.style.setProperty('--px', p.x.toFixed(3)); container.style.setProperty('--py', p.y.toFixed(3)); };
      const xTo = gsap.quickTo(p, 'x', { duration: 0.6, ease: 'power3.out', onUpdate: apply });
      const yTo = gsap.quickTo(p, 'y', { duration: 0.6, ease: 'power3.out', onUpdate: apply });
      container.addEventListener('pointermove', (e) => { const r = container.getBoundingClientRect(); xTo((e.clientX - r.left) / r.width - 0.5); yTo((e.clientY - r.top) / r.height - 0.5); });
      container.addEventListener('pointerleave', () => { xTo(0); yTo(0); });
    }
    if (prev && prev !== state.expression) {
      try {
        gsap.from(container.querySelectorAll('.floaty, .steam, .sc-cust'), { scale: 0.85, transformOrigin: '50% 100%', duration: 0.7, ease: 'elastic.out(1, 0.45)', clearProps: 'transform' });
      } catch { /* 動畫失敗不影響場景 */ }
    }
  }
  window.Scene = { svg, expressionOf, waitLevel, levelOf, enhance, label: (expr) => LABEL[expr] || LABEL.calm, LABEL };
})();
