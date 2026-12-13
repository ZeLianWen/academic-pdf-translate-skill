/**
 * 语料质量信号共享模块 — report.mjs 与 batch-run.mjs 共用
 * 信号定义:
 *   LONG  : text 段 > 1800 字符 (分段/合段失败信号)
 *   F-MISS: formula 段含 ≥3 个 ≥4 字母普通英文词 (公式误判信号)
 *   T-MATH: text 段数学符号密度 ≥10% 且普通词 ≤2 (公式漏判信号)
 *   SHORT : text 段 < 12 字符且非编号标题 (碎片信号)
 *   EMPTY : 空段落 (提取异常信号)
 * V-skill-3: numeric 段 (纯数值, translate:false 不送翻译) 不计噪声信号 —
 * 页码/轴刻度已被正确处理, 计入 SHORT/T-MATH 只会淹没真问题。
 */
const MATHSYM_RE = /[α-ωΑ-Ω∑∫√∞±∓×÷⋅≈≤≥≠∝∈∉⊂⊃⊆⊇∪∩∇∂⊕⊗⊥∥≡≅∀∃→↔=^_]/g;

export function signalsOf(doc) {
  const sig = { LONG: 0, 'F-MISS': 0, 'T-MATH': 0, SHORT: 0, EMPTY: 0 };
  const samples = { LONG: [], 'F-MISS': [], 'T-MATH': [], SHORT: [] };
  const textLens = [];
  for (const pg of doc.pages) {
    for (const p of pg.paragraphs) {
      const o = p.original || '';
      if (!o.trim()) { sig.EMPTY++; continue; }
      if (p.kind === 'text') {
        if (p.numeric) continue; // V-skill-3: 纯数值段已正确标记, 不计信号
        textLens.push(o.length);
        if (o.length > 1800) { sig.LONG++; samples.LONG.push(p.id + ': ' + o.slice(0, 80)); }
        const words = (o.match(/[A-Za-z]{4,}/g) || []).filter(w => !/^[A-Z]{2,4}$/.test(w));
        const syms = o.match(MATHSYM_RE) || [];
        if (o.length >= 8 && syms.length / o.length >= 0.1 && words.length <= 2) {
          sig['T-MATH']++; samples['T-MATH'].push(p.id + ': ' + o.slice(0, 80));
        }
        if (o.length < 12 && !/^\s*([IVX]+\.|[A-Z]\.|[0-9]+(\.[0-9]+)*\.?)\s/.test(o)) {
          sig.SHORT++; samples.SHORT.push(p.id + ': "' + o + '"');
        }
      } else if (p.kind === 'formula') {
        const words = (o.match(/[A-Za-z]{4,}/g) || []).filter(w => !/^[A-Z]{2,4}$/.test(w));
        if (words.length >= 3) { sig['F-MISS']++; samples['F-MISS'].push(p.id + ': ' + o.slice(0, 80)); }
      }
    }
  }
  const med = textLens.length ? textLens.slice().sort((a, b) => a - b)[Math.floor(textLens.length / 2)] : 0;
  return { sig, samples, medianLen: med };
}
