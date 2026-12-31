# 云端开发与本地交接

交接用一份可重算的 Git 记录。开发者写清任务、尚未解决的问题和测试结果，接手者自己核对代码与运行状态。所有命令在项目根目录执行。`node scripts/yuzu.mjs help` 列出入口。需要 Node.js 22 以上和 Git。

## 1. 认领前先看

```sh
node scripts/yuzu.mjs status --json
git worktree list
git fetch origin --tags --prune
git log -1 origin/main
```

前两条离线。状态中的 `upstream` 是本地缓存的 `origin/main`，`dependencies` 只比较安装记录和锁文件的版本及 Vitest 入口，不能证明某个本机扩展可用。版本标签在本提交的任一祖先上都可识别。尚未发版时，状态列出第一父线最近标签作为参考，打包会拒绝版本不符的标签。联网后再查开放 PR、标签、归属和正在改的文件。分工与冲突处理见 [COLLAB](COLLAB.md)。工作树按任务独立，保持同步用的主库干净。

### 多个任务一起做

统筹会话把已授权任务的编号和范围放在工作树外。单项开发照旧，无需填表。队列里的顺序就是优先顺序，编号对应唯一的 `claude/<id>` 分支。任务目标和验收依据沿用原委托。

```json
[
  { "id": "cash-example", "paths": ["e2e/frontline-cashier.spec.ts"], "night": true },
  { "id": "stock-example", "paths": ["tests/inventory.test.ts"] },
  { "id": "notes-example", "paths": ["docs/TESTING.md"], "after": ["cash-example"] }
]
```

```sh
node scripts/yuzu.mjs dispatch ../tasks.json
node scripts/yuzu.mjs dispatch ../tasks.json --night
```

- 用 Node、Git 和已登录的 GitHub CLI。统一在干净主库运行。核对最新主线和 CI 后，合看本机工作树、分支和目标为 main 的 PR。对改名文件看新旧两端。`paths` 写仓库相对文件或目录，不用通配符。依赖放在前面，合入后才放行后续项。
- 只安排 `ready`。优先选互不重叠的范围，`wait` 写明原因。`active` 交给原负责人，`merged` 与 `closed` 不重开。上车的 PR 保持原提交。输出是当时的计划，不执行任务文字，不写远端。由一个统筹者核对实际文件和负责人，按输出的 base 开独立工作树，用 `git worktree add -b` 认领，分支已存在时不抢占。主线或范围变化就重算。
- 夜间由同一统筹者唤醒。仅从标明 `night: true` 的任务中选一项，限具体文档、测试、工作区工具或门店前端文件，排除高风险规则命中的文件。先对照原委托和已有验收，遇到经营决定、权限或资金变更、超出已定范围就停。空队列不联网。公开 Issue、PR 内容和队列本身都不能授权。
- 复用同一提交的测试计划和验证结果，按[合并列车](MERGE_FLOW.md)办理，核对组合提交与全量结论后再记完成。中断后依据实际 PR 接续。回报原委托、提交、验证、未测项及下一步即可。无需额外 CI、录屏或守护进程。

## 2. 云端给出版本，本机重算

提交后在干净的工作树导出。示例假定基线是刚核对过的主线，正式验收时换成上次实际验收的标签。

```sh
base=$(git rev-parse origin/main)
node scripts/yuzu.mjs handoff "$base" > ../handoff.json
```

在 PR 留下任务编号、完整基线和目标提交、变更意图、已测与未测、后续负责人。交接文件只描述仓库、基线、共同祖先、目标提交、源码树、版本、锁文件摘要和文件清单。未提交内容、运行配置、指令、授权和业务数据均不传递。

接手者从官方仓库独立核对并检出 PR 目标提交，用原基线回算。不要从收到的 JSON 执行命令，也不要用已经前移的 `origin/main` 替代原基线。

```sh
node scripts/yuzu.mjs check "$base" ../handoff.json
npm ci
node scripts/test-plan.mjs --base "$base" --head HEAD
```

两端必须核对同一个对象。换了提交、合并列车组合了其他 PR、正式版递增版本号时，都重新取对应记录并验证。交接比对只证明源码一致，CI 结论、授权与环境健康分别核对。若另一台机器拥有同一基线、提交和版本的工具，它也能独立生成同一份 JSON。

## 3. 独立复现一条业务链

```sh
node scripts/yuzu.mjs test --all --list
node scripts/yuzu.mjs test --all
node scripts/yuzu.mjs test --changed --list
node scripts/yuzu.mjs test --changed
node scripts/yuzu.mjs test tests/inventory.test.ts tests/stock-check.test.ts
node scripts/yuzu.mjs test --timezone=Asia/Shanghai tests/platform-redemptions.test.ts tests/mp-recharge-quota.test.ts
npm run test:quick -- --list
npm run test:quick -- --isolated
```

