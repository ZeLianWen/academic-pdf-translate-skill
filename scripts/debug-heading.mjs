// 调试 V-skill-7: 打印每行宽度/fullW/标题判定
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import fs from 'node:fs';
import { extractLines, isSectionHeadingLine } from '../lib/heuristics.js';

const pdf = process.argv[2];
const pageIdx = parseInt(process.argv[3] || '1', 10);
const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(pdf)), isEvalSupported: false }).promise;
const page = await doc.getPage(pageIdx);
const tc = await page.getTextContent();
const viewport = page.getViewport({ scale: 1 });
const lines = extractLines(tc.items, viewport.transform);
const widths = lines.map(l => l.width).filter(w => w > 0).sort((a, b) => a - b);
const fullW = widths[Math.floor(widths.length / 2)];
console.log('lines:', lines.length, 'median fullW:', fullW.toFixed(1), 'P75:', widths[Math.floor(widths.length * 0.75)].toFixed(1), 'max:', widths[widths.length - 1].toFixed(1));
for (const l of lines) {
  const head = isSectionHeadingLine(l, fullW);
  const flag = /^[IVXLC]{1,6}\.|^[A-Z]\.|^\d/.test(l.text.trim()) || head ? ' <<<' : '';
  console.log(`w=${(l.width || 0).toFixed(0).padStart(4)} fs=${l.fontSize.toFixed(1).padStart(5)} head=${head ? 'Y' : 'n'} | ${l.text.slice(0, 80)}${flag}`);
}
