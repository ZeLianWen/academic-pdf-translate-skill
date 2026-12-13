/**
 * 大规模语料批处理 — download / parse / report 三阶段, 全部支持断点续跑
 * 用法:
 *   node test/corpus/batch-run.mjs --phase download --budget <秒, 默认100>
 *   node test/corpus/batch-run.mjs --phase parse    --budget <秒, 默认100>
 *   node test/corpus/batch-run.mjs --phase report
 * 目录布局 (用户可按学科浏览):
 *   ../corpus/<disc>/<id>.pdf          原始论文
 *   ../corpus/<disc>/<id>.parse.json   解析结果 (三步工作流第一步产物)
 *   ../corpus/_report/manifest.json    采样清单 (arxiv-sample.mjs 生成)
 *   ../corpus/_report/download.log     下载日志
 *   ../corpus/_report/parse-report.json 每篇解析质量记录
 *   ../corpus/_report/corpus-report.json 学科聚合报告
 * 礼仪: 下载 3s 间隔 / %PDF 头 + >10KB 校验 / 失败重试 1 次 / 已下载跳过
 */
import fs from 'node:fs';
import path from 'node:path';
import { parsePdfBuffer } from '../../scripts/parse.js';
import { signalsOf } from './signals.mjs';

const ROOT = path.resolve(process.cwd(), '..', 'corpus');
const REPORT_DIR = path.join(ROOT, '_report');
const MANIFEST = path.join(REPORT_DIR, 'manifest.json');
const PARSE_REPORT = path.join(REPORT_DIR, 'parse-report.json');
const CORPUS_REPORT = path.join(REPORT_DIR, 'corpus-report.json');
const DOWNLOAD_LOG = path.join(REPORT_DIR, 'download.log');
const UA = 'xiaot-translate-skill-corpus/0.3 (academic PDF parsing validation)';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? Number(process.argv[i + 1]) : dflt;
};
const phase = (() => {
  const i = process.argv.indexOf('--phase');
  return i >= 0 ? process.argv[i + 1] : '';
})();
const budgetSec = arg('--budget', 100);

const sleep = ms => new Promise(r => setTimeout(r, ms));
function log(line) {
  fs.appendFileSync(DOWNLOAD_LOG, new Date().toISOString() + ' ' + line + '\n', 'utf8');
  console.log(line);
}
function readManifest() {
  if (!fs.existsSync(MANIFEST)) { console.error('manifest.json 不存在, 先运行 arxiv-sample.mjs'); process.exit(1); }
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}
function isValidPdf(file) {
  try {
    const st = fs.statSync(file);
    if (st.size < 10240) return false;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(5);
    fs.readSync(fd, buf, 0, 5, 0);
    fs.closeSync(fd);
    return buf.toString('latin1') === '%PDF-';
  } catch { return false; }
}

// ===== phase: download =====
async function downloadPdf(id, file) {
  for (const url of ['https://arxiv.org/pdf/' + id, 'https://export.arxiv.org/pdf/' + id]) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 10240 || buf.toString('latin1', 0, 5) !== '%PDF-') {
        throw new Error('非 PDF 内容 (' + buf.length + 'B)');
      }
      fs.writeFileSync(file, buf);
      return true;
    } catch (e) { /* 换镜像重试 */ }
  }
  return false;
}

async function phaseDownload() {
  const manifest = readManifest();
  const t0 = Date.now();
  let downloaded = 0, existed = 0, failed = 0, list = [];
  for (const m of manifest) {
    const dir = path.join(ROOT, m.disc);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, m.id + '.pdf');
    if (isValidPdf(file)) { existed++; continue; }
    if (Date.now() - t0 > budgetSec * 1000) { list.push('预算用尽, 剩余待续'); break; }
    const ok = await downloadPdf(m.id, file);
    ok ? downloaded++ : (failed++, list.push(m.disc + '/' + m.id));
    log('[' + (downloaded + existed + failed) + '/' + manifest.length + '] ' + m.disc + '/' + m.id + (ok ? ' OK' : ' FAIL'));
    await sleep(3000);
  }
  log('== download 阶段结束: 新下载 ' + downloaded + ', 已存在 ' + existed + ', 失败 ' + failed + ' ==');
  if (list.length) log('待处理/失败: ' + list.join(', '));
}

// ===== phase: parse =====
function loadParseReport() {
  try { return JSON.parse(fs.readFileSync(PARSE_REPORT, 'utf8')); } catch { return {}; }
}

