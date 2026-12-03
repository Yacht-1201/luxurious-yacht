'use strict';
// 現場檢查腳本（npm run check:live）：用假的 AWS SDK 驗證它能分辨「語意辨識／客戶台詞」各自的狀況，
// 並且在兩種階段回空時指出正確的階段、頁首與實際一致、結束碼正確。注意：不是對真實 AWS 的測試。
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
function test(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed.push(name); console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`); } }

function run(control, extraEnv = {}, fake = true) {
  const ctl = path.join(os.tmpdir(), `lc-ctl-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(ctl, JSON.stringify(control));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME || os.homedir() };
  if (fake) Object.assign(env, { NODE_PATH: path.join(__dirname, 'fake-aws', 'node_modules'), SHIELDLAB_AI: '1', BEDROCK_MODEL_ID: 'amazon.nova-lite-v1:0', AWS_REGION: 'us-west-2', BEDROCK_GENERATE_REPLY: '1', AWS_ACCESS_KEY_ID: 'x', FAKE_BEDROCK_CONTROL: ctl });
  Object.assign(env, extraEnv);
  const r = spawnSync('node', fake ? ['--require', './test/fake-aws/register.cjs', 'scripts/live-check.js'] : ['scripts/live-check.js'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  fs.rmSync(ctl, { force: true });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('沒設定 Bedrock：說明目前是規則模擬，結束碼 2', () => {
  const r = run({}, {}, false);
  assert.equal(r.code, 2); assert.match(r.out, /不是 Bedrock 模式/); assert.doesNotMatch(r.out, /AKIA|secret/i);
});
test('一切正常：兩輪語意辨識與客戶台詞都走 Bedrock，頁首一致，結束碼 0', () => {
  const r = run({});
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /語意辨識：Bedrock ✓/); assert.match(r.out, /客戶台詞：Bedrock 生成 ✓/); assert.match(r.out, /頁首與實際一致：是/);
  assert.doesNotMatch(r.out, /否 ←/);
});
test('語意辨識階段回空：指出是語意辨識、頁首與實際一致，結束碼 1', () => {
  const r = run({ emptyNext: 8, emptyStage: 'classify' });
  assert.equal(r.code, 1);
  assert.match(r.out, /語意辨識：規則.*EmptyResponseError/); assert.match(r.out, /頁首顯示：Bedrock 呼叫失敗（語意辨識：EmptyResponseError）/);
  assert.match(r.out, /頁首與實際一致：是/); assert.doesNotMatch(r.out, /否 ←/);
  assert.match(r.out, /stopReason=max_tokens，回應區塊=reasoningContent，maxTokens=150/); assert.match(r.out, /BEDROCK_CLASSIFY_MAX_TOKENS=800/);
});
test('BEDROCK_CLASSIFY_MAX_TOKENS 會實際送進請求', () => {
  const r = run({ emptyNext: 8 }, { BEDROCK_CLASSIFY_MAX_TOKENS: '800' });
  assert.match(r.out, /maxTokens=800/);
});
test('模型是 gpt-oss（推理模型）：語意辨識輸出上限預設 1000，不是 150', () => {
  const r = run({ emptyNext: 8 }, { BEDROCK_MODEL_ID: 'openai.gpt-oss-120b-1:0' });
  assert.match(r.out, /maxTokens=1000/);
});
test('客戶台詞階段回空：語意辨識仍是 Bedrock、指出是客戶台詞，結束碼 1', () => {
  const r = run({ emptyNext: 8, emptyStage: 'reply' });
  assert.equal(r.code, 1);
  assert.match(r.out, /語意辨識：Bedrock ✓/); assert.match(r.out, /客戶台詞：預寫台詞（生成失敗.*EmptyResponseError/);
  assert.match(r.out, /頁首顯示：Bedrock 呼叫失敗（客戶台詞：EmptyResponseError）/); assert.doesNotMatch(r.out, /否 ←/);
});
test('輸出不含憑證內容（只顯示有沒有設定）', () => {
  const r = run({}, { AWS_SECRET_ACCESS_KEY: 'SUPERSECRETVALUE123', AWS_SESSION_TOKEN: 'TOKENVALUE456' });
  assert.ok(!r.out.includes('SUPERSECRETVALUE123') && !r.out.includes('TOKENVALUE456'));
});

console.log(failed.length ? `\n失敗 ${failed.length} 項：\n- ${failed.join('\n- ')}` : `\n全部通過：${passed} 項通過`);
process.exit(failed.length ? 1 : 0);
