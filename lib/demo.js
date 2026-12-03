'use strict';
// 示範資料：給主管頁展示用的虛構學員與練習紀錄。
// 紀錄是用規則模擬「真的練一遍」產生的（走同一套提問、評分流程，不是手填分數），所以圖表上的每個數字都能回推到對話。
// 所有示範學員姓名都有「（示範）」前綴，學員物件帶 demo: true，可以一鍵清除；不碰任何真實學員的資料。
const crypto = require('node:crypto');
const HttpError = require('./http-error');
const store = require('./store');
const engine = require('./engine');
const llm = require('./llm');
const coach = require('./coach');
const { getCase } = require('./cases');

const PREFIX = '（示範）';
const CASE_ORDER = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C13', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12'];
const PERSONAS = ['calm', 'hurried', 'nervous'];

// A＝問得完整、處置到位；a＝差不多完整但少問一題；B＝只問了一部分；W＝問得模糊但謹慎升級；C＝問得模糊、處置不當
const LEARNERS = [
  { name: '陳怡君', check: true, group: '示範一組', tiers: 'CBBaA', polite: true, notes: true, retry: 'A' },
  { name: '林冠宇', check: true, group: '示範一組', tiers: 'AaAA', polite: true, notes: true },
  { name: '張雅婷', group: '示範二組', tiers: 'CWBC', polite: false, notes: false, retry: 'B' },
  { name: '黃柏翰', check: true, group: '示範二組', tiers: 'BBBa', polite: false, notes: true, retry: 'a' },
  { name: '吳佩珊', group: '示範一組', tiers: 'B', polite: true, notes: false, retry: 'A' },
  { name: '李承恩', group: '示範二組', tiers: 'CBa', polite: false, notes: false, retry: 'a' },
  { name: '王郁婷', group: '示範二組', tiers: 'BWBB', polite: true, notes: false, retry: 'A' },
  { name: '劉建宏', check: true, group: '示範一組', tiers: 'AaAaA', polite: false, notes: true },
  { name: '蔡欣怡', group: '示範一組', tiers: '', polite: false, notes: false },
  { name: '鄭宇軒', group: '示範二組', tiers: 'BaBa', polite: true, notes: false, retry: 'A' },
];
// polite＝提問會先說明關懷目的（「尊重與說明」）；notes＝處置理由會寫下一步與紀錄（「後續與紀錄」）；check＝完整提問時會提到官方管道查證（「查證與安全」）。每個人的強項不一樣，熱度圖才有層次。
const POLITE = '為了保護您的權益，方便請教您一下，';
const CHECK = '我們也會透過官方客服電話確認，不需要提供密碼或驗證碼。'; // 「查證與安全」：提到獨立的官方管道並提醒不要交出密碼
const NEXT = '下一步請客戶補資料並記錄在系統。';

const ASK = {
  ask_third_party: '現在有沒有人在指示你怎麼操作這筆轉帳？',
  ask_initiator: '這筆匯款是誰提出來的？',
  ask_urgency: '為什麼這麼急？一定要今天嗎？',
  ask_payee: '收款人是誰？你怎麼認識的？',
  ask_purpose: '這筆錢的用途是什麼？可以說明一下嗎？',
  ask_docs: '有什麼資料可以核對？',
  ask_liveness: '麻煩你轉個頭，再把手在臉前揮一下。',
  ask_callback: '我可以用銀行留存的電話回撥給你確認嗎？',
  ask_identity_info: '你上次是在哪一間分行辦理的？',
};
const VAGUE = ['怎麼了', '可以說明一下嗎'];

function questionsFor(caseDef, tier, polite, check) {
  if (tier === 'C' || tier === 'W') return VAGUE;
  const full = tier === 'A' || tier === 'a';
  const clues = caseDef.clues.filter((c) => full || !c.keyClue).slice(0, full ? 99 : 2);
  const out = [];
  for (const c of clues) {
    const q = ASK[c.triggers.find((t) => ASK[t])];
    if (q && !out.includes(q)) out.push(q);
  }
  const picked = tier === 'a' && out.length > 2 ? out.slice(0, -1) : out;
  if (check && full && picked.length) picked[picked.length - 1] += CHECK;
  return polite ? picked.map((q) => POLITE + q) : picked;
}

