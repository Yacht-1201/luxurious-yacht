'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RECORDS = path.join(ROOT, 'docs', 'reviews');
const SECTIONS = [
  '開發階段與整體進度',
  '已完成與尚未完成',
  '與原始 PRD 的差異',
  '重要技術與產品決策',
  '實際測試結果',
  '已知問題與風險',
  '介面截圖與操作成果',
  '需要獨立審查的問題',
  '下一階段計畫',
];

function generate(stage) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stage || '')) {
    throw new Error('指定階段代號，例如 2026-12-02-competition-rc。');
  }
  const source = path.join(RECORDS, `${stage}.md`);
  const briefing = fs.readFileSync(source, 'utf8').trim();
  const sections = briefing.split(/^## /m).slice(1).map((section) => {
    const [heading, ...lines] = section.split(/\r?\n/);
    return { heading: heading.trim(), body: lines.join('\n').trim() };
  });
  for (const required of SECTIONS) {
    const matches = sections.filter(({ heading }) => heading === required);
    if (matches.length !== 1 || !matches[0].body) {
      throw new Error(`缺少內容或有重複標題：${required}`);
    }
  }

  for (const [, file] of briefing.matchAll(/!\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
    if (!file.startsWith(`docs/reviews/evidence/${stage}/`) || file.split('/').includes('..') ||
        !fs.existsSync(path.join(ROOT, file))) {
      throw new Error(`找不到此階段的截圖：${file}`);
    }
  }

  const target = path.join(ROOT, 'REVIEW_HANDOFF.md');
  const contents = `<!-- 由 npm run review:handoff -- ${stage} 產生。階段記錄位於 docs/reviews。 -->\n\n${briefing}\n`;
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  console.log(`已產出 REVIEW_HANDOFF.md（${stage}）`);
}

try {
  if (process.argv.length !== 3) throw new Error('用法：npm run review:handoff -- YYYY-MM-DD-stage-name');
  generate(process.argv[2]);
} catch (error) {
  console.error(error.code === 'ENOENT' ? '找不到此階段的審查記錄。' : error.message);
  process.exitCode = 1;
}
