/**
 * xiaot-translate 核心启发式（从扩展 doc-translate.js IIFE 抽取，逻辑保持一致）
 * 来源对照:
 *   - extractLines / linesToParagraphs / REF_ENTRY_RE  ← doc-translate.js:318/343/139
 *   - looksLikeFormula                                 ← doc-translate.js:4151 (V1.2.1)
 *   - getLineBounds / isCenteredParagraph / getParagraphBox ← doc-translate.js:1457/1471/1494
 *   - detectGraphicRegions                             ← doc-translate.js:1512 (V1.2.2)
 *   - isCoveredByGraphicRegion                         ← doc-translate.js:~1650 (60% 覆盖判定)
 *   - splitText / utf8Len                              ← doc-translate.js:4179 / lib/translator.js:173
 *
 * 本文件为纯函数模块: 不依赖 pdfjs、DOM、chrome API, 可在 Node / 浏览器 / 测试环境运行。
 * pdfjsLib.Util.transform / applyTransform 为仿射矩阵运算, 此处本地实现 (语义与 pdf.js 一致)。
 */

// 参考文献条目标记: [1]/[23]/［2］ (半角/全角中括号 + 1~3 位数字, 允许空白)
export const REF_ENTRY_RE = /^\s*[\[［]\s*\d{1,3}\s*[\]］]/;
// V-skill-5 (1086 篇语料修订): 参考文献条目"起始行" — [n] 后须跟大写字母/数字/CJK/引号。
// 排除 "[16],"、"[36] to" 等正文续行被 V1.3.7 强制分段 (语料 390 处, 1.59%)。
export const REF_START_RE = /^\s*[\[［]\s*\d{1,3}\s*[\]］]\s+[A-Z0-9\u4e00-\u9fff"'“‘(]/;

// V-skill-7 (1086 篇语料, physics/eess 验收反馈): 编号节标题行 — 行首 Roman/字母/数字编号。
// IEEE/AASTeX 节标题与正文同字号同行距, 字号/行距规则切不开, 标题与正文粘连成一段
// (语料统计: 标题开头且 ≥90 字符的粘连段 5975 个, 已独立标题段仅 4414 个)。
// PDF 提取的点后常无空格 ("I.INTRODUCTION" — IEEE 小型大写 letterspacing 丢空格), 故空格可选;
// Roman 必须带点 (否则 "IMPORTANT"/"VOLTAGE" 等 Roman 字符开头的词误判)。
// 约束防误伤: ① 行宽 < 70% 满栏宽 (正文行顶格, 标题行不满行);
// ② 人名列表行 (参考文献 "J. Deng, W. Dong" 等, ≥2 处 "X. Surname") 排除;
// ③ 字母/数字编号后随词须为 首字母大写词(≥3 小写字母) 或 全大写词(≥4 字母),
//    排除 "U.S." / "2 GHz" / "0.5 per unit" 等正文行首。
export const HEADING_ROMAN_RE = /^[IVXLC]{1,6}\.\s*\S/;
export const HEADING_LETTER_RE = /^[A-Z]\.\s*[A-Z]/;
export const HEADING_NUM_RE = /^\d{1,2}(?:\.\d{1,2}){0,2}\.?\s*[A-Z]/;

// ===== 仿射矩阵 (与 pdf.js Util.transform / Util.applyTransform 语义一致) =====
// compose(a, b): 先应用 b 再应用 a (pdf.js 的 Util.transform(m, transform) 调用序)
export function composeTransform(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}

export function applyTransform(p, m) {
  return [
    m[0] * p[0] + m[2] * p[1] + m[4],
    m[1] * p[0] + m[3] * p[1] + m[5]
  ];
}

// ===== 行重组 (doc-translate.js:318) =====
// m = 页面视口 transform: 将 item 用户空间坐标归一为 CSS 像素后再分组/排序
export function extractLines(items, m) {
  const tf = it => (m ? composeTransform(m, it.transform) : it.transform);
  const rows = [];
  let currentRow = null;
  for (const item of items) {
    const y = Math.round(tf(item)[5]);
    if (!currentRow || Math.abs(y - currentRow.y) > 5) {
      currentRow = { y: y, items: [] };
      rows.push(currentRow);
    }
    currentRow.items.push(item);
  }
  const lines = [];
  for (const row of rows) {
    const sorted = row.items.slice().sort((a, b) => tf(a)[4] - tf(b)[4]);
    let text = '';
    for (const it of sorted) text += it.str;
    const fontSize = Math.abs(tf(sorted[0])[0]) || 12;
    // V-skill-7: 行宽 (与插件 getLineBounds 同款算法, item.width 乘视口缩放)
    const wScale = m ? (Math.hypot(m[0], m[1]) || 1) : 1;
    const minX = tf(sorted[0])[4];
    const maxX = sorted.reduce((mx, it) => Math.max(mx, tf(it)[4] + (it.width || 0) * wScale), 0);
    // V-skill-8: 行起始 x (首行缩进断段用; 与 width 同源)
    lines.push({ text: text, items: sorted, y: row.y, fontSize: fontSize, width: maxX - minX, xStart: minX });
  }
  return lines;
}

/** V-skill-7: 行宽中位数 (近似满栏宽; 页内正文行占多数)。 */
function medianLineWidth(lines) {
  const ws = lines.map(l => l.width).filter(w => typeof w === 'number' && w > 0);
  if (ws.length < 4) return 0;
  ws.sort((a, b) => a - b);
  return ws[Math.floor(ws.length / 2)];
}

/** V-skill-7: 编号节标题行判定 (详见 HEADING_* 正则注释)。 */
export function isSectionHeadingLine(line, fullW) {
  if (!line || !line.width || !fullW) return false;
  const t = (line.text || '').trim();
  if (!t) return false;
  if (line.width > fullW * 0.7) return false;                    // 正文行顶格, 标题行不满行
  if ((t.match(/[A-Z]\.\s+[A-Z][a-z]/g) || []).length >= 2) return false; // 人名列表 (参考文献)
  if (HEADING_ROMAN_RE.test(t)) return true;                     // "I. INTRODUCTION" / "II.METHODS" (点必带)
  const afterNum = (t.match(/^(?:[A-Z]|\d{1,2}(?:\.\d{1,2}){0,2})\.?\s*(\S+)/) || [])[1] || '';
  if ((HEADING_LETTER_RE.test(t) || HEADING_NUM_RE.test(t)) && afterNum) {
    // "A. Related Work" / "1 Introduction" / "3.4. Implementation" ✓;
    // "U.S." / "2 GHz" / "0.5 per unit" ✗
    if (/^[A-Z][a-z]{2,}/.test(afterNum) || /^[A-Z]{4,}/.test(afterNum)) return true;
  }
  return false;
}

// ===== 段落聚合 (doc-translate.js:343) =====

/** V-skill-8: 页内相邻行正间距中位数。采样约束: 正 gap 且 < 5×行字号 (剔除跨栏/跨块大跳跃); <6 样本回退 0。 */
export function medianPositiveGap(lines) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const fsMin = Math.min(prev.fontSize, cur.fontSize) || 12;
    const g = cur.y - prev.y;
    if (g > 0 && g < fsMin * 5) gaps.push(g);
  }
  if (gaps.length < 6) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** V-skill-8: 行字号中位数 (松紧门槛分母)。 */
