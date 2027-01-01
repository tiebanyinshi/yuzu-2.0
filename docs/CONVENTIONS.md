# 开发约定（专题）

资金、幂等、迁移这几条**核心规则**在 `AGENTS.md`「开发约定」，加锁顺序在 [`LOCKING.md`](LOCKING.md)。这里是其余的约定：功能开关、多门店、公共小工具、页面部件、登记处、名词、时间与时区。
每一条都是从 `AGENTS.md` 原样搬来的（工程治理一期，`docs/GOVERNANCE.md`），只分了节、长句按分号拆成子项，文字没有改。新的约定加在这里对应的一节，`AGENTS.md` 只在「按任务去哪看」里指路。

## 写入与数据结构

- 金额一律整数「分」，数量用整数（库存为千分之一单位）；不用浮点数算钱。
- 已生效的单据、流水、明细只追加；纠错走撤销 / 作废 / 冲销并留原因与经办人。
- 事务里不等外部调用、不做长时间的计算（8.1.3）：应用的数据库连接设了 `idle_in_transaction_session_timeout` 2 分钟，事务开着不动超过 2 分钟由数据库断开（放掉行锁，那一笔照旧「结果待确认」）；对外调用照旧在事务外。事务里的查询都要 `await`（`npm run check:code` 查）。
- 写操作带操作编号（幂等键），服务端行锁 + 数据库约束兜底；**按固定顺序加锁**：每个模块的顺序在 [`docs/LOCKING.md`](LOCKING.md)，写事务前先读总则和自己模块那一节，新的写入路径把顺序加进去。收款（充值、结账、反结账、退款单、退储值，以及客房的收退押金、退房）在锁业务行之前先对经办人未交班的班次加共享锁；收款开始时所在的班次在入账前已交班则整笔拒绝（`SHIFT_CLOSED`）。
- 页面超时、断网或写请求遇到服务器出错（5xx，事务可能已经提交；v0.7.23 起前端统一按结果不确定处理）后进入「结果待确认」：提交前本机保存原编号与原请求并读回核对，**保存不了就不发请求**；只读查回查不到**不能**断定没生效，只能原样重提，或经服务端确认作废后再重新填写。原样重提被明确拒绝时同样不能断定之前那次请求不会生效，先作废原编号再下结论。作废登记绑定原业务类型，按该类型检查权限，只拦同类型的原请求。
- 迁移只增不改：已发布到任何环境的迁移文件不修改，新变化写新的迁移。新迁移号先在 Issue「迁移号登记」（#384）评论占号（评论一发所有会话马上看得到，店主 2026-12-10），再在 `docs/ROADMAP.md` 第 7 节补一行，然后才用，避免两个开发会话撞号。迁移号（店主 2026-12-16，FJ52 / JG23）：三位号快用完，新迁移**从 `1000` 起用四位号**（`1000`–`9999`），占号仍去 #384；文件名 `编号_英文短名.sql`，短名只用小写字母、数字、下划线；`0999_`（四位却以 0 开头）、`10000_`（五位）这类写法 `npm run check:migrations` 拒绝，撞了已有编号也拒绝。`src/server/migrate.ts` 按编号的数值执行（编号一样的再按文件名），三位号之间的先后与原来一样，`1000_` 排在 `993_` 之后；`schema_migrations.version` 照旧存文件名，已应用的照旧认。给「确认作废」`op_fences`、操作编号 `idempotency_keys` 的类型约束加业务类型时，在当时的约束上追加（读出原表达式再 `OR` 上新类型，写法见 `162_customer_workbench.sql`），不照着某一份旧名单重建：几个分支的迁移在一个库里谁先跑不一定，固定名单会把别的迁移加的类型覆盖掉，那一类的「确认作废」就写不进去；`tests/op-fences-constraint.test.ts` 在迁移都跑完的库上逐个核对代码里登记的类型。
- 库结构（`docs/DB_REVIEW_V8147.md`）：新表写 `COMMENT ON TABLE`（金额列注明单位），新外键同时建索引，外键、CHECK 先 `NOT VALID` 再 `VALIDATE`，改完表重新生成 `docs/DATA_DICTIONARY.md`。新端口用 `lib/http-kit.ts`，定时任务用 `lib/throttle.ts` 的 `every`（`docs/BACKEND_REVIEW_V8148.md`）。
- 会员钱包（`members` / `recharges` / `consumptions` / `reversals` / `ledger_entries`）是唯一的储值账本，其他模块需要扣储值时在同一事务内调用钱包记账，不另建余额。
- 经营规则未定时内置模拟默认值并标「待确认」，记录在 `docs/PENDING_DECISIONS.md`。
- 按「消费单的 `checkout_id` 为空 = 会员工作台单独扣卡」统计时，要带上 `notLeavePrepay`（`src/server/modules/leave-prepay.ts`；不从 `frontdesk` 引，会绕成一圈）：团员结账离场时刷的会员卡（CX103）也没有 `checkout_id`，钱算在团队最后那张结账单里，漏了会算两次。

