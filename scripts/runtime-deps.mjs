// 发布包运行时依赖加载器：把内置 gzip 依赖解压到临时目录后导入。
// 平台按 ZIP 内文件的解压后大小计费，gzip 存储可显著降低包体；
// Node 自带 zlib，无需任何额外依赖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(os.tmpdir(), 'xiaot-academic-pdf-translate-deps');

/**
 * 解压一个内置 gzip 依赖，返回解压后的文件路径与 file URL。
 * @param {string} rel 相对技能根目录的路径，例如 vendor/pdf.min.mjs.gz
 */
export function materialize(rel) {
  const gzPath = path.resolve(HERE, '..', rel);
  if (!fs.existsSync(gzPath)) throw new Error('缺少内置依赖：' + rel);
  const name = path.basename(rel, '.gz');
  const hash = crypto.createHash('sha1').update(fs.readFileSync(gzPath)).digest('hex').slice(0, 16);
  const dir = path.join(CACHE, hash);
  const out = path.join(dir, name);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(out, zlib.gunzipSync(fs.readFileSync(gzPath)));
  }
  return { path: out, url: pathToFileURL(out).href };
}