export function medianFontSize(lines) {
  const fs = lines.map(l => l.fontSize).filter(v => typeof v === 'number' && v > 0);
  if (!fs.length) return 12;
  fs.sort((a, b) => a - b);
  return fs[Math.floor(fs.length / 2)];
}

export function linesToParagraphs(lines) {
  const paragraphs = [];
  let start = 0;
  const fullW = medianLineWidth(lines); // V-skill-7: 满栏宽估计 (行宽中位数)
  // V-skill-8: 疏排文档 (行距 ≥1.55×字号, 如双倍行距 AIAA/econ 手稿) 被固定 1.8×fsMin
  // 阈值逐行切碎 (语料 87 篇按行碎裂, break-reason.mjs 取证 gap 规则为主因)。
  // 松排文档改用: 自适应行距阈值 max(1.8×fs, 1.45×medGap) + 首行缩进断段
  // (AIAA 手稿段间无空行, 仅靠 parindent 区分段落); 紧排文档 (<1.55×) 行为位相同。
  const medGap = medianPositiveGap(lines);
  const medFs = medianFontSize(lines);
  const loose = medGap > 0 && medGap > medFs * 1.55;
  for (let i = 1; i <= lines.length; i++) {
    let breakHere = i === lines.length;
    if (!breakHere) {
      const prev = lines[i - 1];
      const cur = lines[i];
      const fsMin = Math.min(prev.fontSize, cur.fontSize) || 12;
      const fsMax = Math.max(prev.fontSize, cur.fontSize) || 12;
      // 参考文献条目行 ([1]/[23]/［2］ 开头) 强制分段 (V1.3.7)
      // V-skill-5: 用 REF_START_RE — 仅 [n] 后跟大写字母/数字/CJK 才断段,
      // "[16]," / "[36] to" 等正文续行合并回原段落
      if (REF_START_RE.test(cur.text)) {
        breakHere = true;
      }
      // V-skill-7: 编号节标题行 (行首 Roman/字母/数字编号 + 行宽<70%满栏宽)
      // — IEEE/AASTeX 标题与正文同字号同行距, 常规规则切不开, 标题粘连正文。
      // 双向断段: cur 是标题 → 标题开新段 (与上一段分开);
      //           prev 是标题 → 标题独占一段 (与后续正文分开, 否则 "I. INTRODUCTION 正文..."
      //           只在前边界断开, 标题仍与正文连排)
      else if (isSectionHeadingLine(cur, fullW) || isSectionHeadingLine(prev, fullW)) {
        breakHere = true;
      }
      // 相邻行字号明显变化 → 分段 (标题/作者/单位等字号各不相同)
      else if (fsMax / fsMin > 1.15 && Math.abs(prev.fontSize - cur.fontSize) > 1) {
        breakHere = true;
      }
      // 行间距明显大于正常行距(>1.8倍较小字号) → 分段
      // V-skill-8: 疏排文档用自适应阈值 — 行距 2×字号的双倍行距正文 (gap≈2.3fs)
      // 不再被逐行切断, 段间空行 (≥2×行距 ≈ 2.9fs+) 仍能切开
      else if (Math.abs(prev.y - cur.y) > (loose ? Math.max(fsMin * 1.8, medGap * 1.45) : fsMin * 1.8)) {
        breakHere = true;
      }
      // V-skill-8: 首行缩进断段 (仅疏排文档): 段首行 xStart 明显右移 (parindent ≈ 10-20pt);
      // 缩进段后正文行回到左缘 (xStart 回落) 不触发 → 新段边界一次成型。
      // AIAA 双倍行距手稿段间无空行, 此规则是唯一段边界信号。
      else if (loose && typeof cur.xStart === 'number' && typeof prev.xStart === 'number' &&
        cur.xStart > prev.xStart + Math.max(2, fsMin * 0.15)) {
        breakHere = true;
      }
    }
    if (breakHere) {
      const text = lines.slice(start, i).map(l => l.text.trim()).filter(Boolean).join(' ');
      if (text) {
        paragraphs.push({
          original: text,
          translated: '',
          lineStart: start,
          lineEnd: i
        });
      }
      start = i;
    }
  }
  return paragraphs;
}