## 1. 功能开关

- **功能开关默认开（店主 2026-11-14，8.0.20 起）**：打开 / 关上一整块功能的开关，代码里的默认值是开；新加的功能开关也默认开（没配置好之前什么都不做，页面上写「还没配置」）。用例从「以往的开关都关着」开始（`tests/helpers.ts` 的 `legacySwitchesOff`，默认值由 `tests/switches-default.test.ts` 核对；前台规则里再加一个默认关的那里会红，要么改成默认开，要么写明依据列进去。浏览器验收的基线在 `e2e/global-setup.ts`）；会随钟点自己动的开关（如自动补货）在用例基线里关着、在自己的用例里打开，演示数据写入时把当天记成「已跑过」。规矩松紧与安全相关的选项不算功能开关，默认值照各自的决定（`docs/PENDING_DECISIONS.md` KG1–KG4）。

## 2. 多门店

- 多门店（8.0.22，`docs/MULTISTORE_V8022.md`）：请求的当前门店在上下文里（`lib/store-context` 的 `currentStoreId`），本店（编号 1）不设任何上下文——只有一家店时与以往完全一样。新加的业务表要按店分的，加 `store_id bigint NOT NULL DEFAULT yuzu_store()`（新写的行自动记上当前门店），读的地方显式按 `store_id = ${currentStoreId()}` 过滤，报表用 `storeIn(db, '列')`（「合并看」时是几家店）；
  - 写带 `store_id DEFAULT yuzu_store()` 的表要在事务里（`sql.begin` / `withTx`：事务开头才记上当前门店），不在事务外直接用连接池写，不然多门店时落到本店（`tests/schema-health.test.ts` ⑨ 核对，8.1.52）；挂的门店都停用了的账号登录拒绝 `NO_STORE`，不落到本店；
  - 要记公司主体的财务单据加 `entity_id DEFAULT yuzu_entity()`，有上级单据的跟着上级走。每分钟的任务、小程序入口在单据所在的门店里处理（`runInStore` / `inRowStore` / `forEachStore`）。会员、钱包、券、价目、ERP 的物料与供应商全公司一套，不按店分。

## 3. 公共小工具

