# 测试与 CI（飞书需求 RQ-008，v0.7.18 定稿；2026-11-20 改成按改动与风险挑选，见第 6 节；8.3.6 瘦身提速，见第 7 节）

> **现行做法在第 6、7 节**（8.3.6 起浏览器验收一台机器同时跑两条通道、CI 数据库关同步写盘、类型检查与排版加缓存，见第 7 节；店主 2026-11-20：CI 太长、每次开发结束的测试也要按改动挑，不能次次全量，也不能漏关键测试，对数据层要有风险概念）。第 1–5 节是 v0.7.18 那次提速的记录；其中「每个 PR 都全量」已改成「main 每次合并全量、PR 按风险挑」，第 4 节的三档照旧，快测换成了测试计划。

店主 2026-11-02 提出「精简开发测试与 CI 等待时间」，同日定 Q31 选 A：与 RQ-007（演示数据，见 `docs/DEMO_DATA.md`）合成一版 v0.7.18。目标是日常开发反馈更快、PR 不用长时间等，同时资金、权限、数据安全的核心验证一项不少。默认做法（待确认）见 `docs/PENDING_DECISIONS.md`「演示数据与 CI」。

## 新增测试时怎么选

- 相同规则、相同准备、只变输入和预期，用[表驱动测试](https://go.dev/wiki/TableDrivenTests)。在断言上标出当前行，失败能直接定位。
- 一条规则有几步不同的操作时，参照 [库存](../tests/inventory.test.ts) 从 `./steps` 导入 `test`，在 `async ({ step })` 里逐个 `await step('原场景名', 回调)`。每一步有自己的变量，失败保留原堆栈，其余步骤继续执行。整组共用原有超时和钩子。步骤名在组内须唯一。
- 能独立失败和重试的业务路径、依赖独立钩子或不同超时的用例、备份与迁移、替换模块的测试，继续用普通 `it`。未建模的场景不能用循环跳过。切勿只为减少计数把无关测试并在一起。

连接恢复与收银待确认联测（#1195）复用[现金结账](../e2e/frontline-cashier.spec.ts)。服务端结清后，浏览器收到升级通知并丢失结账回包。解锁后再次断线，让错峰计时在检查连接时到期。恢复后只唤醒一次，再截断这次原号查询，网络恢复后应只补查一次。结账请求只有一次，待确认清空，结账记录只新增原单，现金明细只有一笔且金额与核对页一致。上一单正常查不到时，仍等员工手动查回。另用[会员充值](../e2e/review-fixes.spec.ts)模拟关闭面板、首次查回和一次心跳中断，核对只入账一笔。

单独复现时，先运行 `npm run verify -- --serve`，另开终端把 `E2E_BASE_URL` 设为它打印的一次性演示库地址，再运行 `npx playwright test e2e/frontline-cashier.spec.ts --project=门店电脑 -g '人民币现金收刚好'`。结束后在原终端按 Ctrl-C 清库。整份用例可用 `npm run verify -- --spec e2e/frontline-cashier.spec.ts`。

`vitest -t` 选择规则，按步骤名找原文件可用 `git grep -nF '盘点期间' -- 'tests/*.test.ts'`。用 `node scripts/yuzu.mjs test tests/inventory.test.ts` 复现。分步测试在 JSON 的 `meta.steps` 记录实际步骤。汇总中的「项」是独立注册数，「场景」是展开后的检查路径数，两者均不代表断言数。实现使用 [Vitest 测试夹具](https://vitest.dev/api/test)，借鉴了 [Playwright 的命名步骤](https://playwright.dev/docs/api/class-test#test-step)。

本机一次性库通过 [Vitest 的批量运行接口](https://vitest.dev/api/advanced/vitest#runtestspecifications) 共用发现、转换和迁移。按 CI 用时把长文件轮流分到三批，避免多份整库恢复挤在一起。按[批内顺序](https://vitest.dev/config/sequence#sequence-sequencer)先跑长文件，每批最多为并发数的十倍，批末回收进程。复用时每个文件先[重置模块](https://vitest.dev/api/vi#vi-resetmodules)。每次 `setup()` 都从[模板](https://www.postgresql.org/docs/16/sql-createdatabase.html)复制工作库并重新启动应用、登录两个账号。模板只含共同的初始数据。升级从空库或旧版快照开始，生产迁移仍照常执行。仅本次随机创建、无持久卷、结束即销毁的临时 PostgreSQL 使用[非持久化参数](https://www.postgresql.org/docs/16/non-durability.html)，不用于崩溃恢复验收。普通 `npm test` 与 CI 仍逐文件隔离。本机的 `npm run test:unit` 复用进程，按文件重置模块、时钟和环境变量。可用 `npx vitest run -c vitest.unit.config.ts --isolate tests/workspace.test.ts` 对照。

## 1. 现状（实测）

测的是 PR #33 一次完整通过的 CI：head `92d2ab1`，[运行记录 41391566365](https://github.com/Venture-VV/yuzu/actions/runs/41391566365)。

| job                        | 用时                                         | 其中                                                                            |
| -------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------- |
| 类型检查 · 集成测试 · 构建 | 7 分 00 秒                                   | `npm test` 5 分 50 秒，类型检查 35 秒，`npm ci` 7 秒，构建 6 秒，起数据库 13 秒 |
| 从上一发布版本的演示库升级 | 57 秒                                        | 构建上一版本 12 秒，灌演示数据 7 秒                                             |
| 浏览器验收（合成演示库）   | 16 分 13 秒，**要等上面那个 job 结束才开始** | Playwright 15 分 12 秒，装浏览器 20 秒，灌演示数据 7 秒，构建 6 秒              |
| **整次 CI**                | **23 分 36 秒**                              | 测试 job 7 分 + 浏览器 job 16 分，串行                                          |

- 浏览器验收共 385 项：跑 211 项，按尺寸跳过 174 项。会改数据的流程只在门店电脑尺寸跑，平板与手机上按设计跳过。
- 按日志时间推算各尺寸用时：门店电脑约 10 分钟，平板横屏约 1.5 分钟，平板竖屏约 2 分钟，小屏电脑约 0.8 分钟，手机约 0.7 分钟。
- 集成测试 64 个文件共用一个测试库，按文件**串行**。
- GitHub 用量接口显示，这个仓库的 Actions 计费分钟为 0。

## 2. 改法（已做）

1. **浏览器验收不再等测试 job**：去掉 `needs: test`，各 job 同时开始。任何一个 job 失败，整次 CI 照样失败；版本标签只在整次 CI 成功后才打（`release-tag.yml` 看的是整条工作流的结论，没改）。
2. **浏览器验收拆成并行 job**，按文件名首字母分组（新加的用例文件一定落在某一组里）：门店电脑 `e2e/[a-d]`、门店电脑 `e2e/[e-l]`、门店电脑 `e2e/[m-z]`、其余四个尺寸一组（8.1.18 起四组：原来的 a–l 一组约 1100 秒，CI 机器慢的时候跑到 25 分钟上限被取消，拆成 a–d、e–l；汇总 job 的检查名照旧）。每组用自己的临时库，自己灌演示数据、起应用，互不影响；每组交回 Playwright 的结果文件，「浏览器验收汇总」job 核对各组都交回、合计跑过（通过 + 跳过 + 失败）= 不拆分时 `playwright test --list` 的总数、没有失败也没有「重试后才通过」，对不上 CI 就失败（`scripts/ci/e2e-summary.mjs`）。拆组后单独跑时暴露出 `e2e/price-list.spec.ts` 原来靠别的用例留下的班次，改成自己开班。
3. **集成测试按文件并行**（默认 4 个进程或机器核数取小）：每个进程用自己的测试库（库名加 `_w1`、`_w2`……），每个文件从开跑前迁移好的模板库整库复制（见第 4 节）；`TEST_WORKERS=1` 回到单库串行。
4. **缓存 Playwright 浏览器**（按依赖版本）。
5. **演示数据 job**（`docs/DEMO_DATA.md` 第 3 节）同时开始。

## 3. 门禁不变（v0.7.18 时每个 PR 都跑；2026-11-20 起 main 每次合并都跑，PR 上按第 6 节的风险挑）

- 会员钱包与营业口径、幂等与断网恢复（结果待确认）、权限隔离：集成测试全量。
- 迁移：从上一发布版本的演示库升级后自检，加上各迁移的升级测试。
- 备份与恢复核验、运维脚本静态检查。
- 浏览器：完整收银流程、各模块真实流程、五个尺寸的视口冒烟。
- 演示数据：准备、重复执行、核对、环境保护（新增）。
- **不把跳过算通过**：CI 核对浏览器验收的总数与跳过数和拆分前一致；任何一个 job 失败或被取消，整次 CI 都不算通过。
- 不因为提速删掉任何一项上面的验证。跨尺寸的组合怎么排，在 PR 里列出覆盖变化与理由。

## 4. 本地快速反馈

- 一个用例验证一个独立的备份场景。异地备份的五种密钥配置分别实际导出和恢复，失败直接定位到具体配置。完整的空盘恢复仍单独执行。
- 合并列车按场景并行，每个用例都有自己的临时 Git 仓库。复测整组时用 `npm run test:unit` 或 `npx vitest run -c vitest.unit.config.ts tests/merge-train`，别只跑同名的单个文件。
- 重复构建时，32 KiB 以上的可压缩资源按内容、压缩参数与 Node 版本复用。两种压缩结果都须完整解压并逐字节匹配原文件。缓存位于 `.cache/compression-v1/`，缺失或损坏时重建。计时需分开记录冷、热两轮。

本机复现测试计划中的全量单元和集成时，用 `npm run test:quick -- --all`。它直接按当前工作树列出两档，沿用独立测试库，不依赖与 `origin/main` 的差异。加 `--list` 可核对文件，或加 `--isolated` 使用一次性库。浏览器按计划另跑。

独立工作树可用 `npm run test:quick -- --isolated`。先用 `--list` 查看选择。无数据库组和集成组共享同一份计划。全量时核对两组不重叠且合起来覆盖全部测试文件，空清单不启动 Vitest。CI 门禁与正式验收范围保持不变。

指定文件复现用 `node scripts/yuzu.mjs test tests/inventory.test.ts`。本机 Docker 一次性 PostgreSQL 16，模板迁移一次，每个进程用独立副本。单进程临时库也可用模板。普通单进程测试仍可使用没有建库权限的账号。详见[隔离边界和清理](WORKSPACE.md)。计时记录用例清单、通过数、进程数、冷启动开销与多轮中位数，区分本机定向反馈和整套 CI。

**店主 2026-12-03（Z12，全仓都这样）：本地只跑秒级用例、快测和这次新写的用例，全量交给 CI。** 交 PR 前本机跑 `npm run lint` 和 `npm run test:quick`。快测已包含 `npm run test:unit` 的全部用例，同一份代码通过快测后不必再单跑一遍。还要核对这次新写或改过的用例（集成测试 `npx vitest run tests/<文件>.test.ts`，浏览器用例按文件跑）；整条门禁、`npm test` 全量与浏览器全量不在本机跑，改到高风险目录也一样。CI 照旧是合并门禁（PR 上按第 6 节的风险挑、main 每次合并全量），这一条不改 CI。

**三档（工程治理三期）**——写代码途中别动不动跑全量，按档来：

| 档   | 命令                                                                                                      | 跑什么                                                                                        | 要多久           | 什么时候跑                            |
| ---- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------- |
| 秒级 | `npm run lint`、`npm run test:unit`                                                                       | oxlint；不要数据库的用例（36 个文件、300 多条：共用的计算与规则、页面的请求层、各个检查脚本） | 1 秒、8 秒       | 写代码途中随时                        |
| 快测 | `npm run test:quick`                                                                                      | 秒级那一档 + 测试计划挑出的集成测试（第 6 节；与 CI 的 PR 同一套挑法，高风险就是全量）        | 几十秒到两三分钟 | 写完一块                              |
| 门禁 | `npm run typecheck && npm run check:code && … && npm test && npm run build`（`AGENTS.md` 的「门禁」一行） | 全部静态检查、全量集成测试、构建                                                              | 五分钟左右       | 交 PR 前；CI 每次都跑，另加浏览器验收 |

- 哪些用例不要数据库是 `scripts/test-tiers.mjs` 顺着导入关系认出来的（引到数据库连接或用例的公共准备 `tests/helpers.ts` 就算要），不用改文件名、不用维护清单；`npm run test:unit -- --list` 看是哪些。新写纯计算、纯规则的用例时不要引 `tests/helpers.ts`，它就自动进秒级这一档。
- 快测用的是测试计划（第 6 节）：按导入关系、模块名、下面的对照表（已写进 `scripts/test-plan.config.mjs`）挑，改到高风险的文件就是全量；`npm run test:plan` 先看会跑哪些、为什么。挑法漏掉的由 main 上每次合并后的全量兜住。
- 用例体检（哪些用例 CI 里实际没跑、哪些靠固定等待）的结果与建议在 [`TEST_AUDIT.md`](TEST_AUDIT.md)。

`npm test` 按文件并行（默认 4 个进程，或机器的核数，取小的）：每个进程用自己的测试库（`TEST_DATABASE_URL` 的库名加 `_w1`、`_w2`……），每个测试文件开始时从开跑前迁移好的模板库（库名加 `_tpl`）整库复制一份新的。这样不再整个删 public 模式：删一个迁移好的模式要拿约 3700 把锁，几个进程同时删会超出数据库默认的共享锁表。升级测试要从空库迁移，删模式时几个进程排队。所以测试库的账号要有建库权限；没有的话用 `TEST_WORKERS=1 npm test` 回到原来的单库串行。

只给应用用的开关不带进用例（8.1.5，`vitest.config.ts`）：`INTEGRATIONS_MOCK`、正式接口的密钥（`LIVE_ENV` 里的那些）、`YUZU_AI_*`、访问网段与频率限制（`ACCESS_ALLOW_CIDRS`、`RATE_LIMIT_*`、`OVERLOAD_*`）设在终端里也不影响 `npm test`。它们只给启动应用的那一条命令带；用例要模拟、要哪样的防护，在自己的配置里写明（`tests/helpers.ts` 的 `integrations`、`tests/protection.test.ts` 的 `protection`）。

**测试数据库要给够内存**（main v8.1.1 独立回归的首轮报告）：几个进程同时复制模板库、跑用例，数据库容器限在 768 MiB 时首轮出现数据库「进入恢复状态」、随后连接被拒，用例一片 500 或连不上（多半是某个数据库进程到了内存上限被系统杀掉，数据库自己重启恢复；被杀的不是容器的主进程，所以容器不一定记 OOM）；同一份代码给到 1.5–2.25 GiB 全量都过。给测试数据库 2 GiB 以上；内存紧的机器用 `TEST_WORKERS=2`（或 1）少开几个进程。

交 PR 前另跑 `npm run check:code`（没用到的导入与变量、事务里没等结果的查询、类型导入写法）与 `npm run format:check`（8.1.3 起 CI 都查；改了就 `npm run format`）。工程治理一期起 CI 还查 `npm run check:docs`（`AGENTS.md` 的体积预算、死链、文档索引；加了文档跑 `npm run check:docs -- --fix`）与 `npm run check:gov`（治理基线：分层、依赖声明、页面里的颜色与字号、大文件、没人引用的导出、重复率，只许持平或下降，见 `docs/GOVERNANCE.md` 第 8 节）；二期起还有 `npm run lint`（oxlint，一秒内，写代码途中随时跑）与构建之后的 `npm run check:bundle`（首屏主包上限）。三期起 CI 不再单独跑 `npm run typecheck`，类型检查由 `check:code` 带着做（同一次编译，多开「没用到的」两个开关）；编译器没跑完——内存不够被系统杀掉、退出码不是 0 却没有诊断——`check:code` 算不过并写出信号或退出码，不当成没查出问题（编译器的堆上限是 8 GB，机器或容器给的内存不够时先看这里。2026-12-11 起从 4 GB 调到 8 GB：不带增量缓存整份查一遍要 4–5 GB，`main` 自己在 4 GB 下也跑不完，平时靠缓存只重查改到的才过；改了很多文件都引用的公共类型时缓存几乎全失效，就被系统终止，#446 碰上。CI 的机器有 16 GB 内存）。单条用例的时限默认 30 秒；**升级用例（`tests/upgrade-*.test.ts`）是 2 分钟**：它们在一条用例里把迁移从某一份一路跑到最新一份，迁移每加一份就慢一点，CI 的机器快慢又差一倍多（同一份代码 `npm test` 快的 4 分半、慢的 10 分钟），30 秒在慢的那种上不够。按文件名自动放宽（`tests/setup-timeouts.ts`，两份 vitest 配置的 `setupFiles`），新写的升级用例文件名照 `upgrade-…` 起就行，不用自己写时限。建旧库用 `tests/helpers.ts` 的 `schemaBefore(sql, '<第一份要升级的迁移>')`（8.3.40）或 `schemaWhere(sql, keep)`（「除了这几个都执行过」）；同一个文件里几条用例都从同一个旧库开始时套一层 `oldSchema`（第一次建好存成快照，以后整库复制，见第 8 节），不在用例里另写一份逐个执行旧迁移的循环。服务端的频率限制、过载保护在用例里照默认值开着（每个会话每分钟 600 次、同时 256 个请求）；测试环境不看事件循环卡顿（`OVERLOAD_MAX_LAG_MS` 默认 0，跑用例的机器忙起来会误判），要测它在用例里自己设。

```bash
npx vitest run tests/locations.test.ts                          # 一个或几个集成测试文件
E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test e2e/locations.spec.ts --project=门店电脑
npm run typecheck && npm test && npm run build                  # 交 PR 前
```

| 改了什么                                                                                                                                | 先跑的集成测试（`tests/`）                                                                                                                                                                            | 先跑的浏览器用例（`e2e/`）                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 会员与储值（钱包、扣款规则、赠金、上限、期初）                                                                                          | `wallet-*`、`deduction`、`bonus-expiry`、`concurrency`、`acceptance`、`opening-*`、`member-fields`                                                                                                    | `flows`、`review-fixes`、`wallet-limits`、`member-fields`、`storage-failure`                                                                                                                                |
| 会员建档与会员卡押金（8.1.16：卡类型、押金进交班与日结、匿名卡、建档表单）                                                              | `member-card-types`、`member-cards`、`recon`、`upgrade-shift`、`op-fences-constraint`                                                                                                                 | `member-card-types`、`member-cards`、`admin-v060`、`target-devices`                                                                                                                                         |
| 前台与收银（接待、挂账、结账、反结账、交班、补录、转单、打印）                                                                          | `frontdesk*`、`checkout`、`cashier`、`r1-funds`、`backfill`、`refund-drawer`、`shift-boundary`、`settlement-snapshot`、`auth-settlement`、`recon`、`print`                                            | `frontdesk*`、`frontline-frontdesk`、`frontline-cashier`、`backfill`、`print`、`regression/`                                                                                                                |
| 发卡台与收银台、前台风控（芯片号、黑名单、异常处置、结账预览分列；8.1.15）                                                              | `desks`、`desks-columns`（不要数据库）、`frontdesk-risk`、`upgrade-frontdesk-risk`、`upgrade-shift`、`op-fences-constraint`                                                                           | `frontline-frontdesk`、`frontline-cashier`、`admin-ia`                                                                                                                                                      |
| 技师与钟房                                                                                                                              | `technicians`、`clockroom`、`tech-board`、`frontline-screens`（不要数据库）、`catalog-tiers`、`review-v071`、`technician-admin`、`technician-ranking`、`pinyin-initials`（不要数据库）                | `frontline-clockroom`（8.3.23 起钟房是新版）、`frontline-screens`（8.3.55 起上钟播报、上钟轮播、对客导览是新版大屏的三块屏）、`announcer-820`、`technician-admin`、`technician-ranking`、`target-devices`   |
| 餐饮与桌台（8.1.15 起含桌台动作、台账并退菜、按出品口下单、菜品管理；出品单与平板下单经过同一处；菜品维护的结果待确认在 `dishes`）      | `dining*`、`dishes*`、`upgrade-dining-v8115`、`upgrade-dishes`                                                                                                                                        | `dining*`、`dishes`、`emenu`、`frontline-order`、`frontline-kitchen`、`frontline-tables`（8.3.24 起点单、后厨出品，8.3.25 起桌台是新版）                                                                    |
| 客房与房态中心（8.1.16：房型、房态、登记与房间动作、结果待确认、客房页并进来）                                                          | `rooms*`、`room-center`、`upgrade-room-center`、`op-fences-constraint`、`tag-scan`（不要数据库）、`store-nav`（不要数据库）、`dining-v8115-orders`                                                    | `frontline-rooms`（8.3.23 起房态是新版）、`room-records`、`room-categories`、`room-center-v8237`、`room-orders-820`、`futian-1126`、`frontdesk-808`、`floormap`、`locations`、`target-devices`、`viewports` |
| 客户部（经营总览、手牌跟进、成交归属、月目标、低余额、同步指纹；只读前台与会员数据）                                                    | `customer-*`                                                                                                                                                                                          | `customer`                                                                                                                                                                                                  |
| 登记消费的项目与数量、预约页的日期与新建弹窗（店主 2026-11-14 的七条需求；点单换人在 `frontline-order`，平板下单后回起始页在 `emenu`）  | `bookings`                                                                                                                                                                                            | `requests-1114`、`bookings`、`dining`、`emenu`                                                                                                                                                              |
| 加了带操作编号的业务类型、动了「确认作废」的类型约束（任何迁移）                                                                        | `op-fences-constraint`（代码里登记的类型约束都认）、`wallet-abandon`                                                                                                                                  | —                                                                                                                                                                                                           |
| 空间台账、底图、房态图、实时位置                                                                                                        | `spaces`、`floorplan*`、`floormap`、`locations`、`upgrade-floormap`、`guide`                                                                                                                          | `spaces`、`floorplans`、`floormap`、`locations`、`guide`（对客导览：后台识别图标、导览屏）                                                                                                                  |
| ERP（库存、采购、应付、报销、需求单、两级库存、台账、旧账；采购途径、转报销、部门备用金台账、补货建议、询价比价）                       | `inventory*`、`purchasing`、`supplier-settlement`、`stock-cycles`、`warehouses`、`expenses`、`requests`、`purchase-ledger`、`erp`、`erp-purchasing`、`replenish-mode`（补货方式，迁移 161）、`legacy` | `inventory`、`warehouses`、`supplier-settlement`、`stock-cycles`、`expenses`、`requests`、`purchase-ledger`、`erp`、`erp-purchasing`、`legacy`                                                              |
| 后台、岗位权限、看板                                                                                                                    | `admin-v060`、`roles`、`instance`                                                                                                                                                                     | `admin-v060`、`review-v060`、`viewports`、`pending-marks`                                                                                                                                                   |
| 演示数据                                                                                                                                | `*-seed`、`demo-time`、`demo-prepare`（新增）                                                                                                                                                         | `demo-showcase`（新增）                                                                                                                                                                                     |
| 退储值的「门店系统原路退回」（要小程序端口与模拟微信支付）                                                                              | `member-refunds-online`、`mp-refund`                                                                                                                                                                  | `member-refund-online`（设了 `E2E_MP_PORT`、`E2E_MP_GATEWAY_KEY` 才收，见下）                                                                                                                               |
| 请求层、连接状态、页面不白屏、服务端防护（`lib/api`、`lib/connection`、`lib/livePoll`、`lib/lazyPage`、错误边界、`lib/protect`；8.1.3） | `client-api`、`protection`、`check-code`                                                                                                                                                              | `resilience`、`flows`、`storage-failure`、`concierge`、`customer`                                                                                                                                           |
| 迁移                                                                                                                                    | `upgrade*`；加了迁移一定跑全量 `npm test`                                                                                                                                                             | —                                                                                                                                                                                                           |
| 备份与运维脚本                                                                                                                          | `backup`、`static-compression`、`import-encoding`；`shellcheck`                                                                                                                                       | —                                                                                                                                                                                                           |
| 文档、检查脚本、版本号的读法（工程治理一期，`docs/GOVERNANCE.md`）                                                                      | `check-docs`、`check-governance`、`check-code`、`version-source`、`instance`（这几个除 `instance` 外不要数据库）                                                                                      | —                                                                                                                                                                                                           |

退储值「门店系统原路退回」的浏览器用例（`e2e/member-refund-online.spec.ts`，v0.7.29）要应用开着小程序端口与模拟微信支付：应用用 `MP_PORT`、`MP_GATEWAY_KEY`（至少 32 个字符）、`MP_PAY_MOCK=true` 启动（只在 development、test，实例标识不是 prod / shadow / test），Playwright 设同一个端口与密钥的 `E2E_MP_PORT`、`E2E_MP_GATEWAY_KEY` 才收这个文件；平时的浏览器验收不收、用例总数不变。它会临时打开小程序与线上充值、开着原路退回，结束时（含失败）照原样改回。CI 里还没有跑它的步骤（CI 的测试步骤归测试会话与 Codex）。

```bash
E2E_MP_PORT=<小程序端口> E2E_MP_GATEWAY_KEY=<网关密钥> E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test e2e/member-refund-online.spec.ts --project=门店电脑
```

储值按每笔充值分开扣、分开退「启用以后」的浏览器用例（`e2e/wallet-lots.spec.ts`，[设计](WALLET_LOTS.md)）：收银台、桌台各用储值结一张跨两笔充值的账，再在会员页退最近一笔、全部结清，核对页面金额、扣款单与每笔剩余。启用不能撤回，启用以后每分钟的处理会给全部会员分批，所以只在一次性库上跑，**CI 的浏览器验收不收这个文件**，动了储值扣款、退储值或收款页面的在本机跑一遍。Playwright 只在设了 `E2E_WALLET_LOTS_DB` 时收它；库名不是 `yuzu_verify_run_` 开头、不在本机的直接失败。

```bash
npm run verify -- --serve     # 起一次性库与应用，记下它写的端口与库名；用完 Ctrl-C，库一起删
E2E_WALLET_LOTS_DB=postgres://<用户>:<密码>@127.0.0.1:<库端口>/<库名> E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test e2e/wallet-lots.spec.ts --project=门店电脑
```

## 5. 验证（实测）

优化前：PR #33 `92d2ab1`（[运行记录 41391566365](https://github.com/Venture-VV/yuzu/actions/runs/41391566365)）；优化后：PR #34 `c7f5a5d`（[运行记录 41406793109](https://github.com/Venture-VV/yuzu/actions/runs/41406793109)，只改了 CI 与测试，还没有演示数据 job）。

| job                             | 优化前                              | 优化后                                                                                            |
| ------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| 类型检查 · 集成测试 · 构建      | 7 分 00 秒（`npm test` 5 分 50 秒） | 4 分 03 秒（`npm test` 2 分 53 秒）                                                               |
| 浏览器验收                      | 16 分 13 秒，等上面结束才开始       | 三组同时：6 分 09 秒 / 6 分 20 秒 / 6 分 33 秒（Playwright 4 分 58 秒 / 5 分 12 秒 / 5 分 21 秒） |
| 浏览器验收汇总                  | —                                   | 约 20 秒（三组结束后）                                                                            |
| 从上一发布版本的演示库升级      | 57 秒                               | 57 秒                                                                                             |
| **整次 CI**                     | **23 分 36 秒**                     | **6 分 56 秒**                                                                                    |
| 运行机分钟数（各 job 用时相加） | 24 分 10 秒                         | 24 分 21 秒                                                                                       |
| 计费分钟（GitHub 用量接口）     | 0                                   | 0                                                                                                 |

- 运行机分钟数基本没变：测试 job 快了 3 分钟，抵掉了浏览器验收多出来的两份安装、构建、灌数据。演示数据 job 另加的用时见 PR #34。
- 浏览器验收：三组合计跑过 385 项（通过 211、按尺寸跳过 174、失败 0、重试后才通过 0），与不拆分时 `--list` 的 385 项一致——与拆分前 PR #33 的 211 + 174 相同。
- 本机：`npm test` 344 秒 → 约 97 秒（65 个文件、668 项，连续多次全过）。
- 失败一定拦得住：汇总脚本在本机用构造的结果文件试过——少交一组、用例数少一项、有一项失败、有一项重试后才通过，都退出码 1 并写明原因；全对时退出码 0。整条工作流的结论由 GitHub 按各 job 的结果给出，`release-tag.yml` 只在结论为 success 时打标签。原定在开发分支上推一个故意失败的提交再撤回，考虑到这个 PR 店主随时可能合并，改成上面的本机验证。

## 6. 按改动与风险挑测试（店主 2026-11-20，现行做法）

店主 2026-11-20：CI 太长（一次 18 分钟上下，最慢的是门店电脑 m–z 那组浏览器验收 16 分钟、集成测试 10 分钟）；每次开发结束的测试也要按改动来，不能次次全量，也不能漏关键测试；对数据层要有风险概念。开发会话、测试会话、Codex、Gemini 与 CI 现在用**同一份测试计划**（`scripts/test-plan.mjs`），谁来测，挑出来的关键用例都一样。

### 6.1 参照了哪些开源项目、拿了什么

按 GitHub 星标（2026-11-20 查）挑了做大型、长期项目测试与 CI 的几类代表，只拿思路，不引新依赖：

| 项目                                                                                                                                   | 星标             | 拿了什么                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| [nrwl/nx](https://github.com/nrwl/nx)（affected）                                                                                      | 2.9 万           | 按依赖图算「受影响的」，只跑受影响的测试 → 顺着导入关系找（6.2 第 3 条）                           |
| [vercel/turborepo](https://github.com/vercel/turborepo)                                                                                | 3.1 万           | 拿不准就当受影响；配置改了全部重跑 → 测试与 CI 本身、依赖、配置都算高风险                          |
| [bazelbuild/bazel](https://github.com/bazelbuild/bazel)                                                                                | 2.6 万           | 测试按大小分档、按记录的用时分片 → 秒级 / 集成 / 浏览器三档，按 `scripts/ci/timings.json` 均匀分组 |
| [tarpas/pytest-testmon](https://github.com/tarpas/pytest-testmon)                                                                      | 1 千             | 按实际执行到的代码选测试；静态导入比实际执行宽 → 只认三层以内的导入（6.2 第 3 条）                 |
| [microsoft/playwright](https://github.com/microsoft/playwright)、[vitest-dev/vitest](https://github.com/vitest-dev/vitest)             | 10 万、1.7 万    | 分片跑、json 报告合并核对 → 两个汇总 job 核对「一项不少」                                          |
| [dorny/paths-filter](https://github.com/dorny/paths-filter)                                                                            | 3.4 千           | 按改到的路径决定跑哪些 job → 演示数据、升级、员工食堂三个 job 按计划跑                             |
| [sbdchd/squawk](https://github.com/sbdchd/squawk)、[ankane/strong_migrations](https://github.com/ankane/strong_migrations)             | 1.3 千、4.5 千   | 迁移里删数据、改类型、改名、加 NOT NULL 要先说明 → `scripts/check-migrations.mjs`（6.4）           |
| Google TAP、Chromium CQ（大公司做法，没有开源仓库）                                                                                    | —                | 提交前按影响挑、合并后全量，全量没过先修主干 → main 每次合并全量（6.3）                            |
| [openai/codex](https://github.com/openai/codex)、[anthropics/claude-code](https://github.com/anthropics/claude-code)（AGENTS.md 约定） | 13.6 万、15.6 万 | 给 AI 的规则写成可执行的检查和一条命令，不靠记 → `npm run test:plan` 一条命令给出计划与要跑的命令  |

开发中可以用 `node scripts/yuzu.mjs test --changed --list` 先看改动直接涉及哪些单元和集成文件，去掉 `--list` 即可执行。选择顺序为直接改动、导入关系、模块名和业务清单，每个文件只运行一次。默认从与 `origin/main` 的共同祖先起算，加 `--base=HEAD` 则只查本地未提交的改动。此处不展开高风险全量，也不含浏览器。没有匹配时执行命令会报错。写完一块、提交 PR 和发版仍按本节的正式计划运行。

### 6.2 怎么挑（`scripts/test-plan.mjs`，规则在 `scripts/test-plan.config.mjs`）

测试计划、可靠性清单和审查分级共用 `scripts/ci/changes.mjs`。给定两个提交时从分叉点比较，本机未给 `--head` 时加上暂存、未暂存和未跟踪的文件。一次读取变更路径、行数与补丁，移动文件按删除与新增两端检查。读取失败会停止，不发出空计划。计划摘要还会标明顾客小程序专属路径和第三方 OCR 资源。遇到主线禁改文件，推送前对照 `AGENTS.md` 核对归属，保留其他工作线已有改动。

1. **只改文档**（`docs/`、`brand/`、`*.md`）：不跑集成测试与浏览器验收；静态检查与秒级用例照跑。**只改小程序包**（`miniprogram/`）：只跑「小程序」job。
2. **高风险，全量**：资金与账本（钱包、前台收银、交班、日结、金额、扣款规则）、加锁与幂等、权限与登录、迁移与数据库连接、演示数据与运维命令、登记处与应用启动，以及**测试与 CI 本身**（公共准备、配置、依赖、`.github/`、这几个脚本）。清单见 `HIGH_RISK`，与 `AGENTS.md` 的高风险目录一致并更宽。**认不出归属的文件也按全量**。
3. **一般代码**：
   - 顺着「谁引了我」往上找三层（用例 → 模块 → 模块 → 改到的文件），不经过登记处与入口（`HUBS`：`app.ts`、`App.tsx`、`tests/helpers.ts`、演示数据等，它们引了几乎所有模块）；用例引到其中任何一个就跑。
   - 改到的文件和直接引它的文件给出模块名（目录名、文件名、去掉 `-v8117` 这类后缀、连字符的第一段），文件名对得上的集成测试与浏览器用例都跑；对不上名字的在 `AREAS` 里补（第 4 节那张对照表已经搬进去了）。
   - 另加**每次都跑的核心回归**：`acceptance`、`concurrency`、`checkout`、`op-fences-constraint`、`wallet-abandon`、`migrations-list`，浏览器的完整收银流程 `flows`（门店电脑）；改了页面（`src/client/`）再加三台目标设备的布局 `target-devices` 与五个尺寸的视口冒烟 `viewports`（跨页面的用例，按文件名对不上）。
4. **数据写入**：改动的行里有 `INSERT`、`UPDATE … SET`、`DELETE`、`ON CONFLICT`、`FOR UPDATE / SHARE`、开事务这类写法的服务端文件，风险记「数据写入」，计划里单列，另跑数据一致性的几组（`concurrency`、`acceptance`、`op-fences-constraint`、`recon`）。浏览器验收的每一组跑完都照旧再跑 `cli check`（会员、营业口径、库存、前台全部 ✓）。
5. **拿不准就扩大**：改了服务端代码却一条集成测试都没对上 → 集成测试全量；改了页面却一条浏览器用例都没对上 → 浏览器验收全量；挑出来的超过六成 → 那一样全量；改到的模块太多（超过 25 个）→ 整个计划全量（`mode`、`full` 与升级、演示、食堂、小程序 job 一起，2026-12-11 起；原来只把集成测试与浏览器验收设成全部，计划却写「按改动挑选」）。
6. 秒级一档（不要数据库的用例）每次都全跑，在「静态检查」job 里，8 秒。

用全部 954 个源文件逐个试过：改其中任一个，64 个是高风险（全量），36 个影响面太广（全量），12 个某一样拿不准扩成全量，其余 842 个（88%）按改动挑选。

### 6.3 CI 怎么跑（`.github/workflows/ci.yml`）

```
测试计划（30 秒）──┬─ 集成测试 1..4 组（按用时均匀分，每组 4 个进程）──┐
                   ├─ 浏览器验收：门店电脑 1..6 组、其余尺寸 1..2 组 ───┼─ 两个汇总 job：计划里的一项不少、没有失败
                   └─ 演示数据 / 升级 / 员工食堂（按计划跑或跳过）       │
静态检查 · 秒级用例 · 构建（不等计划，一开始就跑）────────────────────────┴─ CI 结论（写明全量还是按改动挑选）
```

- **main 上每次合并都全量**（push 事件）：版本标签只打在全量通过的提交上（`release-tag.yml` 看整条工作流的结论，没改）。
- **合并列车的候选提交也全量**（2026-12-10，[`MERGE_FLOW.md`](MERGE_FLOW.md) 第 3.2 节）：列车把一班 PR 在最新 `main` 上合好、加上版本号提交，推到 `train/<编号>`，用 `workflow_dispatch` 带 `train_base`（编组时 `main` 的完整 SHA）派发到 `ci.yml`。`plan` 先核对候选提交（`scripts/ci/merge-train.mjs check-candidate`：`train/` 分支、起点在 `main` 的第一父历史上、中间全是列车写的提交），「这次改了什么」从 `train_base` 比起（候选提交是几个合并提交摞起来的，`HEAD^1` 只是最后一个）。通过以后 `main` 快进到这个提交、标签打在它上面，所以这一次运行既是「合并后的全量」也是「标签同提交的全量」（事件 `workflow_dispatch`、`head_sha` 等于标签解引用、「CI 结论（全量）」成功），到站以后不再重复跑；列车用工作流令牌推 `main`，不触发推送后的全量与 `release-tag.yml`。
- **PR 按风险挑**。要全量：PR 加 `ci:full` 标签（加标签后再推一个提交，或在 Actions 里重跑），或提交信息里写 `[ci full]`。
- **浏览器覆盖**。全量报告分别列尺寸执行数和用例数。某条用例允许只在门店电脑尺寸执行，但至少要有一个尺寸首次通过。按文件和完整标题路径（各层分组、用例名）合并不同尺寸。各机器报告的行列可能不同，仅供定位。同一行生成的不同场景分别核对，同一尺寸重复报告同一用例会失败。在本机用 `npm run verify -- --spec e2e/frontline-tablet.spec.ts` 等单独复现，注意看跳过数。验券对账只在当前页面模拟平台状态和第一次读取失败，重试必须从合成库读取成功。地址搜索只对含对应文件的合成库应用启用模拟，命令行、真实部署与 `--serve` 不继承。
- **分组**：按 `scripts/ci/timings.json` 里上次的用时，最长的先放、放进最空的一组（LPT）。全量时集成测试 4 组；浏览器验收 8.3.6 起分成通道、两条一台机器（第 7 节，全量 18 条通道、9 台机器；原来 8 组）。用时只影响分得匀不匀，不影响跑不跑。
- **一项不少**：`scripts/ci/vitest-summary.mjs` 核对计划里的每个集成测试文件都跑了、只跑了一次、没有失败；`scripts/ci/e2e-summary.mjs` 核对每组跑过的 = 这组参数下 `--list` 的数目，全量时各组的 `--list` 合起来 = 不拆分时的总数，没有失败也没有「重试后才通过」。两个汇总 job 沿用原来的检查名（「类型检查 · 集成测试 · 构建」「浏览器验收汇总（三组都跑完、用例一项不少、没有失败）」），分支保护不用改。
- **CI 结论**：最后一个 job，名字里写「全量」或「按改动挑选」；该跑的 job 都要通过，按计划不跑的才可以跳过。
- **main 的全量没过**：先修 main（下一个 PR 第一件事），别的 PR 先不合并。
- **数据库的锁表**：`migrate` 把要跑的迁移放在一个事务里，升级用例从旧库一次迁移到最新时锁住的表随迁移变多；一组里几个进程同时跑升级用例，默认的锁表（`max_locks_per_transaction` 64 × 连接数）不够用，报 `out of shared memory`（2026-11-22 PR #166 第一次碰到）。集成测试 job 开跑前把它调到 512 并重启数据库服务容器。本机用 `npm test` 并行跑碰到同样的报错时，在测试库上 `ALTER SYSTEM SET max_locks_per_transaction = 512` 后重启 PostgreSQL。

**实测**（PR #139 `0d57f18`，[运行记录 44793865685](https://github.com/Venture-VV/yuzu/actions/runs/44793865685)，改到 CI 本身所以是全量）：整次 CI **10 分 01 秒**（之前一次全量 18 分钟上下，[44742579704](https://github.com/Venture-VV/yuzu/actions/runs/44742579704)）。测试计划 33 秒；静态检查 · 秒级用例 · 构建 3 分 04 秒；集成测试 4 组 1 分 55 秒–2 分 11 秒（原来一个 job 里 `npm test` 10 分钟）；浏览器验收门店电脑 6 组 7 分 44 秒–8 分 37 秒、其余尺寸 2 组 6 分 54 秒 / 7 分 43 秒（原来最慢一组 16 分钟）；演示数据、升级、员工食堂与之前相同。重新分组后没有出现用例之间的先后依赖。按改动挑选的 PR 只跑挑出的那几组，例如只改菜品模块：集成测试 1 组、浏览器验收 3 组。

### 6.4 数据层的风险

| 层               | 怎么认                                             | 怎么测                                                |
| ---------------- | -------------------------------------------------- | ----------------------------------------------------- |
| 数据结构（迁移） | 改到 `src/server/migrations/`                      | 全量 + 从上一发布版本升级；`npm run check:migrations` |
| 资金与账本       | 钱包、前台收银、交班、日结、金额、扣款、幂等、作废 | 全量                                                  |
| 数据写入         | 改动的行里有写数据的语句（6.2 第 4 条）            | 挑选 + 数据一致性用例 + 每组浏览器验收后 `cli check`  |
| 只读与页面       | 其余                                               | 挑选                                                  |

**迁移的数据风险检查**（`npm run check:migrations`，CI 的静态检查 job 里跑；参照 squawk、strong_migrations）：

- 已有的迁移被改、删、改名：一律失败（迁移只增不改）。
- 新迁移里的高风险写法：删表删列或清空表、`UPDATE` / `DELETE` 没有 `WHERE`、改动账本与资金表的已有行（`ledger_entries`、`recharges`、`consumptions`、`reversals`、`checkout_payments` 等只许追加）、改列类型、改表名列名、已有列加 `NOT NULL`、重建「确认作废」或操作编号的类型约束却没有读出原表达式再追加。
- 确实要这样写的，在那一句前面写 `-- 风险已知：<为什么、怎么保证数据不丢不错>`，检查就过；写了的照样列进报告，验收时逐条核对。
- `node scripts/check-migrations.mjs --all` 把所有迁移过一遍（只报告）：历史上 50 处重建作废约束都在 111 号以前（那时还没有「读出原表达式再追加」的规则），之后按规则写的不会报。

### 6.5 各个 AI 怎么用

| 谁                          | 什么时候                     | 怎么做                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 主线开发会话                | 写完一块                     | `npm run test:quick`（秒级 + 计划挑出的集成测试）                                                                                                                                                                              |
| 主线开发会话                | 交 PR 前                     | 秒级（`lint`、`test:unit`）、`npm run test:quick` 和这次新写的用例（第 4 节，店主 2026-12-03 Z12）；全量门禁与浏览器全量交给 CI，高风险也一样。`npm run test:plan` 照旧看计划挑了什么                                          |
| 测试会话、Codex（主线验收） | 验收一个版本标签或 PR 的 SHA | `node scripts/test-plan.mjs --base <上一版本标签> --head <SHA>`：计划里的集成测试与浏览器用例必测；风险是「数据写入」或「高风险」的，另做 6.6 的数据核对；报告第二行写「测试计划：风险 X，方式 Y，挑出集成 N 个、浏览器 M 个」 |
| Gemini（小程序线）          | 交 PR 前                     | 小程序包：`cd miniprogram && npm run check`；改到 `src/server/modules/mp/` 等主线里的目录时同样看 `npm run test:plan`                                                                                                          |
| 小程序助手（Codex）         | 小程序线验收                 | 同测试会话，`--base` 用小程序线 PR 的目标分支                                                                                                                                                                                  |

计划只决定「至少测哪些」：验收时发现别处可能受影响，照样加测；`受阻未测` 照旧写明，不记通过。

2026-12-05 起（[`docs/VERIFICATION.md`](VERIFICATION.md)）：`npm run test:plan` 的输出末尾带这次改动命中的可靠性清单；开发会话推送后在后台跑 `npm run verify`（照这份计划挑离改动最近的几条浏览器用例在本机跑，约一分钟，不是门禁）；测试会话验收时用同样的 `--base` / `--head` 跑 `node scripts/reliability.mjs`，命中的条目是验收重点。

### 6.6 数据核对（风险是「数据写入」或「高风险」时，测试 AI 在独立演示库上做）

1. `node dist/server/cli.js check`：会员（含营业口径）、库存、前台全部 ✓。
2. 做计划里涉及的写操作前后各取一次 `node dist/server/cli.js fingerprint`：只读的操作前后指纹不变，写操作只改该改的。
3. 有迁移的：`--all` 之外，`npm run check:migrations -- --base <上一版本标签>` 列出的「已说明」逐条看说明是否成立；在上一版本的演示库上升级后跑一遍 1。
4. 钱包、收银、交班改过的：`node dist/server/cli.js daily-recon --out recon` 出对账包，看合计与 1 一致。

### 6.7 维护

- **更新用时表**。同步官方仓库的完整历史，选用当前 `main` 提交全量通过的 CI 编号（包括已合入的列车）。在独立工作树用 `node scripts/ci/shards.mjs refresh <编号>` 预览，核对提交和数量后加 `--write`，只提交 `scripts/ci/timings.json`。需要 GitHub CLI 和可读的计划、分组报告。旧提交只能预览，缺报告、重复、重试、统计不符或本地表有改动时不覆盖。已停用直接合并散落报告的 `update <目录>`。
- **只重跑失败的任务**（8.3.35 起）：各组交回的结果（`vitest-results-*`、`e2e-results-*`、`e2e-failure-*`）上传时先删掉这次运行里同名的旧件（`overwrite: true`），汇总读到的是重跑那一次的；之前重跑会留下两份同名的，汇总把旧的（失败的）盖到新的上面（v8.3.33 `main` 重跑，测试会话报）。同一个提交照旧只重跑一次。用时表从这样的运行里取时，每组取最后一次的。
- **补映射**：某个模块总被扩成全量，或挑漏了（main 全量才发现），在 `scripts/test-plan.config.mjs` 的 `AREAS` 里补一条；只许把规则加严或补全，不许为了快把高风险的挪出去。
- **新加用例**：照模块名起文件名（`tests/<模块>-….test.ts`、`e2e/<模块>-….spec.ts`）就会被挑上；新写纯计算的用例不要引 `tests/helpers.ts`，它就进秒级一档。
- 规则与脚本的用例：`tests/test-plan.test.ts`（不要数据库）。

## 7. CI 瘦身提速（8.3.6，店主 2026-12-01「CI 太慢」）

店主 2026-12-01：遍历系统，看 CI 哪里能提速，参照 GitHub 上适合纯 AI 写代码的工程的 CI 做法合理瘦身。原则照第 3 节：**不删任何一项验证、不把跳过算通过**，只省「等」；挑测试的规则（第 6 节）不动，PR 照旧按风险挑、main 每次合并全量。

### 7.1 改之前（实测）

看的是 2026-12-01 的三次运行：main 合并 #121 后的全量 [46557625676](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46557625676)、前端线 PR 的全量 [46610769008](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46610769008)、只改文档的 PR [46557691494](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46557691494)。

| 哪里慢             | 实测                                           | 原因                                                                                                                                                                                                     |
| ------------------ | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 整次全量           | 13 分–14.5 分                                  | 最长的浏览器验收那组决定                                                                                                                                                                                 |
| 浏览器验收（8 组） | 每组 8–11.5 分钟，其中 Playwright 8.4–9.6 分钟 | 一组一个库、一个应用、一个浏览器进程按顺序跑；本机实测这时机器只用到 1.5 个核左右（4 核），多半在等页面                                                                                                  |
| 每组的固定开销     | 约 1.5 分钟                                    | `playwright install --with-deps` 每次 apt 一遍系统库 21–55 秒（缓存按 `package-lock.json`，每发一版失效）；构建 22–26 秒，其中约 3/4 是预压缩（gzip + brotli 最高档，单线程逐个压）；灌演示数据 13–14 秒 |
| 排队               | 最多晚开 2 分 09 秒                            | GitHub 免费账号同时最多 20 个 job；一次全量 22 个 job，两个 PR 加 main 同时跑时浏览器验收要排队                                                                                                          |
| 静态检查           | 4 分 08–14 秒                                  | 类型检查 118 秒、排版检查 43 秒、构建 34 秒、秒级用例 17 秒；只改文档的 PR 它就是最长的                                                                                                                  |
| 分组不匀           | 估 385 秒的组实际 9–10 分钟                    | 用时表（`scripts/ci/timings.json`）11-20 以后没更新，用例多了，估得偏低约 1.3–1.5 倍                                                                                                                     |

### 7.2 参照了什么

| 参照                                                                                                                                                                                                                                                                                     | 拿了什么                                                                                                                                                        | 没拿什么、为什么                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Playwright 并行与分片](https://playwright.dev/docs/test-parallel)；按并行编号给每个进程一份独立数据（[每进程一个库的做法](https://qaskills.sh/blog/playwright-test-isolation-per-worker-database)）                                                                                     | 一台机器上同时跑几份互不相干的用例，各自一个库                                                                                                                  | 不用 Playwright 的多进程自动派活（谁先空谁拿，哪条用例落在哪个库上每次不一样，出问题复现不了）；改成测试计划定死每条通道跑哪些                                                                       |
| GitLab 在 CI 里关 PostgreSQL 的同步写盘（[gitlab-foss!27295](https://gitlab.com/gitlab-org/gitlab-foss/-/merge_requests/27295)）；[容器里的 PostgreSQL 提速](https://dev.to/miry/speeding-up-postgresql-in-containers-1eeg)                                                              | 一次性的 CI 库关 `fsync`、`synchronous_commit`、`full_page_writes`                                                                                              | 不放到门店、测试服、正式服                                                                                                                                                                           |
| TypeScript [`incremental`](https://www.typescriptlang.org/tsconfig/incremental.html)、Prettier `--cache`、`actions/cache`                                                                                                                                                                | 类型检查与排版只重查改到的，结论与全量一样                                                                                                                      | 不换编译器或排版工具（结果可能不一样）                                                                                                                                                               |
| [AI 代理时代的 CI](https://devops.com/fast-code-slow-feedback-fixing-ci-for-the-age-of-ai-agents)、[把 CI 当代理的循环](https://spin.atomicobject.com/using-ci-as-agent-loop/)、[分快慢两层反馈](https://lipingtababa.github.io/harness-engineering-playbook/en/chapters/05c2-cicd.html) | 代理是「改 → 等 CI → 改」，等多久就慢多久：先压冷启动（装依赖、装浏览器、构建）与最长的那组；快的一层（静态检查 + 按风险挑的用例）与全量一层（main）第 6 节已有 | 不加 AI 自己审 CI 的工作流（[GitHub Agentic Workflows](https://github.blog/ai-and-ml/automate-repository-tasks-with-github-agentic-workflows/) 还在预览）；不跳过、不隔离不稳定的用例（AGENTS 不许） |
| 没采用的                                                                                                                                                                                                                                                                                 | —                                                                                                                                                               | 更大的运行机、按分钟付费的第三方运行机（要花钱，店主没说）；自托管（店主 2026-11-05 试过嫌慢）；合并队列（主线是开发会话自己合并，PR 不多，现在用不上）                                              |

### 7.3 改了什么

1. **浏览器验收：一台机器同时跑 2 条通道**（`scripts/ci/e2e-lanes.mjs`）。测试计划先把用例分成「通道」（每条约 240 秒、只跑一个尺寸，门店电脑至多 12 条、其余尺寸每个至多 2 条），再两条一台放上机器（CI 的 job，按用时从长到短轮流放）。每条通道：同一个 PostgreSQL 服务里自己的库（第一条用 `yuzu_e2e`，第二条 `yuzu_e2e_l2`）→ 灌五块演示数据并 `cli check` → 自己的端口起应用 → `E2E_BASE_URL=… npx playwright test <这条的参数>` → 应用开着时再 `cli check`；两条的输出按行带通道编号，完整日志与应用日志在失败时上传。本机实测（4 核，与 GitHub 的运行机一样）：同样一份用例单独跑 394 秒，两条同时跑 454 秒（慢约 15%），三条同时跑 543 秒（慢约 38%）——用例里等页面的超时只有 10 秒，定每台 2 条（`scripts/test-plan.mjs` 的 `E2E_LAYOUT`）。全量现在是 18 条通道、9 台机器。两条通道同时灌演示数据时各自在一个事务里跑完全部迁移，默认的锁表（`max_locks_per_transaction` 64）不够两个一起用、报 `out of shared memory`（这个 PR 第一次跑 CI 就碰到；本机实验的库早先调过 512 没暴露），浏览器验收的数据库与集成测试一样调到 512。
2. **CI 的一次性数据库关掉同步写盘**（`.github/actions/ci-postgres`）：集成测试、浏览器验收、演示数据、升级、员工食堂五个 job 的服务容器都用；集成测试的那台同时照旧把锁表调到 512、重启一次。本机同一批 16 个集成测试文件：32–34 秒 → 26–27 秒。
3. **浏览器按版本缓存**（`.github/actions/chromium`）：只装无界面版（`--only-shell`，用例都是无界面跑的），缓存按 Playwright 的版本号（发版不再失效）。系统库与字体按 Playwright 自己的清单核对（`install-deps --dry-run`，与原来 `--with-deps` 装的是同一份），缺一个就照旧整套装——**字体不能省**：这个 PR 第二次跑 CI 时只看「浏览器打不打得开」、没装文泉驿等中文字体，按钮变窄（「洗护」41 像素），`e2e/ys-v8117.spec.ts` 的触屏热区检查就报了；本机装着这些字体，复现不出来。GitHub 的运行机缺的是 9 个字体包，头一次照旧 apt 装（`apt-get update` 每次现拉软件源，实测 36 秒到 288 秒不等），同时把这几个安装包按「Ubuntu 版本 + Playwright 版本」缓存下来（main 上存的各个 PR 都能用），之后直接 `dpkg -i`、再按清单核对一遍，对不上照旧 apt 装；apt 整次没装上隔 30、60 秒再试，一共三次。
4. **类型检查增量、排版检查按内容缓存**：`npm run check:code`、`npm run typecheck` 带 `--incremental`（记录在 `.cache/tsc/`），`npm run format`、`format:check` 带 `--cache --cache-strategy content`（`.cache/prettier/`）；CI 用 `actions/cache` 取最近的一份。本机：类型检查全量 147 秒，有记录时改一个普通模块 35 秒、没改 10 秒，改到 `src/shared/types.ts` 这种处处在用的文件自己退回全量；排版 53 秒 → 5 秒。故意加的没用到的变量、排乱的文件照样报出来。删掉 `.cache/` 就是全量。
5. **前端预压缩多线程并行**（`scripts/compress-assets.mjs`）：压出来的字节与原来一样（逐个文件比过摘要），本机 36 秒 → 10 秒；Docker 构建、本机 `npm run build` 也跟着快。
6. **浏览器验收汇总**：各条通道的 `--list` 同时跑（原来一条接一条）。
7. **用时表**按 main 最近一次全量（46557625676）的结果重新生成。

#### 多张 PR 同时跑时怎样排队

一张 PR 的集成或浏览器矩阵超过两组时，不同 PR 的同号任务共用一个 GitHub 并发组。集成用 `i1` 到 `i4`，浏览器用 `b1` 到 `b9`。同一张 PR 里的各组仍可同时启动。列车、主线、正式标签和最多两组的小矩阵用运行编号、尝试次数和任务编号独立排队。这样可减少大批 PR 同时抢机器，不能保证平台有空闲机器，也可能增加后到 PR 的等待。

按 [GitHub 并发队列规则](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idconcurrency) 使用 `queue: max`，每个并发组最多等 100 个任务，超出时平台会取消多出的任务，结果不齐不能合并。保留同分支新提交取代旧运行的规则。测试计划、分组内容、超时、数据库隔离和汇总核对不变。

### 7.4 一项不少（没变的）

- 每条通道交回自己的 Playwright json，「浏览器验收汇总」逐条核对跑过的 = 这条参数下 `--list` 的数目，全量时各条合起来 = 不拆分时的总数，没有失败、没有「重试后才通过」；一条通道只跑一个尺寸（参数是「尺寸 × 文件」的交叉，混着写会多跑或少跑）。
- 同机多通道 CI 在本机新建的空库 `yuzu_e2e` 灌一次五块演示数据，启动应用前整库复制到各个独立分库。单通道、非 CI、已有用户表或分库时仍逐库准备。每条通道保留独立的应用、端口和截图目录，验收前后各跑一次 `cli check`。
- 静态检查、秒级用例、构建、打包体积每次都跑；main 每次合并全量；版本标签只打在全量通过的提交上。缓存只跳过内容没变的文件，结论与不用缓存一样。
- job 名字里的「类型检查 · 集成测试 · 构建」「浏览器验收汇总（…）」「CI 结论（…）」不变。

### 7.5 本机复现某一条通道

```bash
node scripts/test-plan.mjs --ci --base <上一版本标签> --head <SHA>   # 写出 test-plan.json，CI 分组一行列出各条通道与机器
DATABASE_URL=postgres://yuzu:<密码>@127.0.0.1:5432/yuzu_e2e APP_ENV=development node scripts/ci/e2e-lanes.mjs test-plan.json b3   # 照 CI 跑第 3 台机器的两条通道
```

库要是新建的独立演示库（第二条通道的库没有就建）；只想跑其中一条时，照 `docs/COMMANDS.md` 浏览器用例那一节在新库上灌数据、起应用，`E2E_BASE_URL=… npx playwright test` 后面跟 `test-plan.json` 里 `shards.e2e` 那一条的 `args`。

### 7.6 实测（这个 PR 上的全量 CI）

改到 CI 本身，每一轮都是全量。改之前：main [46557625676](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46557625676)、前端线 PR [46610769008](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46610769008)；改之后：#123 `767475b` [46666092568](https://github.com/tiebanyinshi/yuzu-2.0/actions/runs/46666092568)。

|                            | 改之前                            | 改之后                                                                                                 |
| -------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **整次全量**               | **14 分 30 秒 / 13 分 05 秒**     | **8 分 29 秒**                                                                                         |
| 浏览器验收最慢的一台       | 10 分 43 秒 / 11 分 37 秒（8 组） | 6 分 58 秒（9 台、18 条通道）                                                                          |
| 浏览器验收每台开跑前的准备 | 约 1.5–2 分钟                     | 约 1 分钟（构建 13–17 秒，浏览器与字体 12–18 秒）                                                      |
| 集成测试 4 组              | 3 分 02 秒 – 5 分 39 秒           | 2 分 58 秒 – 3 分 17 秒                                                                                |
| 静态检查 · 秒级用例 · 构建 | 2 分 47 秒 – 4 分 14 秒           | 1 分 11 秒 – 1 分 26 秒（有缓存；第一次没有记录时 4 分 14 秒）                                         |
| 浏览器验收用例             | —                                 | 18 条合计跑过 1619 项 = 不拆分时 `--list` 的 1619 项（通过 771、按尺寸跳过 848、失败 0、重试后通过 0） |

这个 PR 上碰到、已经改掉的三件事（以后改 CI 时照着查）：

1. **两条通道同时迁移，锁表不够**（第一轮）：两条通道各自在一个事务里跑完全部迁移，默认 `max_locks_per_transaction` 64 报 `out of shared memory`；浏览器验收的库与集成测试一样调到 512。本机的库早先调过 512，本机实验没暴露。
2. **只看「浏览器打不打得开」会漏装中文字体**（第二轮）：按钮变窄，`e2e/ys-v8117.spec.ts` 的触屏热区检查报了；改成按 Playwright 的清单核对系统库与字体。本机装着这些字体，按通道二分 13 个文件都复现不了，靠失败现场的页面快照（多出一个「E2E」分类、「洗护」41 像素宽）和 apt 日志对出来的。
3. **apt 的软件源不稳**（第三、四轮，以及合并后 main 的第一轮）：同样 9 个字体包，一台 36 秒、一台 288 秒，还有几台 Azure 镜像取 5–8 MB 的大字体包失败、退到 `security.ubuntu.com` 又卡住放弃；改成缓存安装包、之后 `dpkg -i`。PR 上存的缓存 main 读不到，main 第一次跑照样要现装；缓存键原来带着每周都变的运行机镜像版本号，等于每周都要现装一次，合并后改成只按 Ubuntu 版本 + Playwright 版本，没命中时 apt 每个文件重试 5 次、整次再试三次（原来「security 源换 Azure」那一步对 `mirror+file:` 的镜像列表不起作用，去掉了）。

   完整命中安装包缓存后，即使本次还需补装依赖，也不用再下载一份同键缓存。未命中或只命中前缀时，额外下载最多等 60 秒，超时清理残包。安装依赖、核对字体与系统库、启动 Chromium 仍须通过。

### 7.7 维护

- **每台几条、每条多长**：`scripts/test-plan.mjs` 的 `E2E_LAYOUT`（`lanesPerJob`、`laneSeconds`、`storeLanes`、`otherLanes`）。两条同时跑出现不稳定（一条单独跑过、两条同时跑不过）时把 `lanesPerJob` 改成 1，就回到「一台一条」，分得比原来细，照样一项不少。
- **用时表**按第 6.7 节刷新。两条通道同时跑时，记录的用时可能偏长约 15%。只影响分组，所有计划内的用例仍须核对，条件跳过单列。
- 规则与脚本的用例：`tests/test-plan.test.ts`（通道与机器的分法、各通道的库名与端口）。

## 8. 随改动强度变、以瘦身为主（店主 2026-12-02）

审查档位、名额与「测试的评价与瘦身」写在 [`docs/REVIEW.md`](REVIEW.md)（第 3、6、8 节），这里只列和 CI 有关的几条：

- 测试计划 job 同时算**审查档位**（`scripts/review-tier.mjs`：快审 / 标准 / 深审），写进摘要；PR 上的「审查名额」评论由 `.github/workflows/review-budget.yml` 维护（只读接口、脚本从 main 取、只报告不拦）。
- **员工小程序包**（`staff-miniprogram/`）与顾客小程序包一样只跑自己的 job（原来认不出归属，按全量跑）；`.claude/`、`.gemini/` 的 AI 说明与 PR 模板按文档处理；两个小程序 job 只在改到自己的包或共用类型（`src/shared/`）时跑，全量时照跑（`scripts/test-plan.config.mjs` 的 `PACKAGE_JOBS`）。
- 归类规则（`classifyFile`、`hasDataWrite`）搬到不要依赖的 `scripts/plan-rules.mjs`，测试计划与审查档位共用；`scripts/test-plan.mjs` 照旧导出。
- 静态检查 job 末尾跑 `npm run test:health`（`scripts/test-health.mjs`）：最慢的用例、到期的「重点观察」、以版本号命名的用例、用时表该更新的文件，**只报告不拦**；测试会话每次发版后看一眼，可删可并的在下一版做。要设开关才收的浏览器用例（演示数据场景块、原路退回，`playwright.config.ts` 的 `testIgnore`）不进平时的浏览器验收，不算「没有用时记录」。
- 规则与脚本的用例：`tests/review-tier.test.ts`、`tests/test-health.test.ts`（不要数据库）。

### 8.1 升级用例的旧库快照（测试瘦身，测试会话建议「先看 upgrade-v8017 的夹具能否复用」）

- 升级用例（`tests/upgrade-*.test.ts`）每条都要先建一个旧版本的库（执行几十到三百个旧迁移，本机 1–3.5 秒，CI 上几个进程同时建会慢几倍），再用 `migrate` 升到最新。原来有 17 个文件各写一份「逐个执行、逐个登记」的循环，现在都用 `tests/helpers.ts` 的 `schemaBefore` / `schemaWhere`（相邻的普通迁移合成一次执行，和 `migrate` 一样）；执行哪些迁移、顺序都和原来一样（逐个文件核对过）。
- 同一个文件里两条以上用例从同一个旧库开始时（8 个文件：`rename-yuzu` 8 次、`ticket-extension-defaults` 6 次，其余各 2 次），套 `oldSchema(sql, key, build)`（`tests/test-db.ts` 的 `restoreOldSchema`）：第一次在快照库（进程的库名加 `_old`）里建，以后每条用例把进程的库换成快照的整库复制（`CREATE DATABASE … TEMPLATE`，本机约 0.2 秒）。复制出来的库和重新建的一样，之后照旧用 `migrate` 按生产的方式升级，升级的边界和断言都没变。换库要断开连接：`oldSchema` 关掉传进来的 `sql`、返回新连上的，调用方换成它；只建一次的文件不套（多建一个快照反而慢）。不并行（`TEST_WORKERS=1`）时照旧每次重建。
- 本机实测（4 进程，28 个升级用例文件 63 条）：墙钟 86 → 67 秒，各文件用时合计 253 → 172 秒；`rename-yuzu` 42.5 → 16.2、`ticket-extension-defaults` 36.7 → 21.0、`v8017` 9.7 → 3.4。剩下的大头是 `migrate` 本身（从很早的版本一路升到最新），那是升级用例要验的，不省。
- 用时表照第 6.7 节从 `main` 最近一次全量 CI 的结果更新（缺用时的 5 个文件补上）。
- CI 上（tiebanyinshi/yuzu-2.0#192 的全量，4 进程共用一个数据库、互相抢）：升级用例合计 556 → 436 秒，比本机省得少；`rename-yuzu` 第一条要建快照，20 秒，其中有一段是清空模式时排队等别的进程删表。快照库是新建的空库，清空时不用排队（`resetPublicSchema` 先看模式里有没有东西，空的直接删）。各组墙钟没怎么变（最慢一组 5:25 → 5:22），因为分组用的用时表是改之前的；`main` 下一次全量以后按新用时重分。

### 8.2 两份迁移共用一次升级（8.3.62，测试会话建议「upgrade-ticket-extension-defaults 与 upgrade-r1 共用旧库准备」）

- 剩下的大头是 `migrate` 从旧版本一路升到最新（8.1 节）。两份迁移各自的旧数据互不相干时，可以放进同一次升级：从早那份迁移之前的旧库开始，写入它要核对的旧数据，用 `tests/helpers.ts` 的 `migrateBefore(sql, 晚那份)` 照 `migrate` 的做法升到晚那份之前（只给 `migrate` 看那之前的迁移文件），写入晚那份要核对的旧数据，再 `migrate` 升到最新。两份旧数据照旧从各自的旧版本升到最新，两段应用的迁移接起来等于 `migrationsFrom(早那份)`，升级的边界和断言都不变。
- 这一版合了迁移 017（`upgrade-r1`，3 次升级）与 047（原 `upgrade-ticket-extension-defaults`，6 次）：两边的场景按「旧默认、没人动过」「手动调过、改过」「没有设置过、没导入」配成 3 次升级，每次在 `beforeAll` 里升级、各份迁移的断言各写一条用例；原来「没导入清单的库一条权益都没有」改成「库里只有 QY-041，升级后也只有它」。合到 `tests/upgrade-r1.test.ts`，删掉原文件。本机 2 个文件约 35 秒 → 1 个文件 19 秒。
- 能合的条件：两份迁移写的表、设置互不相干，晚那份的旧数据要的表在早那份之后、晚那份之前已经有了。同一份迁移的互斥场景（同一项设置、同一条权益的不同版本）照旧各升各的。

### 8.3 2026-12-05 无损提速与排队止血（不删任何验证项）

多条开发线并行后，GitHub 托管 20 并发硬上限在高峰期打满（单次全量占 19/20 并发、约 85 分钟机器时长），叠加每次发版修改 `package.json` / `package-lock.json` 版本号造成假全量与 10 GiB `npm` 缓存抖动。本轮做了 6 项零覆盖率损失的优化：

1. **按依赖摘要缓存 `npm`（`.github/actions/npm-ci` + `scripts/ci/lockfile-hash.mjs`）**：剥离 `package-lock.json` 顶层 `version` 与 `packages[""].version` 后算 SHA-256（解析失败回退原文哈希），只改版本号发版时继续复用同一份 `~/.npm` 缓存，避免每版复制 ~150–180 MiB 顶满 10 GiB 配额而挤掉 Playwright 浏览器与字体缓存；`npm ci` 加上 `--prefer-offline --no-audit --no-fund`（`static` job 照旧独立跑 `npm audit --omit=dev --audit-level=high`）。
2. **测试计划豁免纯版本号改动（`scripts/plan-rules.mjs` `isVersionOnlyPackageChange`、`scripts/test-plan.mjs`）**：对 `package.json` 与 `package-lock.json` 用 `JSON.parse` 剥离根版本号后做严格递归深度相等比对；仅改版本号时不触发高风险全量（`tests/version-source.test.ts` 照旧在 `static` 秒级用例每次必跑），任何依赖、脚本、配置改动、缺文件或解析失败一律 fail-closed 保持高风险全量；`main` 每次合并照旧全量。
3. **浏览器验收汇总复用 `plan` 阶段 `--list`（`scripts/ci/e2e-summary.mjs`）**：`plan` 写出 `e2e.expectedCounts`（`total`、`byUnit`、`byLane`、`laneUnits`），`e2e-summary` 不再重装 `npm ci` 和重跑 19 次 `playwright test --list`，同时增强为逐通道校验 `suites` 树里的每个 `尺寸|文件` 与用例数（防漏跑、错配、跨通道重复）；旧版 `test-plan.json` 缺少 `expectedCounts` 时自动回退到逐条 `--list`。
4. **E2E 通道蛇形均衡配对（`scripts/test-plan.mjs` `laneJobs`）**：按用时从长到短偶数轮正序、奇数轮倒序分配机器，最重通道优先配最轻通道（如 `手机`、`小屏电脑`）或独占一台，减少 4 核 CPU 争抢。
5. **回环测试跳过多余 Brotli-11 预压缩、`upgrade` 仅编服务端**：`static` job 照旧执行完整 `npm run build`（含 `compress-assets.mjs`、`check-ocr-assets.mjs`）与 `check:bundle`；`e2e`、`demo`、`canteen` 仅在本机回环跑测试，改为 `npx vite build && npm run build:server`；`upgrade` 不启动浏览器，改为 `npm run build:server`（旧 tag 缺该脚本时自动回退 `npm run build`）。
6. **用时表刷新（`scripts/ci/timings.json`）**：按 `main` 最近一次绿灯全量 CI（run `47559176821`，v8.3.84）更新，补齐缺失的新用例文件并均衡集成测试与浏览器验收分片。

### 8.4 2026-12-06 流程级减负三项（店主拍板）

为彻底压低高峰期 20 并发排队（消除版本号撞号顺延重跑、草稿中间态取消浪费与纯后端重复跑平板布局），经店主确认落地三项策略，`main` 每次合并仍坚持 **100% 全量门禁**（全部集成测试 + 全部 5 套浏览器尺寸 + 演示数据 + 升级 + 食堂）：

1. **版本号合并后自动递增（`.github/workflows/release-tag.yml` + `scripts/ci/next-release.mjs`）**：日常 PR 不再手动改 `package.json` / `package-lock.json` 版本号。`main` 全量 CI 通过后：若 PR 已主动改为尚未打标的新版本（如中版本 `8.4.0` 或在途旧 PR）则直接打标；否则检查距上一标签的改动，仅当包含可部署改动（`src/**`、`Dockerfile`、`compose*.yaml`、运维/构建脚本、非纯版本号依赖改动，或 `[release]`；跳过纯文档、发版记录、小程序包、纯测试与 CI，或 `[skip release]`）且 `SHA == origin/main` 时，自动提交 `chore(release): vX.Y.(Z+1) [skip ci]` 并 `git push --atomic` 原子推送 `main` 与标签（`GITHUB_TOKEN` + `[skip ci]` 双重防递归触发 CI；推送瞬间若 `origin/main` 已前进则原子退让，不留孤儿标签）。
   - 自动递增提交原子推送成功后，版本标签工作流用仓库令牌按该标签派发 CI，输入标签解引用后的完整 SHA。正式标签 CI 运行全量，按 Actions 的 CI 工作流、触发事件 `workflow_dispatch`、`head_sha` 等于标签解引用和「CI 结论」成功核对。父提交全量只证明发版输入；派发失败会让版本标签工作流报错，可在 CI 对应该正式标签用原 SHA 补跑。标签 CI 完成不触发再次递增。
2. **Draft PR 分级（`.github/workflows/ci.yml` + `scripts/test-plan.mjs`）**：`pull_request.types` 增加 `ready_for_review`（不加 `labeled` 避免打线标签取消运行中的 CI）。草稿 PR 有代码改动时仅跑 `static` + 核心集成回归（`ALWAYS.integration`，6 个文件，1 组）+ 门店电脑完整收银流程（`e2e/flows.spec.ts`，1 通道），跳过 `upgrade`/`demo`/`canteen`，结论标为 `CI 结论（草稿快检）`（单次仅占 ~3 并发 / ~5 分钟机器时长）；标为 `Ready for review` 后自动跑完整计划；合并前必须等非草稿 CI 全绿。草稿阶段如需提前全量，照旧加 `ci:full` 标签或提交信息写 `[ci full]`。
3. **纯后端 PR 跳过平板两套尺寸（`scripts/test-plan.mjs` + `scripts/ci/e2e-summary.mjs`）**：非 `forceFull` 的 PR 若未触碰 `src/client/**`、`src/shared/**`、`e2e/**`、Playwright/Vite/样式配置、非纯版本号依赖、CI/测试计划或未识别文件，自动跳过 `平板横屏` 与 `平板竖屏`（保留 `门店电脑`、`小屏电脑`、`手机` 全部计划用例，少开 2 台 E2E 机器 / 省约 25% E2E 算力），`e2e.all` 置为 `false` 并在 `e2e.skippedProjects` 与摘要中显式记录，仍由 `e2e-summary` 逐单元严格核对；合并 `main` 或带 `ci:full` 时照跑全部 5 套尺寸。

### 8.5 以后再压时长（可选，不排期）

来源 #666（2026-12-24 从 #977 搬来）。前提照第 7.4 节：场景、尺寸、自检一项不少，不靠重试、多跳过或加超时换时间。先做第 3 条分段计时，再决定动哪里。

1. **本机全量**：`node scripts/yuzu.mjs test --all` 在 8.5.0 是 412.70 秒（Apple Silicon，6 路，不含浏览器）。最初目标是 8.4.187 的四分之一，约 332 秒；起点 1,328.23 秒是用 `npm run test:quick -- --isolated` 测的，重测时先统一命令和机器。
2. **合并列车的全量**：2026-12-22 至 12-24 最近十几趟成功的，整趟中位约 13 分钟；每趟最慢的浏览器任务中位约 600 秒，最慢的集成任务约 570 秒。瓶颈是单个任务的执行时间，不只是排队，加机器压不下去。
3. **分段计时（先做这条）**：同一提交上把浏览器和集成任务拆成准备模板、复制、灌数据、起服务、跑用例、自检、清理分别计时，跑多轮记中位数、高分位和总机器分钟，排队和执行分开。现在浏览器任务只报总分钟数（`scripts/ci/e2e-lanes.mjs`）。
4. **浏览器通道复用模板库**：先灌好一份只读模板库，每条通道从它各复制一份，不再各灌一遍。前提是先证明尺寸之间、进程之间没有共享可写数据，每条通道照旧自检。8.3.6 时灌一遍只要 13–14 秒，先看第 3 条的数值不值得做。
5. **集成测试的大头**：量一遍旧库升级用例（第 8.1 节上次 CI 合计 436 秒）和本机全量各批之间重复启动（`scripts/workspace/lab.mjs` 的 `labBatches`）各占多少，CI 与本机分开记，再决定优化哪个。
