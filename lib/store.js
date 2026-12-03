'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const HttpError = require('./http-error');

const FILE = process.env.SESSIONS_FILE || path.join(__dirname, '..', 'var', 'sessions.json');
let data = { sessions: [], drafts: [], tasks: [], audit: [], feed: [], learners: [] };
try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  data = Array.isArray(raw) ? { ...data, sessions: raw } : { ...data, ...raw };
  if (Object.values(data).some((value) => !Array.isArray(value))) throw new Error('儲存格式不正確');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const sessions = new Map(data.sessions.map((s) => [s.id, s]));

function persist(next = data) {
  const tmp = `${FILE}.tmp`;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(next, (k, v) => (k === 'busy' ? undefined : v)), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* 暫存檔可能不存在 */ }
    console.warn('[store] 寫檔失敗', error.code || error.name);
    throw new HttpError(503, '無法儲存變更。請檢查本機儲存權限後再試。');
  }
}

function put(session) {
  const next = [...sessions.values()].filter((s) => s.id !== session.id);
  next.push(session);
  const state = { ...data, sessions: next };
  persist(state);
  data = state;
  sessions.set(session.id, session);
  return session;
}

function removeTree(id) {
  const drop = new Set([id]);
  for (const parent of drop) {
    for (const s of sessions.values()) if (s.branchOf === parent) drop.add(s.id);
  }
  if ([...drop].some((key) => sessions.get(key)?.busy)) throw new HttpError(409, '演練處理中，請稍候再清除。');
  const next = { ...data, sessions: data.sessions.filter((s) => !drop.has(s.id)) };
  persist(next);
  data = next;
  for (const key of drop) sessions.delete(key);
  return drop.size;
}

// 民眾體驗的演練不需要長期保存：只留最近 MAX 筆，且超過 6 小時的清掉（避免公開網址把存檔撐大）
function prunePublic(max = 120, maxAgeMs = 6 * 3600 * 1000, now = Date.now()) {
  const pub = data.sessions.filter((s) => s.public && !s.busy);
  const drop = new Set(pub.filter((s) => now - (s.createdAt || 0) > maxAgeMs).map((s) => s.id));
  const keep = pub.filter((s) => !drop.has(s.id)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  for (const s of keep.slice(0, Math.max(0, keep.length - (max - 1)))) drop.add(s.id);
  if (!drop.size) return 0;
  const next = { ...data, sessions: data.sessions.filter((s) => !drop.has(s.id)) };
  persist(next);
  data = next;
  for (const id of drop) sessions.delete(id);
  return drop.size;
}

function updateLearning(update) {
  const next = {
    ...data, drafts: structuredClone(data.drafts), tasks: structuredClone(data.tasks), audit: structuredClone(data.audit),
  };
  const result = update(next);
  persist(next);
  data = next;
  return result;
}

function addFeed(item) {
  const next = { ...data, feed: [...data.feed, item] };
  persist(next);
  data = next;
  return item;
}

function addLearner(learner) {
  const next = { ...data, learners: [...data.learners, learner] };
  persist(next);
  data = next;
  return learner;
}

function updateLearner(id, patch) {
  const next = { ...data, learners: data.learners.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
  persist(next);
  data = next;
  return next.learners.find((l) => l.id === id) || null;
}

function removeLearners(ids) {
  const next = { ...data, learners: data.learners.filter((l) => !ids.has(l.id)) };
  persist(next);
  data = next;
}

function reset() {
  if ([...sessions.values()].some((s) => s.busy)) throw new HttpError(409, '演練處理中，請稍候再清除。');
  const next = { sessions: [], drafts: [], tasks: [], audit: [], feed: [], learners: [] };
  persist(next);
  data = next;
  sessions.clear();
}

module.exports = {
  newId: () => crypto.randomBytes(8).toString('hex'),
  get: (id) => sessions.get(id) || null,
  put, save: () => persist(),
  all: () => [...sessions.values()],
  drafts: () => data.drafts,
  tasks: () => data.tasks,
  feed: () => data.feed,
  learners: () => data.learners,
  addLearner, updateLearner, removeLearners,
  addFeed,
  updateLearning, removeTree, reset, prunePublic,
};