// ===== 公式判定 (doc-translate.js:4151, V1.2.1) =====
// 判定规则(满足其一): 希腊字母/数学符号占比 ≥10%; 关系运算符且自然语言单词 ≤2;
// 公式残片(无单词但有结构性字符); 无字母且含 ≥2 运算符。中文段落(汉字>20%)直接排除。
// V-skill-2 (arXiv 语料修订): 纯数字/小数/百分比/日期不判公式 — 图表轴刻度 ("70","75")、
// 页码、年份被 rule"公式残片"误判 (ViT 语料 134 个伪公式中 ~80 个为轴刻度)。
export function looksLikeFormula(text) {
  const t = String(text).trim();
  const compact = t.replace(/\s+/g, '');
  if (compact.length < 2 || compact.length > 400) return false;
  if (/^[\d\s.,%/:;×\-–—]+$/.test(t)) return false; // 纯数值 (页码/刻度/日期)
  const cjk = compact.match(/[\u4e00-\u9fff]/g);
  if (cjk && cjk.length / compact.length > 0.2) return false;
  const symbols = compact.match(/[α-ωΑ-Ω∑∫√∞±∓×÷⋅≈≤≥≠∝∈∉⊂⊃⊆⊇∪∩∇∂⊕⊗⊥∥≡≅∀∃→↔]/g);
  if (symbols && symbols.length / compact.length >= 0.1) return true;
  const words = (t.match(/[A-Za-z]{3,}/g) || []).filter(w => !/^[A-Z]{2,4}$/.test(w));
  if (/[=≈≤≥≠→↔]/.test(compact) && words.length <= 2) return true;
  const structural = /[\d+\-*/^(),;\[\]{}]/.test(compact) || !!(symbols && symbols.length);
  if (!words.length && structural) return true;
  const letters = compact.replace(/[^A-Za-z]/g, '').length;
  const operators = (compact.match(/[+\-*/^()]/g) || []).length;
  if (!letters && operators >= 2) return true;
  return false;
}

