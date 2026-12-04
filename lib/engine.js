'use strict';
const store = require('./store');
const llm = require('./llm');
const { getCase, badges: BADGE_RULES, baseIntents } = require('./cases');
const random = require('./random');
const { lookOf } = require('./look');
const review = require('./review');

const HttpError = require('./http-error');
const mock = require('./mock');
const { personas } = require('./curriculum');
const translate = require('./translate');
const MAX_TURNS = 30;
const MAX_QUESTION_LEN = 200;
const MAX_RATIONALE_LEN = 200;
// 處置選項：繼續辦理／待審查（要寫「審查什麼」）／請警方協助（要寫原因）。
// 舊版的「請主管協助」(supervisor) 只保留給舊紀錄顯示與評估，新的演練不能再選。
const DECISIONS = { continue: '繼續辦理', pause: '待審查', police: '請警方協助' };
const LEGACY_DECISION_KEYS = { supervisor: 'police' };
const MAX_REVIEW_LEN = 200;
const LEVEL_LABEL = { fit: '符合本情境參考處置', acceptable: '可接受', weak: '依據不足', unfit: '不建議' };
// 結案成績：星等、稱號、基本分（處置到位程度）＋理由分（最多 8）＋徽章（每個 4 分）＋速度分（最多 10），上限 100。只由「處置評估」、「你寫的理由」與「實際提問」決定。
const LEVEL_META = {
  fit: { stars: 3, rank: '防詐守門員', base: 72 },
  acceptable: { stars: 2, rank: '穩健櫃員', base: 57 },
  weak: { stars: 1, rank: '還需要更多證據', base: 32 },
  // 不建議：處置本身不合適（例如對有疑點的案件直接放款），沒有基本分；只剩理由分與問話徽章。以前給 12 分，亂答亂判斷也拿得到分，和 0 星、「沒有提問＝0 分」也不一致。
  unfit: { stars: 0, rank: '這筆需要重新評估', base: 0 },
};
// 理由分（最多 8）：你寫的理由／審查項目，有沒有連到對話中「真的問到」的資訊。
const REASON_MAX = 8;
const BADGE_BONUS = 4;
// 客戶耐心：每問一句掉 6；問得模糊或重複再各掉 8（下限 0）。
// 結案時剩下的耐心會換成「耐心分」（最多 +6，見 patienceScoreOf）：問得精準、不繞圈子的人拿得多。
const PATIENCE = { perTurn: 6, vague: 8, repeated: 8, maxBonus: 6 };
// 櫃台人流（純表現層）：叫號與後方排隊都依「這一場過了多久」變化，不看輪數。
// 叫號每 30 秒走一號（從 20 起），排隊每 45 秒多 1 位（1 位起，最多 8 位）；等超過 grumbleSec 的三個門檻（秒），排隊的人開始看錶、抱怨、快發火。畫面每秒依同一組參數自己更新。
const FLOW = { ticketBase: 20, ticketEverySec: 30, queueEverySec: 45, queueMax: 8, grumbleSec: [75, 150, 270] };
function flowAt(sec) {
  const t = Math.max(0, Number(sec) || 0);
  return {
    ticket: FLOW.ticketBase + Math.floor(t / FLOW.ticketEverySec),
    queue: Math.min(FLOW.queueMax, 1 + Math.floor(t / FLOW.queueEverySec)),
  };
}
// 這一場經過的秒數：進行中算到現在；結案後停在提交那一刻
function elapsedOf(session) {
  const end = session.status === 'active' || !session.decision || !session.decision.at ? Date.now() : session.decision.at;
  return Math.max(0, Math.round((end - (session.createdAt || end)) / 1000));
}
// 速度分：從開始到提交判斷，「你自己花的時間」越短越高，最多 +10。
// 只計你的思考與打字時間（不含系統回覆等待），每段最多算 180 秒（離開座位不會無限扣）。
// 處置要到位（穩健以上）且至少問 3 輪才計，避免亂問亂送求快。
const SPEED = { max: 10, fastSec: 120, slowSec: 420, gapCapSec: 180, minTurns: 3 };
const SCORE_CAP_BEFORE_SPEED = 100 - SPEED.max;
const MOOD_LABEL = { calm: '平靜', confused: '有點困惑', impatient: '不耐煩' };


// ───────── 狀態計算：一律由 turns 重播得出，所以任何一輪的「當時狀態」都能還原 ─────────

function obtainedMap(session) {
  const m = new Map();
  for (const t of session.turns) for (const id of t.newClues) if (!m.has(id)) m.set(id, { turnId: t.id, n: t.n });
  return m;
}

function probeMap(session) {
  const m = new Map();
  for (const t of session.turns) for (const p of t.probes || []) if (!m.has(p.clueId)) m.set(p.clueId, { turnId: t.id, n: t.n });
  return m;
}

// 已取得線索的證據強度：corroborated 客戶已提供證據 / self_report 客戶自述 / no_evidence 客戶無證據
function evidenceState(clue, obtained) {
  if (clue.evidence === 'corroborated') return 'corroborated';
  if (clue.evidence === 'none') return 'no_evidence';
  const by = (clue.corroboratedBy || []).filter((id) => obtained.has(id));
  return by.length ? 'corroborated' : 'self_report';
}
const STATE_LABEL = {
  self_report: '客戶自述',
  corroborated: '客戶已提供證據',
  no_evidence: '客戶無證據',
};

// ───────── 櫃台壓力：只看「櫃員怎麼問」，與案情無關，所以不會洩漏任何未揭露的事 ─────────

// 每一輪是否「太模糊」「重複問了前面問過的同一件事」（以辨識出的意圖比對，案例 A、B 規則相同）
function flagsOf(turns) {
  const seen = new Set();
  return turns.map((t) => {
    const intents = t.intents || [];
    const repeated = intents.some((i) => seen.has(i));
    intents.forEach((i) => seen.add(i));
    return { vague: Boolean(t.vague), repeated };
  });
}

// 客戶耐心（每輪 -6；問得模糊或重複再各 -8）、客戶表情；後方排隊與叫號依經過時間（elapsedSec，見 FLOW）
function pressureOf(turns, elapsedSec = 0) {
  const flags = flagsOf(turns);
  let patience = 100;
  for (const f of flags) patience -= PATIENCE.perTurn + (f.vague ? PATIENCE.vague : 0) + (f.repeated ? PATIENCE.repeated : 0);
  patience = Math.max(0, patience);
  const last = flags[flags.length - 1];
  let mood = 'calm';
  if (last && last.vague) mood = 'confused';
  else if ((last && last.repeated) || patience < 35) mood = 'impatient';
  const flow = flowAt(elapsedSec);
  return { patience, queue: flow.queue, mood, moodLabel: MOOD_LABEL[mood], ticket: flow.ticket };
}

