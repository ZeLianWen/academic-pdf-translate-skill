#!/usr/bin/env node
/**
 * build-release.mjs — 一键生成可上传开放平台的技能 ZIP
 *
 * 只从源码目录复制运行必需文件，裁剪 node_modules，给发布副本打依赖桥接补丁，
 * 做字段/体积/泄漏校验后压缩。
 *
 * 两个发布目标（--target）：
 *   workbuddy（默认）— 输出 WorkBuddy 开放平台包，二进制资源（cmaps / 标准字体 /
 *     gzip 依赖）以原始文件落盘，解压后总大小 ≤ 3MB：
 *       dist/<name>-v<version>.zip
 *       dist/<name>.zip          （同内容的固定文件名，方便上传）
 *   skillhub — 输出 SkillHub（skillhub.cn）发布包。SkillHub 平台仅允许文本类
 *     文件（.md/.js/.mjs/.json 等），拒绝 .bcmap/.pfb/.ttf/.gz 等二进制类型，
 *     因此全部二进制资源内嵌为 vendor/pdfjs-assets.mjs（base64），由
 *     runtime-deps.mjs 在运行时解码到系统临时目录；同时在 SKILL.md frontmatter
 *     注入 SkillHub CLI 发布必需的 slug / displayName 字段：
 *       dist/<name>-skillhub-v<version>.zip
 *       dist/<name>-skillhub.zip  （同内容的固定文件名，方便上传）
 *
 * 用法：
 *   node build-release.mjs [--target workbuddy|skillhub]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { minify } from 'terser';
import * as yaml from 'js-yaml';
import { buildTestPdf } from './test/fixtures/make-pdf.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SKILL_FILE = path.join(ROOT, 'SKILL.md');
const STAGE = path.join(ROOT, '.build-staging');
const VERIFY = path.join(ROOT, '.build-verify');
const OUT_DIR = path.join(ROOT, 'dist');
const TARGET = (() => {
  const i = process.argv.indexOf('--target');
  const t = i >= 0 ? process.argv[i + 1] : 'workbuddy';
  if (!['workbuddy', 'skillhub'].includes(t)) fail('未知 --target：' + t);
  return t;
})();
const SKILLHUB = TARGET === 'skillhub';
// SkillHub publish 接口限制 10MB；WorkBuddy 平台按 ZIP 与解压后体积限制 3MB。
const MAX_ZIP = SKILLHUB ? 10 * 1024 * 1024 : 3 * 1024 * 1024;
const MAX_EXTRACTED = SKILLHUB ? 16 * 1024 * 1024 : MAX_ZIP;
let stageRoot;

function fail(message) {
  throw new Error(message);
}

function readFrontmatter() {
  const md = fs.readFileSync(SKILL_FILE, 'utf8');
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) fail('SKILL.md 缺少 YAML frontmatter');
  const fm = match[1];
  const get = key => {
    const m = fm.match(new RegExp('^' + key + ':\\s*(.+)$', 'm'));
    if (!m) return null;
    return m[1].trim().replace(/^["\']|["\']$/g, '');
  };
  const section = key => {
    const m = fm.split(new RegExp(key + ':\\s*'))[1];
    return m ? m.split(/examples_en:|version:|author:/)[0] : '';
  };
  const countExamples = text => (text.match(/^-\s+/gm) || []).length;
  return {
    fm,
    name: get('name'),
    version: get('version'),
    fields: Object.fromEntries(
      ['name', 'display_name', 'display_name_en', 'description', 'description_zh', 'description_en', 'version', 'author']
        .map(key => [key, get(key)])
    ),
    examplesZh: countExamples(section('examples_zh')),
    examplesEn: countExamples(section('examples_en'))
  };
}

function ensure(condition, message) {
  if (!condition) fail(message);
}

function copyFile(relFrom, relTo) {
  const from = path.join(ROOT, relFrom);
  const to = path.join(stageRoot, relTo);
  ensure(fs.existsSync(from), '缺少源文件：' + relFrom);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(relFrom, relTo, filter = () => true) {
  const from = path.join(ROOT, relFrom);
  const to = path.join(stageRoot, relTo);
  ensure(fs.existsSync(from), '缺少源目录：' + relFrom);
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyDir(path.join(relFrom, entry.name), path.join(relTo, entry.name), filter);
    } else if (entry.isFile() && filter(entry.name)) {
      fs.copyFileSync(src, dst);
    }
  }
}

function copyGz(relFrom, relTo) {
  const from = path.join(ROOT, relFrom);
  const to = path.join(stageRoot, relTo);
  ensure(fs.existsSync(from), '缺少源文件：' + relFrom);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // 平台按解压后的文件大小计费；运行时依赖在 Node 里解压到临时目录后加载，
  // 这样大体积 JS 依赖只以 gzip 大小计入包体。
  fs.writeFileSync(to, zlib.gzipSync(fs.readFileSync(from), { level: 9 }));
}

function writeRuntimeDeps() {
  copyFile('scripts/runtime-deps.mjs', 'scripts/runtime-deps.mjs');
}

/**
 * SkillHub 变体：生成从内嵌资源表（vendor/pdfjs-assets.mjs）解码二进制资源的
 * runtime-deps.mjs。接口与源码版保持一致（materialize），并新增 materializeDir。
 */
