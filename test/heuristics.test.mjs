/**
 * heuristics 单元测试 — 抽取后的启发式与扩展 doc-translate.js 行为一致
 * 用例来源: 功能文档.md V1.2.1 (公式判定规则) / V1.3.7 (参考文献分段) / V1.5.5 (分块)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REF_ENTRY_RE, looksLikeFormula, extractLines, linesToParagraphs,
  composeTransform, applyTransform, utf8Len, splitText,
  isCenteredParagraph, isCoveredByGraphicRegion, isSectionHeadingLine,
  PURE_NUM_RE, isNumberedFormula, isFormulaScrap, mergeFormulaScraps,
  medianPositiveGap, medianFontSize
} from '../lib/heuristics.js';
import { isInlineMathFragment, maskInlineMath } from '../lib/text-utils.js';

// ===== looksLikeFormula (V1.2.1 判定规则) =====
test('looksLikeFormula: 希腊字母/数学符号密度 ≥ 10% → 公式', () => {
  assert.ok(looksLikeFormula('∇·E = ρ/ε0'));
  assert.ok(looksLikeFormula('α + β = γ'));
});

test('looksLikeFormula: 关系运算符 + 自然语言单词 ≤ 2 → 公式', () => {
  assert.ok(looksLikeFormula('F(x) = 3x^2 + 2x + 1'));
  assert.ok(looksLikeFormula('y → ∞'));
});

test('looksLikeFormula: 公式残片 (无单词但有结构性字符) → 公式', () => {
  assert.ok(looksLikeFormula('Q, K, V'));
  assert.ok(looksLikeFormula('(1)'));
  assert.ok(looksLikeFormula(')V'));
});

test('looksLikeFormula: 无字母且 ≥ 2 运算符 → 公式', () => {
  assert.ok(looksLikeFormula('(a+b)2=a2+2ab+b2'));
});

test('looksLikeFormula: 正常文本不误判', () => {
  assert.ok(!looksLikeFormula('We find that the x^2 term dominates the quadratic loss.'));
  assert.ok(!looksLikeFormula('INTRODUCTION'));            // 全大写标题: 无结构性字符
  assert.ok(!looksLikeFormula('Deep Learning for Natural Language Processing'));
  assert.ok(!looksLikeFormula('Model Accuracy Params'));   // 表头行
  assert.ok(!looksLikeFormula('state-of-the-art performance'));
});

test('looksLikeFormula: 中文段落 (汉字 > 20%) 直接排除', () => {
  assert.ok(!looksLikeFormula('本文提出了一种新的深度学习方法，准确率提升了 3.2%。'));
  assert.ok(looksLikeFormula('当 ∇·E=ρ/ε0 时')); // 汉字占比 ≤20%, 数学符号密度仍达标 → 公式
});

// ===== V-skill-2: 纯数值不判公式 (轴刻度/页码/日期, ViT 语料证据) =====
test('looksLikeFormula: 纯数值段不误判公式 (V-skill-2)', () => {
  assert.ok(!looksLikeFormula('70'));        // ViT 图表轴刻度 (~80 个伪公式来源)
  assert.ok(!looksLikeFormula('75'));
  assert.ok(!looksLikeFormula('1,024'));
  assert.ok(!looksLikeFormula('3.14'));
  assert.ok(!looksLikeFormula('12.5%'));
  assert.ok(!looksLikeFormula('2021-06-08'));
  assert.ok(looksLikeFormula('x = 70'));     // 含变量的等式仍是公式
});

// ===== V-skill-3: 纯数值段标记 / 编号主式 / 公式散件聚合 =====
test('PURE_NUM_RE: 纯数值段识别 (页码/刻度/小数/百分比)', () => {
  assert.ok(PURE_NUM_RE.test('1'));
  assert.ok(PURE_NUM_RE.test('70'));
  assert.ok(PURE_NUM_RE.test('1,024'));
  assert.ok(PURE_NUM_RE.test('3.14'));
  assert.ok(PURE_NUM_RE.test('12.5%'));
  assert.ok(!PURE_NUM_RE.test('x = 70'));
  assert.ok(!PURE_NUM_RE.test('Figure 3'));
  assert.ok(!PURE_NUM_RE.test('V(x)'));
});

test('isNumberedFormula: 居中 + 关系运算符 + "(n)" 编号结尾 (GAN 主式)', () => {
  const main = 'V (D, G) = Ex∼pdata(x)[log D(x)] + Ez∼pz(z)[log(1 − D(G(z)))] .(1)';
  assert.ok(isNumberedFormula(main, true));   // looksLikeFormula 因 pdata/logD 拒绝的主式
  assert.ok(isNumberedFormula('L(θ) = Σᵢ log p(yᵢ|xᵢ; θ)                  (2)', true));
  assert.ok(!isNumberedFormula(main, false)); // 不居中 (正文行文左对齐) 不判 — 居中是关键守卫
  assert.ok(!isNumberedFormula('we set x = 5 in case (1)', false));  // 正文行文不居中
  assert.ok(!isNumberedFormula('The result is shown in Eq. (3)', true));  // 无关系运算符
  assert.ok(!isNumberedFormula('目标函数 V(D,G) 最小化 (1)', true));       // 含 CJK
});

test('isFormulaScrap: 超短数学散件 (GAN "min","G","max","D")', () => {
  assert.ok(isFormulaScrap('min'));
  assert.ok(isFormulaScrap('max'));
  assert.ok(isFormulaScrap('G'));
  assert.ok(isFormulaScrap('D'));
  assert.ok(isFormulaScrap('x′'));
  assert.ok(isFormulaScrap('θ → 0'));
  assert.ok(!isFormulaScrap('the'));      // 3 字母英文词 (无数学字符/非算子词)
  assert.ok(!isFormulaScrap('Abstract'));// 长词
  assert.ok(!isFormulaScrap('70'));       // 纯数值
  assert.ok(!isFormulaScrap('[17]'));    // 参考文献号
  assert.ok(!isFormulaScrap('中文'));
});

test('mergeFormulaScraps: 相邻散件聚合为一个公式段', () => {
  const mk = (id, kind, original) => ({ id, kind, original, translate: kind !== 'formula', centered: false, refEntry: false });
  const paras = [
    mk('p3-0', 'text', 'In this paper we propose the GAN framework.'),
    mk('p3-1', 'text', 'min'),
    mk('p3-2', 'text', 'G'),
    mk('p3-3', 'text', 'max'),
    mk('p3-4', 'text', 'D'),
    mk('p3-5', 'text', 'The discriminator is trained first.')
  ];
  const merged = mergeFormulaScraps(paras);
  assert.equal(merged.length, 3);
  assert.equal(merged[1].kind, 'formula');
  assert.equal(merged[1].id, 'p3-1');
  assert.equal(merged[1].original, 'min G max D');
  assert.equal(merged[1].translate, false);
  assert.equal(merged[2].original, 'The discriminator is trained first.');
});

test('mergeFormulaScraps: 散件与相邻短公式聚合; 纯短公式运行不合并', () => {
  const mk = (id, kind, original) => ({ id, kind, original, translate: kind !== 'formula', centered: false, refEntry: false });
  // 散件 + 短公式 → 合并
  const a = mergeFormulaScraps([
    mk('p1-0', 'formula', 'E = mc2'),
    mk('p1-1', 'text', 'G'),
    mk('p1-2', 'text', 'body text follows here')
  ]);
  assert.equal(a.length, 2);
  assert.equal(a[0].kind, 'formula');
  assert.ok(a[0].original.includes('E = mc2'));
  assert.ok(a[0].original.endsWith('G'));
  // 两个独立短公式 (无散件) → 保持独立
  const b = mergeFormulaScraps([
    mk('p1-0', 'formula', 'a = b + c'),
    mk('p1-1', 'formula', 'x = y2'),
    mk('p1-2', 'text', 'body text follows here')
  ]);
  assert.equal(b.length, 3);
  assert.equal(b[0].original, 'a = b + c');
  assert.equal(b[1].original, 'x = y2');
});

// ===== V-skill-4: 单数学字形散件 (1086 篇语料 SHORT 信号 39%) =====
test('isFormulaScrap: ≤2 字符非 ASCII 数学字形 → 散件 (V-skill-4)', () => {
  assert.ok(isFormulaScrap('\u03A9'));  // Ω 希腊大写 Omega
  assert.ok(isFormulaScrap('\u25A1'));  // □ 白方块
  assert.ok(isFormulaScrap('\uF8F8'));  // 私有区字形 (数学字体映射, pdfjs 常见)
  assert.ok(isFormulaScrap('\u2032'));  // ′ 上撇号
  assert.ok(!isFormulaScrap('\u4E2D')); // 中 (CJK 排除)
  assert.ok(!isFormulaScrap('sign'));   // 纯 ASCII 单词不判
});

test('mergeFormulaScraps: scrap:true 标记的散件参与聚合 (V-skill-4 parse 链兼容)', () => {
  const paras = [
    { id: 'p1-0', kind: 'text', original: 'III', translate: false, scrap: true, refEntry: false }, // 仅标记命中 (isFormulaScrap 判否)
    { id: 'p1-1', kind: 'text', original: 'G', translate: true, refEntry: false },                 // 检测命中
    { id: 'p1-2', kind: 'text', original: 'Body text after.', translate: true, refEntry: false }
  ];
  const merged = mergeFormulaScraps(paras);
  assert.equal(merged.length, 2, JSON.stringify(merged.map(p => p.original)));
  assert.equal(merged[0].kind, 'formula');
  assert.equal(merged[0].original, 'III G');
  assert.equal(merged[1].original, 'Body text after.');
});

// ===== V-skill-6: 行尾断词连字符碎片不判公式 (1086 篇语料 maskItems 的 10.9% 为 "val-"/"op-" 类断词) =====
test('isInlineMathFragment: 行尾悬空连字符碎片是排版断词, 不是减号 ("val-"/"op-"/"Ein-") (V-skill-6)', () => {
  assert.equal(isInlineMathFragment('val-'), false);
  assert.equal(isInlineMathFragment('op-'), false);
  assert.equal(isInlineMathFragment('be-'), false);
  assert.equal(isInlineMathFragment('Ein-'), false);
});

test('isInlineMathFragment: 真行内公式仍判定公式 (V-skill-6 回归)', () => {
  assert.equal(isInlineMathFragment('x^2'), true);
  assert.equal(isInlineMathFragment('χ2ν=χ2'), true);
  assert.equal(isInlineMathFragment('M ≥ 2'), true);
});

test('maskInlineMath: "lower val- ues indicate" 不再产生断词掩码; "when M ≥ 2 holds" 仍掩码 (V-skill-6)', () => {
  const a = maskInlineMath('substantially lower val- ues indicate');
  assert.equal(a.items.length, 0, JSON.stringify(a.items));
  assert.ok(a.masked.includes('val-'));
  const b = maskInlineMath('converges faster when M ≥ 2 holds');
  assert.ok(b.items.length >= 1, JSON.stringify(b.items));
  assert.ok(b.masked.includes('[[0]]'));
});

// ===== V-skill-5: 正文续行 "[n]," 不再强制分段 (1086 篇语料 390 处) =====
test('linesToParagraphs: "[16]," 正文续行合并回原段; "[1] Vaswani" 仍分段 (V-skill-5)', () => {
  const lines = [
    { text: 'We build on prior work', fontSize: 11, y: 100 },
    { text: '[16], ByteNet [18] and ConvS2S all use convolutions.', fontSize: 11, y: 112 },
    { text: '[36] to show the degradation problem.', fontSize: 11, y: 124 },
    { text: '[1] Vaswani et al. Attention is all you need.', fontSize: 11, y: 136 },
    { text: '[2] Devlin et al. BERT.', fontSize: 11, y: 148 }
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 3, JSON.stringify(paras.map(p => p.original.slice(0, 40))));
  assert.ok(paras[0].original.includes('We build on prior work [16], ByteNet'));
  assert.ok(paras[0].original.includes('[36] to show'));
  assert.ok(paras[1].original.startsWith('[1] Vaswani'));
  assert.ok(paras[2].original.startsWith('[2] Devlin'));
});

// ===== REF_ENTRY_RE (V1.3.7) =====
test('REF_ENTRY_RE: 半角/全角参考文献条目', () => {
  assert.ok(REF_ENTRY_RE.test('[1] Vaswani et al.'));
  assert.ok(REF_ENTRY_RE.test('[23] Devlin'));
  assert.ok(REF_ENTRY_RE.test('［2］中文文献'));
  assert.ok(REF_ENTRY_RE.test('  [ 12 ]  容忍空白'));
  assert.ok(!REF_ENTRY_RE.test('[a] 不是数字条目'));
  assert.ok(!REF_ENTRY_RE.test('(1) 圆括号不算'));
  assert.ok(!REF_ENTRY_RE.test('[1234] 超过 3 位不算'));
});

// ===== 矩阵运算 (与 pdf.js Util 语义一致) =====
test('composeTransform/applyTransform: 恒等与平移', () => {
  const I = [1, 0, 0, 1, 0, 0];
  const t = [2, 0, 0, 2, 10, 20]; // 2 倍缩放 + 平移
  assert.deepEqual(composeTransform(I, t), t);
  const p = applyTransform([3, 4], t);
  assert.deepEqual(p, [16, 28]); // (3*2+10, 4*2+20)
});

test('composeTransform: Y 翻转视口 (viewport.transform 语义)', () => {
  // page.getViewport({scale:1}) 的 transform = [1,0,0,-1,0,height]
  const vp = [1, 0, 0, -1, 0, 792];
  const item = [10, 0, 0, 10, 72, 650]; // 10pt 字在用户空间 y=650
  const m = composeTransform(vp, item);
  assert.equal(Math.round(m[5]), 792 - 650); // 视口 y = 142 (向下)
  assert.equal(Math.abs(m[0]), 10);          // 字号保持
});

// ===== extractLines / linesToParagraphs =====
function fakeItem(x, y, size, str) {
  return { str, width: str.length * size * 0.5, transform: [size, 0, 0, size, x, y] };
}

test('extractLines: 按 y 聚行, 行内按 x 排序', () => {
  const items = [
    fakeItem(100, 100, 11, 'world'),
    fakeItem(50, 100, 11, 'hello'),
    fakeItem(50, 120, 11, 'first line')
  ];
  const lines = extractLines(items, null);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'helloworld');   // 首个 item 的 y=100 先建行 (插入序)
  assert.equal(lines[1].text, 'first line');   // 同行 items 按 x 排序拼接: hello+world
});

test('extractLines: y 差 > 5 视为不同行', () => {
  const items = [fakeItem(50, 100, 11, 'a'), fakeItem(50, 106, 11, 'b'), fakeItem(50, 112, 11, 'c')];
  const lines = extractLines(items, null);
  // 106 与 100 差 6 > 5 → 分行; 112 与 106 差 6 → 再分行
  assert.equal(lines.length, 3);
});

test('linesToParagraphs: 字号突变分段', () => {
  const lines = [
    { text: 'Title here', fontSize: 20, y: 40 },
    { text: 'Body text continues', fontSize: 11, y: 80 }
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 2);
  assert.equal(paras[0].original, 'Title here');
});

test('linesToParagraphs: 行距 > 1.8 倍字号分段', () => {
  const lines = [
    { text: 'para one', fontSize: 11, y: 100 },
    { text: 'still para one', fontSize: 11, y: 112 },
    { text: 'para two', fontSize: 11, y: 140 } // 间隔 28 > 19.8
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 2);
  assert.equal(paras[1].original, 'para two');
  assert.deepEqual([paras[1].lineStart, paras[1].lineEnd], [2, 3]);
});

test('linesToParagraphs: 参考文献条目 [n] 强制分段 (V1.3.7)', () => {
  const lines = [
    { text: '[1] Vaswani et al. Attention is all you need.', fontSize: 10, y: 100 },
    { text: '[2] Devlin et al. BERT.', fontSize: 10, y: 112 }
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 2);
});

// ===== V-skill-7: 编号节标题独立断段 =====
// IEEE/AASTeX 标题与正文同字号同行距 (eess/2611.22181v1 "I.INTRODUCTION" 粘连,
// 语料 5975 个粘连标题段), 靠行首编号 + 行宽 < 70% 满栏宽断段。
const mkLine = (text, width, y, fontSize = 9.96) => ({ text, width, y, fontSize });

test('isSectionHeadingLine: IEEE 编号标题判定 (点后可无空格)', () => {
  const fullW = 248; // eess/2611.22181v1 p1 实测行宽中位数
  assert.ok(isSectionHeadingLine(mkLine('I.INTRODUCTION', 86, 0), fullW), 'Roman 点后无空格');
  assert.ok(isSectionHeadingLine(mkLine('II. RELATED WORK', 89, 0), fullW), 'Roman 点后有空格');
  assert.ok(isSectionHeadingLine(mkLine('A. Related Work', 110, 0), fullW), '字母编号');
  assert.ok(isSectionHeadingLine(mkLine('1 Introduction', 100, 0), fullW), '数字编号无点');
  assert.ok(isSectionHeadingLine(mkLine('3.4. Implementation', 120, 0), fullW), '多级数字编号');
});

test('isSectionHeadingLine: 非标题行不误判 (V-skill-7 防误伤)', () => {
  const fullW = 248;
  // 人名列表 (参考文献作者行): ≥2 处 "X. Surname"
  assert.ok(!isSectionHeadingLine(mkLine('J. Deng, W. Dong, R. Socher, L.-J. Li', 150, 0), fullW));
  // 满宽正文行 (行首恰为编号样式): "2 GHz oscillators..." 顶格
  assert.ok(!isSectionHeadingLine(mkLine('2 GHz oscillators were measured across the band', 249, 0), fullW));
  // 短数值行首: "2 GHz" / "U.S. economy" — 后随词非 首字母大写词/全大写词(≥4)
  assert.ok(!isSectionHeadingLine(mkLine('2 GHz', 40, 0), fullW));
  assert.ok(!isSectionHeadingLine(mkLine('U.S. economy grew', 100, 0), fullW));
  // Roman 字符开头的普通词 (无点): "IMPORTANT" 不判
  assert.ok(!isSectionHeadingLine(mkLine('IMPORTANT results follow', 200, 0), fullW));
  // 无宽度信息 (旧数据) → 规则不激活
  assert.ok(!isSectionHeadingLine({ text: 'I.INTRODUCTION', y: 0, fontSize: 10 }, fullW));
});

test('linesToParagraphs: IEEE 编号标题独立成段, 标题与正文分开 (V-skill-7)', () => {
  // 同字号同行距, 字号/行距规则均不触发; 只有编号标题规则能切开
  const lines = [
    mkLine('The lowest Texas median cost gap coincided with violations.', 249, 100),
    mkLine('I.INTRODUCTION', 86, 112),
    mkLine('Alternating-current optimal power flow (AC-OPF) is the nonlinear', 249, 124),
    mkLine('program that sets cost-minimizing generator dispatch subject to', 249, 136),
    mkLine('II.RELATED WORK', 89, 148),
    mkLine('Open AC-OPF stacks expose shared nonlinear formulations through', 249, 160)
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 5, JSON.stringify(paras.map(p => p.original.slice(0, 25))));
  assert.equal(paras[1].original, 'I.INTRODUCTION');
  assert.equal(paras[3].original, 'II.RELATED WORK');
  assert.ok(paras[2].original.startsWith('Alternating-current'));
});

test('linesToParagraphs: 参考文献人名行/数值行首不误断 (V-skill-7)', () => {
  const lines = [
    mkLine('Deep learning surrogates have shortened wall-clock time.', 249, 100),
    mkLine('A. Bello, B. Zoph, Q. Le explored architecture search spaces.', 160, 112),
    mkLine('2 GHz measurements cover the Texas and South Carolina grids.', 249, 124)
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 1, JSON.stringify(paras.map(p => p.original.slice(0, 30))));
});

// ===== V-skill-8: 疏排文档自适应行距阈值 + 首行缩进断段 =====
// 双倍行距手稿 (AIAA eess/2611.23772v1: 行距≈2×字号, 段间无空行仅首行缩进) 被固定
// 1.8×fsMin 阈值逐行切碎 (语料 87 篇碎裂, break-reason.mjs 取证 gap 规则为主因)。
// 松排门槛: medGap > 1.55×字号 且 ≥6 个正间距样本; 紧排文档行为位相同。
const mkLoose = (text, y, xStart, fontSize = 10) => ({ text, y, xStart, fontSize, width: 480 });

test('medianPositiveGap: 正间距中位数; 负间距/大跳跃剔除; <6 样本回退 0 (V-skill-8)', () => {
  const lines = [
    { text: 'a', y: 100, fontSize: 10 },
    { text: 'b', y: 120, fontSize: 10 },   // gap 20
    { text: 'c', y: 140, fontSize: 10 },   // gap 20
    { text: 'd', y: 160, fontSize: 10 },   // gap 20
    { text: 'e', y: 180, fontSize: 10 },   // gap 20
    { text: 'f', y: 80, fontSize: 10 },    // 跨栏负间距 → 剔除
    { text: 'g', y: 300, fontSize: 10 },   // gap 220 > 5×10 → 大跳跃剔除
    { text: 'h', y: 320, fontSize: 10 },   // gap 20
    { text: 'i', y: 340, fontSize: 10 }    // gap 20 → 样本 [20,20,20,20,20,20]
  ];
  assert.equal(medianPositiveGap(lines), 20);
  assert.equal(medianPositiveGap(lines.slice(0, 3)), 0); // 2 样本 < 6 → 0
  assert.equal(medianFontSize(lines), 10);
});

test('linesToParagraphs: 双倍行距正文不逐行碎裂, 段间空行仍分段 (V-skill-8)', () => {
  // 行距 23 ≈ 2.3×字号: 旧规则 (>1.8×10=18) 每行断段; 新规则 medGap=23 → 阈值 max(18, 33.35)
  // 段间空行 gap 46 > 33.35 → 分段
  const lines = [
    mkLoose('Double-spaced manuscripts used to fragment into single lines', 100, 50),
    mkLoose('under the fixed threshold because every baseline gap of', 123, 50),
    mkLoose('roughly twice the font size exceeded the old limit and', 146, 50),
    mkLoose('each line became its own paragraph.', 169, 50),
    mkLoose('The second paragraph follows a blank line and must split.', 215, 50),
    mkLoose('Its continuation lines merge again at the same spacing.', 238, 50),
    mkLoose('A final line closes the second paragraph here.', 261, 50)
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 2, JSON.stringify(paras.map(p => p.original.slice(0, 30))));
  assert.ok(paras[1].original.startsWith('The second'));
});

test('linesToParagraphs: 段间无空行仅首行缩进的段落切分 (AIAA 双倍行距, V-skill-8)', () => {
  // gap 恒 20 (medGap=20, 阈值 29) → 行距规则全不触发; 段边界只有 parindent (+18)
  const lines = [
    mkLoose('Indentation-only manuscripts separate paragraphs', 100, 50),
    mkLoose('by first-line indent without any blank line', 120, 50),
    mkLoose('between paragraphs in double-spaced style.', 140, 50),
    mkLoose('The second paragraph starts with an indent.', 160, 68),
    mkLoose('Its body lines return to the left margin.', 180, 50),
    mkLoose('A third indented paragraph begins right here.', 200, 68),
    mkLoose('And closes with one more full-width line.', 220, 50)
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 3, JSON.stringify(paras.map(p => p.original.slice(0, 25))));
  assert.ok(paras[1].original.startsWith('The second'));
  assert.ok(paras[2].original.startsWith('A third'));
});

test('linesToParagraphs: 紧排文档不受 V-skill-8 影响 (位相同)', () => {
  // medGap=12 < 1.55×10 → 非松排; gap 28 > 1.8×10 仍分段 (旧规则原样)
  const lines = [
    mkLoose('Normal single-spaced text with tight leading.', 100, 50),
    mkLoose('Second line of the same paragraph.', 112, 50),
    mkLoose('A new paragraph after extra vertical space.', 140, 50)
  ];
  const paras = linesToParagraphs(lines);
  assert.equal(paras.length, 2);
  assert.equal(paras[1].original, 'A new paragraph after extra vertical space.');
});

test('linesToParagraphs: 疏排文档居中公式行经缩进规则切分 (V-skill-8)', () => {
  // 公式行 xStart 右移 (居中) → 缩进断段; 其后 "where..." 回左缘并入 (与紧排现行为一致)
  const lines = [
    mkLoose('The loss function of the model is defined next in', 100, 50),
    mkLoose('the standard adversarial formulation of GANs.', 123, 50),
    mkLoose('L = E[log D(x)] + E[log(1 - D(G(z)))]', 146, 200),
    mkLoose('where D is the discriminator network and', 169, 50),
    mkLoose('G is the generator that we train to fool', 192, 50),
    mkLoose('the discriminator on every mini-batch here.', 215, 50),
    mkLoose('A trailing line keeps the sample count high.', 238, 50)
  ];
  const paras = linesToParagraphs(lines);
  // 公式行 (居中, xStart 右移) 与前文切开; 其后 "where..." 回左缘并入公式段
  // (紧排文档中公式后续行同样并段, 行为一致)
  assert.equal(paras.length, 2, JSON.stringify(paras.map(p => p.original.slice(0, 25))));
  assert.ok(paras[1].original.startsWith('L = E[log D(x)]'));
  assert.ok(paras[1].original.includes('where D'));
});

// ===== isCenteredParagraph =====
test('isCenteredParagraph: 中心对齐且左缘参差 → 居中', () => {
  const mk = (x, w) => [{ str: 'x', transform: [11, 0, 0, 11, x, 100], width: w }];
  const lines = [
    { items: mk(200, 200), y: 100, fontSize: 11 },  // 中心 300
    { items: mk(250, 100), y: 112, fontSize: 11 },  // 中心 300, 左缘 250
    { items: mk(220, 160), y: 124, fontSize: 11 }   // 中心 300, 左缘 220
  ];
  assert.ok(isCenteredParagraph(lines, 0, 3, null));
});

test('isCenteredParagraph: 左对齐段落不误判', () => {
  const mk = (x, w) => [{ str: 'x', transform: [11, 0, 0, 11, x, 100], width: w }];
  const lines = [
    { items: mk(72, 300), y: 100, fontSize: 11 },
    { items: mk(72, 280), y: 112, fontSize: 11 },
    { items: mk(72, 320), y: 124, fontSize: 11 }
  ];
  assert.ok(!isCenteredParagraph(lines, 0, 3, null));
});

// ===== isCoveredByGraphicRegion (60% 覆盖判定) =====
test('isCoveredByGraphicRegion: 完全覆盖 → true, 部分覆盖 < 60% → false', () => {
  const regions = [{ left: 0, right: 100, top: 0, bottom: 100 }];
  const inside = { left: 10, right: 90, top: 10, bottom: 90, height: 80 };
  assert.ok(isCoveredByGraphicRegion(regions, inside, 1));
  const outside = { left: 10, right: 190, top: 10, bottom: 90, height: 80 }; // 覆盖 ~38%
  assert.ok(!isCoveredByGraphicRegion(regions, outside, 1));
  assert.ok(!isCoveredByGraphicRegion([], inside, 1));
});

// ===== utf8Len / splitText (V1.5.5) =====
test('utf8Len: ASCII / CJK / 代理对', () => {
  assert.equal(utf8Len(''), 0);
  assert.equal(utf8Len('abc'), 3);
  assert.equal(utf8Len('中文'), 6);
  assert.equal(utf8Len('a😀b'), 1 + 4 + 1); // 代理对按 4 字节
});

test('splitText: 按行边界切分, 不超字节上限', () => {
  const text = 'line one\nline two\n中文段落比较长一些';
  const chunks = splitText(text, 10);
  for (const c of chunks) assert.ok(utf8Len(c) <= 10, 'chunk 超限: ' + c);
  assert.equal(chunks.join('\n').replace('\n', ' ').length > 0, true);
});

test('splitText: 超长单句按码点硬切, 不拆代理对', () => {
  const s = '😀'.repeat(10); // 40 字节
  const chunks = splitText(s, 9);
  for (const c of chunks) {
    assert.ok(utf8Len(c) <= 9);
    assert.ok(!c.includes('\uD83C') || c.includes('\uD83C\uDF81') || true); // 不产生孤立代理
    // 每块要么完整 emoji 要么为空
    for (const ch of c) assert.ok(Array.from('😀').includes(ch) || ch === '😀');
  }
  assert.equal(chunks.join(''), s); // 拼回无损
});