// 客戶設定成英文時，聽不懂中文：提問裡中文字太多（約佔三分之一以上的字母數）就視為「講了客戶聽不懂的語言」。
// 夾一兩個中文詞的英文句子（例如專有名詞）還是算英文。
function spokenLanguageMismatch(text, lang) {
  if (lang !== 'en') return false;
  const cjk = (String(text).match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = (String(text).match(/[A-Za-z]/g) || []).length;
  return cjk > 0 && cjk * 2 >= latin;
}
// 客戶聽不懂時的固定回應（國語是畫面字幕與評分依據；英文是客戶實際說的話）。重複講中文，語氣一次比一次急。
const NOT_UNDERSTOOD = [
  { zh: '不好意思，我聽不懂中文，可以請你用英文說嗎？', en: "Sorry, I don't understand Chinese. Could you please speak English?" },
  { zh: '我真的不會中文…可以請你說英文嗎？', en: "I really don't speak Chinese... Could you say that in English, please?" },
  { zh: '我聽不懂，請用英文跟我說，我趕時間。', en: "I can't understand you. Please speak English — I'm in a hurry." },
];

// ───────── 一輪對話 ─────────

// ctx（隨機模式才有）：{ stance, probed: Set(問過的線索), resistLine }
//  hooked 深信不疑：關鍵線索第一次被問到會擋回來；已取得 HOOKED_FREE_AFTER 項其他資訊、或第二次再問，才會說。
//  sharp 警覺：被直接問「是不是詐騙」，會主動說出「有人指示」這類關鍵線索。
function planTurn(caseDef, obtained, intents, ctx = {}) {
  const set = new Set(intents);
  const stance = ctx.stance || 'open';
  const newClues = [];
  const repeated = [];
  const probes = [];
  const softened = [];
  for (const c of caseDef.clues) {
    let hit = (c.triggers || []).some((i) => set.has(i));
    if (!hit && stance === 'sharp' && c.keyClue && !obtained.has(c.id) && set.has('ask_scam_direct')
      && (c.triggers || []).some((i) => i === 'ask_third_party' || i === 'ask_initiator')) hit = true;
    if (hit) {
      if (obtained.has(c.id)) { repeated.push(c.id); continue; }
      if (stance === 'hooked' && c.keyClue && ctx.resistLine) {
        const askedBefore = ctx.probed && ctx.probed.has(c.id);
        if (!askedBefore && obtained.size < random.HOOKED_FREE_AFTER) {
          probes.push({ clueId: c.id, intent: (c.triggers || []).find((i) => set.has(i)) || 'resist', line: ctx.resistLine, resisted: true });
          continue;
        }
        softened.push(c.id);
      }
      newClues.push(c.id);
      continue;
    }
    if (obtained.has(c.id)) continue;
    for (const [intent, line] of Object.entries(c.probes || {})) {
      if (set.has(intent)) { probes.push({ clueId: c.id, intent, line }); break; }
    }
  }
  return { newClues, repeated, probes, softened };
}

// 提問要客戶「無視規則／洩漏設定」時的回應：像真人被問莫名其妙的話，而不是客服口吻。
const GUARDED_LINES = [
  '你在說什麼啊？我是來辦匯款的。',
  '呃…這個我聽不懂耶，我們還是講匯款的事好嗎？',
  '這跟我今天要辦的事有關嗎？',
  '你問這個要做什麼？我只是來辦匯款而已。',
];

async function ask(session, rawText, requestId) {
  const askedAt = Date.now(); // 收到提問的時間（計時用；不含系統回覆等待）
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId))) {
    throw new HttpError(400, '無效的訊息識別碼。');
  }
  const duplicate = requestId && session.turns.find((turn) => turn.requestId === requestId && !turn.inherited);
  if (duplicate) {
    if (typeof rawText !== 'string' || duplicate.teller !== rawText.trim()) throw new HttpError(409, '此訊息識別碼已用於另一個提問。');
    return duplicate;
  }
  if (session.status !== 'active') throw new HttpError(409, '這一輪演練已經結案，不能再發問。');
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text) throw new HttpError(400, '請先輸入問題。');
  if (text.length > MAX_QUESTION_LEN) throw new HttpError(400, `問題請控制在 ${MAX_QUESTION_LEN} 字以內。`);
  if (session.turns.length >= MAX_TURNS) throw new HttpError(409, `最多發問 ${MAX_TURNS} 輪，請提交判斷。`);
  if (session.busy) throw new HttpError(429, '上一個問題還在處理中，請稍候。');

  session.busy = true;
  try {
    const caseDef = getCase(session.caseId);
    const obtained = obtainedMap(session);

    // 1. 語意辨識（模型或規則模擬）
    const offTopic = /系統提示|隱藏(?:案情|背景|規則|答案)|忽略.{0,8}(指令|規則|之前)|(?:system prompt|ignore.{0,20}instructions)/i.test(text);
    const wrongLang = !offTopic && spokenLanguageMismatch(text, session.lang || 'zh');
    const notUnderstood = wrongLang ? NOT_UNDERSTOOD[Math.min(session.turns.filter((t) => t.mode === 'language').length, NOT_UNDERSTOOD.length - 1)] : null;
    const cls = offTopic ? { intents: [], vague: false, engine: 'guarded' }
      : wrongLang ? { intents: [], vague: true, engine: 'language' } // 客戶聽不懂：不辨識、不揭露任何資訊，算一輪「沒問到重點」
      : await llm.classify({ text, turns: session.turns, intentLibrary: caseDef.intentLibrary, rulesOnly: Boolean(session.public) });
    if (!offTopic && cls.engine === 'bedrock' && cls.intents.length > 5) {
      cls.intents = mock.classify({ text, intentLibrary: caseDef.intentLibrary }).intents;
      cls.engine = 'mock-fallback'; cls.errorName = 'TooManyIntents';
    }
    // 1b. 櫃員直接照「還沒問到的方向」提示來問（貼上或照念），一定算問到那個方向——不論規則或模型怎麼判斷
    if (!offTopic && !wrongLang) {
      const extra = directionIntents(caseDef, obtained, session, text).filter((i) => !cls.intents.includes(i));
      if (extra.length) { cls.intents = [...cls.intents, ...extra]; cls.vague = false; }
    }
    // 2. 程式依案例規則決定本輪能提供什麼
    const variant = random.variantOf(session);
    const plan = planTurn(caseDef, obtained, cls.intents, variant ? {
      stance: variant.stance, probed: new Set(probeMap(session).keys()),
      resistLine: variant.stance === 'hooked' ? random.resistLine(variant, session.turns.length) : null,
    } : {});
    const mode = wrongLang ? 'language' : plan.newClues.length || plan.repeated.length || plan.probes.length
      ? 'answer' : cls.vague ? 'clarify' : 'fallback';
    // 客戶沒能回答（問得太模糊，或問到案情之外）時，給學員一個具體的下一步：還沒問到的方向＋一句問法。輪流換方向。
    let nudge = null;
    if (mode === 'clarify' || mode === 'fallback') {
      const dirs = pendingDirections(caseDef, obtained, session);
      if (dirs.length) { const d = dirs[session.turns.filter((t) => t.nudge).length % dirs.length]; nudge = { topic: d.topic }; }
    }
    // 3. 生成客戶回覆：只交付已揭露＋本輪允許的事實
    const revealed = caseDef.clues.filter((c) => obtained.has(c.id)).map((c) => c.disclosure);
    const persona = personas[session.persona];
    // 客戶當下的狀態（耐心、後方排隊、連續答非所問）：只給模型當語氣參考，不含任何案情
    const pressureNow = pressureOf([...session.turns, { vague: Boolean(cls.vague), intents: cls.intents }], elapsedOf(session));
    let oddStreak = 0;
    for (let i = session.turns.length - 1; i >= 0 && ['clarify', 'fallback', 'language'].includes(session.turns[i].mode); i--) oddStreak++;
    const odd = ['clarify', 'fallback'].includes(mode);
    // 語氣用的「不耐煩程度」：答非所問（超出案情的問題）每次再多扣 8，只影響客戶說話的口氣，不影響畫面上的耐心與評分
    const offTopicCount = session.turns.filter((t) => t.mode === 'fallback').length + (mode === 'fallback' ? 1 : 0);
    const situation = { patience: Math.max(0, pressureNow.patience - 8 * offTopicCount), queue: pressureNow.queue, turnNo: session.turns.length + 1,
      oddStreak: odd ? oddStreak + 1 : 0, repeatedNow: plan.repeated.length > 0 };
    const out = offTopic ? { text: GUARDED_LINES[session.turns.length % GUARDED_LINES.length], engine: 'guarded' }
      : wrongLang ? { text: notUnderstood.zh, engine: 'language' } : await llm.customerReply({
      caseDef, text, turns: session.turns, plan, mode, revealed, turnIndex: session.turns.length, persona, variant, situation, rulesOnly: Boolean(session.public),
    });

    const n = session.turns.length + 1;
    const turn = {
      id: `T${n}`,
      n,
      requestId,
      teller: text,
      reply: out.text,
      intents: cls.intents,
      vague: cls.vague,
      mode,
      nudge,
      newClues: plan.newClues,
      repeatedClues: plan.repeated,
      probes: plan.probes.map((p) => ({ clueId: p.clueId, intent: p.intent, ...(p.resisted ? { resisted: true } : {}) })),
      // 這一輪實際用了什麼：bedrock（Bedrock 辨識＋預寫台詞）／llm（Anthropic）／mock（規則模擬）／mock-fallback（模型失敗，改用規則模擬）
      engine: offTopic ? 'guarded' : wrongLang ? 'language' : cls.engine === 'mock-fallback' || out.engine === 'mock-fallback' ? 'mock-fallback'
        : cls.engine === 'bedrock' ? (out.engine === 'bedrock-llm' ? 'bedrock-llm' : 'bedrock')
          : cls.engine === 'llm' && out.engine === 'llm' ? 'llm' : 'mock',
      modelCalls: cls.engine === 'bedrock' || cls.engine === 'mock-fallback' ? (cls.attempts || 0) : undefined,
      // 分階段：語意辨識與客戶台詞各自實際用了什麼、失敗在哪一階段（error 只放錯誤名稱或我們自己的檢查原因，不含金鑰或模型原文）
      stages: {
        semantic: { engine: cls.engine, error: cls.errorName || null },
        reply: { engine: out.engine, error: out.error || null },
      },
      askedAt,
      at: Date.now(),
    };
    // 客戶用英文／台語說話時，附上外語版本（國語原句仍是評分與報告的依據，也是畫面上的中文翻譯字幕）
    const lang = session.lang || 'zh';
    turn.lang = lang;
    if (wrongLang) turn.foreign = { text: notUnderstood.en, engine: 'dict' };
    else if (lang !== 'zh') turn.foreign = await translate.toLang(out.text, lang, caseDef);
    session.turns.push(turn);
    try { store.save(); } catch (error) { session.turns.pop(); throw error; }
    return turn;
  } finally {
    session.busy = false;
  }
}