- 公共小工具（v0.7.22 整理）：服务端的原请求摘要 `hashRequest`（`lib/idempotency`）、经办人与 IP `ctxOf`（`lib/context`）、下载响应 `csvReply` / `attachment`（`lib/csv`）、事务时限与单号 `setTxTimeouts` / `nextDocNo`（`lib/tx`）、营业日与查询区间 `todayIn` / `dateIn` / `checkDateRange`（`lib/dates`）、规则类设置的保存 `saveRuleSetting`（`lib/rule-settings`：先取规则锁、在锁里读当前值再合并写回，只改部分字段的保存不会互相覆盖）；
  - 前端的页面按需加载 `lazyPage`、ERP 类单据的「结果待确认」`sendErpOp` + `ErpPendingPanel`、导入文件的 CSV 读法 `@shared/csv-read`、选导入文件时的编码识别 `lib/import-file`（`readImportFile` 读文本、`readTablePayload` 读 CSV 或 Excel，UTF-8 / GBK 自动识别，8.0.21）、动效套件（8.0.16，`docs/UI_V8016.md`：`lib/motion` 的 `useExitGhost` / `Stagger` / `useSlidingIndicator` / `usePageEnter`，样式表里的 `--dur-*` / `--ease-*` 变量与 `animate-dialog-in`、`mo-lift` 等类；只动透明度、位移、缩放、颜色，不引入动画库，关掉就卸掉的浮层用影子播退场、不把它多留在页面上）、流程轨（8.0.17，`docs/FLOW_V8017.md`：`components/FlowTrack` 的 `FlowTrack` / `FlowDot` / `FlowAlert`，一排环节——做完绿勾、正在等橙点、没到灰、超期红条；采购流程的环节由 `@shared/purchase-flow` 的 `buildPurchaseFlow` 从单据算，只读、不另存状态；审批链的时间线用 `features/approvals/ApprovalTimeline`）、二级页签（8.0.17，`docs/IA_V8017.md`：`components/SubNav` 的 `SubTabPage` / `SubPane` / `useActiveSubTab` / `useGoSubTab`，后台分区直接给 `AdminPage` 传 `tabs`；页签写进地址 `<分区>/:tab?`、顺序「规则 → 清单 → 导入与工具」，页面里不再用分段开关当页签）、快捷原因（8.0.21：`lib/session` 的 `useReasons`、`components/ReasonChips`、`ReasonDialog` 的 `reasons`；新的要填原因的地方用它，清单加进 `@shared/custom-fields` 的 `DICTIONARY_KEYS`、默认值写在 `DEFAULT_DICTIONARIES`）。新代码直接用，不在模块里另写一份。 8.1.3（`docs/RESILIENCE_V813.md`）：连接状态 `lib/connection`（`useConnection`、`onReconnect` / `useReconnectTick`——网络恢复时重跑，判断断网按它、不看 `navigator.onLine`）；
  - 定时取数 `lib/livePoll` 的 `useLivePoll`（后台不取、断网不取、回到页面与网络恢复时马上取，新的轮询一律用它）；
  - 很多页面隔几秒取一次、内容和人无关的看板，读取包一层 `lib/shared-read` 的 `sharedRead`（同时来的合成一次，结果共用、不能改）；长轮询用 `lib/long-poll` 的 `longPoll`；读一项设置用 `lib/store-settings` 的 `settingRow`（见 `docs/CAPACITY.md`）；
  - 贴着输入框、按钮的下拉往哪边开 `lib/dropPlacement` 的 `useDropPlacement`（2026-12-14：按看得见的范围算，下面放不下就往上翻、高度收到放得下为止；`docs/UI_CRAFT.md` 第 1 节）；
  - 判断「服务端明确没处理」用 `lib/api` 的 `isRejected`（不手写 `status < 500`），第一次提交被「连不上、没发出去」挡下用 `notSentAsRejection`（**重提不能用**：之前那次可能已经生效），页面数据的重试用 `shouldRetryQuery` / `queryRetryDelay`；
  - 系统忙、请求太频繁、系统正忙（`BUSY` / `RATE_LIMITED` / `OVERLOADED`）`request` 已经原样自动重发，调用方不要再叠一层；
  - 错误边界 `components/ErrorBoundary`；
  - 别处要改菜（点单小分类、出品档口、能在哪点、价钱）一律跳到菜品管理改，用 `components/DishManageLink`（菜品 SKU 表第 3 批，`docs/DISH_SKU_MATRIX.md` 第 3.1 节）：`DishManageLink` 是那一行「去菜品管理改」，`dishManageHref` 拼地址（带上从哪来、回哪去，要打开哪道菜 `dish`、按哪个档口 `station` / 出餐位置 `zone` 筛、搜什么 `q`），菜品管理用 `readDishManageParams` 读回来、顶上给「← 回到…」；离开就丢没保存内容的页面给 `newTab`；进不了菜品管理的人（`canOpenDishManage`，后台页签与服务端同一条，含只有「导入菜品表」的）只看到「在菜品管理改」几个字（道数、句子里的给 `plain` 照原字），不给点不进去的链接。点单被拒、不在出餐时间的提示用 `features/dining/DishBlockedNotice`（服务端的拒绝带 `itemIds` / `itemId`）。不在别处另放一份改菜的表单；
  - 存文件 `lib/utils` 的 `downloadBlob` / `downloadCsvRows`；
  - 服务端的过载保护、频率限制、访问网段在 `lib/protect`（新的「问连没连上」类接口加进它的 `PROBE_PATHS`，对外不用登录的接口放在 `/api/public/` 下）。
  - 后端底座（8.1.48 / 8.1.52，`docs/BACKEND_REVIEW_V8148.md`）：新端口用 `lib/http-kit`（请求编号、日志脱敏、统一错误出口、服务密钥比对 `sharedKeyMatcher`，换密钥期间的旧密钥放进 `<名字>_PREVIOUS`）；开带时限的事务用 `lib/tx` 的 `withTx`；「隔一阵才跑一次」的任务用 `lib/throttle` 的 `every`；每分钟的任务逐条处理（一家店、一张单、一位会员）用同一处的 `eachIsolated`——一条一直失败不拖住后面的，全部跑完再把错误抛给任务记日志（`forEachStore` 已经用它；v8.4.56 验收，可靠性清单 R38）；接口的输入直接 `parse(模式, req.body)`，不写 `req.body as X`（`check:gov` 的 `request-cast` 只降不升）。
  - 8.1.56 起：别的领域只引用 `src/server/modules/<领域>/index.ts`，不直接引用它的内部文件（`check:gov` 的 `module-internal` 只降不升，要用的先在那个领域的 `index.ts` 导出）；页面要按错误码分别处理的码登记在 `src/shared/error-codes.ts`（`tests/error-codes.test.ts` 核对）；手机号、银行账号的打码用 `src/shared/mask.ts`；采购商城的对外接口改了要重新生成 `docs/contracts/mall-api.json`（`tests/mall-contract.test.ts`）。
  - 分页（8.1.56）：**新接口一律用游标**——查询参数 `before`（上一页最后一条的编号或时刻）+ `limit`（默认 50，上限 200），返回 `{ items, nextCursor }`，`nextCursor` 为 `null` 表示没有了；不新写 `offset` 或 `page/pageSize`。旧接口的三种写法不动（页面已经照着用）。

