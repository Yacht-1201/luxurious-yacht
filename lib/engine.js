'use strict';
const store = require('./store');
const llm = require('./llm');
const { getCase, badges: BADGE_RULES } = require('./cases');

const HttpError = require('./http-error');
const mock = require('./mock');
const { personas } = require('./curriculum');
const translate = require('./translate');
const MAX_TURNS = 30;
const MAX_QUESTION_LEN = 200;
const MAX_RATIONALE_LEN = 200;
const DECISIONS = { continue: '繼續核對', pause: '暫停並補查', supervisor: '請主管協助' };
const LEVEL_LABEL = { fit: '符合本情境參考處置', acceptable: '可接受', weak: '依據不足', unfit: '不建議' };
// 結案成績：星等、稱號、基本分（徽章每個加 4 分，上限 100）。只由「處置評估」與「實際提問」決定。
const LEVEL_META = {
  fit: { stars: 3, rank: '防詐守門員', base: 80 },
  acceptable: { stars: 2, rank: '穩健櫃員', base: 65 },
  weak: { stars: 1, rank: '還需要更多證據', base: 40 },
  unfit: { stars: 0, rank: '這筆需要重新評估', base: 20 },
};
const BADGE_BONUS = 4;
// 客戶耐心：每問一句掉 6；問得模糊或重複再各掉 8（下限 0，純表現層，不影響評分）
const PATIENCE = { perTurn: 6, vague: 8, repeated: 8 };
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

