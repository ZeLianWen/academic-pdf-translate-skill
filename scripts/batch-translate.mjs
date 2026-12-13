#!/usr/bin/env node
/**
 * batch-translate.mjs — 批训练式翻译队列管理
 * 模式: 每轮 (batch) 每学科取 batchSize 篇, 按 manifest 顺序确定性遍历全部语料;
 *       状态持久化到 corpus/_report/translate-queue.json, 跨会话断点续跑。
 *
 * 用法:
 *   node scripts/batch-translate.mjs --init              # 从 manifest 初始化队列 (已有 translations.json 标记 translated)
 *   node scripts/batch-translate.mjs --next [N]          # 打印每学科下 N 篇 pending (默认 2) = 当前批次
 *   node scripts/batch-translate.mjs --mark cs/1301.3781 translated   # 标记状态 (translated|failed|skipped)
 *   node scripts/batch-translate.mjs --status            # 总体进度
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'corpus');
const REPORT_DIR = path.join(ROOT, '_report');
const MANIFEST = path.join(REPORT_DIR, 'manifest.json');
const QUEUE = path.join(REPORT_DIR, 'translate-queue.json');
const BATCH_SIZE = 2;

const args = process.argv.slice(2);
const cmd = args[0] ? args[0].replace(/^--/, '') : '';

function loadQueue() {
  return JSON.parse(fs.readFileSync(QUEUE, 'utf8'));
}
function saveQueue(q) {
  fs.writeFileSync(QUEUE, JSON.stringify(q, null, 2));
}
function pdfExists(disc, id) {
  return fs.existsSync(path.join(ROOT, disc, id + '.pdf'));
}

if (cmd === 'init') {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const q = { version: 1, batchSizePerDisc: BATCH_SIZE, createdAt: new Date().toISOString(), discs: {} };
  for (const m of manifest) {
    if (!q.discs[m.disc]) q.discs[m.disc] = { order: [], status: {} };
    if (q.discs[m.disc].order.includes(m.id)) continue; // 跨 sub 重复 id 去重
    q.discs[m.disc].order.push(m.id);
    if (!pdfExists(m.disc, m.id)) {
      q.discs[m.disc].status[m.id] = 'no-pdf';
    } else if (fs.existsSync(path.join(ROOT, m.disc, m.id + '.translations.json'))) {
      q.discs[m.disc].status[m.id] = 'translated';
    } else {
      q.discs[m.disc].status[m.id] = 'pending';
    }
  }
  saveQueue(q);
  const sum = {};
  for (const d of Object.keys(q.discs)) {
    const st = Object.values(q.discs[d].status);
    sum[d] = st.filter(s => s === 'translated').length + '/' + st.length;
  }
  console.log('队列已初始化:', JSON.stringify(sum));

} else if (cmd === 'next') {
  const q = loadQueue();
  const n = parseInt(args[1] || String(BATCH_SIZE), 10);
  for (const disc of Object.keys(q.discs)) {
    const d = q.discs[disc];
    const batch = d.order.filter(id => d.status[id] === 'pending').slice(0, n);
    console.log(`== ${disc}: ` + (batch.map(id => {
      const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
      return id;
    }).join(', ') || '(无 pending)'));
    for (const id of batch) {
      const parseFile = path.join(ROOT, disc, id + '.parse.json');
      let info = '';
      try {
        const p = JSON.parse(fs.readFileSync(parseFile, 'utf8'));
        info = `  ${p.pages.length}页 需译${p.stats.toTranslate || '?'}段 ${(p.stats.charsToTranslate / 1024).toFixed(1)}KB 公式${p.stats.formula || 0} 表格${p.stats.table || 0} 参考文献${p.stats.refEntries || 0}`;
      } catch (e) { info = '  (无 parse.json)'; }
      console.log(`  ${id}${info}`);
    }
  }

} else if (cmd === 'mark') {
  const q = loadQueue();
  const [key, status] = args.slice(1);
  const [disc, id] = key.split('/');
  if (!q.discs[disc] || !(id in q.discs[disc].status)) {
    console.error('未知论文: ' + key); process.exit(1);
  }
  q.discs[disc].status[id] = status;
  saveQueue(q);
  console.log(`${key} -> ${status}`);

} else if (cmd === 'status') {
  const q = loadQueue();
  let total = 0, translated = 0, pending = 0, other = 0;
  for (const disc of Object.keys(q.discs)) {
    const st = Object.values(q.discs[disc].status);
    const t = st.filter(s => s === 'translated').length;
    const p = st.filter(s => s === 'pending').length;
    const o = st.length - t - p;
    total += st.length; translated += t; pending += p; other += o;
    console.log(`${disc.padEnd(7)} ${String(t).padStart(3)} translated / ${String(p).padStart(3)} pending / ${String(o).padStart(3)} 其他`);
  }
  console.log(`合计    ${translated}/${total} translated, ${pending} pending${other ? ', ' + other + ' 其他' : ''} (批次大小: 每学科 ${q.batchSizePerDisc} 篇, 剩余批次 ≈ ${Math.ceil(pending / (q.batchSizePerDisc * 8))})`);

} else {
  console.log('用法: node scripts/batch-translate.mjs --init | --next [N] | --mark disc/id <status> | --status');
}
