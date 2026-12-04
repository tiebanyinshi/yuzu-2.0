# 来源

- 仓库：https://github.com/nutlope/hallmark
- 提交：04977e15f3dfd6ee4b74c887dac3eb52665d6c92（2026-12-04 浅克隆时的 HEAD）
- 许可：MIT（`LICENSE`，Copyright (c) 2026 Hallmark contributors；与仓库根目录的 LICENSE 逐字相同）
- 照片库 `scripts/photos.json` 只是 Wikimedia Commons 上 755 张照片的元数据（地址、作者、许可），本身不含图片；每张照片各有许可（CC BY-SA 4.0 405 张、CC BY-SA 3.0 106、CC0 73、CC BY 2.0 52、CC BY 4.0 49 等），用到哪张要在页面上署名。

## 收了什么（相对路径与上游一致，内容逐字未改）

- `SKILL.md`
- `references/` 下全部 `.md`（27 份）、`references/genres/`（4 份）、`references/macrostructures/`（21 份）、`references/themes/*.md`（50 个主题 + README）与 `references/themes/index.json`
- `scripts/sloplint.mjs`（静态检查，零依赖）、`scripts/theme.mjs`（发主题、出骨架、记日志、找照片）、`scripts/photos.json`（theme.mjs photos 与 sloplint 76 号检查读它）

## 没收什么、为什么

| 上游文件 | 不收的理由 |
| --- | --- |
| `scripts/install.mjs` | 把技能复制进 `~/.claude/skills`、`~/.codex`、`~/.cursor` 等用户目录，并调用子进程 |
| `scripts/install-hook.mjs`、`scripts/lint-hook.mjs` | 改 `.claude/settings.json`（项目或 `~/.claude`）挂 PostToolUse 钩子，每次写文件都跑 sloplint |
| `scripts/imagegen.mjs` | 用 `TOGETHER_API_KEY` 调 api.together.xyz 生成图片（联网、外部付费服务） |
| `scripts/sloplint-render.mjs`、`scripts/capture.mjs`、`scripts/picture.mjs` | 渲染层：执行 `npm root -g` 找全局 puppeteer、启动 Chrome、写截图；picture.mjs 还会改主题文件并子进程跑 theme.mjs index |
| `scripts/refcheck.mjs`、`*.test.mjs`、`scripts/fixtures/` | 维护者自测用，技能运行用不到 |
| `references/themes/*.jpg`（50 张，约 5.2 MB） | 体积大；是用照片库里的 CC BY-SA 等照片做的页面截图，放进公开仓库有署名与相同方式共享的许可负担 |
| `agents/openai.yaml` | Codex 专用 |

缺了上面这些，技能照样能跑：sloplint 不加 `--render` 只跑静态层（加了会打印「render tier not run」）；看不到主题配图时按 `index.json` 与主题 md 挑；`comp.md`、`imagery.md` § 4、`flow.md`「Edit-time linting」里提到的脚本会找不到，按「没有该工具」处理。

## 放进 yuzu 之前要改的（未改，供决定）

- `SKILL.md` 的 description 是「用户要求构建或设计新东西时使用」，会在柚子的日常页面开发里被自动触发，接着要求发主题、在 CSS 第一行写印章、建 `.hallmark/`、开子代理做「新上下文评审」——与 `docs/DESIGN.md` 的设计语言和「开发侧不另开子代理自审」（AGENTS.md，店主 2026-12-03）冲突。建议在 frontmatter 加 `disable-model-invocation: true`，只在明确点名时用。
- 运行时会在项目里写：`.hallmark/log.json`、`.hallmark/salt`、`.hallmark/preflight.json`、`.hallmark/before.json`（`--before`）、`tokens.css` / `base.css`（scaffold）；`theme.mjs index` 会改写技能目录里的 `references/themes/index.json`；`theme.mjs photos --save` 从 upload.wikimedia.org 下载图片，不带 `--save` 时输出的 `<img>` 直接外链 Wikimedia。
