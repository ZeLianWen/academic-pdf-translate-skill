#!/usr/bin/env node
/**
 * check-release.mjs — 对 dist ZIP 做发布前统一审计
 *
 * 检查项：ZIP/解压体积、SKILL.md YAML 权威解析、目录结构、必备文件、
 *         泄漏扫描（本机路径/密钥）、SKILL.md 引用一致性、UTF-8 中文完整性。
 *
 * 用法：node check-release.mjs [zip路径]
 *   不传参数时默认审计 dist/xiaot-academic-pdf-translate.zip
 *
 * 文件名含 -skillhub 的包按 SkillHub（skillhub.cn）规则审计：
 *   ZIP < 10MB、解压后 < 16MB、必备 vendor/pdfjs-assets.mjs、
 *   包内只允许 .md/.js/.mjs/.json 等文本类型、frontmatter 含 slug/displayName。
 * 其余包按 WorkBuddy 规则审计（3MB、vendor/*.gz、fonts/、cmaps/）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import * as yaml from 'js-yaml';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const zipPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'dist', 'xiaot-academic-pdf-translate.zip');
const isSkillhub = /-skillhub/.test(path.basename(zipPath));
const MAX_ZIP_BYTES = isSkillhub ? 10 * 1024 * 1024 : 3 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = isSkillhub ? 16 * 1024 * 1024 : 3 * 1024 * 1024;
const SKILLHUB_ALLOWED_EXT = /\.(md|js|mjs|json)$/;

let passCount = 0;
let failCount = 0;
function ok(name, cond, detail = '') {
  if (cond) { passCount++; console.log('  ✓ ' + name); }
  else { failCount++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-audit-'));

/** 读取 ZIP 中央目录里的条目名（顺序读取，避免误命中压缩数据中的签名）。 */
function readZipEntryNames(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

try {
  console.log('审计对象：' + zipPath);

  // ===== 1. 解压 =====
  ok('ZIP 文件存在', fs.existsSync(zipPath));
  if (!fs.existsSync(zipPath)) process.exit(1);

  // 平台校验器直接拒绝含反斜杠的条目名（Windows Compress-Archive 的老问题）
  const entryNames = readZipEntryNames(zipPath);
  ok('ZIP 中央目录可解析', Array.isArray(entryNames) && entryNames.length > 0);
  if (Array.isArray(entryNames)) {
    const backslash = entryNames.filter(n => n.includes('\\'));
    ok('条目名无反斜杠（' + entryNames.length + ' 个条目）', backslash.length === 0,
      backslash.length + ' 个含反斜杠，例如 ' + backslash.slice(0, 3).join(', '));
    const roots = new Set(entryNames.map(n => n.split('/')[0]));
    ok('条目全部位于同一根目录下（' + [...roots].join(', ') + '）', roots.size === 1);
    ok('条目名无绝对路径 / 空段', entryNames.every(n => !n.startsWith('/') && !n.includes('//')));
  }

  if (process.platform === 'win32') {
    const cmd = "$ProgressPreference='SilentlyContinue'; Expand-Archive -LiteralPath '" + zipPath +
      "' -DestinationPath '" + tmp + "' -Force";
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
    ok('ZIP 可正常解压', r.status === 0, String(r.stderr || '').slice(0, 200));
    if (r.status !== 0) process.exit(1);
  } else {
    const r = spawnSync('unzip', ['-q', zipPath, '-d', tmp], { encoding: 'utf8' });
    ok('ZIP 可正常解压', r.status === 0, String(r.stderr || '').slice(0, 200));
    if (r.status !== 0) process.exit(1);
  }
  const topDirs = fs.readdirSync(tmp, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
  ok('ZIP 内只有单一技能根目录', topDirs.length === 1, '实际：' + topDirs.join(', '));
  const skillDir = path.join(tmp, topDirs[0]);
  const skillName = topDirs[0];

  // ===== 2. 体积 =====
  const zipBytes = fs.statSync(zipPath).size;
  const files = walk(skillDir);
  const extractedBytes = files.reduce((s, f) => s + fs.statSync(f).size, 0);
  ok('ZIP < ' + (MAX_ZIP_BYTES / 1024 / 1024).toFixed(0) + 'MB（' + (zipBytes / 1024 / 1024).toFixed(2) + ' MB）', zipBytes < MAX_ZIP_BYTES);
  ok('解压后总量 < ' + (MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0) + 'MB（' + (extractedBytes / 1024).toFixed(0) + ' KB）', extractedBytes < MAX_EXTRACTED_BYTES);
  ok('目录层级 ≤ 2', files.every(f => path.relative(skillDir, f).split(path.sep).length <= 2));

  // ===== 3. SKILL.md frontmatter 权威解析 =====
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  ok('SKILL.md 存在', fs.existsSync(skillMdPath));
  const md = fs.readFileSync(skillMdPath, 'utf8');
  const fmMatch = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  ok('frontmatter 定界符完整', !!fmMatch);
  let fm = {};
  let yamlError = '';
  try { fm = yaml.load(fmMatch ? fmMatch[1] : '') || {}; }
  catch (e) { yamlError = e.message; }
  ok('frontmatter 为合法 YAML（平台严格解析）', !yamlError, yamlError);
  for (const key of ['name', 'display_name', 'display_name_en', 'description', 'description_zh', 'description_en', 'version', 'author']) {
    ok('字段 ' + key + ' 非空字符串', typeof fm[key] === 'string' && fm[key].length > 0);
  }
  for (const key of ['examples_zh', 'examples_en']) {
    ok(key + ' 为非空字符串数组', Array.isArray(fm[key]) && fm[key].length > 0 && fm[key].every(x => typeof x === 'string' && x.length > 0));
  }
  ok('name 与包根目录一致（' + skillName + '）', fm.name === skillName, '实际 ' + fm.name);
  ok('version 为三段式 SemVer', /^\d+\.\d+\.\d+$/.test(String(fm.version)), String(fm.version));
  if (isSkillhub) {
    ok('frontmatter 含合法 slug（SkillHub CLI 发布必需）',
      typeof fm.slug === 'string' && fm.slug.length >= 2 && fm.slug.length <= 128 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(fm.slug),
      String(fm.slug));
    ok('frontmatter 含 displayName（SkillHub CLI 发布必需）',
      typeof fm.displayName === 'string' && fm.displayName.length > 0, String(fm.displayName));
  }
  // 断言不绑定具体措辞（SKILL.md 文案会迭代），只验证中文确实以 UTF-8 正常解码
  const cjkCount = (md.match(/[\u4e00-\u9fff]/g) || []).length;
  ok('SKILL.md 中文内容完整（UTF-8，' + cjkCount + ' 个汉字）',
    cjkCount > 200 && /标准工作流/.test(md) && !md.includes('\uFFFD') && !/锟斤拷|Ã¤|Ã©/.test(md));
  ok('frontmatter 无禁用字段', !/agent_created|allowed-tools/.test(fmMatch ? fmMatch[1] : ''));

  // ===== 4. 必备文件 =====
  const mustHave = [
    'SKILL.md', 'package.json', 'references/workflow.md',
    'scripts/parse.js', 'scripts/render.js', 'scripts/dump-for-translate.mjs', 'scripts/render-pdf.mjs',
    'scripts/runtime-deps.mjs', 'scripts/pdfjs-shim.mjs', 'scripts/pdf-lib-shim.mjs',
    'lib/heuristics.js', 'lib/text-utils.js', 'lib/table-detect.js', 'lib/bilingual-texts.mjs',
    ...(isSkillhub
      ? ['vendor/pdfjs-assets.mjs']
      : [
          'vendor/pdf.min.mjs.gz', 'vendor/pdf.worker.min.mjs.gz',
          'vendor/pdf-lib.esm.min.js.gz', 'vendor/fontkit.umd.cjs.gz'
        ])
  ];
  for (const rel of mustHave) {
    ok('存在 ' + rel, fs.existsSync(path.join(skillDir, rel)));
  }
  if (isSkillhub) {
    const badTypes = files.filter(f => !SKILLHUB_ALLOWED_EXT.test(f));
    ok('SkillHub 包仅含平台允许的文本类型（.md/.js/.mjs/.json）', badTypes.length === 0,
      badTypes.map(f => path.relative(skillDir, f)).slice(0, 5).join(', '));
  } else {
    const fonts = fs.existsSync(path.join(skillDir, 'fonts')) ? fs.readdirSync(path.join(skillDir, 'fonts')) : [];
    const cmaps = fs.existsSync(path.join(skillDir, 'cmaps')) ? fs.readdirSync(path.join(skillDir, 'cmaps')) : [];
    ok('fonts/ 非空（标准字体，' + fonts.length + ' 个）', fonts.length > 0);
    ok('cmaps/ 非空且无 UTF16/32 变体（' + cmaps.length + ' 个）', cmaps.length > 0 && !cmaps.some(n => /UTF(16|32)/i.test(n)));
  }

  // ===== 5. package.json =====
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(skillDir, 'package.json'), 'utf8')); }
  catch { /* 留空触发失败 */ }
  ok('package.json 合法且 type=module', pkg.type === 'module');
  ok('package.json 版本与 frontmatter 一致', pkg.version === fm.version);

  // ===== 6. SKILL.md 引用一致性 =====
  const refsOk = ['scripts/parse.js', 'scripts/dump-for-translate.mjs', 'scripts/render.js', 'scripts/render-pdf.mjs', 'references/workflow.md']
    .every(rel => md.includes(rel.split('/').pop()) && fs.existsSync(path.join(skillDir, rel)));
  ok('SKILL.md 提到的脚本/文档全部在包内', refsOk);

  // ===== 7. 泄漏扫描（文本文件） =====
  let leaks = [];
  for (const f of files) {
    if (!/\.(md|js|mjs|json)$/.test(f) || f.endsWith('.bcmap')) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (/C:\\Users\\|D:\\work\\|Bearer\s/.test(text)) leaks.push(path.relative(skillDir, f));
  }
  ok('无本机路径 / 密钥泄漏', leaks.length === 0, leaks.join(', '));

  // ===== 8. 混淆确认 =====
  const sample = fs.readFileSync(path.join(skillDir, 'lib', 'bilingual-texts.mjs'), 'utf8');
  ok('lib 已混淆压缩（无源码注释/长变量名）', !/\/\*\*[\s\S]*?\*\//.test(sample) && sample.split('\n').length < 30);

  console.log('');
  console.log('审计结果：' + passCount + ' 通过，' + failCount + ' 失败');
  if (failCount > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
