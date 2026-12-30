# 柚子 yuzu 推进路线（ROADMAP）

**2026-12-26 · 物料与供应商（ES55）**　物品档案、商城报价、默认供应商与采购共用有效报价口径，历史单据保留，零库存照样可申购。见 [供应链 $28](ERP_SUPPLY_1209.md)。

本文件是店主与所有 AI 会话共用的**需求、里程碑、门禁与分工依据**。经营规则的细节与店主原话在[待确认经营事项](PENDING_DECISIONS.md)，协作红线在 [AGENTS.md](../AGENTS.md)，分工、合并与收尾在[协作约定](COLLAB.md)。

**怎么用**：

- 开工前读第 1 节（现状）和第 7 节（分工、长期规则、迁移号登记），两节加起来一两屏。
- 店主的新决定先写进 `PENDING_DECISIONS.md`，在这份文件最上面加一条带日期的摘要，再开发。
- 加迁移先去 [Issue「迁移号登记」#384](https://github.com/tiebanyinshi/yuzu-2.0/issues/384) 占号，再在第 7.3 节的清单里补一行。合进 `main` 的大事在最下面「更新记录」加一条。
- **节号不动**。别处按节号引用这份文件（第 7 节、第 10 节用得最多），整理时只在节内调整，不改编号、不删节。
- **这里只放现行的和最近的**（店主 2026-12-25 让清理长期文档）。更新记录留最近两周左右，迁移号登记留最近的十来条；更早的原样在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)（历史记录）与 [`ROADMAP_MIGRATIONS.md`](ROADMAP_MIGRATIONS.md)（迁移号登记）。这份文件又长过 150 KB 左右时，改到它的会话顺手把最旧的搬过去，只搬不改。

**2026-12-28 · 顾客小程序在线客服（MP40）**　主线为 [#1050](https://github.com/tiebanyinshi/yuzu-2.0/issues/1050) 登记独立的 `mp.support`，暂不默认授予客服部。小程序线 0.6.0 接入时，坐席可以单独接待和回复，维护内容的权限不含查看私聊。

**2026-12-28 · ERP 数据管理中心去掉复核二审**　店主拍板先取消分人复核二审，改为原表预检后填凭据与说明一步直接发布，保留版本记录撤下与本人回退，兼容已有历史待复核旧单本人直接发布或退回。见 [ERP 说明](ERP.md#数据管理中心)。

**2026-12-22 · ERP 数据管理中心（方案 B）**　先接单店单营业日 Excel 预检与发布、历史回退与撤下、董事会手机及电脑只读汇总。见 [ERP 说明](ERP.md#数据管理中心)。原表匹配和实际口径待同店同日比对。财务审批二期暂缓。

**2026-12-17 · CRM 设备登记表**　按部门统计表中的台数逐台编号，导入后可单独新增、查找、修改归属和删除。见[硬件连接第 4.1 节](HARDWARE.md)。

**2026-12-14 · 饮品扫码域名（YM4）**　单款和批量导入默认使用本服顾客端域名，允许手动修改。批量更新已公开的饮品时保留原链接。详见 [标签与票据](PRINT_DESIGN.md)。

**2026-12-13 · 汤崎打印样式**　在 CRM 设置的电子菜单旁维护和发布版式、饮品介绍，按设备启用 C 款杯贴、水吧与果吧制作单、顾客结账单。杯贴二维码关联本店发布的饮品资料，含原料说明和可选的营养、过敏原、咖啡因及报告。先在本地验证模板和打印指令，再用门店实机核对定位、扫码和切纸。

## 1. 现状（2026-12-25）

这一节是 2026-12-25 重写的快照，只写从仓库里核对得到的。原来那一版（2026-10-29 起逐条追加到 11 月）原样在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)。

- **代码**：`main` 在 v8.5.196。迁移文件 653 个，最新编号 `1142`；用例文件 1,008 个，浏览器验收 240 个文件；`docs/` 下文档 372 份。这些数天天在变，要用的时候现数（`node scripts/yuzu.mjs status`）。
- **做到哪了**：初期开发（飞书需求 RQ-001～RQ-008）2026-11-03 收口，正式版从 8.0.0 起（店主 2026-11-07）。此后按店主逐条交代的需求连续开发；最近两周合进主线的事在最下面「更新记录」。
- **怎么合进主线**：云端 Claude 开发、提 PR。最后一个提交的 CI 全绿以后自己上车，合并列车在最新 `main` 上合好、跑全量，通过了才到站并打版本标签；到站以后会话自己收尾、归档，都不用等店主点头（店主 2026-12-25；[协作约定](COLLAB.md)第 2、5 节，[合并列车](MERGE_FLOW.md)第 3.2 节）。审查从 2026-12-10 起暂停，合并只看 CI。
- **谁做什么**：第 7.1 节。工作线有主线、前端线、员工小程序线、顾客小程序线、bug 修复线、附件库外线、进化线，范围见[协作约定](COLLAB.md)第 1、2、4 节。
- **现场状态不在这里写**。测试服、影子运行、切换走到哪一步，哪台机器在跑哪个版本，以现场回读为准（`node scripts/yuzu.mjs probe`，[跨机器交接](WORKSPACE.md)第 4 节）；要到现场核对的事在 [#941](https://github.com/tiebanyinshi/yuzu-2.0/issues/941)。第 3 节里程碑表的「状态」一列停在 2026-10-30，没有随后来的进展更新，**不要据此判断现在的上线进度**，等店主或本机角色回填。
- **等店主定的**：`PENDING_DECISIONS.md` 里状态写「待确认」的条目。

## 2. 目标与原则

- **越快越好地用真实业务测试**：按里程碑推进，不按日历；一步的条件满足了就往下走，能并行的并行。
- **首个正式版本 R1** = 前台收银 + 会员储值 + 交班日结 + 打印 + 部署运维。资金改动面尽量小：R1 只有一个资金候选版本（迁移 `017`）。餐饮、水吧、按摩 / SPA 都用价目表项目挂到手牌（不用手动金额行，以后才能按项目补出部门营业额）；技师归属与提成在切换前以纸质钟单为准；客房、押金、后厨、后勤库存先沿用现行流程（做法见第 9 节）。
- **先测试服，再影子运行，最后切换**：测试服上按真实业务演练；正式服先「影子运行」（新旧双录、旧流程仍是正式账、每晚对账），零未解释差异再切换。影子库和切换后的正式库是两个全新的数据卷。
- **任何时候只有一个正式记账库**：系统没有离线队列，也没有双库同步，两处同时记账一定会变成两本账。

## 3. 里程碑

> 下表「状态」一列停在 2026-10-30，之后没有更新。现在走到哪一步以现场回读为准（第 1 节）。

| 里程碑                          | 做到什么                                                                                 | 进入下一步的条件                                           | 状态                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 · G3 收口                    | 收银、交班、日结测到放行（PR #1 已合并进 `main`）                                        | G3A / G3B 通过（没有未关闭的资金类 P1）                    | 进行中                                                                                                                                                                                                                                                                                                                                                                                                               |
| M1 · 测试服上线（与 M0 并行）   | 云服务器 A 上的测试服装着真实柜号与价目表，用 `main` 上最新的版本立即上线                | 测试服可访问；tailnet 之外打不开                           | 未开始                                                                                                                                                                                                                                                                                                                                                                                                               |
| M2 · R1 开发（两条轨并行）      | 资金轨 R1.2（迁移 017）与平台轨 R1.3–R1.6 完成                                           | 资金轨过 G-R1；平台轨各 PR 过 T0                           | 开发完成：R1.2（v0.4.0）、R1.9（v0.5.0）已合并，待 G-R1；平台轨 R1.3–R1.5 完成，R1.6 的自动化回归由测试会话做                                                                                                                                                                                                                                                                                                        |
| M3 · 线下业务演练（在测试服上） | 用真实柜号、价目、票种、岗位把整天营业走几遍，含断网、重启、实机打印；按实际业务调整规则 | 值班经理与收银员都通过上岗考核；规则签认；操作材料店主审定 | 未开始                                                                                                                                                                                                                                                                                                                                                                                                               |
| M4 · 正式服 + 影子运行          | 正式服就位，影子库新旧双录、每晚对账；旧流程仍是唯一记账来源                             | 过 G-影子 即可开始（不必等 G-R1）；结束条件见 G-切换       | 未开始                                                                                                                                                                                                                                                                                                                                                                                                               |
| M5 · 切换                       | 营业日 06:00 冻结 EBC、当场导入余额，启用另一个全新的正式库                              | 导入总数与 EBC 一致；首日零未解释差异                      | 未开始                                                                                                                                                                                                                                                                                                                                                                                                               |
| M6 · 扩展                       | 切换后逐个上线：S6 技师 → S5 餐饮 → S7 客房，以及第 10 节其余事项                        | 各自门禁                                                   | S6 第一步（技师名册、挂项目选技师、技师业绩）在 v0.7.0、第二步（钟房看板、轮钟排队、上下钟计时、提成）在 v0.7.1 开发完成，技师功能默认关闭，等 G6 验收；S5 餐饮第一步（出品档口、点单、厨房出品屏、估清）在 v0.7.2 开发完成，餐饮功能默认关闭，等 G5 第一部分验收；S7 客房在 v0.7.4 开发完成、v0.7.5 修正代码审查意见，客房功能默认关闭，等 G7 验收（店主 2026-10-31 定：CI 通过即合并，验收合并后补做）；其余未开始 |

**最早预估**（一切顺利时，不是承诺；每多一轮验收往返约顺延半天到一天）：今晚到 10-30，G3 第 4 轮复测、测试服上线；G3B 放行后两条轨并行开发，同时在测试服演练；约 11-02 至 11-03 起影子运行；最早 11-05 06:00 切换。

各里程碑的分工：

- **M0**：PR #1 开发会话按第 4 轮复测意见修复。Codex 在 v0.3.0（或 v0.3.1）上复测 G3A / G3B 全项（含 Batch 2.4c / 2.4d）。首次全套 E2E 的 3 个失败：竖屏「充值后马上消费」已查明并在 v0.3.1 修复；门店电脑「消费响应丢失后重新登录超时」未复现，需要 Codex 附 error-context 与 trace；不靠重跑通过。Gemini 复审交班与结账的锁协议。
- **M1**：店主准备云服务器 A 和 Tailscale，门店 1 台前台电脑和 1 台 iPad 加入 tailnet，给员工建测试账号。Codex 按 [测试服部署手册](DEPLOY_TEST_SERVER.md) 部署演练库与演示库并冒烟。
- **M2**：R1.2（v0.4.0）合并后，资金轨与平台轨剩下的开发都由开发会话做（第 7 节，店主 10-29 调整）。资金改动当天合成一个候选 SHA；测试会话在独立演示库预检，店主安排的 AI 在门店本机与测试服做真机测试，Gemini 并行审 diff。Gemini 同时起草运营材料（R1.7）。
- **M3**：店主带值班经理、收银员演练接待、挂账、结账（现金 / 扫码 / 储值 / 团购 / 优惠）、反结账、交班、日结；先培训值班经理，再培训收银员。在店主电脑的独立库里预演 EBC 导出与导入（真实数据不发给云端会话）。
- **M4**：Codex 做 G-影子 检查后开始影子运行，每晚只读生成对账包。差异分三类登记（系统缺陷 / 操作失误 / 规则不一致），系统缺陷当天进修复队列。
- **M5**：go/no-go 会由店主拍板，书面结论贴到 PR。按 G-导入 执行，之后每天 G-日结。切换用的版本号为 8.0.0（店主 2026-11-07，原定 1.0.0；在 PR 里改版本号，合并后 CI 自动打 `v8.0.0`）。

## 4. R1 任务

R1 是首个正式版本的范围（前台收银、会员储值、交班日结、打印、部署运维，第 2 节）。它的开发项 2026-10-30 都已合并，初期开发 2026-11-03 收口。逐条的任务表原样在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)「第 4 节 R1 任务」，别处写的「ROADMAP 第 4 节」指的就是那张表。

## 5. 门禁

阻断项沿用 AGENTS.md（账错、串单、越权、数据丢失、重复扣款、破坏旧模块自检），另加两条，分别在 R1.2、R1.3 落地后适用：**有收款不属于任何班次**（v0.3.x 允许不开班收款，这是设计行为）；**环境标识或 SHA 显示错误**。

| 门禁                   | 时点                  | 放行条件                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G3A / G3B              | M0                    | `3e7ceca`（或之后的修复 SHA）上 `HANDOFF_G3.md` 全项、Batch 2.4c / 2.4d 通过；首次全套 E2E 不靠重跑通过；没有资金类 P1                                                                                                                                                                                                                                                                                       |
| T0                     | 每个 PR               | typecheck、全部集成测试、build；四套演示数据 check 全 ✓，库存、前台、结账三套与固定预期一致；从上一发布 SHA 的演示库升级后 check 全 ✓；三个视口 E2E 与完整收银 E2E，1280×720 与手机视口冒烟，跑完后 check 全 ✓（v0.3.4 起都在 CI 里）。测试会话在独立演示库预检（全量测试、从上一发布版本升级、各视口 E2E、自动化回归），问题按 P1 / P2 发在 PR 上。CI 不绿或有未关闭的 P1 不合并；Gemini 可并行审读         |
| G-R1                   | 资金轨候选 SHA        | 凡改结账、钱包、交班、日结、授权、导入或带迁移的改动，当天合成一个完整候选 SHA；测试会话在新建的独立演示库复测（含自动化回归与并发用例），店主安排的 AI 在门店本机与测试服做真机测试，Gemini 并行审 diff；没有 P1 才放行。Codex 不参与这一关                                                                                                                                                                 |
| 测试服                 | 任何 SHA 进正式服之前 | 先在演示库冒烟（登录、接待、挂账、结账、交班、日结、打印预览、check 全 ✓），再在约定窗口更新演练库                                                                                                                                                                                                                                                                                                           |
| G-影子                 | M4 开始前             | G3A / G3B 已放行；影子库 `APP_ENV=production`、全新数据卷，标识「影子运行·不作数」与 SHA 正确；747 柜号各组数量、29 项价目、票种票价核对无误；check 全 ✓；从异地备份恢复的演练指纹一致；实机打印成功；告警能收到；影子期唯一记账来源声明已张贴。不要求 G-R1 已过（旧流程仍是正式账）。正式服放云端时另加：全部终端走 Tailscale 或加固已完成，4G 切换实测通过。Codex 真机验收并签字                           |
| G-切换                 | M4 → M5，店主拍板     | G-R1 已放行；切换前最后连续 2 个影子营业日（最少 1 个包含全部交班的完整营业日）跑在拟切换的同一个完整 SHA 上，门票、项目、收款方式、团购、储值逐会员扣款与本金 / 赠金拆分、现金实点都零未解释差异；EBC 导入彩排控制总数一致；回滚演练通过；每位收银员独立完成至少 3 次收银和 1 次交班；没有未关闭的资金类 P1 / P2；Codex 真机验收并签字（切换当场的 G-导入 同样由 Codex 在场核对）；go/no-go 书面结论贴到 PR |
| G-导入                 | 切换当场              | EBC 停止储值 → 导出 → 预览错误为 0 → 人数、本金、赠金、累计充值与控制总数分毫不差 → 导入 → check 全 ✓ → 两人抽查随机 20 位加余额最高的 10 位（含 VIP 等级）→ 立即备份。任何一项不符就不开放储值，退回旧流程                                                                                                                                                                                                  |
| G-日结                 | 切换后每天            | check 全 ✓；指纹连续；营业口径与微信、支付宝、银行卡、团购后台和现金实点一致；没有不属于任何班次的收款；最新备份不超过 90 分钟。任何红灯当天停止发布                                                                                                                                                                                                                                                         |
| G-热修                 | 任何进入正式服的变更  | 过了对应门禁的完整 SHA；在部署窗口内升级，前台暂停，升级前备份记指纹，升级后 check 比对，观察 30 分钟                                                                                                                                                                                                                                                                                                        |
| G4 / G5 / G6 / G7 / GX | M6                    | 后勤试点 / 餐饮 / 技师 / 客房 / 扩展，沿用原排期表的验收场景                                                                                                                                                                                                                                                                                                                                                 |

## 6. 环境与部署

**店主 2026-11-07 改定**：门店 Mac mini 跑内网测试服，阿里云服务器跑外网正式服；独立测试与本地开发另算。正式版 8.0.0 发版前的检查、正式服上线前要做的与要店主定的（Z1–Z5）见 [`docs/RELEASE_V800.md`](RELEASE_V800.md)。原定（10-29）是测试服在阿里云深圳、正式服放门店 Mac mini、「云服务器 B 先不买」，这一版作废，原来的考虑留在表后供参考。国内构建照旧用 `NODE_IMAGE`、`POSTGRES_IMAGE`、`NPM_REGISTRY` 指向国内源并配 Docker 镜像加速；告警推企业微信群机器人（地址不进 GitHub）。

| 环境                            | 放在哪                                                                    | 数据                                                                                                                                                                                           | 访问与更新                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 外网正式服                      | 阿里云服务器（用哪台见 Z2），Compose 项目 `yuzu-prod`                     | `APP_ENV=production`、`YUZU_INSTANCE=prod`（「正式服」），真实业务数据；期初余额、柜号、价目表只在这里导入（要店主同意）                                                                       | 备案前只经 Tailscale：安全组关闭全部公网入站（包括 22）；`APP_PORT` 写成 `127.0.0.1:8080` 或 `<Tailscale 地址>:8080`，端口只开在这个地址上（Docker 发布的端口会绕过主机防火墙）。备案、加固做完以后 Caddy 开 443。门店前台经 Tailscale（或 Mac mini 做子网路由）连；门店的网口打印机经 Mac mini 的子网路由。只在店主批准的低峰窗口更新 |
| 影子运行                        | 正式服那台的另一个 Compose 项目 `yuzu-shadow`                             | `YUZU_INSTANCE=shadow`（「影子运行·不作数」），装真实主数据、预演 EBC 导入                                                                                                                     | 同上；T0 时正式服接管，影子库停用、备份归档                                                                                                                                                                                                                                                                                            |
| 内网测试服 · 演练库（主用）     | 门店 Mac mini（[部署手册](DEPLOY_MAC_MINI.md)），Compose 项目 `yuzu-test` | `APP_ENV=production`（拒绝演示数据；演练库上不执行任何 seed 命令）、`YUZU_INSTANCE=test`（「测试服·不作数」）；导入真实的 747 个柜号与汤崎价目表核对票种票价；员工用测试账号；不放真实会员数据 | 员工专用局域网与 Tailscale；路由器做固定 IP、不做端口转发。只在约定窗口更新到最新的已过 CI 的 `main` SHA                                                                                                                                                                                                                               |
| 内网测试服 · 演示库             | 门店 Mac mini，Compose 项目 `yuzu-demo`                                   | `APP_ENV=development`、`YUZU_INSTANCE=demo` + 演示数据（登录页会显示演示账号密码）                                                                                                             | 同上，绝不对公网开放；供 Codex 与店主安排的 AI 冒烟、真机测试，可随 `main` 更新                                                                                                                                                                                                                                                        |
| 恢复演练与应急冷备              | 门店 Mac mini 的临时 Compose 项目（或店主的 Mac）                         | 平时不运行；从正式服的异地备份恢复、check、比对指纹后删库                                                                                                                                      | 仅店主与 Codex；私钥由店主带来，用完删除；任何时刻只允许一个可写实例                                                                                                                                                                                                                                                                   |
| 独立验收库                      | 测试会话的云端环境；Codex 与店主安排的 AI 各自的电脑                      | 按提测 SHA 新建的演示库 / 测试库                                                                                                                                                               | 各自使用；严禁指向门店库、测试服或正式服                                                                                                                                                                                                                                                                                               |
| 本地开发                        | 开发会话的云端环境、各自的电脑                                            | 同上                                                                                                                                                                                           | 同上                                                                                                                                                                                                                                                                                                                                   |
| 门店现有试用实例（8080，trial） | 门店 Mac                                                                  | 早期试用库                                                                                                                                                                                     | 测试服上线后停用（店主决定），不转正，数据不迁入正式服；Mac mini 改做测试服前先备份归档                                                                                                                                                                                                                                                |
| 原测试服 A（阿里云深圳）        | —                                                                         | —                                                                                                                                                                                              | 改做正式服的话，先撤掉演练库、演示库并备份归档（Z2）                                                                                                                                                                                                                                                                                   |

- **原来为什么正式服放门店（10-29，11-07 起改放云上）**：系统不能离线，正式服在云端时门店外网一断，前台就不能接待和结账；放在门店，外网断了局域网照常收银，部署手册也是按 Mac mini 写的（还没在门店 Mac mini 上实测，手册要随 R1.4 更新）。放云端的好处是不用维护门店硬件，代价是月租、外网依赖和加固工作。正式服放云上以后，外网断了的应对（4G / 5G 自动切换、纸质应急单）与其他要做的见 `docs/RELEASE_V800.md` 第 2.3 节。
- **Mac mini 的自动登录与 FileVault**：macOS 开了 FileVault 就不能自动登录，而 Docker Desktop（或 OrbStack）和 Tailscale 要自动登录后才能在断电重启后自己恢复。店主已定：开机自动登录、不开 FileVault，用上锁的机柜、普通账户自动登录、`.env` 权限 600、备份 age 加密来补偿。
- **备份**：v0.3.3 起每小时 `pg_dump`，每份在临时库恢复核验、记下数据指纹（此前每天一次，丢数据的窗口最长约 24 小时）；每小时备份的异地副本随 R1.4 后续版本加上。恢复演练在店主的 Mac 上做：G-影子 前一次、切换前一次，之后每周一次，要求 check 全 ✓、指纹一致。云端只收密文，不放能解密备份的私钥；只有正式服放云服务器 B 时，才在云端做自动恢复演练。R1.4 完成后 RPO ≤ 1 小时，RTO 约 30–60 分钟。正式服放阿里云以后（11-07）：每小时的备份照旧在正式服上做，异地副本改传到门店 Mac mini（经 Tailscale），照旧加密传 OSS，再开云盘自动快照；恢复演练在 Mac mini 上做。
- **发布顺序**：`main`（CI 全绿）→ 测试服演示库冒烟 → 演练库（约定窗口）→ 店主批准 → 正式服低峰窗口（工作日，每天最多一次；周末与切换日不更新）。窗口内：前台暂停改纸质单 → 备份并记指纹 → `./scripts/update.sh <完整 SHA>` → check 全 ✓、比对指纹 → 观察 30 分钟。迁移只进不退，所以回退 = 上一版镜像 + 恢复升级前备份 + 按纸质单补录。Codex 在店主批准的窗口内发布，并在 PR 留发布记录（SHA、迁移、前后指纹）。
- **故障分级**：应用无响应先在 5 分钟内重启；10 分钟没恢复，改用预编号的纸质应急单；整机 30 分钟修不好，由店主决定启用冷备：确认原机已停写后，把最近一份备份（R1.4 完成后不超过一小时）恢复成临时正式库。切回时先停临时库，整库迁回，指纹一致后再开放。任何时刻只允许一个可写实例。外网中断时，正式服在门店则照常收银（扫码失败改收现金）；在云端则改用纸质单并切到 4G 线路。
- **公网访问加固清单**（正式服放阿里云、备案后对公网开放之前做完；8.0.0 已做 `COOKIE_SECURE` 透传、`TRUST_PROXY`、`APP_PORT` 写「地址:端口」的说明（看门狗跟着认）、防嵌入与 Referrer 响应头，按 IP 限流等剩下的见 `docs/RELEASE_V800.md` 第 2.3 节）：HTTPS 反向代理；compose 透传 `COOKIE_SECURE=true`（现在没传）；Fastify 开 `trustProxy`；反向代理原样透传 Host（同源校验比较 Origin 与 Host，否则所有写操作 403）；按 IP 限流（现在按用户名在内存里计数，别人能反复把店主账号锁住）；安全响应头；中国内地服务器用域名 + 443 先完成 ICP 备案（通常要两三周）。

## 7. 多 AI 分工与规则

这一节三块：现行分工（7.1）、长期规则（7.2）、迁移号登记（7.3）。分支、PR、报告、合并与收尾的细则在[协作约定](COLLAB.md)，合并列车在 [`MERGE_FLOW.md`](MERGE_FLOW.md)，审查在 [`REVIEW.md`](REVIEW.md)，这里不重复。2026-12-25 以前这一节里按版本逐条写的迁移号登记搬到了 [`ROADMAP_MIGRATIONS.md`](ROADMAP_MIGRATIONS.md)，当时的几段授权、版本号登记与两条开发线的来由搬到了 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)，原文没有改。

### 7.1 现行分工

**现行分工（店主 2026-12-14）**。云端开发由 Claude 负责，本机工作由 Gemini 承接。保留工作线与进行中的任务。分支、目录、报告、合并权限和冲突处理统一看[协作约定](COLLAB.md)，跨机器对照看[交接步骤](WORKSPACE.md)。历史记录的模型名只描述当时执行人。

| 职责       | 交付                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------- |
| 云端开发   | 从最新主线独立开发，PR 交付代码、回归用例、完整提交、范围、限制，跟进检查和自己的主线合并 |
| 本机协作   | 协调既有任务，独立验收正式标签，小修按边界开 PR，按店主授权逐套核验运行版本、备份与恢复   |
| 专项工作线 | 沿用前端、员工端、顾客小程序和独立测试的目录与职责。顾客小程序 PR 由店主合并              |
| 店主       | 经营决策、真实数据、发布授权与现场验收                                                    |

### 7.2 长期规则

- **只有开发会话改业务代码**（店主 10-29 调整：此前资金轨、平台轨两个会话分文件并行，合并时冲突越来越多；店主 2026-11-03 起开发会话按目录分主线、小程序线两条，见下「两条开发线」）。测试会话只改测试、演示数据和测试文档；它新增的回归用例放在单独的文件里（例如 `tests/regression/`、`e2e/regression/`），不改开发 PR 自带的用例，要改时先在 PR 上说明。开发 PR 改了业务口径、固定预期必须跟着变时，在同一个 PR 里改，并在 PR 说明里逐条写明，由测试会话复核；新增演示场景由测试会话做。CI 的测试步骤归测试会话，开发会话只在构建或运行条件变了时改 CI，并在 PR 里写明。编码不派子代理扇出。
- **测试评论**：测试会话关注 `main` 的每次提交与开发会话的每个 PR；发现的问题评论在开发会话当前开着的 PR 上（开发会话订阅了自己的 PR，会收到通知）；已合并代码里的问题、没有开着的 PR 时开 Issue（店主 2026-12-10 起会话做完就收尾，不留占位的草稿 PR，`docs/COLLAB.md` 第 5 节），开头写「测试会话」，与其他验收评论一样写明完整 SHA、环境、实际验证范围、未测项、复现步骤与 P1 / P2（见 AGENTS.md）。开发会话修好后在新 SHA 上请它复测，旧 SHA 的通过记录不能替代。分成两条开发线以后，报告与验收评论按 AGENTS.md「四个 AI 按线协作」发：第一行写线、PR 号（或 `main` 的版本标签）与完整 SHA，按改到的文件归线。
- **候选版本**：资金改动当天合进同一个候选 SHA 一次提测，验收报告逐条给结论。验收往返是主要瓶颈（G2 到第 3 轮才放行）。
- **真实数据不离开店主设备**：会员余额、员工名单只在店主电脑与正式服上处理；云端会话只看脱敏的表头样例。
- **冲销类操作留痕**：反结账、降档或改免票、优惠 / 免单统一走「当场授权 + 原因」，并进入每日异常清单；R1 不按 #3 放宽店员的冲销权限。
- **版本号**：正式版从 8.0.0 起（店主 2026-11-07）。2026-12-06 起版本号与标签由 CI 在合并后自动递增，日常 PR 不改 `package.json`；只有店主明确要升主版本或次版本时在 PR 里改。部署只用 `main` 上的版本标签或完整 SHA。细则在[协作约定](COLLAB.md)第 2 节；v0.3–v0.7 各版的版本号登记原文在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)。
- **两条开发线（顾客小程序，店主 2026-11-03）**：小程序线只写自己的目录（`miniprogram/`、`src/gateway/`、`src/server/modules/mp/`、`src/client/features/mp/`、`src/shared/mp.ts`），登记处只加挂接的几行，不改 yuzu 的版本号；会员、钱包、券、结账、前台的核心只由主线改，CI 的「线范围」检查兜底。范围与流程见 [`GEMINI.md`](../GEMINI.md) 与 `docs/MINIPROGRAM.md` 第 8 节；立线时的迁移号分配原文在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)。