// V-skill-3 (arXiv 语料修订): 纯数值段 (页码/轴刻度/版本号/小数/百分比)。
// 与 V-skill-2 的纯数字排除互补: 那里防误判公式, 这里标记 text 段不送翻译。
export const PURE_NUM_RE = /^[\d\s.,%()/:;×\-–—]+$/;

// V-skill-3: 编号 display 公式 — looksLikeFormula 因 3+ 字母数学词 ("pdata","logD")
// 拒绝 GAN(1406.2661) 主式 V(D,G)=...(1)。特征: 居中 + 含关系运算符 + "(n)" 编号结尾。
// 要求居中是为了放过正文行文 (如 "we set x = 5 in case (1)" — 左对齐不居中)。
export function isNumberedFormula(text, centered) {
  if (!centered) return false;
  const t = String(text).trim();
  if (!t || t.length > 300) return false;
  if (/[\u4e00-\u9fff]/.test(t)) return false;
  if (!/[=≈≤≥≠∝→↔]/.test(t)) return false;
  return /\(\s*\d{1,3}\s*\)\s*[.,]?\s*$/.test(t);
}

// V-skill-3: 公式散件 — display 公式被 pdfjs 拆成多个超短段 (GAN p3: "min","G","max","D")。
// 特征: ≤8 字符、无 CJK、非纯数字、无 5+ 字母英文词,
// 且 (含数学字符 | 数学算子词 | ≤2 字母变量标识)。
const MATH_OP_WORDS = new Set(['min', 'max', 'lim', 'log', 'ln', 'exp', 'sin', 'cos',
  'tan', 'sup', 'inf', 'arg', 'det', 'dim', 'gcd', 'sgn', 'cov', 'var', 'mod', 'deg', 'ker']);
export function isFormulaScrap(text) {
  const s = String(text).trim();
  if (!s || s.length > 8) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return false;
  // V-skill-4 (1086 篇语料修订): ≤2 字符非 ASCII 数学字形 (Ω/□/私有区字形) —
  // display 公式残件 (SHORT 信号 39% 为此类, looksLikeFormula 因 compact<2 拒绝)
  if (s.length <= 2 && /[^\x00-\x7F]/.test(s)) return true;
  if (PURE_NUM_RE.test(s)) return false;
  if (/[A-Za-z]{5,}/.test(s)) return false;
  if (/[=≈≤≥≠∝→↔+\-*/×·∘^_~<>|∫∑∏√∂∇∈∼]/.test(s)) return true;
  if (MATH_OP_WORDS.has(s.toLowerCase())) return true;
  return /^[A-Za-z]{1,2}[′″]?$/.test(s);
}

