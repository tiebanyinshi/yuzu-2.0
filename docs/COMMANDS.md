# 常用命令

每天用的几条在 `AGENTS.md`「快测、门禁与高风险目录」；这里是全部。命令行都是从 `AGENTS.md` 原样搬来的（工程治理一期，`docs/GOVERNANCE.md`），只分了组。新命令加在这里对应的一组。
演示数据的固定预期结果在 `src/server/demo/*-expected.json`。

源码检出后运行 `node --import tsx src/server/cli.ts --help` 查看运维命令。构建后用 `node dist/server/cli.js --help`。例如 `node dist/server/cli.js demo-reset --help` 只显示参数和限制，不读环境配置、不连库，也不执行重建。

新增命令时先在 `src/server/cli/arguments.ts` 写用法。需要数据库的命令在 `cli/database.ts` 登记，按职责在 `store`、`prepare`、`demo`、`imports`、`blobs` 或 `reports` 模块实现。入口统一处理门店选择和关闭连接。离线命令从 `src/server/cli.ts` 进入，不加载数据库处理模块。改好运行 `node scripts/yuzu.mjs test tests/cli-help.test.ts tests/test-plan.test.ts`。

## 1. 检查、构建与测试

```bash
npm run typecheck && npm run build          # 类型检查与构建
npm run lint                               # 工程治理二期（CI 跑，一秒内）：oxlint 查会出错的写法（缺 key、多余的非空断言、没用到的表达式……），配置 .oxlintrc.json；能自动改的 npx oxlint --fix；小程序线的目录不查
npm run check:bundle                       # 工程治理二期（CI 跑，要先 npm run build）：首屏主包不超过上限（scripts/governance-baseline.json 的 entryChunkMaxKb）
npm run check:code                         # 8.1.3 代码整洁检查（CI 跑）：没用到的导入与变量、事务里没等结果的查询、只用到类型的导入写成 import type；小程序线的目录不查
node scripts/check-data-consumers.mjs --show service_items   # 改价格、名称、上下架以前先看：这张表谁写、谁读、写完刷哪里（docs/DATA_CONSUMERS.md）；不带参数就是 check:code 第 13–15 条
npm run check:docs                         # 工程治理一期（docs/GOVERNANCE.md，CI 跑）：AGENTS.md 的体积预算、指不到文件的相对链接、引用了不存在的文档、docs/README.md 的索引、开发约定小节；加了文档跑 npm run check:docs -- --fix 重新生成索引
npm run check:gov                          # 工程治理一期（CI 跑，约 5 秒）：治理基线 scripts/governance-baseline.json，只许持平或下降——分层、页面里的十六进制颜色与手写字号、超过 1,500 行的文件、没人引用的导出（knip）、重复率（jscpd）；清掉一批后 -- --update 收紧
npm run format                             # 8.1.3 排版（Prettier 固定版本，.prettierrc.json）；提交前跑一次，CI 跑 npm run format:check；小程序线的目录、迁移、静态资源不排（.prettierignore）
npm run test:unit                          # 工程治理三期：秒级一档，只跑不要数据库的用例（按导入关系自动认，-- --list 看是哪些）；不用起数据库
npm run test:plan                          # 2026-11-20：测试计划，这次改了什么、风险多高、该跑哪些、本机照着跑的命令（与 CI 同一份；--base <标签> --head <SHA> 给验收用；docs/TESTING.md 第 6 节）
npm run verify                             # 2026-12-05：把改动跑起来看（docs/VERIFICATION.md 第 2 节）：一次性演示库 + 应用 + 离改动最近的几条浏览器用例（门店电脑），约一分钟，最后一行贴进 PR 说明；-- --plan 只看会跑哪些，-- --spec e2e/<文件>.spec.ts 指定，-- --serve 只起应用留着自己点，-- --trace 打开追踪；只连本机的 PostgreSQL，不是门禁
DATABASE_URL=<库> node scripts/load-test.mjs --base http://127.0.0.1:<端口>   # 压测 1000 人同时在线（docs/CAPACITY.md）：先 npm run verify -- --serve；没被拒、没出错、95% 在 1 秒内才算达标；只连本机
npx tsx e2e/flow-probe/run.ts --base http://127.0.0.1:<端口>   # 2026-12-13 进化线 S2：新员工视角的流程场景探针（前台、餐饮、技师、客房、库存采购、后台配置共 22 个，三台设备尺寸；docs/EVOLUTION.md 第 16 节）；先 npm run verify -- --serve 起一次性演示库，只连本机、开跑前核对实例是一次性演示库（env=development、instance=dev）、会写数据；不是用例、不进 CI
npm run evolve:req-probe [-- --push | --setup | --inject '编号|原文']   # 进化线 E15 需求探针：读飞书需求文档逐条对照代码、用例、剧本、文档，--push 写进飞书多维表格「柚子问题登记（进化线）」；要 FEISHU_APP_ID / FEISHU_APP_SECRET（docs/EVOLUTION.md 第 17 节）
npm run evolve:pending [-- --push]   # 进化线 E12 待确认收口：PENDING_DECISIONS 与开着的 Issue 里等店主定的汇成一张表、按影响开业排（阻断 / 影响 / 不影响），--push 写进飞书「柚子问题登记 · 待确认」，能每天重跑（docs/EVOLUTION.md 第 18 节）
npm run check:reliability                  # 2026-12-05：可靠性清单（docs/VERIFICATION.md 第 3 节）：这次改动命中哪几条、各要核对什么（test:plan 的输出末尾也带）；--base <标签> --head <SHA> 看两个提交之间，-- --all 看整份清单与来源；只列出来，不拦
npm run scorecard                          # 2026-12-05：验证记分卡（docs/VERIFICATION.md 第 9 节）：main 的 CI 一次过率、哪条用例靠重跑才过、合进 main 才红的台账记了没有、没等 CI 出结论就合并的、哪个工作流自己坏了，末尾列「该做的事」；-- --quick 只看 main 与工作流（几十秒），-- --days 14，-- --json；要 gh 登录；只读、不拦
npm run test:quick                         # 快测：秒级一档 + 测试计划挑出的集成测试（高风险就是全量；-- --list 先看会跑哪些）
npm run check:migrations                   # 2026-11-20：新迁移的数据风险（删数据、改账本、改类型、改名、加 NOT NULL、重建作废约束要写「-- 风险已知：」；已有迁移不许改）
npm test                                   # TEST_DATABASE_URL 指向独立测试库；按文件并行，另建 <库名>_w1…、<库名>_tpl（要建库权限；TEST_WORKERS=1 回到单库串行）
E2E_BASE_URL=http://127.0.0.1:<端口> npm run e2e   # 1440×900 / 1024×768 / 820×1180，另有 1280×720 与手机只跑视口冒烟（CI 按用时分成通道、一台机器同时跑两条，见 docs/TESTING.md 第 6、7 节）
DATABASE_URL=… APP_ENV=development node scripts/ci/e2e-lanes.mjs test-plan.json b3   # 8.3.6 照 CI 跑某一台机器的两条通道（各自新库、灌数据、起应用、跑完自检；test-plan.json 由 node scripts/test-plan.mjs --ci 写出，docs/TESTING.md 第 7.5 节）
```