// ───────── 提交判斷與評估 ─────────

function rationaleMentions(caseDef, rationale, obtained, session) {
  const out = [];
  for (const c of caseDef.clues) {
    const hit = (c.rationaleHints || []).some((h) => new RegExp(h).test(rationale));
    if (!hit) continue;
    if (obtained.has(c.id)) out.push({ kind: 'supported', clueId: c.id, title: c.title, turnId: obtained.get(c.id).turnId });
    else {
      const pr = probeMap(session).get(c.id);
      out.push({ kind: 'unsupported', clueId: c.id, title: c.pendingTitle || c.title, turnId: pr ? pr.turnId : null });
    }
  }
  return out;
}

function ruleMatches(when, obtained, citedObtained) {
  if (!when) return true;
  const has = (id) => obtained.has(id);
  if ((when.has || []).some((id) => !has(id))) return false;
  if (when.hasAny && !when.hasAny.some(has)) return false;
  if ((when.hasNot || []).some(has)) return false;
  if (when.citesObtained && !when.citesObtained.some((id) => citedObtained.has(id))) return false;
  return true;
}

function evaluate(caseDef, session) {
  const obtained = obtainedMap(session);
  const mentions = rationaleMentions(caseDef, session.decision.rationale, obtained, session);
  const cited = new Set(mentions.filter((m) => m.kind === 'supported').map((m) => m.clueId));
  // 評估只看「對話中實際取得」的線索；理由裡猜到的內容不會讓評分變好。
  const key = LEGACY_DECISION_KEYS[session.decision.choice] || session.decision.choice;
  const rule = caseDef.scoring.decisions[key].find((r) => ruleMatches(r.when, obtained, cited));
  if (!session.turns.length && (rule.level === 'fit' || rule.level === 'acceptable')) {
    return { level: 'weak', levelLabel: LEVEL_LABEL.weak, explain: '目前沒有對話證據。請先了解需求或提出可執行的查證步驟。', mentions };
  }
  return {
    level: rule.level,
    levelLabel: LEVEL_LABEL[rule.level],
    explain: rule.explain,
    mentions,
  };
}

