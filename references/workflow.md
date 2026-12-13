# 学术 PDF 结构化翻译工作流参考

本文档补充 `SKILL.md` 的段落字段、翻译判定规则、JSON 契约和故障排查方法。

## 1. `parse.json` 结构

```json
{
  "file": "paper.pdf",
  "generatedAt": "2026-01-01T00:00:00.000Z",
  "stats": {
    "pages": 1,
    "paragraphs": 8,
    "toTranslate": 5,
    "formula": 1,
    "table": 1,
    "graphic": 1,
    "refEntries": 2,
    "charsToTranslate": 1234
  },
  "pages": [
    {
      "pageNumber": 1,
      "width": 612,
      "height": 792,
      "paragraphs": [
        {
          "id": "p1-0",
          "kind": "text",
          "original": "Deep Learning for Natural Language Processing",
          "translate": true,
          "centered": true,
          "refEntry": false,
          "box": { "left": 72, "top": 40, "right": 500, "height": 20 },
          "fontSize": 20
        }
      ]
    }
  ]
}
```

### 段落字段

| 字段 | 含义 |
|---|---|
| `id` | 段落唯一标识，格式为 `p<页码>-<序号>`，必须原样用作译文 JSON 的键 |
| `kind` | `text` 正文、`formula` 公式、`table` 表格、`graphic` 图内文字 |
| `original` | 从 PDF 提取的原文 |
| `translate` | 是否需要翻译；`false` 时不要写入译文 JSON |
| `centered` | 是否居中段落，渲染时保留居中样式 |
| `refEntry` | 是否为参考文献条目，渲染时使用紧凑样式 |
| `box` / `fontSize` | 段落几何信息，供页面级 PDF 输出使用；Markdown/HTML 工作流无需处理 |
| `masked` / `maskItems` | 行内公式保护结果；翻译时使用 `masked`，保留 `[[n]]` 占位符 |
| `table.rows` | 表格单元格结构；`kind: table` 时存在 |

### `stats` 字段

| 字段 | 含义 |
|---|---|
| `pages` | PDF 页数 |
| `paragraphs` | 段落总数 |
| `toTranslate` | 需要翻译的段落数 |
| `formula` | 公式段数量，原样保留 |
| `table` | 表格段数量，需译为 Markdown 表格 |
| `graphic` | 图内文字段数量，默认原样保留 |
| `refEntries` | 参考文献条目数量 |
| `charsToTranslate` | 待翻译内容的 UTF-8 字节数 |

## 2. 段落分类判定顺序

解析器按以下顺序判定每段，先命中先分类：

1. **公式**：`looksLikeFormula` 或带编号且居中的主公式 → `formula`，`translate: false`。
2. **表格**：几何行列检测命中 → `table`，`translate: true`，附 `table.rows`。
3. **图内文字**：段落包围盒被图形区域覆盖超过 60% → `graphic`，`translate: false`。
4. **纯数字**：页码、坐标轴刻度等 → `text`，`translate: false`，`numeric: true`。
5. **公式散件**：数学字形或超短标识 → `text`，`translate: false`，`scrap: true`。
6. **正文**：行内公式先做占位保护 → `text`，`translate: true`，可能带 `masked` / `maskItems`。

相邻公式散件会在段落聚合后合并，避免把一条完整公式拆成多个碎片。

## 3. 翻译规则

### 3.1 正文段落

- 以 `masked`（若存在）而非 `original` 作为翻译输入。
- 保留 `[[0]]`、`[[1]]` 等占位符，不要翻译、删除或改写它们。
- 保留原文中的数学符号、变量名和函数名，例如 `x^2`、`F(x)`、注意力机制名称等。
- 参考文献条目保留 `[1]`、`[2]` 编号，编号后内容可以翻译。
- 不要为了译文通顺而合并或拆分段落；`id` 与段落一一对应。

错误示例：

```json
{ "p1-2": "We find that the term dominates the quadratic loss." }
```

问题：丢失了 `x^2` 占位符，公式内容会丢失。

正确示例：

```json
{ "p1-2": "我们发现 [[0]] 项主导了二次损失。" }
```

### 3.2 表格段落

- 输出必须是 Markdown 表格。
- 列数必须与 `table.rows[0]` 一致，分隔符行使用 `---`。
- 表头和单元格内容翻译，但模型名、指标缩写、数值通常保留原文。
- 不要用代码块包裹 Markdown 表格。

示例：

```json
{
  "p1-3": "| 模型 | 准确率 | 参数量 |\n|---|---|---|\n| BERT | 0.94 | 110M |\n| GPT-2 | 0.89 | 117M |"
}
```

### 3.3 不翻译的段落

以下段落不要写入 `translations.json`；渲染时会原样保留：

- `kind: formula`
- `kind: graphic`
- `translate: false` 的 `text` 段落（纯数字、公式散件）

如果用户明确要求翻译图内文字，可在解析时使用 `--no-graphics`，此时图内文字会转为 `text` 并进入翻译队列。

## 4. `translations.json` 契约

```json
{
  "targetLang": "中文",
  "docName": "attention-is-all-you-need",
  "paragraphs": {
    "p1-0": "用于自然语言处理深度学习",
    "p1-1": "神经网络已经改变了机器学习领域。",
    "p1-3": "| 模型 | 准确率 | 参数量 |\n|---|---|---|\n| BERT | 0.94 | 110M |"
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `targetLang` | 否 | 目标语言名称，默认 `译文`；建议填写 `中文` |
| `docName` | 否 | 输出文件基础名；未填时使用 `parse.json.file` 去掉扩展名 |
| `paragraphs` | 是 | 以段落 `id` 为键、译文字符串为值的对象 |

## 5. 自检清单

在交付前执行：

1. `translations.json` 是合法 JSON，且键都存在于 `parse.json`。
2. 所有 `translate: true` 且应该翻译的段落都有译文；缺漏会回退为原文并标记 fallback。
3. HTML 中搜索 `[[`，不应有残留占位符。
4. 公式段在图文中与原文一致。
5. 表格 Markdown 的列数与原表格一致。
6. 译文 Markdown 与双语 HTML 都以 UTF-8 保存。

## 6. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 解析失败，提示找不到 `pdfjs-dist` | 移动或删除了技能包内的 `vendor/`、`fonts/`、`cmaps/` | 恢复这些目录，或重新从发布包解压 |
| 段落数为 0 | PDF 没有文本层，是扫描件 | 告知用户先做 OCR；本技能不内置 OCR |
| 图内文字被当成正文翻译 | 解析器未检测到图形区域 | 用户希望翻译图内文字时这正是预期；否则去掉 `--no-graphics` 重跑 |
| 表格译文渲染异常 | Markdown 表格列数不一致或缺少分隔行 | 按 `table.rows` 重建同列数 Markdown 表格 |
| HTML 中出现 `[[0]]` | 翻译时删除了占位符 | 回到 `masked` 文本，把占位符放回对应位置后重新渲染 |
| 中文乱码 | 浏览器或系统缺少中文字体 | 建议用主流浏览器打开，或安装中文字体 |

## 7. 命令速查

```bash
# 解析
node scripts/parse.js input.pdf -o work/paper.parse.json

# 生成底稿
node scripts/dump-for-translate.mjs work/paper.parse.json -o work/paper-底稿.txt -w 110

# 渲染
node scripts/render.js work/paper.parse.json work/paper.translations.json -o out --name paper
```