## 4. 页面部件、目标设备与屏幕高度

- **列表只列在用的（店主 2026-12-13「这是关于员工使用系统的体验感问题」，`docs/PENDING_DECISIONS.md` LS6、LS13）**：删除了的，任何列表、下拉、搜索结果都不出现，也不算进「共几项」；列表上不放「显示已删除」的勾，要恢复的放在列表最底下一行小字「已删除的…（N）」，点开另一个窗口。停用、停售的默认不列，放进状态筛选（「已停用 N」）里单独看。数据不真删：历史单据、报表照旧显示当时的名称与价格。新写、改到的列表页都照这条，可靠性清单 R41 提醒。
- 列表与数量的两个小部件（店主 2026-11-14 的七条需求）：数量一律用 `components/QtyInput`（加减按钮中间可以直接输，1–99、超过上限按上限算并提示）；列表、时段、菜单取不回来用 `components/LoadFailed`（写明加载失败 + 重试），不要把「没取回来」显示成「还没有」——判断写成 `isPending → 骨架`、`isError && !data → LoadFailed`、`空 → 空态`。日期条 `DateNav` 默认只到今天，只有预约页传 `max` 放开到能约的最后一天。
- 整体样式的公共部件（8.1.17，《浴族系统需求汇总》系统整体，`docs/YUZU_REQ_V8117.md` YS-1–YS-5）：表格用 `components/DataTable`（给列与数据；表头、对齐、金额右对齐等宽、整行可点、空态、加载失败、窄屏横向滚动都在里面），弹窗用 `components/Overlay` 的 `Dialog` / `Sheet`，空态用 `EmptyState`；屏幕上的字不小于 12 像素，关键金额（应收、实收、合计、找零、会员余额、交班与日结的合计）用 `<Money size="key">`（不小于 16 像素）；公共的 `Button`、`IconButton`、`Segmented` 自带点按热区 44 × 44（样式表的 `.tap`：看不见的外扩，样子不变），自己写的小按钮加 `tap relative`；删除、作废、撤销、退款、清空这类危险操作写上字，状态不只靠颜色。`npm run check:gov` 记小字、手写表格、手写弹窗的数，只降不升。
- **目标设备（店主 2026-11-18，`docs/DEVICES.md`）**：以后所有更新都要适配三台设备——商米 D3 Pro（台式收银机，15.6 英寸 1920 × 1080 横屏，网页按 1920 × 1080，系统缩放 1.5 倍时 1280 × 720）、商米 V3（手持点单机，6.75 英寸 720 × 1600 竖屏，网页约 360 × 800）、小米平板 6S Pro 12.4（网页 1355 × 903 横屏、2.25 倍）。新做的、改过的页面都在这三个尺寸上看过（不横向滚动、按钮点得到、字不被挤成一列），`e2e/target-devices.spec.ts` 核对主要页面，交接说明写明看过哪几个尺寸；真机上的网页大小以「网络与同步」页的「本机屏幕」为准。
- 屏幕高度（8.1.4）：整屏版面、弹窗的最大高度照常用 `h-dvh`、`min-h-dvh`、`max-h-[88dvh]` 这类写法，打包时 `scripts/dvh-fallback.ts` 自动给不认识 dvh 的老浏览器（Chrome 108、Safari 15.4 以前）补一块 vh（店主 2026-11-16 报的「侧边栏划不动，右边滑着左边超了」就是缺了它：整屏版面没了高度、整页跟着内容滚）；行内样式（`style={{ … }}`）里不要写 dvh，打包管不到，改用类名。`e2e/viewports.spec.ts` 的「不认识 dvh 的老浏览器」核对这一条。
- **会滚动的内容区自己做定位参照（2026-12-20）**：页面里会滚的 `<main>`、外壳的内容区（`data-testid="app-content"`）带 `relative`（或 `@container`）。读屏用的 `sr-only` 文字、隐藏的输入框是绝对定位的，外面没有定位参照时以整页为准，画到内容区外面把整页撑高：内容区滚到底以后整页跟着滚，外壳被推上去、屏幕下面只剩底色。`npm run check:code` 第 10 条拦；自己写的绝对定位元素，外面那一层也要带 `relative`（`docs/VERIFICATION.md` 第 6 节 2026-12-08、2026-12-20）。