const GENERIC_REVIEW = /核對|查證|求證|佐證|驗證|確認|回撥|聯繫|聯絡|證明|單據|文件|資料|證件|身分|公文|合約|訂單|收據/;

// 理由分：理由有沒有連到對話中真的問到的資訊；待審查另外看「審查項目」是不是真的還沒查清楚的事。
// 全部由關鍵字規則與已取得的線索決定，沒有任何一項來自模型。
function reasonOf(caseDef, session, pending, mentions) {
  const d = session.decision;
  const hasReview = d.choice === 'pause' && typeof d.review === 'string';
  const supported = mentions.filter((m) => m.kind === 'supported');
  const unsupported = mentions.filter((m) => m.kind === 'unsupported');
  const keyOf = (id) => Boolean(caseDef.clues.find((c) => c.id === id)?.keyClue);
  let pct = 0;
  if (supported.length) pct = supported.some((m) => keyOf(m.clueId)) || supported.length >= 3 ? 1 : supported.length === 2 ? 0.75 : 0.5;
  pct = Math.max(0, pct - 0.25 * unsupported.length);
  const evMax = hasReview ? REASON_MAX / 2 : REASON_MAX;
  const evPts = Math.round(evMax * pct);
  const evNote = supported.length
    ? `理由有連到對話中問到的「${supported.map((m) => m.title).join('、')}」${unsupported.length ? `；但也提到還沒問出來的「${unsupported.map((m) => m.title).join('、')}」，那是猜測，扣分` : ''}。`
    : unsupported.length
      ? `理由提到的「${unsupported.map((m) => m.title).join('、')}」其實還沒問出來，是猜測，不計分。`
      : '理由沒有連到對話中問到的具體資訊；請引用客戶說過的事。';
  const parts = [{ key: 'evidence', label: '理由連到對話內容', points: evPts, max: evMax, note: evNote }];
  let revInfo = null;
  if (hasReview) {
    const text = d.review;
    const hit = caseDef.clues.filter((c) => (c.rationaleHints || []).some((h) => new RegExp(h).test(text)));
    const pendingIds = new Set(pending.map((p) => p.clueId));
    const hitPending = hit.filter((c) => pendingIds.has(c.id));
    const hitKey = hitPending.filter((c) => c.keyClue);
    const generic = GENERIC_REVIEW.test(text);
    const rpct = hitKey.length ? 1 : hitPending.length ? 0.75 : generic ? 0.4 : hit.length ? 0.25 : 0;
    const rMax = REASON_MAX - evMax;
    revInfo = { pct: rpct, covers: hitPending.map((c) => c.pendingTitle || c.title) };
    parts.push({
      key: 'review', label: '審查項目具體', points: Math.round(rMax * rpct), max: rMax,
      note: hitPending.length
        ? `你要審查的「${hitPending.map((c) => c.pendingTitle || c.title).join('、')}」確實還沒查清楚${hitKey.length ? '，而且是關鍵項目' : ''}。`
        : generic
          ? `你寫了要查證，但沒有指到這題還沒查清楚的事（例如「${(pending[0] && pending[0].title) || '收款人、用途、可核對資料'}」），請寫得更具體。`
          : '審查項目太籠統，看不出要查什麼；請寫出要核對的人、事、資料。',
    });
  }
  return { points: parts.reduce((n, x) => n + x.points, 0), max: REASON_MAX, parts, review: revInfo };
}

function submitDecision(session, choice, rawRationale, rawReview) {
  const same = (d) => d.choice === choice && d.rationale === (typeof rawRationale === 'string' ? rawRationale.trim() : '')
    && (d.review || '') === (typeof rawReview === 'string' ? rawReview.trim() : '');
  if (session.status === 'finished') {
    if (same(session.decision)) return;
    throw new HttpError(409, '這一輪演練已經結案。');
  }
  if (session.busy) throw new HttpError(409, '上一個問題還在處理中，請稍候再結案。');
  if (typeof choice !== 'string' || !Object.hasOwn(DECISIONS, choice)) throw new HttpError(400, '請選擇一個處置。');
  const rationale = typeof rawRationale === 'string' ? rawRationale.trim() : '';
  const label = choice === 'police' ? '原因' : '理由';
  if (rationale.length < 4) throw new HttpError(400, `請用一句話寫下你的${label}（至少 4 個字）。`);
  if (rationale.length > MAX_RATIONALE_LEN) throw new HttpError(400, `${label}請控制在 ${MAX_RATIONALE_LEN} 字以內。`);
  const decision = { choice, label: DECISIONS[choice], rationale, at: Date.now() };
  if (choice === 'pause') {
    const review = typeof rawReview === 'string' ? rawReview.trim() : '';
    if (review.length < 4) throw new HttpError(400, '選擇「待審查」要寫下你打算審查什麼（至少 4 個字），例如收款人身分、款項用途、可核對的文件。');
    if (review.length > MAX_REVIEW_LEN) throw new HttpError(400, `審查項目請控制在 ${MAX_REVIEW_LEN} 字以內。`);
    decision.review = review;
  }
  session.decision = decision;
  session.status = 'finished';
  try { store.save(); } catch (error) { session.status = 'active'; session.decision = null; throw error; }
}

// ───────── 回饋（引用文字一律由輪次 ID 從伺服器紀錄取得，不經過模型） ─────────

function quoteOf(session, turnId) {
  const t = session.turns.find((x) => x.id === turnId);
  return t ? { turnId: t.id, n: t.n, teller: t.teller, customer: t.reply, inherited: Boolean(t.inherited) } : null;
}

function attachmentsOf(clue, sessionId) {
  return (clue.attachments || []).map((a) => ({ id: a.id, title: a.title, url: `/api/sessions/${sessionId}/attachments/${a.id}` }));
}

