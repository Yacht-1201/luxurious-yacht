'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const HttpError = require('./http-error');

const FILE = process.env.SESSIONS_FILE || path.join(__dirname, '..', 'var', 'sessions.json');
const EMPTY = () => ({ sessions: [], drafts: [], tasks: [], audit: [], feed: [], learners: [] });
let data = EMPTY();
function normalize(raw) {
  const next = Array.isArray(raw) ? { ...EMPTY(), sessions: raw } : { ...EMPTY(), ...raw };
  if (Object.values(next).some((value) => !Array.isArray(value))) throw new Error('儲存格式不正確');
  return next;
}
try {
  data = normalize(JSON.parse(fs.readFileSync(FILE, 'utf8')));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const sessions = new Map(data.sessions.map((s) => [s.id, s]));
const serialize = (next) => JSON.stringify(next, (k, v) => (k === 'busy' ? undefined : v));

// ── 雲端備份（Supabase）──
// 設了 SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY（或 SUPABASE_SECRET_KEY）時：啟動先從 Supabase 讀回整份存檔，
// 之後每次存檔照樣寫本機檔，再於背景把最新一份上傳（合併連續寫入，失敗自動重試）。Render 免費方案的本機檔會在
// 重新部署／休眠時消失，資料以 Supabase 為準。金鑰只在伺服器端使用，資料表不開放前端存取（RLS）。
const SB_URL = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SB_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
const SB_TABLE = process.env.SUPABASE_TABLE || 'shieldlab_state';
const SB_ROW = process.env.SUPABASE_ROW || 'main';
const remote = { enabled: Boolean(SB_URL && SB_KEY), ready: false, blocked: false, pending: null, timer: null, inflight: null, lastError: null, lastSavedAt: null };
const sbHeaders = (extra = {}) => ({
  apikey: SB_KEY, 'content-type': 'application/json',
  ...(SB_KEY.startsWith('eyJ') ? { authorization: `Bearer ${SB_KEY}` } : {}), ...extra,
});
const sbEndpoint = () => `${SB_URL}/rest/v1/${encodeURIComponent(SB_TABLE)}`;

function applyLoaded(next) {
  data = next;
  sessions.clear();
  for (const s of data.sessions) sessions.set(s.id, s);
}

// 啟動時呼叫一次。讀不到 Supabase 時「不上傳」，避免用空資料蓋掉雲端存檔。
async function init({ attempts = 4, delayMs = 1500 } = {}) {
  if (!remote.enabled) return { remote: false };
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${sbEndpoint()}?id=eq.${encodeURIComponent(SB_ROW)}&select=data`, { headers: sbHeaders(), signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`Supabase 回應 ${res.status}`);
      const rows = await res.json();
      remote.ready = true;
      if (rows.length && rows[0].data) {
        applyLoaded(normalize(rows[0].data));
        try { writeLocal(data); } catch { /* 本機快取寫不進去不影響運作 */ }
        return { remote: true, loaded: true, sessions: data.sessions.length, learners: data.learners.length };
      }
      // 雲端還沒有存檔：把本機現有的資料（若有）上傳成第一份
      if (data.sessions.length || data.learners.length || data.drafts.length) queueRemote(data);
      return { remote: true, loaded: false, sessions: data.sessions.length, learners: data.learners.length };
    } catch (error) {
      lastErr = error;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  remote.blocked = true;
  remote.lastError = lastErr?.message || String(lastErr);
  return { remote: true, error: remote.lastError };
}

function queueRemote(next) {
  if (!remote.enabled || remote.blocked) return;
  remote.pending = next;
  if (!remote.timer) remote.timer = setTimeout(() => { remote.timer = null; pushRemote(); }, 800);
}

async function pushRemote() {
  if (remote.inflight) { await remote.inflight.catch(() => {}); }
  const next = remote.pending;
  if (!next) return;
  remote.pending = null;
  const body = `{"id":${JSON.stringify(SB_ROW)},"data":${serialize(next)},"updated_at":${JSON.stringify(new Date().toISOString())}}`;
  remote.inflight = (async () => {
    const res = await fetch(`${sbEndpoint()}?on_conflict=id`, {
      method: 'POST', body, headers: sbHeaders({ prefer: 'resolution=merge-duplicates,return=minimal' }), signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Supabase 回應 ${res.status}`);
  })();
  try {
    await remote.inflight;
    remote.lastSavedAt = Date.now(); remote.lastError = null;
  } catch (error) {
    remote.lastError = error.message;
    console.warn('[store] 上傳 Supabase 失敗，5 秒後重試：', error.message);
    if (!remote.pending) remote.pending = next; // 期間沒有更新的版本才重送這一份
    if (!remote.timer) remote.timer = setTimeout(() => { remote.timer = null; pushRemote(); }, 5000);
  } finally {
    remote.inflight = null;
  }
}

// 關機前（重新部署時 Render 會送 SIGTERM）把還沒上傳的變更送出去
async function flush() {
  if (!remote.enabled || remote.blocked) return;
  if (remote.timer) { clearTimeout(remote.timer); remote.timer = null; }
  if (remote.inflight) await remote.inflight.catch(() => {});
  if (remote.pending) await pushRemote();
}

const remoteStatus = () => ({ enabled: remote.enabled, ready: remote.ready, blocked: remote.blocked, pending: Boolean(remote.pending || remote.inflight), lastSavedAt: remote.lastSavedAt, lastError: remote.lastError });

function writeLocal(next) {
  const tmp = `${FILE}.tmp`;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, serialize(next), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* 暫存檔可能不存在 */ }
    throw error;
  }
}

function persist(next = data) {
  try {
    writeLocal(next);
  } catch (error) {
    console.warn('[store] 寫檔失敗', error.code || error.name);
    // 有雲端備份時，本機檔只是快取：寫不進去也不擋使用者，雲端照常上傳
    if (!(remote.enabled && remote.ready && !remote.blocked)) throw new HttpError(503, '無法儲存變更。請檢查本機儲存權限後再試。');
  }
  queueRemote(next);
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

// 一次改多位學員（只存檔一次）；回傳實際有改到的位數
function updateLearners(ids, patch) {
  let n = 0;
  const next = { ...data, learners: data.learners.map((l) => { if (!ids.has(l.id)) return l; n += 1; return { ...l, ...patch }; }) };
  if (n) { persist(next); data = next; }
  return n;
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
  addLearner, updateLearner, updateLearners, removeLearners,
  addFeed,
  updateLearning, removeTree, reset, prunePublic,
  init, flush, remoteStatus,
};
