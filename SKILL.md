---
name: xiaot-academic-pdf-translate
display_name: 免费学术PDF论文翻译
display_name_en: Xiaot Academic PDF Structured Translator
description: "把英文学术 PDF 解析为保留公式、表格与图内文字的结构化底稿，并生成中文译文与双语对照 HTML/Markdown/PDF。当用户要求翻译论文 PDF、生成双语对照、提取 PDF 可译段落时触发。"
description_zh: "面向学术论文的结构保持型 PDF 翻译技能：自动聚合段落、保护公式与表格、生成译文 Markdown、逐段双语对照 HTML 和矢量双语对照 PDF。"
description_en: "Structure-preserving academic PDF translation: parse paragraphs, protect formulas and tables, and produce Markdown translation, side-by-side bilingual HTML, and vector bilingual PDF."
examples_zh:
- "把这篇英文论文 PDF 翻译成中文，保留公式和表格"
- "为这份 PDF 生成逐段双语对照 PDF"
- "先解析这篇论文，列出哪些段落需要翻译"
examples_en:
- "Translate this academic PDF into Chinese while keeping formulas and tables"
- "Generate a side-by-side bilingual PDF for this paper"
- "Parse this paper first and list the paragraphs that need translation"
version: 1.1.2
author: xiaot
---

# 免费学术PDF论文翻译

## 用途

将英文学术 PDF 转换为可交付的中文译文与双语对照页面。核心特点是在解析阶段识别公式、表格、图内文字和参考文献条目，避免把不应翻译的内容送进翻译环节，并在渲染阶段自动还原行内公式占位符。

## 何时使用

当用户提出以下需求时使用本技能：

- 翻译英文论文、技术报告或学术 PDF，并要求保留公式、表格结构。
- 生成 PDF 的逐段双语对照 PDF、逐段双语对照 HTML 或译文 Markdown。
- 先解析 PDF 段落结构，再列出需要翻译的段落。
- 用户没有指定输出格式时，默认交付全部三种格式：Markdown 译文、双语对照 HTML 和矢量双语对照 PDF（第 4 步两条渲染命令都执行）；用户明确指定某一种格式时，只生成该格式。

## 环境要求

- Node.js 20 或更高版本。
- 技能包已内置解析与 PDF 渲染所需的 pdf.js、pdf-lib、fontkit 运行文件，不需要联网安装 npm 依赖。
- 矢量对照 PDF 使用中文字体 `C:\Windows\Fonts\simhei.ttf`、西文字体 `arial.ttf`、符号字体 `seguisym.ttf`；非 Windows 环境可用 `--cjk-font` 指定字体。
- 命令中的 `<技能目录>` 指本 `SKILL.md` 所在目录。若工作目录不在技能目录内，使用绝对路径调用脚本。

## 标准工作流

### 第 1 步：解析 PDF

```bash
node <技能目录>/scripts/parse.js "<输入PDF>" -o "<工作目录>/<文档名>.parse.json"
```

可选参数：

- `--no-graphics`：关闭图形区域检测，让图内文字也按正文翻译。仅当用户明确希望翻译图中文字时使用。

解析完成后，向用户报告 `stats`：页数、段落数、需翻译段数、公式数、表格数、图内文字数。

### 第 2 步：生成翻译底稿（推荐）

```bash
node <技能目录>/scripts/dump-for-translate.mjs "<工作目录>/<文档名>.parse.json" -o "<工作目录>/<文档名>-底稿.txt" -w 110
```

也可以直接读取 `parse.json`。详细的段落分类、字段含义和翻译规则见 `@references/workflow.md`。

### 第 3 步：生成译文 JSON

创建 `<工作目录>/<文档名>.translations.json`：

```json
{
  "targetLang": "中文",
  "docName": "<文档名>",
  "paragraphs": {
    "p1-0": "段落译文",
    "p1-3": "| 模型 | 准确率 | 参数量 |\n|---|---|---|\n| BERT | 0.94 | 110M |"
  }
}
```

翻译规则：

1. 只翻译 `translate: true` 的段落；`kind` 为 `formula` 或 `graphic` 的段落不要写入 `paragraphs`，渲染时会原样保留。
2. `kind: table` 的段落必须译为 Markdown 表格，列数与原 `table.rows` 一致。
3. 正文段落若含 `masked` 与 `maskItems`，翻译 `masked` 文本并原样保留 `[[0]]`、`[[1]]` 等占位符；渲染脚本会自动还原公式。
4. 保留 `[1]`、`[2]` 等参考文献编号，不要把编号译成文字。
5. 目标语言默认中文；用户另有要求时按用户要求填写 `targetLang`。
6. 未翻译或翻译失败的段落不要写入 JSON，渲染时会回退为原文并标记为 fallback。

### 第 4 步：渲染交付物

用户未指定输出格式时，默认生成全部三种交付物（Markdown 译文、双语对照 HTML、矢量对照 PDF）；用户明确指定某一种格式时，只运行对应命令。

先运行（产出 Markdown 与 HTML）：

```bash
node <技能目录>/scripts/render.js "<工作目录>/<文档名>.parse.json" "<工作目录>/<文档名>.translations.json" -o "<输出目录>" --name "<文档名>"
```

输出：

- `<文档名>-译文.md`：连续译文流，公式段以代码块保留。
- `<文档名>-双语对照.html`：自包含 HTML，原文与译文逐段左右分栏，表格渲染为 HTML 表格。

再运行（产出矢量对照 PDF，必须显式传入原文 PDF 路径）：

```bash
node <技能目录>/scripts/render-pdf.mjs "<工作目录>/<文档名>.parse.json" "<工作目录>/<文档名>.translations.json" "<输入PDF>" -o "<输出目录>" --name "<文档名>"
```

输出 `<文档名>-双语对照.pdf`：左右两栏嵌入原文矢量页面，右栏以白色矩形覆盖已译段落并绘制中文译文；公式、表格、图内文字和未翻译段不覆盖，直接透出原文矢量内容。原文页面存在旋转时该脚本会报错，需改用位图版 `render-pdf-raster.mjs`（本项目源码目录提供，发布包未内置）。

### 第 5 步：自检并交付

交付前逐项检查：

- HTML 中不应残留 `[[0]]`、`[[1]]` 等占位符。
- 公式段和图内文字段与原文一致。
- 表格译文列数与原表格一致。
- 每个 `translate: true` 的段落都有译文，或明确作为 fallback 保留原文。
- 默认生成 PDF 时，抽查页数与原文一致、右栏中文未被裁切、公式与表格仍可见。
- 将 Markdown、HTML 和 PDF 的完整路径作为最终产物交给用户；仅当用户明确指定格式时，按指定格式交付。

## 常见问题

- **解析报缺少模块**：确认使用 Node.js 20+，且没有移动或删除技能包内的 `vendor/`、`fonts/`、`cmaps/` 目录。
- **PDF 是扫描件**：本技能依赖 PDF 文本层；无文本层的扫描件需要先做 OCR，当前技能不处理 OCR。
- **矢量 PDF 生成报字体错误**：确认 `C:\Windows\Fonts\simhei.ttf` 存在；非 Windows 环境用 `--cjk-font` 指定中文字体路径。
- **矢量 PDF 报页面旋转**：原文页有 Rotation≠0 时矢量版不支持，改用位图版脚本或提示用户。
- **中文显示异常**：双语对照 HTML 使用系统字体；极端环境下可建议用户用浏览器打开并确保系统中文字体可用。

## 资源

- `@references/workflow.md`：段落字段说明、翻译质量规则、JSON 示例与故障排查。
