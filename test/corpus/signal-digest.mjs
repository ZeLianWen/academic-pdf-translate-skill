/**
 * 信号抽样判读 — 从 parse-report.json 按信号类型随机抽样, 辅助人工区分真问题/噪声
 * 用法: node test/corpus/signal-digest.mjs [每类抽样数, 默认 12]
 * 每条: [disc/id] pX-Y: 原文前 140 字符
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), '..', 'corpus');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, '_report', 'parse-report.json'), 'utf8'));
const K = Number(process.argv[2]) || 12;
const TYPES = ['LONG', 'F-MISS', 'T-MATH', 'SHORT'];
const rnd = arr => arr[Math.floor(Math.random() * arr.length)];

for (const type of TYPES) {
  // 收集全语料该类型样本
  const pool = [];
  for (const [id, r] of Object.entries(report)) {
    if (r.error) continue;
    for (const s of (r.samples && r.samples[type]) || []) {
      pool.push({ id, disc: r.disc, s });
    }
  }
  console.log('\n===== ' + type + ' (语料总计 ' + pool.length + ') 随机抽样 ' + K + ' =====');
  const used = new Set();
  for (let i = 0; i < Math.min(K, pool.length); i++) {
    let pick;
    do { pick = rnd(pool); } while (used.has(pick.s) && used.size < pool.length);
    used.add(pick.s);
    console.log('[' + pick.disc + '/' + pick.id + '] ' + pick.s.slice(0, 140).replace(/\n/g, ' '));
  }
}

// SHORT 自动分桶: 按模式类量化 (数字/单词/括号/标点/其他)
const buckets = {};
let shortTotal = 0;
for (const [id, r] of Object.entries(report)) {
  if (r.error) continue;
  for (const s of (r.samples && r.samples.SHORT) || []) {
    const text = s.slice(s.indexOf('"') + 1, s.lastIndexOf('"'));
    if (!text) continue;
    shortTotal++;
    let k;
    if (/^[\d\s.,%()/:;×\-–—]+$/.test(text)) k = '纯数值(漏numeric?)';
    else if (/^[A-Z][a-z]+(\s[A-Z][a-z]+)*$/.test(text)) k = '人名/地名';
    else if (/^[A-Za-z0-9.+-]{1,4}$/.test(text)) k = '超短标识(1-4字符)';
    else if (/^[A-Z\s&-]+$/.test(text)) k = '全大写(缩写/标题)';
    else if (/\.$/.test(text) && text.length < 12) k = '短句(含句号)';
    else if (/[^\x00-\x7F]/.test(text)) k = '含非ASCII(数学符号等)';
    else k = '其他单词/短语';
    buckets[k] = (buckets[k] || 0) + 1;
  }
}
console.log('\n===== SHORT 分桶 (总计 ' + shortTotal + ') =====');
for (const [k, v] of Object.entries(buckets).sort((a, b) => b[1] - a[1])) {
  console.log(k.padEnd(20), v, (v / shortTotal * 100).toFixed(1) + '%');
}
