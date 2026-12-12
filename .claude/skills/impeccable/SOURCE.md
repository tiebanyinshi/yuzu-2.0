# 来源：impeccable

- 仓库：https://github.com/pbakaus/impeccable
- 提交：`63469aab280ac4e0829ef97f85f7a224c85569ca`（skill 版本 4.13.1，引擎 0.1.35）
- 原路径：`.claude/skills/impeccable/`
- 许可：Apache-2.0（`LICENSE`）；第三方声明见 `NOTICE.md`（本副本没收 NOTICE 里提到的 ios.md / android.md、字体与浏览器扩展）
- 取用日期：2026-12-04

## 收了什么

- `reference/` 下 18 份，与上游逐字节相同：craft-floor、operate、audit、critique-rubric、polish、harden、layout、typeset、colorize、clarify、adapt、distill、quieter、animate、optimize、onboard、extract、shape。
- `SKILL.md`：**改过**（Apache-2.0 第 4(b) 条要求标明修改，文件开头的注释已写明）。上游原文见本次审读的副本；改动是：
  - 上游第 15 行去掉 `impeccable shot` 命令；删掉第 17–19、23 行（Setup 第 1 步运行 `scripts/impeccable context` 与「launcher unavailable」）；第 21 行（改前读 craft-floor）保留——启动器会从 GitHub Releases 下载并执行闭源二进制到 `~/.impeccable/bin/`；
  - 删掉第 20 行的 new-work / comp 流程与第 41、77–80 行的 new-work、init 路由；
  - 删掉第 82–90 行（Pin、Hooks、Doctor、Foundations：都靠二进制，Hooks 会改 Claude 设置）；
  - 命令表只留本副本有参考文件的 16 个；`critique` 改指 `critique-rubric.md`（单上下文、无检测器）；
  - 新增开头一节「This copy has no engine」：遇到 `scripts/impeccable …` 命令一律跳过，不下载、不上传、不派子代理，以仓库自己的设计文档为准。
  - 2026-12-12（skill 周检第一轮，`docs/SKILLS.md`）：frontmatter 加了 `disable-model-invocation: true`，不再自动触发，只在点名 `/impeccable` 或经 `yuzu-ui` 指过来时读；正文没动。来由：它的 description 比项目自己的 `yuzu-ui` 还宽，会抢先触发、带进与 `docs/UI_CRAFT.md`「不采纳」冲突的做法。文件开头的修改说明已补一句。

## 没收什么、为什么

| 上游文件 | 理由 |
| --- | --- |
| `scripts/impeccable`、`impeccable.cmd`、`engine-checksums.txt`、`VERSION` | 启动器：找不到本地引擎时用 curl/wget 从 `github.com/pbakaus/impeccable/releases` 下载二进制、写 `~/.impeccable/bin/<版本>/` 并执行（有 sha256 校验，但二进制本身无法审读） |
| `scripts/live-browser*.js`（570 KB）、`modern-screenshot.umd.js`、`command-metadata.json`、`data/font-index*.json`（1.1 MB） | live 模式注入页面的脚本、截图库、字体索引；都服务于二进制 |
| 仓库 `.claude/settings.json` | 注册 SessionStart、PostToolUse(Edit|Write)、Stop 三个 hook，每次会话开始、每次改文件、每次结束都执行 `scripts/impeccable hook` |
| `.claude/agents/impeccable-*.md`（5 个子代理） | new-work / animate / critique 流程派生用；柚子约定开发侧不另开子代理自审 |
| `reference/critique.md` | 强制派两个子代理、跑检测器、起 live-server 往浏览器注入脚本，并把报告存到 `.impeccable/critique/`、可上传到 Impeccable 账号（`Saved to Impeccable: <link>`、`impeccable login`） |
| `reference/hooks.md`、`doctor.md`、`foundations.md`、`live.md`、`live-setup.md`、`generate.md` | hook 写进 `.claude/settings.local.json` 或 `~/.claude/settings.json`；其余靠二进制或浏览器注入 |
| `reference/init.md` | 要求首条消息先提示登录 Impeccable 账号（`ACCOUNT: not signed in`），并写 PRODUCT.md、`.impeccable/config.json` |
| `reference/new-work*.md`、`visualize.md`、`region-map.md`、`component-review.md`、`degraded/*`、`mode-*.md`、`document.md`、`craft.md`、`routing.md` | 新视觉世界、出图、比稿流程（营销向，且依赖二进制或图像生成）；柚子的视觉以 `docs/DESIGN.md` 为准 |
| `reference/bolder.md`、`delight.md`、`overdrive.md` | 「加戏」类命令，与操作型界面无关 |
| `reference/ios.md`、`android.md`、`*.native.md` | 原生 App；柚子三台设备都跑网页 |

## 留下的参考文件里仍有的上游命令（已由 SKILL.md 开头一节统一处理）

- `audit.md` 第 69 行（`detect --cdp`）、第 148–160 行「Save the Report」（`audit-storage write`，可能上传）；
- `polish.md` 第 22、32、102 行（`shot`、`critique-storage`）；
- `layout.md` 第 28 行、`typeset.md` 第 27 行（`detect`），两者末尾「Live-mode signature params」与 `colorize.md` 末尾同名一节；
- `animate.md` 第 88–94 行（`motion-capture`、派 `impeccable-motion-reviewer` 子代理）；
- `craft-floor.md` 第 7 行（`shot`）、第 39 行（`font-fetch`：去 Google 下字体并自托管——与柚子授权字体不进 Git 的规矩冲突）。

若想更干净，可直接删掉上面这些行；不删时模型按 SKILL.md 开头一节跳过。
