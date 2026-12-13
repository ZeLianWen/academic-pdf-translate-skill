/**
 * 语料批量解析质量报告 — 对 .scratch/corpus/*.pdf 逐一 parse 并输出启发式质量信号
 * 用法: node test/corpus/report.mjs [--json]
 * 信号定义见 signals.mjs (共享模块)
 */
import fs from 'node:fs';
import path from 'node:path';
import { parsePdfBuffer } from '../../scripts/parse.js';
import { signalsOf } from './signals.mjs';

const CORPUS_DIR = path.resolve(process.cwd(), '.scratch', 'corpus');

const jsonMode = process.argv.includes('--json');
const files = fs.readdirSync(CORPUS_DIR).filter(f => f.endsWith('.pdf')).sort();
const report = [];
for (const f of files) {
  const buf = fs.readFileSync(path.join(CORPUS_DIR, f));
  const t0 = Date.now();
  let doc;
  try {
    doc = await parsePdfBuffer(buf, { file: f });
  } catch (e) {
    console.error('PARSE FAIL:', f, e.message);
    report.push({ file: f, error: e.message });
    continue;
  }
  const { sig, samples, medianLen } = signalsOf(doc);
  const total = Object.values(sig).reduce((a, b) => a + b, 0);
  const row = {
    file: f, pages: doc.stats.pages, paras: doc.stats.paragraphs,
    trans: doc.stats.toTranslate, chars: doc.stats.charsToTranslate,
    eq: doc.stats.formula, tbl: doc.stats.table, fig: doc.stats.graphic,
    refs: doc.stats.refEntries, ms: Date.now() - t0,
    signals: sig, medianLen, clean: total === 0, samples
  };
  report.push(row);
  if (!jsonMode) {
    console.log(
      f.padEnd(20), ('p' + row.pages).padEnd(5), ('段' + row.paras).padEnd(7),
      ('译' + row.trans).padEnd(7), ('式' + row.eq).padEnd(5), ('表' + row.tbl).padEnd(4),
      ('图' + row.fig).padEnd(4), ('引' + row.refs).padEnd(5), (row.ms + 'ms').padEnd(8),
      '信号:', total === 0 ? 'clean' : JSON.stringify(sig)
    );
  }
}
if (jsonMode) {
  fs.writeFileSync(path.resolve(process.cwd(), '.scratch', 'corpus-report.json'), JSON.stringify(report, null, 1), 'utf8');
  console.log('json written: .scratch/corpus-report.json');
} else {
  const bad = report.filter(r => !r.clean && !r.error);
  console.log('\n=== 异常样本 ===');
  for (const r of bad) {
    for (const [k, arr] of Object.entries(r.samples)) {
      for (const s of arr.slice(0, 4)) console.log(r.file, k, s);
    }
  }
}
