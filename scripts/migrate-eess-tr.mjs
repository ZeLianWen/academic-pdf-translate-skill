// V-skill-7 eess 译文迁移: 旧 38 段 → 新 54 段
// 1:1 自动复制; 12 个 "标题+正文" 合并段译文手工拆分 (标题译 + 正文译)
import fs from 'node:fs';

const oldD = JSON.parse(fs.readFileSync('../corpus/eess/2611.22181v1.parse.json', 'utf8'));
const newD = JSON.parse(fs.readFileSync(process.env.TEMP + '/eess-new.parse.json', 'utf8'));
const tr = JSON.parse(fs.readFileSync('../corpus/eess/2611.22181v1.translations.json', 'utf8'));

const oldPs = []; oldD.pages.forEach(pg => pg.paragraphs.forEach(p => oldPs.push(p)));
const newPs = []; newD.pages.forEach(pg => pg.paragraphs.forEach(p => newPs.push(p)));

// 12 个合并段的译文拆分规格: 旧译文 = 标题译(+标题译)+　+正文译
// 三向拆分 (p2-2/p2-8) 的中段标题嵌在正文译末尾, 用 marker 定位
const SEP = '　';
const HEAD_FIRST = { // [新标题段id, 标题译(可叠加多个)]  → 余下正文给最后的字符串 id
  'p1-4':  [['p1-4', 'I. 引言'], 'p1-5'],
  'p1-9':  [['p1-10', 'II. 相关工作'], 'p1-11'],
  'p2-0':  [['p2-0', 'III. 实验设计'], ['p2-1', 'A. 电网、工具与建模'], 'p2-2'],
  'p2-1':  [['p2-3', 'B. 场景、微调与验证'], 'p2-4'],
  'p3-1':  [['p3-1', 'IV. 结果'], ['p3-2', 'A. 收敛与求解器一致性'], 'p3-3'],
  'p4-0':  [['p4-0', 'C. 微调趋势的解读'], 'p4-1'],
  'p4-1':  [['p4-2', 'D. Ipopt 的热启动'], 'p4-3'],
  'p4-3':  [['p4-5', 'E. 共享主机上的计时'], 'p4-6'],
  'p5-1':  [['p5-1', 'F. 不可行性标签'], 'p5-2'],
  'p5-2':  [['p5-3', 'V. 讨论与结论'], 'p5-4']
};
const MID_HEADING = { // 旧译文 = 正文1 + 标题译 +　+ 正文2
  'p2-2': [['p2-5', 'p2-6', 'p2-7'], 'C. 成本差距与可行性度量'],
  'p2-8': [['p2-13', 'p2-14', 'p2-15'], 'D. 热启动测试与计时条件']
};

const out = {};
let ni = 0;
let manual = 0, copied = 0;
for (const op of oldPs) {
  const t = tr.paragraphs[op.id];
  // 定位该旧段覆盖的新段 (1:1 或多段)
  const consumed = [];
  let acc = '';
  while (ni < newPs.length) {
    const cand = acc ? acc + ' ' + newPs[ni].original : newPs[ni].original;
    if (op.original === cand) { consumed.push(newPs[ni]); acc = cand; ni++; break; }
    if (op.original.startsWith(cand)) { consumed.push(newPs[ni]); acc = cand; ni++; }
    else { if (acc) ni--; else consumed.length = 0; break; }
  }
  if (consumed.length === 1) {
    if (t) { out[consumed[0].id] = t; copied++; }
    continue;
  }
  if (!t) continue;
  manual++;
  if (HEAD_FIRST[op.id]) {
    const spec = HEAD_FIRST[op.id];
    let rest = t;
    for (let k = 0; k < spec.length; k++) {
      if (Array.isArray(spec[k])) {
        const [newId, headTr] = spec[k];
        if (!rest.startsWith(headTr + SEP)) throw new Error(op.id + ' 标题前缀不符: ' + rest.slice(0, 30));
        out[newId] = headTr;
        rest = rest.slice(headTr.length + 1);
      } else {
        out[spec[k]] = rest; // 余下正文
      }
    }
  } else if (MID_HEADING[op.id]) {
    const [[id1, idH, id2], marker] = MID_HEADING[op.id];
    const i = t.indexOf(marker);
    const j = t.indexOf(SEP, i);
    if (i < 0 || j < 0) throw new Error(op.id + ' 中段标题定位失败');
    out[id1] = t.slice(0, i);
    out[idH] = marker;
    out[id2] = t.slice(j + 1);
  } else throw new Error('未定义拆分: ' + op.id);
}

// 校验: 每个有译文的新段无占位符残留异常 & 覆盖检查
const translatedNew = newPs.filter(p => out[p.id]);
console.log('复制 1:1:', copied, '手工拆分:', manual, '新译文段数:', translatedNew.length, '/ 旧译文段数:', Object.keys(tr.paragraphs).length);
fs.writeFileSync(process.env.TEMP + '/eess-new.translations.json',
  JSON.stringify({ targetLang: tr.targetLang, paragraphs: out }, null, 2));
console.log('写出:', process.env.TEMP + '/eess-new.translations.json');
// 打印拆分结果抽查
for (const id of ['p1-4', 'p1-5', 'p2-0', 'p2-1', 'p2-2', 'p2-6', 'p2-7', 'p3-1', 'p3-3', 'p5-3', 'p5-4']) {
  console.log(id, '=>', (out[id] || '(无)').slice(0, 55));
}
