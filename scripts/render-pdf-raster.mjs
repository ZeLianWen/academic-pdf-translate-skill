#!/usr/bin/env node
/**
 * render-pdf-raster.mjs — 双语对照 PDF 的位图版 (遗留备用)
 *
 * 原理: 本地 http 服务托管打印页 (pdf.js 把原页面渲染为 canvas 位图),
 * Chrome/Edge 无头打印为 PDF。放大后位图会失真 —— 需要缩放不失真请用
 * render-pdf.mjs (矢量版, 直接嵌入原 PDF 页面)。本文件保留作对照/兜底
 * (pdf-lib 解析失败的 PDF 可回退此方案)。
 *
 * 用法:
 *   node scripts/render-pdf-raster.mjs parse.json translations.json [input.pdf]
 *        [-o outdir] [--name 文档名] [--browser chrome路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { buildTexts, resolvePdfPath } from '../lib/bilingual-texts.mjs';

export { buildTexts, resolvePdfPath };

const TARGET_COL_W = 560; // 插件分享页单页宽上限 (buildShareHtml 同款)
const PAD = 28;           // 纸边留白
const PAD_B = 20;
const GAP = 24;           // 原文/译文列间距
const HEAD_H = 34;        // 页眉行高
const RES = 2;            // 位图分辨率倍率 (插件 DPR 上限 2 同款)

/**
 * 生成自包含打印页面 HTML (http 源下加载, pdf.js / 原文 PDF 经相对路径请求)。
 * 返回 { html, pageW, pageH } (打印页尺寸, CSS px)。
 */
