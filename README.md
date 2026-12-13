# 免费学术 PDF 论文翻译 Agent Skill / Academic PDF Translator

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

> 中文 | [English](#english)

结构保持的英文学术 PDF 翻译技能：自动解析段落、保护公式与表格、识别图内文字，产出**中文译文 Markdown**、**逐段双语对照 HTML** 和**矢量双语对照 PDF**。

*A structure-preserving academic PDF translation skill: parses paragraphs, protects formulas and tables, detects text inside figures, and produces a **Chinese Markdown translation**, a **paragraph-by-paragraph bilingual HTML**, and a **vector bilingual PDF**.*

## SkillHub 地址

- 技能主页：<https://skillhub.cn/skills/user_6985246d/8ed24b370bb042fb>
- 一键安装：`skillhub install @user_6985246d/8ed24b370bb042fb --dir <你的 skills 目录>`

> SkillHub page: <https://skillhub.cn/skills/user_6985246d/8ed24b370bb042fb> · Install: `skillhub install @user_6985246d/8ed24b370bb042fb --dir <your skills dir>`

## 特性

- **段落聚合**：基于 pdf.js 文本层重建段落，避免把跨行文本拆成碎片。
- **公式保护**：识别行内/独立公式并替换为占位符，翻译阶段只处理自然语言，渲染时自动还原。
- **表格识别**：识别表格区域并要求译为 Markdown 表格，列数与原表一致。
- **图内文字与图形区域检测**：图片内的文字默认不参与翻译，可用 `--no-graphics` 关闭检测。
- **参考文献编号保留**：`[1]`、`[2]` 等编号原样保留，不被译成文字。
- **三种交付物**：连续译文 Markdown、自包含双语对照 HTML、左右分栏的矢量双语 PDF。
- **离线可用**：内置 pdf.js / pdf-lib / fontkit 运行文件，无需联网安装依赖。

## 环境要求

- Node.js 20 或更高版本。
- 矢量对照 PDF 默认使用 Windows 字体（`simhei.ttf` / `arial.ttf` / `seguisym.ttf`），非 Windows 环境可用 `--cjk-font` 指定中文字体。

## 快速开始

```bash
# 1. 解析 PDF
node scripts/parse.js "paper.pdf" -o out/paper.parse.json

# 2. 生成翻译底稿
node scripts/dump-for-translate.mjs out/paper.parse.json -o out/paper-底稿.txt -w 110

# 3. 按底稿写出 out/paper.translations.json

# 4. 渲染 Markdown 与双语 HTML
node scripts/render.js out/paper.parse.json out/paper.translations.json -o out --name paper

# 5. 渲染矢量双语对照 PDF
node scripts/render-pdf.mjs out/paper.parse.json out/paper.translations.json "paper.pdf" -o out --name paper
```

完整工作流、段落分类与翻译规则见 [`SKILL.md`](SKILL.md) 和 [`references/workflow.md`](references/workflow.md)。

## 目录结构

```
SKILL.md              # 技能定义与标准工作流
references/           # 段落分类与翻译规则文档
scripts/              # 解析、渲染、PDF 生成脚本
lib/                  # 文本启发式、表格检测等公共模块
test/                 # 单元测试与端到端测试
build-release.mjs     # 发布包构建脚本
check-release.mjs     # 发布包校验脚本
```

## 测试

```bash
npm install
npm test
```

## 许可证

本项目基于 [MIT License](LICENSE) 发布。

Copyright (c) 2026 ZeLianWen

使用、复制、修改、合并、发布、分发、再许可和/或销售本软件及文档，均须保留上述版权声明与许可声明（详见 `LICENSE`）。转载或二次分发时，请在显著位置注明来源：<https://github.com/ZeLianWen/academic-pdf-translate-skill>。

---

## English

A structure-preserving academic PDF translation Agent Skill. It parses English academic PDFs into structured blocks, keeps formulas and tables intact, and generates a Chinese Markdown translation, a side-by-side bilingual HTML, and a vector bilingual PDF.

Available on SkillHub: <https://skillhub.cn/skills/user_6985246d/8ed24b370bb042fb>

```bash
skillhub install @user_6985246d/8ed24b370bb042fb --dir <your skills dir>
```


### Features

- **Paragraph reconstruction**: rebuilds paragraphs from the pdf.js text layer instead of emitting line fragments.
- **Formula protection**: detects inline and display formulas, masks them as placeholders during translation, and restores them on render.
- **Table detection**: marks table regions and requires Markdown-table translations with the same column count.
- **Figure regions**: text inside figures is skipped by default; pass `--no-graphics` to translate it.
- **Reference indices preserved**: `[1]`, `[2]` and similar markers are kept as-is.
- **Three deliverables**: continuous-markdown translation, self-contained bilingual HTML, and a two-column vector bilingual PDF.
- **Offline-ready**: pdf.js, pdf-lib and fontkit runtime files are bundled — no network install required.

### Requirements

- Node.js 20 or later.
- The vector bilingual PDF uses Windows fonts by default (`simhei.ttf`, `arial.ttf`, `seguisym.ttf`). On other platforms pass `--cjk-font` to point at a CJK font.

### Quick start

```bash
# 1. Parse the PDF
node scripts/parse.js "paper.pdf" -o out/paper.parse.json

# 2. Dump the translation worksheet
node scripts/dump-for-translate.mjs out/paper.parse.json -o out/paper-worksheet.txt -w 110

# 3. Write out/paper.translations.json from the worksheet

# 4. Render Markdown and bilingual HTML
node scripts/render.js out/paper.parse.json out/paper.translations.json -o out --name paper

# 5. Render the vector bilingual PDF
node scripts/render-pdf.mjs out/paper.parse.json out/paper.translations.json "paper.pdf" -o out --name paper
```

See [`SKILL.md`](SKILL.md) and [`references/workflow.md`](references/workflow.md) for the full workflow, paragraph kinds and translation rules.

### Project layout

```
SKILL.md              # skill definition and standard workflow
references/           # paragraph classification and translation rules
scripts/              # parse / render / PDF generation scripts
lib/                  # text heuristics, table detection, shared modules
test/                 # unit and end-to-end tests
build-release.mjs     # release packaging script
check-release.mjs     # release verification script
```

### Testing

```bash
npm install
npm test
```

### License

Released under the [MIT License](LICENSE).

Copyright (c) 2026 ZeLianWen

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. When redistributing, please credit the original source: <https://github.com/ZeLianWen/academic-pdf-translate-skill>.