## 2. 数据库与演示数据

```bash
node dist/server/cli.js migrate            # 应用启动时也会自动执行
node dist/server/cli.js seed-demo          # 会员与项目
node dist/server/cli.js seed-inventory-demo
node dist/server/cli.js seed-frontdesk-demo
node dist/server/cli.js seed-billing-demo  # 结账、反结账与交班（建在前台演示数据上）
node dist/server/cli.js seed-legacy-demo   # 8–10 月旧账的合成样例导入只读表（不进正式账）
node dist/server/cli.js seed-cs-reviews-demo  # 差评评查的 22 条样例与客服、负责人演示账号（docs/CS_REVIEWS.md 第 6 节）
                                           # 营业日切换后 5 个半小时内执行时，结账演示把开班到交班压进当天（v0.7.25，不再跨营业日）；两条都加 --previous-day 整体放到前一个营业日
node dist/server/cli.js demo-prepare       # 一条命令准备演示库（v0.7.18）：上面五块 + 场景块（客房、技师与钟房、餐饮与厨房、空间台账与底图、实时位置，v0.7.19 起加派对房使用单与对客导览）+ 会员体系块（v0.7.24：到期提醒、补充期、降档的演示会员与本店权益；v0.7.25：包房折扣、邀请人与体验中的会员），
                                           # 已有的跳过、不改已有记录，场景块有冲突时一条不写并列出；最后自带 check 与 demo-check
node dist/server/cli.js demo-check         # 核对演示库（只读）：check、五块都在、场景块与 src/server/demo/showcase-expected.json 一致
node dist/server/cli.js demo-reset --confirm <库名>   # 只在独立演示库（development，实例不是 prod/shadow/test）：先备份核验，再清库从零准备（先停应用；应用开着时拒绝）
node dist/server/cli.js check              # 会员（含营业口径）、库存、前台自检，全部 ✓ 才算一致
node dist/server/cli.js probe-report [--hours 24] [--json]   # 操作与配置探针的汇总（只读快照，每句 20 秒超时；进化线 E18，docs/EVOLUTION.md 第 15 节）
node dist/server/cli.js fingerprint [--expect 摘要] [--algorithm 算法]   # 数据指纹（只读，S3 起默认 rows-md5-sorted-v2，旧备份支持 rows-md5-sorted-v1）；--expect 不一致退出码为 1
node dist/server/cli.js blob-check [--verify]   # 附件存到库外（QM14）：全局与分安全域开关、专用卷能不能写、各模块（training / oa / erp / govflow / payroll / design / media，共 9 张表）库内/库外份数、GC 开关与隔离区概况；--verify 逐个核对在线库外对象（docs/BLOB_OFFLOAD.md 第 4.5、4.8、4.10、4.11 节）
node dist/server/cli.js blob-mode <off|read|write> [--domain <training|oa|erp|govflow|payroll|design|media>] --operator <店主账号>   # 换附件存到库外的开关（店主定了才换；S6 起支持 --domain 按安全域单独切，新域默认 off；换成 read、write 先核对专用卷）
node dist/server/cli.js blob-backfill --domain <training|oa|erp|govflow|payroll|design|media> --operator <店主账号> [--limit N]   # 按安全域把库内已有附件回填到库外（该域开关须为 write；media 覆盖 emenu_images / studio_assets / technician_photos 三表；断点续传、保留旧列 B13，搬完全量核对；docs/BLOB_OFFLOAD.md 第 4.6、4.10、4.11 节）
node dist/server/cli.js blob-pull-back --domain <training|oa|erp|govflow|payroll|design|media> --operator <店主账号> [--limit N]   # 按安全域把库外附件搬回库里（回滚迁移或切回旧版前用；该域开关不能是 write；库内旧副本完好时不需挂卷，S7 封口后照旧可从库外无损搬回）
node dist/server/cli.js blob-purge-db-copies --domain <training|oa|erp|govflow|payroll|design|media> --operator <店主账号> [--limit N] [--batch-size 1..200] [--dry-run] [--validate] [--skip-rollback-window] [--allow-unbacked-up] [--note <说明>]   # 按安全域分批清理 storage = external 行的库内旧副本（QM14 S7，迁移 799，docs/BLOB_OFFLOAD.md 第 4.12 节）：仅清 external 旧副本不碰 db 行；默认核对 write 档位、回退窗口、backed_up_at 与库外 SHA-256；--validate 清零后安装并 VALIDATE 封口约束；拒未知参数；物理空间回收须另在停机窗口按 docs/RELEASE_V800.md 执行 VACUUM FULL
node dist/server/cli.js blob-gc [--dry-run] [--domain 安全域] --operator <店主账号>   # 附件存到库外 GC（QM14 S4，docs/BLOB_OFFLOAD.md 第 4.8、6.3 节）：开关 blob_gc 为关或加 --dry-run 时只出预览报告不改文件；开启后移入同卷隔离区、期满复查真删、重新被引用自动拿回
node dist/server/cli.js blob-gc-restore <对象key> --operator <店主账号>   # 把隔离期内的库外对象校验摘要后原样拿回在线路径（QM14 S4，写审计）
node dist/server/cli.js blob-gc-mode <on|off> [--quarantine-days N] [--rollback-days N] --operator <店主账号>   # 切换 blob_gc 开关与隔离期/回退窗口天数（默认关、7 天、30 天；开启前核对专用卷已挂载可写）
node dist/server/cli.js verify-blobs <备份文件.dump> [--allow-online] [--check-dest]   # 核对备份旁的 .blobs.json 清单与对象完整性（QM14 S3，不连数据库；--allow-online 允许线上 YUZU_BLOB_DIR 补齐；--check-dest 同时核对恢复目标专用卷 B9 防护）
node dist/server/cli.js restore-blobs <备份文件.dump> [--check-db]   # 经 B9 专用卷防护校验后把备份的库外对象拷进 YUZU_BLOB_DIR（已有且对得上的跳过）；--check-db 同时核对恢复库的对象清单 digest
node dist/server/cli.js blob-offsite-check [--identity-file <私钥文件>] [--probe] [--sim-dir <目录>]   # 核对 S5 异地加密副本（私有 OSS + 复用既有 age 公钥）配置、公私钥配对及可选远端探针（不连数据库；docs/BLOB_OFFLOAD.md 第 4.9 节）
node dist/server/cli.js blob-offsite-push [--manifest <备份.dump.blobs.json>] [--backup-dir <目录>] [--include-dumps] [--include-hourly] [--allow-online] [--state-dir <目录>] [--sim-dir <目录>] [--dry-run]   # 用 age 公钥流式加密增量上传库外对象到私有 OSS（只写不删不覆盖；可选 --include-dumps 同传 .dump/.json/.blobs.json，不连数据库）
node dist/server/cli.js blob-offsite-pull (--manifest <清单.blobs.json|.age> | --backup <yuzu-*.dump>) [--identity-file <私钥文件>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--sim-dir <目录>] [--check-db]   # 从私有 OSS 下载密文、用离线 age 私钥解密并校验摘要，写回专用卷（强制 B9 防护）或恢复目录（拒 --identity 明文私钥参数）
PGOPTIONS='-c default_transaction_read_only=on' psql "$DATABASE_URL" -f scripts/diagnose-booking-overlap.sql   # 前台自检报的技师预约重叠逐对列出出处（只读，迁移 740 起；docs/V8222_TECHNICIANS.md 第 11 节）
ADMIN_URL=postgres://…:5432 scripts/verify-batch-overlap-upgrade.sh ../yuzu-v824   # 手工核对：v8.2.4 的真代码建一报多、本仓库升级（新建 yuzu_verify_824a/b/c；v8.2.4 工作区与用法见同一节）
E2E_DEMO_SHOWCASE=1 E2E_BASE_URL=… npx playwright test e2e/demo-showcase.spec.ts --project=门店电脑   # demo-prepare 准备好的库上核对演示场景
```

