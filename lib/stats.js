'use strict';
// 官方統計：165 打詐儀錶板的月資料（財損、受理件數、攔阻金額、各月前五名類型）。
// 資料檔金額單位是萬元；對外一律轉成「元」的整數，並依最新一個月自動滾動出四個期間：
// 最近一個月、近半年、今年累計、去年全年。
const fs = require('node:fs');
const path = require('node:path');

const DATA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'fraud-stats.json'), 'utf8'));
const WAN = 10000;
const yuan = (wan) => Math.round(wan * WAN);
const ym = (m) => { const [y, mo] = m.split('-'); return `${y} 年 ${Number(mo)} 月`; };
const daysIn = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const rangeLabel = (months) => {
  const a = months[0].split('-'); const b = months[months.length - 1].split('-');
  if (months.length === 1) return ym(months[0]);
  return a[0] === b[0] ? `${a[0]} 年 ${Number(a[1])}–${Number(b[1])} 月` : `${ym(months[0])}–${ym(months[months.length - 1])}`;
};

function build(months = DATA.months, source = DATA.source) {
  const rows = [...months].sort((a, b) => (a.m < b.m ? -1 : 1));
  if (!rows.length) return { source, periods: [] };
  const latest = rows[rows.length - 1].m;
  const latestYear = Number(latest.slice(0, 4));
  const byYear = (y) => rows.filter((r) => r.m.startsWith(`${y}-`));
  const defs = [
    { id: 'month', label: '最近一個月', rows: [rows[rows.length - 1]] },
    { id: 'half', label: '近半年', rows: rows.slice(-6) },
    { id: 'ytd', label: '今年累計', rows: byYear(latestYear) },
    { id: 'lastyear', label: '去年全年', rows: byYear(latestYear - 1) },
  ].filter((d) => d.rows.length && (d.id !== 'lastyear' || d.rows.length === 12));
  const periods = defs.map((d) => {
    const ms = d.rows.map((r) => r.m);
    const loss = d.rows.reduce((s, r) => s + yuan(r.l), 0);
    const cases = d.rows.reduce((s, r) => s + r.c, 0);
    const days = ms.reduce((s, m) => s + daysIn(m), 0);
    const typeMap = new Map();
    for (const r of d.rows) for (const [name, , l] of r.top) typeMap.set(name, (typeMap.get(name) || 0) + yuan(l));
    const types = [...typeMap].map(([name, l]) => ({ name, loss: l })).sort((a, b) => b.loss - a.loss).slice(0, 6);
    let matched = d.rows.filter((r) => r.p !== null && r.p !== undefined);
    // 最新一個月的攔阻金額官方還沒公布：改用最近一個「財損與攔阻都有」的月份
    if (!matched.length) matched = [[...rows].reverse().find((r) => r.p !== null && r.p !== undefined)].filter(Boolean);
    const mLoss = matched.reduce((s, r) => s + yuan(r.l), 0);
    const mPrevent = matched.reduce((s, r) => s + yuan(r.p), 0);
    const chartRows = d.rows.length >= 3 ? d.rows : rows.slice(-6);
    return {
      id: d.id,
      label: d.label,
      range: rangeLabel(ms),
      months: ms,
      loss,
      cases,
      days,
      perDay: Math.round(loss / days),
      perSecond: loss / (days * 86400),
      types,
      typesTotal: types.reduce((s, t) => s + t.loss, 0),
      compare: {
        range: matched.length ? rangeLabel(matched.map((r) => r.m)) : '',
        fallback: matched.length > 0 && !d.rows.some((r) => matched.includes(r)),
        loss: mLoss,
        prevent: mPrevent,
        share: mLoss + mPrevent > 0 ? mPrevent / (mLoss + mPrevent) : null,
        months: chartRows.map((r) => ({ m: r.m, label: `${Number(r.m.slice(5))} 月`, year: r.m.slice(0, 4), loss: yuan(r.l), prevent: r.p === null || r.p === undefined ? null : yuan(r.p) })),
      },
    };
  });
  return {
    source,
    latest,
    latestLabel: ym(latest),
    preventLatest: [...rows].reverse().find((r) => r.p !== null && r.p !== undefined)?.m || null,
    periods,
  };
}

const view = () => build();

module.exports = { view, build };
