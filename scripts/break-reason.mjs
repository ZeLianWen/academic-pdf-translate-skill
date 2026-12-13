// V-skill-8 取证: 碎裂论文断行原因诊断 — 统计四规则触发分布
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractLines, linesToParagraphs, REF_START_RE, isSectionHeadingLine } from '../lib/heuristics.js';

const req = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(req.resolve('../package.json')), '..', 'corpus');
const papers = process.argv.slice(2);
const MAXP = 6;

function medianLineWidth(lines) {
  const ws = lines.map(l => l.width).filter(w => w > 0);
  if (ws.length < 4) return 0;
  ws.sort((a, b) => a - b);
  return ws[Math.floor(ws.length / 2)];
}

for (const key of papers) {
  const [disc, id] = key.split('/');
  const pdf = path.join(ROOT, disc, id + '.pdf');
  const data = new Uint8Array(fs.readFileSync(pdf));
  const doc = await getDocument({ data, useSystemFonts: false, disableFontFace: true }).promise;
  const reasons = { ref: 0, heading: 0, font: 0, gap: 0, none: 0 };
  const fontSamples = [];
  const gapSamples = [];
  for (let i = 1; i <= Math.min(doc.numPages, MAXP); i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const lines = extractLines(tc.items.filter(it => it.str && it.str.trim()), vp.transform);
    const fullW = medianLineWidth(lines);
    for (let k = 1; k < lines.length; k++) {
      const prev = lines[k - 1], cur = lines[k];
      const fsMin = Math.min(prev.fontSize, cur.fontSize) || 12;
      const fsMax = Math.max(prev.fontSize, cur.fontSize) || 12;
      if (REF_START_RE.test(cur.text)) reasons.ref++;
      else if (isSectionHeadingLine(cur, fullW) || isSectionHeadingLine(prev, fullW)) reasons.heading++;
      else if (fsMax / fsMin > 1.15 && Math.abs(prev.fontSize - cur.fontSize) > 1) {
        reasons.font++;
        if (fontSamples.length < 5) fontSamples.push(prev.fontSize.toFixed(1) + '->' + cur.fontSize.toFixed(1) + ' ' + JSON.stringify(cur.text.slice(0, 30)));
      }
      else if (Math.abs(prev.y - cur.y) > fsMin * 1.8) {
        reasons.gap++;
        if (gapSamples.length < 5) gapSamples.push('gap=' + Math.abs(prev.y - cur.y).toFixed(1) + ' fs=' + fsMin.toFixed(1) + ' ' + JSON.stringify(cur.text.slice(0, 30)));
      }
      else reasons.none++;
    }
    page.cleanup();
  }
  await doc.destroy();
  const tot = reasons.ref + reasons.heading + reasons.font + reasons.gap + reasons.none;
  console.log('== ' + key + ' (断行对 ' + tot + ')');
  console.log('  ref=' + reasons.ref + ' heading=' + reasons.heading + ' font=' + reasons.font + ' gap=' + reasons.gap + ' none(合并)=' + reasons.none);
  for (const s of fontSamples) console.log('  FONT样本: ' + s);
  for (const s of gapSamples) console.log('  GAP样本: ' + s);
}
