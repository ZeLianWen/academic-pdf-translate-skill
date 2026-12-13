/**
 * bilingual-texts.mjs — 双语对照渲染共用: 覆盖层译文构建 + 原文 PDF 定位
 *
 * buildTexts 的判定与扩展 doc-translate.js 的盖白/覆盖逻辑一致:
 * 仅 kind=text 且有包围盒、非公式特征、已提供译文的段落才送覆盖层;
 * 公式 / 表格 / 图内文字 / 未翻译段原样透出 (格式零修改)。
 */
import fs from 'node:fs';
import path from 'node:path';
import { looksLikeFormula } from './heuristics.js';
import { restoreInlineMath } from './text-utils.js';

/**
 * 计算送覆盖层的译文表 { id: 译文(已还原行内公式占位符) }。
 */
export function buildTexts(parseDoc, translations) {
  const trMap = (translations && translations.paragraphs) || {};
  const texts = {};
  for (const pg of parseDoc.pages || []) {
    for (const p of pg.paragraphs || []) {
      const raw = trMap[p.id];
      if (typeof raw !== 'string' || !raw.trim()) continue;
      if (p.kind !== 'text' || !p.box) continue;          // 公式/表格/图内文字原样透出
      if (looksLikeFormula(p.original)) continue;         // 扩展: 公式位图直接透出
      let t = raw.trim();
      if (p.maskItems && p.maskItems.length) t = restoreInlineMath(t, p.maskItems);
      texts[p.id] = t;
    }
  }
  return texts;
}

/** 定位原文 PDF: 显式参数 → parse.json 同目录 file 字段 → 同目录唯一 pdf。 */
export function resolvePdfPath(parseDoc, parseJsonPath, explicit) {
  if (explicit) return explicit;
  const dir = path.dirname(path.resolve(parseJsonPath));
  if (parseDoc.file) {
    const cand = path.join(dir, parseDoc.file);
    if (fs.existsSync(cand)) return cand;
  }
  const pdfs = fs.readdirSync(dir).filter(f => /\.pdf$/i.test(f));
  if (pdfs.length === 1) return path.join(dir, pdfs[0]);
  return null;
}
