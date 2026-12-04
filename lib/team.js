'use strict';
// 學員系統：學員登入（姓名＋選填組別）與主管用的量化成果彙整。
// 所有數字來自演練實際紀錄（history.js 重新計算），不經過模型。重練分支不計入平均，只計次數。
const HttpError = require('./http-error');
const store = require('./store');
const { history } = require('./history');
const { allCases } = require('./cases');
const { RUBRIC } = require('./coach');
const learning = require('./learning');
const supervisors = require('./supervisors');
const crypto = require('node:crypto');

const PASS_LEVELS = new Set(['fit', 'acceptable']); // 合格＝防詐守門員或穩健櫃員（65 分以上）
const MAX_LEARNERS = 200;
const STATUS = {
  none: '尚未練習', few: '樣本少', attention: '需關注', steady: '表現穩定', growing: '持續練習',
};
const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

function clean(value, name, max, required) {
  const v = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  if (required && !v) throw new HttpError(400, `請輸入${name}。`);
  if (v.length > max) throw new HttpError(400, `${name}最多 ${max} 字。`);
  return v;
}

const nameKey = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-TW');

// 學員登入分兩條路（這是單機競賽原型，沒有密碼）：
//   action: 'register'：第一次使用，要姓名＋組別；姓名（忽略空白、全半形、大小寫）已經有人註冊就擋下，避免同名不同組。
//   action: 'login'：已註冊的學員只要輸入姓名；若是舊資料裡有同名不同組的人，回傳 { choose: [組別…] } 請對方再選組別。
// 沒帶 action 時維持舊行為（姓名＋組別找到或建立），只給既有的腳本與測試用，畫面不會走這條。
function login(body) {
  if (body.action === 'register') return register(body);
  if (body.action === 'login') return signIn(body);
  return legacyLogin(body);
}

