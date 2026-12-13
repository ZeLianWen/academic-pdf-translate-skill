/**
 * render 单元测试 — 双语渲染 / markdown 表格解析 / 行内公式还原
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, parseMarkdownTable, escapeHtml } from '../scripts/render.js';
import { restoreInlineMath } from '../lib/text-utils.js';

test('escapeHtml: 转义 < > & "', () => {
  assert.equal(escapeHtml('<b>&"x"'), '&lt;b&gt;&amp;&quot;x&quot;');
});

test('parseMarkdownTable: 标准 markdown 表格', () => {
  const md = '| 列1 | 列2 | 列3 |\n|---|:---:|---:|\n| a | b | c |\n| d | e | f |';
  const t = parseMarkdownTable(md);
  assert.deepEqual(t.header, ['列1', '列2', '列3']);
  assert.equal(t.rows.length, 2);
  assert.deepEqual(t.aligns, ['left', 'center', 'right']);
});

test('parseMarkdownTable: 非表格文本返回 null', () => {
  assert.equal(parseMarkdownTable('这是普通正文。'), null);
  assert.equal(parseMarkdownTable('只有一行 | 竖线'), null);
});

test('parseMarkdownTable: 不等列宽自动补齐', () => {
  const t = parseMarkdownTable('| a | b | c |\n|---|---|---|\n| x | y |');
  assert.deepEqual(t.rows[0], ['x', 'y', '']);
});

function miniParseDoc() {
  return {
    file: 'test.pdf',
    stats: { pages: 1, paragraphs: 4, toTranslate: 2, formula: 1, table: 1, graphic: 0, charsToTranslate: 100 },
    pages: [{
      pageNumber: 1,
      width: 612, height: 792,
      paragraphs: [
        { id: 'p1-0', kind: 'text', original: 'Hello world.', translate: true, centered: false, refEntry: false },
        { id: 'p1-1', kind: 'formula', original: 'F(x) = 3x^2 + 2x + 1', translate: false, centered: false, refEntry: false },
        { id: 'p1-2', kind: 'table', original: 'A B', translate: true, centered: false, refEntry: false,
          table: { rows: [['A', 'B'], ['1', '2']] } },
        { id: 'p1-3', kind: 'text', original: 'No translation provided.', translate: true, centered: false, refEntry: false }
      ]
    }]
  };
}

test('render: 译文入档, 未翻译段回退原文, 公式原样保留', () => {
  const doc = miniParseDoc();
  const tr = {
    targetLang: '中文',
    paragraphs: {
      'p1-0': '你好，世界。',
      'p1-2': '| 甲 | 乙 |\n|---|---|\n| 一 | 二 |'
    }
  };
  const r = render(doc, tr);
  assert.ok(r.md.includes('你好，世界。'));
  assert.ok(r.md.includes('F(x) = 3x^2 + 2x + 1'));           // 公式保留
  assert.ok(r.md.includes('No translation provided.'));       // 未翻译回退
  assert.equal(r.translatedCount, 2);
  // HTML: 表格渲染为 <table>, 分栏结构存在
  assert.ok(r.html.includes('<table class="tbl">'));
  assert.ok(r.html.includes('<th'));
  assert.ok(r.html.includes('class="col orig"'));
  assert.ok(r.html.includes('keep-block'));                    // 公式 keep 块
  assert.ok(r.html.includes('你好，世界。'));
  assert.ok(r.html.includes('fallback'));                      // 回退段落标记
});

test('render: 行内公式占位符还原 (restoreInlineMath 集成)', () => {
  const doc = miniParseDoc();
  doc.pages[0].paragraphs[0].masked = '我们发现 [[0]] 项主导了损失。';
  doc.pages[0].paragraphs[0].maskItems = ['x^2'];
  const tr = { targetLang: '中文', paragraphs: { 'p1-0': '我们发现 [[0]] 项主导了损失。' } };
  const r = render(doc, tr);
  assert.ok(r.html.includes('x^2'), '译文中的占位符应还原为原公式');
  assert.ok(!r.html.includes('[[0]]'), '渲染结果不应残留占位符');
});

test('render: 占位符被翻译引擎丢失时公式追加段末 (不丢公式)', () => {
  const out = restoreInlineMath('我们发现平方项主导了损失。', ['x^2']);
  assert.ok(out.includes('x^2'));
});