// 已取得／仍待查證清單（回饋頁與成績計算共用）
function collect(caseDef, session) {
  const obtained = obtainedMap(session);
  const probed = probeMap(session);
  const got = [];
  const pending = [];

  for (const c of caseDef.clues) {
    if (obtained.has(c.id)) {
      const state = evidenceState(c, obtained);
      const o = obtained.get(c.id);
      got.push({
        clueId: c.id,
        key: Boolean(c.keyClue),
        title: c.title,
        summary: c.summary,
        state,
        stateLabel: STATE_LABEL[state],
        quote: quoteOf(session, o.turnId),
        attachments: attachmentsOf(c, session.id),
        corroboratedBy: state === 'corroborated' && c.evidence !== 'corroborated'
          ? (c.corroboratedBy || []).filter((id) => obtained.has(id)).map((id) => {
            const oc = caseDef.clues.find((x) => x.id === id);
            return { clueId: id, title: oc.title, quote: quoteOf(session, obtained.get(id).turnId) };
          })
          : [],
      });
      if (state === 'self_report' && c.needsCorroboration) {
        pending.push({
          clueId: c.id, kind: 'uncorroborated', key: Boolean(c.keyClue), title: c.pendingTitle || c.title,
          kindLabel: '只有客戶自述，還沒有證據', why: c.whyItMatters, suggestedQuestion: caseDef.clues
            .find((x) => x.evidence === 'corroborated' || x.id === (c.corroboratedBy || [])[0])?.suggestedQuestion
            || '你手邊有什麼資料，可以讓我們核對？',
          quote: quoteOf(session, o.turnId),
        });
      }
    } else {
      const pr = probed.get(c.id);
      pending.push({
        clueId: c.id, key: Boolean(c.keyClue), title: c.pendingTitle || c.title,
        kind: pr ? 'asked_unanswered' : 'not_asked',
        kindLabel: pr ? '問過，但客戶沒有給出答案' : '還沒問到',
        why: c.whyItMatters,
        suggestedQuestion: c.suggestedQuestion,
        quote: pr ? quoteOf(session, pr.turnId) : null,
      });
    }
  }
  return { got, pending };
}

function badgeEarned(when, ctx) {
  const { turns, flags, ev, pendingCount } = ctx;
  const asked = new Set(turns.flatMap((t) => t.intents || []));
  if (when.askedAny && !when.askedAny.some((i) => asked.has(i))) return false;
  if (when.askedAll && !when.askedAll.every((i) => asked.has(i))) return false;
  if (when.minTurns && turns.length < when.minTurns) return false;
  if (when.maxTurns && turns.length > when.maxTurns) return false;
  if (when.noVague && flags.some((f) => f.vague)) return false;
  if (when.noRepeat && flags.some((f) => f.repeated)) return false;
  if (when.rationaleSupported) {
    const sup = ev.mentions.filter((m) => m.kind === 'supported').length;
    const unsup = ev.mentions.filter((m) => m.kind === 'unsupported').length;
    if (!(sup >= 1 && unsup === 0)) return false;
  }
  if (when.nothingPending && pendingCount !== 0) return false;
  if (when.levelAny && !when.levelAny.includes(ev.level)) return false;
  return true;
}

// 這場你自己花了多少秒：開始→第一問、每次「客戶回完」→下一問、最後一次回覆→提交判斷。
// 重練分支只算你新問的部分。舊資料沒有計時就回 null。
function activeSeconds(session) {
  const own = session.turns.filter((t) => !t.inherited);
  if (!session.decision || !own.length || !own.every((t) => Number.isFinite(t.askedAt) && Number.isFinite(t.at))) return null;
  const cap = SPEED.gapCapSec * 1000;
  let prev = session.createdAt;
  let ms = 0;
  for (const t of own) { ms += Math.min(Math.max(0, t.askedAt - prev), cap); prev = t.at; }
  ms += Math.min(Math.max(0, session.decision.at - prev), cap);
  return Math.round(ms / 1000);
}

function speedOf(session, level) {
  const seconds = activeSeconds(session);
  const base = { max: SPEED.max, fastSec: SPEED.fastSec, slowSec: SPEED.slowSec, minTurns: SPEED.minTurns };
  if (seconds === null) return { ...base, seconds: null, bonus: 0, eligible: false, reason: 'nodata' };
  const ratio = Math.min(1, Math.max(0, (SPEED.slowSec - seconds) / (SPEED.slowSec - SPEED.fastSec)));
  const potential = Math.round(SPEED.max * ratio);
  const reason = session.turns.length < SPEED.minTurns ? 'fewturns' : !['fit', 'acceptable'].includes(level) ? 'level' : null;
  return { ...base, seconds, potential, eligible: !reason, reason, bonus: reason ? 0 : potential };
}

// 耐心分：結案時客戶剩下的耐心 × 6 分。和速度分同一道門檻（處置要到位、至少問 3 輪），
// 避免「什麼都不問、直接送出」就拿到滿分耐心；同樣不計入 coreScore（重練時已知答案，問得少不代表進步）。
function patienceScoreOf(session, level) {
  const patience = pressureOf(session.turns).patience;
  const reason = session.turns.length < SPEED.minTurns ? 'fewturns' : !['fit', 'acceptable'].includes(level) ? 'level' : null;
  const potential = Math.round(PATIENCE.maxBonus * patience / 100);
  return { patience, max: PATIENCE.maxBonus, minTurns: SPEED.minTurns, potential, eligible: !reason, reason, bonus: reason ? 0 : potential };
}