## 3. 备份、回滚与对账

```bash
./scripts/backup.sh                        # 立即备份：临时库试恢复、自检、记下指纹与对象清单并增量拷库外对象（写 BACKUP_DIR，含 .json、.blobs.json 与 blobs/）
./scripts/verify-backup.sh <备份文件.dump>  # 核验一份备份（含 .blobs.json 与 blobs/ 对象完整性、临时库指纹与清单 digest），不碰当前数据库
./scripts/restore.sh <备份文件.dump>        # 恢复备份（先核对摘要与库外对象清单，缺对象拒恢复；恢复库后拷入缺失对象并核对指纹与清单 digest 再起应用）
./scripts/rollback.sh                      # 回到上一次 update.sh 之前的版本（加了迁移时同时恢复升级前的备份；8.1.0 起先停应用再备份，恢复前列出升级以后写进系统的、当面确认，S3 起同步核对与恢复库外对象）
./scripts/offsite-copy.sh [--check]        # 新备份用 age 公钥加密后经 Tailscale 传到云服务器 A（S3 起增量传 .blobs.json 与 blobs/<key>.age，无库外对象时行为不变；--check 只测连通）
./scripts/daily-recon.sh [营业日]           # 每日对账包（只读）：日结汇总、结账单、部门参考表、异常清单、交班、技师业绩，写到 recon/<营业日>/
node dist/server/cli.js daily-recon --store <门店代码> [--date YYYY-MM-DD]   # 别的门店的对账包（8.0.22，目录名带门店代码；不给 --store 是本店，与上一行一样）
node dist/server/cli.js balance-changes --since "YYYY-MM-DD HH:MM"   # 某时刻之后有余额变动的会员（只读，回写 EBC 用）
node dist/server/cli.js changes-since --since "YYYY-MM-DD HH:MM"     # 某时刻之后写进系统的（只读，8.1.0）：每一张有时间列的表新增、改过的行数，余额有变动的会员，审计里的业务动作；rollback.sh 恢复前列给人看（清单只帮核对，恢复前一律当面确认）
node dist/server/cli.js membership-daily               # 会员到期处理与会员权益自动发放（v0.7.23 / v0.7.24；应用每分钟自己会跑，停机后要马上补跑时用）
```

单个迁移的回滚脚本在 `docs/rollback/<迁移>.down.sql`（先停服务、先备份，按脚本开头写的顺序执行）。脚本里删只追加表（`op_fences`、`idempotency_keys` 等迁移里建了禁止删除触发器的表）的记录时，删之前 `ALTER TABLE … DISABLE TRIGGER …`、删完马上 `ENABLE`，不然有记录的库上回滚会整笔失败；`tests/rollback-append-only.test.ts`（秒级）核对每一份。

