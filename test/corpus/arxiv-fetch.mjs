/**
 * arXiv 语料下载 — 拉取多样化学术 PDF 作为解析/翻译质量测试语料
 * 用法: node test/corpus/arxiv-fetch.mjs
 * 存放: .scratch/corpus/<id>.pdf (已存在则跳过)
 * arXiv 限速: 逐篇间隔 3.5s
 */
import fs from 'node:fs';
import path from 'node:path';

const CORPUS_DIR = path.resolve(process.cwd(), '.scratch', 'corpus');

// 覆盖多种排版: NeurIPS 单栏 / CVPR 双栏 / ACL / ICLR / 旧式 NIPS / 新版 arXiv (latexmod) 模板
const PAPERS = [
  { id: '1706.03762', name: 'attention-is-all-you-need', venue: 'NeurIPS 2017' },
  { id: '1512.03385', name: 'resnet', venue: 'CVPR 2016 双栏' },
  { id: '1810.04805', name: 'bert', venue: 'NAACL 2019 ACL 样式' },
  { id: '1406.2661', name: 'gan', venue: 'NIPS 2014 旧模板' },
  { id: '1301.3781', name: 'word2vec', venue: 'NIPS 2013 旧模板' },
  { id: '2010.11929', name: 'vit', venue: 'ICLR 2021' },
  { id: '1609.03499', name: 'wavenet', venue: 'DeepMind 单栏' },
  { id: '2305.18507', name: 'awesome-chatgpt-survey', venue: '2023 新 arXiv 模板' }
];

async function fetchOne(p) {
  const dest = path.join(CORPUS_DIR, p.id + '.pdf');
  if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) {
    console.log('skip (已存在):', p.id, p.name);
    return true;
  }
  const url = 'https://arxiv.org/pdf/' + p.id;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'xiaot-pdf-translate-skill-test/0.1 (academic parse QA; contact: local dev)' },
    redirect: 'follow'
  });
  if (!res.ok) {
    console.error('FAIL', p.id, res.status, res.statusText);
    return false;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 10000 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    console.error('FAIL', p.id, '非 PDF 响应, size:', buf.length, 'head:', buf.subarray(0, 40).toString('latin1'));
    return false;
  }
  fs.writeFileSync(dest, buf);
  console.log('ok:', p.id, p.name, '(' + Math.round(buf.length / 1024) + ' KB)');
  return true;
}

fs.mkdirSync(CORPUS_DIR, { recursive: true });
let ok = 0;
for (const p of PAPERS) {
  if (await fetchOne(p)) ok++;
  await new Promise(r => setTimeout(r, 3500)); // arXiv 礼貌限速
}
console.log('\n完成: ' + ok + '/' + PAPERS.length);
if (ok < PAPERS.length) process.exitCode = 1;