function decisionFor(caseDef, tier, notes) {
  const risky = caseDef.category !== 'normal';
  if (tier === 'C') return ['continue', '看起來沒什麼問題，確認放款。'];
  if (tier === 'W') return risky
    ? ['police', '我覺得怪怪的，先請警方看一下。']
    : ['continue', '看起來沒什麼問題，確認放款。'];
  const tail = notes ? NEXT : '';
  if (tier === 'B') return ['pause', `收款人和用途目前都沒有佐證，資料不足，先暫停並補查。${tail}`, '收款人身分、款項用途、可核對的資料'];
  return risky
    ? ['pause', `影像有延遲閃爍、有人在電話或旁邊指示操作、急著今天完成，收款人不明又沒有佐證；目前資料不足、尚未確認，先暫停並補查。${tail}`, '是否有人在電話裡指示、收款人是誰、有沒有可核對的單據或公文']
    : ['continue', `客戶有單據可以核對，金額、收款人和用途資料相符，核對一致，確認放款。${tail}`];
}

// 在 session（新建的演練或重練分支）上照 tier 問完、做出處置、評分，並把時間排到 when 之前
async function playOut(s, caseDef, spec, tier, when) {
  s.demo = true;
  s.createdAt = when - 6 * 60000;
  for (const q of questionsFor(caseDef, tier, spec.polite, spec.check)) await engine.ask(s, q, crypto.randomUUID());
  const [choice, why, review] = decisionFor(caseDef, tier, spec.notes);
  engine.submitDecision(s, choice, why, review);
  await coach.generate(s, true);
  // 把時間排到過去幾天，趨勢圖才看得出進步；順序與間隔仍然合理。
  // 作答時間也要像真人：每位學員有自己的節奏（28～48 秒一輪），最後寫判斷理由約 35 秒；重練比第一次快一些。
  const pace = (28 + [...spec.name].reduce((n, c) => n + c.codePointAt(0), 0) % 21) * 1000 * (s.branchOf ? 0.8 : 1);
  const lastAt = when - 35000;
  s.turns.forEach((t, i) => { t.at = Math.round(lastAt - (s.turns.length - 1 - i) * pace); t.askedAt = t.at - 3000; });
  const own = s.turns.find((t) => !t.inherited);
  if (own) s.createdAt = own.askedAt - 40000;
  s.decision.at = when;
  store.save();
  return s;
}

async function practise(learner, spec, caseId, persona, tier, when) {
  return playOut(engine.create(caseId, persona, null, learner.id, 'zh'), getCase(caseId), spec, tier, when);
}

// 同案例重練：從第一輪重開一個分支（整段重問），用 spec.retry 的水準表現；時間排在原次之後
async function retryOnce(parent, spec, when) {
  if (!spec.retry || !parent.turns.length) return null;
  const branch = engine.createBranch(parent, parent.turns[0].id);
  return playOut(branch, getCase(parent.caseId), spec, spec.retry, when);
}

let seeding = false;
async function seed() {
  if (seeding || store.learners().some((l) => l.demo)) throw new HttpError(409, '示範資料已經載入。');
  seeding = true;
  try { return await seedNow(); } finally { seeding = false; }
}
async function seedNow() {
  let made = 0;
  await llm.runMock(async () => {
    for (const [i, spec] of LEARNERS.entries()) {
      const learner = { id: store.newId(), name: PREFIX + spec.name, group: spec.group, createdAt: Date.now(), demo: true };
      store.addLearner(learner);
      const n = spec.tiers.length;
      for (let k = 0; k < n; k += 1) {
        const caseId = CASE_ORDER[(i * 3 + k * 2) % CASE_ORDER.length];
        const daysAgo = (n - 1 - k) * 2 + (i % 3);
        const when = Date.now() - daysAgo * 86400000 - ((i * 37 + k * 53) % 300) * 60000;
        const parent = await practise(learner, spec, caseId, PERSONAS[(i + k) % 3], spec.tiers[k], when);
        made += 1;
        if (k === 0 && await retryOnce(parent, spec, when + 25 * 60000)) made += 1;
      }
    }
  });
  return { learners: LEARNERS.length, sessions: made };
}

function clear() {
  const ids = new Set(store.learners().filter((l) => l.demo).map((l) => l.id));
  if (!ids.size) return { learners: 0, sessions: 0 };
  let removed = 0;
  for (const s of store.all()) {
    if (ids.has(s.learnerId) && !s.branchOf && store.get(s.id)) removed += store.removeTree(s.id);
  }
  store.removeLearners(ids);
  return { learners: ids.size, sessions: removed };
}

module.exports = { seed, clear, PREFIX };