## 5. 登记处：管理后台的分区与 ERP 的模块

- 管理后台的分区在 `src/shared/admin.ts` 登记：`ADMIN_SECTIONS`（路径、名称、权限）与 `ADMIN_GROUPS`（一级分组，8.0.17）；
  - 每个分区必须在且只在一个分组里（`tests/admin-ia.test.ts` 核对），侧栏、窄屏横排、后台首页都按它排。新分区两处都要加。 8.0.18：员工食堂、安保巡场是后台「人员与行政」里的分区，但开没开仍按 ERP 的模块开关（`ADMIN_SECTION_MODULES`；页面用 `AdminModuleGate` 包住，关着时提示去哪开），接口也仍是 `/api/erp/canteen`、`/api/erp/patrol`；
  - 不进后台首页也看得到的分区登记在 `ADMIN_STANDALONE_SECTIONS`（数据看板、员工食堂、安保巡场；8.1.1 起还有工作台，设计师只进这一个分区）。 8.0.19（IA4）：当班会做的事不放后台——批量发券、无记名券在门店「会员工作台 → 发券」（`features/coupons/CouponIssuePage`），停车登记在「会员工作台 → 停车登记」，会员详情有「微信小程序」一行（`features/workbench/MemberWechatCard`：只引用小程序线的接口与 `sendUnbind` / `useMpPending`，不改它的文件）；
  - 后台只留规则、清单的维护与统计。 8.0.19 收尾：会员规则、会员权益、渠道与标签是「会员体系」一个分区里的三个页签（`features/membership/MembershipSection.tsx` 的 `MEMBERSHIP_TABS`，各自原权限；新的会员类规则加成那里的页签或放进已有的页签），规则总表的条目用 `tab` 指到页签；
  - 会话里有 `miniProgram`（小程序开没开），主线的页面要按它显示隐藏时读这一项，不改小程序线的文件。
- 商品库（店主 2026-12-11，`docs/PRODUCT_LIBRARY.md`）是所有能卖的东西共同的登记处：每样一个 SKU 编码、一个类目，各处新建、导入的商品由它自动建档。新的导入只要写进已有的档案（消费项目、票种、价目表、充值套餐、次卡、券、管家套餐）就不用另外对接；
  - **新加一种能卖的档案（新表）时三处都要加**：`src/server/modules/product-library/sources.ts` 读它、`src/shared/product-library.ts` 的 `PRODUCT_SOURCE_KINDS` 加一种来源、`classifyProduct` 写它归到哪一格。模块里不另发编码、不另建一套分类；要新的一级类目在 `PRODUCT_ROOTS` 加（前缀不与已有的、系统单号的撞，`tests/product-library-rules.test.ts` 核对）。