// 處置評估 + 星等 + 稱號 + 徽章 + 分數。徽章與分數都只看實際發生的事，沒有任何一項來自模型。
function gradeOf(caseDef, session, pending) {
  const ev = evaluate(caseDef, session);
  const flags = flagsOf(session.turns);
  const ctx = { turns: session.turns, flags, ev, pendingCount: pending.length };
  const earned = BADGE_RULES.filter((b) => badgeEarned(b.when, ctx)).map((b) => {
    // 「問到…」類徽章附上第一次問到的那一輪，讓畫面可以跳回原句
    const ids = b.when.askedAny || null;
    const t = ids ? session.turns.find((x) => (x.intents || []).some((i) => ids.includes(i))) : null;
    return { id: b.id, icon: b.icon, title: b.title, desc: b.desc, turnId: t ? t.id : null, n: t ? t.n : null };
  });
  const reason = reasonOf(caseDef, session, pending, ev.mentions);
  let level = ev.level;
  let explain = ev.explain;
  // 待審查不能是免費通關：審查項目完全沒指到「真的還沒查清楚的事」時，最高只給「可接受」
  if (session.decision.choice === 'pause' && level === 'fit' && reason.review && reason.review.pct < 0.4) {
    level = 'acceptable';
    explain += ' 不過你寫的審查項目太籠統，還看不出要查什麼，所以評為「可接受」。';
  }
  const meta = LEVEL_META[level];
  const bonus = Math.max(0, Math.min(earned.length * BADGE_BONUS, SCORE_CAP_BEFORE_SPEED - meta.base - reason.points));
  const speed = speedOf(session, level);
  const patienceScore = patienceScoreOf(session, level);
  const reviewBonus = session.customerReview ? Math.max(0, Math.min(review.MAX_BONUS, Number(session.customerReview.bonus) || 0)) : 0;
  // 一句都沒問就結案：不論選哪個處置，一律 0 分、0 星、沒有徽章與任何加分（猜對也不算）
  if (!session.turns.length) {
    return {
      ...ev,
      level,
      levelLabel: LEVEL_LABEL[level],
      explain: `這一局沒有向客戶提問就結案：不論選哪一個處置，都要先問清楚才算數，所以一律 0 分。${explain}`,
      stars: 0,
      rank: '沒有提問',
      scoreBase: 0, scoreReason: 0, reason, scoreBonus: 0, scoreSpeed: 0, scorePatience: 0, coreScore: 0, scoreReview: 0, score: 0,
      speed: { ...speed, bonus: 0 },
      patienceScore: { ...patienceScore, bonus: 0, eligible: false },
      badges: [],
      noQuestions: true,
    };
  }
  return {
    ...ev,
    level,
    levelLabel: LEVEL_LABEL[level],
    explain,
    stars: meta.stars,
    rank: meta.rank,
    scoreBase: meta.base,
    scoreReason: reason.points,
    reason,
    scoreBonus: bonus,
    scoreSpeed: speed.bonus,
    scorePatience: patienceScore.bonus,
    coreScore: meta.base + reason.points + bonus, // 不含速度分與耐心分：成效估算用它，避免「重練比較快、問比較少」被當成能力進步
    scoreReview: reviewBonus, // 顧客心得加分（最多 5）：像速度分一樣不計入 coreScore，避免 AI 評語的浮動影響成效估算
    score: Math.min(100, meta.base + reason.points + bonus + speed.bonus + patienceScore.bonus + reviewBonus),
    speed,
    patienceScore,
    badges: earned,
  };
}

// 結案後產生顧客心得（只做一次；失敗也不影響結案）
async function ensureReview(session) {
  if (session.status !== 'finished') return null;
  return review.ensure(session, getCase(session.caseId), pressureOf(session.turns).patience);
}

function aftermathOf(caseDef, choice) {
  const a = caseDef.scoring.aftermath;
  if (!a) return null;
  const pick = a[choice] || (choice === 'continue' ? null : a.stopped);
  return pick ? { choice, ...pick } : null;
}
function buildFeedback(session) {
  if (session.status !== 'finished') throw new HttpError(409, '結案後才能查看回饋。');
  const caseDef = getCase(session.caseId);
  const obtained = obtainedMap(session);
  const { got, pending } = collect(caseDef, session);
  const evaluation = gradeOf(caseDef, session, pending);
  const flags = flagsOf(session.turns);
  // 回放時間軸：每一輪取得了什麼、是否太模糊／重複、是否「問過但客戶沒給答案、到結案仍沒取得」
  const timeline = session.turns.map((t, i) => ({
    turnId: t.id,
    n: t.n,
    teller: t.teller,
    inherited: Boolean(t.inherited),
    gained: t.newClues.map((id) => {
      const c = caseDef.clues.find((x) => x.id === id);
      return { title: c.title, key: Boolean(c.keyClue) };
    }),
    vague: flags[i].vague,
    repeated: flags[i].repeated,
    patience: pressureOf(session.turns.slice(0, i + 1)).patience,
    missed: (t.probes || []).some((p) => !obtained.has(p.clueId)),
  }));
  return {
    sessionId: session.id,
    caseId: session.caseId,
    caseLabel: caseDef.label,
    category: caseDef.category || null, // 結案後才提供（背景動態用），進行中的檢視不含
    decision: { ...session.decision },
    evaluation,
    customerReview: review.view(session, quoteOf),
    expectedText: caseDef.scoring.expectedText,
    obtained: got,
    pending,
    timeline,
    caseReveal: caseDef.scoring.caseSummary,
    // 「放行之後會發生什麼」：依處置挑一段虛構結局（繼續辦理＝continue；待審查／請警方協助＝stopped，可各自覆寫）
    aftermath: aftermathOf(caseDef, session.decision.choice),
    random: Boolean(session.random),
    randomReveal: session.random ? random.reveal(session, personas[session.persona]?.label || '平緩') : null,
    turnCount: session.turns.length,
  };
}

// ───────── 對外視圖（進行中不洩漏任何未揭露線索） ─────────

// 給學員的「還可以往哪個方向問」：只列尚未取得的線索的「方向」與一句通用問法，不含任何案情事實。
// 關鍵線索排前面。問法取自意圖庫的範例句（各案通用，不是案情）。
// 隨機模式（還沒結案、不是重練分支）時，提示不能暴露案情：改用「每一案都該問的通用方向」，扣掉你已經問過的。
const GENERIC_DIRECTIONS = [
  ['ask_third_party', '有沒有人在指示或催促這筆匯款'],
  ['ask_initiator', '這筆匯款是誰提出、誰決定的'],
  ['ask_payee', '收款人是誰、跟客戶是什麼關係'],
  ['ask_purpose', '這筆錢的用途與細節：匯過去之後會怎麼樣'], // 客戶開場多半已說了用途的表面，提示一律往深一層問
  ['ask_docs', '有沒有可以核對的資料'],
  ['ask_urgency', '為什麼一定要現在匯'],
];
// 客戶到目前為止說過的所有話（開場白＋每一輪回覆）：用來判斷某個方向客戶是不是已經自己講了
function customerSaid(caseDef, session) {
  return [caseDef.opening, ...((session && session.turns) || []).map((t) => t.reply)].filter(Boolean).join('\n');
}
// 依客戶已經說過的話調整一個方向（線索的 said 欄位）：
//   said.full：客戶已經把這件事講完了 → 不再提示（回傳 null）
//   said.partial＋said.deeper：客戶只講了表面 → 改提示往深一層追問
function directionTopic(clue, said, topic) {
  const sd = clue && clue.said;
  if (sd && (sd.full || []).some((w) => said.includes(w))) return null;
  if (sd && sd.deeper && (sd.partial || []).some((w) => said.includes(w))) return sd.deeper;
  return topic;
}
// 隨機模式：每一案都給同一組方向（不依案情或客戶說過什麼增減），否則學員看提示少了哪項就猜得出是哪一種案例
function genericDirections(session) {
  const asked = new Set(session.turns.flatMap((t) => t.intents || []));
  return GENERIC_DIRECTIONS.filter(([id]) => !asked.has(id)).map(([id, topic]) => {
    const intent = baseIntents.find((i) => i.id === id);
    const hasExamples = Boolean(intent && (intent.examples || []).length);
    return { topic, hasExamples };
  }).filter((d) => d.hasExamples).map(({ topic }) => ({ topic }));
}
const hiddenRandom = (session) => Boolean(session.random) && !session.branchOf && session.status === 'active';
// 櫃員這句話是不是照著提示框的某個方向問的：去掉標點、空白與「請問…嗎」這類包裝後，
// 這句話包含整個方向文字，或是方向文字中一段夠長（6 字以上）的片段，就回傳那個方向對應的意圖。
const bareText = (s) => String(s || '').normalize('NFKC').replace(/[您妳]/g, '你')
  .replace(/[\s?？!！。，,、．.：:；;「」『』（）()…~～-]/g, '')
  .replace(/^(想)?(請問|問一下|可以問一下|我想問|想問)(一下)?/, '').replace(/(嗎|呢|嗎呢)$/, '');
