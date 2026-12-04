'use strict';
const stats = require('./stats');
// 官方詐騙排行與「近期新型手法」收錄。
// 設計原則：只收錄附官方來源網址的條目；條目轉成演練教材必須經過人工覆核發布（沿用教材工作臺的草稿流程），
// 系統不會自動上架任何內容。
const fs = require('node:fs');
const path = require('node:path');

const HttpError = require('./http-error');
const store = require('./store');
const { getCase } = require('./cases');

const INTEL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'threat-intel.json'), 'utf8'));
const PII = /(?:[A-Z][12]\d{8}|09\d{8}|[\w.%+-]+@[\w.-]+\.[a-z]{2,})/i;
const MAX_FEED = 300;

function today() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
}

function officialHost(host) {
  const h = host.toLowerCase();
  return h === '165dashboard.tw' || h.endsWith('.165dashboard.tw') || h === 'gov.tw' || h.endsWith('.gov.tw');
}

// 新聞媒體白名單（data/threat-intel.json 的 newsHosts）。新聞只當線索：內容要自己用摘要重寫，並建議對照官方來源。
const NEWS_HOSTS = (INTEL.newsHosts || []).map((x) => x.toLowerCase());
function newsHost(host) {
  const h = host.toLowerCase();
  return NEWS_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}
function sourceKindOf(host) {
  return officialHost(host) ? 'official' : newsHost(host) ? 'news' : null;
}

function text(value, name, min, max) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    throw new HttpError(400, `${name}需要 ${min}–${max} 字。`);
  }
  return value.trim();
}

function addItem(body) {
  const title = text(body.title, '標題', 3, 60);
  const summary = text(body.summary, '匿名摘要', 12, 1200);
  if (PII.test(summary) || PII.test(title)) throw new HttpError(400, '請移除看似電話、電子郵件或身分證號的內容。');
  let sourceUrl;
  let sourceKind;
  try {
    const url = new URL(text(body.sourceUrl, '來源網址', 8, 600));
    sourceKind = sourceKindOf(url.hostname);
    if (url.protocol !== 'https:' || url.username || url.password || !sourceKind) throw new Error();
    sourceUrl = url.href;
  } catch {
    throw new HttpError(400, '請貼上官方（165dashboard.tw、.gov.tw）或主要新聞媒體的 HTTPS 網址。');
  }
  const date = body.date === undefined || body.date === '' ? today() : body.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    throw new HttpError(400, '日期格式需為 YYYY-MM-DD。');
  }
  const type = body.type ? text(body.type, '手法類型', 1, 30) : '';
  const existing = [...INTEL.feed, ...store.feed()];
  if (existing.length >= MAX_FEED) throw new HttpError(409, '收錄已達上限。');
  if (existing.some((i) => i.summary === summary)) throw new HttpError(409, '這則摘要已經收錄過了。');
  const item = { id: `F-${store.newId()}`, date, title, summary, sourceUrl, sourceKind, type, period: String(body.period || '').trim().slice(0, 40), createdAt: Date.now() };
  store.addFeed(item);
  return decorate(item);
}

// 條目目前的教材狀態：沿用教材草稿（以摘要比對），不另存一份可能不同步的狀態
function decorate(item) {
  const draft = store.drafts().filter((d) => d.summary === item.summary && d.status !== 'returned').pop();
  return { ...item, draft: draft ? { id: draft.id, status: draft.status } : null };
}

function view() {
  const feed = [...INTEL.feed, ...store.feed()]
    .sort((a, b) => (b.date === a.date ? (b.createdAt || 0) - (a.createdAt || 0) : b.date < a.date ? -1 : 1))
    .map(decorate);
  return {
    source: INTEL.source,
    periods: INTEL.periods,
    groups: INTEL.groups.map((g) => ({ ...g, caseIds: g.caseIds.filter((id) => getCase(id)) })),
    today: today(),
    stats: stats.view(),
    feed,
  };
}

module.exports = { view, addItem, today, officialHost, newsHost, sourceKindOf };