// V-skill-3: 聚合相邻公式散件 — 散件及其相邻短公式段 (≤80 字符) 合并为一个 formula 段。
// 触发条件: 连续运行内至少含 1 个散件 (纯短公式运行不合并, 保持独立编号公式)。
export function mergeFormulaScraps(paras) {
  const out = [];
  let run = [];
  let runHasScrap = false;
  const flush = () => {
    if (!run.length) return;
    if (runHasScrap) {
      out.push({
        id: run[0].id, kind: 'formula',
        original: run.map(p => p.original.trim()).join(' '),
        translate: false, centered: false, refEntry: run.some(p => p.refEntry)
      });
    } else {
      out.push(...run);
    }
    run = [];
    runHasScrap = false;
  };
  for (const p of paras) {
    // V-skill-4: parse 链已标记 scrap:true; 兼容无标记的旧数据 (再探 isFormulaScrap)
    const scrap = p.kind === 'text' && (p.scrap === true || isFormulaScrap(p.original));
    const shortFormula = p.kind === 'formula' && p.original.trim().length <= 80;
    if (scrap || shortFormula) {
      run.push(p);
      if (scrap) runHasScrap = true;
    } else {
      flush();
      out.push(p);
    }
  }
  flush();
  return out;
}

// ===== 行/段落几何 (doc-translate.js:1457/1471/1494) =====
export function getLineBounds(lineItems, m) {
  const tf = it => (m ? composeTransform(m, it.transform) : it.transform);
  // item.width 是 PDF 用户空间宽度 (不含视口缩放); 显示视口放大后必须同倍缩放 (V1.7.51)
  const wScale = m ? (Math.hypot(m[0], m[1]) || 1) : 1;
  const sorted = lineItems.slice().sort((a, b) => tf(a)[4] - tf(b)[4]);
  const firstItem = sorted[0];
  const minX = tf(firstItem)[4];
  const maxX = sorted.reduce((mx, it) => Math.max(mx, tf(it)[4] + (it.width || 0) * wScale), 0);
  const y = tf(firstItem)[5];
  const fontSize = Math.abs(tf(firstItem)[0]) || 12;
  return { minX, maxX, y, fontSize };
}

export function isCenteredParagraph(lines, lineStart, lineEnd, m) {
  const centers = [];
  const lefts = [];
  const rights = [];
  for (let i = lineStart; i < lineEnd; i++) {
    const line = lines[i];
    if (!line || !line.items || !line.items.length) continue;
    const b = getLineBounds(line.items, m);
    centers.push((b.minX + b.maxX) / 2);
    lefts.push(b.minX);
    rights.push(b.maxX);
  }
  if (centers.length < 2) return false;
  const cSpread = Math.max(...centers) - Math.min(...centers);
  const lSpread = Math.max(...lefts) - Math.min(...lefts);
  const boxWidth = Math.max(...rights) - Math.min(...lefts);
  const tol = Math.max(6, boxWidth * 0.05);
  // 各行中心点对齐且左边缘参差 → 原文为居中排版
  return cSpread < tol && lSpread > tol;
}

export function getParagraphBox(lines, lineStart, lineEnd, m) {
  let minX = Infinity, maxX = -Infinity, top = Infinity, bottom = -Infinity;
  for (let i = lineStart; i < lineEnd; i++) {
    const line = lines[i];
    if (!line || !line.items || !line.items.length) continue;
    const b = getLineBounds(line.items, m);
    minX = Math.min(minX, b.minX);
    maxX = Math.max(maxX, b.maxX);
    top = Math.min(top, b.y - b.fontSize * 0.9);
    bottom = Math.max(bottom, b.y + b.fontSize * 0.3);
  }
  if (minX === Infinity) return null;
  return { left: minX, right: maxX, top: top, height: bottom - top };
}

