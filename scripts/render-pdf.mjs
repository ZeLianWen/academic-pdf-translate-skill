#!/usr/bin/env node
/**
 * render-pdf.mjs — parse.json + translations.json → 插件式页面级双语对照 PDF (矢量版)
 *
 * 与 render-pdf-raster.mjs (位图版) 的区别: 左右两列直接**嵌入原文 PDF 的矢量页面**
 * (pdf-lib embedPages), 放大任意倍不失真, 清晰度与原文完全一致; 右列用矢量白色矩形
 * 盖住已译段落区域, 再用嵌入中文字体绘制真实文字 (可选中/可搜索), 排版规则与扩展
 * doc-translate.js 的右栏渲染一致:
 *   - 译文颜色 #181818, line-height 1.25, 两端对齐 (居中段居中)
 *   - 覆盖白块 pad 1.5 与 paintTranslatedCoverRects 一致
 *   - 字号自适应收缩: 超高时 fs*max(0.8, maxH/h), ≥7pt, ≤12 轮 (与扩展同款)
 *   - 公式 / 表格 / 图内文字 / 未翻译段: 不盖白不覆盖, 原矢量内容直接透出
 *
 * 字体链: SimHei (中文/CJK 标点) → Segoe UI Symbol (希腊/数学/上标) → Arial (西文),
 *   字符按覆盖情况逐字选择字体, 三字体均子集化嵌入。
 *
 * 用法:
 *   node scripts/render-pdf.mjs parse.json translations.json [input.pdf]
 *        [-o outdir] [--name 文档名] [--cjk-font 字体路径]
 *
 * 依赖 parse.js 输出的段落几何 (box/fontSize)。完全离线, 无需浏览器。
 * 原文页面有旋转 (Rotation≠0) 时自动回退到位图版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { buildTexts, resolvePdfPath } from '../lib/bilingual-texts.mjs';

export { buildTexts, resolvePdfPath };

const TARGET_COL_W = 560; // 插件分享页单页宽上限 (buildShareHtml 同款)
const PAD = 28;           // 纸边留白
const PAD_B = 20;
const GAP = 24;           // 原文/译文列间距
const HEAD_H = 34;        // 页眉行高
const COVER_PAD = 1.5;    // 盖白外扩 (与扩展 paintTranslatedCoverRects 的 pad 一致)
const LINE_H = 1.25;      // 行高倍率 (与扩展 .tpara line-height 一致)
const FS_MIN = 7;         // 字号下限 (与扩展收缩循环一致)
const SHRINK_ROUNDS = 12; // 收缩轮数上限 (与扩展一致)
const SHRINK_FACTOR = 0.8;
const BASELINE_RATIO = 0.9; // 首行基线相对段落顶的近似偏移 (CSS half-leading + ascent)

const CJK_RE = /[\u2e80-\u2eff\u3000-\u303f\u31c0-\u31ef\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

/** 定位本机 CJK/符号/西文字体。返回 { cjk, sym, latin } 路径 (可能为 null)。 */
export function findFonts(explicitCjk) {
  const pick = list => {
    for (const p of list) {
      if (p && fs.existsSync(p)) return p;
    }
    return null;
  };
  return {
    cjk: pick([explicitCjk, process.env.XIAOT_CJK_FONT, 'C:\\Windows\\Fonts\\simhei.ttf']),
    sym: pick(['C:\\Windows\\Fonts\\seguisym.ttf', 'C:\\Windows\\Fonts\\segoeui.ttf']),
    latin: pick(['C:\\Windows\\Fonts\\arial.ttf', 'C:\\Windows\\Fonts\\segoeui.ttf'])
  };
}

/**
 * 分词: CJK 字符 → 单字 token; 其余连续非空白同字体字符 → 词 token; 空白 → space token。
 * 每个 token 标注字体槽 ('cjk' | 'sym' | 'latin')。
 */