- 页面缓存按领域失效（店主 2026-12-26）：改了价格、名称、上下架、房型、票种，写完调 `invalidateDomain(qc, 'prices')`，不在各页自己列键。哪一类数据连着哪些缓存只写在 `src/client/lib/queryDomains.ts` 的 `QUERY_DOMAINS` 一张表里；
  - 领域有 `prices`（价目表、消费项目、本店价）、`tickets`（票种）、`dishes`（菜品）、`soldout`（沽清）、`emenu`（电子菜单版面）、`meals`（餐段餐价）、`rooms`（房间价格表、房型、台位、空间台账）、`packages`（充值套餐、券、签赠、套餐）、`library`（商品归类）。一次改了几类就给数组；
  - 刚用保存的回包 `setQueryData` 写好的那个键放进 `keep`，不再取一遍，它下面的（改动记录这些）照常刷新；
  - 同一个浏览器的别的标签页自动跟着刷。别的电脑：收银目录与票种每半分钟看一眼、过期了才取（`useStaleRefetch`），其余靠各页自己的定时取数；
  - **新加一处读这些数据的查询**，把它的键补进对应的领域，`tests/query-domains.test.ts` 里加一行。
  - 谁写、谁读、写完刷哪里登记在 `scripts/data-consumers.config.mjs`，`npm run check:code` 第 13–15 条核对：漏刷、多一个读写方、写的字段变了都会红，报错里列出要核对的。红了先核对再改登记，见 `docs/DATA_CONSUMERS.md`。
- **把一类数据从旧模块迁走**（店主 2026-12-26）：同一个 PR 里把旧读取函数删掉；非留不可的（开着的单照旧价收完）在函数里关死，并登记还允许谁用。只用 SQL 条件把旧行藏起来不算迁完，见 `docs/DATA_CONSUMERS.md` 第 4 节。
- 门店主导航（8.1.15，《浴族系统需求汇总》系统整体）按业务域分七组——前台、餐饮、房态、技师、会员、财务、设置，在 `src/client/components/storeNav.ts` 的 `STORE_NAV` 登记：新页面加在对应组 `items` 的末尾，不另开组（`tests/store-nav.test.ts` 核对七组的顺序与每页在哪一组）；展开的侧栏、收起时的一列图标与弹出的二级入口在 `StoreRail.tsx`。
  - 浏览器用例点主导航用 `e2e/nav.ts` 的 `clickNav` / `navLink`（入口所在的组折着、或收起时在弹出层里，先打开那一组），查有没有某个入口用 `navItem`（折着也算）；不直接写 `getByRole('navigation', { name: '主导航' }).getByRole('link', …)`。
- ERP（库存、采购、应付货款、审批待办、营业数据……）是单独的工作区（v0.7.3）：模块在 `src/shared/erp.ts` 的注册表里登记（页面、接口前缀、权限、默认开关、依赖），导航、页面拦截与接口拦截都按它来；
  - 新模块按注册表加，不在门店主导航里加入口，见 `docs/ERP.md`。 8.0.18（`docs/IA_V8017.md` 第 3.3 节）：导航的分组与顺序在 `ERP_NAV_GROUPS`（每个模块在且只在一个分组里，`tests/erp-ia.test.ts` 核对；注册表里的先后是按依赖排的，不是导航的顺序）；
  - ERP 的规则都收在「ERP 设置」（`/erp/settings/<页签>`，页签与谁看得到在 `features/erp/settingsTabs.ts`）——新的 ERP 规则卡片加成那里的一个页签或放进已有的页签，不再在各模块页里另开「规则」页；
  - 模块下有几个子页的（采购、费用与备用金）用同一排页签（`PurchasingTabs`、`ExpenseTabs`：`SubNav` 的页签自带地址）。

## 6. 名词

