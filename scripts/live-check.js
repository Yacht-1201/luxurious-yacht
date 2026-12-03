'use strict';
// 上台前的現場檢查：用「你上台的那台電腦、那組設定」實際跑一個示範案例兩輪，
// 印出每一輪「語意辨識」和「客戶台詞」各自走 AI 還是規則、失敗在哪一階段，以及頁首會顯示什麼。
// 用法（在專案資料夾、設定和 npm start 相同的終端機）：  npm run check:live
// 這支腳本不會印出任何金鑰或憑證，只印「有沒有設定」。需要連網；會用到少量模型額度（約 4 次呼叫）。
// 主要接法是 Anthropic API key；舊的 Bedrock 接法也能檢查。
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const CASE_ID = process.env.LIVE_CHECK_CASE || 'C01';
const ASK = {
  ask_third_party: '現在有沒有人在指示你怎麼操作這筆轉帳？',
  ask_initiator: '這筆匯款是誰提出來的？',
  ask_urgency: '為什麼這麼急？一定要今天嗎？',
  ask_payee: '收款人是誰？你怎麼認識的？',
  ask_purpose: '這筆錢的用途是什麼？可以說明一下嗎？',
  ask_docs: '有什麼資料可以核對？',
};
const yes = (v) => (v ? '有' : '沒有');