// ===== 图形区域覆盖判定 (doc-translate.js:~1650) =====
// 段落包围盒被图形区域覆盖 ≥ 60% → 视为图内文字 (轴标签/图例/标注)
export function isCoveredByGraphicRegion(regions, box, scale) {
  if (!regions || !regions.length || !box) return false;
  const width = box.right - box.left;
  const area = width * box.height;
  if (width <= 0 || box.height <= 0) return false;
  const boxBottom = box.top + box.height;
  const s = Number(scale) > 0 ? Number(scale) : 1;
  let covered = 0;
  for (const r of regions) {
    const rl = r.left * s;
    const rr = r.right * s;
    const rt = r.top * s;
    const rb = r.bottom * s;
    const ix = Math.max(0, Math.min(box.right, rr) - Math.max(box.left, rl));
    const iy = Math.max(0, Math.min(boxBottom, rb) - Math.max(box.top, rt));
    covered += ix * iy;
  }
  return covered / area >= 0.6;
}

// ===== 图形区域检测 (doc-translate.js:1512, V1.2.2) =====
// 扫描 pdf.js OperatorList: 文本之外的位图与矢量路径 → 图形区域。
// 参数化注入 pdfjs 能力以保持本模块零依赖:
//   page    pdf.js 页对象 (getOperatorList)
//   viewport pdf.js 视口 (convertToViewportPoint)
//   OPS     pdfjsLib.OPS
// 兼容两代 constructPath 参数格式:
//   v4/v5: args = [paintOp(number), [packedDrawOps], minMax] (填充/描边内联, minMax 为内容空间包围盒)
//   ≤v3:   args = [opsArray, coordsArray], 后续独立 fill/stroke op
export async function detectGraphicRegions(page, viewport, OPS) {
  const boxes = [];
  try {
    const opList = await page.getOperatorList();
    const fns = opList.fnArray;
    const argsArr = opList.argsArray;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let pending = null; // { pts: [x0,y0,...], ctm }: 待绘制的路径点 (用户空间)
    let fillWhite = false;

    const pushUserBox = (x1, y1, x2, y2) => {
      const p1 = viewport.convertToViewportPoint(x1, y1);
      const p2 = viewport.convertToViewportPoint(x2, y2);
      boxes.push({
        left: Math.min(p1[0], p2[0]),
        right: Math.max(p1[0], p2[0]),
        top: Math.min(p1[1], p2[1]),
        bottom: Math.max(p1[1], p2[1])
      });
    };
    // 内容空间包围盒 → 经构造时刻 CTM → PDF 用户空间 → 视口
    const pushBoxViaCtm = (x1, y1, x2, y2, m) => {
      const corners = [applyTransform([x1, y1], m), applyTransform([x2, y1], m),
        applyTransform([x2, y2], m), applyTransform([x1, y2], m)];
      let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity;
      for (const q of corners) {
        ax = Math.min(ax, q[0]); ay = Math.min(ay, q[1]);
        bx = Math.max(bx, q[0]); by = Math.max(by, q[1]);
      }
      if (ax !== Infinity) pushUserBox(ax, ay, bx, by);
    };
    const flushPath = p => {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (let j = 0; j < p.pts.length; j += 2) {
        const q = applyTransform([p.pts[j], p.pts[j + 1]], p.ctm);
        x1 = Math.min(x1, q[0]);
        y1 = Math.min(y1, q[1]);
        x2 = Math.max(x2, q[0]);
        y2 = Math.max(y2, q[1]);
      }
      if (x1 !== Infinity) pushUserBox(x1, y1, x2, y2);
    };
    // v5 packed DrawOPS: moveTo=0(2坐标) lineTo=1(2) curveTo=2(6) quadraticCurveTo=3(4) closePath=4(0)
    const unpackDrawOps = packed => {
      const pts = [];
      let k = 0;
      while (k < packed.length) {
        const op = packed[k++];
        const n = (op === 0 || op === 1) ? 2 : op === 2 ? 6 : op === 3 ? 4 : 0;
        for (let j = 0; j < n; j += 2) pts.push(packed[k + j], packed[k + j + 1]);
        k += n;
      }
      return pts;
    };

    for (let i = 0; i < fns.length; i++) {
      const fn = fns[i];
      const args = argsArr[i];
      if (fn === OPS.save) {
        stack.push(ctm);
      } else if (fn === OPS.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform) {
        ctm = composeTransform(ctm, args);
      } else if (fn === OPS.constructPath) {
        if (typeof args[0] === 'number') {
          // pdfjs v4/v5: 绘制指令内联, 直接由 paintOp 判定填充/描边
          const paintOp = args[0];
          const minMax = args[2];
          let x1, y1, x2, y2;
          if (minMax && typeof minMax[0] === 'number') {
            x1 = minMax[0]; y1 = minMax[1]; x2 = minMax[2]; y2 = minMax[3];
          } else {
            const pts = args[1] ? unpackDrawOps(args[1][0]) : [];
            x1 = Infinity; y1 = Infinity; x2 = -Infinity; y2 = -Infinity;
            for (let j = 0; j < pts.length; j += 2) {
              x1 = Math.min(x1, pts[j]); y1 = Math.min(y1, pts[j + 1]);
              x2 = Math.max(x2, pts[j]); y2 = Math.max(y2, pts[j + 1]);
            }
          }
          const isFill = paintOp === OPS.fill || paintOp === OPS.eoFill;
          const isFillStroke = paintOp === OPS.fillStroke || paintOp === OPS.eoFillStroke ||
            paintOp === OPS.closeFillStroke || paintOp === OPS.closeEOFillStroke;
          const isStroke = paintOp === OPS.stroke || paintOp === OPS.closeStroke;
          if ((isFill && !fillWhite) || isFillStroke || isStroke) {
            if (x1 !== undefined && x1 !== Infinity) pushBoxViaCtm(x1, y1, x2, y2, ctm);
          }
        } else {
          // pdfjs ≤v3: 路径构造与绘制分离
          const pathOps = args[0];
          const coords = args[1];
          const pts = [];
          let k = 0;
          for (const op of pathOps) {
            if (op === OPS.moveTo || op === OPS.lineTo) {
              pts.push(coords[k], coords[k + 1]);
              k += 2;
            } else if (op === OPS.curveTo) {
              pts.push(coords[k], coords[k + 1], coords[k + 2], coords[k + 3], coords[k + 4], coords[k + 5]);
              k += 6;
            } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
              pts.push(coords[k], coords[k + 1], coords[k + 2], coords[k + 3]);
              k += 4;
            } else if (op === OPS.rectangle) {
              const x = coords[k], y = coords[k + 1], w = coords[k + 2], h = coords[k + 3];
              pts.push(x, y, x + w, y, x, y + h, x + w, y + h);
              k += 4;
            }
          }
          // PDF 语义: 路径坐标按构造时刻的 CTM 变换
          pending = { pts: pts, ctm: ctm.slice() };
        }
      } else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat ||
        fn === OPS.paintInlineImageXObject || fn === OPS.paintInlineImageXObjectRepeat ||
        fn === OPS.paintImageMaskXObject || fn === OPS.paintImageMaskXObjectGroup ||
        fn === OPS.paintImageMaskXObjectRepeat) {
        // 位图以单位正方形 [0,0]-[1,1] 经当前 CTM 绘制
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const px of [0, 1]) {
          for (const py of [0, 1]) {
            const q = applyTransform([px, py], ctm);
            x1 = Math.min(x1, q[0]);
            y1 = Math.min(y1, q[1]);
            x2 = Math.max(x2, q[0]);
            y2 = Math.max(y2, q[1]);
          }
        }
        pushUserBox(x1, y1, x2, y2);
      } else if (fn === OPS.fill || fn === OPS.eoFill) {
        // 白色填充多为背景矩形/高亮底色, 不算图形
        if (pending && !fillWhite) flushPath(pending);
        pending = null;
      } else if (fn === OPS.stroke || fn === OPS.closeStroke || fn === OPS.fillStroke ||
        fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) {
        if (pending) flushPath(pending);
        pending = null;
      } else if (fn === OPS.endPath) {
        pending = null;
      } else if (fn === OPS.setFillRGBColor) {
        // v5 传 "#rrggbb" 字符串; ≤v3 传 r/g/b 数值
        if (typeof args[0] === 'string') {
          const h = args[0];
          const r = parseInt(h.slice(1, 3), 16);
          const g = parseInt(h.slice(3, 5), 16);
          const b = parseInt(h.slice(5, 7), 16);
          fillWhite = r >= 246 && g >= 246 && b >= 246;
        } else {
          fillWhite = args[0] >= 246 && args[1] >= 246 && args[2] >= 246;
        }
      } else if (fn === OPS.setFillGray) {
        fillWhite = args[0] >= 0.965;
      } else if (fn === OPS.setFillCMYKColor) {
        fillWhite = args[0] <= 0.04 && args[1] <= 0.04 && args[2] <= 0.04 && args[3] <= 0.04;
      } else if (fn === OPS.setFillColorN) {
        fillWhite = false; // 图案/特殊色彩空间, 视为非白
      }
    }
  } catch (e) {
    return [];
  }
  // 过滤装饰性细线 (下划线/表格框线): 任一维 < 2pt 的包围盒丢弃
  const thick = boxes.filter(b => (b.right - b.left) >= 2 && (b.bottom - b.top) >= 2);
  // 合并重叠/邻近包围盒为整体图形区域
  const merged = mergeGraphicBoxes(thick, 4);
  // 丢弃杂散小区域 (< 6x6pt) 与整页背景区域 (≥ 70% 页面积)
  const pageArea = viewport.width * viewport.height;
  return merged.filter(b =>
    (b.right - b.left) >= 6 && (b.bottom - b.top) >= 6 &&
    (b.right - b.left) * (b.bottom - b.top) < pageArea * 0.7
  );
}

