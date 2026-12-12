# 来源：ui-ux-pro-max

- 仓库：https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
- 提交：`0cc7527f7ab6308c7049d548f4e12e4ab58c09bb`
- 原路径：`.claude/skills/ui-ux-pro-max/`
- 许可：MIT（`LICENSE`，Copyright (c) 2024 Next Level Builder）
- 取用日期：2026-12-04

## 收了什么（与上游逐字节相同，未改）

- `SKILL.md`（例外：本仓库在 frontmatter 后加了一段柚子注释，2026-12-12 又在 frontmatter 加了一行，见下「本仓库改过的」）、`references/quick-reference.md`、`references/pro-rules.md`
- `scripts/search.py`、`core.py`、`design_system.py`、`reasoning_contract.py`（只用 Python 标准库）
- `data/` 里 `core.py` 与 `design_system.py` 运行时读的 12 个 CSV，加 `data/stacks/react.csv`、`html-tailwind.csv`

## 没收什么、为什么

| 上游文件 | 理由 |
| --- | --- |
| `scripts/preview.py` | 只在 `--preview` 时导入；生成的 HTML 引 Google Fonts（打开时会联网取字体）。不收，`--preview` 会报 ImportError |
| `scripts/validate_data.py`、`scripts/tests/`（含 fixtures） | 维护者自检用，运行时不读 |
| `data/google-fonts.csv`（730 KB）、`google-font-licenses.json`、`phosphor-icons-upstream.json`、`catalog-summary.json`、`data-provenance.json` | 只有 `validate_data.py` 或 `--domain google-fonts` 用；柚子字体随应用打包、不走 Google Fonts。缺了时 `--domain google-fonts` 返回「File not found」，不影响别的检索 |
| `data/stacks/` 下另外 21 个技术栈 | 柚子是 React 19 + Tailwind 4；缺的栈 `--stack xxx` 返回「Stack file not found」 |

## 使用注意（放进仓库前建议在 SKILL.md 改或加一句）

下面的行号是上游原文件的；本仓库的 `SKILL.md` 多了柚子注释与一行 frontmatter，往后错几行，按内容找。

- SKILL.md 第 104–110 行（`--preview`）、第 174 行（`google-fonts` 域）、第 192 行（栈列表）指向没收的文件，可删掉或注明「本副本不含」。
- 第 90–131 行的 `--persist` 会在 `--output-dir`（默认当前目录）下建 `design-system/<项目>/MASTER.md`、`tokens.json`。柚子的设计规范以 `docs/DESIGN.md` 为准，建议注明「本仓库不用 `--persist` / `--tokens` 落盘」。
- 检索结果里的配色、字体、Google Fonts 链接、GSAP 片段是通用推荐，与柚子令牌、字体与「不引入动画库」冲突时以仓库文档为准（SKILL.md 第 65 行本身也这样要求）。

## 本仓库改过的

- 2026-12-04：`SKILL.md` frontmatter 后加一段柚子注释（没收的文件、只读检索、冲突以 `docs/UI_CRAFT.md` 为准）。
- 2026-12-12（skill 周检第一轮，`docs/SKILLS.md`）：frontmatter 加了 `disable-model-invocation: true`，不再自动触发，只在点名 `/ui-ux-pro-max` 或经 `yuzu-ui` 指过来时读；正文没动。来由：它的 description 比项目自己的 `yuzu-ui` 还宽，会抢先触发、带进与 `docs/UI_CRAFT.md`「不采纳」冲突的做法。