export function tokenize(text, coverage) {
  const tokens = [];
  const src = String(text);
  let word = '';   // 当前西文/符号词
  let wordSlot = '';
  const pushWord = () => {
    if (word) {
      tokens.push({ t: word, kind: 'word', slot: wordSlot });
      word = ''; wordSlot = '';
    }
  };
  for (const ch of src) {
    if (/\s/.test(ch)) {
      pushWord();
      tokens.push({ t: ch, kind: 'space', slot: 'latin' });
      continue;
    }
    let slot;
    if (CJK_RE.test(ch)) slot = 'cjk';
    else if (coverage.sym.has(ch.codePointAt(0))) slot = 'sym';
    else if (coverage.latin.has(ch.codePointAt(0))) slot = 'latin';
    else if (coverage.cjk.has(ch.codePointAt(0))) slot = 'cjk'; // CJK 字体兜底 (含 tofu)
    else slot = 'latin';
    if (slot === 'cjk' && CJK_RE.test(ch)) {
      pushWord();
      tokens.push({ t: ch, kind: 'char', slot });
    } else if (wordSlot === slot) {
      word += ch;
    } else {
      pushWord();
      word = ch; wordSlot = slot;
    }
  }
  pushWord();
  return tokens;
}

/**
 * 段落排版: 换行 + 两端对齐/居中 + 字号自适应收缩 (与扩展 renderTranslatedTextLayer 同款规则)。
 * @param {string} text 译文
 * @param {object} measure { width(token) } 度量函数
 * @param {number} fs0 初始字号 (pt)
 * @param {number} boxW 段宽 (pt)
 * @param {number} maxH 高度上限 (pt)
 * @param {object} opts { align: 'justify'|'center'|'left' }
 * @returns { { fontSize, lines: Array<{ runs: Array<{text,x}> }> } }
 */
export function layoutParagraph(text, measure, fs0, boxW, maxH, opts = {}) {
  const align = opts.align || 'justify';
  const tokens = measure.tokens(text);
  let fs = fs0;
  let lines = null;
  for (let round = 0; round <= SHRINK_ROUNDS; round++) {
    lines = wrapLines(tokens, measure, fs, boxW);
    const h = lines.length * fs * LINE_H;
    if (h <= maxH || fs <= FS_MIN) break;
    fs = Math.max(FS_MIN, fs * Math.max(SHRINK_FACTOR, maxH / h));
  }
  // 布局 x 坐标
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isLast = i === lines.length - 1;
    const lineW = line.reduce((s, r) => s + r.w, 0);
    if (align === 'center') {
      let x = (boxW - lineW) / 2;
      for (const r of line) { r.x = x; x += r.w; }
    } else if (align === 'justify' && !isLast && line.length > 1) {
      // 两端对齐: 余量均摊到 run 间隙 (CJK 单字 token 与词间空隙同待遇, 与 CSS 行为近似)
      const slack = boxW - lineW;
      const gaps = line.length - 1;
      let x = 0;
      for (let j = 0; j < line.length; j++) {
        line[j].x = x;
        x += line[j].w + slack / gaps;
      }
    } else {
      let x = 0;
      for (const r of line) { r.x = x; x += r.w; }
    }
  }
  return { fontSize: fs, lines };
}

/** 按当前字号把 token 流断行 (行内含 {t,w,slot,x} run)。 */
function wrapLines(tokens, measure, fs, boxW) {
  const lines = [];
  let line = [];
  let lineW = 0;
  const flush = () => {
    // 去掉行尾空格
    while (line.length && line[line.length - 1].t.trim() === '') line.pop();
    if (line.length) lines.push(line);
    line = []; lineW = 0;
  };
  for (const tk of tokens) {
    if (tk.kind === 'space') {
      if (line.length === 0) continue; // 行首空格丢弃
      const w = measure.width(tk, fs);
      line.push({ t: tk.t, w, slot: tk.slot });
      lineW += w;
      continue;
    }
    let w = measure.width(tk, fs);
    if (w > boxW && tk.t.length > 1) {
      // 超长 token 硬拆 (word-break: break-word): 逐字贪心装行
      flush();
      let rest = tk.t;
      while (rest.length > 0) {
        let take = '';
        let takeW = 0;
        while (rest.length > 0) {
          const cand = take + rest[0];
          const candW = measure.width({ t: cand, kind: tk.kind, slot: tk.slot }, fs);
          if (candW > boxW && take.length > 0) break;
          take = cand; takeW = candW;
          rest = rest.slice(1);
        }
        lines.push([{ t: take, w: takeW, slot: tk.slot }]);
      }
      continue;
    }
    if (lineW + w > boxW && line.length > 0) flush();
    line.push({ t: tk.t, w, slot: tk.slot });
    lineW += w;
  }
  flush();
  return lines;
}