// 已取得線索的證據強度：corroborated 有佐證 / self_report 客戶自述 / no_evidence 客戶表示無佐證
function evidenceState(clue, obtained) {
  if (clue.evidence === 'corroborated') return 'corroborated';
  if (clue.evidence === 'none') return 'no_evidence';
  const by = (clue.corroboratedBy || []).filter((id) => obtained.has(id));
  return by.length ? 'corroborated' : 'self_report';
}
const STATE_LABEL = {
  self_report: '客戶自述',
  corroborated: '有佐證可核對',
  no_evidence: '客戶表示無佐證',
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

// 客戶耐心（每輪 -6；問得模糊或重複再各 -8）、後方排隊人數（每 4 輪多 1 位，最多 6）、客戶表情
function pressureOf(turns) {
  const flags = flagsOf(turns);
  let patience = 100;
  for (const f of flags) patience -= PATIENCE.perTurn + (f.vague ? PATIENCE.vague : 0) + (f.repeated ? PATIENCE.repeated : 0);
  patience = Math.max(0, patience);
  const last = flags[flags.length - 1];
  let mood = 'calm';
  if (last && last.vague) mood = 'confused';
  else if ((last && last.repeated) || patience < 35) mood = 'impatient';
  return { patience, queue: Math.min(6, 1 + Math.floor(turns.length / 4)), mood, moodLabel: MOOD_LABEL[mood], ticket: 20 + turns.length };
}

// ───────── 一輪對話 ─────────

function planTurn(caseDef, obtained, intents) {
  const set = new Set(intents);
  const newClues = [];
  const repeated = [];
  const probes = [];
  for (const c of caseDef.clues) {
    if ((c.triggers || []).some((i) => set.has(i))) {
      (obtained.has(c.id) ? repeated : newClues).push(c.id);
      continue;
    }
    if (obtained.has(c.id)) continue;
    for (const [intent, line] of Object.entries(c.probes || {})) {
      if (set.has(intent)) { probes.push({ clueId: c.id, intent, line }); break; }
    }
  }
  return { newClues, repeated, probes };
}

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
    const cls = offTopic ? { intents: [], vague: false, engine: 'guarded' }
      : await llm.classify({ text, turns: session.turns, intentLibrary: caseDef.intentLibrary });
    if (!offTopic && cls.engine === 'bedrock' && cls.intents.length > 5) {
      cls.intents = mock.classify({ text, intentLibrary: caseDef.intentLibrary }).intents;
      cls.engine = 'mock-fallback'; cls.errorName = 'TooManyIntents';
    }
    // 2. 程式依案例規則決定本輪能提供什麼
    const plan = planTurn(caseDef, obtained, cls.intents);
    const mode = plan.newClues.length || plan.repeated.length || plan.probes.length
      ? 'answer' : cls.vague ? 'clarify' : 'fallback';
    // 客戶沒能回答（問得太模糊，或問到案情之外）時，給學員一個具體的下一步：還沒問到的方向＋一句問法。輪流換方向。
    let nudge = null;
    if (mode === 'clarify' || mode === 'fallback') {
      const dirs = pendingDirections(caseDef, obtained);
      if (dirs.length) { const d = dirs[session.turns.filter((t) => t.nudge).length % dirs.length]; nudge = { topic: d.topic, ask: d.ask }; }
    }
    // 3. 生成客戶回覆：只交付已揭露＋本輪允許的事實
    const revealed = caseDef.clues.filter((c) => obtained.has(c.id)).map((c) => c.disclosure);
    const persona = personas[session.persona];
    const out = offTopic ? { text: '我可以回答跟這次臨櫃業務有關的問題。', engine: 'guarded' } : await llm.customerReply({
      caseDef, text, turns: session.turns, plan, mode, revealed, turnIndex: session.turns.length, persona,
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
      probes: plan.probes.map((p) => ({ clueId: p.clueId, intent: p.intent })),
      // 這一輪實際用了什麼：bedrock（Bedrock 辨識＋預寫台詞）／llm（Anthropic）／mock（規則模擬）／mock-fallback（模型失敗，改用規則模擬）
      engine: offTopic ? 'guarded' : cls.engine === 'mock-fallback' || out.engine === 'mock-fallback' ? 'mock-fallback'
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
    if (lang !== 'zh') turn.foreign = await translate.toLang(out.text, lang, caseDef);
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
  const rule = caseDef.scoring.decisions[session.decision.choice].find((r) => ruleMatches(r.when, obtained, cited));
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

function submitDecision(session, choice, rawRationale) {
  if (session.status === 'finished') {
    if (session.decision.choice === choice && session.decision.rationale === (typeof rawRationale === 'string' ? rawRationale.trim() : '')) return;
    throw new HttpError(409, '這一輪演練已經結案。');
  }
  if (session.busy) throw new HttpError(409, '上一個問題還在處理中，請稍候再結案。');
  if (typeof choice !== 'string' || !Object.hasOwn(DECISIONS, choice)) throw new HttpError(400, '請選擇一個處置。');
  const rationale = typeof rawRationale === 'string' ? rawRationale.trim() : '';
  if (rationale.length < 4) throw new HttpError(400, '請用一句話寫下你的理由（至少 4 個字）。');
  if (rationale.length > MAX_RATIONALE_LEN) throw new HttpError(400, `理由請控制在 ${MAX_RATIONALE_LEN} 字以內。`);
  session.decision = { choice, label: DECISIONS[choice], rationale, at: Date.now() };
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
          kindLabel: '僅客戶自述，尚無佐證', why: c.whyItMatters, suggestedQuestion: caseDef.clues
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
  const meta = LEVEL_META[ev.level];
  const bonus = Math.min(earned.length * BADGE_BONUS, SCORE_CAP_BEFORE_SPEED - meta.base);
  const speed = speedOf(session, ev.level);
  return {
    ...ev,
    stars: meta.stars,
    rank: meta.rank,
    scoreBase: meta.base,
    scoreBonus: bonus,
    scoreSpeed: speed.bonus,
    coreScore: meta.base + bonus, // 不含速度分：成效估算用它，避免「重練比較快」被當成能力進步
    score: meta.base + bonus + speed.bonus,
    speed,
    badges: earned,
  };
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
    decision: { ...session.decision },
    evaluation,
    expectedText: caseDef.scoring.expectedText,
    obtained: got,
    pending,
    timeline,
    caseReveal: caseDef.scoring.caseSummary,
    turnCount: session.turns.length,
  };
}

// ───────── 對外視圖（進行中不洩漏任何未揭露線索） ─────────

// 給學員的「還可以往哪個方向問」：只列尚未取得的線索的「方向」與一句通用問法，不含任何案情事實。
// 關鍵線索排前面。問法取自意圖庫的範例句（各案通用，不是案情）。
function pendingDirections(caseDef, obtained) {
  return caseDef.clues
    .filter((c) => !obtained.has(c.id))
    .sort((a, b) => Number(Boolean(b.keyClue)) - Number(Boolean(a.keyClue)))
    .map((c) => {
      const intent = caseDef.intentLibrary.find((i) => i.id === c.triggers[0]);
      const asks = ((intent && intent.examples) || []).slice(0, 3);
      return { topic: c.pendingTitle || c.title, ask: asks[0] || null, asks };
    })
    .filter((d) => d.ask);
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
    nudge: t.nudge || null, // { topic, ask }；客戶沒能回答時的具體提示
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
  return {
    id: session.id,
    caseId: session.caseId,
    caseLabel: caseDef.label,
    notice: caseDef.notice,
    opening: [caseDef.opening, personas[session.persona]?.opening].filter(Boolean).join(''),
    lang: session.lang || 'zh',
    openingForeign: session.openingForeign || null,
    caseVersion: session.caseVersion || 1,
    persona: personas[session.persona]?.label || '沉穩',
    personaKey: Object.hasOwn(personas, session.persona) ? session.persona : 'calm',
    taskId: session.taskId || null,
    introduction: caseDef.introduction,
    sourceType: caseDef.sourceType || 'synthetic',
    status: session.status,
    turns: session.turns.map((t, i) => ({ ...turnView(caseDef, t), vague: flags[i].vague, repeated: flags[i].repeated })),
    pressure: pressureOf(session.turns),
    timer: { startedAt: session.createdAt, now: Date.now(), maxBonus: SPEED.max, fastSec: SPEED.fastSec, slowSec: SPEED.slowSec },
    hints: session.status === 'active' ? pendingDirections(caseDef, obtained) : [],
    obtained: caseDef.clues.filter((c) => obtained.has(c.id)).map((c) => {
      const state = evidenceState(c, obtained);
      return {
        clueId: c.id, title: c.title, key: Boolean(c.keyClue), state, stateLabel: STATE_LABEL[state],
        turnId: obtained.get(c.id).turnId, attachments: attachmentsOf(c, session.id),
      };
    }),
    decision: session.decision ? { choice: session.decision.choice, label: session.decision.label, rationale: session.decision.rationale } : null,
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

function create(caseId, persona = 'calm', taskId = null, learnerId = null, lang = 'zh') {
  const caseDef = getCase(caseId);
  if (!caseDef) throw new HttpError(404, '找不到這個案例。');
  if (typeof persona !== 'string' || !Object.hasOwn(personas, persona)) throw new HttpError(400, '未知的客戶風格。');
  if (typeof lang !== 'string' || !Object.hasOwn(translate.LANGS, lang)) throw new HttpError(400, '未知的客戶語言。');
  if (!translate.langsFor(caseDef).includes(lang)) {
    throw new HttpError(400, `這個情境目前沒有「${translate.LANGS[lang].label}」版本。連上 AI 後，所有情境都能使用。`);
  }
  return store.put({
    id: store.newId(), caseId, caseVersion: caseDef.version || 1, persona, lang, taskId, learnerId, status: 'active', turns: [], decision: null,
    branchOf: null, forkTurnId: null, forkN: null, createdAt: Date.now(),
  });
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
  HttpError, ask, submitDecision, buildFeedback, publicSession, create, createBranch, compare, translateOpening,
  obtainedMap, DECISIONS, activeSeconds, speedOf, pressureOf, PATIENCE, SPEED,
};
