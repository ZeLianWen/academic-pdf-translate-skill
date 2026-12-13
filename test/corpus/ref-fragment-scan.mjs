/**
 * REF 碎片量化 — 统计 refEntry=true 但疑似正文断裂碎片的段落
 * 判定: 无 4 位年份 (19xx/20xx) 且长度 > 400 字符 → 疑似碎片
 *       (真实参考文献几乎必含年份; 正文续行以 "[n]," 开头被 V1.3.7 强制分段)
 * 用法: node test/corpus/ref-fragment-scan.mjs [抽样数]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), '..', 'corpus');
const K = Number(process.argv[2]) || 8;
const YEAR_RE = /(19|20)\d{2}/;
let totalRefs = 0, fragLong = 0, fragNoYear = 0, fragBoth = 0;
const samples = [];
const byDisc = {};

for (const disc of fs.readdirSync(ROOT).filter(d => fs.statSync(path.join(ROOT, d)).isDirectory() && d !== '_report')) {
  const dir = path.join(ROOT, disc);
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.parse.json'))) {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    for (const pg of doc.pages) {
      for (const p of pg.paragraphs) {
        if (!p.refEntry || p.kind !== 'text') continue;
        totalRefs++;
        const o = p.original;
        const hasYear = YEAR_RE.test(o);
        const isLong = o.length > 400;
        if (!hasYear && isLong) {
          fragBoth++;
          if (samples.length < K || Math.random() < 0.05) {
            samples.push({ disc, id: f.replace('.parse.json', ''), pid: p.id, head: o.slice(0, 110).replace(/\n/g, ' ') });
          }
        } else if (!hasYear) fragNoYear++;
        else if (isLong) fragLong++;
        if (!hasYear && isLong) {
          const d = byDisc[disc] = byDisc[disc] || 0;
          byDisc[disc] = d + 1;
        }
      }
    }
  }
}
console.log('refEntry 段总计: ' + totalRefs);
console.log('疑似碎片 (无年份且>400字符): ' + fragBoth + ' (' + (fragBoth / totalRefs * 100).toFixed(2) + '%)');
console.log('  无年份但短 (可能合法): ' + fragNoYear);
console.log('  有年份但长 (多句引用, 合法): ' + fragLong);
console.log('学科分布: ' + JSON.stringify(byDisc));
console.log('\n碎片样本:');
for (const s of samples.slice(0, K)) console.log('[' + s.disc + '/' + s.id + ' ' + s.pid + '] ' + s.head);
