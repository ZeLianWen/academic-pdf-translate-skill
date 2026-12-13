// V-skill-8 取证: 语料级行距调查 — 每篇论文正文行的 gap/fs 中位数分布
// 样本: 全部碎裂论文 + 边界论文(single 0.3-0.6) + 100 篇随机对照
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractLines } from '../lib/heuristics.js';

const req = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(req.resolve('../package.json')), '..', 'corpus');
const MAX_PAGES = 4;

function listPapers() {
  const out = [];
  for (const d of fs.readdirSync(ROOT)) {
    const dp = path.join(ROOT, d);
    if (!fs.statSync(dp).isDirectory() || d.startsWith('_')) continue;
    for (const f of fs.readdirSync(dp)) {
      if (f.endsWith('.parse.json')) {
        out.push({ disc: d, id: f.replace('.parse.json', ''), parse: path.join(dp, f), pdf: path.join(dp, f.replace('.parse.json', '.pdf')) });
      }
    }
  }
  return out;
}

function singleFrac(parseFile) {
  try {
    const j = JSON.parse(fs.readFileSync(parseFile, 'utf8'));
    let single = 0, n = 0;
    for (const pg of j.pages) for (const p of pg.paragraphs) {
      if (p.kind !== 'text' || p.translate !== true || p.refEntry || !p.box || !p.fontSize) continue;
      n++; if (p.box.height < p.fontSize * 1.7) single++;
    }
    return n >= 30 ? single / n : null;
  } catch { return null; }
}

async function gapRatio(pdf) {
  const data = new Uint8Array(fs.readFileSync(pdf));
  const doc = await getDocument({ data, useSystemFonts: false, disableFontFace: true }).promise;
  const ratios = [];
  const pages = Math.min(doc.numPages, MAX_PAGES);
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim());
    const lines = extractLines(items, vp.transform);
    for (let k = 1; k < lines.length; k++) {
      const a = lines[k - 1], b = lines[k];
      const fsMin = Math.min(a.fontSize, b.fontSize) || 12;
      const gap = Math.abs(b.y - a.y);
      if (gap > 0 && gap < fsMin * 5) ratios.push(gap / fsMin);
    }
    page.cleanup();
  }
  await doc.destroy();
  if (ratios.length < 10) return null;
  ratios.sort((x, y) => x - y);
  return ratios[Math.floor(ratios.length / 2)];
}

const papers = listPapers();
const fracs = papers.map(p => ({ ...p, frac: singleFrac(p.parse) }));
const affected = fracs.filter(p => p.frac !== null && p.frac > 0.6);
const borderline = fracs.filter(p => p.frac !== null && p.frac >= 0.3 && p.frac <= 0.6);
const rest = fracs.filter(p => p !== null && (p.frac === null || p.frac < 0.3));
const controls = rest.filter((_, i) => i % Math.max(1, Math.floor(rest.length / 100)) === 0);
const sample = [...affected, ...borderline, ...controls];
console.error('样本: 碎裂' + affected.length + ' 边界' + borderline.length + ' 对照' + controls.length);

const rows = [];
for (const p of sample) {
  let r = null;
  try { r = await gapRatio(p.pdf); } catch { r = null; }
  rows.push({ paper: p.disc + '/' + p.id, frac: p.frac, medGapFs: r });
  process.stderr.write('.');
}
fs.writeFileSync(path.join(ROOT, '_report', 'gap-survey.json'), JSON.stringify(rows, null, 2));
console.error('');
// 直方图
const hist = {};
for (const r of rows) {
  if (r.medGapFs === null) { hist['null'] = (hist['null'] || 0) + 1; continue; }
  const b = r.medGapFs < 1.3 ? '<1.30' : r.medGapFs < 1.45 ? '1.30-1.45' : r.medGapFs < 1.6 ? '1.45-1.60'
    : r.medGapFs < 1.75 ? '1.60-1.75' : r.medGapFs < 1.9 ? '1.75-1.90' : r.medGapFs < 2.1 ? '1.90-2.10'
    : r.medGapFs < 2.3 ? '2.10-2.30' : '>=2.30';
  hist[b] = (hist[b] || 0) + 1;
}
console.log('medGap/fs 直方图:');
for (const k of ['<1.30', '1.30-1.45', '1.45-1.60', '1.60-1.75', '1.75-1.90', '1.90-2.10', '2.10-2.30', '>=2.30', 'null']) {
  if (hist[k]) console.log('  ' + k + ': ' + hist[k]);
}
// 交叉: 碎裂论文的 medGapFs 分布
const aff = rows.filter(r => r.frac !== null && r.frac > 0.6 && r.medGapFs !== null);
aff.sort((a, b) => a.medGapFs - b.medGapFs);
console.log('碎裂论文 medGapFs: min=' + aff[0].medGapFs.toFixed(2) + ' p10=' + aff[Math.floor(aff.length * 0.1)].medGapFs.toFixed(2)
  + ' 中位=' + aff[Math.floor(aff.length / 2)].medGapFs.toFixed(2) + ' max=' + aff[aff.length - 1].medGapFs.toFixed(2));
const ok = rows.filter(r => r.frac !== null && r.frac < 0.3 && r.medGapFs !== null);
ok.sort((a, b) => a.medGapFs - b.medGapFs);
console.log('对照论文 medGapFs: max=' + ok[ok.length - 1].medGapFs.toFixed(2) + ' p95=' + ok[Math.floor(ok.length * 0.95)].medGapFs.toFixed(2)
  + ' 中位=' + ok[Math.floor(ok.length / 2)].medGapFs.toFixed(2));
