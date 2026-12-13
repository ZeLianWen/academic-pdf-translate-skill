#!/usr/bin/env node
/**
 * screenshot.mjs — 双语对照打印页面的 PNG 截图 (视觉校验用)
 *
 * 与 render-pdf-raster.mjs 共用页面构建与服务, 把无头打印换成整页 --screenshot,
 * 便于人工/多模态校验双语对照版式。(矢量版 render-pdf.mjs 输出的 PDF 截图
 * 需 PDF 阅读器, 不走本工具。)
 *
 * 用法:
 *   node scripts/screenshot.mjs parse.json translations.json out.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildTexts, resolvePdfPath } from '../lib/bilingual-texts.mjs';
import { buildPdfHtml, startServer, findBrowser } from './render-pdf-raster.mjs';

const [parsePath, trPath, outPng] = process.argv.slice(2);
if (!parsePath || !trPath || !outPng) {
  console.log('用法: node scripts/screenshot.mjs parse.json translations.json out.png');
  process.exit(1);
}
const browser = findBrowser(null);
if (!browser) {
  console.error('未找到 Chrome/Edge');
  process.exit(1);
}
const parseDoc = JSON.parse(fs.readFileSync(parsePath, 'utf8'));
const translations = JSON.parse(fs.readFileSync(trPath, 'utf8'));
const pdfPath = resolvePdfPath(parseDoc, parsePath, null);
if (!pdfPath) {
  console.error('未找到原文 PDF');
  process.exit(1);
}
const texts = buildTexts(parseDoc, translations);
const { html, pageW, pageH } = buildPdfHtml(parseDoc, texts, path.basename(parsePath, '.parse.json'));
const nPages = (parseDoc.pages || []).length;

const served = await startServer({ html, pdfBytes: fs.readFileSync(pdfPath) });
const outAbs = path.resolve(outPng);
try { fs.unlinkSync(outAbs); } catch (e) {}
const profile = path.join(path.dirname(outAbs), '.screenshot.tmp-profile');
const args = ['--headless', '--disable-gpu', '--hide-scrollbars',
  '--no-first-run', '--user-data-dir=' + profile,
  `--window-size=${pageW},${pageH * nPages}`,
  '--screenshot=' + outAbs,
  'http://127.0.0.1:' + served.port + '/'];
console.log(`页面: ${nPages} 页, 窗口 ${pageW}x${pageH * nPages}`);
const proc = spawn(browser, args, { stdio: 'ignore' });
proc.on('error', err => { console.error(String(err)); process.exit(1); });
proc.on('close', () => {
  const started = Date.now();
  let lastSize = -1, stable = 0;
  const timer = setInterval(() => {
    let ok = false;
    try { ok = fs.existsSync(outAbs); } catch (e) {}
    if (ok) {
      const size = fs.statSync(outAbs).size;
      if (size > 0 && size === lastSize) stable++; else stable = 0;
      lastSize = size;
      if (stable >= 2) {
        clearInterval(timer);
        console.log('已输出: ' + outAbs + ' (' + fs.statSync(outAbs).size + ' bytes)');
        served.close().then(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} process.exit(0); });
        return;
      }
    }
    if (Date.now() - started > 120000) {
      clearInterval(timer);
      console.error('截图超时');
      served.close().then(() => process.exit(1));
    }
  }, 400);
});
