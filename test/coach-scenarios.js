'use strict';

const verified = '目前資料與訂單相符，接下來會記錄核對結果。';
module.exports = [
  {
    id: 'verification-a',
    questions: ['為了保障您的權益，方便說明這筆款項的用途嗎？', '有什麼資料可以核對？'],
    rationale: verified,
  },
  {
    id: 'verification-b',
    questions: ['為了保護您的權益，可以說明這筆款項是做什麼用的嗎？', '請問有沒有單據可以讓我核對？'],
    rationale: verified,
  },
  {
    id: 'courtesy-only',
    questions: ['您好，謝謝您抽空過來。', '麻煩您了，辛苦了。'],
    rationale: '謝謝您的耐心，我會為您服務。',
  },
];