async function phaseParse() {
  const manifest = readManifest();
  const report = loadParseReport();
  const t0 = Date.now();
  let parsed = 0, skipped = 0, errored = 0;
  for (const m of manifest) {
    const pdfFile = path.join(ROOT, m.disc, m.id + '.pdf');
    const outFile = path.join(ROOT, m.disc, m.id + '.parse.json');
    if (fs.existsSync(outFile)) { skipped++; continue; }
    if (!isValidPdf(pdfFile)) continue; // 未下载的跳过
    if (Date.now() - t0 > budgetSec * 1000) { console.log('预算用尽, 剩余待续'); break; }
    const t1 = Date.now();
    try {
      const doc = await parsePdfBuffer(fs.readFileSync(pdfFile), { file: m.id + '.pdf' });
      fs.writeFileSync(outFile, JSON.stringify(doc), 'utf8');
      const { sig, samples, medianLen } = signalsOf(doc);
      report[m.id] = {
        disc: m.disc, sub: m.sub, title: m.title, seed: !!m.seed,
        pages: doc.stats.pages, paras: doc.stats.paragraphs,
        trans: doc.stats.toTranslate, chars: doc.stats.charsToTranslate,
        eq: doc.stats.formula, tbl: doc.stats.table, fig: doc.stats.graphic,
        refs: doc.stats.refEntries, ms: Date.now() - t1,
        signals: sig, medianLen, samples
      };
      parsed++;
      if (parsed % 20 === 0) console.log('已解析 ' + parsed + ' (累计 ' + (parsed + skipped) + '/' + manifest.length + ')');
    } catch (e) {
      report[m.id] = { disc: m.disc, sub: m.sub, title: m.title, error: e.message };
      errored++;
      console.error('PARSE FAIL ' + m.id + ': ' + e.message);
    }
    fs.writeFileSync(PARSE_REPORT, JSON.stringify(report), 'utf8'); // 每篇落盘, 崩溃可续
  }
  console.log('== parse 阶段结束: 新解析 ' + parsed + ', 已存在 ' + skipped + ', 失败 ' + errored + ' ==');
}

// ===== phase: report =====
function phaseReport() {
  const report = loadParseReport();
  const entries = Object.entries(report);
  if (!entries.length) { console.error('parse-report.json 为空, 先运行 parse 阶段'); process.exit(1); }
  const byDisc = {};
  const allSigs = { LONG: 0, 'F-MISS': 0, 'T-MATH': 0, SHORT: 0, EMPTY: 0 };
  let cleanCount = 0, errCount = 0, totalPages = 0, totalParas = 0;
  const worst = []; // 信号最多的论文 top10
  for (const [id, r] of entries) {
    if (r.error) { errCount++; continue; }
    totalPages += r.pages; totalParas += r.paras;
    const sigTotal = Object.values(r.signals).reduce((a, b) => a + b, 0);
    if (sigTotal === 0) cleanCount++;
    for (const k of Object.keys(allSigs)) allSigs[k] += r.signals[k] || 0;
    const d = byDisc[r.disc] = byDisc[r.disc] || { papers: 0, pages: 0, paras: 0, clean: 0, sig: { ...allSigs } };
    d.papers++; d.pages += r.pages; d.paras += r.paras;
    if (sigTotal === 0) d.clean++;
    for (const k of Object.keys(allSigs)) d.sig[k] = (d.sig[k] || 0) + (r.signals[k] || 0);
    worst.push({ id, disc: r.disc, sub: r.sub, total: sigTotal, signals: r.signals });
  }
  worst.sort((a, b) => b.total - a.total);
  const out = {
    generatedAt: new Date().toISOString(),
    totalPapers: entries.length, parsedOk: entries.length - errCount, parseErrors: errCount,
    totalPages, totalParas, cleanPapers: cleanCount,
    cleanRate: entries.length ? +(cleanCount / (entries.length - errCount || 1)).toFixed(4) : 0,
    signals: allSigs,
    byDiscipline: byDisc,
    worstPapers: worst.slice(0, 10)
  };
  fs.writeFileSync(CORPUS_REPORT, JSON.stringify(out, null, 1), 'utf8');
  console.log('== 学科聚合报告 ==');
  console.log('论文 ' + out.parsedOk + ' 篇 (解析失败 ' + errCount + '), 页 ' + totalPages + ', 段 ' + totalParas);
  console.log('clean 率: ' + (out.cleanRate * 100).toFixed(1) + '%  信号: ' + JSON.stringify(allSigs));
  for (const [disc, d] of Object.entries(byDisc)) {
    console.log('  ' + disc.padEnd(9), ('篇 ' + d.papers).padEnd(8), ('clean ' + d.clean).padEnd(11),
      '信号', JSON.stringify(d.sig));
  }
  console.log('写入: ' + CORPUS_REPORT);
}

if (phase === 'download') await phaseDownload();
else if (phase === 'parse') await phaseParse();
else if (phase === 'report') phaseReport();
else {
  console.log('用法: node test/corpus/batch-run.mjs --phase download|parse|report [--budget 秒]');
  process.exit(1);
}