function writeBundledRuntimeDeps() {
  const code = `// 发布包运行时依赖加载器（SkillHub 变体）：二进制资源内嵌于 vendor/pdfjs-assets.mjs，
// 首次使用时解码写入系统临时目录缓存后加载；Node 自带 zlib，无需任何额外依赖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import bundled from '../vendor/pdfjs-assets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(os.tmpdir(), 'xiaot-academic-pdf-translate-deps');

function entryBytes(rel) {
  const b64 = bundled[rel];
  if (typeof b64 !== 'string' || !b64) throw new Error('缺少内置资源：' + rel);
  return Buffer.from(b64, 'base64');
}

/**
 * 解压一个内置 gzip 依赖，返回解压后的文件路径与 file URL。
 * @param {string} rel 相对技能根目录的路径，例如 vendor/pdf.min.mjs.gz
 */
export function materialize(rel) {
  const raw = entryBytes(rel);
  const name = path.basename(rel, '.gz');
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  const dir = path.join(CACHE, hash);
  const out = path.join(dir, name);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(out, zlib.gunzipSync(raw));
  }
  return { path: out, url: pathToFileURL(out).href };
}

/**
 * 展开内嵌资源中前缀为 prefix 的全部文件到缓存目录，返回目录路径。
 * @param {string} relPrefix 资源前缀，例如 cmaps/ 或 fonts/
 */
export function materializeDir(relPrefix) {
  const names = Object.keys(bundled).filter(k => k.startsWith(relPrefix));
  if (!names.length) throw new Error('缺少内置资源目录：' + relPrefix);
  const hash = crypto.createHash('sha1');
  hash.update(relPrefix);
  for (const name of names) {
    hash.update(name);
    hash.update(bundled[name]);
  }
  const dir = path.join(CACHE, hash.digest('hex').slice(0, 16), relPrefix.replace(/\\/+$/, ''));
  if (!fs.existsSync(path.join(dir, names[0].slice(relPrefix.length)))) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of names) {
      fs.writeFileSync(path.join(dir, name.slice(relPrefix.length)), entryBytes(name));
    }
  }
  return dir;
}
`;
  fs.writeFileSync(path.join(stageRoot, 'scripts/runtime-deps.mjs'), code);
}

/**
 * SkillHub 变体：把 cmaps / 标准字体 / gzip 依赖全部内嵌为
 * vendor/pdfjs-assets.mjs（base64 资源表），发布包内不再出现任何二进制类型文件。
 */
