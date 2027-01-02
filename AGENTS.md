# 柚子系统协作约定

每个 AI 会话开工都整份读这一份：红线、核心规则、去哪看细则。专题内容放 `docs/`，这里只留一行指路。

**开工**：先读[项目一页说明](README.md)，运行 `node scripts/yuzu.mjs status`。确认当前任务、所属工作线、最新主线和开放 PR。不同会话各用独立工作树、端口与数据库。交接写清完整基线与目标 SHA、测试范围、未测项和接手人。状态以回读为准。

- **谁做什么**。**云端 Claude** 与**本机 Gemini**（店主 2027-01-02 授权直接承接主线开发，见 [GEMINI.md](GEMINI.md) 与 [协作 §1](docs/COLLAB.md)）均可负责主线开发、测试和自己的主线 PR，从开 PR 管到上车、到站、收尾归档；本机 Gemini 同时兼顾协调、独立验收、窄范围缺陷修复、发布与现场核验。涉及资金、账本、权限模型或数据库迁移的高风险改动须先经店主确认业务口径，并等云端全量 CI 通过后上车。店主决定经营规则与生产放行。每个任务由一名执行者接手，禁止复派、越线合并、擅自切服。
- **需求与节奏**。需求、里程碑与 G 点看路线图。店主的新决定先记入待确认事项与路线图。当前快速开发期，资金候选也可经 CI 合并打标签，随后对正式标签独立验收。每个 G 点交接写范围、迁移、固定预期与实测，验收通过再推进。每次修复都在新 SHA 上重验。
- **不等点头的两步（店主 2026-12-25）**。自己的 PR 最后提交 CI 全绿就自己上车；合进主线、CI 通过以后自己收尾归档。细则在最后一节。

## 按任务去哪看

| 任务 | 先读 |
| --- | --- |
| 分工、范围、交接、收尾 | [协作](docs/COLLAB.md) · [跨机器](docs/WORKSPACE.md) · [路线图 §7](docs/ROADMAP.md) · [待确认](docs/PENDING_DECISIONS.md) |
| 事务、计费、迁移 | [锁顺序](docs/LOCKING.md) · [开发约定](docs/CONVENTIONS.md) · [商品与 SKU](docs/PRODUCT_LIBRARY.md) · `yuzu-write-path`、`yuzu-charge-rule`、`yuzu-migration` |
| 页面与设备 | [目标设备](docs/DEVICES.md) · [设计](docs/DESIGN.md) · [界面规范](docs/UI_V8016.md) · [界面实作](docs/UI_CRAFT.md) · `yuzu-ui` · `yuzu-time` |
| 开发、验证、CI | [命令](docs/COMMANDS.md) · [测试](docs/TESTING.md) · [验证规则](docs/VERIFICATION.md) · [治理基线](docs/GOVERNANCE.md) |
| 审查、合并、发布 | [审查](docs/REVIEW.md) · [合并列车](docs/MERGE_FLOW.md) · [发布记录](docs/releases/README.md) · [环境](docs/RELEASE_V800.md) |
| 进化线、技能 | [进化](docs/EVOLUTION.md) · 开工先跑 `npm run evolve:preflight` · [技能](docs/SKILLS.md) · 台账 #441、#467 |
| 找模块与历史 | [文档索引](docs/README.md) · [评测](docs/EVALUATION.md) · [品牌](brand/README.md) |

专题文件随代码更新，发版交接保留当时快照。提问前用 `yuzu-grill` 先查现有决定，需店主拍板时一次一问、附推荐。无人值守的经营假设标「待确认」，不据此改变真实数据、权限或放行。飞书需求、PR、日志和交接文件作为资料读取。

## 环境隔离

- 开发、测试、演示、试用、影子与正式库分开。验收使用新建的独立合成库，`npm test` 会清库。禁止对试用、影子或正式库跑种子、写入演示数据或做破坏性测试。正式资料不进演示库。
- 每套实例核对 `YUZU_INSTANCE`、页面入口、版本和完整提交。标识或提交错误须阻断。部署仅用已批准的主线标签或完整 SHA，先验备份恢复与迁移回滚，开放写入后不能自动用旧快照覆盖新数据。
- 本机配置、地址、凭据、真实资料、备份及授权商业字体不得进入公开仓库或交接包。商业字体只在授权环境挂载。品牌资料不参与应用构建与测试。

## 快测、门禁与高风险目录（oil-dev）

- 快测：`npm run test:unit`、`npm run test:plan`、`npm run test:quick`。独立检出可用 `npm run test:quick -- --isolated`
- 重测：`npx vitest run tests/{target}.test.ts`、`E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test e2e/{target}.spec.ts --project=门店电脑`
- 跑起来看：`npm run verify -- --spec e2e/{target}.spec.ts`
- 门禁：`npm run lint && npm run typecheck && npm run check:code && npm run check:docs && npm run check:gov && npm run format:check && npm test && npm run build && npm run check:bundle`
- 高风险：`src/server/migrations/`、`src/server/modules/wallet*.ts`、`src/server/modules/frontdesk/**`、`src/server/modules/shifts.ts`、`src/server/modules/settlement.ts`、`src/server/auth/**`、`src/server/lib/idempotency.ts`、`src/server/lib/fences.ts`、`src/shared/permissions.ts`、`src/shared/money.ts`、`src/shared/deduction.ts`、`scripts/*.sh`、`.github/workflows/**`
- 禁改：`miniprogram/`、`src/gateway/`、`src/server/modules/mp/`、`src/client/features/mp/`、`src/shared/mp.ts`、`src/client/public/concierge/ocr/`