回滚 `919` 前请确认使用[带来访留存的回滚脚本](rollback/919_table_tag_sessions.down.sql)。仍开着的手牌桌会撤台。已有手牌开台记录时，脚本把来访编号留在原行的 `visit_id_919`，旧版仍只允许普通桌和自助桌。重升用含 [#641](https://github.com/tiebanyinshi/yuzu-2.0/issues/641) 修复的 `migrate` 命令，由它核对列类型和回滚时写入的列注释，在同一事务内恢复列名并执行原约束校验。若已丢失列注释，先核对原始结构和每笔来访，不自动接管同名列。不要单独重放 `919` SQL。如果旧脚本已经删除了来访编号，暂停升级，按回滚前的可靠记录逐笔核对。不要猜配来访，也不要用旧快照覆盖后续营业数据。

## 4. 导入（真实业务数据：默认只预览，`--apply` 才写入，门店环境须店主同意）

8.1.35 起 `import-technicians <技师导入模板.xlsx|csv> [--grade-map 一星=标准,…] [--skip-group 测试组] [--skip-invalid] [--apply]` 导技师名册（福田迁移）；它和 `import-hand-tags`、`import-opening`、`import-count-cards` 可以加 `--store <门店代码>`（如 `--store FT`）导到第二家店；不加是本店。别的命令不认 `--store`（`daily-recon` 照旧自己认）。福田的导入步骤见 `docs/FUTIAN_MIGRATION.md` 第 4 节。

```bash
node dist/server/cli.js import-hand-tags --store-list   # 预览导入店主 747 个真实柜号；--apply 才写入（真实业务数据，门店环境须店主同意）
node dist/server/cli.js price-audit                    # 8.1.34 价目核对：收银项目与全品类价目表对不上的地方（只读）；--apply 只停用门票项目、与已对接项目同名的两类（不删，docs/PRICE_V8134.md）。老的 import-price-list 已删，价目在后台「全品类价目表」导入
node dist/server/cli.js room-legacy-prices             # 哪些房还按旧「房间价格」收房费（只读，每家店各列一份；docs/ROOM_PRICE_TABLE.md 第 4.7 节）。后台「房间 → 价格表」顶上是同一份
node dist/server/cli.js import-legacy <原始.xlsx> --operator <店主账号>   # 预览导入 8–10 月旧账（四份原始 Excel 之一）的只读对照；--apply 才写入（真实业务数据，门店环境须店主同意；不进正式账）
node dist/server/cli.js void-legacy-import <导入编号> --operator <店主账号> --reason <原因>   # 作废一次 8–10 月旧账只读导入（页面上不再显示，不删，v0.7.10）
node dist/server/cli.js import-opening <余额.csv> --operator <店主账号> --control 人数,本金,赠金,累计充值 [--exclude <排除清单.csv>]
                                          # 预览导入旧系统会员余额期初并与 EBC 控制总数比对；--apply 才写入（同上；正式环境必须给控制总数）
node dist/server/cli.js import-devices --quote          # 预览按需求文档的采购清单登记设备（12 类 81 台，编号已有的跳过）；--apply 才写入（真实门店数据，门店环境须店主同意）
node dist/server/cli.js import-benefits --quote        # 预览导入本店权益清单（v0.7.24，59 项，导入为草稿，编号已有的跳过）；--apply 才写入（门店环境须店主同意）
node dist/server/cli.js import-member-history <流水.csv> --operator <店主账号>   # 预览导入旧 EBC 逐笔流水（v0.7.28，只读、不进正式账，会员详情「旧系统流水」里看）；--apply 才写入（真实业务数据，门店环境须店主同意）
node dist/server/cli.js import-count-cards <旧次卡.csv> --operator <店主账号> [--batch 批次备注]   # 预览导入旧系统次卡（v0.7.28）；--apply 才写入（真实业务数据，门店环境须店主同意）
node dist/server/cli.js import-cost-cards <成本卡.xlsx> --operator <店主账号> [--board dining] [--dept kitchen]   # 2026-12-12 预览把厨房成本卡表（或 12-14 的标准模板）导成一个板块（默认餐饮）的原料与一个部门（默认出品部）的快捷成本卡（不算进哪一天的成本，docs/COST_CARDS.md 第 12、13 节）；--apply 才写入（门店环境须店主同意）
node dist/server/cli.js staff-retire --operator <总裁账号> --keep <微信审核账号>   # 8.2.41 预览停用旧账号（留下总裁、技术支持部、--keep 的与 --before 以后建的，专用账号要加 --include-special）；--apply 才停用（正式服须店主同意，docs/V8241_ACCOUNTS.md 第 6 节）
```

## 5. 底图、硬件模拟与构建资源

```bash
node dist/server/cli.js floorplan-convert <图纸.dwg|.dxf|.pdf> [--scale N]   # 底图转换（不碰数据库）：每层 SVG、spaces.geojson、报告写到 floorplan-<文件名>/；
                                           # 矢量 PDF 给了 --scale 按 1:N 换算，没给按图上的比例文字；floorplan-sample <文件.dxf|.pdf> 写出合成样例图纸
node dist/server/cli.js device-selftest                # 硬件连接一键自检（v0.7.21）：协议、ESC/POS 与 TSPL、模拟打印机与模拟桥，24 项，不连数据库、不要真机
node dist/server/cli.js device-printer-mock [--port 9100] [--mode normal|paper_out|cover_open|fault|silent|drop]
                                          # 模拟网口打印机：屏幕上显示打出来的中文；输入 mode <状态>、stop（拔线）、start（插回）
node dist/server/cli.js device-bridge-mock [--terminal <终端编号>] [--port 17890]
                                          # 模拟终端设备服务（桥）：输入 card / scan / nfc <号码>、unplug / plug <设备键>、fail；用法见 docs/HARDWARE.md 第 10 节
node dist/server/cli.js device-usb-relay --port 9101 (--printer <CUPS队列> | --device /dev/usb/lp0 | --dir <目录>) [--allow IP,IP]
                                          # USB 打印中继（店主 2026-12-10）：把接在这台 Mac / Linux 上的 USB 打印机开成网络端口，后台接法选「经打印服务器」；
                                          # Windows 用 /tools/usb-print-relay.ps1（-List、-Map "9101=打印机名;9102=打印机名"、-InstallStartup），见 docs/HARDWARE.md 第 11 节
node dist/server/cli.js locker-bridge-mock [--port 9300] [--token <至少 32 位>]
                                          # 模拟柜锁桥（开柜、查柜门、发卡器读写清 M1 手牌、手机柜自选柜）：输入 card <芯片号>、remove、show、take <手机柜号> <芯片号>、free <手机柜号>、phones；接法见 docs/LOCKERS_V8149.md 第 6、7 节
node scripts/check-ocr-assets.mjs [目录]   # 管家部本机 OCR 的第三方文件（8.0.12，docs/CONCIERGE.md「构建资源」）：按清单核对大小与 SHA-256；默认核对仓库里的，npm run build 的最后自动核对 dist 里的
npx tsx scripts/studio-mp-samples.ts      # 8.1.2 给小程序线的样例版面（docs/STUDIO_MP.md 第 7 节）：重新生成 tests/fixtures/studio/mp/*.json（格式或样例改了以后跑；tests/studio-mp-samples.test.ts 核对一致）
STUDIO_URL=… STUDIO_USER=… STUDIO_PASSWORD=… node scripts/studio-mp-shots.mjs   # 8.1.2 样例的截图（375 宽、两倍像素，用手机预览页 ?bare=1）：只在独立演示库或本地开发库跑（会传样例图、生成预览码，不发布）
```

## 6. 各个浏览器用例怎么跑

先起应用、灌演示数据（第 2 组），`E2E_BASE_URL` 指向它。改了什么先跑哪些的对照表在 [`TESTING.md`](TESTING.md) 第 4 节。

```bash
E2E_BASE_URL=… npx playwright test e2e/dictionaries.spec.ts --project=门店电脑   # 8.0.21 数据字典与自定义字段（docs/FINANCE_V8021.md 第 1 节）：后台加快捷原因 → 前台锁牌弹窗里有；建会员字段 → 详情填、列表看得到、按字段查；用完恢复原因、停用字段
E2E_BASE_URL=… npx playwright test e2e/invoice-scan.spec.ts --project=门店电脑   # 8.0.21 发票识别：合成一张左上角带二维码的发票图，登记发票时识别带出、核对后保存，台账标「二维码识别」
E2E_BASE_URL=… npx playwright test e2e/bank.spec.ts --project=门店电脑   # 8.0.21 银行流水：新增账户、导入工商格式的 CSV（自动认列）、结息标「不用对」、同一份文件再导被拦
E2E_BASE_URL=… npx playwright test e2e/payment-batches.spec.ts --project=门店电脑   # 8.0.21 批量付款：供应商收款账户只显示后四位、付款页「批量付款」页签（整条链在 tests/payments.test.ts）
E2E_BASE_URL=… npx playwright test e2e/contract-templates.spec.ts --project=门店电脑   # 8.0.21 合同模板：「合同模板」里新建一份 → 用它起草（接口）→ 编辑页看得到模板与字段 → 打印页按模板排版、导出 Word（下载的是 zip）
E2E_BASE_URL=… npx playwright test e2e/supplier-portal.spec.ts --project=门店电脑   # 8.0.21 供应商门户：询价单生成报价链接 → 另一个没登录的浏览器在链接里报价 → 比价里标「供应商链接」；采购单发订单确认、发货预告链接 → 供应商确认、报一批 → 采购单上看得到
E2E_BASE_URL=… npx playwright test e2e/platform-verify.spec.ts --project=门店电脑   # 8.0.21 平台验券：结账团购券「验券」→ 核销 → 锁定、结清；验过没结账的撤销核销；「验券对账」手动对一天（应用要带 INTEGRATIONS_MOCK=true 启动；没带时跳过）
E2E_BASE_URL=… npx playwright test e2e/ota.spec.ts --project=门店电脑   # 8.0.21 OTA：后台「客房 → 渠道」建渠道与房型对照 → 前台「预约 → 渠道订单」导入 CSV → 建好预约、没对照的没建成 → 渠道对账（房型、渠道、订单号都现造）
E2E_BASE_URL=… npx playwright test e2e/resilience.spec.ts --project=门店电脑   # 8.1.3 网络波动防护（docs/RESILIENCE_V813.md）：断网提示与恢复、断网时入账没发出去、系统忙自动重发只入账一次、页面代码重试与只重新加载一次、出错不白屏并报给服务器、系统更新提示（会写数据，只在门店电脑这一组）
E2E_BASE_URL=… npx playwright test e2e/studio.spec.ts --project=门店电脑   # 8.1.1 UI 工作台（docs/HANDOFF_V811.md）：店主建（或重置）设计师 e2esheji，第一次登录改密码 → 改起始页、拖字标、撤销重做、换主题色、发布 → 平板菜单带上这一版、预览码看得到 → 用完照默认版面再发一版、停用 e2esheji（只要 seed-demo 的店主，可重复执行）
E2E_BASE_URL=… npx playwright test e2e/studio-free-edit.spec.ts --project=门店电脑   # 8.4.x 工作台元素自由编辑（docs/STUDIO_FREE_EDIT.md 第 9 节）：专用分类三页「两菜 · 并排」→ 元素各自选中改字号、元素恢复默认 → 只改这一页 / 应用到同版式的所有页 → 吸附安全边、越界的画布提示与检查、点检查选中 → 两档联动 → 图片裁切焦点 → 顶栏一键等距（会写工作台草稿、用完放回默认，专用分类用完停用，可重复执行）
E2E_BASE_URL=… npx playwright test e2e/studio-images.spec.ts --project=门店电脑   # 8.4.x 工作台导入图片、英文页面不留中文（docs/STUDIO_IMAGES.md 第 5 节）：工作台菜单页（合成的菜单）导入一张 PNG → 只在这一页、垫在菜下面、铺满整页 → 换一页看不到 → 右边改成盖在上面、每一页都有 → 草稿里没有 page；平板（预览码、合成菜单，只读）嵌在第 1 页的图跟着翻走，切到英文分类、详情、已点抽屉里没有汉字、版权行是英文，切回中文照旧（会写工作台草稿、用完放回默认，可重复执行）
E2E_BASE_URL=… npx playwright test e2e/emenu-studio-edit.spec.ts --project=门店电脑   # 8.4.x 工作台多选按参考对齐、删除撤回、返回上一版；后台删菜、页面预览、点图裁切（docs/EMENU_STUDIO_1211.md 第 7 节）
E2E_BASE_URL=… npx playwright test e2e/emenu-studio-logo-delete.spec.ts --project=门店电脑   # 8.4.x 左上角字标按原图一比一、任何元素都能删（版权行、订单、价格、加号；docs/EMENU_STUDIO_1212.md 第 5 节）
E2E_BASE_URL=… npx playwright test e2e/emenu-studio-paste-layouts.spec.ts --project=门店电脑   # 8.4.x 顶对齐、版式里复制粘贴、添加 / 导出 / 上传版式、文本框跟着字（docs/EMENU_STUDIO_1215.md 第 6 节）
E2E_BASE_URL=… npx playwright test e2e/emenu-studio-1219.spec.ts --project=门店电脑   # 8.5.x 选中框不压字、段间距（菜名价格、竖排小标题）、版式里新增文字与编辑文案、复制粘贴；平板上跟着版式的文案与段间距（docs/EMENU_STUDIO_1219.md 第 8 节）
E2E_BASE_URL=… npx playwright test e2e/v8022.spec.ts --project=门店电脑   # 8.0.22（docs/HANDOFF_V8022.md）：后台新建一家店（用完停用）、左侧导航换店、库存「调拨」页签；AI 辅助的昨日小结、问数、合同条款提示、后台开关（应用带 INTEGRATIONS_MOCK=true 时问一次；没带时核对「还没配置」）
E2E_BASE_URL=… npx playwright test e2e/v8020.spec.ts --project=门店电脑   # 8.0.20（docs/ERP_V8020.md）：用料与扣料、成本、自动补货、布草洗涤、房型会员价；物料、项目、品类都是现造的，可重复执行
E2E_BASE_URL=… npx playwright test e2e/store-entries.spec.ts --project=门店电脑   # 门店的日常入口（8.0.19，docs/IA_V8017.md 第 3.4 节）：会员工作台的「发券」「停车登记」、会员详情的「微信小程序」一行（解绑的接口在用例里是拦下来模拟的）、头像菜单的「本机终端」
E2E_BASE_URL=… npx playwright test e2e/erp-ia.spec.ts --project=门店电脑   # ERP 的信息架构（8.0.18，docs/IA_V8017.md 第 3.3 节）：导航分组、「ERP 设置」的页签与规则的旧地址、采购 / 报销的页签、员工食堂与安保巡场在后台、营业数据在数据看板、规则总表直达
E2E_BASE_URL=… npx playwright test e2e/admin-ia.spec.ts   # 后台的信息架构（8.0.17，docs/IA_V8017.md）：一级分组、设备进侧栏、二级页签写进地址、换页签不丢填的内容、旧地址跳转（门店电脑三条，平板竖屏一条）
E2E_BASE_URL=… npx playwright test e2e/purchase-flow.spec.ts --project=门店电脑   # ERP 采购流程图（8.0.17，docs/FLOW_V8017.md）：用接口造流程 A 到货超期、流程 B 询价缺报价，核对「采购 → 流程进度」与各详情里嵌的流程
E2E_BASE_URL=… npx playwright test e2e/motion.spec.ts --project=门店电脑   # 动效套件（8.0.16，docs/UI_V8016.md）：弹窗关掉马上卸掉、影子认不到、减少动态效果时不留影子、滑块跟着当前项
E2E_BASE_URL=… npx playwright test e2e/positions.spec.ts --project=门店电脑   # 组织架构与岗位（8.1.18，docs/POSITIONS_V8118.md）：添加员工先选部门再选岗位、新账号按岗位的权限、岗位权限按八列显示
E2E_BASE_URL=… npx playwright test e2e/emenu.spec.ts   # 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：整套流程只在门店电脑这一组跑（平板那一段另开 1024×768 的窗口）；地址 /emenu，用「点餐平板」岗位的账号登录；8.0.13 起含中英切换、键盘适配与动效的只读用例；8.0.15 起含「放大、不要点单密码」的只读用例（整套流程与设计稿位置核对走的是「要密码、设计稿原样」）
E2E_BASE_URL=… npx playwright test e2e/emenu-buffet-drinks.spec.ts --project=门店电脑   # 平板免密选区点单与酒水另收费（docs/EMENU_BUFFET_DRINKS.md）：接真的门店系统走完整条流程，自己开 iPad 横屏 1194×834、竖屏 834×1194 两种窗口，逐屏量按键与弹窗；设 E2E_SHOTS=<目录> 时把每一屏存成图。点单页、桌台页各在 frontline-order、frontline-tables
E2E_BASE_URL=… npx playwright test e2e/emenu-v816.spec.ts --project=门店电脑   # 8.1.6 二次整改（docs/HANDOFF_V816.md）：小米平板 6S Pro 12.4 大小（1355 × 903）上底色、压暗层、大图铺到屏幕边与右上角四样、服务员那一步的英文、装饰压不到大图上、工作台改顶栏（会写工作台的草稿、用完放回默认，不发布）
E2E_BASE_URL=… npx playwright test e2e/erp-819.spec.ts --project=门店电脑   # 8.1.9 ERP 供应链（docs/HANDOFF_V819.md）：店主给部门打备用金 → 采购在部门的备用金上申用、提交报销（未补单）→ 按申用登记报销（钱从备用金来）、确认后不再占用（8.1.42 起零采备用金并进备用金，docs/V8142_PETTY.md）；库管入库手填一张（会登记单据，每次用新的说明与金额）
E2E_BASE_URL=… npx playwright test e2e/erp-8120.spec.ts --project=门店电脑  # 8.1.20 出入库台账（docs/HANDOFF_V8120.md）：库管入库页右上角三个入口；下载模板、导入一份合成的台账生成库管入库与部门领料、导出台账（会登记单据）
E2E_BASE_URL=… npx playwright test e2e/gifts.spec.ts --project=门店电脑   # 8.1.9 签赠（docs/GIFTS_V819.md）：后台建签赠券类型 → 管家部发放（授权人张经理）→ 前台结账选这张签赠券 → 客户部签赠台账里是已使用、按授权人有张经理（要 seed-demo、seed-frontdesk-demo；会登记单据，每次用新的名称）
E2E_BASE_URL=… npx playwright test e2e/erp-8110.spec.ts --project=门店电脑   # 8.1.13 ERP 采购（原排 8.1.10，docs/HANDOFF_V8110.md）：采购规则的四项新设置、急采「待补合同」；核库转领用——店主提需求单（两样新建、有期初的物料）→ 待核库里核库（第 1 行只领一部分、第 2 行提议替代）→ 同意替代 → 通过 → 待转采购单只买剩下的（会登记单据，物料编号带时间）
E2E_BASE_URL=… npx playwright test e2e/request-to-po.spec.ts --project=门店电脑   # 8.3.8 需求单转采购单：「待转采购单」视图与状态筛选、列表行与详情的「转采购单」带这张单待转的行去新建采购单、转完后「已转采购单」与采购单号、不能再转（数据自己备，会登记需求单与采购单）。集成：tests/request-to-po.test.ts
E2E_BASE_URL=… npx playwright test e2e/procurement-v8232.spec.ts --project=门店电脑   # 8.2.32 采购链路第一批（docs/V8232_PROCUREMENT.md）：核库部分领用、剩下的采购到货 → 采购单行数量拆解与「到货待补发」→ 库存待办「到货待补发」→ 需求单「去补发」（只能改小）→ 领料单与收货单的来源 → 部门小仓签收 → 这一行已完成；拒收的行点「拒收」进收货单（会登记单据，物料编号带时间）
E2E_BASE_URL=… npx playwright test e2e/exit.spec.ts --project=门店电脑   # 8.1.15 平板电子菜单与工作台的退出（docs/EMENU.md 第 18 节）：左下角的退出键、退出界面、按住才离开；工作台带字的「退出」、草稿没存上时先存
E2E_BASE_URL=… npx playwright test e2e/frontdesk-v8117.spec.ts --project=门店电脑   # 8.1.17 前台、桌台、退菜、本店价、流水（docs/FRONTDESK_V8117.md）：「流水」的订单详情用结账单部件（四个尺寸量放得下）、超时加收按小时先填好与「超时提醒」（每分钟的任务记，最多等两分钟）、按出品口的加项目与退菜（临时改店员的岗位权限，用完改回）、桌台维修过了预计恢复时间的提醒（等 70 秒；8.3.25 起在新版桌台上看）、第二家店改本店价写原因与改价记录按门店筛（新建一家店，用完停用）；demo-prepare 的库上跑，专用的项目、会员、桌台以「E2E8117」「E8117」开头。集成：tests/frontdesk-v8117、dining-voids-v8117、tables-reminders-v8117、store-prices-v8117、upgrade-frontdesk-v8117
E2E_BASE_URL=… npx playwright test e2e/dining-v8115.spec.ts --project=门店电脑   # 8.1.15 餐饮（docs/DINING_V8115.md）：桌台动作（待清台、维修、并台、历史；8.3.25 起在新版桌台上用键盘做，并台后的结账走接口）、台账里的退菜与责任岗位（8.3.24 旧版点单删了：康美部按出品口下单与加料限制、按房号下单与整单备注只在集成测试 dining-v8115-orders）；CI 的 seed 库或 demo-prepare 的库上都能跑，客房自己备（E8115），专用的菜、档口、桌台以「E2E 8115」开头。集成：tests/dining-v8115.test.ts、dining-v8115-orders、upgrade-dining-v8115
E2E_BASE_URL=… npx playwright test e2e/dishes.spec.ts --project=门店电脑   # 8.1.15 菜品管理（docs/DISHES_V8115.md）：菜品表、新增 / 编辑、上下架、改价与改价记录、导出（导入去全品类价目表，菜品理顺第 4c 批）；四种屏幕在 e2e/target-devices.spec.ts 的 dining-dishes（点单页的做法、加料在 dining-order）。集成：tests/dishes.test.ts、dish-zones、upgrade-dishes
E2E_BASE_URL=… npx playwright test e2e/technician-admin.spec.ts --project=门店电脑   # 8.1.16 技师（docs/TECHNICIANS_V8115.md）：钟房搜索与叠加筛选、按状态排、排位播报（语音换成假的，不出声）、技师管理四个页签；会临时打开技师功能，结束时恢复。集成：tests/technician-admin.test.ts、pinyin-initials（不要数据库）
E2E_BASE_URL=… npx playwright test e2e/room-terminal-bind.spec.ts --project=门店电脑   # 包房终端在设备上绑房间（店主 2026-12-14，docs/ROOM_TERMINAL.md 第 2 节）：建一个终端号，两台 1024 × 600 的设备用它登录，① 房型 ② 房号 ③ 确认；第二台选同一间「换成这台」，第一台回到选房间；后台终端号一栏。用自己的足浴房 Q391（空间台账里没有就导入），开头先解绑它、结束时解绑。集成：tests/room-terminal、room-terminal-shared（不要数据库）
E2E_BASE_URL=… npx playwright test e2e/technician-ranking.spec.ts --project=门店电脑   # 技师榜单（技师板块第 5 批，docs/TECH_1216.md 第 7、8 节）：技师管理里没有「技师榜单」页签；名册编辑框的对客资料与 3 张照片；后台「对客屏 → 技师榜单」改统计周期、缺照片名单。用自己的技师 RB01，结束时停用、去掉照片、口径恢复。集成：tests/technician-ranking.test.ts；秒级：tests/technician-ranking-rules.test.ts；升级：tests/upgrade-technician-profile.test.ts
E2E_BASE_URL=… npx playwright test e2e/member-card-types.spec.ts --project=门店电脑   # 8.1.16 会员（docs/MEMBERS_V8115.md）：先选卡类型的两步建档、实体卡押金与退卡、匿名卡、后台建档表单。集成：tests/member-card-types.test.ts
E2E_BASE_URL=… npx playwright test e2e/emenu-818.spec.ts --project=门店电脑   # 8.1.8 品牌部的五条（docs/HANDOFF_V818.md）：小米平板大小上用预览码打开「主文字改过、照片加了圆角」的版面，逐页核对顶栏字完整、封面标题小圆圈、照片直角、字色 #4b392a、选中没有光晕；工作台主文字锁定、照片没有圆角（只读，预览码不发布）
E2E_BASE_URL=… npx playwright test e2e/emenu-8114.spec.ts --project=门店电脑   # 8.1.14 品牌部《工作台需求汇总 1.2》的三条（docs/HANDOFF_V8114.md）：小米平板大小上 11 种版式逐页核对顶栏分类与菜品的英文是衬线展示体（Playfair Display）、加号离菜名 2 / 3.5 个加号宽（放大一档、原样两种大小）、封面标题右下角的手绘圆环（中文位置不变、英文不压字）；合成菜单，只读
E2E_BASE_URL=… npx playwright test e2e/dining-817.spec.ts --project=门店电脑   # 8.1.7 餐饮分区与点菜单（docs/HANDOFF_V817.md）：后台选点单分类与分区 → 新版桌台按分区分段 → 桌台回车加菜进新版点单页（餐厅 / 水吧 / 果吧页签）→ 桌台「看小票」里点菜单五种状态 → 沽清、台账、退菜记录按果吧筛（菜品、档口、桌台以 E2E 817 开头，留着下次沿用；结束时退菜撤台、关闭餐饮）
E2E_BASE_URL=… npx playwright test e2e/dining-v8224.spec.ts --project=门店电脑   # 8.2.4 餐饮（docs/V8224_DINING.md）：后台建包房房型（低消 + 中消按人数）、分组默认档口与核对列表、餐饮规则里的门店服务费与返台时限（房型名带随机后缀，可重复执行）
E2E_BASE_URL=… npx playwright test e2e/kitchen-overview.spec.ts --project=门店电脑   # 后厨总览（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：餐饮页签「后厨总览」画出后厨、水吧果吧、自助餐，横条带读屏整句，标题点进厨房出品；只读，没开餐饮的库上跳过。集成：tests/kitchen-overview、kitchen-overview-unit
E2E_BASE_URL=… npx playwright test e2e/kitchen-waste.spec.ts --project=门店电脑   # 备菜与损耗（8.4.7，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：后台加一样备菜 → 后厨总览做好一批（绿、倒计时）→ 倒掉记一条「变质」损耗 → 撤销；只碰备菜，不扣演示库库存。集成：tests/kitchen-waste
E2E_BASE_URL=… npx playwright test e2e/kitchen-pass.spec.ts --project=门店电脑   # 餐厅第 2 批（店主 2026-12-07，docs/DINING_BUFFET_ROOM.md 第 5.1 节）：后台「档口与出品」建总档口、挂分档口（列表分层、总档口的上级下拉锁住）→「传菜单」选区域列出各区域与「其他」、选传菜口列出总档口 → 保存后接口里是新方案（档口名带随机后缀，结束时停用新档口、传菜方案改回原来的）。集成：tests/kitchen-pass、kitchen-print
E2E_BASE_URL=… npx playwright test e2e/local-print.spec.ts --project=门店电脑   # 本机打印（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：账号菜单进设置页，设 50 × 30 标签纸后测试标签一张一页、自定义尺寸校验、改回没设；只写浏览器 localStorage，不写库
E2E_BASE_URL=… npx playwright test e2e/cup-labels-netprint.spec.ts --project=门店电脑   # 杯贴由服务器直连标签机（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：模拟 ESC/POS 标签机，杯贴页 ?auto=1 直接打到本机记过的那台、一杯一张；只在门店电脑尺寸写数据，测完停用设备、改回本机打印、撤销来访
E2E_BASE_URL=… npx playwright test e2e/target-devices.spec.ts --project=门店电脑   # 三台目标设备（docs/DEVICES.md）：另开 1920×1080、1280×720、360×800、1355×903 的窗口核对主要页面不横向滚动、按钮在屏幕里（菜单里的菜、桌台与点菜单用合成数据，只读；临时打开餐饮，结束时恢复）
E2E_BASE_URL=… npx playwright test e2e/ys-v8117.spec.ts --project=门店电脑   # 8.1.17 整体样式（docs/YUZU_REQ_V8117.md YS-1–YS-5）：在 1920×1080、1280×720、360×800、1355×903 四个尺寸上核对统一过的页面——没有小于 12 像素的字、关键金额不小于 16 像素、触屏上的热区补到 44 × 44（用鼠标不外扩）、不横向滚动；只读，统一过的页面加进 PAGES
E2E_BASE_URL=… E2E_CANTEEN_URL=… npx playwright test -c playwright.canteen.config.ts   # 员工食堂（应用要开着员工端口、带 CANTEEN_CODE_SECRET，库里有 seed-demo 的店主）：门口终端配对与扫码、staff 域名的提示页（8.2.47 柚子饭堂网页停用后只剩这两条）
E2E_BASE_URL=… npx playwright test e2e/concierge.spec.ts --project=门店电脑   # 管家部（8.0.12）：建档与余额、管家账号落地、拍一张合成小票在浏览器本机识别（要在构建产物上跑，开发模式测不出识别资源缺不缺）
E2E_BASE_URL=… npx playwright test e2e/customer.spec.ts --project=门店电脑   # 客户部（PR #107 整合）：总览与小时下钻、手牌筛选、低余额、目标与原单明细、页签地址、权限受限时的提示；只读前台与会员数据，不做收款
E2E_BASE_URL=… npx playwright test e2e/requests-1114.spec.ts --project=门店电脑   # 店主 2026-11-14 的七条需求里登记消费（数量直接输、项目取不回来有重试）与预约（选明天、弹窗里的日期、时段取不回来有重试、项目搜索）；点单换人确认在 frontline-order.spec，平板下单后回起始页在 emenu.spec
E2E_BASE_URL=… npx playwright test e2e/old-addresses.spec.ts --project=门店电脑   # 新老页面合并的地址（docs/FRONTLINE_MERGE.md）：8.3.25 起「原地址-old」、/crm/dining/<页签>-old 一条规则跳回原地址、查询参数照带（没登录的登录后回原地址），/crm/new/* 照旧跳；不带页签落到第一个能用的页签；没有权限的照原入口拦（只读，不改设置）
E2E_BASE_URL=… npx playwright test e2e/frontline-tables.spec.ts --project=门店电脑   # 新版桌台（docs/FRONTLINE_TABLES.md，8.3.25 起在原地址 /crm/dining/tables）：只读的几条五个尺寸组都跑；开台、催菜划菜、结账与合并结账、反结账、低消补足、返台、转挂账、用券、刷卡与会员码、维修原因、横幅五类「结果待确认」只在门店电脑（桌台自己备，用完收掉）；并台、维修、桌台历史在 dining-v8115.spec。集成：tests/frontline-tables-merge.test.ts（不要数据库）、dining-tables、dining-v8115
E2E_MP_PORT=… E2E_MP_GATEWAY_KEY=… E2E_BASE_URL=… npx playwright test e2e/member-refund-online.spec.ts --project=门店电脑
                                           # 退储值「门店系统原路退回」（v0.7.29）：应用要用 MP_PORT、MP_GATEWAY_KEY、MP_PAY_MOCK=true 启动（只在 development、test）
E2E_WALLET_LOTS_DB=… E2E_BASE_URL=… npx playwright test e2e/wallet-lots.spec.ts --project=门店电脑
                                           # 储值按每笔充值分开扣、分开退「启用以后」：只在 npm run verify -- --serve 起的一次性库上跑，CI 不收（docs/TESTING.md 第 4 节末尾）
```
