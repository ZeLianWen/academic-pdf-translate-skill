#!/usr/bin/env node
/**
 * dump-comparison.mjs — 原文/译文逐段对照文档 (Markdown)
 * 用法: node scripts/dump-comparison.mjs parse.json translations.json [-o out.md] [--limit N]
 * 未翻译段标注 [未翻译]，公式/表格/图内文字等保留段标注 kind。
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const files = args.filter(a => !a.startsWith('-'));
const outIdx = args.indexOf('-o');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? parseInt(args[limitIdx + 1], 10) : 0;

const [parsePath, trPath] = files;
if (!parsePath || !trPath) {
  console.log('用法: node scripts/dump-comparison.mjs parse.json translations.json [-o out.md] [--limit N]');
  process.exit(1);
}
const doc = JSON.parse(fs.readFileSync(parsePath, 'utf8'));
const tr = JSON.parse(fs.readFileSync(trPath, 'utf8'));

const KIND_LABEL = { text: '正文', formula: '公式 (原样保留)', table: '表格', graphic: '图内文字 (原样保留)' };
const lines = [];
lines.push(`# 原文 / 译文对照`);
lines.push('');
lines.push(`- 来源: \`${path.basename(parsePath).replace('.parse.json', '')}\``);
lines.push(`- 目标语言: ${tr.targetLang || 'zh'}`);
let total = 0, translated = 0;
for (const pg of doc.pages) {
  lines.push('');
  lines.push(`## 第 ${pg.pageNumber} 页`);
  for (const p of pg.paragraphs) {
    total++;
    const t = tr.paragraphs[p.id];
    if (t) translated++;
    lines.push('');
    lines.push(`### ${p.id}　[${KIND_LABEL[p.kind] || p.kind}${t ? '' : ' · 未翻译'}]`);
    lines.push('');
    lines.push(`**原文:**`);
    lines.push('');
    lines.push('```text');
    lines.push(p.original);
    lines.push('```');
    lines.push('');
    lines.push(`**译文:**`);
    lines.push('');
    if (t) { lines.push(t); } else { lines.push(`_(未翻译，渲染时回退原文)_`); }
  }
}
lines.push('');
lines.push(`---`);
lines.push(`共 ${total} 段，已翻译 ${translated} 段。`);
const md = lines.join('\n');
if (outFile) {
  fs.writeFileSync(outFile, md);
  console.log(`已输出: ${outFile} (${total} 段, 已译 ${translated})`);
} else {
  console.log(md);
}