export function buildPdfHtml(parseDoc, texts, docTitle) {
  const pages = [];
  let colWMax = 0, colHMax = 0;
  for (const pg of parseDoc.pages || []) {
    const colW = Math.min(TARGET_COL_W, Math.round(pg.width || TARGET_COL_W));
    const scale = colW / (pg.width || colW);
    const colH = Math.round((pg.height || colW * 1.414) * scale);
    colWMax = Math.max(colWMax, colW);
    colHMax = Math.max(colHMax, colH);
    pages.push({
      pageNumber: pg.pageNumber,
      colW, colH, scale,
      paragraphs: (pg.paragraphs || [])
        .filter(p => p.box && texts[p.id])
        .map(p => ({ id: p.id, box: p.box, fontSize: p.fontSize, centered: !!p.centered }))
    });
  }
  const pageW = PAD * 2 + colWMax * 2 + GAP;
  const pageH = HEAD_H + colHMax + PAD + PAD_B;
  const total = pages.length;

  const jsonTag = obj => JSON.stringify(obj).replace(/<\/script/gi, '<\\/script');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${docTitle} · 双语对照</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: system-ui, "Microsoft YaHei", "PingFang SC", sans-serif;
         color: #111827; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @page { size: ${pageW}px ${pageH}px; margin: 0; }
  .page { width: ${pageW}px; min-height: ${pageH}px; padding: ${PAD}px ${PAD}px ${PAD_B}px;
          page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .phead { font-size: 13px; color: #6b7280; font-weight: 600; margin: 0 0 10px; height: 24px; }
  .pair { display: flex; gap: ${GAP}px; align-items: flex-start; }
  .col { position: relative; background: #fff; box-shadow: 0 0 0 1px #e5e7eb; flex: none; }
  canvas { display: block; }
  .tpara { position: absolute; color: #181818; word-break: break-word;
           text-align: justify; line-height: 1.25; }
  .err { color: #e11d48; font-style: italic; }
</style>
</head>
<body>
<div id="pages"></div>
<img src="/hold" alt="" style="position:absolute;width:0;height:0">
<script type="application/json" id="doc">${jsonTag({ title: docTitle, total, pages })}</script>
<script type="application/json" id="texts">${jsonTag(texts)}</script>
<script type="module">
const DOC = JSON.parse(document.getElementById('doc').textContent);
const TEXTS = JSON.parse(document.getElementById('texts').textContent);
const RES = ${RES};
const mount = document.getElementById('pages');

function fail(msg) {
  const d = document.createElement('pre');
  d.className = 'err';
  d.textContent = '渲染失败: ' + msg;
  mount.appendChild(d);
}

// 渲染完成 (或出错) 后放行 /hold, 让 load 事件触发 → Chrome 才开始打印
const release = () => fetch('/release').catch(() => {});

try {
  const pdfjs = await import('/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const buf = await (await fetch('/paper.pdf')).arrayBuffer();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf), cMapUrl: '/cmaps/', cMapPacked: true, standardFontDataUrl: '/standard_fonts/'
  }).promise;

  for (const pg of DOC.pages) {
    const sec = document.createElement('section');
    sec.className = 'page';
    const head = document.createElement('h2');
    head.className = 'phead';
    head.textContent = DOC.title + ' · 双语对照 · 第 ' + pg.pageNumber + ' 页 / ' + DOC.total;
    sec.appendChild(head);
    const pair = document.createElement('div');
    pair.className = 'pair';
    sec.appendChild(pair);
    mount.appendChild(sec);

    const page = await doc.getPage(pg.pageNumber);
    const vp = page.getViewport({ scale: pg.scale * RES });
    const mkCol = () => {
      const col = document.createElement('div');
      col.className = 'col';
      col.style.width = pg.colW + 'px';
      col.style.height = pg.colH + 'px';
      const canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      canvas.style.width = pg.colW + 'px'; canvas.style.height = pg.colH + 'px';
      col.appendChild(canvas);
      pair.appendChild(col);
      return canvas;
    };
    const left = mkCol();
    await page.render({ canvasContext: left.getContext('2d'), viewport: vp }).promise;

    // 右列: 位图拷贝 + 已译段落盖白 (露出公式/图表/图内文字), pad 1.5 与扩展 paintTranslatedCoverRects 一致
    const right = mkCol();
    const rctx = right.getContext('2d');
    rctx.fillStyle = '#fff';
    rctx.drawImage(left, 0, 0);
    const padC = 1.5 * pg.scale * RES;
    const translated = [];
    for (const p of pg.paragraphs) {
      const b = p.box;
      translated.push(p);
      rctx.fillRect(b.left * pg.scale * RES - padC, b.top * pg.scale * RES - padC,
        (b.right - b.left) * pg.scale * RES + padC * 2, b.height * pg.scale * RES + padC * 2);
    }

    // 译文覆盖层: 绝对定位 + 字号自适应 (与扩展 renderTranslatedTextLayer 同款收缩循环)
    const overlay = document.createElement('div');
    overlay.style.position = 'absolute';
    overlay.style.left = '0'; overlay.style.top = '0';
    overlay.style.width = pg.colW + 'px'; overlay.style.height = pg.colH + 'px';
    right.parentNode.appendChild(overlay);
    for (const p of translated) {
      const b = p.box;
      const fs0 = p.fontSize * pg.scale;
      const div = document.createElement('div');
      div.className = 'tpara';
      div.textContent = TEXTS[p.id];
      div.style.left = b.left * pg.scale + 'px';
      div.style.top = b.top * pg.scale + 'px';
      div.style.width = Math.max(40, Math.min((b.right - b.left) * pg.scale, pg.colW - b.left * pg.scale - 8)) + 'px';
      div.style.fontSize = fs0 + 'px';
      if (p.centered) div.style.textAlign = 'center';
      overlay.appendChild(div);
      const maxH = Math.max(b.height * pg.scale, fs0 * 1.4);
      let fs = fs0;
      for (let k = 0; k < 12 && fs > 7; k++) {
        const h = div.offsetHeight;
        if (h <= maxH) break;
        fs = Math.max(7, fs * Math.max(0.8, maxH / h));
        div.style.fontSize = fs.toFixed(2) + 'px';
      }
    }
    page.cleanup();
  }
  document.title = 'done';
} catch (e) {
  fail(e && e.message ? e.message : String(e));
  document.title = 'error';
} finally {
  await release();
}
</script>
</body>
</html>`;

  return { html, pageW, pageH };
}

/** 定位本机 Chrome/Edge (Chromium 内核均可)。 */
export function findBrowser(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const candidates = [
    process.env.CHROME_BIN,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

/** pdfjs-dist 资源目录。 */
function pdfjsRoot() {
  const require = createRequire(import.meta.url);
  return path.dirname(require.resolve('pdfjs-dist/package.json'));
}

const MIME = {
  '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.css': 'text/css', '.html': 'text/html', '.json': 'application/json',
  '.pdf': 'application/pdf', '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.otf': 'font/otf'
};

/**
 * 起临时 http 服务托管: 打印页 / pdf.js / worker / cmaps / standard_fonts / 原文 PDF。
 * /hold: 挂住响应 (页面 <img src="/hold"> 因此不完成 → load 事件不触发 → Chrome 不打印);
 * /release: 页面渲染完成后调用, 放行 /hold → load 触发 → 打印含完整渲染结果的页面。
 * 返回 { server, port, close() }。
 */
export function startServer({ html, pdfBytes, holdTimeoutMs }) {
  const root = pdfjsRoot();
  const dbg = !!process.env.RENDER_PDF_DEBUG;
  const GIF_1PX = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const held = [];
  const releaseAll = () => {
    while (held.length > 0) {
      const res = held.pop();
      try {
        res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
        res.end(GIF_1PX);
      } catch (e) {}
    }
  };
  const holdTimer = setTimeout(releaseAll, holdTimeoutMs || 150000); // 兜底: 渲染卡死也放行 (打印错误页)
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (dbg) console.error('[srv]', req.method, url);
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    try {
      if (url === '/' || url === '/index.html') return send(200, 'text/html; charset=utf-8', html);
      if (url === '/hold') { held.push(res); return; }
      if (url === '/release') { releaseAll(); return send(200, 'text/plain', 'ok'); }
      if (url === '/pdf.mjs') return send(200, MIME['.mjs'], fs.readFileSync(path.join(root, 'build', 'pdf.min.mjs')));
      if (url === '/pdf.worker.mjs') return send(200, MIME['.mjs'], fs.readFileSync(path.join(root, 'build', 'pdf.worker.min.mjs')));
      if (url === '/paper.pdf') return send(200, MIME['.pdf'], pdfBytes);
      if (url.startsWith('/cmaps/') || url.startsWith('/standard_fonts/')) {
        const sub = url.startsWith('/cmaps/') ? ['cmaps', url.slice(7)] : ['standard_fonts', url.slice(15)];
        const file = path.join(root, sub[0], path.normalize(sub[1]));
        if (!file.startsWith(path.join(root, sub[0])) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          return send(404, 'text/plain', 'not found');
        }
        return send(200, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', fs.readFileSync(file));
      }
      return send(404, 'text/plain', 'not found');
    } catch (e) {
      return send(500, 'text/plain', String(e && e.message ? e.message : e));
    }
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server, port,
        close: () => new Promise(r => {
          clearTimeout(holdTimer);
          releaseAll();
          server.close(() => r());
        })
      });
    });
  });
}

/**
 * 生成双语对照 PDF (位图版)。返回输出文件路径。
 * @param {object} opts { outDir, name, browser, waitMs }
 */
export async function renderBilingualPdf(parseDoc, translations, pdfPath, opts = {}) {
  const browser = findBrowser(opts.browser);
  if (!browser) throw new Error('未找到 Chrome/Edge, 请用 --browser 指定浏览器路径');

  const outDir = path.resolve(opts.outDir || '.');
  const name = (opts.name || (translations && translations.docName) || parseDoc.file || 'document').replace(/\.pdf$/i, '');
  const texts = buildTexts(parseDoc, translations);
  const pdfBytes = fs.readFileSync(pdfPath);
  const { html } = buildPdfHtml(parseDoc, texts, name);

  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, name + '-双语对照.pdf');
  try { fs.unlinkSync(outPath); } catch (e) {}

  const served = await startServer({ html, pdfBytes });
  // 注意: Windows chrome.exe 启动器立即退出, 浏览器子进程以不同 CWD 异步执行,
  // --user-data-dir / --print-to-pdf 相对路径会解析到别处 → 必须绝对路径
  const profileDir = path.join(outDir, '.' + name + '.render-pdf.tmp-profile');
  const args = [
    '--headless', '--disable-gpu', '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--user-data-dir=' + profileDir,
    '--no-pdf-header-footer',
    '--print-to-pdf=' + outPath,
    'http://127.0.0.1:' + served.port + '/'
  ];
  try {
    // Windows chrome.exe 启动器立即退出 (exit 0), 浏览器子进程异步打印 → 轮询等待产物落盘
    await new Promise((resolve, reject) => {
      const proc = spawn(browser, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      proc.stderr.on('data', d => { err += d; });
      proc.on('error', reject);
      proc.on('close', () => {
        const started = Date.now();
        let lastSize = -1, stable = 0;
        const timer = setInterval(() => {
          let ok = false;
          try { ok = fs.existsSync(outPath); } catch (e) {}
          if (ok) {
            const size = fs.statSync(outPath).size;
            if (size > 0 && size === lastSize) stable++; else stable = 0;
            lastSize = size;
            if (stable >= 2) { clearInterval(timer); resolve(); return; }
          }
          if (Date.now() - started > (opts.waitMs || 120000)) {
            clearInterval(timer);
            reject(new Error('浏览器打印超时未产出 PDF' + (err ? ' (stderr: ' + err.slice(-500) + ')' : '')));
          }
        }, 400);
      });
    });
  } finally {
    await served.close();
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) {}
  }

  const head = fs.readFileSync(outPath).slice(0, 5).toString();
  if (head !== '%PDF-') throw new Error('输出不是有效 PDF');
  return outPath;
}

// ===== CLI =====
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const valued = new Set(['-o', '--name', '--browser']);
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (valued.has(args[i])) { i++; continue; }
    if (args[i].startsWith('-')) continue;
    positional.push(args[i]);
  }
  const optVal = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  if (positional.length < 2) {
    console.log('用法: node scripts/render-pdf-raster.mjs parse.json translations.json [input.pdf] [-o outdir] [--name 文档名] [--browser 浏览器路径]');
    process.exit(1);
  }
  const parseDoc = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
  const translations = JSON.parse(fs.readFileSync(positional[1], 'utf8'));
  const pdfPath = resolvePdfPath(parseDoc, positional[0], positional[2]);
  if (!pdfPath) {
    console.error('未找到原文 PDF, 请显式传入 input.pdf 路径');
    process.exit(1);
  }
  renderBilingualPdf(parseDoc, translations, pdfPath, {
    outDir: optVal('-o') || '.',
    name: optVal('--name'),
    browser: optVal('--browser')
  })
    .then(out => console.log('已输出: ' + out))
    .catch(err => {
      console.error(String(err && err.message ? err.message : err));
      process.exit(1);
    });
}