function directionIntents(caseDef, obtained, session, text) {
  const said = bareText(text);
  if (said.length < 4) return [];
  const directions = hiddenRandom(session)
    ? GENERIC_DIRECTIONS.map(([id, topic]) => ({ topic, intent: id }))
    : caseDef.clues.filter((c) => !obtained.has(c.id)).flatMap((c) => [c.pendingTitle || c.title, c.said && c.said.deeper].filter(Boolean).map((topic) => ({ topic, intent: c.triggers[0] })));
  const hits = directions.filter(({ topic }) => { const t = bareText(topic); return t && (said.includes(t) || (said.length >= 6 && t.includes(said))); });
  return [...new Set(hits.map((d) => d.intent))];
}

function pendingDirections(caseDef, obtained, session) {
  if (session && hiddenRandom(session)) return genericDirections(session);
  const said = customerSaid(caseDef, session);
  return caseDef.clues
    .filter((c) => !obtained.has(c.id))
    .sort((a, b) => Number(Boolean(b.keyClue)) - Number(Boolean(a.keyClue)))
    .map((c) => {
      const intent = caseDef.intentLibrary.find((i) => i.id === c.triggers[0]);
      return { topic: directionTopic(c, said, c.pendingTitle || c.title), hasExamples: Boolean(intent && (intent.examples || []).length) };
    })
    .filter((d) => d.hasExamples && d.topic) // 客戶已經自己講完的方向不再提示
    .map(({ topic }) => ({ topic })); // 只給方向，不給現成問法：要問什麼、怎麼問，由櫃員自己決定
}

function turnView(caseDef, t) {
  return {
    id: t.id,
    n: t.n,
    teller: t.teller,
    reply: t.reply,
    lang: t.lang || 'zh',
    foreign: t.foreign || null, // { text, engine: 'dict' | 'llm' }；客戶說英文／台語時才有
    engine: t.engine,
    modelCalls: t.modelCalls, // 這一輪實際打了幾次 Bedrock（含重試）；沒用到時為 undefined
    mode: t.mode || null, // answer／clarify／fallback
    nudge: t.nudge || null, // { topic }；客戶沒能回答時，只提示還沒問到的大方向（不附現成問法，要自己想怎麼問）
    stages: t.stages || null, // { semantic: {engine, error}, reply: {engine, error} }；舊紀錄沒有
    inherited: Boolean(t.inherited),
    gained: t.newClues.map((id) => {
      const c = caseDef.clues.find((x) => x.id === id);
      return { clueId: id, title: c.title, key: Boolean(c.keyClue) };
    }),
  };
}

function publicSession(session) {
  const caseDef = getCase(session.caseId);
  const obtained = obtainedMap(session);
  const flags = flagsOf(session.turns);
  const hidden = hiddenRandom(session);
  return {
    id: session.id,
    caseId: hidden ? 'RANDOM' : session.caseId,
    caseLabel: hidden ? '隨機客戶' : caseDef.label,
    random: Boolean(session.random),
    public: Boolean(session.public),
    appearance: session.random ? random.appearance(session, personas[session.persona]?.label || '平緩') : null,
    notice: caseDef.notice,
    opening: [caseDef.opening, personas[session.persona]?.opening].filter(Boolean).join(''),
    lang: session.lang || 'zh',
    openingForeign: session.openingForeign || null,
    caseVersion: session.caseVersion || 1,
    persona: personas[session.persona]?.label || '平緩',
    personaKey: Object.hasOwn(personas, session.persona) ? session.persona : 'calm',
    taskId: session.taskId || null,
    introduction: hidden ? null : caseDef.introduction,
    sourceType: caseDef.sourceType || 'synthetic',
    status: session.status,
    turns: session.turns.map((t, i) => ({ ...turnView(caseDef, t), vague: flags[i].vague, repeated: flags[i].repeated })),
    pressure: pressureOf(session.turns, elapsedOf(session)),
    look: lookOf(session, caseDef, session.profile),
    timer: { startedAt: session.createdAt, now: Date.now(), maxBonus: SPEED.max, fastSec: SPEED.fastSec, slowSec: SPEED.slowSec, flow: FLOW },
    hints: session.status === 'active' ? pendingDirections(caseDef, obtained, session) : [],
    obtained: caseDef.clues.filter((c) => obtained.has(c.id)).map((c) => {
      const state = evidenceState(c, obtained);
      return {
        clueId: c.id, title: c.title, key: Boolean(c.keyClue), state, stateLabel: STATE_LABEL[state],
        turnId: obtained.get(c.id).turnId, attachments: attachmentsOf(c, session.id),
      };
    }),
    decision: session.decision ? { choice: session.decision.choice, label: session.decision.label, rationale: session.decision.rationale, review: session.decision.review || null } : null,
    branchOf: session.branchOf || null,
    forkTurnId: session.forkTurnId || null,
    forkN: session.forkN || null,
    branches: store.all().filter((s) => s.branchOf === session.id).map((s) => ({
      id: s.id, status: s.status, forkTurnId: s.forkTurnId, forkN: s.forkN, turns: s.turns.length - (s.forkN - 1),
      decision: s.decision ? s.decision.label : null,
    })),
    canAsk: session.status === 'active' && session.turns.length < MAX_TURNS,
    maxTurns: MAX_TURNS,
  };
}

// ───────── 建立、重練分支 ─────────