function writeBundledAssets() {
  const entries = [];
  const add = (rel, bytes) => entries.push([rel, bytes]);

  const vendorSources = [
    ['node_modules/pdfjs-dist/legacy/build/pdf.min.mjs', 'vendor/pdf.min.mjs.gz'],
    ['node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'vendor/pdf.worker.min.mjs.gz'],
    ['node_modules/pdf-lib/dist/pdf-lib.esm.min.js', 'vendor/pdf-lib.esm.min.js.gz'],
    ['node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js', 'vendor/fontkit.umd.cjs.gz']
  ];
  for (const [relFrom, relTo] of vendorSources) {
    const from = path.join(ROOT, relFrom);
    ensure(fs.existsSync(from), '缺少源文件：' + relFrom);
    add(relTo, zlib.gzipSync(fs.readFileSync(from), { level: 9 }));
  }

  // 仅保留 UCS2 / UTF8 / 传统编码 CMap，剔除极少用到的 UTF16 / UTF32 变体。
  const cmapsDir = path.join(ROOT, 'node_modules/pdfjs-dist/cmaps');
  ensure(fs.existsSync(cmapsDir), '缺少源目录：node_modules/pdfjs-dist/cmaps');
  for (const name of fs.readdirSync(cmapsDir).sort()) {
    if (/UTF(16|32)/i.test(name)) continue;
    add('cmaps/' + name, fs.readFileSync(path.join(cmapsDir, name)));
  }

  const fontsDir = path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts');
  ensure(fs.existsSync(fontsDir), '缺少源目录：node_modules/pdfjs-dist/standard_fonts');
  for (const name of fs.readdirSync(fontsDir).sort()) {
    add('fonts/' + name, fs.readFileSync(path.join(fontsDir, name)));
  }

  const lines = [
    '// 内嵌二进制资源表（base64）。SkillHub 平台仅允许文本类文件，',
    '// cmaps / 标准字体 / gzip 依赖统一内嵌于本模块，由 runtime-deps.mjs 解码后使用。',
    'export default {'
  ];
  for (const [rel, bytes] of entries) {
    lines.push('  ' + JSON.stringify(rel) + ': ' + JSON.stringify(bytes.toString('base64')) + ',');
  }
  lines.push('};');
  fs.mkdirSync(path.join(stageRoot, 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(stageRoot, 'vendor/pdfjs-assets.mjs'), lines.join('\n') + '\n');
  return entries.length;
}

function writeReleaseShims() {
  const pdfjsSrc = fs.readFileSync(path.join(ROOT, 'scripts/pdfjs-shim.mjs'), 'utf8');
  const pdfjsMarker = "const pdfjs = await import('../node_modules/pdfjs-dist/legacy/build/pdf.mjs');";
  ensure(pdfjsSrc.includes(pdfjsMarker), 'pdfjs-shim.mjs 缺少预期的导入语句');
  const pdfjsOut = pdfjsSrc.replace(pdfjsMarker, [
    "const { url: pdfUrl } = materialize('vendor/pdf.min.mjs.gz');",
    "const { url: workerUrl } = materialize('vendor/pdf.worker.min.mjs.gz');",
    'const pdfjs = await import(pdfUrl);',
    'pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;'
  ].join('\n'));
  fs.writeFileSync(path.join(stageRoot, 'scripts/pdfjs-shim.mjs'),
    "import { materialize } from './runtime-deps.mjs';\n" + pdfjsOut);

  const libSrc = fs.readFileSync(path.join(ROOT, 'scripts/pdf-lib-shim.mjs'), 'utf8');
  const libMarker = "export * from '../node_modules/pdf-lib/dist/pdf-lib.esm.min.js';";
  const fontMarker = "const mod = require('../node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js');";
  ensure(libSrc.includes(libMarker) && libSrc.includes(fontMarker), 'pdf-lib-shim.mjs 缺少预期的导入语句');
  const libOut = libSrc
    .replace(libMarker, [
      "const lib = await import(materialize('vendor/pdf-lib.esm.min.js.gz').url);",
      'export const PDFDocument = lib.PDFDocument;',
      'export const rgb = lib.rgb;'
    ].join('\n'))
    .replace(fontMarker, "const mod = require(materialize('vendor/fontkit.umd.cjs.gz').path);");
  fs.writeFileSync(path.join(stageRoot, 'scripts/pdf-lib-shim.mjs'),
    "import { materialize } from './runtime-deps.mjs';\n" + libOut);
}

function patch(relFile, replacements) {
  const file = path.join(stageRoot, relFile);
  let text = fs.readFileSync(file, 'utf8');
  for (const [from, to] of replacements) {
    ensure(text.includes(from), '补丁目标未找到（' + relFile + '）：' + from.slice(0, 80));
    text = text.replace(from, to);
  }
  fs.writeFileSync(file, text);
}

/**
 * 用 terser 压缩混淆 stage 内全部 ESM 脚本与库。
 * 只做安全压缩：字符串字面量、import.meta、动态 import 均保留，注释按 @license/@preserve 保留。
 */
async function minifyStage() {
  const files = [];
  for (const dir of ['scripts', 'lib']) {
    const d = path.join(stageRoot, dir);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isFile() && /\.(js|mjs)$/.test(e.name)) files.push(path.join(d, e.name));
    }
  }
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const result = await minify(src, {
      module: true,
      compress: { passes: 2 },
      mangle: true,
      format: { comments: 'some' }
    });
    ensure(result.code && result.code.length > 0, 'terser 输出为空：' + path.relative(stageRoot, file));
    fs.writeFileSync(file, result.code);
  }
  return files.length;
}

