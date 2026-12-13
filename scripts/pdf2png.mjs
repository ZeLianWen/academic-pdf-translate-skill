#!/usr/bin/env node
/**
 * pdf2png.mjs — 矢量双语对照 PDF → 高倍渲染 PNG 截图 (视觉校验用)
 *
 * render-pdf.mjs (矢量版) 的输出是 PDF, 无法直接截图; 本工具用 pdf.js 按
 * 指定倍率把 PDF 各页渲染为 canvas, Chrome 无头整页截图, 供人工/多模态校验。
 * 倍率即模拟放大倍数 (矢量内容放大不失真)。
 *
 * 用法:
 *   node scripts/pdf2png.mjs input.pdf out.png [scale=1.5]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { findBrowser } from './render-pdf-raster.mjs';

const [pdfPath, outPng, scaleArg] = process.argv.slice(2);
if (!pdfPath || !outPng) {
  console.log('用法: node scripts/pdf2png.mjs input.pdf out.png [scale=1.5]');
  process.exit(1);
}
const scale = parseFloat(scaleArg || '1.5');
const browser = findBrowser(null);
if (!browser) {
  console.error('未找到 Chrome/Edge');
  process.exit(1);
}
const require = createRequire(import.meta.url);
const root = path.dirname(require.resolve('pdfjs-dist/package.json'));

const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#555}canvas{display:block;margin:0 auto 8px}</style>
<img src="/hold" style="display:none">
<script type="module">
const release = () => fetch('/release').catch(() => {});
try {
  const pdfjs = await import('/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const buf = await (await fetch('/paper.pdf')).arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: '/cmaps/', cMapPacked: true, standardFontDataUrl: '/standard_fonts/' }).promise;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: ${scale} });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    document.body.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  }
} catch (e) { document.body.textContent = 'ERR: ' + e.message; }
await release();
</script>`;

const held = [];
const GIF_1PX = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const releaseAll = () => {
  while (held.length) {
    const r = held.pop();
    try { r.writeHead(200, { 'Content-Type': 'image/gif' }); r.end(GIF_1PX); } catch (e) {}
  }
};
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
  if (url === '/') return send('text/html; charset=utf-8', html);
  if (url === '/hold') { held.push(res); return; }
  if (url === '/release') { releaseAll(); return send('text/plain', 'ok'); }
  if (url === '/pdf.mjs') return send('text/javascript', fs.readFileSync(path.join(root, 'build', 'pdf.min.mjs')));
  if (url === '/pdf.worker.mjs') return send('text/javascript', fs.readFileSync(path.join(root, 'build', 'pdf.worker.min.mjs')));
  if (url === '/paper.pdf') return send('application/pdf', fs.readFileSync(pdfPath));
  res.writeHead(404); res.end();
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const outAbs = path.resolve(outPng);
  try { fs.unlinkSync(outAbs); } catch (e) {}
  const profile = path.join(path.dirname(outAbs), '.pdf2png.tmp-profile');
  const proc = spawn(browser,
    ['--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
      '--user-data-dir=' + profile, '--window-size=1900,2600', '--screenshot=' + outAbs,
      'http://127.0.0.1:' + port + '/'], { stdio: 'ignore' });
  proc.on('error', err => { console.error(String(err)); process.exit(1); });
  proc.on('close', () => {
    const started = Date.now();
    const timer = setInterval(() => {
      let ok = false;
      try { ok = fs.existsSync(outAbs); } catch (e) {}
      if (ok && fs.statSync(outAbs).size > 0) {
        clearInterval(timer);
        console.log(`已输出: ${outAbs} (${fs.statSync(outAbs).size} bytes, ${scale}x 渲染)`);
        releaseAll();
        server.close(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} });
        return;
      }
      if (Date.now() - started > 120000) {
        clearInterval(timer);
        console.error('截图超时');
        releaseAll();
        server.close(() => process.exit(1));
      }
    }, 400);
  });
});
