'use strict';
// 語意辨識用的提示詞與解析。只含「意圖定義」與最近對話，不含任何未揭露的案情。

function historyText(turns, n = 4) {
  if (!turns.length) return '（尚無對話）';
  return turns.slice(-n).map((t) => `櫃員：${t.teller}\n客戶：${t.reply}`).join('\n');
}

function buildClassifyPrompt({ text, turns, intentLibrary }) {
  const list = intentLibrary
    .map((i) => `- ${i.id}：${i.description}（例：${(i.examples || []).join('／')}）`)
    .join('\n');
  const system = [
    '你是「銀行臨櫃防詐演練」的語意分類器。輸入是櫃員對客戶說的一句話。',
    '請判斷這句話在問哪些意圖，只能從下列意圖 id 挑選，可複選。語意相同的不同說法視為同一意圖，不要因為用字不同而漏掉；',
    '但也不要把沒問到的事硬套進去（例如只問收款人是誰，就不要選 ask_initiator）。',
    '若句子太模糊、看不出在問什麼（例如「怎麼了」「可以說明一下嗎」「然後呢」），vague 設為 true，intents 為空陣列。',
    '若句子清楚但不屬於任何意圖，intents 為空陣列，vague 為 false。',
    '只輸出一個 JSON 物件，格式：{"intents":["..."],"vague":false}。不要輸出其他文字、不要加說明、不要用程式碼區塊。',
    '',
    '範例：',
    '櫃員：「誰提出這筆匯款？」→ {"intents":["ask_initiator"],"vague":false}',
    '櫃員：「收款人是誰？有什麼資料可以核對？」→ {"intents":["ask_payee","ask_docs"],"vague":false}',
    '櫃員：「怎麼了」→ {"intents":[],"vague":true}',
    '櫃員：「請稍等，我幫你處理」→ {"intents":[],"vague":false}',
    '',
    '意圖清單：',
    list,
  ].join('\n');
  const user = `最近對話：\n${historyText(turns)}\n\n櫃員這一句：「${text}」`;
  return { system, user };
}

class ClassificationParseError extends Error {
  constructor(message) { super(message); this.name = 'ClassificationParseError'; }
}

// 解析模型輸出；意圖 id 一律以案例的意圖清單過濾，模型編出來的 id 會被丟掉。
function parseClassification(out, intentLibrary) {
  const m = String(out).match(/\{[\s\S]*\}/);
  if (!m) throw new ClassificationParseError('分類結果不是 JSON');
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { throw new ClassificationParseError('分類結果 JSON 無法解析'); }
  if (!parsed || !Array.isArray(parsed.intents) || !parsed.intents.every((id) => typeof id === 'string') || typeof parsed.vague !== 'boolean') {
    throw new ClassificationParseError('分類結果欄位無效');
  }
  const valid = new Set(intentLibrary.map((i) => i.id));
  const intents = [...new Set((Array.isArray(parsed.intents) ? parsed.intents : []).filter((i) => valid.has(i)))];
  return { intents, vague: !intents.length && parsed.vague === true };
}

module.exports = { historyText, buildClassifyPrompt, parseClassification, ClassificationParseError };
