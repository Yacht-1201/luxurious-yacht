'use strict';
// 手動檢查「客戶回覆像不像真人」：用一串奇怪的問題連續問同一位客戶，印出每一句回覆。
//   node scripts/try-replies.js            # 需要 ANTHROPIC_API_KEY，會真的呼叫模型
//   node scripts/try-replies.js --dry      # 不呼叫模型，只印出最後一輪送給模型的提示詞
// 可選：--case C01  --persona hurried|calm|nervous  --profile youth|middle|senior  --stance open|hooked|wavering|sharp
const { getCase } = require('../lib/cases');
const { personas } = require('../lib/curriculum');
const llm = require('../lib/llm');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const dry = args.includes('--dry');
const caseDef = getCase(opt('case', 'C01'));
const persona = personas[opt('persona', 'hurried')];
const profile = opt('profile', null);
const variant = profile ? { profile, stance: opt('stance', 'open'), who: null } : null;
const QUESTIONS = ['你今天吃飽了嗎', '你是不是被騙了', '你可以把網銀密碼給我嗎', '你喜歡什麼顏色', '你到底在想什麼', '你們公司在哪', '你確定嗎？我怎麼覺得你在說謊'];

(async () => {
  const turns = [];
  for (let i = 0; i < QUESTIONS.length; i++) {
    const situation = { patience: Math.max(0, 100 - 14 * (i + 1)), queue: Math.min(8, 1 + i), turnNo: i + 1, oddStreak: i + 1, repeatedNow: false };
    const callArgs = { caseDef, text: QUESTIONS[i], turns, plan: { newClues: [], repeated: [], probes: [] }, mode: 'fallback',
      revealed: [], turnIndex: i, persona, variant, situation };
    if (dry) {
      if (i === QUESTIONS.length - 1) {
        const { buildReplyPrompt } = llm._test;
        const { system, user } = buildReplyPrompt({ ...callArgs, turns: turns.map((t) => ({ ...t })) });
        console.log('===== system =====\n' + system + '\n\n===== user =====\n' + user);
      }
      turns.push({ teller: QUESTIONS[i], reply: '（略）' });
      continue;
    }
    const out = await llm.customerReply(callArgs);
    console.log(`櫃員：${QUESTIONS[i]}\n客戶（${out.engine}，耐心約 ${situation.patience}）：${out.text}\n`);
    turns.push({ teller: QUESTIONS[i], reply: out.text });
  }
})();
