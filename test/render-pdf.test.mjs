// render-pdf.mjs (矢量版) + render-pdf-raster.mjs (位图版) 测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import {
  buildTexts, resolvePdfPath, findFonts, tokenize, layoutParagraph, renderBilingualPdf
} from '../scripts/render-pdf.mjs';
import {
  buildPdfHtml, startServer, findBrowser, renderBilingualPdf as renderRaster
} from '../scripts/render-pdf-raster.mjs';

const require = createRequire(import.meta.url);

/** 构造带几何的最小 parse 文档。 */
function miniParseDoc() {
  return {
    file: 'demo.pdf',
    pages: [
      {
        pageNumber: 1,
        width: 600,
        height: 800,
        paragraphs: [
          { id: 'p1-1', kind: 'text', original: 'Hello world.', box: { left: 50, top: 100, right: 550, height: 40 }, fontSize: 10 },
          { id: 'p1-2', kind: 'text', original: 'E = mc^2', box: { left: 50, top: 150, right: 550, height: 40 }, fontSize: 10 },
          { id: 'p1-3', kind: 'text', original: 'Untranslated paragraph.', box: { left: 50, top: 200, right: 550, height: 40 }, fontSize: 10 },
          { id: 'p1-4', kind: 'text', original: 'No geometry.', fontSize: 10 },
          { id: 'p1-5', kind: 'formula', original: 'x + y = z', box: { left: 50, top: 250, right: 550, height: 30 }, fontSize: 10 },
          { id: 'p1-6', kind: 'table', original: 'a b c', box: { left: 50, top: 300, right: 550, height: 30 }, fontSize: 10 }
        ]
      }
    ]
  };
}

test('buildTexts: 只收已译 + kind=text + 有 box + 非公式的段落', () => {
  const doc = miniParseDoc();
  const tr = { paragraphs: {
    'p1-1': '你好，世界。',
    'p1-2': '完全公式段落译文',           // looksLikeFormula('E = mc^2') → 剔除
    'p1-3': '  ',                      // 空白译文剔除
    'p1-4': '无几何译文',                // 无 box 剔除
    'p1-5': '公式段译文',                // kind=formula 剔除
    'p1-6': '表格段译文'                 // kind=table 剔除
  } };
  const texts = buildTexts(doc, tr);
  assert.ok(texts['p1-1'] === '你好，世界。');
  assert.ok(!('p1-2' in texts), '公式特征段应剔除');
  assert.ok(!('p1-3' in texts), '空译文应剔除');
  assert.ok(!('p1-4' in texts), '无 box 应剔除');
  assert.ok(!('p1-5' in texts), '公式段应剔除');
  assert.ok(!('p1-6' in texts), '表格段应剔除');
});

test('buildTexts: maskItems 占位符被还原', () => {
  const doc = miniParseDoc();
  doc.pages[0].paragraphs[0].maskItems = ['AC-OPF'];
  const texts = buildTexts(doc, { paragraphs: { 'p1-1': '交流最优潮流 [[0]] 代理模型。' } });
  assert.ok(texts['p1-1'].includes('AC-OPF'), '占位符应还原为原文');
  assert.ok(!texts['p1-1'].includes('[[0]]'), '不应残留占位符');
});

test('findFonts: 能定位系统 CJK/符号/西文字体', () => {
  const fonts = findFonts(null);
  assert.ok(fonts.cjk && fs.existsSync(fonts.cjk), '应找到中文字体');
  assert.ok(fonts.sym && fs.existsSync(fonts.sym), '应找到符号字体');
  assert.ok(fonts.latin && fs.existsSync(fonts.latin), '应找到西文字体');
});

test('tokenize: CJK 单字 / 西文成词 / 空白 / 符号槽位', () => {
  const fonts = findFonts(null);
  const coverage = {
    cjk: new Set(fontkitSet(fonts.cjk)),
    sym: new Set(fontkitSet(fonts.sym)),
    latin: new Set(fontkitSet(fonts.latin))
  };
  const tokens = tokenize('交流 AC-OPF (χ²) 功率。', coverage);
  const kinds = tokens.map(t => t.kind).join(',');
  assert.ok(kicksInclude(kinds, 'char'), 'CJK 应为单字 token');
  const word = tokens.find(t => t.t === 'AC-OPF');
  assert.ok(word && word.kind === 'word', '西文连串应为词 token');
  assert.ok(tokens.some(t => t.kind === 'space'), '空白应为 space token');
});