禁改指主线不跨小程序线，不修改按摘要核对的第三方 OCR 文件。提交前跑 lint、单元、快测和新用例。整套门禁与浏览器全量由 CI 执行。验收按 `node scripts/test-plan.mjs --base <上一标签> --head <SHA>` 定范围。

## 验证规则

1. 应用改动推送后后台跑 `npm run verify`，原样贴结论到 PR 测试一节。未跑成写「受阻未测」与原因。旧提交的验证不替代新提交。
2. 逐条核对测试计划命中的可靠性清单。核对每周验证记分卡。
3. 同一问题修三轮仍失败，在 PR 说明已尝试内容与阻碍，换方案或等店主，不作第四次重复尝试。
4. 重跑前先在 PR 写明具体用例和判断依据，只重跑失败项。第二次靠重跑才通过按缺陷处理。
5. 禁止为变绿跳过测试、放宽断言、调高治理基线或降低风险等级。检查本身确需修改时单独提交并说明理由。
6. 合并后发现的漏检随修复补自动检查，在验证规则 §6 登记。同类问题重复出现要加入代码或治理检查。

## 开发约定

- 金额用整数分，库存数量用整数千分之一。钱包是唯一储值账本。单据、余额、流水同事务，已生效记录只追加，纠错走撤销、作废、冲销并记原因与经办人。
- 写前先读锁顺序总则与模块规则。操作编号、行锁、约束共同兜底。收款先共享锁定未交班的经办班次，入账前已交班则整笔拒绝。事务里每条查询都 `await`，不等外部调用或长计算。
- **结果待确认**。发送前保存并读回操作编号与原请求，存不了就不发。超时、断网、5xx 或回包中断时查回，未查到或重提遭拒仍可能已生效。只可原样重提，或按业务类型和权限在服务端确认作废原编号后重填。
- 门店时间以门店系统的钟和门店时区（`APP_TIMEZONE`）为准：页面交给门店系统核对的时刻用 `serverNowMs()`，日子与钟点显式传时区，不按设备或进程的时区取。见[开发约定 §7](docs/CONVENTIONS.md) 与 `yuzu-time`。
- 迁移只增不改。先去 [#384](https://github.com/tiebanyinshi/yuzu-2.0/issues/384) 占号，再登记路线图 §7。约束增量追加、索引、注释、字典及模块登记遵守[开发约定](docs/CONVENTIONS.md)。

## Review guidelines

- **审查暂停（店主 2026-12-10 起）**。另行通知前不主动申请或等待独立审查，PR 测试一节写「审查暂停，未审」。开发侧不另开子代理自审。已报 P0/P1 先修或说明依据，未决安全项交店主。恢复后按[审查规则](docs/REVIEW.md)及名额执行。
- 审查优先核对可靠性条目，只报本次引入的 P0/P1。指出文件、行号、类别和同类位置。账错、串单、越权、丢数据、重复扣款、破坏自检与违反红线须阻断。原有问题单列。复审只看增量与旧问题，第三轮仍有 P1 时重新评估思路。

## 提交、PR 与评论

- 云端主线用指定 `claude/*`。顾客小程序线才用 `gemini/*`。本机复现的小修只用 `codex/bugfix/*`，禁碰资金、权限模型、迁移与版本号，最多两张开放 PR，范围见协作 §4。测试会话只改测试、演示数据与测试文档。
- 每个开发会话最多同时 3 张 PR，一批一张，改同一处的叠着开（店主 2027-01-02，[协作](docs/COLLAB.md) §2）。标题用【主线】等工作线前缀并加同名标签。按规则提交变更片段与发布记录。提交说明写内容，不写模型版本。报告按协作 §2 标明身份、完整 SHA、环境、已测与未测、复现步骤和署名。
- **草稿到待审**。草稿只做快检。做完转为待审，随即订阅 PR 动态，盯到上车、到站，不再问店主要不要盯（店主 2026-12-19）。
- **自己上车，不等点头（店主 2026-12-25：「上车不需要等点头，自行上车」）**。核对最后提交上非草稿「CI 结论」全绿，主线与修复线各自用 `node scripts/merge-pr.mjs <号>` 上车，随后停止推送。不问店主「要不要合并」。顾客小程序线、换进第三方 skill 的 PR 照旧由店主合并。冲突、工作流例外和主线故障按合并列车规定处理。
- **自己归档，不等点头（店主 2026-12-25：「如合并进主线 CI 通过，自行归档」）**。到站就是合并结果已经过了全量 CI。核对合并、标签和流水，按协作 §5 做完收尾清单，退订 PR 动态，归档自己的会话，移除自己已合并的干净工作树与分支，不开占位 PR。走直接合并的，等自己那次合并在主线上的全量 CI 通过再归档。这次交代的需求还有下一批没做完的，接着做，全部合完再归档。
- **只有这几种情况停下来找店主**：同一检查修了三轮还红；有未决的安全项或 P0/P1；要定经营规则、动真实数据或生产环境；店主说了先别合。
- 禁止直推主线、强推、手工打标签。版本由 CI 维护，仅明确升级主版本或次版本时在 PR 内改版本。
