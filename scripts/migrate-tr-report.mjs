// V-skill-7 迁移报告: 旧 parse+translations → 新 parse 的段落对齐
// 旧合并段 (标题+正文) 拆成多个新段: old.original === 新段 originals 以 ' ' 连接
import fs from 'node:fs';

const [oldParsePath, newParsePath, oldTrPath] = process.argv.slice(2);
const oldD = JSON.parse(fs.readFileSync(oldParsePath, 'utf8'));
const newD = JSON.parse(fs.readFileSync(newParsePath, 'utf8'));
const tr = JSON.parse(fs.readFileSync(oldTrPath, 'utf8'));

const oldPs = []; oldD.pages.forEach(pg => pg.paragraphs.forEach(p => oldPs.push(p)));
const newPs = []; newD.pages.forEach(pg => pg.paragraphs.forEach(p => newPs.push(p)));

let ni = 0;
const oneToOne = [];
const splits = [];
for (const op of oldPs) {
  const t = tr.paragraphs[op.id];
  const consumed = [];
  let acc = '';
  while (ni < newPs.length) {
    const cand = acc ? acc + ' ' + newPs[ni].original : newPs[ni].original;
    if (op.original === cand) { consumed.push(newPs[ni]); acc = cand; ni++; break; }
    if (op.original.startsWith(cand)) { consumed.push(newPs[ni]); acc = cand; ni++; }
    else { if (acc) ni--; else consumed.length = 0; break; }
  }
  if (consumed.length === 1) oneToOne.push({ oldId: op.id, newId: consumed[0].id, hasTr: !!t });
  else if (consumed.length > 1) splits.push({ oldId: op.id, newIds: consumed.map(c => c.id), hasTr: !!t });
  else console.log('UNMATCHED old', op.id, op.original.slice(0, 60));
}
console.log('== 1:1 映射:', oneToOne.length, '(有译文:', oneToOne.filter(x => x.hasTr).length, ')');
console.log('== 拆分段:', splits.length, '(有译文:', splits.filter(x => x.hasTr).length, ')');
for (const s of splits) {
  console.log(`  ${s.oldId} -> [${s.newIds.join(', ')}] tr=${s.hasTr}`);
  for (const nid of s.newIds) {
    const np = newPs.find(p => p.id === nid);
    console.log(`     ${nid} (${np.original.length}): ${np.original.slice(0, 65).replace(/\s+/g, ' ')}`);
  }
  if (s.hasTr) console.log(`     译文: ${(tr.paragraphs[s.oldId] || '').slice(0, 100)}`);
}
// 超出旧段的新增段 (无对应旧段)
if (ni < newPs.length) {
  console.log('== 新增段 (旧 parse 无对应):');
  for (; ni < newPs.length; ni++) console.log('  ', newPs[ni].id, newPs[ni].original.slice(0, 65).replace(/\s+/g, ' '));
}