test('layoutParagraph: 换行不超宽 + 两端对齐铺满 + 末行不对齐', () => {
  const measure = {
    tokens: s => Array.from(s).map(ch => ({ t: ch, kind: /[\u4e00-\u9fff]/.test(ch) ? 'char' : 'word', slot: 'cjk' })),
    width: (tk, fs) => tk.t.length * fs // 每字 1em, 便于断言
  };
  const text = '一二三四五六七八九十甲乙丙丁';
  const { fontSize, lines } = layoutParagraph(text, measure, 10, 50, 1000);
  assert.equal(fontSize, 10, '高度足够不应缩字号');
  for (const line of lines) {
    const w = line.reduce((s, r) => s + r.w, 0);
    assert.ok(w <= 50 + 1e-6, '行宽不应超过 boxW');
  }
  assert.ok(lines.length >= 2, '应换行');
  // 非末行两端对齐: 最后一个 run 的右缘 ≈ boxW
  for (let i = 0; i < lines.length - 1; i++) {
    const last = lines[i][lines[i].length - 1];
    assert.ok(Math.abs(last.x + last.w - 50) < 0.5, `第 ${i + 1} 行应铺满 boxW`);
  }
  // 末行左对齐 (不对齐)
  const lastLine = lines[lines.length - 1];
  assert.equal(lastLine[0].x, 0, '末行应左起');
});

test('layoutParagraph: 高度超限时字号收缩 (≥7, 与插件同款)', () => {
  const measure = {
    tokens: s => Array.from(s).map(ch => ({ t: ch, kind: 'char', slot: 'cjk' })),
    width: (tk, fs) => tk.t.length * fs
  };
  const text = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
  const { fontSize, lines } = layoutParagraph(text, measure, 10, 50, 30); // 30pt 高度装不下 10pt×4 行
  assert.ok(fontSize < 10, '超高应缩字号');
  assert.ok(fontSize >= 7, '字号不应低于 7');
  assert.ok(lines.length * fontSize * 1.25 <= 30 + 1e-6 || fontSize === 7, '收缩后应适配高度 (或到底线 7)');
});

test('layoutParagraph: 居中对齐各行居中', () => {
  const measure = {
    tokens: s => Array.from(s).map(ch => ({ t: ch, kind: 'char', slot: 'cjk' })),
    width: (tk, fs) => tk.t.length * fs
  };
  const { lines } = layoutParagraph('一二三四五六七', measure, 10, 40, 1000, { align: 'center' });
  for (const line of lines) {
    const w = line.reduce((s, r) => s + r.w, 0);
    assert.ok(Math.abs(line[0].x - (40 - w) / 2) < 0.5, '行应居中');
  }
});

