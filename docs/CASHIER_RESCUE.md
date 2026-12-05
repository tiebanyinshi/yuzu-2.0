# 收银台抢救（店主 2026-12-05）

店主 2026-12-05：收银台模块堆了很多次改动，冗余、重复、难维护，做一次快速抢救——前端优化、后端重新梳理、数据库查漏补缺。本文是这次抢救的方法、现状清单与进度；一个 PR 一块，每块做完在第 4 节记一行。

## 1. 方法（第 0 步：先学怎么改「屎山」）

看了这几个开源项目与方法（只学方法，不搬代码、不加依赖；能临时用 `npx` 跑的只出报告，配置不进仓库）：

| 项目 / 方法                                                                                                                                                                                          | 学到什么                                                                                                                                   | 这次怎么用                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [knip](https://knip.dev/)（[处理误报](https://knip.dev/guides/handling-issues)）                                                                                                                     | 从入口文件建引用图，走不到的文件、导出算没人用；算出来的动态 `import()`、只在字符串里出现的路径它看不见，会误报；`--fix` 直接删代码        | 临时 `npx knip` 出一份报告；柚子的页面是 `lazyPage(() => import(...))`、路由与权限按字符串登记，报出来的每一条都 grep 名字、查路由表与登记处后再删，说不清的不删            |
| [ts-prune](https://github.com/nadeesha/ts-prune)                                                                                                                                                     | 按「文件:行 - 导出名」列没人用的导出，只报不改；`(used in module)` 是只在本文件用、可以去掉 `export`                                       | 和 knip 的结果交叉核对；本仓库 `npm run check:code` 已查没用到的导入与变量，这里补「导出了没人用」                                                                          |
| [jscpd](https://github.com/kucherenko/jscpd)                                                                                                                                                         | 词法单元 + 滚动哈希找重复片段；`--ignore-identifiers` 能找出只改了变量名的复制粘贴                                                         | 临时 `npx jscpd` 扫 `src/client/features/frontline/cashierDesk*`、`CashierDesk*` 与 `src/server/modules/frontdesk/`，专找前后端各算一遍的金额、几个部件各画一遍的同一块信息 |
| 特征化测试（[Feathers](https://en.wikipedia.org/wiki/Characterization_test)）/ 黄金基准 / [ApprovalTests](https://github.com/approvals/Approvals.NodeJS)                                             | 先用选定的输入跑现有代码，把**实际输出**写成断言（锁现在的行为，不判断对错）；时间、编号先抹掉才能重复比；人审过的输出存成基准进 Git       | 不加 Approvals 依赖，用 Vitest 自带的快照：重构后端之前，拿演示数据跑结账、预结、团队结账、预付、锁单，把金额、流水、余额存成快照；快照一变就停，先判断是不是有意的         |
| [Claude Code 最佳实践](https://code.claude.com/docs/en/best-practices)、[aider 使用技巧](https://aider.chat/docs/usage/tips.html)                                                                    | AI 要有能跑的检查，不然「做完了」其实没做完；小步走、先探路再计划再写；同一处纠正两次还不对就换思路                                        | 每一步配一条检查命令（快测 + 新写的用例 + 快照）；用例先在修复前跑一遍确认会失败，再修                                                                                      |
| [Mikado 方法](https://www.methodsandtools.com/archive/mikado.php)、[绞杀者模式](https://martinfowler.com/bliki/StranglerFigApplication.html)、[jscodeshift](https://github.com/facebook/jscodeshift) | Mikado：定目标、直接试改，坏了的地方记成前置条件、撤销，先做前置条件；绞杀者：找接缝，新旧并存一块块换；机械改名写成转换脚本，先预览不落盘 | 大块（例如合并 `CashierDeskPage.tsx` 里重复的金额与状态）先画前置条件、从叶子做起；不在一个 PR 里又删又改                                                                   |

**这次的做法（8 步）**：

1. **锁行为**：动后端或金额之前，先补特征化用例（快照），锁住现在的金额、流水与流程。
2. **只读体检**：`npx knip`、`npx jscpd` 只出报告，不加依赖、不提交配置。
3. **人工复核**：疑似没人用的，grep 字符串名，查路由、懒加载、权限与功能开关登记；有一处说不清就不删。
4. **定目标、拆前置**：一块一个 PR，先做被依赖的。
5. **一步一提交**：删、合并、改名分开提交。
6. **每步验证**：秒级 + 快测 + 这次新写的用例；用例先确认在修复前会失败。
7. **钱的结果不变**：金额一律整数分，已生效的单据只追加，写操作带操作编号，按 `docs/LOCKING.md` 的顺序加锁；演示数据的固定预期 `src/server/demo/*-expected.json` 不许因为重构而变。
8. **交给 CI 与 Codex**：整条门禁与浏览器全量交给 CI；碰到 `src/server/modules/frontdesk/**` 的走深审。

## 2. 店主 2026-12-05 截图里的问题

1. **团队结账时中栏的消费明细不见了**（`/crm/cashier?v=7`，A8060 与 B8186 一起结、已锁单、三笔预付）。原因不在团队或锁单的渲染分支：中栏是「抬头（不缩）+ 明细滚动区（`flex-1 min-h-0`）+ 整单优惠与调整（不缩）+ 小计（不缩）」，团队卡片、锁单横幅把抬头撑高，三笔预付把「整单优惠与调整」撑高，收银机 1280×720 上明细滚动区被挤到 **0 高**，只露出 B8186 那一条吸顶的牌头。修法：团队卡片与「整单优惠与调整」都放进明细滚动区（团队卡在最上面、调整在最下面），抬头只留牌号一行、小计一行，滚动区至少 120 高。用例：`e2e/frontline-cashier.spec.ts`「收银台抢救…中栏的消费明细照样看得到」（修复前量到 0 高、失败）。
2. **界面重复太多**：第二块，逐条见第 3.1 节（哪些去掉、哪些留着、为什么）。
3. **新版少了后端已有的功能、设置与前台对不齐**：再下一个 PR，照第 3 节的对照表补齐；没定的经营规则写默认值、标「待确认」进 `docs/PENDING_DECISIONS.md`。
4. **点侧栏「预约」侧栏展开成旧样子**：侧栏「只留图标」只认发卡台、收银台、点单那几个地址，「预约」虽然在「前台」组里，宽屏上照别的页默认展开（1440 宽量到 200）。改成「前台」组的页（发卡台、收银台、柜况、预约、团队预订、客诉台账）都只留图标；别的组照旧。用例：`e2e/old-addresses.spec.ts`「店长打开合并页的 -old…」里从收银台点「预约」（修复前失败）。

## 3. 现状清单（第 1 步，2026-12-05 只读核对）

路径缩写：FL = `src/client/features/frontline`，FDc = `src/client/features/frontdesk`，SV = `src/server/modules`。旧版收银台的代码在 `22f2c62^`（8.3.22 删掉的那次）。处置一栏：**修** = 这次抢救里做；**待定** = 经营规则，写进 `docs/PENDING_DECISIONS.md` 等店主；**不补** = 店主已定（`docs/FRONTLINE_MERGE.md` 第 34 行）。

### 3.1 界面上重复的信息（问题 2）

| 重复                                                                   | 处置                                                                                                      |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 左栏每行、中栏每个牌头都写「这次结」，左栏的勾已经说明了               | 修（第二块）：只把例外的「这次不结」写出来                                                                |
| 几张一起结时，中栏底下「本手牌 N 项 小计」与焦点手牌牌头上的小计重复   | 修（第二块）：一张牌时才有这一行                                                                          |
| 收款前「应收」两个大字：小票底下一个、结账区一个                       | 修（第二块）：关键金额只在结账区；小票上照打印的样子写一行；收款中小票那里是「还差 / 找零」               |
| 左栏标题「团队手牌 · 本次结账」与「全选 / 全不选」在 1280×720 挤成两行 | 修（第二块）：标题改「本次结账」，按钮不折行                                                              |
| 中栏抬头的牌号、会员名，与紧跟着的焦点手牌牌头                         | 留：牌头是连续排里分隔几张牌的，焦点手牌不在第一张时少了它分不清哪几行是谁的                              |
| 页头「团队待结」与中栏团队卡片                                         | 留：页头是全店有人先离场的团（点一下去那张牌），团队卡片是这张牌的套餐与备注（收银需求 10），不是同一件事 |
| 小票的逐项明细与中栏明细                                               | 留：小票是给客人看的预结样子（打印出来就是它）                                                            |

### 3.2 设置 → 前台（问题 3）

规则来源 `FrontdeskRules`（`src/shared/frontdesk.ts`），后台在 `CashierRulesCard.tsx`、`TagsTab.tsx`。

- **已接上**：`selfVoidMinutes`、`lineDiscountFloors`、`lostTagFeeCents`、`buyCodes`、`tagDepositDefaultCents`、`tagDepositMaxCents`、`billUnlockRequireAuth`、`hkdRatePpm`、`bigChangeCents`、`vipOverrideEnabled`。
- **只在服务端用、前台不必提示**：`overtimeGraceMinutes`（门票算钱）、`invoiceQrBaseUrl`（打印）。
- **没接上 · 修**：风险手牌的「挂账多」门槛写死 ¥2,000（FL/`cashierDeskModel.ts` 的 `RISK_AMOUNT_CENTS`，注释写着「接后台参数时再换」），在店时长用固定档；后台「客人规则」`GuestRules.risk.amountCents / stayHours` 已经能设，收银台改读它。
- **没接上 · 待定**：`overtimeSurchargeHourlyCents`（超时加收每小时）——旧版预填超时加收用它，新版发卡台不预填、收银台没有加收入口。
- **形同虚设**：`ticketDowngradeRequireAuth`——代码开关 `TICKET_AUTH_ENABLED = false`（`src/shared/grants.ts`），前后台都不看、后台也藏着；照旧，留给店主定要不要降档授权。

### 3.3 前台写死、后台改不了的（问题 3，多半是经营规则）

**店主 2026-12-05 确认**：下表标「待定」的 CR1–CR6（抹零、整单优惠授权门槛、收款方式、锁牌外出时长、找零 2 倍确认、超时加收预填）都照现在的做法，不改（`docs/PENDING_DECISIONS.md`「收银台抢救」一节）。

| 写死的                                                                                                    | 位置                                                           | 处置                                                                                           |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 抹零抹到十元（¥593.35 → ¥590），每次要授权，没有开关和每单上限                                            | FL/`cashierDeskActions.ts` `cmdRound`                          | 待定（`PENDING_DECISIONS` 3.2 已有「走优惠并经授权」）；注释「去掉个位以下」与代码不符，修注释 |
| 整单打折 / 减免一律要经理授权，没有金额门槛                                                               | FL/`cashierDeskAdjust.tsx`；SV/`frontdesk/bill-adjustments.ts` | 待定                                                                                           |
| 收款方式的种类、顺序、默认                                                                                | FL/`cashierDeskModel.ts` `PAY_METHODS`                         | 待定                                                                                           |
| 解锁、撤团购券、降档、打折的原因选项；打折原因在 `cashierDeskTicket.tsx` 与 `CashierLineOps.tsx` 各写一份 | FL                                                             | 修：打折原因合成一份；改成后台可设的待定                                                       |
| 锁牌外出最多 4 小时                                                                                       | `src/shared/away-lock.ts`                                      | 待定                                                                                           |
| 找零超过应收 2 倍也要确认                                                                                 | `src/shared/cashier-v8230.ts`                                  | 待定                                                                                           |
| 结账备注固定空（服务端收 200 字）                                                                         | FL/`CashierDeskPage.tsx`                                       | 不补（店主定过）                                                                               |

### 3.4 后端有、新版前台没用的接口；旧版有、新版没有的功能

- 没有任何前端调用：`GET /api/frontdesk/preview`（旧版「预结账」框；新版用 `checkout-preview`）、`PUT /visits/:id/preferences`（旧版客人偏好卡）、`GET /api/frontdesk/dining-subtotals`（旧版「只看餐饮」）、`POST /incidents/:id/assign`（异常指派，店主定不补）、`GET /api/frontdesk/coupons`、`POST /api/frontdesk/tags/batch`（旧版也没调过）。处置：确认没有别的调用方（小程序、员工小程序、脚本）以后删接口，进后端梳理那一块。 **处置（收银台抢救第六块）**：`GET /api/frontdesk/preview`（连同 `previewBills`、`PreviewBill`、结账预览六列 `PREVIEW_COLUMNS` / `previewBuckets` 与它们的用例）和 `GET /api/frontdesk/coupons`（`findCoupon`）删了，全仓（含两个小程序、网关、脚本、浏览器用例）核对过没有调用方；`POST /api/frontdesk/tags/batch` 留着（十几个用例拿它建手牌）；客人偏好 `PUT /visits/:id/preferences` 与「只看餐饮」`GET /dining-subtotals` 是新版没接上的功能，不是死代码，留着待定；异常待办指派 `POST /incidents/:id/assign` 是写入路径，界面店主定了不补，接口先留着。
- 店主定了不补的：在店清单的筛选排序、F1 充卡、组合同行（收银台只能退出同行）、账单抬头的风险提示、结账备注、买单时选票种、平台核销入口、快捷键一览、餐饮退菜。
- 新版标「暂未开放」的：F2 促销、买单不离场（⇧空格）、操作日志、服务费、附加费、审批中心——都是待定（`FRONTLINE_CASHIER_API.md` 第 8 项等）。
- 文档过期：`FRONTLINE_CASHIER_API.md` 第 3 节写锁单、解锁「暂未开放」，8.3.27 起已能用。

### 3.5 没人用、重复的代码

- 只在本文件用、可以去掉 `export` 的：FL/`cashierDeskModel.ts` `PAY_METHODS`、`cashierDeskCard.ts` `CashierCardOptions`、`cashierDeskPrepay.ts` `PrepayAnswer` 与 `prepayBreakdown`、`cashierDeskTeamLeave.tsx` `teamSplitText`、`TeamCard.tsx` `teamCardKey` 与 `useVisitTeam`；FDc/`guest.tsx` `useRiskAlerts`、`parts.tsx` `groupShort`、`payments.tsx` 的 `newRow` 等四个、`CheckoutReceipt.tsx` `PerkMarks`、`pending.tsx` 的四个。为用例导出的（`walletBlockReason`、`groupPrepayDue`、`resolveTeam`、`opsPath`、`CASH_RULES_STALE_CODES`）留着。 **处置（8.3.69，#215）**：这 18 个都核对过只在本文件用（全仓 grep，含用例、浏览器用例、脚本、两个小程序），已去掉 `export`；类型检查会报出去掉以后没人用的，没报。
- 重复：打折原因两份（见 3.3）；整单打折金额 `discountAmountOf` 前台、服务端各一份（挪进 `src/shared/`，两边用一份）；港元汇率、大额找零看板 `board.rules` 已有，FDc/`payments.tsx` 的 `useCashRules` 又单独请求一次 `/api/frontdesk/rules`。 **处置**：打折原因 8.3.67 合一；`discountAmountOf` 8.3.68 合一（#214）；`useCashRules` **留**：它是 60 秒缓存的一次请求，「结账记录」框里也用（那里没有看板），没有前台权限时按默认门槛，换成 `board.rules` 要改这条退路，不值得。

### 3.6 数据库（后端梳理那一块再查）

缺的约束、索引、表注释照 `docs/DB_REVIEW_V8147.md` 的做法查 `visit_*`、`checkout*`、`tag_deposits`、`visit_bill_*` 这几组表，迁移号用 `828`、`829`（用之前在 `docs/ROADMAP.md` 第 7 节核对还空着）。

## 4. 进度

| PR              | 内容                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| #210            | 第 1 节方法；第 2 节问题 1、4 修好并加浏览器用例                                                                                     |
| #212（8.3.66）  | 第 3 节现状清单；3.1 的界面重复去掉；抹零注释与代码对齐；`FRONTLINE_CASHIER_API.md` 锁单已能用的更正                                 |
| #213（8.3.67）  | 风险手牌「挂账多」读后台客人规则；四组快选原因进后台「快捷原因」（打折原因两份合一）；写死的经营规则记进 `PENDING_DECISIONS` CR1–CR8 |
| #214（8.3.68）  | 整单打折的金额算法前台、服务端合成一份（`src/shared/bill-adjust.ts`），特征化用例锁住结果                                            |
| 本 PR（8.3.69） | 18 个只在本文件用的导出去掉 `export`；`useCashRules` 核对后留着；v8.3.67、v8.3.68 发版记录                                           |
| 第六块          | 删掉没人调用的旧版预结账接口与团购券核对接口（只读、全仓无调用方）                                                                   |
