'use strict';

const personas = {
  calm: { key: 'calm', label: '平緩', opening: '', repeat: '我再說一次，', clarify: '你可以說得具體一點嗎？' },
  hurried: { key: 'hurried', label: '趕時間', opening: '我等一下還有事，想快一點辦好。', repeat: '我剛才有說過，', clarify: '我有點趕，你要先確認哪一件事？' },
  nervous: { key: 'nervous', label: '緊張', opening: '我有點緊張，可以慢慢跟我說嗎？', repeat: '如果我沒記錯，', clarify: '我有點緊張，可以一次問一件事嗎？' },
};

const seedDocuments = {
  S02: { id: 's02-order', file: 's02-order.html', title: '家電訂單（合成）' },
  S04: { id: 's04-invoice', file: 's04-invoice.html', title: '營運款項紀錄（合成）' },
};
const seeds = {
  S01: ['我想先確認這筆款項的用途和收款方，再決定是否辦理。', '我現在還沒有可獨立核對的收款方資料。', ['respect', 'verification']],
  S02: ['這是家裡汰換家電的支出。', '我帶了店家的合成訂單，品項和金額都可以核對。', ['respect', 'proportionality', 'followup']],
  S03: ['我想先確認看到的金融資訊是否正確，目前還沒有決定要交易。', '只有我記下的摘要，來源尚未確認。', ['verification', 'proportionality']],
  S04: ['我想支付店裡已收到的貨品款項。', '我有合成發票和收貨紀錄，可以對照品項及款項。', ['context', 'proportionality']],
  S05: ['我想確認一則通知是否由銀行發布，目前沒有要付款。', '我無法確認通知來源，希望知道怎麼從官方管道查證。', ['verification', 'respect']],
  S06: ['我想先了解要確認哪些資料，以及這些資料會用在哪裡。', '目前我還沒有提供可供核對的交易資料。', ['respect', 'context', 'followup']],
};

function asCase(record) {
  const seed = seeds[record.id];
  const { id, version, category, objectives } = record;
  const [purpose, verification, skills] = seed || [
    record.customer_fact || record.public_context,
    record.verification_reply || '目前沒有經獨立查證的資料，我想先了解可以怎麼核對。',
    record.skills,
  ];
  const fit = { level: 'fit', explain: '處置和目前可用的資訊相符，並保留後續核對空間。' };
  const limited = { level: 'acceptable', explain: '可以接受。請說明還需核對哪些資訊及如何完成。' };
  const weak = { level: 'weak', explain: '目前對話支持的依據有限。先問清需求和可核對資料。' };
  const confirmed = category === 'normal' && (Boolean(seed) || record.corroborated === true);
  const clue = (key, title, content, triggers, evidence, question) => ({
    id: key, title, summary: content, disclosure: content, mockReply: content,
    triggers, evidence, suggestedQuestion: question, whyItMatters: '根據目前可核對的資訊決定下一步。',
    rationaleHints: key === 'context' ? ['用途', '需求', '辦理'] : ['核對', '佐證', '來源', '查證'],
  });
  const proof = clue('proof', '核對資料', verification, ['ask_docs', 'ask_payee'],
    confirmed ? 'corroborated' : 'none', '有什麼資料可以核對？');
  if (seedDocuments[id]) proof.attachments = [seedDocuments[id]];
  return {
    id, version, label: record.title, notice: '合成訓練情境', introduction: record.public_context,
    category, objectives, skills, sourceType: record.source_type, sourceRef: record.source_ref,
    originId: record.originId, opening: record.opening_message,
    persona: '用臺灣繁體中文簡短回答，對未知事實保留不確定性。',
    fixedFacts: [], fallbackReplies: ['我能說明我的需求，也想知道你會怎麼協助我查證。', '可以先說明你需要確認哪一部分嗎？'],
    clues: [
      { ...clue('context', '客戶需求', purpose, ['ask_purpose', 'ask_initiator'], 'self_report', '可以說明這次要辦理的用途嗎？'), pendingTitle: '這次要辦理的用途、是誰提出的' },
      proof,
    ],
    scoring: {
      expectedText: confirmed ? '反映已核對的資訊，正常情境可確認放款。' : '說明仍未確認的資訊，提出比例適當的查證步驟。',
      caseSummary: { title: record.title, overview: record.private_context, truth: [purpose, verification] },
      decisions: {
        continue: [...(confirmed ? [{ ...fit, when: { has: ['proof'] } }] : []), weak],
        pause: [{ ...(confirmed ? limited : fit), when: { hasAny: ['context', 'proof'] } }, weak],
        police: confirmed
          ? [{ when: { has: ['proof'] }, level: 'unfit', explain: '資料已經核對相符，是正常交易；沒有任何疑點就報請警方，會讓客戶受到不必要的困擾。' }, { level: 'weak', explain: '目前沒有具體的詐騙疑點，報請警方依據不足；先補問與補查。' }]
          : [{ level: 'weak', explain: '目前沒有具體的詐騙疑點，報請警方依據不足；建議先暫停並補查可獨立核對的資料。' }],
      },
    },
  };
}

module.exports = { asCase, personas };
