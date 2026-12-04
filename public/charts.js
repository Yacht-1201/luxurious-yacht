'use strict';
// ShieldLab 自製圖表：純 SVG，繪圖本身不依賴外部套件。
// 每張圖一建立就帶 role="img"、<title>、aria-label 與正確數字文字（同步讀 DOM 的測試不受動畫影響）。
// 動態遙測：motion-core.js 開啟動態時（GSAP 由 CDN 載入），圖表進入可視範圍才由 GSAP + ScrollTrigger 播放展開動畫；
// 動畫只改 transform／筆畫偏移，最後狀態與原圖相同；減少動態、CDN 未載入或自動化測試時完全不動。
window.shieldCharts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const COLOR = {
    navy: '#0e2a3d', teal: '#12877f', accent: '#f5a524', bad: '#b03a2e', warn: '#cf8a1a',
    info: '#26609f', good: '#1b7a4b', grid: '#d5dee5', muted: '#5d6f7b', soft: '#c4d2dc', ink: '#14232d',
  };
  const LEVEL_COLOR = { fit: COLOR.good, acceptable: COLOR.teal, weak: COLOR.warn, unfit: COLOR.bad };

  function el(tag, attrs, ...kids) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, String(v));
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }
  const text = (x, y, str, attrs) => el('text', { x, y, 'font-size': 12, fill: COLOR.ink, ...attrs }, str);
  function frame(w, h, label, ...kids) {
    return el('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart', role: 'img', 'aria-label': label, preserveAspectRatio: 'xMidYMid meet' },
      el('title', null, label), kids);
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fmt = (n) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());

  // 橫條圖：rows = [{label, value, display, color, tag}]
  function hbars({ rows, max, width = 560, rowH = 34, labelW = 138, valueW = 70, label = '橫條圖' }) {
    const top = max || Math.max(1, ...rows.map((r) => r.value));
    const barW = width - labelW - valueW;
    const h = rows.length * rowH + 6;
    const g = rows.map((r, i) => {
      const y = i * rowH + 4;
      const w = Math.max(r.value > 0 ? 3 : 0, (r.value / top) * barW);
      return el('g', null,
        text(labelW - 8, y + rowH / 2 + 1, r.label, { 'text-anchor': 'end', 'dominant-baseline': 'middle', 'font-size': 13 }),
        el('rect', { x: labelW, y: y + 5, width: barW, height: rowH - 14, rx: 5, fill: '#eef3f6' }),
        el('rect', { x: labelW, y: y + 5, width: w, height: rowH - 14, rx: 5, fill: r.color || COLOR.teal }),
        text(labelW + w + 8, y + rowH / 2 + 1, r.display ?? fmt(r.value), { 'dominant-baseline': 'middle', 'font-size': 13, 'font-weight': 700 }));
    });
    return frame(width, h, `${label}：${rows.map((r) => `${r.label} ${r.display ?? r.value}`).join('、')}`, g);
  }

  // 儀表（半圓）：value / max，中間大字
  function gauge({ value, max = 100, color = COLOR.teal, sub = '分', label = '分數儀表', base = null }) {
    const cx = 130; const cy = 118; const r = 92;
    const arc = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
    const pct = clamp(value / max, 0, 1) * 100;
    const basePct = base == null ? null : clamp(base / max, 0, 1) * 100;
    return frame(260, 150, `${label}：${fmt(value)} / ${max}`,
      el('path', { d: arc, fill: 'none', stroke: '#e3ebf0', 'stroke-width': 18, 'stroke-linecap': 'round' }),
      basePct != null ? el('path', { d: arc, fill: 'none', stroke: color, 'stroke-opacity': 0.45, 'stroke-width': 18, 'stroke-linecap': 'round', pathLength: 100, 'stroke-dasharray': `${basePct} 100` }) : null,
      pct > 0 ? el('path', { d: arc, fill: 'none', stroke: color, 'stroke-width': 18, 'stroke-linecap': 'round', pathLength: 100, 'stroke-dasharray': `${pct} 100`, class: 'gauge-fill' }) : null,
      text(cx, cy - 20, fmt(value), { 'text-anchor': 'middle', 'font-size': 42, 'font-weight': 800, fill: COLOR.navy }),
      text(cx, cy + 2, sub, { 'text-anchor': 'middle', 'font-size': 13, fill: COLOR.muted }),
      text(cx - r, cy + 22, '0', { 'text-anchor': 'middle', 'font-size': 11, fill: COLOR.muted }),
      text(cx + r, cy + 22, String(max), { 'text-anchor': 'middle', 'font-size': 11, fill: COLOR.muted }));
  }

  // 堆疊條：parts = [{label, value, color}]，各段直接標數字，下方圖例
  function stackbar({ parts, width = 560, label = '堆疊條' }) {
    const total = parts.reduce((n, p) => n + p.value, 0) || 1;
    const barH = 30;
    let x = 0;
    const segs = [];
    for (const p of parts) {
      if (p.value <= 0) continue;
      const w = (p.value / total) * width;
      segs.push(el('rect', { x, y: 4, width: Math.max(w - 2, 1), height: barH, rx: 4, fill: p.color }),
        w > 26 ? text(x + (w - 2) / 2, 4 + barH / 2 + 1, String(p.value), { 'text-anchor': 'middle', 'dominant-baseline': 'middle', fill: '#fff', 'font-weight': 700, 'font-size': 13 }) : null);
      x += w;
    }
    if (!segs.length) segs.push(el('rect', { x: 0, y: 4, width, height: barH, rx: 4, fill: '#eef3f6' }));
    // 圖例：每列最多 3 項
    const legend = parts.map((p, i) => {
      const col = i % 3; const row = Math.floor(i / 3);
      const lx = col * (width / 3); const ly = barH + 24 + row * 20;
      return el('g', null, el('rect', { x: lx, y: ly - 10, width: 11, height: 11, rx: 2, fill: p.color }),
        text(lx + 16, ly, `${p.label} ${p.value}`, { 'font-size': 12 }));
    });
    const h = barH + 30 + Math.ceil(parts.length / 3) * 20;
    return frame(width, h, `${label}：${parts.map((p) => `${p.label} ${p.value}`).join('、')}`, segs, legend);
  }

  // 雷達圖：axes = [{label, value(0–1), display}]；可疊第二組 compare
  function radar({ axes, compare = null, color = COLOR.teal, label = '能力雷達圖' }) {
    const W = 340; const H = 300; const cx = W / 2; const cy = 150; const R = 92; const n = axes.length;
    const pt = (i, v) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      return [cx + Math.cos(a) * R * v, cy + Math.sin(a) * R * v];
    };
    const poly = (vals) => vals.map((v, i) => pt(i, clamp(v, 0, 1)).map((q) => q.toFixed(1)).join(',')).join(' ');
    const rings = [0.25, 0.5, 0.75, 1].map((v) => el('polygon', { points: poly(axes.map(() => v)), fill: 'none', stroke: COLOR.grid, 'stroke-width': 1 }));
    const spokes = axes.map((_, i) => { const [x, y] = pt(i, 1); return el('line', { x1: cx, y1: cy, x2: x, y2: y, stroke: COLOR.grid }); });
    const labels = axes.map((a, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const lx = cx + Math.cos(ang) * (R + 16); const ly = cy + Math.sin(ang) * (R + 16);
      const anchor = Math.abs(Math.cos(ang)) < 0.2 ? 'middle' : Math.cos(ang) > 0 ? 'start' : 'end';
      return el('g', null,
        text(lx, ly - 2, a.label, { 'text-anchor': anchor, 'font-size': 12.5, 'font-weight': 600 }),
        text(lx, ly + 13, a.display ?? `${Math.round(a.value * 100)}%`, { 'text-anchor': anchor, 'font-size': 12, fill: COLOR.muted }));
    });
    const dots = axes.map((a, i) => { const [x, y] = pt(i, clamp(a.value, 0, 1)); return el('circle', { cx: x, cy: y, r: 3.5, fill: color }); });
    return frame(W, H, `${label}：${axes.map((a) => `${a.label} ${a.display ?? Math.round(a.value * 100) + '%'}`).join('、')}`,
      rings, spokes,
      compare ? el('polygon', { points: poly(compare), fill: COLOR.accent, 'fill-opacity': 0.12, stroke: COLOR.accent, 'stroke-width': 2, 'stroke-dasharray': '4 3' }) : null,
      el('polygon', { points: poly(axes.map((a) => a.value)), fill: color, 'fill-opacity': 0.22, stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }),
      dots, labels);
  }

  // 折線圖：points = [{y, color, tip}]；threshold = {y, label}
  function line({ points, yMax = 100, width = 560, height = 220, threshold = null, yLabel = '', xLabel = '', label = '折線圖' }) {
    const L = 44; const Rm = 16; const T = 14; const B = 36;
    const pw = width - L - Rm; const ph = height - T - B;
    const xAt = (i) => (points.length === 1 ? L + pw / 2 : L + (i / (points.length - 1)) * pw);
    const yAt = (v) => T + ph - (clamp(v, 0, yMax) / yMax) * ph;
    const grid = [0, 0.5, 1].map((f) => {
      const v = yMax * f; const y = yAt(v);
      return el('g', null, el('line', { x1: L, y1: y, x2: width - Rm, y2: y, stroke: COLOR.grid, 'stroke-dasharray': f === 0 ? null : '3 4' }),
        text(L - 8, y + 4, fmt(v), { 'text-anchor': 'end', 'font-size': 11, fill: COLOR.muted }));
    });
    const step = Math.max(1, Math.ceil(points.length / 12));
    const xt = points.map((_, i) => ((i % step === 0 || i === points.length - 1)
      ? text(xAt(i), height - B + 18, String(i + 1), { 'text-anchor': 'middle', 'font-size': 11, fill: COLOR.muted }) : null));
    const path = points.length > 1 ? el('polyline', { points: points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`).join(' '), fill: 'none', stroke: COLOR.navy, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }) : null;
    const dots = points.map((p, i) => el('circle', { cx: xAt(i), cy: yAt(p.y), r: 5, fill: p.color || COLOR.navy, stroke: '#fff', 'stroke-width': 2 }, p.tip ? el('title', null, p.tip) : null));
    const th = threshold ? el('g', null,
      el('line', { x1: L, y1: yAt(threshold.y), x2: width - Rm, y2: yAt(threshold.y), stroke: COLOR.bad, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 }),
      text(width - Rm - 2, yAt(threshold.y) - 5, threshold.label, { 'text-anchor': 'end', 'font-size': 11, fill: COLOR.bad })) : null;
    return frame(width, height, `${label}：${points.map((p, i) => `${i + 1}→${fmt(p.y)}`).join('、')}`,
      grid, th, path, dots, xt,
      xLabel ? text(L + pw / 2, height - 4, xLabel, { 'text-anchor': 'middle', 'font-size': 11, fill: COLOR.muted }) : null,
      yLabel ? text(4, 10, yLabel, { 'font-size': 11, fill: COLOR.muted }) : null);
  }

  // 甜甜圈：parts = [{label, value, color}]
  function donut({ parts, centerText = '', centerSub = '', label = '比例圖' }) {
    const W = 260; const cx = 90; const cy = 90; const r = 62; const sw = 26;
    const total = parts.reduce((n, p) => n + p.value, 0);
    const circ = 2 * Math.PI * r;
    let acc = 0;
    const arcs = total ? parts.filter((p) => p.value > 0).map((p) => {
      const len = (p.value / total) * circ;
      const node = el('circle', { cx, cy, r, fill: 'none', stroke: p.color, 'stroke-width': sw, 'stroke-dasharray': `${Math.max(len - 2, 0.5)} ${circ}`, 'stroke-dashoffset': -acc, transform: `rotate(-90 ${cx} ${cy})` });
      acc += len;
      return node;
    }) : [el('circle', { cx, cy, r, fill: 'none', stroke: '#eef3f6', 'stroke-width': sw })];
    const legend = parts.map((p, i) => el('g', null,
      el('rect', { x: 186, y: 30 + i * 22, width: 11, height: 11, rx: 2, fill: p.color }),
      text(202, 40 + i * 22, `${p.label} ${p.value}`, { 'font-size': 12 })));
    return frame(Math.max(W, 330), 180, `${label}：${parts.map((p) => `${p.label} ${p.value}`).join('、')}`, arcs,
      text(cx, cy + 2, centerText, { 'text-anchor': 'middle', 'font-size': 26, 'font-weight': 800, fill: COLOR.navy }),
      text(cx, cy + 20, centerSub, { 'text-anchor': 'middle', 'font-size': 11, fill: COLOR.muted }), legend);
  }

  // 熱度圖：rows = [{label, cells:[{value(0–1|null), text}]}]；顏色分三段，格內同時寫數字（不靠顏色單獨傳達）
  function heatmap({ cols, rows, width = 560, label = '熱度圖' }) {
    const labelW = 96; const headH = 40; const rowH = 30;
    const cw = (width - labelW) / cols.length;
    const h = headH + rows.length * rowH + 4;
    const tone = (v) => (v == null ? { bg: '#eef3f6', fg: COLOR.muted }
      : v >= 0.7 ? { bg: '#cdeedd', fg: '#14573a' } : v >= 0.4 ? { bg: '#fcf0d4', fg: '#7b5209' } : { bg: '#f4cfca', fg: '#8a2a20' });
    const head = cols.map((c, i) => text(labelW + cw * i + cw / 2, headH - 10, c, { 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 600 }));
    const body = rows.map((r, ri) => {
      const y = headH + ri * rowH;
      return el('g', null,
        text(labelW - 8, y + rowH / 2 + 1, r.label.length > 6 ? `${r.label.slice(0, 6)}…` : r.label, { 'text-anchor': 'end', 'dominant-baseline': 'middle', 'font-size': 12.5 }),
        r.cells.map((c, ci) => {
          const t = tone(c.value);
          return el('g', null,
            el('rect', { x: labelW + cw * ci + 2, y: y + 2, width: cw - 4, height: rowH - 4, rx: 5, fill: t.bg }),
            text(labelW + cw * ci + cw / 2, y + rowH / 2 + 1, c.text, { 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: t.fg }));
        }));
    });
    const svg = frame(width, h, `${label}：${rows.map((r) => `${r.label} ${r.cells.map((c, i) => `${cols[i]} ${c.text}`).join('、')}`).join('；')}`, head, body);
    svg.style.maxHeight = 'none';
    return svg;
  }

  // 走勢小圖（表格內用）：values = 0–100 的分數
  function spark({ values, width = 110, height = 30, color = COLOR.navy, label = '走勢' }) {
    const pad = 4;
    const xAt = (i) => (values.length === 1 ? width / 2 : pad + (i / (values.length - 1)) * (width - pad * 2));
    const yAt = (v) => height - pad - (clamp(v, 0, 100) / 100) * (height - pad * 2);
    const last = values.length - 1;
    return el('svg', { viewBox: `0 0 ${width} ${height}`, class: 'spark', width, height, role: 'img', 'aria-label': `${label}：${values.join('、')}` },
      el('title', null, `${label}：${values.join('、')}`),
      values.length > 1 ? el('polyline', { points: values.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }) : null,
      el('circle', { cx: xAt(last), cy: yAt(values[last]), r: 3.5, fill: COLOR.accent, stroke: '#fff', 'stroke-width': 1.5 }));
  }

  // 進場動畫：依圖表種類展開；同一張圖只播一次
  function animate(svg) {
    const M = window.ShieldMotion; const gsap = window.gsap;
    if (!svg || !M || !M.enabled || !gsap || svg.dataset.animated) return;
    svg.dataset.animated = '1';
    const kind = svg.dataset.chart || (svg.classList.contains('spark') ? 'spark' : '');
    const play = () => {
      try {
        const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
        const draw = (nodes, d = 0.9) => nodes.forEach((n) => {
          if (typeof n.getTotalLength !== 'function') return;
          const len = n.getTotalLength(); if (!len) return;
          tl.fromTo(n, { strokeDasharray: len, strokeDashoffset: len }, { strokeDashoffset: 0, duration: d, clearProps: 'strokeDasharray,strokeDashoffset' }, 0);
        });
        const strokes = [...svg.querySelectorAll('path, polyline')].filter((n) => (n.getAttribute('fill') === 'none' || !n.getAttribute('fill')) && n.getAttribute('stroke') && !n.getAttribute('stroke-dasharray'));
        if (kind === 'hbars' || kind === 'stackbar') {
          tl.from(svg.querySelectorAll('rect'), { scaleX: 0, transformOrigin: '0% 50%', duration: 0.8, stagger: 0.04, clearProps: 'transform' }, 0);
        } else if (kind === 'heatmap') {
          tl.from(svg.querySelectorAll('rect'), { opacity: 0, scale: 0.6, transformOrigin: '50% 50%', duration: 0.45, stagger: { each: 0.008, from: 'start' }, clearProps: 'transform,opacity' }, 0);
        } else if (kind === 'radar') {
          tl.from(svg.querySelectorAll('polygon[fill-opacity]'), { scale: 0, transformOrigin: '50% 50%', duration: 0.9, ease: 'back.out(1.4)', clearProps: 'transform' }, 0);
        } else if (kind === 'gauge' || kind === 'donut') {
          draw(strokes, 1.1);
          tl.from(svg.querySelectorAll('circle'), { opacity: 0, duration: 0.5, clearProps: 'opacity' }, 0);
        } else if (kind === 'line' || kind === 'spark') {
          draw(strokes, 1.0);
          tl.from(svg.querySelectorAll('circle'), { scale: 0, transformOrigin: '50% 50%', duration: 0.4, stagger: 0.05, ease: 'back.out(2)', clearProps: 'transform' }, 0.3);
        }
      } catch { /* 動畫失敗不影響圖表 */ }
    };
    const ST = window.ScrollTrigger;
    if (ST) ST.create({ trigger: svg, start: 'top 92%', once: true, onEnter: play });
    else play();
  }
  const api = { COLOR, LEVEL_COLOR, heatmap, spark, hbars, gauge, stackbar, radar, line, donut };
  for (const k of ['heatmap', 'spark', 'hbars', 'gauge', 'stackbar', 'radar', 'line', 'donut']) {
    const fn = api[k];
    api[k] = (...args) => { const svg = fn(...args); try { svg.setAttribute('data-chart', k); } catch { /* 不影響圖表 */ } return svg; };
  }
  api.animate = animate;
  return api;
})();
