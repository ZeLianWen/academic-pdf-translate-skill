#!/usr/bin/env node
/**
 * parse.js — PDF → 结构化 parse.json（技能三步工作流第一步）
 *
 * 用法:
 *   node scripts/parse.js <input.pdf> [-o out.json] [--no-graphics]
 *
 * 输出 parse.json:
 *   pages[].paragraphs[]: { id, kind: text|formula|table|graphic, original,
 *                           translate, centered, refEntry, box?, fontSize?, table?, masked?, maskItems? }
 *   box/fontSize: 段落在 1x 视口的包围盒 {left,top,right,height} 与首行字号 (CSS px),
 *                 供 render-pdf.mjs 按插件版式 (盖白+译文覆盖) 复刻页面级对照 PDF
 *   kind=formula  数学公式段落 → 不送翻译, 原样保留 (looksLikeFormula)
 *   kind=table    表格段落     → 需翻译为 markdown 表格, 附 table.rows 单元格结构
 *   kind=graphic  图形区域内文字 → 不送翻译, 原样保留 (detectGraphicRegions 60% 覆盖)
 *   kind=text     正文        → masked/maskItems 为行内公式占位保护 (maskInlineMath)
 *
 * 与扩展版 (doc-translate.js) 的判定链一致: 公式启发式 + 表格几何识别 + 图形区域覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  extractLines, linesToParagraphs, looksLikeFormula, isNumberedFormula, mergeFormulaScraps,
  isCenteredParagraph, getParagraphBox, isCoveredByGraphicRegion, detectGraphicRegions,
  utf8Len, REF_ENTRY_RE, PURE_NUM_RE, isFormulaScrap, composeTransform
} from '../lib/heuristics.js';
import { buildTableRows, detectTableParagraphs, TABLE_CELL_GAP, TABLE_MAX_CELL_CHARS, TABLE_MIN_ROWS } from '../lib/table-detect.js';
import { maskInlineMath } from '../lib/text-utils.js';

function pdfjsAssetPaths() {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const toUrl = p => p.replace(/\\/g, '/').replace(/\/?$/, '/');
  return {
    standardFontDataUrl: toUrl(path.join(root, 'standard_fonts')),
    cMapUrl: toUrl(path.join(root, 'cmaps')),
    cMapPacked: true
  };
}

/**
 * 解析 PDF Buffer → 结构化文档。
 * @param {Buffer|Uint8Array} buffer
 * @param {{graphics?: boolean, file?: string}} opts graphics=false 跳过图形区域检测
 */