/**
 * 冒烟回归：对混淆后的 stage 包走一遍完整工作流
 * （parse → 底稿 → 译文 → render MD/HTML → render-pdf 矢量 PDF），任一步失败即中止发布。
 */
async function verifyRelease() {
  if (fs.existsSync(VERIFY)) fs.rmSync(VERIFY, { recursive: true, force: true });
  const work = path.join(VERIFY, 'work');
  const out = path.join(VERIFY, 'out');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  const scripts = path.join(stageRoot, 'scripts');
  const pdfPath = path.join(work, 'smoke.pdf');
  const parsePath = path.join(work, 'smoke.parse.json');
  const dumpPath = path.join(work, 'smoke-dump.txt');
  const trPath = path.join(work, 'smoke.translations.json');
  fs.writeFileSync(pdfPath, buildTestPdf());

  const run = (script, args) => {
    const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { encoding: 'utf8' });
    ensure(r.status === 0, '冒烟失败 ' + script + '：' + String(r.stderr || r.stdout || '').slice(0, 500));
  };

  run('parse.js', [pdfPath, '-o', parsePath]);
  ensure(fs.existsSync(parsePath), 'parse.js 未输出 parse.json');
  run('dump-for-translate.mjs', [parsePath, '-o', dumpPath, '-w', '110']);
  ensure(fs.statSync(dumpPath).size > 100, '底稿为空');

  const doc = JSON.parse(fs.readFileSync(parsePath, 'utf8'));
  const trParas = {};
  for (const page of doc.pages) {
    for (const p of page.paragraphs) {
      if (!p.translate) continue;
      if (p.kind === 'table') {
        trParas[p.id] = '| 模型 | 准确率 | 参数量 |\n|---|---|---|\n' +
          p.table.rows.slice(1).map(r => '| ' + r.join(' | ') + ' |').join('\n');
      } else {
        trParas[p.id] = '【译】' + (p.masked || p.original);
      }
    }
  }
  fs.writeFileSync(trPath, JSON.stringify({ targetLang: '中文', docName: 'smoke', paragraphs: trParas }));

  run('render.js', [parsePath, trPath, '-o', out, '--name', 'smoke']);
  ensure(fs.statSync(path.join(out, 'smoke-译文.md')).size > 100, '译文 MD 异常');
  ensure(fs.statSync(path.join(out, 'smoke-双语对照.html')).size > 500, '双语 HTML 异常');
  run('render-pdf.mjs', [parsePath, trPath, pdfPath, '-o', out, '--name', 'smoke']);
  ensure(fs.statSync(path.join(out, 'smoke-双语对照.pdf')).size > 3000, '矢量 PDF 异常');
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function validate(stageName, info) {
  const missing = Object.entries(info.fields).filter(([, v]) => !v).map(([k]) => k);
  ensure(missing.length === 0, 'SKILL.md 缺少字段：' + missing.join(', '));
  ensure(/^\d+\.\d+\.\d+$/.test(info.version), 'version 必须是三段式 SemVer，例如 1.1.1');
  ensure(info.examplesZh > 0 && info.examplesEn > 0, 'examples_zh / examples_en 不能为空');
  ensure(!/\bagent_created\b|allowed-tools/.test(info.fm), 'frontmatter 含平台不允许的字段');
  ensure(info.name === stageName, 'frontmatter name 与打包目录名不一致：' + info.name + ' vs ' + stageName);

  // 权威 YAML 校验：平台用严格 YAML 解析 frontmatter，这里用 js-yaml 提前拦截语法错误
  const fmObj = yaml.load(info.fm);
  ensure(fmObj && typeof fmObj === 'object' && !Array.isArray(fmObj), 'frontmatter 不是合法 YAML 映射');
  for (const key of ['name', 'display_name', 'display_name_en', 'description', 'description_zh', 'description_en', 'version', 'author']) {
    ensure(typeof fmObj[key] === 'string' && fmObj[key].length > 0, 'YAML 字段缺失或非字符串：' + key);
  }
  for (const key of ['examples_zh', 'examples_en']) {
    ensure(Array.isArray(fmObj[key]) && fmObj[key].length > 0 && fmObj[key].every(x => typeof x === 'string'),
      'YAML ' + key + ' 必须是非空字符串数组');
  }
  for (const key of ['name', 'version', 'description', 'description_en']) {
    ensure(fmObj[key] === info.fields[key], 'YAML 解析值与正则提取值不一致：' + key);
  }

  let extractedBytes = 0;
  for (const file of walk(stageRoot)) {
    const rel = path.relative(stageRoot, file);
    ensure(rel.split(/[\\/]/).length <= 2, '目录层级超过两级：' + rel);
    extractedBytes += fs.statSync(file).size;
    // 保守起见按真实解压总量校验，不再依赖平台不稳定的排除规则。
    if (!/\.(md|js|mjs|json)$/.test(file) || file.endsWith('.bcmap')) continue;
    const text = fs.readFileSync(file, 'utf8');
    ensure(!/C:\\Users\\|D:\\work\\|Bearer\s/.test(text), '发现本机路径或密钥：' + rel);
  }
  ensure(extractedBytes < MAX_EXTRACTED,
    '解压后总大小超限：' + (extractedBytes / 1024).toFixed(2) + ' KB（上限 ' + Math.round(MAX_EXTRACTED / 1024) + ' KB）');
}

