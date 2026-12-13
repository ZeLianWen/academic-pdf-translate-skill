#!/usr/bin/env node
/**
 * render.js — parse.json + translations.json → 双语输出（技能三步工作流第三步）
 *
 * 用法:
 *   node scripts/render.js parse.json translations.json [-o outdir] [--name 文档名]
 *
 * 输出:
 *   {name}-译文.md       译文连续流 (未翻译段落回退原文; 公式段原样保留)
 *   {name}-双语对照.html  自包含 HTML, 段内左右分栏 (原文灰小字 | 译文正文),
 *                        表格译文 (markdown 表格) 渲染为 HTML 表格, 公式等宽展示
 *
 * 行内公式还原: 翻译时若使用了 parse.json 的 masked 文本, 译文中的 [[n]] 占位符
 * 在渲染时经 restoreInlineMath 原位还原为原公式; 丢失的占位符追加段末, 公式不丢。
 */
import fs from 'node:fs';
import path from 'node:path';
import { restoreInlineMath } from '../lib/text-utils.js';

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// markdown 表格 → { header: [], aligns: [], rows: [[]] } | null
export function parseMarkdownTable(text) {
  const lines = String(text).trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const tableLines = lines.filter(l => /^\|.*\|?$/.test(l) || /^\|/.test(l));
  if (tableLines.length < 2) return null;
  const splitRow = l => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const rows = tableLines.map(splitRow);
  // 分隔行 (|---|:---:|) 提取对齐
  let aligns = null;
  const body = [];
  for (const r of rows) {
    if (r.length && r.every(c => /^:?-{2,}:?$/.test(c))) {
      aligns = r.map(c => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left');
    } else {
      body.push(r);
    }
  }
  if (body.length < 1) return null;
  const cols = Math.max(...body.map(r => r.length));
  for (const r of body) while (r.length < cols) r.push('');
  return { header: body[0], rows: body.slice(1), aligns: aligns || body[0].map(() => 'left') };
}

function tableToHtml(t) {
  let html = '<table class="tbl"><thead><tr>';
  t.header.forEach((h, i) => {
    html += '<th style="text-align:' + t.aligns[i] + '">' + escapeHtml(h) + '</th>';
  });
  html += '</tr></thead><tbody>';
  for (const r of t.rows) {
    html += '<tr>';
    r.forEach((c, i) => {
      html += '<td style="text-align:' + (t.aligns[i] || 'left') + '">' + escapeHtml(c) + '</td>';
    });
    html += '</tr>';
  }
  html += '</tbody></table>';
  return html;
}

/**
 * 渲染双语输出。
 * @param {object} parseDoc parse.json 内容
 * @param {object} translations translations.json 内容: { targetLang, paragraphs: {id: 译文} }
 */
export function render(parseDoc, translations) {
  const trMap = (translations && translations.paragraphs) || {};
  const targetLang = (translations && translations.targetLang) || '译文';
  const docName = (translations && translations.docName) || parseDoc.file || 'document';

  const mdParts = [];
  const htmlParas = [];
  let translatedCount = 0;

  mdParts.push('# ' + docName + ' ' + targetLang + '\n');

  for (const page of parseDoc.pages || []) {
    mdParts.push('\n<!-- 第 ' + page.pageNumber + ' 页 -->\n');
    htmlParas.push('<section class="page"><div class="page-label">第 ' + page.pageNumber + ' 页</div>');

    for (const para of page.paragraphs || []) {
      const raw = trMap[para.id];
      let translated = typeof raw === 'string' ? raw.trim() : '';

      if (translated) {
        translatedCount++;
        // 行内公式占位符还原 (仅正文段落有 maskItems)
        if (para.maskItems && para.maskItems.length) {
          translated = restoreInlineMath(translated, para.maskItems);
        }
      } else {
        translated = para.original; // 未翻译 → 回退原文
      }
      const isFallback = !raw || !String(raw).trim();

      // 公式/图内文字段落: 原样保留, 不做分栏
      if (para.kind === 'formula' || para.kind === 'graphic') {
        mdParts.push('```\n' + para.original + '\n```\n');
        htmlParas.push(
          '<div class="keep-block"><span class="keep-tag">' +
          (para.kind === 'formula' ? '公式' : '图内文字') + ' (原样保留)</span>' +
          '<pre>' + escapeHtml(para.original) + '</pre></div>'
        );
        continue;
      }

      // 表格段落: 译文应为 markdown 表格 → HTML 表格
      if (para.kind === 'table') {
        const tbl = parseMarkdownTable(translated);
        if (tbl) {
          mdParts.push(translated + '\n');
          htmlParas.push('<div class="para table-para">' + tableToHtml(tbl) + '</div>');
        } else {
          // 译文不是 markdown 表格 (异常兜底): 原文表格 + 译文并排
          const origTbl = para.table && para.table.rows && para.table.rows.length
            ? tableToHtml({ header: para.table.rows[0], rows: para.table.rows.slice(1), aligns: para.table.rows[0].map(() => 'left') })
            : '<pre>' + escapeHtml(para.original) + '</pre>';
          mdParts.push('> 原表格:\n> ' + para.original.replace(/\n/g, '\n> ') + '\n>\n> 译文: ' + translated + '\n');
          htmlParas.push('<div class="para"><div class="col orig">' + origTbl + '</div><div class="col trans">' + escapeHtml(translated).replace(/\n/g, '<br>') + '</div></div>');
        }
        continue;
      }

      // 正文: 段内左右分栏
      mdParts.push(translated + '\n');
      const origHtml = escapeHtml(para.original).replace(/\n/g, '<br>');
      const transHtml = escapeHtml(translated).replace(/\n/g, '<br>');
      const centered = para.centered ? ' centered' : '';
      const fallbackCls = isFallback ? ' fallback' : '';
      const refCls = para.refEntry ? ' ref-entry' : '';
      htmlParas.push(
        '<div class="para' + centered + fallbackCls + refCls + '">' +
        '<div class="col orig">' + origHtml + '</div>' +
        '<div class="col trans">' + transHtml + '</div>' +
        '</div>'
      );
    }
    htmlParas.push('</section>');
  }

  const s = parseDoc.stats || {};
  const summary = '共 ' + (s.pages || 0) + ' 页 / ' + (s.paragraphs || 0) + ' 段，已译 ' +
    translatedCount + ' 段（公式 ' + (s.formula || 0) + ' 段、图内文字 ' + (s.graphic || 0) +
    ' 段原样保留）';

  const md = mdParts.join('\n').replace(/\n{3,}/g, '\n\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(docName)} · 双语对照</title>
<meta name="robots" content="noindex">
<style>
  :root { --bd: #e5e7eb; --sub: #6b7280; --tx: #111827; }
  * { box-sizing: border-box; }
  body { font: 15px/1.85 system-ui, "Microsoft YaHei", "PingFang SC", sans-serif;
         color: var(--tx); background: #f6f7f9; margin: 0; padding: 24px 16px; }
  main { max-width: 1080px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .summary { color: var(--sub); font-size: 13px; margin-bottom: 20px; }
  .page { background: #fff; border: 1px solid var(--bd); border-radius: 10px;
          padding: 28px 32px; margin-bottom: 20px; }
  .page-label { color: var(--sub); font-size: 12px; margin-bottom: 16px;
                border-bottom: 1px solid var(--bd); padding-bottom: 8px; }
  .para { display: flex; gap: 20px; margin-bottom: 14px; align-items: flex-start; }
  .para .col { flex: 1; min-width: 0; }
  .para .orig { flex: 0.8; color: var(--sub); font-size: 12.5px; line-height: 1.6;
                border-right: 1px dashed var(--bd); padding-right: 16px; }
  .para .trans { font-size: 15.5px; }
  .para.centered .col { text-align: center; }
  .para.fallback .trans { color: var(--sub); }
  .para.ref-entry { font-size: 13.5px; margin-bottom: 6px; }
  .keep-block { margin: 12px 0; }
  .keep-tag { display: inline-block; font-size: 11px; color: #854d0e; background: #fef9c3;
              border-radius: 4px; padding: 0 6px; margin-bottom: 4px; }
  .keep-block pre { font: 13px/1.6 ui-monospace, Consolas, monospace; background: #f3f4f6;
                    border: 1px solid var(--bd); border-radius: 6px; padding: 10px 14px;
                    margin: 0; white-space: pre-wrap; word-break: break-all; overflow-x: auto; }
  table.tbl { border-collapse: collapse; font-size: 13.5px; margin: 6px 0; }
  table.tbl th, table.tbl td { border: 1px solid var(--bd); padding: 5px 12px; }
  table.tbl th { background: #f3f4f6; }
  @media (max-width: 640px) {
    .para { flex-direction: column; gap: 4px; }
    .para .orig { border-right: none; border-bottom: 1px dashed var(--bd);
                  padding-right: 0; padding-bottom: 6px; }
  }
  @media print { body { background: #fff; padding: 0; } .page { border: none; } }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(docName)} · 双语对照</h1>
<div class="summary">${escapeHtml(summary)} · 目标语言：${escapeHtml(targetLang)}</div>
${htmlParas.join('\n')}
</main>
</body>
</html>`;

  return { md, html, summary, translatedCount };
}

// ===== CLI =====
function isMain() {
  const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return argv1 === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
}

if (isMain()) {
  const args = process.argv.slice(2);
  const positional = args.filter(a => !a.startsWith('-'));
  const oIdx = args.indexOf('-o');
  const outDir = oIdx >= 0 ? args[oIdx + 1] : '.';
  const nIdx = args.indexOf('--name');
  const nameArg = nIdx >= 0 ? args[nIdx + 1] : null;
  if (positional.length < 2) {
    console.log('用法: node scripts/render.js parse.json translations.json [-o outdir] [--name 文档名]');
    process.exit(1);
  }
  const parseDoc = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
  const translations = JSON.parse(fs.readFileSync(positional[1], 'utf8'));
  if (nameArg && !translations.docName) translations.docName = nameArg;
  const result = render(parseDoc, translations);

  fs.mkdirSync(outDir, { recursive: true });
  const base = (translations.docName || parseDoc.file || 'document').replace(/\.pdf$/i, '');
  const mdPath = path.join(outDir, base + '-译文.md');
  const htmlPath = path.join(outDir, base + '-双语对照.html');
  fs.writeFileSync(mdPath, result.md, 'utf8');
  fs.writeFileSync(htmlPath, result.html, 'utf8');
  console.log(result.summary);
  console.log('输出:\n  ' + mdPath + '\n  ' + htmlPath);
}