export async function parsePdfBuffer(buffer, opts = {}) {
  const assets = pdfjsAssetPaths();
  // pdfjs v5 拒绝 Buffer (Node) — 统一拷贝为纯 Uint8Array; ArrayBuffer 也拷贝防 detach 影响调用方
  const data = buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer.slice(0))
    : new Uint8Array(buffer);
  const doc = await getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    standardFontDataUrl: assets.standardFontDataUrl,
    cMapUrl: assets.cMapUrl,
    cMapPacked: assets.cMapPacked
  }).promise;

  const pages = [];

  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      const items = textContent.items.filter(it => it.str && it.str.trim());
      const lines = extractLines(items, viewport.transform);
      const paragraphs = linesToParagraphs(lines);

      // 图形区域检测 (图片/图表): 区域内文字保持原文 (可关)
      const graphicRegions = opts.graphics === false
        ? []
        : await detectGraphicRegions(page, viewport, OPS);

      // 表格识别: 坐标归一到 1x 页面空间 (与扩展 detectTableParagraphIdx 一致)
      const norm = lines.map(ln => ({
        y: ln.y,
        fontSize: ln.fontSize,
        items: (ln.items || []).map(it => {
          const t = composeTransform(viewport.transform, it.transform);
          return { str: it.str, x: t[4], width: it.width || 0 };
        })
      }));
      const rows = buildTableRows(norm, TABLE_CELL_GAP, TABLE_MAX_CELL_CHARS);
      const tableSet = detectTableParagraphs(norm, rows, paragraphs, TABLE_MIN_ROWS);

      const outParas = [];
      for (let p = 0; p < paragraphs.length; p++) {
        const para = paragraphs[p];
        const id = 'p' + i + '-' + p;
        const refEntry = REF_ENTRY_RE.test(para.original);
        const centered = !refEntry && isCenteredParagraph(lines, para.lineStart, para.lineEnd, viewport.transform);

        // 段落几何 (1x 视口 CSS px): 盖白/译文覆盖定位用; 四舍五入 2 位控制 JSON 体积
        const boxRaw = getParagraphBox(lines, para.lineStart, para.lineEnd, viewport.transform);
        const r2 = v => Math.round(v * 100) / 100;
        const geo = boxRaw
          ? { box: { left: r2(boxRaw.left), top: r2(boxRaw.top), right: r2(boxRaw.right), height: r2(boxRaw.height) },
              fontSize: r2(lines[para.lineStart] ? lines[para.lineStart].fontSize : 12) }
          : null;

        // 段落几何附到每段 (无包围盒的段跳过); 判定链与扩展渲染一致: 公式 → 表格 → 图形区域 → 正文
        const pushPara = o => { if (geo) { o.box = geo.box; o.fontSize = geo.fontSize; } outParas.push(o); };
        // V-skill-3: isNumberedFormula 补捞 looksLikeFormula 因 3+ 字母词拒绝的编号主式
        if (looksLikeFormula(para.original) || isNumberedFormula(para.original, centered)) {
          pushPara({
            id, kind: 'formula', original: para.original,
            translate: false, centered: false, refEntry
          });
          continue;
        }
        if (tableSet.has(p)) {
          // 表格: 提取单元格结构, 译文须为同列数 markdown 表格
          const tableRows = [];
          for (let k = para.lineStart; k < para.lineEnd; k++) {
            if (rows[k]) tableRows.push(rows[k].map(c => c.text.trim()));
          }
          pushPara({
            id, kind: 'table', original: para.original,
            translate: true, centered: false, refEntry,
            table: { rows: tableRows }
          });
          continue;
        }
        if (boxRaw && isCoveredByGraphicRegion(graphicRegions, boxRaw, 1)) {
          pushPara({
            id, kind: 'graphic', original: para.original,
            translate: false, centered: false, refEntry
          });
          continue;
        }
        // V-skill-3: 纯数值段 (页码/轴刻度) 不送翻译, 原样保留
        if (PURE_NUM_RE.test(para.original.trim())) {
          pushPara({
            id, kind: 'text', original: para.original,
            translate: false, numeric: true, centered, refEntry
          });
          continue;
        }
        // V-skill-4: 公式散件段 (数学字形/超短标识) 不送翻译; mergeFormulaScraps 聚合同类
        if (isFormulaScrap(para.original.trim())) {
          pushPara({
            id, kind: 'text', original: para.original,
            translate: false, scrap: true, centered, refEntry
          });
          continue;
        }
        // 正文: 行内公式占位保护
        const { masked, items: maskItems } = maskInlineMath(para.original);
        const out = {
          id, kind: 'text', original: para.original,
          translate: true, centered, refEntry
        };
        if (maskItems.length) {
          out.masked = masked;
          out.maskItems = maskItems;
        }
        pushPara(out);
      }

      // V-skill-3: 聚合相邻公式散件 (display 公式被 pdfjs 拆成 "min","G","max","D" 等)
      const mergedParas = mergeFormulaScraps(outParas);

      pages.push({
        pageNumber: i,
        width: Math.round(viewport.width * 100) / 100,
        height: Math.round(viewport.height * 100) / 100,
        paragraphs: mergedParas
      });
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }

  // V-skill-3: 统计在散件聚合后统一计算; 纯数值 text (numeric) 不计入 toTranslate
  let totalParas = 0, formulaCount = 0, tableCount = 0, graphicCount = 0;
  let refCount = 0, charsToTranslate = 0, toTranslateCount = 0;
  for (const page of pages) {
    for (const p of page.paragraphs) {
      totalParas++;
      if (p.refEntry) refCount++;
      if (p.kind === 'formula') {
        formulaCount++;
      } else if (p.kind === 'table') {
        tableCount++;
        toTranslateCount++;
        charsToTranslate += utf8Len(p.original);
      } else if (p.kind === 'graphic') {
        graphicCount++;
      } else if (p.translate !== false) {
        toTranslateCount++;
        charsToTranslate += utf8Len(p.original);
      }
    }
  }

  return {
    file: opts.file || '',
    generatedAt: new Date().toISOString(),
    stats: {
      pages: pages.length,
      paragraphs: totalParas,
      toTranslate: toTranslateCount,
      formula: formulaCount,
      table: tableCount,
      graphic: graphicCount,
      refEntries: refCount,
      charsToTranslate
    },
    pages
  };
}

export async function parsePdfFile(filePath, opts = {}) {
  const buffer = fs.readFileSync(filePath);
  return parsePdfBuffer(buffer, { ...opts, file: path.basename(filePath) });
}

// ===== CLI =====
function printUsage() {
  console.log('用法: node scripts/parse.js <input.pdf> [-o out.json] [--no-graphics]');
}

function isMain() {
  const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return argv1 === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
}

if (isMain()) {
  const args = process.argv.slice(2);
  const input = args.find(a => !a.startsWith('-'));
  const oIdx = args.indexOf('-o');
  const outFile = oIdx >= 0 ? args[oIdx + 1] : null;
  const noGraphics = args.includes('--no-graphics');
  if (!input) {
    printUsage();
    process.exit(1);
  }
  const out = outFile || (input.replace(/\.pdf$/i, '') + '.parse.json');
  parsePdfFile(input, { graphics: !noGraphics })
    .then(result => {
      fs.writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
      const s = result.stats;
      console.log('解析完成: ' + s.pages + ' 页 / ' + s.paragraphs + ' 段');
      console.log('  需翻译 ' + s.toTranslate + ' 段 (' + s.charsToTranslate + ' 字节)');
      console.log('  公式 ' + s.formula + ' / 表格 ' + s.table + ' / 图内文字 ' + s.graphic + ' (原样保留)');
      console.log('输出: ' + out);
    })
    .catch(err => {
      console.error('解析失败: ' + (err && err.message ? err.message : err));
      process.exit(1);
    });
}