### 7.3 迁移号登记

- **迁移号先登记再使用**（店主 2026-12-10 起：先在 [Issue「迁移号登记」](https://github.com/tiebanyinshi/yuzu-2.0/issues/384) 评论占号——评论一发所有会话马上看得到，谁先谁后以那里为准——再照旧在这一节补一行；来由见 `docs/MERGE_FLOW.md` 第 3.3 节。店主 2026-12-16 定 FJ52 / JG23：三位号快用完，新迁移从 `1000` 起用四位号（`1000`–`9999`，不以 0 开头），仍在 #384 占号、仍在这一节补一行；迁移按编号数值执行，`1000_` 排在 `993_` 之后，规则在 `scripts/check-migrations.mjs`）。
- **专项线的号段**：顾客小程序线的迁移叫 `NNN_mp_<用途>.sql`，预留 `170`–`179`（[`GEMINI.md`](../GEMINI.md)）；员工小程序线叫 `NNN_staffmp_<用途>.sql`，预留 `650`–`659`。两条都由 CI「线范围」核对。
- **怎么登记**：#384 评论占号以后，在下面的清单最后接一行，写用途、文件名、改不改已有数据、回滚脚本在哪。清单只留最近的十来条；更早的（`017` 起）在 [`ROADMAP_MIGRATIONS.md`](ROADMAP_MIGRATIONS.md)。查某个号是谁的，先看 #384，再搜那一份。

- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-7952403005) · #960 数据管理中心，`1081_board_releases.sql`、`1082_board_releases_validate.sql` 新增按店按营业日的复核发布版本与操作作废约束。回滚见 [1082](rollback/1082_board_releases_validate.down.sql)、[1081](rollback/1081_board_releases.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-7987178264) · 对客按摩双 APK 设备绑定（店主 2026-12-23，`docs/ROOM_TERMINAL.md` 第 11 节，GM10–GM14），`1087_guest_massage_devices.sql` 新表 `guest_massage_devices`（每只 APK 一行：设备钥匙摘要、6 位终端号、绑定位置；外键与 CHECK 先 `NOT VALID`，不改已有表与数据）、`1088_guest_massage_devices_validate.sql` 不开事务 `VALIDATE`。回滚见 [1088](rollback/1088_guest_massage_devices_validate.down.sql)、[1087](rollback/1087_guest_massage_devices.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-7987950558) · 防并发每周冲突统计，`1089_desk_conflict_daily.sql` 新增按店按天累加的次数表（不记是谁、哪位客人），不改已有表。回滚见 [1089](rollback/1089_desk_conflict_daily.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8043340096) · 部门资产整套（`docs/DEPT_ASSETS.md`）占 `1097`–`1126`，六条分工线各用一段。底座 `1097_dept_assets_base.sql`、`1098_dept_assets_base_validate.sql` 新增物品小类与管法、小仓里的位置与每样东西放哪，`materials`、`asset_cards` 只加可空列，不改已有数据。回滚见 [1098](rollback/1098_dept_assets_base_validate.down.sql)、[1097](rollback/1097_dept_assets_base.down.sql)。A 线 `1099_dept_assets_category_perms.sql`、`1100_dept_assets_category_perms_validate.sql` 把「维护档案」拆出物品分类与部门档案两项权限（原来有的都补上）、加两种操作编号。回滚见 [1100](rollback/1100_dept_assets_category_perms_validate.down.sql)、[1099](rollback/1099_dept_assets_category_perms.down.sql)。`1101_dept_cost.sql`、`1102_dept_cost_validate.sql` 给虚拟资产与资产卡片各加一个分摊月数（可空），加「看全部部门的使用成本」权限。回滚见 [1102](rollback/1102_dept_cost_validate.down.sql)、[1101](rollback/1101_dept_cost.down.sql)。`1103` 没用到。B 线用 `1104_dept_place_ops.sql`、`1105_dept_place_ops_validate.sql` 放宽操作编号的类型（`dept_place`、`inv_doc` 的确认作废），回滚见 [1105](rollback/1105_dept_place_ops_validate.down.sql)、[1104](rollback/1104_dept_place_ops.down.sql)。C 线盘点用 `1108_dept_counts.sql`、`1109_dept_counts_validate.sql`：新增一次盘点、盘到哪一处、点出来多少、提交结果四张表与操作类型 `stock_count`，不改已有数据。回滚见 [1109](rollback/1109_dept_counts_validate.down.sql)、[1108](rollback/1108_dept_counts.down.sql)。第二个 PR 用 `1110_dept_count_assets.sql`、`1111_dept_count_assets_validate.sql`：盘点里设备与虚拟资产的结果、提醒过的期数两张表，`stock_counts`、`stock_count_spots` 各加一列。回滚见 [1111](rollback/1111_dept_count_assets_validate.down.sql)、[1110](rollback/1110_dept_count_assets.down.sql)。`1106_asset_scrap_requests.sql`、`1107_asset_scrap_requests_validate.sql` 新增设备报损申请与照片，审批单、操作编号各加一类，回滚见 [1107](rollback/1107_asset_scrap_requests_validate.down.sql)、[1106](rollback/1106_asset_scrap_requests.down.sql)。E 线用了 `1117_request_holds.sql`（申购留货与变动记录、走哪条路、单样免审批天数、审批中心「申购（超量）」）、`1118_request_holds_validate.sql`、`1119_request_create_positions.sql`（各部门都能提申购），第二批用了 `1120_dept_minimums.sql`（部门最低数量、每天算过的记录、两类操作编号）、`1121_dept_minimums_validate.sql`，`1122` 没用上，回滚见 [1121](rollback/1121_dept_minimums_validate.down.sql)、[1120](rollback/1120_dept_minimums.down.sql)、[1119](rollback/1119_request_create_positions.down.sql)、[1118](rollback/1118_request_holds_validate.down.sql)、[1117](rollback/1117_request_holds.down.sql)。
- D 线入库价格用 `1112_receipt_price.sql`、`1113_receipt_price_validate.sql`：新权限「看、核对入库价格」、收货行的送货单实际价、价格差登记与差价单标记，只加表、加可空列，不改已有数据。回滚见 [1113](rollback/1113_receipt_price_validate.down.sql)、[1112](rollback/1112_receipt_price.down.sql)。E 线用了 `1117_request_holds.sql`（申购留货与变动记录、走哪条路、单样免审批天数、审批中心「申购（超量）」）、`1118_request_holds_validate.sql`、`1119_request_create_positions.sql`（各部门都能提申购），回滚见 [1119](rollback/1119_request_create_positions.down.sql)、[1118](rollback/1118_request_holds_validate.down.sql)、[1117](rollback/1117_request_holds.down.sql)。
- D 线部门入库用 `1114_dept_inbound.sql`、`1115_dept_inbound_validate.sql`：部门入库登记、明细、照片三张表，收货单记来自哪张登记，并允许这类收货单没有供应商；不改已有数据。1116 没用，还给后面的人。回滚见 [1115](rollback/1115_dept_inbound_validate.down.sql)、[1114](rollback/1114_dept_inbound.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8043759042) · 团员结账收会员卡、团购券、挂账、港元（CX100，#977），`1137_team_leave_tenders.sql`、`1138_team_leave_tenders_validate.sql`：`tag_deposits` 加照原方式转记的标记、协议单位、港元五列，收款方式在当时的约束上追加挂账；`ar_charges` 加说明；`visit_group_buys` 加离场时抵了多少；三个保护函数把新列加进不可改的那一组。约束先 `NOT VALID` 再 `VALIDATE`，不改已有数据。四种要的列一次建全；会员卡的入口随 1141、1142 上（见下）。有这几种数据时回滚中止。回滚见 [1138](rollback/1138_team_leave_tenders_validate.down.sql)、[1137](rollback/1137_team_leave_tenders.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8043744911) · 储值按每笔充值分开扣、分开退，退款审批，开票防错（店主 2026-12-25，[设计](WALLET_LOTS.md)），占 `1127`–`1136`：`1127`–`1128` 储值分批与跨店结算，`1129`–`1130` 退款新规则，`1131`–`1134` 退款审批，`1135`–`1136` 开票防错（用不上就空着）。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8056351208) · 团员结账打会员折扣（CX104，#1006），`1139_team_leave_discount.sql`、`1140_team_leave_discount_validate.sql`：新表 `team_leave_discounts` 记离场那一刻按哪项权益、付几成、省了多少与他自己付的那几行（一次来访一行，只追加）；自动折扣的规则在当时的约束上追加 `team_member`。外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`，不改已有数据、不补历史记录。有记录、或已经记过这种折扣时回滚中止。回滚见 [1140](rollback/1140_team_leave_discount_validate.down.sql)、[1139](rollback/1139_team_leave_discount.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8058582562) · 团员结账收会员卡（CX100、CX103，#1008），`1141_team_leave_wallet_carry.sql`、`1142_team_leave_wallet_carry_validate.sql`：只放宽 `tag_deposits` 一条约束——原来储值预付退了就一定有撤销单，现在照原方式转记、结账时转到结账单的可以没有（钱在离场时扣一次，结账单的收款行直接指着那张消费单）；普通的储值押金、预付照旧。新约束先 `NOT VALID` 再 `VALIDATE`，不加列、不改已有数据。已经有转过的会员卡预付时回滚中止。回滚见 [1142](rollback/1142_team_leave_wallet_carry_validate.down.sql)、[1141](rollback/1141_team_leave_wallet_carry.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8041538893) · #1015 品牌部工作台与电子菜单优化，`1092_emenu_image_limit.sql`、`1093_emenu_image_limit_validate.sql` 将 `emenu_images` 单张上限由 1 MB 放宽至 10 MB（不改历史旧图，新上传原图直传还原清晰度）。回滚见 [1093](rollback/1093_emenu_image_limit_validate.down.sql)、[1092](rollback/1092_emenu_image_limit.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8083534671) · 物品分类换成门店《SKU 录入》表的 12 个大类、122 个小类（店主 2026-12-26，[设计](DEPT_ASSETS.md)第 3.1 节，DA1、DA11、DA30、DA80–DA82），`1144_material_categories_v2.sql`：换分类表的内容，归在旧小类里的物料退回没归类并记进审计；不加表、不加列，不改物料编码、库存和单据。回滚见 [1144](rollback/1144_material_categories_v2.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8031496564) · 旧货入库临时入口、待补资料与合并（店主 2026-12-24、2026-12-26，[设计](OLD_STOCK.md)，OS1–OS12），`1090_old_stock.sql`、`1091_old_stock_validate.sql`：旧货入库、物品合并两张只追加的表；`materials` 加来历、当时写的名称、并到哪一样三列，`inv_docs` 加来自哪次入库、哪次合并两列；操作编号在当时的约束上追加两类。新列全为空、不改已有数据，外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`。回滚见 [1091](rollback/1091_old_stock_validate.down.sql)、[1090](rollback/1090_old_stock.down.sql)，录好的库存与新物品留着。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8085295829) · 每个部门一个小仓，部门档案跟着组织架构（店主 2026-12-26，[设计](DEPT_ORG.md)，OG1–OG9），`1145_dept_org_link.sql`、`1146_dept_org_link_validate.sql`：`departments` 加可空列 `org_key`（外键、唯一），名称上限从 16 放宽到 40；按组织架构补齐部门（小仓由 029 的触发器建），自带 6 个旧部门空着的停用，没设领料小仓的员工设成岗位所在部门；`org_departments` 加触发器 `org_departments_link`。不动库存、单据、金额。回滚见 [1146](rollback/1146_dept_org_link_validate.down.sql)、[1145](rollback/1145_dept_org_link.down.sql)，建好的部门、小仓与库存留着
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8085295829) · 旧货出库（店主 2026-12-26，[设计](OLD_STOCK.md) 第 3 节，OS13–OS18），`1147_old_stock_out.sql`、`1148_old_stock_out_validate.sql`：`inv_docs.old_stock_id` 的约束从「只能是总仓的初始库存」放宽到「或领到部门小仓的领料单」，操作编号在当时的约束上追加 `old_stock_out`。不改已有数据，CHECK 先 `NOT VALID` 再 `VALIDATE`。回滚见 [1148](rollback/1148_old_stock_out_validate.down.sql)、[1147](rollback/1147_old_stock_out.down.sql)，单据与库存留着
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8087022044) · 「员工食堂」单独一个小仓（店主 2026-12-26，[设计](DEPT_ORG.md) 第 6 节，OS19、OG10），`1151_canteen_warehouse.sql`：没有食堂部门的补一个（小仓由 029 的触发器建），有的接着用；员工食堂设置里的食堂部门指到它。只改数据，不动结构、库存、单据、金额。回滚见 [1151](rollback/1151_canteen_warehouse.down.sql)，小仓与库存留着
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8087829641) · 旧小仓收掉（店主 2026-12-26，[设计](DEPT_ORG.md) 第 7 节，OG3、OG9、OG11、OG12），`1152_old_departments.sql`：仓库守卫只在删整个没用过的部门时放行；加函数 `yuzu_drop_department`、`yuzu_take_department`；自带的旧部门没用过的删掉，SPA 用过的整个改成康美部。不动表结构、库存、单据、金额。回滚见 [1152](rollback/1152_old_departments.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8088212079) · 新建和导入 SKU 按门店《SKU 录入》表的必填选填核对（店主 2026-12-26，[设计](ERP_V11.md)第 4.4 节，ES57–ES64），`1153_material_issue_unit.sql`、`1154_material_issue_unit_validate.sql`：`materials` 加品牌、领用单位、领用换算三列，都带常量默认值，不改已有数据；CHECK 先 `NOT VALID` 再 `VALIDATE`。回滚见 [1154](rollback/1154_material_issue_unit_validate.down.sql)、[1153](rollback/1153_material_issue_unit.down.sql)，会丢掉填过的品牌和领用单位
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8089963274) · 技师项目信息照价目表自动同步（店主 2026-12-26，[设计](PRICE_CATALOG.md)第 19 节，PC38–PC46），`1155_massage_item_sync.sql`、`1156_massage_item_sync_validate.sql`：加只追加的表 `service_item_spec_history`（照价目表改时长、分类以前是什么样，旧单提成照旧）；`service_items` 加 `catalog_stop_at`、`catalog_category_kept` 两列，可空或带常量默认值，不改已有数据；外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`。回滚见 [1156](rollback/1156_massage_item_sync_validate.down.sql)、[1155](rollback/1155_massage_item_sync.down.sql)，回滚后旧单提成按项目现在的时长、分类算
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8092120549) · 差评公示三步流程改造与修改权升级（店主 2026-12-26，[设计](CS_REVIEWS.md) 第 10 节，KF25–KF30，#1027），`1157_cs_reviews_v3.sql`、`1158_cs_reviews_v3_validate.sql`：新增 `cs_review_cc_staff` 记录登记/编辑时按涉及部门展开勾选抄送且享有部门回复权限的员工；更新 `yuzu_cs_review_guard()` 支持未闭环受控编辑、一步闭环与闭环后修改对客回复（原始事实只读、严禁删除）；`cs_review_departments` 改为未闭环可调、闭环锁死；`cs_review_events.kind` / `cs_review_sends.kind` 追加 `edit`；外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`，不改已有数据。回滚见 [1158](rollback/1158_cs_reviews_v3_validate.down.sql)、[1157](rollback/1157_cs_reviews_v3.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8114764564) · 旧部门归并修好，旧部门收掉（店主 2026-12-27，[设计](DEPT_ORG.md) 第 7 节，OG3、OG12、OG18），`1159_old_departments_quota.sql`：每周备用金额度公示不再算部门用过，换 `yuzu_drop_department`，`gf_quota_weeks` 的禁删触发器只在删整个没用过的部门时放行；自带的旧部门没用过的删掉，用过的前台归前厅部、餐饮归餐饮部、水吧归娱乐部，浴区停用。不动表结构、库存、单据、金额。回滚见 [1159](rollback/1159_old_departments_quota.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8114775098) · 发卡台「异常待办、高风险、异常手牌」并成「客人待处理、手牌待处理」（店主 2026-12-27，[设计](GUEST_PENDING.md)，GP1–GP12），`1160_guest_pending.sql`、`1161_guest_pending_validate.sql`：新增只追加的表 `visit_handlings`（处理了一次记一行），操作编号与「确认作废」在当时的约束上追加 `guest_handled`；不改已有数据，外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`。回滚见 [1161](rollback/1161_guest_pending_validate.down.sql)、[1160](rollback/1160_guest_pending.down.sql)，会丢掉「已处理」记录。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8115107296) · 物料全部覆盖导入能退回（店主 2026-12-27，[设计](ERP_V11.md)第 4.8 节，ES85–ES91），`1162_material_import_undo.sql`、`1163_material_import_undo_validate.sql`：加两张只追加的表 `material_import_snapshots`（每次全部覆盖留的底）、`material_import_reverts`（谁退回了哪一次）；外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`，不改已有数据。回滚见 [1163](rollback/1163_material_import_undo_validate.down.sql)、[1162](rollback/1162_material_import_undo.down.sql)，回滚后以前的全部覆盖不能再退
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8116672818) · 网吧管理系统 N1、N2（店主 2026-12-27，[设计](NETCAFE.md) 第 11 节），`1164_netcafe.sql`、`1165_netcafe_validate.sql` 新建机位、游戏库、只追加的游戏启动记录与管理操作回执。回滚先执行 [1165](rollback/1165_netcafe_validate.down.sql)，再执行 [1164](rollback/1164_netcafe.down.sql)。已有资料时拒绝自动回滚。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8117015117) · 新增「跨部门批量开通员工账号」权限配置（店主 2026-12-25），`1166_hr_import_cross_dept.sql`：先记 `position_config_log` 再给 `hr.lead`（人力行政部负责人）追加默认建议权限 `hr.importCrossDept`，不改表结构与已有员工账号、档案、业务数据。回滚见 [1166](rollback/1166_hr_import_cross_dept.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8118518136) · 泰格锁具 V4.0 衣柜同步、前台自动联动与柜况权限收敛（店主 2026-12-27，[设计](LOCKERS_V8149.md)第 9 节，GK1、GK3、GK7–GK9），`1167_taige_locker_sync.sql`、`1168_taige_locker_sync_validate.sql`：新增柜况与衣柜远程开柜权限 `frontdesk.lockers`（默认仅授前厅部负责人与员工、总经办，以及全权限的总裁与技术支持部，先记 `position_config_log` 再写 `position_suggestions`）；新建衣柜同步状态表 `locker_sync_states`，外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`，不改已有账本与业务数据。回滚见 [1168](rollback/1168_taige_locker_sync_validate.down.sql)、[1167](rollback/1167_taige_locker_sync.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8122217473) · 收银台优惠权限重构：WCP 四层级、每单总额统一池与券/会员折扣同享开关（店主 2026-12-27 确认开发，[设计](CASHIER_DISCOUNT_WCP.md)，WCP-D1–WCP-D7），`1169_cashier_discount_wcp.sql`、`1170_cashier_discount_wcp_validate.sql`：`coupon_templates` 与 `benefits` 新增 `stackable boolean NOT NULL DEFAULT false`；增量扩展 `bill_line_discounts_tier_check` 与 `visit_ticket_adjustments_tier_check` 支持 WCP 四层级键 `staff` / `dept_lead` / `gmo` / `president`（保留旧键兼容历史行，先 `NOT VALID` 再 `VALIDATE`）；更新 `yuzu_snapshot_checkout_items` 在可同享券/会员折扣与整单优惠同单时扣除 `coupon_base` 防止折上折分摊。不改已有账本与业务数据。回滚见 [1170](rollback/1170_cashier_discount_wcp_validate.down.sql)、[1169](rollback/1169_cashier_discount_wcp.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8140199186) · 泰格锁具 V4.0 离场蓝光待清洁闭环、清扫灭灯双向同步、报警同步发卡台实况与 Docker 柜锁变量透传（店主 2026-12-28，[设计](LOCKERS_V8149.md)第 9.5 节，GK10），`1171_taige_locker_cleaning.sql`、`1172_taige_locker_cleaning_validate.sql`：增量扩展 `hand_tags_service_status_check` 允许 `cleaning`（待清洁/脏柜），增量扩展 `locker_sync_states_desired_mode_check` 与 `locker_sync_states_applied_mode_check` 允许 `out`（泰格离场蓝光待清扫模式），增量扩展 `op_fences_op_type_check` 允许 `locker_clean` 并新建清洁完成幂等表 `locker_clean_ops`，先 `NOT VALID` 再 `VALIDATE`，不改已有账本与业务数据。回滚见 [1172](rollback/1172_taige_locker_cleaning_validate.down.sql)、[1171](rollback/1171_taige_locker_cleaning.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8140892577) · 网吧 N4 扩展联测（不设客机自助开台）（店主 2026-12-28，[设计](NETCAFE.md) 第 10 节），`1173_netcafe_requests.sql`、`1174_netcafe_requests_validate.sql`。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8143692242) · 取消手牌押金 / 预付 10 万硬上限（店主 2026-12-28，YJ1，PR #1081），`1175_shift_blind_counts_bigint.sql`：将交班盲点表 `shift_blind_counts.counted_cash` 从 `integer` 无损扩为 `bigint`（与 `shifts.counted_cash` / `expected_cash` 保持一致），避免单笔或累计超过 int4 上限（约 ¥2,147 万）的大额现金押金在交班盲点提交实点时溢出阻塞交班。不改已有数据。回滚见 [1175](rollback/1175_shift_blind_counts_bigint.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8144268712) · 小程序线 0.6.0 官方客服部在线客服咨询（关联前置 PR #1078、Issue #1050），`1176_mp_support.sql`：新增三张小程序线表 `mp_support_sessions`、`mp_support_messages`、`mp_support_tickets`（含全部外键前缀索引与表/列注释），不改已有表、账本、权限与数据。回滚见 [1176](rollback/1176_mp_support.down.sql)，已有客服记录时拒绝自动回滚。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8144976407) · 数据管理中心去掉复核二审改为一步直接发布（店主 2026-12-28，[ERP 说明](ERP.md#数据管理中心)），`1177_board_direct_publish.sql`、`1178_board_direct_publish_validate.sql`：放宽 `board_releases.board_state` 约束允许 `publish` 直接发布（`target_id IS NULL AND actor_id = author_id`）及允许本人发布历史待复核与本人回退（先 `NOT VALID` 再 `VALIDATE`），更新表与列注释，不改已有数据。回滚见 [1178](rollback/1178_board_direct_publish_validate.down.sql)、[1177](rollback/1177_board_direct_publish.down.sql)（已有直发或本人发布/回退记录时拒绝收紧约束）。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8145485482) · 包房钟控 APK 免账号登录 6 位设备码后台匹配与后台按位置搜索设备（店主 2026-12-28，[设计](ROOM_TERMINAL.md) 第 11–12 节），`1179_room_panel_device_pair.sql`、`1180_room_panel_device_pair_validate.sql`：增量扩展 `guest_massage_devices_mode_chk` 支持 `panel`（包房钟控，先 `NOT VALID` 再非事务 `VALIDATE`），同步更新表与 `mode` 列注释，不改已有数据。回滚见 [1180](rollback/1180_room_panel_device_pair_validate.down.sql)、[1179](rollback/1179_room_panel_device_pair.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8146346456) · 撤回 PR #1072 泰格锁具离场蓝光待清洁闭环与三态同步（店主 2026-12-28 指示撤回），`1181_revert_taige_locker_cleaning.sql`、`1182_revert_taige_locker_cleaning_validate.sql`：保留已有 `1171`–`1172`（迁移只增不改），正向删除尚未在生产启用的 `locker_clean_ops` 表，清理 `op_fences` 中 `locker_clean` 登记并还原 `op_fences_op_type_check`、`hand_tags_service_status_check`、`locker_sync_states_{desired,applied}_mode_check`（先 `NOT VALID` 再 `VALIDATE`）及对应列注释，不触碰任何资金账本或业务单据。回滚见 [1182](rollback/1182_revert_taige_locker_cleaning_validate.down.sql)、[1181](rollback/1181_revert_taige_locker_cleaning.down.sql)
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8146617659) · 通联电子发票旧申请号补查（#1013，店主 2026-12-28，[设计](ALLINPAY.md)），`1183_einvoice_followups.sql` 新增超时单号、下次补查时间与迟到开票记录，`1184_einvoice_followups_validate.sql` 校验约束。不改原发票。回滚见 [1184](rollback/1184_einvoice_followups_validate.down.sql)、[1183](rollback/1183_einvoice_followups.down.sql)。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8173477597) · 小程序线邀请好友领取归属校验（PR #1102 Codex P1 修复），`1185_mp_invite_claim_owner.sql` 为 `mp_invites` 新增可空列 `claim_openid_hash`（存 `SHA-256(mp_invite_claim:v1:claim_client_key:openid)` 摘要，不存原始 openid，兼容 061 隐私约定与 3 年留存；CHECK 先 `NOT VALID`），`1186_mp_invite_claim_owner_validate.sql` 无事务校验约束。回滚见 [1186](rollback/1186_mp_invite_claim_owner_validate.down.sql)、[1185](rollback/1185_mp_invite_claim_owner.down.sql)（已有非空摘要时拒绝自动删列）。
- [#384 登记](https://github.com/tiebanyinshi/yuzu-2.0/issues/384#issuecomment-8213975722) · 娱乐部开放水吧、果吧入口、出品沽清与商品管理权限（店主 2026-12-30 直接指示），`1187_ent_bar_permissions.sql`：给娱乐部负责人（`ent.lead`）与员工（`ent.staff`）岗位建议权限补齐 `dining.kitchen`、`dish.water`、`dish.fruit`、`dish.price`（服务端按出品口隔离，不含 `dish.restaurant`），先记 `position_config_log` 再写 `position_suggestions`，不改表结构与业务账本。回滚见 [1187](rollback/1187_ent_bar_permissions.down.sql)。

## 8. 店主决策（2026-10-29 已签认）

第 8 节原列的 8 项决策，店主除下面的补充外**全部按推荐**签认；逐项结论与落地位置（现状 / R1.2 / R1.3–R1.5 / 运营）见 `PENDING_DECISIONS.md`「2026-10-29 店主答复」，期初导入模板见同一节与 `docs/data/opening-template.csv`。

- **测试服**：阿里云深圳，没有已备案域名；只经 Tailscale；演练库与演示库按第 6 节；门店 8080 试用库在测试服上线后停用，不转正、不迁数据。
- **前台终端**：门店前台有多台电脑，先按 1 台来做（一个钱箱、一台小票机），这台电脑和 1 台 iPad 装 Tailscale。
- **交班**：按人交班；充值、结账、反结账前必须先开班（R1.2）；同一钱箱多人收银时一起交班、按各人交班表合计对实点；反结账退款口径见 R1.2。
- **少收与更正**：优惠 / 免单、改低票种与儿童免票（接待时直接选也要授权）、「其他」必填备注、在店会员不在会员工作台扣储值、撤销与反结账 48 小时时限、重结门票按第一次结账时间、跳档宽限 15 分钟，都在 R1.2 落地。
- **打印**：采购 1 台 80mm USB 热敏机；结账单、交班表打 80mm 小票，日结用 A4 或 CSV，iPad 第一阶段不打印。
- **正式服**：门店 Mac mini（M4、32 GB、外置 1 TB SSD，建议配 UPS），云服务器 B 先不买；开机自动登录、不开 FileVault；告警推企业微信群机器人。
- **其余规则**：VIP 柜按累计充值实收（含期初导入的旧系统累计）；团购只拦同一平台的重复券码，平台结算金额先不记；营业时间全天 24 小时，只用于显示；影子运行与切换按推荐做法，期间不改切换点、扣款顺序、票价。
- **还没定**：大堂按摩两行与项目属性（按附录 C 默认，继续标「待确认」）；「撤销误开的牌」超过 15 分钟要填原因并进异常清单（代码核对中发现的口子，按此默认做，店主可改）。

## 9. 切换前的线下做法

- **部门营业额**：餐饮、水吧、按摩 / SPA 都建成价目表项目，分类写部门，挂到手牌；不用手动金额行；`daily-recon` 按项目分类出一张部门参考表。
- **技师、客房、押金**：技师归属与提成以纸质钟单为准。客房若营业，建「住客票」，按晚挂「房费·房号·日期」；押金单独装袋、记纸质台账，不进前台钱箱。
- **退款与离店后改收款方式**：走登记表。反结账只限值班经理及以上；现金从当班钱箱退；扫码、银行卡、团购在商户后台原路退，并登记退款单号；对账时逐笔说明。
- **同一钱箱多人收银**：同钱箱的人一起交班，值班经理按各人交班表的合计对实点。
- **停机补录**：按预编号的纸质应急单补录（v0.5.0 起按实际时间，店主 2026-10-29 决定）。值班经理及以上在前台打开「补录纸质单」，填纸质单号与纸质单上的实际时间，接待、加项目、结账各按纸质单上对应的时间办理：门票按实际在店时长计价，营业日按实际时间归属，单据与日结异常清单标「补录」。补录的结账不能用会员储值（停用期间改收现金、扫码）；48 小时以内的才能补录，更早的找店主。恢复后先补录、再重新发放纸质单上用过的手牌；已经发出去的，补录时按纸质单把结账时间补到那位客人之前。细则见 `PENDING_DECISIONS.md`「按实际时间补录纸质单」。
- **切换当天**：T0 前到店的客人走旧流程，现金进单独钱袋并登记；24 小时内以实物牌架为准。
- **上岗**：先培训值班经理，再培训收银员，各做 10 项上岗考核，没通过的不排班。

## 10. 切换后（M6）

按营业额与痛点逐个上线，每个都先在测试服验收、再进正式服；开发前店主先定规则。

1. **S6 技师**（切换后第一个做）：先做技师名册和「挂技师项目时选技师」（新迁移、旁表），再做钟房看板、轮钟、上下钟计时和提成（G6）。汤崎价目表 29 项里 27 项是技师服务。店主可以要求提前到切换前，代价是多一轮资金验收。**第一步已在 v0.7.0 完成**（迁移 `020`：技师名册、需要技师的项目、明细记技师与点钟 / 轮钟、按技师等级取价、看板「技师业绩」与对账包技师表；技师功能默认关闭，店主在后台开启）；**第二步已在 v0.7.1 完成**（迁移 `021`：钟房看板、轮钟排队与跳轮、派钟 / 上下钟计时 / 加钟 / 退钟、钟房日志、提成规则版本与提成明细；规则按店主「按推荐来、参考汤泉实际」先定默认、标待确认，后台可改），等 G6 验收。
2. **S5 餐饮**：点单、桌台、估清、KDS（G5）。不洗浴客人的独立结账要改结账模型：现在每张结账账单都要对应一次来访（`checkout_bills.visit_id` 与门票字段非空）。**第一步已在 v0.7.2 完成**（迁移 `022`：出品档口、菜品的出品档口、估清、厨房出品单；点单挂在客人的手牌账单上，与前台挂账同一条路径；厨房出品屏、催单、上菜、退菜；餐饮功能默认关闭，规则先定默认、标待确认），**第二步也在 v0.7.2 完成**（迁移 `023`：桌台、开台、桌台点单、转台、撤台、合并几桌结账与反结账；结账单可以结桌台账单，结账客人按人数计），店主定两步一起验收（G5），桌台结账按资金候选版本验收。
3. **S7 客房**：房态、夜审、押金台账与押金收款方式（G7）。押金是负债，现金进出要计入交班。**店主 2026-10-31 选定在 v0.7.4 做完整模块**（迁移 `024`，客房功能默认关闭）：房型与房价（全天房、钟点房）、房间与房态看板、入住、续住、换房、押金收退、夜审、退房（前台结账时可以直接退房）、看板「客房」、对账包与自检。店主同一天定：住客都是洗浴客人（门票必选，没有只住房的客人），房费挂在手牌账单上随手牌结账；房价不含洗浴门票，分开算。规则先定默认、标待确认，见 `PENDING_DECISIONS.md`「客房」与 `docs/ROOMS.md`；按资金候选版本验收。**v0.7.4 已合并**（店主 2026-10-31 定：CI 通过即可合并，不等独立验收；G7 验收在合并后补做），合并时 Codex 代码审查提的四条在 v0.7.5 修正（见 `docs/HANDOFF_V075.md`）。
4. **收银完善**：部门营业额快照；离店后更正收款与退款单；部分退款；明细在账单之间转移；按钱箱的班次模型（店主选了才做）。**店主 2026-10-31 同意先做第一步**，分两版：v0.7.6 部门营业额快照与明细转移（已合并），退款单（部分退款）按飞书需求的优先级排在 RQ-004 平面图之后（第 9 项），v0.7.20 开工（迁移 `037`，见 `docs/CASHIER.md` 第 3 节）；规则先定默认、标待确认，见 `PENDING_DECISIONS.md`「收银完善」与 `docs/CASHIER.md`。按钱箱的班次模型仍等店主选。
5. **Batch 4**：岗位 × 权限可配置矩阵已在 v0.6.0 提前做完（管理后台「岗位权限」，#3 店员放权由店主在后台勾选）；库存采购二期（#13–#25）；后勤真实试点在前台切换稳定后开始（单仓、30 项以内，G4），切换前不往正式库写后勤数据。#13–#25 里已定未做的部分即飞书需求文档的 RQ-002（第 9 项）。
6. **会员与营销**：v0.6.0 已做渠道来源、等级名称与升降级记录、会员总览看板；之后做「券」（券模板、发券、结账核销、过期，涉及收款口径，按资金候选版本验收）与等级保级 / 年度清零规则（店主定规则后再做）。**店主 2026-10-31：「关于券或者其他权益，你可以先按照常用的营销规则进行搭建」**——做券（按飞书需求的优先级排在 RQ-004 平面图之后，见第 9 项；代金券、折扣券、兑换券；手动发、充值赠券、开卡 / 升级 / 生日礼；结账用券、反结账退回、过期与作废）与会员权益，规则先定默认、标待确认，见 `PENDING_DECISIONS.md`「券与会员权益」；v0.7.20 开工（与退款单同一版，迁移 `037`，设计见 `docs/COUPONS.md`）；会员价（按等级打折）、等级保级与年度清零等店主定规则再做。
7. **其他**：公网访问加固（第 6 节，只有需要时才做）；离线队列、iPad Safari 自动化 E2E（按实际时间补录已提前在 v0.5.0 做完）；S8 的硬件、支付直连和次卡（先问清顾客手里有没有旧次卡要核销，柜锁或手环是否依赖旧系统发牌）。
8. **ERP 独立工作区（含 SCM）**：店主 2026-10-30 定。
   - **做法**：财务、采购用的功能放进单独的 ERP 工作区（`/erp`）。同一套系统、同一个数据库，门店主导航看不到 ERP 页面。
   - **SCM 在 ERP 里**：供应商、采购、库存、应付货款都在 ERP。
   - **门店的财务页面留在门店**：流水、日结、交班、经营看板与报表不动，ERP 只读这些营业数据。
   - **先后顺序**：先做完 v0.7.2（PR #18）。
   - **第一步 v0.7.3**：
     - ERP 的外壳与首页；
     - 模块注册表与模块开关，模块不写死；
     - 把库存、采购、货款、待办迁进 ERP；
     - 只读的营业数据；
     - 岗位权限里的「ERP」分组。
   - **之后**：按财务、采购同事的需求逐个加模块，例如数据字典、自定义字段、审批规则、分岗、成本。每个模块的顺序是：先在 `PENDING_DECISIONS.md` 写规则，再开发，单独验收。
   - 方案和需求模板见 `docs/ERP.md`。
   - 这一步不改 Batch 4 的约定：后勤的真实试点等前台切换稳定后再开始。
   - **第一步已在 v0.7.3 完成**（没有迁移）：ERP 工作区、模块注册表与模块开关、接口拦截、只读的营业数据；库存、采购、货款、待办改在 ERP 里打开（地址不变），门店主导航不再显示。交接见 `docs/HANDOFF_V073.md`。
9. **飞书需求文档（店主 2026-10-31 起的需求来源，见 AGENTS.md「需求来源」）**：文档按 RQ 编号登记需求，已确认的决策记为 D1、D2……（以文档为准）。文档的 D12 定优先级：P0 = ERP 与采购，P1 = 客房与平面图，P2 = 硬件连接。开发会话的排期：
   - **RQ-005 采购与费用闭环（P0）**：ERP 补上费用报销、备用金打款与退回、部门采购需求单三块，四个角色（采购、库管、财务、部门）各看各的视图；11 月起做新账，8–10 月旧账只做只读对照（D9）；备用金按部门（D14）；单笔超 2000 元要负责人确认，门槛可调（D13）；权限按现有的岗位 + 职责，新增「部门申购」「成本核算」两个职责（D10）。分三版：
     - v0.7.7（迁移 `026`）：费用报销（按采购单或按次；发票类型、税点、费用科目、购买与到货数量、部门、用途都用固定选项）、备用金打款与退回、每日平账（打款 − 支出 = 应退回，应退回 − 实际退回 = 未退回，超 7 天提醒）、超门槛的费用确认进审批待办；供应商分「挂账」与「现付」，现付供应商的收货不记应付（货款走费用报销），避免同一笔钱在应付和报销里记两次。
     - v0.7.8（迁移 `027`）：部门采购需求单（填链接、比价、采购审核后一键转采购单，下单 / 到货 / 退货状态自动回写）；采购单加图片与规格（系统原来没有上传图片，这一版新做，图片存在数据库里、随备份走）。
     - v0.7.9（没有迁移）：采购台账、费用报销、需求单、下单物料四个视图与导出（下单物料导出带图片的 Excel）；12 条账目自检（设计见 `docs/LEDGER.md`）。
     - v0.7.10（迁移 `028`）：8–10 月旧账的只读对照入口（四份原始 Excel 导入只读表，标「不进正式账」，不参与 11 月后的统计），用 12 条规则复现核验报告里的差额。旧账对照要按原始文件的真实列结构写导入，单独一版、单独验收。另带两项小改：班次从前一个营业日开到现在时提醒先交班（店主 2026-11-01 同意，只提醒、不拦截）；日期参数缺失时的中文提示（测试服回归报告）。
     - 新账在哪个实例上记（文档 Q18）：**店主 2026-10-31 定不急**——先让同事在测试服的演练库上操作熟悉（演练，不是正式账）；等平台差不多了，店主在门店的 Mac mini 上部署正式服务器、搭正式库，那时再正式导入数据（由 Codex 部署）。在那之前正式记录仍以 Excel 为准。
   - **RQ-002 ERP 多项需求（P0）**：先做 Batch 4（`PENDING_DECISIONS.md` #13–#25）已定未做的部分，排在 RQ-005 之后，分两版：v0.7.11（迁移 `029`）总仓 + 部门小仓两级库存、禁止无单收货与急采上限、跨月不能冲销与分工；v0.7.12（迁移 `030`，设计见 `docs/SUPPLIER_SETTLEMENT.md`）退货待供应商确认、预付款与供应商退款、运费单独记费用、按可用天数提醒、供应商与期初未付批量导入、仓库 / 采购 / 部门 / 财务分岗不兼任，以及原排期漏掉的 #18 免确认门槛（2000 元以内不用负责人确认，可调）。Batch 4 剩下的 #14 台面日耗品与称重、#23 盘点与对账周期提醒，店主 2026-11-01 定先做成 v0.7.13（迁移 `031`，设计见 `docs/STOCK_CYCLES.md`）再做 RQ-004。之后的新需求随提随排（D15）。
   - **RQ-003 客房（P1）**：已在 v0.7.4 / v0.7.5 交付（第 3 项）。店主 2026-10-31 定：最低消费、升房补差价、出租率与平均房价都不做；按小时计费要做——钟点房每段 60 分钟就是按小时计费，v0.7.7 起新建钟点房默认每段 60 分钟、¥60 / 小时（待确认），后台可改。还差一项：房间改用 RQ-004 空间台账里的房间（编码图的编码当房号，品牌平面图的名称当显示名，D6），随 RQ-004 一起做。电话预订与保留时长、押金规则（文档 Q17）等店主答复；押金现在按 v0.7.4 的默认做法。
   - **RQ-004 系统内平面图（P1）**：分四段，每段单独验收：空间台账（会所 1–3 层的楼层、区域、房间，编码图的编码做主键、别名表管对客名称，缺号不补）→ 底图转换（直接读 DWG，按图层白名单出简化 SVG）→ 房态图（按楼层渲染、点房间开房查房，平板与 1280×720 可用）→ 对客导览与图纸入库治理（四段依次在 v0.7.14、v0.7.15、v0.7.16、v0.7.19 交付，v0.7.19 同版做完派对房等「开单即占用」、PDF 底图与例外房间补画轮廓，平面图到此收尾）；实时位置先做第一级（v0.7.17 交付）（由刷卡点与业务动作推出客人、技师在哪个区、哪间房，不加硬件），表结构为第二级精确定位留好（D17）。
   - **收银完善的退款单（第 4 项）与券（第 6 项）**：店主 2026-10-31 上午同意的，飞书文档里没有，排在 RQ-004 之后、RQ-001 之前；店主要提前时在文档里加一条并标优先级。
   - **RQ-001 硬件连接接口（P2，D12 排在最后）**：协议 v0.1（打印机、标签机、读卡器、扫码四类设备的注册、指令、事件、错误码）、网口打印（服务端直连打印机 IP 的 9100 端口发 ESC/POS）、Android 终端的读卡与扫码桥（真机没到先用模拟）、前台一屏看全部设备状态。门锁客控、手牌柜锁控、闸机本期不做（D8）。**已在 v0.7.21 完成**（迁移 `038`，设计见 `docs/HARDWARE.md`，交接见 `docs/HANDOFF_V0721.md`）：协议 v0.1、设备登记与按采购清单导入、网口打印（测试页、测试标签）与每 2 秒心跳、终端替桥上报读卡与扫码、门店主导航「设备」；真机没到用模拟打印机、模拟桥与一键自检验证。终端设备服务的 APK、业务单据走网口打印、断网打印队列（v0.2）等真机与规格到了再做。这是初期开发的最后一版。

## 11. 微信小程序（2026-11-03 立项）

店主 2026-11-03 定（`PENDING_DECISIONS.md`「微信小程序」MP1–MP4）：代码放 yuzu 仓库；分三期；没有会员档案的微信用户不能在小程序开卡；主体用店主提供的营业执照。同日确认 MP5–MP8 按默认（两家店的门店信息都放、绑定规则、新权限、两条开发线）。设计见 `docs/MINIPROGRAM.md`，测试见其中第 11 节。

| 期             | 内容                                                                           | 前提                                                                                                 | 状态                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 第一期（只读） | 门店信息、价目、导览；绑定会员、会员码、余额流水与券；会员卡（档阶、本月可享） | 会员卡依赖会员体系 v2 的 v0.7.23、v0.7.24；读真实会员数据的功能等 M5 切换后才对顾客开放              | 代码做完（[PR #42](https://github.com/Venture-VV/yuzu/pull/42)、[PR #44](https://github.com/Venture-VV/yuzu/pull/44) 都已合并：yuzu 端、网关、小程序页面、汤崎标志、「本月可享」、上线准备——网关部署 `docs/DEPLOY_GATEWAY.md`、体验版上传、隐私指引草稿 `docs/MP_PRIVACY.md`，交接见 `docs/HANDOFF_MP1.md`；主线 v0.7.25 已接上前台扫会员码）；等手续、域名备案、部署与真机核对 |
| 第二期（资金） | 线上充值（微信支付）、线上领券；按资金候选版本验收                             | v0.7.23；微信支付商户号；主线加钱包的「线上收款」入口（`docs/MP_RECHARGE.md` 第 5 节，v0.7.26 已做） | 设计稿（`docs/MP_RECHARGE.md`、`docs/MP_COUPONS.md`）；做法店主 2026-11-04 都已定（MP17–MP26）。2a 线上充值（迁移 `046`，交接 `docs/HANDOFF_MP2A.md`）与 2b 对账的代码在 #49；2c 线上领券等主线的发券入口（迁移 `049`），2d 原路退回等主线改退储值单（`MP_RECHARGE.md` 第 9 节）。真钱等商户号，演示库先用模拟微信支付                                                          |
| 第三期         | 预约技师与派对房、扫码点餐、邀请好友、到期提醒                                 | v0.7.25（邀请）；3b–3d 要主线加入口，3d 要主线新做预约模块                                           | 设计稿 `docs/MP_PHASE3.md`（2026-11-04，小程序线）：3a 到期提醒 → 3b 邀请好友 → 3c 扫码点餐 → 3d 预约，待确认 MP28–MP37；第二期做完以后开工                                                                                                                                                                                                                                     |

- **开发**：小程序线（第 7 节「两条开发线」，店主 2026-11-03 确认）。可点击的手机原型已发给店主；PR #40 合并后，店主同日说继续开发，第一期开工，步骤见 `docs/MINIPROGRAM.md` 第 12 节：先做 yuzu 这一端，再做网关和小程序页面。店主同时办手续。
- **服务器**：阿里云最低配一台做小程序网关（公网只开 443，经 Tailscale 只连 yuzu 的小程序端口），与 `DEPLOY_MAC_MINI.md` 第 11 节的回调服务器共用；不用测试服 A。部署见 `docs/DEPLOY_GATEWAY.md`（Codex 部署，等域名备案）。
- **手续**（店主办，和开发同时进行）：注册与微信认证、类目资质、小程序备案、域名 ICP 备案、微信支付商户号、隐私保护指引，见 `docs/MINIPROGRAM.md` 第 7 节。
- **主线 8.0.4 会员整改的衔接**（RQ-014）：买一赠一券面、会员端提醒（首页弹窗）、线上充值与充值当日储值消费比例的口径，小程序线 2026-11-10 做完，见 `docs/HANDOFF_MP_RQ014.md`；小程序助手四轮复测与 Codex 审查的修正随 [PR #81](https://github.com/Venture-VV/yuzu/pull/81) 合并（`b041c65`）。

## 12. 没做完的开发（2026-11-10 盘点）

> 这是 2026-11-10 的盘点，之后没有重盘。现在没做完的开发与缺陷看开着的 Issue（[协作约定](COLLAB.md)第 5 节）。

店主 2026-11-10 让主线开发会话列出目前没做完的开发。按 `main`（8.0.5，`e73f45d`）的代码与文档核对过；店主定先后，没定的按下面的顺序做。

**店主 2026-11-10：A1–A4 全部在 8.0.7 做完**（见 `docs/ERP_V807.md`；下面的 A1–A5 是盘点时的编号，聊天里说的 A1–A4 = 这里的 2–5 项）；B 里 CG10、Z5、云上打印已定（见更新记录），其余不管。**进度**：A 的 2–5 项已在 8.0.7（[PR #85](https://github.com/Venture-VV/yuzu/pull/85)，2026-11-10 合并为 `0c92c7f`）做完，交接见 `docs/HANDOFF_V807.md`，上线前试跑照 `docs/TRIAL_RUN.md`；之后主线没有排着的开发，等店主的新需求（飞书文档）与 B 里的条件。**店主 2026-11-10 又发来两批前台整改需求（13 项）**：在 8.0.8（[PR #88](https://github.com/Venture-VV/yuzu/pull/88)）做完 12 项，见 `docs/FRONTDESK_V808.md`，交接见 `docs/HANDOFF_V808.md`；其中 A06（厨房、水吧出品流程）店主写明待现场调研，本版不改流程，调研结论定了再排。

**A. 主线现在就能做（不等人）**

1. **8.0.6 付款规则可配**（本版，[PR #82](https://github.com/Venture-VV/yuzu/pull/82)）：付款流里有争议的五项（P5、P7、P8、P9、P11）在 ERP「付款 → 付款规则」里改，`docs/PAYMENTS.md` 第 11 节。
2. **其余写死在代码里的「待确认」数值改成页面上可改**（同 8.0.6 的做法，建议下一版一起做）：
   - 审批中心：A5 批量同意每张不超过 ¥5,000、一次最多 50 张；A6 超过 24 小时算超时；A7 代理最多 31 天；A10 急采待补单 3 天升级（`src/shared/approvals.ts`）；
   - 合同：C11 到期前 60 天提醒（`src/shared/contracts.ts`）；
   - 排期收尾：N1 扫码点餐一单最多 20 份、¥500（`src/shared/dining.ts`，小程序线也在用）；N6 平台核销补录 31 天内（`src/shared/platform.ts`）；N7 断网打印最多等 30 分钟（`src/shared/devices.ts`）；
   - 采购：CG08 签约供应商的合同 PDF 每份 10 MB、CG11 每张收货单最多 9 份附件（`src/shared/inventory.ts`）；
   - 会员整改：HY07 批量发券一次最多 2,000 人、每批 200 人，HY16 到账弹窗最多 30 天（`src/shared/coupon-campaigns.ts`），HY08 短信最多重试 3 次（`src/server/modules/sms.ts`），HY05 恢复售卡（设置 `countCardSales` 已有，页面上没有开关），HY14 有财务职责的账号一律看不到营销成本（`src/shared/permissions.ts`，会压过岗位权限页的勾选）。
     已经能在页面上改的不用动：CG03–CG05、E4–E6（采购规则），A8（库存规则），BI03、BI09、BI10（费用报销规则），HY01、HY03（经营规则），HY13（会员规则），BI04、C2、C7 与 P6 的审批链（审批规则）。
3. **供应链 P1 收尾**（原定 v0.7.35，`docs/ERP_FINANCE_LEGAL_PLAN.md` 第 3、4.5 节）：供应商准入（证照上传、到期提醒）与季度评分（准时率、合格率、价格指数，低于 70 分进观察名单）、部门耗用记用途与经办人、90 天呆滞与周转天数、合同验收标准模板化（不合格挂起付款）、供应商在线对账确认。评分权重、呆滞的处理方式按默认做、标待确认；迁移从 `097` 起登记（`096` 是员工食堂的）。
4. **ERP P2**（原排 12-14 起）：应收与挂账（协议单位、平台回款、账龄；v0.7.28 的平台打款登记是一部分）、资产与易耗台账（转资产建卡、扫码盘点）、批次与效期（临期 30 天）；上线前全流程试跑（需求 → 比价 → 合同 → 收货 → 领用 → 报销 → 付款 → 平账）。
5. **小项**：CI 用的 actions 从 v4 升到 v5（`docs/RELEASE_V800.md` 第 2.3 节第 14 条，`.github` 里现在都是 `@v4`；改 CI 要在 PR 里写明）；合同扫描件支持 PDF（C8 写「以后再加」，可以用 8.0.1 的文件存储）；「本周应付」与 ERP 待办推企业微信（`docs/PAYMENTS.md` 第 1 节写以后接，看门狗已经有企业微信机器人）。

**B. 等店主定或外部条件**

- CG10 采购组参不参与库管收货（`docs/PURCHASING_V801.md` 第 10 项，挂起）。
- 还是「待确认」的默认：CG01–CG11、BI01–BI12、A1–A10、C1–C12、E1–E8、N1–N12、HY01–HY20 等（`PENDING_DECISIONS.md`）；店主确认后要改的在下一版落地。
- ~~Z5 管理后台与 ERP 只在店里与 Tailscale 内打开~~：不做（店主 2026-11-10 定公网也能上，2026-11-27 再次确认「Z5 不要做，不能只通过 Tailscale 访问」）；云上正式服打门店的网口打印机（改由门店终端转发，`RELEASE_V800.md` 写另排）。
- 客房押金规则（Q17，第 10 节第 9 项）；电话预订与保留时长。
- 真实发短信：要阿里云账号、签名与模板（HY08，代码已经有了）。
- 要真机或硬件的：终端设备服务 APK（`docs/HARDWARE.md`）、第二级精确定位、门锁客控 / 手牌柜锁控 / 闸机（D8 本期不做）。
- **店主 2026-11-14：下面这一条全部排期，分三版做完（8.0.20–8.0.22，`docs/SCHEDULE_V8020.md`）。** 原文：没排期、店主说要才做的：多门店、支付直连、平台 API、AI 辅助；ERP 后置项（零售、POS 扣库存、多店多仓、BOM、布草洗涤、自动补货、供应商门户、电子发票、银行支付、成本核算、数据字典、自定义字段，`docs/SCHEDULE_FINISH.md` 第 0.3 节、`docs/EVALUATION.md` 第 7 节）；发票识别、网银流水、多公司主体；合同模板库与在线起草；客房的 OTA 渠道、客房点餐、会员联动房价。**进度（2026-11-15）：三版都做完了**——8.0.20（[PR #106](https://github.com/Venture-VV/yuzu/pull/106)：零售与配方扣库存、成本核算、自动补货、布草洗涤、客房点餐、会员房价）、8.0.21（[PR #111](https://github.com/Venture-VV/yuzu/pull/111)：数据字典与自定义字段、发票识别、开票申请、网银流水、批量付款、合同模板、供应商门户、扫码收款、平台验券、OTA 订单导入）、8.0.22（[PR #112](https://github.com/Venture-VV/yuzu/pull/112)：多门店、多店多仓与调拨、多公司主体、价目按店、AI 辅助）。要外部账号的正式对接（微信 / 支付宝收款、美团 / 抖音验券、开票服务商、银企直连、OTA 直连拉单）只做了接口与模拟，等商户号、平台应用到了联调（CW22）；AI 辅助配了 `YUZU_AI_API_KEY` 就能用，正式服在大陆怎么连等店主定（MD8）。

**C. 小程序线（不归主线，见第 11 节与 `docs/MINIPROGRAM.md`）**：第一期等手续、域名备案、网关部署与真机核对；第二期真微信支付与退款要等商户号；待确认的 MP 事项店主 2026-11-10 定都按默认；本期不做的（自助开卡、福田店会员、公众号与短信推送、积分商城）照旧不做。飞书需求池里 RQ-001～RQ-014 都已交付或合并，没有新的待开发需求。

**D. 不是开发、但还没做完的**：v8.0.0–v8.0.5 的独立验收在 `main` 的版本标签上补做（各版的 `HANDOFF_*.md`）；M3 演练 → M4 影子运行 → M5 切换（第 3 节）。

**E. 等条件的开发**（2026-12-24 从 #977 搬来，条件到了再排；已有设计的只指路）：

- **价格表每行加「开法」**：前台认房、派技师、开台都看它，不再看业态（PZ1 店主 2026-12-20 已定）。分 4 批，第 1 批要 1 个迁移（到时在 #384 占号）。等店主定 PZ2–PZ5（待确认）再开第 1 批，届时另开一张 Issue。见 `docs/ROOM_CONFIG_1218.md` 第 3、6 节（来源 #861、#847）。
- **删掉「房间 → 原来的配置」几页和旧房费设置**：等 5f 做完（测试服彩排、店主放行、正式服打开「新房费计价」并清旧数据）再开发，见 `docs/ROOM_PRICE_TABLE.md` 第 9 节 5g、第 10 节（来源 #753）。
- **手工登记的刷卡、微信、支付宝自动勾对**（QY2 做法已定，没排期）：导入收单机构或商户平台的逐笔流水，按参考号加金额勾对，对不上的进收银敏感日报。开工前请店主定先接哪家、导文件还是接接口。能不能与下面的通联对账单共用，等样本到了再看（来源 #418）。
- **发卡台 F5「有预约」**（QY4 做法已定，没排期）：发牌时输预约码，把预约挂到手牌并记成已到店；F6 验券不做，照旧结账时才验。开工前请店主定预约从哪来、码的样子、迟到多久作废（来源 #418）。
- **上传通联对账单**（TL16 已定）：核对 POS 上直接刷、系统里没有的交易和退款。等本机角色向通联要到一份脱敏样本再开发，见 `docs/ALLINPAY.md` 第 9 节（来源 #899）。

## 13. 工程治理（2026-11-18 立项）

店主 2026-11-18 转来视频《如何用 AI 长期开发一个复杂项目》，让开发会话学完后给 yuzu 出一套改进方案并分三期做完：少硬编码、清冗余的历史代码、重构文档、完善测试、系统瘦身、统一代码与界面规范。

- 方案、现状实测与进度：[`docs/GOVERNANCE.md`](GOVERNANCE.md)；学习记录与开源工具调研：[`docs/GOVERNANCE_NOTES.md`](GOVERNANCE_NOTES.md)；默认做法 ZL1–ZL5 在 `docs/PENDING_DECISIONS.md` 末尾「工程治理」。
- 三期：一期文档收拢与护栏（`AGENTS.md` 收成入口、专题文档、文档索引与检查、治理基线、版本号只留一处）；二期代码瘦身与去硬编码；三期测试分层与界面规范。每期一个版本、一个 PR。
- 由另一个主线开发会话在自己的分支与 PR 上做，与同时在做的功能开发并行；怎么不冲突见 `docs/GOVERNANCE.md` 第 4 节。三期都没有迁移。
- **2026-11-18 三期都已合并、收口**：一期 v8.1.10（[PR #128](https://github.com/Venture-VV/yuzu/pull/128)，`8a9e41a`）、二期 v8.1.11（[PR #129](https://github.com/Venture-VV/yuzu/pull/129)，`eea99f5`）、三期 v8.1.12（[PR #130](https://github.com/Venture-VV/yuzu/pull/130)，`f00631e`），都是 CI 全绿、Codex 代码审查没有问题后由开发会话合并。留下的事（ZL2、ZL6–ZL8、基线里剩的 2 个导出）在 `docs/GOVERNANCE.md` 第 9 节。功能开发那条线的版本号从 8.1.13 起。

## 14. 验证体系（2026-12-05 立项）

店主 2026-12-05 转来《Claude Code 团队如何看待验证》，让主线开发会话照着给 yuzu 和现在几个 AI 协作的做法搭一套验证体系；要求是实实在在让验证更顺、更快、更准、会自己改进，不能拖慢现在的开发速度。

- 规则、用法与台账：[`docs/VERIFICATION.md`](VERIFICATION.md)；每次都要守的六条在 `AGENTS.md`「验证规则」；店主定的 VF1–VF5 与默认做法 VF6–VF10 在 `docs/PENDING_DECISIONS.md` 末尾「验证体系」。
- 归主线（一个单独的主线开发会话，自己的分支与 PR，与功能开发并行）；不改版本号、没有迁移、不动业务代码。
- 分三块：① `npm run verify`（把改动跑起来看）+ 按改动触发的可靠性清单 + 规则与文档（#240）；② 属性用例与对照用例（钱的换算、拆分、分摊、计价 `tests/money-properties.test.ts`，会员钱包随机操作序列对照 `tests/wallet-model.test.ts`）；③ 记分卡（`npm run scorecard`：`main` 第一次就过的比例、靠重跑才过的用例、PR 绿了 `main` 才红的漏检台账记了没有、工作流自己坏了没有，每周自动写进 Issue「验证记分卡」）。②③ 合在一个 PR 里交（`main` 合并得快，少排一轮 CI）。
- 店主定的：不开分支保护（VF1）、改检查文件不设人工批准（VF2）、verify 要有但不拖慢（VF3）、可以加 fast-check（VF4）、归主线且用例由主线写（VF5）。

## 15. 网吧管理系统（2026-12-27 立项）

店主 2026-12-27 要给门店的网吧上管理系统，定了路线：无盘用现成的商用产品（网维大师一类），游戏菜单与上下机计时计费自研，电脑打开的界面做成汤崎的样子。

- 设计稿：[`docs/NETCAFE.md`](NETCAFE.md)；已定与待核对事项 WK1–WK21 在 `docs/PENDING_DECISIONS.md`「网吧管理系统」。
- 归主线。计费沿用休闲娱乐的使用单（8.2.20），补「台位绑电脑」与电脑这一头；外壳在新目录 `netcafe-shell/`，单独打包。
- 分期：N0 现场选无盘、分网段、问合规（不写代码）；N1 台位绑电脑、锁屏与计时条、看板上的电脑状态；N2 游戏库与游戏菜单；N3 汤崎界面精修；N4（店主 2026-12-28 定）只保留前台开台，值班看板处理三类呼叫，同价换机沿用原单。开台唤醒、闭店确认后仅关闭空闲机，当前只模拟。无盘和客机仍需现场验收。
- **进度**：2026-12-27 N1 机位状态与估算见 [#1053](https://github.com/tiebanyinshi/yuzu-2.0/pull/1053)。后续隔离联测版包含机位报到与绑定、看板提醒、员工开台、客机确认下机、游戏库与启动次数、汤崎菜单与锁屏、独立 Windows 外壳与壁纸。2026-12-29 复核娱乐台位，计时与开台费项目去重，移除机位点餐。开台后目标为 Windows 原生桌面，游戏库按需打开。演示服默认开启，正式和影子实例不能启用。[联测说明](../netcafe-shell/README.md)。无盘、合规、真实机位、游戏账号还原与品牌验收待现场确认。

## 更新记录

合进 `main` 的大事一条一行，新的写在最上面。这里只留 2026-12-11 以后的；更早的（2026-10-29 起）原样在 [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)。

- 2026-12-27 · **网吧管理系统立项，设计稿第 1 稿**（店主：「我们使用现成的无盘系统，like网维大师，然后我们游戏菜单和计费自研，并且我们会把我们电脑打开的界面设计成汤崎的样子」，`docs/PENDING_DECISIONS.md` WK1–WK16，`docs/NETCAFE.md`）：无盘用现成的商用产品；计费沿用休闲娱乐的使用单，补台位绑电脑、电脑上的锁屏与计时条；游戏菜单自研。只有文档，未开发，无迁移。
- 2026-12-23 · **防并发第三期第 3 步 · 账单「已打开」，预约、排队、客诉、会员充值先占住，同一位客人先问**（店主「可以接手 按方案开工」，`docs/PENDING_DECISIONS.md` BK28–BK31）：打开账单别处写浅灰的「已打开」；处理同一张预约、同一条客诉、给同一位会员充值，后来的当场问，能让能接手；同一位客人两处一起安排项目，选上就问。只提醒、能关。后台「前台规则」多一张撞单统计，看提前拦下多少次、到提交才被退回多少次（迁移 `1089`，只加一张计数表）。第三期到此做完。
- 2026-12-23 · **防并发第三期第 2 步 · 桌台、台位、技师先占住，点钟选了正忙的先说前面还有几位**（店主「可以接手 按方案开工」，`docs/PENDING_DECISIONS.md` BK24–BK27）：开台、转台、休闲娱乐开台、点名选技师都先占着，点到当场问，能换能接手；轮钟照旧按排位，不自动跳过。钟房规则多一项开关，不用迁移。第 3 步账单、预约等与每周统计接着做。
- 2026-12-23 · **防并发第三期第 1 步 · 先占住房间、手牌**（店主「可以接手 按方案开工」，`docs/PENDING_DECISIONS.md` BK19–BK23）：选中一间房、一张手牌就先占着，别处约 3 秒内写谁在开，点到当场问，能换能接手；自动排房、自动分牌跳过。只提醒、能关，不用迁移。第 2 步桌台与技师、第 3 步账单等与每周统计接着做。
- 2026-12-23 · **防并发 · 收款中账单在别处变了**（店主测试服验收发现，`docs/PENDING_DECISIONS.md` BK18）：打折又撤销，「应收变了」跟着没有；整单减免、团购券、押金在别处变了，收款区自动带的几笔跟着换，不再最后才拒绝。桌台结账框也写。缺陷修复，不用迁移。
- 2026-12-23 · **防并发第二期 · 正在操作标签**（店主「继续第二期」，`docs/PENDING_DECISIONS.md` BK12–BK14）：别处正在给哪张手牌（哪一桌）结账、加单，打开就看得到；别处正在结账时加单先问一句。只提醒、能关，不用迁移。
- 2026-12-23 · **防并发第二期 · 没加上的单一直列着**（店主「继续第二期」，`docs/PENDING_DECISIONS.md` BK15–BK17）：加单、结账被拒绝时写明是谁、什么时候、做了什么；没加上的单列在页面顶上，加上了或员工点掉才消失，填好的内容尽量留着。能关，不用迁移。第二期到此做完；第三期（房间与技师的标签、点钟排队提示、每周冲突统计）没有开工，等店主定。
- 2026-12-22 · **防并发第一期 · 重复下单提醒**（`docs/PENDING_DECISIONS.md` BK7、BK10）：同一张手牌（一桌）3 分钟内别人或另一处登录刚点过同样的，提交时先问一句，可以再加一份；前台规则里能关、能改时长。接下来是钟房派钟、换房的房间检查（BK8）。
- 2026-12-22 · **防并发第一期 · 钟房选房间的人数检查**（`docs/PENDING_DECISIONS.md` BK8、BK11）：房里有别人先问一句；超过核定人数默认拦，选房间时值班经理及以上写原因可以放行；钟房与房态中心同时往一间房排人，后到的数得到先到的。第一期三张到此做完，第二、三期没有开工。
- 2026-12-22 · **防并发第一期的默认做法**：店主「照现在的定」（`docs/PENDING_DECISIONS.md` BK3、BK9、BK10、BK11），不改代码。第一期等独立验收（[#953](https://github.com/tiebanyinshi/yuzu-2.0/issues/953)）。
- 2026-12-22 · **防并发第一期**（店主「同意这个原则」「开始开发」，`docs/PENDING_DECISIONS.md` BK1–BK9）：付款冲突直接拦住，其他主要靠提醒。店主当天让复查，补上收预付、团员离场、买单不离场、撤销手牌与撤台几处（BK4、BK9）。分三张 PR：付款冲突拦截（这一张）、重复下单提醒、钟房派房检查。第二期（「正在操作」标签、冲突后保留内容）与第三期（房间技师标签、每周冲突统计）还没开工。

- 2026-12-21 · ERP/OA 财务审批三期开发草稿（#940，接续已关闭的 #939）。一期 A/B/C 已覆盖 OA 零采加强审核、同主体同名累计、三岗顺签、超额待批、换户重授权回避及 [批量付款文件复核](FINANCE_V8021.md)，后续补跨入口、授权和执行。二期 D/E/F/G 接续供应商、合同、费用和分摊。三期 H/I/J/K 联调操作入口、迁移、回退与独立验收。范围及待核条件见 [审批说明](APPROVAL_V4.md) 第 7 节和 [待确认事项](PENDING_DECISIONS.md) GF-P1。

- 2026-12-21：**棋牌房、轰趴房开房改在右栏一次登记好几张手牌、选主手牌，没填齐按钮灰着；轰趴房安排康美项目先选房里的客人；房内登记超过四位收起**（店主：「没填写好信息之前开房按钮应该是置灰等，填写完信息才显示绿色……回车默认第一位登记的为主手牌」「棋牌房：不能做项目的……轰趴房：可以做项目」，看了预览答「可以，还有这里如果房间内客人过多，比如超过四个，可以做一个展开显示和收起的一个功能，收起就只显示四位，设主手牌的客人不管是收起还是展开都排第一位」，`docs/CRM_ROOM_FLOW.md` 第 76 节，`docs/PENDING_DECISIONS.md` RF149–RF153）：开房登记右栏按「客人手牌 → 人数 → 主手牌（→ 档位）」一步一步填，几张手牌同一笔开好（主手牌挂房费、别的只登记，没有新迁移）；开着的房右栏列「房内登记」，能加登记、设为主手牌、移出，超过四位收起、主手牌始终第一；轰趴房「安排康美项目」直接列房里的客人选人，棋牌房写明不安排康美项目。人数不少于登记的手牌数为默认做法（RF150 待确认）。看了 v8.5.147 又定：人数框旁边平时不写「1 到 99 位」，少了、超过核定人数才提醒；开房登记时右栏不列技师牌（安排康美项目才有）；右栏被技师牌压扁、窄屏溢出的样式一并修好。
- 2026-12-20：**开单即占用的房收费完全照价格表，规则页「派对房等」照价格表显示**（店主：「现在在价格表列表下这些房间都是有明确费用的，但在规则这边轰趴、棋牌等这些没有」「我想要两边都同步，不要价目表这边有价格，而另外一边是空的」，选「规则页照价格表显示」，又定「收费标准现在也要完全按照我们价格表的信息来」，`docs/PENDING_DECISIONS.md` JG58、JG59，`docs/ROOM_PRICE_TABLE.md` 第 4.6 节）：价只存价格表一份；棋牌房、轰趴房、台位、电竞房、拼豆房不看「新房费计价」开关，开单记下价格表那一行的快照、结束照它算（按小时补接上，原来棋牌房、台位一直照规则页、没设不收）；规则页列每个业态归价格表哪几行、怎么收，价格表里没有的房才用规则页那份计费。技师服务房、收银台一步「结束并结账」照旧看开关。无迁移。
- 2026-12-20：**收银台命令表并掉重复的（XD8）：打单、备注、外出清单各一条**（店主「把用不到的指令去掉」「按方案做」，技术支持部转达；`docs/PENDING_DECISIONS.md` XD8，`docs/FRONTLINE_CASHIER.md` C-4，PR #904）：F9 改叫「打单」，打单并锁单、仅打单、锁单并成这一条，按 F9 先问，回车照旧打单并锁账，也能选只打不锁、只锁不打；撤下备注并进「备注」；外出记录并进「外出清单」；全组离场、全部不管不再列在命令里（左栏按钮、Ctrl+A 照旧）。原名字敲得到并进去的那条，存过的快捷栏换成并进去的那条。只改收银台页面，不加迁移，不改接口和入账。
- 2026-12-20：**换项目转候排接着原开房时刻**（店主「VIP 排位按原开房时刻算可以，先这样上」，`PENDING_DECISIONS.md` ZH1，PR #923）：转候排的新登记单接着原开房时刻，房费不丢；候排队列里的 VIP 2:1 排位与「满 20 分钟优先保护」也从原开房时刻算。
- 2026-12-20：**门店应用：Mac / iPhone / iPad 装成 PWA、Windows 用 Electron 外壳、安卓做通用「柚子门店」APK，更新不用人点，服务器出下载页**（店主：「mac做pwa，windows用Electron外壳，然后，安卓用GeckoView 外壳上做通用「柚子门店」APK。顺便把串口读卡，机身打印机，摄像头权限功能都加进去」「不要每次更新还要人手动点」「是否能让我们的服务器做专门的下载链接，比如在我们的官网上提供下载？」，`docs/STORE_APPS.md`，`PENDING_DECISIONS.md` AP1–AP19）：分三个会话开发。先合并公共部分：PWA 清单与图标、发版后页面空闲 2 分钟自动刷新、各实例的 `/apps/` 安装包目录与 compose 挂载、公共下载页 `/download`（店主「好的，下载页公开吧」，不用登录）、串口读卡报文解析；官网的「下载门店应用」由官网会话另做（官网入口见 PR #900）；安卓外壳（`android-store-app/`）、Windows 外壳（`desktop-shell/`）随后各自合并。iPad 接串口读卡这次不做（AP13）。店主 2026-12-20 又定 Windows 外壳：先不买代码签名证书（AP16），正式包在 Windows 上打（AP17）；店主 2026-12-20「店里没有老的 32 位商米机」：安卓只出 64 位包（`arm64-v8a`），不另打 32 位（AP18）；店主 2026-12-20「照默认记进文档」：安卓打印中继、全屏都默认关，要用的机器在设置里单独打开（AP9、AP19）；打印中转的防火墙是现场做法、与代码无关。Windows 实机核对见 #912，安卓真机见 #916。

- 2026-12-20：**棋牌房、轰趴房只挂一位主手牌，别的客人登记不挂房费，主手牌能换成房里另一位**（店主：「只需要登记一位客人为主手牌，收费挂在这位客人手上，其他客人也可以登记，但费用不用挂他们身上……主手牌是可以更换为房间内其他登记的手牌的」）：开单即占用的开房计时房能「登记客人」「移出」「换主手牌」，房费结束时只挂主手牌；登记的客人结账自动移出；主手牌结账照旧先结束或先换主手牌；收银台核对、一步结束并结账、点单「只填房号」认主手牌；轰趴房康美项目照旧挂做项目的客人自己。借用迁移 1009 的表，没有新迁移。店主定 RF141–RF143，默认做法 RF144–RF148 待确认（`docs/CRM_ROOM_FLOW.md` 第 75 节）。
- 2026-12-20：**收银台分「下单」（出单）与「补单」（不出单）两个入口，「补录纸质单」挪出「加东西」改叫「断网补录」**（店主，技术支持部转达：「前台还是保留 一个下单功能和一个补单功能，下单就出单，补单就不出单，入口清晰一点 不要让人误操作」，取代 2026-12-16 的「收银台一律只记账」；技术支持部：「钟房和餐饮 逻辑要保持一致」「把用不到的指令……去掉」，`docs/V8233_DESK_LAYOUT.md` 第 4.1 节，`docs/PENDING_DECISIONS.md` XD1–XD8）：同一张 #713 接着做——「下单」（原买角的位置，`/xd`）照常出单，菜进出品口、选了技师的按摩进钟房等上钟；「补单」（`/bd`）只记账，菜记成已上、选了技师的按摩记成已做完。两个台的标题、顶边颜色、徽标、确认按钮分开，每一行写明去哪儿。「全部功能 › 加东西」只留这两条，「断网补录」只有能补录的账号看得到。命令表其余重复的合并（XD8）等 #713 合并后另开 PR。无迁移。
- 2026-12-19：**点单分类名单只留在售的菜用的，一处最多 30 个**（技术支持部：菜品编辑框「默认分类占了很多位置，没有在用的也没有地方删掉，然后限制只能 12 个分类，多的导致菜品导入不进去」）：补上 `docs/DISH_SKU_MATRIX.md` 第 4.2 节早就定了的「没有菜用的分类自动消失」——上传菜品表时名单就是上传以后还在售的菜用的分类，预览写明去掉了哪些；编辑框加新分类时先去掉没菜用的；编辑框的提示只列在售的菜用的；停售的菜上架时分类加回名单。上限 12 → 30 个（SM44，技术支持部 2026-12-19「30 个可以」）。不加迁移，不改入账。
- 2026-12-19：**通联支付二期 POS 刷卡、三期每日对账、小程序支付一起做完（同一张 PR #871）**（店主「请你直接开开发pr，把主线和小程序部分都做完，然后服务器和小程序现在拌好是不一样的，注意区分」，`docs/ALLINPAY.md` 第 7–9 节，`docs/MP_RECHARGE.md` 第 10 节，`docs/PENDING_DECISIONS.md` TL19–TL26）：**两套参数**——门店收银读 `ALLINPAY_*`、`ALLINPAY_MIS_*`，小程序读 `MP_ALLINPAY_*`，互不借用（TL20，会话的理解，店主可纠正）。**POS 刷卡**（迁移 1031–1032）：收银台「POS机」那一步推单到这台电脑选的那台 POS，等刷卡，刷成自动记到账（凭证只记卡号后四位）；没结果的停在支付中、查回与每分钟查、不自动作废，推单满 100 秒以后由推单的人或值班经理「确认没收」（先再查一次）；POS 的钱在 POS 上退。**每日对账**：06:20 以后把最近 3 个营业日本店记没收成、还在支付中的正式交易逐笔去通联查，对不上的列在后台「对外接口 → 通联对账」，只读不改账；对账单上传等通联给样本（TL16）。**小程序支付**：`MP_PAY_CHANNEL=allinpay` 改走通联统一支付 W06，网关加 `/v1/pay/allinpay-notify` 只转发，验签、核对、查单后只入一次账；5 分钟关单与退款规矩、W11 不撤销；微信直连留作后备（TL17）。这张 PR 带了小程序线的目录（TL19），店主说「CI过了你直接合并就行」，由主线上车；TL7–TL14、TL17、TL18、TL21–TL26 店主「全部按照默认」定下。都**没连过真的通联与云MIS**。
- 2026-12-19：**接通联支付：扫码枪直连（一期）先做，POS 刷卡、对账、小程序支付分线排开**（店主给了通联的终端收款接口、小程序支付接口两份文档：「我们目前聊了一个第三方支付，请看看我们系统怎么做接入，给一个具体方案」；定「扫码用枪 刷卡用POS」「全部按照你推荐的来，然后请你分配开发线，主线要做什么，小程序线要做什么，进行开发」，`docs/ALLINPAY.md`，`docs/PENDING_DECISIONS.md` TL1–TL18）：前台扫码枪照旧，门店系统直接调通联「统一被扫」（微信、支付宝由通联一家收，CW7 原来的各接一家不做）；银行卡在通联 POS 上刷，由门店系统经云MIS 推单；小程序支付改走通联「统一支付」。**分线**：主线做一期扫码枪直连、二期 POS 刷卡（要迁移，开工时去 #384 占号）、三期每日对账，并导出签名与发请求的函数给小程序线用；小程序线做下单、通知、查回、退款与网关的通知地址，由店主合并；本机角色放密钥、联调、独立验收、发布。**一期已做**（没有迁移）：通联被扫的正式实现照文档写完，对着本机的仿通联服务测（CW22 原来说等商户号联调时再写，TL6 改成先写）；撤单等下单满 5 分半钟、到账不满 5 分半钟的部分退先记「退款中」到时间自动退、当天整笔退走撤销、退款没回应留「退款中」不记失败、回包签名或单号或金额对不上不认到账、本店单号加 6 位随机尾巴。没配通联的环境变量时和原来一样；配了也要过「测试环境联调 → 正式商户号 1 分钱收退 → 店主放行」三步才给收银用（TL7，待确认）。**没连过真的通联**，联调核对项见 `docs/ALLINPAY.md` 第 10.2 节。
- 2026-12-19：**加钟、加项目、换项目等均须基于房间已有项目；无项目房统一走「安排项目」**（店主：「加项目和换项目，加钟这些都应该是基于房间已有项目的情况下才有的执行动作」，确认前端按钮按钟单状态收紧、只开房/休息/已全下钟未退房跟轰趴房一样走「安排项目」，`docs/CRM_ROOM_FLOW.md` 第 73 节，`docs/PENDING_DECISIONS.md` RF139–RF140）：`F2 加钟`（含行内与回车菜单）仅在上钟中开放，`F3 加项目`、`F4 换技师`、`hx 换项目`、`F5 上下钟`仅在有进行中项目时开放；只开房、大厅只休息、原项目全已下钟未退房在右栏顶部出「安排项目」大按钮；后端 `add-item` 新增可选 `mode`（`'add' | 'arrange'`），`add` 无进行中项目拒 `409 NO_ACTIVE_SESSION`，`arrange` 房间历史记「安排项目」。没有迁移，权限与计费不改。
- 2026-12-18：**房间配置只在价格表的设计稿**（店主：「为什么明明是空房间却安排不出去」「我的总诉求就是配置要简单」「或者你让我在一个地方能配置好也行啊，我现在都不知道业态跟房间价目的对应关系」，`docs/ROOM_CONFIG_1218.md`，`docs/PENDING_DECISIONS.md` PZ1–PZ10 待确认）：核对了业态在认房、派技师、项目进房、房费里的用处；推荐价格表每行加「开法」、只在价格表一处配，分 4 批。只改文档。
- 2026-12-18：**「项目与房间」加上足浴包房、轰趴房，轰趴房设过的照表**（店主：「为什么这里的房间类型没有足浴包房和轰趴房」「加进项目与房间表」「轰趴房要能做很多其他项目 要怎么做简单的方式实现」，`docs/CRM_ROOM_FLOW.md` 第 72 节，`docs/PENDING_DECISIONS.md` RF136–RF138）：按小时收、业态是技师服务类的足浴包房照普通房进表；轰趴房进表，这一列设过的照表，价目表的支持房型（RF124）不再管轰趴房，没设过的照原来只进大堂按摩。不动钱、不加迁移。
- 2026-12-18：**棋牌房、轰趴房跟客房一样有「开房」按钮；轰趴房开了房安排技师项目、点餐**（店主：「康美养生的板块的棋牌房还有休闲娱乐板块的轰趴房 都要项客房那样有单独的开房按钮，其中轰趴房开放后能选技师项目 同时 也能下单餐饮」，`docs/CRM_ROOM_FLOW.md` 第 71 节，`docs/PENDING_DECISIONS.md` RF134 待确认，RF135 店主定只给娱乐部）：空着的开单即占用的房右栏主按钮「开房（回车）」，与回车同一个开单计时；开着的轰趴房「安排康美项目」「点单」两个大按钮；轰趴房默认开餐饮点单；棋牌房业态没加进开单即占用的说去「房间 → 规则」加；娱乐部负责人、员工加「客房入住、退房」，自己开轰趴房（迁移 `1024`），康美部不加。计费、服务端写入不改。
- 2026-12-18：**服务费卡片里集中设「不收服务费的项目」，菜也能加**（技术支持部：「餐饮板块的内容可以设置不收服务费吗，可以在服务费配置这里单独添加不收服务费的项目」——餐厅的白酒、洋酒开瓶费是菜，以前没有地方勾，照收服务费）：后台「手牌 → 前台规则」服务费卡片下面列出不收服务费的项目，菜和别的项目都能加入、移出；改的还是迁移 702 那一个勾，手牌、团员、桌台结账的算法不变。没有迁移。默认做法 FJ56（待确认）。#856
- 2026-12-18：**价格表组头选了「派」技师的房也能派钟**（店主问「只有业态是 SPA、按摩、踩背、头疗、足浴、投影足浴这 6 种的房间能派钟」这条在后台哪里设——原来写死在代码里，组头的「开房派不派技师」只存着；店主：「让派技师的能派钟」，`docs/PENDING_DECISIONS.md` JG57，`docs/ROOM_PRICE_TABLE.md` 第 7 节）。
- 2026-12-18：**按摩项目分类：每个项目能归一类，分类可新增、改名、排顺序**（店主看着「房间 → 项目与房间」问「这里的项目分类在哪里可以调整」，接着说「这个分类应该在按摩板块有对应的可配置项目」「我要做到的就是每个项目能配置到对应的项目分类」「然后项目还可以调整项目分类，项目分类可以增加可以改名字」，`docs/ITEM_ROOM_GROUPS.md`，`docs/PENDING_DECISIONS.md` XF1–XF6）：后台「价目与套餐 → 按摩项目分类」加、改名、排先后、删空的项目分类，要技师的项目逐个或成批归类；「项目与房间」的行、房型能做与首选、前台排房和服务端核对都按项目分类，没归的照原来的分类。改名时各店这一行的设置跟着走。只管排房，提成、券、营业额照旧按收银分类（店主答「只管排房」，XF2 已定）。店主看了说「这些项目跟价目表的项目对不上」，选「只列价目表的，其余停用」（XF7）：两页只列全品类价目表「按摩及助浴价格」里的项目，技师项目正式表另建的等不在价目表里的单列、确认后一起停用（不删）。迁移 `1022`–`1023`，升级后排房不变。
- 2026-12-18：**改房态加「占用」；维修的房间只拦自动派房**（店主：「改房态这里加一个占用功能，打了占用功能的房间不可以参与自动派房 不可以安排项目和计费，要用的话就要取消占房才能用，维修房不参与自动派房，如果手动派可以正常派」，`docs/CRM_ROOM_FLOW.md` 第 70 节，`docs/PENDING_DECISIONS.md` RF129–RF133）：空闲、已预订的房间能占（必须写原因），占用的房间什么都不能开、不计费，取消占用才能用；维修的房间自动排房不排，手动派照常，派进来的客人照在用显示、维修标记留着，只有恢复使用结束维修。迁移 `1020`、`1021`。
- 2026-12-18：**能只开房的房有「开房」按钮，业态写错的说去哪改**（店主选中 F305「足浴包房」按 F8 只出「不安排技师、不做康美项目」：「F8不是只开房啊 能跟客房一样做一个开房按钮吗，这个配置在后台那里配置呢」，`docs/CRM_ROOM_FLOW.md` 第 69 节，`docs/PENDING_DECISIONS.md` RF128）：F305 这一组的业态是导入时写的房间类型名「足浴包房」，不是技师服务类，房态按大厅一类开。在「房间 → 价格表」改组头的业态为「足浴」，加上按小时的收法和「新房费计价」，才能只开房。能只开房的空房，右边主按钮是「开房（回车）」，选中回车也是开房。价格表上业态开不了房的组给提示，房态上这种房说去哪改。没有迁移，服务端写入不改。
- 2026-12-18：**休息大厅的床位也能换房（换位置）**（店主选中床位 L101 按换房，提示「没有同类的空房」而同类空着 99 张床位，店主：「这里应该可以换房 或者说换位置」，`docs/CRM_ROOM_FLOW.md` 第 68 节，`docs/PENDING_DECISIONS.md` RF127）：整间换房、只换一位在服务端与页面都放开床位，换到同一房型的空床位，一人一床；原来那张照退房转不转待清。没有迁移，钟、账、权限不改。
- 2026-12-18：**每一单下面加「退项目」**（店主在轰趴房按 F6 退不了房——一单派了技师一直没上钟——问了原因以后说：「这个退项目的按钮能加到项目的卡片里吗 不然找不到」，`docs/CRM_ROOM_FLOW.md` 第 67 节，`docs/PENDING_DECISIONS.md` RF126）：右边详情里每一单下面「换房」「加钟」「换技师」「换项目」后面加「退项目」，走回车菜单里同一个退项目；退房被拦时的提示指向这个按钮。没有迁移，服务端与退钟规则不改。
- 2026-12-18：**没过 0 点的房费 12:00 不切开**（#812：免费结束以后从 11:35 用到 12:45 的按摩房原来在 12:00 切开各自取整、收 2 小时；主线会话问收 1 小时还是 2 小时，店主答「Charge continuously」，`docs/PENDING_DECISIONS.md` JG53，`docs/ROOM_PRICE_TABLE.md` 第 4.1 节第 5 条）：当天 0 点以后才开始计费、没再过 0 点的，这一晚没到过夜价就不在 12:00 切开、连着按小时；过了 0 点的照旧每晚切开。按小时写了纯数字过夜价的房同一条。没有迁移。
- 2026-12-18：**等店主定的默认做法一次定**（主线会话列了开着的 54 张等店主定的 Issue，每条带推荐；店主：「3、康美部要能看得到各种按摩房的房费 他们就是负责就是安排按摩项目和对这些房间收费的人 其他的按照你」，追问后选「开始和撤销都给」，`docs/PENDING_DECISIONS.md`「2026-12-18 店主答复」）：康美部看按摩房房费、开始与撤销计费照 12-16 已上线的做（RF118、RF122，免房费照旧在前厅收银台，RF114）；团员结账的会员卡、团购券、挂账、港元照普通结账开、只收自己付的部分（CX100，#528，要开发）；附加优惠维持不自动抵扣（#447）；《房间与房价》导入补已有房间空着的人数（RF37，#426，要开发）；康美部就地开房撞上预约时的说法照换房改（RF116，要开发）；其余 40 多张 Issue 里的待确认照默认定。三件实物信息店主答「按照之前文档里的」：座位屏按 1920 × 1080 横屏触摸（JF17），小维面板按 1024 × 600 横屏（BT12），M378A 按爱普生 TM-L100 登记，真机到了再核对。
- 2026-12-16：**收银台一律只记账、「买角」并进补单台**（店主：「合并的话就把买角直接去掉吧，前段和后端代码层面都做精简，收银台一律只计费不出厨房单」「包括按摩项目也是」，`docs/V8233_DESK_LAYOUT.md` 第 4.1 节，`docs/PENDING_DECISIONS.md` MJ1–MJ5）：收银台的「买角」命令、后台「买角代号」与前台规则里的 `buyCodes` 去掉；补单台、命令栏直接加项目的菜不出厨房单、不看售卖时段与沽清；补单台选了技师的按摩钟单直接记成已下钟（不进钟房、不动排位，上钟时刻按挂账这一刻倒推计划时长），没选技师的只记账；1205-08 的 `techLater` 按只记账记。无迁移。
- 2026-12-16：**项目安排刷手牌：光标在哪一位就填哪一位**（店主问 iPad 能不能刷手牌后：「我项目安排也要改可以支持刷手牌，光标在哪列就填入哪列」，`docs/CRM_ROOM_FLOW.md` 第 62 节，`docs/PENDING_DECISIONS.md` DV8、DV9，DV9 店主确认「按默认就行」）：项目安排认键盘式读卡器与本机设备服务报的读卡，按芯片号查到手牌填进光标所在的那一位；没有迁移、服务端不改。iPad 没有能读卡的 NFC，刷手牌要外接键盘式读卡器（`docs/DEVICES.md`）。
- 2026-12-16：**休闲娱乐只有轰趴房安排康美项目、轰趴房先开房、虫洞与电竞房照台位开台**（店主：「关于休闲娱乐板块只允许轰趴房可以安排康美养生的项目，虫洞和电竞房开台的流程还是跟台位那边的流程是一样的操作」「轰趴房的开单流程，首先应该是先开房……项目安排和点餐流程都遵循原部门康美和餐饮的操作流程」，`docs/CRM_ROOM_FLOW.md` 第 59 节，`docs/PENDING_DECISIONS.md` RF105–RF110）：开着的轰趴房能给房里的客人登记康美项目（没开房拒绝 `PARTY_NOT_OPEN`，不按核定人数拦，下钟不占房，房费只按使用单收），点餐挂开房的手牌；休闲娱乐「房间」页刷手牌照台位开、结束电竞房与虫洞。无迁移。
- 2026-12-16：**发卡台一次发牌不限 12 张**（店主：「发卡台 一次只能发12张手牌的限制要取消」，前端线 FD-5，`docs/FRONTLINE_FRONTDESK_API.md` 第 1 项，`docs/PENDING_DECISIONS.md` FQ1–FQ3）：接待发牌接口一次最多从 12 位放到 500 位（= 团队人数上限），请求体上限跟着放大；发卡台散客一单、「团队」页签一批都一次提交，要么全发要么全不发，发出去同一组。当场授权一次 12 张照旧。不加迁移。
- 2026-12-16：**项目安排电脑的底栏改回 #601**（店主看了 v8.5.5：「下面这里不用改我的啊，现在下面这里不好看」，`docs/CRM_ROOM_FLOW.md` 第 58 节，RF104）：电脑只有中间一列一位，标题、开始时间与常驻底栏照 #601，与 iPad 一样。
- 2026-12-16：**康美部在康美养生就地开房、项目安排电脑一列一位**（店主在演示服看了 #616：「我在房间那里输入手牌号这后就跳转的到项目安排那里去了。之前我们本来我就可以在房间单独开房的，这个项目安排板块只是为了我们方便一次性安排多位客人」「项目安排这个PC端应该还是延用之前一列一列的排版，这种排版是只针对iPad做的调整」，`docs/CRM_ROOM_FLOW.md` 第 58 节，`docs/PENDING_DECISIONS.md` RF102–RF104）：康美部敲手牌、刷手牌或点空房「开房」就在康美养生开这一单，派钟照项目安排一位出；项目安排电脑上恢复一列一位，卡片排法只给 iPad。
- 2026-12-15：**前台体验 12 个问题**（店主转来《Yuzu 前台体验分析与开发任务》：「读这个文件然后进行开发，有问题问我」，规则 CRMZ1–CRMZ5、「买单不离场」与默认做法 TY1–TY12 见 `docs/PENDING_DECISIONS.md`，收银台部分见 `docs/CASHIER_REVAMP.md` 第 19 节）：01 登记过的收款按 Esc 不丢，放弃要明确选；02 一走一留的确认按钮和完成页写「本次共收」并分列；03 换团搜不到时不能再给旧团录牌，草稿按团留着；04 儿童手牌在收银台标出来并写现在按哪种票算；05 改约不把自己占的时段算成冲突；06 历史账单主金额写实付，优惠、先付另列；07 F4 减免把基数、服务费、抹零、应收分开写；08 手工交易号 4–32 位；09 下一位先取到新账才让收款，同行不默认勾选；10 客诉打印默认照当前筛选；11 外出分开写在店多久、外出多久、什么时候提醒；12 发卡台 F5、F6 键上写「未开放」，F2 只改称呼、不再选票种。不加迁移，不改入账。
- 2026-12-15：**泡池项目面板只留助浴**（店主：「关于泡池的需求，我想你在项目里面只留助浴的项目，其余的不需要」；看过预览后定「按预览改泡池」，`docs/FRONTLINE_POOL.md` 第 9 节、`docs/PENDING_DECISIONS.md` PO7）：泡池页一级项目面板只列「助浴」分类，SPA、足疗、头疗、康养、中医等到钟房、康美养生下单。只改页面，不加迁移，服务端、派钟、下钟不变。
- 2026-12-15：**后厨出单机注意项、吧台去掉旧版取餐叫号**（店主 Word《后厨&吧台功能优化需求》三条，看过预览后回「按预览开发」，`docs/KITCHEN_ATTENTION.md`，`docs/PENDING_DECISIONS.md` KA1–KA8）：厨房出品（档口屏、传菜口）和后厨总览右上角加【注意项】按钮。有出单机异常时变红、写条数，点开列档口、设备编号、异常类型、发生时间，没打出来的单照旧能补打、不用打了。原来顶上一台一条的出单机横幅收进按钮。吧台页头删掉「旧版取餐叫号」，「取餐叫号」页签（水吧门口叫号屏）保留。不加迁移，`GET /api/kitchen` 的 `print` 多了设备编号、状态开始时间、单子该打到的那台。KA6–KA8（恢复后不弹提示、弹窗不放后台链接、变红不响不闪）店主 2026-12-15 确认照默认。
- 2026-12-15：**iPad 好用版**（店主用 iPad Pro 11 英寸第三代开康美养生、项目安排、休闲娱乐，嫌挤；看过预览后定「项目安排这里可以这样按预览的开发，但康美养生这里不行这个布局，重新帮我设计一版，然后 iPad 的话跟 PC 端区别是，iPad 不需要使用快捷键」，新版康美养生也已确认，`docs/PENDING_DECISIONS.md` DV5、`docs/DEVICES.md`）：项目安排一张卡一位、卡里左右两列、底栏常驻；康美养生右栏照原宽，操作改大格子、用不了的收起、「派钟」钉在底部；iPad 上不显示快捷键（#601）。
- 2026-12-14：**外出去掉限时选项**（店主：「你吧外出限时段的几个选项彻底删除」「我要的是改掉那几个选项」，`docs/PENDING_DECISIONS.md` AW18）：收银台 F2 外出那一问去掉「限时 1–4 小时」「改成不限时」，F2 锁的都是不限时。只删选项，到点通知、「不限时」字样、服务端接口照旧；不加迁移。
- 2026-12-16：**工作台：只在某一页的文字、每份菜单的氛围大图**（店主在主线会话里提：「增加文字会同步到每一个页面，我只要在一个页面加」「不同的菜单设置不同的氛围大图……可以跟不同菜单在工作台里修改」，`docs/EMENU_STUDIO_1216.md`）：菜单页上新加的文字、矩形、圆形默认只在画布上这一页（右边「放在哪」可改成每一页都有、垫在菜下面），复制到另一页粘贴就只在那一页；起始页选中氛围大图，按画布顶上切的菜单给这份菜单换一张（各自裁切，「用回默认」回到后台设置里那张），平板开台交给客人时欢迎页是这份菜单的图。没有迁移；决定 `PENDING_DECISIONS.md` WP1–WP6。四道菜的版式另出「自定义版式」方案，待店主定。
- 2026-12-16：**工作台自定义版式**（店主「在版式模块允许自定义创建版式，版式支持自定义添加菜品数量，一个菜品允许添加 1-2 张图片，默认配上对应文字和点菜按钮」，看了方案「按方案开工」，`docs/EMENU_STUDIO_1216.md` 第 6 节）：工作台「+ 添加版式」新建一种自定义版式，选几道菜（1–8）、每道几张图（1–2）、一排 / 两排 / 左图右字，每道菜默认有图、菜名价格和加号，第 2 张图用详情大图（没有用餐品图）；画布上照常改；后台排页的版式下拉里选。四道菜的版式并进来做。迁移 `706`–`707`；决定 WP7–WP12。
- 2026-12-17：**工作台预览：任选菜单、门店的几点、全部能点**（设计师：「预览功能只能看当前时段的菜单，而且如果点不了的话还会致灰，我作为设计师想看不同时段的状态和不同菜单的完成呈现」，看了方案「按推荐开工第一步」，`docs/EMENU_STUDIO_1217.md`）：预览弹窗里选菜单（停用的也行、或按时间自动）、门店的几点（现在、各餐段、自定义）、菜品全部能点或照这个时间灰显、语言字号跟画布；条件写在链接上，改了不用重新生成码，真平板扫码一样。新接口凭这家店没过期的预览码取菜单，平板实时接口不动。没有迁移；决定 YL1–YL8。预览页里直接切条件是第二步。
- 2026-12-17：**工作台预览第二步：预览页里直接换条件**（设计师：「开工第二部」，`docs/EMENU_STUDIO_1217.md` 第 4 节）：预览页顶上那一条点开就是预览条件，换菜单、门店的几点、菜品、语言字号不用回工作台；换了一份菜单回欢迎页、清空没下单的菜，别的原地刷新；条件写回地址栏，刷新不丢。凭同一个预览码另给「能选什么」（点餐平板账号也能换）。没有迁移；决定 YL9–YL12。画布上照某个时间看灰显等是第三步（可选）。
- 2026-12-19：**工作台优化：选中框不压字、段间距、版式里新增图文与文案、复制粘贴**（店主转来《工作台优化需求 222》六条：「请帮我通读这个文件内容……先出一个预览版本，你还需要自己进行检测，如果有 Bug 的就进行自动修复」，`docs/EMENU_STUDIO_1219.md`）：选中框画在字的外面，菜名两行截断不再裁掉上缘（平板也是）；版式里「菜名价格」块与竖排小标题多一项「段间距」，蓝框跟着内容变大，价格总在框里；「版式」左栏「新增文字」「新增图片」「编辑文案」（文案放在菜的下面），加的钉在这一页或这一种版式的每一页，能拖、能改；复制粘贴「无反应」的病根是焦点留在右边输入框，点画布时放掉，新增的图字能复制粘贴、拖、挪、删；自测发现第 2 道菜的文字贴过去跑到照片上面，一并修好。没有迁移（版面多可选的 `pgap`、`onLayout`）；决定 `PENDING_DECISIONS.md` BX1–BX12，都待确认。
- 2026-12-15：**工作台优化：复制粘贴、文本框跟着字、顶对齐、添加版式**（店主转来《工作台优化需求》四条：「通读这个文件，帮我开发这些内容」，`docs/EMENU_STUDIO_1215.md`）：「版式」里 Ctrl / ⌘ + C、V 复制选中的块与元素，贴到选中的（没选中贴到同一编号：换页、换版式照原样搬过来），一组块按第一个目标摆；普通画布粘贴框里的也换编号、一次次错开；新加的文本框宽高跟着字（字多撑开、字少收小，拉左右两边变成宽固定）；「对齐」加顶对齐、底对齐；「版式」旁边「+ 添加版式」：上传别处导出的版式文件或照现有的复制一份，成为在 11 种之一上改出来的新增版式，哪一页用它在工作台里换，能导出、改名、删掉。没有迁移（新增的版式存在工作台版面里，不改每页版式的约束）；默认做法 `PENDING_DECISIONS.md` GB1–GB9，都待确认。
- 2026-12-14：**电子菜单换字体：中文与数字 TW-Sung，英文 Source Serif Light 110%**（店主转来品牌部《品牌部工作台字体需求》两条与两个字体文件，`docs/EMENU.md` 第 26 节，默认做法 `docs/PENDING_DECISIONS.md` ZX1–ZX8）：平板菜单、工作台画布、后台预览里所有中文与数字是 TW-Sung（品牌部的文件有一处表头不合规范、Chrome 整款拒收，照政府資料開放授權條款只修这一处；7.8 MB、传输约 4 MB），所有英文是店主给的 Source Serif 4 18pt Light（正体，同一天换掉第一次给的斜体）横向放大到 110% 另存的一份（照 OFL 改名）；取代 Lusitana、Average Sans 数字与授权品牌英文字体在菜单上的用法。没有迁移。
- 2026-12-13：**收银台外出改版定了**（店主：「现在的操作太不方便了 操作不方便 管理也不方便 给我出一个方便的方案」，在主线会话里逐条答，`docs/PENDING_DECISIONS.md` AW1–AW17）：外出只在收银台办；默认收预付，收钱用结账的收款区（扫码、现金找零、POS、微信、支付宝，照团员结账 CX89–CX91）；F2 一键外出、按勾选几张一起、F2 回来；左栏常驻外出、交班页列外出、外出记录；外出满 24 小时提醒，人手锁单 / 结单 / 取消提醒（「锁单先不改」：门票照常跳档）。分三版做，第一版动收钱，迁移用到时先在 Issue「迁移号登记」占号。
- 2026-12-13：**团队套餐的门市价含服务费**（店主：「团队套餐设计那里原价应该包涵服务费，团队套餐是一口价」，`docs/PENDING_DECISIONS.md` TD13、`docs/GROUP_DEAL_PRICE.md` 第 1 节）：清单套餐的每人门市价 = 清单合计 + 服务费（前台规则的比例），套餐编辑框、套餐卡片、预订弹窗与列表、确认单、收银台团队卡片都拿它与含服务费的一口价比省多少、几折；优惠价、成交价不能高于它，套餐没设优惠价的预订照它抄。不加迁移，结账不变（成交价本来就含服务费，TD5）。
- 2026-12-12：**柚子饭堂后台导入一周菜单**（店主发来厨房的《汤崎员工餐菜单-12.14-12.20》.xls：「帮我新增柚子饭堂导入菜单导入更新功能，这个是饭堂菜单表格」，`docs/CANTEEN.md` 第 7.1 节，默认做法 CM1–CM7 记在 `docs/PENDING_DECISIONS.md`）：后台「柚子饭堂 → 菜单」加「导入一周菜单」，选 .xls / .xlsx / .csv → 预览每天每餐 → 导入（直接发布或存成草稿）；同名的菜留着赞，预览以后菜单被改过拒绝；服务器直接读 WPS、Excel 97 存的 .xls（`lib/xls-read.ts`，不加依赖）。迁移 `676`、`677`。
- 2026-12-12：**成本卡导入加后台页面入口**（数据上传会话转来的需求：数据上传的角色只用后台页面；店主定「正式服不用命令行导成本卡」，`docs/COST_CARDS.md` 第 12.2 节）：ERP「成本卡」页顶栏加「导入成本卡表」，选 `.xlsx`（浏览器里先去掉图片）→ 预览（与命令行同一份摘要：认出几张卡、原料新建与沿用、快捷成本卡新建 / 换成新卡 / 没变跳过、反推与没写价钱的、改了名的、与表格差 5 分以上的卡）→ 带预览摘要与操作编号生效，整份一个事务，同一编号原样重提返回同一结果，没收到结果的进「结果待确认」；部门默认出品部可改，经办人是登录的人；老版 `.xls` 提示另存。默认做法 CC37–CC40 待确认（只有「成本卡：全部」能导、`.xls` 不收、去掉图片、预览以后数据变了拒绝）。迁移 `888`、`889`（导入记录 `cost_card_imports`）。
- 2026-12-12：**厨房成本卡表导进 ERP 成本卡**（店主发来四张工作表 93 张卡的 xlsx：「帮我把这个文件里面的成本卡直接导入到 erp 的成本卡里面」「里面的原料帮我直接在里面建档」，`docs/COST_CARDS.md` 第 12 节）：加命令行 `import-cost-cards`（默认只预览，`--apply` 才写），表里的原料直接建成餐饮板块的原料，93 张卡导成出品部的快捷成本卡（店主选的 CC31–CC33：快捷成本卡不算进哪一天的成本、归出品部、西厨房的 7% 加一行「损耗及调味料」；同名不同价、只写了成本的、ERP 已有同名的三种做法 CC34–CC36 待确认）。没有迁移；门店的服务器上由店主同意后跑。
- 2026-12-12：**工作台优化：左上角字标换品牌部原图、任何元素都能删**（店主转来品牌部《品牌部工作台优化需求》两条，`docs/EMENU_STUDIO_1212.md`）：平板顶栏左上角（与工作台起始页的横排字标）换成品牌部给的原图，按原图 827 : 155 一比一、怎么拉都不变形，旧版面里按原来比例拉过大小的照高重算宽；工作台右边「删除」删掉选中的全部（Ctrl / ⌘ 多选的一起，卡片模板里 Delete 键也行），菜名、价格、加号、顶栏的几块原来删不了的都能删（藏起来，可以恢复），删了客人要用的发布前检查黄字提醒；必需的功能块删除就是藏起来，版权行藏了长按退出照旧、待确认提示藏了照样弹出（店主选「能删，功能留着」）。没有迁移；默认做法 `PENDING_DECISIONS.md` YH1–YH6（YH5 已定）。
- 2026-12-11：**餐饮后台管理需求三条**（店主转来门店的《餐饮后台管理需求汇总》第 12 版；之前几版的第 4 条「两处都能改菜品信息」这次没有，不做）：价目与套餐 → 消费项目加搜索框，编辑框加「删除」（停用并隐藏，能恢复；价目表管着的在价目表里停用）；全品类价目表新增一项时已有同名的先弹框二次确认；菜品管理顶栏加「多选」（全选、批量上下架），点「上架」后这道菜留在原处、页面不跳。默认做法记在 `docs/PENDING_DECISIONS.md`「餐饮后台管理需求」（CY1–CY6）。没有新迁移。
- 2026-12-11：**工作台多选对齐、删除与撤回、返回上一版；后台删菜、页面预览与裁切**（店主转来品牌部《品牌部电子菜单工作台需求汇总》五条，`docs/EMENU_STUDIO_1211.md`）：工作台按住 Ctrl / ⌘ 点多选同一页不同菜的元素，右边「对齐」对到先选中的那个（左、中、右，另有上下居中、等距）；右边加「删除」「撤回」，「更多」加「返回上一版」（默认只换草稿，可勾平板也马上回去）；CRM「菜品图文」每道菜加「删除」（软删除，从各页撤下、腾出价目项目）；「分类与版面」每页加「预览」（平板点餐页的样子、能放大缩小、跟着改动变），点预览里的图片在右边裁切（平移、缩放、焦点，存在这一页上、平板照它画）。迁移 `672`、`673`；默认做法 `PENDING_DECISIONS.md` WT1–WT10，都待确认。
- 2026-12-11：**门票与餐价回到全品类价目表**（店主：「能把门票加回全品类价目表里吗 放到门店那一栏」「餐价 也加进来 带编码」，回「确认A」）：「门店价格」列出门票、夜间票与四段餐价，只看不改（还是在门票页、餐段改），每一项带门店的 MD 编码（与价目表同一个计数，发了就不变），导出带这几行、再导入跳过；门票页也写编码。没有新迁移。见 `docs/PRICE_CATALOG.md` 第 12 节、`docs/PENDING_DECISIONS.md` PL1–PL5。