/**
 * 生成双语对照 PDF (矢量版)。返回输出文件路径。
 * @param {object} opts { outDir, name, cjkFont }
 */
export async function renderBilingualPdf(parseDoc, translations, pdfPath, opts = {}) {
  const outDir = path.resolve(opts.outDir || '.');
  const name = (opts.name || (translations && translations.docName) || parseDoc.file || 'document').replace(/\.pdf$/i, '');
  const texts = buildTexts(parseDoc, translations);

  const fonts = findFonts(opts.cjkFont);
  if (!fonts.cjk) throw new Error('未找到中文字体 (simhei.ttf), 请用 --cjk-font 指定');
  if (!fonts.latin) throw new Error('未找到西文字体 (arial.ttf), 请用 --cjk-font 指定的环境检查西文字体');

  const srcBytes = fs.readFileSync(pdfPath);
  const srcDoc = await PDFDocument.load(srcBytes);
  const outDoc = await PDFDocument.create();
  outDoc.registerFontkit(fontkit);
  const fontCjk = await outDoc.embedFont(fs.readFileSync(fonts.cjk), { subset: true });
  const fontSym = fonts.sym ? await outDoc.embedFont(fs.readFileSync(fonts.sym), { subset: true }) : null;
  const fontLatin = fonts.latin ? await outDoc.embedFont(fs.readFileSync(fonts.latin), { subset: true }) : null;
  const slotFont = slot => (slot === 'cjk' ? fontCjk : slot === 'sym' ? fontSym : fontLatin) || fontCjk;

  // 字体覆盖表 (fontkit characterSet)
  const fontkitOpen = p => fontkit.create(fs.readFileSync(p));
  const coverage = {
    cjk: new Set(fontkitOpen(fonts.cjk).characterSet),
    sym: fonts.sym ? new Set(fontkitOpen(fonts.sym).characterSet) : new Set(),
    latin: fonts.latin ? new Set(fontkitOpen(fonts.latin).characterSet) : new Set()
  };

  // 原文页面嵌入 (矢量); 有旋转的页回退整体位图版
  const srcPages = srcDoc.getPages();
  for (let i = 0; i < (parseDoc.pages || []).length; i++) {
    const pg = parseDoc.pages[i];
    const srcPage = srcPages[(pg.pageNumber || i + 1) - 1];
    if (srcPage.getRotation().angle !== 0) {
      throw new Error(`原文第 ${pg.pageNumber} 页存在旋转 (${srcPage.getRotation().angle}°), 请改用 render-pdf-raster.mjs (位图版)`);
    }
  }
  const embedded = await outDoc.embedPages(srcPages);

  const total = (parseDoc.pages || []).length;
  for (let i = 0; i < total; i++) {
    const pg = parseDoc.pages[i];
    const colW = Math.min(TARGET_COL_W, Math.round(pg.width || TARGET_COL_W));
    const scale = colW / (pg.width || colW);
    const colH = (pg.height || colW * 1.414) * scale;
    const emb = embedded[(pg.pageNumber || i + 1) - 1];
    const colWEmb = emb.width * scale;
    const colHEmb = emb.height * scale;
    const pageW = PAD * 2 + colW * 2 + GAP;
    const pageH = PAD + HEAD_H + Math.max(colH, colHEmb) + PAD_B;
    const page = outDoc.addPage([pageW, pageH]);
    const colTopY = pageH - PAD - HEAD_H;            // 列区域上缘 (PDF 坐标, 向下为减)
    const leftX = PAD;
    const rightX = PAD + colW + GAP;
    const gray = rgb(0.42, 0.447, 0.502);            // #6b7280
    const border = rgb(0.898, 0.906, 0.922);         // #e5e7eb
    const ink = rgb(0.094, 0.094, 0.094);            // #181818

    // 页眉
    page.drawText(`${name} · 双语对照 · 第 ${pg.pageNumber} 页 / ${total}`, {
      x: PAD, y: pageH - PAD - 13 * 0.9, size: 13, font: fontCjk, color: gray
    });

    // 左右两列: 矢量嵌入原文页面 ×2
    page.drawPage(emb, { x: leftX, y: colTopY - colHEmb, width: colWEmb, height: colHEmb });
    page.drawPage(emb, { x: rightX, y: colTopY - colHEmb, width: colWEmb, height: colHEmb });
    // 列边框
    page.drawRectangle({ x: leftX, y: colTopY - colHEmb, width: colWEmb, height: colHEmb, borderColor: border, borderWidth: 1 });
    page.drawRectangle({ x: rightX, y: colTopY - colHEmb, width: colWEmb, height: colHEmb, borderColor: border, borderWidth: 1 });

    // 已译段落: 与扩展 paintTranslatedCoverRects 一致, 先全部盖白再全部写译文
    // (逐段"盖白+写字"会让相邻段落的白块盖掉前一段的译文)
    const measure = {
      tokens: s => tokenize(s, coverage),
      width: (tk, fs) => slotFont(tk.slot).widthOfTextAtSize(tk.t, fs)
    };
    const layout = [];
    for (const p of pg.paragraphs || []) {
      const t = texts[p.id];
      if (!t || !p.box) continue;
      const b = p.box;
      const pad = COVER_PAD * scale;
      // 盖白矩形 (夹在列区域内)
      const rx = Math.max(rightX, rightX + b.left * scale - pad);
      const rw = Math.min(colWEmb - (rx - rightX), (b.right - b.left) * scale + pad * 2);
      const ryTop = colTopY - b.top * scale + pad;                     // 上缘
      const ryBot = colTopY - (b.top + b.height) * scale - pad;        // 下缘
      const ry = Math.max(colTopY - colHEmb, ryBot);
      const rh = Math.min(colTopY, ryTop) - ry;
      // 译文排版
      const fs0 = (p.fontSize || 10) * scale;
      const boxW = Math.max(40, Math.min((b.right - b.left) * scale, colWEmb - b.left * scale - 8));
      const maxH = Math.max(b.height * scale, fs0 * 1.4);
      const { fontSize, lines } = layoutParagraph(t, measure, fs0, boxW, maxH, {
        align: p.centered ? 'center' : 'justify'
      });
      layout.push({ rx, ry, rw, rh, fontSize, lines, b });
    }
    for (const it of layout) {
      if (it.rh > 0 && it.rw > 0) {
        page.drawRectangle({ x: it.rx, y: it.ry, width: it.rw, height: it.rh, color: rgb(1, 1, 1) });
      }
    }
    for (const it of layout) {
      let y = colTopY - it.b.top * scale - BASELINE_RATIO * it.fontSize;
      const paraX = rightX + it.b.left * scale;
      for (const line of it.lines) {
        for (const run of line) {
          if (run.t.trim()) {
            page.drawText(run.t, { x: paraX + run.x, y, size: it.fontSize, font: slotFont(run.slot), color: ink });
          }
        }
        y -= it.fontSize * LINE_H;
      }
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, name + '-双语对照.pdf');
  const bytes = await outDoc.save();
  fs.writeFileSync(outPath, bytes);
  return outPath;
}

// ===== CLI =====
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const valued = new Set(['-o', '--name', '--cjk-font']);
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (valued.has(args[i])) { i++; continue; }
    if (args[i].startsWith('-')) continue;
    positional.push(args[i]);
  }
  const optVal = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  if (positional.length < 2) {
    console.log('用法: node scripts/render-pdf.mjs parse.json translations.json [input.pdf] [-o outdir] [--name 文档名] [--cjk-font 字体路径]');
    process.exit(1);
  }
  const parseDoc = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
  const translations = JSON.parse(fs.readFileSync(positional[1], 'utf8'));
  const pdfPath = resolvePdfPath(parseDoc, positional[0], positional[2]);
  if (!pdfPath) {
    console.error('未找到原文 PDF, 请显式传入 input.pdf 路径');
    process.exit(1);
  }
  renderBilingualPdf(parseDoc, translations, pdfPath, {
    outDir: optVal('-o') || '.',
    name: optVal('--name'),
    cjkFont: optVal('--cjk-font')
  })
    .then(out => console.log('已输出: ' + out))
    .catch(err => {
      console.error(String(err && err.message ? err.message : err));
      process.exit(1);
    });
}
