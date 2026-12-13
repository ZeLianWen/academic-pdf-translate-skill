/**
 * 翻译质量抽查 — 从 parse.json 抽取代表性段落生成抽查材料, 并可校验译文不变量
 * 用法:
 *   node test/corpus/translate-sample.mjs <disc>/<id>              # 生成 <id>.trans.sample.md
 *   node test/corpus/translate-sample.mjs <disc>/<id> --check      # 校验已填写的 sample.md
 * 抽取面: 标题 / 摘要头 / 标题段×3 / 正文×3 (含行内公式段/长段/中位段)
 *         / 公式+其前邻段 / 表格 / 参考文献×2 — 覆盖全部四类段落
 * 不变量 (--check): [[n]] 占位符数量一致 / 公式子串保留 / 译文长度比 ∈ [0.4, 3.0]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), '..', 'corpus');
// 兼容: node translate-sample.mjs cs/1706.03762 [--check]
const rawArgs = process.argv.slice(2);
const discId = rawArgs.find(a => !a.startsWith('--'));
const checkMode = rawArgs.includes('--check');

if (!discId || !/^[a-z-]+\/[^/]+$/.test(discId)) {
  console.log('用法: node test/corpus/translate-sample.mjs <disc>/<id> [--check]');
  process.exit(1);
}
const [disc, id] = discId.split('/');
const parseFile = path.join(ROOT, disc, id + '.parse.json');
const sampleFile = path.join(ROOT, disc, id + '.trans.sample.md');
if (!fs.existsSync(parseFile)) {
  console.error('未找到 ' + parseFile);
  process.exit(1);
}
const doc = JSON.parse(fs.readFileSync(parseFile, 'utf8'));
const manifest = fs.existsSync(path.join(ROOT, '_report', 'manifest.json'))
  ? JSON.parse(fs.readFileSync(path.join(ROOT, '_report', 'manifest.json'), 'utf8')) : [];
const meta = manifest.find(m => m.id === id) || {};

// ===== 抽取代表性段落 =====
function pickSamples(paras) {
  const flat = [];
  paras.forEach(pg => pg.paragraphs.forEach(p => flat.push(p)));
  const texts = flat.filter(p => p.kind === 'text' && p.translate !== false);
  const picks = [];
  const push = (tag, p) => { if (p && !picks.some(x => x.p.id === p.id)) picks.push({ tag, p }); };

  // 1. 标题: 优先 manifest 元数据标题 (PDF 首段常是版权声明/作者块)
  push('标题', texts[0]);
  // 2. 摘要头: 首页第一个 >300 字符的正文段
  push('摘要(节选)', flat.find(p => p.kind === 'text' && p.translate !== false && p.original.length > 300 && p.id.startsWith('p1-')));
  // 3. 小节标题: 第 2 页起居中短段 (首页居中短段多为作者/机构行), 最多 3 个
  const bodyTexts = texts.filter(p => !p.refEntry);
  for (const p of bodyTexts.filter(p => p.centered && p.original.length < 60 && p.original.length > 2 && !p.id.startsWith('p1-')).slice(0, 3)) {
    push('小节标题', p);
  }
  // 4. 正文: 含行内公式占位的最长段 / 超长段 / 中位长度段 (排除参考文献条目)
  const withMask = bodyTexts.filter(p => p.maskItems && p.maskItems.length).sort((a, b) => b.original.length - a.original.length);
  push('正文(含行内公式)', withMask[0]);
  push('正文(长段)', bodyTexts.filter(p => !p.maskItems).sort((a, b) => b.original.length - a.original.length)[0]);
  const mid = bodyTexts.slice().sort((a, b) => a.original.length - b.original.length);
  push('正文(中位)', mid[Math.floor(mid.length / 2)]);
  // 5. 公式 + 其前邻段
  const fi = flat.findIndex(p => p.kind === 'formula' && p.original.length > 10);
  if (fi >= 0) {
    push('公式前邻段', flat[fi - 1]);
    push('公式(原样保留)', flat[fi]);
  }
  // 6. 表格
  push('表格', flat.find(p => p.kind === 'table'));
  // 7. 参考文献×2
  for (const p of flat.filter(p => p.refEntry).slice(0, 2)) push('参考文献', p);
  return picks;
}

// ===== 生成抽查材料 =====
function genSample() {
  const picks = pickSamples(doc.pages);
  const lines = [
    '# 翻译质量抽查 — ' + disc + '/' + id,
    '',
    '- 论文: ' + (meta.title || '(manifest 无标题)'),
    '- 学科: ' + disc + ' [' + (meta.sub || '?') + '], ' + doc.stats.pages + ' 页 / ' + doc.stats.paragraphs + ' 段',
    '- 填写说明: 在每节 "译文:" 后填写中文翻译; [[n]] 占位符须原样保留; 表格译为同列数 markdown',
    ''
  ];
  picks.forEach((s, i) => {
    const p = s.p;
    lines.push('## ' + (i + 1) + '. ' + s.tag + ' (' + p.id + ', kind=' + p.kind + ')');
    lines.push('');
    if (p.kind === 'table') {
      lines.push('原文 (表格):');
      lines.push('```');
      for (const r of p.table.rows) lines.push('| ' + r.join(' | ') + ' |');
      lines.push('```');
    } else {
      lines.push('原文: ' + p.original.slice(0, 1200) + (p.original.length > 1200 ? ' …[截断]' : ''));
    }
    lines.push('');
    lines.push('译文: (待填)');
    lines.push('');
  });
  fs.writeFileSync(sampleFile, lines.join('\n'), 'utf8');
  console.log('抽查材料已生成: ' + sampleFile + ' (' + picks.length + ' 节)');
}

// ===== 校验译文不变量 =====
function checkSample() {
  const md = fs.readFileSync(sampleFile, 'utf8');
  const sections = md.split(/^## /m).slice(1);
  let pass = 0, fail = 0, pending = 0;
  for (const sec of sections) {
    const head = sec.split('\n')[0];
    const en = (sec.match(/^原文: ([^\n]*)/m) || [])[1] || (sec.match(/```\n([\s\S]*?)```/) || [])[1] || '';
    // 多行译文: 从 "译文:" 起到节尾 (表格译文为多行 markdown)
    const cn = ((sec.match(/^译文: ([\s\S]*)/m) || [])[1] || '').trim();
    if (!cn || cn === '(待填)') { pending++; continue; }
    const problems = [];
    // 1. 占位符数量一致
    const enPh = (en.match(/\[\[\d+\]\]/g) || []).length;
    const cnPh = (cn.match(/\[\[\d+\]\]/g) || []).length;
    if (enPh !== cnPh) problems.push('占位符 ' + enPh + '→' + cnPh);
    // 2. 公式子串保留 (原文中 ≥4 字符的数学片段)
    for (const m of en.match(/[A-Za-z]\^\{?[\w-]+\}?|\w+\([^)]*\)/g) || []) {
      if (m.length >= 4 && !cn.includes(m)) { problems.push('公式丢失: ' + m); break; }
    }
    // 3. 长度比: 按 "中文字数 / 英文词数" 衡量 (EN→ZH 字符比天然 0.3-0.4, 不可用)
    //    正常学术翻译约 1.5-2.5 中文字/英文词 → 容差 [0.8, 4.0]; 公式回填 (cn===en) 跳过
    if (cn !== en) {
      const enWords = (en.match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || []).length;
      const zhChars = (cn.match(/[\u4e00-\u9fff]/g) || []).length;
      const perWord = enWords ? zhChars / enWords : 99;
      if (perWord < 0.8 || perWord > 4.0) problems.push('字/词比 ' + perWord.toFixed(2));
    }
    // 4. 表格列数
    if (/kind=table/.test(head)) {
      const enCols = (en.match(/\|/g) || []).length;
      const cnCols = (cn.match(/\|/g) || []).length;
      if (cnCols < enCols) problems.push('表格列数不足');
    }
    if (problems.length) { fail++; console.log('FAIL ' + head + ' → ' + problems.join('; ')); }
    else { pass++; }
  }
  console.log('校验结果: 通过 ' + pass + ', 失败 ' + fail + ', 未填 ' + pending);
  if (fail === 0) console.log('全部通过');
}

checkMode ? checkSample() : genSample();