// ---- 纯 Node ZIP 写入 --------------------------------------------------------
// 不能用 PowerShell 的 Compress-Archive：Windows PowerShell 5.1 会把条目名写成
// 反斜杠（xiaot-academic-pdf-translate\SKILL.md），开放平台校验器直接拒绝。
// 这里自己写 ZIP，条目名一律使用正斜杠，且只写文件条目（不写目录条目）。
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

function writeZip(stageName, zipPath) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });

  const root = path.join(STAGE, stageName);
  const files = walk(root).sort();
  const local = [];
  const central = [];
  let offset = 0;
  const now = dosDateTime(new Date());

  for (const file of files) {
    const name = path.relative(root, file).split(path.sep).join('/');
    ensure(!name.includes('\\'), 'ZIP 条目名含反斜杠：' + name);
    const nameBuf = Buffer.from(stageName + '/' + name, 'utf8');
    const raw = fs.readFileSync(file);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);            // version needed
    lfh.writeUInt16LE(0x0800, 6);        // UTF-8 文件名
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(now.time, 10);
    lfh.writeUInt16LE(now.date, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    local.push(lfh, nameBuf, data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);            // version made by
    cdh.writeUInt16LE(20, 6);            // version needed
    cdh.writeUInt16LE(0x0800, 8);        // UTF-8 文件名
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(now.time, 12);
    cdh.writeUInt16LE(now.date, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(data.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);            // extra
    cdh.writeUInt16LE(0, 32);            // comment
    cdh.writeUInt16LE(0, 34);            // disk
    cdh.writeUInt16LE(0, 36);            // internal attrs
    cdh.writeUInt32LE(0, 38);            // external attrs
    cdh.writeUInt32LE(offset, 42);
    central.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(zipPath, Buffer.concat([...local, centralBuf, eocd]));
  return files.length;
}

function readZipEntryNames(zipPath) {
  const buf = fs.readFileSync(zipPath);
  // 从尾部定位 EOCD，再按记录数顺序读取中央目录，避免误命中压缩数据里的签名。
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  ensure(eocd >= 0, 'ZIP 缺少 EOCD 记录：' + zipPath);
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let n = 0; n < total; n++) {
    ensure(buf.readUInt32LE(p) === 0x02014b50, '中央目录记录损坏（第 ' + n + ' 条）');
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function verifyZipEntries(zipPath, stageName, expectedCount) {
  const names = readZipEntryNames(zipPath);
  ensure(names.length === expectedCount,
    'ZIP 条目数与文件数不一致：' + names.length + ' vs ' + expectedCount);
  for (const name of names) {
    ensure(!name.includes('\\'), 'ZIP 条目名含反斜杠（平台会拒绝）：' + name);
    ensure(!name.startsWith('/') && !name.includes('//'), 'ZIP 条目名路径异常：' + name);
    ensure(name.startsWith(stageName + '/'), 'ZIP 条目未落在技能根目录下：' + name);
  }
  return names.length;
}

function zip(stageName, zipPath) {
  writeZip(stageName, zipPath);
}

async function main() {
  const info = readFrontmatter();
  const stageName = info.name;
  stageRoot = path.join(STAGE, stageName);

  if (fs.existsSync(STAGE)) fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(stageRoot, { recursive: true });

  copyFile('SKILL.md', 'SKILL.md');
  copyDir('references', 'references');
  copyDir('lib', 'lib', name => /\.(js|mjs)$/.test(name));

  for (const script of [
    'parse.js',
    'render.js',
    'dump-for-translate.mjs',
    'render-pdf.mjs'
  ]) {
    copyFile(path.join('scripts', script), path.join('scripts', script));
  }
  if (SKILLHUB) {
    writeBundledRuntimeDeps();
  } else {
    writeRuntimeDeps();
  }
  writeReleaseShims();

  if (SKILLHUB) {
    // SkillHub 平台仅允许文本类文件：cmaps / 标准字体 / gzip 依赖
    // 全部内嵌为 vendor/pdfjs-assets.mjs，运行时解码到临时目录后使用。
    writeBundledAssets();
  } else {
    // 大体积 JS 依赖以 gzip 存储，运行时由 runtime-deps.mjs 解压到临时目录加载。
    copyGz('node_modules/pdfjs-dist/legacy/build/pdf.min.mjs', 'vendor/pdf.min.mjs.gz');
    copyGz('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'vendor/pdf.worker.min.mjs.gz');
    copyGz('node_modules/pdf-lib/dist/pdf-lib.esm.min.js', 'vendor/pdf-lib.esm.min.js.gz');
    copyGz('node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js', 'vendor/fontkit.umd.cjs.gz');
    copyDir('node_modules/pdfjs-dist/standard_fonts', 'fonts');
    // 平台按“解压后总大小”限制 3MB。仅保留 UCS2 / UTF8 / 传统编码 CMap，
    // 剔除极少用到的 UTF16 / UTF32 变体；它们缺失只影响极少数中文/日文 PDF 的字符映射。
    copyDir('node_modules/pdfjs-dist/cmaps', 'cmaps', name => !/UTF(16|32)/i.test(name));
  }

  fs.writeFileSync(path.join(stageRoot, 'package.json'), JSON.stringify({
    name: info.name,
    version: info.version,
    private: true,
    type: 'module',
    description: 'Structure-preserving academic PDF translation skill'
  }, null, 2) + '\n');

  const parsePatches = SKILLHUB ? [
    ["import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';", "import { getDocument, OPS } from './pdfjs-shim.mjs';"],
    ["import { createRequire } from 'node:module';", "import { materializeDir } from './runtime-deps.mjs';"],
    ["const require = createRequire(import.meta.url);\n  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));",
     "const fontsDir = materializeDir('fonts/');\n  const cmapsDir = materializeDir('cmaps/');"],
    ["standardFontDataUrl: toUrl(path.join(root, 'standard_fonts')),\n    cMapUrl: toUrl(path.join(root, 'cmaps')),",
     "standardFontDataUrl: toUrl(fontsDir),\n    cMapUrl: toUrl(cmapsDir),"]
  ] : [
    ["import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';", "import { getDocument, OPS } from './pdfjs-shim.mjs';"],
    ["import { createRequire } from 'node:module';", "import { createRequire } from 'node:module';\nimport { fileURLToPath } from 'node:url';"],
    ["const root = path.dirname(require.resolve('pdfjs-dist/package.json'));", "const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');"],
    ["standardFontDataUrl: toUrl(path.join(root, 'standard_fonts')),", "standardFontDataUrl: toUrl(path.join(root, 'fonts')),"]
  ];
  patch('scripts/parse.js', parsePatches);

  if (SKILLHUB) {
    // SkillHub CLI 发布要求 frontmatter 含 slug / displayName；同时同步 FAQ 文案
    //（包内已无 fonts/、cmaps/ 目录，二进制资源内嵌于 vendor/pdfjs-assets.mjs）。
    patch('SKILL.md', [
      ['name: ' + info.name,
       'name: ' + info.name + '\nslug: ' + info.name + '\ndisplayName: ' + String(info.fields.display_name)],
      ['且没有移动或删除技能包内的 `vendor/`、`fonts/`、`cmaps/` 目录。',
       '且没有移动或删除技能包内的 `scripts/`、`vendor/` 文件。']
    ]);
  }
  patch('scripts/render-pdf.mjs', [[
    "import { PDFDocument, rgb } from 'pdf-lib';\nimport fontkit from '@pdf-lib/fontkit';",
    "import fontkit, { PDFDocument, rgb } from './pdf-lib-shim.mjs';"
  ]]);

  const minifiedCount = await minifyStage();
  validate(stageName, info);

  const suffix = SKILLHUB ? '-skillhub' : '';
  const versioned = path.join(OUT_DIR, stageName + suffix + '-v' + info.version + '.zip');
  const latest = path.join(OUT_DIR, stageName + suffix + '.zip');
  zip(stageName, versioned);
  fs.copyFileSync(versioned, latest);

  const size = fs.statSync(versioned).size;
  ensure(size < MAX_ZIP,
    'ZIP 超过 ' + TARGET + ' 平台 ' + (MAX_ZIP / 1024 / 1024).toFixed(0) + 'MB 限制：' + (size / 1024 / 1024).toFixed(2) + ' MB');

  const count = walk(stageRoot).length;
  const entries = verifyZipEntries(versioned, stageName, count);
  await verifyRelease();
  console.log('打包完成：' + info.name + ' v' + info.version + '（target: ' + TARGET + '）');
  console.log('文件数：' + count + '（其中混淆压缩 ' + minifiedCount + ' 个 JS），ZIP：' + (size / 1024 / 1024).toFixed(2) + ' MB');
  console.log('ZIP 条目：' + entries + ' 个，全部使用正斜杠路径（无反斜杠）');
  console.log('冒烟回归：parse → 底稿 → MD/HTML → 矢量 PDF 全部通过');
  console.log('版本包：' + versioned);
  console.log('固定包：' + latest);
}

try {
  await main();
} catch (error) {
  console.error('✗ ' + error.message);
  process.exitCode = 1;
} finally {
  if (fs.existsSync(STAGE) && process.env.KEEP_STAGE !== '1') {
    fs.rmSync(STAGE, { recursive: true, force: true });
  }
  if (fs.existsSync(VERIFY) && process.env.KEEP_VERIFY !== '1') {
    fs.rmSync(VERIFY, { recursive: true, force: true });
  }
}