// ── 學員 PIN：4 位數字，只存 scrypt 雜湊（不存明碼）。連續輸錯 5 次鎖 5 分鐘（只防亂猜，不是正式身分驗證）。
const PIN_RE = /^\d{4}$/;
const hashPin = (pin) => { const salt = crypto.randomBytes(8).toString('hex'); return `${salt}$${crypto.scryptSync(pin, salt, 16).toString('hex')}`; };
function pinOk(learner, pin) {
  const [salt, hash] = String(learner.pin || '').split('$');
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(String(pin || ''), salt, 16);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const fails = new Map(); // learnerId -> { n, until }
function checkPin(learner, pin) {
  const f = fails.get(learner.id) || { n: 0, until: 0 };
  if (f.until > Date.now()) throw new HttpError(429, 'PIN 輸入錯誤太多次，請 5 分鐘後再試，或請主管重設 PIN。');
  if (pinOk(learner, pin)) { fails.delete(learner.id); return; }
  f.n += 1;
  if (f.n >= 5) { f.n = 0; f.until = Date.now() + 5 * 60 * 1000; }
  fails.set(learner.id, f);
  throw new HttpError(401, '名字或 PIN 不正確。忘記 PIN 請主管在學員表按「重設 PIN」。');
}
const needPin = (pin) => { if (!PIN_RE.test(String(pin || ''))) throw new HttpError(400, 'PIN 要是 4 位數字。'); };
// 登入時驗證 PIN；舊帳號（還沒有 PIN）第一次登入時，輸入的 4 位數就會成為 PIN
function authenticate(learner, pin) {
  if (learner.pin) { checkPin(learner, pin); return learner; }
  if (!PIN_RE.test(String(pin || ''))) throw new HttpError(409, '這個帳號還沒設定 PIN。請在 PIN 欄輸入你想用的 4 位數字，系統會設定好並登入。');
  return store.updateLearner(learner.id, { pin: hashPin(String(pin)) });
}

// ── 合成（示範）學員標記 ──
// 姓名以「（示範）」開頭的都是合成資料：建立時直接帶 demo: true；啟動時把舊資料裡漏標的補上；
// 也可以由管理員用學員 ID 清單補標。「只看真實學員」一律依 demo 標記排除（學員列、統計、圖表、CSV 都一樣）。
const SYNTHETIC_PREFIX = '（示範）';
const isSyntheticName = (name) => nameKey(name).startsWith(nameKey(SYNTHETIC_PREFIX));
function markSynthetic(ids) {
  return store.updateLearners(new Set(ids), { demo: true });
}
function markSyntheticByName() {
  return markSynthetic(store.learners().filter((l) => !l.demo && isSyntheticName(l.name)).map((l) => l.id));
}

// 驗收用的合成學員（「（示範）曲線驗收NN」）改成虛構姓名顯示：name＝顯示姓名，loginName＝原本的登入姓名（只存一次、之後不變）。
// ID、分班、PIN、演練紀錄都不動；重複執行不會有變化。
const SYNTHETIC_NAMES = require('./synthetic-names');
function applyDisplayNames() {
  const todo = new Map();
  for (const l of store.learners()) {
    const orig = l.loginName || l.name;
    if (!(l.demo || isSyntheticName(orig))) continue;
    const m = /曲線驗收\s*(\d{1,2})\s*$/.exec(orig);
    const fake = m && SYNTHETIC_NAMES[Number(m[1])];
    if (fake && l.name !== fake) todo.set(l.id, fake);
  }
  let n = 0;
  for (const [id, fake] of todo) {
    const l = store.learners().find((x) => x.id === id);
    store.updateLearner(id, { loginName: l.loginName || l.name, name: fake }); n += 1;
  }
  return n;
}

function register(body) {
  const name = clean(body.name, '姓名', 20, true);
  if (isSyntheticName(name)) throw new HttpError(400, `姓名不能以「${SYNTHETIC_PREFIX}」開頭（這個開頭保留給合成的示範資料）。`);
  const group = clean(body.group, '組別', 20, true);
  needPin(body.pin);
  if (store.learners().some((l) => !l.demo && nameKey(l.name) === nameKey(name))) {
    throw new HttpError(409, '這個名字已經註冊過了，請改用「已有帳號」，只要輸入名字就能登入。如果是同名的另一個人，請在名字後面加上識別（例如 王小明B）。');
  }
  if (store.learners().length >= MAX_LEARNERS) throw new HttpError(409, '學員人數已達上限。');
  const auto = supervisors.ownerForGroup(group);
  const learner = { id: store.newId(), name, group, pin: hashPin(String(body.pin)), createdAt: Date.now(), ...(auto ? { owner: auto.id } : {}) };
  store.addLearner(learner);
  return loginView(learner);
}

function signIn(body) {
  const name = clean(body.name, '姓名', 20, true);
  const group = clean(body.group, '組別', 20, false);
  // 示範（合成）學員只有「已設定 PIN」的才能登入；一律用原本的登入姓名（loginName），不是顯示姓名
  const matches = store.learners().filter((l) => (!l.demo || l.pin) && nameKey(l.loginName || l.name) === nameKey(name));
  if (!matches.length) throw new HttpError(404, '找不到這個名字。如果是第一次使用，請先選「第一次使用，註冊」（要填姓名和組別）。');
  if (matches.length === 1) return loginView(authenticate(matches[0], body.pin));
  const picked = group && matches.find((l) => nameKey(l.group) === nameKey(group));
  if (picked) return loginView(authenticate(picked, body.pin));
  return { choose: matches.map((l) => l.group || '其他') };
}

// 舊行為：姓名＋組別找到或建立。
// 同一人＝姓名相同，而且：同一位主管的班（組別選的主管＝已分到的班），或組別相同。
function legacyLogin(body) {
  const name = clean(body.name, '姓名', 20, true);
  const group = clean(body.group, '組別', 20, false);
  const key = nameKey;
  const auto = supervisors.ownerForGroup(group);
  const sameName = store.learners().filter((l) => key(l.name) === key(name));
  const found = (auto && sameName.find((l) => (l.owner || supervisors.ownerForGroup(l.group)?.id) === auto.id))
    || sameName.find((l) => key(l.group) === key(group));
  if (found) {
    // 還沒分班的學員，之後若選了主管的班登入，也會補上分班；已被認領的不會被改掉
    if (found.pin) checkPin(found, body.pin);
    const learner = !found.owner && auto ? store.updateLearner(found.id, { owner: auto.id }) : found;
    return loginView(learner);
  }
  if (store.learners().length >= MAX_LEARNERS) throw new HttpError(409, '學員人數已達上限。');
  const learner = { id: store.newId(), name, group, createdAt: Date.now(), ...(auto ? { owner: auto.id } : {}), ...(isSyntheticName(name) ? { demo: true } : {}) };
  store.addLearner(learner);
  return loginView(learner);
}

const ownerName = (l) => (l.owner ? supervisors.byId(l.owner)?.name || null : null);
const loginView = (l) => ({ id: l.id, name: l.name, group: l.group, className: ownerName(l) });

function statusOf(n, average, last) {
  if (!n) return 'none';
  if (n < 3) return 'few';
  if (average < 65 || last < 50) return 'attention';
  return average >= 80 ? 'steady' : 'growing';
}

// 訂正（＝重練）：每個重練分支和它的原次演練配成一組，看分數差。
// 分數是學員在結果頁看到的總分（含速度、耐心加分）；不含這些加分的比較放在「成效估算」，避免把「重練比較快」當成進步。
function correctionPairs(rows) {
  const byId = new Map(rows.map((x) => [x.id, x]));
  const pairs = [];
  for (const x of rows) {
    if (!x.retry) continue;
    const p = byId.get(x.branchOf);
    if (!p) continue;
    pairs.push({ id: x.id, parentId: p.id, caseId: x.caseId, label: x.label, at: x.at, from: p.score, to: x.score, gain: x.score - p.score,
      level: x.level, levelLabel: x.levelLabel, fromLevel: p.level, fromLevelLabel: p.levelLabel, turns: x.turns });
  }
  return pairs;
}

function correctionStats(pairs) {
  if (!pairs.length) return null;
  const gains = pairs.map((x) => x.gain);
  const last = pairs[pairs.length - 1];
  return {
    count: pairs.length,
    improved: gains.filter((g) => g > 0).length, same: gains.filter((g) => g === 0).length, worse: gains.filter((g) => g < 0).length,
    avgGain: r1(avg(gains)), bestTo: Math.max(...pairs.map((x) => x.to)),
    last: { from: last.from, to: last.to, gain: last.gain, at: last.at, label: last.label },
  };
}

function statsOf(rows, totalCases) {
  const main = rows.filter((x) => !x.retry);
  const n = main.length;
  const scores = main.map((x) => x.score);
  const abilities = RUBRIC.map(({ key, label, weight }) => {
    const v = main.map((x) => x.dims?.find((d) => d.key === key)).filter(Boolean).map((d) => d.points / d.weight);
    return { key, label, weight, ratio: v.length ? avg(v) : null, samples: v.length };
  });
  const rated = abilities.filter((a) => a.ratio != null);
  const weakest = rated.length ? rated.reduce((a, b) => (a.ratio <= b.ratio ? a : b)) : null;
  let delta = null;
  if (n >= 4) delta = avg(scores.slice(-2)) - avg(scores.slice(0, 2));
  else if (n >= 2) delta = scores[n - 1] - scores[0];
  const keyTotal = main.reduce((t, x) => t + x.keyTotal, 0);
  const keyGot = main.reduce((t, x) => t + x.keyGot, 0);
  const levels = { fit: 0, acceptable: 0, weak: 0, unfit: 0 };
  for (const x of main) if (x.level in levels) levels[x.level] += 1;
  const byCase = new Map();
  for (const x of main) {
    const row = byCase.get(x.caseId) || { caseId: x.caseId, label: x.label, runs: 0, total: 0 };
    row.runs += 1; row.total += x.score; byCase.set(x.caseId, row);
  }
  const average = avg(scores);
  const last = n ? scores[n - 1] : null;
  const status = statusOf(n, average, last);
  return {
    attempts: rows.length, retries: rows.length - n, count: n, corrections: correctionStats(correctionPairs(rows)),
    average: r1(average), best: n ? Math.max(...scores) : null, last, lastAt: rows.length ? rows[rows.length - 1].at : null,
    delta: r1(delta), keyRate: keyTotal ? Math.round((keyGot / keyTotal) * 100) : null,
    passRate: n ? Math.round((main.filter((x) => PASS_LEVELS.has(x.level)).length / n) * 100) : null,
    abilities, weakest: weakest ? { key: weakest.key, label: weakest.label, ratio: weakest.ratio } : null,
    coverage: { done: byCase.size, total: totalCases },
    trend: scores.slice(-12), levels, status, statusLabel: STATUS[status],
    cases: [...byCase.values()].map((r) => ({ caseId: r.caseId, label: r.label, runs: r.runs, average: Math.round(r.total / r.runs) }))
      .sort((a, b) => b.runs - a.runs || b.average - a.average),
  };
}

const SCOPES = new Set(['mine', 'unclaimed', 'all']);

// demo＝'exclude' 時只算真實學員，讓分頁上的人數和畫面實際統計的對象一致
function scopeCounts(sup, demo = 'include') {
  const everyone = store.learners().filter((l) => demo !== 'exclude' || !l.demo);
  return { mine: sup ? everyone.filter((l) => l.owner === sup.id).length : 0, unclaimed: everyone.filter((l) => !l.owner).length, all: everyone.length };
}

// 依範圍挑學員；demo＝'exclude' 時不含示範（虛構）學員。成效估算與匯出共用這個挑法。
function pick(sup, scope = 'all', demo = 'include') {
  if (!SCOPES.has(scope)) throw new HttpError(400, '未知的檢視範圍。');
  return store.learners().filter((l) => (demo !== 'exclude' || !l.demo)
    && (scope === 'all' || (scope === 'mine' ? sup && l.owner === sup.id : !l.owner)));
}

// scope：mine＝我認領的學員、unclaimed＝還沒有人認領、all＝所有學員（預設）。數字只統計選到的那一群。
function overview(sup, scope = 'all') {
  if (!SCOPES.has(scope)) throw new HttpError(400, '未知的檢視範圍。');
  const h = history();
  const totalCases = allCases().length;
  const counts = scopeCounts(sup);
  const picked = pick(sup, scope);
  const learners = picked.map((l) => ({
    id: l.id, name: l.name, group: l.group, owner: l.owner || null, ownerName: ownerName(l),
    ...statsOf(h.sessions.filter((x) => x.learnerId === l.id), totalCases),
  }));
  const ids = new Set(learners.map((l) => l.id));
  const mine = h.sessions.filter((x) => ids.has(x.learnerId));
  const team = statsOf(mine, totalCases);
  return {
    pass: 65, learners, scope, counts, supervisors: supervisors.list(),
    demoLearners: demoLearnerCount(),
    team: { learnerCount: learners.length, active: learners.filter((l) => l.count > 0).length, ...team },
    unassigned: h.sessions.filter((x) => !x.learnerId).length,
  };
}

function summary(id, withTeam) {
  const learner = store.learners().find((l) => l.id === id);
  if (!learner) throw new HttpError(404, '找不到這位學員。');
  const h = history();
  const totalCases = allCases().length;
  const rows = h.sessions.filter((x) => x.learnerId === id);
  const stats = statsOf(rows, totalCases);
  const pairs = correctionPairs(rows);
  const retriedBy = new Map();
  for (const x of pairs) { const list = retriedBy.get(x.parentId) || []; list.push(x); retriedBy.set(x.parentId, list); }
  const out = {
    learner: { id: learner.id, name: learner.name, group: learner.group, owner: learner.owner || null, className: ownerName(learner) },
    ...stats,
    recommendation: stats.weakest ? learning.suggest(stats.weakest.key) : null,
    sessions: rows.map((x) => ({
      id: x.id, caseId: x.caseId, label: x.label, at: x.at, retry: x.retry, turns: x.turns, score: x.score, level: x.level,
      levelLabel: x.levelLabel, rank: x.rank, keyGot: x.keyGot, keyTotal: x.keyTotal,
      // 重練那一列：原次分數與差；被重練過的原次那一列：訂正過幾次、最近一次訂正後的分數
      correction: pairs.find((c) => c.id === x.id) ? (({ from, gain, fromLevelLabel }) => ({ from, gain, fromLevelLabel }))(pairs.find((c) => c.id === x.id)) : null,
      corrected: retriedBy.has(x.id) ? { count: retriedBy.get(x.id).length, to: retriedBy.get(x.id).at(-1).to, gain: retriedBy.get(x.id).at(-1).gain } : null,
    })).reverse(),
    correctionPairs: pairs.slice().reverse(),
  };
  if (withTeam) {
    const ids = new Set(store.learners().map((l) => l.id));
    out.teamAbilities = statsOf(h.sessions.filter((x) => ids.has(x.learnerId)), totalCases).abilities;
    out.teamAverage = statsOf(h.sessions.filter((x) => ids.has(x.learnerId)), totalCases).average;
  }
  return out;
}

// 認領／放回／指派：認領只能認領還沒有人帶的學員；放回只能放自己的；指派限管理員
// 主管重設學員 PIN：只有帶這位學員的主管、管理員，或這位學員還沒人帶時的任何主管可以；學員下次登入時重新設定。
function resetPin(sup, learnerId) {
  const learner = store.learners().find((l) => l.id === learnerId);
  if (!learner) throw new HttpError(404, '找不到這位學員。');
  if (learner.owner && learner.owner !== sup.id && !sup.admin) throw new HttpError(403, `這位學員由 ${ownerName(learner)} 帶，只有他或管理員能重設 PIN。`);
  store.updateLearner(learner.id, { pin: null });
  fails.delete(learner.id);
  return { ok: true, id: learner.id, name: learner.name };
}

function setOwner(sup, learnerId, body) {
  const learner = store.learners().find((l) => l.id === learnerId);
  if (!learner) throw new HttpError(404, '找不到這位學員。');
  const action = body && body.action;
  let owner;
  if (action === 'claim') {
    if (learner.owner && learner.owner !== sup.id) throw new HttpError(409, `這位學員已由 ${ownerName(learner)} 認領。`);
    owner = sup.id;
  } else if (action === 'release') {
    if (learner.owner && learner.owner !== sup.id && !sup.admin) throw new HttpError(403, `這位學員由 ${ownerName(learner)} 帶，只有他或管理員能放回。`);
    owner = null;
  } else if (action === 'assign') {
    if (!sup.admin) throw new HttpError(403, '只有管理員能指派學員。');
    if (body.to == null || body.to === '') owner = null;
    else if (supervisors.byId(body.to)) owner = body.to;
    else throw new HttpError(400, '找不到這位主管。');
  } else throw new HttpError(400, '未知的操作。');
  const next = store.updateLearner(learner.id, { owner });
  return { id: next.id, owner: next.owner || null, ownerName: ownerName(next) };
}

const demoLearnerCount = () => store.learners().filter((l) => l.demo).length;

module.exports = { login, overview, summary, setOwner, resetPin, markSynthetic, markSyntheticByName, applyDisplayNames, isSyntheticName, pick, scopeCounts, demoLearnerCount, statsOf, ownerName, STATUS };