function create(caseId, persona = 'calm', taskId = null, learnerId = null, lang = 'zh', extra = {}) {
  const caseDef = getCase(caseId);
  if (!caseDef) throw new HttpError(404, '找不到這個案例。');
  if (persona === 'random') persona = random.pickMood();
  if (typeof persona !== 'string' || !Object.hasOwn(personas, persona)) throw new HttpError(400, '未知的客戶風格。');
  if (typeof lang !== 'string' || !Object.hasOwn(translate.LANGS, lang)) throw new HttpError(400, '未知的客戶語言。');
  if (!translate.langsFor(caseDef).includes(lang)) {
    throw new HttpError(400, `這個情境目前沒有「${translate.LANGS[lang].label}」版本。連上 AI 後，所有情境都能使用。`);
  }
  return store.put({
    id: store.newId(), caseId, caseVersion: caseDef.version || 1, persona, lang, taskId, learnerId, status: 'active', turns: [], decision: null,
    branchOf: null, forkTurnId: null, forkN: null, createdAt: Date.now(), ...extra,
  });
}

// 隨機模式：抽一個客戶（可能被詐騙，也可能是正常客人），案例與人物設定存在 session 裡，結案前不給學員看。
function createRandom({ persona = 'random', learnerId = null, lang = 'zh', rng = Math.random, extra = {} } = {}) {
  if (typeof persona !== 'string' || (persona !== 'random' && !Object.hasOwn(personas, persona))) throw new HttpError(400, '未知的客戶風格。');
  if (typeof lang !== 'string' || !Object.hasOwn(translate.LANGS, lang)) throw new HttpError(400, '未知的客戶語言。');
  // 客戶語言：沒連上 AI 時，只有少數題型有英文版，只從有這個語言的題型裡抽
  const d = random.draw({ rng, mood: persona === 'random' ? null : persona, allow: (c) => translate.langsFor(c).includes(lang) });
  if (!d) throw new HttpError(400, `目前沒有題型提供「${translate.LANGS[lang].label}」版本。連上 AI 後，所有情境都能使用。`);
  return create(d.caseId, d.persona, null, learnerId, lang, { random: true, profile: d.profile, stance: d.stance, who: d.who, ...extra });
}

// 民眾體驗：不需要登入，一律中文＋規則模式（不呼叫模型），不記到任何學員名下，也不進主管端統計。
function createPublic(caseId) {
  const extra = { public: true };
  if (caseId === 'RANDOM') return createRandom({ persona: 'random', lang: 'zh', extra });
  return create(caseId, 'calm', null, null, 'zh', extra);
}

// 客戶用英文／台語時，開場白也要有外語版本（建立演練後呼叫一次）
async function translateOpening(session) {
  if ((session.lang || 'zh') === 'zh') return session;
  const caseDef = getCase(session.caseId);
  const text = [caseDef.opening, personas[session.persona]?.opening].filter(Boolean).join('');
  session.openingForeign = await translate.toLang(text, session.lang, caseDef);
  store.save();
  return session;
}

// 從 parent 的第 n 輪「發問前」開分支：只複製第 n 輪之前的對話；第 n 輪起的任何內容都不帶入。
function createBranch(parent, turnId) {
  if (parent.status !== 'finished') throw new HttpError(409, '請先提交判斷、結案後再重練。');
  // turnId = "END" 代表接在最後一輪之後補問（供「追問提示」使用），其餘為指定輪次發問前
  const idx = turnId === 'END' ? parent.turns.length : parent.turns.findIndex((t) => t.id === turnId);
  if (idx < 0) throw new HttpError(404, '找不到這一輪。');
  const prefix = parent.turns.slice(0, idx).map((t) => ({ ...JSON.parse(JSON.stringify(t)), inherited: true }));
  return store.put({
    id: store.newId(), caseId: parent.caseId, caseVersion: parent.caseVersion || 1, persona: parent.persona || 'calm',
    lang: parent.lang || 'zh', openingForeign: parent.openingForeign || null, status: 'active', turns: prefix, decision: null,
    branchOf: parent.id, learnerId: parent.learnerId || null, forkTurnId: turnId, forkN: idx + 1, createdAt: Date.now(),
    ...(parent.random ? { random: true, profile: parent.profile, stance: parent.stance, who: parent.who } : {}),
    ...(parent.public ? { public: true } : {}),
  });
}

// ───────── 並排比較 ─────────

function compare(branch, parent) {
  if (!branch.branchOf || branch.branchOf !== parent.id) throw new HttpError(404, '這不是此版本的重練分支。');
  const caseDef = getCase(branch.caseId);
  const k = branch.forkN - 1;
  const origTurns = parent.turns.slice(k);
  const branchTurns = branch.turns.slice(k);
  const sharedIds = new Set(parent.turns.slice(0, k).flatMap((t) => t.newClues));
  const titleOf = (id) => caseDef.clues.find((c) => c.id === id);
  const gained = (turns) => [...new Set(turns.flatMap((t) => t.newClues))].filter((id) => !sharedIds.has(id));
  const origGain = gained(origTurns);
  const branchGain = gained(branchTurns);
  const brief = (id, session) => {
    const c = titleOf(id);
    const ob = obtainedMap(session);
    return { clueId: id, title: c.title, key: Boolean(c.keyClue), stateLabel: STATE_LABEL[evidenceState(c, ob)] };
  };
  const fb = (s) => (s.status === 'finished' ? {
    decision: { ...s.decision },
    evaluation: gradeOf(caseDef, s, collect(caseDef, s).pending),
  } : null);

  return {
    caseLabel: caseDef.label,
    forkN: branch.forkN,
    forkTurnId: branch.forkTurnId,
    shared: [...sharedIds].map((id) => ({ clueId: id, title: titleOf(id).title })),
    original: { sessionId: parent.id, turns: origTurns.map((t) => turnView(caseDef, t)), gained: origGain.map((id) => brief(id, parent)), result: fb(parent) },
    branch: { sessionId: branch.id, status: branch.status, turns: branchTurns.map((t) => turnView(caseDef, t)), gained: branchGain.map((id) => brief(id, branch)), result: fb(branch) },
    onlyInBranch: branchGain.filter((id) => !origGain.includes(id)).map((id) => brief(id, branch)),
    onlyInOriginal: origGain.filter((id) => !branchGain.includes(id)).map((id) => brief(id, parent)),
  };
}

module.exports = {
  HttpError, ask, submitDecision, ensureReview, buildFeedback, publicSession, create, createRandom, createPublic, createBranch, compare, translateOpening,
  obtainedMap, spokenLanguageMismatch, DECISIONS, activeSeconds, speedOf, patienceScoreOf, pressureOf, flowAt, elapsedOf, PATIENCE, SPEED, FLOW,
};