- **沽清**（8.1.15，店主 2026-11-19《浴族系统需求汇总》餐饮第 1 条）：一道菜今天卖完、不再接单；也指给一道菜定「今天还剩几份」。页面、提示、导出、权限名、审计动作的中文名、用例、注释都写「沽清」，不写「估清」——两个写法是同一个意思，以前的交接说明、变更记录、决定记录里的「估清」不回头改。数据库里的表名、键与接口地址不动（`dish_limits`、`/dining/limits`、`DISH_SOLD_OUT`）。`npm run check:code` 第 4 条查主线的源码与用例；小程序线的目录由小程序线自己改。
- **供应链术语**（店主 2026-12-13：换成一看就懂的说法；2026-12-09《ERP 供应链模块优化》需求 6 定的「待滞」作废）：页面、提示、导出表头与文件名、可调数值的名称与说明、待办、AI 助手的工具说明、用例、注释都按下表写。只改文案，判定规则与统计不变。

  | 不再用                                     | 现在写                                               | 是什么                                                    |
  | ------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------- |
  | 呆滞、待滞（待滞与周转、只看待滞的）       | 久未出库（久未出库与周转、只看久未出库的）           | 有结存、超过设置的天数没出库的物料                        |
  | 临期（临期批次、临期提醒）                 | 快过期（快过期的批次、快过期提醒）                   | 管效期的物料到期前 N 天以内的批次；已经过了的写「已过期」 |
  | 待滞与临期（库存页签）                     | 久未出库与快过期                                     | 库存里放上面两样的那一页                                  |
  | 期初库存、期初（物料库存的单据、流水类型） | 初始库存                                             | 一项物料库存流水的起点，每个仓每项物料只录一次            |
  | 建立期初、建期初、录入期初                 | 录入初始库存                                         | 登记上面那张单                                            |
  | 未建期初                                   | 未录初始库存                                         | 这项物料还没有任何库存流水                                |
  | 现有（库存筛选）                           | 有库存                                               | 结存大于 0                                                |
  | 数量为0（库存筛选）                        | 无库存                                               | 结存等于 0                                                |
  | 受管物料（库存首页第一个磁贴）             | 物料种类                                             | 纳入库存管理的物料有多少种                                |
  | 受管物料、受管物品、受管（其余各处）       | 库存物料（物料档案里的选项写「库存物料（管库存）」） | 纳入库存管理的物料，与「候选物料」相对                    |
  - 只限物料库存这个意思。**财务与会员的「期初」不改**：期初未付、应付期初、期初余额、会员期初导入、旧次卡期初、期初与旧账；审批规则里的单据类型「期初」同时管初始库存单与期初未付，也照旧。期间收发汇总的「期初结存 / 期末结存」是这一期开始、结束时的结存，照旧。券、会员卡那边的「临期」，别处的「现有」（如「总仓现有 20 包」）不动。
  - 数据库与接口的名字不动（`slow_moving_days`、`/api/inventory/slow-moving`、`slowMoving`、`expiry-lots`、单据类型 `opening`、`tracked`），页面元素的 `data-testid` 也不动。已发布的迁移文件、以前的交接说明、变更记录、发版说明与决定记录里的旧写法不回头改。
  - `npm run check:code` 第 4 条拦「呆滞」「待滞」「受管物料」「未建期初」（主线的 `.ts` / `.tsx`；小程序线的目录由小程序线自己改）；「期初」「临期」「现有」在别的领域是正常用词，不拦，靠评审。

## 7. 时间与时区

店主 2026-12-15（饭堂门口终端按自己的钟报扫码时间，钟慢了几分钟，饭卡码一个都刷不上、全播「陌生人」；`docs/V8243_CANTEEN_TERMINAL.md` 第 6 节）。排查步骤与例子在 skill `yuzu-time`，决定记在 `docs/PENDING_DECISIONS.md` JN10。