test('resolvePdfPath: 显式 > file 字段 > 目录唯一 pdf', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-test-'));
  try {
    const pdfPath = path.join(dir, 'demo.pdf');
    fs.writeFileSync(pdfPath, '%PDF-dummy');
    const doc = { file: 'demo.pdf' };
    const jsonPath = path.join(dir, 'demo.parse.json');
    fs.writeFileSync(jsonPath, '{}');
    assert.equal(resolvePdfPath(doc, jsonPath, '/explicit/a.pdf'), '/explicit/a.pdf');
    assert.equal(resolvePdfPath(doc, jsonPath, null), pdfPath);
    fs.unlinkSync(pdfPath);
    fs.writeFileSync(path.join(dir, 'other.pdf'), '%PDF-x');
    const got = resolvePdfPath({ file: 'missing.pdf' }, jsonPath, null);
    assert.ok(got && got.endsWith('other.pdf'), '应回退到目录唯一 pdf');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('raster buildPdfHtml: 输出自包含 HTML + @page 尺寸 + hold img', () => {
  const doc = miniParseDoc();
  const texts = buildTexts(doc, { paragraphs: { 'p1-1': '你好，世界。' } });
  const { html, pageW, pageH } = buildPdfHtml(doc, texts, 'demo');
  assert.equal(pageW, 1200); // 28*2 + 560*2 + 24
  assert.ok(html.includes(`@page { size: ${pageW}px ${pageH}px;`), '应含 @page 尺寸');
  assert.ok(html.includes('src="/hold"'), '应含挂起 load 的 img');
  assert.ok(html.includes("fetch('/release')"), '应含渲染完成后放行逻辑');
  assert.ok(html.includes('你好，世界。'), '译文应在页面数据中');
});

test('raster buildPdfHtml: 译文 JSON 转义 </script>', () => {
  const doc = miniParseDoc();
  const tr = { paragraphs: { 'p1-1': '包含 </script> 危险内容' } };
  const texts = buildTexts(doc, tr);
  const { html } = buildPdfHtml(doc, texts, 'xss');
  assert.ok(!html.includes('</script>危险'), '</script> 应被转义');
});

test('e2e 矢量版: renderBilingualPdf 输出含矢量原文与译文文字的 PDF', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-vec-'));
  try {
    const minPdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>endobj\n4 0 obj<</Length 30>>stream\nBT /F1 12 Tf 10 50 Td (Hi) Tj ET\nendstream\nendobj\ntrailer<</Root 1 0 R/Size 5>>';
    fs.writeFileSync(path.join(dir, 'demo.pdf'), minPdf, 'utf8');
    const doc = {
      file: 'demo.pdf',
      pages: [{
        pageNumber: 1, width: 600, height: 800,
        paragraphs: [
          { id: 'p1-1', kind: 'text', original: 'Some original text.', box: { left: 50, top: 100, right: 550, height: 40 }, fontSize: 10 }
        ]
      }]
    };
    const translations = { paragraphs: { 'p1-1': '你好，世界。这是矢量版测试。' } };
    const out = await renderBilingualPdf(doc, translations, path.join(dir, 'demo.pdf'), { outDir: dir, name: 'demo' });
    assert.ok(out.endsWith('demo-双语对照.pdf'));
    const buf = fs.readFileSync(out);
    assert.equal(buf.slice(0, 5).toString(), '%PDF-', '输出应为有效 PDF');
    assert.ok(buf.length > 1000, 'PDF 应含真实内容');
    // pdfjs 提取: 应含页眉与中文译文 (真实文字而非位图)
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    assert.equal(pdf.numPages, 1);
    const page = await pdf.getPage(1);
    const tc = await page.getTextContent();
    const txt = tc.items.map(i => i.str).join('');
    assert.ok(txt.includes('双语对照'), '应含页眉');
    assert.ok(txt.includes('你好，世界'), '应含中文译文');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('e2e raster 版: Chrome 打印 (无浏览器时跳过)', { skip: !findBrowser(null) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-e2e-'));
  try {
    const minPdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R/Size 4>>';
    fs.writeFileSync(path.join(dir, 'demo.pdf'), minPdf, 'utf8');
    const doc = {
      file: 'demo.pdf',
      pages: [{
        pageNumber: 1, width: 600, height: 800,
        paragraphs: [
          { id: 'p1-1', kind: 'text', original: 'Some original text.', box: { left: 50, top: 100, right: 550, height: 40 }, fontSize: 10 }
        ]
      }]
    };
    const out = await renderRaster(doc, { paragraphs: { 'p1-1': '你好，世界。' } },
      path.join(dir, 'demo.pdf'), { outDir: dir, name: 'demo' });
    const buf = fs.readFileSync(out);
    assert.equal(buf.slice(0, 5).toString(), '%PDF-', '输出应为有效 PDF');
    assert.ok(buf.length > 1000, 'PDF 应含真实内容');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// fontkit characterSet 读取
function fontkitSet(fontPath) {
  const fontkitMod = require('@pdf-lib/fontkit');
  const fk = (fontkitMod.default || fontkitMod).create(fs.readFileSync(fontPath));
  return fk.characterSet;
}

function kicksInclude(kinds, kind) {
  return kinds.split(',').includes(kind);
}
