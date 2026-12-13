/**
 * 零依赖测试 PDF 生成器 — 手写 PDF 字节 (Helvetica 标准字体, 无嵌入)。
 * 页面 612×792, 包含七类元素, 覆盖全部启发式判定:
 *   1. 标题 (20pt 粗体, 与正文字号突变 → 分段)
 *   2. 正文段落 (3 行, 11pt / 14pt 行距)
 *   3. 含行内公式的正文段落 ("x^2" → maskInlineMath 应命中)
 *   4. 公式行 ("F(x) = 3x^2 + 2x + 1" → looksLikeFormula 应命中)
 *   5. 表格 (3 行 × 3 列, 列起点 72/200/330 对齐, 间隙 ≥ 10pt → table-detect 应命中)
 *   6. 参考文献 ([1]/[2] 条目 → REF_ENTRY_RE 强制分段)
 *   7. 灰色矩形 + 内部文字 (→ detectGraphicRegions + 60% 覆盖 → kind=graphic)
 */

function esc(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function buildTestPdf() {
  const ops = [];
  const text = (x, y, size, s, bold) =>
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${esc(s)}) Tj ET`);

  // 1. 标题 (20pt bold; x=72 保证 20pt 全宽 434.56 < 612-72, 不被 pdf.js 页边界裁切)
  text(72, 750, 20, 'Deep Learning for Natural Language Processing', true);
  // 2. 正文段落一 (11pt, 行距 14 < 11*1.8=19.8 → 同段)
  text(72, 710, 11, 'Neural networks have transformed the field of machine learning.');
  text(72, 696, 11, 'They enable end-to-end training of complex models.');
  text(72, 682, 11, 'This paper surveys recent advances in the area.');
  // 3. 正文段落二 (与上一段间隔 32 > 19.8 → 分段; 含行内公式 x^2)
  text(72, 650, 11, 'We find that the x^2 term dominates the quadratic loss.');
  text(72, 636, 11, 'Attention mechanisms improve accuracy across many tasks.');
  // 4. 公式行 (间隔 36 → 分段)
  text(72, 600, 11, 'F(x) = 3x^2 + 2x + 1');
  // 5. 表格 (10pt, 行距 14 < 18 → 同段; 列间隙 ≥ 10pt)
  text(72, 570, 10, 'Model');   text(200, 570, 10, 'Accuracy'); text(330, 570, 10, 'Params');
  text(72, 556, 10, 'BERT');    text(200, 556, 10, '0.94');     text(330, 556, 10, '110M');
  text(72, 542, 10, 'GPT-2');   text(200, 542, 10, '0.89');     text(330, 542, 10, '117M');
  // 6. 参考文献 ([2] 开头 → REF_ENTRY_RE 强制分段)
  text(72, 500, 10, '[1] Vaswani et al. Attention is all you need. 2017.');
  text(72, 486, 10, '[2] Devlin et al. BERT: pre-training of deep transformers. 2019.');
  // 7. 灰色矩形 (200×100) + 图内文字 (图形区域 60% 覆盖 → kind=graphic)
  ops.push('q 0.5 g 72 300 200 100 re f Q');
  text(100, 360, 9, 'Figure 1');
  text(100, 350, 9, 'Accuracy curve');

  const content = ops.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n';
  });
  const xrefPos = pdf.length;
  pdf += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for (const off of offsets) {
    pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n';
  return Buffer.from(pdf, 'latin1');
}