- **一个钟：门店系统的钟。** 判断过期、迟到、窗口、营业日的「现在」以门店系统（服务端）为准。页面把一个时刻交给门店系统核对（扫到的时间、核销时间、补单时间、提醒时间），用 `lib/serverClock` 的 `serverNowMs()` 取，不用 `Date.now()`；页面一打开就调的接口带回 `serverTime`（照 `terminalMe`）。设备本机的钟只用来量间隔（两次之间隔多久、去重、防抖，`Date.now()` / `performance.now()`）。可靠性清单 R42。
- **一个时区：门店时区。** 只从配置来：`APP_TIMEZONE`（不写为上海；写错的启动时拦下，只收 `Asia/Shanghai`、`Etc/GMT-8` 这种 IANA 名，不收光写偏移的 `+08:00`——数据库的 `AT TIME ZONE` 会把它当成西八区）。服务端用 `config.timezone`，拿不到 `deps` 的深处用 `lib/dates` 的 `storeTimeZone()`；页面用 `lib/utils` 的 `displayTimeZone()`（登录后是会话里的门店时区，饭堂终端由 `terminalMe` 带回）。时区名只写在 `@shared/business-date` 的 `DEFAULT_STORE_TIMEZONE` 一处。
- **算日子、钟点显式传时区。** 服务端：`lib/dates` 的 `todayIn` / `dateIn` / `clockIn`；共用：`@shared/business-date` 的 `businessDateOf`（营业日，按切换点）、`calendarDateOf`（自然日，零点）、`zonedParts`、`zonedTime`（门店时区某天几点是哪一刻）、`offsetTextOf`；页面：`lib/storeTime` 的 `storeToday` / `storeParts` / `storeMinuteOfDay` / `storeTimeAt` / `storeWallValue` / `parseStoreWall`（`datetime-local` 输入框来回换算）。先想清楚是营业日还是自然日，写在注释里。
- **写成文字只走公共函数。** `@shared/business-date`：`stampTextOf`（2026-12-07 14:05，小票、打印页）、`clockTextOf`（14:05）、`calendarDateOf`（2026-12-07），其余样式用 `zonedText(时刻, 时区, 'YYYY/M/D HH:mm:ss')`，样式名就是写出来的样子，写错编译不过；要新样式在它的 `STYLES` 里加一条。页面用 `lib/utils` 的 `formatTime`（14:05）/ `formatDateTime`（12/17 14:05）/ `formatDate`（2026/12/17）/ `formatClock`（带秒，14:05:33）/ `formatFullDateTime`（2026/12/17 14:05:33）。接口给的字符串、毫秒数、`Date` 都能直接传。Intl 对象按时区与样式各建一次、一直用：新建一个要 50 微秒，几千行的导出逐行新建会占住整个门店系统几百毫秒。
- **不用的写法**（`npm run check:code` 第 9 条拦，src 里一处都不许）：`getHours` / `setHours` / `getDate` / `getMonth` / `getTimezoneOffset` 这些按进程、设备时区的取法；`new Date().toISOString().slice(0, 10)` 当今天（那是 UTC 的日子，北京时间 0–8 点是昨天）；`toISOString().slice(11, 16)` 当钟点（UTC 的钟点，差 8 小时）；写死 `'Asia/Shanghai'`、拿 `+08:00` 拼时刻；`business-date` 以外自己写的 `Intl.DateTimeFormat`、`toLocaleDateString` / `toLocaleTimeString`、对时刻用的 `toLocaleString`（写没写 `timeZone` 都不许；给数字加千分位的 `toLocaleString` 照用）；服务端 SQL 里的 `current_date` / `now()::date` / `localtimestamp`（按数据库会话的时区：正式库随容器是门店时区、CI 是 UTC），改成把门店的日子当参数传进去（`${todayIn(tz)}::date`）或写 `AT TIME ZONE ${tz}`。
- **存与传。** 时刻存 `timestamptz`、接口里传带时区的 ISO（`…Z` 或带偏移）；只存日子的用 `YYYY-MM-DD` 的门店日子，列的注释写明是营业日还是自然日。`toISOString().slice(0, 10)` 只用在本来就是 UTC 零点的日期加减上（`shiftDate`）。
- **测试。** vitest 的进程固定在 UTC（`tests/app-only-env.ts` 的 `pinProcessTimeZone`，与 CI 一样），门店时区和进程时区不同，按进程时区算的写法在用例里就会错；算日子的用例写一条北京时间 0 点到营业日切换之间（UTC 还是前一天）的时刻。浏览器用例的 `timezoneId` 是上海。设备时钟偏了的用例只改页面的 `Date`（照 `e2e-canteen/terminal.spec.ts` 的「终端时钟慢 3 分钟」），不用 `page.clock`（会连 `performance.now` 一起改，扫码枪的按键间隔跟着乱）。跨零点的用例照可靠性清单 R40。
- **设备。** 门店的终端、平板、收银机开「自动设置时间」与「自动设置时区」。页面照旧按门店系统的钟走；本机钟差一分钟以上时饭堂终端顶上提示「本机钟慢 N 分钟，已按门店系统时间」，看到就去设备上打开自动对时。
