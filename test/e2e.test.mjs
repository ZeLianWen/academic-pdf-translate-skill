/**
 * e2e 测试 — 生成 PDF → parse → 模拟翻译 → render, 全链路验证
 * 覆盖: 段落聚合 / 公式判定 / 表格识别 / 参考文献分段 / 图形区域检测 / 行内公式保护
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildTestPdf } from './fixtures/make-pdf.mjs';
import { parsePdfBuffer } from '../scripts/parse.js';
import { render } from '../scripts/render.js';

test('e2e: 生成 PDF → parse → 分类断言', async () => {
  const pdf = buildTestPdf();
  assert.ok(pdf.length > 500, 'PDF 应有实质内容');
  const doc = await parsePdfBuffer(pdf, { file: 'test.pdf' });

  assert.equal(doc.stats.pages, 1);
  const paras = doc.pages[0].paragraphs;
  // 标题 + 正文1 + 正文2 + 公式 + 表格 + 参考文献×2 + 图内文字 = 8 段
  assert.equal(paras.length, 8, '段落数: ' + JSON.stringify(paras.map(p => p.kind + ':' + p.original.slice(0, 20))));
  assert.equal(doc.stats.formula, 1);
  assert.equal(doc.stats.table, 1);
  assert.equal(doc.stats.graphic, 1);

  const byKind = k => paras.filter(p => p.kind === k);
  const texts = byKind('text');

  // 标题
  assert.equal(texts[0].original, 'Deep Learning for Natural Language Processing');
  // 正文段落一: 3 行聚合
  assert.ok(texts[1].original.includes('Neural networks have transformed'));
  assert.ok(texts[1].original.includes('recent advances in the area.'));
  // 正文段落二: 行内公式保护
  assert.ok(texts[2].maskItems && texts[2].maskItems.includes('x^2'), 'x^2 应被行内公式保护: ' + JSON.stringify(texts[2]));
  assert.ok(texts[2].masked.includes('[[0]]'));
  // 参考文献两条独立分段且 refEntry
  const refs = texts.filter(p => p.refEntry);
  assert.equal(refs.length, 2);
  assert.ok(refs[0].original.startsWith('[1]'));
  assert.ok(refs[1].original.startsWith('[2]'));

  // 公式段
  const formula = byKind('formula')[0];
  assert.equal(formula.original, 'F(x) = 3x^2 + 2x + 1');
  assert.equal(formula.translate, false);

  // 表格段: 单元格结构
  const table = byKind('table')[0];
  assert.equal(table.translate, true);
  assert.deepEqual(table.table.rows, [
    ['Model', 'Accuracy', 'Params'],
    ['BERT', '0.94', '110M'],
    ['GPT-2', '0.89', '117M']
  ]);

  // 图内文字
  const graphic = byKind('graphic')[0];
  assert.ok(graphic.original.includes('Figure 1'));
  assert.ok(graphic.original.includes('Accuracy curve'));
  assert.equal(graphic.translate, false);

  return doc;
});

test('e2e: parse → 模拟翻译 → render 全链路', async () => {
  const pdf = buildTestPdf();
  const doc = await parsePdfBuffer(pdf, { file: 'paper.pdf' });

  // 模拟宿主 Agent 的翻译输出 (translations.json 形态)
  const trParas = {};
  for (const page of doc.pages) {
    for (const p of page.paragraphs) {
      if (!p.translate) continue;
      if (p.kind === 'table') {
        // 表格: 译为同列数 markdown 表格
        const rows = p.table.rows;
        trParas[p.id] = '| 模型 | 准确率 | 参数量 |\n|---|---|---|\n' +
          rows.slice(1).map(r => '| ' + (r[0] === 'BERT' ? 'BERT' : r[0] === 'GPT-2' ? 'GPT-2' : r[0]) +
            ' | ' + r[1] + ' | ' + r[2] + ' |').join('\n');
      } else {
        // 正文: 基于 masked 文本翻译, 保留 [[n]] 占位符
        trParas[p.id] = '【译】' + (p.masked || p.original);
      }
    }
  }
  const translations = { targetLang: '中文', docName: 'paper', paragraphs: trParas };

  const r = render(doc, translations);
  assert.equal(r.translatedCount, Object.keys(trParas).length);

  // MD: 译文、表格 markdown、公式保留
  assert.ok(r.md.includes('【译】Deep Learning for Natural Language Processing'));
  assert.ok(r.md.includes('| 模型 | 准确率 | 参数量 |'));
  assert.ok(r.md.includes('F(x) = 3x^2 + 2x + 1'));
  assert.ok(r.md.includes('【译】[1] Vaswani et al.'));

  // HTML: 占位符还原为公式 (restoreInlineMath 保留两侧空格)、表格 HTML、公式 keep 块、图内文字原样
  assert.ok(/【译】We find that the\s+x\^2\s+term dominates/.test(r.html), '行内公式占位符应还原: ' + r.html.slice(r.html.indexOf('x^2') - 50, r.html.indexOf('x^2') + 20));
  assert.ok(!r.html.includes('[[0]]'));
  assert.ok(r.html.includes('<th style="text-align:left">模型</th>'));
  assert.ok(r.html.includes('公式 (原样保留)</span>'));
  assert.ok(r.html.includes('图内文字 (原样保留)</span>'));
  assert.ok(r.html.includes('Accuracy curve'));

  // CLI 输出文件落盘验证 (与 SKILL.md 工作流一致)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaot-skill-'));
  fs.writeFileSync(path.join(dir, 'paper.parse.json'), JSON.stringify(doc), 'utf8');
  fs.writeFileSync(path.join(dir, 'translations.json'), JSON.stringify(translations), 'utf8');
  const mdPath = path.join(dir, 'paper-译文.md');
  const htmlPath = path.join(dir, 'paper-双语对照.html');
  fs.writeFileSync(mdPath, r.md, 'utf8');
  fs.writeFileSync(htmlPath, r.html, 'utf8');
  assert.ok(fs.statSync(mdPath).size > 500);
  assert.ok(fs.statSync(htmlPath).size > 2000);
});

test('e2e: --no-graphics 模式下图内文字按正文翻译', async () => {
  const pdf = buildTestPdf();
  const doc = await parsePdfBuffer(pdf, { graphics: false, file: 'test.pdf' });
  assert.equal(doc.stats.graphic, 0);
  const g = doc.pages[0].paragraphs.find(p => p.original.includes('Figure 1'));
  assert.ok(g);
  assert.equal(g.kind, 'text');
  assert.equal(g.translate, true);
});
