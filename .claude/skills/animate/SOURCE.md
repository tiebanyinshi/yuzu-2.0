# 来源

- 仓库：https://github.com/emilkowalski/skills（目录 `skills/animate/`）
- 提交：f2a50de0df80919bea4a498af1c7d2b38bce5ebf（2026-12-04 浅克隆时的 HEAD）
- 许可：MIT（`LICENSE`，Copyright (c) 2026 Emil Kowalski，取自仓库根目录）
- 收的文件：该技能目录下全部 `.md`，内容逐字未改（下一条的 frontmatter 一行除外）；这个技能没有脚本。
- 2026-12-12（skill 周检第一轮，`docs/SKILLS.md`）：frontmatter 加了 `disable-model-invocation: true`，不再自动触发，只在点名 `/animate` 或经 `yuzu-ui` 指过来时读；正文没动。来由：它的 description 比项目自己的 `yuzu-ui` 还宽，会抢先触发、带进与 `docs/UI_CRAFT.md`「不采纳」冲突的做法。
- 悬空引用：`SKILL.md` 第 82 行（2026-12-12 加了一行 frontmatter 前是第 81 行）让模型去读 `../pick-ui-library/SKILL.md`（选弹层、抽屉、命令面板用哪个组件库），不在这次的五个之内，没有收。柚子不引新依赖、组件都在 `src/client/components/`，读不到时按 `docs/DESIGN.md`「公共部件」走即可；要补就把上游 `skills/pick-ui-library/SKILL.md`（4.7 KB）一起放进来。
