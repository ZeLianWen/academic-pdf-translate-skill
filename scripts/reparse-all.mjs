#!/usr/bin/env node
/**
 * reparse-all.mjs — V-skill-8 全语料重解析（三阶段）
 *
 * 用法:
 *   node scripts/reparse-all.mjs --snapshot   # ① 快照现有 parse.json 统计 + 已翻译文档段落到 _report
 *   node scripts/reparse-all.mjs --run        # ② 并发重解析全部 PDF（--concurrency N, 默认 4）
 *   node scripts/reparse-all.mjs --check      # ③ 对比快照: 统计漂移 / 已翻译文档段落 id 对齐 / 失败清单
 *
 * 背景: heuristics.js V-skill-8（疏排文档自适应行距阈值 + 首行缩进断段）改变了
 * linesToParagraphs 行为, 全语料 parse.json 须重生成并验证:
 *   - 紧排文档（绝大多数）应位相同（已翻译 5 篇 id/original 零变化）
 *   - 87 篇疏排碎裂文档应显著修复（frag-scan.mjs 复扫验证）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePdfBuffer } from './parse.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, '..', '..', 'corpus');
const REPORT_DIR = path.join(CORPUS, '_report');
const SNAPSHOT_FILE = path.join(REPORT_DIR, 'reparse-vskill8-snapshot.json');
const REPORT_FILE = path.join(REPORT_DIR, 'reparse-vskill8-report.json');
const DISCS = ['cs', 'econ', 'eess', 'math', 'physics', 'q-bio', 'q-fin', 'stat'];
// 已翻译文档 (translate-queue status=translated): 段落 id/original 必须零变化
const TRANSLATED = new Set([
  'cs/1301.3781', 'cs/1406.2661', 'eess/1609.03499',
  'eess/2611.22181v1', 'physics/2611.38464v2'
]);

function listDocs() {
  const docs = [];
  for (const d of DISCS) {
    const dir = path.join(CORPUS, d);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      // 排除生成的双语对照 PDF (只重解析原始语料)
      if (f.endsWith('.pdf') && !f.includes('双语对照')) {
        docs.push({ disc: d, id: f.replace(/\.pdf$/, ''), pdf: path.join(dir, f) });
      }
    }
  }
  return docs;
}

function snapshot() {
  const docs = listDocs();
  const snap = { createdAt: new Date().toISOString(), stats: {}, translatedParas: {} };
  for (const doc of docs) {
    const parseFile = doc.pdf.replace(/\.pdf$/, '.parse.json');
    if (!fs.existsSync(parseFile)) continue;
    const data = JSON.parse(fs.readFileSync(parseFile, 'utf8'));
    const key = doc.disc + '/' + doc.id;
    snap.stats[key] = data.stats || null;
    if (TRANSLATED.has(key)) {
      // 已翻译文档: 完整段落签名 (id, kind, original) — 渲染对齐依赖段落数与顺序
      snap.translatedParas[key] = data.pages.flatMap(pg =>
        pg.paragraphs.map(p => ({ id: p.id, kind: p.kind, original: p.original })));
    }
  }
  fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snap), 'utf8');
  console.log('快照完成: ' + Object.keys(snap.stats).length + ' 篇统计, ' +
    Object.keys(snap.translatedParas).length + ' 篇已翻译段落签名');
  console.log('输出: ' + SNAPSHOT_FILE);
}

async function run(concurrency) {
  const docs = listDocs();
  console.log('重解析 ' + docs.length + ' 篇 (并发 ' + concurrency + ')');
  const failures = [];
  let done = 0;
  const queue = docs.slice();
  async function worker() {
    while (queue.length) {
      const doc = queue.shift();
      try {
        const buffer = fs.readFileSync(doc.pdf);
        const result = await parsePdfBuffer(buffer, { file: path.basename(doc.pdf) });
        fs.writeFileSync(doc.pdf.replace(/\.pdf$/, '.parse.json'), JSON.stringify(result), 'utf8');
      } catch (err) {
        failures.push({ key: doc.disc + '/' + doc.id, error: String(err && err.message || err) });
      }
      done++;
      if (done % 50 === 0) console.log('  进度 ' + done + '/' + docs.length + ' (失败 ' + failures.length + ')');
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log('重解析完成: ' + done + ' 篇, 失败 ' + failures.length);
  for (const f of failures) console.log('  失败: ' + f.key + ' — ' + f.error);
  fs.writeFileSync(path.join(REPORT_DIR, 'reparse-vskill8-failures.json'),
    JSON.stringify(failures, null, 2), 'utf8');
}

function check() {
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
  const docs = listDocs();
  const drift = [];
  let same = 0, changed = 0;
  for (const doc of docs) {
    const key = doc.disc + '/' + doc.id;
    const parseFile = doc.pdf.replace(/\.pdf$/, '.parse.json');
    if (!fs.existsSync(parseFile)) continue;
    const data = JSON.parse(fs.readFileSync(parseFile, 'utf8'));
    const oldS = snap.stats[key];
    const newS = data.stats;
    if (oldS && JSON.stringify(oldS) === JSON.stringify(newS)) same++;
    else if (oldS) {
      changed++;
      drift.push({ key, old: oldS, new: newS });
    }
    // 已翻译文档: 段落签名必须零变化
    if (TRANSLATED.has(key)) {
      const oldSig = snap.translatedParas[key];
      const newSig = data.pages.flatMap(pg =>
        pg.paragraphs.map(p => ({ id: p.id, kind: p.kind, original: p.original })));
      const identical = JSON.stringify(oldSig) === JSON.stringify(newSig);
      console.log('已翻译对齐 ' + key + ': ' + (identical ? '一致 ✓' : '不一致 ✗ (' +
        oldSig.length + ' → ' + newSig.length + ' 段)'));
      if (!identical) {
        // 首个差异定位
        for (let i = 0; i < Math.max(oldSig.length, newSig.length); i++) {
          if (JSON.stringify(oldSig[i]) !== JSON.stringify(newSig[i])) {
            console.log('  首差异 @' + i + ':\n    旧: ' + JSON.stringify(oldSig[i] || null).slice(0, 160) +
              '\n    新: ' + JSON.stringify(newSig[i] || null).slice(0, 160));
            break;
          }
        }
      }
    }
  }
  fs.writeFileSync(REPORT_FILE, JSON.stringify({
    checkedAt: new Date().toISOString(), same, changed, drift
  }), 'utf8');
  console.log('统计位相同 ' + same + ' 篇 / 变化 ' + changed + ' 篇');
  console.log('漂移明细: ' + REPORT_FILE);
}

const args = process.argv.slice(2);
const cIdx = args.indexOf('--concurrency');
const concurrency = cIdx >= 0 ? Math.max(1, parseInt(args[cIdx + 1], 10) || 4) : 4;
if (args.includes('--snapshot')) snapshot();
else if (args.includes('--run')) run(concurrency);
else if (args.includes('--check')) check();
else {
  console.log('用法: node scripts/reparse-all.mjs --snapshot|--run|--check [--concurrency N]');
  process.exit(1);
}
