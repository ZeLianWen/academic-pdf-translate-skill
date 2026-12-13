// V-skill-8 取证: 真碎裂指标扫描 — 单行高 + 句中截断(无句末标点) + ≥40 字符
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..', 'corpus');
const TERM = /[.!?:;。）』”"'\u2019\u201d]$/;
const dirs = fs.readdirSync(ROOT).filter(d => fs.statSync(path.join(ROOT, d)).isDirectory() && !d.startsWith('_'));
const frag = [];
let total = 0;
for (const d of dirs) {
  for (const f of fs.readdirSync(path.join(ROOT, d))) {
    if (!f.endsWith('.parse.json')) continue;
    total++;
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, d, f), 'utf8'));
    let single = 0, n = 0;
    for (const pg of j.pages) {
      for (const p of pg.paragraphs) {
        if (p.kind !== 'text' || p.translate !== true || p.refEntry || !p.box || !p.fontSize) continue;
        n++;
        const t = p.original.trim();
        const singleLine = p.box.height < p.fontSize * 1.7;
        const midSentence = !TERM.test(t) && t.length >= 40;
        if (singleLine && midSentence) single++;
      }
    }
    if (n >= 30 && single / n > 0.4) frag.push({ paper: d + '/' + f.replace('.parse.json', ''), n, r: +(single / n).toFixed(2) });
  }
}
console.log('语料', total, '真碎裂论文', frag.length);
for (const a of frag) console.log(a.paper, 'n=' + a.n, 'frag=' + a.r);