async function main() {
  const env = process.env;
  console.log('── 設定（只顯示有沒有，不顯示內容）──');
  console.log(`ANTHROPIC_API_KEY：${yes(env.ANTHROPIC_API_KEY)}　ANTHROPIC_MODEL：${env.ANTHROPIC_MODEL?.trim() || '沒有（用預設）'}`);
  const aiExtras = env.FORCE_MOCK !== '1' && (env.SHIELDLAB_AI === '1' || (env.ANTHROPIC_API_KEY && env.SHIELDLAB_AI !== '0'));
  console.log(`AI 評量與草稿：${aiExtras ? '開' : '關'}　FORCE_MOCK：${env.FORCE_MOCK === '1' ? '開（會強制用規則）' : '關'}`);
  if (env.BEDROCK_MODEL_ID?.trim()) {
    console.log(`（舊接法）BEDROCK_MODEL_ID：${env.BEDROCK_MODEL_ID.trim()}　AWS_REGION：${env.AWS_REGION?.trim() || '沒有'}${env.ANTHROPIC_API_KEY ? '　← 有 API key 時不會使用' : ''}`);
    console.log(`BEDROCK_GENERATE_REPLY：${env.BEDROCK_GENERATE_REPLY === '1' ? '開（客戶台詞由模型生成）' : '關（客戶台詞是預寫的）'}`);
    console.log(`AWS 憑證：${yes(env.AWS_ACCESS_KEY_ID || env.AWS_PROFILE || env.AWS_SESSION_TOKEN || env.AWS_WEB_IDENTITY_TOKEN_FILE)}（只看環境變數；SSO 或其他來源要以實際呼叫為準）`);
  }

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shieldlab-live-'));
  process.env.SESSIONS_FILE = path.join(temp, 'check.json');
  const server = require('../server');
  let exit = 0;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (endpoint, payload) => {
      const t0 = performance.now();
      const res = await fetch(host + endpoint, payload === undefined ? undefined : {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(90_000),
      });
      return { status: res.status, ms: Math.round(performance.now() - t0), data: await res.json().catch(() => ({})) };
    };

    const before = (await call('/status')).data;
    console.log(`\n── 頁首目前顯示 ──\n${before.label}`);
    // 依案例挑兩個「一定有線索可回答」的問題，這樣客戶台詞階段才會真的被叫用
    const { getCase } = require('../lib/cases');
    const questions = [];
    for (const clue of getCase(CASE_ID).clues) {
      const q = ASK[clue.triggers.find((t) => ASK[t])];
      if (q && !questions.includes(q)) questions.push(q);
      if (questions.length === 2) break;
    }

    if (before.mode === 'llm') {
      console.log(`模式：Anthropic（${before.model}）`);
      const started = await call('/sessions', { caseId: CASE_ID, persona: 'calm' });
      if (!started.data.id) throw new Error(`無法建立演練（HTTP ${started.status}）`);
      console.log(`\n── 在案例 ${CASE_ID} 實際問兩輪 ──`);
      const problems = [];
      const tag = (e) => (e === 'llm' ? 'AI ✓' : e === 'mock-fallback' ? '規則／預寫（AI 失敗後的備援）' : e);
      for (const [i, q] of questions.entries()) {
        const ask = await call(`/sessions/${started.data.id}/ask`, { text: q });
        const turn = ask.data.session?.turns?.at(-1);
        console.log(`\n第 ${i + 1} 輪（${ask.ms} ms）櫃員：${q}`);
        if (!turn) { console.log(`  失敗：HTTP ${ask.status}，${ask.data.error || ''}`); problems.push(`第 ${i + 1} 輪沒有回應`); continue; }
        const st = turn.stages || {};
        console.log(`  客戶：${turn.reply}`);
        console.log(`  語意辨識：${tag(st.semantic?.engine)}${st.semantic?.error ? `　錯誤：${st.semantic.error}` : ''}`);
        console.log(`  客戶台詞：${tag(st.reply?.engine)}${st.reply?.error ? `　原因：${st.reply.error}` : ''}`);
        if (st.semantic?.engine !== 'llm') problems.push(`第 ${i + 1} 輪語意辨識沒走 AI（${st.semantic?.error || st.semantic?.engine}）`);
        if (st.reply?.engine !== 'llm') problems.push(`第 ${i + 1} 輪客戶台詞沒走 AI（${st.reply?.error || st.reply?.engine}）`);
      }
      console.log('\n── 結論 ──');
      if (!problems.length) console.log('兩輪的語意辨識與客戶台詞都由 AI 處理。');
      else {
        exit = 1;
        for (const p of problems) console.log(`・${p}`);
        console.log('InvalidApiKey＝金鑰錯誤；RateLimited＝額度或速率限制；TimeoutError＝連線逾時。請把上面整段輸出貼給我。');
      }
      return;
    }
    if (before.mode !== 'bedrock') {
      console.log('\n結論：目前沒有接通 AI，上台時會是規則模擬（頁首也會這樣標示）。');
      console.log('要接通 AI：在 .env 或終端機設定 ANTHROPIC_API_KEY，並且 FORCE_MOCK 不能開。');
      exit = 2;
      return;
    }
    console.log(`模式：Bedrock（${before.model}，${before.region}）；客戶台詞生成：${before.replyGeneration ? '開' : '關'}`);

    const started = await call('/sessions', { caseId: CASE_ID, persona: 'calm' });
    if (!started.data.id) throw new Error(`無法建立演練（HTTP ${started.status}）`);
    const id = started.data.id;

    console.log(`\n── 在案例 ${CASE_ID} 實際問兩輪 ──`);
    const problems = [];
    let replyTested = false;
    const label = (e, kind) => {
      if (kind === 'semantic') return e === 'bedrock' ? 'Bedrock ✓' : e === 'mock-fallback' ? '規則（Bedrock 失敗後的備援）' : e === 'mock' ? '規則' : e;
      return e === 'bedrock-llm' ? 'Bedrock 生成 ✓' : e === 'mock-fallback' ? '預寫台詞（生成失敗或被檢查擋下）' : e === 'scripted' ? '預寫台詞（這一輪沒有可揭露的事實，本來就不叫模型，不是錯誤）' : e;
    };
    for (const [i, q] of questions.entries()) {
      const ask = await call(`/sessions/${id}/ask`, { text: q });
      const turn = ask.data.session?.turns?.at(-1);
      const header = (await call('/status')).data;
      console.log(`\n第 ${i + 1} 輪（${ask.ms} ms）櫃員：${q}`);
      if (!turn) { console.log(`  失敗：HTTP ${ask.status}，${ask.data.error || ''}`); problems.push(`第 ${i + 1} 輪沒有回應`); continue; }
      const st = turn.stages || {};
      console.log(`  客戶：${turn.reply}`);
      console.log(`  語意辨識：${label(st.semantic?.engine, 'semantic')}${st.semantic?.error ? `　錯誤：${st.semantic.error}` : ''}`);
      console.log(`  客戶台詞：${label(st.reply?.engine, 'reply')}${st.reply?.error ? `　原因：${st.reply.error}` : ''}`);
      console.log(`  這一輪標示：${turn.engine}　模型呼叫次數：${turn.modelCalls ?? 0}`);
      console.log(`  頁首顯示：${header.label}`);
      const failedStages = [];
      if (st.semantic?.engine === 'mock-fallback') failedStages.push('classify');
      if (st.reply?.engine === 'mock-fallback' && !/簡體|長度|角色|尚未允許/.test(st.reply?.error || '')) failedStages.push('reply');
      const headerStages = (header.failedStages || []).map((x) => x.stage);
      const consistent = failedStages.every((s) => headerStages.includes(s)) && (failedStages.length > 0 ? header.degraded : true);
      console.log(`  頁首與實際一致：${consistent ? '是' : '否 ←'}`);
      if (!consistent) problems.push(`第 ${i + 1} 輪頁首狀態與實際不一致`);
      if (st.semantic?.engine !== 'bedrock') problems.push(`第 ${i + 1} 輪語意辨識沒走 Bedrock（${st.semantic?.error || st.semantic?.engine}）`);
      if (st.reply?.engine === 'bedrock-llm') replyTested = true;
      if (header.replyGeneration && st.reply?.engine === 'mock-fallback') { replyTested = true; problems.push(`第 ${i + 1} 輪客戶台詞生成失敗，改用預寫台詞（${st.reply?.error || '原因不明'}）`); }
    }

    console.log('\n── 結論 ──');
    if (!problems.length) {
      console.log('兩輪的語意辨識都走 Bedrock' + (before.replyGeneration ? (replyTested ? '，客戶台詞也由 Bedrock 生成' : '，但這兩輪都沒有可揭露的事實，客戶台詞階段沒被測到（請換 LIVE_CHECK_CASE 再跑一次）') : '，客戶台詞是預寫的（BEDROCK_GENERATE_REPLY 沒開）') + '，頁首與實際一致。');
      if (before.replyGeneration && !replyTested) exit = 3;
    } else {
      exit = 1;
      for (const p of problems) console.log(`・${p}`);
      const after = (await call('/status')).data;
      for (const f of after.failedStages || []) if (f.detail) console.log(`・${f.stageLabel}的實際回應：${f.detail}`);
      if ((after.failedStages || []).some((f) => /stopReason=(max_tokens|model_context_window_exceeded)/.test(f.detail || ''))) console.log('  → 模型把 token 用完還沒輸出文字：在 .env 加 BEDROCK_CLASSIFY_MAX_TOKENS=800 後重啟再跑；或改用 amazon.nova-lite-v1:0。');
      console.log('如果出現 EmptyResponseError：代表 Bedrock 回應裡沒有文字（常見原因：模型把 token 用在思考上、模型 ID 或區域不對、被內容過濾）。');
      console.log('請把上面整段輸出貼給我，我可以依出錯階段判斷。');
    }
  } finally {
    process.exitCode = exit;
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`檢查中斷：${error.name}：${error.message}`);
  process.exitCode = 1;
});