function mergeGraphicBoxes(boxes, gap) {
  const list = boxes.slice();
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.left - gap <= b.right && b.left - gap <= a.right &&
          a.top - gap <= b.bottom && b.top - gap <= a.bottom) {
          list[i] = {
            left: Math.min(a.left, b.left),
            top: Math.min(a.top, b.top),
            right: Math.max(a.right, b.right),
            bottom: Math.max(a.bottom, b.bottom)
          };
          list.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  return list;
}

// ===== UTF-8 字节数 (lib/translator.js:173) =====
export function utf8Len(text) {
  if (!text) return 0;
  const s = String(text);
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; } // 代理对
    else bytes += 3;
  }
  return bytes;
}

// ===== 按字节上限切分 (doc-translate.js:4179) =====
// 先按行边界, 单行超限再按句子边界, 超长单句按字符(码点)硬切 (不拆代理对)
export function splitText(text, maxBytes) {
  const chunks = [];
  const lines = text.split('\n');
  let current = '';

  for (const line of lines) {
    if (current && utf8Len(current + '\n' + line) > maxBytes) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? current + '\n' + line : line;
    }
  }
  if (current) chunks.push(current);

  const final = [];
  for (const chunk of chunks) {
    if (utf8Len(chunk) <= maxBytes) { final.push(chunk); continue; }
    const sentences = chunk.split(/(?<=[.!?;。！？；])\s+/);
    let cur = '';
    for (const s of sentences) {
      if (utf8Len(s) > maxBytes) {
        if (cur) { final.push(cur); cur = ''; }
        let piece = '';
        let pieceBytes = 0;
        for (const ch of Array.from(s)) {
          const b = utf8Len(ch);
          if (pieceBytes + b > maxBytes) { final.push(piece); piece = ch; pieceBytes = b; }
          else { piece += ch; pieceBytes += b; }
        }
        if (piece) { final.push(piece); }
      } else if (utf8Len(cur + (cur ? ' ' : '') + s) > maxBytes) {
        if (cur) final.push(cur);
        cur = s;
      } else {
        cur = cur ? cur + ' ' + s : s;
      }
    }
    if (cur) final.push(cur);
  }
  return final;
}
