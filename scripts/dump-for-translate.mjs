#!/usr/bin/env node
/**
 * dump-for-translate.mjs — 把 parse.json 转成可读的翻译工作底稿
 * 输出: 每段 id / kind / 是否需译 / 居中 / maskItems(行内公式占位符) / 原文全文 / 表格行
 * 用法: node scripts/dump-for-translate.mjs parse.json [-o out.txt] [-w 宽度]
 *   -w  把原文按指定宽度折行（默认不折行；长段落单行会超出阅读器 2000 字符限制）
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const files = args.filter(a => !a.startsWith('-'));
const outIdx = args.indexOf('-o');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const wIdx = args.indexOf('-w');
const wrapWidth = wIdx >= 0 ? parseInt(args[wIdx + 1], 10) || 110 : 0;

/** 按单词边界折行（中文按字符回退），返回行数组 */
function wrapText(text, width) {
  const lines = [];
  let rest = text;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width);
    if (cut <= 0) cut = width; // 无空格（如中文）时硬切
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) lines.push(rest);
  return lines;
}
const doc = JSON.parse(fs.readFileSync(files[0], 'utf8'));

const out = [];
out.push(`# ${doc.file} — 翻译底稿`);
out.push(`stats: ${JSON.stringify(doc.stats)}`);
for (const pg of doc.pages) {
  out.push('');
  out.push(`===== 第 ${pg.pageNumber} 页 =====`);
  for (const p of pg.paragraphs) {
    out.push('');
    out.push(`--- ${p.id} [${p.kind}]${p.translate ? '' : ' 不译'}${p.centered ? ' [居中]' : ''}${p.refEntry ? ' [参考文献条目]' : ''}`);
    if (p.maskItems && p.maskItems.length) {
      p.maskItems.forEach((m, i) => out.push(`  [[${i}]] = ${JSON.stringify(m.text !== undefined ? m.text : m)}`));
    }
    if (p.table && p.table.rows) {
      out.push('  [表格 rows]:');
      p.table.rows.forEach(r => {
        const row = '| ' + r.join(' | ');
        if (wrapWidth && row.length > wrapWidth + 4) {
          out.push('    | ' + r.join(' | ')); // 超宽行不折，表格保持单行
        } else {
          out.push('    ' + row);
        }
      });
    }
    if (wrapWidth && p.original.length > wrapWidth) {
      wrapText(p.original, wrapWidth).forEach(l => out.push('  ' + l));
    } else {
      out.push(p.original);
    }
  }
}
const text = out.join('\n');
if (outFile) { fs.writeFileSync(outFile, text); console.log(`已输出: ${outFile} (${text.length} 字符)`); }
else console.log(text);
