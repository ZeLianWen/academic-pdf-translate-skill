/**
 * arXiv 大规模分层采样 — 8 主学科 × ~100 篇
 * 策略: 每学科用其二级学科 OR 查询 (自然混合子类排版), 随机 start 偏移
 *       (submittedDate 降序 → 随机时间窗), max_results=100, primary_category
 *       归入主学科 (跨表条目丢弃)。
 * 用法: node test/corpus/arxiv-sample.mjs
 * 输出: ../corpus/_report/manifest.json  [{ id, disc, sub, title }]
 * 礼仪: 3s 查询间隔 / User-Agent 标识 / 失败重试 1 次
 * 断点: manifest.json 已存在则跳过已采学科 (按 disc 记录)
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), '..', 'corpus');
const REPORT_DIR = path.join(ROOT, '_report');
const MANIFEST = path.join(REPORT_DIR, 'manifest.json');
const UA = 'xiaot-translate-skill-corpus/0.3 (academic PDF parsing validation)';

// 8 主学科的二级学科 OR 查询体 (排版多样性的来源)
const DISCIPLINES = {
  cs: 'cs.AI OR cat:cs.CL OR cat:cs.CV OR cat:cs.LG OR cat:cs.IR OR cat:cs.SE OR cat:cs.CR OR cat:cs.NI OR cat:cs.RO OR cat:cs.HC OR cat:cs.MM OR cat:cs.GR OR cat:cs.PL OR cat:cs.DC OR cat:cs.DS OR cat:cs.GT OR cat:cs.MA OR cat:cs.SY OR cat:cs.SD OR cat:cs.LO',
  econ: 'econ.EM OR cat:econ.GN OR cat:econ.TH',
  eess: 'eess.SP OR cat:eess.SY OR cat:eess.IV OR cat:eess.AS OR cat:eess.CO',
  math: 'math.AG OR cat:math.AP OR cat:math.CO OR cat:math.CT OR cat:math.FA OR cat:math.GM OR cat:math.GR OR cat:math.HO OR cat:math.IT OR cat:math.LO OR cat:math.MP OR cat:math.NA OR cat:math.NT OR cat:math.OC OR cat:math.PR OR cat:math.QA OR cat:math.RA OR cat:math.RT OR cat:math.SG OR cat:math.SP OR cat:math.ST',
  physics: 'astro-ph.CO OR cat:astro-ph.GA OR cat:cond-mat.mtrl-sci OR cat:cond-mat.str-el OR cat:gr-qc OR cat:hep-ex OR cat:hep-lat OR cat:hep-ph OR cat:hep-th OR cat:math-ph OR cat:nlin.CD OR cat:nucl-ex OR cat:nucl-th OR cat:physics.acc-ph OR cat:physics.ao-ph OR cat:physics.optics OR cat:quant-ph',
  'q-bio': 'q-bio.BM OR cat:q-bio.CB OR cat:q-bio.GN OR cat:q-bio.MN OR cat:q-bio.NC OR cat:q-bio.PE OR cat:q-bio.QM OR cat:q-bio.TO',
  'q-fin': 'q-fin.CP OR cat:q-fin.EC OR cat:q-fin.GN OR cat:q-fin.MF OR cat:q-fin.PM OR cat:q-fin.PR OR cat:q-fin.RM OR cat:q-fin.ST OR cat:q-fin.TR',
  stat: 'stat.AP OR cat:stat.CO OR cat:stat.ME OR cat:stat.ML OR cat:stat.OT OR cat:stat.TH'
};

// primary_category → 主学科
function mainOf(cat) {
  if (/^cs\./.test(cat)) return 'cs';
  if (/^econ\./.test(cat)) return 'econ';
  if (/^eess\./.test(cat)) return 'eess';
  if (/^q-bio/.test(cat)) return 'q-bio';
  if (/^q-fin/.test(cat)) return 'q-fin';
  if (/^stat\./.test(cat)) return 'stat';
  if (/^math\./.test(cat) || cat === 'math-ph') return 'math';
  return 'physics'; // astro-ph/cond-mat/gr-qc/hep-*/nlin/nucl-*/physics/quant-ph
}

