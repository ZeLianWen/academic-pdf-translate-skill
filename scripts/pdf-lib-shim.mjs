// 发布包精简依赖桥接：直接使用内置 pdf-lib ESM 与 fontkit UMD 构建，
// 避免依赖 npm 安装与包内目录解析。
export * from '../node_modules/pdf-lib/dist/pdf-lib.esm.min.js';

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mod = require('../node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js');
const fontkit = mod && (mod.create ? mod : mod.default);
export default fontkit;