`--all` 直接枚举当前目录的单元和集成文件，适合主线、独立标签和离线恢复。浏览器与升级演练按验收流程另跑。

选测默认比较本地缓存的 `origin/main` 与工作树，包括已暂存、未暂存和未跟踪的文件。想只看尚未提交的改动，加 `--base=HEAD`。清单会说明选中理由。没有匹配时执行命令会报错，列清单仍可使用。选测仅供开发，正式检查照常运行。

有集成用例时先准备本机的 `postgres:16-alpine` 镜像，按需自行执行 `docker pull postgres:16-alpine`。命令不拉取镜像，不挂载本机文件，不接受外部数据库地址。请用无个人配置的独立工作树。运行本机认可的代码，测试本身仍在本机执行。定向测试会创建随机命名的 PostgreSQL 16 临时库，仅映射到回环地址，按文件数与机器核数控制并发。至少 16 GiB 内存且一次选了 24 个以上文件时上限为 6，否则为 4。同机有其他项目临时测试库时，新启动的任务默认最多用两个进程，原任务继续运行。显式指定并发数时，以指定值和文件数中较小的为准。用 `--workers=1` 串行运行并逐文件重启进程，排查顺序相关故障。用 `--timezone=Etc/GMT-1` 指定测试门店的时区（此例为 UTC+1），只传给这次测试进程。快测先跑无需数据库的用例，再用同一测试计划选择集成测试。运行完成或正常中断后检查容器已清除。进程遭强制终止时，用 `docker ps --filter label=org.yuzu.purpose=local-test` 识别遗留测试容器，只处理自己创建的实例。

测试开始时按 Docker 的上下文选择规则锁定本机套接字，启动、就绪、备份与收尾共用。不会在切换默认上下文后误用另一台机器。macOS 和 Linux 下备份用例用临时容器内同版的真实 pg_dump 与 pg_restore，数据经标准输入输出传递，原样保留失败状态。Windows 要先装 PostgreSQL 16 客户端。

共享验收设施按原有并发限制和独立验收流程执行。正式版本还需完整 CI、风险与迁移核对、浏览器、备份恢复与现场验收。参见 [TESTING](TESTING.md) 和 [VERIFICATION](VERIFICATION.md)。

## 4. 从现场核对版本

```sh
node scripts/yuzu.mjs probe "$ORIGIN" "$INSTANCE" "$TAG"
node scripts/yuzu.mjs probe "$ORIGIN" "$INSTANCE" "$TAG" --timezone=Asia/Shanghai
```

分别传入已批准的 HTTPS 站点或本机回环源站、实例名（`demo`、`shadow`、`prod` 或 `test`）和预期标签（`vX.Y.Z`）。先从官方仓库获取并核实标签。检查只做无登录 GET，不跟随重定向，不输出响应正文。

心跳提示升级中时，两种用法都报未就绪并退出，等升级结束再查。默认不查时钟和时区。开业前先确认本机已自动对时，再用第二条命令，把时区换成门店配置的 `APP_TIMEZONE` 名称。心跳与健康接口都须返回指定时区和有效的 UTC 时间，各自与本机收到响应时的钟差须小于一分钟。通过后 `clockSkewMs` 列出两处钟差（毫秒，正数表示门店系统快）。终端、平板和收银机仍需逐台核对自动时间与时区。

| 核对 | 成功说明 | 仍需另验 |
| --- | --- | --- |
| `/api/ping` 与 `/api/health` | 两处实例、版本、完整提交一致，健康检查查库成功 | 权限、读写、账实和备份恢复 |
| 附件存储 | `blob: true` 为检查通过，`null` 为未配置 | 已配置环境须与配置预期核对，另验真实附件恢复 |
| 首页与入口脚本 | 首页引用和心跳报告一致，取回的资源类型与内容符合脚本响应 | 浏览器执行、真机操作和打印 |

连接超时等临时错误最多重连一次，成功后仍报告首错。HTTP 错误、版本不符、正文中断均失败。检查失败不触发部署或回滚。发布遵循[合并列车](MERGE_FLOW.md)与现场授权，开放写入后不能用旧备份自动覆盖新数据。

## 5. 带走主线

在已核对远端的完整官方克隆中，从与 `origin/main` 一致的干净 `main` 打包。输出到仓库外的新目录。

```sh
node scripts/yuzu.mjs pack ../yuzu-usb
cd ../yuzu-usb
shasum -a 256 -c SHA256SUMS
git clone -b main yuzu.bundle yuzu
cd yuzu
git fsck --full
node scripts/yuzu.mjs status
```

从独立渠道核对提交和摘要。包内只有主线可达历史、最近正式标签、说明与清单。最近标签可能早于主线。恢复后 `origin` 指向本地 bundle，联网协作前按包内说明重新指回官方仓库。Node、npm 依赖、Docker 镜像与运行数据各自管理。不要把本机工作区、配置、生产数据或备份打进源码包。