// 既有 8 篇经典语料 (从 .scratch/corpus 迁移, 作为每学科的种子样本)
const SEEDS = [
  { id: '1301.3781', disc: 'cs', sub: 'cs.CL', title: 'Efficient Estimation of Word Representations in Vector Space' },
  { id: '1406.2661', disc: 'cs', sub: 'cs.LG', title: 'Generative Adversarial Nets' },
  { id: '1512.03385', disc: 'cs', sub: 'cs.CV', title: 'Deep Residual Learning for Image Recognition' },
  { id: '1609.03499', disc: 'eess', sub: 'eess.AS', title: 'WaveNet: A Generative Model for Raw Audio' },
  { id: '1706.03762', disc: 'cs', sub: 'cs.CL', title: 'Attention Is All You Need' },
  { id: '1810.04805', disc: 'cs', sub: 'cs.CL', title: 'BERT: Pre-training of Deep Bidirectional Transformers' },
  { id: '2010.11929', disc: 'cs', sub: 'cs.CV', title: 'An Image is Worth 16x16 Words: Transformers for Image Recognition' },
  { id: '2305.18507', disc: 'cs', sub: 'cs.CL', title: 'Tree of Thoughts: Deliberate Problem Solving with LLMs' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = n => Math.floor(Math.random() * n);

async function fetchSample(disc, query) {
  // 随机时间窗: start ∈ [0, 2000), submittedDate 降序
  const url = 'https://export.arxiv.org/api/query?search_query=(' + encodeURIComponent(query) +
    ')&start=' + rand(2000) + '&max_results=100&sortBy=submittedDate&sortOrder=descending';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = await res.text();
      const out = [];
      for (const block of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
        const id = (block.match(/<id>http:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/) || [])[1];
        const sub = (block.match(/<arxiv:primary_category[^>]*term="([^"]+)"/) || [])[1] || '';
        const rawTitle = (block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
        if (!id || !sub) continue;
        const title = rawTitle.replace(/\s+/g, ' ').trim();
        out.push({ id, disc, sub, title });
      }
      return out;
    } catch (e) {
      if (attempt === 2) { console.error('  采样失败 ' + disc + ': ' + e.message); return []; }
      await sleep(5000);
    }
  }
  return [];
}

// 主学科过滤: primary_category 须归入查询学科 (跨表丢弃)
function inDiscipline(sub, disc) {
  return mainOf(sub) === disc;
}

fs.mkdirSync(REPORT_DIR, { recursive: true });
let manifest = [];
if (fs.existsSync(MANIFEST)) {
  manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  console.log('已有 manifest: ' + manifest.length + ' 篇, 按学科缺口补足模式继续');
}

// 种子论文先并入 (未在 manifest 时)
for (const s of SEEDS) {
  if (!manifest.some(m => m.id === s.id)) manifest.push({ ...s, seed: true });
}

// 补足模式: 每学科 (含种子) 补到 100 篇, 每学科最多 6 次查询 (不同随机窗口)
const TARGET = 100;
for (const [disc, query] of Object.entries(DISCIPLINES)) {
  const seen = new Set(manifest.map(m => m.id));
  let have = manifest.filter(m => m.disc === disc).length;
  let attempt = 0;
  while (have < TARGET && attempt < 6) {
    attempt++;
    process.stdout.write('采样 ' + disc + ' (第' + attempt + '次, 已有' + have + ') ... ');
    const entries = await fetchSample(disc, query);
    // 跨表过滤 + 去重
    const kept = [];
    for (const e of entries) {
      if (seen.has(e.id)) continue;
      if (!inDiscipline(e.sub, disc)) continue;
      seen.add(e.id);
      kept.push(e);
    }
    manifest.push(...kept);
    have += kept.length;
    console.log(kept.length + ' 篇 (该学科共 ' + have + ')');
    await sleep(3000); // arXiv API 礼仪间隔
  }
}

fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1), 'utf8');
const byDisc = {};
for (const m of manifest) byDisc[m.disc] = (byDisc[m.disc] || 0) + 1;
console.log('manifest 写入: ' + MANIFEST);
console.log('学科分布: ' + JSON.stringify(byDisc));
